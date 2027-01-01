import { FormEvent, useEffect, useRef, useState } from "react";
import { ArrowUpRight, BookOpen, Scale, Search as SearchIcon } from "lucide-react";
import { EditorialState } from "../../components/molecules/Editorial";
import { ApiError } from "../../services/http";
import { precedentsApi, type PrecedentCorpus, type PrecedentHit, type PrecedentMode } from "../../services/precedentsApi";

const day = (iso: string) => new Date(iso + "T00:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" });

/** Passages arrive ranked; keep that order but show each judgment once. */
function byJudgment(hits: PrecedentHit[]) {
  const groups = new Map<string, PrecedentHit[]>();
  for (const hit of hits) groups.set(hit.caseKey, [...(groups.get(hit.caseKey) ?? []), hit]);
  return [...groups.values()];
}
function Passage({ hit }: { hit: PrecedentHit }) {
  const page = hit.spans[0]?.page;
  return <div>
    <blockquote className="lx-passage-excerpt">{hit.text}</blockquote>
    {page && <a className="lx-link" href={hit.source.url + "#page=" + page} target="_blank" rel="noopener noreferrer">Read in judgment · PDF p. {page} <ArrowUpRight size={13}/></a>}
  </div>;
}
function JudgmentCard({ hits }: { hits: PrecedentHit[] }) {
  const [first, ...rest] = hits;
  return <article className="lx-brief-card lx-passage-card">
    <div className="lx-passage-top">
      <span className="lx-meta">{first.neutralCitation} · {day(first.decisionDate)}</span>
      {hits.some(hit => hit.rank.exact) && <span className="lx-passage-tag">Matches cited provision or case</span>}
    </div>
    <h3>{first.title}</h3>
    <div className="lx-passage-heading">{[first.court, first.caseId !== first.neutralCitation && first.caseId, first.reporterCitation, first.bench].filter(Boolean).join(" · ")}</div>
    <Passage hit={first}/>
    {rest.length > 0 && <details className="lx-disclosure"><summary>{rest.length} more matching {rest.length === 1 ? "passage" : "passages"}</summary><div className="space-y-4">{rest.map(hit => <Passage key={hit.id} hit={hit}/>)}</div></details>}
  </article>;
}

export function PrecedentSearch({ corpus }: { corpus: PrecedentCorpus }) {
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<PrecedentMode>("hybrid");
  const [citation, setCitation] = useState("");
  const [year, setYear] = useState("");
  const [state, setState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [error, setError] = useState("");
  const [hits, setHits] = useState<PrecedentHit[]>([]);
  const [meaningOnly, setMeaningOnly] = useState(false);
  const request = useRef<AbortController>();
  useEffect(() => () => request.current?.abort(), []);
  const clear = () => { request.current?.abort(); setState("idle"); setHits([]); setMeaningOnly(false); };
  async function search(event?: FormEvent) {
    event?.preventDefault();
    if (!query.trim() && !citation.trim()) return;
    request.current?.abort();
    const abort = new AbortController(); request.current = abort;
    setState("loading");
    try {
      const value = await precedentsApi.search(query.trim() || citation.trim(), query.trim() ? mode : "lexical", {
        year: year ? Number(year) : undefined,
        citation: citation.trim() || undefined,
      }, abort.signal);
      if (!abort.signal.aborted) { setHits(value.results); setMeaningOnly(value.meaningOnly); setState("ready"); }
    } catch (failure) {
      if (abort.signal.aborted) return;
      setError(failure instanceof ApiError && failure.status === 503 && mode !== "lexical" && Boolean(query.trim())
        ? "Meaning-based search is unavailable. Try Exact words." : failure instanceof ApiError && failure.status === 400
        ? "Try a shorter question." : "Please try again.");
      setState("error");
    }
  }
  const years = corpus.fromYear && corpus.toYear ? Array.from({ length: corpus.toYear - corpus.fromYear + 1 }, (_, i) => corpus.toYear! - i) : [];
  const groups = byJudgment(hits);
  return <div className="lx-search-content">
    <section className="lx-private-search">
      <div className="lx-private-caption"><Scale size={14} aria-hidden="true"/> Public Supreme Court judgments</div>
      <h2>Find what the Court has said.</h2>
      <form onSubmit={search} className="lx-private-search-form">
        <label className="lx-search-input"><SearchIcon size={21} aria-hidden="true"/><input aria-label="Search Supreme Court judgments" placeholder="Describe the legal issue, or enter a section or citation…" value={query} maxLength={1000} onChange={event => { clear(); setQuery(event.target.value); }}/></label>
        <button className="lx-button lx-button-primary" type="submit" disabled={(!query.trim() && !citation.trim()) || state === "loading"}>Search judgments</button>
        <fieldset className="lx-search-method"><legend className="sr-only">Search method</legend>
          {([["hybrid", "Best match"], ["semantic", "Meaning"], ["lexical", "Exact words"]] as const).map(([value, label]) =>
            <button key={value} type="button" aria-pressed={mode === value} className={"lx-chip" + (mode === value ? " is-active" : "")} onClick={() => { clear(); setMode(value); }}>{label}</button>)}
        </fieldset>
        <label className="lx-search-scope"><span>Decided in</span><select aria-label="Limit to a year" value={year} onChange={event => { clear(); setYear(event.target.value); }}><option value="">Any year</option>{years.map(value => <option key={value}>{value}</option>)}</select></label>
        <label className="lx-search-scope lx-citation-filter">
          <span>Neutral citation</span>
          <input placeholder="e.g. 2024 INSC 470" value={citation} maxLength={300} onChange={event => { clear(); setCitation(event.target.value); }}/>
        </label>
      </form>
      <p>This is a sample of {corpus.judgments} judgments from {corpus.fromYear}–{corpus.toYear}, not the full record. A missing case does not mean no precedent exists.</p>
    </section>
    {state === "idle" && <EditorialState type="empty" title="Begin with a legal issue." description="Results quote the judgment itself, with the page it appears on."/>}
    {state === "loading" && <EditorialState type="loading" title="Searching judgments."/>}
    {state === "error" && <EditorialState type="error" title="Search could not be completed" description={error} action={<button className="lx-button" type="button" onClick={() => search()}>Try again</button>}/>}
    {state === "ready" && <section aria-label="Matching judgments" className="lx-passage-results">
      <div className="lx-passage-results-head" role="status"><h2>{groups.length} {groups.length === 1 ? "judgment" : "judgments"}</h2></div>
      {!groups.length ? <EditorialState type="empty" title="No matching judgments" description="Check the citation, clear the year or try different wording."/> :
        <p className="lx-passage-verify"><BookOpen size={15} aria-hidden="true"/> Closest passages, not a view on whether they are binding. Check later history and the official copy before citing.</p>}
      {groups.length > 0 && meaningOnly && <p className="lx-passage-notice">No matching query terms or exact citations were found in the returned passages. These meaning-based matches may be unrelated.</p>}
      {groups.map(group => <JudgmentCard key={group[0].caseKey} hits={group}/>)}
      {groups.length > 0 && <p className="lx-notice">{groups[0][0].source.attribution}</p>}
    </section>}
  </div>;
}
