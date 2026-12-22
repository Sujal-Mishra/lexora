import {Extension,Node,mergeAttributes,type JSONContent} from "@tiptap/core";
import {Plugin,PluginKey} from "@tiptap/pm/state";
import {Decoration,DecorationSet} from "@tiptap/pm/view";

const validId=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
export const CitationAtom=Node.create({
 name:"legalCitation",group:"inline",inline:true,atom:true,selectable:true,
 addAttributes(){return {referenceId:{default:null,parseHTML:el=>el.getAttribute("data-reference-id"),renderHTML:attrs=>({"data-reference-id":attrs.referenceId})}};},
 parseHTML(){return [{tag:"sup[data-lexora-citation]",getAttrs:el=>validId((el as HTMLElement).getAttribute("data-reference-id"))?{}:false}];},
 renderHTML({HTMLAttributes}){return ["sup",mergeAttributes(HTMLAttributes,{"data-lexora-citation":"true",class:"lx-citation-atom",contenteditable:"false"})];},
});
export const FootnoteAtom=Node.create({
 name:"legalFootnote",group:"inline",inline:true,atom:true,selectable:true,
 addAttributes(){return {noteId:{default:null,parseHTML:el=>el.getAttribute("data-note-id"),renderHTML:attrs=>({"data-note-id":attrs.noteId})},text:{default:"",parseHTML:el=>el.getAttribute("data-note-text")||"",renderHTML:attrs=>({"data-note-text":attrs.text})}};},
 parseHTML(){return [{tag:"sup[data-lexora-footnote]",getAttrs:el=>validId((el as HTMLElement).getAttribute("data-note-id"))?{}:false}];},
 renderHTML({HTMLAttributes}){return ["sup",mergeAttributes(HTMLAttributes,{"data-lexora-footnote":"true",class:"lx-footnote-atom",contenteditable:"false"})];},
});
export const HeadingRefAtom=Node.create({
 name:"headingRef",group:"inline",inline:true,atom:true,selectable:true,
 addAttributes(){return {headingId:{default:null,parseHTML:el=>el.getAttribute("data-heading-ref-id"),renderHTML:attrs=>({"data-heading-ref-id":attrs.headingId})}};},
 parseHTML(){return [{tag:"span[data-lexora-heading-ref]",getAttrs:el=>validId((el as HTMLElement).getAttribute("data-heading-ref-id"))?{}:false}];},
 renderHTML({HTMLAttributes}){return ["span",mergeAttributes(HTMLAttributes,{"data-lexora-heading-ref":"true",class:"lx-heading-ref-atom",contenteditable:"false"})];},
});
export const HeadingIdentity=Extension.create({
 name:"legalHeadingIdentity",
 addGlobalAttributes(){return [{types:["heading"],attributes:{id:{default:null,parseHTML:el=>el.getAttribute("data-heading-id"),renderHTML:attrs=>validId(attrs.id)?{"data-heading-id":attrs.id}:{} }}}];},
 addProseMirrorPlugins(){return [new Plugin({
   key:new PluginKey("lexoraHeadingIdentity"),
   appendTransaction(transactions,_oldState,state){
     if(!transactions.some(tr=>tr.docChanged))return null;
     const seen=new Set<string>(),tr=state.tr;
     state.doc.descendants((node,pos)=>{
       if(node.type.name!=="heading")return;
       let id=node.attrs.id;
       if(!validId(id)||seen.has(id)){id=crypto.randomUUID();tr.setNodeMarkup(pos,undefined,{...node.attrs,id});}
       seen.add(id);
     });
     return tr.docChanged?tr:null;
   },
 })];},
});
export const ReferenceDecorations=Extension.create({
 name:"legalReferenceDecorations",
 addProseMirrorPlugins(){return [new Plugin({
   key:new PluginKey("lexoraReferenceDecorations"),
   props:{decorations(state){
     const order=new Map<string,number>(),heads=new Map<string,string>(),result:Decoration[]=[];let notes=0;
     state.doc.descendants(node=>{if(node.type.name==="heading"&&validId(node.attrs.id))heads.set(node.attrs.id,node.textContent.trim()||"Untitled heading");});
     state.doc.descendants((node,pos)=>{
       if(node.type.name==="legalCitation"){
         const id=node.attrs.referenceId; if(!order.has(id))order.set(id,order.size+1);
         const label="["+order.get(id)+"]";
         result.push(Decoration.node(pos,pos+node.nodeSize,{"data-display":label,"aria-label":"Citation "+order.get(id),title:"Reference "+order.get(id)}));
       }else if(node.type.name==="legalFootnote"){
         const label="†"+(++notes);result.push(Decoration.node(pos,pos+node.nodeSize,{"data-display":label,"aria-label":"Footnote "+notes,title:"Footnote "+notes}));
       }else if(node.type.name==="headingRef"){
         const target=heads.get(node.attrs.headingId),label="§ "+(target||"Missing heading");
         result.push(Decoration.node(pos,pos+node.nodeSize,{"data-display":label,"aria-label":"Section reference "+label,class:target?"":"is-missing"}));
       }
     });
     return DecorationSet.create(state.doc,result);
   }},
 })];},
});
export function draftMeta(doc:JSONContent){
 const references:string[]=[];const headings:{id:string;level:number;label:string}[]=[];const footnotes:{id:string;text:string}[]=[];
 function nodeText(n:JSONContent):string{return n.text||n.content?.map(nodeText).join("")||"";}
 function walk(n:JSONContent){
   if(n.type==="heading"&&validId(n.attrs?.id))headings.push({id:n.attrs.id,level:Number(n.attrs.level)||1,label:nodeText(n).trim()||"Untitled heading"});
   if(n.type==="legalCitation"&&validId(n.attrs?.referenceId)&&!references.includes(n.attrs.referenceId))references.push(n.attrs.referenceId);
   if(n.type==="legalFootnote"&&validId(n.attrs?.noteId))footnotes.push({id:n.attrs.noteId,text:String(n.attrs.text||"")});
   n.content?.forEach(walk);
 }
 walk(doc);return {references,headings,footnotes};
}

