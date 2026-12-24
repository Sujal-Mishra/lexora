// Private Vercel queue-triggered handler that prepares read documents for search.
// Like ocr-queue.ts it is not mounted in Hono; the trigger in vercel.json keeps it private.
export default {async fetch(request:Request):Promise<Response>{
  for(const name of ["LEXORA_PROTECTED_PREVIEW","LEXORA_AUTH_MODE","LEXORA_STORAGE_MODE","LEXORA_OCR_PROVIDER","LEXORA_OCR_QUEUE_ENABLED","LEXORA_RETRIEVAL_ENABLED","DATABASE_URL"]){
    const value=process.env[name];if(value!==undefined)process.env[name]=value.trim();
  }
  const {indexQueueEnabled}=await import("../apps/api/src/services/hostedWake.js");
  if(request.method!=="POST"||!indexQueueEnabled())return new Response("Not available",{status:404,headers:{"Cache-Control":"no-store"}});
  const {consumeSearchIndexQueue}=await import("../apps/api/src/services/searchIndexConsumer.js");
  return consumeSearchIndexQueue(request);
}};
