import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ArrowLeft, ArrowUpRight, BookOpen, Plus } from "lucide-react";
import { EditorialState, EditorialStatus, PageHeading } from "../../components/molecules/Editorial";
import { useAuth } from "../../services/AuthContext";
import { documentsApi } from "../../services/documentsApi";
import { ApiError } from "../../services/http";
import { mattersApi, type Conflict, type Conflicts, type Matter, type Review, type SourceRef, type Timeline } from "../../services/mattersApi";
import type { LegalDocument } from "../../types";
import "./matters.css";

const STATUS = { ready: "Processed", processing: "Processing", uploaded: "In Queue", failed: "Failed" } as const;
const plural = (count: number, one: string, many = one + "s") => `${count} ${count === 1 ? one : many}`;
const eventDate = (iso: string, precision: "day" | "month") => new Date(iso + (precision === "month" ? "-01" : "") + "T00:00:00")
  .toLocaleDateString("en-IN", precision === "month" ? { month: "long", year: "numeric" } : { day: "numeric", month: "long", year: "numeric" });

function Source({ source }: { source: SourceRef }) {
  return <div className="lx-evidence">
    <blockquote>{source.quote}</blockquote>
    <a className="lx-link" href={documentsApi.getFileUrl(source.documentId) + "#page=" + source.page} target="_blank" rel="noopener noreferrer">{source.documentTitle} · p. {source.page} <ArrowUpRight size={13}/></a>
    {source.ocr && <span className="lx-meta"> Read from a scan: check the original</span>}
  </div>;
}
/** Loads one analysis view and reloads it when the matter's documents change. */
function useAnalysis<T>(load: (signal: AbortSignal) => Promise<T>) {
  const [value, setValue] = useState<T>();
  const [failed, setFailed] = useState("");
  const [revision, refresh] = useState(0);
  useEffect(() => {
    const abort = new AbortController(); setFailed("");
    load(abort.signal).then(result => { if (!abort.signal.aborted) setValue(result); })
      .catch(error => { if (!abort.signal.aborted) setFailed(error instanceof ApiError && [409, 413, 503].includes(error.status) ? error.message : "Please try again."); });
    return () => abort.abort();
  }, [load, revision]);
  return { value, setValue, failed, retry: () => { setValue(undefined); refresh(n => n + 1); } };
}
function Unread({ waiting, failed, unreadPages }: { waiting: number; failed: number; unreadPages: number }) {
  return <>
    {waiting > 0 && <p className="lx-passage-notice" role="status">{plural(waiting, "document is", "documents are")} still being read and not included here.</p>}
    {failed > 0 && <p className="lx-passage-notice" role="status">{plural(failed, "document")} could not be read and {failed === 1 ? "is" : "are"} not included. Open the original, or upload a clearer copy.</p>}
    {unreadPages > 0 && <p className="lx-passage-notice" role="status">{plural(unreadPages, "page")} could not be read and {unreadPages === 1 ? "is" : "are"} not included. Check the originals.</p>}
  </>;
}
const Loading = ({ failed, retry }: { failed: string; retry: () => void }) => failed
  ? <EditorialState type="error" title="Could not read the matter" description={failed} action={<button className="lx-button" onClick={retry}>Try again</button>}/>
  : <EditorialState type="loading" title="Reading the documents"/>;

function TimelineView({ matterId }: { matterId: string }) {
  const { value, failed, retry } = useAnalysis<Timeline>(useCallback(signal => mattersApi.timeline(matterId, signal), [matterId]));
  const [label, setLabel] = useState("");
  const [person, setPerson] = useState("");
  const options = useMemo(() => ({
    labels: [...new Set(value?.events.map(event => event.label))].sort(),
    people: [...new Set(value?.events.flatMap(event => event.people))].sort(),
  }), [value]);
  if (!value) return <Loading failed={failed} retry={retry}/>;
  const events = value.events.filter(event => (!label || event.label === label) && (!person || event.people.includes(person)));
  return <section className="space-y-4" aria-label="Timeline">
    <Unread waiting={value.waiting} failed={value.failed} unreadPages={value.unreadPages}/>
    {!value.events.length ? <EditorialState type="empty" title="No dates found" description={value.analysed ? "The readable documents contain no recognisable dates." : "Add documents to build the timeline."}/> : <>
      <div className="lx-filter-row">
        <select className="lx-input" aria-label="Type of event" value={label} onChange={event => setLabel(event.target.value)}><option value="">All events</option>{options.labels.map(item => <option key={item}>{item}</option>)}</select>
        <select className="lx-input" aria-label="Person or party" value={person} onChange={event => setPerson(event.target.value)}><option value="">Everyone</option>{options.people.map(item => <option key={item}>{item}</option>)}</select>
        <span className="lx-meta" role="status">{plural(events.length, "event")} from {plural(value.analysed, "document")}</span>
      </div>
      <p className="lx-passage-verify"><BookOpen size={15} aria-hidden="true"/> Built from dates printed in the records. Labels are automatic: read the quote before relying on one.</p>
      {events.length ? <ol className="lx-timeline">{events.map(event => <li key={event.id}>
        <time dateTime={event.date}>{eventDate(event.date, event.precision)}</time>
        <div><div className="lx-timeline-label">{event.label}{event.people.length > 0 && <span className="lx-meta"> · {event.people.join(", ")}</span>}</div>
          <Source source={event.sources[0]}/>
          {event.sources.length > 1 && <details className="lx-disclosure"><summary>Also in {plural(event.sources.length - 1, "other place")}</summary>{event.sources.slice(1).map(source => <Source key={source.documentId + source.page + source.start} source={source}/>)}</details>}
        </div>
      </li>)}</ol> : <EditorialState type="empty" title="No events match these filters"/>}
    </>}
  </section>;
}

function ConflictCard({ conflict, canReview, onReview }: { conflict: Conflict; canReview: boolean; onReview: (state: Review) => void }) {
  return <article className="lx-brief-card">
    <div className="lx-passage-top"><h3>{conflict.label}</h3><span className="lx-passage-tag">{conflict.review === "confirmed" ? "Confirmed" : conflict.review === "dismissed" ? "Dismissed" : conflict.strength === "strong" ? "Close match" : "Possible"}</span></div>
    <p>{conflict.note}</p>
    <div className="lx-conflict-sides">{conflict.sides.map(side => <div key={side.value}>
      <strong>{side.value}</strong>{side.sources.map(source => <Source key={source.documentId + source.page + source.start} source={source}/>)}
    </div>)}</div>
    {canReview && <div className="lx-form-actions">{conflict.review === "open"
      ? <><button className="lx-button" onClick={() => onReview("confirmed")}>Real conflict</button><button className="lx-button" onClick={() => onReview("dismissed")}>Not a conflict</button></>
      : <button className="lx-button" onClick={() => onReview("open")}>Reopen</button>}</div>}
  </article>;
}
function ConflictsView({ matterId }: { matterId: string }) {
  const { user } = useAuth();
  const { value, setValue, failed, retry } = useAnalysis<Conflicts>(useCallback(signal => mattersApi.conflicts(matterId, signal), [matterId]));
  const [saveFailed, setSaveFailed] = useState<"stale" | "unknown" | "failed" | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [showDismissed, setShowDismissed] = useState(false);
  if (!value) return <Loading failed={failed} retry={retry}/>;
  async function review(id: string, state: Review, revision: string) {
    if (savingRef.current || saveFailed === "stale" || saveFailed === "unknown") return;
    savingRef.current = true;
    setSaving(true);
    setSaveFailed(null);
    try {
      await mattersApi.review(matterId, id, state, revision);
      setValue(current => current && { ...current, conflicts: current.conflicts.map(item => item.id === id ? { ...item, review: state } : item) });
    } catch (error) {
      if (error instanceof ApiError && [404, 409].includes(error.status)) setSaveFailed("stale");
      else if (error instanceof ApiError && [400, 401, 403, 413].includes(error.status)) setSaveFailed("failed");
      else setSaveFailed("unknown"); // transport failure or server timeout: COMMIT may have succeeded
    } finally { savingRef.current = false; setSaving(false); }
  }
  const active = value.conflicts.filter(item => item.review !== "dismissed"), dismissed = value.conflicts.filter(item => item.review === "dismissed");
  const card = (conflict: Conflict) => <ConflictCard key={conflict.id} conflict={conflict} canReview={user?.role !== "staff" && !saving && saveFailed !== "stale" && saveFailed !== "unknown"} onReview={state => { void review(conflict.id, state, value.revision); }}/>;
  return <section className="space-y-4" aria-label="Inconsistencies">
    <Unread waiting={value.waiting} failed={value.failed} unreadPages={value.unreadPages}/>
    {saveFailed === "failed" && <p className="lx-error-inline" role="alert">Your decision was not saved. Try again.</p>}
    {saveFailed === "unknown" && <div role="alert" className="lx-error-inline"><p>Could not confirm your decision. Refresh findings before trying again.</p><button className="lx-button" onClick={() => { setSaveFailed(null); retry(); }}>Refresh findings</button></div>}
    {saveFailed === "stale" && <div role="alert" className="lx-error-inline"><p>The finding is no longer current. Your decision was not saved.</p><button className="lx-button" onClick={() => { setSaveFailed(null); retry(); }}>Refresh findings</button></div>}
    {active.length > 0 && <p className="lx-meta" role="status">{plural(active.length, "possible conflict")} across {plural(value.analysed, "document")}</p>}
    {active.map(card)}
    {!active.length && <EditorialState type="empty" title={value.analysed < 2 ? "Add at least two readable documents" : "No conflicts found"} description={value.analysed < 2 ? "Records are compared with each other." : "This check can miss things. It does not prove the records agree."}/>}
    {dismissed.length > 0 && <button className="lx-link" aria-expanded={showDismissed} onClick={() => setShowDismissed(value => !value)}>{showDismissed ? "Hide" : "Show"} {dismissed.length} dismissed</button>}
    {showDismissed && dismissed.map(card)}
  </section>;
}

function DocumentsView({ matter, onChange }: { matter: Matter; onChange: (update: (matter: Matter) => Matter) => void }) {
  const [available, setAvailable] = useState<LegalDocument[]>();
  const [chosen, setChosen] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function run(work: () => Promise<void>, message: string) {
    setBusy(true); setError("");
    try { await work(); } catch (failure) { setError(failure instanceof ApiError && failure.status === 409 ? failure.message : message); }
    setBusy(false);
  }
  const included = new Set(matter.documents.map(item => item.id));
  const others = available?.filter(item => !included.has(item.id));
  return <section className="space-y-4" aria-label="Documents">
    {error && <p className="lx-error-inline" role="alert">{error}</p>}
    {!matter.documents.length && !available && <EditorialState type="empty" title="No documents in this matter" description="Add records already in your repository."/>}
    {matter.documents.map(item => <article key={item.id} className="lx-brief-card lx-matter-document">
      <div><h3><Link to={"/documents/" + item.id}>{item.title}</Link></h3><EditorialStatus status={STATUS[item.status]}/></div>
      <button className="lx-link" disabled={busy} onClick={() => run(async () => { await mattersApi.removeDocument(matter.id, item.id); onChange(current => ({ ...current, documents: current.documents.filter(other => other.id !== item.id) })); }, "The document was not removed. Try again.")}>Remove from matter</button>
    </article>)}
    {!available ? <button className="lx-button" disabled={busy} onClick={() => run(async () => setAvailable(await documentsApi.getDocuments()), "Your repository could not be loaded. Try again.")}><Plus size={16}/> Add documents</button>
      : <div className="lx-panel lx-panel-padded lx-form">
        {others!.length ? <fieldset className="lx-matter-picker"><legend>Choose from your repository</legend>{others!.map(item => <label key={item.id}><input type="checkbox" checked={chosen.includes(item.id)} onChange={event => setChosen(list => event.target.checked ? [...list, item.id] : list.filter(id => id !== item.id))}/> <span>{item.title || item.filename}</span></label>)}</fieldset>
          : <p className="lx-meta">{available.length ? "Every document is already in this matter." : "Your repository is empty."} <Link className="lx-link" to="/upload">Upload {available.length ? "another" : "a document"}</Link></p>}
        <div className="lx-form-actions"><button className="lx-button lx-button-primary" disabled={busy || !chosen.length} onClick={() => run(async () => { const updated = await mattersApi.addDocuments(matter.id, chosen); onChange(() => updated); setChosen([]); setAvailable(undefined); }, "The documents were not added. Try again.")}>Add {chosen.length || ""} to matter</button><button className="lx-button" onClick={() => { setChosen([]); setAvailable(undefined); }}>Cancel</button></div>
      </div>}
  </section>;
}

const VIEWS = [["documents", "Documents"], ["timeline", "Timeline"], ["conflicts", "Inconsistencies"]] as const;
/** Each matter gets its own page instance, so a reply that arrives after moving on has nothing left to change. */
export function MatterPage() {
  const { id = "" } = useParams();
  return <OpenMatter key={id} id={id}/>;
}
function OpenMatter({ id }: { id: string }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [matter, setMatter] = useState<Matter>();
  const [state, setState] = useState<"loading" | "ready" | "missing" | "error">("loading");
  const [revision, refresh] = useState(0);
  const [removing, setRemoving] = useState<"no" | "ask" | "failed">("no");
  const view = VIEWS.find(([key]) => key === params.get("view"))?.[0] ?? "documents";
  useEffect(() => {
    const abort = new AbortController(); setState("loading");
    mattersApi.get(id, abort.signal).then(value => { if (!abort.signal.aborted) { setMatter(value); setState("ready"); } }).catch(error => { if (!abort.signal.aborted) setState(error instanceof ApiError && error.status === 404 ? "missing" : "error"); });
    return () => abort.abort();
  }, [id, revision]);
  const pending = matter?.documents.some(item => item.status === "uploaded" || item.status === "processing");
  // One refresh at a time, dropped if the matter changes first: a slow reply must not undo a newer change.
  useEffect(() => {
    if (!pending) return;
    const abort = new AbortController();
    let timer = window.setTimeout(function refreshStatus() {
      mattersApi.get(id, abort.signal).then(value => { if (!abort.signal.aborted) setMatter(value); })
        .catch(() => { if (!abort.signal.aborted) timer = window.setTimeout(refreshStatus, 5000); });
    }, 5000);
    return () => { abort.abort(); window.clearTimeout(timer); };
  }, [id, pending, matter]);
  const open = useRef(true);
  useEffect(() => { open.current = true; return () => { open.current = false; }; }, []);
  if (state !== "ready" || !matter) return <div className="lx-page lx-page-narrow">{state === "loading" ? <EditorialState type="loading" title="Opening matter"/>
    : <EditorialState type="error" title={state === "missing" ? "Matter not found" : "Could not open the matter"} action={<div className="lx-form-actions"><Link className="lx-button" to="/matters">All matters</Link>{state === "error" && <button className="lx-button" onClick={() => refresh(n => n + 1)}>Try again</button>}</div>}/>}</div>;
  // Remount analysis whenever the readable set changes.
  const evidence = matter.id + matter.documents.map(item => item.id + item.status).join();
  return <div className="lx-page lx-page-narrow">
    <Link className="lx-link" to="/matters"><ArrowLeft size={14}/> Matters</Link>
    <PageHeading kicker="Matter" title={matter.title} description={[matter.caseNumber, matter.courtName].filter(Boolean).join(" · ") || undefined}/>
    <div className="lx-search-view" role="group" aria-label="Matter view">{VIEWS.map(([key, name]) => <button key={key} type="button" className={view === key ? "is-active" : ""} aria-pressed={view === key} onClick={() => setParams(key === "documents" ? {} : { view: key }, { replace: true })}>{name}</button>)}</div>
    <div className="lx-section">{view === "timeline" ? <TimelineView key={evidence} matterId={matter.id}/> : view === "conflicts" ? <ConflictsView key={evidence} matterId={matter.id}/> : <DocumentsView matter={matter} onChange={update => setMatter(current => current && update(current))}/>}</div>
    {view === "documents" && user?.role !== "staff" && <div className="lx-notice">{removing === "no" ? <button className="lx-link" onClick={() => setRemoving("ask")}>Delete matter</button> : <>
      <p role="alert">{removing === "failed" ? "The matter was not deleted. Try again." : "Delete this matter and its conflict decisions? The documents stay in your repository."}</p>
      <div className="lx-form-actions"><button className="lx-button" onClick={() => mattersApi.remove(matter.id).then(() => { if (open.current) navigate("/matters", { replace: true }); }).catch(() => setRemoving("failed"))}>Delete matter</button><button className="lx-button" onClick={() => setRemoving("no")}>Keep</button></div></>}</div>}
  </div>;
}
