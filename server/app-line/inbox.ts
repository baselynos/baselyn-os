// The owner's Inbox: the drop folder for agents. A phone sees what is in it, adds files it
// sent up (`upload.begin` `for: "inbox"`, then `inbox.add`), and moves one to Done or back. Agents read the folder
// straight from disk and move a file to `Done/<date>/` themselves once its job is done.
//
// The folder is `appLine.inbox` in the config, and it must be one of the Files workspaces (or inside one): every file a
// phone is offered from it goes through the same fence and references as the Files area (fence.ts, files.ts
// `catalogReference`), behind Files' own switch, and every folder on the way to it, and to Done and its days, is looked
// at from the workspace down so none is a link. Nothing here deletes a file of the owner's (only its own half-copied
// ones): Done is emptied by the owner's own machine after 14 days. Nothing is ever replaced, even by a file another hand
// saves a moment before: a file gets its name as a second name (a hard link) made in one step that fails when the name
// is there (`take`), and a name already there gets " (2)", " (3)"…
import { randomBytes } from "node:crypto";
import { constants, type Dirent } from "node:fs";
import { copyFile, link, lstat, mkdir, open, readdir, rename, rm, statfs, unlink, writeFile } from "node:fs/promises";
import { extname, join, relative, resolve, sep } from "node:path";
import { config } from "../config.ts";
import * as features from "../features.ts";
import { blocked } from "../blocked.ts";
import { listedName } from "../files.ts";
import { sameFile } from "../file-mark.ts";
import { fenceOf, rootOf, type Fence } from "./fence.ts";
import type { makeFiles } from "./files.ts";
import type { LineUploads } from "./uploads.ts";
import { fail, LineFailure, lookup, readJson, requireOn, writePrivate } from "./shared.ts";
import type { Area, Filed, InboxItem, Methods } from "./protocol/messages.ts";

/** How many files one `inbox.add` takes and the longest note; how many files one `inbox.list` answers, how much of
 *  each note it shows, and how many bytes it may come to in all (the line takes 500,000 at most, index.ts). */
export const INBOX = { files: 20, note: 2000, open: 200, done: 50, listNote: 500, listBytes: 400_000 } as const;
const DONE = "Done", NOTE = ".note.txt", README = "readme.md";
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** A file this puts in the Inbox, while it is still being copied; one left behind (the OS stopped halfway) goes after
 *  six hours, when no copy can still be writing it. */
const PARTIAL = /^\.inbox-[0-9a-f]{16}\.partial$/, PARTIAL_LIFE = 6 * 3_600_000;
const unreachable = "Your Inbox folder can't be reached right now. Check that the NAS is on, then pull down to try again.";
const notSetUp = "The Inbox isn't set up on your OS.";
const goneOpen = "That file isn't in the Inbox any more. Pull down to see it as it is now.";
const goneDone = "That file isn't in Done any more. Pull down to see it as it is now.";
/** Said when the OS can't tell whether a file already went in (the phone says the same, app/src/ui/inboxtext.ts): the
 *  owner looks, and sends again only what isn't there. Never answered with "send them all again". */
export const INBOX_UNCONFIRMED = "Couldn't confirm every file went in. Check Inbox and Done before sending any again.";

type Files = ReturnType<typeof makeFiles>;
type Place = { folder: string; root: string; inside: string[]; where: string; fence: Fence; real: string };
type Upload = { abs: string; name: string; size: number };
const codeOf = (error: unknown) => (error as NodeJS.ErrnoException | null)?.code;

/** The config's Inbox folder and the Files workspace it is in, or null when there is none (or it is in none). */
function configured() {
  const folder = config.appLine.inbox;
  if (!folder) return null;
  const root = rootOf(join(folder, "x"), "files");
  if (!root) return null;
  const space = config.workspaces.find((item) => resolve(item.path) === root);
  const inside = relative(root, resolve(folder)).split(sep).filter(Boolean);
  return { folder, root, inside, where: [space?.name ?? "Inbox", ...(inside.length ? [inside.join("/")] : [])].join(" → ") };
}

/** A phone may see the Inbox: Files is on and the config names a folder in a Files workspace. Whether the folder can be
 *  reached right now is asked at each request (a NAS that is off makes the Inbox say so, not vanish). */
export const inboxOn = () => features.on("files") && configured() !== null;

/** The Inbox's row in `os.areas`, for an app that can show it (it said "inbox" at boot). */
// Its row says what it is for, not a count: a count would read the folder (often on a NAS) on every areas list.
export const inboxArea = (): Area => ({ id: "inbox", name: "Inbox", note: "", alert: false, locked: false, open: "screen", screen: "inbox", group: "Work", fact: "Files for agents" });

/** The local calendar day on this machine, as Done's folders are named. */
function today(now = new Date()) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

const exists = (at: string) => lstat(at).then(() => true, () => false);
const isPlainFile = (at: string) => lstat(at).then((info) => info.isFile(), () => false);

/** A name a file may have in the Inbox: shown by the OS's own Files, not a key or sign-in file, not Done. */
function fileName(value: unknown) {
  if (typeof value !== "string" || !value || value.length > 255 || /[/\\\0]/.test(value) || value === "." || value === ".."
    || value.startsWith(".") || !listedName(value) || value.toLowerCase() === README || value === DONE) return null;
  return value;
}

/** The most a name sent up may take, in bytes: room left for a number (" (999)") and its note's ending, inside the 255
 *  a folder (the NAS's too) allows for one name. */
const NAME_BYTES = 255 - Buffer.byteLength(` (999)${NOTE}`);

/** The name a file sent up gets in the Inbox: its own, less any leading dots, shortened (its ending kept) when it would
 *  leave no room for a number or a note; one named like a note ("brief.pdf.note.txt") is renamed ("brief.pdf note.txt"),
 *  so it is never taken for the note of a file beside it. */
function sentName(sent: string) {
  let name = sent.replace(/^\.+/, "").trim();
  if (name.toLowerCase().endsWith(NOTE)) name = `${name.slice(0, -NOTE.length)} note.txt`;
  if (Buffer.byteLength(name) > NAME_BYTES) {
    let ext = extname(name);
    const stem = Array.from(name.slice(0, name.length - ext.length));
    if (Buffer.byteLength(ext) > 32) ext = "";
    while (stem.length && Buffer.byteLength(stem.join("") + ext) > NAME_BYTES) stem.pop();
    name = stem.join("").trimEnd() + ext;
  }
  return fileName(name) ?? fileName("File" + extname(sent));
}

/** The name of a file filmed for something with a title of its own ("Clip 1: Your Face" → "Clip 1 - Your Face.mov"): a
 *  slash or a colon in a title is no part of a file's name. */
export const namedFor = (title: string, sent: string) =>
  sentName(title.replace(/\s*[:/\\]+\s*/g, " - ").replace(/[\p{Cc}\p{Cf}<>"|?*]/gu, "").trim() + extname(sent).toLowerCase());

/** The names a file called `name` may take in `dir`, in turn: the name itself, then "name (2).ext", "name (3).ext"…,
 *  passing over one whose note's name is taken, or that would be the note of a file already there. */
async function* candidates(dir: string, name: string) {
  const ext = extname(name), stem = name.slice(0, name.length - ext.length);
  for (let n = 1; n < 1000; n++) {
    const candidate = n === 1 ? name : `${stem} (${n})${ext}`;
    if (await exists(join(dir, candidate + NOTE))) continue;
    if (candidate.endsWith(NOTE) && await exists(join(dir, candidate.slice(0, -NOTE.length)))) continue;
    yield candidate;
  }
}

/** The errors a share gives when it can't give one file a second name (a hard link). */
const LINKLESS = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EXDEV", "EMLINK", "EINVAL", "EACCES"]);

/** Gives the file at `from` the name `to` and lets its old name go; false when `to` is taken. Nothing at `to` is ever
 *  replaced: the new name is a second name for the file (a hard link), made in one step that fails when the name is
 *  there. On a share that can't do that, the name is taken by making it, empty, in such a step, and the file moved over
 *  that empty one at once. */
async function take(from: string, to: string) {
  try {
    await link(from, to);
  } catch (error) {
    if (codeOf(error) === "EEXIST") return false;
    if (!LINKLESS.has(codeOf(error) ?? "")) throw error;
    try { await (await open(to, "wx")).close(); }
    catch (inner) { if (codeOf(inner) === "EEXIST") return false; throw inner; }
    try { await rename(from, to); }
    catch (inner) { await unclaim(to); throw inner; }
    return true;
  }
  try { await unlink(from); }
  catch (error) { await unlink(to).catch(() => {}); throw error; }
  return true;
}

/** Lets go of a name `take` made empty, when the file couldn't be moved over it: only while it is still the empty file. */
async function unclaim(at: string) {
  const info = await lstat(at).catch(() => null);
  if (info?.isFile() && info.size === 0) await unlink(at).catch(() => {});
}

/** Writes a note as `at`, never over another; false when that name is taken. A note half-written goes again. */
async function noteAs(at: string, note: string) {
  try {
    await writeFile(at, note + "\n", { flag: "wx" });
    return true;
  } catch (error) {
    if (codeOf(error) === "EEXIST") return false;
    await rm(at, { force: true }).catch(() => {});
    throw error;
  }
}

/** Moves the file at `from` into `dir` under a free name for `name` (with `note` beside it, written first, so the file
 *  never shows without the note it was sent with) and answers the name. */
async function settle(from: string, dir: string, name: string, note = "", beforePublish?: () => () => void) {
  let onCollisions: (() => void) | undefined;
  for await (const candidate of candidates(dir, name)) {
    const to = join(dir, candidate);
    if (note && !(await noteAs(to + NOTE, note))) continue;
    let took = false;
    try {
      onCollisions ??= beforePublish?.();
      took = await take(from, to);
    }
    finally { if (note && !took) await rm(to + NOTE, { force: true }).catch(() => {}); }
    if (took) return candidate;
  }
  // Every take returned false. A thrown error could mean publication and must leave the mark in place.
  onCollisions?.();
  return fail("failed", "There are too many files with this name in the Inbox. Rename it and try again.");
}

/** Room for `size` more bytes where `dir` is. Asked without holding up the OS: a NAS that is slow to answer slows only this. */
async function room(dir: string, size: number) {
  const info = await statfs(dir, { bigint: true }).catch(() => null);
  if (info && BigInt(size) > info.bavail * info.bsize) fail("too-big", "There isn't enough space in your Inbox folder for these files.");
}

/** What a phone is told when the folder failed it partway: the error itself goes to the OS's log only. */
function trouble(error: unknown, what: string): never {
  if (error instanceof LineFailure) throw error;
  if (codeOf(error) === "ENOSPC") fail("too-big", "There isn't enough space in your Inbox folder for this file.");
  console.error(`[app-line] ${what}`);
  return fail("failed", unreachable);
}

/** `receipts`: where the uploads already put in are remembered, so an OS restarted in between still knows them. */
export function makeInbox(files: Files, uploads: LineUploads, receipts?: string) {
  // An upload already put in the Inbox (`${device}:${transfer}` → its name there), so asking again with it (the
  // answer was lost, or part of the add failed) answers the same file and adds nothing. Kept six hours, at most 500,
  // in `receipts`. One being put in right now is waited for, never put in twice.
  // `size`: its bytes, counted on the disk as it went in (none in a record from before that).
  const placed = new Map<string, { name: string; until: number; size?: number }>();
  const placing = new Map<string, Promise<string>>();
  // Whether that record is whole. When it isn't (it couldn't be read or saved, or a row is damaged), an upload whose
  // bytes are gone may be one already put in, so the phone is never told to send it again.
  let receiptsWhole = true;
  if (receipts) {
    try {
      for (const row of readJson<unknown[]>(receipts, [])) {
        const [key, name, until, size] = Array.isArray(row) ? row : [];
        if (typeof key !== "string" || typeof name !== "string" || typeof until !== "number") receiptsWhole = false;
        else if (until > Date.now()) placed.set(key, { name, until, ...(Number.isSafeInteger(size) && size > 0 ? { size } : {}) });
      }
    } catch {
      receiptsWhole = false;
      console.warn("[app-line] The Inbox's record of files put in couldn't be read; it starts again.");
    }
  }
  const known = (key: string) => {
    const before = placed.get(key);
    return before && before.until > Date.now() ? before.name : null;
  };
  const remember = (key: string, name: string, size: number) => {
    for (const [k, v] of placed) if (v.until < Date.now() || placed.size >= 500) placed.delete(k); else break;
    placed.set(key, { name, until: Date.now() + 6 * 3_600_000, size });
    if (!receipts) return;
    try { writePrivate(receipts, [...placed].map(([k, v]) => [k, v.name, v.until, v.size])); }
    catch {
      receiptsWhole = false;
      console.warn("[app-line] The Inbox's record of files put in couldn't be saved.");
    }
  };

  async function place(): Promise<Place> {
    requireOn(features.on("files"), "Files are turned off on your OS.");
    const at = lookup(configured(), notSetUp);
    const fence = await fenceOf(at.root, "files").catch(() => null);
    // every folder from the workspace down to the Inbox is looked at: none may be a link, or a place a phone isn't shown
    const real = fence ? await fence.folder(at.inside).catch(() => null) : null;
    if (!fence || !real) fail("failed", unreachable);
    if (!at.inside.length && !(await lstat(real).then((info) => info.isDirectory(), () => false))) fail("failed", unreachable);
    return { ...at, fence, real };
  }

  /** A folder under the Inbox, part by part, each a real folder (lstat: a link is never followed) the fence shows;
   *  made when `make` and missing. Null when it isn't there, or is a link or a file. */
  async function under(at: Place, parts: string[], make = false): Promise<string | null> {
    if (!parts.length) return at.real;
    let dir = at.real;
    for (const part of parts) {
      dir = join(dir, part);
      if (make) await mkdir(dir).catch((error) => { if (codeOf(error) !== "EEXIST") throw error; });
      // missing (or a link, or a file): none; a NAS that won't answer says so (not "no Done yet")
      const info = await lstat(dir).catch((error) => ["ENOENT", "ENOTDIR"].includes(codeOf(error) ?? "") ? null : fail("failed", unreachable));
      if (!info?.isDirectory()) return null;
    }
    // and the fence agrees, looking afresh at one just made (a fence remembers what it saw for its one request)
    const fence = make ? await fenceOf(at.root, "files").catch(() => null) : at.fence;
    return (await fence?.folder([...at.inside, ...parts]).catch(() => null)) === dir ? dir : null;
  }

  /** One file as a phone sees it, or null when the fence doesn't show it. `id` is its place under the Inbox folder. */
  async function item(at: Place, id: string, done: string | null, device: string, noteMost: number = INBOX.note): Promise<InboxItem | null> {
    const seen = await at.fence.see(join(at.real, id)).catch(() => null);
    if (!seen || seen.dir) return null;
    const name = id.split("/").pop()!;
    const where = done ? `${at.where} → ${DONE}` : at.where;
    const file = await files.catalogReference({ path: join(at.folder, id), root: at.root, area: "files", where }, device, at.fence);
    const note = await noteOf(at, join(at.real, id + NOTE), noteMost);
    return { id, name, size: seen.size, at: new Date(seen.changed).toISOString(), file, note, done };
  }

  /** A file's note, `most` characters at most, or null. Read through the fence's own checked open (the file it opened
   *  is looked at again, so one swapped for a link a moment before is never read), and only as much as is shown: a
   *  huge file named like a note costs no more than a short one. */
  async function noteOf(at: Place, path: string, most: number) {
    if (!(await at.fence.see(path).catch(() => null))) return null;
    const opened = await at.fence.open(path).catch(() => null);
    if (!opened) return null;
    try {
      // 4 bytes is the most one character takes: a note longer than this shows as cut, with "…"
      const buffer = Buffer.alloc(Math.min(opened.size, most * 4 + 4));
      const { bytesRead } = await opened.handle.read(buffer, 0, buffer.length, 0);
      const text = buffer.subarray(0, bytesRead).toString("utf8").trim();
      return (text.length > most ? `${text.slice(0, most - 1).trimEnd()}…` : text) || null;
    } catch {
      return null;
    } finally {
      await opened.handle.close().catch(() => {});
    }
  }

  /** The files in one folder's `entries` (under the Inbox as `prefix`), newest first, notes folded into their files, as
   *  many as `fits` takes. Only the ones answered get a reference (a phone keeps 1,024 at most, and a big folder would
   *  push out the newest before the answer got there) and have their note read. */
  async function filesIn(at: Place, entries: Dirent[], prefix: string, done: string | null, most: number, device: string, fits: (item: InboxItem) => boolean) {
    const names = new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name));
    const shown: { id: string; name: string; changed: number }[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !fileName(entry.name)) continue;
      if (entry.name.endsWith(NOTE) && names.has(entry.name.slice(0, -NOTE.length))) continue;
      const id = prefix ? `${prefix}/${entry.name}` : entry.name;
      const seen = await at.fence.see(join(at.real, id)).catch(() => null);
      if (seen && !seen.dir) shown.push({ id, name: entry.name, changed: seen.changed });
    }
    shown.sort((a, b) => b.changed - a.changed || a.name.localeCompare(b.name));
    const kept: InboxItem[] = [];
    for (const one of shown) {
      if (kept.length >= most) break;
      const full = await item(at, one.id, done, device, INBOX.listNote);
      if (!full) continue;
      if (!fits(full)) break;
      kept.push(full);
    }
    return kept;
  }

  /** The folder's things; a folder that can't be read says so (an empty list would say the Inbox is empty). */
  const entriesOf = (dir: string, missing: Dirent[] | null = null) => readdir(dir, { withFileTypes: true })
    .catch((error) => missing && codeOf(error) === "ENOENT" ? missing : fail("failed", unreachable));

  /** Half-copied files this left behind (the OS stopped partway) go once no copy can still be writing them. */
  async function sweep(at: Place, entries: Dirent[]) {
    for (const entry of entries) {
      if (!entry.isFile() || !PARTIAL.test(entry.name)) continue;
      const path = join(at.real, entry.name);
      const info = await lstat(path).catch(() => null);
      if (info?.isFile() && Date.now() - info.mtimeMs > PARTIAL_LIFE) await rm(path, { force: true }).catch(() => {});
    }
  }

  /** Done's days, newest first. */
  async function daysOf(at: Place) {
    const doneDir = await under(at, [DONE]);
    return doneDir ? (await entriesOf(doneDir, []))
      .filter((entry) => entry.isDirectory() && DATE.test(entry.name)).map((entry) => entry.name).sort().reverse() : [];
  }

  async function list(device: string): Promise<Methods["inbox.list"]["r"]> {
    const at = await place();
    const top = await entriesOf(at.real);
    await sweep(at, top);
    let left: number = INBOX.listBytes;
    const fits = (one: InboxItem) => {
      const bytes = Buffer.byteLength(JSON.stringify(one));
      if (bytes > left) return false;
      left -= bytes;
      return true;
    };
    const open = await filesIn(at, top, "", null, INBOX.open, device, fits);
    const days = await daysOf(at);
    const done: InboxItem[] = [];
    for (const day of days) {
      if (done.length >= INBOX.done || left <= 0) break;
      const dir = await under(at, [DONE, day]);
      if (!dir) continue;
      done.push(...await filesIn(at, await entriesOf(dir, []), `${DONE}/${day}`, day, INBOX.done - done.length, device, fits));
    }
    return { open, done, where: at.where };
  }

  /** Copies one upload into the Inbox under a free name, its note beside it, and answers the name. */
  async function put(at: Place, up: Upload, wanted: string, note: string, device: string, id: string) {
    // copied under a hidden name first, so a half-copied file is never shown or read by an agent
    const temporary = join(at.real, `.inbox-${randomBytes(8).toString("hex")}.partial`);
    try {
      await copyFile(up.abs, temporary, constants.COPYFILE_EXCL).catch(async (error) => {
        // the upload's own copy is gone (not the Inbox): the phone sends the file again
        if (codeOf(error) === "ENOENT" && !(await exists(up.abs))) fail("not-found", "Start the upload again.");
        throw error;
      });
      // (what is about to show is the whole of it, counted where it lies)
      if ((await lstat(temporary)).size !== up.size) fail("failed", "That file didn't copy whole. Try again.");
      // Picking a name and writing its note can still fail safely. Only take() can publish the file.
      const name = await settle(temporary, at.real, wanted, note, () => {
        if (!uploads.markInboxPlacing(device, id)) fail("failed", INBOX_UNCONFIRMED);
        return () => uploads.clearInboxPlacing(device, id);
      });
      // Counted again under its own name: a receipt says it's whole, and the phone lets go of its copy. (Gone already:
      // an agent has moved it on.) One that came out short stays for the owner to see, and the next try puts in another.
      const landed = await lstat(join(at.real, name)).catch((error) => codeOf(error) === "ENOENT" ? null : Promise.reject(error));
      if (landed && landed.size !== up.size) {
        uploads.clearInboxPlacing(device, id);
        fail("failed", "That file didn't land whole. Try again.");
      }
      return name;
    } catch (error) {
      return trouble(error, "A file couldn't be put in the Inbox.");
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
  }

  async function add(p: Methods["inbox.add"]["p"], device: string): Promise<Methods["inbox.add"]["r"]> {
    try {
      return await addAll(p, device);
    } catch (error) {
      // An older phone sends every file afresh on "not-found", the ones already in too. Only a one-file add, or a phone
      // that asked which are missing, may still hear it; any other is told to look first.
      if (error instanceof LineFailure && error.kind === "not-found" && (p?.checkMissing === true || (Array.isArray(p?.files) && p.files.length > 1)))
        fail("failed", INBOX_UNCONFIRMED);
      throw error;
    }
  }

  async function addAll(p: Methods["inbox.add"]["p"], device: string): Promise<Methods["inbox.add"]["r"]> {
    const ids = p?.files;
    if (!Array.isArray(ids) || !ids.length || ids.length > INBOX.files || ids.some((id) => typeof id !== "string") || new Set(ids).size !== ids.length)
      fail("failed", `Choose one to ${INBOX.files} files.`);
    if (p.note !== undefined && (typeof p.note !== "string" || p.note.length > INBOX.note || p.note.includes("\0")))
      fail("failed", `Keep the note under ${INBOX.note.toLocaleString("en-US")} characters.`);
    const note = p.note?.trim() || "";
    const at = await place();
    const got = await bring(at, ids, device, note, sentName, p.checkMissing === true);
    if (got.missing) return { added: [], missing: got.missing };
    const added: InboxItem[] = [];
    for (const name of got.names) {
      const one = await item(at, name, null, device);
      if (one) added.push(one);
    }
    // (asked for only by a phone that keeps its own copy until the OS says it has the whole of it)
    const filed = p.receipts === true ? ids.flatMap((id): Filed[] => {
      const size = placed.get(`${device}:${id}`)?.size;
      return size ? [{ transfer: id, where: "inbox", size }] : [];
    }) : null;
    return { added, ...(filed ? { filed } : {}) };
  }

  /** Puts finished uploads in the Inbox once each, under the names `named` gives them, and answers the names they got
   *  (or, with `checkMissing`, the ones the phone must send again). `landed` is told each new one's name as it's in. */
  async function bring(at: Place, ids: string[], device: string, note: string, named: (sent: string) => string | null, checkMissing: boolean, landed?: (name: string) => void): Promise<{ names: string[]; missing?: undefined } | { missing: string[] }> {
    // Every file is looked at before any goes in: one that can't (gone, another phone's, a name a phone may not give)
    // turns the add away with nothing put in, and the room for all of them is checked once.
    // One with no receipt that may already be in stops the add for the owner to look; one whose bytes are surely gone
    // is named back (`checkMissing`), so the phone sends only that one again.
    const jobs: { key: string; id: string; up?: Upload; wanted?: string }[] = [];
    const missing: string[] = [];
    let size = 0;
    for (const id of ids) {
      const key = `${device}:${id}`;
      if (known(key) !== null || placing.has(key)) { jobs.push({ key, id }); continue; }
      const check = uploads.inboxCheck(device, id);
      if (check === "unsure") fail("failed", INBOX_UNCONFIRMED);
      if (check === "missing") { missing.push(id); continue; }
      const up = uploads.file(device, id, "inbox");
      const wanted = named(up.name);
      if (!wanted || blocked(join(at.real, wanted))) fail("failed", `“${up.name}” can't go in the Inbox from a phone.`);
      size += up.size;
      jobs.push({ key, id, up, wanted });
    }
    if (missing.length) {
      if (!receiptsWhole) fail("failed", INBOX_UNCONFIRMED);
      if (checkMissing) return { missing };
      fail("not-found", "Start the upload again.");
    }
    await room(at.real, size);
    const names: string[] = [];
    for (const job of jobs) {
      const before = known(job.key);
      if (before !== null) { names.push(before); continue; }
      let running = placing.get(job.key);
      if (!running) {
        running = (async () => {
          const up = job.up ?? uploads.file(device, job.id, "inbox");
          const wanted = job.wanted ?? named(up.name) ?? fail("failed", `“${up.name}” can't go in the Inbox from a phone.`);
          return settled(job.id, device, await put(at, up, wanted, note, device, job.id), up.size, landed);
        })().finally(() => placing.delete(job.key));
        placing.set(job.key, running);
      }
      names.push(await running);
    }
    return { names };
  }

  /** An upload that is in: told to who asked, remembered, and its own copy cleared away, in that order, so a stop in
   *  between is always told again and never forgotten. */
  function settled(id: string, device: string, name: string, size: number, landed?: (name: string) => void) {
    landed?.(name);
    remember(`${device}:${id}`, name, size);
    try { uploads.discard(device, id, "inbox"); }
    catch { console.warn("[app-line] Could not remove an upload put in the Inbox."); }
    return name;
  }

  /** The name this very recording has in the Inbox, or in Done by now; null when it's in neither. */
  async function whereIs(at: Place, up: Upload) {
    try {
      for (const parts of [[], ...(await daysOf(at)).map((day) => [DONE, day])]) {
        const dir = await under(at, parts);
        for (const entry of dir ? await entriesOf(dir, parts.length ? [] : null) : [])
          if (entry.isFile() && fileName(entry.name) && await sameFile(up.abs, join(dir!, entry.name))) return entry.name;
      }
      return null;
    } catch (error) { return trouble(error, "The Inbox couldn't be looked through for a take."); }
  }

  /** A take filmed from a page of the OS's own (Content → Film, take.ts): one upload put in under `name`, with the same
   *  care as `add`. A try cut off while the file was about to show doesn't ask the owner to look: the recording is looked
   *  for here, finished when it's in, and put in when it isn't. `landed` is told its name before anything else is. */
  async function keep(id: string, device: string, name: string, note: string, landed: (name: string) => void) {
    const at = await place();
    if (uploads.inboxPlacing(device, id)) {
      const up = uploads.file(device, id, "inbox"), before = await whereIs(at, up);
      if (before) return settled(id, device, before, up.size, landed);
      uploads.clearInboxPlacing(device, id);
    }
    const got = await bring(at, [id], device, note, (sent) => namedFor(name, sent), false, landed);
    return got.missing ? fail("not-found", "Start the upload again.") : got.names[0];
  }
  /** This upload is in the Inbox already, or going in right now. */
  const holds = (id: string, device: string) => known(`${device}:${id}`) !== null || placing.has(`${device}:${id}`);
  /** Where a file kept in the Inbox is on this machine, for a page that shows it again (the fence still decides). */
  const fileOf = (name: string) => { const at = configured(); return at && fileName(name) ? join(at.folder, name) : null; };

  /** Moves a file and its note from the folder `from` (under the Inbox) into `to`, under a free name there. */
  async function move(at: Place, from: string[], name: string, to: string[], gone: string) {
    const dir = await under(at, from);
    const src = dir ? join(dir, name) : null;
    if (!src || !(await isPlainFile(src)) || !(await at.fence.see(src).catch(() => null))) fail("not-found", gone);
    try {
      const into = await under(at, to, true) ?? fail("failed", unreachable);
      const free = await settle(src, into, name).catch((error) => codeOf(error) === "ENOENT" ? fail("not-found", gone) : Promise.reject(error));
      // its note goes with it, never over another
      if (await isPlainFile(src + NOTE) && !(await take(src + NOTE, join(into, free + NOTE)).catch(() => false)))
        console.warn("[app-line] An Inbox file's note stayed behind when it moved.");
    } catch (error) {
      trouble(error, "A file in the Inbox couldn't be moved.");
    }
    return {};
  }

  async function done(p: Methods["inbox.done"]["p"]) {
    const name = fileName(p?.id) ?? fail("not-found", goneOpen);
    const at = await place();
    return move(at, [], name, [DONE, today()], goneOpen);
  }

  async function back(p: Methods["inbox.back"]["p"]) {
    const parts = typeof p?.id === "string" ? p.id.split("/") : [];
    if (parts.length !== 3 || parts[0] !== DONE || !DATE.test(parts[1]) || !fileName(parts[2])) fail("not-found", goneDone);
    const at = await place();
    return move(at, [DONE, parts[1]], parts[2], [], goneDone);
  }

  return { on: inboxOn, area: inboxArea, list, add, keep, holds, fileOf, done, back };
}
export type LineInbox = ReturnType<typeof makeInbox>;
