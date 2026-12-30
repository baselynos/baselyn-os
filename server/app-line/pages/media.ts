// What the Make areas' pages share (the Library, Studio, Songs, Video, Motion, Voice): a file's name and kind in
// plain words, and the one walk of the Library they all read.
import { plainName } from "../phone-words.ts";
import { config } from "../../config.ts";
import * as features from "../../features.ts";
import * as library from "../../library.ts";
import * as projects from "../../projects.ts";
import { fenceOf, rootOf, type Fence } from "../fence.ts";
import { READS } from "../limits.ts";
import { count, cut, doc, fail, finder, row, say, section, slice, text, to, type Fact, type FileRef, type PageCtx } from "./kit.ts";
import { kept, LOADING, type Work } from "./slow.ts";

/** The small square on a file row's left, by kind. */
export const TAGS: Record<FileRef["kind"], string> = { note: "NOTE", pdf: "PDF", doc: "DOC", sheet: "SHEET", slides: "SLIDES", picture: "PIC", video: "VIDEO", audio: "AUDIO", other: "FILE" };

// ---- the Library's files ----
// Everything Studio makes (a picture, a clip, a motion film, a voice take, a song) is filed in the Library with the
// words it was made from. So these pages read the Library's own files: no engine is asked, started or woken, and
// nothing is captured, made or moved (the OS's own capture sweep is not run from here).
//
// A Library can hold tens of thousands of files on a network share, so it is never walked while a request waits on
// the OS's thread: one walk in slices, in the background, serves the Library's page and every Studio area's page
// (slow.ts). A page shows the last walk and starts the next when that one is 30 seconds old.

const FRESH = 30_000, FACT_FRESH = 5 * 60_000, FACT_AGE = 30 * 60_000, WEEK = 7 * 86_400_000;
export type Made = library.Asset;
/** A folder the Library's own screen lists: its path, its name, where it is in words, and the folders in it. */
export type Folder = { path: string; name: string; where: string; inside: Folder[] };
/** `cut`: the Library holds more than one walk may read (../limits.ts), so this is as far as it got. */
export type Shelves = { withProjects: boolean; files: Made[]; made: Made[]; folders: Map<string, Folder>; holds: Map<string, number>; cut: boolean };

// One walk for everyone, under the limits every slow read keeps. What it sees is what the phone line's fence shows:
// the same answer that decides whether a file may be opened, so nothing is listed that could not be.
const walk = async (work: Work): Promise<Shelves> => {
  const withProjects = features.on("projects");
  const areas = withProjects ? projects.assetAreas().filter((area) => area.exists) : [];
  const fences = new Map<string, Promise<Fence | null>>();
  const around = (path: string) => {
    const home = rootOf(path, "library") ? "library" as const : "projects" as const, root = rootOf(path, home) ?? "";
    let fence = fences.get(root);
    if (!fence) fences.set(root, fence = root ? fenceOf(root, home) : Promise.resolve(null));
    return fence;
  };
  let noted = 0;
  const read = await library.listSliced(["", ...areas.map((area) => `~${area.id}`)], {
    step: work.step,
    look: async (path) => (await around(path))?.find(path) ?? null,
    // the small note beside a picture (its prompt): a little of it, read from the descriptor the fence checked
    async note(path) {
      const fence = await around(path), found = noted < READS.noteBytes ? await fence?.file(path) : null;
      if (!fence || !found || found.size > READS.sidecarBytes) return null;
      const file = await fence.open(found.at).catch(() => null);
      if (!file) return null;
      try { noted += file.size; return file.size > READS.sidecarBytes ? null : await file.handle.readFile("utf8"); }
      catch { return null; }
      finally { await file.handle.close(); }
    },
  });
  // without what a phone is never shown: a watched folder (another program's own)
  const files: Made[] = [], holds = new Map<string, number>();
  for (const asset of read.files) {
    await work.step();
    if (asset.readOnly) continue;
    files.push(asset);
    for (let at = asset.path.lastIndexOf("/"); at > 0; at = asset.path.lastIndexOf("/", at - 1)) holds.set(asset.path.slice(0, at), (holds.get(asset.path.slice(0, at)) ?? 0) + 1);
  }
  // the folders, as the Library's own tree lists them: four deep in the Library, three in a project's assets
  const folders = new Map<string, Folder>(), top: Folder = { path: "", name: "Library", where: "Library", inside: [] };
  folders.set("", top);
  for (const area of areas) folders.set(`~${area.id}`, { path: `~${area.id}`, name: area.name, where: area.name, inside: [] });
  for (const dir of read.dirs.sort((a, b) => a.depth - b.depth)) {
    const cut = dir.path.lastIndexOf("/"), parent = folders.get(cut < 0 ? "" : dir.path.slice(0, cut));
    if (!parent || dir.depth > (dir.path.startsWith("~") ? 3 : 4)) continue;
    const folder: Folder = { path: dir.path, name: dir.path.slice(cut + 1), where: `${parent.where} · ${dir.path.slice(cut + 1)}`, inside: [] };
    folders.set(dir.path, folder);
    parent.inside.push(folder);
  }
  for (const folder of folders.values()) folder.inside.sort((a, b) => (a.name === "Inbox" ? -1 : b.name === "Inbox" ? 1 : a.name.localeCompare(b.name)));
  top.inside.push(...areas.map((area) => folders.get(`~${area.id}`)!));
  return { withProjects, files, made: files.filter((asset) => !!asset.meta?.prompt), folders, holds, cut: work.cut };
};
const shelves = kept(walk, FRESH);

/** The Library as last walked: every file (and, while Projects is on, every project's assets), newest first, the
 *  ones made from a prompt, and the folders. Null while the first walk is still going: say LOADING. */
export async function everything(): Promise<Shelves | null> {
  const found = await shelves.now(), on = features.on("projects");
  if (!found || found.withProjects === on) return found;
  // Projects was switched on or off since: that walk is of another Library, and nothing of it is shown. The next
  // walk is waited for a moment; until it is in, the page says it is still loading.
  shelves.stale();
  const next = await shelves.now();
  return next && next.withProjects === on ? next : null;
}
/** For an area's line in the OS tab: what the last walk found, never a walk of its own. A walk older than five
 *  minutes is done again afterwards, for next time; with none yet, or one too old to trust, there is no line. */
export function lastSeen(): Shelves | null {
  const found = shelves.last(FACT_AGE, FACT_FRESH);
  return found && found.withProjects === features.on("projects") ? found : null;
}
export const newThisWeek = (files: Made[]) => { let fresh = 0; for (const asset of files) { if (Date.now() - Date.parse(asset.mtime) < WEEK) fresh++; else break; } return fresh; };
/** A Studio area's line: what is new this week, else how many there are. */
export function madeFact(pick: (asset: Made) => boolean, one: string): Fact | null {
  const mine = lastSeen()?.made.filter(pick);
  if (!mine) return { fact: `${one[0].toUpperCase()}${one.slice(1)}s in the library` };
  const fresh = newThisWeek(mine);
  return { fact: fresh ? count(fresh, "new " + one) + " this week" : count(mine.length, one) };
}

/** Where a Library path sits, in words: "Library · Inbox · Studio", "Harbor Street Bakery · Images". */
export function whereWords(path: string) {
  const folders = path.split("/").slice(0, -1);
  if (!path.startsWith("~")) return ["Library", ...folders].join(" · ");
  return [projects.find(folders[0]?.slice(1) ?? "")?.name ?? "A project", ...folders.slice(1)].join(" · ");
}
/** The project a made file was filed in, by name ("" for the Library itself: every Studio row would say the same). */
export const projectOf = (asset: Made) => asset.path.startsWith("~") ? whereWords(asset.path).split(" · ")[0] : "";
/** A Library file as something this phone can open (null when it may not be). */
export const refOf = (ctx: PageCtx, asset: Made) => ctx.ref.file(asset.abs, asset.path.startsWith("~") ? "projects" : "library", whereWords(asset.path));
/** The same from a Library path the OS itself kept (a song's take, a job's result). */
export async function libraryRef(ctx: PageCtx, path: string): Promise<FileRef | null> {
  try {
    const at = await library.assetAt(path);
    return at.readOnly ? null : await ctx.ref.file(at.abs, at.project ? "projects" : "library", whereWords(path));
  } catch { return null; }
}
/** How long something runs: "45 seconds", "2 min 30 s". */
export function length(seconds: number | undefined | null) {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return "";
  const s = Math.round(seconds);
  return s < 60 ? `${s} seconds` : s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s / 60} min`;
}
/** Who asked for something, by name: the owner (Studio's own work), or an agent as the crew list names it. */
export function maker(id: string | null | undefined) {
  if (!id || id === "studio" || id === "owner") return config.instance.owner;
  return config.hermes.profiles.find((profile) => profile.id === id)?.name ?? id.charAt(0).toUpperCase() + id.slice(1);
}
/** Does a made file match what was typed in the search box: every word, anywhere in its prompt, name or tags as the
 *  phone is shown them. */
export const madeMatch = (asset: Made, q: string) => finder(q)(asset.meta?.prompt, plainName(asset.name), (asset.meta?.tags ?? []).join(" "));

/** A list of clips or takes, newest first, each opening in the app's viewer: the whole page of Video, Motion and Voice. */
export async function clips(ctx: PageCtx, about: { title: string; pick: (asset: Made) => boolean; tag: string; one: string; hint: string; empty: string;
    /** The few facts under a row's title. */ facts: (asset: Made) => (string | false | null | undefined)[];
    /** A picture that stands for the clip (a film's poster), from the same list. */ poster?: (asset: Made, all: Made[]) => Made | undefined }) {
  if (ctx.path) fail("not-found", "That page is no longer there. Go back and open it again.");
  const found = await everything();
  if (!found) return doc(about.title, [], { empty: LOADING, every: 5 });
  const all = found.made.filter(about.pick), matching = all.filter((asset) => madeMatch(asset, ctx.q));
  const { rows, next } = slice(matching, ctx.cursor, 40);
  const shown = await Promise.all(rows.map(async (asset) => {
    const ref = await refOf(ctx, asset);
    if (!ref) return null; // not something a phone may open: left out, name and all
    const picture = about.poster?.(asset, found.made), little = picture ? ctx.ref.small(await refOf(ctx, picture)) : null;
    return row(cut(asset.meta?.prompt?.trim() || plainName(asset.name), 110), {
      lead: little ? { picture: little } : { tag: about.tag }, sub: [...about.facts(asset), projectOf(asset)].filter(Boolean).join(" · "),
      value: say.dayOfInstant(asset.mtime), open: to.file(ref),
    });
  }));
  const fresh = newThisWeek(all);
  return doc(about.title, [
    !ctx.cursor && !ctx.on("files") ? text("Files is turned off on your OS, so nothing here can be opened from the phone.", "quiet") : null,
    !ctx.cursor && shown.some(Boolean) ? section(ctx.q ? "Found" : "Newest First", matching.length) : null, ...shown,
  ], { sub: [count(all.length, about.one), fresh ? `${fresh} new this week` : ""].filter(Boolean).join(" · "), search: all.length || ctx.q ? { hint: about.hint } : undefined,
    empty: ctx.q ? `No ${about.one} matches that.` : about.empty, next });
}
