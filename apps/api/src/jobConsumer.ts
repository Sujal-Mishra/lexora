import "dotenv/config";
import { createHash, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { runOneDocumentJob } from "./worker.js";
import { configuredProvider } from "./services/remoteOcr.js";

// A distinct trusted worker service, NOT mounted in the browser-facing API.
// Request callers cannot choose a document, tenant, object key, provider or URL.
// There is no background polling or deferred work after returning a response.
function configuredSecret():string|null{
  const value=process.env.LEXORA_JOB_CONSUMER_TOKEN;
  return process.env.LEXORA_JOB_CONSUMER_ENABLED==="1"&&value&&/^[A-Za-z0-9._~-]{32,256}$/.test(value)?value:null;
}
function sameSecret(header:string|undefined,secret:string):boolean{
  const value=header?.startsWith("Bearer ")?header.slice(7):"";
  if(!value||value.length>256)return false;
  return timingSafeEqual(createHash("sha256").update(value).digest(),createHash("sha256").update(secret).digest());
}
// Official Neon trigger ingress strips external X-Neon-* request headers.
// Trust the header only in a dedicated Neon-only deployment after a spoof
// test confirms platform enforcement; never mount on a generic HTTP server.
// https://neon.com/docs/compute/functions/triggers/overview#confirming-a-request-came-from-neon
const invocationPattern=/^[A-Za-z0-9_-]{1,128}$/;
const triggerPattern=/^trigger-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
async function parseNeonSchedule(request:Request,triggerId:string):Promise<string|null>{
  const header=request.headers.get("X-Neon-Trigger-Invocation-Id");
  if(!header||!invocationPattern.test(header))return null;
  const type=request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase(),len=request.headers.get("Content-Length");
  if(type!=="application/json"||!request.body||(len!==null&&(!/^\d+$/.test(len)||Number(len)>65_536)))return null;
  const reader=request.body.getReader();let count=0;const parts:Uint8Array[]=[];
  try{
    for(;;){const part=await reader.read();if(part.done)break;count+=part.value.length;if(count>65_536)return null;parts.push(part.value);}
    const payload=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(parts,count)));
    if(payload?.version!==1||payload.invocation_id!==header||payload.trigger?.type!=="schedule"||
      payload.trigger?.id!==triggerId||typeof payload.data?.scheduled_at!=="string"||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(payload.data.scheduled_at))return null;
    const timestamp=Date.parse(payload.data.scheduled_at),age=Date.now()-timestamp;
    if(!Number.isFinite(timestamp)||age<-300_000||age>72*60*60*1000+300_000)return null;
    // Header is a correlation id, NOT secret. Authentication is the Neon
    // ingress trust boundary; matching bodies and expected trigger is consistency.
    return triggerId+":"+header;
  }catch{return null;}
  finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
export function createJobConsumer(run:(invocationId?:string)=>Promise<boolean>=(id)=>runOneDocumentJob(undefined,undefined,id)) {
  const app=new Hono();
  let busy=false;
  app.use("*",async(c,next)=>{await next();c.header("Cache-Control","no-store");});
  app.post("/jobs/run-one",async(c)=>{
    const secret=configuredSecret();
    if(!secret)return c.json({error:"Worker unavailable"},503);
    if(!sameSecret(c.req.header("Authorization"),secret))return c.json({error:"Unauthorized"},401);
    // Even an authenticated scheduler must submit an empty body. No request
    // can carry scopes/URLs. Do not buffer attacker-controlled request bodies.
    if(c.req.raw.body!==null||c.req.header("Transfer-Encoding")||
       (c.req.header("Content-Length")!==undefined&&c.req.header("Content-Length")!=="0"))
      return c.json({error:"Empty request required"},400);
    try{if(configuredProvider()!=="remote")return c.json({error:"Worker unavailable"},503);}
    catch{return c.json({error:"Worker unavailable"},503);}
    if(busy)return c.json({error:"Worker busy"},429,{"Retry-After":"5"});
    busy=true;
    try{
      // Database job leases and fencing are the cross-instance concurrency guard.
      // A claimed attempt may succeed, retry or fail: the response is only an
      // acknowledgement that the runner returned, not a document success claim.
      return c.json({claimed:await run()},200);
    }catch{
      return c.json({error:"Worker unavailable"},503,{"Retry-After":"10"});
    }finally{busy=false;}
  });
  app.post("/jobs/neon-schedule",async(c)=>{
    const triggerId=process.env.LEXORA_NEON_SCHEDULE_TRIGGER_ID??"";
    if(process.env.LEXORA_JOB_CONSUMER_ENABLED!=="1"||
       process.env.LEXORA_NEON_TRIGGER_INGRESS!=="verified-neon-only"||!triggerPattern.test(triggerId))return c.json({error:"Worker unavailable"},503);
    try{if(configuredProvider()!=="remote")return c.json({error:"Worker unavailable"},503);}
    catch{return c.json({error:"Worker unavailable"},503);}
    if(!c.req.header("X-Neon-Trigger-Invocation-Id"))return c.json({error:"Unauthorized"},401);
    const invocation=await parseNeonSchedule(c.req.raw,triggerId);
    if(!invocation)return c.json({error:"Invalid trigger delivery"},400);
    if(busy)return c.json({error:"Worker busy"},503,{"Retry-After":"10"});
    busy=true;
    try{return c.json({claimed:await run(invocation)},200);}
    catch{return c.json({error:"Worker unavailable"},503,{"Retry-After":"10"});}
    finally{busy=false;}
  });
  return app;
}
const app=createJobConsumer();
export default app;

