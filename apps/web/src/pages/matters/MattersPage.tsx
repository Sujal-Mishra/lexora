import { FormEvent, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowUpRight, Plus } from "lucide-react";
import { EditorialState, PageHeading } from "../../components/molecules/Editorial";
import { mattersApi, type MatterSummary } from "../../services/mattersApi";

function NewMatter({ onCancel }: { onCancel: () => void }) {
  const navigate = useNavigate();
  const [title, setTitle] = useState("");
  const [caseNumber, setCaseNumber] = useState("");
  const [courtName, setCourtName] = useState("");
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true); setFailed(false);
    try { navigate("/matters/" + (await mattersApi.create({ title: title.trim(), caseNumber, courtName })).id); }
    catch { setFailed(true); setSaving(false); }
  }
  return <form className="lx-panel lx-panel-padded lx-form" onSubmit={save}>
    <label className="lx-field">Matter name<input className="lx-input" autoFocus required maxLength={300} placeholder="Sharma v. State" value={title} onChange={event => setTitle(event.target.value)}/></label>
    <label className="lx-field">Case number (optional)<input className="lx-input" maxLength={150} value={caseNumber} onChange={event => setCaseNumber(event.target.value)}/></label>
    <label className="lx-field">Court (optional)<input className="lx-input" maxLength={255} value={courtName} onChange={event => setCourtName(event.target.value)}/></label>
    {failed && <p className="lx-error-inline" role="alert">The matter could not be created. Try again.</p>}
    <div className="lx-form-actions"><button className="lx-button lx-button-primary" disabled={saving || !title.trim()}>{saving ? "Creating…" : "Create matter"}</button><button type="button" className="lx-button" onClick={onCancel}>Cancel</button></div>
  </form>;
}
export function MattersPage() {
  const [matters, setMatters] = useState<MatterSummary[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [revision, refresh] = useState(0);
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    const abort = new AbortController(); setState("loading");
    mattersApi.list(abort.signal).then(value => { setMatters(value); setState("ready"); }).catch(() => { if (!abort.signal.aborted) setState("error"); });
    return () => abort.abort();
  }, [revision]);
  const start = <button className="lx-button lx-button-primary" onClick={() => setCreating(true)}><Plus size={16}/> New matter</button>;
  return <div className="lx-page lx-page-narrow">
    <PageHeading kicker="Case files" title="Matters." description="Group a case's documents to build its timeline and check the records against each other." action={creating ? undefined : start}/>
    <section className="lx-section space-y-4">
      {creating && <NewMatter onCancel={() => setCreating(false)}/>}
      {state === "loading" && <EditorialState type="loading" title="Loading matters"/>}
      {state === "error" && <EditorialState type="error" title="Could not load matters" action={<button className="lx-button" onClick={() => refresh(n => n + 1)}>Try again</button>}/>}
      {state === "ready" && !matters.length && !creating && <EditorialState type="empty" title="No matters yet" description="Create one, then add the documents that belong to it."/>}
      {state === "ready" && matters.map(matter => <article key={matter.id} className="lx-brief-card">
        <span className="lx-meta">{[matter.caseNumber, matter.courtName, matter.documents + (matter.documents === 1 ? " document" : " documents")].filter(Boolean).join(" · ")}</span>
        <h3><Link to={"/matters/" + matter.id}>{matter.title}</Link></h3>
        <Link className="lx-link" to={"/matters/" + matter.id}>Open matter <ArrowUpRight size={13}/></Link>
      </article>)}
    </section>
  </div>;
}
