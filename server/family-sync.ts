// Keeping a family member's own copy of the Family month in step (Kira OS keeping the owner's; AGENTS.md §6t), the way
// a caller's copy of the team space is kept (server/team-sync.ts). The copy runs on their VM, which this OS can reach;
// this OS does all the reaching out, and the copy holds no key to it:
// - every 20 seconds, and a moment after anything changes in Family here, it pulls the answers given on the copy since
//   the last pass and puts each one through exactly what that person's family sign-in goes through here (applyRemote →
//   family.accept / pass / feedback / addWish / dropWish as { name, role: "family" }): an Accept is checked against both
//   calendars again and gets the same hold, planning turn and notification, under their name. Nothing else the copy
//   says is believed: who answered is the remote's name, whatever the change claims; an Accept that waited longer than
//   ACCEPT_MINUTES to get here is refused (press it again), and any answer older than OLD_DAYS (a copy put back from an
//   old backup) is too;
// - then it sends the month as that sign-in sees it here (family.forCopy: Bruce Works meetings as busy only, no planning
//   chat; never Finance) with how each pulled answer went. A month that hasn't changed goes once a minute, the copy's
//   "in step" clock (it says it's catching up after FAMILY_STALE_MINUTES without one).
// - Family → Kitchen rides along (server/kitchen.ts): while Kitchen is on here, each month goes with the kitchen as
//   forCopy() trims it (null once it's off: the copy's Kitchen goes), and a kitchen change made there (kind "kitchen")
//   is run through kitchen.act() as that person's family sign-in, in the order it was made, once however often it's
//   pulled (its id), the import never (it isn't a change). A change in Kitchen here reaches the copy a moment after.
// - What this OS takes from a copy is bounded: each answer is read up to a byte limit (stopped as soon as it passes it,
//   not after), one page of changes is handled a pass (PAGE; the rest wait for the next pass), the page's shape is
//   checked before any change in it is run, and neither request follows a redirect. The journal gets a fixed reason
//   code for a refused change, never its words (those are the person's, sent back to their copy).
// Config: family.remotes { "kira": "http://<her VM>:4100" } and env BWOS_FAMILY_KEYS "kira:<key>". On the copy:
// family.replica true and the same key as env BWOS_FAMILY_SYNC_KEY (server/family-copy.ts).
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { config, DATA } from "./config.ts";
import { ContentError } from "./content-files.ts";
import * as timers from "./timers.ts";
import * as features from "./features.ts";
import * as family from "./family.ts";
import * as kitchen from "./kitchen.ts";
import * as cuts from "./kitchen-cuts.ts";
import * as pics from "./kitchen-pics.ts";
import { OWNER } from "./instance.ts";
import { redact } from "./redact.ts";
import { dayOf, type ChangeResult, type FamilyChange, type FamilyFeed } from "../src/lib/family.ts";
import { ACTION_KINDS, KitchenError, KV_NEW, KV_R4, KV_R5, type Action } from "../src/lib/kitchen.ts";

type Handler = (req: IncomingMessage, res: ServerResponse, url: URL, params: string[]) => unknown;
type Kit = {
  on: (method: string, pattern: string, h: Handler) => void;
  json: (res: ServerResponse, code: number, body: unknown) => void;
};
type Remote = { name: string; url: string; key: string };
// behind: the copy was reached but isn't in step (it didn't take the kitchen it was sent)
type State = { cursor: number; lastOk: string | null; lastError: string | null; lastTry: string | null; lastSent: string | null; results: ChangeResult[]; behind?: boolean };
export type SyncResult = { person: string; ok: boolean; pulled: number; refused: number; sent: boolean; error: string | null };
const FILE = join(DATA, "family-sync.json");
const PAGE = 200; // changes handled a pass, at most
const CHANGES_BYTES = 8_000_000; // a page of changes, read at most (200 of the copy's largest, 32 KB each, fit)
const REPLY_BYTES = 64_000; // the copy's answer to a month
const RESULTS = 500; // how each of the last answers went, kept per copy (and sent back, the newest 100)
const KITCHEN_RESULTS = 200; // and of the last kitchen changes (the ones refused in the last day are sent back, 30 at most)
const ACCEPT_MINUTES = 60;
const OLD_DAYS = 3;
const HEARTBEAT_MS = 60_000;
const NOTE_HOURS = 12; // a note that took longer to get here is refused: "picking her up at 5" is no use the next day
const KINDS = new Set<FamilyChange["kind"]>(["accept", "pass", "back", "feedback", "wish", "drop", "note", "delivered", "kitchen"]);
const TZ = config.jot.timezone;
const cap = (n: string) => n.charAt(0).toUpperCase() + n.slice(1);

// ── where each copy is: data/family-sync.json (600; only this file writes it) ──
function load(): Record<string, State> {
  try { const s = JSON.parse(readFileSync(FILE, "utf8")); return s && typeof s === "object" ? s : {}; } catch { return {}; }
}
function stateOf(person: string): State {
  const s = load()[person];
  return { cursor: s?.cursor ?? 0, lastOk: s?.lastOk ?? null, lastError: s?.lastError ?? null, lastTry: s?.lastTry ?? null, lastSent: s?.lastSent ?? null, results: Array.isArray(s?.results) ? s.results : [], behind: s?.behind === true };
}
function save(person: string, st: State) {
  const all = load();
  all[person] = { ...st, results: [...st.results.filter((r) => r.kind !== "kitchen").slice(-RESULTS), ...st.results.filter((r) => r.kind === "kitchen").slice(-KITCHEN_RESULTS)] };
  mkdirSync(DATA, { recursive: true });
  const tmp = `${FILE}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(all), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, FILE);
}

/** Ask a family copy something, with this OS's key for it. Never follows a redirect, and reads at most `max` bytes of
 *  the answer (it stops reading the moment there's more). */
async function ask(r: Remote, method: "GET" | "POST", path: string, body: unknown, max: number): Promise<any> {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 15_000);
  try {
    let res: Response;
    try {
      res = await fetch(r.url + path, {
        method, redirect: "manual", signal: stop.signal,
        headers: { authorization: `Bearer ${r.key}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (e) {
      throw new Error(`${r.name}'s copy didn't answer (${(e as Error).message.slice(0, 80)})`);
    }
    if (res.status >= 300 && res.status < 400) { stop.abort(); throw new Error(`${r.name}'s copy answered with a redirect, which isn't followed`); }
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      const reader = res.body?.getReader();
      while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > max) { stop.abort(); throw new Error(`${r.name}'s copy sent more than ${Math.round(max / 1000)} KB, so none of it was used`); }
        chunks.push(value);
      }
    } catch (e) {
      if (size > max) throw e;
      throw new Error(`${r.name}'s copy stopped answering partway (${(e as Error).message.slice(0, 80)})`);
    }
    let data: any = null;
    try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { /* not JSON */ }
    if (!res.ok) throw new Error(`${r.name}'s copy said ${res.status}${data?.error ? `: ${String(data.error).slice(0, 120)}` : ""}`);
    return data;
  } finally { clearTimeout(timer); }
}
/** A page of changes as a copy sends it, checked whole before any of it is used: the newest number there, and the
 *  changes after `since` in order, each one numbered. Anything else: null, and nothing in it is run. */
function pageOf(got: any, since: number): { latest: number; items: FamilyChange[] } | null {
  if (!got || typeof got !== "object" || !Number.isInteger(got.latest) || got.latest < 0 || !Array.isArray(got.items)) return null;
  let last = since;
  for (const c of got.items.slice(0, PAGE)) {
    if (!c || typeof c !== "object" || Array.isArray(c) || !Number.isInteger(c.seq) || c.seq <= last || c.seq > got.latest) return null;
    last = c.seq;
  }
  return { latest: got.latest, items: got.items.slice(0, PAGE) };
}

/** One answer pulled from a copy, checked again here as that person's family sign-in. "retry": the calendars couldn't
 *  be read, so it waits for the next pass (nothing after it is taken before it). */
// A refused change's result, with a fixed reason code for the journal (`code`, never sent to the copy or kept).
type Result = ChangeResult & { code?: string };
/** Is Kitchen still this copy's person's to see and change: a sign-in of theirs on this OS that's now something other
 *  than a family one (a viewer) gets neither the kitchen nor its changes run (Astra 3), whatever other sign-in has
 *  their name (every one of them must still be a family or owner one: Astra, round two). A copy whose person has no
 *  sign-in here goes by the copy's own key, as before. */
function kitchenShared(person: string) {
  const theirs = [...config.users.values()].filter((p) => p.name === person);
  return theirs.every((p) => p.role === "family" || p.role === "owner");
}
export async function applyRemote(person: string, c: FamilyChange, known: Set<string>): Promise<Result | "known" | "retry" | "update" | "newer"> {
  if (!c || typeof c.id !== "string" || !/^[a-f0-9]{12}$/.test(c.id) || !Number.isInteger(c.seq) || c.seq < 1) return { id: String(c?.id ?? "?").slice(0, 20), seq: Number(c?.seq) || 0, kind: c?.kind, ok: false, why: "That isn't an answer.", at: new Date().toISOString(), code: "not-an-answer" };
  if (known.has(c.id)) return "known";
  const base = {
    id: c.id, seq: c.seq, kind: c.kind, ...(typeof c.idea === "string" ? { idea: c.idea.slice(0, 20) } : {}), ...(typeof c.wish === "string" ? { wish: c.wish.slice(0, 20) } : {}),
    ...(c.kind === "wish" && typeof c.add?.title === "string" ? { title: c.add.title.replace(/\s+/g, " ").trim().slice(0, 120) } : {}),
    ...(c.kind === "delivered" && typeof c.noteId === "string" ? { noteId: c.noteId.slice(0, 20) } : {}),
  };
  const done = (why: string | null, code?: string): Result => ({ ...base, ok: why === null, why, at: new Date().toISOString(), ...(why === null ? {} : { code: code ?? "refused" }) });
  if (!KINDS.has(c.kind)) return done("That isn't an answer.", "unknown-kind");
  // a Kitchen change that already ran here (its receipt is saved with the change) went through, whenever it's pulled
  // again: nothing about how late it is now changes that
  if (c.kind === "kitchen") {
    try { if (kitchen.ran(`${person}:${c.id}`)) return done(null); }
    catch (e) { if (e instanceof KitchenError && e.code === 503) return "retry"; throw e; }
  }
  // whoever the copy says answered, here it's this copy's person, with a family sign-in's rights and nothing more
  const who = { name: person, role: "family" as const };
  const id = String(c.idea ?? "");
  const waited = Date.now() - Date.parse(String(c.at));
  const late = !(waited < ACCEPT_MINUTES * 60_000) || waited < -10 * 60_000;
  // a delivered mark is only ever true (the text went out), so it's taken however late; anything else that old isn't
  if (c.kind !== "delivered" && (!(waited < OLD_DAYS * 86_400_000) || waited < -10 * 60_000)) return done(`It took too long to reach ${OWNER}'s OS. Answer again if it still stands.`, "too-old");
  try {
    if (c.kind === "kitchen") {
      if (!features.on("kitchen")) return done(`Kitchen is switched off on ${OWNER}'s OS, so this didn't go through.`, "kitchen-off");
      if (!kitchenShared(person)) return done(`Kitchen isn't shared with this sign-in on ${OWNER}'s OS any more, so this didn't go through.`, "kitchen-not-shared");
      // a change from a copy still on round one lacks what round two checks (what she saw): it waits, with everything
      // after it, until that copy's update carries it over (Sol, round two); one the copy couldn't carry is refused in
      // the words her copy shows her. Round three's own envelope (KV_NEW: a note, a batch's one Undo, a waiting scan by
      // its identity) is taken here too; an owner's OS from before leaves it waiting the same way, so a rollback never
      // half does one (final fix pass, A4). One newer than this OS knows waits for this OS's update.
      // Round four's (KV_R4: a change that lands differently under round four's rules) too; an older envelope runs by
      // the older rules, as the copy that sent it showed it. The one after it (KV_R5: three quarters full, a number of
      // days, the plain picture) too: an owner's OS put back to before it leaves them waiting, never half done.
      if (c.kv !== 2 && c.kv !== KV_NEW && c.kv !== KV_R4 && c.kv !== KV_R5) return typeof c.kv === "number" && c.kv > KV_R5 ? "newer" : "update";
      if (c.lost) return done("It was made just before the update and couldn't be carried over. Do it again.", "kitchen-not-carried");
      const a = c.action as Action | undefined;
      // (a batch and its Undo come from a copy one change a thing; one sent whole is refused at this door: fix 1)
      if (!a || typeof a !== "object" || !(ACTION_KINDS as readonly string[]).includes(a.kind) || a.kind === "house.batch" || a.kind === "house.unbatch" || JSON.stringify(a).length > 32_000) return done("That isn't something Kitchen does.", "kitchen-unknown");
      // Quick dinner sets tonight: one pressed last night that only got here today isn't tonight's
      if (a.kind === "quick.pick" && dayOf(Date.parse(String(c.at)), TZ) !== dayOf(Date.now(), TZ)) return done("That was for an earlier night's dinner, so it wasn't set. Pick again if it still stands.", "kitchen-late");
      await kitchen.actFromCopy(a, who, { once: `${person}:${c.id}`, seed: c.id, at: String(c.at), kv: c.kv });
    } else if (c.kind === "note") {
      if (!(waited < NOTE_HOURS * 3_600_000)) return done(`It took too long to reach ${OWNER}'s OS, so it wasn't passed on. Ask again if it still stands.`, "note-late");
      family.noteFromCopy(person, { id: c.id, text: c.text, agent: c.agent });
    } else if (c.kind === "delivered") family.deliveredFromCopy(person, String(c.noteId ?? ""));
    else if (c.kind === "accept") {
      if (late) return done(`It took too long to reach ${OWNER}'s OS. Press Accept again if it still suits.`, "accept-late");
      await family.accept(id, who);
    } else if (c.kind === "pass") family.pass(id, false, who, c.reason);
    else if (c.kind === "back") family.pass(id, true, who);
    else if (c.kind === "feedback") family.feedback(id, { rating: c.rating, note: c.note }, who);
    else if (c.kind === "wish") family.addWish({ ...(c.add && typeof c.add === "object" ? c.add : {}) }, who);
    else family.dropWish(String(c.wish ?? ""), who);
    return done(null);
  } catch (e) {
    // Kitchen's file can't be opened here: the change waits for the next pass (nothing after it is taken before it)
    if (e instanceof KitchenError && e.code === 503) return "retry";
    if (e instanceof KitchenError) return done(e.message.slice(0, 400), `kitchen-${e.code}`);
    if (e instanceof ContentError) {
      if (e.code === 503 && c.kind === "accept") return "retry";
      const clashes = Array.isArray(e.extra?.clashes) ? (e.extra.clashes as string[]) : [];
      return done(`${e.message}${clashes.length ? ` ${clashes.join("; ")}.` : ""}`.slice(0, 400), `${c.kind}-${e.code}`);
    }
    console.error(`family sync: an answer from ${person}'s copy failed: ${redact(String((e as Error)?.message ?? e)).slice(0, 200)}`);
    return done(`Something went wrong on ${OWNER}'s OS. Try again in a minute.`, "error");
  }
}

// what each copy was last sent (but its time), so a month that hasn't changed goes only once a minute
const lastSig = new Map<string, string>();

/** One pass for one copy: take its answers, then send the month as it stands. */
async function syncOne(r: Remote): Promise<SyncResult> {
  const st: State = { ...stateOf(r.name), lastTry: new Date().toISOString() };
  const out: SyncResult = { person: r.name, ok: false, pulled: 0, refused: 0, sent: false, error: null };
  let waiting: string | null = null;
  try {
    // one page a pass: a copy with more waiting is taken on the next pass
    for (let tries = 0; tries < 2; tries++) {
      const got = pageOf(await ask(r, "GET", `/os/api/family-sync/changes?since=${st.cursor}&limit=${PAGE}`, undefined, CHANGES_BYTES), st.cursor);
      if (!got) throw new Error(`${r.name}'s copy sent something that isn't a list of answers, so none of it was used`);
      // a copy set up again counts from 1: read it all again (answers already taken are known by their ids)
      if (got.latest < st.cursor) { st.cursor = 0; continue; }
      const known = new Set(st.results.map((x) => x.id));
      for (const c of got.items) {
        const res = await applyRemote(r.name, c, known);
        if (res === "retry") { waiting = c.kind === "kitchen" ? `Kitchen couldn't be opened on ${OWNER}'s OS, so ${r.name}'s changes wait for the next pass.` : `${OWNER}'s calendars couldn't be read, so ${r.name}'s Accept waits for the next pass.`; break; }
        if (res === "update") { waiting = `${cap(r.name)}'s OS needs its update before its Kitchen changes can be taken. They wait until then.`; break; }
        if (res === "newer") { waiting = `${OWNER}'s OS needs its update before ${cap(r.name)}'s newest Kitchen changes can be taken. They wait until then.`; break; }
        if (res !== "known") {
          const { code, ...kept } = res;
          st.results.push(kept);
          known.add(kept.id);
          if (kept.ok) out.pulled++;
          // (the journal names a change only by a kind this OS knows and an id of the copy's own shape, never by what
          // the copy wrote there)
          else { out.refused++; console.error(`family sync: a change from ${r.name}'s copy was refused (${KINDS.has(kept.kind) ? kept.kind : "unknown"} ${/^[a-f0-9]{12}$/.test(kept.id) ? kept.id : "?"}): ${code ?? "refused"}`); }
        }
        st.cursor = Math.max(st.cursor, c.seq);
      }
      save(r.name, st);
      break;
    }
    // after taking (or refusing) an answer, the calendars as they are now: a refused Accept shows why on the copy at once
    const { from, to, month } = await family.forCopy(r.name, out.pulled + out.refused > 0);
    // Family → Kitchen, while it's on here (a kitchen that can't be made this pass is left out: the copy keeps its own)
    let kitchenFeed: unknown = null;
    if (features.on("kitchen") && kitchenShared(r.name)) {
      try { kitchenFeed = await kitchen.forCopy(); }
      catch (e) { kitchenFeed = undefined; console.error(`family sync: the kitchen for ${r.name}'s copy couldn't be made: ${redact(String((e as Error)?.message ?? e)).slice(0, 200)}`); }
    }
    const day = Date.now() - 86_400_000;
    // (Kitchen's refusals only to a copy Kitchen is still shared with: their words are the kitchen's)
    const results = [...st.results.filter((x) => x.kind !== "kitchen").slice(-100), ...(kitchenShared(r.name) ? st.results.filter((x) => x.kind === "kitchen" && !x.ok && Date.parse(x.at) > day).slice(-30) : [])];
    const feed: FamilyFeed = { v: 1, at: new Date().toISOString(), person: r.name, owner: OWNER, from, to, month, cursor: st.cursor, results, ...(kitchenFeed === undefined ? {} : { kitchen: kitchenFeed }) };
    const sig = JSON.stringify({ ...feed, at: "" });
    let behind: string | null = null;
    if (sig !== lastSig.get(r.name) || st.behind || !st.lastSent || Date.now() - Date.parse(st.lastSent) >= HEARTBEAT_MS - 2_000) {
      const said = await ask(r, "POST", "/os/api/family-sync/feed", feed, REPLY_BYTES);
      // the copy kept the month but not the kitchen with it: not in step, and it's sent again next pass
      if (kitchenFeed !== undefined && said?.kitchen === false) behind = `${cap(r.name)}'s OS didn't take the kitchen it was sent, so it isn't in step. It's sent again on the next pass.`;
      else lastSig.set(r.name, sig);
      // round four: the product pictures, to a copy that says it keeps them, when what it has differs (never fails the pass)
      if (kitchenFeed && typeof said?.pics === "string") {
        // (and the same ones cut out, to a copy that says it keeps those too)
        try { await picturesFor(r, "pics", said.pics); if (typeof said.cuts === "string") await picturesFor(r, "cuts", said.cuts, cuts.CUTS); }
        catch (e) { console.error(`family sync: pictures for ${r.name}'s copy didn't go (${redact(String((e as Error)?.message ?? e)).slice(0, 160)}); they're tried again on the next pass`); }
      }
      st.lastSent = feed.at;
      out.sent = true;
    }
    st.behind = !!behind;
    out.ok = !waiting && !behind;
    st.lastOk = new Date().toISOString();
    out.error = st.lastError = waiting ?? behind;
  } catch (e) {
    out.error = st.lastError = (e as Error).message;
    st.behind = false;
  } finally {
    save(r.name, st);
  }
  return out;
}

/** Send a copy the product pictures it hasn't got (round four): what it has, then up to PIC_PASS_BYTES of the missing
 *  ones with the whole list this OS keeps (so one this OS let go goes there too). The rest go on the next passes. */
const PIC_PASS_BYTES = pics.PASS_BYTES, PIC_PASS = pics.PASS_PICS;
async function picturesFor(r: Remote, path: "pics" | "cuts", theirs: string, box?: pics.Box) {
  const want = pics.list(box);
  if (pics.signature(want) === theirs) return;
  const got = await ask(r, "GET", `/os/api/family-sync/${path}`, undefined, 300_000);
  const have = new Set(Array.isArray(got?.have) ? (got.have as unknown[]).filter((x): x is string => typeof x === "string").slice(0, pics.MAX_PICS) : []);
  const add: { code: string; v: string; data: string }[] = [];
  let bytes = 0;
  for (const w of want) {
    if (have.has(w) || add.length >= PIC_PASS) continue;
    const [code, v] = w.split(":"), p = pics.read(code, box);
    if (!p || p.v !== v || bytes + p.bytes.length > PIC_PASS_BYTES) continue;
    add.push({ code, v, data: p.bytes.toString("base64") });
    bytes += p.bytes.length;
  }
  await ask(r, "POST", `/os/api/family-sync/${path}`, { keep: want, add }, REPLY_BYTES);
}
// one pass at a time, every copy in turn: a sync asked for while one runs waits for it, then runs with the newest state
let chain: Promise<unknown> = Promise.resolve();
export function syncAll(): Promise<SyncResult[]> {
  const run = async () => { const out: SyncResult[] = []; for (const r of config.family.remotes) out.push(await syncOne(r)); return out; };
  const next = chain.then(run, run);
  chain = next.catch(() => {});
  return next;
}
let soon: NodeJS.Timeout | null = null;
const SOON_MS = Number(process.env.BWOS_FAMILY_SYNC_SOON_MS) > 0 ? Number(process.env.BWOS_FAMILY_SYNC_SOON_MS) : 1_500;
/** A moment after Family changes here, tell the copies (several changes in a row go in one pass). */
function syncSoon() {
  if (soon || !config.family.remotes.length) return;
  soon = setTimeout(() => { soon = null; void syncAll(); }, SOON_MS);
  soon.unref();
}
/** For the Family view: each copy, where it is, and how the last pass went. */
export const status = () => config.family.remotes.map((r) => {
  const s = stateOf(r.name);
  return { person: r.name, host: new URL(r.url).host, lastOk: s.lastOk, lastError: s.lastError, lastTry: s.lastTry, behind: !!s.lastError && s.behind === true };
});

export function register({ on, json }: Kit) {
  if (config.family.remotes.length && config.family.calendar) {
    family.onChange(syncSoon);
    kitchen.onChange(syncSoon);
    // BWOS_FAMILY_SYNC_MS: a test or a sandbox sets its own pace (its first pass too)
    const every = Number(process.env.BWOS_FAMILY_SYNC_MS) > 0 ? Number(process.env.BWOS_FAMILY_SYNC_MS) : 20_000;
    timers.every("family-sync", "Family copies", every, async () => {
      const r = await syncAll();
      const bad = r.filter((x) => !x.ok);
      return bad.length ? { note: bad.map((x) => x.error).join("; "), warn: true } : `${r.length} in step`;
    }, { first: process.env.BWOS_FAMILY_SYNC_MS ? every : 5_000, what: "Sends each family copy (a family member's own OS) the Family month and pulls their answers back", on: () => features.on("family") });
  }
  // the owner: how the copies are doing, and Sync now (an agent key is refused)
  on("GET", "/os/api/family/copies", (req, res) => {
    if (req.headers.authorization) return json(res, 403, { error: "Agents can't see the family copies." });
    json(res, 200, { copies: status() });
  });
  on("POST", "/os/api/family/sync", async (req, res) => {
    if (req.headers.authorization) return json(res, 403, { error: "Agents can't run the sync." });
    if (!config.family.remotes.length || !config.family.calendar) return json(res, 404, { error: "No family member has a copy elsewhere (family.remotes)." });
    json(res, 200, { results: await syncAll(), copies: status() });
  });
}
