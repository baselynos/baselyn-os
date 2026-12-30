// X's own way of counting a post (twitter-text v3): most Latin/Greek/Cyrillic characters weigh 1, everything else
// (CJK, emoji…) weighs 2, and every http(s) link counts as 23 because X wraps it in t.co. 280 is the limit without
// X Premium. Shared by the X view (live counter) and the server (the suggestion prompt's hard limit).
export const X_LIMIT = 280;
const URL_WEIGHT = 23;
const URL_RE = /https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]'”’]/giu;
const LIGHT: [number, number][] = [[0, 4351], [8192, 8205], [8208, 8223], [8242, 8247]];
const light = (cp: number) => LIGHT.some(([a, b]) => cp >= a && cp <= b);

function weigh(text: string) {
  let n = 0;
  const seg = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
  const parts = seg ? [...seg.segment(text)].map((s) => s.segment) : [...text];
  for (const g of parts) {
    if (/\p{Extended_Pictographic}/u.test(g)) { n += 2; continue; } // an emoji (even a ZWJ family) is one 2-weight character
    for (const ch of g) n += light(ch.codePointAt(0)!) ? 1 : 2;
  }
  return n;
}

export function xLength(text: string) {
  let n = 0, last = 0;
  for (const m of text.matchAll(URL_RE)) {
    n += weigh(text.slice(last, m.index)) + URL_WEIGHT;
    last = m.index! + m[0].length;
  }
  return n + weigh(text.slice(last));
}

/** The status id in an x.com / twitter.com post link, or null. */
export function xStatusId(url: string | null | undefined) {
  const m = String(url ?? "").match(/^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/[^/]+\/status(?:es)?\/(\d{5,25})/i);
  return m ? m[1] : null;
}

/** x.com's own composer, pre-filled. A reply targets the post; a quote puts the post's link at the end. The owner presses Post. */
export function xIntentUrl(d: { kind: string; body: string; targetUrl?: string | null }) {
  const q = new URLSearchParams();
  const id = xStatusId(d.targetUrl);
  if (d.kind === "quote" && d.targetUrl) q.set("text", `${d.body.trim()}\n${d.targetUrl}`);
  else q.set("text", d.body.trim());
  if (d.kind === "reply" && id) q.set("in_reply_to", id);
  return `https://x.com/intent/post?${q}`;
}
