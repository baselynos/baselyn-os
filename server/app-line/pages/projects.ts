// Projects on the phone: every project by state, and one project's page: what is jotted for it, its talks, its files
// and its facts. A tick box ticks the real jot, through the Jot module's own update.
//   ""  paused  done            the list, one tab per state
//   p/<id>                      one project
//   p/<id>/jot  p/<id>/done     everything jotted for it; its finished tasks
//   p/<id>/jot/<jot>            one jot, whole
//   p/<id>/talks                every talk started in it
//   p/<id>/files/<shelf>        one of its folders (docs, web, media, files, talks): its subfolders, then its files
//   p/<id>/files/<shelf>/kind/<kind>       every video, picture, audio file or document in it, however deep
//   p/<id>/files/<shelf>[/kind/<kind>]/f/<folder>   the same, inside one of its subfolders, however deep. <folder> is
//     a short name for it (the first 16 hex of the sha256 of its path inside the shelf), so a link stays short however
//     deep and long-named the folders are (the app drops a link over 300 characters). It is only ever looked for
//     among the folders the walk already found: a path a phone sends is never read.
//   p/<ref>/file                the one file a Copy link names ("?project=&ref=&file=", src/lib/project-shelf.ts), its path
//                               in the project as the page's words (`q`): a link an agent sent in a chat opens in the app
//                               instead of a browser that isn't signed in. Only by the project's lasting name
//   p/<id>/notes                its notes, whole
//   p/<id>/share                Share & connect: its access keys (first characters only), a new OS connect code (shown
//                               once, to the phone that made it, kept only in memory), its web share link on or off, and
//                               who opens it in their own ChatGPT or Claude (project-ai.ts; an invite is shown once too)
//   connected                   the projects other people's OSes share with this one (server/connected-projects.ts)
//   c/<conn>                    one of them: its brief, open tasks and newest shared files, as the other OS gives them
//   c/<conn>/files[/kind/<kind>]   its shared files; a tap reads the file from the other OS a part at a time, through
//                               this OS (connected-projects.ts readSharedPart): the project key never reaches the phone
import { createHash, randomBytes } from "node:crypto";
import { realpath } from "../../share-fs.ts";
import { join } from "node:path";
import { SPACES } from "../../../src/lib/spaces.ts";
import { config } from "../../config.ts";
import * as jot from "../../jot.ts";
import * as projects from "../../projects.ts";
import * as collab from "../../project-collab.ts";
import * as projectAi from "../../project-ai.ts";
import * as connected from "../../connected-projects.ts";
import * as projectGive from "../../project-give.ts";
import { giveWords } from "../../../src/lib/task-gives.ts";
import { AI_PART_WORDS, AI_ROLE_WORDS, listWords, type AiInvite, type AiPerson } from "../../../src/lib/project-ai.ts";
import * as shareAddresses from "../../share-addresses.ts";
import { STATE_WORDS } from "../../../src/lib/share-addresses.ts";
import { ContentError } from "../../content-files.ts";
import { makeConnectCode, parseConnectCode, ROLE_LABELS, STATE_LABELS, type Connection, type RemoteProject } from "../../../src/lib/connected-projects.ts";
import { folderLabel, sharePath, type SharedFile } from "../../../src/lib/project-collab.ts";
import { projectFilePath } from "../../../src/lib/project-shelf.ts";
import { fenceOf, openChecked } from "../fence.ts";
import { hung } from "../../share-fs.ts";
import { dropRemote, kindOfName } from "../files.ts";
import { beginProjectReading } from "../project-read.ts";
import { projectUploadOffer, rememberProjectUpload } from "../project-upload-offer.ts";
import { fileProjectUploads, projectFolderPath, type ProjectFolder } from "../project-upload.ts";
import { iconAction, iconRowId, isFileIcon, readIcons, saveIcon } from "../project-icons.ts";
import { lookupProject } from "../project-named.ts";
import { LineFailure } from "../shared.ts";
import { addedOnce } from "../jots.ts";
import { projectTitle } from "../phone-words.ts";
import { idOf, roster } from "../talks.ts";
import { buttons, card, count, cut, definePage, SECRET_TTL, doc, fail, fields, finder, grouped, lookup, pathTo, row, say, section, shown as covered, size, slice, stamped, stats, text, to, words,
  type FileRef, type PageAct, type PageAction, type PageBlock, type PageCtx } from "./kit.ts";
import { kept, LOADING, type Work } from "./slow.ts";
import { doorActions, doorPage, fitsRow, giveActions, giveOpen, givePress, projectTop, takeBackOf, taskOf, wholeTask } from "./project-doors.ts";

type Project = projects.Project;
type State = Project["status"];
type Jot = jot.Item;
const STATES: Record<State, { label: string; path: string }> = { active: { label: "Active", path: "" }, paused: { label: "Paused", path: "paused" }, done: { label: "Done", path: "done" } };
const SHELVES: Record<string, { folder: string; label: string }> = {
  docs: { folder: "docs", label: "Docs" }, web: { folder: "web", label: "Web pages" }, media: { folder: "assets", label: "Pictures and media" },
  files: { folder: "files", label: "Other files" }, talks: { folder: "chats", label: "Saved talks" },
};
const TAG: Record<FileRef["kind"], string> = { note: "Note", pdf: "PDF", doc: "Doc", sheet: "Sheet", slides: "Deck", picture: "Pic", video: "Video", audio: "Audio", other: "File" };
// Keep in step with the phone's ENDINGS in file-badge.ts.
const BADGE_ENDINGS = new Set([
  "pdf", "html", "htm", "dmg", "pkg", "apk", "aab", "ipa", "exe", "msi", "app",
  "zip", "tar", "tgz", "gz", "bz2", "xz", "7z", "rar", "iso",
  "docx", "doc", "pages", "rtf", "odt", "md", "markdown", "txt",
  "key", "pptx", "ppt", "odp", "csv", "tsv", "xlsx", "xls", "numbers", "ods",
  "json", "js", "ts", "tsx", "jsx", "py", "sh", "swift", "kt", "css", "xml", "yml", "yaml", "sql",
  "jpg", "jpeg", "png", "gif", "webp", "heic", "heif", "svg", "avif", "psd",
  "mp4", "mov", "m4v", "webm", "mkv", "mp3", "m4a", "wav", "aac", "flac", "ogg",
]);
function fileTag(name: string, kind: FileRef["kind"], icons: boolean) {
  const ending = /[^.\s]\.([a-z0-9]{1,8})$/i.exec(name.trim())?.[1].toLowerCase();
  if (icons && ending && BADGE_ENDINGS.has(ending)) return ending;
  return /\.html?$/i.test(name) ? "Web" : TAG[kind];
}
// a shelf's tabs: every file, or one sort of file (a web page counts as a document)
const SORTS = [["all", "All"], ["video", "Videos"], ["picture", "Pictures"], ["audio", "Audio"], ["doc", "Docs"]] as const;
type Sort = typeof SORTS[number][0];
const isSort = (word: string | undefined): word is Sort => SORTS.some(([id]) => id === word);
const DOCS = new Set<FileRef["kind"]>(["note", "pdf", "doc", "sheet", "slides"]);
function sortOf(name: string): Sort | null {
  const kind = kindOfName(name);
  return kind === "video" || kind === "picture" || kind === "audio" ? kind : DOCS.has(kind) || /\.html?$/i.test(name) ? "doc" : null;
}
// the walk reads this many files of a shelf at most (projects.ts)
const WALK_CAP = 3000;
const KIND: Record<string, string> = { task: "Task", "dont-forget": "Don't forget", remind: "Reminder", note: "Note" };
const GONE = "That page is no longer there. Go back and open it again.";

const stableId = (p: Pick<Project, "path">) => projects.projectRef(p.path);
const routeId = (p: Pick<Project, "id" | "path">, ctx: PageCtx) => ctx.can("upload") ? stableId(p) : p.id;
const find = (id: string) => lookupProject(/^p_[0-9a-f]{16}$/.test(id)
  ? projects.list().find((p) => stableId(p) === id) : projects.find(id), id, "That project is no longer on your OS.");
const kindWord = (p: Project) => p.kind === "client" ? "Client" : "Yours";
const capital = (line: string) => line.charAt(0).toUpperCase() + line.slice(1);
const spaceWord = (p: Pick<Project, "space">, ctx: PageCtx) => ctx.on("spaces") && p.space !== "work" ? SPACES.find((space) => space.id === p.space)?.name ?? "" : "";
/** When something last changed: "3 hr ago" for today, then only the day ("Yesterday", "Mon Nov 2"). */
const touched = (at: string | null) => say.lately(at);
// long words that keep their line breaks, cut at a word
const head = (long: string, limit: number) => long.length <= limit ? long : long.slice(0, limit).replace(/\s+\S*$/, "") + "…";

// ---- the list ----

const discovered = kept((work) => projects.listSliced(work.step, openChecked), 3000);

// A project's folders are on a share and can hold thousands of files, so they are never read while a request waits
// on the OS's thread, and never once a request: one read at a time, in the background, under the limits every slow
// read keeps (slow.ts), and kept for everyone who asks. What a read sees is what the phone line's fence shows.
type Folders = Awaited<ReturnType<typeof projects.foldersSliced>>;
const eyesOf = async (p: Pick<Project, "path">, work: Work): Promise<projects.Eyes | null> => {
  const fence = await fenceOf(p.path, "projects");
  return fence && { step: work.step, look: (path) => fence.see(path) };
};
const read = async (p: Pick<Project, "path" | "root">, work: Work) => { const eyes = await eyesOf(p, work); return eyes ? projects.foldersSliced(p, eyes) : null; };
/** When each project last changed, by id: every project's folders, read once a minute at most. */
const changed = kept(async (work) => {
  const last = new Map<string, string | null>();
  for (const p of discovered.last()?.projects ?? []) {
    if (!(await work.step())) break;
    last.set(p.id, (await read(p, work))?.counts.last ?? null);
  }
  return last;
}, 60_000);
/** One project's folders: its files by shelf and how many each holds. Kept for 20 seconds, for the few projects
 *  looked at lately. Null while the first read is still going. */
const opened = new Map<string, ReturnType<typeof kept<Folders | null>>>();
function folders(p: Project) {
  let mine = opened.get(p.path);
  opened.delete(p.path);
  if (!mine) mine = kept((work) => read(p, work), 20_000);
  if (opened.size >= 24) opened.delete(opened.keys().next().value!);
  opened.set(p.path, mine);
  return mine.now();
}

const openTasks = (ctx: PageCtx) => ctx.on("jot") ? jot.openTasksByProject() : new Map<string, number>();

/** What a refusal from the OS's own project code (a ContentError) says, as the phone's words: its own plain sentence. */
function guarded<T>(run: () => T): T {
  try { return run(); }
  catch (error) { return refused(error); }
}
async function guardedAsync<T>(run: () => Promise<T>): Promise<T> {
  try { return await run(); }
  catch (error) { return refused(error); }
}
function refused(error: unknown): never {
  if (!(error instanceof ContentError)) throw error;
  const said = error.message.trim() || "That didn't work. Try again.";
  return fail(error.code === 404 ? "not-found" : error.code === 413 ? "too-big" : "failed", said.charAt(0).toUpperCase() + said.slice(1));
}
/** The connected projects, for the list's tab count: none when they can't be read just now. */
const connectionCount = () => { try { return connected.listConnections().length; } catch { return 0; } };
const ORDER: State[] = ["active", "paused", "done"];
type Tab = State | "connected";
/** The list's tabs: one per state, then the projects other OSes share with this one. */
const listTabs = (all: readonly Pick<Project, "status">[], tab: Tab) => [
  ...ORDER.map((state) => ({ label: STATES[state].label, path: STATES[state].path, on: state === tab, count: all.filter((p) => p.status === state).length })),
  { label: "Connected", path: "connected", on: tab === "connected", count: connectionCount() },
];

async function list(tab: State, ctx: PageCtx) {
  const snapshot = await discovered.now();
  if (!snapshot) return doc("Projects", [], { empty: LOADING });
  const { projects: all, offline, partial } = snapshot;
  const last = await changed.now(1500, 0) ?? new Map<string, string | null>(), open = openTasks(ctx), find = ctx.q, has = finder(find);
  const order = ORDER;
  // typed words look in every state; a tab shows its own, clients first as the OS does
  const shown = (find ? all.filter((p) => has(projectTitle(p.name), p.contact, projectTitle(p.folder))) : all.filter((p) => p.status === tab))
    .sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
  const group = (p: Pick<Project, "status" | "kind">) => find ? STATES[p.status].label : p.kind === "client" ? "Clients" : "Yours";
  const { blocks, next } = grouped(shown, ctx.cursor, (p) => ({ key: group(p), label: group(p) }), (p) => {
    const todo = open.get(p.id) ?? 0;
    return row(cut(projectTitle(p.name), 80), {
      id: routeId(p, ctx), sub: capital([cut(p.contact, 60), spaceWord(p, ctx), last.get(p.id) ? `changed ${touched(last.get(p.id)!)}` : ""].filter(Boolean).join(" · ")),
      lead: { dot: p.status === "active" ? "good" : "quiet" }, value: todo ? `${todo} open` : undefined,
      ...(p.status === "active" ? {} : { tone: "quiet" as const }), open: to.path(pathTo("p", routeId(p, ctx))),
    });
  });
  const of = (state: State) => all.filter((p) => p.status === state).length;
  return doc("Projects", [
    offline && !ctx.cursor ? text("One of your project folders can't be reached just now, so some projects are missing.", "quiet")
      : hung() && !ctx.cursor ? text("Your project folders can't be reached just now. This is what was there last.", "quiet") : null,
    partial && !ctx.cursor ? text("The phone only read part of your project folders. Open Projects on your OS for the rest.", "quiet") : null,
    ...blocks,
  ], {
    sub: `${of("active")} active`,
    tabs: listTabs(all, tab),
    search: { hint: "Find a project" },
    empty: find ? "No project matches that." : tab === "active" ? "No active projects." : `Nothing is ${tab} right now.`,
    next,
  });
}

// ---- what is jotted for a project ----

const isShown = (item: Jot) => Object.hasOwn(KIND, item.kind);
const ticks = (item: Jot) => item.kind === "task" || item.kind === "dont-forget";
const isDone = (item: Jot) => item.kind === "dont-forget" ? !!item.daily?.doneToday : !!item.doneAt;
/** Who wrote a jot, when an agent did: its name on this OS. */
function from(item: Jot) {
  if (item.source !== "agent") return "";
  const known = config.hermes.profiles.find((profile) => profile.id === item.by || profile.name.toLowerCase() === item.by.toLowerCase());
  return "from " + (known?.name ?? item.by.charAt(0).toUpperCase() + item.by.slice(1));
}
function due(item: Jot) {
  if (item.kind === "remind") return say.when(item.dueAt);
  if (item.kind !== "dont-forget" || !item.daily) return "";
  if (!item.daily.on) return "Not today";
  return item.daily.dueAt ? `by ${say.clock(item.daily.dueAt)}` : "";
}
function jotRow(p: Project, item: Jot): PageBlock {
  const [first = "", ...rest] = covered(item.text).trim().split("\n"); // (covered whole, then split into its lines)
  return row(cut(first, 110) || KIND[item.kind], {
    id: item.id, sub: [due(item), from(item), cut(rest.join(" "), 140)].filter(Boolean).join(" · "),
    lead: ticks(item) ? { check: isDone(item), act: "tick" } : { tag: item.kind === "remind" ? "Remind" : "Note" },
    ...(isDone(item) ? { tone: "quiet" as const } : {}), open: to.path(pathTo("p", p.id, "jot", item.id)),
  });
}
const ADD: PageAction = { id: "add", label: "Add a task", look: "yellow", ask: { hint: "What needs doing?" } };
// open tasks and today's list first, then reminders, then notes
const byKind = (items: Jot[]) => ["task", "dont-forget", "remind", "note"].flatMap((kind) => items.filter((item) => item.kind === kind));

function jotted(p: Project, ctx: PageCtx, done: boolean) {
  // (found among the words as the phone is shown them: a search for something covered finds nothing)
  const has = finder(ctx.q), found = (items: Jot[]) => items.filter((item) => has(item.text, ...item.files.map((file) => file.name)));
  const all = found(done ? jot.list({ kind: "archive", project: p.id }).items : byKind(jot.list({ project: p.id }).items.filter(isShown)));
  const { rows, next } = slice(all, ctx.cursor);
  const counts = jot.list({ project: p.id, limit: 1 }).counts;
  return doc(cut(projectTitle(p.name), 80), rows.map((item) => jotRow(p, item)), {
    sub: done ? "Finished tasks" : "Everything jotted for it",
    tabs: [{ label: "Open", path: pathTo("p", p.id, "jot"), on: !done, count: counts.all - counts.clip }, { label: "Done", path: pathTo("p", p.id, "done"), on: done, count: counts.archive }],
    search: { hint: "Find a task or a note" },
    empty: ctx.q ? "Nothing jotted for it matches that." : done ? "No finished tasks yet." : "Nothing is jotted for this project.",
    actions: [ADD], next,
  });
}

function oneJot(p: Project, id: string) {
  const item = jotOf(p, id), done = isDone(item);
  return doc(KIND[item.kind], [
    text(item.text.trim() || "No words on this one."),
    fields(
      { label: item.kind === "remind" ? "Reminds you" : "Today", value: due(item) },
      { label: "Written", value: [say.when(item.createdAt), from(item)].filter(Boolean).join(" ") },
      { label: "Done", value: item.kind === "task" ? say.when(item.doneAt) : "" },
    ),
    item.files.length ? text(`${count(item.files.length, "picture")} attached. See ${item.files.length === 1 ? "it" : "them"} in Jot on your OS.`, "quiet") : null,
    ticks(item) ? buttons(done ? { id: "undo", label: "Not done yet" } : { id: "finish", label: item.kind === "task" ? "Mark it done" : "Done for today" }) : null,
  ], { sub: cut(projectTitle(p.name), 60) });
}

/** A jot by id, only when it is one this project's page may show. */
function jotOf(p: Project, id: string) {
  let item: Jot | null = null;
  try { item = jot.get(id); } catch { /* gone */ }
  return lookup(item && item.project === p.id && isShown(item) ? item : null, "That is no longer in Jot.");
}

// ---- one project ----

type Found = Folders["areas"][string][number];
type IconTarget = { project: string; rel: string; folder: boolean };
// The kit draws the requested page in this same request before it lets a row's action run. Its refs belong to
// that request alone, so the handler can use the path that drawing found without reading a path from the phone.
const iconTargets = new WeakMap<PageCtx["ref"], Map<string, IconTarget>>();
function fileAppearance(p: Project, ctx: PageCtx) {
  const choose = ctx.can("choose"), icons = ctx.can("icons");
  let picks: ReturnType<typeof readIcons> | undefined;
  if (choose || icons) {
    try { picks = readIcons(p.path); }
    catch { /* The existing preview remains available if the picks cannot be read. */ }
  }
  return (rel: string, folder = false) => {
    if (!picks) return {};
    const id = iconRowId(p.path, rel, folder), pick = picks.get(id);
    if (choose) {
      let targets = iconTargets.get(ctx.ref);
      if (!targets) iconTargets.set(ctx.ref, targets = new Map());
      targets.set(id, { project: p.path, rel, folder });
    }
    return { ...(icons && pick ? { icon: pick } : {}), ...(choose ? { id, actions: [iconAction(pick)] } : {}) };
  };
}

/** One file's row. `from`: the folder (inside its shelf) the page is showing, so the row names only where it is
 *  below that. A picture, video or supported document shows its small version on the left. */
async function fileRow(p: Project, shelf: string, found: Found, ctx: PageCtx, appearance: ReturnType<typeof fileAppearance>, from: readonly string[] = []) {
  const ref = await ctx.ref.file(join(p.path, found.rel), "projects", `${projectTitle(p.name)} · ${SHELVES[shelf].label}`);
  if (!ref) return null;
  const inside = found.rel.split("/").slice(1 + from.length, -1).join(" / "), little = ctx.ref.small(ref, true);
  const tag = fileTag(found.name, ref.kind, ctx.can("icons"));
  return row(cut(ref.name, 90), {
    sub: [cut(inside, 50), size(found.size)].filter(Boolean).join(" · "),
    lead: little ? { picture: little } : { tag },
    value: touched(found.mtime), open: to.file(ref), ...appearance(found.rel),
  });
}

/** Where a shelf page is: which sort of file (`kind/<sort>`), in which of its subfolders (`f/<folder>`). */
function placeOf(rest: readonly string[]) {
  let sort: Sort = "all", at = 0;
  if (rest[0] === "kind") {
    if (!isSort(rest[1]) || rest[1] === "all") fail("not-found", GONE);
    sort = rest[1] as Sort;
    at = 2;
  }
  if (at === rest.length) return { sort, folder: null };
  // (one short name, nothing after it: a name a walk could have made, never a name or a path of the phone's own)
  if (rest.length !== at + 2 || rest[at] !== "f" || !/^(?:[0-9a-f]{16}|[0-9a-f]{64})$/.test(rest[at + 1])) fail("not-found", GONE);
  return { sort, folder: rest[at + 1] };
}

const folderHash = (dir: readonly string[]) => createHash("sha256").update(dir.join("/")).digest("hex");
/** Every folder inside a shelf, as the walk found it, by its short name. Two folders whose short names are the same
 *  (as likely as a coin landing on its edge 64 times running) are each named by the whole hash instead. */
function folderNames(inner: readonly (readonly string[])[]) {
  const short = new Map<string, string[] | null>(), whole = new Map<string, string[]>();
  for (const parts of inner) for (let depth = 1; depth < parts.length; depth++) {
    const dir = parts.slice(0, depth), hash = folderHash(dir);
    if (whole.has(hash)) continue;
    whole.set(hash, dir);
    const head = hash.slice(0, 16);
    short.set(head, short.has(head) ? null : dir);
  }
  return {
    nameOf: (dir: readonly string[]) => { const hash = folderHash(dir); return short.get(hash.slice(0, 16)) ? hash.slice(0, 16) : hash; },
    dirOf: (name: string) => (name.length === 16 ? short.get(name) : whole.get(name)) ?? null,
  };
}

const ADD_FILES: PageAction = { id: "add_files", label: "Add files", owner: true, upload: { max: 20 } };
const ADD_TO_PROJECT: PageAction = { ...ADD_FILES, upload: { max: 20, choose: [
  { value: "photos", label: "Add to its photos" }, { value: "notes", label: "Read it into notes" },
] } };
const uploadTargets = new WeakMap<PageCtx["ref"], { path: string; dir: string[] | null }>();
const canUpload = (ctx: PageCtx) => ctx.can("upload") && ctx.on("files") && process.platform === "linux";
const uploadPage = (p: Project, ctx: PageCtx) => canUpload(ctx) && ctx.parts[1] === stableId(p);

async function shelf(p: Project, name: string, rest: readonly string[], ctx: PageCtx) {
  const { label, folder } = lookup(Object.hasOwn(SHELVES, name) ? SHELVES[name] : null, GONE);
  const place = placeOf(rest), sort = place.sort;
  if (!ctx.on("files")) fail("off", "Files are turned off on your OS.");
  // (what the page shows is read from the project's folders: pulling it is refused once Files is switched off)
  ctx.requireOnPull("files");
  const found = await folders(p);
  if (!found) return doc(label, [], { sub: cut(projectTitle(p.name), 50), empty: LOADING, every: 5 });
  // each file with its place inside the shelf (`inner`: its folders, then its name)
  const inShelf = (found.areas[folder] ?? []).map((file) => ({ file, inner: file.rel.split("/").slice(1) }));
  const names = folderNames(inShelf.map(({ inner }) => inner));
  const dir: readonly string[] = place.folder === null ? [] : names.dirOf(place.folder) ?? fail("not-found", "That folder is no longer there. Go back and open it again.");
  const here = inShelf.filter(({ inner }) => inner.length > dir.length && dir.every((part, i) => inner[i] === part));
  const has = finder(ctx.q), matched = here.filter(({ file, inner }) => has(file.name, inner.slice(dir.length, -1).join(" / ")));
  const ofSort = (wanted: Sort) => matched.filter(({ file }) => wanted === "all" || sortOf(file.name) === wanted);
  const browsing = sort === "all" && !ctx.q;

  const shelfPath = (wanted: Sort, inside: readonly string[]) =>
    pathTo("p", routeId(p, ctx), "files", name, ...(wanted === "all" ? [] : ["kind", wanted]), ...(inside.length ? ["f", names.nameOf(inside)] : []));
  // the folders right inside this one, each with every file it holds however deep
  const subfolders = new Map<string, number>();
  if (browsing) for (const { inner } of here) if (inner.length > dir.length + 1) subfolders.set(inner[dir.length], (subfolders.get(inner[dir.length]) ?? 0) + 1);
  const foldersHere = [...subfolders].sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true, sensitivity: "base" }))
    .map(([inside, n]) => ({ inside, n }));
  const listed = browsing ? here.filter(({ inner }) => inner.length === dir.length + 1) : ofSort(sort);
  const choose = ctx.can("choose"), first = !ctx.cursor, appearance = fileAppearance(p, ctx);
  // Picker options add to each row's size. Give folders and files a shared page limit for apps with the picker.
  const { rows, next } = slice<(typeof foldersHere)[number] | (typeof listed)[number]>(
    choose ? [...foldersHere, ...listed] : listed, ctx.cursor, 40);
  const visibleFolders = choose ? rows.filter((entry) => "inside" in entry) : first ? foldersHere : [];
  const shelfDir = here[0]?.file.rel.split("/")[0] ?? "";
  const folderRows = visibleFolders.map(({ inside, n }) => {
    const parts = [...dir, inside];
    return row(cut(inside, 70), {
      value: count(n, "file"), open: to.path(shelfPath("all", parts)), ...appearance([shelfDir, ...parts].join("/"), true),
      ...(ctx.can("icons") ? { lead: { tag: "Folder" } } : {}),
    });
  });

  const refs = await Promise.all(rows.filter((entry) => "file" in entry).map(async ({ file }) => {
    const showGrid = sort === "picture" && !choose && !appearance(file.rel).icon;
    const ref = showGrid ? await ctx.ref.file(join(p.path, file.rel), "projects", `${projectTitle(p.name)} · ${label}`) : null;
    return { file, ref, little: ref ? ctx.ref.small(ref) : null };
  }));
  // on Pictures, the pictures are a grid of small versions (a drawing stays a row)
  const grid = refs.filter(({ ref }) => ref && ref.kind === "picture" && ref.mime !== "image/svg+xml");
  const lines = (await Promise.all(refs.filter((item) => !grid.includes(item)).map(({ file }) => fileRow(p, name, file, ctx, appearance, dir)))).filter((line) => line !== null);
  const sortLabel = SORTS.find(([id]) => id === sort)![1];

  // tabs where a shelf holds more than one sort of file, and always on the two that hold anything
  const counts = SORTS.map(([id, words]) => ({ id, words, n: ofSort(id).length }));
  const tabbed = name === "files" || name === "media" || counts.filter(({ id, n }) => id !== "all" && n > 0).length > 1;
  const blocks: (PageBlock | null)[] = [
    folderRows.length ? section("Folders", foldersHere.length) : null, ...folderRows,
    (choose ? refs.length : first && listed.length) && (foldersHere.length || !browsing) ? section(ctx.q ? "Found" : browsing ? "Files" : sortLabel, listed.length) : null,
    grid.length ? { kind: "pictures", items: grid.map(({ ref, little }) => ({ file: ref!, ...(little ? { thumb: little } : {}) })) } : null,
    ...lines,
    !next && found.cut[folder] ? text(`The phone read the first ${WALK_CAP.toLocaleString("en-US")} files here. The rest are on your OS.`, "quiet") : null,
  ];
  const dirParts = [shelfDir || { docs: "Docs", web: "Web", assets: "Assets", files: "Files", chats: "Chats" }[folder]!, ...dir];
  const addHere = uploadPage(p, ctx) && await projectFolderPath(p, dirParts);
  if (addHere) uploadTargets.set(ctx.ref, { path: p.path, dir: dirParts });
  const scope = here.length;
  return doc(cut(dir.at(-1) ?? label, 60), blocks, {
    sub: [cut(projectTitle(p.name), 50), dir.length ? cut(dir.join(" / "), 80) : "", count(scope, "file")].filter(Boolean).join(" · "),
    ...(tabbed ? { tabs: counts.filter(({ id, n }) => id === "all" || id === sort || n > 0).map(({ id, words, n }) => ({ label: words, path: shelfPath(id, dir), on: id === sort, count: n })) } : {}),
    ...(addHere ? { actions: [ADD_FILES] } : {}),
    search: { hint: dir.length ? "Find a file in this folder" : "Find a file" },
    empty: ctx.q ? "No file matches that." : sort !== "all" ? `No ${sortLabel.toLowerCase()} here.` : dir.length ? "Nothing in this folder yet." : `Nothing in ${label} yet.`,
    next,
  });
}

type Chat = ReturnType<typeof projects.chatsOf>[number];
async function talkRow(p: Project, chat: Chat, ctx: PageCtx) {
  const known = roster().some((agent) => agent.id === chat.profile);
  // this phone can open the talk itself when its talks list holds it; else the copy the OS saved in the project
  const opens = known && (config.appLine.configured || ctx.on("crewSearch"));
  const saved = !opens && chat.file ? await ctx.ref.file(join(p.path, "Chats", chat.file), "projects", `${projectTitle(p.name)} · Saved talks`) : null;
  return row(cut(chat.title || "New talk", 90), {
    sub: [chat.agent, touched(chat.lastTurnAt ?? chat.createdAt)].filter(Boolean).join(" · "), ...(known ? { lead: { face: chat.profile } } : {}),
    open: opens ? to.talk(idOf(chat.profile, chat.session)) : to.file(saved),
  });
}

async function talks(p: Project, ctx: PageCtx) {
  if (!ctx.on("crew")) fail("off", "Talks are turned off on your OS.");
  await projects.chatsReady();
  const all = projects.chatsOf(p.id), { rows, next } = slice(all, ctx.cursor, 40);
  return doc("Talks", await Promise.all(rows.map((chat) => talkRow(p, chat, ctx))), { sub: `${cut(projectTitle(p.name), 50)} · ${count(all.length, "talk")}`, empty: "No talks in this project yet.", next });
}

const more = (label: string, value: string | number, path: string) => row(label, { value: String(value), open: to.path(path) });

async function one(id: string, ctx: PageCtx) {
  const p = find(id), filesOn = ctx.on("files");
  await projects.chatsReady();
  const chats = projects.chatsOf(p.id);
  // (file names, folders, counts and last-change time from the project's folders: refused once Files is switched off)
  if (filesOn) ctx.requireOnPull("files");
  const found = filesOn ? await folders(p) : null;
  const { blocks, actions, next, reading, openTasks } = await guardedAsync(() => projectTop(p, ctx));
  if (uploadPage(p, ctx)) uploadTargets.set(ctx.ref, { path: p.path, dir: null });
  if (ctx.cursor) return doc(cut(projectTitle(p.name), 80), blocks, { next });
  if (!ctx.cursor) {
    const totals = [
      { label: "Open tasks", value: String(openTasks) },
      ...(found ? [{ label: "Files", value: String(found.counts.docs + found.counts.web + found.counts.assets + (found.areas.files?.length ?? 0)) }] : []),
      ...(ctx.on("crew") ? [{ label: "Talks", value: String(chats.length) }] : []),
    ];
    if (totals.length > 1) blocks.push(stats(...totals));
  }
  if (ctx.on("jot")) {
    const counts = jot.list({ project: p.id, limit: 1 }).counts;
    const total = counts.all - counts.clip;
    blocks.push(row("Jotted for this project", { value: String(total), tone: "quiet", open: to.path(pathTo("p", p.id, "jot")) }));
  }
  if (filesOn && !found) blocks.push(section("Files"), text(LOADING, "quiet"));
  if (filesOn && found) {
    // the newest files on every shelf but the saved talks (those are under Talks)
    const recent = ["docs", "web", "media", "files"].flatMap((name) => (found.areas[SHELVES[name].folder] ?? []).slice(0, 6).map((file) => ({ name, file })))
      .sort((a, b) => b.file.mtime.localeCompare(a.file.mtime)).slice(0, 6);
    const appearance = fileAppearance(p, ctx);
    const rows = (await Promise.all(recent.map(({ name, file }) => fileRow(p, name, file, ctx, appearance)))).filter(Boolean);
    const sizes: [string, number][] = [["docs", found.counts.docs], ["web", found.counts.web], ["media", found.counts.assets], ["talks", found.counts.chats], ["files", found.areas.files?.length ?? 0]];
    const shelves = sizes.filter(([, n]) => n > 0 || canUpload(ctx)).map(([name, n]) => more(SHELVES[name].label, n, pathTo("p", routeId(p, ctx), "files", name)));
    if (rows.length || shelves.length) blocks.push(section("Files"), ...rows, ...shelves);
  }
  if (ctx.on("crew") && chats.length) {
    blocks.push(section("Talks", chats.length), ...await Promise.all(chats.slice(0, 4).map((chat) => talkRow(p, chat, ctx))));
    if (chats.length > 4) blocks.push(more("Every talk", chats.length, pathTo("p", p.id, "talks")));
  }
  if (canUpload(ctx) && !uploadPage(p, ctx)) blocks.push(row("Add files", { open: to.path(pathTo("p", stableId(p))) }));
  blocks.push(section("Sharing"), row("Share & Connect", { sub: sharingWords(p), open: to.path(pathTo("p", p.id, "share")) }));
  blocks.push(section("Facts"), fields(
    { label: "For", value: p.kind === "client" ? "A client" : "You" }, { label: "Contact", value: p.contact }, { label: "Right now", value: STATES[p.status].label },
    { label: "Space", value: spaceWord(p, ctx) }, { label: "Started", value: p.created ? say.dayOfInstant(p.created) : "" }, { label: "Last change", value: capital(touched(found?.counts.last ?? null)) },
  ));
  if (p.notes.trim()) blocks.push(section("Project Notes"), text(head(covered(p.notes).trim(), 600)), p.notes.trim().length > 600 ? more("Read all of it", "", pathTo("p", p.id, "notes")) : null);
  return doc(cut(projectTitle(p.name), 80), blocks, {
    ...(reading || (filesOn && !found) ? { every: 5 } : {}), next,
    sub: [STATES[p.status].label, kindWord(p), cut(p.contact, 40)].filter(Boolean).join(" · "),
    actions: [
      ...actions,
      ...(uploadPage(p, ctx) ? [ADD_TO_PROJECT] : []),
      p.status === "active" ? { id: "close", label: "Mark it done", confirm: `Move ${cut(projectTitle(p.name), 60)} to Done? Its files stay where they are.` } : { id: "wake", label: "Make it active" },
    ],
  });
}

// ---- Share & connect (an owned project) ----

const FRESH_MS = SECRET_TTL;
/** OS connect codes and AI invites just made, for the one page that shows them: kept in memory only (never on disk, never
 *  in a log line), handed out once and gone after FRESH_MS either way. Only the answer to the very press that made one can take
 *  it (`madeIn`: that press's own request, by its ctx): a look at the page from a refresh, another request or another
 *  phone at the same moment never gets it. */
const fresh = new Map<string, { code: string; at: number; device: string; project: string; forAi?: string }>();
const madeIn = new WeakMap<PageCtx, string>();
function takeFresh(ctx: PageCtx, project: string) {
  const now = Date.now();
  for (const [key, made] of fresh) if (now - made.at >= FRESH_MS) fresh.delete(key);
  const key = madeIn.get(ctx), made = key ? fresh.get(key) : undefined;
  if (!key || !made || made.device !== ctx.device || made.project !== project) return null;
  fresh.delete(key);
  madeIn.delete(ctx);
  return made;
}
function keepFresh(ctx: PageCtx, project: string, code: string, forAi?: string) {
  if (fresh.size >= 64) fresh.delete(fresh.keys().next().value!);
  const key = randomBytes(16).toString("hex");
  fresh.set(key, { code, at: Date.now(), device: ctx.device, project, ...(forAi && { forAi }) });
  madeIn.set(ctx, key);
}
/** How many connect codes the phone holds right now (for the tests: nothing is kept past its one showing). */
export const freshCodes = () => fresh.size;

const liveKeys = (p: Project) => guarded(() => collab.ownerKeys(p)).filter((key) => !key.revokedAt);
const linkOn = (share: ReturnType<typeof collab.ownerShare>) => !!share?.enabled && !(share.expiresAt && Date.parse(share.expiresAt) <= Date.now());
/** One line for the project page's Share & connect row: the web link, and how many keys are out. */
function sharingWords(p: Project) {
  try {
    const share = collab.ownerShare(p), keys = collab.ownerKeys(p).filter((key) => !key.revokedAt).length;
    return [linkOn(share) ? "Web link on" : "Web link off", keys ? count(keys, "access key") : ""].filter(Boolean).join(" · ");
  } catch { return ""; }
}
const CREATE_CONNECT: PageAction = { id: "create_connect", label: "New OS connect code (Collaborator)", look: "yellow", ask: { hint: "Who is this for? (e.g. Robin)" }, owner: true };
const ENABLE_WEB: PageAction = { id: "enable_web_share", label: "Turn web link on", owner: true };
const disableWeb = (ctx: PageCtx): PageAction => ({ id: "disable_web_share", label: "Turn web link off", look: "red", confirm: `Turn off the web share link? Anyone with the old link will lose access${ctx.on("projectAi") ? ", and so will anyone who opens the project in ChatGPT or Claude" : ""}.` });

const SHARE_ON: PageAction = { id: "share_on", label: "Use this address", owner: true };
/** The phone's "Share on": every web address for sharing, the one this project uses first, a button on each other one
 *  that passed its last check (one that didn't says so, with no button). Only when there are two or more to pick from. */
function shareOnBlocks(origin: string | null): (PageBlock | null)[] {
  const all = shareAddresses.choices();
  if (all.length < 2) return [];
  const chosen = all.find((a) => a.origin === origin);
  return [
    section("Share On", all.length),
    chosen ? row(cut(chosen.label, 80), { id: chosen.host, sub: chosen.host, lead: { dot: "good" }, value: "In use" }) : null,
    ...all.filter((a) => a !== chosen).map((a) => card(cut(a.label, 80), a.usable
      ? { id: a.host, body: a.host, actions: [SHARE_ON] }
      : { id: a.host, body: `${a.host} · ${STATE_WORDS[a.state]}. It can’t be used for new links until it passes a check in Settings on the web.` })),
    text("New links and connect codes for this project use the address in use. Links already sent keep working on every address.", "quiet"),
  ];
}

// Open in ChatGPT or Claude (server/project-ai.ts): the same invites as the Share window's
const AI_LOOK: PageAction = { id: "ai_invite_look", label: "Invite: Can Look", ask: { hint: "Their name (e.g. Robin)" }, owner: true };
const AI_ADD: PageAction = { id: "ai_invite_add", label: "Invite: Can Add", ask: { hint: "Their name (e.g. Robin)" }, owner: true };
const AI_CODE: PageAction = { id: "ai_code", label: "New code", confirm: "Make a new code? One you sent before stops working. Apps they already connected stay connected.", owner: true };
const AI_REMOVE: PageAction = { id: "ai_remove", label: "Remove", look: "red", confirm: "Remove them? Their AI loses this project right away.", owner: true };
const aiPersonWords = (person: AiPerson) => [AI_ROLE_WORDS[person.role],
  ...person.apps.map((a) => `${a.app}, ${a.lastUsedAt ? `used ${touched(a.lastUsedAt)}` : `connected ${touched(a.at)}`}`),
  person.codeUntil ? `invite good until ${say.when(person.codeUntil)}` : person.apps.length ? "" : "invite ended"].filter(Boolean).join(" · ");
function aiBlocks(p: Project, ctx: PageCtx): (PageBlock | null)[] {
  if (!ctx.on("projectAi")) return [];
  const now = guarded(() => projectAi.overview(p));
  return [
    section("Open in ChatGPT or Claude", now.people.length),
    text(now.why ?? "Someone you invite opens this one project in their own Claude or ChatGPT, with nothing to install. They see nothing else on your OS.", "quiet"),
    now.warning ? text(now.warning) : null,
    ...now.people.map((person) => card(cut(person.name, 80), { id: person.id, body: aiPersonWords(person), actions: [...(now.address ? [AI_CODE] : []), AI_REMOVE] })),
    ...(now.address ? [buttons(AI_LOOK, AI_ADD), text(now.parts.length ? `Their AI reads what the web link shows: ${listWords(now.parts.map((part) => (part === "showWaiting" ? "what’s waiting on them" : AI_PART_WORDS[part])))}. Never quotes or invoices.`
      : "Their AI reads only the project brief: nothing else is ticked in the Share window on the web.", "quiet")] : []),
  ];
}
function aiMade(ctx: PageCtx, p: Project, made: AiInvite) {
  keepFresh(ctx, p.id, made.message, made.person.name);
  return { say: `${cut(made.person.name, 40)}’s invite is ready. Copy it now: it's shown once.`, secret: true as const };
}
const aiInvite = (role: AiPerson["role"]) => (ctx: PageCtx, act: PageAct) => {
  if (!ctx.on("projectAi")) fail("off", "Open in ChatGPT or Claude is turned off on your OS.");
  const p = projectOf(ctx), name = words(act.text, 60, "Type their name.");
  return aiMade(ctx, p, guarded(() => projectAi.invite(p, { name, role }, config.instance.owner)));
};
const aiPersonOf = (ctx: PageCtx, act: PageAct) => {
  if (!ctx.on("projectAi")) fail("off", "Open in ChatGPT or Claude is turned off on your OS.");
  return { p: projectOf(ctx), id: String(act.row ?? "") };
};

function sharePage(p: Project, ctx: PageCtx) {
  const { origin, configured, blocked } = collab.publicOrigin(p);
  const keys = liveKeys(p), share = guarded(() => collab.ownerShare(p)), made = takeFresh(ctx, p.id);
  const blocks: (PageBlock | null)[] = [];
  if (made?.forAi) blocks.push(
    card(`Message for ${cut(made.forAi, 60)} (shown once)`, { id: "new-ai-invite", body: made.code }),
    text("Copy it now and send it to them. It has the address, their code and each step. The code works once.", "quiet"),
  );
  else if (made) blocks.push(
    card("OS connect code (shown once)", { id: "new-connect-code", ...(origin ? { label: origin } : {}), body: made.code }),
    text("Copy it now and send it to them: it isn't kept anywhere, so it can't be shown again. They paste it into Projects → Connected → Connect a project on their OS.", "quiet"),
  );
  blocks.push(...shareOnBlocks(configured ? origin : null));
  blocks.push(section("Connect Another OS", keys.length));
  blocks.push(text(blocked ?? (configured ? `Connect codes point at ${origin}.`
    : origin ? `This OS has no web address for sharing yet, so connect codes and the web link use its own address (${origin}). To share outside your network, add one on the web in Settings → Web addresses for sharing.`
      : "This OS has no web address another OS could reach, so no connect code can be made here. Add one on the web in Settings → Web addresses for sharing."), "quiet"));
  if (origin) blocks.push(text("A connect code gives a Collaborator key: they see the project's shared work and can add tasks, links, decisions, comments and build checks. Revoke it on the web in the project's Share window.", "quiet"));
  for (const key of keys) blocks.push(row(cut(key.label, 80), {
    id: key.id, sub: [ROLE_LABELS[key.role], `${key.tokenPrefix}…`, key.lastUsedAt ? `used ${touched(key.lastUsedAt)}` : "never used"].join(" · "),
    lead: { tag: key.role === "collaborator" ? "Edit" : "View" },
  }));
  blocks.push(section("Web Share Link"));
  if (linkOn(share) && blocked) {
    // no usable address: the link isn't shown on one that failed its check; it can still be turned off
    blocks.push(card("Web share link", { id: "web-share-link", body: blocked, actions: [disableWeb(ctx)] }));
  } else if (linkOn(share)) {
    blocks.push(card("Web share link", { id: "web-share-link", body: (origin ?? "") + sharePath(share!.token), actions: [disableWeb(ctx)] }));
    if (share!.expiresAt) blocks.push(text(`It ends ${say.when(share!.expiresAt)}.`, "quiet"));
  } else if (origin) {
    // (turned on again it is a new link, with the settings it had: what it shows, the folders, any PIN and collaborator
    // sign-in, and an end date still ahead; a passed one is taken off: server/project-collab.ts ownerSetShare)
    blocks.push(text(share?.enabled ? "The web link has ended. Turn it on again for a new one." : "The web link is off. Turned on, it shows this project's shared work, read-only, to anyone with the link.", "quiet"));
    if (share) blocks.push(text("Turned on again it's a new link (the old one stays dead), with the same settings as before: what it shows, the shared folders, any PIN and collaborator sign-in. An end date that has passed is taken off.", "quiet"));
    blocks.push(buttons(ENABLE_WEB));
  } else {
    blocks.push(text(blocked ?? "The web link is off. It can be turned on once this OS has an https address. Add one on the web in Settings → Web addresses for sharing.", "quiet"));
  }
  blocks.push(...aiBlocks(p, ctx));
  return doc("Share & Connect", blocks, { sub: cut(projectTitle(p.name), 60), actions: origin ? [CREATE_CONNECT] : [] });
}

// ---- connected projects (another person's OS shares one with this one) ----

const CONNECT_OS: PageAction = { id: "connect_os", label: "Connect a project", look: "yellow", ask: { hint: "Paste OS connect code (bwos-project:v1:…)" } };
const DISCONNECT_OS: PageAction = { id: "disconnect_os", label: "Disconnect", look: "red", confirm: "Disconnect this project from your OS?" };
const connectionOf = (id: string) => lookup(guarded(() => connected.connectionOf(id)), "That connected project is no longer on your OS.");
const connSub = (c: Connection) => [c.ownerLabel, c.host, STATE_LABELS[c.state]].filter(Boolean).join(" · ");

async function connectedList(ctx: PageCtx) {
  const all = guarded(() => connected.listConnections()), has = finder(ctx.q);
  const shown = all.filter((c) => has(c.label, c.ownerLabel, c.host, c.projectName)).sort((a, b) => a.label.localeCompare(b.label));
  const { rows, next } = slice(shown, ctx.cursor);
  const snapshot = await discovered.now(1500, 0);
  return doc("Projects", rows.map((c) => row(cut(c.label, 80), {
    id: c.id, sub: connSub(c), lead: { dot: c.state === "ok" ? "good" : "quiet" }, open: to.path(pathTo("c", c.id)),
  })), {
    sub: count(all.length, "connected project"),
    tabs: listTabs(snapshot?.projects ?? [], "connected"),
    search: { hint: "Find a connected project" },
    empty: ctx.q ? "No connected project matches that." : "No connected projects yet. Paste the OS connect code someone sent you to connect one.",
    actions: [CONNECT_OS], next,
  });
}

/** A shared file on the other OS, as a row the phone opens: the file is read from there a part at a time, through this
 *  OS, when it is tapped. */
function remoteRow(c: Connection, file: SharedFile, ctx: PageCtx, inFolder = false) {
  const id = createHash("sha256").update([c.id, file.path, file.size, file.mtime].join("\0")).digest("hex").slice(0, 32);
  const ref = ctx.ref.remote(id, file.name, file.name, file.size, (from, size, signal) => connected.readSharedPart(c.id, file.path, from, size, signal), `${cut(c.label, 60)} · Shared files`,
    { group: remoteGroup(c.id), alive: () => { const cur = connected.connectionOf(c.id); return cur !== null && cur.state !== "revoked"; } });
  return row(cut(file.name, 90), {
    sub: [inFolder ? "" : cut(folderLabel(file.folder), 50), size(file.size)].filter(Boolean).join(" · "),
    lead: { tag: fileTag(file.name, kindOfName(file.name), ctx.can("icons")) }, value: file.mtime ? touched(file.mtime) : undefined, open: to.file(ref),
  });
}

/** A connection's remote transfers, as one group: a disconnect ends them all at once, wherever it was pressed. */
const remoteGroup = (id: string) => "conn:" + id;
connected.onDisconnect((id) => dropRemote(remoteGroup(id)));

async function remoteOf(id: string): Promise<{ c: Connection; remote: RemoteProject | null; message: string | null }> {
  const found = await guardedAsync(() => connected.connectedOverview(id));
  return { c: found.connection, remote: found.remote, message: found.message };
}

/** A shared task from here: poke its owner (words on their screen, nothing runs), or give it to an agent on this OS. */
type SharedTask = RemoteProject["tasks"][number];
const pokeId = (task: SharedTask) => stamped("task_poke", task.id, task.updatedAt, task.poked?.at ?? "");
function remoteActions(task: SharedTask, remote: RemoteProject, c: Connection, ctx: PageCtx, whole = fitsRow(task)) {
  const mine = !task.assignee || task.assignee === remote.access.label;
  const actions: PageAction[] = [
    ...(ctx.on("crew") && mine && (whole || task.given?.state === "queued") ? giveActions(task, projectGive.agents(), null, ctx) : []),
    ...(remote.access.role === "collaborator" && remote.pokesSupported && !(task.assignee && mine) && !(task.poked && !task.poked.seen)
      ? [{ id: pokeId(task), label: `Poke ${cut(remote.access.owner || c.ownerLabel || "the owner", 30)}` }] : []),
  ];
  return actions.length ? actions : undefined;
}
/** What's said of a shared task beside its words. */
const remoteSays = (task: Omit<SharedTask, "title" | "note">) => [task.given ? giveWords(task.given) : "", task.poked ? (task.poked.seen ? "Your poke was seen" : "Poked") : "",
  task.priority === "high" ? "High" : "", task.status === "claimed" ? "Claimed" : "", task.assignee ? `for ${cut(task.assignee, 40)}` : ""].filter(Boolean).join(" · ");
/** Every word of one shared task, with its buttons: a list's row is too short for a long one. */
async function connectedTask(id: string, taskId: string, ctx: PageCtx) {
  connectionOf(id);
  const { c, remote, message } = await remoteOf(id);
  if (!remote) return doc(cut(c.label, 80), [text(message ?? "That project can't be reached right now.", "quiet")]);
  const task = lookup(remote.tasks.find((t) => t.id === taskId), "That task isn't on the shared project any more.");
  return doc("Project Task", wholeTask(task, remoteActions(task, remote, c, ctx, true) ?? [], { label: "Right now", value: remoteSays({ ...task, given: undefined }) }),
    { sub: ["Connected", cut(remote.project.name || c.label, 60)].join(" · ") });
}

async function connectedOne(id: string, ctx: PageCtx) {
  connectionOf(id);
  const filesOn = ctx.on("files");
  // (shared file names and their rows: refused once Files is switched off)
  if (filesOn) ctx.requireOnPull("files");
  const { c, remote, message } = await remoteOf(id);
  const sub = ["Connected", c.host, ROLE_LABELS[c.role]].join(" · ");
  const facts = fields(
    { label: "Owner", value: c.ownerLabel }, { label: "Their OS", value: c.host }, { label: "Access", value: ROLE_LABELS[c.role] },
    { label: "Right now", value: STATE_LABELS[c.state] }, { label: "Connected", value: say.dayOfInstant(c.connectedAt) },
  );
  if (!remote) return doc(cut(c.label, 80), [text(message ?? "That project can't be reached right now.", "quiet"), section("Connection"), facts], { sub, actions: [DISCONNECT_OS] });
  const open = remote.tasks.filter((task) => task.status !== "done");
  const files = [...remote.sharedFiles].sort((a, b) => b.mtime.localeCompare(a.mtime));
  const blocks: (PageBlock | null)[] = [
    stats({ label: "Open tasks", value: String(open.length), ...(open.length ? {} : { tone: "good" as const }) }, ...(filesOn ? [{ label: "Shared files", value: String(files.length) }] : [])),
  ];
  if (remote.project.brief) blocks.push(section("Brief"), text(head(covered(remote.project.brief).trim(), 600)));
  if (remote.note?.text) blocks.push(section("Where we left off"), text(head(covered(remote.note.text).trim(), 600)));
  if (open.length) blocks.push(section("Open Tasks", open.length), ...open.slice(0, 8).map((task) => row(cut(task.title, 110), {
    id: task.id, open: fitsRow(task) ? giveOpen(task.given) : to.path(pathTo("c", c.id, "tasks", task.id)), actions: remoteActions(task, remote, c, ctx),
    sub: [remoteSays(task), cut(task.note, 120)].filter(Boolean).join(" · "),
    lead: { dot: task.priority === "high" ? "alert" : "quiet" },
  })));
  if (filesOn) {
    blocks.push(section("Shared Files", files.length), ...files.slice(0, 6).map((file) => remoteRow(c, file, ctx)));
    if (files.length) blocks.push(more("Every shared file", files.length, pathTo("c", c.id, "files")));
    else blocks.push(text("Nothing is shared in this project yet.", "quiet"));
  }
  blocks.push(section("Connection"), facts);
  return doc(cut(remote.project.name || c.label, 80), blocks, { sub, actions: [DISCONNECT_OS] });
}

async function connectedFiles(id: string, rest: readonly string[], ctx: PageCtx) {
  let sort: Sort = "all";
  if (rest.length) {
    if (rest.length !== 2 || rest[0] !== "kind" || !isSort(rest[1]) || rest[1] === "all") fail("not-found", GONE);
    sort = rest[1] as Sort;
  }
  connectionOf(id);
  if (!ctx.on("files")) fail("off", "Files are turned off on your OS.");
  ctx.requireOnPull("files");
  const { c, remote, message } = await remoteOf(id);
  if (!remote) return doc("Shared Files", [text(message ?? "That project can't be reached right now.", "quiet")], { sub: cut(c.label, 60) });
  const has = finder(ctx.q), matched = remote.sharedFiles.filter((file) => has(file.name, folderLabel(file.folder)));
  const ofSort = (wanted: Sort) => matched.filter((file) => wanted === "all" || sortOf(file.name) === wanted);
  const listed = ofSort(sort).sort((a, b) => a.folder.localeCompare(b.folder, "en", { numeric: true }) || a.name.localeCompare(b.name, "en", { numeric: true }));
  const { blocks, next } = grouped(listed, ctx.cursor, (file) => ({ key: file.folder, label: folderLabel(file.folder) }), (file) => remoteRow(c, file, ctx, true), 40);
  const counts = SORTS.map(([kind, words]) => ({ kind, words, n: ofSort(kind).length }));
  const base = pathTo("c", c.id, "files");
  return doc("Shared Files", blocks, {
    sub: [cut(remote.project.name || c.label, 50), count(remote.sharedFiles.length, "file")].join(" · "),
    tabs: counts.filter(({ kind, n }) => kind === "all" || kind === sort || n > 0)
      .map(({ kind, words, n }) => ({ label: words, path: kind === "all" ? base : `${base}/kind/${kind}`, on: kind === sort, count: n })),
    search: { hint: "Find a shared file" },
    empty: ctx.q ? "No shared file matches that." : sort !== "all" ? `No ${SORTS.find(([kind]) => kind === sort)![1].toLowerCase()} shared.` : "Nothing is shared in this project yet.",
    next,
  });
}

// ---- buttons ----

/** The project a button was pressed in: the one this page is about, never one the button names. */
const projectOf = (ctx: PageCtx) => find(ctx.parts[0] === "p" ? ctx.parts[1] ?? "" : "");
// (the kit has already checked that the page the press names shows this button, on this row, as it stands now)
function setDone(ctx: PageCtx, act: PageAct, done: boolean) {
  if (!ctx.on("jot")) fail("off", "Jot is turned off on your OS.");
  const p = projectOf(ctx), item = jotOf(p, act.row ?? (ctx.parts[2] === "jot" ? ctx.parts[3] ?? "" : ""));
  if (!ticks(item)) fail("failed", "This one can't be ticked off.");
  if (isDone(item) !== done) jot.update(item.id, { done });
  return { say: !done ? "Back on the list." : item.kind === "task" ? "Marked done." : "Done for today." };
}
function setState(ctx: PageCtx, status: State) {
  const p = projectOf(ctx);
  if (p.status !== status) { projects.update(p.id, { status }); discovered.stale(); }
  return { say: status === "done" ? "Moved to Done." : "Active again." };
}

/** The file a link names, as one row that opens it: through the same fence as every file here (nothing outside the
 *  project, no hidden file, no link out). The project only by its lasting name: a short id can be another folder's. */
async function linkedFile(p: Project, ctx: PageCtx) {
  if (!ctx.on("files")) fail("off", "Files are turned off on your OS.");
  const rel = ctx.parts[1] === stableId(p) ? projectFilePath(ctx.q) : null;
  const ref = rel && await ctx.ref.file(join(p.path, ...rel.split("/")), "projects", projectTitle(p.name));
  if (!ref) return fail("not-found", "That file isn't in the project any more.");
  return doc(cut(ref.name, 80), [row(cut(ref.name, 90), { lead: { tag: fileTag(ref.fileName ?? ref.name, ref.kind, ctx.can("icons")) }, open: to.file(ref) })], { sub: cut(projectTitle(p.name), 60) });
}

const own = doorActions(projectOf, guarded);
export default definePage({
  area: "projects",
  // (the list of projects as last read: finding them is a look at every project folder on the share)
  async fact() {
    const snapshot = await discovered.now(400, 0);
    return snapshot && { fact: count(snapshot.projects.filter((p) => p.status === "active").length, "active project") };
  },
  opened(ctx, page) {
    const offer = page.actions?.some((action) => action.id === "add_files" && action.upload) && uploadTargets.get(ctx.ref);
    if (offer) rememberProjectUpload(ctx.device, projectUploadOffer(offer.path, offer.dir));
  },
  actions: {
    ...own,
    async add_files(ctx, act) {
      const p = projectOf(ctx), here = uploadTargets.get(ctx.ref);
      let folder: ProjectFolder;
      if (ctx.parts.length === 2 && act.text === "photos") folder = { mode: "photos", dir: ["Assets", "Images"] };
      else if (ctx.parts.length === 2 && act.text === "notes") folder = { mode: "notes", dir: ["Docs"] };
      else if (here?.path === p.path && here.dir && ctx.parts[2] === "files") folder = { mode: "folder", dir: here.dir };
      else fail("failed", "Open the project folder again before adding files.");
      const gate = () => {
        ctx.signal.throwIfAborted();
        if (!ctx.on("projects") || !uploadPage(p, ctx)) fail("off", "Open this project again to add files.");
      };
      gate();
      const ids = act.files ?? [];
      try {
        await fileProjectUploads(p, ctx.device, ids, folder, config.instance.owner, gate, (id, rel, version) => {
          opened.get(p.path)?.stale();
          if (folder.mode === "notes") beginProjectReading(p, id, rel, version);
        });
      } catch (error) {
        if (error instanceof LineFailure) throw error;
        fail("failed", "The files couldn't all be added. Try the same upload again.");
      }
      return { say: folder.mode === "notes" ? "Reading it now." : `Added ${count(ids.length, "file")}.` };
    },
    tick: (ctx, act) => setDone(ctx, act, act.on === true),
    finish: (ctx, act) => setDone(ctx, act, true),
    undo: (ctx, act) => setDone(ctx, act, false),
    add(ctx, act) {
      if (!ctx.on("jot")) fail("off", "Jot is turned off on your OS.");
      const p = projectOf(ctx);
      if (typeof act.text !== "string" || !act.text.trim()) fail("failed", "Say what needs doing.");
      const text = words(act.text, 2000, "Say what needs doing, in fewer words.");
      // the same words for the same project from the same phone within two minutes are one task: a press sent
      // twice because its answer was lost on the way adds it once
      addedOnce(`page\0${ctx.device}\0${p.id}\0${text}`, 2 * 60_000, () => jot.create({ kind: "task", text, project: p.id, source: "typed" }, config.instance.owner));
      return { say: "Added to To do." };
    },
    close: (ctx) => setState(ctx, "done"),
    wake: (ctx) => setState(ctx, "active"),
    async icon(ctx, act) {
      const p = projectOf(ctx), id = act.row ?? "", target = iconTargets.get(ctx.ref)?.get(id);
      const value = act.text;
      if (value !== "" && !isFileIcon(value)) fail("failed", "Pick one of the icons or choose Preview.");
      if (!target || target.project !== p.path) fail("not-found", "That item is no longer there. Open the folder again.");
      const [fence, root] = await Promise.all([fenceOf(p.path, "projects"), realpath(p.root).catch(() => null)]);
      const entry = fence && root && fence.real === join(root, p.folder) && await fence.find(join(p.path, target.rel));
      if (!entry || entry.dir !== target.folder) fail("not-found", "That item is no longer there. Open the folder again.");
      ctx.signal.throwIfAborted();
      if (!ctx.on("projects")) fail("off", "Projects are turned off on your OS.");
      if (!ctx.on("files")) fail("off", "Files are turned off on your OS.");
      try { saveIcon(p.path, id, value); }
      catch (error) {
        if (error instanceof LineFailure) throw error;
        fail("failed", "The icon could not be saved. Try again.");
      }
      return { say: value ? "Icon saved." : "Preview restored." };
    },
    // (each runs only from the page that shows it: the kit draws the page again and the button must be on it. The phone
    // line is the owner's own device, so these are the owner's buttons, as in the Share window and Connect Project)
    create_connect(ctx, act) {
      const p = projectOf(ctx);
      const label = words(act.text, 100, "Say who the code is for, in a few words.");
      const { origin, blocked } = collab.publicOrigin(p);
      if (!origin) fail("failed", blocked ?? "This OS has no address another OS could reach. Add one on the web in Settings → Web addresses for sharing.");
      const made = guarded(() => collab.ownerMakeKey(p, label, "collaborator"));
      const code = makeConnectCode({ url: origin, key: made.key, projectName: projectTitle(p.name), ownerLabel: config.instance.owner });
      keepFresh(ctx, p.id, code);
      return { say: `Connect code made for ${cut(label, 40)} (Collaborator). Copy it now: it's shown once.`, secret: true };
    },
    ai_invite_look: aiInvite("viewer"),
    ai_invite_add: aiInvite("collaborator"),
    ai_code(ctx, act) {
      const { p, id } = aiPersonOf(ctx, act);
      return aiMade(ctx, p, guarded(() => projectAi.newCode(p, id, config.instance.owner)));
    },
    ai_remove(ctx, act) {
      const { p, id } = aiPersonOf(ctx, act);
      guarded(() => projectAi.remove(p, id, config.instance.owner));
      return { say: "Removed. Their AI can’t open this project any more." };
    },
    enable_web_share(ctx) {
      const p = projectOf(ctx);
      const { origin, blocked } = collab.publicOrigin(p);
      if (!origin) fail("failed", blocked ?? "This OS has no https address a web link could use. Add one on the web in Settings → Web addresses for sharing.");
      guarded(() => collab.ownerSetShare(p, true, config.instance.owner));
      return { say: "Web link on." };
    },
    share_on(ctx, act) {
      const p = projectOf(ctx);
      const chosen = shareAddresses.choices().find((a) => a.host === act.row);
      if (!chosen) fail("failed", "That address isn't on your OS any more.");
      if (!chosen.usable) fail("failed", "That address didn’t pass its last check, so new links can’t use it. Check it again on the web in Settings → Web addresses for sharing.");
      guarded(() => collab.setShareOn(p, chosen.origin, config.instance.owner));
      return { say: `New links and codes use ${cut(chosen.label, 40)}.` };
    },
    disable_web_share(ctx) {
      const p = projectOf(ctx);
      guarded(() => collab.ownerSetShare(p, false, config.instance.owner));
      return { say: "Web link off. The old link no longer works." };
    },
    async connect_os(_ctx, act) {
      const code = typeof act.text === "string" ? act.text.replace(/\s+/g, "") : "";
      if (!code) fail("failed", "Paste the OS connect code someone sent you.");
      if (code.length > 4000) fail("failed", "That doesn't look like an OS connect code. Copy it again from the owner's message.");
      // a project key never crosses the internet in the clear: plain http only to this machine, the home network or a tailnet
      const parsed = parseConnectCode(code);
      if (parsed && !(await connected.plainHttpAllowed(parsed.url)))
        fail("failed", "That connect code points at a plain http address on the internet, so the key would travel unprotected. Ask the owner for a code with an https address.");
      const made = await guardedAsync(() => connected.addConnection({ code }));
      return { say: `Connected ${cut(made.connection.label, 60)}.` };
    },
    async task_poke(ctx, act) {
      const c = connectionOf(ctx.parts[1] ?? ""), { task, expect } = await guardedAsync(() => connected.remoteTask(c.id, taskOf(ctx, act)));
      if (pokeId(task) !== act.id) fail("failed", "That task just changed. Pull down to see it as it is now.");
      await guardedAsync(() => connected.pokeRemote(c.id, task.id, {}, expect));
      return { say: `${cut(c.ownerLabel || "The owner", 40)} will see that you want to do this.` };
    },
    // (the same two buttons a project of your own has, for a project shared from another OS)
    async task_give(ctx, act) {
      if (ctx.parts[0] !== "c") return own.task_give(ctx, act);
      if (!ctx.on("crew")) fail("off", "Crew is turned off on your OS.");
      const given = await guardedAsync(() => projectGive.giveConnected(connectionOf(ctx.parts[1] ?? "").id, taskOf(ctx, act), givePress(act), config.instance.owner));
      return { say: given.state === "queued" ? `Up next for ${given.agent}.` : `Given to ${given.agent}.` };
    },
    async task_take_back(ctx, act) {
      if (ctx.parts[0] !== "c") return own.task_take_back(ctx, act);
      await guardedAsync(() => projectGive.takeBack({ connection: connectionOf(ctx.parts[1] ?? "").id }, taskOf(ctx, act), takeBackOf(act)));
      return { say: "Taken back." };
    },
    disconnect_os(ctx) {
      const id = ctx.parts[0] === "c" ? ctx.parts[1] ?? "" : "";
      connectionOf(id);
      guarded(() => connected.removeConnection(id));
      return { say: "Disconnected.", back: true };
    },
  },
  page(ctx) {
    const [kind, id, part, last, ...rest] = ctx.parts;
    if (!kind || ((kind === "paused" || kind === "done") && !id)) return list((kind || "active") as State, ctx);
    if (kind === "connected" && !id) return connectedList(ctx);
    if (kind === "c" && id) {
      if (!part) return connectedOne(id, ctx);
      if (part === "files") return connectedFiles(id, ctx.parts.slice(3), ctx);
      if (part === "tasks" && last && !rest.length) return connectedTask(id, last, ctx);
      return fail("not-found", GONE);
    }
    if (kind !== "p" || !id) return fail("not-found", GONE);
    const p = find(id);
    if (part === "files" && last) return shelf(p, last, rest, ctx);
    if (rest.length) return fail("not-found", GONE);
    if (!part) return one(id, ctx);
    if ((part === "jot" || part === "done") && !ctx.on("jot")) return fail("off", "Jot is turned off on your OS.");
    if (part === "jot" && last) return oneJot(p, last);
    if ((part === "jot" || part === "done") && !last) return jotted(p, ctx, part === "done");
    if (part === "talks" && !last) return talks(p, ctx);
    if (part === "file" && !last) return linkedFile(p, ctx);
    if (part === "share" && !last) return sharePage(p, ctx);
    if (part === "notes" && !last && p.notes.trim()) return doc("Notes", [text(p.notes.trim())], { sub: cut(projectTitle(p.name), 60) });
    return guardedAsync(async () => (await doorPage(p, ctx)) ?? fail("not-found", GONE));
  },
});
