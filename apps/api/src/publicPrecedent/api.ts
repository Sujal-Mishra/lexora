import { Hono } from "hono";
import { ZodError,z } from "zod";
import { PublicPrecedentStore } from "./store.js";
import type { RetrievalEmbedder } from "../services/retrievalIndex.js";
const lookup=z.object({country:z.enum(["IN","US","GB"]),citation:z.string().trim().min(1).max(300)}).strict();
async function body(request:Request){
  if(Number(request.headers.get("content-length")||"0")>8192)throw new RangeError("Too large");
  const reader=request.body?.getReader();if(!reader)throw new SyntaxError("Missing JSON");
  const chunks:Uint8Array[]=[];let size=0;
  try {while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>8192){await reader.cancel();throw new RangeError("Too large");}chunks.push(value);}}
  finally{reader.releaseLock();}
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
/** Standalone preview-only API adapter. Not mounted by the private app, not externally served. */
export function createPublicPrecedentPreview(store:PublicPrecedentStore,embedder?:RetrievalEmbedder){
  const app=new Hono();
  app.use("*",async(c,next)=>{
    if(process.env.LEXORA_PUBLIC_PRECEDENT_ENABLED!=="1")return c.json({error:"Public preview disabled"},503);
    await next();c.header("Cache-Control","no-store");
  });
  app.onError((error,c)=>{
    if(error instanceof ZodError||error instanceof SyntaxError)return c.json({error:"Invalid country or query"},400);
    if(error instanceof RangeError)return c.json({error:"Request too large"},413);
    return c.json({error:"Public precedent preview unavailable"},503);
  });
  app.post("/search",async c=>c.json(await store.search(await body(c.req.raw),embedder)));
  app.post("/lookup",async c=>{const q=lookup.parse(await body(c.req.raw));return c.json(await store.lookup(q.country,q.citation));});
  return app;
}
