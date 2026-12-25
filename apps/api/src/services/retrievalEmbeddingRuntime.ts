import { createE5Embedder, type E5Embedder } from "./embeddingService.js";
import path from "node:path";
/** The hosted build places the verified model here (see hostedSearchModel.ts); elsewhere the operator sets the directory. */
const assetsDir=()=>process.env.E5_ASSETS_DIR||(process.env.VERCEL?path.join(process.cwd(),"apps/api/.e5-assets"):undefined);
let active:Promise<E5Embedder>|undefined;
/** Trusted server-only configuration; no asset path/model choice from HTTP or OCR content. */
export async function getLocalRetrievalEmbedder():Promise<E5Embedder>{
  const directory=assetsDir();
  if(process.env.LEXORA_RETRIEVAL_ENABLED!=="1"||!directory)throw new Error("EMBEDDER_UNAVAILABLE");
  if(!active)active=createE5Embedder({assetsDir:directory,variant:"int8",threads:2,batchSize:8})
    .catch(()=>{active=undefined;throw new Error("EMBEDDER_UNAVAILABLE");});
  return active;
}
export async function disposeLocalRetrievalEmbedder(){
  if(active){const model=active;active=undefined;try{await (await model).dispose();}catch{/* No model/session data in logs. */}}
}
