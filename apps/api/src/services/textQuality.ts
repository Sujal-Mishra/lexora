/**
 * Spots PDF text layers that do not say what the page shows, so the page image can be read instead.
 * Seen in real Indian court PDFs: scrambled font encodings, l e t t e r - s p a c e d text,
 * Hindi typed in pre-Unicode fonts such as Kruti Dev, and words run together.
 */
export type TextFault = "symbols" | "spaced" | "legacy-hindi" | "joined";

const NEUTRAL = /^(?:(?=.*\p{N})[\p{N}.,:;/()[\]₹-]+|([-_.*=|~•:])\1*|[ivxlc]+[.)]?)$/iu;
const WORD = /^["'“‘([]*\p{L}[\p{L}\p{M}'’.&/-]*\p{L}[\p{L}\p{M}]*["'”’)\].,;:?!-]*$/u;
// The commonest Hindi words (के, की, है, में, से, को, का, कि, और, नहीं, किया, यह, ने, पर, एवं) as Kruti Dev key strokes.
const LEGACY = new Set("ds dh gS gSa esa ls dks dk fd vkSj ugha fd;k ;g us ij ,oa vkjksih izkFkhZ vkosnu U;k;ky; vkns'k fnukad jkT; rFkk x;k Fkk Fkh gks gksus djus djrs ,d bl og tks lkFk tekur vfHk;qDr vijk/k Fkkuk mPp".split(" "));

export function textFault(text: string): TextFault | undefined {
  const tokens = text.split(/\s+/).filter(token => token && !NEUTRAL.test(token));
  if (tokens.length < 12) return undefined;
  const share = (test: (token: string) => boolean) => tokens.filter(test).length / tokens.length;
  // Short key strokes such as "ds" are also typists' initials, so several different words must appear.
  const legacy = tokens.map(token => token.replace(/[A,)\]]+$/, "")).filter(token => LEGACY.has(token));
  if (new Set(legacy).size >= 3 && legacy.length / tokens.length >= 0.05) return "legacy-hindi";
  if (share(token => /^\p{L}\p{M}*[.,;:]?$/u.test(token)) >= 0.4) return "spaced";
  // Words broken into bits: "Sou t h Sik k im". English has no one-letter words but "a" and "I".
  if (share(token => /^[b-hj-z]$/.test(token)) >= 0.06) return "spaced";
  if (share(token => WORD.test(token)) < 0.4) return share(token => /\p{Ll}\p{Lu}|\p{L}{22,}/u.test(token)) >= 0.25 ? "joined" : "symbols";
  if (share(token => /^\P{M}*$/u.test(token) && /\p{Ll}\p{Lu}\p{Ll}|\p{L}{22,}/u.test(token)) >= 0.25) return "joined";
  return undefined;
}
