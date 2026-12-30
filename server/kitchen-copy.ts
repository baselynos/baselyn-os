// Family → Kitchen on a family copy (Kira OS keeping the owner's; config family.replica; AGENTS.md §6t,
// docs/FAMILY-KITCHEN.md). Nothing here reaches the owner's OS: it reaches out to this one (server/family-sync.ts there),
// sends the kitchen with the Family month, and pulls back what was done here with the month's answers.
// - What came over: kitchen-feed.json (600, written whole): the owner's store as slimStore() trims it, with when it
//   came and how far the owner's OS had pulled this copy's changes. The page is worked out from it with the same rules
//   as the owner's own (src/lib/kitchen.ts view), so it reads the same.
// - A change here (every button of the page but loading dishes from a file) is checked at once against the kitchen as
//   it stands here, this person's changes still on their way included, with the same apply(); one that can't go
//   through is refused here in the same words. One that can is kept as a change in the copy's numbered list (beside the
//   Family answers, server/family-copy.ts), so the owner's OS takes them in the order they were made, and shown at once
//   (applied here on a copy of the kitchen, never saved as the kitchen itself). The owner's OS runs each one again
//   through its act() as this person's family sign-in; the next kitchen it sends replaces what was shown. One it
//   refused shows why for an hour.
// - The ids a change makes here (a list item, leftovers) are worked out from the change's id (seededIds), the same way
//   the owner's OS works them out, so "take that item off" right after adding it finds it there too.
// - No word from the owner's OS for FAMILY_STALE_MINUTES: the page says it's catching up; changes still queue.
// - A dish edit made here goes to the owner's OS as made on the dish as the owner's OS last sent it: the version number
//   from there, or, when it was made on top of this person's own change still on its way, that change's id (`after`).
//   There it goes through only if nobody changed the dish since; one built on a change that was refused is refused too.
// - The weekly note: this OS's own notification, from the hour the owner's settings say, the evening before the shopping
//   day, once a week (kitchen-copy.json, 600: which weeks it went for, by the week's own name, so moving the shopping
//   day doesn't send a second), looked at as each kitchen comes and every five minutes; marked only once it went. Only
//   while what came over is under a day and a half old.
// - Across the round-two update (Sol, round two): changes this copy queued with the round-one code lack what round two
//   checks (the versions she saw, the list's token, the mark an Undo names). Before anything replays them or the owner's
//   OS takes them, carry() fills in each from what came over and her own changes before it, in order, keeping its
//   number and id; one made before the kitchen that's here came over (what she saw then can't be known), or whose
//   thing isn't there to name, is kept as one that couldn't be carried: the page shows it to do again, and the
//   owner's OS refuses it in the same words. Every change kept since round two says so (kv 2); the owner's OS leaves
//   one without it waiting for this copy's update. One that needs round three's meaning there (a note, a batch's one
//   Undo, a waiting scan by its identity) is kept as kv 3 (needsNew), which an owner's OS from before leaves waiting
//   with everything after it, even one rolled back after this copy saw it was up to date (final fix pass, A4).
// - A file here that's there but can't be read is never written over: the page says so in plain words (UNREADABLE).
//   The kitchen that came over is the one exception, since it's only ever a copy: the next one from the owner's OS
//   replaces it.
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { DATA } from "./config.ts";
import * as features from "./features.ts";
import * as timers from "./timers.ts";
import { notify } from "./notify.ts";
import { ContentError } from "./content-files.ts";
import { appendChange, appendChanges, changesOf, resultsHere, reviseChanges } from "./family-copy.ts";
import type { FamilyChange } from "../src/lib/family.ts";
import { publicError } from "./kitchen-errors.ts";
import * as cuts from "./kitchen-cuts.ts";
import * as pics from "./kitchen-pics.ts";
import { dayOf, FAMILY_STALE_MINUTES } from "../src/lib/family.ts";
import {
  aboutOf, ACTION_KINDS, ACTION_LABEL, apply, batchNote, type Applied, KitchenError, KV_NEW, KV_R4, KV_R5, madeWhen, markOf, needsNew, needsR4, needsR5, plainText, listFor, listToken, MAX, ROUND_TWO_KINDS, STORE_V, noteDue, NOTE_TITLE, seededIds, storeFrom, tickOf, tripRough, unbatchNote, UNREADABLE, UNSAVED, view,
  type Action, type KitchenCopy, type KitchenView, type Store, type Who,
} from "../src/lib/kitchen.ts";

type Handler = (req: IncomingMessage, res: ServerResponse, url: URL, params: string[]) => unknown;
type Kit = { on: (method: string, pattern: string, h: Handler) => void; json: (res: ServerResponse, code: number, body: unknown) => void; body: (req: IncomingMessage, max?: number) => Promise<any> };
// kv: the kitchen's shape the owner's OS sent (1: an owner's OS older than round two; 2: round two on). Older files
// here have none: 1.
// has: what the owner's OS keeps and checks of a change from here (round three, fix 1: "notes", "batch", "wait"); an
// owner's OS from before says nothing, and a change it would drop or couldn't check is refused here, or sent without
// the part it would drop, before anything shows as done
export type Feed = { v: 1; at: string; person: string; owner: string; cursor: number; tz: string; kv?: number; has?: string[]; store: Store };
type Off = { v: 1; at: string; off: true };

const FILE = join(DATA, "kitchen-feed.json");
const STATE = join(DATA, "kitchen-copy.json");
const WAITING = 300; // Kitchen changes on their way at most (the copy's list holds 500 not taken yet, with the answers)
const ACTION_BYTES = 32_000;
const REFUSED_MS = 3_600_000;
const LOST_MS = 86_400_000; // a change that couldn't be carried over is shown for a day
const NOTE_FRESH_MS = 36 * 3_600_000;
const NAME = /^[a-z][a-z0-9-]{0,30}$/;
const bad = (m: string, code = 400) => new KitchenError(code, m);
// tests move the kitchen's clock (today, the hour) the way server/kitchen.ts lets them (BWOS_KITCHEN_NOW); how old
// what came over is, is always the real clock
const now = () => (process.env.NODE_ENV === "test" && process.env.BWOS_KITCHEN_NOW ? Date.parse(process.env.BWOS_KITCHEN_NOW) : Date.now());
// BWOS_KITCHEN_TICK_MS: a test's own pace for the weekly-note loop (its first pass and every one after)
const TEST_TICK = process.env.NODE_ENV === "test" && Number(process.env.BWOS_KITCHEN_TICK_MS) > 0 ? Number(process.env.BWOS_KITCHEN_TICK_MS) : 0;
const TICK_EVERY = TEST_TICK || 5 * 60_000;

function writeWhole(file: string, data: unknown) {
  mkdirSync(DATA, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

// ── what came over ─────────────────────────────────────
let cache: { mtime: number; feed: Feed | Off | null | "bad" } = { mtime: -1, feed: null };
let generation = 0; // goes up every time what came over is read anew
function read(): Feed | Off | null {
  if (!existsSync(FILE)) return null;
  let mtime = -2;
  try { mtime = statSync(FILE).mtimeMs; } catch { /* unreadable below */ }
  if (mtime !== cache.mtime) {
    // (a kitchen in it is checked whole, as it was when it came: one that parses but isn't right is unreadable too)
    try {
      // the kitchen is kept as storeFrom made it (a round-one one brought up to round two: review M4), and a file with
      // no kitchen shape beside it was a round-one owner's (kv 1), so house changes still wait for its update
      const f = JSON.parse(readFileSync(FILE, "utf8")), store = f?.store === undefined ? undefined : storeFrom(f.store, typeof f.tz === "string" ? f.tz : "UTC");
      cache = { mtime, feed: f && typeof f === "object" && f.v === 1 && store !== null ? (store ? { ...f, store } : f) : "bad" };
    } catch { cache = { mtime, feed: "bad" }; }
    generation++;
  }
  if (cache.feed === "bad") throw new KitchenError(503, UNREADABLE);
  return cache.feed;
}
const feedHere = (): Feed | null => { const f = read(); return f && !("off" in f) && f.store ? f : null; };
// round four fix pass 1 (Astra A-M6): how many times the kitchen was taken back from this copy; a batch of pictures is
// written only under the one it was accepted under, and only while a kitchen is shared
let takenBack = 0;
/** Which taking-back a picture batch was accepted under. */
export const kitchenEpoch = () => takenBack;
/** A kitchen is shared with this copy now and can be read (pictures are shown and kept only then). */
export const sharing = () => { try { return !!feedHere(); } catch { return false; } };
/** A kitchen has come over and Kitchen is on at the owner's OS (the Family screen shows the Month | Kitchen switch).
 *  One that's there and can't be read counts, so the page can say so. */
export const here = () => { try { return !!feedHere(); } catch { return true; } };
/** This person's changes of Kitchen in the copy's list (family-copy.json); a list that can't be read is said so. */
function mine() {
  try { return changesOf("kitchen"); }
  catch (e) { if (e instanceof ContentError) throw new KitchenError(e.code, e.message); throw e; }
}
const ownerOf = (f: { owner?: string } | null) => f?.owner || "the owner";
/** The same at the start of a sentence ("The owner's OS needs…" when the owner's OS sent no name: Neon N1). */
const OwnerOf = (f: { owner?: string } | null) => { const o = ownerOf(f); return o.charAt(0).toUpperCase() + o.slice(1); };

/** Keep the kitchen that came with the month (server/family-copy.ts saveFeed calls this). `undefined`: none was sent
 *  this time, so what's here stays; null: Kitchen is off at the owner's OS, so what came over before goes. */
export function saveFeed(k: unknown, meta: { at: string; person: string; owner: string; cursor: number }) {
  if (k === undefined) return;
  // (round one's changes carried over against the kitchen she made them on, before a newer one replaces it)
  try { carry(); } catch { /* the list can't be read: said where it's read */ }
  // (Kitchen off there, or not shared with this person any more: the kitchen and its pictures go)
  if (k === null) { takenBack++; writeWhole(FILE, { v: 1, at: meta.at, off: true } satisfies Off); cache.mtime = -1; pics.clearAll(); pics.clearAll(cuts.CUTS); return; }
  const x = k as any;
  const tzOk = (tz: unknown) => { try { return typeof tz === "string" && tz.length < 60 && !!new Intl.DateTimeFormat("en-US", { timeZone: tz }); } catch { return false; } };
  // a kitchen of a shape this copy knows (round one's, or round two's), checked whole; a newer one is refused whole,
  // never half-read, and the owner's OS is told so (family-copy.ts: kitchen false)
  const kv = x?.v === 1 || x?.v === STORE_V ? x.v : null;
  const store = kv && tzOk(x.tz) ? storeFrom(x.store, x.tz) : null;
  if (!store || !NAME.test(meta.person) || store.dishes.length > MAX.dishes * 2 || store.weeks.length > 100 || store.house.length > 5000 || Object.keys(store.days).length > 5000)
    throw bad("That isn't a kitchen from the owner's OS.");
  delete store.copied;
  const has = Array.isArray(x.has) ? (x.has as unknown[]).filter((w): w is string => typeof w === "string" && /^[a-z]{1,20}$/.test(w)).slice(0, 16) : undefined;
  writeWhole(FILE, { v: 1, at: meta.at, person: meta.person, owner: String(meta.owner).slice(0, 60), cursor: Math.max(0, Math.floor(meta.cursor) || 0), tz: x.tz, kv: kv!, ...(has ? { has } : {}), store } satisfies Feed);
  cache.mtime = -1;
  // the weekly note is looked at as each kitchen comes (about once a minute), as well as every five minutes
  if (features.on("kitchen")) { try { tick(); } catch (e) { console.error(`kitchen copy: the weekly note couldn't be checked (${String((e as Error)?.message ?? e).slice(0, 120)})`); } }
}

// ── this person's changes, on their way ────────────────
const youOf = (f: Feed): Who => ({ name: f.person, role: "family" });
/** Made here and not taken by the owner's OS yet, oldest first (one that couldn't be carried over isn't on its way). */
const pendingOf = (f: Feed, list = mine()) => list.filter((c) => c.seq > f.cursor && !c.lost);
const onceOf = (f: Feed, id: string) => `${f.person}:${id}`;
/** The kitchen as it stands here: what came over, with this person's changes still on their way applied in order (one
 *  that no longer goes through is left out; the owner's OS will say why). */
function built(f: Feed, list = mine()) {
  const clock = now(), today = dayOf(clock, f.tz), s = structuredClone(f.store), waiting = pendingOf(f, list);
  // (each a millisecond after the one before it, and all of them before `t`, the time a change made now gets: two things
  // used up are never gone at the very same moment, so the last one's Undo is the one offered. Just after midnight they
  // count on from it instead of back, so none of them falls on yesterday, where a batch's Undo wouldn't find it)
  const t = dayOf(clock - waiting.length, f.tz) === today ? clock : clock + waiting.length;
  for (const [i, c] of waiting.entries()) {
    const at = t - waiting.length + i;
    // (each by the rules of the envelope it goes in, as the owner's OS will run it: round four)
    // (and when it was made, as the owner's OS takes it: the last rename is the one made last: fix pass 1, S-H4)
    const made = madeWhen(String(c.at));
    try { apply(s, c.action as Action, youOf(f), { today, nowMs: at, tz: f.tz, newId: seededIds(c.id), once: onceOf(f, c.id), owner: f.owner, ...(made !== undefined ? { made } : {}), ...((c.kv ?? 2) >= KV_R4 ? {} : { older: true }) }); } catch { /* refused there too */ }
  }
  return { s, today, t };
}
function info(f: Feed, list = mine()): KitchenCopy {
  const t = Date.now(), ours = new Map(list.map((c) => [c.id, c]));
  const results = resultsHere(), no = new Set(results.filter((r) => r.kind === "kitchen" && !r.ok).map((r) => r.id));
  // a refusal goes away by itself once a later change of the same thing has gone through on the owner's OS
  const fixed = (r: { id: string }) => {
    const was = ours.get(r.id)!, about = aboutOf((was.action ?? {}) as Action);
    return list.some((c) => c.seq > was.seq && c.seq <= f.cursor && !no.has(c.id) && !c.lost && aboutOf((c.action ?? {}) as Action) === about);
  };
  const labelOf = (c: FamilyChange) => { const kind = (c.action as Action | undefined)?.kind; return (kind && ACTION_LABEL[kind]) || "A change"; };
  const refused = results.filter((r) => r.kind === "kitchen" && !r.ok && ours.has(r.id) && !ours.get(r.id)!.lost && t - Date.parse(r.at) < REFUSED_MS && !fixed(r))
    .map((r) => ({ id: r.id, what: labelOf(ours.get(r.id)!), why: r.why ?? "", at: r.at })).slice(-3);
  // what couldn't be carried over across the update, in one line, for a day (or until each was done again)
  const lost = list.filter((c) => c.lost && t - Date.parse(c.lost) < LOST_MS && !fixed(c));
  if (lost.length) {
    const labels = [...new Set(lost.map(labelOf))].map((l, i) => (i ? l.charAt(0).toLowerCase() + l.slice(1) : l));
    const what = labels.length > 1 ? `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}` : labels[0];
    refused.unshift({ id: lost[0].id, what, why: lost.length > 1 ? "They were made just before the update and couldn't be carried over. Do them again." : "It was made just before the update and couldn't be carried over. Do it again.", at: lost[0].lost! });
  }
  // her scans parked here on their way, which the owner's OS looks up as they arrive while its switch is on (round three)
  const asking = f.store.settings.lookup ? [...new Set(pendingOf(f, list).flatMap((c) => { const a = c.action as Action | undefined; return a?.kind === "scan" && a.park && a.did && "parked" in a.did && typeof a.when === "string" && ownerHas(f, "wait") ? [String(a.code)] : []; }))] : [];
  return { person: f.person, owner: f.owner, at: f.at, stale: !(t - Date.parse(f.at) < FAMILY_STALE_MINUTES * 60_000), pending: pendingOf(f, list).length, refused, ...(asking.length ? { asking } : {}) };
}

/** The round-one changes on their way, carried over into round two's shape (see the top of this file). Run before
 *  anything replays them or the owner's OS takes them; does nothing once there are none. */
export function carry() {
  let f: Feed | null;
  try { f = feedHere(); } catch { return; }
  if (!f) return;
  const out = carriedOver(f, mine());
  if (!out) return;
  reviseChanges(out);
  generation++; // (the page is worked out again)
}
/** carry()'s work, in memory only: each round-one change of `list` on its way, in round two's shape (or marked as not
 *  carried over), by id. Null when there's none. Writes nothing: carry() saves it, the agent's look only reads it. */
function carriedOver(feed: Feed, list: FamilyChange[]): Map<string, FamilyChange> | null {
  if (!list.some((c) => c.kv === undefined && c.seq > feed.cursor)) return null;
  const s = structuredClone(feed.store), marks = new Set<string>(), at = new Date().toISOString(), out = new Map<string, FamilyChange>();
  // each change at the time it was made, on the kitchen's own clock
  const clock = (c: FamilyChange) => { const ago = Date.now() - Date.parse(c.at); return now() - (Number.isFinite(ago) && ago > 0 ? ago : 0); };
  for (const c of pendingOf(feed, list)) {
    const t = clock(c), today = dayOf(t, feed.tz);
    let a = c.action as Action;
    if (c.kv === undefined) {
      const filled = Date.parse(feed.at) <= Date.parse(c.at) && a && typeof a === "object" ? carried(feed, s, a, today, marks) : null;
      if (!filled) { out.set(c.id, { ...c, kv: 2, lost: at }); continue; }
      out.set(c.id, { ...c, kv: 2, action: (a = filled) });
    }
    try {
      apply(s, a, youOf(feed), { today, nowMs: t, tz: feed.tz, newId: seededIds(c.id), once: onceOf(feed, c.id), older: true });
      if (a.kind === "day.cooked") { const m = s.days[a.day]?.cooked?.id; if (m) marks.add(m); }
    } catch { /* refused there too: the owner's OS says why */ }
  }
  return out;
}
/** One round-one change in round two's shape, filled in only from what's known: the kitchen it was made on (`s`: what
 *  came over with her earlier changes on it) and, for an Undo, the mark her own earlier Cooked it made (`marks`). Null
 *  when something it needs isn't there to name. */
function carried(f: Feed, s: Store, a: Action, today: string, marks: Set<string>): Action | null {
  if (!(ACTION_KINDS as readonly string[]).includes(a.kind)) return a;
  const there = (id: unknown) => s.house.some((h) => h.id === id && !h.gone);
  switch (a.kind) {
    case "house.gone": case "cleanout": return a.rev === undefined && a.after === undefined && !there(a.id) ? null : asSent(f, s, a, today);
    case "day.cooked": {
      if (a.other !== undefined) return a;
      const saw = a.saw === undefined ? s.days[a.day]?.dinner : a.saw;
      return saw ? asSent(f, s, { ...a, saw }, today) : null;
    }
    case "day.uncook": {
      const m = s.days[a.day]?.cooked;
      if (!m) return null;
      return { ...a, saw: m.id && marks.has(m.id) ? m.id : a.saw ?? m.id ?? m.at };
    }
    case "list.check": {
      if (a.done) return asSent(f, s, a, today);
      const w = s.weeks.find((x) => x.id === a.week), c = w && Object.hasOwn(w.checked, a.key) ? w.checked[a.key] : undefined;
      return c ? { ...a, tick: tickOf(c) } : null;
    }
    case "trip.done": {
      const i = s.weeks.findIndex((w) => w.id === a.week);
      if (i < 0) return null;
      // (for the list as she saw it: what round one sent of it, its total, has to be what it shows here)
      const list = listFor(s, i, today);
      return a.saw === undefined || tripRough(list) === a.saw ? { ...a, list: listToken(a.week, list) } : null;
    }
    default: return a;
  }
}
const notYet = () => bad(`Kitchen hasn't come over from ${ownerOf(read() as Feed | null)}'s OS yet. It comes with the Family month once Kitchen is on there; check back in a few minutes.`, 409);

/** The page, as this OS's screen and phone show it. Worked out again only when something came over, a change was made
 *  here, or the day or hour moved (the screen and a phone each look every minute or so). */
let seen: { key: string; page: KitchenView } | null = null;
export function page(): KitchenView {
  carry();
  const f = feedHere();
  if (!f) throw notYet();
  const t = now(), key = `${generation}:${mine().at(-1)?.seq ?? 0}:${dayOf(t, f.tz)}:${Math.floor(t / 3_600_000)}`;
  if (seen?.key !== key) { const { s, today } = built(f); seen = { key, page: view(s, today, f.tz) }; }
  // (with the product pictures the owner's OS sent: round four)
  return cuts.withPictures({ ...seen.page, copy: info(f) });
}
/** The page as this person's screen shows it, for her household agent's look (server/kitchen-agent.ts): what came over
 *  with her changes still on their way applied, worked out in memory. Round-one changes still on their way are carried
 *  over in memory exactly as page()'s carry() would (review 11-29: the look has to say what her screen says), but it
 *  never runs carry() (which rewrites her list of changes) and keeps nothing: every file here stays byte for byte. */
export function look(): KitchenView {
  const f = feedHere();
  if (!f) throw notYet();
  const list = mine(), out = carriedOver(f, list), queue = out ? list.map((c) => { const n = out.get(c.id); return n && n.seq === c.seq ? n : c; }) : list; // (as reviseChanges keeps it)
  const { s, today } = built(f, queue);
  return { ...view(s, today, f.tz), copy: info(f, queue) };
}
/** One change here: checked against the kitchen as it stands here, then kept until the owner's OS takes it. */
type Acted = { ok: true; pending: true; note?: string; id?: string; unknown?: true; open?: string; waiting?: string; wait?: string; did?: unknown; view: KitchenView };
const ownerHas = (f: Feed, w: string) => Array.isArray(f.has) && f.has.includes(w);
/** A change as an owner's OS of this one's age keeps it: refused here when that OS would drop what it's for or couldn't
 *  check it, or sent without a part it would drop that nothing depends on (fix 1, Sol H3 / Astra L5). Naming a waiting
 *  scan or keeping a looked-up name is never sent with its identity or its yes taken off, as if it had gone through
 *  (final fix pass, A1). An owner's OS from round three keeps all of it. */
function fitForOwner(f: Feed, a: Action): Action {
  const o = OwnerOf(f);
  if (!ownerHas(f, "wait")) {
    if (a.kind === "unnamed.drop") throw bad(`${o}'s OS needs its update before a waiting scan can be let go from here. Try again later.`, 409);
    if (a.kind === "house.add" && a.unnamed) throw bad(`${o}'s OS needs its update before a waiting scan can be named from here. Try again later.`, 409);
    if (a.kind === "house.change" && a.approve !== undefined) throw bad(`${o}'s OS needs its update before a looked-up name can be kept from here. Try again later.`, 409);
  }
  // (2026-12-29: three quarters full, a person's own number of days, the picture on the shelf)
  if (!ownerHas(f, "fills") && (("most" in a && a.most) || ("days" in a && a.days !== undefined) || ("look" in a && a.look !== undefined)))
    throw bad(`${o}'s OS needs its update before that can be saved from here. Try again later.`, 409);
  if (!ownerHas(f, "notes") && (a.kind === "house.add" || a.kind === "house.change") && a.note !== undefined) {
    if (plainText(a.note)) throw bad(`${o}'s OS needs its update before a note can be saved from here. Save it without the note, or try again later.`, 409);
    const { note: _n, ...rest } = a; a = rest as Action;
  }
  if (!ownerHas(f, "batch") && a.kind === "house.gone" && a.batch !== undefined) { const { batch: _b, ...rest } = a; a = rest; }
  return a;
}
export function act(a: unknown): Acted {
  carry();
  const f = feedHere();
  if (!f) throw notYet();
  // (the outside lookup is the owner's, on the owner's OS: round three)
  if (a && typeof a === "object" && (a as { kind?: unknown }).kind === "unnamed.lookup") throw bad(`Looking up the barcodes waiting is done on ${ownerOf(f)}'s OS.`, 403);
  if (!a || typeof a !== "object" || !(ACTION_KINDS as readonly string[]).includes((a as Action).kind)) throw bad("That isn't something Kitchen does.");
  // Pick several and its Undo go to the owner's OS as one change a thing (round three), each checked here as any change
  // is, by the version she saw: an owner's OS of any age knows them, and nothing is done twice or lost
  if ((a as Action).kind === "house.batch") return batch(f, a as Extract<Action, { kind: "house.batch" }>);
  if ((a as Action).kind === "house.unbatch") return unbatch(f, a as Extract<Action, { kind: "house.unbatch" }>);
  return one(f, a as Action);
}
const roomFor = (f: Feed, n: number) => { if (pendingOf(f).length + n > WAITING) throw bad(`${WAITING} changes are already on their way to ${ownerOf(f)}'s OS. Wait until it catches up, then make this one again.`, 429); };
type Staged = { c: { kind: "kitchen"; action: Action; kv: number }; id: string };
/** One change put on the kitchen as it stands here (`s`, changed in place), as it will go (`c`). Refused in plain words
 *  as the owner's OS would refuse it. */
function stage(f: Feed, s: Store, today: string, t: number, a: Action): { st: Staged; out: Applied } {
  const id = randomBytes(6).toString("hex");
  // ("eat it today", "good for about 6 days": counted from the day it was said, however late it gets there)
  if ("days" in a && a.days !== undefined) a = { ...a, said: today };
  const sent = asSent(f, s, a, today);
  const ctxOf = (older: boolean) => ({ today, nowMs: t, tz: f.tz, newId: seededIds(id), once: onceOf(f, id), owner: f.owner, made: Date.now(), ...(older ? { older: true } : {}) });
  // round four: with an owner's OS that keeps round four's rules, the change is worked out by them; when it would land
  // any differently by the older ones (a barcode's name set by the family, a parked scan counted after it met one
  // named meanwhile), it goes in round four's envelope, which an owner's OS from before leaves waiting rather than run
  // by the older rules (KV_R4). Without that owner's OS, by the older rules, as it will run it.
  const newer = ownerHas(f, "names"), r4 = newer && needsR4(a, s);
  let older: string | null = null;
  if (newer) { const probe = structuredClone(s); try { apply(probe, a, youOf(f), ctxOf(true)); older = JSON.stringify(probe); } catch { /* refused by the older rules */ } }
  const out = apply(s, a, youOf(f), ctxOf(!newer));
  // (round three's meaning in its own envelope; everything else as round two had it: A4)
  const kv = needsR5(sent) ? KV_R5 : r4 || (newer && older !== JSON.stringify(s)) ? KV_R4 : needsNew(sent) ? KV_NEW : 2;
  return { st: { c: { kind: "kitchen", action: sent, kv }, id }, out };
}
function keep(staged: Staged[]) {
  try { if (staged.length === 1) appendChange(staged[0].c, staged[0].id); else appendChanges(staged); }
  catch (e) {
    if (e instanceof ContentError) throw new KitchenError(e.code, e.message);
    // (a file that couldn't be written: plain words here, the detail in the journal)
    console.error(`kitchen copy: a change couldn't be kept (${String((e as Error)?.message ?? e).slice(0, 200)}); nothing was changed`);
    throw new KitchenError(503, UNSAVED);
  }
}
/** Pick several (fix 1, Sol M3 / Astra M6): every thing checked against ONE look at the kitchen here and both limits on
 *  what may wait, the single changes staged in order and kept in one write, the page worked out once. All of it, or
 *  (when every thing changed since it was picked) none of it, never half. */
function batch(f: Feed, a: Extract<Action, { kind: "house.batch" }>): Acted {
  const items = Array.isArray(a.items) ? a.items : [];
  if (!items.length) throw bad("Pick something first.");
  if (items.length > MAX.batch) throw bad(`Pick ${MAX.batch} at most, then do the rest.`);
  if (a.do !== "move" && a.do !== "used" && a.do !== "tossed") throw bad("Move, used up or thrown out.");
  if (a.do === "move" && !(typeof a.place === "string" && ["fridge", "freezer", "pantry", "other"].includes(a.place))) throw bad("Pick where it's kept: the fridge, the freezer, the pantry, or somewhere else.");
  if ((f.kv ?? 1) < STORE_V) throw bad(`${OwnerOf(f)}'s OS needs its update before the house list can be changed from here. It comes by itself; try again later.`, 409);
  roomFor(f, items.length);
  // the batch's own label (its one Undo names it), sent on each change; an owner's OS that doesn't keep one gets none
  const label = randomBytes(5).toString("hex");
  const { s, today, t } = built(f);
  const staged: Staged[] = [], changed: string[] = [], seen = new Set<string>();
  for (const x of items) {
    const h = s.house.find((y) => y.id === x?.id);
    if (!h || seen.has(h.id)) continue;
    seen.add(h.id);
    if (h.gone || String(h.rev) !== String(x.rev)) { changed.push(plainText(h.name).slice(0, 40)); continue; }
    const one = fitForOwner(f, a.do === "move" ? { kind: "house.move", id: h.id, rev: h.rev, place: a.place! } : { kind: "house.gone", id: h.id, how: a.do, rev: h.rev, batch: label });
    try { staged.push(stage(f, s, today, t, one).st); }
    catch (e) { if (!(e instanceof KitchenError) || e.code === 503) throw e; changed.push(plainText(h.name).slice(0, 40)); }
  }
  const note = batchNote(a.do, a.do === "move" ? a.place! : null, staged.length, changed);
  if (!staged.length) throw bad(`Nothing was changed. ${note}`, 409);
  keep(staged);
  return { ok: true, pending: true, note, view: cuts.withPictures({ ...view(s, today, f.tz), copy: info(f) }) };
}
/** The batch's one Undo: each thing it showed, by the mark it showed, checked here; room in the house and in what may
 *  wait for all of them first; kept in one write. */
function unbatch(f: Feed, a: Extract<Action, { kind: "house.unbatch" }>): Acted {
  const shown = Array.isArray(a.items) ? a.items : [];
  if (!shown.length || shown.length > MAX.batch) throw bad("That Undo is out of date. Look again.", 409);
  const { s, today, t } = built(f);
  const items = shown.flatMap((x) => { const h = s.house.find((y) => y.id === x?.id); return h?.gone?.batch && h.gone.batch === a.batch && markOf(h.gone) === x.mark ? [h] : []; });
  if (!items.length) throw bad("Those are back already, so there's nothing to undo.", 409);
  if (s.house.filter((x) => !x.gone).length + items.length > MAX.house) throw bad("The house list is full. Do a clean-out first.", 429);
  roomFor(f, items.length);
  const staged = items.map((h) => stage(f, s, today, t, { kind: "house.back", id: h.id, mark: markOf(h.gone!) }).st);
  keep(staged);
  return { ok: true, pending: true, note: unbatchNote(items.length, shown.length - items.length), view: cuts.withPictures({ ...view(s, today, f.tz), copy: info(f) }) };
}
function one(f: Feed, a: Action): Acted {
  if (JSON.stringify(a).length > ACTION_BYTES) throw bad("That's too much for one change.", 413);
  roomFor(f, 1);
  // the house list is round two's: an owner's OS that hasn't been brought up to date wouldn't know the change
  if ((f.kv ?? 1) < STORE_V && ROUND_TWO_KINDS.includes(a.kind)) throw bad(`${OwnerOf(f)}'s OS needs its update before the house list can be changed from here. It comes by itself; try again later.`, 409);
  // (a barcode's outside name is the owner's OS's own lookup's, never this copy's)
  if (a.kind === "scan" && "found" in a) { const { found: _drop, ...rest } = a; a = rest; }
  // (a scan carries when it was made here, for the waiting row on both OSes: fix 1)
  if (a.kind === "scan") a = { ...a, when: new Date().toISOString() };
  a = fitForOwner(f, a);
  const { s, today, t } = built(f);
  // a scan: what it does here, worked out first on a copy of the kitchen. One that changes nothing (it only opened a
  // level, or asked for a new thing's name) has nothing to send; one that does goes with what it did (`did`), so the
  // owner's OS can refuse it when that's no longer true there (review M3)
  let looking: string | null = null;
  if (a.kind === "scan") {
    const { did: _no, ...plain } = a;
    const probe = apply(structuredClone(s), plain as Action, youOf(f), { today, nowMs: t, tz: f.tz, newId: seededIds("probe"), owner: f.owner, ...(ownerHas(f, "names") ? {} : { older: true }) });
    // (with the owner's switch on, the owner's OS looks its name up as it arrives: her phone says so: round three)
    if (probe.did && "parked" in probe.did && f.store.settings.lookup && ownerHas(f, "wait")) looking = probe.waiting ? "Already waiting for a name. Looking up its name." : "New one. Looking up its name. If none is found, it waits for a name.";
    if (!probe.did) return { ok: true, pending: true, ...(probe.note ? { note: probe.note } : {}), ...(probe.unknown ? { unknown: true as const } : {}), ...(probe.open ? { open: probe.open, id: probe.open } : {}), view: cuts.withPictures({ ...view(s, today, f.tz), copy: info(f) }) };
    // (one that only brought up the one already waiting here says so, and which one, so the owner's OS adds nothing for
    // it and brings up only that very scan while it's still waiting there: fix pass 1 and final pass, S-H1; only to an
    // owner's OS that keeps round four's rules)
    a = { ...plain, did: probe.waiting && "parked" in probe.did && ownerHas(f, "names") ? { parked: true, again: true, wait: probe.waiting } : probe.did } as Action;
  }
  const { st, out } = stage(f, s, today, t, a);
  if (looking) out.note = looking;
  keep([st]);
  return { ok: true, pending: true, ...(out.note ? { note: out.note } : {}), ...(out.id ? { id: out.id } : {}), ...(out.unknown ? { unknown: true as const } : {}), ...(out.open ? { open: out.open } : {}),
    ...(out.waiting ? { waiting: out.waiting } : {}), ...(out.wait ? { wait: out.wait } : {}), ...(out.did ? { did: out.did } : {}), view: cuts.withPictures({ ...view(s, today, f.tz), copy: info(f) }) };
}
/** A change as it goes to the owner's OS. It's checked here against the kitchen as it stands here (the versions this
 *  person saw), and goes as made on what the owner's OS sent: each dish or house thing it names by the version that
 *  came over, or by this person's own change still on its way that last changed it (`after`), so it can't match an
 *  unrelated change made there meanwhile (review H1). A tick goes with the price and WIC mark the item has here, as
 *  this person saw it, unless the tick already says, and Trip done with the list as this person saw it (its token). */
const HOUSE_KINDS = new Set<Action["kind"]>(["house.gone", "house.more", "house.change", "house.level", "house.move", "cleanout"]);
function asSent(f: Feed, s: Store, a: Action, today: string): Action {
  const on = new Set(pendingOf(f).map((c) => c.id));
  const mineLast = (edit: string | null | undefined) => (edit?.startsWith(`${f.person}:`) && on.has(edit.slice(f.person.length + 1)) ? edit.slice(f.person.length + 1) : null);
  const houseRef = (id: unknown, rev: unknown): { rev?: number; after?: string } => {
    const last = mineLast(s.house.find((h) => h.id === id)?.edit);
    return last ? { after: last } : { rev: f.store.house.find((h) => h.id === id)?.rev ?? Number(rev) };
  };
  if (HOUSE_KINDS.has(a.kind)) {
    const { rev, after: _a, ...rest } = a as Action & { rev?: number; after?: string; id: string };
    return { ...rest, ...houseRef(rest.id, rev) } as Action;
  }
  if (a.kind === "list.check" && a.done) {
    const i = s.weeks.findIndex((w) => w.id === a.week), it = i < 0 ? undefined : listFor(s, i, today).find((x) => x.key === a.key);
    if (!it) return a;
    const { rev, after: _a, ...rest } = a;
    return { ...rest, price: a.price !== undefined ? a.price : it.price, wic: a.wic ?? it.wic, ...(it.from === "house" ? houseRef(a.item, rev) : rev !== undefined ? { rev } : {}) };
  }
  if (a.kind === "trip.done" && a.list === undefined) {
    const i = s.weeks.findIndex((w) => w.id === a.week);
    return i < 0 ? a : { ...a, list: listToken(a.week, listFor(s, i, today)) };
  }
  if (a.kind === "day.cooked" && a.other === undefined) {
    const d = s.days[a.day]?.dinner, x = d?.kind === "dish" ? s.dishes.find((y) => y.id === d.dish) : undefined;
    if (!x) return a;
    const { rev, after: _a, ...rest } = a, last = mineLast(x.edit);
    return { ...rest, ...(last ? { after: last } : { rev: f.store.dishes.find((y) => y.id === x.id)?.rev ?? Number(rev) }) };
  }
  if (a.kind !== "dish.edit") return a;
  const { after: _ignored, ...edit } = a;
  const x = s.dishes.find((d) => d.id === edit.id), last = mineLast(x?.edit);
  if (last) return { ...edit, after: last };
  return { ...edit, rev: f.store.dishes.find((d) => d.id === edit.id)?.rev ?? Number(edit.rev) };
}

// ── the weekly note, on this OS ────────────────────────
/** Which weeks the note went for (by the week's own name). Not there: none yet. There and unreadable: null, and the
 *  note waits rather than write over it. */
function readState(): { reminded: Record<string, string> } | null {
  let text: string;
  try { text = readFileSync(STATE, "utf8"); } catch (e) { return (e as NodeJS.ErrnoException)?.code === "ENOENT" ? { reminded: {} } : null; }
  try { const s = JSON.parse(text); return s && typeof s === "object" && s.reminded && typeof s.reminded === "object" && !Array.isArray(s.reminded) ? { reminded: s.reminded } : null; } catch { return null; }
}
/** The evening before the shopping day, from the owner's set hour, once a week: the same words as on the owner's OS. */
export function tick(): string {
  const f = feedHere();
  if (!f) return "no kitchen here yet";
  if (!(Date.now() - Date.parse(f.at) < NOTE_FRESH_MS)) return "the kitchen here is out of date";
  const t = now();
  const due = noteDue(f.store, dayOf(t, f.tz), t, f.tz);
  if (!due) return "not yet";
  const st = readState();
  if (!st) return "kitchen-copy.json couldn't be read, so the weekly note waits";
  if (Object.hasOwn(st.reminded, due.key)) return "weekly note already sent";
  // kept as sent only once it went (notify() keeps nothing while notifications are off here)
  if (!notify({ category: "family", key: `kitchen:${due.key}`, url: "/?family=kitchen", title: NOTE_TITLE })) return "the weekly note is due, but notifications are off here";
  st.reminded[due.key] = new Date(t).toISOString();
  writeWhole(STATE, { reminded: Object.fromEntries(Object.entries(st.reminded).sort((a, b) => a[1].localeCompare(b[1])).slice(-20)) });
  return "weekly note sent";
}

// ── routes ─────────────────────────────────────────────
export function register({ on, json, body }: Kit) {
  const NO_AGENTS = { error: "Kitchen is the family's own. Agents don't plan or change it." };
  // (Kitchen's own refusals say they're Kitchen's, as on the owner's OS: server/kitchen.ts)
  const mine = (method: string, pattern: string, h: Handler) =>
    on(method, pattern, async (req, res, url, params) => {
      if (req.headers.authorization) return json(res, 403, NO_AGENTS);
      try { return await h(req, res, url, params); }
      catch (e) { if (res.headersSent) return; const p = publicError(e); return json(res, p.code, { error: p.error, kitchen: true }); }
    });
  mine("GET", "/os/api/family/kitchen", (_q, res) => json(res, 200, page()));
  mine("POST", "/os/api/family/kitchen/do", async (req, res) => json(res, 200, act(await body(req, ACTION_BYTES * 2))));
  // round four: a product picture, from the ones the owner's OS sent (server/family-copy.ts), by barcode
  // (only while a kitchen is shared with this copy: Astra A-M6)
  mine("GET", "/os/api/family/kitchen/pic/:code", (q, res, _u, [code]) => sharing() ? pics.send(res, code, q) : pics.none(res));
  mine("GET", "/os/api/family/kitchen/cut/:code", (q, res, _u, [code]) => sharing() ? pics.send(res, code, q, cuts.CUTS) : pics.none(res));
  void cuts.measure().catch(() => {});
  // loading dishes from a file stays the owner's, on the owner's own OS
  mine("POST", "/os/api/family/kitchen/import", (_q, res) => {
    const o = ownerOf(read() as Feed | null);
    json(res, 409, { error: `This is a copy of ${o === "the owner" ? "the owner's" : `${o}'s`} Kitchen. Loading dishes from a file is done on ${o === "the owner" ? "their" : `${o}'s`} own OS.`, kitchen: true });
  });
  timers.every("family-kitchen", "Kitchen weekly note", TICK_EVERY, async () => tick(), {
    first: TEST_TICK || 60_000,
    what: "Sends this OS's own note the evening before the family's shopping day, from the kitchen that came over", on: () => features.on("kitchen"),
  });
}
