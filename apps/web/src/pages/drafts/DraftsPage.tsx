import {useEffect,useState} from "react";
import {Link,useNavigate,useSearchParams} from "react-router-dom";
import {FilePenLine,Plus,ArrowUpRight,BookOpen} from "lucide-react";
import {draftsApi,type DraftListItem} from "../../services/draftsApi";
import {documentsApi} from "../../services/documentsApi";
import {PageHeading,EditorialState} from "../../components/molecules/Editorial";
import "./drafts.css";

export function DraftsPage(){
 const [params]=useSearchParams(),source=params.get("source")||undefined,navigate=useNavigate();
 const [items,setItems]=useState<DraftListItem[]>([]),[state,setState]=useState("loading"),[name,setName]=useState(""),[sourceTitle,setSourceTitle]=useState(""),[error,setError]=useState(""),[creating,setCreating]=useState(false);
 const [reload,setReload]=useState(0);
 useEffect(()=>{let active=true;setState("loading");(async()=>{try{
  const config=await draftsApi.config();if(!active)return;if(!config.enabled){setState("disabled");return;}
  const rows=await draftsApi.list();if(!active)return;setItems(rows);setState("ready");
  if(source){const doc=await documentsApi.getDocumentById(source);if(active&&doc){setSourceTitle(doc.title||doc.filename);setName("Working brief — "+(doc.title||doc.filename).slice(0,210));}}
 }catch(err){if(active){setState("error");setError(err instanceof Error?err.message:"Could not load drafts.");}}})();return()=>{active=false;};},[source,reload]);
 async function create(){if(creating||!name.trim())return;setCreating(true);setError("");try{const draft=await draftsApi.create(name.trim(),source);navigate("/drafts/"+draft.id);}catch(e){setError(e instanceof Error?e.message:"Could not create draft.");}finally{setCreating(false);}}
 return <div className="lx-page">
  <PageHeading kicker="Chambers / drafting room" title="Drafts." description="Compose your legal documents with traceable source citations, independent of the extracted record."/>
  {state==="loading"?<EditorialState type="loading" title="Loading drafting room"/>:state==="disabled"?<EditorialState type="empty" title="Drafting room is not enabled yet" description="The draft database migration has not been applied. Your existing repository and briefs remain available."/>:state==="error"?<EditorialState type="error" title="Could not load drafts" description={error} action={<button className="lx-button" onClick={()=>setReload(x=>x+1)}>Try again</button>}/>:<>
    <form className="lx-panel lx-panel-padded lx-drafts-create" onSubmit={e=>{e.preventDefault();void create();}}>
      <div><span className="lx-meta">Start a document</span><h2 className="lx-copy-serif">A new working draft</h2>{sourceTitle&&<p className="lx-draft-context"><BookOpen size={16}/> Source: {sourceTitle}</p>}</div>
      <div className="lx-drafts-create-form"><label htmlFor="draft-title">Draft title</label><input id="draft-title" className="lx-input" value={name} maxLength={250} onChange={e=>setName(e.target.value)} placeholder="e.g. Written submissions"/><button type="submit" className="lx-button lx-button-primary" disabled={!name.trim()||creating}><Plus size={16}/>{creating?"Creating…":"Create draft"}</button></div>
      {error&&<p className="lx-error-inline" role="alert">{error}</p>}
    </form>
    {items.length?<div className="lx-grid-2 lx-drafts-grid">{items.map(item=><article className="lx-brief-card" key={item.id}><FilePenLine size={18}/><span className="lx-meta">{new Date(item.updatedAt).toLocaleDateString()} · Revision {item.revision}</span><h3>{item.title}</h3><p>Editable working document</p><Link className="lx-link" to={"/drafts/"+item.id}>Open draft <ArrowUpRight size={14}/></Link></article>)}</div>:<EditorialState type="empty" title="No working drafts yet" description="Create a draft or open an existing source document to begin."/>}
  </>}
 </div>;
}

