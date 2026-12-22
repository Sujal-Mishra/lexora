
import "dotenv/config";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import { createHash,randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { head,get,put,del,BlobNotFoundError,type HeadBlobResult } from "@vercel/blob";
import { generateClientTokenFromReadWriteToken } from "@vercel/blob/client";

export const MAX_FILE_SIZE=25*1024*1024;
export const ACCEPTED_TYPES=["application/pdf","image/png","image/jpeg"] as const;
export type AcceptedType=typeof ACCEPTED_TYPES[number];
const extensions:Record<AcceptedType,string>={"application/pdf":"pdf","image/png":"png","image/jpeg":"jpg"};
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const UPLOADS_DIR=path.resolve(process.env.UPLOADS_DIR||"uploads");
const hosted=Boolean(process.env.VERCEL)||process.env.LEXORA_PROTECTED_PREVIEW==="1";
const requestedMode=hosted&&process.env.LEXORA_HOSTED_INGESTION_READY!=="1"?"disabled":process.env.LEXORA_STORAGE_MODE||(hosted?"disabled":"local");
const mode=requestedMode==="blob"?"blob":"local";
const token=()=>process.env.BLOB_READ_WRITE_TOKEN?.trim();
const marker=process.env.LEXORA_BLOB_PRIVATE_MARKER||"";
const validMarker=/^lexora-private-check\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.txt$/.test(marker);
export const uploadConfig={
  mode:mode as "blob"|"local",
  enabled:requestedMode==="blob"?Boolean(token())&&validMarker:requestedMode==="local"&&!hosted,
  maxBytes:MAX_FILE_SIZE,acceptedTypes:ACCEPTED_TYPES,
};
export function acceptedType(type:string):type is AcceptedType{return (ACCEPTED_TYPES as readonly string[]).includes(type);}
export function detectedMime(bytes:Uint8Array):AcceptedType|undefined{
  const b=Buffer.from(bytes);
  if(b.subarray(0,5).toString()==="%PDF-")return "application/pdf";
  if(b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return "image/png";
  if(b.subarray(0,3).equals(Buffer.from([255,216,255])))return "image/jpeg";
}
function keyFor(tenantId:string,id:string,mimeType:AcceptedType,area:"staging"|"final"){
  if(!uuid.test(tenantId)||!uuid.test(id)||!acceptedType(mimeType))throw Error("Invalid upload scope");
  return `blob/${area}/${tenantId}/${id}.${extensions[mimeType]}`;
}
export const stagingPath=(tenantId:string,id:string,type:AcceptedType)=>keyFor(tenantId,id,type,"staging");
export const finalPath=(tenantId:string,id:string,type:AcceptedType)=>keyFor(tenantId,id,type,"final");
function ownsKey(tenantId:string,key:string,area:"local"|"staging"|"final"){
  if(!uuid.test(tenantId))return false;
  const start=area==="local"?`local/${tenantId}/`:`blob/${area}/${tenantId}/`;
  if(!key.startsWith(start))return false;
  const name=key.slice(start.length);
  if(area==="local")return uuid.test(name);
  const [id,ext,...rest]=name.split(".");
  return rest.length===0&&uuid.test(id)&&Object.values(extensions).includes(ext);
}
function localPath(tenantId:string,key:string){return ownsKey(tenantId,key,"local")?path.join(UPLOADS_DIR,tenantId,key.slice(key.lastIndexOf("/")+1)):null;}
type BlobMetadata={pathname:string;size:number;contentType:string;etag:string;uploadedAt:Date;url:string};
function privatePath(key:string,metadata:{pathname:string;url:string}){
  try{const url=new URL(metadata.url);return metadata.pathname===key&&url.protocol==="https:"&&url.hostname.endsWith(".private.blob.vercel-storage.com")&&url.pathname==="/"+key;}
  catch{return false;}
}
function checkedMeta(key:string,metadata:BlobMetadata,expected?:{size?:number|null;mimeType?:string|null;etag?:string|null}){
  if(!privatePath(key,metadata)||!Number.isSafeInteger(metadata.size)||metadata.size<=0||metadata.size>MAX_FILE_SIZE||
     !acceptedType(metadata.contentType)||!metadata.etag||!Number.isFinite(metadata.uploadedAt.getTime())||
     (expected?.size!=null&&expected.size!==metadata.size)||(expected?.mimeType&&expected.mimeType!==metadata.contentType)||
     (expected?.etag&&expected.etag!==metadata.etag))throw new UploadValidationError("Stored file metadata does not match reservation");
  return {size:metadata.size,contentType:metadata.contentType,etag:metadata.etag};
}
function blobCredentials(){const value=token();if(!value)throw Error("Private Blob storage unavailable");return {token:value,abortSignal:AbortSignal.timeout(30_000)};}
export interface StoredFile{stream:ReadableStream<Uint8Array>;size:number;contentType?:string;etag?:string;}
export interface UploadReservation{id:string;tenantId:string;pathname:string;size:number;mimeType:string;createdAt:Date;expiresAt:Date;tokenExpiresAt:Date;}
export type PromotedUpload={storageKey:string;etag:string};
export class UploadValidationError extends Error {}
async function readBounded(stream:ReadableStream<Uint8Array>,maxBytes:number):Promise<Buffer>{
  const reader=stream.getReader(),chunks:Buffer[]=[];let length=0;
  try{for(;;){const r=await reader.read();if(r.done)break;length+=r.value.byteLength;
    if(length>maxBytes)throw new UploadValidationError("Stored file exceeds size limit");chunks.push(Buffer.from(r.value));}
    return Buffer.concat(chunks,length);
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
const sha256=(b:Buffer)=>createHash("sha256").update(b).digest("hex");
function reservationKeys(r:UploadReservation){
  if(!acceptedType(r.mimeType)||!Number.isSafeInteger(r.size)||r.size<=0||r.size>MAX_FILE_SIZE||r.pathname!==stagingPath(r.tenantId,r.id,r.mimeType))throw new UploadValidationError("Invalid upload reservation");
  return {stage:r.pathname,final:finalPath(r.tenantId,r.id,r.mimeType)};
}
type BlobProvider={head:typeof head;get:typeof get;put:typeof put;del:typeof del;generateToken:typeof generateClientTokenFromReadWriteToken};
export function createStorageService(provider:BlobProvider={head,get,put,del,generateToken:generateClientTokenFromReadWriteToken}){
  async function headKey(key:string):Promise<HeadBlobResult|null>{
    try{return await provider.head(key,blobCredentials());}
    catch(error){if(error instanceof BlobNotFoundError)return null;throw error;}
  }
  async function downloadKey(key:string,meta:ReturnType<typeof checkedMeta>){
    const result=await provider.get(key,{...blobCredentials(),access:"private",useCache:false});
    if(!result||result.statusCode!==200)throw new UploadValidationError("Stored file unavailable");
    let stream:ReadableStream<Uint8Array>|undefined=result.stream;
    try{
      checkedMeta(key,result.blob,{size:meta.size,mimeType:meta.contentType,etag:meta.etag});
      const bytes=await readBounded(stream,meta.size);
      if(bytes.length!==meta.size||detectedMime(bytes)!==meta.contentType)throw new UploadValidationError("Uploaded file content does not match declared type or size");
      return bytes;
    }catch(error){if(!stream.locked)await stream.cancel().catch(()=>{});throw error;}
  }
  async function verifyExistingFinal(res:UploadReservation,key:string,expectedDigest:string){
    const meta=await headKey(key);if(!meta)return null;
    const checked=checkedMeta(key,meta,res),bytes=await downloadKey(key,checked);
    if(sha256(bytes)!==expectedDigest)throw new UploadValidationError("Immutable original integrity mismatch");
    return {storageKey:key,etag:checked.etag};
  }
  return {
    async assertPrivateStore(){
      if(mode!=="blob"||!uploadConfig.enabled)throw Error("Private Blob storage unavailable");
      const meta=await provider.head(marker,blobCredentials());
      if(!privatePath(marker,meta)||meta.contentType!=="text/plain"||meta.size<1||meta.size>256)throw Error("Private storage access mode not verified");
    },
    async createUploadAuthorization(res:UploadReservation){
      if(mode!=="blob"||!uploadConfig.enabled)throw Error("Private Blob upload unavailable");
      const {stage}=reservationKeys(res);
      if(res.tokenExpiresAt.getTime()<=Date.now())throw new UploadValidationError("Upload reservation expired");
      const clientToken=await provider.generateToken({token:token()!,pathname:stage,allowedContentTypes:[res.mimeType],
        maximumSizeInBytes:res.size,validUntil:res.tokenExpiresAt.getTime(),addRandomSuffix:false,allowOverwrite:false,cacheControlMaxAge:60,ttlDays:2});
      return {pathname:stage,clientToken};
    },
    async promoteUpload(res:UploadReservation):Promise<PromotedUpload>{
      const {stage,final}=reservationKeys(res);
      const stageMeta=await headKey(stage);
      if(!stageMeta)throw new UploadValidationError("Uploaded file is not available yet");
      const checked=checkedMeta(stage,stageMeta,res);
      if(stageMeta.uploadedAt.getTime()<res.createdAt.getTime()-60_000||stageMeta.uploadedAt.getTime()>res.expiresAt.getTime())throw new UploadValidationError("Uploaded file timestamp mismatches reservation");
      const buffer=await downloadKey(stage,checked),digest=sha256(buffer);
      // A previous server PUT may have succeeded without the database commit.
      // Compare the complete immutable final content to the validated staging bytes.
      const existing=await verifyExistingFinal(res,final,digest);if(existing)return existing;
      try{
        await provider.put(final,buffer,{...blobCredentials(),access:"private",contentType:res.mimeType,
          addRandomSuffix:false,allowOverwrite:false,cacheControlMaxAge:60});
      }catch(error){
        // Never overwrite a final, even on ambiguous provider write errors.
        const prior=await verifyExistingFinal(res,final,digest);if(prior)return prior;throw error;
      }
      const verified=await verifyExistingFinal(res,final,digest);
      if(!verified)throw new UploadValidationError("Original promotion could not be verified");return verified;
    },
    async cleanupReservation(res:UploadReservation,finalized:boolean){
      const {stage,final}=reservationKeys(res);
      for(const key of finalized?[stage]:[stage,final]){
        try{await provider.del(key,blobCredentials());}catch(error){if(!(error instanceof BlobNotFoundError))throw error;}
      }
    },
    async saveFile(tenantId:string,buffer:Buffer){
      if(!uploadConfig.enabled||mode!=="local"||!detectedMime(buffer)||buffer.length>MAX_FILE_SIZE)throw new UploadValidationError("Local upload is not allowed");
      const key=`local/${tenantId}/${randomUUID()}`,target=localPath(tenantId,key);if(!target)throw Error("Invalid storage scope");
      await fs.mkdir(path.dirname(target),{recursive:true,mode:0o700});await fs.writeFile(target,buffer,{flag:"wx",mode:0o600});return key;
    },
    async openFile(tenantId:string,key:string):Promise<StoredFile|null>{
      if(ownsKey(tenantId,key,"final")){
        try{
          const file=await provider.get(key,{...blobCredentials(),access:"private",useCache:false});
          if(!file||file.statusCode!==200)return null;
          try{return {stream:file.stream,...checkedMeta(key,file.blob)};}
          catch(error){await file.stream.cancel().catch(()=>{});throw error;}
        }catch(error){if(error instanceof BlobNotFoundError)return null;throw error;}
      }
      // Staging objects, foreign tenant keys, and local files in Vercel are never served.
      if(hosted)return null;
      const target=localPath(tenantId,key);if(!target)return null;
      try{const stat=await fs.lstat(target);if(!stat.isFile()||stat.size>MAX_FILE_SIZE||stat.size<=0)return null;
        return {stream:Readable.toWeb(createReadStream(target)) as ReadableStream<Uint8Array>,size:stat.size};
      }catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return null;throw error;}
    },
    async getFileBuffer(tenantId:string,key:string,expected?:{size?:number|null;etag?:string|null;mimeType?:string|null}){
      const file=await this.openFile(tenantId,key);if(!file)return null;
      if((expected?.size!=null&&expected.size!==file.size)||(expected?.etag!=null&&expected.etag!==file.etag)||(file.contentType&&expected?.mimeType&&file.contentType!==expected.mimeType)){
        await file.stream.cancel().catch(()=>{});throw new UploadValidationError("Stored original metadata changed");
      }
      const buffer=await readBounded(file.stream,MAX_FILE_SIZE);
      if(buffer.length!==file.size)throw new UploadValidationError("Stored file content is incomplete");return buffer;
    },
  };
}
export const storageService=createStorageService();

