// Dedicated private Vercel queue-triggered Web Handler, not mounted in Hono's
// browser-facing routes. Provider experimentalTriggers makes this private.
function normalizeWorkerEnv():boolean{
  for(const name of ["LEXORA_PROTECTED_PREVIEW","LEXORA_AUTH_MODE","LEXORA_STORAGE_MODE","LEXORA_OCR_PROVIDER","LEXORA_OCR_QUEUE_ENABLED","LEXORA_WORKER_DB_HOST","DATABASE_URL","BLOB_READ_WRITE_TOKEN","LEXORA_BLOB_PRIVATE_MARKER","LEXORA_OCR_REMOTE_ORIGIN","LEXORA_OCR_REMOTE_TOKEN"]){
    const value=process.env[name];if(value!==undefined)process.env[name]=value.trim();
  }
  return (process.env.LEXORA_ISOLATED_HOSTED_PROOF?.trim()!=="1"||process.env.VERCEL_ENV?.trim()==="preview")&&
    process.env.LEXORA_PROTECTED_PREVIEW==="1"&&process.env.LEXORA_AUTH_MODE==="developer"&&
    process.env.LEXORA_OCR_QUEUE_ENABLED==="1"&&process.env.LEXORA_STORAGE_MODE==="blob"&&
    process.env.LEXORA_OCR_PROVIDER==="remote";
}
export default {async fetch(request:Request):Promise<Response>{
  if(request.method!=="POST"||!normalizeWorkerEnv())return new Response("Not available",{status:404,headers:{"Cache-Control":"no-store"}});
  const {consumeVercelQueue}=await import("../apps/api/src/services/vercelQueueConsumer.js");
  return consumeVercelQueue(request);
}};
