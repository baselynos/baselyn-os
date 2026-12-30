// Channels on the phone (Crew → Channels on the OS; engine: server/channels.ts): every channel by section, what's unread
// and what needs the owner, and one channel's newest posts. Three buttons write, each through the call the OS's own
// Channels screen makes: a note dropped in, a link dropped in with a few words about it (both are notes: nobody is sent
// anything), and Mark read. Nothing here starts a chat, sends to an agent or touches Discord or a schedule; a message
// for an agent is written on the OS, or in a talk on the phone. Every look goes through `channels.look`, which writes
// nothing (no starting set is made, no reply is marked as not finished, Hermes is not asked who can be written to, the
// Crew list's records and rooms are read as they are). The OS tab's line is `channels.badge`, a count kept between saves.
//   ""             every channel, section by section, in the OS's own order      "unread"  only the ones with something new
//   <channel id>   one channel: what it's for, who answers there, its newest posts (older ones in parts)
import * as channels from "../../channels.ts";
import * as chatMarks from "../../chat-marks.ts";
import { config } from "../../config.ts";
import * as features from "../../features.ts";
import { listedChats } from "../../crew-search.ts";
import { ContentError } from "../../content-files.ts";
import { LIMITS, threadKey, webHref, type ChannelLink, type ChannelPost, type ChannelRow, type Feed, type ThreadState } from "../../../src/lib/channels.ts";
import { EXTRA_SOURCES, idOf, roster } from "../talks.ts";
import { buttons, card, count, cut, definePage, doc, fail, fields, finder, pathTo, row, say, section, shown as covered, text, to,
  type PageAct, type PageAction, type PageBlock, type PageCtx, type PageLink } from "./kit.ts";

const GONE = "That page is no longer there. Go back and open it again.";
const NO_CHANNEL = "That channel is no longer on your OS.";
const UNREAD = "Channels can't be read on your OS right now. Look at Channels in Crew on your OS.";
const CHANNEL = /^ch-[0-9a-f]{8}$/, PLACE = /^[1-9]\d{0,15}$/;
const PART = 20;           // posts in one part of a channel's page
const BODY = 3000;         // a post's words shown on the phone (the rest is on the OS)
const AGAIN_MS = 2 * 60_000; // the same note from the same phone this soon after is the same note (an answer lost on the way)
const WAIT_MS = 50;        // the longest one page waits on Hermes' databases while they're busy, all of them together

/** What Channels answered with a refusal (server/channels.ts `bad`), in the phone's words: a channel that's gone is not
 *  found; anything else is its own plain sentence, which every refusal there is. */
function guarded<T>(run: () => T, reading = false): T {
  try { return run(); }
  catch (error) {
    if (!(error instanceof ContentError)) throw error;
    if (error.code === 404) fail("not-found", NO_CHANNEL);
    if (error.code === 503 && reading) fail("failed", UNREAD);
    const said = error.message.trim();
    return fail("failed", said ? said.charAt(0).toUpperCase() + said.slice(1) : "That didn't go. Try again in a moment.");
  }
}
// (the channels' files are read once and kept in memory by server/channels.ts, as for the OS's own screen; the Crew
// list's marks for the chats a channel links are a read-only look at Hermes' database)
const chatsNow = () => (features.on("crew") ? chatMarks.settle({ look: true }) : Promise.resolve());
const overview = () => guarded(() => channels.look(() => channels.overview()), true);

/** An agent's name on this OS, from its profile id. */
const nameOf = (profile: string | null | undefined) => {
  if (!profile) return "";
  const known = config.hermes.profiles.find((p) => p.id === profile);
  return known?.name ?? profile.charAt(0).toUpperCase() + profile.slice(1);
};
const hash = (name: string) => `#${name}`;

// ---- the list ----

const READ_ACT: PageAction = { id: "read", label: "Mark read" };
const waiting = (c: ChannelRow) => c.unread > 0 || c.needsYou > 0;
function channelRow(c: ChannelRow): PageBlock {
  return row(cut(hash(c.name), 60), {
    id: c.id,
    sub: [cut(c.description, 90), c.lastActivity ? say.lately(c.lastActivity) : "No posts yet"].filter(Boolean).join(" · "),
    lead: { dot: c.needsYou ? "alert" : c.unread ? "live" : "quiet" },
    value: c.needsYou ? "Needs you" : c.unread ? `${c.unread.toLocaleString("en-US")} new` : undefined,
    ...(c.needsYou ? { tone: "alert" as const } : {}),
    open: to.path(pathTo(c.id)),
    // press and hold (or slide, in an app that draws a slide) to mark one read from the list
    ...(waiting(c) ? { actions: [READ_ACT], slide: READ_ACT.id } : {}),
  });
}

function list(ctx: PageCtx, onlyNew: boolean) {
  const o = overview(), has = finder(ctx.q), names = new Map(o.sections.map((s) => [s.id, s.name]));
  const fresh = o.channels.filter(waiting).length;
  const shown = o.channels.filter((c) => (!onlyNew || waiting(c)) && has(hash(c.name), c.description, names.get(c.sectionId)));
  // (the overview lists them section by section, in the OS's own order; at most 120 channels are open at once)
  const blocks: PageBlock[] = [];
  for (const s of o.sections) {
    const mine = shown.filter((c) => c.sectionId === s.id);
    if (mine.length) blocks.push(section(s.name, mine.length, mine.some((c) => c.needsYou > 0)), ...mine.map(channelRow));
  }
  return doc("Channels", blocks, {
    sub: o.needsYou ? [count(o.needsYou, "needs you", "need you"), o.unread ? `${o.unread.toLocaleString("en-US")} unread` : ""].filter(Boolean).join(" · ")
      : o.unread ? `${o.unread.toLocaleString("en-US")} unread` : o.channels.length ? "All caught up" : undefined,
    tabs: [{ label: "All", path: "", on: !onlyNew, count: o.channels.length }, { label: "Unread", path: "unread", on: onlyNew, count: fresh }],
    search: { hint: "Find a channel" },
    empty: ctx.q ? "No channel matches that." : onlyNew ? "All caught up." : "No channels yet. Open Channels in Crew on your OS to start them.",
    every: 30,
  });
}

// ---- one channel ----

/** Markdown's own marks taken off, line by line, so a post reads as words on the phone (it's shown as text, never drawn
 *  as Markdown, so nothing in it is a link): a fence's lines, [words](address) as its words, heading and quote marks,
 *  bold and code marks. A list keeps its numbers, and its dashes become dots. */
const readable = (body: string) => body
  .replace(/^[ \t]*(```|~~~).*$/gm, "")
  .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, "$1")
  .replace(/<(https?:\/\/[^>\s]+)>/g, "$1")
  .replace(/^[ \t]*(#{1,6}|>+)[ \t]+/gm, "")
  .replace(/^([ \t]*)[-*+][ \t]+/gm, "$1• ")
  .replace(/\*\*|~~|`/g, "")
  .replace(/(^|[\s(])\*(?=\S)([^*\n]+?)\*(?=$|[\s).,;:!?])/gm, "$1$2");
/** A post's words as plain lines (Markdown's marks off, covered by the OS's redaction first), cut where the phone stops. */
function plain(body: string) {
  const all = covered(readable(body)).replace(/\n{3,}/g, "\n\n").trim();
  return all.length <= BODY ? all : all.slice(0, BODY).replace(/\s+\S*$/, "") + "…\n\nThe rest is in Channels on your OS.";
}
/** Words with something in them to see: more than spaces and the characters that show as nothing (a zero-width space,
 *  a word joiner, a soft hyphen and the like). Those stay as they are in words that have something else. */
const visible = (words: string) => /[^\s\p{Default_Ignorable_Code_Point}\p{Cf}]/u.test(words);
const seen = (words: string) => (visible(words) ? words : "");
/** A post's first line with something to see as its title, and the lines after it, when it has no title of its own. */
function split(body: string): [string, string] {
  const lines = plain(body).split("\n"), from = lines.findIndex(visible);
  if (from < 0) return ["", ""];
  const words = lines.slice(from).join("\n"), at = words.indexOf("\n");
  const first = (at < 0 ? words : words.slice(0, at)).trim(), rest = seen(at < 0 ? "" : words.slice(at + 1).trim());
  return first.length <= 160 ? [first, rest] : [cut(first, 160), words];
}
// The phone shows no emoji (the kit takes them out of every word it shows), so a post of nothing but emoji (🍰, 👍🏽)
// would have no words left: it's still a post, said so.
const ONLY_EMOJI = "An emoji (see it in Channels on your OS)";
const NO_WORDS = "A post with no words to show (see it in Channels on your OS)";
/** "example.com/guide" for a link's address: no scheme, no query. */
function shortOf(url: string) {
  try { const u = new URL(url); return cut(u.host.replace(/^www\./, "") + (u.pathname === "/" ? "" : u.pathname), 80); } catch { return ""; }
}
// An address the phone app opens itself: https, and a plain host name and port (its own check, which an address like
// https://[::1]:8443/ doesn't pass, so it's shown and left to the OS)
const TAP = /^https:\/\/[a-z0-9.-]*[a-z0-9][a-z0-9.-]*(:\d{1,5})?([/?#][\x21-\x7e]*)?$/i;
const tap = (href: string) => (TAP.test(href) ? to.url(href) : undefined);
/** A link as a row: one the phone opens itself, or its address and where to open it. A link Channels sends withheld,
 *  or one its check refuses (channels.linkFault: saved before it was this strict, or by an older OS), is a row that
 *  says a link was there and nothing of it: not its address, and not its label either (a label can copy the address). */
const WITHHELD = row("A link", { lead: { tag: "Link" }, sub: "Not shown here: open the channel on your OS to see why" });
function linkRow(l: ChannelLink): PageBlock | null {
  if (l.withheld || channels.linkFault(l.url)) return WITHHELD;
  const href = webHref(l.url);
  if (!href) return null; // (an address no channel would link to is never shown as one)
  if (channels.linkFault(href)) return WITHHELD;
  const short = shortOf(href), open = tap(href);
  return row(cut(l.label || short, 120), {
    lead: { tag: "Link" },
    sub: open ? short : href.startsWith("http:") ? `${short} · Not a secure link, so open it on your OS` : `${short} · The phone can't open this one, so open it on your OS`,
    ...(open ? { open } : {}),
  });
}
/** Where a linked chat stands, in a few words (never the Crew list's own marks). */
const chatWords = (st: ThreadState, agent: string) =>
  st.mark === "needs" ? `${agent} needs you in this chat` : st.mark === "working" ? `${agent} is working on it` : st.mark === "new" ? "New reply in the chat" : "";
function answerWords(p: ChannelPost, agent: string) {
  const a = p.answer;
  if (!a) return "";
  if (a.state === "working") return `${agent} is answering…`;
  if (a.state === "failed") return `${agent}'s reply didn't finish. Open the chat to see where it got to.`;
  if (a.state === "stopped") return `${agent}'s reply was stopped before it finished.`;
  return a.text.trim() ? `${agent}: ${plain(a.text)}` : `${agent} answered in the chat.`;
}

/** The phone's own talks for the chats these posts link, when the phone can open them: its talks list holds the
 *  agents' chats (Crew search on: server/app-line/talks.ts `all`), lists that agent, and has that chat now, by its own
 *  rules (crew-search.ts listedChats: not gone, hidden, a delegated run or a group's chat; a talk is the chat's first
 *  session). Asked of Hermes' database once per agent for the chats not asked yet (`asked`), sharing the page's wait
 *  (`until`): a database that's busy past it, or can't be read, gives no link this time, never one that would only
 *  open on "That conversation isn't available". */
function talks(posts: ChannelPost[], ctx: PageCtx, asked: Map<string, PageLink | undefined>, until: number) {
  const want = new Map<string, string[]>();
  for (const p of posts) {
    const r = p.threadRef;
    if (!r || asked.has(threadKey(r))) continue;
    asked.set(threadKey(r), undefined);
    if (ctx.on("crewSearch") && roster().some((a) => a.id === r.profile)) want.set(r.profile, [...(want.get(r.profile) ?? []), r.session]);
  }
  for (const [profile, sessions] of want) {
    const found = listedChats(profile, sessions, EXTRA_SOURCES, until - Date.now());
    for (const session of sessions) {
      const root = found?.get(session);
      if (root) asked.set(threadKey({ profile, session }), to.talk(idOf(profile, root)));
    }
  }
}

function postBlocks(p: ChannelPost, f: Feed, ctx: PageCtx, asked: Map<string, PageLink | undefined>): PageBlock[] {
  const mine = p.by === "owner", fresh = !mine && p.seq > f.channel.readSeq;
  const ref = p.threadRef, agent = nameOf(ref?.profile ?? p.to ?? null) || "Your agent";
  const st: ThreadState = ref ? f.threads[threadKey(ref)] ?? {} : {};
  const open = ref ? asked.get(threadKey(ref)) : undefined;
  const flag = fresh && p.needsYou ? "Needs you" : st.mark === "needs" ? "Needs you" : fresh ? "New" : st.mark === "new" ? "New reply" : "";
  const when = say.when(p.at);
  let title: string, body: string, label: string;
  if (p.kind === "filed") {
    title = visible(covered(p.title ?? "")) ? cut(p.title!, 160) : `A chat with ${agent}`;
    body = chatWords(st, agent);
    label = [flag, "Filed chat", when].filter(Boolean).join(" · ");
  } else if (p.kind === "thread") {
    [title, body] = split(p.body);
    body = [body, answerWords(p, agent), chatWords(st, agent)].filter(Boolean).join("\n\n");
    label = [flag, `You to ${agent}`, when].filter(Boolean).join(" · ");
  } else {
    if (p.title) { title = seen(cut(covered(p.title), 160)); body = seen(plain(p.body)); } else [title, body] = split(p.body);
    label = [flag, mine ? "You" : p.byName, when].filter(Boolean).join(" · ");
  }
  const links = p.links.map(linkRow).filter((block): block is PageBlock => !!block);
  if (!title && !body && !links.length) title = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(`${p.title ?? ""}${p.body}`) ? ONLY_EMOJI : NO_WORDS;
  // (a note that is only a link: the link's own row says it all)
  const head = title || body ? card(title || cut(body, 160), { id: p.id, label, ...(title ? { body } : {}), ...(open ? { open } : {}),
    ...(flag === "Needs you" ? { tone: "alert" as const } : {}) }) : null;
  return [...(head ? [head] : links.length ? [text(label, "label")] : []), ...links];
}

const NOTE: PageAction = { id: "note", label: "Post a note", look: "yellow", ask: { hint: "Write a note. It stays in this channel and goes to nobody.", long: true } };
const LINK: PageAction = { id: "link", label: "Drop a link", ask: { hint: "Paste a web address, then a few words about it if you like." } };

/** One part of a channel, newest first: PART posts, each with what the phone shows of it, and where the next part
 *  starts (null: this is the last). Every post shows as something (a card, or its links under who posted them), and a
 *  part is filled from further back while one isn't (so no part comes back empty with more after it). */
function part(id: string, before: number | undefined, ctx: PageCtx) {
  const shown: PageBlock[][] = [], asked = new Map<string, PageLink | undefined>(), until = Date.now() + WAIT_MS;
  let first: Feed | null = null, from = before, more = true;
  while (shown.length < PART && more) {
    const f = guarded(() => channels.look(() => channels.feed(id, { limit: PART, before: from }), until), true);
    first ??= f;
    const posts = f.posts.slice().reverse();
    talks(posts, ctx, asked, until);
    let used = 0;
    for (const p of posts) {
      if (shown.length >= PART) break;
      used++;
      from = p.seq;
      const blocks = postBlocks(p, f, ctx, asked);
      if (blocks.length) shown.push(blocks);
    }
    more = used < posts.length || f.more;
    if (!posts.length) more = false;
  }
  return { f: first!, shown, next: more && from !== undefined ? String(from) : null };
}

function one(id: string, ctx: PageCtx) {
  if (!CHANNEL.test(id)) fail("not-found", NO_CHANNEL);
  if (ctx.cursor !== null && !PLACE.test(ctx.cursor)) fail("failed", "This page is out of date. Open it again.");
  const { f, shown, next } = part(id, ctx.cursor === null ? undefined : Number(ctx.cursor), ctx), c = f.channel;
  const blocks = shown.flat();
  const working = f.posts.some((p) => p.answer?.state === "working");
  if (ctx.cursor !== null) return doc(cut(hash(c.name), 80), blocks, { next });
  const away = c.archived || !!f.section?.archived, fresh = c.unread > 0 || c.needsYou > 0;
  return doc(cut(hash(c.name), 80), [
    away ? text("This channel is archived. Bring it back from Channels on your OS to post in it.", "quiet") : null,
    fields(
      { label: "What it's for", value: cut(c.description, 200) },
      { label: "Agent", value: c.defaultAgent ? `${nameOf(c.defaultAgent)}${c.autoReply ? "" : ", when you ask on the OS"}` : "" },
    ),
    ...(shown.length || fresh ? [section("Posts", c.needsYou ? count(c.needsYou, "needs you", "need you") : c.unread ? `${c.unread.toLocaleString("en-US")} new` : undefined, c.needsYou > 0)] : []),
    fresh ? buttons(READ_ACT) : null,
    ...blocks,
    !shown.length ? text(away ? "Nothing was posted here." : "Nothing here yet. Drop a note or a link below.", "quiet") : null,
  ], {
    sub: [f.section?.name ?? "", c.needsYou ? count(c.needsYou, "needs you", "need you") : c.unread ? `${c.unread.toLocaleString("en-US")} new` : "All read"].filter(Boolean).join(" · "),
    ...(away ? {} : { actions: [NOTE, LINK] }),
    every: working ? 10 : 30,
    next,
  });
}

// ---- buttons ----

/** The channel a button was pressed for: the row it was pressed on (the list), else the one this page is about. */
function channelOf(ctx: PageCtx, act: PageAct) {
  const id = act.row ?? (ctx.parts.length === 1 ? ctx.parts[0] : "");
  if (!CHANNEL.test(id)) fail("not-found", NO_CHANNEL);
  return id;
}
// the notes a phone posted a moment ago, by phone, channel and words: pressed again because the answer was lost on
// the way, one is posted once
const posted = new Map<string, number>();
function once(key: string, post: () => void) {
  const now = Date.now();
  for (const [k, at] of posted) if (now - at > AGAIN_MS) posted.delete(k);
  if (posted.has(key)) return;
  post();
  if (posted.size >= 256) posted.delete(posted.keys().next().value!);
  posted.set(key, now);
}
/** A web address typed or pasted on a phone, as Channels will save it: http or https only, or plain words why not.
 *  "example.com/guide" and "example.com:8443/menu" are web addresses without their https:// (a host name has a dot in
 *  it, and a port is digits, so neither is mistaken for javascript: or data:). Anything else with no scheme isn't one. */
function address(typed: string) {
  let url = typed;
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d{1,5})?([/?#]\S*)?$/i.test(url)) url = "https://" + url;
  else if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) fail("failed", "That isn't a web address. Paste the whole address, starting with https://.");
  if (!/^https?:\/\//i.test(url)) fail("failed", "A link has to be a web address starting with https:// or http://. That one isn't.");
  if (url.length > LIMITS.url) fail("failed", "That address is too long to post. Post it on your OS.");
  let parsed: URL;
  try { parsed = new URL(url); } catch { return fail("failed", "That isn't a web address. Paste the whole address, starting with https://."); }
  if (parsed.username || parsed.password) fail("failed", "That address has a user name or password in it. Take it out, then post the link.");
  return webHref(url) ?? fail("failed", "That isn't a web address. Paste the whole address, starting with https://.");
}

function note(ctx: PageCtx, act: PageAct) {
  const id = channelOf(ctx, act), words = (act.text ?? "").replace(/\r\n?/g, "\n").trim();
  if (!words) fail("failed", "Write something first.");
  if (words.length > LIMITS.ownerBody) fail("failed", `A note can be up to ${LIMITS.ownerBody.toLocaleString("en-US")} letters. Split it in two.`);
  once(["note", ctx.device, id, words].join("\0"), () => guarded(() => channels.ownerPost(id, { text: words, note: true })));
  return { say: "Posted." };
}
function link(ctx: PageCtx, act: PageAct) {
  const id = channelOf(ctx, act), raw = act.text ?? "";
  // (the box is one line: a line break or another control character in what came is no slip of the thumb, and taking
  // the words apart at it would carry what's after it into the post)
  if (channels.HIDDEN_CHAR.test(raw)) fail("failed", "A link can't have a line break or another hidden character in it. Paste the plain address.");
  const typed = raw.trim();
  if (!typed) fail("failed", "Paste a web address first.");
  const [first, ...rest] = typed.split(/\s+/), url = address(first), about = rest.join(" ");
  // a few words are the post's title; more than a title holds are its words instead
  const short = about.length <= LIMITS.title;
  once(["link", ctx.device, id, url, about].join("\0"), () => guarded(() =>
    channels.ownerPost(id, { text: short ? "" : about, ...(short && about ? { title: about } : {}), links: [{ url }], note: true })));
  return { say: "Link posted." };
}
function read(ctx: PageCtx, act: PageAct) {
  const id = channelOf(ctx, act);
  // (the chats a channel links are read in Crew, up to what was on screen there: the phone hasn't shown them, so it
  // leaves them as they are, and says so)
  const r = guarded(() => channels.markRead(id, {}));
  if (!r.skipped) return { say: "Marked read." };
  const who = r.skippedAgents.length ? r.skippedAgents.join(" and ") : "your agents";
  return { say: `Marked read. New replies in the chats with ${who} are still to read in Crew.` };
}

export default definePage({
  area: "channels",
  async fact() {
    await chatsNow();
    const o = channels.badge();
    if (!o.channels) return { fact: "No channels yet" };
    if (o.needsYou) return { fact: count(o.needsYou, "needs you", "need you"), count: o.needsYou, alert: true };
    return { fact: o.unread ? `${o.unread.toLocaleString("en-US")} unread` : "All caught up" };
  },
  actions: { note, link, read },
  async page(ctx) {
    await chatsNow();
    const [kind, extra] = ctx.parts;
    if (!kind || (kind === "unread" && !extra)) return list(ctx, kind === "unread");
    if (!extra) return one(kind, ctx);
    return fail("not-found", GONE);
  },
});
