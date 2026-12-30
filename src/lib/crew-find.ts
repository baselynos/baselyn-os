// Crew search matching, shared by the server index (server/crew-search.ts) and the find bar in the browser, so a
// result's hit count, its snippet and the highlights in the open conversation all agree on what "a match" is:
// case-insensitive substring, like find-in-page. Several words must all appear in a message ("plain AND");
// "quoted words" match as one phrase. Terms under 2 characters are ignored (they'd match nearly everything).

export function parseTerms(q: string): string[] {
  const out: string[] = [];
  for (const m of String(q ?? "").matchAll(/"([^"]+)"|(\S+)/g)) {
    const t = (m[1] ?? m[2]).trim();
    if ([...t].length >= 2 && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  return out.slice(0, 8);
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// One regex for every term; longest first so "invoice" wins over "in" at the same spot.
export const matcher = (terms: string[]) =>
  terms.length ? new RegExp([...terms].sort((a, b) => b.length - a.length).map(esc).join("|"), "giu") : null;

export const countHits = (text: string, re: RegExp | null) => (re ? [...text.matchAll(re)].length : 0);

export type Part = [string, 0 | 1]; // [text, 1 = the match]

// markdown punctuation out of a one-line preview (the conversation view renders it properly)
const plain = (t: string) => t.replace(/```\w*|`|\*\*|__|~~/g, "").replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+\.)\s+/gm, "");

// A short window around the first hit, cut on word boundaries, with every hit inside it marked.
export function snippet(text: string, re: RegExp | null, before = 60, after = 120): Part[] {
  const flat = plain(text).replace(/\s+/g, " ").trim();
  const first = re ? flat.search(new RegExp(re.source, "iu")) : -1;
  if (first < 0) return [[flat.slice(0, before + after) + (flat.length > before + after ? "…" : ""), 0]];
  let a = Math.max(0, first - before), b = Math.min(flat.length, first + after);
  if (a > 0) { const sp = flat.indexOf(" ", a); if (sp >= 0 && sp < first) a = sp + 1; }
  if (b < flat.length) { const sp = flat.lastIndexOf(" ", b); if (sp > first + 20) b = sp; }
  const win = flat.slice(a, b);
  const out: Part[] = [];
  let at = 0;
  for (const m of win.matchAll(new RegExp(re!.source, "giu"))) {
    if (!m[0]) continue;
    if (m.index! > at) out.push([win.slice(at, m.index), 0]);
    out.push([m[0], 1]);
    at = m.index! + m[0].length;
  }
  if (at < win.length) out.push([win.slice(at), 0]);
  if (a > 0) out.unshift(["…", 0]);
  if (b < flat.length) out.push(["…", 0]);
  return out;
}
