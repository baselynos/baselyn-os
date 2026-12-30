// Jot on the phone: what one jot looks like on the line, the open and finished lists, and changing a jot.
// Every write goes through the Jot module's own create, update and remove, so its rules hold here too.
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { config, DATA } from "../config.ts";
import * as asks from "../asks.ts";
import * as features from "../features.ts";
import * as jot from "../jot.ts";
import * as projects from "../projects.ts";
import { redact } from "../redact.ts";
import { EVERY_DAY, fmtDays, fmtWhen, parseClock, parseWhen, partsIn } from "../../src/lib/when.ts";
import { answerBytes, BYTES, DEVICE, KEPT } from "./limits.ts";
import { projectTitle } from "./phone-words.ts";
import { pacer, turn } from "./pages/slow.ts";
import { lookupProject } from "./project-named.ts";
import { fail, flag, readJson, requireOn, words, writePrivate } from "./shared.ts";
import type { LineFiles } from "./files.ts";
import type { FileRef, JotItem, Methods } from "./protocol/messages.ts";

const TZ = config.jot.timezone;
const GONE = "That jot is no longer in Jot.";
const UNREADABLE = "That time wasn't clear. Try \"tomorrow 9am\" or \"in 1 hour\".";

export const isJot = (kind: unknown): kind is JotItem["kind"] => kind === "note" || kind === "task" || kind === "remind" || kind === "dont-forget";

/** The pictures on a jot, as files this phone can open. */
export type JotFiles = (row: jot.Item) => FileRef[];
export const jotFiles = (files: LineFiles, device: string): JotFiles => (row) =>
  row.files.map((file) => files.reference({ jot: file.id, item: row.id }, device)).filter((file) => file !== null);

// Only an agent's own route files a jot as "agent"; everything else is the owner (typed, spoken or shared).
export function filedBy(row: jot.Item) {
  if (row.source !== "agent") return null;
  const profile = asks.profileOf(row.by);
  return redact(config.hermes.profiles.find((item) => item.id === profile)?.name ?? row.by.charAt(0).toUpperCase() + row.by.slice(1));
}

// One line when there is something to say: how a reminder's delivery went, or which days a don't-forget is on.
function stateOf(row: jot.Item, now: Date) {
  if (row.kind === "dont-forget") return row.daily && (row.daily.days & EVERY_DAY) !== EVERY_DAY ? fmtDays(row.daily.days) : null;
  if (row.kind !== "remind" || !row.remind || row.doneAt) return null;
  const { status, remindedAt } = row.remind;
  if (status === "sent") return remindedAt ? "Sent " + fmtWhen(remindedAt, now, TZ).replace(/^Today /, "") : "Sent";
  if (status === "sending") return "Sending now";
  if (status === "retrying") return "Could not send yet, trying again";
  return status === "failed" ? "Could not send" : null;
}

// Every project's own name by its id. Finding the projects is a look at each project folder, so one look serves
// every jot of a list (and any list in the next few seconds).
let named: { at: number; names: Map<string, string> } | null = null;
function projectNames() {
  if (!named || Date.now() - named.at > 5000) named = { at: Date.now(), names: new Map(projects.list().map((project) => [project.id, project.name])) };
  return named.names;
}

export function jotItem(row: jot.Item, files?: JotFiles, now = new Date()): JotItem {
  if (!isJot(row.kind)) fail("not-found", "Open the clipboard in your OS to see this.");
  const project = features.on("projects") ? row.project : null, projectName = project ? projectNames().get(project) : undefined;
  return {
    id: row.id, kind: row.kind, text: redact(row.text), when: row.dueAt ?? row.daily?.dueAt ?? null,
    done: !!row.doneAt, project, ...(projectName ? { projectName: redact(projectTitle(projectName)) } : {}),
    created: row.createdAt, by: filedBy(row), pinned: row.pinned, state: stateOf(row, now),
    ...(files ? { files: files(row) } : {}),
    ...(row.kind === "dont-forget" ? { today: !!row.daily?.on } : {}),
  };
}

// Jot's list, in one of two shapes.
// An app that says `v: 2` follows `next`: it gets the list in parts, each at most 200 jots and 400,000 bytes (one
// answer on the line may be 500,000). When a part isn't the end, the order of the whole list as it stood at the first
// ask is kept here for ten minutes for that phone, and `next` is a place in it: later parts follow that order whatever
// was added, pinned or ticked since, each jot is sent as it is now, and one that left the list is passed over.
// An app that says no `v` (every build before parts) never asks for more, so it gets ONE answer, as it always did:
// the same order, as many jots as fit in its exact wire size, and no `next`.
const PART_ITEMS = 200, DONE_ITEMS = 200, LIST_MAX = 2000;
// Even an empty jot uses over 100 bytes for its JSON fields. The older list can never use more IDs than this.
const LEGACY_OPEN_MAX = Math.floor(BYTES.answer / 100);
// All on the phone hides a completed reminder, but keeps every daily jot, including checked ones.
export const jotCount = () => jot.listOpenRows(LIST_MAX).filter((row) => row.kind !== "remind" || !row.doneAt).length;
const STALE = "This list is out of date. Open it again from the top.";
const kept = new Map<string, { device: string; ids: string[]; done: boolean; until: number }>();

// A phone holds a few lists' places at once (its oldest is dropped), and a place lasts ten minutes from when it was
// made, however often it is used: it is no key to anything, only where a long list left off.
function keep(device: string, ids: string[], done: boolean) {
  const now = Date.now(), token = randomUUID();
  for (const [old, list] of kept) if (list.until <= now) kept.delete(old);
  const mine = [...kept].filter(([, list]) => list.device === device);
  if (mine.length >= DEVICE.cursors) kept.delete(mine[0][0]);
  kept.set(token, { device, ids, done, until: now + DEVICE.cursorMs });
  return token;
}
function resume(cursor: unknown, done: boolean, device: string) {
  const found = typeof cursor === "string" ? /^([0-9a-f-]{36})\.(0|[1-9]\d{0,3})$/.exec(cursor) : null;
  const list = found ? kept.get(found[1]) : undefined, at = Number(found?.[2]);
  if (!found || !list || list.device !== device || list.done !== done || list.until <= Date.now() || at >= list.ids.length) fail("failed", STALE);
  return { token: found[1], ids: list.ids, at };
}
const finished = (row: jot.Item) => row.kind === "task" && !!row.doneAt;
// A jot from the kept order, as it is now; null when it was deleted or is no longer in that list.
function still(id: string, done: boolean) {
  try {
    const row = jot.get(id);
    return isJot(row.kind) && finished(row) === done ? row : null;
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === 404) return null;
    throw error;
  }
}

export async function jotList(p: Methods["jot.list"]["p"], device: string, requestId: string, files?: JotFiles): Promise<Methods["jot.list"]["r"]> {
  requireOn(features.on("jot"));
  if (p.done !== undefined && typeof p.done !== "boolean") fail("failed", "Choose which list to show.");
  const done = p.done === true, parts = typeof p.v === "number" && p.v >= 2;
  const from = p.cursor == null ? null : parts ? resume(p.cursor, done, device) : fail("failed", STALE);
  // the whole list's order is one cheap read; each jot is read only when it is sent (a long list read whole would
  // hold the OS for everyone: 2,000 jots are 2,000 reads of their pictures too)
  const most = parts ? LIST_MAX : done ? DONE_ITEMS : LEGACY_OPEN_MAX;
  const order = from?.ids ?? (done ? jot.listIds({ kind: "archive", limit: most }).map((row) => row.id) : jot.listOpenRows(most).map((row) => row.id));
  await turn(); // (give the thread back before the jots themselves are read)
  const now = new Date(), items: JotItem[] = [], breathe = pacer();
  const room = parts ? BYTES.jotPart - 2000 : BYTES.answer - answerBytes(device, requestId, { items: [], edits: true });
  const count = parts ? PART_ITEMS : most;
  let at = from?.at ?? 0;
  for (let bytes = 0; at < order.length && items.length < count; at++) {
    await breathe(); // each jot is read and covered: the OS's thread is given back along the way
    const row = still(order[at], done);
    if (!row) continue;
    const item = jotItem(row, files, now), size = Buffer.byteLength(JSON.stringify(item)) + (items.length ? 1 : 0);
    if (bytes + size > room && (!parts || items.length)) break;
    items.push(item);
    bytes += size;
  }
  if (!parts) return { items, edits: true };
  return { items, edits: true, next: at < order.length ? (from?.token ?? keep(device, order, done)) + "." + at : null };
}

// ---- adding a jot once ----
// A Save whose answer was lost on the way is pressed again. So what was added under a key is remembered: the same
// key again answers the jot already made. Kept in the OS's data (a restart in between must not double a jot), for as
// long as the caller says (a day for the app's own key), and no more than `KEPT.jotKeys` of them.
const keysFile = join(DATA, "app-line", "jot-keys.json");
type Added = { key: string; jot: string; until: number };
export function addedOnce(key: string, ms: number, create: () => jot.Item): jot.Item {
  const now = Date.now(), name = createHash("sha256").update(key).digest("hex");
  const live = readJson<Added[]>(keysFile, []).filter((entry) => entry.until > now);
  const prior = live.find((entry) => entry.key === name);
  if (prior) try { return jot.get(prior.jot); } catch { /* deleted since: it is made again */ }
  const row = create();
  writePrivate(keysFile, [...live.filter((entry) => entry.key !== name), { key: name, jot: row.id, until: now + ms }].slice(-KEPT.jotKeys));
  return row;
}

/** `jot.add`. `key` (made by the app once per thing jotted) from the same phone again answers the jot already made. */
export function jotAdd(p: Methods["jot.add"]["p"], device: string): Methods["jot.add"]["r"] {
  requireOn(features.on("jot"));
  if (!isJot(p.kind)) fail("failed", "Choose a kind of note first.");
  if (p.project !== undefined) {
    requireOn(features.on("projects"));
    // a jot is only ever filed under a project this OS has
    lookupProject(typeof p.project === "string" ? projects.find(p.project) : null, p.project, "That project is no longer on your OS. Save it without a project.");
  }
  if (p.key !== undefined && (typeof p.key !== "string" || !/^[\w.:-]{8,120}$/.test(p.key))) fail("failed", "That didn't save. Try it again.");
  const text = words(p.text, 20_000, "Enter a shorter note."), now = new Date();
  // A replay returns the saved row even if the original reminder's time has passed.
  const create = () => {
    let dueAt: string | undefined;
    if (p.kind === "remind") {
      const said = typeof p.when === "string" ? p.when : "";
      if (!said.trim()) fail("failed", "Pick a time for this reminder.");
      const at = instant(said, now);
      if (at.getTime() <= now.getTime()) fail("failed", "That time has already passed. Pick a later one.");
      dueAt = at.toISOString();
    }
    try { return jot.create({ kind: p.kind, text, dueAt, project: p.project, source: "typed" }, config.instance.owner); }
    catch (error) { return refused(error); }
  };
  const row = p.key === undefined ? create() : addedOnce(`app\0${device}\0${p.key}`, KEPT.jotKeyMs, create);
  return { item: jotItem(row, () => []), say: "Saved in Jot." };
}

function find(id: unknown) {
  if (typeof id !== "string" || !id || id.length > 64) fail("not-found", GONE);
  let row: jot.Item;
  try { row = jot.get(id); } catch (error) { refused(error); }
  if (!isJot(row.kind)) fail("failed", "Open the clipboard in your OS to change this.");
  return row;
}

// The Jot module's own refusals are written for the OS screen. The phone gets plain words of its own.
function refused(error: unknown): never {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 404) fail("not-found", GONE);
  if (code === 400) fail("failed", "Jot couldn't take that change. Check it and try again.");
  throw error;
}

// An ISO time with its offset, or words the Jot module's own parser reads ("tomorrow 9am"), in the OS's time zone.
function instant(value: string, now: Date) {
  const text = value.trim();
  if (!text || text.length > 200) fail("failed", UNREADABLE);
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) {
    const time = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})$/.test(text) ? Date.parse(text) : NaN;
    return Number.isFinite(time) ? new Date(time) : fail("failed", UNREADABLE);
  }
  return parseWhen(text, now, TZ)?.at ?? fail("failed", UNREADABLE);
}
// A don't-forget has a time of day, not a date: a clock time kept as given ("00:00" is the start of the day, where
// the words "by midnight" mean its end), "by 9am", or the clock an ISO time shows in the OS's time zone.
function clockOf(value: string, now: Date) {
  const given = /^\s*((?:[01]\d|2[0-3]):[0-5]\d)\s*$/.exec(value);
  if (given) return given[1];
  const said = /^\s*\d{4}-\d{2}-\d{2}/.test(value) ? null : parseClock(value);
  if (said) return said.time;
  const at = partsIn(instant(value, now), TZ);
  return String(at.h).padStart(2, "0") + ":" + String(at.mi).padStart(2, "0");
}

const CHANGES = ["done", "text", "kind", "when", "pinned"] as const;

// ---- deleting a jot from a phone ----
// The OS cannot see whether the app asked "Delete this for good?", so a delete must be safe to receive unasked:
//   · a jot with pictures is not deleted from a phone at all (its files could not be brought back);
//   · any other jot is first written, whole, to a private log in the OS's data (deleted-jots.json: the owner's eyes
//     only, never sent to a phone, 30 days and 500 jots at most), and only then removed through Jot's own remove;
//   · one phone deletes at most 20 jots an hour.
const deletedFile = join(DATA, "app-line", "deleted-jots.json");
type Deleted = { at: string; device: string; jot: jot.Item; checkHistory?: ReturnType<typeof jot.checkHistory> };
const deletes = new Map<string, number[]>();
function removeFromPhone(row: jot.Item, device: string) {
  if (row.files.length) fail("failed", "This one has files. Delete it on your OS.");
  const now = Date.now(), lately = (deletes.get(device) ?? []).filter((at) => now - at < 3_600_000);
  if (lately.length >= DEVICE.jotDeletesPerHour) fail("busy", "That is a lot of deleting from one phone. Do the rest on your OS, or try again in an hour.");
  const kept = readJson<Deleted[]>(deletedFile, []).filter((entry) => now - Date.parse(entry.at) < KEPT.deletedJotMs);
  const checkHistory = jot.checkHistory(row.id);
  writePrivate(deletedFile, [...kept, { at: new Date(now).toISOString(), device, jot: row, ...(checkHistory.length ? { checkHistory } : {}) }].slice(-KEPT.deletedJots));
  try { jot.remove(row.id); } catch (error) { refused(error); }
  deletes.set(device, [...lately, now]);
}

const staleText = () => fail("failed", "This jot was changed somewhere else. Check it and save again.");

/** `jot.tick`: tick a jot, rewrite it, move it to another list, set or clear its time, pin it, or delete it. */
export function jotEdit(p: Methods["jot.tick"]["p"], device: string): Methods["jot.tick"]["r"] {
  requireOn(features.on("jot"));
  const row = find(p.id), asked = CHANGES.filter((key) => p[key] !== undefined);
  if (p.was !== undefined && p.text === undefined) fail("failed", "Enter the new words for this jot.");
  if (p.remove !== undefined) {
    if (p.remove !== true) fail("failed", "Choose Delete to remove this.");
    if (asked.length) fail("failed", "Delete a jot by itself, without other changes.");
    removeFromPhone(row, device);
    return {};
  }
  if (!asked.length) fail("failed", "Choose what to change.");
  const now = new Date(), change: Record<string, unknown> = {};
  const kind = p.kind === undefined ? row.kind : isJot(p.kind) ? p.kind : fail("failed", "Choose Note, Task, Remind me or Don't forget.");
  if (kind !== row.kind) change.kind = kind;
  if (p.text !== undefined) {
    if (redact(row.text) !== row.text) fail("failed", "Part of this jot is hidden on the phone. Edit it on your OS so nothing is lost.");
    if (typeof p.text !== "string" || !p.text.trim()) fail("failed", "Write something first.");
    if (p.was !== undefined && p.was !== row.text) staleText();
    change.text = words(p.text, 20_000, "Enter a shorter note.");
  }
  if (p.pinned !== undefined) change.pinned = typeof p.pinned === "boolean" ? p.pinned : fail("failed", "Choose whether this stays on top.");
  if (p.done !== undefined) {
    if (kind === "note") fail("failed", "This item can't be checked off.");
    change.done = flag(p.done);
  } else if (kind !== row.kind && row.kind === "task" && row.doneAt) change.done = false; // a finished task that moves is open again, as on the OS
  if (p.when !== undefined) {
    if (p.when !== null && typeof p.when !== "string") fail("failed", UNREADABLE);
    if (kind === "remind") {
      if (p.when === null) fail("failed", "A reminder needs a time. Move it to Tasks to drop the time.");
      const at = instant(p.when, now);
      // Jot's own check allows a minute of slack; a time from the phone at or before now would go out at once.
      if (at.getTime() <= now.getTime()) fail("failed", "That time has already passed. Pick a later one.");
      change.dueAt = at.toISOString();
    } else if (kind === "dont-forget") change.time = p.when === null ? null : clockOf(p.when, now);
    else if (p.when !== null) fail("failed", "Only a reminder or a don't-forget has a time. Choose Remind me to set one.");
  } else if (kind === "remind" && row.kind !== "remind") fail("failed", "Pick a time for this reminder.");
  if (!Object.keys(change).length) return {};
  try { jot.update(row.id, change, p.text === undefined ? undefined : row.text); }
  catch (error) {
    if ((error as { code?: unknown } | null)?.code === 409) staleText();
    refused(error);
  }
  return {};
}
