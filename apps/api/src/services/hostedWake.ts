import {createHash} from "node:crypto";
import type { SendOptions, VercelRegion } from "@vercel/queue";
type PublishOptions=SendOptions & {region?:VercelRegion};

export const OCR_QUEUE_TOPIC="lexora-ocr-wake-v1";
export const OCR_RECOVERY_NAME="lexora-ocr-recovery";
export const OCR_RECOVERY_CRON="*/30 * * * *";
const WAKE=Object.freeze({version:1,kind:"wake"});
const digest=(value:string)=>createHash("sha256").update(value).digest("hex");
type Publish= (topic:string,message:unknown,options:PublishOptions)=>Promise<unknown>;
type DeliveryMetadata={messageId:string;topicName:string;deliveryCount:number};
type JobRunner=(receipt:string)=>Promise<boolean>;
type NextDue=()=>Promise<Date|null>;

export function queueEnabled(env:NodeJS.ProcessEnv=process.env):boolean{
  return env.LEXORA_PROTECTED_PREVIEW?.trim()==="1"&&env.LEXORA_AUTH_MODE?.trim()==="developer"&&
    env.LEXORA_OCR_QUEUE_ENABLED?.trim()==="1"&&env.LEXORA_STORAGE_MODE?.trim()==="blob"&&
    env.LEXORA_OCR_PROVIDER?.trim()==="remote";
}
export function producerEnabled(env:NodeJS.ProcessEnv=process.env):boolean{
  return queueEnabled(env)&&env.LEXORA_HOSTED_INGESTION_READY?.trim()==="1";
}
async function realPublish(topic:string,body:unknown,options:PublishOptions){
  const {send}=await import("@vercel/queue");
  return send(topic,body,options);
}
function options(key:string,delaySeconds=0):PublishOptions{
  return {region:"iad1",retentionSeconds:24*60*60,idempotencyKey:key,...(delaySeconds?{delaySeconds}:{})};
}
// Publish occurs only after database finalization commits. The database is the
// durable queue; publish failure must not falsely revert or discard a document.
export async function notifyFinalizedDocument(documentId:string,publish:Publish=realPublish,env:NodeJS.ProcessEnv=process.env):Promise<boolean>{
  if(!producerEnabled(env))return false;
  if(!/^[a-f0-9-]{36}$/i.test(documentId))return false;
  try{await publish(OCR_QUEUE_TOPIC,WAKE,options("lexora-final-"+digest(documentId)));return true;}
  catch{console.warn("Lexora OCR wake deferred to recovery schedule");return false;}
}
const record=(value:unknown):Record<string,unknown>|null=>value!==null&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:null;
const opaque=(value:unknown):value is string=>typeof value==="string"&&/^[A-Za-z0-9:_-]{1,128}$/.test(value);
export function deliveryReceipt(message:unknown,metadata:DeliveryMetadata,now=Date.now()):string|null{
  if(metadata.topicName!==OCR_QUEUE_TOPIC||!opaque(metadata.messageId)||!Number.isSafeInteger(metadata.deliveryCount)||metadata.deliveryCount<1)return null;
  const data=record(message);if(!data)return null;
  if(data.version===1&&data.kind==="wake"&&Object.keys(data).length===2)return "vercel-queue:"+digest(metadata.messageId);
  // Static schedule events never carry payloads. Validate exact source/name/namespace
  // and occurrence time; the provider's private queue trigger is the auth boundary.
  const expected=["scheduleId","executionId","name","namespace","scheduledAt","expression","source"];
  if(Object.keys(data).length!==expected.length||!expected.every(key=>key in data)||
     data.name!==OCR_RECOVERY_NAME||data.namespace!=="default"||data.source!=="static"||
     data.expression!==OCR_RECOVERY_CRON||!opaque(data.scheduleId)||!opaque(data.executionId)||
     typeof data.scheduledAt!=="string"||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?Z$/.test(data.scheduledAt))return null;
  const timestamp=Date.parse(data.scheduledAt);
  if(!Number.isFinite(timestamp)||timestamp>now+5*60_000||now-timestamp>24*60*60*1000+5*60_000)return null;
  return "vercel-schedule:"+digest(data.executionId);
}
export async function consumeWake(message:unknown,metadata:DeliveryMetadata,run:JobRunner,nextDue:NextDue,publish:Publish=realPublish,env:NodeJS.ProcessEnv=process.env):Promise<"disabled"|"invalid"|"processed">{
  if(!queueEnabled(env))return "disabled";
  const receipt=deliveryReceipt(message,metadata);if(!receipt)return "invalid";
  // A receipt and one claim are atomic, and terminal writes remain fenced by DB
  // lease. Duplicate deliveries cannot claim a second document with this receipt.
  await run(receipt);
  const due=await nextDue();
  if(due){
    // One bounded delayed nudge per delivery, including on a duplicate that
    // follows a crash. A periodic static schedule recovers failed publishes.
    const delay=Math.max(5,Math.min(300,Math.ceil((due.getTime()-Date.now())/1000)));
    if(!Number.isFinite(delay))throw Error("Invalid queue due time");
    try{await publish(OCR_QUEUE_TOPIC,WAKE,options("lexora-recovery-"+digest(receipt),delay));}
    catch{console.warn("Lexora OCR continuation deferred to recovery schedule");}
  }
  return "processed";
}
