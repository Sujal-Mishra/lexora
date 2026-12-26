import { createHash } from "node:crypto";
import { extractFacts, findAmounts, findDates, topicLabel, type AmountFact, type CaseFacts, type DateFact, type FactDocument, type Sentence, type SourceRef, type Topic } from "./caseFacts.js";

/** Builds the timeline and the list of possible conflicts for one matter. Findings are prompts to check, not conclusions. */
export interface TimelineEvent { id: string; date: string; precision: "day" | "month"; label: string; people: string[]; sources: SourceRef[] }
export type ConflictKind = "date" | "amount" | "name" | "reference" | "statement";
export interface ConflictSide { value: string; sources: SourceRef[] }
export interface Conflict { id: string; kind: ConflictKind; label: string; strength: "strong" | "possible"; note: string; sides: ConflictSide[] }

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const ref = ({ plain: _plain, ...source }: Sentence): SourceRef => source;

const STOP = new Set("the and for that this with was were has had have been from which said his her their its are not but also any all under upon into such who whom then there shall would will may did does dated date day per vide above after before between being same other than they them him she only made".split(" "));
const IRREGULAR: Record<string, string> = { ran: "run", paid: "pay", gave: "give", given: "give", took: "take", taken: "take", went: "go", gone: "go", sent: "send", met: "meet", saw: "see", seen: "see", left: "leave", drove: "drive", driven: "drive", driving: "drive", wrote: "write", written: "write", told: "tell", sold: "sell", bought: "buy", fled: "flee", held: "hold", stole: "steal", stolen: "steal", came: "come", signing: "sign",
  // A notice "served" or "delivered" is one its addressee "received".
  served: "receiv", delivered: "receiv", receive: "receiv", receives: "receiv" };
const words = (plain: string) => new Set([...plain.toLowerCase().matchAll(/\p{L}[\p{L}\p{M}]{2,}/gu)].map(match => IRREGULAR[match[0]] ?? match[0].replace(/(?:ing|ed|es|s)$/, "")).filter(word => word.length > 2 && !STOP.has(word)));

class Similarity {
  private readonly seen = new Map<string, number>();
  private readonly cache = new Map<string, Set<string>>();
  private readonly weights = new Map<string, number>();
  private readonly totals = new Map<Set<string>, number>();
  constructor(private readonly sentences: readonly Sentence[]) {
    for (const sentence of sentences) for (const word of this.words(sentence.plain)) this.seen.set(word, (this.seen.get(word) ?? 0) + 1);
  }
  words(plain: string) {
    let value = this.cache.get(plain);
    if (!value) this.cache.set(plain, value = words(plain));
    return value;
  }
  weight(word: string) {
    let value = this.weights.get(word);
    if (value === undefined) this.weights.set(word, value = Math.log(1 + (this.sentences.length + 1) / ((this.seen.get(word) ?? 0) + 0.5)));
    return value;
  }
  private total(words: Set<string>) {
    let value = this.totals.get(words);
    if (value === undefined) { value = 0; for (const word of words) value += this.weight(word); this.totals.set(words, value); }
    return value;
  }
  /** Share of the shorter text's meaning-bearing words found in the other. */
  compare(a: string, b: string): { score: number; both: number; shared: number } {
    const left = this.words(a), right = this.words(b);
    const sumLeft = this.total(left), sumRight = this.total(right);
    let common = 0, shared = 0;
    for (const word of left) if (right.has(word)) { common += this.weight(word); shared++; }
    return { score: common / (Math.min(sumLeft, sumRight) || 1), both: common / (Math.max(sumLeft, sumRight) || 1), shared };
  }
}
/** Large matters compare each fact with thousands of others: work a value out once per fact. */
function once<K extends object, V>(work: (key: K) => V): (key: K) => V {
  const known = new WeakMap<K, { value: V }>();
  return key => { let entry = known.get(key); if (!entry) known.set(key, entry = { value: work(key) }); return entry.value; };
}
/** The words around a fact: long pleadings pack several events into one sentence. */
const nearby = once((fact: { at: number; sentence: Sentence }) => fact.sentence.plain.slice(Math.max(0, fact.at - 130), fact.at + 130));

export function buildTimeline(facts: readonly CaseFacts[], similarity = new Similarity(facts.flatMap(item => item.sentences))): TimelineEvent[] {
  const events: Array<TimelineEvent & { topic: Topic; texts: string[] }> = [];
  const byDate = new Map<string, typeof events>();
  for (const fact of facts.flatMap(item => item.dates)) {
    const sameDay = byDate.get(fact.iso) ?? [];
    byDate.set(fact.iso, sameDay);
    const text = nearby(fact);
    const match = sameDay.find(event => event.texts.includes(text) || event.topic === fact.topic && event.texts.some(other => { const { score, shared } = similarity.compare(other, text); return score >= 0.6 && shared >= 3; }));
    if (match) {
      match.texts.push(text);
      if (!match.sources.some(source => source.documentId === fact.sentence.documentId && source.page === fact.sentence.page)) match.sources.push(ref(fact.sentence));
      match.people = [...new Set([...match.people, ...fact.people])].slice(0, 6);
      continue;
    }
    const event = { id: hash([fact.iso, fact.sentence.documentId, fact.sentence.page, fact.sentence.start, fact.at]), date: fact.iso, precision: fact.precision, label: topicLabel(fact.topic), topic: fact.topic, people: fact.people, sources: [ref(fact.sentence)], texts: [text] };
    sameDay.push(event); events.push(event);
  }
  return events.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0).map(({ texts: _texts, topic: _topic, ...event }) => event);
}

const formatDate = (iso: string) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const formatRupees = (value: number) => "₹" + value.toLocaleString("en-IN");

// Things that normally happen once, so two dates for one of them deserve a look.
const ONCE: Partial<Record<Topic, number>> = { birth: 0.3, death: 0.35, incident: 0.35, fir: 0.4, arrest: 0.45, chargesheet: 0.45, agreement: 0.45, cheque: 0.45, dishonour: 0.45, notice: 0.45, termination: 0.45, delivery: 0.5, loan: 0.5, marriage: 0.35, examination: 0.4, registration: 0.5 };
const MOST_DATES = 5;
// Things that happen many times in one matter: only a date that is one slip away is worth raising.
const REPEATED: readonly Topic[] = ["order", "filing", "payment", "letter", "notification", "permission", "report", "meeting", "service", "statement", "application", "auction", "effect", "bail", "validity", "other"];
// Tuned on 300 public judgments and checked on others: dates one slip apart need far less shared wording than unrelated dates.
const SLIP = { onceFactor: 0.4, amountFactor: 0.3, otherTopic: 0.3, repeated: 0.15, inside: 0.3, sharedWords: 2 };
/** One digit wrong, two neighbouring digits swapped, or day and month exchanged. */
function oneSlipApart(a: string, b: string): boolean {
  const flat = (iso: string) => iso.slice(8) + iso.slice(5, 7) + iso.slice(0, 4);
  return oneEditApart(flat(a), flat(b)) || a.slice(0, 4) === b.slice(0, 4) && a.slice(5, 7) === b.slice(8) && a.slice(8) === b.slice(5, 7);
}
/** One digit wrong, missing or swapped in a figure long enough for that to be unlikely by chance. */
const oneDigitApart = (a: number, b: number) => Math.min(a, b) >= 1000 && oneEditApart(String(a), String(b));
const COURTS: ReadonlyArray<[string, RegExp]> = [
  ["single", /\bsingle (?:judge|bench)\b/gi], ["division", /\bdivision bench\b/gi], ["high", /\bhigh court\b/gi],
  ["trial", /\b(?:trial court|trial judge|sessions (?:judge|court)|magistrate|district (?:judge|court)|civil judge|family court|rent controller)\b/gi],
  ["tribunal", /\b(?:tribunal|commission|nclt|nclat|ncdrc|aptel|ngt|arbitrator)\b/gi], ["supreme", /\b(?:this court|supreme court|apex court)\b/gi],
];
const court = once((fact: DateFact): string | undefined => {
  let best: string | undefined, distance = 110;
  for (const [name, pattern] of COURTS) for (const match of fact.sentence.plain.matchAll(pattern)) {
    const gap = match.index <= fact.at ? fact.at - match.index - match[0].length : match.index - fact.at - fact.raw.length;
    if (gap >= 0 && gap < distance) { distance = gap; best = name; }
  }
  return best;
});
const sameCourt = (a?: string, b?: string) => !a || !b || a === b || [a, b].includes("high") && (a + b).match(/single|division/) !== null;
const AMOUNTS: Partial<Record<Topic, number>> = { cheque: 0.45, rent: 0.45, deposit: 0.45, price: 0.45, invoice: 0.5, compensation: 0.55, loan: 0.5, outstanding: 0.55, payment: 0.6 };
const PERSONAL: ReadonlySet<Topic> = new Set<Topic>(["birth", "death", "arrest"]);
const ROLE = /^(?:appellant|respondent|petitioner|complainant|accused|plaintiff|defendant|claimant|deceased|informant|applicant)/i;

/** "Notice sent on" and "notice received on" are different events with different dates. */
const ACTIONS: ReadonlyArray<[string, RegExp]> = [
  ["made", /\b(?:dated|executed|issued|sent|signed|entered|drawn|registered|lodged)\b/gi],
  ["received", /\b(?:received|served|receipt)\b(?: (?:by|on|from) [\w./ ]{0,90}? on)?/gi], ["planned", /\b(?:scheduled|proposed|fixed|listed)\b/gi],
  ["visited", /\b(?:conducted|inspected|visited|carried out|held)\b/gi], ["granted", /\b(?:granted|approved|sanctioned|allowed)\b/gi], ["answered", /\brepl(?:y|ied)\b/gi],
  ["presented", /\b(?:presented|deposited|encashed)\b/gi], ["expired", /\b(?:expir\w+|valid (?:till|until|upto)|ends?)\b/gi],
];
const action = once((fact: DateFact): string | undefined => {
  let best: string | undefined, distance = 60;
  for (const [name, pattern] of ACTIONS) for (const match of fact.sentence.plain.matchAll(pattern)) {
    const gap = match.index <= fact.at ? fact.at - match.index - match[0].length : (match.index - fact.at) * 1.5;
    if (gap >= 0 && gap < distance) { distance = gap; best = name; }
  }
  return best;
});
const identifiers = once((sentence: Sentence) => new Set([
  ...[...sentence.plain.matchAll(/\b(?:no|number|nos)\.? *:? *([A-Z0-9][\w/-]*\d[\w/-]*)/gi)].map(match => match[1]),
  // On a printed form the number can sit far from its "No.": RC0092026A0004.
  ...[...sentence.plain.matchAll(/\b[A-Z]{2,4}[O\d]{5,}[A-Z]?\d{3,}\b/g)].map(match => match[0]),
].map(value => value.toLowerCase().replace(/^(rc)o/, "$10"))));

/** Same answer as editDistance(a, b) === 1, without building the table. */
export function oneEditApart(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let from = 0, left = a.length, right = b.length;
  while (from < left && from < right && a[from] === b[from]) from++;
  while (left > from && right > from && a[left - 1] === b[right - 1]) { left--; right--; }
  if (left - from <= 1 && right - from <= 1) return true;
  return left - from === 2 && right - from === 2 && a[from] === b[from + 1] && a[from + 1] === b[from];
}

export function editDistance(a: string, b: string): number {
  // Counts a swap of neighbouring characters (123 / 132) as one edit.
  const rows = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) rows[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + Number(a[i - 1] !== b[j - 1]));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1);
  }
  return rows[a.length][b.length];
}
const nameWords = (name: string) => name.toLowerCase().split(" ");
function similarNames(a: string, b: string): boolean {
  const left = nameWords(a), right = nameWords(b);
  if (left.length !== right.length || left.length < 2) return false;
  const different = left.flatMap((word, i) => word === right[i] ? [] : [[word, right[i]]]);
  if (different.length !== 1) return false;
  const [one, two] = different[0], shortest = Math.min(one.length, two.length);
  return shortest >= 4 && Math.abs(one.length - two.length) <= 2 && editDistance(one, two) <= (shortest >= 7 ? 2 : 1);
}

type Pair<T> = { a: T; b: T; strong: boolean };
/** Joins linked pairs into one finding, so three records with two dates read as one conflict. */
function group<T extends { sentence: Sentence }>(pairs: Array<Pair<T>>, value: (fact: T) => string, describe: { kind: ConflictKind; label: string; note: string }): Conflict[] {
  // The newest facts and clusters sit last, so linking a pair costs the same however large its cluster is.
  type Cluster = { facts: Set<T>; strong: boolean; order: number };
  const clusters = new Set<Cluster>(), home = new Map<T, Cluster>();
  let order = 0;
  for (const { a, b, strong } of pairs) {
    const [first, second] = [...new Set([home.get(a), home.get(b)])].filter(cluster => cluster !== undefined).sort((x, y) => x.order - y.order);
    const merged = second ?? first ?? { facts: new Set<T>(), strong: false, order: 0 };
    if (second) { for (const fact of first.facts) { second.facts.add(fact); home.set(fact, second); } second.strong ||= first.strong; clusters.delete(first); }
    for (const fact of [b, a]) { merged.facts.delete(fact); merged.facts.add(fact); home.set(fact, merged); }
    merged.strong ||= strong; merged.order = order++;
    clusters.delete(merged); clusters.add(merged);
  }
  return [...clusters].map(({ facts: newestLast, strong }) => {
    const facts = [...newestLast].reverse();
    const sides = new Map<string, SourceRef[]>();
    for (const fact of facts) {
      const sources = sides.get(value(fact)) ?? [];
      sides.set(value(fact), sources);
      if (!sources.some(source => source.documentId === fact.sentence.documentId && source.page === fact.sentence.page)) sources.push(ref(fact.sentence));
    }
    return finding(describe, strong, [...sides].map(([key, sources]) => ({ value: key, sources })));
  });
}
function finding(describe: { kind: ConflictKind; label: string; note: string }, strong: boolean, sides: ConflictSide[]): Conflict {
  const ordered = describe.kind === "statement" ? sides : [...sides].sort((a, b) => b.sources.length - a.sources.length || (a.value < b.value ? -1 : 1));
  const id = hash([describe.kind, describe.label, ordered.map(side => [side.value, side.sources.map(source => [source.documentId, source.page, source.start, source.end]).sort()]).sort()]);
  return { id, ...describe, strength: strong ? "strong" : "possible", sides: ordered };
}
/** Every cross-document pair with different values, unless some record itself uses both values. */
function differing<T extends { sentence: Sentence }>(facts: readonly T[], value: (fact: T) => string, accept: (a: T, b: T) => boolean | "strong"): Array<Pair<T>> {
  const perDocument = new Map<string, Set<string>>();
  for (const fact of facts) perDocument.set(fact.sentence.documentId, (perDocument.get(fact.sentence.documentId) ?? new Set()).add(value(fact)));
  const knownApart = (a: string, b: string) => [...perDocument.values()].some(values => values.has(a) && values.has(b));
  const pairs: Array<Pair<T>> = [], values = facts.map(value);
  for (let i = 0; i < facts.length; i++) for (let j = i + 1; j < facts.length; j++) {
    const a = facts[i], b = facts[j];
    if (values[i] === values[j] || a.sentence.documentId === b.sentence.documentId) continue;
    const accepted = accept(a, b);
    if (accepted && !knownApart(values[i], values[j])) pairs.push({ a, b, strong: accepted === "strong" });
  }
  return pairs;
}
const byTopic = <T extends { topic: Topic }>(facts: readonly T[], topic: string) => facts.filter(fact => fact.topic === topic).slice(0, 1500);
/** null when the two sentences name different cheques, notices or case numbers. */
function sameReference(a: Sentence, b: Sentence): boolean | null {
  const left = identifiers(a), right = identifiers(b);
  if (!left.size || !right.size) return false;
  return [...left].some(item => right.has(item)) ? true : null;
}

/** "4. Rajpura, 10 April" and "9. Patiala, 15 April" are two rows of one list. */
const row = (sentence: Sentence) => sentence.plain.length <= 160 ? /^\s*(\d{1,3})[.)]\s/.exec(sentence.plain)?.[1] : undefined;
const differentRows = (a: Sentence, b: Sentence) => { const left = row(a), right = row(b); return !!left && !!right && left !== right; };

/** "The contents of paragraph 7 are denied" answers a pleading without saying what is denied; tables are not statements. */
const NOT_A_STATEMENT = /\b(?:has|have|had) alleged\b|\bargument of the\b|\b(?:contents?|contentions?|averments?|allegations?|submissions?)\b.{0,60}\b(?:paras?|paragraphs?|raised|made)\b|\bpara(?:graph)?s? ?(?:no|nos)?\.? ?\d|\|.*\||\bs\.? ?no\b.*\bparameters?\b|^\W*(?:verified|solemnly affirmed|sworn)\b|\btrue and correct\b|\bconcealed\b.{0,20}$|\b(?:not|nor) (?:relate|pertain|concern|applicable)|\bif (?:you |they |it |he |she )?fail/i;
const DENIAL = /\b(?:not(?! ?ed\b)|cannot|prohibited|never|nor|neither|denie[sd]|deny|denying|failed to|refused)\b|n't\b|\b(?:marked|ticked)(?: as)? ?["“']?no\b|नहीं/i;
/** "no notice", but not "Letter No. 12", "S.No" or "LEGAL ACTION No, MPCB". */
const NO = /(?<![.\w])[Nn]o (?=\p{Ll}{3})|^\W*(?:\d{1,3}[.)] ?)?No (?=\p{Lu}\p{Ll}{3})/u;
const negationAt = (plain: string) => { const at = [DENIAL.exec(plain)?.index, NO.exec(plain)?.index].filter(index => index !== undefined); return at.length ? Math.min(...at) : -1; };
function statementConflicts(facts: readonly CaseFacts[], similarity: Similarity): Conflict[] {
  const usable = facts.flatMap(item => item.sentences).filter(sentence => sentence.plain.length >= 25 && sentence.plain.length <= 400
    // Questions and issues framed for decision assert nothing.
    && !/\?\s*$|\bwhether\b/i.test(sentence.plain) && !/\bCORAM\b|\bThrough\b/.test(sentence.plain) && !NOT_A_STATEMENT.test(sentence.plain)
    // Page headers and citation lists are mostly capitals and numbers, not statements.
    && (sentence.plain.match(/(?<![\p{L}.])\p{Ll}{2,}/gu)?.length ?? 0) >= 4);
  const postings = new Map<string, Sentence[]>();
  for (const sentence of usable) if (negationAt(sentence.plain) < 0) for (const word of similarity.words(sentence.plain)) {
    const list = postings.get(word);
    if (list) list.push(sentence); else postings.set(word, [sentence]);
  }
  // Text cut off at a page end can lose the very word that makes it a denial.
  const complete = once((sentence: Sentence) => /[.।;:!"'”’)]$/.test(sentence.plain.trimEnd()));
  const found: Array<{ says: Sentence[]; denies: Sentence[] }> = [];
  const alike = (a: Sentence, b: Sentence) => similarity.compare(a.plain, b.plain).both >= 0.8;
  for (const denial of usable) {
    const negation = negationAt(denial.plain);
    if (negation < 0) continue;
    // In a long sentence the words beside the "not" must be the ones the other record uses.
    const denied = denial.plain.slice(Math.max(0, negation - 90), negation + 90);
    const rare = [...similarity.words(denial.plain)].filter(word => !/^(?:not|never|den(?:y|i)\w*|fail\w*|refus\w*)$/.test(word)).sort((a, b) => similarity.weight(b) - similarity.weight(a)).slice(0, 6);
    const candidates = new Set(rare.flatMap(word => { const list = postings.get(word) ?? []; return list.length > 400 ? [] : list; }));
    let best: { sentence: Sentence; both: number } | undefined;
    for (const sentence of candidates) {
      if (sentence.documentId === denial.documentId || !complete(sentence)) continue;
      const { both, shared } = similarity.compare(sentence.plain, denial.plain);
      if (shared >= 3 && both >= 0.55 && both > (best?.both ?? 0) && similarity.compare(sentence.plain, denied).score >= 0.5) best = { sentence, both };
    }
    if (!best) continue;
    // Annexures repeat: one letter copied into three replies is still one disagreement.
    const { sentence } = best, same = found.find(item => alike(item.denies[0], denial) && alike(item.says[0], sentence));
    if (!same) { found.push({ says: [sentence], denies: [denial] }); continue; }
    const add = (list: Sentence[], item: Sentence) => { if (!list.some(other => other.documentId === item.documentId && other.page === item.page)) list.push(item); };
    add(same.says, sentence); add(same.denies, denial);
  }
  // One page saying both is describing two things: a report on two sites, with discharge at one and none at the other.
  const twoSubjects = ({ says, denies }: { says: Sentence[]; denies: Sentence[] }) =>
    says.some(one => denies.some(other => one.documentId === other.documentId && one.page === other.page));
  return found.filter(item => !twoSubjects(item)).slice(0, 100).map(({ says, denies }) => finding({ kind: "statement", label: "Opposite statements", note: "One record appears to state what the other denies." }, false,
    [{ value: "States", sources: says.map(ref) }, { value: "Denies", sources: denies.map(ref) }]));
}

const INSIDE = "Dates inside one record";
/** A date used once that is one slip from a date the same record repeats, in a similar passage. */
function insideOneRecord(item: CaseFacts, similarity: Similarity): Conflict[] {
  const byIso = new Map<string, DateFact[]>();
  for (const fact of item.dates) if (fact.precision === "day") byIso.set(fact.iso, [...(byIso.get(fact.iso) ?? []), fact]);
  const pairs: Array<Pair<DateFact>> = [];
  for (const [iso, [odd, ...more]] of byIso) {
    if (more.length) continue;
    for (const [other, repeated] of byIso) {
      if (repeated.length < 2 || !oneSlipApart(iso, other) || repeated.some(fact => fact.sentence.start === odd.sentence.start && fact.sentence.page === odd.sentence.page)) continue;
      const match = repeated.find(fact => {
        const left = action(fact), right = action(odd);
        if (fact.topic !== odd.topic || left && right && left !== right || !sameCourt(court(fact), court(odd)) || differentRows(fact.sentence, odd.sentence) || sameReference(fact.sentence, odd.sentence) === null) return false;
        const { score, shared } = similarity.compare(nearby(fact), nearby(odd));
        return score >= SLIP.inside && shared >= 3;
      });
      if (match) pairs.push({ a: match, b: odd, strong: false });
    }
  }
  return group(pairs, fact => formatDate(fact.iso), { kind: "date", label: INSIDE, note: "This record uses one date repeatedly and a nearly identical date once in a similar passage." })
    // Three or more such dates are a list of hearings or payments, not a slip.
    .filter(conflict => conflict.sides.length === 2);
}

/** How alike the words beside the differing values are, 0 to 1. */
function closest(conflict: Conflict, similarity: Similarity): number {
  if (conflict.kind !== "date" && conflict.kind !== "amount") return 0.5;
  const beside = (source: SourceRef) => {
    const plain = source.quote.replace(/\s+/g, " "), values = conflict.kind === "date" ? findDates(plain) : findAmounts(plain);
    return (value: string) => values.filter(item => ("iso" in item ? formatDate(item.iso) : formatRupees(item.rupees)) === value).map(item => plain.slice(Math.max(0, item.at - 70), item.at) + " " + plain.slice(item.end, item.end + 40));
  };
  let best = 0;
  conflict.sides.forEach((side, index) => conflict.sides.slice(index + 1).forEach(other => {
    for (const a of side.sources.slice(0, 5).flatMap(source => beside(source)(side.value))) for (const b of other.sources.slice(0, 5).flatMap(source => beside(source)(other.value))) {
      const { both, shared } = similarity.compare(a, b);
      if (shared >= 2) best = Math.max(best, both);
    }
  }));
  return best;
}

export function findConflicts(facts: readonly CaseFacts[], similarity = new Similarity(facts.flatMap(item => item.sentences))): Conflict[] {
  const conflicts: Conflict[] = [];
  // A mistyped date normally appears once. Two dates that both recur are two real dates.
  const mentions = new Map<string, Set<string>>();
  for (const fact of facts.flatMap(item => item.dates)) mentions.set(fact.iso, (mentions.get(fact.iso) ?? new Set()).add(fact.sentence.documentId + "|" + similarity.words(nearby(fact)).size + "|" + fact.sentence.page));
  const recurs = (iso: string) => (mentions.get(iso)?.size ?? 0) >= 2;
  const dates = facts.flatMap(item => item.dates).filter(fact => fact.precision === "day");
  // Two orders that are both in the folder are two orders, not one date typed wrongly.
  const present = new Set(dates.filter(fact => fact.topic === "own").map(fact => fact.iso));
  for (const [topic, threshold] of Object.entries(ONCE)) {
    conflicts.push(...group(differing(byTopic(dates, topic), fact => fact.iso, (a, b) => {
      const reference = sameReference(a.sentence, b.sentence), left = action(a), right = action(b);
      if (reference === null || left && right && left !== right) return false;
      if (PERSONAL.has(topic as Topic)) {
        const named = (fact: DateFact) => fact.people.filter(person => !ROLE.test(person));
        if (named(a).length && named(b).length && !named(a).some(person => named(b).some(other => other === person || similarNames(other, person)))) return false;
      }
      const { score, shared } = similarity.compare(nearby(a), nearby(b));
      if (reference) return "strong";
      return (score >= threshold || oneSlipApart(a.iso, b.iso) && score >= threshold * SLIP.onceFactor) && shared >= 2 && (score >= 0.75 && shared >= 4 ? "strong" : true);
    }), fact => formatDate(fact.iso), { kind: "date", label: topicLabel(topic as Topic) + " date", note: "Records give different dates for what looks like the same event." })
      // Twenty notices to twenty factories are a series, not one notice with twenty dates.
      .filter(conflict => conflict.sides.length <= MOST_DATES));
  }
  for (const topic of REPEATED) {
    conflicts.push(...group(differing(byTopic(dates, topic), fact => fact.iso, (a, b) => {
      if (!oneSlipApart(a.iso, b.iso) || recurs(a.iso) && recurs(b.iso) || topic === "order" && (!sameCourt(court(a), court(b)) || present.has(a.iso) && present.has(b.iso)) || sameReference(a.sentence, b.sentence) === null) return false;
      const { score, shared } = similarity.compare(nearby(a), nearby(b));
      return score >= SLIP.repeated && shared >= SLIP.sharedWords;
    }), fact => formatDate(fact.iso), { kind: "date", label: topicLabel(topic) + " date", note: "These dates are one slip apart in similar passages, which can be a typing or scanning error." }));
  }
  for (const item of facts) conflicts.push(...insideOneRecord(item, similarity));
  const amounts = facts.flatMap(item => item.amounts);
  for (const [topic, threshold] of Object.entries(AMOUNTS)) {
    conflicts.push(...group(differing(byTopic(amounts, topic), fact => String(fact.rupees), (a: AmountFact, b: AmountFact) => {
      const reference = sameReference(a.sentence, b.sentence);
      if (reference === null) return false;
      const { score, shared } = similarity.compare(nearby(a), nearby(b));
      if (reference && score >= 0.3) return "strong";
      return (score >= threshold || oneDigitApart(a.rupees, b.rupees) && score >= threshold * SLIP.amountFactor) && shared >= 2 && (score >= 0.75 && shared >= 4 ? "strong" : true);
    }), fact => formatRupees(fact.rupees), { kind: "amount", label: topicLabel(topic as Topic) + (topic === "outstanding" ? "" : " amount"), note: "Records give different amounts for what looks like the same item." }));
  }
  // One record calls a sum the bill, another the payment: a single wrong digit still links them.
  const known = new Set(conflicts.filter(item => item.kind === "amount").flatMap(item => item.sides.map(side => side.value)));
  conflicts.push(...group(differing(amounts.slice(0, 1500), fact => String(fact.rupees), (a, b) => {
    if (a.topic === b.topic && a.topic !== "other" || !oneDigitApart(a.rupees, b.rupees) || sameReference(a.sentence, b.sentence) === null) return false;
    const { score, shared } = similarity.compare(nearby(a), nearby(b));
    return score >= SLIP.otherTopic && shared >= 3;
  }), fact => formatRupees(fact.rupees), { kind: "amount", label: "Similar amounts", note: "These amounts differ by one digit or a swapped pair in similar passages." }).filter(item => !item.sides.every(side => known.has(side.value))));
  const names = facts.flatMap(item => item.names);
  const unique = [...new Map(names.filter(fact => !fact.counsel).map(fact => [fact.sentence.documentId + "|" + fact.name, fact])).values()].slice(0, 1500);
  conflicts.push(...group(differing(unique, fact => fact.name, (a, b) => similarNames(a.name, b.name)), fact => fact.name,
    { kind: "name", label: "Similar names", note: "This may be one person spelled two ways, or two different people." }));
  const children = names.filter(fact => fact.parent).slice(0, 1500);
  conflicts.push(...group(differing(children, fact => fact.parent!, (a, b) => a.name === b.name && !similarNames(a.parent!, b.parent!) && "strong"), fact => fact.name + ", relation: " + fact.parent,
    { kind: "name", label: "Different parent or spouse name", note: "The same name is recorded with different family details." }));
  for (const kind of new Set(facts.flatMap(item => item.references.map(fact => fact.kind)))) {
    const references = facts.flatMap(item => item.references).filter(fact => fact.kind === kind).slice(0, 1500);
    conflicts.push(...group(differing(references, fact => fact.value, (a, b) =>
      // Cheques from one book run in sequence, so near neighbours are separate cheques.
      oneEditApart(a.value, b.value) && !(kind === "Cheque number" && Math.abs(Number(a.value) - Number(b.value)) <= 20)), fact => fact.value,
      { kind: "reference", label: kind, note: "These numbers differ by one character or a swapped pair, which is often a typing or scanning error." }));
  }
  conflicts.push(...statementConflicts(facts, similarity));
  // Two versions of one fact use the same words right beside it: list those first.
  const closeness = new Map(conflicts.map(item => [item, closest(item, similarity)]));
  return conflicts.sort((a, b) => Number(b.strength === "strong") - Number(a.strength === "strong") || closeness.get(b)! - closeness.get(a)!);
}

export function analyseMatter(documents: readonly FactDocument[]) {
  const facts = documents.map(extractFacts);
  const similarity = new Similarity(facts.flatMap(item => item.sentences));
  return { timeline: () => buildTimeline(facts, similarity), conflicts: () => findConflicts(facts, similarity) };
}
