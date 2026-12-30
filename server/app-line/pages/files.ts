// Files on the phone: browse the workspaces this OS's Files area is set up with. Folders and files as rows, a search
// box, and a tap on a file opens it in the app's viewer. Read-only: nothing is made, saved, moved or renamed here.
//   ""                       the workspaces (with one: what is in it)
//   in/<n>/<folder>/<…>      one folder of workspace <n>
// It shows less than the OS does, on purpose: only the workspaces in the config, and inside them only what the phone
// line's fence shows (../fence.ts). The same fence decides whether a file may be opened, so nothing is listed that
// cannot be opened, and nothing can be opened that is not listed.
import { access, opendir, stat } from "../../share-fs.ts";
import { join } from "node:path";
import { config } from "../../config.ts";
import { rootChoice } from "../../school-settings.ts";
import { catalogTitle } from "../files.ts";
import type { Fence } from "../fence.ts";
import { READS } from "../limits.ts";
import { count, cut, definePage, doc, fail, pathTo, row, say, section, shown, size, slice, text, to, type FileRef, type PageBlock, type PageCtx, type Work } from "./kit.ts";
import { BUSY } from "./slow.ts";

type Space = { index: number; name: string; path: string };
type Entry = { name: string; dir: boolean; parts: string[]; space: Space; bytes: number; changed: number };
type Found = { entries: Entry[]; more: boolean };

const GONE = "That folder is no longer there. Go back and open it again.";
const MAX_LISTED = 2000, MAX_FOLDERS = 400, MAX_DEPTH = 4, MAX_FOUND = 300, MAX_PATH = 300;
const spaces = (): Space[] => config.workspaces.map((space, index) => ({ index, name: space.name, path: space.path }));
const byName = (a: Entry, b: Entry) => a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1;
const pathOf = (space: Space, parts: string[]) => pathTo("in", String(space.index), ...parts);
const crumbs = (space: Space, parts: string[]) => cut([space.name, ...parts].join(" → "), 70);
const rowTitle = (name: string) => shown(cut(name, 80)).trim() || "Untitled";

// What is in one folder that a phone is shown. `at` is where the folder really is, inside the fence. False when it
// stopped early (the read was cut short, or `each` had enough).
async function inFolder(fence: Fence, at: string, space: Space, parts: string[], work: Work, each: (entry: Entry) => boolean) {
  const dir = await opendir(at).catch(() => null); // (a folder can go away while it is read)
  if (!dir) return true;
  try {
    for (;;) {
      work.signal?.throwIfAborted();
      const item = await dir.read().catch(() => null);
      if (!item) return true;
      if (!(await work.step())) return false;
      const seen = await fence.see(join(at, item.name));
      if (seen && !each({ name: item.name, dir: seen.dir, parts: [...parts, item.name], space, bytes: seen.size, changed: seen.changed })) return false;
    }
  } finally { await dir.close().catch(() => {}); }
}

async function listing(space: Space, parts: string[], ctx: PageCtx, work: Work): Promise<Found | null> {
  const fence = await ctx.fence(space.path, "files"), at = fence && await fence.folder(parts);
  work.signal?.throwIfAborted();
  if (!fence || !at) return null;
  const entries: Entry[] = [];
  const whole = await inFolder(fence, at, space, parts, work, (entry) => entries.push(entry) < MAX_LISTED);
  return { entries: entries.sort(byName), more: !whole };
}

/** Everything under a folder whose name has the typed words in it, a few folders deep. */
async function search(starts: { space: Space; parts: string[] }[], q: string, ctx: PageCtx, work: Work): Promise<Found> {
  const find = q.toLowerCase(), found: Entry[] = [];
  let folders = 0, more = false;
  for (const start of starts) {
    const fence = await ctx.fence(start.space.path, "files"), top = fence && await fence.folder(start.parts);
    work.signal?.throwIfAborted();
    if (!fence || !top) continue;
    const queue = [{ parts: start.parts, at: top, depth: 0 }];
    for (const here of queue) {
      if (++folders > MAX_FOLDERS) return finish(true);
      const whole = await inFolder(fence, here.at, start.space, here.parts, work, (entry) => {
        if (rowTitle(entry.dir ? entry.name : catalogTitle(entry.name)).toLowerCase().includes(find)) {
          if (found.length === MAX_FOUND) return false;
          found.push(entry);
        }
        if (entry.dir) {
          if (here.depth < MAX_DEPTH) queue.push({ parts: entry.parts, at: join(here.at, entry.name), depth: here.depth + 1 });
          else more = true;
        }
        return true;
      });
      if (!whole) return finish(true);
    }
  }
  return finish(more);

  function finish(more: boolean) {
    return { entries: found.sort((a, b) => byName(a, b) || a.parts.join("/").localeCompare(b.parts.join("/"))), more };
  }
}

// A long list is read once and then shown in parts: the parts after the first come from what that phone's last read
// found, so asking for "the rows after 60" never walks the folders again.
const lasts = new Map<string, { key: string; at: number; found: Found | null }>();
async function once(ctx: PageCtx, read: () => Promise<Found | null>): Promise<Found | null> {
  const key = `${ctx.path}\0${ctx.q}`, last = lasts.get(ctx.device);
  if (ctx.cursor && last?.key === key && Date.now() - last.at < 5 * 60_000) return last.found;
  const found = await read();
  lasts.delete(ctx.device);
  if (lasts.size >= 64) lasts.delete(lasts.keys().next().value!);
  lasts.set(ctx.device, { key, at: Date.now(), found });
  return found;
}

const TAG: Record<FileRef["kind"], string> = { note: "NOTE", pdf: "PDF", doc: "DOC", sheet: "SHEET", slides: "DECK", picture: "PIC", video: "VIDEO", audio: "AUDIO", other: "FILE" };
/** Rows for one screenful: folders open their own page, files open in the app's viewer through the phone line's file store. */
async function rowsOf(entries: Entry[], all: Entry[], ctx: PageCtx, work: Work, where: boolean, first: boolean): Promise<PageBlock[]> {
  const out: PageBlock[] = [];
  const folders = entries.filter((entry) => entry.dir), files = entries.filter((entry) => !entry.dir), allFolders = all.filter((entry) => entry.dir).length;
  // (a part that only continues a list carries no heading of its own unless a new kind starts in it)
  if (folders.length && first) out.push(section("Folders", allFolders));
  for (const entry of folders) {
    work.signal?.throwIfAborted();
    // (asked again, as a file is when it is offered: this part may come from a read a few minutes old)
    if (!(await (await ctx.fence(entry.space.path, "files"))?.folder(entry.parts))) continue;
    const path = pathOf(entry.space, entry.parts), reach = path.length <= MAX_PATH;
    out.push(row(rowTitle(entry.name), { id: path.slice(0, 200), sub: [where ? crumbs(entry.space, entry.parts.slice(0, -1)) : "", reach ? "" : "Too deep for the phone. Open it on your OS."].filter(Boolean).join(" · ") || undefined,
      ...(reach ? { open: to.path(path) } : { tone: "quiet" as const }) }));
  }
  if (files.length && (first || folders.length)) out.push(section("Files", all.length - allFolders));
  for (const entry of files) {
    work.signal?.throwIfAborted();
    const ref = await ctx.ref.file(join(entry.space.path, ...entry.parts), "files", crumbs(entry.space, entry.parts.slice(0, -1)));
    if (!ref) continue; // (it went away, or was swapped for something a phone is not shown, since the folder was read)
    out.push(row(rowTitle(ref.name), { lead: { tag: TAG[ref.kind] }, value: say.dayOfInstant(entry.changed),
      sub: [size(entry.bytes), where ? crumbs(entry.space, entry.parts.slice(0, -1)) : ""].filter(Boolean).join(" · "), open: to.file(ref) }));
  }
  return out;
}

// what the OS's own Files area shows beyond the workspaces in the config (a NAS share, a School folder): named, not opened
const exists = (path: string) => access(path).then(() => true, () => false);
async function elsewhere(all: Space[], ctx: PageCtx, work: Work) {
  const { root: nas, name } = config.nas, used = new Set(all.map((space) => space.path)), names: string[] = [];
  if (nas && !used.has(nas) && await exists(nas)) {
    names.push(cut(name || `${config.instance.owner}'s NAS folder`, 40));
    used.add(nas);
  }
  work.signal?.throwIfAborted();
  const school = ctx.on("school") && rootChoice();
  if (school && !used.has(school.abs) && await stat(school.abs).then((entry) => entry.isDirectory(), () => false)) names.push("School");
  return names;
}
const elsewhereLine = (names: string[]) => names.length ? `${names.join(" and ")}: open ${names.length === 1 ? "it" : "them"} in Files on your OS.` : "";

async function top(all: Space[], ctx: PageCtx, work: Work, names: string[]) {
  const more = elsewhereLine(names), here: boolean[] = [];
  for (const space of all) {
    work.signal?.throwIfAborted();
    here.push(!!(await ctx.fence(space.path, "files")));
  }
  return doc("Files", [
    all.length ? section("Workspaces", all.length) : null,
    ...all.map((space, i) => row(cut(space.name, 60), { id: String(space.index), ...(here[i] ? { open: to.path(pathOf(space, [])) } : { sub: "Not connected right now", tone: "quiet" as const }) })),
    more && all.length ? text(more, "quiet") : null,
  ], { search: all.length ? { hint: "Find a file" } : undefined, sub: all.length ? count(all.length, "workspace") : undefined,
    empty: ["No workspaces are set up for Files on this OS.", more].filter(Boolean).join(" ") });
}

async function found(starts: { space: Space; parts: string[] }[], title: string, sub: string, ctx: PageCtx, work: Work) {
  const { entries, more } = (await once(ctx, () => search(starts, ctx.q, ctx, work)))!, { rows, next } = slice(entries, ctx.cursor);
  const searchBox = { hint: "Find a file" };
  const blocks = await rowsOf(rows, entries, ctx, work, true, !ctx.cursor);
  if (!next && !blocks.some((block) => block.kind === "row")) {
    const none = ctx.cursor ? "No more matches" : `Nothing found for “${cut(ctx.q, 80)}”`;
    return doc(title, [], { search: searchBox, next, empty: more ? `${none} in the folders searched. Look on your OS to search the rest.` : `${none}.` });
  }
  if (more && !next) blocks.push(text("There may be more. Try a more specific search, or look on your OS.", "quiet"));
  return doc(title, blocks, { sub, search: searchBox, next });
}

async function folder(space: Space, parts: string[], ctx: PageCtx, work: Work, alone: boolean) {
  const title = parts.length ? cut(parts.at(-1)!, 60) : alone ? "Files" : cut(space.name, 60), where = parts.length || alone ? crumbs(space, parts.slice(0, -1)) : "";
  if (ctx.q) return found([{ space, parts }], title, `Found in ${crumbs(space, parts)}`, ctx, work);
  const list = await once(ctx, () => listing(space, parts, ctx, work));
  if (!list) return parts.length ? fail("not-found", GONE) : doc(title, [], { empty: "This workspace is not connected right now." });
  const { rows, next } = slice(list.entries, ctx.cursor), folders = list.entries.filter((entry) => entry.dir).length, files = list.entries.length - folders;
  return doc(title, [...await rowsOf(rows, list.entries, ctx, work, false, !ctx.cursor), list.more && !next ? text("This folder holds more than the phone lists. Open it on your OS for the rest.", "quiet") : null], {
    sub: [where, folders ? count(folders, "folder") : "", files ? count(files, "file") : ""].filter(Boolean).join(" · ") || undefined,
    search: { hint: "Find a file" }, next, empty: "This folder is empty.",
  });
}

async function page(ctx: PageCtx, work: Work) {
  const all = spaces(), [kind, index, ...parts] = ctx.parts;
  if (!kind) {
    if (ctx.q && all.length) return found(all.map((space) => ({ space, parts: [] })), "Files", "Found in every workspace", ctx, work);
    const names = await elsewhere(all, ctx, work);
    work.signal?.throwIfAborted();
    return all.length === 1 && !names.length && await exists(all[0].path)
      ? folder(all[0], [], ctx, work, true) : top(all, ctx, work, names);
  }
  const space = kind === "in" && /^\d{1,3}$/.test(index ?? "") ? all[Number(index)] : undefined;
  if (!space) fail("not-found", GONE);
  return folder(space, parts, ctx, work, all.length === 1);
}

// Node can't cancel a directory operation already inside the filesystem. Keep such reads counted until they
// unwind, independently of the shared phone read slots which the caller gives back at its deadline.
const pending = new Map<string, { timedOut: boolean }[]>();
let outstanding = 0, abandoned = 0;
export default definePage({
  area: "files",
  fact() { const all = spaces().length; return all ? { fact: count(all, "workspace") } : null; },
  page(ctx) {
    return ctx.read(async (work) => {
      const reads = pending.get(ctx.path) ?? [], mine = { timedOut: false };
      if (outstanding >= READS.atOnce || abandoned >= 2 || reads.some((read) => read.timedOut)) fail("busy", BUSY);
      const abandon = () => { mine.timedOut = true; abandoned++; };
      pending.set(ctx.path, [...reads, mine]);
      outstanding++;
      work.signal?.addEventListener("abort", abandon, { once: true });
      try { return await page(ctx, work); }
      finally {
        work.signal?.removeEventListener("abort", abandon);
        const left = pending.get(ctx.path)!.filter((read) => read !== mine);
        if (left.length) pending.set(ctx.path, left); else pending.delete(ctx.path);
        if (mine.timedOut) abandoned--;
        outstanding--;
      }
    }, true);
  },
});
