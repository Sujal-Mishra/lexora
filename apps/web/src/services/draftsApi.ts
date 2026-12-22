import {apiJson,jsonRequest} from "./http";
import type {JSONContent} from "@tiptap/core";
export type DraftReference={
  id:string;draftId:string;kind:"source"|"external";title:string;author:string|null;publication:string|null;year:string|null;url:string|null;
  sourceDocumentId:string|null;sourceTitle:string|null;page:number|null;startOffset:number|null;endOffset:number|null;quote:string|null;
  sourceType:"text-layer"|"ocr"|"empty"|null;sourceConfidence:number|null;reviewState:"unreviewed"|"reviewed";
  anchorStatus:"external-unverified"|"unavailable"|"stale"|"anchored";revision:number;
};
export type DraftListItem={id:string;title:string;sourceDocumentId:string|null;revision:number;updatedAt:string};
export type Draft=DraftListItem&{content:JSONContent;references:DraftReference[]};
export type SourcePage={page:number;text:string;source:"text-layer"|"ocr"|"empty";confidence:number|null};
export type Source={id:string;title:string;pages:SourcePage[]};
export type RefMetadata={title:string;author?:string|null;publication?:string|null;year?:string|null;url?:string|null;};
const enc=encodeURIComponent;
export const draftsApi={
 config:()=>apiJson<{enabled:boolean}>("/drafts/config"),
 list:()=>apiJson<DraftListItem[]>("/drafts"),
 create:(title:string,sourceDocumentId?:string)=>apiJson<{id:string;revision:number;title:string}>("/drafts",jsonRequest("POST",{title,sourceDocumentId})),
 get:(id:string)=>apiJson<Draft>("/drafts/"+enc(id)),
 save:(id:string,title:string,content:JSONContent,revision:number)=>apiJson<{revision:number;updatedAt:string}>("/drafts/"+enc(id),jsonRequest("PATCH",{title,content,revision})),
 source:(id:string)=>apiJson<Source>("/drafts/sources/"+enc(id)),
 addSource:(draft:string,documentId:string,page:number,start:number,end:number)=>apiJson<{reference:DraftReference}>("/drafts/"+enc(draft)+"/references",jsonRequest("POST",{kind:"source",documentId,page,start,end})),
 addExternal:(draft:string,fields:RefMetadata)=>apiJson<{reference:DraftReference}>("/drafts/"+enc(draft)+"/references",jsonRequest("POST",{kind:"external",...fields})),
 updateReference:(draft:string,ref:string,revision:number,fields:Partial<RefMetadata>&{reviewed?:boolean})=>apiJson<{reference:DraftReference}>("/drafts/"+enc(draft)+"/references/"+enc(ref),jsonRequest("PATCH",{revision,...fields})),
 removeReference:(draft:string,ref:string)=>apiJson<{deleted:boolean}>("/drafts/"+enc(draft)+"/references/"+enc(ref),{method:"DELETE"}),
};

