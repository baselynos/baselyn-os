// The switch of a Catalog add-on change into the running OS, and the guard that watches it through the restart
// (server/catalog.ts makes the change; `node server/catalog-cli.ts guard` runs the guard; server/catalog-boot.ts puts
// back an interrupted change before the OS loads anything; deploy/template/update.sh takes the same lock and honours the
// pending marker).
//
//   - The journal (data/catalog-addons/txn.json) is written before every step. Only the change's id, the add-on's id and
//     which of a fixed set of paths it touches come from it. The OS's folder never does: every function here is handed
//     the folder its caller resolved for itself (the server's own code, or the one the guard was started for), and a
//     journal written for any other folder is refused. Every path the switch and its undo use is worked out again from
//     those, followed from that folder with no link on the way (safeJoin); the staged copy has to be exactly
//     data/catalog-addons/stage/<the change's id>. All of it, and what's at every path (each live path, each copy coming
//     in, each one put aside), is checked before the first thing is moved or deleted (checkTxn, then planPaths).
//   - A crash-safe swap: each item's new copy is first copied in beside the live one (a hidden ".catalog-swap-…" name in
//     the same folder), then the live one is put aside there too (a folder renamed, a file copied whole and renamed),
//     then the new one is renamed into place. Every rename stays inside one folder, so nothing crosses disks at the
//     moment of the switch, and each step is journaled before it's taken, so an undo at any point puts back exactly
//     what was there (a fresh install's folder is always taken away again).
//   - One lock for every change to the OS's code (<code>/.bwos-change.lock): an exclusive lock the operating system keeps
//     for the process that took it and drops when that process ends, however it ends (tryLock: an SQLite exclusive
//     transaction on the file). Two takers can never both have it, and a holder that died leaves nothing to take over.
//     The server holds it from its staged copy through the switch; the guard while it decides, through a put-back and
//     the restart after it; a server start while it puts back an interrupted change; update.sh for the whole update
//     (catalog-cli hold-lock). Nothing is ever put back without it, and the journal is read again inside it first.
//   - A marker (<code>/.bwos-catalog-pending) while a catalog change is pending, kept through the restart after a
//     put-back; update.sh won't run past it.
//   - Interrupted changes are put back: one still "prepared", or part-way through its undo ("rolling_back"), once its
//     writer has let go of the lock (it died), by the next server start before anything loads, or by the guard. So is a
//     template's change of data alone (its look and switches, no add-on) left "switched": no restart or guard follows
//     one, so its server died before it took the change up and kept it, and it's put back before anything loads.
//   - A journal is settled only when it reads, whole, as a change kept ("committed") or put back ("rolled_back"). Any
//     other journal there (one that can't be read, an unknown state, a settled state on a journal that doesn't hold
//     together) counts as pending: nothing new starts over it, nothing writes over it, and nothing tidies after it.
//   - The guard takes its own lock (one guard at a time), then the change lock, for the one change it was started for;
//     its time runs from the moment of the switch (switchedAt), so a replacement guard gets no fresh window.
//   - A catalog template's change is the same change, with more in it: several add-on folders (txn.addons), and its
//     look, which look is on and the feature switches as "data" items. Those are a fixed set of paths in the OS's data
//     folder (skins/<id>, active-skin.json, features.json). Like the OS's code folder, the data folder is never taken
//     from the journal: it's the one the caller hands in (the folder the journal sits in), and a journal naming any
//     other (txn.dataRoot) is refused. They're followed from it with no link on the way, staged at
//     stage/<id>/.catalog-data/<path>, checked with everything else before the first move, and swapped beside
//     themselves in the data folder the same crash-safe way. A staged look is a plain folder of plain files: a link, or
//     anything that isn't a plain file or folder, or a hidden name other than the catalog's own marker, anywhere in it
//     stops the change before the first move, and its files are copied one by one (a link is never copied).
// Imports no config; every child it starts gets childEnv().
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, constants as fsConstants, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { childEnv } from "./child-env.ts";
import { ADDON_ID_RE, ensurePrivateDir, LIST_FILES, LIST_NAME, PlainRefusal, safeJoin, SWAP_PREFIX } from "./catalog-addons.ts";

export type ItemPhase = "waiting" | "copying" | "ready" | "saving" | "placing" | "switched" | "restored";

export type TxnItem = {
  /** the path in the OS's code, relative to its folder ("addons/hello", "addons/defs.ts", "dist"), or with `area`
   *  "data" in its data folder ("skins/midnight-slate", "active-skin.json", "features.json") */
  live: string;
  /** which folder `live` is in: the OS's code (left out) or its data folder (a catalog template's look and switches) */
  area?: "data";
  kind: "dir" | "file";
  /** whether there's a staged replacement (at the same path in the staged copy); none takes the live one away */
  next: boolean;
  /** whether there was a live one to keep */
  had: boolean;
  phase: ItemPhase;
};

export type TxnState = "prepared" | "switched" | "rolling_back" | "committed" | "rolled_back";

export type Txn = {
  version: 2;
  id: string;
  action: "install" | "remove";
  addon: { id: string; name: string };
  /** the add-on folders the change touches when it's more than `addon` itself (a catalog template's add-ons) */
  addons?: string[];
  /** the OS's code folder, resolved (checked against the caller's own, never used in its place) */
  root: string;
  /** the OS's data folder, resolved: only for a change with "data" items, and always the folder its journal sits in
   *  (checked against the caller's own, never used in its place) */
  dataRoot?: string;
  /** the staged copy: data/catalog-addons/stage/<id> */
  stage: string | null;
  state: TxnState;
  at: string;
  /** when the switch finished: the guard's time runs from here */
  switchedAt: string | null;
  /** the server that made the switch (the guard waits for it to be gone) */
  oldPid: number;
  health: { url: string | null; unit: string | null; deadlineMs: number; settleMs: number };
  /** add-ons the new server has to have loaded, and ones it mustn't have */
  expect: { present: string[]; absent: string[] };
  items: TxnItem[];
};

export type LastResult = {
  state: "ok" | "checking" | "rolled_back" | "refused";
  action: "install" | "remove";
  addon: { id: string; name: string };
  at: string;
  message: string;
};

export const txnDir = (data: string) => join(data, "catalog-addons");
export const txnFile = (data: string) => join(txnDir(data), "txn.json");
export const bootFile = (data: string) => join(txnDir(data), "boot.json");
export const lastFile = (data: string) => join(txnDir(data), "last.json");
/** Where staged copies are made (server/catalog.ts): private to this OS. A change's own is stage/<its id>. */
export const STAGE_REL = "catalog-addons/stage";
export const stageRoot = (data: string) => join(data, STAGE_REL);
const guardLockFile = (data: string) => join(txnDir(data), "guard.lock");
const guardPidFile = (data: string) => join(txnDir(data), "guard.pid");
/** In the OS's code folder while a catalog change is pending (update.sh won't run past it). */
export const PENDING_MARKER = ".bwos-catalog-pending";
/** The one lock for changes to the OS's code: catalog changes, their guard and core updates (update.sh takes it too). */
export const CHANGE_LOCK = ".bwos-change.lock";
const TXN_ID_RE = /^\d{14}-[0-9a-f]{8}$/;
/** Where a change's "data" items are staged, inside its staged copy. */
export const DATA_STAGE = ".catalog-data";
/** The files in the data folder a change may switch (a template's chosen look and feature switches). */
const DATA_FILES: ReadonlySet<string> = new Set(["active-skin.json", "features.json"]);
/** A look's id (server/skin.ts isCatalogSkinId; this module imports no config): its folder is skins/<id>. */
const LOOK_ID_RE = /^[a-z][a-z0-9-]{0,39}$/;
const RESERVED_LOOKS: ReadonlySet<string> = new Set(["host", "builtin", "default"]);
/** The most add-on folders one change may touch (a template's add-ons), and the most items in all. */
export const MAX_FOLDERS = 20;
const MAX_ITEMS = 32;
/** How long a guard waits for the server making a change to finish its switch (and let go of the lock) before it gives
 *  up and leaves the change to the next start; it never acts without the lock. */
export const APPLY_WINDOW_MS = 10 * 60_000;
const PENDING_STATES: ReadonlySet<TxnState> = new Set<TxnState>(["prepared", "switched", "rolling_back"]);
const SETTLED_STATES: ReadonlySet<string> = new Set(["committed", "rolled_back"]);
const STATES: ReadonlySet<string> = new Set([...PENDING_STATES, ...SETTLED_STATES]);

function writeJson(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}-${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(tmp, file);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch {}
    throw e;
  }
}

function readJson<T>(file: string): T | null {
  try { return JSON.parse(readFileSync(file, "utf8")) as T; } catch { return null; }
}

export const readTxn = (data: string) => readJson<Txn>(txnFile(data));
export const readLast = (data: string) => readJson<LastResult>(lastFile(data));
export function writeLast(data: string, r: LastResult): void { writeJson(lastFile(data), r); }

const PHASES: ReadonlySet<string> = new Set(["waiting", "copying", "ready", "saving", "placing", "switched", "restored"]);
const isTime = (v: unknown) => typeof v === "string" && Number.isFinite(Date.parse(v));
const isIds = (v: unknown) => Array.isArray(v) && v.every((id) => typeof id === "string");

/** Items are switched one at a time, first to last: some switched, then at most one part-way, then the rest waiting. */
function switchedInOrder(phases: readonly string[]): boolean {
  let k = 0;
  while (k < phases.length && phases[k] === "switched") k++;
  return (k === phases.length || phases[k] !== "restored") && phases.slice(k + 1).every((p) => p === "waiting");
}

/** What's wrong with a journal, by what it says alone (no folder is looked at), or null when it holds together: every
 *  field this OS writes, each of the right kind, and each item's step where the change's state says it can be (kept:
 *  every item switched; put back: every item restored; switched: every item switched; being switched: switched first to
 *  last; being put back: restored last to first, the rest as they were). The one check for every reader: the start-up
 *  put-back, the guard and the server that settles a change (checkTxn), the pending check (changePending) and the
 *  tidy-up after a settled change (tidyAfterChanges). A journal it finds a fault in is never acted on, written over or
 *  tidied after: its marker and whatever it put aside stay. */
export function journalProblem(t: unknown): string | null {
  const j = t as Txn | null;
  if (!j || typeof j !== "object" || Array.isArray(j) || j.version !== 2 || typeof j.id !== "string" || !TXN_ID_RE.test(j.id)) return "id";
  if (typeof j.state !== "string" || !STATES.has(j.state)) return "state";
  if (j.action !== "install" && j.action !== "remove") return "action";
  if (!j.addon || typeof j.addon !== "object" || typeof j.addon.id !== "string" || !ADDON_ID_RE.test(j.addon.id) || typeof j.addon.name !== "string") return "add-on";
  if (j.addons !== undefined) {
    if (!Array.isArray(j.addons) || j.addons.length === 0 || j.addons.length > MAX_FOLDERS) return "add-ons";
    if (j.addons.some((id) => typeof id !== "string" || !ADDON_ID_RE.test(id)) || new Set(j.addons).size !== j.addons.length) return "add-ons";
  }
  if (typeof j.root !== "string" || !j.root) return "folder";
  if (j.stage !== null && (typeof j.stage !== "string" || !j.stage)) return "staged copy";
  if (!isTime(j.at) || (j.switchedAt !== null && !isTime(j.switchedAt))) return "time";
  if (!Number.isSafeInteger(j.oldPid) || j.oldPid < 0) return "server";
  const h = j.health;
  if (!h || typeof h !== "object" || (h.url !== null && typeof h.url !== "string") || (h.unit !== null && typeof h.unit !== "string")
    || !Number.isFinite(h.deadlineMs) || h.deadlineMs < 0 || !Number.isFinite(h.settleMs) || h.settleMs < 0) return "health check";
  if (!j.expect || typeof j.expect !== "object" || !isIds(j.expect.present) || !isIds(j.expect.absent)) return "add-ons to check";
  if (!Array.isArray(j.items) || j.items.length === 0 || j.items.length > MAX_ITEMS) return "items";
  for (const i of j.items) {
    if (!i || typeof i !== "object" || typeof i.live !== "string" || (i.kind !== "dir" && i.kind !== "file") || (i.area !== undefined && i.area !== "data")
      || typeof i.next !== "boolean" || typeof i.had !== "boolean" || typeof i.phase !== "string" || !PHASES.has(i.phase)) return "items";
    // a step that's only ever taken for an item with a staged part, or with a live one to put aside
    if (((i.phase === "copying" || i.phase === "ready") && !i.next) || (i.phase === "saving" && !i.had)) return "steps";
    if (i.next && j.stage === null) return "staged copy";
  }
  if (j.items.some((i) => i.area === "data") ? typeof j.dataRoot !== "string" || !j.dataRoot : j.dataRoot !== undefined) return "data folder";
  const phases = j.items.map((i) => i.phase);
  let inStep: boolean;
  switch (j.state) {
    case "prepared": inStep = j.switchedAt === null && switchedInOrder(phases); break;
    case "switched":
    case "committed": inStep = j.switchedAt !== null && phases.every((p) => p === "switched"); break;
    case "rolled_back": inStep = phases.every((p) => p === "restored"); break;
    default: {
      let k = phases.length;
      while (k > 0 && phases[k - 1] === "restored") k--;
      inStep = switchedInOrder(phases.slice(0, k));
    }
  }
  return inStep ? null : "steps";
}

/** Does a journal read, whole, as a change this OS settled: kept or put back? (journalProblem: its own word only.)
 *  Anything else in the journal's place, valid JSON or not, is never written over or tidied after. */
function settledJournal(t: unknown): t is Txn {
  return journalProblem(t) === null && SETTLED_STATES.has((t as Txn).state);
}

/** Is a change pending: being switched, waiting on its check after the restart, or part-way through being put back?
 *  Any journal that doesn't read, whole, as a settled change (kept or put back) counts as pending: one that can't be
 *  read, one in a state this OS doesn't write, one that doesn't hold together. Nothing new starts over it. */
export function changePending(data: string): boolean {
  if (!existsSync(txnFile(data))) return false;
  return !settledJournal(readTxn(data));
}

/** Is a switch waiting on its check after a restart? */
export function switchPending(data: string): boolean {
  return readTxn(data)?.state === "switched";
}

function existing(p: string): "dir" | "file" | "other" | null {
  try {
    const st = lstatSync(p);
    if (st.isSymbolicLink()) return "other";
    return st.isDirectory() ? "dir" : st.isFile() ? "file" : "other";
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The locks

const busyError = (e: any) => e?.errcode === 5 || e?.errcode === 6 || /database is locked|database is busy/i.test(String(e?.message ?? ""));

/** Take the exclusive lock on the file `file` (made if missing; never a link): an SQLite exclusive transaction, a lock
 *  the operating system keeps for this process and drops when it ends, however it ends. Two takers, in two processes or
 *  in this one, can never both have it. `waitMs`: how long to keep trying while someone holds it (a quick look by
 *  lockHeld() then never makes a taker fail). Returns its release, or null while someone else holds it. Only SQLite
 *  ever opens the file (a plain open and close of it in the holding process would drop the lock). */
export function tryLock(file: string, waitMs = 0): (() => void) | null {
  let st = null;
  try { st = lstatSync(file); } catch (e: any) { if (e?.code !== "ENOENT") throw e; }
  if (st && (st.isSymbolicLink() || !st.isFile())) throw new PlainRefusal("A lock add-on changes use isn't a plain file, so nothing was changed.");
  const db = new DatabaseSync(file, { timeout: Math.max(0, Math.floor(waitMs)) });
  try {
    db.exec("BEGIN EXCLUSIVE");
  } catch (e) {
    try { db.close(); } catch {}
    if (busyError(e)) return null;
    throw e;
  }
  if (!st) try { chmodSync(file, 0o600); } catch {}
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    try { db.exec("ROLLBACK"); } catch {}
    try { db.close(); } catch {}
  };
}

/** Is the lock on `file` held right now (by any process, this one included)? A look that takes it for a moment if it's
 *  free; one that can't tell says held. */
export function lockHeld(file: string): boolean {
  if (existing(file) === null) return false;
  let release: (() => void) | null;
  try { release = tryLock(file, 0); } catch { return true; }
  if (!release) return true;
  release();
  return false;
}

const changeLockFile = (root: string) => safeJoin(root, CHANGE_LOCK);

/** Take the change lock of the OS whose code is `root` (catalog changes, their guard, core updates). Its release, or
 *  null while someone else holds it. */
export function takeChangeLock(root: string, waitMs = 0): (() => void) | null {
  return tryLock(changeLockFile(root), waitMs);
}

/** Is the change lock held (an update, a catalog change or its guard at work)? A folder that can't be looked at safely
 *  counts as held. */
export function changeLockHeld(root: string): boolean {
  let file: string;
  try { file = changeLockFile(root); } catch { return existsSync(root); }
  return lockHeld(file);
}

// ---------------------------------------------------------------------------------------------------------------------
// The journal and the paths it names

const ALLOWED_FILES: ReadonlySet<string> = new Set([...LIST_FILES.map((f) => `addons/${f}`), `addons/${LIST_NAME}`]);
const bad = (why: string): never => { throw new Error(`The add-on change journal doesn't hold together (${why}).`); };

/** The add-on folders a change may touch: its own, or a template's add-ons. */
const folders = (txn: Txn): string[] => txn.addons ?? [txn.addon.id];
/** An item's live path (in the OS's code, or for a "data" item in its data folder; both checked by checkTxn against the
 *  caller's own), and its staged part's path inside a staged copy, followed with no link on the way. */
const liveOf = (txn: Txn, item: TxnItem) => safeJoin(item.area === "data" ? txn.dataRoot! : txn.root, item.live);
const stagedOf = (stage: string, item: TxnItem) => safeJoin(stage, item.area === "data" ? `${DATA_STAGE}/${item.live}` : item.live);

/** Does the journal hold together (journalProblem) as a change this OS could have written, for the OS whose code is
 *  `root` (resolved by the caller, never taken from the journal)? Its staged copy has to be exactly data/catalog-addons/stage/<its id>, and a change
 *  with "data" items has to name `data` itself (resolved) as its data folder. Throws if not (nothing is moved or
 *  deleted then). */
export function checkTxn(data: string, root: string, txn: Txn): void {
  const problem = journalProblem(txn);
  if (problem) bad(problem);
  let real = "";
  try { real = realpathSync(root); } catch { bad("folder"); }
  if (typeof txn.root !== "string" || txn.root !== real) bad("folder");
  try { if (existing(safeJoin(real, "addons")) !== "dir") bad("folder"); } catch { bad("folder"); }
  if (txn.stage !== null) {
    let want = "";
    try { want = join(safeJoin(realpathSync(data), STAGE_REL), txn.id); } catch { bad("staging folder"); }
    if (typeof txn.stage !== "string" || txn.stage !== want) bad("staged copy");
    const kind = existing(want);
    if (kind !== null && kind !== "dir") bad("staged copy");
  }
  if (txn.items.some((item) => item.area === "data")) {
    // the data folder: the caller's own (the one the journal sits in), never the journal's word for it
    let realData = "";
    try { realData = realpathSync(data); } catch { bad("data folder"); }
    if (typeof txn.dataRoot !== "string" || txn.dataRoot !== realData) bad("data folder");
  } else if (txn.dataRoot !== undefined) {
    bad("data folder");
  }
  const allowedDirs = new Set([...folders(txn).map((id) => `addons/${id}`), "dist"]);
  const seen = new Set<string>();
  for (const item of txn.items) {
    const key = `${item.area ?? "code"}:${item.live}`;
    if (seen.has(key)) bad("items");
    seen.add(key);
    let ok: boolean;
    if (item.area === "data") {
      const look = item.live.startsWith("skins/") ? item.live.slice("skins/".length) : "";
      ok = item.kind === "dir" ? LOOK_ID_RE.test(look) && !RESERVED_LOOKS.has(look)
        : item.kind === "file" ? DATA_FILES.has(item.live) : false;
    } else {
      ok = item.kind === "dir" ? allowedDirs.has(item.live)
        : item.kind === "file" ? ALLOWED_FILES.has(item.live) : false;
    }
    if (!ok) bad("path");
  }
}

type Paths = { live: string; incoming: string; kept: string; part: string; next: string | null };

/** The catalog's own marker in a look's folder (server/catalog.ts writes it; server/skin.ts reads it). */
const LOOK_MARKER = ".catalog-meta.json";

/** Every file in a staged look's folder (relative, "/"), checked all the way down: only plain files and folders, no
 *  link, nothing else (a socket, a pipe, a device), no hidden name but the catalog's own marker at its top. Throws (the
 *  journal "doesn't hold together") on anything else. */
function plainLook(dir: string): string[] {
  const files: string[] = [];
  const walk = (rel: string) => {
    let names: string[] = [];
    try { names = readdirSync(rel ? join(dir, rel) : dir); } catch { bad("a staged look that can't be read"); }
    for (const name of names) {
      const r = rel ? `${rel}/${name}` : name;
      if (name.startsWith(".") && r !== LOOK_MARKER) bad("something unexpected in a staged look");
      const kind = existing(join(dir, r));
      if (kind === "dir" && r !== LOOK_MARKER) walk(r);
      else if (kind === "file") files.push(r);
      else bad("a link or something unexpected in a staged look");
    }
  };
  walk("");
  return files;
}

/** Copy a staged look checked by plainLook into `dest` (made here, private), file by file: a link is never copied. */
function copyLook(from: string, dest: string): void {
  mkdirSync(dest, { mode: 0o700 });
  for (const rel of plainLook(from)) {
    const to = join(dest, ...rel.split("/"));
    mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
    copyFileSync(join(from, ...rel.split("/")), to, fsConstants.COPYFILE_EXCL);
  }
}

/** Every path each item's switch, undo or clean-up touches, worked out from the checked journal (the OS's folder it was
 *  checked against, the item's fixed path, the change's id), and what's at each checked for `step` before anything
 *  moves: never a link, never the wrong kind. Throws (nothing done) if anything's off. */
function planPaths(txn: Txn, step: "apply" | "rollback" | "commit"): Paths[] {
  return txn.items.map((item, i) => {
    let live = "";
    try { live = liveOf(txn, item); } catch { bad("a link on the way"); }
    const dir = dirname(live);
    const incoming = join(dir, `${SWAP_PREFIX}${txn.id}-${i}-in`);
    const kept = join(dir, `${SWAP_PREFIX}${txn.id}-${i}-old`);
    const part = `${kept}.part`;
    // the staged part only matters to the switch itself (an undo or a clean-up never reads it, and it's gone after)
    let next: string | null = null;
    if (item.next && step === "apply") try { next = stagedOf(txn.stage!, item); } catch { bad("a link in the staged copy"); }
    const at = (p: string, ...ok: (string | null)[]) => { if (!ok.includes(existing(p))) bad("something unexpected where the change goes"); };
    if (step === "apply") {
      at(live, item.had ? item.kind : null);
      at(incoming, null); at(kept, null); at(part, null);
      if (next) at(next, item.kind);
      // a staged look: plain files and folders only, all the way down
      if (next && item.area === "data" && item.kind === "dir") plainLook(next);
    } else {
      at(live, item.kind, null);
      at(incoming, item.kind, null); at(kept, item.kind, null); at(part, "file", null);
    }
    return { live, incoming, kept, part, next };
  });
}

const markerPath = (root: string) => safeJoin(root, PENDING_MARKER);
function writeMarker(root: string, id: string): void {
  const f = markerPath(root);
  const tmp = `${f}.${process.pid}-${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, `${id}\n`, { mode: 0o644 });
  renameSync(tmp, f);
}
function clearMarker(root: string, id: string): void {
  try {
    const f = markerPath(root);
    if (readFileSync(f, "utf8").trim() === id) rmSync(f, { force: true });
  } catch {}
}

/** On a server's start: what this OS's last change left behind once it's settled (kept or put back) goes, its pending
 *  marker and anything it put aside, and only its own (another OS's change in the same folder is never touched); never
 *  while someone holds the change lock (they tidy their own), and never after a journal that doesn't read, whole, as
 *  settled. */
export function tidyAfterChanges(root: string, data: string): void {
  if (!settledJournal(readTxn(data))) return;
  let real: string;
  try { real = realpathSync(root); } catch { return; }
  let release: (() => void) | null = null;
  try { release = takeChangeLock(real); } catch {}
  if (!release) return;
  try {
    // read again, inside the lock: what's tidied is what the journal says now, and only once it checks out
    const txn = readTxn(data);
    if (!settledJournal(txn) || txn.root !== real) return;
    clearMarker(real, txn.id);
    const mine = `${SWAP_PREFIX}${txn.id}-`;
    const places: [string, string][] = [[real, "."], [real, "addons"]];
    // a template's data items were swapped beside themselves in the data folder (only this OS's own)
    if (Array.isArray(txn.items) && txn.items.some((i) => i?.area === "data")) {
      let realData = "";
      try { realData = realpathSync(data); } catch {}
      if (realData && txn.dataRoot === realData) places.push([realData, "."], [realData, "skins"]);
    }
    for (const [base, rel] of places) {
      let dir: string;
      let names: string[];
      try {
        dir = rel === "." ? base : safeJoin(base, rel);
        names = readdirSync(dir);
      } catch {
        continue;
      }
      for (const n of names) if (n.startsWith(mine)) try { rmSync(join(dir, n), { recursive: true, force: true }); } catch {}
    }
  } finally {
    release();
  }
}

export type NewTxn = Omit<Txn, "version" | "id" | "state" | "at" | "switchedAt" | "items" | "dataRoot"> & {
  /** `next` for a "data" item is staged at <stage>/.catalog-data/<live> */
  items: { live: string; kind: "dir" | "file"; next: string | null; area?: "data" }[];
};

/** Write down a change (nothing in the OS moves yet): the journal, then the pending marker. `spec.root` is the OS's code
 *  as the caller resolved it. The staged copy has to be a folder right inside this OS's private staging folder, holding
 *  every staged part; it's renamed to stage/<the change's id>, bound to it from then on. Every live path has to be a
 *  plain folder or file, or absent, reached without a link. The caller holds the change lock. */
export function prepareTxn(data: string, spec: NewTxn): Txn {
  if (changePending(data)) throw new PlainRefusal("Your last add-on change is still being checked or put back, so nothing was changed.");
  const stages = ensurePrivateDir(data, STAGE_REL);
  const root = realpathSync(spec.root);
  const id = `${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${randomUUID().slice(0, 8)}`;
  let given: string | null = null;
  if (spec.stage) {
    try { given = realpathSync(spec.stage); } catch {}
    if (!given || dirname(given) !== stages || existing(given) !== "dir") throw new PlainRefusal("The checked copy isn't in this OS's private staging folder, so nothing was changed.");
  }
  const hasData = spec.items.some((i) => i.area === "data");
  const txn: Txn = {
    version: 2, id, action: spec.action, addon: spec.addon, ...(spec.addons ? { addons: [...spec.addons] } : {}), root,
    ...(hasData ? { dataRoot: realpathSync(data) } : {}), stage: given ? join(stages, id) : null, state: "prepared",
    at: new Date().toISOString(), switchedAt: null, oldPid: spec.oldPid, health: spec.health, expect: spec.expect,
    items: spec.items.map((i) => ({ live: i.live, ...(i.area === "data" ? { area: "data" as const } : {}), kind: i.kind, next: i.next !== null, had: false, phase: "waiting" as const })),
  };
  checkTxn(data, root, txn);
  spec.items.forEach((s, n) => {
    const item = txn.items[n];
    if (s.next !== null) {
      let want = "";
      let got = "";
      try { want = stagedOf(given!, item); got = realpathSync(s.next); } catch {}
      if (!want || got !== want || existing(want) !== item.kind) throw new PlainRefusal("The checked copy is missing a part, so nothing was changed.");
    }
    const kind = existing(liveOf(txn, item));
    if (kind === "other" || (kind && kind !== item.kind)) {
      throw new PlainRefusal(item.area === "data"
        ? `Something in your OS's data folder isn't a plain ${item.kind === "dir" ? "folder" : "file"} where the change goes, so nothing was changed.`
        : `Something in your OS's folder isn't a plain ${item.kind === "dir" ? "folder" : "file"} where the add-on change goes, so nothing was changed.`);
    }
    item.had = !!kind;
  });
  if (given) renameSync(given, txn.stage!);
  rmSync(bootFile(data), { force: true });
  writeJson(txnFile(data), txn);
  writeMarker(root, id);
  return txn;
}

/** Thrown by a test's hook to stop as if the process died there: the journal stays as it was, for recovery. */
export class SimulatedStop extends Error {}

export type ApplyOptions = {
  /** called after each step's work is done (tests: throw SimulatedStop to stop there, any other error to fail there) */
  after?: (item: number, phase: ItemPhase) => void;
};

/** Switch every item of a freshly prepared change of the OS whose code is `root`, journaling each step first (see the
 *  top of this file). Every path is checked before the first move. A step that fails puts back everything and throws.
 *  On success the change is "switched" (waiting on its check). The caller holds the change lock. */
export function applyTxn(data: string, root: string, txn: Txn, opts: ApplyOptions = {}): Txn {
  checkTxn(data, root, txn);
  if (txn.state !== "prepared" || txn.items.some((i) => i.phase !== "waiting")) throw new Error("Only a freshly prepared change can be switched.");
  let paths: Paths[];
  try {
    paths = planPaths(txn, "apply");
  } catch (e) {
    // nothing has moved: the change is settled as put back (its marker and staged copy go), then refused
    try { rollbackTxn(data, root, txn); } catch {}
    throw e;
  }
  const step = (i: number, phase: ItemPhase, work: () => void) => {
    txn.items[i].phase = phase;
    writeJson(txnFile(data), txn);
    work();
    opts.after?.(i, phase);
  };
  try {
    txn.items.forEach((item, i) => {
      const { live, incoming, kept, part, next } = paths[i];
      if (next) {
        step(i, "copying", () => {
          // a template's first look: its looks folder is made (private, like the rest of the data folder) right before
          // the look comes in; planPaths has checked there's no link on the way to it
          if (item.area === "data") mkdirSync(dirname(live), { recursive: true, mode: 0o700 });
          if (item.kind === "dir" && item.area === "data") copyLook(next, incoming);
          else if (item.kind === "dir") cpSync(next, incoming, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
          else copyFileSync(next, incoming);
        });
        step(i, "ready", () => {});
      }
      if (item.had) {
        step(i, "saving", () => {
          if (item.kind === "dir") renameSync(live, kept);
          else { copyFileSync(live, part); renameSync(part, kept); }
        });
      }
      step(i, "placing", () => {
        if (next) renameSync(incoming, live);
        else if (item.had && item.kind === "file") rmSync(live, { force: true });
      });
      step(i, "switched", () => {});
    });
  } catch (e) {
    if (e instanceof SimulatedStop) throw e;
    rollbackTxn(data, root, txn);
    throw e;
  }
  txn.state = "switched";
  txn.switchedAt = new Date().toISOString();
  writeJson(txnFile(data), txn);
  return txn;
}

/** Put back every item of a change of the OS whose code is `root`, newest first, from what the journal says was done;
 *  every path is checked first. Safe to run again after a stop part-way. `keepMarker`: leave the pending marker for the
 *  caller to clear once the restart that follows is done. The caller holds the change lock. */
export function rollbackTxn(data: string, root: string, txn: Txn, opts: { keepMarker?: boolean } = {}): Txn {
  checkTxn(data, root, txn);
  const paths = planPaths(txn, "rollback");
  txn.state = "rolling_back";
  writeJson(txnFile(data), txn);
  for (let i = txn.items.length - 1; i >= 0; i--) {
    const item = txn.items[i];
    if (item.phase === "restored") continue;
    const { live, incoming, kept, part } = paths[i];
    const keptThere = existing(kept) !== null;
    // from "placing" on, whatever is at the live path is the change's own (the live one was put aside first)
    const ours = item.phase === "placing" || item.phase === "switched";
    if (keptThere) {
      if (item.kind === "dir" && existing(live)) rmSync(live, { recursive: true, force: true });
      renameSync(kept, live);
    } else if (!item.had && ours && existing(live)) {
      rmSync(live, { recursive: true, force: true });
    }
    rmSync(incoming, { recursive: true, force: true });
    rmSync(part, { force: true });
    item.phase = "restored";
    writeJson(txnFile(data), txn);
  }
  txn.state = "rolled_back";
  writeJson(txnFile(data), txn);
  if (!opts.keepMarker) clearMarker(txn.root, txn.id);
  if (txn.stage) try { rmSync(txn.stage, { recursive: true, force: true }); } catch {}
  rmSync(bootFile(data), { force: true });
  return txn;
}

/** Keep a switched change: what was put aside, the staged copy and the boot stamp go. The caller holds the change lock. */
export function commitTxn(data: string, root: string, txn: Txn): Txn {
  checkTxn(data, root, txn);
  if (txn.state !== "switched") throw new Error("Only a switched change can be kept.");
  const paths = planPaths(txn, "commit");
  txn.state = "committed";
  writeJson(txnFile(data), txn);
  for (const p of paths) for (const q of [p.kept, p.incoming, p.part]) try { rmSync(q, { recursive: true, force: true }); } catch {}
  if (txn.stage) try { rmSync(txn.stage, { recursive: true, force: true }); } catch {}
  rmSync(bootFile(data), { force: true });
  clearMarker(txn.root, txn.id);
  return txn;
}

/** Called by a server as it loads (server/catalog.ts): with a switch waiting on its check, it notes which add-ons this
 *  process has, for the guard. Does nothing otherwise. */
export function noteBoot(data: string, loaded: readonly string[]): void {
  const txn = readTxn(data);
  if (txn?.state !== "switched" || txn.oldPid === process.pid) return;
  try { writeJson(bootFile(data), { txn: txn.id, pid: process.pid, at: new Date().toISOString(), addons: [...new Set(loaded)].sort() }); } catch {}
}

// ---------------------------------------------------------------------------------------------------------------------
// The guard

export type GuardDeps = {
  /** the HTTP status an address answers with, or null for no answer */
  probe: (url: string) => Promise<number | null>;
  alive: (pid: number) => boolean;
  /** restart the OS's service; false when there's no way to */
  restart: (unit: string | null) => Promise<boolean>;
  sleep: (ms: number) => Promise<void>;
  /** milliseconds since 1970 (compared with the journal's times) */
  now: () => number;
};

/** Where the guard asks whether the server answers, from its configured host and port: an "any address" host is asked
 *  on the matching loopback (0.0.0.0 → 127.0.0.1, :: → ::1), any other host (localhost, ::1, 127.0.0.1…) as written. */
export function healthUrlFor(host: unknown, port: number): string {
  let h = String(host ?? "").trim();
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1);
  const name = !h || h === "0.0.0.0" ? "127.0.0.1" : h === "::" ? "[::1]" : h.includes(":") ? `[${h}]` : h;
  return `http://${name}:${port}/os/login`;
}

export function probeHttp(url: string, timeoutMs = 5_000): Promise<number | null> {
  return new Promise((resolvePromise) => {
    let u: URL;
    try { u = new URL(url); } catch { resolvePromise(null); return; }
    if (u.protocol !== "http:") { resolvePromise(null); return; }
    const req = httpRequest(u, { method: "GET", agent: false, timeout: timeoutMs, headers: { "user-agent": "bwos-catalog-guard" } }, (res) => {
      res.resume();
      resolvePromise(res.statusCode ?? null);
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolvePromise(null));
    req.end();
  });
}

export function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e: any) { return e?.code === "EPERM"; }
}

export function restartUnit(unit: string | null): Promise<boolean> {
  if (!unit || process.platform !== "linux" || !/^[A-Za-z0-9@._-]{1,100}$/.test(unit)) return Promise.resolve(false);
  return new Promise((resolvePromise) => {
    const child = spawn("systemctl", ["--user", "restart", unit], { stdio: "ignore", env: childEnv({ groups: ["desktop"] }) });
    const t = setTimeout(() => { child.kill("SIGKILL"); resolvePromise(false); }, 60_000);
    child.on("error", () => { clearTimeout(t); resolvePromise(false); });
    child.on("close", (code) => { clearTimeout(t); resolvePromise(code === 0); });
  });
}

export const realGuardDeps: GuardDeps = {
  probe: (url) => probeHttp(url),
  alive: pidAlive,
  restart: restartUnit,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
};

/** Is a guard watching change `txnId`: it holds the guard's lock and says it's that change's (server/catalog.ts waits
 *  for its guard to show up here before it switches anything). */
export function guardRunning(data: string, txnId: string, alive: (pid: number) => boolean = pidAlive): boolean {
  let pid = 0;
  let id = "";
  try {
    const [p, t] = readFileSync(guardPidFile(data), "utf8").trim().split(/\s+/);
    pid = Number.parseInt(p, 10) || 0;
    id = t ?? "";
  } catch {
    return false;
  }
  return id === txnId && pid > 0 && pid !== process.pid && alive(pid) && lockHeld(guardLockFile(data));
}

type Boot = { txn: string; pid: number; at: string; addons: string[] };

const answered = (code: number | null) => code !== null && code < 500;

/** Is the new server up with the add-ons it should have? */
async function upAndRight(data: string, txn: Txn, deps: GuardDeps): Promise<{ up: boolean; pid: number | null; wrongAddons: boolean }> {
  const boot = readJson<Boot>(bootFile(data));
  if (!boot || boot.txn !== txn.id || boot.pid === txn.oldPid || !deps.alive(boot.pid)) return { up: false, pid: null, wrongAddons: false };
  const loaded = new Set(Array.isArray(boot.addons) ? boot.addons : []);
  const wrongAddons = txn.expect.present.some((id) => !loaded.has(id)) || txn.expect.absent.some((id) => loaded.has(id));
  if (wrongAddons) return { up: false, pid: boot.pid, wrongAddons };
  if (txn.health.url && !answered(await deps.probe(txn.health.url))) return { up: false, pid: boot.pid, wrongAddons: false };
  return { up: true, pid: boot.pid, wrongAddons: false };
}

const what = (txn: Txn) => (txn.action === "install" ? `Installing ${txn.addon.name}` : `Removing ${txn.addon.name}`);

/** Put a change back and restart the OS on what it had, holding the change lock (the caller's) and the pending marker
 *  until the restart is done, so no update runs over it; the plain-words result goes in last.json. */
async function putBack(data: string, root: string, txn: Txn, deps: GuardDeps, why: string, restart: boolean): Promise<"rolled_back"> {
  rollbackTxn(data, root, txn, { keepMarker: true });
  const restarted = restart && (await deps.restart(txn.health.unit));
  let back = false;
  if (restarted && txn.health.url) {
    const until = deps.now() + txn.health.deadlineMs;
    while (deps.now() < until) {
      if (answered(await deps.probe(txn.health.url))) { back = true; break; }
      await deps.sleep(1_000);
    }
  }
  clearMarker(txn.root, txn.id);
  const after = !restart
    ? "Everything was put back the way it was."
    : back
      ? "Everything was put back the way it was, and your OS is running its previous version."
      : restarted
        ? "Everything was put back the way it was. Your OS is restarting on its previous version."
        : "Everything was put back the way it was. Start your OS again and it will run its previous version.";
  writeLast(data, { state: "rolled_back", action: txn.action, addon: txn.addon, at: new Date(deps.now()).toISOString(), message: `${what(txn)} was undone because ${why}. ${after}` });
  return "rolled_back";
}

/** Watch change `expectedId` (or whichever is pending) of the OS whose code is `root` through its switch and restart:
 *  keep it when the new server comes up healthy with the right add-ons before its time is up, put everything back (and
 *  restart on it) when it doesn't, and put back one that was interrupted. Takes the guard's lock before it reads
 *  anything (one guard at a time), then waits for the change lock (the server holds it through the switch) and holds it
 *  to the end; nothing is kept or put back without both, and the journal is read again inside them right before. */
export async function superviseTxn(data: string, root: string, deps: GuardDeps = realGuardDeps, expectedId: string | null = null): Promise<"committed" | "rolled_back" | "skipped"> {
  let guard: (() => void) | null = null;
  let own = "";
  try {
    own = ensurePrivateDir(data, "catalog-addons");
    guard = tryLock(guardLockFile(data), 1_000);
  } catch {
    return "skipped";
  }
  if (!guard) return "skipped";
  let change: (() => void) | null = null;
  try {
    const read = (): Txn | null => {
      const t = readTxn(data);
      if (!t || (expectedId !== null && t.id !== expectedId)) return null;
      checkTxn(data, root, t);
      return PENDING_STATES.has(t.state) ? t : null;
    };
    // the journal is checked first: a guard with nothing of its own to watch writes nothing
    let txn: Txn | null;
    try { txn = read(); } catch { return "skipped"; }
    if (!txn) return "skipped";
    // then it says which change it watches (server/catalog.ts waits to see it): written whole to a file only this
    // process made (never one that was there, a link or anything else), renamed into place in the checked folder
    try {
      const tmp = join(own, `.guard.pid.${process.pid}-${randomUUID().slice(0, 8)}.tmp`);
      writeFileSync(tmp, `${process.pid} ${txn.id}\n`, { mode: 0o600, flag: "wx" });
      renameSync(tmp, join(own, "guard.pid"));
    } catch {}
    // started before the switch (server/catalog.ts starts it first): the server holds the change lock until its switch
    // is done, or until it's gone; nothing is done without it, and after the apply window this guard gives up
    const giveUp = deps.now() + APPLY_WINDOW_MS;
    for (;;) {
      try { change = takeChangeLock(root); } catch { return "skipped"; }
      if (change) break;
      if (deps.now() > giveUp) return "skipped";
      await deps.sleep(250);
      try { txn = read(); } catch { return "skipped"; }
      if (!txn) return "skipped";
    }
    // inside both locks: read again
    try { txn = read(); } catch { return "skipped"; }
    if (!txn) return "skipped";
    if (txn.state !== "switched") {
      // the server let go without finishing its switch, or died part-way: put back; restarted only if a server since
      // may have loaded part of it (the one that made it is gone)
      return await putBack(data, root, txn, deps, "it was stopped part-way", !deps.alive(txn.oldPid));
    }
    if (!txn.switchedAt) return "skipped";
    const deadline = Date.parse(txn.switchedAt) + txn.health.deadlineMs;
    if (!Number.isFinite(deadline)) return "skipped";
    while (deps.alive(txn.oldPid) && deps.now() < deadline) await deps.sleep(250);
    let healthy = false;
    let wrongAddons = false;
    while (deps.now() < deadline) {
      const first = await upAndRight(data, txn, deps);
      wrongAddons = first.wrongAddons;
      if (wrongAddons) break;
      if (first.up) {
        await deps.sleep(txn.health.settleMs);
        const again = await upAndRight(data, txn, deps);
        if (again.up && again.pid === first.pid && deps.now() <= deadline) { healthy = true; break; }
        wrongAddons = again.wrongAddons;
        if (wrongAddons) break;
      }
      await deps.sleep(500);
    }
    // right before keeping or putting back: still this switched change?
    let current: Txn | null;
    try { current = read(); } catch { return "skipped"; }
    if (!current || current.state !== "switched" || current.switchedAt !== txn.switchedAt) return "skipped";
    if (healthy && deps.now() <= deadline) {
      commitTxn(data, root, current);
      writeLast(data, {
        state: "ok", action: current.action, addon: current.addon, at: new Date(deps.now()).toISOString(),
        message: current.action === "install" ? `${current.addon.name} is installed and your OS started cleanly with it.` : `${current.addon.name} was removed and your OS started cleanly without it.`,
      });
      return "committed";
    }
    const why = wrongAddons ? "your OS started without loading the add-ons it should have" : "your OS didn't start cleanly in time afterwards";
    return await putBack(data, root, current, deps, why, true);
  } finally {
    change?.();
    try { if (readFileSync(guardPidFile(data), "utf8").startsWith(`${process.pid} `)) rmSync(guardPidFile(data), { force: true }); } catch {}
    guard();
  }
}

/** A template's change of the OS's data alone (its look and switches, no add-on, no restart): nothing watches it after
 *  its switch, so one left "switched" was never taken up and kept by the server that made it. */
const dataOnly = (txn: Txn) => txn.items.every((i) => i.area === "data") && txn.health.url === null;

/** Put back a change of the OS whose code is `root` that was interrupted before its switch finished ("prepared") or
 *  part-way through being put back ("rolling_back"), or a change of data alone left "switched", for a caller that holds
 *  the change lock (so whoever made it has let go: it died). Any other switched one is the guard's ("waiting"). A
 *  journal that doesn't read as settled and doesn't hold together is never acted on (it throws). */
export function recoverLocked(data: string, root: string): "none" | "recovered" | "waiting" {
  if (!existsSync(txnFile(data))) return "none";
  const txn = readTxn(data);
  if (!txn) bad("unreadable");
  const problem = journalProblem(txn);
  if (problem) bad(problem);
  if (SETTLED_STATES.has(txn!.state)) return "none";
  checkTxn(data, root, txn!);
  if (txn!.state === "switched" && !dataOnly(txn!)) return "waiting";
  rollbackTxn(data, root, txn!);
  writeLast(data, { state: "rolled_back", action: txn!.action, addon: txn!.addon, at: new Date().toISOString(), message: `${what(txn!)} was stopped part-way, so everything was put back the way it was.` });
  return "recovered";
}

/** How long the start-up put-back waits for the change lock while someone else has it (a guard or an update finishing
 *  a step), before it gives up ("busy"). */
export const RECOVER_WAIT_MS = 5_000;

/** recoverLocked, taking the change lock first: waits up to `waitMs` while someone else holds it (a guard or an update
 *  at work), then "busy". A change settled (kept or put back), or switched and waiting on its guard's check, needs no
 *  put-back and no lock (the guard holds the lock while it watches the restart this start may be). */
export function recoverInterrupted(data: string, root: string, waitMs = 0): "none" | "recovered" | "waiting" | "busy" {
  if (!existsSync(txnFile(data))) return "none";
  const seen = readTxn(data);
  if (journalProblem(seen) === null) {
    if (SETTLED_STATES.has(seen!.state)) return "none";
    if (seen!.state === "switched" && !dataOnly(seen!)) return "waiting";
  }
  const release = takeChangeLock(root, waitMs);
  if (!release) return "busy";
  try {
    return recoverLocked(data, root);
  } finally {
    release();
  }
}
