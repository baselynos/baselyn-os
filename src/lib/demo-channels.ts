// Demo mode's channels (Crew → Channels): made-up sections, channels and posts, with the sample crew posting in them.
// Nothing here is real: sample agents (lib/demo-crew.ts), OP-NN videos, *.example links. The chats a thread opens are
// the sample Crew chats, so Open thread lands on one.
import { DEMO_PROFILES, demoSessions } from "./demo-crew.ts";
import { firstLine, threadKey, type CatchUp, type ChannelPost, type ChannelRow, type Feed, type Overview, type Section, type ThreadRef, type ThreadState } from "./channels.ts";
import { STOCK } from "./instance.ts";
import type { Updates } from "./crew-updates.ts";

const at = (minsAgo: number) => new Date(Date.now() - minsAgo * 60_000).toISOString();
const P = DEMO_PROFILES, first = P[0], second = P[1] ?? P[0], third = P[2] ?? P[0], fourth = P[3] ?? P[0];
const who = (p: { id: string; name: string }) => ({ by: p.id === "default" ? first.name.toLowerCase() : p.id, byName: p.name });

const SECTIONS: Section[] = [
  { id: "sec-de000001", name: "Inbox & Capture", order: 0 },
  { id: "sec-de000002", name: "Command Center", order: 1 },
  { id: "sec-de000003", name: "Research & Creative", order: 2 },
];
type Sample<P = ChannelPost> = { id: string; sectionId: string; slug: string; description: string; agent?: string; autoReply?: boolean; readMinsAgo: number; posts: P[]; states?: Record<string, ThreadState> };
const thread = (profile: string, session: string): ThreadRef => ({ profile, session });
const GENERAL = STOCK ? thread(first.id, "demo-mira-1") : thread(first.id, demoSessions(first.id)[0]?.id ?? "demo-chat-1");
const RESEARCH = STOCK ? thread(third.id, third === first ? "demo-mira-2" : "demo-jade-1") : thread(third.id, (third === first ? demoSessions(first.id)[1] : demoSessions(third.id)[0])?.id ?? "demo-chat-2");
const FILED = STOCK ? thread(second.id, second === first ? "demo-mira-4" : "demo-apollo-1") : thread(second.id, (second === first ? demoSessions(first.id)[3] : demoSessions(second.id)[0])?.id ?? "demo-chat-4");

const WRITTEN: Sample<Omit<ChannelPost, "seq">>[] = [
  { id: "ch-de000001", sectionId: SECTIONS[0].id, slug: "inbox", description: "Anything to sort later. Drop it here.", readMinsAgo: 5, posts: [
    { id: "pde0000000001", at: at(26 * 60), kind: "post", by: "owner", byName: "You", body: "Idea: a two-minute tour of the command desk for the channel trailer.", links: [] },
    { id: "pde0000000002", at: at(3 * 60), kind: "post", by: "owner", byName: "You", body: "Ask the print shop about matte stock for the Pocket Class cards.", links: [] },
  ] },
  { id: "ch-de000002", sectionId: SECTIONS[0].id, slug: "links", description: "Links worth keeping, with a line on why.", readMinsAgo: 200, posts: [
    { id: "pde0000000011", at: at(2 * 24 * 60), kind: "post", by: "owner", byName: "You", body: "Good breakdown of pacing in short tutorials: https://videos.example/pacing-in-90-seconds", links: [] },
    { id: "pde0000000012", at: at(95), kind: "post", ...who(third), title: "Three reads for the OP-03 script", body: "- A plain-English guide to home backups\n- Why checklists beat memory\n- A teardown of a five-minute explainer", links: [
      { label: "Home backups, plainly", url: "https://docs.example/home-backups" }, { label: "Checklists beat memory", url: "https://reads.example/checklists" }, { label: "Explainer teardown", url: "https://videos.example/teardown-5-min" },
    ] },
  ] },
  { id: "ch-de000003", sectionId: SECTIONS[1].id, slug: "general", description: "Day-to-day talk with your agent.", agent: first.id, autoReply: true, readMinsAgo: 30, states: { [threadKey(GENERAL)]: { mark: "new", writable: true } }, posts: [
    { id: "pde0000000021", at: at(22 * 60), kind: "thread", by: "owner", byName: "You", body: "What's left before OP-02 can record?", links: [], threadRef: GENERAL,
      answer: { state: "done", at: at(22 * 60 - 2), text: "Two things:\n\n1. The run-of-show needs your OK on the cold open.\n2. Slide 4 still has placeholder numbers.\n\nEverything else is ready." } },
    { id: "pde0000000022", at: at(16), kind: "thread", by: "owner", byName: "You", body: "Cold open is approved. Tighten the intro to 20 seconds.", links: [], threadRef: GENERAL,
      answer: { state: "done", at: at(14), text: "Done. The intro runs 19 seconds now, and the run-of-show is updated. Want me to send the new version to the editor?" } },
  ] },
  { id: "ch-de000004", sectionId: SECTIONS[1].id, slug: "recaps", description: "What the crew finished: morning briefs, end-of-day recaps.", readMinsAgo: 9 * 60, posts: [
    { id: "pde0000000031", at: at(26 * 60), kind: "post", ...who(first), title: "End of day", body: "**Done today**\n\n- OP-02 run-of-show drafted\n- Pocket Class landing copy, second pass\n\n**Tomorrow**\n\n- Thumbnail options for OP-01", links: [] },
    { id: "pde0000000032", at: at(130), kind: "post", ...who(first), title: "Morning brief", body: "**Today**\n\n- Record OP-02 at 10:00\n- Review two thumbnail options\n- One invoice goes out this afternoon\n\nNothing is blocked.", links: [] },
    { id: "pde0000000033", at: at(48), kind: "post", ...who(fourth), title: "Backups verified", body: "Last night's backup finished and a test restore of one folder matched. Next check is Friday.", links: [{ label: "Backup report", url: "https://status.example/backups/last-night" }] },
  ] },
  { id: "ch-de000005", sectionId: SECTIONS[2].id, slug: "research", description: "Questions to look into, and what came back.", agent: third.id, autoReply: false, readMinsAgo: 400, states: { [threadKey(RESEARCH)]: { mark: "working", writable: true } }, posts: [
    { id: "pde0000000041", at: at(7), kind: "thread", by: "owner", byName: "You", body: `@${third.name} which three questions do beginners ask most about home backups?`, links: [], threadRef: RESEARCH, answer: { state: "working", at: at(7), text: "" } },
  ] },
  { id: "ch-de000006", sectionId: SECTIONS[2].id, slug: "studio", description: "Images, video, voice and music in the works.", readMinsAgo: 3 * 60, states: { [threadKey(FILED)]: { writable: true } }, posts: [
    { id: "pde0000000051", at: at(4 * 60), kind: "filed", by: "owner", byName: "You", title: "OP-01 thumbnail A/B", body: "", links: [], threadRef: FILED },
    { id: "pde0000000052", at: at(40), kind: "post", ...who(second), title: "Thumbnail B needs your pick", needsYou: true, body: "Both versions are in the Library. B reads better small, A has the stronger face. Which one goes on OP-01?", links: [] },
  ] },
];

// each post's place in its channel, as the server gives one: 1, 2, 3…
const SAMPLES: Sample[] = WRITTEN.map((s) => ({ ...s, posts: s.posts.map((p, i) => ({ ...p, seq: i + 1 })) }));

const READ = new Map(SAMPLES.map((s) => [s.id, at(s.readMinsAgo)])); // (fixed when the page loads, as the posts' times are)
/** How far a sample channel is read: the place of the last post made before it was last read. */
const readSeq = (s: Sample) => s.posts.filter((p) => p.at <= READ.get(s.id)!).length;
function rowOf(s: Sample, order: number): ChannelRow {
  const read = READ.get(s.id)!, fresh = s.posts.filter((p) => p.by !== "owner" && p.seq > readSeq(s)), marks = Object.values(s.states ?? {});
  return {
    id: s.id, sectionId: s.sectionId, slug: s.slug, name: s.slug, description: s.description, defaultAgent: s.agent ?? null, project: null, autoReply: !!s.autoReply, archived: false, order,
    lastActivity: s.posts.at(-1)?.at ?? null, lastReadAt: read, readSeq: readSeq(s), createdAt: at(30 * 24 * 60),
    unread: fresh.length + marks.filter((m) => m.mark === "new" || m.mark === "needs").length, needsYou: fresh.filter((p) => p.needsYou).length + marks.filter((m) => m.mark === "needs").length,
    threads: new Set(s.posts.flatMap((p) => (p.threadRef ? [threadKey(p.threadRef)] : []))).size,
  };
}
const rows = () => SAMPLES.map((s, i) => rowOf(s, i));

export function demoChannels(): Overview {
  const channels = rows();
  return { sections: SECTIONS, channels, agents: P.map((p) => ({ id: p.id, name: p.name })), unread: channels.reduce((n, c) => n + c.unread, 0), needsYou: channels.reduce((n, c) => n + c.needsYou, 0), postsNeedYou: demoUpdates().needs.length, filed: { [threadKey(FILED)]: "ch-de000006" } };
}
export function demoChannelFeed(id: string): Feed | null {
  const i = SAMPLES.findIndex((s) => s.id === id), s = SAMPLES[i];
  if (!s) return null;
  return { channel: rowOf(s, i), section: SECTIONS.find((x) => x.id === s.sectionId) ?? null, posts: s.posts, more: false, threads: s.states ?? {} };
}
export function demoCatchUp(): CatchUp {
  const channels = rows().filter((c) => c.unread || c.needsYou).map((c) => {
    const s = SAMPLES.find((x) => x.id === c.id)!;
    return {
      id: c.id, slug: c.slug, name: c.name, section: SECTIONS.find((x) => x.id === c.sectionId)?.name ?? "", unread: c.unread, needsYou: c.needsYou,
      posts: s.posts.filter((p) => p.by !== "owner" && p.seq > c.readSeq).reverse().slice(0, 5).map((p) => ({ id: p.id, at: p.at, by: p.by, byName: p.byName, title: p.title ?? "", text: firstLine(p.body, 200), needsYou: !!p.needsYou })),
      threads: Object.entries(s.states ?? {}).flatMap(([key, st]) => (st.mark === "new" || st.mark === "needs" ? [{ profile: key.split(":")[0], session: key.split(":").slice(1).join(":"), mark: st.mark }] : [])),
    };
  }).sort((a, b) => Number(b.needsYou > 0) - Number(a.needsYou > 0));
  return { unread: channels.reduce((n, c) => n + c.unread, 0), needsYou: channels.reduce((n, c) => n + c.needsYou, 0), channels };
}
export const DEMO_CHANNEL_IDS = SAMPLES.map((s) => s.id);

/** Crew → Updates in demo mode: the sample agents' posts, together. */
export function demoUpdates(channel?: string | null): Updates {
  const said = (s: Sample) => s.posts.filter((p) => p.by !== "owner" && !p.threadRef), posting = SAMPLES.filter((s) => said(s).length);
  const posts = posting.filter((s) => !channel || s.id === channel).flatMap((s) => said(s).map((p) => ({ ...p, channel: s.id, source: s.slug, fresh: p.seq > readSeq(s) })));
  posts.sort((a, b) => b.at.localeCompare(a.at));
  return { posts, needs: posts.filter((p) => p.fresh && p.needsYou), next: null, tops: {}, sources: posting.map((s) => ({ id: s.id, name: s.slug })) };
}
