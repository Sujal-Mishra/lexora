import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowUpRight, Plus, ArrowRight } from "lucide-react";
import { documentsApi } from "../../services/documentsApi";
import { summariesApi, type StoredSummary } from "../../services/summariesApi";
import type { LegalDocument } from "../../types";
import { DocumentLedger } from "../../components/organisms/DocumentLedger";
import { PageHeading, SectionHeading, EditorialState } from "../../components/molecules/Editorial";
export function DashboardPage(){
 const [docs,setDocs]=useState<LegalDocument[]>([]);const [briefs,setBriefs]=useState<StoredSummary[]>([]);const [docsState,setDocsState]=useState("loading");const [briefState,setBriefState]=useState("loading");const [revision,refresh]=useState(0);const navigate=useNavigate();
 useEffect(()=>{let current=true;setDocsState("loading");setBriefState("loading");documentsApi.getDocuments().then(x=>{if(current){setDocs(x);setDocsState("ready")}}).catch(()=>{if(current)setDocsState("error")});summariesApi.getAllSummaries().then(x=>{if(current){setBriefs(x);setBriefState("ready")}}).catch(()=>{if(current)setBriefState("error")});return()=>{current=false}},[revision]);
 const upload=<Link to="/upload" className="lx-button lx-button-primary"><Plus size={16}/> Upload document</Link>;
 const metrics=[{label:"Documents",count:docsState==="ready"?docs.length:"—"},{label:"Processed",count:docsState==="ready"?docs.filter(x=>x.status==="Processed").length:"—"},{label:"Intelligence briefs",count:briefState==="ready"?briefs.length:"—"}];
 return <div className="lx-page"><PageHeading kicker="Your chambers" title="The workspace." description="Review recent documents and pick up the work that matters." action={upload}/>
 <div className="lx-metrics">{metrics.map(x=><div key={x.label} className="lx-metric"><strong>{x.count}</strong><span>{x.label}</span></div>)}</div>
 <section className="lx-section"><SectionHeading title="Recent documents" action={<Link className="lx-link" to="/documents">View repository <ArrowRight size={14}/></Link>}/>
 {docsState==="loading"?<EditorialState type="loading" title="Loading documents"/>:docsState==="error"?<EditorialState type="error" title="Could not load documents" action={<button className="lx-button" onClick={()=>refresh(n=>n+1)}>Try again</button>}/>:docs.length===0?<EditorialState type="empty" title="Your repository is empty" description="Upload a legal document to begin." action={upload}/>:<DocumentLedger documents={docs.slice(0,4)} onSelectDocument={id=>navigate("/documents/"+id)} onReviewBrief={id=>navigate("/summary/"+id)}/>}</section>
 <section className="lx-section"><SectionHeading title="Recent intelligence briefs" description="Extracted insights, ready for your review." action={<Link className="lx-link" to="/summary">All briefs <ArrowRight size={14}/></Link>}/>
 {briefState==="loading"?<EditorialState type="loading" title="Loading briefs"/>:briefState==="error"?<EditorialState type="error" title="Could not load briefs" action={<button className="lx-button" onClick={()=>refresh(n=>n+1)}>Try again</button>}/>:briefs.length===0?<EditorialState type="empty" title="No briefs yet" description="They will appear here once a document brief is available."/>:<div className="lx-grid-2">{briefs.slice(0,2).map(x=><article key={x.id} className="lx-brief-card"><span className="lx-meta">{new Date(x.generatedAt).toLocaleDateString()}</span><h3>{x.title}</h3><p className="line-clamp-2">{x.executiveSummary||x.summaryText}</p><Link to={"/summary/"+x.documentId} className="lx-link">Read brief <ArrowUpRight size={13}/></Link></article>)}</div>}</section></div>;
}
export const Dashboard=DashboardPage;