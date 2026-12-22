/** Search normalization is derived from source only. Never replace stored OCR text/spans. */
export function normalizeSearchText(value:string):string {
  return value.normalize("NFKC").toLowerCase()
    .replace(/[०-९]/gu, d=>String(d.charCodeAt(0)-0x966))
    .replace(/[‐‑‒–—−]/gu,"-")
    .replace(/[\u200b\u200c\u200d\ufeff]/gu,"")
    .replace(/\s+/gu," ").trim();
}
export function lexicalTerms(value:string):string[] {
  return [...normalizeSearchText(value).matchAll(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu)]
    .map(m=>m[0]).filter(t=>t.length<=96);
}
export function citationKeys(value:string):string[] {
  const s=normalizeSearchText(value);
  const keys=new Set<string>();
  const add=(kind:string,token:string)=>{const key=kind+":"+token.replace(/\s+/gu,"");if(key.length<=128)keys.add(key);};
  // Keep subsection, article and section distinctions. A base key also permits a broad section query.
  for(const m of s.matchAll(/(?:\bsection\b|\bsec\.?\s|\bs\.\s|धारा)\s*(\d+[a-z]?(?:\s*\(\s*[\da-z]+\s*\))*)/giu)) {
    add("section",m[1]);add("section",m[1].split("(")[0].trim());
  }
  for(const m of s.matchAll(/(?:\barticle\b|\bart\.?\s|अनुच्छेद)\s*(\d+[a-z]?(?:\s*\(\s*[\da-z]+\s*\))*)/giu)) {
    add("article",m[1]);add("article",m[1].split("(")[0].trim());
  }
  // Exact docket and neutral citations. Keep separators (not a fuzzy title match).
  for(const m of s.replace(/\b(?:case\s+)?no\.\s*/gu,"").matchAll(/(?<![\p{L}\p{N}])(?:[a-z]+(?:\s*[-./]\s*[a-z]+)*\s*[-./]\s*\d{1,8}(?:\s*[-./]\s*\d{2,8})+|\d{1,8}\s*\/\s*(?:19|20)\d{2})(?![\p{L}\p{N}])/giu)) add("case",m[0]);
  for(const m of s.matchAll(/\(?\b(?:19|20)\d{2}\)?\s+\d+\s+(?:scc|air|scr)\s+\d+\b/giu)) add("report",m[0].replace(/[()]/g,""));
  return [...keys].sort();
}
export function termFrequencies(value:string) {
  const terms=lexicalTerms(value);const frequencies=new Map<string,number>();
  for(const term of terms)frequencies.set(term,(frequencies.get(term)||0)+1);
  return {termCount:terms.length,frequencies:[...frequencies].map(([term,tf])=>({term,tf}))};
}
