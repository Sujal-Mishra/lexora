import { Hono } from "hono";
import { listDocumentsForTenant } from "../db/queries.js";
import type { AuthVariables } from "../middlewares/auth.js";

export const searchRoutes = new Hono<{ Variables: AuthVariables }>();

searchRoutes.get("/", async (c) => {
  const q = (c.req.query("q") || "").trim().toLowerCase();
  const category = c.req.query("category") || "All";
  const docs = await listDocumentsForTenant(c.get("tenantId"));
  return c.json(docs.filter((doc) => {
    const matchesQuery = !q || [doc.filename, doc.title, doc.courtName, doc.category, doc.ocrText]
      .some((value) => value?.toLowerCase().includes(q));
    const matchesCategory = category === "All" ||
      (category === "Briefs" && doc.category === "pleading") ||
      (category === "Precedents" && doc.category === "court_order") ||
      (category === "Statutes" && doc.category === "contract");
    return matchesQuery && matchesCategory;
  }));
});

// Passage search is a separate, explicit API; the existing document listing contract is unchanged.
import { z } from "zod";
import { requireCounsel } from "../middlewares/auth.js";
import { expandPassage, searchPassages, SemanticQueryUnavailable } from "../services/retrievalSearch.js";
import { requestReindex,type RetrievalEmbedder } from "../services/retrievalIndex.js";
import { wakeIndexer } from "../services/hostedWake.js";
import { getLocalRetrievalEmbedder } from "../services/retrievalEmbeddingRuntime.js";
import { E5TokenLimitError } from "../services/embeddingService.js";
// Only trusted server startup wiring may configure the local embedder. No HTTP-provided vectors/metadata.
let retrievalEmbedder:RetrievalEmbedder|undefined;
export function configureRetrievalEmbedder(embedder:RetrievalEmbedder) { retrievalEmbedder=embedder; }
const passageQuery=z.object({
  query:z.string().trim().min(1).max(1000),
  mode:z.enum(["lexical","hybrid"]).default("lexical"),
  documentId:z.string().uuid().optional(),
  limit:z.number().int().min(1).max(30).default(10),
}).strict();
const uuid=z.string().uuid();
function retrievalEnabled(){return process.env.LEXORA_RETRIEVAL_ENABLED==="1";}
searchRoutes.get("/config", c => c.json({ passageSearchEnabled: retrievalEnabled() }));
searchRoutes.post("/passages",async c=>{
  if(!retrievalEnabled())return c.json({error:"Passage search is not enabled"},503);
  const length=Number(c.req.header("content-length")||0);
  if(length>8192)return c.json({error:"Request too large"},413);
  let body:unknown;
  try{
    const reader=c.req.raw.body?.getReader();
    if(!reader)return c.json({error:"Invalid query"},400);
    let size=0; const parts:Uint8Array[]=[];
    try{
      while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;
        if(size>8192){await reader.cancel();return c.json({error:"Request too large"},413);}parts.push(value);}
    }finally{reader.releaseLock();}
    body=JSON.parse(Buffer.concat(parts).toString("utf8"));
  }catch{return c.json({error:"Invalid query"},400);}
  const parsed=passageQuery.safeParse(body);
  if(!parsed.success)return c.json({error:"Invalid query"},400);
  let model=retrievalEmbedder;
  if(parsed.data.mode==="hybrid"&&!model){try{model=await getLocalRetrievalEmbedder();}catch{return c.json({error:"Local semantic model unavailable"},503);}}
  try{return c.json(await searchPassages(c.get("tenantId"),parsed.data,model));}
  catch(error){
    if(error instanceof SemanticQueryUnavailable)return c.json({error:"Local semantic model unavailable"},503);
    if(error instanceof RangeError||error instanceof E5TokenLimitError)return c.json({error:"Invalid or too long query"},400);
    throw error;
  }
});
searchRoutes.get("/passages/:id/context",async c=>{
  if(!retrievalEnabled())return c.json({error:"Passage search is not enabled"},503);
  if(!/^[a-f0-9]{64}$/.test(c.req.param("id")))return c.json({error:"Passage not found"},404);
  const result=await expandPassage(c.get("tenantId"),c.req.param("id"));
  return result?c.json(result):c.json({error:"Passage not found"},404);
});
searchRoutes.post("/documents/:id/reindex",requireCounsel,async c=>{
  if(!retrievalEnabled())return c.json({error:"Passage search is not enabled"},503);
  const id=uuid.safeParse(c.req.param("id"));
  if(!id.success)return c.json({error:"Document not found"},404);
  const queued=await requestReindex(c.get("tenantId"),id.data);
  if(queued)await wakeIndexer("reindex:"+id.data+":"+Date.now(),new Date());
  return queued?c.json({status:"queued"},202):c.json({error:"Document not found"},404);
});
