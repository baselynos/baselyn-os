// The feed grid's Live view (the grid should "reflect the actual business IG"): only the posts that
// are up (status "posted"), in the order the profile shows them. Instagram's own order is pinned posts first, then
// newest top-left, by when each went up. The OS has no Meta connection, so "when it went up" is read from the post's
// own link: a post's code (instagram.com/reel/<code>) is its media id in base 64, and the top of that id is the
// moment it was made (Instagram's ids: 41 bits of milliseconds since its own epoch, then 23 bits of shard and
// sequence). A post whose place can't be read that way (no link, or a link that doesn't name the post, like a /share/
// link) isn't guessed at: it goes last and the page names it, so the owner can paste its real link.
// Pure, no DOM: src/views/content/ig-grid.tsx draws it, test/social.test.ts and test/ig-grid-browser.test.ts hold it.

export type LivePost = { id: string; status: string; pinned: number; postedUrl: string | null; postedAt?: string | null; /** it went only to this other account */ postedTo?: string };
/** Why a live post has no place: no link at all, or a link that doesn't name the post. */
export type Unplaced = "no-link" | "unreadable";
export type Placed<T> = { post: T; at: number | null; why: Unplaced | null };

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const EPOCH = 1314220021721n; // Instagram's id epoch, in ms (2011-08-24)
// codes from before Instagram's time-based ids (2011-2012) are small numbers that would read as the epoch's first second
const FIRST = Number(EPOCH) + 86_400_000;
const KINDS = new Set(["p", "reel", "reels", "tv"]);

/** The post code in an instagram.com post or Reel link (`/p/<code>`, `/reel/<code>`, `/<user>/reel/<code>`…), or null.
 *  instagram.example, the reserved stand-in, reads the same: demo mode's made-up links are on it (AGENTS.md 6k), and a
 *  real post can't carry one (the server takes only instagram.com links). */
export function shortcodeOf(url: string | null | undefined): string | null {
  if (!url) return null;
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== "https:" || !/^((www\.|m\.)?instagram\.com|instagram\.example)$/i.test(u.hostname)) return null;
  const parts = u.pathname.split("/").filter(Boolean);
  // /share/… carries a token Instagram trades for the code on its side, not the code (server/urls.ts says the same)
  if (parts[0]?.toLowerCase() === "share") return null;
  const kind = (s?: string) => !!s && KINDS.has(s.toLowerCase());
  // /<kind>/<code> or /<user>/<kind>/<code> (a user may be called "reel": the kind after a user wins)
  const code = parts.length >= 3 && kind(parts[1]) ? parts[2] : kind(parts[0]) ? parts[1] : undefined;
  // a public post's code is 11 characters (older ones fewer); longer ones (private posts) carry more than the id
  return code && /^[A-Za-z0-9_-]{1,11}$/.test(code) ? code : null;
}

/** When the post in an Instagram link was made (ms since 1970), read from its code; null if the link doesn't say. */
export function linkTime(url: string | null | undefined, now = Date.now()): number | null {
  const code = shortcodeOf(url);
  if (!code) return null;
  let id = 0n;
  for (const ch of code) id = id * 64n + BigInt(ALPHABET.indexOf(ch));
  if (id >= 1n << 64n) return null;
  const at = Number((id >> 23n) + EPOCH);
  return at >= FIRST && at <= now + 86_400_000 ? at : null; // anything else isn't a real post id
}

/** For a "posted 3 days ago" line: when it went up, from its link, else when its link was added here. Never used for
 *  the grid's order. */
export function postedTime(p: Pick<LivePost, "postedUrl" | "postedAt">, now = Date.now()): number | null {
  const at = linkTime(p.postedUrl, now) ?? (p.postedUrl && p.postedAt ? Date.parse(p.postedAt) : NaN);
  return Number.isFinite(at) ? at : null;
}

/** A made-up post link for a moment, on instagram.example (demo mode's sample posts): the code a post made then would
 *  have, with `low` as its shard and sequence bits. */
export function linkFor(at: number, low = 0x1f3a9n) {
  let id = ((BigInt(Math.round(at)) - EPOCH) << 23n) | (low & ((1n << 23n) - 1n)), code = "";
  while (id > 0n) { code = ALPHABET[Number(id % 64n)] + code; id /= 64n; }
  return `https://instagram.example/p/${code}/`;
}

/** The live grid: posted posts only, and none that went only to another account. Pinned ones first, in the plan's order (the plan keeps its pins first, in pin
 *  order); then newest first by when each went up, a tie kept in the plan's order; then the ones with no readable time
 *  (`unplaced`), in the plan's order. `plan` is the planned grid, top-left first. */
export function liveGrid<T extends LivePost>(plan: T[], now = Date.now()): { posts: T[]; placed: Placed<T>[]; unplaced: T[] } {
  const live = plan.map((post, i) => ({ post, i, at: linkTime(post.postedUrl, now) })).filter((x) => x.post.status === "posted" && !x.post.postedTo);
  const pins = live.filter((x) => x.post.pinned > 0);
  const rest = live.filter((x) => !(x.post.pinned > 0));
  const timed = rest.filter((x) => x.at != null).sort((a, b) => b.at! - a.at! || a.i - b.i);
  const none = rest.filter((x) => x.at == null);
  const why = (p: T): Unplaced => (p.postedUrl ? "unreadable" : "no-link");
  const placed = [...pins, ...timed, ...none].map((x) => ({ post: x.post, at: x.at, why: none.includes(x) ? why(x.post) : null }));
  return { posts: placed.map((x) => x.post), placed, unplaced: none.map((x) => x.post) };
}
