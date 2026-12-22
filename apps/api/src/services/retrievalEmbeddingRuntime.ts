import { createE5Embedder, type E5Embedder } from "./embeddingService.js";
let active:Promise<E5Embedder>|undefined;
/** Trusted server-only configuration; no asset path/model choice from HTTP or OCR content. */
export async function getLocalRetrievalEmbedder():Promise<E5Embedder>{
  if(process.env.LEXORA_RETRIEVAL_ENABLED!=="1"||!process.env.E5_ASSETS_DIR)throw new Error("EMBEDDER_UNAVAILABLE");
  if(!active)active=createE5Embedder({assetsDir:process.env.E5_ASSETS_DIR,variant:"int8",threads:2,batchSize:8})
    .catch(()=>{active=undefined;throw new Error("EMBEDDER_UNAVAILABLE");});
  return active;
}
export async function disposeLocalRetrievalEmbedder(){
  if(active){const model=active;active=undefined;try{await (await model).dispose();}catch{/* No model/session data in logs. */}}
}
