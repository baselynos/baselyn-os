// The content studio on the phone, in the Content screen's own groups: videos, ideas, X posts and Instagram posts.
//   ""            the videos in the works     video/<id>   one video: where it stands, its script, what it still needs
//   watch         videos to watch             watch/old, watch/watched, watch/picks   put away, seen, and the morning's picks
//   ideas         saved ideas and links       idea/<id>    one idea or video, whole
//   film          clips to film               film/<id>    one clip: its pictures, the words, and Record It (the tab only when there are any, or the app has a film camera)
//   scripts       words to read out loud      shoot        shoot cards (both tabs only when there are any)
//   x             X posts, by where they are  x/<id>       one post, whole
//   instagram     Instagram posts             ig/<id>      one post: its caption and pictures
// The buttons change a state kept inside the OS and nothing more: ticking off something a video still needs, moving a
// saved video along (watched, skipped, back on the list, "watch it for me": server/watch-for-me.ts), saving one of the
// morning's picks, keeping a take filmed for a clip, and saying yes or no to a post the crew suggested for X. Nothing here posts, publishes or sends anywhere:
// an approved X post is still posted by the owner, by hand (see APPROVE below for where a yes is offered).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "../../config.ts";
import * as content from "../../content.ts";
import { SCRIPT_REL } from "../../content-files.ts";
import * as digest from "../../digest.ts";
import { fileMark } from "../../file-mark.ts";
import * as instagram from "../../instagram.ts";
import { addPick } from "../../ideas.ts";
import * as previews from "../../unfurl.ts";
import * as watchForMe from "../../watch-for-me.ts";
import * as x from "../../x.ts";
import * as library from "../../library.ts";
import { rememberFilmPage } from "../project-upload-offer.ts";
import { keepTake, mustBeVideos, receiptOf } from "../take.ts";
import { clipCue, clipOrder, clipParts, OLD_DAYS, ROLLS, shelfOf, type Shelf, type Take } from "../../../src/lib/ideas.ts";
import { buttons, card, count, cut, definePage, doc, fail, fields, file, finder, grouped, kept, lookup, pathTo, pictures, row, say, section, shown, slice, stamped, text, to, turn,
  type FileRef, type PageAct, type PageAction, type PageBlock, type PageCtx, type PageDoc } from "./kit.ts";

// a read that says "not there" by throwing (the Content modules do) becomes a plain "no longer available"
const found = <T>(read: () => T, say?: string): NonNullable<T> => { let got: T | undefined; try { got = read(); } catch { /* gone */ } return lookup(got, say) as NonNullable<T>; };
/** Who made something, by name: the owner, an agent as the crew list names it, or the word as it is. */
function who(id: string) {
  if (id === content.OWNERS[0]) return config.instance.owner;
  return config.hermes.profiles.find((profile) => profile.id === id)?.name ?? id.charAt(0).toUpperCase() + id.slice(1);
}
const from = (id: string) => id === content.OWNERS[0] ? "Yours" : `From ${who(id)}`;
const lines = (...parts: (string | false | null | undefined | 0)[]) => parts.filter(Boolean).join("\n");
const canWatch = watchForMe.canWatch, isVideo = (url: string) => !!previews.youtubeId(url);
const TABS = [["", "Videos"], ["film", "Film"], ["watch", "Watch Later"], ["scripts", "Scripts"], ["shoot", "Shoot Cards"], ["ideas", "Ideas"], ["x", "X"], ["instagram", "Instagram"]] as const;
const SOMETIMES = ["film", "scripts", "shoot"]; // a tab only when there's something on it

// How many of each kind wait (the tabs' counts and the OS tab's row). Each list is read in a turn of its own, in the
// background, and kept for 20 seconds: with a few thousand ideas the four reads together would hold the OS.
const tally = kept(async () => {
  const videos = content.list().filter((video) => video.status !== "published").length;
  await turn();
  const shelves = { watch: 0, film: 0, script: 0, shoot: 0, saved: 0, old: 0, watched: 0 };
  let toFilm = 0;
  for (const idea of content.ideas()) { const shelf = shelfOf(idea); shelves[shelf]++; if (shelf === "film" && !filmed(idea)) toFilm++; }
  await turn();
  const x_ = x.drafts().filter((post) => post.state === "suggested").length;
  await turn();
  return { videos, film: shelves.film, toFilm, ideas: shelves.saved, watch: shelves.watch, scripts: shelves.script, shoot: shelves.shoot, x: x_, instagram: instagram.list().filter((post) => post.status !== "posted").length };
}, 20_000);
async function page(ctx: PageCtx, title: string, at: string, blocks: (PageBlock | null | false | undefined)[], more: Omit<PageDoc, "v" | "title" | "blocks"> = {}) {
  const n = await tally.now(), counted: Record<string, number> = n ? { "": n.videos, film: n.toFilm, watch: n.watch, scripts: n.scripts, shoot: n.shoot, ideas: n.ideas, x: n.x, instagram: n.instagram } : {};
  return doc(title, blocks, { tabs: TABS.filter(([path]) => !SOMETIMES.includes(path) || path === at || (path === "film" ? n?.film || justRecord(ctx) : counted[path])).map(([path, label]) => ({ label, path, on: path === at, ...(counted[path] ? { count: counted[path] } : {}) })), ...more });
}
/** A file from a Content folder, the Library or a project, whichever it really is in. */
const anyFile = async (ctx: PageCtx, abs: string, where: string) =>
  await ctx.ref.file(abs, "content", where) ?? await ctx.ref.file(abs, "library", where) ?? await ctx.ref.file(abs, "projects", where);
/** Files as the app draws them best: the pictures in a grid with small versions, the rest as file cards. */
function shelf(refs: (FileRef | null)[], ctx: PageCtx): (PageBlock | null)[] {
  const all = refs.filter((ref) => ref !== null), shown = all.filter((ref) => ref.kind === "picture" && ref.mime !== "image/svg+xml");
  return [shown.length ? { kind: "pictures", items: shown.map((ref) => { const little = ctx.ref.small(ref); return { file: ref, ...(little ? { thumb: little } : {}) }; }) } : null,
    ...all.filter((ref) => !shown.includes(ref)).map((ref) => file(ref))];
}

// ---- videos ----

const statusWords = (id: string) => content.STATUSES.find((status) => status.id === id)?.label ?? "In the works";
function videos(ctx: PageCtx) {
  const q = ctx.q, has = finder(q), all = content.list().filter((video) => has(video.title, video.nextAction, statusWords(video.status)));
  const going = all.filter((video) => video.status !== "published"), out = all.filter((video) => video.status === "published").reverse().slice(0, 20);
  const one = (video: typeof all[number]) => card(cut(video.title, 120), {
    label: statusWords(video.status), ...(video.blocker ? { tone: "alert" as const } : {}), open: to.path(pathTo("video", video.id)),
    body: lines(video.blocker && `Blocked: ${cut(video.blocker, 200)}`, video.nextAction && `Next: ${cut(video.nextAction, 200)}`,
      video.waitingOn && `Waiting on ${cut(video.waitingOn, 80)}`, video.counts.needsOpen && `${count(video.counts.needsOpen, "thing")} still needed`,
      video.counts.drafts && `${count(video.counts.drafts, "script draft")} to look at`),
  });
  return page(ctx, "Content Studio", "", [
    ...(going.length ? [section("In the Works", going.length), ...going.map(one)] : []),
    ...(out.length ? [section("Published", out.length), ...out.map(one)] : []),
  ], { sub: count(going.length, "video") + " in the works", search: { hint: "Find a video" }, empty: q ? "No video matches that." : "No videos yet. Start one in Content on your OS." });
}

const NEED_DONE = "done";
async function video(id: string, ctx: PageCtx) {
  const about = found(() => content.get(id), "That video is no longer in Content.");
  // (an archived video has left every list: its page, and with it every button on it, goes too)
  if (about.archivedAt) fail("not-found", "That video is no longer in Content.");
  const folder = content.folderInfo(about);
  const needs = content.needs(id).filter((need) => need.status !== "dropped"), open = needs.filter((need) => need.status !== NEED_DONE);
  const waiting = content.drafts(id).filter((draft) => draft.state === "proposed"), clips = content.clipsOf(id);
  const script = folder?.exists && folder.abs ? await ctx.ref.file(join(folder.abs, SCRIPT_REL), "content", cut(about.title, 60)) : null;
  const kept = await Promise.all(content.projectAssets(id).filter((asset) => !asset.missing).slice(0, 24).map((asset) =>
    anyFile(ctx, found(() => content.assetAbs(asset.id)), cut(about.title, 60)).catch(() => null)));
  const kindWords = (kind: string) => content.NEED_KINDS.find((known) => known.id === kind)?.label ?? "Other";
  return page(ctx, cut(about.title, 120), "", [
    about.blocker ? card("Blocked", { tone: "alert", body: cut(about.blocker, 600) }) : null,
    fields({ label: "Stage", value: statusWords(about.status) }, { label: "Next step", value: cut(about.nextAction, 400) }, { label: "Waiting on", value: cut(about.waitingOn, 200) },
      { label: "Ships", value: about.fields.shipDate ? say.day(about.fields.shipDate) : "" }),
    ...(about.fields.topic?.trim() ? [section("The Idea"), text(cut(about.fields.topic, 4000))] : []),
    ...(script ? [section("Script"), file(script, "The working script")] : []),
    ...(clips.length ? [section("To Film", `${clips.filter((one) => !filmed(one)).length} of ${clips.length}`), ...await Promise.all(clips.map((one) => clipCard(one, ctx)))] : []),
    ...(needs.length ? [section("Still Needed", `${open.length} of ${needs.length}`), ...needs.map((need) => row(cut(need.label, 160), {
      id: need.id, sub: [kindWords(need.kind), who(need.owner), need.suggestedBy ? `suggested by ${who(need.suggestedBy)}` : ""].filter(Boolean).join(" · "),
      lead: { check: need.status === NEED_DONE, act: "need" }, ...(need.status === NEED_DONE ? { tone: "quiet" as const } : {}),
    }))] : []),
    ...(waiting.length ? [section("Script Drafts to Look At", waiting.length), ...waiting.map((draft) => file(
      ctx.ref.text("draft:" + draft.id, `Script draft from ${who(draft.author)}`, () => found(() => content.drafts(id).find((item) => item.id === draft.id)).body),
      [cut(draft.note, 120), say.ago(draft.createdAt)].filter(Boolean).join(" · "))),
      text("Accept or dismiss a draft in Content on your OS.", "quiet")] : []),
    ...(kept.some(Boolean) ? [section("Files"), ...shelf(kept, ctx)] : []),
    about.fields.publishedUrl && to.url(about.fields.publishedUrl) ? row("Watch it where it was published", { open: to.url(about.fields.publishedUrl) }) : null,
  ], { sub: statusWords(about.status) });
}

// ---- ideas ----

const IDEA_KIND: Record<string, string> = { link: "A link", note: "A note", image: "A picture", video: "A video to watch" };
const STILL = /^(watched|skip|watchfor|back)$/;
const DONE: PageAction = { id: "watched", label: "Watched" }, GOT_IT: PageAction = { id: "watched", label: "Got it" }, SKIP: PageAction = { id: "skip", label: "Skip" };
const FOR_ME: PageAction = { id: "watchfor", label: "Watch it for me" }, BACK: PageAction = { id: "back", label: "Put back" };
const all = () => content.ideas();
const on = (shelf: Shelf) => all().filter((idea) => shelfOf(idea) === shelf);
const underway = (idea: content.Idea) => idea.takeawayState === "queued" || idea.takeawayState === "working";
/** Everything its page offers for a video. A card in the list has room for two, so it takes the two that fit best there. */
function videoActions(idea: content.Idea, able: boolean): PageAction[] {
  const shelf = shelfOf(idea);
  if (shelf !== "watch" && shelf !== "old" && shelf !== "watched") return [];
  const forMe = able && !underway(idea) && !idea.takeaway ? [FOR_ME] : [];
  if (shelf !== "watch") return [BACK, ...forMe];
  return [idea.takeaway && !underway(idea) ? GOT_IT : DONE, SKIP, ...forMe];
}
const minutes = (seconds: number | null | undefined) => (seconds ? `${Math.max(1, Math.round(seconds / 60))} min` : "");
/** What's known about a link without fetching anything: its real title, who made it and how long it is. */
function about(ideas: { url: string; title: string }[]) {
  const seen = previews.cached(ideas.map((idea) => idea.url));
  return (idea: { url: string; title: string }) => {
    const got = seen[idea.url];
    return { title: got?.title || (idea.title === idea.url ? "A saved video" : idea.title), by: got?.author ?? "", long: minutes(got?.durationSec) };
  };
}
/** A link's thumbnail as the OS already keeps it (never fetched for a phone), or null. */
function thumbs(ctx: PageCtx, urls: string[]) {
  const seen = previews.cached(urls);
  return (url: string, title: string): FileRef | null => {
    const key = seen[url]?.image;
    if (!key || !previews.previewImagePath(key)) return null;
    return ctx.ref.media(`thumb:${key}`, cut(title, 60), "thumbnail.webp", 0, () => { const path = previews.previewImagePath(key); return path ? readFileSync(path) : null; });
  };
}
const waitWords = (idea: content.Idea) => idea.takeawayState === "working" ? "Being watched now" : idea.takeawayState === "queued" ? "Waiting to be watched for you" : idea.takeawayState === "failed" ? idea.takeawayError ?? "" : "";

function watch(ctx: PageCtx) {
  const has = finder(ctx.q), mine = on("watch"), know = about(mine), able = canWatch(), pic = thumbs(ctx, mine.map((idea) => idea.url));
  const list = mine.filter((idea) => has(know(idea).title, know(idea).by, idea.note, idea.takeaway ?? ""));
  const ready = list.filter((idea) => idea.takeaway && !underway(idea)), rest = list.filter((idea) => !ready.includes(idea));
  const { rows, next } = slice([...ready, ...rest], ctx.cursor, 40);
  const one = (idea: content.Idea) => {
    const it = know(idea), told = ready.includes(idea), every = videoActions(idea, able(idea.url));
    return card(cut(it.title, 140), { id: idea.id, picture: pic(idea.url, it.title) ?? undefined, label: [it.by, it.long, say.lately(idea.queuedAt ?? idea.createdAt)].filter(Boolean).join(" · "), open: to.path(pathTo("idea", idea.id)),
      body: told ? cut(idea.takeaway!.split("\n\n")[0], 300) : waitWords(idea), ...(idea.takeawayState === "failed" ? { tone: "alert" as const } : {}),
      // a card shows two: what clears it from here. Its page has every one, for after it's been opened.
      actions: every.includes(FOR_ME) ? [FOR_ME, SKIP] : every });
  };
  const old = on("old").length, seen = on("watched").length, picks = digest.latest();
  const more = ctx.q || next ? [] : [
    picks ? row("Latest picks", { sub: `${picks.name} · ${say.day(picks.date)} · ${count(picks.items.length, "pick")}`, open: to.path("watch/picks") }) : null,
    old ? row("Old", { sub: `${count(old, "video")} skipped or over ${OLD_DAYS} days old`, open: to.path("watch/old") }) : null,
    seen ? row("Watched", { sub: count(seen, "video"), open: to.path("watch/watched") }) : null,
  ].filter((item) => item !== null);
  const first = (group: content.Idea[]) => !!group.length && rows.includes(group[0]);
  return page(ctx, "Content Studio", "watch", [
    first(ready) ? section("Watched for You", ready.length) : null, ...rows.filter((idea) => ready.includes(idea)).map(one),
    first(rest) ? section("To Watch", rest.length) : null, ...rows.filter((idea) => rest.includes(idea)).map(one),
    !rows.length && !ctx.q && more.length ? text("Nothing to watch right now.", "quiet") : null,
    ...(more.length ? [section("More"), ...more] : []),
  ], { sub: count(list.length, "video") + " to watch", search: { hint: "Find a video" }, next, ...(mine.some(underway) ? { every: 10 } : {}),
    empty: ctx.q ? "No video matches that." : "Nothing to watch. Save a YouTube link in Ideas on your OS and it lands here." });
}
/** Old and Watched: one line each, and a way back. */
function put(ctx: PageCtx, shelf: "old" | "watched") {
  const has = finder(ctx.q), mine = on(shelf), know = about(mine), list = mine.filter((idea) => has(know(idea).title, know(idea).by));
  const pic = thumbs(ctx, mine.map((idea) => idea.url)), lead = (idea: content.Idea) => { const picture = pic(idea.url, know(idea).title); return picture ? { lead: { picture } } : {}; };
  const { rows, next } = slice(list, ctx.cursor, 40);
  return page(ctx, shelf === "old" ? "Old" : "Watched", "watch", rows.map((idea) => row(cut(know(idea).title, 140), { id: idea.id, ...lead(idea), open: to.path(pathTo("idea", idea.id)), actions: [BACK], slide: BACK.id,
    sub: [know(idea).by, know(idea).long, shelf === "watched" ? `watched ${say.lately(idea.watchedAt!)}` : idea.skippedAt ? `skipped ${say.lately(idea.skippedAt)}` : `saved ${say.lately(idea.createdAt)}`].filter(Boolean).join(" · ") })),
  { sub: shelf === "old" ? `Skipped, or on the list over ${OLD_DAYS} days. Nothing is deleted.` : count(list.length, "video"), search: { hint: "Find a video" }, next, empty: ctx.q ? "No video matches that." : "Nothing here." });
}
type Pick = NonNullable<ReturnType<typeof digest.latest>>["items"][number];
const pickId = (pick: Pick) => stamped("pick", pick.url);
const addOf = (pick: Pick): PageAction => ({ id: "add", label: pick.preview?.kind === "youtube" || isVideo(pick.url) ? "Add to Watch Later" : "Save to Ideas" });
/** Where a pick already is, or "" when it can be added (one in Old can: that brings it back). */
function where(pick: Pick) {
  const have = content.ideaByUrl(pick.url), shelf = have && shelfOf(have);
  return !shelf || shelf === "old" ? "" : shelf === "watch" ? "On your list" : shelf === "watched" ? "Watched" : "Saved";
}
function picks(ctx: PageCtx) {
  const run = digest.latest(), pic = thumbs(ctx, (run?.items ?? []).map((pick) => pick.url));
  return page(ctx, "Latest Picks", "watch", (run?.items ?? []).map((pick) => {
    const have = where(pick);
    return card(cut(pick.title, 140), { id: pickId(pick), picture: pic(pick.url, pick.title) ?? undefined, label: [have, pick.preview?.site ?? new URL(pick.url).hostname.replace(/^www\./, ""), minutes(pick.preview?.durationSec)].filter(Boolean).join(" · "),
      body: cut(pick.summary, 420), open: to.url(pick.url), actions: have ? [] : [addOf(pick)] });
  }), { sub: run ? `${run.name} · ${say.day(run.date)}` : "", empty: "No picks yet." });
}

/** Saved ideas, read-aloud scripts and shoot cards: the same cards, one tab each. */
const CARDS = { ideas: { shelf: "saved", what: "idea", head: "Ideas", none: "No ideas saved yet." }, scripts: { shelf: "script", what: "script", head: "Scripts", none: "No scripts yet." },
  shoot: { shelf: "shoot", what: "shoot card", head: "Shoot Cards", none: "No shoot cards yet." } } as const;
function ideas(ctx: PageCtx, tab: keyof typeof CARDS) {
  const { shelf, what, head, none } = CARDS[tab];
  const has = finder(ctx.q), found = on(shelf).filter((idea) => has(idea.title, idea.note, idea.tags.join(" "), who(idea.createdBy)));
  const { rows, next } = slice(found, ctx.cursor, 40);
  return page(ctx, "Content Studio", tab, [!ctx.cursor && rows.length ? section(ctx.q ? "Found" : head, found.length) : null, ...rows.map((idea) => card(cut(idea.title, 140), {
    label: [from(idea.createdBy), say.ago(idea.createdAt)].filter(Boolean).join(" · "), body: cut(idea.note, 260), open: to.path(pathTo("idea", idea.id)),
  }))], { sub: count(found.length, what), search: { hint: `Find ${tab === "ideas" ? "an" : "a"} ${what}` }, empty: ctx.q ? `No ${what} matches that.` : none, next });
}
const TAB_OF: Record<Shelf, string> = { film: "film", saved: "ideas", script: "scripts", shoot: "shoot", watch: "watch", old: "watch", watched: "watch" };
const SHELF_WORDS: Partial<Record<Shelf, string>> = { watch: "On the list", watched: "Watched", old: "Old" };
function idea(id: string, ctx: PageCtx) {
  const one = lookup(all().find((item) => item.id === id), "That idea is no longer in Content.");
  if (shelfOf(one) === "film") return clip(id, ctx);
  const made = one.projectId ? content.list().find((item) => item.id === one.projectId) : null, shelf = shelfOf(one), it = about([one])(one);
  const link = one.url ? to.url(one.url) : undefined, wait = waitWords(one);
  // the video's thumbnail: on the card that opens it, or on its own for an app whose cards don't draw one
  const go = one.queue && isVideo(one.url) ? "Watch it on YouTube" : "Open the link in your browser", pic = link && one.queue ? thumbs(ctx, [one.url])(one.url, it.title) : null, wide = !!pic && ctx.can("cardpicture");
  return page(ctx, cut(one.queue ? it.title : one.title, 140), TAB_OF[shelf], [
    wide ? card(go, { picture: pic!, label: [it.by, it.long].filter(Boolean).join(" · "), open: link }) : pic ? pictures([{ file: pic }]) : null,
    ...(one.takeaway ? [section("What Matters"), text(one.takeaway)] : []),
    wait ? text(wait, "quiet") : null,
    one.takeaway && one.note.trim() ? section("Note") : null,
    one.note.trim() ? text(one.note) : null,
    link && !wide ? row(go, { open: link }) : null,
    buttons(...videoActions(one, canWatch()(one.url))),
    fields({ label: "Saved by", value: who(one.createdBy) }, { label: "Saved", value: say.when(one.createdAt) }, { label: "What it is", value: IDEA_KIND[one.kind] },
      { label: "Tags", value: one.tags.join(", ") }, { label: "Became the video", value: made ? cut(made.title, 120) : "" },
      { label: "Watch Later", value: SHELF_WORDS[shelf] }),
  ], { sub: (one.queue ? [it.by, it.long] : [from(one.createdBy), say.ago(one.createdAt)]).filter(Boolean).join(" · "), ...(underway(one) ? { every: 10 } : {}) });
}
// ---- clips to film ----
// A clip is an idea tagged "film": its note says what to say and do (`clipParts`), its pictures show where the phone goes
// and what it should see. Record It opens the app's own film camera with the words on it (docs/PAGE-FILM.md), or, on an
// app without one, its Photos / Files / Camera sheet; a take lands in the Inbox under the
// clip's name, or, when the clip is for a video that has a folder, in that video's A-roll, B-roll or screen recordings.

/** It has a take, and nobody asked for another. */
const filmed = (idea: content.Idea) => idea.takes.length > 0 && !idea.again;
const rollOf = (of: { roll?: string | null }) => ROLLS.find((roll) => roll.id === of.roll) ?? ROLLS[1];
const picturesOf = async (idea: content.Idea, ctx: PageCtx, most: number) => (await Promise.all(idea.pictures.slice(0, most).map(async (path) => {
  try { return await anyFile(ctx, library.resolveAsset(path).abs, cut(idea.title, 60)); } catch { return null; }
}))).filter((ref) => ref !== null);
async function clipCard(idea: content.Idea, ctx: PageCtx) {
  const parts = clipParts(idea.note), [first] = await picturesOf(idea, ctx, 1), took = idea.takes.length;
  return card(cut(idea.title, 140), { id: idea.id, picture: ctx.ref.small(first ?? null) ?? first, open: to.path(pathTo("film", idea.id)),
    ...(idea.again ? { tone: "alert" as const } : {}),
    label: [idea.again ? "Film it again" : took ? `Filmed · ${count(took, "take")}` : "", cut(parts.length ?? "", 40)].filter(Boolean).join(" · "),
    body: idea.again ? cut(idea.again, 220) : took ? "" : cut(parts.do ?? parts.say ?? parts.about ?? "", 160) });
}
async function film(ctx: PageCtx) {
  const has = finder(ctx.q), clips = on("film").filter((idea) => has(idea.title, idea.note)).sort(clipOrder);
  const left = clips.filter((idea) => !filmed(idea)), done = clips.filter(filmed);
  // what's left, a video at a time (the clips for no video first), then everything filmed
  const names = new Map(content.list().map((video) => [video.id, cut(video.title, 80)]));
  const group = (idea: content.Idea) => filmed(idea) ? { key: "filmed", label: "Filmed" } : { key: `video:${idea.videoId ?? ""}`, label: names.get(idea.videoId ?? "") ?? "To Film" };
  const cards = new Map(await Promise.all(slice([...left, ...done], ctx.cursor, 30).rows.map(async (idea) => [idea.id, await clipCard(idea, ctx)] as const)));
  const { blocks, next } = grouped([...left, ...done], ctx.cursor, group, (idea) => cards.get(idea.id)!, 30);
  // (one yellow button: film with no clip and no words, straight to the Inbox; the app sends it itself)
  const just = justRecord(ctx) && !ctx.q && !ctx.cursor ? [buttons({ id: "just", label: "Just Record", look: "yellow", film: { inbox: true } })] : [];
  return page(ctx, "Content Studio", "film", [...just, ...blocks],
    { sub: left.length ? `${count(left.length, "clip")} to film` : clips.length || ctx.q ? "All filmed" : "No clips yet", search: { hint: "Find a clip" }, next, empty: ctx.q ? "No clip matches that." : "Nothing to film yet." });
}
/** The app has a film camera and there's an Inbox for what it films. */
const justRecord = (ctx: PageCtx) => ctx.can("film") && ctx.on("files") && !!ctx.inbox?.on();
const canRecord = (idea: content.Idea, ctx: PageCtx) => ctx.can("upload") && ctx.on("files") && (!!content.videoOf(idea) || !!ctx.inbox?.on());
/** Where a take can be opened from: its file in the video, or the Inbox's, but only while that is still this very recording
 *  (an agent moves one it has used, and the next one filmed gets the same name). */
async function takeFile(take: Take, idea: content.Idea, ctx: PageCtx) {
  const at = take.asset ? await Promise.resolve().then(() => content.assetAbs(take.asset!)).catch(() => null) : ctx.inbox?.fileOf(take.name);
  if (!at || await fileMark(at).catch(() => null) !== take.mark) return null;
  return take.asset ? anyFile(ctx, at, cut(idea.title, 60)) : ctx.ref.file(at, "files", "Inbox");
}
async function clip(id: string, ctx: PageCtx) {
  const one = lookup(all().find((item) => item.id === id && shelfOf(item) === "film"), "That clip is no longer in Content.");
  const parts = clipParts(one.note), video = content.videoOf(one), ready = canRecord(one, ctx), pics = await picturesOf(one, ctx, 8);
  const takes = await Promise.all(one.takes.slice(-12).reverse().map(async (take) => {
    const when = say.lately(take.at);
    return file(await takeFile(take, one, ctx), when) ?? row(cut(take.name, 120), { sub: `${when} · not in ${take.asset ? "the video's folder" : "your Inbox"} any more` });
  }));
  const record = recordOf(one), films = ready && ctx.can("film");
  const how = films ? "Already filmed it? Pick A Video." : `Tap ${record.label}, then ${ctx.platform === "android" ? "Record a video." : "Camera, and slide to Video."} Already filmed it? Pick it from Photos.`;
  const byHand = ctx.inbox?.on() ? "Film it with your Camera, then send it from the Inbox." : "Film it with your Camera and keep it in Photos. This OS has no Inbox to send it to yet.";
  const part = (label: string, words: string | undefined) => words ? [section(label), text(words)] : []; // (whole, its line breaks kept: the steps are a list)
  return page(ctx, cut(one.title, 140), "film", [
    one.again ? card("Film It Again", { tone: "alert", body: cut(one.again, 500) }) : null,
    pictures(pics.map((ref) => { const little = ctx.ref.small(ref); return { file: ref, ...(little ? { thumb: little } : {}) }; })),
    // a button on the page, not the page's own: the app draws a page's own file button as a small + in the corner
    films ? buttons({ ...record, film: { ...clipCue(parts), clip: one.id } }, { id: "pick", label: "Pick A Video", upload: record.upload }) : ready ? buttons(record) : null,
    text(ready ? how : byHand, "quiet"),
    parts.about ? text(parts.about) : null,
    ...part("Say", parts.say), ...part("Do", parts.do), ...part("Your Phone", parts.phone), ...part("Before You Roll", parts.before),
    fields({ label: "Length", value: cut(parts.length ?? "", 200) }, { label: "Goes in", value: cut(video ? `${video.title} · ${rollOf(one).label}` : parts.goesIn ?? "", 300) }),
    ...(takes.length ? [section("Your Takes", one.takes.length), ...takes] : []),
  ], { sub: one.again ? "One more take" : one.takes.length ? `Filmed · ${count(one.takes.length, "take")}` : "Not filmed yet" });
}
const recordOf = (idea: content.Idea): PageAction => ({ id: "record", label: idea.takes.length ? "Record Another" : "Record It", look: "yellow", upload: { max: 4 } }); // (4 of the most a file may be is what the app sends in one go)
/** The takes picked or filmed with Record It, already sent up: each put where it belongs and kept on the clip (take.ts). */
async function keepTakes(ctx: PageCtx, act: PageAct) {
  const [kind, id] = ctx.parts, one = lookup(all().find((item) => item.id === id && (kind === "film" || kind === "idea") && shelfOf(item) === "film"), "That clip is no longer in Content.");
  if (!ctx.inbox || !canRecord(one, ctx)) fail("off", "Open this clip again to record it.");
  const { inbox, device } = ctx, ids = act.files ?? [], { goesIn } = clipParts(one.note), took: Take[] = [];
  mustBeVideos(inbox, device, one.id, ids);
  try {
    for (const upload of ids) took.push(await keepTake(inbox, device, upload, one.id, lines(`A take for “${one.title}” (Content → Film).`, goesIn && `Goes in: ${goesIn}`)));
  } finally { tally.stale(); }
  // where each one is, not where the clip points now
  const videos = new Map(content.list().map((video) => [video.id, cut(video.title, 60)]));
  const places = new Set(took.map((take) => take.video ? `${videos.get(take.video) ?? "its video"}, ${rollOf(take).label}` : "your Inbox"));
  return { say: `Got it. ${took.length > 1 ? "They're" : "It's"} in ${[...places].join(" and ")}.`, filed: took.map((take) => receiptOf(take, one.id)).filter((filed) => filed !== null) };
}

/** One of a video's buttons, from its card or row (the row is the idea) or from its own page. */
function move(ctx: PageCtx, act: PageAct) {
  const own = ctx.parts[0] === "idea" ? ctx.parts[1] : "";
  if (!STILL.test(act.id) || (own && act.row !== undefined && act.row !== own)) fail("failed", "That button is out of date. Open this page again.");
  const one = lookup(all().find((item) => item.id === (own || act.row || "")), "That idea is no longer in Content.");
  if (!videoActions(one, canWatch()(one.url)).some((action) => action.id === act.id)) fail("failed", "That button is out of date. Open this page again.");
  // (from an Apple device by its captions alone: App Store rules on bringing media down from other services)
  if (act.id === "watchfor") watchForMe.start(one.id, undefined, ctx.platform !== "android");
  else content.updateIdea(one.id, act.id === "watched" ? { watched: true } : act.id === "skip" ? { skipped: true } : { queue: true });
  tally.stale();
  return { say: { watched: "Marked watched.", skip: "Skipped. It's in Old if you want it back.", back: "Back on your list.", watchfor: "On it. You'll get a note when it's ready." }[act.id] ?? "" };
}

// ---- X ----

type Post = x.XDraft;
const X_KIND = { post: "A post", reply: "A reply", quote: "A quote" } as const;
const X_STATE = { suggested: "Waiting for your yes", draft: "Your draft", approved: "Approved", posted: "Posted", dismissed: "Set aside" } as const;
// Approving a post plans it for a day and nothing more: nothing in this OS posts to X (the owner opens X's own
// composer from the OS and presses Post there). All the same, a yes is only offered on the post's own page, where its
// whole text is on screen, and it asks first. The list offers "Not this one" alone: setting a post aside changes
// nothing outside the OS, and the OS's own X screen can bring it back.
const APPROVE: PageAction = { id: "approve", label: "Approve", look: "yellow", confirm: "Approve this post? That plans it for a day. You still post it yourself." };
const SET_ASIDE: PageAction = { id: "aside", label: "Not this one", confirm: "Set this post aside?" };
// The yes carries a stamp of the words it is for (`stamped`): the button the page drew is "approve~<stamp of this
// draft's text>", and a press is only taken while the page still draws that same button. A draft rewritten after
// the phone drew it has another stamp, so a yes for the old words is refused.
const approveOf = (post: Post): PageAction => ({ ...APPROVE, id: stamped("approve", post.kind, post.body, post.targetUrl ?? "") });
const postWords = (body: string) => Buffer.from(shown(body).slice(0, x.BODY_MAX)).toString("utf8");
const showsWholePost = (post: Post) => postWords(post.body) === post.body && (!post.targetUrl || !!to.url(post.targetUrl));
const offers = (post: Post) => {
  const canApprove = (post.state === "suggested" || post.state === "draft") && post.body.trim() && showsWholePost(post);
  return [...(canApprove ? [approveOf(post)] : []), ...(post.state === "suggested" ? [SET_ASIDE] : [])];
};
function posts(ctx: PageCtx) {
  const all = x.drafts(), of = (state: Post["state"]) => all.filter((post) => post.state === state);
  const one = (post: Post) => card(cut(post.body, 280) || "Nothing written yet", {
    id: post.id, label: [from(post.author), X_KIND[post.kind], post.day && post.state === "approved" ? say.day(post.day) : ""].filter(Boolean).join(" · "),
    body: post.why ? `Why: ${cut(post.why, 200)}` : "", open: to.path(pathTo("x", post.id)), actions: offers(post).filter((action) => action === SET_ASIDE),
  });
  const group = (label: string, list: Post[]) => list.length ? [section(label, list.length), ...list.map(one)] : [];
  return page(ctx, "Content Studio", "x", [...group("Waiting for Your Yes", of("suggested")), ...group("Your Drafts", of("draft")), ...group("Approved", of("approved")),
    ...group("Posted", of("posted").slice(0, 10))], { sub: "Approving a post plans it. You still post it yourself.", empty: "No X posts yet." });
}
function post(id: string, ctx: PageCtx) {
  const one = lookup(x.drafts({ dismissed: true }).find((item) => item.id === id), "That post is no longer in Content.");
  return page(ctx, X_KIND[one.kind], "x", [
    text(postWords(one.body) || "Nothing written yet."),
    !showsWholePost(one) && (one.state === "suggested" || one.state === "draft") ? text("Read and approve the full post in Content Studio on your OS.", "quiet") : null,
    fields({ label: "From", value: who(one.author) }, { label: "Where it stands", value: X_STATE[one.state] }, { label: "Planned for", value: one.day ? say.day(one.day) : "" },
      { label: "Why", value: one.why }, { label: "Length", value: `${one.length} of 280` }, { label: "Posted", value: say.when(one.postedAt) }),
    one.targetUrl && to.url(one.targetUrl) ? row("The post it answers", { open: to.url(one.targetUrl) }) : null,
    one.sourceUrl && to.url(one.sourceUrl) ? row(cut(one.sourceTitle || "Where it came from", 90), { open: to.url(one.sourceUrl) }) : null,
    buttons(...offers(one)),
  ], { sub: [from(one.author), X_STATE[one.state]].join(" · ") });
}
// "Not this one" may come from the list (the row is the post's id) or from the post's own page. A yes only from the
// post's own page, for that post.
function decide(ctx: PageCtx, { row, id }: PageAct, state: "approved" | "dismissed") {
  const own = ctx.parts[0] === "x" && ctx.parts.length === 2 ? ctx.parts[1] : "";
  if (state === "approved" && !own) fail("failed", "Open the post to approve it.");
  if (own && row !== undefined && row !== own) fail("failed", "That button is out of date. Open this page again.");
  const one = lookup(x.drafts().find((item) => item.id === (own || row || "")), "That post is no longer waiting.");
  if (!offers(one).some((action) => action.id === id)) fail("failed", "That post has already been decided. Open this page again.");
  const next = x.update(one.id, { state });
  tally.stale();
  return { say: state === "approved" ? `Approved${next.day ? ` for ${say.day(next.day)}` : ""}. Post it yourself when the day comes.` : "Set aside." };
}

// ---- Instagram ----

const IG_FORMAT: Record<string, string> = { carousel: "A carousel", image: "One picture", reel: "A reel" };
const igStatus = (id: string) => instagram.STATUSES.find((status) => status.id === id)?.label ?? "Draft";
function grams(ctx: PageCtx) {
  const q = ctx.q, has = finder(q), all = instagram.list().filter((item) => has(item.title, item.caption, item.brandName));
  const { rows, next } = slice(all, ctx.cursor, 40);
  return page(ctx, "Content Studio", "instagram", [!ctx.cursor && rows.length ? section(ctx.q ? "Found" : "Posts", all.length) : null, ...rows.map((item) => card(cut(item.title, 120), {
    label: [item.brandName, igStatus(item.status)].join(" · "), body: cut(item.caption, 220), open: to.path(pathTo("ig", item.id)),
  }))], { sub: count(all.length, "post"), search: { hint: "Find a post" }, empty: q ? "No post matches that." : "No Instagram posts yet.", next });
}
async function gram(id: string, ctx: PageCtx) {
  const one = found(() => instagram.get(id), "That post is no longer in Content.");
  const detail = await instagram.detail(id).catch(() => null);
  // what would be posted when it has been exported, else what it is being made from
  const rels = detail?.exports.length ? detail.exports.map((item) => item.rel).filter((rel) => !rel.endsWith(".txt")) : (detail?.files ?? []).map((item) => item.rel);
  const refs = await Promise.all(rels.slice(0, 24).map((rel) => anyFile(ctx, found(() => instagram.fileAbs(id, rel)), cut(one.title, 60)).catch(() => null)));
  return page(ctx, cut(one.title, 120), "instagram", [
    fields({ label: "Account", value: one.brandName }, { label: "What it is", value: IG_FORMAT[one.format] }, { label: "Where it stands", value: igStatus(one.status) },
      { label: "Made by", value: who(one.author) }, { label: "Posted", value: say.when(one.postedAt) }),
    ...(one.caption.trim() ? [section("Caption"), text(one.caption)] : []),
    ...(refs.some(Boolean) ? [section(detail?.exports.length ? "Ready to Post" : "Its Files"), ...shelf(refs, ctx)] : []),
    detail && !detail.mounted ? text("This post's folder cannot be reached right now, so its pictures are not shown.", "quiet") : null,
    one.postedUrl && to.url(one.postedUrl) ? row("See it on Instagram", { open: to.url(one.postedUrl) }) : null,
  ], { sub: [one.brandName, igStatus(one.status)].join(" · ") });
}

export default definePage({
  area: "content",
  opened(ctx, page) { if (page.blocks.some((block) => block.kind === "buttons" && block.actions.some((action) => action.id === "record"))) rememberFilmPage(ctx.device); },
  async fact() {
    const n = await tally.now(400, 0);
    return !n ? null : n.x ? { fact: count(n.x, "post") + " to review", alert: true } : n.videos ? { fact: count(n.videos, "video") + " in the works" } : n.ideas ? { fact: count(n.ideas, "idea") } : n.instagram ? { fact: count(n.instagram, "Instagram draft") } : { fact: "No videos in the works" };
  },
  actions: {
    /** Tick off (or back on) one thing a video still needs: the same change its row's menu makes on the OS. */
    need(ctx, act) {
      const [kind, id] = ctx.parts;
      if (kind !== "video" || !id) fail("failed", "That button is out of date. Open this page again.");
      const need = lookup(found(() => content.needs(id)).find((item) => item.id === act.row && item.status !== "dropped"));
      const done = act.on === true; // (a tick says what the box should become; the kit refuses one that does not)
      content.updateNeed(id, need.id, { status: done ? NEED_DONE : "todo" });
      return { say: done ? "Ticked off." : "Back on the list." };
    },
    approve: (ctx, act) => decide(ctx, act, "approved"),
    aside: (ctx, act) => decide(ctx, act, "dismissed"),
    record: keepTakes,
    pick: keepTakes, // (a video already filmed, beside Record It on an app with the film camera)
    just: () => fail("failed", "Update the app to film from here."), // (the app films it and sends it to the Inbox itself: this press never comes)
    watched: move, skip: move, back: move, watchfor: move,
    /** Save one of the morning's picks. */
    add(ctx, act) {
      const run = digest.latest(), pick = ctx.path === "watch/picks" ? run?.items.find((item) => pickId(item) === act.row) : undefined;
      if (!run || !pick || where(pick)) return fail("failed", "That pick has changed. Open this page again.");
      const saved = addPick(run.name, run.date, pick);
      tally.stale();
      return { say: shelfOf(saved) === "watch" ? "Added to Watch Later." : "Saved to Ideas." };
    },
  },
  page(ctx) {
    const [kind, id, more] = ctx.parts;
    if (more !== undefined) return fail("not-found", "That page is no longer there. Go back and open it again.");
    if (!kind) return videos(ctx);
    if (kind === "film") return id ? clip(id, ctx) : film(ctx);
    if (kind === "watch") { if (!id) return watch(ctx); if (id === "old" || id === "watched") return put(ctx, id); if (id === "picks") return picks(ctx); }
    if (!id) { if (kind === "ideas" || kind === "scripts" || kind === "shoot") return ideas(ctx, kind); if (kind === "x") return posts(ctx); if (kind === "instagram") return grams(ctx); }
    else { if (kind === "video") return video(id, ctx); if (kind === "idea") return idea(id, ctx); if (kind === "x") return post(id, ctx); if (kind === "ig") return gram(id, ctx); }
    return fail("not-found", "That page is no longer there. Go back and open it again.");
  },
});
