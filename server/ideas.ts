// Ideas as an inbox: paste a pile of links and each becomes a saved idea with a preview; videos land in Watch
// later with their length, and "Rank my queue" sorts them into must-watch / worth it / skim at 2× / skip.
// Ranking sees only the queue items, the owner's own focus note and (if he ticks it) his video project titles.
import * as C from "./content.ts";
import * as U from "./unfurl.ts";
import { extractUrls, normalizeUrl, sameLink } from "./urls.ts";
import { ask, helperFor } from "./ai.ts";
import { parseJsonAnswer } from "./codex.ts";
import { ContentError } from "./content-files.ts";
import { named } from "./instance.ts";
import { DIGEST_TAG, shelfOf } from "../src/lib/ideas.ts";
import { canWatch } from "./watch-for-me.ts";

// A preview that arrives for an idea saved as a bare URL gives it a real title.
U.onPreview((p) => {
  if (p.error || !p.title) return;
  C.db.prepare("update ideas set title = ?, kind = case when kind = 'link' and ? = 'youtube' then 'video' else kind end where url = ? and (title = url or title = '')")
    .run(p.title, p.kind, p.url);
});

export function list(opts: { archived?: boolean } = {}) {
  const items = C.ideas(!!opts.archived);
  const prev = U.previews(items.map((i) => i.url).filter(Boolean));
  const able = canWatch();
  return items.map((i) => ({ ...i, canWatch: able(i.url), preview: prev[i.url] ?? null, previewPending: !!i.url && !prev[i.url] && U.isPending(i.url) }));
}

/** For agents (GET /os/api/agent/content/ideas): saved ideas newest first, each with its whole note. Read-only: only
 *  previews already fetched come along, so a read never starts a fetch. tag = every tag given (comma-separated),
 *  q = every word somewhere in the title, note, link, tags or preview, by = who saved it, url = that link however
 *  it's spelled. Archived ideas stay out. */
export const AGENT_LIMIT = { default: 50, max: 200 };
export function forAgent(f: { tag?: string | null; q?: string | null; by?: string | null; url?: string | null; limit?: string | number | null } = {}) {
  const lower = (v: unknown) => String(v ?? "").trim().toLowerCase();
  const tags = lower(f.tag).split(",").map((t) => t.trim()).filter(Boolean);
  const words = lower(f.q).split(/\s+/).filter(Boolean);
  const by = lower(f.by), url = String(f.url ?? "").trim();
  const n = Math.floor(Number(f.limit));
  const limit = Number.isFinite(n) && n > 0 ? Math.min(n, AGENT_LIMIT.max) : AGENT_LIMIT.default;
  const all = C.ideas(false);
  const prev = U.cached(all.map((i) => i.url).filter(Boolean));
  const hits = all.filter((i) => {
    if (by && !(i.createdBy.toLowerCase() === by || (by === "owner" && i.createdBy.toLowerCase() === "bruce"))) return false;
    if (tags.length && !tags.every((t) => i.tags.some((x) => x.toLowerCase() === t))) return false;
    if (url && !sameLink(i.url, url)) return false;
    if (words.length) {
      const p = prev[i.url];
      const hay = [i.title, i.note, i.url, i.tags.join(" "), p?.title, p?.author, p?.description].filter(Boolean).join(" ").toLowerCase();
      if (!words.every((w) => hay.includes(w))) return false;
    }
    return true;
  });
  const slim = (p: U.Preview | undefined) => p && !p.error
    ? { title: p.title, site: p.site, author: p.author, description: p.description, published: p.published, durationSec: p.durationSec, views: p.views } : null;
  return {
    total: hits.length, limit,
    ideas: hits.slice(0, limit).map((i) => ({
      id: i.id, kind: i.kind, url: i.url, title: i.title, note: i.note, tags: i.tags, source: i.source,
      createdBy: i.createdBy, createdAt: i.createdAt, projectId: i.projectId, queue: i.queue, watchedAt: i.watchedAt, shelf: shelfOf(i), takeaway: i.takeaway, preview: slim(prev[i.url]),
      ...(shelfOf(i) === "film" ? { pictures: i.pictures, takes: i.takes, video: i.videoId, roll: i.roll, again: i.again } : {}),
    })),
  };
}

/** Everything pasted at once: each link becomes an idea (duplicates skipped); text with no links becomes a note. */
export function addFromText(input: any, by = "bruce") {
  const text = String(input?.text ?? "").slice(0, 200_000);
  const urls = [...new Set(extractUrls(text).map(normalizeUrl))].slice(0, 200);
  const added: C.Idea[] = [], skipped: string[] = [];
  if (!urls.length) {
    if (!text.trim()) throw new ContentError(400, "nothing to save");
    added.push(C.addIdea({ title: text.trim().split("\n")[0].slice(0, 120), note: text.trim(), kind: "note", tags: input?.tags }, by));
    return { added, skipped };
  }
  for (const url of urls) {
    const have = C.ideaByUrl(url);
    // (one that slid into Old goes back on Watch Later: C.addIdea)
    if (have && !(have.queue && shelfOf(have) === "old" && input?.queue !== false)) { skipped.push(url); continue; }
    const idea = C.addIdea({ url, title: url, source: input?.source, tags: input?.tags, queue: typeof input?.queue === "boolean" ? input.queue : undefined }, by);
    added.push(idea);
    U.want(url);
  }
  if (added.length > 1) C.log(by, "idea.bulk", null, `saved ${added.length} links${skipped.length ? ` (${skipped.length} already saved)` : ""}`);
  return { added, skipped };
}

/** One of the digest's picks, saved the way the computer saves it: a video to Watch Later, anything else to Ideas. */
export function addPick(name: string, date: string, pick: { n: number; title: string; summary: string; url: string; links: { text: string; url: string }[] }, by = "bruce") {
  const others = pick.links.slice(1).map((l) => `${l.text}: ${l.url}`).join("\n"), title = U.cached([pick.url])[pick.url]?.title || pick.title;
  const idea = C.addIdea({ url: pick.url, title, queue: !!U.youtubeId(pick.url), source: "digest", tags: [DIGEST_TAG],
    note: [pick.summary, others, `From ${name}, ${date} (pick ${pick.n}).`].filter(Boolean).join("\n\n") }, by);
  U.want(idea.url);
  return idea;
}

const RANKER = named(`You sort Bruce's watch-later queue so his limited time goes to the right videos.
For every item decide:
- priority: "must" (directly useful now), "worth" (good, not urgent), "skim" (get the gist fast), "skip" (not worth his time)
- speed: "1x" for dense or hands-on material he'd follow along with, "1.5x" for solid talks, "2x" for news, recaps, reactions and talky videos
- reason: one specific sentence, at most 18 words, about why — tied to his focus when it applies
Order the list best value-per-minute first. Use only the item data given and Bruce's own notes below; don't invent facts about any video.
Return ONLY JSON: {"items": [{"id": "…", "priority": "must", "speed": "2x", "reason": "…"}]}`);

export async function rank(input: any, by = "bruce") {
  const via = helperFor(input?.via);
  const items = list().filter((i) => shelfOf(i) === "watch" && i.url);
  if (!items.length) throw new ContentError(400, "Watch later is empty");
  const focus = String(input?.focus ?? "").trim().slice(0, 2000);
  const projects = input?.projects ? C.list().filter((p) => p.status !== "published").map((p) => `${p.code} ${p.title}${p.fields.topic ? ` — ${p.fields.topic.slice(0, 120)}` : ""}`) : [];
  const rows = items.map((i) => ({
    id: i.id, title: i.preview?.title || i.title, channel: i.preview?.author ?? i.preview?.site ?? null,
    minutes: i.preview?.durationSec ? Math.round(i.preview.durationSec / 60) : null, views: i.preview?.views ?? null,
    published: i.preview?.published?.slice(0, 10) ?? null, site: i.preview?.site ?? null, source: i.source,
    description: (i.preview?.description ?? "").slice(0, 280), bruce_note: i.note?.slice(0, 280) || null,
  }));
  const prompt = [
    focus ? `${named("BRUCE'S FOCUS RIGHT NOW (he wrote this):")}\n${focus}\n` : "",
    projects.length ? `${named("HIS VIDEO PROJECTS IN PROGRESS (he chose to include these):")}\n${projects.join("\n")}\n` : "",
    `QUEUE (${rows.length} items):\n${JSON.stringify(rows)}`,
  ].filter(Boolean).join("\n");
  const out = await ask(via, RANKER, prompt, { timeoutMs: 240_000, model: input?.model });
  const j = parseJsonAnswer(out.text);
  const got = (Array.isArray(j?.items) ? j.items : []) as any[];
  const known = new Set(items.map((i) => i.id));
  const now = new Date().toISOString();
  const who = `${out.via}${out.model && out.model !== out.via ? ` (${out.model})` : ""}`;
  let n = 0;
  C.db.exec("begin");
  try {
    for (const g of got) {
      if (!known.has(g?.id)) continue;
      const pr = ["must", "worth", "skim", "skip"].includes(g.priority) ? g.priority : "worth";
      const sp = ["1x", "1.5x", "2x"].includes(g.speed) ? g.speed : null;
      C.db.prepare("update ideas set priority = ?, speed = ?, reason = ?, rank_n = ?, ranked_at = ?, ranked_by = ? where id = ?")
        .run(pr, sp, String(g.reason ?? "").slice(0, 300), ++n, now, who, g.id);
      known.delete(g.id);
    }
    C.db.exec("commit");
  } catch (e) { C.db.exec("rollback"); throw e; }
  C.log(by, "ideas.rank", null, `ranked ${n} videos in Watch later with ${who}${focus ? " for “" + focus.slice(0, 60) + "”" : ""}`);
  return { ranked: n, missed: known.size, by: who, items: list() };
}
