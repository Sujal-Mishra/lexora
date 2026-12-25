import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { TextDecoder } from "node:util";

export type NativeFailureCode = "OCR_INVALID_FILE" | "OCR_TOO_LARGE" | "OCR_TIMEOUT" | "OCR_ENGINE_FAILURE";
export class NativeOcrError extends Error {
  constructor(readonly code: NativeFailureCode, message: string) { super(message); this.name="NativeOcrError"; }
}
const fail=(code:NativeFailureCode,message:string):never=>{throw new NativeOcrError(code,message);};

export const NATIVE_TESSERACT = Object.freeze({
  languages:"eng+hin", oem:1, psm:3, threads:4, minVersion:"5.5.4",
  modelRevision:"e12c65a915945e4c28e237a9b52bc4a8f39a0cec",
  models:Object.freeze({
    eng:Object.freeze({size:15_400_601,sha256:"8280aed0782fe27257a68ea10fe7ef324ca0f8d85bd2fd145d1c2b560bcb66ba"}),
    hin:Object.freeze({size:11_895_564,sha256:"bd2e65a2184af08a167b0be2439e91fa5edbc4394399ca2f692b843ae26e78d6"}),
  }),
  pageTimeoutMs:45_000, stdoutBytes:8*1024*1024, stderrBytes:64*1024, perPageText:250_000,
});

type CommandOptions={input?:Buffer;signal?:AbortSignal;timeoutMs:number;stdoutLimit?:number;threads?:number;};
type CommandResult={code:number|null;stdout:Buffer;stderr:Buffer};
function childEnv(threads:number=NATIVE_TESSERACT.threads):NodeJS.ProcessEnv {
  // No app credentials, network token, NODE_OPTIONS or user-injected Tesseract config.
  const env:NodeJS.ProcessEnv={};
  for(const key of ["PATH","Path","SystemRoot","SYSTEMROOT","WINDIR","TEMP","TMP","TMPDIR","HOME","USERPROFILE","FONTCONFIG_PATH","FONTCONFIG_FILE"]) {
    if(process.env[key]!==undefined)env[key]=process.env[key];
  }
  env.OMP_THREAD_LIMIT=String(threads);
  env.OMP_NUM_THREADS=String(threads);
  if(process.platform!=="win32"){env.LANG="C.UTF-8";env.LC_ALL="C.UTF-8";}
  return env;
}

/** Bounded, shell-free child; the caller owns its AbortSignal and waits for close.
 * Do not supply request data in executable/arguments; OCR bytes are stdin only.
 */
export function runNativeCommand(executable:string,args:readonly string[],options:CommandOptions):Promise<CommandResult>{
  if(!isAbsolute(executable))return Promise.reject(new NativeOcrError("OCR_ENGINE_FAILURE","OCR executable must be an absolute local path."));
  if(options.signal?.aborted||options.timeoutMs<=0)return Promise.reject(new NativeOcrError("OCR_TIMEOUT","Native OCR deadline expired."));
  return new Promise((resolve,reject)=>{
    let child:ReturnType<typeof spawn>;
    try{
      child=spawn(executable,[...args],{cwd:dirname(executable),env:childEnv(options.threads),stdio:["pipe","pipe","pipe"],
        shell:false,windowsHide:true,detached:false});
    }catch{reject(new NativeOcrError("OCR_ENGINE_FAILURE","Native OCR process could not start."));return;}
    const output:Buffer[]=[];const errors:Buffer[]=[];
    let outBytes=0,errBytes=0;let failure:NativeOcrError|undefined;
    const stop=(err:NativeOcrError)=>{
      failure??=err;
      if(child.exitCode===null&&child.signalCode===null){try{child.kill("SIGKILL");}catch{/* close/error settles */}}
    };
    const abort=()=>stop(new NativeOcrError("OCR_TIMEOUT","Native OCR processing was cancelled."));
    const timer=setTimeout(()=>stop(new NativeOcrError("OCR_TIMEOUT","Native OCR page processing exceeded its time limit.")),options.timeoutMs);
    options.signal?.addEventListener("abort",abort,{once:true});if(options.signal?.aborted)abort();
    child.stdout?.on("data",(value:Buffer)=>{
      outBytes+=value.length;
      if(outBytes>(options.stdoutLimit??NATIVE_TESSERACT.stdoutBytes)){stop(new NativeOcrError("OCR_TOO_LARGE","Native OCR output exceeded its limit."));return;}
      output.push(value);
    });
    child.stderr?.on("data",(value:Buffer)=>{
      errBytes+=value.length;
      if(errBytes>NATIVE_TESSERACT.stderrBytes){stop(new NativeOcrError("OCR_ENGINE_FAILURE","Native OCR diagnostics exceeded their limit."));return;}
      errors.push(value);
    });
    child.on("error",()=>stop(new NativeOcrError("OCR_ENGINE_FAILURE","Native OCR process could not start.")));
    child.stdin?.on("error",()=>{/* EPIPE after native decoder rejection is handled by close. */});
    child.on("close",(code)=>{
      clearTimeout(timer);options.signal?.removeEventListener("abort",abort);
      if(failure){reject(failure);return;}
      resolve({code,stdout:Buffer.concat(output),stderr:Buffer.concat(errors)});
    });
    if(child.stdin)child.stdin.end(options.input);
  });
}

export interface NativeTextResult {text:string;confidence:number|null;}
/** TSV is the engine's actual word output in native reading order.
 * Confidence is arithmetic mean of finite word scores, never a claimed accuracy rate.
 */
export function parseNativeTsv(bytes:Buffer):NativeTextResult {
  let text:string;
  try{text=new TextDecoder("utf-8",{fatal:true}).decode(bytes);}catch{return fail("OCR_ENGINE_FAILURE","Native OCR returned invalid UTF-8.");}
  const rows=text.replace(/\r\n?/g,"\n").split("\n");
  if(rows.shift()?.replace(/^\uFEFF/,"")!=="level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext"){
    return fail("OCR_ENGINE_FAILURE","Native OCR did not return valid TSV output.");
  }
  const pieces:string[]=[];let currentLine="",currentParagraph="",wordLength=0,sum=0,words=0;
  for(const row of rows){
    if(!row)continue;
    const cells=row.split("\t");
    if(cells.length<12||!/^[1-5]$/.test(cells[0]))return fail("OCR_ENGINE_FAILURE","Native OCR returned malformed TSV.");
    if(cells[0]!=="5")continue;
    const value=cells.slice(11).join("\t").trim();
    if(!value)continue;
    if(!cells.slice(1,6).every(cell=>/^\d+$/.test(cell)))return fail("OCR_ENGINE_FAILURE","Native OCR returned malformed word coordinates.");
    const paragraph=cells.slice(1,4).join(":"),line=cells.slice(1,5).join(":");
    const separator=!pieces.length?"":paragraph!==currentParagraph?"\n\n":line!==currentLine?"\n":" ";
    pieces.push(separator,value);currentLine=line;currentParagraph=paragraph;wordLength+=separator.length+value.length;
    if(wordLength>NATIVE_TESSERACT.perPageText)return fail("OCR_TOO_LARGE","A page exceeds the extracted-text limit.");
    const confidence=Number(cells[10]);
    if(cells[10].trim()!==""&&Number.isFinite(confidence)&&confidence>=0&&confidence<=100){sum+=confidence;words++;}
  }
  return {text:pieces.join(""),confidence:words?Number((sum/words).toFixed(2)):null};
}

const runtimeDirectory=fileURLToPath(new URL("../../.ocr-runtime/",import.meta.url));
export function nativePaths(env:NodeJS.ProcessEnv=process.env){
  const executable=env.OCR_TESSERACT_BIN||(process.platform==="win32"?join(runtimeDirectory,"tesseract","tesseract.exe"):"/usr/bin/tesseract");
  const tessdata=env.OCR_TESSDATA_DIR||join(runtimeDirectory,"tessdata_best");
  if(!isAbsolute(executable)||!isAbsolute(tessdata))return fail("OCR_ENGINE_FAILURE","OCR_TESSERACT_BIN and OCR_TESSDATA_DIR must be absolute local paths.");
  return {executable,tessdata};
}
function remaining(deadlineMs:number,max:number):number{
  const ms=Math.min(max,deadlineMs-Date.now());
  if(ms<=0)return fail("OCR_TIMEOUT","Native OCR document deadline expired.");
  return ms;
}

export class NativeTesseractSession {
  private initialized?:Promise<{executable:string;tessdata:string;version:string}>;
  constructor(private readonly signal:AbortSignal,private readonly deadlineMs:number,private readonly threads:number=NATIVE_TESSERACT.threads){}
  private async setup(){
    const {executable,tessdata}=nativePaths();
    try{
      if(!(await stat(executable)).isFile())return fail("OCR_ENGINE_FAILURE","The local native Tesseract binary is missing.");
      for(const lang of ["eng","hin"] as const){
        remaining(this.deadlineMs,5_000);
        const path=join(tessdata,lang+".traineddata"),expected=NATIVE_TESSERACT.models[lang];
        const meta=await stat(path);
        if(!meta.isFile()||meta.size!==expected.size)return fail("OCR_ENGINE_FAILURE","The pinned local English/Hindi OCR models are missing or invalid.");
        const file=await readFile(path,{signal:this.signal});
        if(createHash("sha256").update(file).digest("hex")!==expected.sha256)return fail("OCR_ENGINE_FAILURE","The pinned local OCR model checksum does not match.");
      }
    }catch(error){
      if(error instanceof NativeOcrError)throw error;
      if(this.signal.aborted)return fail("OCR_TIMEOUT","Native OCR processing was cancelled.");
      return fail("OCR_ENGINE_FAILURE","Configure native Tesseract and verified local English/Hindi tessdata_best models.");
    }
    const version=await runNativeCommand(executable,["--version"],{signal:this.signal,timeoutMs:remaining(this.deadlineMs,5_000),stdoutLimit:32_768});
    const match=version.stdout.toString("utf8").match(/^tesseract\s+v?(\d+)\.(\d+)\.(\d+)/i);
    if(version.code!==0||!match||Number(match[1])!==5||Number(match[2])<5||(Number(match[2])===5&&Number(match[3])<4)){
      return fail("OCR_ENGINE_FAILURE","Native Tesseract version 5.5.4 or later in major version 5 is required.");
    }
    return {executable,tessdata,version:match[0]};
  }
  async verify():Promise<string>{
    this.initialized??=this.setup();
    return (await this.initialized).version;
  }
  async recognize(data:Buffer):Promise<NativeTextResult>{
    this.initialized??=this.setup();
    const {executable,tessdata}=await this.initialized;
    const result=await runNativeCommand(executable,["stdin","stdout","--tessdata-dir",tessdata,"-l",NATIVE_TESSERACT.languages,
      "--oem",String(NATIVE_TESSERACT.oem),"--psm",String(NATIVE_TESSERACT.psm),"-c","tessedit_create_tsv=1"],
      {input:data,signal:this.signal,threads:this.threads,timeoutMs:remaining(this.deadlineMs,NATIVE_TESSERACT.pageTimeoutMs)});
    if(result.code!==0){
      // Only known decoder errors are permanent; never expose stderr or image/path details.
      const diagnostics=result.stderr.toString("utf8");
      if(/(?:pixRead|pixCreate|image file.*(?:cannot|could not)|cannot read input image)/i.test(diagnostics)){
        return fail("OCR_INVALID_FILE","The image could not be decoded by native OCR.");
      }
      return fail("OCR_ENGINE_FAILURE","Native OCR could not process this page.");
    }
    return parseNativeTsv(result.stdout);
  }
}


/** Explicit worker preflight; no OCR image, credentials or network access. */
export async function verifyNativeTesseractRuntime():Promise<string>{
  return new NativeTesseractSession(new AbortController().signal,Date.now()+15_000).verify();
}
