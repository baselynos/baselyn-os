// Family → Kitchen (AGENTS.md §6t, docs/FAMILY-KITCHEN.md; the rules are src/lib/kitchen.ts): the week's dinners, the
// shopping list, the house, the fridge clean-out and the food budget, kept in data/kitchen.json (600; only this file
// writes it). No agent and no model makes or changes anything here: every change is one person's, through apply().
// - Who: the owner, or a family sign-in (Kira, server/people.ts), with the same powers, except the import, which is
//   the owner's. An agent key gets nothing on these routes (403). The one agent door is the household agent's look
//   (server/kitchen-agent.ts, through look() below), which reads and never writes.
// - Every read and change first runs ensure() with what the Family calendar says (family.familyBusy, cached a minute):
//   the weeks, the next shopping day, and each week's first draft, made once. The calendar read is the one wait: after
//   it, loading the file, ensure(), the change and saving run as one step with nothing awaited between them (step()),
//   so two requests at once never work on two copies of the store and lose one's change.
// - A kitchen.json that's there but can't be read (not JSON, not a Kitchen store, a version this code doesn't know, or one
//   that parses but whose parts aren't all the right kind: storeFrom checks it whole) is
//   never written over: every read and change is refused in plain words (503, UNREADABLE) and the file stays as it
//   is. Only a file that isn't there at all starts a fresh, empty kitchen.
// - One weekly note (the `family-kitchen` loop): the evening before the shopping day, from the hour in the settings
//   (6 PM unless changed), through notify().
// - A family copy (Kira OS, server/family-sync.ts): forCopy() is what it's sent with the month, and each change she
//   made there comes back through act() as her family sign-in ({ name, role: "family" }, the name from the sync key),
//   run once however often it's pulled (`copied`, saved with the change). On the copy itself this file's routes are
//   server/kitchen-copy.ts's.
// - The phone page (server/app-line/pages/kitchen.ts) reads through peek() (nothing read from the calendar, nothing
//   written) and acts through act() as the owner, both behind server/kitchen-side.ts.
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { config, DATA } from "./config.ts";
import * as features from "./features.ts";
import * as timers from "./timers.ts";
import * as people from "./people.ts";
import { familyBusy, familyBusyCached } from "./family.ts";
import { notify } from "./notify.ts";
import { addDays, dayOf } from "../src/lib/family.ts";
import * as copySide from "./kitchen-copy.ts";
import { OWNER } from "./instance.ts";
import { redact } from "./redact.ts";
import { currentGeneration, fetchPicture, keptPicture, lookupName, lookupProduct, lookupState, newGeneration, quietPictures, roomFor } from "./kitchen-lookup.ts";
import * as cuts from "./kitchen-cuts.ts";
import * as pics from "./kitchen-pics.ts";
import { cutsHere, removeBg } from "./image-tools.ts";
import { publicError } from "./kitchen-errors.ts";
import {
  ACTION_KINDS, apply, codeOf, KV_R4, madeWhen, waitOf, ensure, MAX, PLACES, idsIn, importDishes, KitchenError, noteDue, NOTE_TITLE, own, seededIds, slimStore, storeFrom, STORE_V, UNREADABLE, UNSAVED, upcoming, view, emptyStore,
  type Action, type CalRead, type KitchenView, type Store, type Who,
} from "../src/lib/kitchen.ts";

type Handler = (req: IncomingMessage, res: ServerResponse, url: URL, params: string[]) => unknown;
type Kit = { on: (method: string, pattern: string, h: Handler) => void; json: (res: ServerResponse, code: number, body: unknown) => void; body: (req: IncomingMessage, max?: number) => Promise<any> };

const TZ = config.jot.timezone;
const FILE = join(DATA, "kitchen.json");
export const OWNER_WHO: Who = { name: "owner", role: "owner" };
const COPIED_KEEP = 3000; // the copy's changes remembered as run (a few months of a busy kitchen)
const newId = () => randomBytes(5).toString("hex");
// tests move the clock (BWOS_KITCHEN_NOW: an instant); everything here reads it through now()
const now = () => (process.env.NODE_ENV === "test" && process.env.BWOS_KITCHEN_NOW ? Date.parse(process.env.BWOS_KITCHEN_NOW) : Date.now());
// BWOS_KITCHEN_TICK_MS: a test's own pace for the weekly-note loop (its first pass and every one after)
const TEST_TICK = process.env.NODE_ENV === "test" && Number(process.env.BWOS_KITCHEN_TICK_MS) > 0 ? Number(process.env.BWOS_KITCHEN_TICK_MS) : 0;
const TICK_EVERY = TEST_TICK || 5 * 60_000;

// ── the store ──────────────────────────────────────────
let said = 0; // the journal hears about an unreadable file once an hour, without what's in it
function load(): Store {
  let text: string;
  try { text = readFileSync(FILE, "utf8"); }
  catch (e) { if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return emptyStore(); return unreadable("couldn't be read"); }
  let s: Store | null = null;
  try { s = storeFrom(JSON.parse(text), TZ); } catch { /* not JSON */ }
  return s ?? unreadable("isn't a Kitchen store this OS knows");
}
function unreadable(why: string): never {
  if (Date.now() - said > 3_600_000) { said = Date.now(); console.error(`kitchen: data/kitchen.json ${why}; it was left as it is and nothing was changed`); }
  throw new KitchenError(503, UNREADABLE);
}
/** Written whole or not at all. One that can't be written (a full disk, a folder it can't write) is refused in plain
 *  words to whoever made the change (UNSAVED, 503); what went wrong goes to the journal, never to them. */
function save(s: Store) {
  // never write a kitchen this code could not read back: the change is refused and the file stays as it was (a rule
  // that left the store in a shape storeFrom turns away would otherwise lock Kitchen until someone mended the file)
  if (!storeFrom(JSON.parse(JSON.stringify(s)), TZ)) {
    console.error("kitchen: a change would have left data/kitchen.json unreadable; it was refused and nothing was changed");
    throw new KitchenError(503, UNSAVED);
  }
  try {
    mkdirSync(DATA, { recursive: true });
    const tmp = `${FILE}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, FILE);
  } catch (e) {
    console.error(`kitchen: data/kitchen.json couldn't be saved (${redact(String((e as Error)?.message ?? e)).slice(0, 200)}); nothing was changed`);
    throw new KitchenError(503, UNSAVED);
  }
  for (const f of listeners) f();
}
// something in Kitchen changed (a family copy hears about it a moment after: server/family-sync.ts)
const listeners = new Set<() => void>();
export const onChange = (f: () => void) => { listeners.add(f); };

/** What the Family calendar says around the next few weeks' shopping days (null: it couldn't be read). */
async function calendar(today: string): Promise<CalRead> {
  const busy = await familyBusy(addDays(today, -1), addDays(today, 24));
  return busy ? { busy } : null;
}
type At = { s: Store; today: string; t: number };
/** What a step's work says: its answer, whether to save, and what happens only once the save went through (`after`, run
 *  straight after it with nothing awaited between: the lookup switch's generation, final fix pass). `leave`: nothing was
 *  changed and the file stays byte for byte, what the scheduled rules made included (the next read makes it again). */
type Out<T> = { value: T; save: boolean; leave?: true; after?: () => void };
/** One read or change of the store: the calendar read first (the only wait), then, in one go with nothing awaited:
 *  load the file, bring it up to today (weeks, the next shopping day, the drafts; saved if that changed anything),
 *  run `fn` on it, and save what it changed (`save: true`). A change that's refused (fn throws) saves nothing of its
 *  own. Every read and every writer goes through here or stepNow(). */
async function step<T>(fn: (at: At) => Out<T>): Promise<T> {
  const cal = await calendar(dayOf(now(), TZ));
  const t = now(), today = dayOf(t, TZ);
  const s = load();
  // the scheduled rules and the change are worked out in memory, and what they made is written once, after the page
  // was worked out too (review M16: nothing is written before something that could still fail). A refused change
  // still keeps what the scheduled rules did (from a copy taken before the change touched anything).
  const ensured = ensure(s, today, t, cal, TZ), base = ensured ? structuredClone(s) : null;
  let out: Out<T>;
  try { out = fn({ s, today, t }); }
  catch (e) { if (base) save(base); throw e; }
  if (!out.leave && (out.save || ensured)) save(s);
  out.after?.();
  return out.value;
}
/** The same without the calendar read (the weekly note's mark): load, change, save, nothing awaited. */
function stepNow(fn: (s: Store) => boolean) {
  const s = load();
  if (fn(s)) save(s);
}

/** The owner's OS's looking up of the barcodes waiting (round three; fix 1: a small worker in the background): how the
 *  last run went, and how many are still being looked up now. Shown for an hour. */
// family: scans of a family sign-in or copy that wait for the next hour because the family's share of it is used up
let lastAsk: { at: string; named: number; wait: number; limited: boolean; going: number; family?: number } | null = null;
const withAsk = (v: KitchenView, extra: string[] = []): KitchenView => cuts.withPictures(lastAsk && (lastAsk.going || Date.now() - Date.parse(lastAsk.at) < 3_600_000) ? { ...v, asked: { ...lastAsk, wait: lastAsk.going ? lastAsk.wait : v.unnamed.length } } : v, extra);
/** What the Kitchen screen shows (the owner's, a family sign-in's). */
export async function read(): Promise<KitchenView> {
  return step(({ s, today }) => ({ value: withAsk(view(s, today, TZ)), save: false }));
}
/** The page as it stands, for a look that may change nothing (the phone): no calendar read, nothing saved. The weeks are
 *  as the last read or the five-minute loop left them. */
export function peek(): KitchenView {
  const t = now();
  return withAsk(view(load(), dayOf(t, TZ), TZ));
}
/** The page as it stands right now, for the household agent's look (server/kitchen-agent.ts): the same ensure() as a
 *  person's read, but only on the copy of the store load() hands back, in memory, and never saved. No step(), no save(),
 *  no listener told, nothing looked up, no note sent: a kitchen with no weeks yet, or one last opened days ago, is
 *  worked out here as the screen would show it and the file stays byte for byte. The calendar is only what's already
 *  here from the screen's or the loop's last read (review 11-29: a look never starts the helper or reaches Google);
 *  with nothing here it's worked out as with no calendar, and `calendarUnread` says so. */
export function look(): { view: KitchenView; calendarUnread: boolean } {
  const t = now(), today = dayOf(t, TZ);
  const busy = familyBusyCached(addDays(today, -1), addDays(today, 24));
  const s = load(); // (a fresh object from the file every time: what ensure() does to it goes nowhere)
  ensure(s, today, t, busy ? { busy } : null, TZ);
  return { view: view(s, today, TZ), calendarUnread: busy === undefined };
}
/** A change made on a family copy, as it comes back: `once` names it ("<person>:<change id>"), `seed` is its id, which
 *  the ids it makes are worked out from (the same ones the copy showed). */
// kv: the envelope it came in (src/lib/kitchen.ts KV_R4): one older than round four's runs by the older rules, exactly
// as the copy that sent it showed it
export type FromCopy = { once: string; seed: string; at?: string; kv?: number };
/** Has this family copy's change already run here (its receipt, saved with the change itself)? Read straight from the
 *  file, so a change pulled again is known before anything else about it is checked. */
export function ran(once: string): boolean {
  return !!own(load().copied, once);
}
/** One person's change (the screen's buttons, the phone page, and a family copy's changes as that person). */
type Done = { ok: true; note?: string; id?: string; already?: boolean; unknown?: true; open?: string; found?: string; waiting?: string; wait?: string; did?: unknown; view: KitchenView };
// the scans scan() hands act() with a looked-up name (nothing else may carry one), each with the switch's generation it
// was asked under; and the lookup worker's own results (unnamed.found, never a request's)
const scanning = new WeakMap<object, number>();
const inside = new WeakSet<object>();
/** The lookup switch's generation: it goes up every time the switch changes, so a name asked for before an off and on
 *  again is never saved (fix 1, Sol H4). Checked inside the one step that saves it. */
let lookupGen = 0;
export async function act(a: Action, who: Who, from?: FromCopy): Promise<Done> {
  if (!a || typeof a !== "object" || !((ACTION_KINDS as readonly string[]).includes((a as Action).kind) || inside.has(a))) throw new KitchenError(400, "That isn't something Kitchen does.");
  // an outside name for a barcode is this server's own lookup's (scan() above), never what a request or a copy says
  if (a.kind === "scan" && "found" in a && !scanning.has(a)) { const { found: _drop, ...rest } = a; a = rest; }
  const asked = a.kind === "scan" ? scanning.get(a) : undefined;
  return step<Done>(({ s, today, t }) => {
    // a looked-up name stands only if the switch is still on and hasn't been turned off and on since it was asked
    if (a.kind === "scan" && a.found !== undefined && (!s.settings.lookup || asked !== lookupGen)) { const { found: _drop, ...rest } = a; a = rest; }
    if (a.kind === "unnamed.found" && (a as { gen?: number }).gen !== lookupGen) throw new KitchenError(409, "The barcode lookup was switched off and on since.");
    const wasOn = s.settings.lookup;
    // a change from a copy that's already been run (pulled again after a pass stopped halfway) is run once
    if (from && own(s.copied, from.once)) return { value: { ok: true as const, already: true, view: view(s, today, TZ) }, save: false };
    let ids = newId;
    if (from) {
      // the ids the copy already showed; one that's taken here refuses the change, so nothing that names it later can
      // land on the wrong thing
      const seeded = seededIds(from.seed), taken = idsIn(s);
      ids = () => {
        const id = seeded();
        if (taken.has(id)) throw new KitchenError(409, `That clashed with something already on ${OWNER}'s OS, so it wasn't saved. Make the change again.`);
        return id;
      };
    }
    // (when her change was made, on the kitchen's own clock: its age, so the two OSes' clocks needn't agree)
    const madeAt = from?.at !== undefined && Number.isFinite(Date.parse(from.at)) ? { madeAt: t - Math.max(0, Date.now() - Date.parse(from.at)) } : {};
    // (and by the clock, for the order of renames: the last rename is the one made last: fix pass 1, S-H4)
    const made = from ? madeWhen(from.at) : Date.now();
    const older = from && !((from.kv ?? 2) >= KV_R4) ? { older: true } : {};
    const out = apply(s, a, who, { today, nowMs: t, tz: TZ, newId: ids, owner: OWNER, ...(from ? { once: from.once } : {}), ...madeAt, ...older, ...(made !== undefined ? { made } : {}) });
    // the switch changed: once that's saved (never before: a save that fails changes nothing), what was asked before is
    // never saved or shared, and an off ends the worker's list at once (final fix pass, Astra M2)
    const switched = s.settings.lookup !== wasOn, nowOn = s.settings.lookup;
    const after = switched ? () => { lookupGen++; newGeneration(); if (!nowOn) { queue.length = 0; clearPictures(); if (lastAsk) lastAsk = { ...lastAsk, going: 0 }; } } : undefined;
    // a change of shopping day or a new dish can make the week's first draft due
    ensure(s, today, t, null, TZ);
    if (from) {
      const kept = Object.entries({ ...s.copied, [from.once]: new Date(t).toISOString() }).sort((x, y) => x[1].localeCompare(y[1]));
      s.copied = Object.fromEntries(kept.slice(-COPIED_KEEP));
    }
    return { value: { ...out, view: withAsk(view(s, today, TZ)) }, save: true, after };
  });
}
/** One ask about the shopping list, however many things are in it, as one change of one person's (server/kitchen-asks.ts):
 *  `work` reads the page as it stands and makes each change through `make`, all in the one step, so what it says is what
 *  the list is, whoever else is changing it. Saved once and whole: a save that fails changes nothing, and an ask that
 *  changed nothing leaves the file byte for byte. Only `list.add` and `list.remove`: both check everything before they
 *  touch anything (src/lib/kitchen.ts), so one that's refused leaves nothing half made. */
export async function changeList<T>(who: Who, work: (page: () => KitchenView, make: (a: Extract<Action, { kind: "list.add" | "list.remove" }>) => void) => T): Promise<T> {
  return step(({ s, today, t }) => {
    let made = 0;
    const value = work(() => view(s, today, TZ), (a) => {
      if (a.kind !== "list.add" && a.kind !== "list.remove") throw new KitchenError(400, "That isn't something Kitchen does.");
      apply(s, a, who, { today, nowMs: t, tz: TZ, newId, owner: OWNER, made: Date.now() });
      made++;
    });
    return made ? { value, save: true } : { value, save: false, leave: true };
  });
}
/** A family copy's change as it comes back (server/family-sync.ts). It runs at once, in her order: nothing here waits on
 *  the outside service (fix 1, Sol M5). A scan her round-three copy kept to be named, while the owner's lookup switch is
 *  on, is handed to the lookup worker below (the family's share of the hour), which names that very scan later if Open
 *  Food Facts knows it; her copy shows it named on its next pass. An older copy's scans (no scan time in them) aren't
 *  looked up as they arrive: its later "name it", which names no scan, is taken only for the scan that copy queued
 *  (src/lib/kitchen.ts waitingFor). */
// (a copy's scan always spends the family's share, even of a row the owner scanned first: Astra H2)
export async function actFromCopy(a: Action, who: Who, from: FromCopy): Promise<Done> {
  const out = await act(a, who, from);
  if (a?.kind === "scan" && a.park === true && typeof a.when === "string" && out.wait && !out.already) lookupSoon([{ wait: out.wait, code: codeOf(a.code, a.format), share: "family" }]);
  return out;
}
// ── the lookup worker ──────────────────────────────────
// The waiting scans to look up, oldest first, each a job of its own (final fix pass): the scan (its identity and its
// barcode), the switch's generation it was queued under, and whose share of the hour it spends (whoever caused it: a
// copy's scan the family's; the owner's Look up the ones waiting each scan's own). A few at a time, then one breath,
// inside the hour's shared limits; before every call the switch and that very scan are read again, and the result is
// saved only inside the step that checks them once more (unnamed.found, with its generation and barcode).
// - A job is taken off the list before anything is awaited for it, and one from before an off and on is dropped: an
//   old run never takes or uses a new run's job (Sol 6, Astra M2).
// - A family scan at the family's share is skipped, and the owner's go on; the page says how many wait (Sol 8).
// - A kitchen that can't be read ends the run, once in the journal, and it's tried again a minute later or on the next
//   deliberate run, never at once (Sol 9, Astra M4).
// - The list is only ever the scans waiting now (40 at most) besides the one being asked about (Astra M3).
type Job = { wait: string; code: string; gen: number; share: "owner" | "family" };
const queue: Job[] = [];
let working: Promise<void> | null = null, retry: NodeJS.Timeout | null = null, asking: Job | null = null;
const TESTING = process.env.NODE_ENV === "test";
const PER_RUN = 6, BREATH_MS = TESTING ? 50 : 2000, RETRY_MS = TESTING ? 300 : 60_000;
const going = () => queue.length + (asking ? 1 : 0);
function lookupSoon(jobs: Omit<Job, "gen">[]) {
  // what's waiting now, by identity: jobs for scans that are gone come off, a new one only for a scan still waiting
  let live: Map<string, string> | null = null;
  try { const s = load(); live = new Map(s.unnamed.filter((u) => !own(s.codes, u.code)).map((u) => [waitOf(u), u.code])); } catch { /* unreadable: said where it's read */ }
  for (let i = queue.length - 1; i >= 0; i--) if (queue[i].gen !== lookupGen || (live && live.get(queue[i].wait) !== queue[i].code)) queue.splice(i, 1);
  for (const j of jobs) {
    if (live && live.get(j.wait) !== j.code) continue;
    const had = queue.find((q) => q.wait === j.wait && q.code === j.code);
    // (the owner asking again, for a scan of the owner's, spends the owner's share)
    if (had) { if (j.share === "owner") had.share = "owner"; continue; }
    if (asking?.wait === j.wait && asking.gen === lookupGen) continue;
    if (queue.length < MAX.unnamed) queue.push({ ...j, gen: lookupGen });
  }
  lastAsk = { at: new Date().toISOString(), named: lastAsk?.going ? lastAsk.named : 0, wait: 0, limited: false, going: going(), family: 0 };
  run();
}
function run() {
  if (retry) { clearTimeout(retry); retry = null; }
  if (working) return;
  working = work().then((how) => {
    working = null;
    if (how === "error") {
      console.error("kitchen: looking up waiting barcodes stopped (the kitchen couldn't be read); it tries again in a minute");
      if (queue.length) { retry = setTimeout(() => { retry = null; run(); }, RETRY_MS); retry.unref?.(); }
    } else if (queue.length) run(); // (an off and on: the new run's jobs; or ones that came as the last one finished)
    if (lastAsk && !working) lastAsk = { ...lastAsk, at: new Date().toISOString(), going: 0 };
  }, () => {
    working = null; queue.length = 0;
    console.error("kitchen: looking up waiting barcodes stopped (an error)");
    if (lastAsk) lastAsk = { ...lastAsk, going: 0 };
  });
}
async function work(): Promise<"done" | "error" | "again"> {
  const runGen = lookupGen, family = new Set<string>();
  let n = 0, breathe = false;
  const note = () => { if (lastAsk) lastAsk = { ...lastAsk, going: going(), family: family.size }; };
  for (;;) {
    if (runGen !== lookupGen) return "again";
    if (breathe) { breathe = false; await new Promise((r) => setTimeout(r, BREATH_MS)); continue; }
    const job = queue.shift();
    if (!job) { note(); return "done"; }
    if (job.gen !== lookupGen) continue;
    let s: Store;
    try { s = load(); } catch { queue.unshift(job); return "error"; }
    if (!s.settings.lookup) { queue.length = 0; return "done"; }
    const u = s.unnamed.find((x) => waitOf(x) === job.wait && x.code === job.code);
    if (!u || own(s.codes, u.code)) { note(); continue; }
    const state = lookupState(u.code, job.share);
    if (state === "full" && job.share === "family") { family.add(job.wait); note(); continue; }
    if (state === "full" || state === "quiet") { queue.length = 0; if (lastAsk) lastAsk.limited = true; note(); return "done"; }
    asking = job;
    note();
    let name: string | null;
    try { name = await lookupName(u.code, job.share); } finally { asking = null; }
    if (state === "ask" && ++n % PER_RUN === 0) breathe = true;
    note();
    if (!name || job.gen !== lookupGen) continue;
    const a = { kind: "unnamed.found", wait: job.wait, code: job.code, name, gen: job.gen } as unknown as Action;
    inside.add(a);
    try { await act(a, { name: u.by, role: u.role }); if (lastAsk) lastAsk.named++; picturesSoon([{ code: job.code, share: job.share }], job.gen); }
    catch (e) {
      if (e instanceof KitchenError && e.code === 503) { queue.unshift(job); return "error"; }
      if (!(e instanceof KitchenError)) throw e;
    }
  }
}
/** "Look up the ones waiting" (the owner's), the switch turned on, and the OS starting with it on: every barcode
 *  waiting goes to the worker, oldest first, each by the share of whoever scanned it; the answer comes at once and the
 *  page shows how it's going. */
export function lookupWaiting(): string {
  const s = load();
  if (!s.settings.lookup) return "The barcode lookup is off. Turn it on under Food budget first.";
  const waits = [...s.unnamed].sort((x, y) => x.at.localeCompare(y.at)).filter((u) => !own(s.codes, u.code));
  if (!waits.length) return "Nothing is waiting for a name.";
  lookupSoon(waits.map((u) => ({ wait: waitOf(u), code: u.code, share: u.role === "owner" ? "owner" : "family" })));
  return `Looking up ${waits.length === 1 ? "1 barcode" : `${waits.length} barcodes`}. Names show here as they're found.`;
}
/** Tests only: wait until the worker has nothing left (the pictures' too). */
export async function lookupsDone() { while (working || picWorking || cutWorking) { await working; await picWorking; await cutWorking; } }
// ── the product pictures (round four) ─────────────────
// The picture Open Food Facts keeps of a product (see what was scanned), fetched by this OS only,
// only while the owner's switch is on, through server/kitchen-lookup.ts (the same door, an hourly limit with the same
// shares and a quiet after a failure, the pictures' own since fix pass 1) and kept by server/kitchen-pics.ts. One at a time, a breath between. Jobs: a barcode
// just looked up (a scan here, a waiting scan the worker named: the share that scan spent), and the gentle fill-in of
// barcodes remembered before this round (fillIn: a few a run, every half hour, on the family's share only, so the
// owner's ten stay his; one that has no picture isn't asked about again for a month, one whose picture didn't come for an hour).
// Before every call the switch is read again, and a picture is kept only if it's still on and wasn't turned off and on
// since the job was queued. Nothing waits on it: a scan waits at most PIC_WAIT_MS for its own, then answers anyway.
// Fix pass 1: a job keeps the switch's generation from the scan or the ask that made it (a name asked before an off and
// on never starts a fresh call: Sol M3), and the lookup's own generation goes with every call it makes; the switch is
// read again once the picture is made, right before it's written (Astra L8). Pictures have their own hour and quiet
// spell (L1). A barcode with no picture listed isn't asked about again for a month; one whose picture didn't come, or
// came as something that isn't a picture (which quiets pictures a while too), for an hour; a scan of a barcode the house
// knows asks for its missing picture once that's over (Sol M4, Astra L13). The fill-in reads that list once a pass (M5).
type PicJob = { code: string; share: "owner" | "family"; gen: number; lgen: number };
const picQueue: PicJob[] = [];
let picWorking: Promise<void> | null = null;
const picDone = new Map<string, (() => void)[]>();
const FILL_RUN = 6, PIC_WAIT_MS = TESTING ? Number(process.env.BWOS_KITCHEN_PIC_WAIT_MS) || 1500 : 1500;
const finished = (code: string) => { for (const f of picDone.get(code) ?? []) f(); picDone.delete(code); };
/** Queue these barcodes' pictures under the switch's generation `gen` (the one their scan or ask began under): a job
 *  from a generation that has ended is never queued. */
function picturesSoon(jobs: Omit<PicJob, "gen" | "lgen">[], gen = lookupGen) {
  if (gen !== lookupGen) return;
  for (const j of jobs) {
    if (picQueue.some((q) => q.code === j.code) || picQueue.length >= MAX.unnamed + FILL_RUN) continue;
    picQueue.push({ ...j, gen, lgen: currentGeneration() });
  }
  if (!picWorking && picQueue.length) picWorking = picWork().catch((e) => { console.error(`kitchen: fetching product pictures stopped (${String((e as Error)?.name ?? "an error")})`); }).finally(() => {
    picWorking = null;
    for (const code of [...picDone.keys()]) if (!picQueue.some((q) => q.code === code)) finished(code);
    if (picQueue.length) picturesSoon([]);
  });
}
/** Settles once this barcode's picture job is over (or there was none). */
function pictureDone(code: string): Promise<void> {
  if (!picQueue.some((q) => q.code === code) && !picWorking) return Promise.resolve();
  return new Promise((r) => picDone.set(code, [...(picDone.get(code) ?? []), r]));
}
function clearPictures() { const was = picQueue.splice(0); for (const j of was) finished(j.code); }
async function picWork() {
  for (let first = true; ; first = false) {
    const job = picQueue.shift();
    if (!job) return;
    if (!first) await new Promise((r) => setTimeout(r, BREATH_MS));
    try { await onePicture(job); } finally { finished(job.code); }
  }
}
/** Still the switch this job began under: on, and not turned off and on since. */
const stillOn = (job: PicJob) => { if (job.gen !== lookupGen) return false; try { return load().settings.lookup; } catch { return false; } };
async function onePicture(job: PicJob) {
  if (!stillOn(job)) { if (job.gen === lookupGen) clearPictures(); return; }
  if (pics.index().has(job.code)) return;
  // the picture's address from the name's answer when it's kept, else one call for it (a picture's call: L1)
  let img = keptPicture(job.code);
  if (img === undefined) {
    if (roomFor(job.share, "picture") !== "ask") return;
    const p = await lookupProduct(job.code, job.share, { kind: "picture", gen: job.lgen });
    if (!p) return;
    img = p.img;
  }
  if (!img) { pics.markTried(job.code, "none"); return; }
  if (roomFor(job.share, "picture") !== "ask" || !stillOn(job)) return;
  const raw = await fetchPicture(img, job.share, job.lgen);
  // (none went: no room, a quiet spell, the switch moved on; one that went and failed is asked again in an hour)
  if (raw === null) return;
  if (raw === false) { if (stillOn(job)) pics.markTried(job.code, "retry"); return; }
  const kept = await pics.store(job.code, raw, () => stillOn(job));
  if (kept === null) return;
  // (an answer that isn't a picture: pictures go quiet a while, and this one is asked again in an hour)
  if (!kept) { quietPictures(); pics.markTried(job.code, "retry"); return; }
  cutsSoon([job.code]);
  // (a family copy hears about it a moment after, as about any change here)
  for (const f of listeners) f();
}
// ── the pictures cut out (2026-12-29) ─────────────────
// Each photo here with its background taken off, for the drawn shelves (server/kitchen-cuts.ts says what's kept), by the
// owner's own image service, one at a time in the background: right after a photo is kept, and a few a run for what's in
// the house and has none yet. It's this house's own work, so it doesn't wait on the lookup switch. The service away or
// busy: the rest wait for the next run, that one an hour; a photo that can't be cut well isn't tried again for a month.
const cutQueue: string[] = [], CUT_RUN = 30;
let cutWorking: Promise<void> | null = null;
function cutsSoon(codes: string[]) {
  if (!cutsHere()) return;
  for (const c of codes) if (!cutQueue.includes(c) && cutQueue.length < MAX.unnamed + CUT_RUN) cutQueue.push(c);
  if (!cutWorking && cutQueue.length) cutWorking = cutWork().catch((e) => { console.error(`kitchen: cutting product pictures out stopped (${String((e as Error)?.name ?? "an error")})`); }).finally(() => { cutWorking = null; });
}
async function cutWork() {
  let kept = 0;
  for (let code = cutQueue.shift(); code; code = cutQueue.shift()) {
    const photo = pics.read(code);
    if (!photo || pics.index(cuts.CUTS).has(code)) continue;
    let out: Buffer;
    try { out = (await removeBg(photo.bytes, new URLSearchParams())).body; }
    catch { pics.markTried(code, "retry", Date.now(), cuts.CUTS); cutQueue.length = 0; break; }
    const cut = await cuts.trimmed(out);
    // (a photo changed or let go meanwhile: this cut isn't of the one here now)
    if (pics.read(code)?.v !== photo.v) continue;
    if (!cut) { pics.markTried(code, "none", Date.now(), cuts.CUTS); continue; }
    cuts.store(code, cut);
    kept++;
  }
  if (kept) for (const f of listeners) f();
}
/** A few things in the house whose photo has no cut-out yet. */
export function cutFill(): number {
  if (!cutsHere()) return 0;
  let s: Store;
  try { s = load(); } catch { return 0; }
  const photos = pics.index(), have = pics.index(cuts.CUTS), lately = pics.triedCheck(Date.now(), cuts.CUTS);
  const todo = [...new Set(s.house.flatMap((h) => (!h.gone && h.code && photos.has(h.code) && !have.has(h.code) && !lately(h.code) ? [h.code] : [])))].slice(0, CUT_RUN);
  cutsSoon(todo);
  return todo.length;
}
/** The gentle fill-in: a few barcodes the house remembers that have no picture yet, newest first. */
export function fillIn(): number {
  let s: Store;
  try { s = load(); } catch { return 0; }
  if (!s.settings.lookup || roomFor("family", "picture") !== "ask") return 0;
  const have = pics.index(), lately = pics.triedCheck();
  const todo = Object.entries(s.codes).filter(([c]) => !have.has(c) && !lately(c) && !picQueue.some((q) => q.code === c))
    .sort((a, b) => b[1].by.at.localeCompare(a[1].by.at)).slice(0, FILL_RUN).map(([code]) => ({ code, share: "family" as const }));
  if (todo.length) picturesSoon(todo);
  return todo.length;
}
/** Every barcode the house still has a use for a picture of (it remembers it, has it waiting, or has a thing of it). */
const picturesKept = (s: Store) => new Set([...Object.keys(s.codes), ...s.unnamed.map((u) => u.code), ...s.house.filter((h) => !h.gone && h.code).map((h) => h.code!)]);
/** What a family copy is sent with the month: the store as slimStore() trims it, brought up to today first. `v` is
 *  the kitchen's shape (STORE_V, 2 since round two): a copy older than that refuses it whole, never half-reads it, and
 *  says so (`kitchen: false`), so this OS shows it as not in step until it's up to date. */
// (round three, fix 1: what this OS keeps and checks of a copy's changes, so a newer copy never shows something an older
// owner's OS would drop: a thing's note, a batch's one Undo, a waiting scan by its identity)
// round four: "names" (a barcode's name is whoever named it last, and a copy's changes in round four's envelope are
// taken), "pictures" (the product pictures the lookup found, sent to a copy that says it keeps them)
// "fills" (2026-12-29): three quarters full, a person's own number of days, and which picture stands on the shelf
export const KITCHEN_HAS = ["notes", "batch", "wait", "names", "pictures", "fills"] as const;
// pics: the product pictures' signature (round four), so a new picture here makes the month go to the copy, and with it
// the pictures (server/family-sync.ts); an older copy pays it no mind. cuts: the cut-outs' signature, the same way
export async function forCopy(): Promise<{ v: typeof STORE_V; tz: string; owner: string; store: Store; has: readonly string[]; pics: string; cuts: string }> {
  return step(({ s, today }) => ({ value: { v: STORE_V, tz: TZ, owner: OWNER, store: slimStore(s, today, TZ), has: KITCHEN_HAS, pics: pics.signature(), cuts: pics.signature(pics.list(cuts.CUTS)) }, save: false }));
}
/** A barcode scanned or typed on this OS (its screen, a family sign-in, the phone): when the house doesn't know it
 *  and the owner turned the outside lookup on, its name is asked of Open Food Facts first, by this server, with only
 *  the digits (server/kitchen-lookup.ts; that's the one wait, before step()), then the scan runs as any change does.
 *  A family copy's scans come through act() instead and are never looked up. */
export async function scan(a: { code?: unknown; place?: unknown; park?: unknown; format?: unknown }, who: Who): Promise<Done> {
  // the whole scan is checked first: nothing is asked outside for one that would be refused anyway (Astra 5)
  // (the barcode is text and "keep it to name later" is yes or no, never taken as something else: Astra 5)
  if (typeof a?.code !== "string") throw new KitchenError(400, "A barcode is the numbers under the lines. Type only those.");
  if (a.park !== undefined && typeof a.park !== "boolean") throw new KitchenError(400, "That scan couldn't be read. Try again.");
  let code: string;
  try { code = codeOf(a.code, a.format); } catch (e) { if (e instanceof KitchenError) throw e; throw new KitchenError(400, "A barcode is the numbers under the lines. Type only those."); }
  if (a.place !== undefined && !(typeof a.place === "string" && Object.hasOwn(PLACES, a.place))) throw new KitchenError(400, "Pick where it's kept: the fridge, the freezer, the pantry, or somewhere else.");
  const s = load(), gen = lookupGen;
  let found: string | null = null;
  // (a third of the hour's lookups stay the owner's: a family sign-in's misses stop short of them. A house too full to
  // take a new thing asks nobody: what came back couldn't be added: Astra 5)
  const share = who.role === "owner" ? "owner" : "family";
  if (s.settings.lookup && !own(s.codes, code) && !s.house.some((h) => !h.gone && h.code === code) && s.house.filter((h) => !h.gone).length < MAX.house) found = await lookupName(code, share);
  // round four: the product's own picture, for the card after the scan: a short wait for it, then the scan answers
  // anyway (it keeps coming in the background and shows on the next look)
  // (and a barcode the house knows whose picture is missing asks for it, once the short wait after one that didn't
  // come is over: Sol M4; a job from before an off and on is never queued: Sol M3)
  const known = !found && s.settings.lookup && (own(s.codes, code) || s.house.some((h) => !h.gone && h.code === code)) && !pics.index().has(code) && !pics.triedLately(code);
  if ((found || known) && s.settings.lookup) {
    picturesSoon([{ code, share }], gen);
    await Promise.race([pictureDone(code), new Promise((r) => setTimeout(r, PIC_WAIT_MS).unref?.())]);
  }
  // (the digits as they came, and the kind of barcode, so a UPC-E keeps its own 8 for the waiting row: fix 1, Sol M7)
  const action = { kind: "scan", code: a.code, ...(a.format !== undefined ? { format: a.format } : {}), ...(a?.place === undefined ? {} : { place: a.place }), ...(a?.park === true ? { park: true } : {}), ...(found ? { found } : {}) } as Action;
  scanning.set(action, gen);
  const done = await act(action, who);
  return { ...done, view: cuts.withPictures(done.view, [code]) };
}
/** The owner's starting set of dishes (a JSON file): checked whole first, existing names left alone. */
export async function importFile(file: unknown, who: Who) {
  return step(({ s, today, t }) => {
    const r = importDishes(s, file, who, { today, nowMs: t, tz: TZ, newId });
    return { value: { ...r, view: view(s, today, TZ) }, save: true };
  });
}

// ── the one weekly note ────────────────────────────────
/** The evening before the shopping day (from the hour in the settings, 6 PM unless changed), once: "Fridge clean-out
 *  tonight. This week's dinners and list are ready." Nothing else in Kitchen ever notifies. */
export async function tick(): Promise<string> {
  const due = await step(({ s, today, t }) => {
    const w = s.weeks[upcoming(s, today)], d = noteDue(s, today, t, TZ);
    return { value: !w ? "no week yet" : !d || w.reminded ? `next shopping day ${w.start}` : d, save: false };
  });
  if (typeof due === "string") return due;
  // marked as sent only once it went (notify() keeps nothing while notifications are off here): until then each pass
  // tries again, and the same key never shows twice
  const sent = notify({ category: "family", key: `kitchen:${due.key}`, url: "/?family=kitchen", title: NOTE_TITLE });
  if (!sent) return "the weekly note is due, but notifications are off here; it goes when they're on";
  stepNow((s) => {
    const w = s.weeks.find((x) => x.id === due.key);
    if (!w || w.reminded) return false;
    w.reminded = new Date(now()).toISOString();
    return true;
  });
  return "weekly note sent";
}

// ── routes ─────────────────────────────────────────────
export function register({ on, json, body }: Kit) {
  // a family copy has its own Kitchen routes: what came over, and her changes queued for the owner's OS
  if (config.family.replica) return copySide.register({ on, json, body });
  if (!config.family.kitchen) return;
  const NO_AGENTS = { error: "Kitchen is the family's own. Agents don't plan or change it." };
  const who = (req: IncomingMessage): Who => people.personOf(req) ?? OWNER_WHO;
  // Kitchen's own refusals say they're Kitchen's (`kitchen: true`): the screen shows those words as they are, and
  // anything else in plain words of its own
  // anything else (a request that isn't JSON, one shaped wrong where the rules don't expect it) is answered in fixed
  // plain words, never the error itself; the journal gets its kind (Astra 16)
  const mine = (method: string, pattern: string, h: Handler) =>
    on(method, pattern, async (req, res, url, params) => {
      if (req.headers.authorization) return json(res, 403, NO_AGENTS);
      try { return await h(req, res, url, params); }
      catch (e) { if (res.headersSent) return; const p = publicError(e); return json(res, p.code, { error: p.error, kitchen: true }); }
    });
  mine("GET", "/os/api/family/kitchen", async (_q, res) => json(res, 200, await read()));
  mine("POST", "/os/api/family/kitchen/do", async (req, res) => {
    const a = await body(req);
    // the owner's "Look up the ones waiting" (round three): the outside lookup is the owner's alone
    if (a?.kind === "unnamed.lookup") {
      if (who(req).role !== "owner") return json(res, 403, { error: "Only the owner can look up waiting barcodes.", kitchen: true });
      const note = lookupWaiting();
      return json(res, 200, { ok: true, note, view: await read() });
    }
    // turning the lookup on looks up the ones already waiting, in the background (the page shows how it's going)
    if (a?.kind === "settings" && a.settings?.lookup === true && who(req).role === "owner") {
      const was = load().settings.lookup, out = await act(a, who(req));
      if (!was) { lookupWaiting(); fillIn(); return json(res, 200, { ...out, view: await read() }); }
      return json(res, 200, out);
    }
    // a barcode goes through scan(): the house's memory first, then (when the owner turned it on) the outside lookup
    json(res, 200, a?.kind === "scan" ? await scan(a, who(req)) : await act(a, who(req)));
  });
  // the owner's only (a family sign-in is refused by server/people.ts before it gets here; this says so again)
  mine("POST", "/os/api/family/kitchen/import", async (req, res) => {
    const w = who(req);
    if (w.role !== "owner") return json(res, 403, { error: "Loading dishes from a file is the owner's.", kitchen: true });
    json(res, 200, await importFile(await body(req, 2_000_000), w));
  });
  // the OS starting with the lookup switch on: the scans waiting are looked up again, inside the hour's limits (a
  // restart forgets the worker's list: final fix pass, Sol 7). A minute after the start; a test sets its own pace
  // (BWOS_KITCHEN_RESUME_MS), and without one a test's OS never does it.
  const resume = TESTING ? Number(process.env.BWOS_KITCHEN_RESUME_MS) || 0 : 60_000;
  if (resume > 0) setTimeout(() => {
    if (!features.on("kitchen")) return;
    try { if (load().settings.lookup) { lookupWaiting(); fillIn(); } } catch { /* unreadable: said where it's read; the next run tries */ }
  }, resume).unref();
  timers.every("family-kitchen", "Kitchen weekly note", TICK_EVERY, tick, {
    first: TEST_TICK || 60_000, what: "Keeps the Kitchen weeks up to date and sends the one note the evening before the shopping day", on: () => features.on("kitchen"),
  });
  // round four: the product pictures. Served by barcode from the pictures this OS keeps (never a path from the request);
  // the gentle fill-in every half hour while the lookup is on; a picture the house has no use for any more let go a
  // moment after a change (kitchen-pics.ts keepOnly)
  mine("GET", "/os/api/family/kitchen/pic/:code", (q, res, _u, [code]) => pics.send(res, code, q));
  mine("GET", "/os/api/family/kitchen/cut/:code", (q, res, _u, [code]) => pics.send(res, code, q, cuts.CUTS));
  void cuts.measure().then((n) => { if (n) for (const f of listeners) f(); }, () => {});
  const cutEvery = TESTING ? Number(process.env.BWOS_KITCHEN_CUT_MS) || 0 : 10 * 60_000;
  if (cutEvery > 0) timers.every("kitchen-cutouts", "Kitchen picture cut-outs", cutEvery, async () => `${cutFill()} to cut out`, {
    first: Math.min(cutEvery, 90_000), what: "Takes the background off the product pictures of what's in the house, on your own image service, for the drawn shelves", on: () => features.on("kitchen"),
  });
  const fill = TESTING ? Number(process.env.BWOS_KITCHEN_FILL_MS) || 0 : 30 * 60_000;
  if (fill > 0) timers.every("kitchen-pictures", "Kitchen product pictures", fill, async () => `${fillIn()} looked for`, {
    first: fill, what: "While the barcode lookup is on, fills in a few product pictures for remembered barcodes that don't have one yet", on: () => features.on("kitchen"),
  });
  // (pictures kept before fix pass 1 made square once, in the background: N5; a family copy is sent the new ones)
  void pics.squareOld().then((n) => { if (n) for (const f of listeners) f(); }, () => {});
  let gc: NodeJS.Timeout | null = null;
  onChange(() => {
    if (gc) return;
    gc = setTimeout(() => { gc = null; try { const keep = picturesKept(load()); pics.keepOnly(keep); pics.keepOnly(keep, Date.now(), cuts.CUTS); } catch { /* unreadable: nothing let go */ } }, TESTING ? 50 : 5000);
    gc.unref?.();
  });
}

