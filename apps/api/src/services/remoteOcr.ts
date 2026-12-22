import { randomUUID } from "node:crypto";
import { NativeOcrError, NATIVE_TESSERACT, NativeTesseractSession, type NativeTextResult } from "./nativeTesseract.js";

export type OcrProvider = "native" | "remote";
export const REMOTE_LIMITS = Object.freeze({
  bytes: 6 * 1024 * 1024, width: 2600, height: 3600, pixels: 8_000_000,
  responseBytes: 8 * 1024 * 1024, words: 50_000, timeoutMs: 45_000,
});
const error = (message:string):never => { throw new NativeOcrError("OCR_ENGINE_FAILURE",message); };
export function configuredProvider(env:NodeJS.ProcessEnv=process.env):OcrProvider {
  const value=env.LEXORA_OCR_PROVIDER??"native";
  if(value==="native"||value==="remote")return value;
  return error("Invalid configured OCR provider.");
}
type RemoteConfig={base:URL;token:string};
function remoteConfig(env:NodeJS.ProcessEnv):RemoteConfig {
  let base:URL;
  try{base=new URL(env.LEXORA_OCR_REMOTE_ORIGIN??"");}catch{return error("Remote OCR origin is not configured.");}
  if(base.protocol!=="https:"||base.username||base.password||base.search||base.hash||base.pathname!=="/"||!base.hostname||
      base.port||base.hostname==="localhost"||base.hostname.endsWith(".localhost"))return error("Remote OCR requires a fixed HTTPS service origin.");
  const token=env.LEXORA_OCR_REMOTE_TOKEN;
  if(!token||!/^[A-Za-z0-9._~-]{32,256}$/.test(token))return error("Remote OCR credential is not configured.");
  return {base,token};
}
function validConfidence(value:unknown):value is number|null {
  return value===null||(typeof value==="number"&&Number.isFinite(value)&&value>=0&&value<=100);
}
function asObject(value:unknown):Record<string,unknown> {
  if(!value||typeof value!=="object"||Array.isArray(value))return error("Remote OCR response was invalid.");
  return value as Record<string,unknown>;
}
function metadata(value:Record<string,unknown>){
  if(value.engine!=="tesseract-5.5.4"||value.modelCommit!==NATIVE_TESSERACT.modelRevision)
    error("Remote OCR engine or model revision did not match.");
}
async function jsonBounded(response:Response):Promise<unknown>{
  const type=response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  const len=response.headers.get("content-length");
  if(type!=="application/json"||(len!==null&&(!/^\d+$/.test(len)||Number(len)>REMOTE_LIMITS.responseBytes))||!response.body){
    await response.body?.cancel().catch(()=>{});return error("Remote OCR response was invalid.");
  }
  const reader=response.body.getReader();let count=0;const chunks:Uint8Array[]=[];
  try{
    for(;;){const part=await reader.read();if(part.done)break;count+=part.value.length;
      if(count>REMOTE_LIMITS.responseBytes)return error("Remote OCR response exceeded its limit.");
      chunks.push(part.value);
    }
    return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks,count)));
  }catch(e){if(e instanceof NativeOcrError)throw e;return error("Remote OCR response could not be decoded.");}
  finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
export class RemoteOcrSession {
  private config:RemoteConfig;
  constructor(private readonly signal:AbortSignal,private readonly deadlineMs:number,
    // Injection exists for isolated contract tests only, never for request/client input.
    env:NodeJS.ProcessEnv=process.env,private readonly request:typeof fetch=fetch){
    this.config=remoteConfig(env);
  }
  private async exchange(route:"/health"|"/recognize",init:RequestInit):Promise<unknown>{
    const timeout=Math.min(REMOTE_LIMITS.timeoutMs,this.deadlineMs-Date.now());
    if(timeout<=0||this.signal.aborted)throw new NativeOcrError("OCR_TIMEOUT","Remote OCR deadline expired.");
    const own=AbortSignal.timeout(timeout);
    const signal=AbortSignal.any([this.signal,own]);
    try{
      const response=await this.request(new URL(route,this.config.base),{...init,signal,redirect:"error",cache:"no-store",
        headers:{Authorization:"Bearer "+this.config.token,Accept:"application/json",...init.headers}});
      if(!response.ok){
        await response.body?.cancel().catch(()=>{});
        if(response.status===413)throw new NativeOcrError("OCR_TOO_LARGE","Remote OCR page exceeded its size limit.");
        if(response.status===400||response.status===415||response.status===422)throw new NativeOcrError("OCR_INVALID_FILE","Remote OCR rejected the raster page.");
        if(response.status===504||response.status===408)throw new NativeOcrError("OCR_TIMEOUT","Remote OCR page exceeded its time limit.");
        // Authentication/configuration and transient failures never fall back to local OCR.
        return error("Remote OCR service did not process the page.");
      }
      return await jsonBounded(response);
    }catch(e){
      if(signal.aborted)throw new NativeOcrError("OCR_TIMEOUT","Remote OCR request was cancelled or timed out.");
      if(e instanceof NativeOcrError)throw e;
      return error("Remote OCR request could not be completed.");
    }
  }
  async verify():Promise<string>{
    const value=asObject(await this.exchange("/health",{method:"GET"}));metadata(value);
    if(value.ok!==true||typeof value.ready!=="boolean"||value.maxBytes!==REMOTE_LIMITS.bytes||value.maxPixels!==REMOTE_LIMITS.pixels||
       value.maxWidth!==REMOTE_LIMITS.width||value.maxHeight!==REMOTE_LIMITS.height||value.timeoutMs!==30_000||
       !Array.isArray(value.languages)||value.languages.join("+")!=="eng+hin")
      return error("Remote OCR service limits or readiness did not match.");
    return "Remote native Tesseract 5.5.4"+(value.ready?"":" (cold model cache)");
  }
  async recognize(data:Buffer):Promise<NativeTextResult>{
    // All remote raster data is re-encoded to PNG (or JPEG fallback below in the
    // isolated parser) to avoid sending originals, embedded metadata or paths.
    if(!data.length||data.length>REMOTE_LIMITS.bytes)throw new NativeOcrError("OCR_TOO_LARGE","Remote OCR raster exceeds its byte limit.");
    const isPng=data.length>=33&&data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
    const isJpeg=data.subarray(0,3).equals(Buffer.from([255,216,255]));
    if(!isPng&&!isJpeg)throw new NativeOcrError("OCR_INVALID_FILE","Remote OCR requires a PNG or JPEG raster.");
    const pageId=randomUUID();
    const value=asObject(await this.exchange("/recognize",{method:"POST",headers:{"Content-Type":isPng?"image/png":"image/jpeg","X-Page-Id":pageId},
      body:new Uint8Array(data)}));
    metadata(value);
    const {width,height,text,confidence,words}=value;
    if(value.pageId!==pageId||!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||
       typeof width!=="number"||typeof height!=="number"||width<1||height<1||width>REMOTE_LIMITS.width||height>REMOTE_LIMITS.height||
       width*height>REMOTE_LIMITS.pixels||(isPng&&(width!==data.readUInt32BE(16)||height!==data.readUInt32BE(20)))||
       typeof text!=="string"||text.length>NATIVE_TESSERACT.perPageText||!validConfidence(confidence)||
       !Array.isArray(words)||words.length>REMOTE_LIMITS.words)
      return error("Remote OCR page response was invalid.");
    const timing=asObject(value.timingMs);
    if(!["decode","models","init","recognition","workerTotal","serverTotal"].every(key=>
      typeof timing[key]==="number"&&Number.isSafeInteger(timing[key])&&(timing[key] as number)>=0))
      return error("Remote OCR timing metadata was invalid.");
    if((words.length===0)!==(confidence===null))
      return error("Remote OCR result confidence was inconsistent.");
    for(const word of words){
      const entry=asObject(word);const bbox=entry.bbox;
      if(typeof entry.text!=="string"||!entry.text.length||entry.text.length>NATIVE_TESSERACT.perPageText||
        !validConfidence(entry.confidence)||entry.confidence===null||!Array.isArray(bbox)||bbox.length!==4||
        !bbox.every(Number.isSafeInteger)||bbox[0]<0||bbox[1]<0||bbox[2]<=bbox[0]||bbox[3]<=bbox[1]||bbox[2]>width||bbox[3]>height)
        return error("Remote OCR word response was invalid.");
    }
    if(!text.trim()&&words.some(word=>typeof word.text==="string"&&word.text.trim()))return error("Remote OCR text and words were inconsistent.");
    return {text,confidence};
  }
}
export async function verifyConfiguredOcrRuntime():Promise<string>{
  const signal=new AbortController().signal;
  const limit=Date.now()+50_000;
  return configuredProvider()==="remote"?new RemoteOcrSession(signal,limit).verify():new NativeTesseractSession(signal,limit).verify();
}

