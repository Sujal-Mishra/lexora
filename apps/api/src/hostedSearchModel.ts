import { createHash } from "node:crypto";
import { mkdir,readFile,rename,writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BlobNotFoundError,get,head,put } from "@vercel/blob";
import { E5_QUANTIZED_SHA256,E5_TOKENIZER_SHA256 } from "./services/embeddingService.js";
import { verifyHostedModelAssets } from "./services/hostedModelCache.js";

/**
 * The search model is too large for the repository. An operator uploads it once to the private Blob store:
 *   node dist/hostedSearchModel.js upload /absolute/e5-assets
 * and each hosted build verifies the private artifacts without bundling them:
 *   node dist/hostedSearchModel.js verify
 */
const FILES=[{name:"model-uint8.onnx",sha256:E5_QUANTIZED_SHA256},{name:"tokenizer.json",sha256:E5_TOKENIZER_SHA256}];
const keyOf=(file:{name:string;sha256:string})=>`lexora-search-model/${file.sha256}/${file.name}`;
const matches=(bytes:Uint8Array,sha256:string)=>createHash("sha256").update(bytes).digest("hex")===sha256;
type Provider={get:typeof get;head:typeof head;put:typeof put};
const credentials=()=>{
  const token=process.env.BLOB_READ_WRITE_TOKEN?.trim();if(!token)throw new Error("BLOB_READ_WRITE_TOKEN is not set");
  return {token,abortSignal:AbortSignal.timeout(300_000)};
};
export async function uploadModel(directory:string,provider:Provider={get,head,put}){
  if(!path.isAbsolute(directory))throw new Error("Give the absolute path of the model directory");
  for(const file of FILES){
    const bytes=await readFile(path.join(directory,file.name));
    if(!matches(bytes,file.sha256))throw new Error(file.name+" is not the approved version");
    try{await provider.head(keyOf(file),credentials());continue;}
    catch(error){if(!(error instanceof BlobNotFoundError))throw error;}
    await provider.put(keyOf(file),bytes,{...credentials(),access:"private",contentType:"application/octet-stream",addRandomSuffix:false,allowOverwrite:false,multipart:true});
  }
}
export async function fetchModel(directory:string,provider:Provider={get,head,put}){
  await mkdir(directory,{recursive:true});
  for(const file of FILES){
    const target=path.join(directory,file.name);
    const present=await readFile(target).catch(()=>null);
    if(present&&matches(present,file.sha256))continue;
    const result=await provider.get(keyOf(file),{...credentials(),access:"private"});
    if(!result||result.statusCode!==200)throw new Error(file.name+" has not been uploaded to the private store");
    const bytes=new Uint8Array(await new Response(result.stream).arrayBuffer());
    if(!matches(bytes,file.sha256))throw new Error(file.name+" is not the approved version");
    await writeFile(target+".part",bytes);await rename(target+".part",target);
  }
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [command,directory]=process.argv.slice(2);
  try{
    if(command==="upload"&&directory){await uploadModel(directory);console.info("Search model is in the private store");}
    else if(command==="verify"){
      if(process.env.LEXORA_RETRIEVAL_ENABLED?.trim()!=="1")console.info("Passage search is off: hosted model not required");
      else{await verifyHostedModelAssets();console.info("Pinned private model verified without bundling");}
    }
    else if(command==="fetch"){
      if(process.env.LEXORA_RETRIEVAL_ENABLED?.trim()!=="1")console.info("Passage search is off: search model not included");
      else{await fetchModel(fileURLToPath(new URL("../.e5-assets",import.meta.url)));console.info("Search model included");}
    }else throw new Error("Use: upload <absolute directory> | verify | fetch");
  }catch(error){console.error("Search model: "+(error instanceof Error?error.message:"failed"));process.exitCode=1;}
}
