import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { zValidator } from "@hono/zod-validator";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { database } from "../db/index.js";
import { documents,documentExtractions,legalDrafts,legalDraftReferences } from "../db/schema.js";
import { requireCounsel,type AuthVariables } from "../middlewares/auth.js";

const uuid=z.string().uuid();
const title=z.string().trim().min(1).max(250);
const text=(n:number)=>z.string().trim().max(n).nullable().optional();
const externalUrl=z.string().trim().max(2000).refine(v=>{try{return ["https:","http:"].includes(new URL(v).protocol);}catch{return false;}},"Use an HTTP or HTTPS reference URL").nullable().optional();
const metadata=z.object({title:z.string().trim().min(1).max(500),author:text(300),publication:text(300),year:text(30),url:externalUrl}).strict();
const createSchema=z.object({title,sourceDocumentId:uuid.optional()}).strict();
const saveSchema=z.object({title,revision:z.number().int().min(0).max(2_000_000_000),content:z.unknown()}).strict();
const createReferenceSchema=z.discriminatedUnion("kind",[
  metadata.extend({kind:z.literal("external")}).strict(),
  z.object({kind:z.literal("source"),documentId:uuid,page:z.number().int().min(1).max(300),start:z.number().int().min(0).max(250_000),end:z.number().int().min(1).max(250_000)}).strict(),
]);
const updateReferenceSchema=metadata.partial().extend({revision:z.number().int().min(0).max(2_000_000_000),reviewed:z.boolean().optional()}).strict();
const reject=(status:400|403|404|409|503,message:string):never=>{throw new HTTPException(status,{message});};
const ident=(value:string):string=>uuid.safeParse(value).success?value:reject(404,"Record not found.");
const hash=(text:string)=>createHash("sha256").update(text,"utf8").digest("hex");
const blank={type:"doc",content:[{type:"paragraph"}]};

type RecordObject=Record<string,unknown>;
type DraftContent=RecordObject;
const blocks=new Set(["paragraph","heading","bulletList","orderedList","blockquote","codeBlock","horizontalRule","table"]);
const inlines=new Set(["text","hardBreak","legalCitation","legalFootnote","headingRef"]);
const marks=new Set(["bold","italic","underline","strike","code"]);
const isObject=(v:unknown):v is RecordObject=>!!v&&typeof v==="object"&&!Array.isArray(v);
const isUid=(v:unknown)=>typeof v==="string"&&uuid.safeParse(v).success;

/** Validate the persisted editor schema, including allowed node types, bounded
 * complexity, text and attribute shapes. Never accept raw HTML or unknown nodes.
 */
export function inspectDraftContent(input:unknown):{content:DraftContent;refs:Set<string>} {
  const refs=new Set<string>(),headings=new Set<string>();let count=0,characters=0;
  const invalid=()=>reject(400,"Draft content has unsupported or invalid editor structure.");
  const keys=(value:RecordObject,allowed:string[])=>Object.keys(value).every(k=>allowed.includes(k));
  function walk(value:unknown,depth:number,parent:string|null):void{
    if(!isObject(value)||++count>4000||depth>20||!keys(value,["type","attrs","content","text","marks"]))return invalid();
    const node=value as RecordObject,type=node.type;
    if(typeof type!=="string")return invalid();
    if(parent===null){if(type!=="doc")return invalid();}
    else if(parent==="doc"||parent==="blockquote"||parent==="tableCell"||parent==="tableHeader"||parent==="listItem"){
      if(!blocks.has(type))return invalid();
    }else if(parent==="paragraph"||parent==="heading"){if(!inlines.has(type))return invalid();}
    else if(parent==="bulletList"||parent==="orderedList"){if(type!=="listItem")return invalid();}
    else if(parent==="table"){if(type!=="tableRow")return invalid();}
    else if(parent==="tableRow"){if(type!=="tableCell"&&type!=="tableHeader")return invalid();}
    else if(parent==="codeBlock"){if(type!=="text")return invalid();}
    else return invalid();
    const attrs=node.attrs===undefined?{}:node.attrs;
    if(!isObject(attrs))return invalid();
    if(type==="heading"){
      if(!keys(attrs,["level","id"])||!Number.isInteger(attrs.level)||Number(attrs.level)<1||Number(attrs.level)>6)return invalid();
      if(attrs.id!==undefined&&attrs.id!==null){if(!isUid(attrs.id)||headings.has(String(attrs.id)))return invalid();headings.add(String(attrs.id));}
    }else if(type==="legalCitation"){
      if(!keys(attrs,["referenceId"])||!isUid(attrs.referenceId))return invalid();refs.add(String(attrs.referenceId));
    }else if(type==="legalFootnote"){
      if(!keys(attrs,["noteId","text"])||!isUid(attrs.noteId)||typeof attrs.text!=="string"||!attrs.text.trim()||attrs.text.length>2000)return invalid();
      characters+=attrs.text.length;
    }else if(type==="headingRef"){
      if(!keys(attrs,["headingId"])||!isUid(attrs.headingId))return invalid();
    }else if(type==="orderedList"){
      if(!keys(attrs,["start","type"])||(attrs.start!==undefined&&(!Number.isInteger(attrs.start)||Number(attrs.start)<1||Number(attrs.start)>10000))||(attrs.type!==undefined&&attrs.type!==null&&attrs.type!=="1"))return invalid();
    }else if(type==="codeBlock"){
      if(!keys(attrs,["language"])||(attrs.language!==undefined&&attrs.language!==null&&(typeof attrs.language!=="string"||attrs.language.length>40)))return invalid();
    }else if(type==="tableCell"||type==="tableHeader"){
      if(!keys(attrs,["colspan","rowspan","colwidth","align"]))return invalid();
      if(attrs.align!==undefined&&attrs.align!==null&&!["left","center","right","justify"].includes(String(attrs.align)))return invalid();
      for(const k of ["colspan","rowspan"])if(attrs[k]!==undefined&&(!Number.isInteger(attrs[k])||Number(attrs[k])<1||Number(attrs[k])>20))return invalid();
      if(attrs.colwidth!==undefined&&attrs.colwidth!==null&&(!Array.isArray(attrs.colwidth)||attrs.colwidth.length>20||attrs.colwidth.some(n=>!Number.isInteger(n)||n<1||n>2000)))return invalid();
    }else if(Object.keys(attrs).length)return invalid();
    if(type==="text"){
      if(typeof node.text!=="string"||!node.text||node.text.length>100_000||node.content!==undefined)return invalid();
      characters+=node.text.length;
    }else if(node.text!==undefined)return invalid();
    if(node.marks!==undefined){
      if(!inlines.has(type)||!Array.isArray(node.marks)||node.marks.length>marks.size)return invalid();
      for(const m of node.marks){if(!isObject(m)||!keys(m,["type","attrs"])||typeof m.type!=="string"||!marks.has(m.type)||(m.attrs!==undefined&&(!isObject(m.attrs)||Object.keys(m.attrs).length)))return invalid();}
    }
    if(node.content!==undefined){
      if(!Array.isArray(node.content)||node.content.length>1000)return invalid();
      if(inlines.has(type)||type==="horizontalRule")return invalid();
      for(const child of node.content)walk(child,depth+1,type);
    }
    if((type==="doc"||type==="table"||type==="tableRow"||type==="tableCell"||type==="tableHeader"||type==="listItem"||type==="bulletList"||type==="orderedList"||type==="blockquote")&&(!Array.isArray(node.content)||!node.content.length))return invalid();
    if(characters>200_000)return invalid();
  }
  walk(input,0,null);
  if(Buffer.byteLength(JSON.stringify(input),"utf8")>450_000)return invalid();
  return {content:input as DraftContent,refs};
}

async function enabled(){
  const result=await database().execute(sql`SELECT (to_regclass('public.legal_drafts') IS NOT NULL AND to_regclass('public.legal_draft_references') IS NOT NULL AND to_regclass('public.document_extractions') IS NOT NULL) AS ready`);
  return result.rows[0]?.ready===true;
}
const draftWhere=(tenant:string,id:string)=>and(eq(legalDrafts.tenantId,tenant),eq(legalDrafts.id,id));
const refWhere=(tenant:string,draft:string,id?:string)=>and(eq(legalDraftReferences.tenantId,tenant),eq(legalDraftReferences.draftId,draft),id?eq(legalDraftReferences.id,id):undefined);
async function ownedDocument(tenant:string,id:string){
  const [doc]=await database().select({id:documents.id,title:documents.title,status:documents.status,storageEtag:documents.storageEtag}).from(documents).where(and(eq(documents.id,id),eq(documents.tenantId,tenant),isNull(documents.deletedAt))).limit(1);
  return doc;
}
async function sourcePages(tenant:string,id:string){
  const [row]=await database().select({id:documents.id,title:documents.title,status:documents.status,storageEtag:documents.storageEtag,deletedAt:documents.deletedAt,pages:documentExtractions.pageResults})
    .from(documents).leftJoin(documentExtractions,and(eq(documentExtractions.tenantId,documents.tenantId),eq(documentExtractions.documentId,documents.id)))
    .where(and(eq(documents.id,id),eq(documents.tenantId,tenant),isNull(documents.deletedAt))).limit(1);
  return row;
}
async function publicReferences(tenant:string,draft:string){
  const rows=await database().select({reference:legalDraftReferences,document:documents,extraction:documentExtractions}).from(legalDraftReferences)
    .leftJoin(documents,and(eq(legalDraftReferences.sourceDocumentId,documents.id),eq(legalDraftReferences.tenantId,documents.tenantId)))
    .leftJoin(documentExtractions,and(eq(documentExtractions.documentId,documents.id),eq(documentExtractions.tenantId,documents.tenantId)))
    .where(refWhere(tenant,draft)).orderBy(legalDraftReferences.createdAt);
  return rows.map(({reference:r,document:d,extraction:e})=>{
    const page=e?.pageResults.find(p=>p.page===r.page);
    const status=r.kind==="external"?"external-unverified":(!d||d.deletedAt?"unavailable":
      (!page||hash(page.text)!==r.pageHash||d.storageEtag!==r.sourceStorageEtag?"stale":"anchored"));
    // Never serialize internal storage keys or provider credentials.
    const {sourceStorageEtag:_etag,tenantId:_tenant,...rest}=r;
    return {...rest,anchorStatus:status,reviewState:status==="anchored"?r.reviewState:"unreviewed"};
  });
}
export const draftRoutes=new Hono<{Variables:AuthVariables}>();
draftRoutes.use("*",requireCounsel);
draftRoutes.use("*",bodyLimit({maxSize:512_000,onError:c=>c.json({error:"Draft request is too large."},413)}));
draftRoutes.get("/config",async c=>c.json({enabled:await enabled()}));
draftRoutes.use("*",async(c,next)=>{if(!(await enabled()))return c.json({error:"Draft workspace requires the approved local database migration."},503);await next();});
draftRoutes.get("/",async c=>{
  const tenant=c.get("tenantId");
  const rows=await database().select({id:legalDrafts.id,title:legalDrafts.title,sourceDocumentId:legalDrafts.sourceDocumentId,revision:legalDrafts.revision,updatedAt:legalDrafts.updatedAt}).from(legalDrafts)
    .where(eq(legalDrafts.tenantId,tenant)).orderBy(desc(legalDrafts.updatedAt)).limit(100);
  return c.json(rows);
});
draftRoutes.post("/",zValidator("json",createSchema),async c=>{
  const tenant=c.get("tenantId"),user=c.get("userId"),input=c.req.valid("json");
  if(input.sourceDocumentId&&!await ownedDocument(tenant,input.sourceDocumentId))return c.json({error:"Source document not found."},404);
  const [row]=await database().insert(legalDrafts).values({tenantId:tenant,createdBy:user,title:input.title,sourceDocumentId:input.sourceDocumentId,content:blank}).returning();
  return c.json({id:row.id,title:row.title,revision:row.revision},201);
});
draftRoutes.get("/sources/:id",async c=>{
  const row=await sourcePages(c.get("tenantId"),ident(c.req.param("id")));
  if(!row)return c.json({error:"Source document not found."},404);
  if(row.status!=="ready"||!row.pages)return c.json({error:"Page-aware extraction is not available for this source."},409);
  return c.json({id:row.id,title:row.title,pages:row.pages.map(p=>({page:p.page,text:p.text,source:p.source,confidence:p.confidence}))});
});
draftRoutes.get("/:id",async c=>{
  const tenant=c.get("tenantId"),id=ident(c.req.param("id"));
  const [draft]=await database().select().from(legalDrafts).where(draftWhere(tenant,id)).limit(1);
  if(!draft)return c.json({error:"Draft not found."},404);
  return c.json({id:draft.id,title:draft.title,content:draft.content,revision:draft.revision,sourceDocumentId:draft.sourceDocumentId,updatedAt:draft.updatedAt,references:await publicReferences(tenant,id)});
});
draftRoutes.patch("/:id",zValidator("json",saveSchema),async c=>{
  const tenant=c.get("tenantId"),id=ident(c.req.param("id")),input=c.req.valid("json");
  const {content,refs}=inspectDraftContent(input.content);
  const result=await database().transaction(async tx=>{
    const [row]=await tx.select().from(legalDrafts).where(draftWhere(tenant,id)).for("update").limit(1);
    if(!row)return reject(404,"Draft not found.");
    if(row.revision!==input.revision)return reject(409,"This draft changed in another session. Reload or copy your unsaved text.");
    const available=await tx.select({id:legalDraftReferences.id}).from(legalDraftReferences).where(refWhere(tenant,id));
    const allowed=new Set(available.map(r=>r.id));if([...refs].some(ref=>!allowed.has(ref)))return reject(400,"Citation refers to an unavailable reference in this draft.");
    const [saved]=await tx.update(legalDrafts).set({title:input.title,content,revision:row.revision+1,updatedAt:new Date()}).where(draftWhere(tenant,id)).returning({revision:legalDrafts.revision,updatedAt:legalDrafts.updatedAt});
    return saved;
  });
  return c.json(result);
});
draftRoutes.post("/:id/references",zValidator("json",createReferenceSchema),async c=>{
  const tenant=c.get("tenantId"),draft=ident(c.req.param("id")),input=c.req.valid("json");
  const [exists]=await database().select({id:legalDrafts.id}).from(legalDrafts).where(draftWhere(tenant,draft)).limit(1);
  if(!exists)return c.json({error:"Draft not found."},404);
  let fields:Omit<typeof legalDraftReferences.$inferInsert,"tenantId"|"draftId">;
  if(input.kind==="source"){
    const source=await sourcePages(tenant,input.documentId);
    if(!source)return c.json({error:"Source document not found."},404);
    if(source.status!=="ready"||!source.pages)return c.json({error:"Page-aware extraction is unavailable."},409);
    const page=source.pages.find(p=>p.page===input.page);
    if(!page||input.start>=input.end||input.end>page.text.length||input.end-input.start>2000)return c.json({error:"Select a valid quotation of at most 2,000 characters."},400);
    const quotation=page.text.slice(input.start,input.end);if(!quotation.trim())return c.json({error:"Select readable source text."},400);
    fields={kind:"source",title:source.title,sourceDocumentId:source.id,sourceTitle:source.title,page:page.page,startOffset:input.start,endOffset:input.end,quote:quotation,pageHash:hash(page.text),sourceStorageEtag:source.storageEtag,sourceType:page.source,sourceConfidence:page.confidence===null?null:Math.round(page.confidence)};
  }else fields={...input};
  const [ref]=await database().insert(legalDraftReferences).values({tenantId:tenant,draftId:draft,...fields}).returning({id:legalDraftReferences.id});
  return c.json({reference:(await publicReferences(tenant,draft)).find(r=>r.id===ref.id)},201);
});
draftRoutes.patch("/:id/references/:referenceId",zValidator("json",updateReferenceSchema),async c=>{
  const tenant=c.get("tenantId"),draft=ident(c.req.param("id")),id=ident(c.req.param("referenceId")),input=c.req.valid("json");
  const current=(await publicReferences(tenant,draft)).find(r=>r.id===id);
  if(!current)return c.json({error:"Reference not found."},404);
  if(input.reviewed===true&&current.anchorStatus!=="anchored")return c.json({error:"Only a current source quotation can be marked checked."},409);
  const {revision,reviewed,...changes}=input;
  const [saved]=await database().update(legalDraftReferences).set({...changes,...(reviewed===undefined?{}:{reviewState:reviewed?"reviewed":"unreviewed"}),revision:revision+1,updatedAt:new Date()})
    .where(and(refWhere(tenant,draft,id),eq(legalDraftReferences.revision,revision))).returning({id:legalDraftReferences.id});
  if(!saved)return c.json({error:"Reference changed in another session."},409);
  return c.json({reference:(await publicReferences(tenant,draft)).find(r=>r.id===saved.id)});
});
draftRoutes.delete("/:id/references/:referenceId",async c=>{
  const tenant=c.get("tenantId"),draft=ident(c.req.param("id")),id=ident(c.req.param("referenceId"));
  await database().transaction(async tx=>{
    const [row]=await tx.select({content:legalDrafts.content}).from(legalDrafts).where(draftWhere(tenant,draft)).for("update").limit(1);
    if(!row)return reject(404,"Draft not found.");
    if(inspectDraftContent(row.content).refs.has(id))return reject(409,"Remove all citations to this reference and save the draft before deleting it.");
    const [deleted]=await tx.delete(legalDraftReferences).where(refWhere(tenant,draft,id)).returning({id:legalDraftReferences.id});
    if(!deleted)return reject(404,"Reference not found.");
  });
  return c.json({deleted:true});
});


