import {useEffect,useState} from "react";
import { Link } from "react-router-dom";
import { Search as SearchIcon, ArrowUpRight } from "lucide-react";
import {documentsApi} from "../../services/documentsApi";
import {retrievalApi} from "../../services/retrievalApi";
import {PassageSearch} from "./PassageSearch";
import {PrecedentSearch} from "./PrecedentSearch";
import {precedentsApi,type PrecedentCorpus} from "../../services/precedentsApi";
import type {LegalDocument} from "../../types";
import { PageHeading, EditorialState, EditorialStatus } from "../../components/molecules/Editorial";
function DocumentSearch(){
 const [query,setQuery]=useState("");const [category,setCategory]=useState("All");const [results,setResults]=useState<LegalDocument[]>([]);const [state,setState]=useState("loading");const [revision,refresh]=useState(0);
 useEffect(()=>{let active=true;setState("loading");const timer=setTimeout(()=>{documentsApi.search(query,category).then(x=>{if(active){setResults(x);setState("ready")}}).catch(()=>{if(active){setResults([]);setState("error")}})},250);return()=>{active=false;clearTimeout(timer)}},[query,category,revision]);
 return <div className="lx-search-content"><section className="space-y-4"><label className="lx-search-input"><SearchIcon size={21}/><input aria-label="Search your chambers" placeholder="Search a case, court, or phrase…" value={query} onChange={e=>setQuery(e.target.value)}/></label><div className="lx-chip-list">{["All","Briefs","Precedents","Statutes"].map(x=><button key={x} className={"lx-chip"+(category===x?" is-active":"")} aria-pressed={category===x} onClick={()=>setCategory(x)}>{x}</button>)}</div></section><section className="space-y-4">{state==="loading"?<EditorialState type="loading" title="Searching…"/>:state==="error"?<EditorialState type="error" title="Search could not be completed" action={<button className="lx-button" onClick={()=>refresh(n=>n+1)}>Try again</button>}/>:!results.length?<EditorialState type="empty" title="No matching documents" description="Try a different keyword or category."/>:<><div className="lx-meta">{results.length} {results.length===1?"result":"results"}</div>{results.map(doc=><article key={doc.id} className="lx-brief-card"><div className="lx-filter-row"><span className="lx-meta">{[doc.type,doc.courtName].filter(Boolean).join(" · ")}</span><EditorialStatus status={doc.status}/></div><h3><Link to={"/documents/"+doc.id}>{doc.title||doc.filename}</Link></h3>{doc.snippet&&<p className="line-clamp-3">{doc.snippet}</p>}<div className="lx-form-actions"><Link className="lx-link" to={"/documents/"+doc.id}>Open document <ArrowUpRight size={13}/></Link>{doc.status==="Processed"&&<Link className="lx-link" to={"/summary/"+doc.id}>View brief</Link>}</div></article>)}</>}</section></div>;
}
export function SearchPage() {
  const [enabled, setEnabled] = useState(false);
  const [view, setView] = useState<"documents" | "passages" | "judgments">("documents");
  const [corpus, setCorpus] = useState<PrecedentCorpus>();
  useEffect(() => {
    const abort = new AbortController();
    retrievalApi.enabled(abort.signal).then(value => {
      if (!abort.signal.aborted) setEnabled(value);
    }).catch(() => {
      if (!abort.signal.aborted) setEnabled(false);
    });
    precedentsApi.corpus(abort.signal).then(value => {
      if (!abort.signal.aborted && value.enabled && value.judgments) setCorpus(value);
    }).catch(() => { /* The judgments tab stays hidden when the corpus is unavailable. */ });
    return () => abort.abort();
  }, []);
  return <div className="lx-page lx-page-narrow">
    <PageHeading kicker="Chambers research" title="Search." description="Find passages in your own documents and in Supreme Court judgments."/>
    {(enabled || corpus) && <div className="lx-search-view" role="group" aria-label="Search view">
      <button type="button" className={view === "documents" ? "is-active" : ""} aria-pressed={view === "documents"} onClick={() => setView("documents")}>Documents</button>
      {enabled && <button type="button" className={view === "passages" ? "is-active" : ""} aria-pressed={view === "passages"} onClick={() => setView("passages")}>Passages</button>}
      {corpus && <button type="button" className={view === "judgments" ? "is-active" : ""} aria-pressed={view === "judgments"} onClick={() => setView("judgments")}>Supreme Court judgments</button>}
    </div>}
    {view === "judgments" && corpus ? <PrecedentSearch corpus={corpus}/> : view === "passages" && enabled ? <PassageSearch/> : <DocumentSearch/>}
  </div>;
}
export const Search = SearchPage;