import { FormEvent, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight, BookOpen, ChevronDown, LockKeyhole, Search as SearchIcon } from "lucide-react";
import { EditorialState } from "../../components/molecules/Editorial";
import { documentsApi } from "../../services/documentsApi";
import { ApiError } from "../../services/http";
import { retrievalApi, type PassageContext, type PassageHit, type PassageResults, type RetrievalMode, type SourceSpan } from "../../services/retrievalApi";
import type { LegalDocument } from "../../types";

function pageLabel(spans: SourceSpan[]) {
  const pages = [...new Set(spans.map(span => span.page))];
  return (pages.length === 1 ? "Page " : "Pages ") + pages.join(", ");
}
function SourceSpans({ spans }: { spans: SourceSpan[] }) {
  return <details className="lx-passage-spans">
    <summary>Source coordinates</summary>
    <p>Exact text offsets in the saved extraction (UTF-16, end excluded).</p>
    <ul>{spans.map((span, index) => <li key={index}>Page {span.page} · {span.start}–{span.end}</li>)}</ul>
  </details>;
}
function PassageCard({ hit }: { hit: PassageHit }) {
  const request = useRef<AbortController>();
  const [open, setOpen] = useState(false);
  const [context, setContext] = useState<PassageContext>();
  const [state, setState] = useState<"idle" | "loading" | "ready" | "error" | "stale">("idle");
  useEffect(() => () => request.current?.abort(), []);
  async function toggle() {
    if (open) {
      request.current?.abort(); setOpen(false); setContext(undefined); setState("idle");
      return;
    }
    request.current?.abort();
    const abort = new AbortController(); request.current = abort;
    setOpen(true); setContext(undefined); setState("loading");
    try {
      const value = await retrievalApi.context(hit.id, abort.signal);
      if (abort.signal.aborted) return;
      if (value.id !== hit.id || value.sourceRevision !== hit.sourceRevision) { setState("stale"); return; }
      setContext(value); setState("ready");
    } catch (error) {
      if (!abort.signal.aborted) setState(error instanceof ApiError && error.status === 404 ? "stale" : "error");
    }
  }
  const headings = Array.isArray(hit.headings) ? hit.headings.filter(item => item.text.trim() !== hit.text.trim()) : [];
  return <article className="lx-brief-card lx-passage-card">
    <div className="lx-passage-top">
      <span className="lx-meta">{pageLabel(hit.spans)} · Private document</span>
      {hit.rank.exactRank !== null && <span className="lx-passage-tag">Exact legal identifier</span>}
    </div>
    <h3><Link to={"/documents/" + encodeURIComponent(hit.documentId)}>{hit.title || "Untitled document"}</Link></h3>
    {headings.length > 0 && <div className="lx-passage-heading">{headings.map(item => item.text).join(" / ")}</div>}
    <blockquote className="lx-passage-excerpt">{hit.text}</blockquote>
    <div className="lx-passage-actions">
       <button className="lx-link lx-passage-context-toggle" type="button" aria-expanded={open} aria-controls={"context-"+hit.id} onClick={toggle}>
         <ChevronDown size={15} className={open ? "is-open" : ""} aria-hidden="true"/>{open ? "Hide context" : "Read surrounding context"}
       </button>
       <Link className="lx-link" to={"/documents/" + encodeURIComponent(hit.documentId)}>Open document <ArrowUpRight size={13}/></Link>
       {hit.spans.length > 0 && <a className="lx-link" href={documentsApi.getFileUrl(hit.documentId)+"#page="+hit.spans[0].page} target="_blank" rel="noopener noreferrer">Original · p. {hit.spans[0].page} <ArrowUpRight size={13}/></a>}
    </div>
    <SourceSpans spans={hit.spans}/>
    {open && <div id={"context-"+hit.id} className="lx-passage-context">
      {state === "loading" && <p role="status">Loading verified source context…</p>}
      {state === "stale" && <p role="alert">This extraction has changed or is no longer available. Search again for current passages.</p>}
      {state === "error" && <p role="alert">Context could not be loaded. Close and try again.</p>}
      {state === "ready" && context && <>
        <div className="lx-meta">{context.context.completeParent ? "Surrounding source" : "Exact passage only"} · {pageLabel(context.context.spans)}</div>
        <blockquote className="lx-passage-excerpt">{context.context.text}</blockquote>
        {!context.context.completeParent && <p>Full section exceeds the context limit. Open the original to read more.</p>}
        <SourceSpans spans={context.context.spans}/>
      </>}
    </div>}
  </article>;
}
type SearchState = "idle" | "loading" | "ready" | "error";
export function PassageSearch() {
  const [mode, setMode] = useState<RetrievalMode>("hybrid");
  const [query, setQuery] = useState("");
  const [documentId, setDocumentId] = useState("");
  const [documents, setDocuments] = useState<LegalDocument[]>([]);
  const [scopeFailed, setScopeFailed] = useState(false);
  const [state, setState] = useState<SearchState>("idle");
  const [error, setError] = useState("");
  const [canRetryExact, setCanRetryExact] = useState(false);
  const [result, setResult] = useState<PassageResults>();
  const request = useRef<AbortController>();
  useEffect(() => {
    const abort = new AbortController();
    documentsApi.getDocuments(abort.signal).then(values => {
      if (!abort.signal.aborted) setDocuments(values.filter(item => item.status === "Processed"));
    }).catch(() => { if (!abort.signal.aborted) setScopeFailed(true); });
    return () => { abort.abort(); request.current?.abort(); };
  }, []);
  function clearResults() {
    request.current?.abort(); setResult(undefined); setError(""); setCanRetryExact(false); setState("idle");
  }
  async function search(event?: FormEvent, requestedMode: RetrievalMode = mode) {
    event?.preventDefault();
    const submitted = query.trim();
    if (!submitted || submitted.length > 1000) return;
    request.current?.abort();
    const abort = new AbortController(); request.current = abort;
    setMode(requestedMode); setResult(undefined); setState("loading"); setError(""); setCanRetryExact(false);
    try {
      const value = await retrievalApi.search(submitted, requestedMode, documentId, abort.signal);
      if (!abort.signal.aborted) { setResult(value); setState("ready"); }
    } catch (failure) {
      if (abort.signal.aborted) return;
      const status = failure instanceof ApiError ? failure.status : 0;
      setCanRetryExact(status === 503 && requestedMode === "hybrid" &&
        failure instanceof ApiError && failure.message === "Local semantic model unavailable");
      setError(status === 503
        ? requestedMode === "hybrid" ? "Meaning-based search is unavailable. Choose Exact words to try keyword passage search." : "Passage search is temporarily unavailable. Try Documents search."
        : status === 400 ? "Try a shorter or more specific phrase or legal identifier." : "The search could not be completed. Please try again.");
      setState("error");
    }
  }
  return <div className="lx-search-content">
    <section className="lx-private-search">
      <div className="lx-private-caption"><LockKeyhole size={14} aria-hidden="true"/> Private chambers material only</div>
      <h2>Find the passage. Keep its source.</h2>
      <form onSubmit={search} className="lx-private-search-form">
        <label className="lx-search-input"><SearchIcon size={21} aria-hidden="true"/><input aria-label="Search private document passages" placeholder="Ask a question or enter a citation…" value={query} maxLength={1000} onChange={event => {clearResults(); setQuery(event.target.value);}}/></label>
        <button className="lx-button lx-button-primary" type="submit" disabled={!query.trim() || state === "loading"}>Search passages</button>
        <fieldset className="lx-search-method"><legend className="sr-only">Search method</legend>
          <button type="button" aria-pressed={mode === "hybrid"} className={"lx-chip"+(mode === "hybrid" ? " is-active" : "")} onClick={() => {clearResults();setMode("hybrid");}}>Meaning + words</button>
          <button type="button" aria-pressed={mode === "lexical"} className={"lx-chip"+(mode === "lexical" ? " is-active" : "")} onClick={() => {clearResults();setMode("lexical");}}>Exact words</button>
        </fieldset>
        <label className="lx-search-scope"><span>Source</span><select aria-label="Limit search to a document" value={documentId} onChange={event => {clearResults();setDocumentId(event.target.value);}}><option value="">All indexed documents</option>{documents.map(doc => <option key={doc.id} value={doc.id}>{doc.title || doc.filename}</option>)}</select></label>
      </form>
      <p>Search by idea, phrase or legal citation in English or Hindi. Results quote extracted source passages rather than generating legal advice.</p>
      {scopeFailed && <p role="status">Document filters are unavailable; you can still search all indexed documents.</p>}
    </section>
    {state === "idle" && <EditorialState type="empty" title="Begin with a question or citation." description="Search results will show the exact extracted wording and its original page references."/>}
    {state === "loading" && <EditorialState type="loading" title="Searching your indexed documents." description="Meaning-based search may take a moment on a cold model."/>}
    {state === "error" && <EditorialState type="error" title="Search could not be completed" description={error} action={<div className="lx-form-actions">
      {canRetryExact && <button className="lx-button lx-button-primary" type="button" onClick={() => search(undefined, "lexical")}>Search exact words instead</button>}
      <button className="lx-button" type="button" onClick={() => search()}>Try again</button>
    </div>}/>}
    {state === "ready" && result && <section aria-label="Matching passages" className="lx-passage-results">
      <div className="lx-passage-results-head" role="status">
        <div><h2>{result.results.length} matching {result.results.length === 1 ? "passage" : "passages"}</h2><span>{result.mode === "hybrid" ? "Meaning + words" : "Exact words"} · {result.indexedDocuments} indexed {result.indexedDocuments === 1 ? "document" : "documents"}</span></div>
        {result.mode === "hybrid" && <span>{result.semanticIndexedDocuments} meaning-indexed</span>}
      </div>
      {result.requestedMode === "hybrid" && result.mode !== "hybrid" && <p className="lx-passage-notice" role="status">Meaning-based index unavailable for this scope. These results use exact-word matching only.</p>}
      {result.mode === "hybrid" && result.semanticIndexedDocuments < result.indexedDocuments && <p className="lx-passage-notice">Some documents are only searchable by words until compatible meaning indexes are ready.</p>}
      {result.pendingDocuments > 0 && <p className="lx-passage-notice" role="status">{result.pendingDocuments} extracted {result.pendingDocuments === 1 ? "document is" : "documents are"} not indexed yet. Results are limited to available indexes.</p>}
      {!result.results.length && <EditorialState type="empty" title={result.indexedDocuments ? "No matching passages" : "No indexed documents in this scope"} description={result.indexedDocuments ? "Try other wording or search all indexed documents." : "Documents must finish extraction and indexing before passage search. Check the repository for their progress."} action={result.indexedDocuments ? undefined : <Link className="lx-button" to="/documents">Open repository</Link>}/>}
      {result.results.length > 0 && <p className="lx-passage-verify"><BookOpen size={15} aria-hidden="true"/> Extracted wording may contain OCR errors. Check the original page before citing.</p>}
      {result.results.map(hit => <PassageCard key={hit.id + hit.sourceRevision} hit={hit}/>)}
    </section>}
  </div>;
}