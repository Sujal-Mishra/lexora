import {useEffect,useMemo,useRef,useState,type FormEvent} from "react";
import {Link,useParams} from "react-router-dom";
import {useEditor,EditorContent,type Editor} from "@tiptap/react";
import type {JSONContent} from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import {TableKit} from "@tiptap/extension-table";
import {ArrowLeft,BookOpen,ChevronRight,FilePenLine,FileText,List,Quote,Plus,Printer,Redo2,Undo2,Table2,Link2,Check,ExternalLink,Download} from "lucide-react";
import {draftsApi,type Draft,type DraftReference,type RefMetadata,type Source} from "../../services/draftsApi";
import {documentsApi} from "../../services/documentsApi";
import {ApiError} from "../../services/http";
import type {LegalDocument} from "../../types";
import {EditorialState} from "../../components/molecules/Editorial";
import {CitationAtom,FootnoteAtom,HeadingIdentity,HeadingRefAtom,ReferenceDecorations,draftMeta} from "./editorExtensions";
import "./drafts.css";

export function DraftEditorPage(){
 const {id}=useParams<{id:string}>(),[draft,setDraft]=useState<Draft>(),[error,setError]=useState(""),[loading,setLoading]=useState(true);
 useEffect(()=>{let active=true;setLoading(true);setDraft(undefined);setError("");if(id)draftsApi.get(id).then(d=>{if(active)setDraft(d);}).catch(e=>{if(active)setError(e instanceof Error?e.message:"Could not load draft.");}).finally(()=>{if(active)setLoading(false);});return()=>{active=false;};},[id]);
 if(loading)return <div className="lx-page"><EditorialState type="loading" title="Opening draft"/></div>;
 if(!draft)return <div className="lx-page"><Link className="lx-link" to="/drafts"><ArrowLeft size={14}/> Drafts</Link><EditorialState type="error" title="Draft unavailable" description={error||"It may not belong to your chambers."}/></div>;
 return <DraftWorkspace key={draft.id} initial={draft}/>;
}
type Snapshot={title:string;content:JSONContent;seq:number};
const errMessage=(e:unknown)=>e instanceof Error?e.message:"The request could not be completed.";
const blankMeta={title:"",author:"",publication:"",year:"",url:""};
function DraftWorkspace({initial}:{initial:Draft}){
 const [title,setTitle]=useState(initial.title),[content,setContent]=useState(initial.content),[references,setReferences]=useState(initial.references);
 const [revision,setRevision]=useState(initial.revision),[saveState,setSaveState]=useState("Saved"),[saveError,setSaveError]=useState(""),[changeTick,setChangeTick]=useState(0),[selectionTick,setSelectionTick]=useState(0);
 const latest=useRef<Snapshot>({title:initial.title,content:initial.content,seq:0}),savedSeq=useRef(0),rev=useRef(initial.revision),busy=useRef(false),conflict=useRef(false),mounted=useRef(true);
 const onUpdate=(next:JSONContent)=>{latest.current={...latest.current,content:next,seq:latest.current.seq+1};setContent(next);setSaveState(conflict.current?"Conflict — unsaved":"Unsaved changes");setChangeTick(n=>n+1);};
 const editor=useEditor({extensions:[StarterKit.configure({link:false}),TableKit.configure({table:{resizable:false}}),HeadingIdentity,CitationAtom,FootnoteAtom,HeadingRefAtom,ReferenceDecorations],
   content:initial.content,editorProps:{attributes:{class:"lx-legal-prose",spellcheck:"true","aria-label":"Draft document editor"}},
   onUpdate:({editor})=>onUpdate(editor.getJSON()),onSelectionUpdate:()=>setSelectionTick(n=>n+1)});
 const meta=useMemo(()=>draftMeta(content),[content]);const refMap=useMemo(()=>new Map(references.map(r=>[r.id,r])),[references]);
 const [tab,setTab]=useState<"sources"|"references">("sources"),[docs,setDocs]=useState<LegalDocument[]>([]),[sourceId,setSourceId]=useState(initial.sourceDocumentId||""),[source,setSource]=useState<Source>(),[sourcePage,setSourcePage]=useState(1),[sourceError,setSourceError]=useState(""),[sourceLoading,setSourceLoading]=useState(false);
 const sourceText=useRef<HTMLTextAreaElement>(null);const [selection,setSelection]=useState({start:0,end:0});
 const page=source?.pages.find(p=>p.page===sourcePage);
 const [operation,setOperation]=useState(false),[referenceError,setReferenceError]=useState(""),[form,setForm]=useState<RefMetadata>(blankMeta),[editId,setEditId]=useState<string>(),[showForm,setShowForm]=useState(false),[insertDialog,setInsertDialog]=useState<"note"|"section"|null>(null),[note,setNote]=useState(""),[section,setSection]=useState("");
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 useEffect(()=>{let active=true;documentsApi.getDocuments().then(d=>{if(active)setDocs(d);}).catch(()=>{if(active)setSourceError("Could not load repository sources.");});return()=>{active=false;};},[]);
 useEffect(()=>{let active=true;setSource(undefined);setSelection({start:0,end:0});setSourceError("");if(!sourceId)return()=>{active=false;};setSourceLoading(true);draftsApi.source(sourceId).then(s=>{if(active){setSource(s);setSourcePage(s.pages.find(p=>p.text.trim())?.page||s.pages[0]?.page||1);}}).catch(e=>{if(active)setSourceError(errMessage(e));}).finally(()=>{if(active)setSourceLoading(false);});return()=>{active=false;};},[sourceId]);
 async function save(){
   if(conflict.current||busy.current||!latest.current.title.trim())return false;
   if(savedSeq.current===latest.current.seq)return true;
   const snapshot=latest.current;busy.current=true;setSaveState("Saving…");setSaveError("");
   try{
     const result=await draftsApi.save(initial.id,snapshot.title.trim(),snapshot.content,rev.current);
     rev.current=result.revision;savedSeq.current=snapshot.seq;
     if(mounted.current){setRevision(result.revision);setSaveState(savedSeq.current===latest.current.seq?"Saved":"Unsaved changes");}
     return true;
   }catch(e){
     if(e instanceof ApiError&&e.status===409)conflict.current=true;
     if(mounted.current){setSaveState(conflict.current?"Conflict — unsaved":"Save failed");setSaveError(errMessage(e));}
     return false;
   }finally{busy.current=false;if(mounted.current&&savedSeq.current!==latest.current.seq&&!conflict.current&&snapshot.seq!==latest.current.seq)setChangeTick(n=>n+1);}
 }
 useEffect(()=>{if(!changeTick||conflict.current)return;
   const timer=window.setTimeout(()=>void save(),650);return()=>window.clearTimeout(timer);
 },[changeTick]);
 useEffect(()=>{const handler=(event:BeforeUnloadEvent)=>{if(savedSeq.current!==latest.current.seq){event.preventDefault();event.returnValue="";}};window.addEventListener("beforeunload",handler);return()=>window.removeEventListener("beforeunload",handler);},[]);
 const rename=(value:string)=>{latest.current={...latest.current,title:value,seq:latest.current.seq+1};setTitle(value);setSaveState(conflict.current?"Conflict — unsaved":"Unsaved changes");setChangeTick(n=>n+1);};
 function insertRef(id:string){editor?.chain().focus().insertContent({type:"legalCitation",attrs:{referenceId:id}}).run();}
 async function addSource(){
   if(!source||!page||selection.start===selection.end||operation)return;setOperation(true);setReferenceError("");
   try{const {reference}=await draftsApi.addSource(initial.id,source.id,page.page,selection.start,selection.end);setReferences(prev=>[...prev,reference]);insertRef(reference.id);setTab("references");}
   catch(e){setReferenceError(errMessage(e));}finally{setOperation(false);}
 }
 function startReferenceEdit(ref?:DraftReference){
   setEditId(ref?.id);setForm(ref?{title:ref.title,author:ref.author||"",publication:ref.publication||"",year:ref.year||"",url:ref.url||""}:blankMeta);setShowForm(true);setReferenceError("");
 }
 async function submitReference(e:FormEvent){
   e.preventDefault();if(operation||!form.title.trim())return;setOperation(true);setReferenceError("");
   const fields:RefMetadata={title:form.title.trim(),author:form.author?.trim()||null,publication:form.publication?.trim()||null,year:form.year?.trim()||null,url:form.url?.trim()||null};
   try{
     if(editId){const current=references.find(r=>r.id===editId);if(!current)throw Error("Reference no longer available.");
       const {reference}=await draftsApi.updateReference(initial.id,current.id,current.revision,fields);setReferences(prev=>prev.map(r=>r.id===reference.id?reference:r));}
     else{const {reference}=await draftsApi.addExternal(initial.id,fields);setReferences(prev=>[...prev,reference]);insertRef(reference.id);}
     setShowForm(false);setEditId(undefined);
   }catch(e){setReferenceError(errMessage(e));}finally{setOperation(false);}
 }
 async function review(ref:DraftReference){if(operation)return;setOperation(true);setReferenceError("");
   try{const {reference}=await draftsApi.updateReference(initial.id,ref.id,ref.revision,{reviewed:ref.reviewState!=="reviewed"});setReferences(prev=>prev.map(r=>r.id===reference.id?reference:r));}
   catch(e){setReferenceError(errMessage(e));}finally{setOperation(false);}
 }
 async function remove(ref:DraftReference){if(operation||meta.references.includes(ref.id))return;
   setOperation(true);setReferenceError("");try{if(savedSeq.current!==latest.current.seq&&!await save())throw Error("Save your draft before removing a reference.");
    await draftsApi.removeReference(initial.id,ref.id);setReferences(prev=>prev.filter(r=>r.id!==ref.id));}
   catch(e){setReferenceError(errMessage(e));}finally{setOperation(false);}
 }
 function jump(id:string){if(!editor)return;let position:number|undefined;editor.state.doc.descendants((node,pos)=>{if(node.type.name==="heading"&&node.attrs.id===id)position=pos+1;});if(position!==undefined)editor.chain().focus().setTextSelection(position).scrollIntoView().run();}
 function insertExtra(){if(!editor)return;if(insertDialog==="note"&&note.trim())editor.chain().focus().insertContent({type:"legalFootnote",attrs:{noteId:crypto.randomUUID(),text:note.trim()}}).run();
   if(insertDialog==="section"&&section)editor.chain().focus().insertContent({type:"headingRef",attrs:{headingId:section}}).run();setInsertDialog(null);setNote("");setSection("");}
 function download(){const blob=new Blob([JSON.stringify({title,content:latest.current.content,references,revision:rev.current},null,2)],{type:"application/json"});const url=URL.createObjectURL(blob);const a=document.createElement("a");a.href=url;a.download="lexora-draft.json";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
 const openOriginal=(r:DraftReference)=>r.sourceDocumentId?documentsApi.getFileUrl(r.sourceDocumentId)+(r.page?"#page="+r.page:""):"";
 return <div className="lx-draft-workspace">
  <header className="lx-draft-topbar"><div className="lx-draft-heading"><Link to="/drafts" className="lx-link" onClick={e=>{if(savedSeq.current!==latest.current.seq&&!window.confirm("Unsaved edits remain. Leave this draft?"))e.preventDefault();}}><ArrowLeft size={15}/> Drafts</Link><div className="lx-draft-title-row"><FilePenLine size={22}/><input aria-label="Draft title" value={title} maxLength={250} onChange={e=>rename(e.target.value)}/></div><div className="lx-meta">Working document · Revision {revision}</div></div>
   <div className="lx-draft-top-actions"><span className={"lx-draft-save-state "+(saveState.includes("failed")||saveState.includes("Conflict")?"is-error":"")} role="status">{saveState==="Saved"&&<Check size={14}/>} {saveState}</span><button className="lx-button" type="button" onClick={()=>void save()} disabled={saveState==="Saved"||saveState==="Saving…"||conflict.current||!title.trim()}>Save</button><button className="lx-button" onClick={download}><Download size={16}/> JSON</button><button className="lx-button lx-button-primary" onClick={()=>window.print()}><Printer size={16}/> Print / PDF</button></div>
  </header>
  {saveError&&<div className="lx-draft-error" role="alert">{saveError} {conflict.current&&<button className="lx-button" onClick={()=>{if(window.confirm("Reloading discards local unsaved edits. Download JSON first if you need them."))window.location.reload();}}>Reload latest</button>}</div>}
  <div className="lx-draft-columns">
   <aside className="lx-draft-outline"><div className="lx-draft-pane-head"><span className="lx-meta">Structure</span><h3>Outline</h3></div>
    {meta.headings.length?<nav aria-label="Document outline">{meta.headings.map(h=><button key={h.id} className="lx-outline-item" style={{paddingLeft:(h.level-1)*13+6}} onClick={()=>jump(h.id)}><ChevronRight size={13}/><span>{h.label}</span></button>)}</nav>:<p className="lx-draft-small">Add headings to navigate your working document.</p>}
    <div className="lx-outline-foot"><span className="lx-meta">In this draft</span><p>{meta.references.length} cited {meta.references.length===1?"reference":"references"}<br/>{meta.footnotes.length} {meta.footnotes.length===1?"footnote":"footnotes"}</p></div>
   </aside>
   <section className="lx-draft-middle" aria-label="Draft writing area">
    <EditorToolbar editor={editor} tick={selectionTick} openNote={()=>{setNote("");setInsertDialog("note");}} openSection={()=>{setSection(meta.headings[0]?.id||"");setInsertDialog("section");}} openReferences={()=>{setTab("sources");if(window.matchMedia("(max-width:820px)").matches)document.querySelector(".lx-draft-references")?.scrollIntoView({behavior:"smooth",block:"start"});}} hasHeadings={!!meta.headings.length}/>
    <article className="lx-draft-paper"><div className="lx-draft-page-kicker">LEXORA · Working document <span>Confidential draft</span></div><h1 className="lx-draft-print-title">{title||"Untitled draft"}</h1>
     <EditorContent editor={editor} className="lx-draft-editor"/>
     {!!meta.footnotes.length&&<section className="lx-draft-footnotes"><h2>Footnotes</h2><ol>{meta.footnotes.map((n,i)=><li key={n.id+"-"+i}><span>†{i+1}</span>{n.text}</li>)}</ol></section>}
     {!!meta.references.length&&<section className="lx-draft-bibliography"><h2>References</h2><ol>{meta.references.map((id,i)=>{const r=refMap.get(id);return <li key={id}><span className="lx-ref-number">[{i+1}]</span><div>{r?<><strong>{r.title}</strong>{r.author?", "+r.author:""}{r.publication?", "+r.publication:""}{r.year?", "+r.year:""}{r.kind==="source"&&<span>, PDF p. {r.page} ({r.sourceType==="ocr"?"OCR transcription":"text layer"})</span>}{r.url&&r.kind==="external"&&<div className="lx-reference-url">{r.url}</div>}<small>{r.anchorStatus==="external-unverified"?"Manual reference; not verified.":r.anchorStatus!=="anchored"?"Source anchor needs review.":r.reviewState==="reviewed"?"Author marked checked against original.":"Exact extracted quotation; not yet checked against original."}</small></>:<span className="lx-error-inline">Reference unavailable.</span>}</div></li>;})}</ol></section>}
    </article>
    <div className="lx-draft-paper-footer"><span>Working document. Verify all citations against original records.</span><span>{meta.references.length} {meta.references.length===1?"reference":"references"} · {meta.headings.length} {meta.headings.length===1?"section":"sections"}</span></div>
   </section>
   <aside className="lx-draft-references">
    <div className="lx-draft-pane-head"><span className="lx-meta">Evidence library</span><h3>Sources &amp; references</h3></div>
    <div className="lx-draft-tabs" role="tablist" aria-label="Reference panels"><button role="tab" aria-selected={tab==="sources"} onClick={()=>setTab("sources")}>Sources</button><button role="tab" aria-selected={tab==="references"} onClick={()=>setTab("references")}>References ({references.length})</button></div>
    {referenceError&&<p className="lx-error-inline" role="alert">{referenceError}</p>}
    {tab==="sources"?<div className="lx-source-pane">
      <p className="lx-draft-small">Select exact text from a repository page. The server records the quotation and page anchor.</p>
      <label htmlFor="source-doc">Source document</label><select id="source-doc" value={sourceId} onChange={e=>{setSourceId(e.target.value);setSourceLoading(!!e.target.value);}}><option value="">Choose a source</option>{docs.map(d=><option key={d.id} value={d.id}>{d.title||d.filename}</option>)}</select>
      {sourceLoading&&<p className="lx-draft-small" role="status">Loading pages…</p>}{sourceError&&<p className="lx-error-inline" role="alert">{sourceError}</p>}
      {source&&page&&<><label htmlFor="source-page">PDF page</label><select id="source-page" value={sourcePage} onChange={e=>{setSourcePage(Number(e.target.value));setSelection({start:0,end:0});}}>{source.pages.map(p=><option value={p.page} key={p.page}>Page {p.page} · {p.source==="ocr"?"OCR":p.source==="text-layer"?"Text layer":"Blank"}</option>)}</select>
       <p className="lx-draft-small">{page.source==="ocr"?"OCR text; verify against the original.":page.source==="empty"?"This page has no extracted text.":"Native extracted text."} {page.confidence!==null?"OCR confidence "+page.confidence+"% (not accuracy).":""}</p>
       <label htmlFor="source-quote">Select source quotation</label><textarea id="source-quote" ref={sourceText} readOnly value={page.text} rows={9} onSelect={e=>setSelection({start:e.currentTarget.selectionStart,end:e.currentTarget.selectionEnd})}/>
       <div className="lx-draft-small" role="status">{selection.end-selection.start} characters selected</div>
       <button className="lx-button lx-button-primary" disabled={operation||selection.end<=selection.start||selection.end-selection.start>2000} onClick={()=>void addSource()}><Plus size={15}/> Add citation</button>
       <a className="lx-link" href={documentsApi.getFileUrl(source.id)+"#page="+page.page} target="_blank" rel="noreferrer">Open original page <ExternalLink size={13}/></a></>}
       <button className="lx-button lx-reference-manual" onClick={()=>{setTab("references");startReferenceEdit();}}>Add manual reference</button>
    </div>:<div className="lx-reference-pane">
      <button className="lx-button" onClick={()=>startReferenceEdit()} disabled={operation}><Plus size={15}/> Manual reference</button>
      {showForm&&<form className="lx-reference-form" onSubmit={submitReference}><h4>{editId?"Edit reference metadata":"Manual reference"}</h4>{!editId&&<p className="lx-draft-small">Manual references are not independently verified.</p>}
       {(["title","author","publication","year","url"] as const).map(k=><label key={k}>{k==="url"?"Reference URL":k.charAt(0).toUpperCase()+k.slice(1)}<input value={form[k]||""} required={k==="title"} type={k==="url"?"url":"text"} onChange={e=>setForm(prev=>({...prev,[k]:e.target.value}))}/></label>)}
       <div className="lx-reference-actions"><button type="submit" className="lx-button lx-button-primary" disabled={operation}>{editId?"Save metadata":"Add & cite"}</button><button type="button" className="lx-button" onClick={()=>setShowForm(false)}>Cancel</button></div>
      </form>}
      {!references.length&&!showForm?<p className="lx-draft-small">No references yet. Select a source quotation or add a manual reference.</p>:references.map(r=>{
       const index=meta.references.indexOf(r.id),used=index>=0;
       return <article className="lx-reference-card" key={r.id}>
        <div className="lx-reference-tag"><span>{used?"["+(index+1)+"]":"Uncited"}</span><span>{r.kind==="source"?"SOURCE · PDF p. "+r.page:"MANUAL"}</span></div>
        <h4>{r.title}</h4>{r.kind==="source"&&<><p className="lx-draft-small">Original: {r.sourceTitle}</p><blockquote>{r.quote}</blockquote><p className={"lx-draft-small "+(r.anchorStatus!=="anchored"?"lx-ref-warning":"")}>{r.anchorStatus!=="anchored"?"Anchor is "+r.anchorStatus+"; review source.":r.reviewState==="reviewed"?"Marked checked by author.":"Exact extraction anchor; not checked against original."}</p></>}
        {r.kind==="external"&&<p className="lx-draft-small">Manual reference · not verified</p>}
        <div className="lx-reference-actions"><button className="lx-button" onClick={()=>insertRef(r.id)} type="button">Insert</button><button className="lx-button" onClick={()=>startReferenceEdit(r)} type="button">Edit</button>
         {r.kind==="source"&&<><a className="lx-link" href={openOriginal(r)} target="_blank" rel="noreferrer">Source <ExternalLink size={12}/></a>{r.anchorStatus==="anchored"&&<button className="lx-link" onClick={()=>void review(r)} disabled={operation}>{r.reviewState==="reviewed"?"Undo check":"Mark checked"}</button>}</>}
         <button className="lx-link lx-reference-delete" onClick={()=>void remove(r)} disabled={operation||used} title={used?"Remove citations and save first":"Delete uncited reference"}>Remove</button></div>
       </article>;
      })}
    </div>}
    <div className="lx-draft-review-note"><BookOpen size={15}/> An extraction anchor is not legal verification. Check quotations, pages, authorities and current law.</div>
   </aside>
  </div>
  {insertDialog&&<div className="lx-draft-dialog-backdrop"><form className="lx-draft-dialog" role="dialog" aria-modal="true" aria-label={insertDialog==="note"?"Insert footnote":"Insert section reference"} onSubmit={e=>{e.preventDefault();insertExtra();}}><h2>{insertDialog==="note"?"Add footnote":"Link to section"}</h2>{insertDialog==="note"?<label>Footnote text<textarea autoFocus value={note} maxLength={2000} rows={4} onChange={e=>setNote(e.target.value)}/></label>:<label>Heading<select value={section} onChange={e=>setSection(e.target.value)}>{meta.headings.map(h=><option key={h.id} value={h.id}>{h.label}</option>)}</select></label>}<div className="lx-reference-actions"><button className="lx-button lx-button-primary" disabled={insertDialog==="note"?!note.trim():!section}>Insert</button><button type="button" className="lx-button" onClick={()=>setInsertDialog(null)}>Cancel</button></div></form></div>}
 </div>;
}
function EditorToolbar({editor,tick:_tick,openNote,openSection,openReferences,hasHeadings}:{editor:Editor|null;tick:number;openNote:()=>void;openSection:()=>void;openReferences:()=>void;hasHeadings:boolean}){
 if(!editor)return <div className="lx-draft-toolbar">Preparing editor…</div>;
 const button=(label:string,action:()=>void,display:React.ReactNode,active?:boolean,disabled=false)=><button type="button" title={label} aria-label={label} aria-pressed={active} disabled={disabled} onMouseDown={e=>e.preventDefault()} onClick={action}>{display}</button>;
 const chain=()=>editor.chain().focus();
 return <div className="lx-draft-toolbar" role="toolbar" aria-label="Document formatting">
  {button("Undo",()=>{chain().undo().run();},<Undo2 size={16}/>,undefined,!editor.can().undo())}{button("Redo",()=>{chain().redo().run();},<Redo2 size={16}/>,undefined,!editor.can().redo())}<i/>
  <select aria-label="Paragraph style" value={editor.isActive("heading",{level:1})?"1":editor.isActive("heading",{level:2})?"2":editor.isActive("heading",{level:3})?"3":"p"} onChange={e=>{const value=e.target.value;if(value==="p")chain().setParagraph().run();else chain().setHeading({level:Number(value) as 1|2|3}).run();}}><option value="p">Paragraph</option><option value="1">Heading 1</option><option value="2">Heading 2</option><option value="3">Heading 3</option></select>
  {button("Bold",()=>{chain().toggleBold().run();},<b>B</b>,editor.isActive("bold"))}{button("Italic",()=>{chain().toggleItalic().run();},<em>I</em>,editor.isActive("italic"))}{button("Underline",()=>{chain().toggleUnderline().run();},<u>U</u>,editor.isActive("underline"))}{button("Strike",()=>{chain().toggleStrike().run();},<s>S</s>,editor.isActive("strike"))}<i/>
  {button("Bullet list",()=>{chain().toggleBulletList().run();},<List size={16}/>,editor.isActive("bulletList"))}{button("Numbered list",()=>{chain().toggleOrderedList().run();},<span>1≡</span>,editor.isActive("orderedList"))}{button("Block quote",()=>{chain().toggleBlockquote().run();},<Quote size={16}/>,editor.isActive("blockquote"))}
  {button("Insert table",()=>{chain().insertTable({rows:3,cols:3,withHeaderRow:true}).run();},<Table2 size={16}/>)}
  {editor.isActive("table")&&<>{button("Add table row",()=>{chain().addRowAfter().run();},"+row")}{button("Add table column",()=>{chain().addColumnAfter().run();},"+col")}{button("Delete table",()=>{chain().deleteTable().run();},"× table")}</>}
  <i/>{button("Insert citation",openReferences,<><BookOpen size={15}/> Cite</>)}{button("Insert footnote",openNote,"† Note")}{button("Insert section reference",openSection,<Link2 size={16}/>,undefined,!hasHeadings)}
 </div>;
}


