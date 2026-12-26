/**
 * Reads dates, amounts, names and reference numbers out of extracted pages.
 * Pure rules, no model and no network. Offsets are half-open UTF-16 positions in the
 * supplied page text, so every fact can be traced back to its exact words.
 */
export interface FactPage { page: number; text: string; source?: string }
export interface FactDocument { id: string; title: string; pages: readonly FactPage[] }
export interface SourceRef { documentId: string; documentTitle: string; page: number; start: number; end: number; quote: string; ocr: boolean }
export interface Sentence extends SourceRef { /** Quote with line breaks and digits normalised, for matching only. */ plain: string }
export interface DateFact { iso: string; precision: "day" | "month"; raw: string; at: number; topic: Topic; sentence: Sentence; people: string[] }
export interface AmountFact { rupees: number; raw: string; at: number; topic: Topic; sentence: Sentence }
export interface NameFact { name: string; parent?: string; /** Listed as appearing for a party, or as a judge. */ counsel?: boolean; sentence: Sentence }
export interface ReferenceFact { kind: string; value: string; raw: string; sentence: Sentence }
export interface CaseFacts { sentences: Sentence[]; dates: DateFact[]; amounts: AmountFact[]; names: NameFact[]; references: ReferenceFact[] }

const TOPICS = {
  birth: ["Birth", /\b(?:date of birth|d\.?o\.?b\b|born)\b|जन्म/gi],
  death: ["Death", /\b(?:died|death|demise|(?<!\b(?:period|term|contract|lease|licen[cs]e|agreement|policy|validity|time|tenure|bail)\b.{0,14})expired on|succumbed)\b|मृत्यु/gi],
  arrest: ["Arrest", /\b(?:arrest(?:ed)?|taken into custody|apprehended)\b|गिरफ्तार/gi],
  fir: ["FIR", /\b(?:f\.?i\.?r\b|first information report)|प्राथमिकी/gi],
  chargesheet: ["Charge sheet", /\bcharge[- ]?sheet(?:ed)?\b|आरोप पत्र/gi],
  bail: ["Bail", /\bbail\b|जमानत/gi],
  cheque: ["Cheque", /\bcheques?\b|चेक/gi],
  dishonour: ["Dishonour", /\b(?:dishono(?:u)?r(?:ed)?|bounced|returned unpaid|return memo)\b|अनादर/gi],
  notice: ["Notice", /\b(?:legal notice|demand notice|statutory notice|show[- ]cause notice|notice)\b|नोटिस|सूचना/gi],
  agreement: ["Agreement", /\b(?:agreement|contract|memorandum of understanding|mou|sale deed|lease deed|deed)\b|अनुबंध|समझौता/gi],
  termination: ["Termination", /\b(?:terminat(?:ed|ion)|cancel(?:led|lation)|rescinded)\b/gi],
  loan: ["Loan", /\b(?:loan|sanctioned|disbursed|borrowed)\b|ऋण/gi],
  payment: ["Payment", /\b(?:paid|payment|remitted|transferred|deposited|repaid)\b|भुगतान/gi],
  delivery: ["Delivery", /\b(?:deliver(?:ed|y)|possession|handed over|dispatched)\b|कब्जा/gi],
  incident: ["Incident", /\b(?:incident|accident|occurrence|assault(?:ed)?|collision|theft|murder(?:ed)?|killed|attack(?:ed)?|stabbed|injured|eloped|missing|beat(?:en)?|assaulting|harass(?:ed|ment)|cruelty)\b|घटना|दुर्घटना/gi],
  marriage: ["Marriage", /\b(?:marriage|married|solemni[sz]ed)\b|विवाह|शादी/gi],
  examination: ["Medical", /\b(?:post[- ]?mortem|autopsy|medical(?:ly)? examin(?:ed|ation)|hospitali[sz](?:ed|ation)|(?:medically )?examined (?:on|at)|admitted (?:to|in|at) (?:[\w.]+ ){0,4}hospital|date of (?:admission|discharge)|discharged from (?:[\w.]+ ){0,4}hospital|operated (?:on|upon)|surgery)\b/gi],
  statement: ["Statement", /\b(?:statements?|deposed|deposition|affirmed|sworn|cross[- ]examin(?:ed|ation)|affidavit)\b|बयान/gi],
  report: ["Report", /\b(?:reports?|inspect(?:ion|ed)|site visits?|visited|survey(?:ed)?|audit)\b|रिपोर्ट/gi],
  letter: ["Letter", /\b(?:letters?|communications?|e-?mails?|correspondence|representations?|repl(?:y|ied))\b|\bsent:|पत्र/gi],
  notification: ["Notification or circular", /\b(?:notifications?|notified|circulars?|gazette|office memorandum|corrigendum|resolution|government order|guidelines?|direction no|scheme)\b|अधिसूचना/gi],
  permission: ["Permission or approval", /\b(?:permissions?|n\.?o\.?c\b|no objection|approv(?:al|als|ed)|clearances?|consent to (?:establish|operate)|licen[cs]es?)\b|अनुमति/gi],
  meeting: ["Meeting", /\b(?:meetings?|minutes)\b|बैठक/gi],
  service: ["Employment", /\b(?:appoint(?:ed|ment)|promot(?:ed|ion)|joined|joining|retire(?:d|ment)|superannuat(?:ed|ion)|suspended|resign(?:ed|ation)|regulari[sz](?:ed|ation))\b|नियुक्त/gi],
  registration: ["Registration", /\b(?:registration|certificates?)\b|पंजीकरण/gi],
  auction: ["Tender or auction", /\b(?:auction(?:ed)?|tenders?|bids?|allot(?:ted|ment))\b/gi],
  validity: ["Validity period", /\b(?:policy|valid (?:from|till|until|up ?to)|validity|expir(?:ed|y|es))\b/gi],
  document: ["Date on document", /(?!)/g],
  /** The date an order in this file was itself made, as opposed to an order it mentions. */
  own: ["Order or judgment", /(?!)/g],
  effect: ["Takes effect", /\b(?:with effect from|w\.e\.f\b|came into force|come into force|effective from|appointed date)/gi],
  application: ["Application", /\b(?:applications?|applied|requested|proposal)\b|आवेदन/gi],
  hearing: ["Hearing", /\b(?:hearing|heard|adjourned|(?:re-?)?list(?:ed)? (?:on|for|before)|re-?notify|put up (?:on|for)|returnable|next date)\b|सुनवाई/gi],
  order: ["Order or judgment", /\b(?:order(?:ed)?|judg(?:e)?ment|decree(?:d)?|award(?:ed)?|convicted|acquitted|dismissed|allowed|decided|quashed|directed|granted)\b|आदेश|निर्णय/gi],
  filing: ["Filing", /\b(?:filed|instituted|preferred|lodged|petition|appeal|suit|complaint)\b|दायर|याचिका/gi],
  rent: ["Rent", /\brent\b|किराया/gi],
  deposit: ["Deposit", /\b(?:security deposit|earnest money|advance)\b/gi],
  price: ["Price", /\b(?:consideration|sale price|purchase price)\b/gi],
  invoice: ["Invoice", /\b(?:invoices?|bills?)\b/gi],
  compensation: ["Compensation", /\b(?:compensation|damages)\b|मुआवजा/gi],
  outstanding: ["Amount due", /\b(?:outstanding|dues?|owed|payable|arrears|liability)\b/gi],
  other: ["Event", /(?!)/g],
} as const satisfies Record<string, readonly [string, RegExp]>;
export type Topic = keyof typeof TOPICS;
export const topicLabel = (topic: Topic): string => TOPICS[topic][0];
const DATE_TOPICS: readonly Topic[] = ["birth", "death", "arrest", "fir", "chargesheet", "bail", "cheque", "dishonour", "notice", "agreement", "termination", "loan", "payment", "delivery", "incident", "marriage", "examination", "statement", "report", "letter", "notification", "permission", "meeting", "service", "registration", "auction", "effect", "validity", "application", "hearing", "order", "filing"];
const AMOUNT_TOPICS: readonly Topic[] = ["cheque", "rent", "deposit", "price", "invoice", "compensation", "loan", "outstanding", "payment"];

/** Same length as the input, so positions carry over. */
const plainText = (text: string) => text.replace(/[०-९]/g, digit => String(digit.charCodeAt(0) - 0x966)).replace(/\s/g, " ").replace(/[‐‑‒–—−]/g, "-").replace(/[‘’]/g, "'");

/** Portal and signature stamps printed over court PDFs. They can fall in the middle of a sentence and carry dates that are not part of the case. */
const STAMPS = [
  /(?:The\s+)?(?:Order|Judge?ment)\s+is\s+downloaded\s+from\s+the\s+[\w\s]{2,40}?Server\s+on\s+[\d/.-]+(?:\s+at\s+[\d:]+)?/gi,
  /This\s+is\s+a\s+digitally\s+signed\s+(?:order|judge?ment)\.?/gi,
  /The\s+authenticity\s+of\s+the\s+(?:order|judge?ment)\s+can\s+be\s+re-?verified\s+from[\s\S]{0,120}?(?:shown\s+above|QR\s+code)\.?/gi,
  /Digitally\s+Signed\s+By:?[^\n]{0,60}?(?=\s*(?:Signing|\n|$))/gi,
  // "7/1/26, 6:02 PM  PDF.js viewer": added by a browser when a page is printed.
  /^[ \t]*\d{1,2}\/\d{1,2}\/\d{2,4},[ \t]+\d{1,2}:\d{2}(?:[ \t]*[AP]M)?\b[^\n]{0,60}/gim,
  /Printed\s+For:[^\n]*(?:\n[^\n]{0,40}\d{4}[ \t]*(?=\n|$))?/g,
  /Signing\s+Date:?\s*[\d./-]+(?:\s+[\d:]+)?/gi, /Signature\s+Not\s+Verified/gi, /\bPage\s+\d+\s+of\s+\d+\b/gi,
];
/** Same length as the input, so positions carry over. */
const withoutStamps = (text: string) => STAMPS.reduce((value, stamp) => value.replace(stamp, found => found.replace(/[^\n]/g, " ")), text);
/** "O R D E R % 25.11.2024": the heading ends here and the order's own words begin. */
const ORDER_HEADING = /(?:O R D E R|J U D G E? ?M E N T|(?<!\d ?)%)(?:\s*\(ORAL\))?\s*%?\s*\d{1,2}[./-]\d{1,2}[./-]\d{4}(?:\s+(?:O R D E R|J U D G E? ?M E N T))?(?=\s)/g;
/** True when a date is the one an order was made on: under its heading, or beside the judge's signature. */
const isOwnDate = (before: string, raw: string, after: string) => /(?:O R D E R|J U D G E? ?M E N T|(?<!\d ?)%)(?:\s*\(ORAL\))?\s*%?\s*$/.test(before)
  || /\n\s*(?:ORDER|JUDGMENT)\s*\n\s*(?:Date\s*:\s*)?$/.test(before) || /\bOrder\s+No\.?\s*\d+\s*\/?\s*Dated\s*:?\s*$/i.test(before) || /^\s*Present\s*:/.test(after)
  || /DATED\s+THIS\s+(?:THE\s+)?$/.test(before) || /\d{4}\s+(?:ORDER|JUDGMENT)\s+DATED\s*:\s*$/.test(before)
  || /^[A-Z]/i.test(raw) && /(?:,\s*(?:A?CJ|JJ?)\.?|\bJ ?udge\)?|\bJUDGE\)?|\bMASTER\)|\)\s*Judge)\s*$/.test(before);
/** "Verified at Mumbai on this 7th day of October": when a record was signed, not something it reports. */
const SIGNED = /\b(?:verified|witness whereof|(?:solemnly )?affirmed|sworn|signed|deposed)\b(?: and \w+)?(?: by me)? ?(?:at|before|in)? ?[\p{L} ,.]{0,120}?\bon ?(?:this|the)?(?: the)?[^\p{L}\d]{0,4}$/iu;
/** Lines listing who appeared, where counsel and judges are named rather than people in the case. */
const APPEARANCE = /\bThrough\s*:|\bThrough\s+(?:Mr|Ms|Mrs|Dr|Counsel|None)\b|\bCORAM\b|\bAdvs?\b|\bAdvocates\b|\bCGSC\b|\b(?:Standing|Senior) Counsel\b|\bAdvocates? General\b/;

const ABBREVIATION = /(?:rs\.$)|(?:^|[\s(])(?:nos?|rs|m\/s|mr|mrs|ms|dr|smt|shri|sri|km|kum|vs?|sec|secs|art|arts|ld|hon'ble|ors|anr|dt|adv|advs|cr|crl|c|w\.p|s\.l\.p|ltd|pvt|co|st|regd|para|paras|pg|pp|p|u\/s|r\/w|i\.e|e\.g|viz|etc|approx|sr|jr|dept|govt|a\/c|[a-z])\.$/i;
const NEW_BLOCK = /^\s*(?:\(?\d{1,3}[.)]\s|\([a-zivx]{1,4}\)\s|[•▪●-]\s|[A-Z\u0900-\u097F][\w\u0900-\u097F /.'()&-]{1,45}\s*:\s)/;

/** Splits a page into sentences, treating PDF line wraps as spaces but keeping numbered paragraphs and "Label: value" lines apart. */
export function splitSentences(text: string): Array<{ start: number; end: number }> {
  const parts: Array<{ start: number; end: number }> = [];
  let start = 0;
  const headings = new Set([...text.matchAll(ORDER_HEADING)].map(match => match.index + match[0].length));
  const push = (end: number) => {
    let from = start, to = end;
    while (from < to && /\s/.test(text[from])) from++;
    while (to > from && /\s/.test(text[to - 1])) to--;
    if (to > from) parts.push({ start: from, end: to });
    start = end;
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (headings.has(i)) push(i);
    if (char === "\n") {
      if (text[i + 1] === "\n" || NEW_BLOCK.test(text.slice(i + 1, i + 60).split("\n")[0])) push(i + 1);
    } else if (char === "।" || ((char === "." || char === "?" || char === "!" || char === ";") && /^["'”’)]*\s+["'“‘(]*[A-Z0-9\u0900-\u097F]/.test(text.slice(i + 1, i + 8)))) {
      const before = text.slice(Math.max(start, i - 14), i + 1);
      if (char === "." && (ABBREVIATION.test(before) || /(?:^|\s)\(?\d{1,3}\.$/.test(before) && i - start < 6)) continue;
      push(i + 1);
    }
  }
  push(text.length);
  return parts;
}

const MONTHS: Record<string, number> = {};
["jan(?:uary)?|जनवरी", "feb(?:ruary)?|फरवरी|फ़रवरी", "mar(?:ch)?|मार्च", "apr(?:il)?|अप्रैल", "may|मई", "june?|जून", "july?|जुलाई", "aug(?:ust)?|अगस्त", "sept?(?:ember)?|सितंबर|सितम्बर", "oct(?:ober)?|अक्टूबर", "nov(?:ember)?|नवंबर|नवम्बर", "dec(?:ember)?|दिसंबर|दिसम्बर"]
  .forEach((pattern, index) => { MONTHS[pattern] = index + 1; });
const monthNumber = (word: string) => Object.entries(MONTHS).find(([pattern]) => new RegExp(`^(?:${pattern})$`, "i").test(word))![1];
const MONTH = `(${Object.keys(MONTHS).join("|")})\\.?`;
// "04. 04.10.2016" is entry 04 on an order sheet, not 2010; "17.02.2021/18.02.2021" is two dates.
const EDGE = "(?<![\\p{L}\\p{N}.-]|(?<!\\.\\d{4})/)", TAIL = "(?![\\p{L}\\p{N}]|\\s?\\.\\d|-[\\p{L}\\p{N}]|/(?!\\d{1,2}\\.\\d{1,2}\\.\\d{4})[\\p{L}\\p{N}])";
// Scanners read a raised "th" as ™, ° or a quotation mark.
const DAY = "(\\d{1,2})\\s*(?:st|nd|rd|th|[™°^\"'?”’]{1,2})?";
const DATE_PATTERNS: ReadonlyArray<[RegExp, (m: RegExpMatchArray) => [number, number, number]]> = [
  [new RegExp(`${EDGE}(\\d{4})-(\\d{2})-(\\d{2})${TAIL}`, "giu"), m => [+m[1], +m[2], +m[3]]],
  [new RegExp(`${EDGE}(\\d{1,2})\\s?([./-])\\s?(\\d{1,2})\\s?\\2\\s?(\\d{4}|20 [0-3]\\d|\\d{2})${TAIL}`, "giu"), m => [+m[4].replace(" ", ""), +m[3], +m[1]]], // "18.01.20 21": a year split by the scan
  // "JUDGMENT09/11/1978", "dated03/02/2021in": spaces lost in the file. Only whole words and full years, so codes such as "A6.02.2026" stay out.
  [/(?<=\p{L}{3})(\d{1,2})([./-])(\d{1,2})\2((?:19|20)\d{2})(?![\d/-]|\.\d)/gu, m => [+m[4], +m[3], +m[1]]],
  [/(?<![\p{L}\p{N}./-])(\d{1,2})([./-])(\d{1,2})\2((?:19|20)\d{2})(?=\p{L}{2})/gu, m => [+m[4], +m[3], +m[1]]],
  [new RegExp(`${EDGE}${DAY}(?:\\s+day)?(?:\\s+of)?(?:[\\s-]+|(?<=\\d(?:st|nd|rd|th)))${MONTH}[\\s,-]+(\\d{4})${TAIL}`, "giu"), m => [+m[3], monthNumber(m[2]), +m[1]]],
  [new RegExp(`${EDGE}${MONTH}\\s+${DAY}\\s*,?\\s+(\\d{4})${TAIL}`, "giu"), m => [+m[3], monthNumber(m[1]), +m[2]]],
  [new RegExp(`${EDGE}${MONTH}[\\s,]+(\\d{4})${TAIL}`, "giu"), m => [+m[2], monthNumber(m[1]), 0]],
];
/** "dated 3 1.08.2020", "on 0 5.01.2017": a day split by the scan. Only after a word that leads into a date, so row numbers stay out. */
const SPLIT_DAY = /\b(?:dated?|dt|dtd|on|of|the|upto|till|until|from|w\.?e\.?f)\b[.:]*\s+([0-3])\s$/i;
export function findDates(plain: string): Array<{ iso: string; precision: "day" | "month"; at: number; end: number }> {
  const found: Array<{ iso: string; precision: "day" | "month"; at: number; end: number }> = [];
  const thisYear = new Date().getFullYear();
  for (const [pattern, read] of DATE_PATTERNS) for (const match of plain.matchAll(pattern)) {
    let [year, month, day] = read(match);
    let at = match.index;
    const end = at + match[0].length, split = /^\d(?!\d)/.test(match[0]) && SPLIT_DAY.exec(plain.slice(Math.max(0, at - 24), at));
    if (split && Number(split[1] + day) >= 1 && Number(split[1] + day) <= 31) { day = Number(split[1] + day); at -= 2; }
    if (found.some(other => at < other.end && end > other.at)) continue;
    if (year < 100) year += year + 2000 > thisYear + 5 ? 1900 : 2000;
    if (year < 1850 || year > thisYear + 20 || month < 1 || month > 12) continue;
    const pad = (n: number) => String(n).padStart(2, "0");
    if (!day) { found.push({ iso: `${year}-${pad(month)}`, precision: "month", at, end }); continue; }
    if (day > new Date(Date.UTC(year, month, 0)).getUTCDate()) continue;
    found.push({ iso: `${year}-${pad(month)}-${pad(day)}`, precision: "day", at, end });
  }
  return found.sort((a, b) => a.at - b.at);
}

const SCALE: Record<string, number> = { thousand: 1e3, lakh: 1e5, lac: 1e5, lakhs: 1e5, lacs: 1e5, million: 1e6, crore: 1e7, crores: 1e7, "लाख": 1e5, "करोड़": 1e7 };
const AMOUNT = /(?:₹|\brs\b\.?|\binr\b|\brupees\b)\s*:?\s*(\d[\d,]*(?:\.\d+)?)(?:\s*(thousand|lakhs?|lacs?|million|crores?|लाख|करोड़))?/giu;
export function findAmounts(plain: string): Array<{ rupees: number; at: number; end: number }> {
  return [...plain.matchAll(AMOUNT)].flatMap(match => {
    const raw = match[0].replace(/[\s,]+$/, "");
    const rupees = Math.round(Number(match[1].replace(/,/g, "")) * (match[2] ? SCALE[match[2].toLowerCase()] : 1) * 100) / 100;
    return rupees > 0 ? [{ rupees, at: match.index, end: match.index + raw.length }] : [];
  });
}

/** The topic word nearest to a position; words just before it count as closer than words after. */
function nearestTopic(plain: string, at: number, end: number, allowed: readonly Topic[]): Topic {
  let best: Topic = "other", distance = 160;
  for (const topic of allowed) for (const match of plain.matchAll(TOPICS[topic][1])) {
    const after = match.index >= end;
    const gap = after ? (match.index - end) * 1.5 + 4 : at - (match.index + match[0].length);
    if (gap >= 0 && gap < distance) { distance = gap; best = topic; }
  }
  return best;
}

const TITLE = "(?:Mr|Mrs|Ms|Dr|Shri|Sri|Smt|Kumari|Km|Late)";
const WORD = "[A-Z][a-zA-Z']*[a-z][a-zA-Z']*|[A-Z]\\.|[A-Z]{3,}";
const PERSON = new RegExp(`\\b${TITLE}\\.? +((?:${WORD})(?: +(?:${WORD})){0,3})`, "g");
const CHILD = new RegExp(`((?:${WORD})(?: +(?:${WORD})){0,3}),? *(?:[SsDdWw]/[Oo]\\.?|son of|daughter of|wife of) *(?:${TITLE}\\.? +)*((?:${WORD})(?: +(?:${WORD})){0,3})`, "g");
/** "accused No. 2 Ramesh Kulkarni", "PW-3, Suresh Patil": a role followed by at least two capitalised words. */
const ROLE_NAME = new RegExp(`\\b(?:[Aa]ppellant|[Rr]espondent|[Pp]etitioner|[Cc]omplainant|[Aa]ccused|[Pp]laintiff|[Dd]efendant|[Cc]laimant|[Dd]eceased|[Ii]nformant|[Aa]pplicant|[Ww]itness|[Pp]rosecutrix|[Dd]river|[Oo]wner|PW|DW)(?:[ -]*[Nn]os?\\.?)?[ -]*\\d{0,3} ?[,:(-]? *(?:namely,? +|named +)?((?:${WORD})(?: +(?:${WORD})){1,3})`, "g");
const NOT_A_NAME = /^(?:The|This|That|And|Of|In|On|By|For|Justice|Judge|Court|State|Union|Counsel|Advocate|Learned|Hon'ble|Section|Article|Act|Appellant|Respondent|Petitioner|Complainant|Accused|Defendant|Plaintiff|Cheque|Account|Nos?\.?|Dated?|Bank|Police|Station|Address|Place|Amount|Subject|Notice|Agreement|FIR|Versus|Vs|Constable|Head|Inspector|Enforcement|Directorate|Coalfields|Company|Corporation|Limited|Ltd|Pvt|Private|Board|Authority|Department|Government|University|India|Committee|Commission|Tribunal|High|Supreme|Trial|Sessions|Division|Bench|Officer|Director|Secretary|Criminal|Civil|Appeal|Petition|Special|Leave|No|To|From|With|Was|Is|Has|Had|Who|Shri|Smt|In|At|It|He|She|They|A|An|As|But|If|When|Which|IPC|CrPC|SCC|SCR|INSC|AIR|Not|Post|Management|Society|Trust|School|College|Insurance|Industries|Municipal|Council|Exhibit|Ex|You|Your|My|We|Bill|Room|Ward|Age|Aged|Patient|Total|Father|Husband|Mother|Wife|Son|Residing|Resident|Occupation|Mobile|Phone|Signature|Diagnosis|Time|Name|Policy|Claim|Claimant|Insurer|Owner|Driver|Hospital|Invoice|Receipt|Reg|Registration|Before|After|Original|Second|First|Vs?\.?)$/i;
function cleanName(raw: string): string | undefined {
  const words = raw.replace(new RegExp(`^(?:${TITLE}\\.? +)+`), "").split(/ +/);
  const stop = words.findIndex(word => NOT_A_NAME.test(word));
  const kept = (stop < 0 ? words : words.slice(0, stop)).map(word => /^[A-Z]{3,}$/.test(word) ? word[0] + word.slice(1).toLowerCase() : word);
  return kept.some(word => word.length > 2) ? kept.join(" ") : undefined;
}
const ROLES = /\b(?:appellant|respondent|petitioner|complainant|accused|plaintiff|defendant|claimant|deceased|informant|applicant)s?\b(?: no\.? ?\d+)?/gi;

const REFERENCES: ReadonlyArray<[string, RegExp]> = [
  ["FIR number", /\bf\.?i\.?r\.?(?: +(?:no|number)\.?)? *:? *(\d{1,5} *(?:\/|of) *(?:19|20)?\d{2})\b/gi],
  ["Cheque number", /\bcheque(?: +bearing)?(?: +(?:no|number)\.?) *:? *(\d{5,8})\b/gi],
  ["Vehicle number", /\b([A-Z]{2}[ -]?\d{1,2}[ -]?[A-Z]{1,3}[ -]?\d{4})\b/g],
  ["Account number", /\b(?:a\/c|account)(?: +(?:no|number)\.?) *:? *(\d{8,18})\b/gi],
];

/** A line holding nothing but the date a record was written. */
const DOCUMENT_DATE = /^\W*(?:(?:place|स्थान) ?:? ?\p{L}+ ?,? ?)?(?:dated?|दिनांक)\W*[\p{L}\d ,./-]{6,24}$/iu;
const LONGEST_QUOTE = 600;
export function extractFacts(document: FactDocument): CaseFacts {
  const facts: CaseFacts = { sentences: [], dates: [], amounts: [], names: [], references: [] };
  for (const { page, text, source } of document.pages) {
    const clean = withoutStamps(text), cleanPlain = plainText(clean);
    for (const span of splitSentences(clean)) {
    const make = (start: number, end: number): Sentence => {
      const quote = text.slice(start, end);
      return { documentId: document.id, documentTitle: document.title, page, start, end, quote, ocr: source === "ocr", plain: cleanPlain.slice(start, end) };
    };
    const whole = make(span.start, span.end);
    // Very long sentences are shown as an exact window around the fact, cut at spaces.
    const around = (at: number, end: number): { sentence: Sentence; at: number; end: number } => {
      if (whole.quote.length <= LONGEST_QUOTE) return { sentence: whole, at, end };
      let from = Math.max(0, at - 280), to = Math.min(whole.plain.length, end + 280);
      while (from > 0 && whole.plain[from - 1] !== " ") from--;
      while (to < whole.plain.length && whole.plain[to] !== " ") to++;
      return { sentence: make(span.start + from, span.start + to), at: at - from, end: end - from };
    };
    facts.sentences.push(whole);
    const people = (plain: string) => [...new Set([
      ...[...plain.matchAll(PERSON)].flatMap(match => cleanName(match[1]) ?? []),
      ...[...plain.matchAll(ROLE_NAME)].flatMap(match => { const name = cleanName(match[1]); return name?.includes(" ") ? [name] : []; }),
      ...[...plain.matchAll(ROLES)].map(match => match[0][0].toUpperCase() + match[0].slice(1).toLowerCase()),
    ])].slice(0, 6);
    for (const date of findDates(whole.plain)) {
      const { sentence, at, end } = around(date.at, date.end);
      facts.dates.push({ iso: date.iso, precision: date.precision, raw: sentence.quote.slice(at, end), at, topic: isOwnDate(clean.slice(Math.max(0, span.start + date.at - 60), span.start + date.at), whole.quote.slice(date.at, date.end), cleanPlain.slice(span.start + date.end, span.start + date.end + 20)) ? "own" : DOCUMENT_DATE.test(sentence.plain) || SIGNED.test(whole.plain.slice(0, date.at)) || /^.{0,160}\bsolemnly (?:affirm|declare|state)/i.test(whole.plain.slice(date.end)) ? "document" : nearestTopic(sentence.plain, at, end, DATE_TOPICS), sentence, people: people(sentence.plain) });
    }
    for (const amount of findAmounts(whole.plain)) {
      const { sentence, at, end } = around(amount.at, amount.end);
      facts.amounts.push({ rupees: amount.rupees, raw: sentence.quote.slice(at, end), at, topic: nearestTopic(sentence.plain, at, end, AMOUNT_TOPICS), sentence });
    }
    for (const match of whole.plain.matchAll(CHILD)) {
      const name = cleanName(match[1]), parent = cleanName(match[2]);
      if (name && parent) facts.names.push({ name, parent, sentence: around(match.index, match.index + match[0].length).sentence });
    }
    for (const match of whole.plain.matchAll(PERSON)) {
      const name = cleanName(match[1]);
      if (name?.includes(" ")) facts.names.push({ name, counsel: APPEARANCE.test(whole.plain), sentence: around(match.index, match.index + match[0].length).sentence });
    }
    for (const match of whole.plain.matchAll(ROLE_NAME)) {
      const name = cleanName(match[1]);
      if (name?.includes(" ") && !facts.names.some(fact => fact.name === name && fact.sentence.start === whole.start && fact.sentence.page === page)) facts.names.push({ name, sentence: around(match.index, match.index + match[0].length).sentence });
    }
    for (const [kind, pattern] of REFERENCES) for (const match of whole.plain.matchAll(pattern)) {
      facts.references.push({ kind, raw: match[1], value: match[1].toUpperCase().replace(/ *OF */, "/").replace(/[ -]/g, ""), sentence: around(match.index, match.index + match[0].length).sentence });
    }
    }
  }
  return facts;
}
