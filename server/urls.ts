// Link identity: the same video or post saved twice should be one idea, whatever tracking junk it came with.
export function youtubeId(raw: string) {
  try {
    const u = new URL(raw);
    const h = u.hostname.replace(/^(www|m|music)\./, "");
    if (h === "youtu.be") return u.pathname.slice(1).split("/")[0] || null;
    if (h !== "youtube.com" && h !== "youtube-nocookie.com") return null;
    if (u.searchParams.get("v")) return u.searchParams.get("v");
    const m = u.pathname.match(/^\/(shorts|live|embed|v)\/([\w-]{6,})/);
    return m ? m[2] : null;
  } catch { return null; }
}

// Instagram: a post's shortcode is the post. /p/, /reel/, /reels/, /tv/ and /<user>/reel/ all open it, on any spelling
// of the host, and whatever rides in the query (igsh, img_index, utm_…) is sharing junk. Instagram serves the same
// post at /p/<code> and /reel/<code>, so the code alone says two links are one post; the path only keeps the
// spelling the link came with (a Reel stays /reel/, a photo or carousel stays /p/). /share/… links carry a token
// Instagram trades for the code on its side, so they stay as they are.
const IG_HOST = /^(?:(?:www|m)\.)?instagram\.com$|^(?:www\.)?instagr\.am$/;
const IG_NOT_A_USER = new Set(["share", "stories", "explore", "accounts", "direct", "about", "legal"]);
export function instagramPost(raw: string): { code: string; kind: "reel" | "p" } | null {
  try {
    const u = new URL(raw.trim());
    if (!IG_HOST.test(u.hostname)) return null;
    const m = u.pathname.match(/^\/(?:([\w.]+)\/)?(p|reels?|tv)\/([\w-]{5,})(?:\/|$)/);
    if (!m || m[3] === "audio" || (m[1] && IG_NOT_A_USER.has(m[1].toLowerCase()))) return null;
    return { code: m[3], kind: m[2] === "p" ? "p" : "reel" };
  } catch { return null; }
}

export function normalizeUrl(raw: string) {
  try {
    const yt = youtubeId(raw);
    if (yt) return `https://www.youtube.com/watch?v=${yt}`;
    const ig = instagramPost(raw);
    if (ig) return `https://www.instagram.com/${ig.kind}/${ig.code}`;
    const u = new URL(raw.trim());
    u.hash = "";
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid|mc_|ref$|ref_src|s$|si$|share_id|igsh)/i.test(k)) u.searchParams.delete(k);
    if (/(^|\.)reddit\.com$/.test(u.hostname)) u.hostname = "www.reddit.com";
    if (u.hostname === "twitter.com" || u.hostname === "mobile.twitter.com" || u.hostname === "www.x.com") u.hostname = "x.com";
    if (IG_HOST.test(u.hostname)) u.hostname = "www.instagram.com";
    return u.toString().replace(/\/$/, "");
  } catch { return raw.trim(); }
}

/** Two links to the same thing, however each was spelled (an Instagram post's /p/ and /reel/ included). */
export function sameLink(a: string, b: string) {
  if (!a || !b) return false;
  if (normalizeUrl(a) === normalizeUrl(b)) return true;
  const x = instagramPost(a), y = instagramPost(b);
  return !!(x && y && x.code === y.code);
}

// Every web link in a blob of pasted text, in order, without trailing punctuation.
export function extractUrls(text: string) {
  const out: string[] = [];
  for (const m of String(text).matchAll(/https?:\/\/[^\s<>"'`)\]]+/g)) {
    const u = m[0].replace(/[.,;:!?]+$/, "");
    try { new URL(u); out.push(u); } catch {}
  }
  return out;
}
