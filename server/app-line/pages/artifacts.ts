// Artifacts on the phone app (area "artifacts"; docs/ARTIFACTS.md):
//   ""           the shelf: rows any build draws, and the same as `data` for the app's own shelf of covers
//   "play/<id>"  one of them: its page as a file, and `data` for the app's own full-screen player (from Build 65)
// The player boxes the page itself, with its own copy of box.ts, and asks by the `calls` below: what the page saved, a pin,
// Put Away, Start Over. Version 1 (`v: 1`). An app that can't read it opens the file like any web page an agent sends: it
// shows, but without 3D and without remembering, so the plain page says which app has it.
import { buttons, definePage, doc, fail, file, pathTo, row, section, text, to, say, type PageAct, type PageCtx } from "./kit.ts";
import { ContentError } from "../../content-files.ts";
import { profileName } from "../../config.ts";
import * as shelf from "../../artifacts.ts";
import { current, KINDS, type Item } from "../../../src/artifacts/model.ts";

/** The shelf's own refusals are written for the owner: they go to the phone in their own words. */
function plain<T>(run: () => T): T {
  try { return run(); }
  catch (e) { if (e instanceof ContentError && e.extra?.plain) return fail(e.code === 503 ? "busy" : e.code === 404 ? "not-found" : "failed", e.message); throw e; }
}
const cover = (ctx: PageCtx, a: Item) => {
  const v = current(a), pic = v.picture ? shelf.picture(a, v.n) : null;
  return pic ? ctx.ref.media(`cover:${a.id}.${v.n}`, a.title, "cover.webp", pic.length, () => shelf.picture(shelf.one(a.id), v.n)) : null;
};
const line = (a: Item) => `${KINDS[a.kind]} by ${profileName(a.by)}`;
const forApp = (ctx: PageCtx, a: Item) => ({ id: a.id, title: a.title, about: a.about, kind: a.kind, line: line(a), when: say.when(a.updatedAt), version: a.version, pinned: a.pinned, away: a.away, saved: !!a.savedAt, saves: a.saves, start: a.starts, picture: cover(ctx, a) });

function front(ctx: PageCtx) {
  const all = plain(shelf.list), on = all.filter((a) => !a.away), away = all.filter((a) => a.away);
  const rows = (list: Item[]) => list.map((a) => { const pic = cover(ctx, a); return row(a.title, { ...(pic ? { lead: { picture: pic } } : {}), sub: line(a), open: to.path(pathTo("play", a.id)) }); });
  return doc("Artifacts", [
    ...(on.length ? rows(on) : [text("Nothing here yet. Ask your crew for a game, a 3D world, a demo or a wireframe.", "quiet")]),
    ...(away.length ? [section("Put Away", away.length), ...rows(away)] : []),
  ], { data: { v: 1, items: all.map((a) => forApp(ctx, a)) } });
}
function play(ctx: PageCtx, id: string) {
  const a = plain(() => shelf.one(id)), n = a.version, html = () => Buffer.from(shelf.html(shelf.one(id), n)), page = ctx.ref.media(`page:${id}.${n}`, a.title, "artifact.html", current(a).size, html);
  return doc(a.title, [
    a.about ? text(a.about) : null, file(page, line(a)),
    text("Update the app to open this full screen, with 3D and with what you do in it remembered.", "quiet"),
    buttons({ id: a.pinned ? "unpin" : "pin", label: a.pinned ? "Unpin" : "Pin" }, { id: a.away ? "back" : "away", label: a.away ? "Put Back" : "Put Away" }),
  ], { data: { v: 1, item: forApp(ctx, a), saved: shelf.saved(id), page } });
}
/** What the app's player sent, about the one the page it's on names. */
function sent(ctx: PageCtx, act: PageAct): { id: string; b: Record<string, unknown> } {
  let b: unknown;
  try { b = JSON.parse(act.text ?? "{}"); } catch { b = null; }
  if (ctx.parts[0] !== "play" || !ctx.parts[1] || act.files || !b || typeof b !== "object" || Array.isArray(b)) return fail("failed", "That button is out of date. Open this page again.");
  return { id: ctx.parts[1], b: b as Record<string, unknown> };
}
const call = (run: (ctx: PageCtx, id: string, b: Record<string, unknown>) => unknown) => ({ can: "data" as const, run: (ctx: PageCtx, act: PageAct) => { const { id, b } = sent(ctx, act); return { v: 1, ...(plain(() => run(ctx, id, b)) as object) }; } });
const press = (json: Record<string, unknown>, words: string, back = false) => (ctx: PageCtx) => { plain(() => shelf.edit(ctx.parts[1] ?? "", json)); return { say: words, back }; };

export default definePage({
  area: "artifacts",
  fact: () => { try { const newest = [...shelf.list()].filter((a) => !a.away).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]; return newest ? { fact: newest.title } : null; } catch { return null; } },
  page: (ctx) => (ctx.parts[0] === "play" && ctx.parts[1] ? play(ctx, ctx.parts[1]) : front(ctx)),
  calls: {
    artifact_save: call((_ctx, id, b) => shelf.save(id, b)),
    artifact_set: call((ctx, id, b) => ({ item: forApp(ctx, shelf.edit(id, { ...(typeof b.pinned === "boolean" ? { pinned: b.pinned } : {}), ...(typeof b.away === "boolean" ? { away: b.away } : {}), ...(typeof b.title === "string" ? { title: b.title } : {}) })) })),
    artifact_clear: call((ctx, id) => ({ item: forApp(ctx, shelf.clear(id)) })),
  },
  actions: {
    pin: press({ pinned: true }, "Pinned to the top."), unpin: press({ pinned: false }, "Unpinned."),
    away: press({ away: true }, "Put away.", true), back: press({ away: false }, "Back on the shelf."),
  },
});
