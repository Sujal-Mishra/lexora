import { useEffect, useMemo, useState } from "react";
import { Link,useNavigate } from "react-router-dom";
import { Plus, Search } from "lucide-react";
import { documentsApi } from "../../services/documentsApi";
import type { LegalDocument } from "../../types";
import { DocumentLedger } from "../../components/organisms/DocumentLedger";
import { PageHeading, EditorialState } from "../../components/molecules/Editorial";
export function DocumentsPage(){
 const [docs,setDocs]=useState<LegalDocument[]>([]);const [state,setState]=useState("loading");const [revision,refresh]=useState(0);const [query,setQuery]=useState("");const [status,setStatus]=useState("All");const [court,setCourt]=useState("All");const [matter,setMatter]=useState("All");const navigate=useNavigate();
 useEffect(()=>{let current=true;setState("loading");documentsApi.getDocuments().then(x=>{if(current){setDocs(x);setState("ready")}}).catch(()=>{if(current)setState("error")});return()=>{current=false}},[revision]);
 const [refreshWarning,setRefreshWarning]=useState(false);
 const hasPending=docs.some(doc=>doc.status==="In Queue"||doc.status==="Processing");
 useEffect(()=>{
   if(state!=="ready"||!hasPending)return;
   const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
   async function refreshActive(){try{const next=await documentsApi.getDocuments(controller.signal);if(!controller.signal.aborted){setDocs(next);setRefreshWarning(false);}}
     catch{if(!controller.signal.aborted)setRefreshWarning(true);}
     if(!controller.signal.aborted)timer=setTimeout(()=>{void refreshActive();},5000);}
   timer=setTimeout(()=>{void refreshActive();},5000);return()=>{controller.abort();if(timer)clearTimeout(timer);};
 },[state,hasPending]);
 const courts=[...new Set(docs.map(x=>x.courtName).filter(Boolean))].sort();const types=[...new Set(docs.map(x=>x.type).filter(Boolean))].sort();
 const filters=["All","Processed","Processing","Failed"];const filtered=useMemo(()=>docs.filter(x=>(!query.trim()||[x.title,x.filename,x.type,x.courtName,x.snippet].some(y=>y?.toLowerCase().includes(query.trim().toLowerCase())))&&(status==="All"||status===x.status||(status==="Processing"&&x.status==="In Queue"))&&(court==="All"||court===x.courtName)&&(matter==="All"||matter===x.type)),[docs,query,status,court,matter]);
 const reset=()=>{setQuery("");setStatus("All");setCourt("All");setMatter("All")};
 return <div className="lx-page"><PageHeading kicker="Chambers repository" title="Documents." description="Browse, filter and open the records in your chambers." action={<Link to="/upload" className="lx-button lx-button-primary"><Plus size={16}/> Upload document</Link>}/>
 <section className="lx-section space-y-4">{refreshWarning&&hasPending&&<p className="lx-meta" role="status">Live status is temporarily unavailable. The repository will retry automatically.</p>}<div className="lx-filter-row"><label className="lx-search-input"><Search size={18}/><input aria-label="Find a document" placeholder="Find a document…" value={query} onChange={e=>setQuery(e.target.value)}/></label><select className="lx-input" aria-label="Court" value={court} onChange={e=>setCourt(e.target.value)}><option value="All">All courts</option>{courts.map(x=><option key={x}>{x}</option>)}</select><select className="lx-input" aria-label="Matter type" value={matter} onChange={e=>setMatter(e.target.value)}><option value="All">All matters</option>{types.map(x=><option key={x}>{x}</option>)}</select></div>
 <div className="lx-filter-row"><div className="lx-chip-list" aria-label="Filter by processing status">{filters.map(x=><button key={x} className={"lx-chip"+(status===x?" is-active":"")} aria-pressed={status===x} onClick={()=>setStatus(x)}>{x}</button>)}</div><span className="lx-meta">{state==="ready"?filtered.length+" "+(filtered.length===1?"document":"documents"):""}</span></div>
 {state==="loading"?<EditorialState type="loading" title="Loading repository"/>:state==="error"?<EditorialState type="error" title="Could not load the repository" action={<button className="lx-button" onClick={()=>refresh(n=>n+1)}>Try again</button>}/>:filtered.length?<DocumentLedger documents={filtered} onSelectDocument={id=>navigate("/documents/"+id)} onReviewBrief={id=>navigate("/summary/"+id)}/>:<EditorialState type="empty" title={docs.length?"No matching documents":"Your repository is empty"} description={docs.length?"Try a different search or clear the filters.":"Upload a document to get started."} action={docs.length?<button className="lx-button" onClick={reset}>Clear filters</button>:<Link className="lx-button" to="/upload">Upload document</Link>}/>}</section></div>;
}
export const Documents=DocumentsPage;