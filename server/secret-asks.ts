// The secret card (Lane E; docs/SECRET-CARD.md, AGENTS.md §6ag). An agent that needs a key or password asks for it
// (secrets.ask); the owner types it into a private card in Crew, Command → Needs you, Crew → Approvals or the phone app;
// the OS files it in the password manager through a hook (config secrets.filer: the value on its stdin, nothing else)
// and loads it where it was asked for: the agent's own Hermes settings (the Vault's write) or one of this OS's own
// service keys (the env file, server/env-file.ts, and the running process at once, child-env.ts keepSecret).
// The value lives only in the request that carries it. It is never stored here (not its length, a hash or any part),
// never logged, put in a notice or handed to the agent; it reaches the hook's stdin and the one place it was meant for.
// Agents ask, withdraw and read their own requests' outcomes; only the owner, signed in, ever gives one.
//
// One save, one outcome (fix pass 1, B):
//   • A save claims its request in one transaction (state "saving", with a claim of its own) before anything else
//     happens. Not now, expiry and a second save lose to a claim; a save loses to a request already closed or expired.
//     Only the claim's holder writes the final state; anything else gives the request back as it was ("waiting").
//   • Every request has an operation id (`op`, made with it). The hook gets `--op <id>`, and the attempt is recorded
//     (filed "unknown") before the hook runs. A hook that answers anything but 0, 3, 4 or 5, times out or is killed leaves
//     it "unknown": never "nothing was saved". A retry runs the hook again with the same name and op id, so a hook that
//     keeps the op id on its own item finishes that write instead of answering "taken".
//   • Once a request has filed (or might have), its name is frozen, and a retry files again (the hook's own item takes
//     the value typed now) before it loads: what's filed and what's loaded are the same value.
//   • A save the OS didn't live to finish (a restart) is "interrupted" on the next start, with the same honest words.
//   • An owner-started save (the /secret box, a phone's own) carries a token from the moment its box opens, so a retry or
//     a repeated phone secrets.give is the same request.
// The note that tells the agent (name and where it went, never the value) goes from here, to the chat the request came
// from: a message of the OS's own (server/chat-blocks.ts secretBlock, recorded as sent, server/sent-blocks.ts), which
// the owner's chat shows as a receipt row and never as the owner's words.
import { DatabaseSync } from "node:sqlite";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { config, DATA, ENV_FILE, HERMES_HOME } from "./config.ts";
import { childEnv, keepSecret } from "./child-env.ts";
import { ContentError } from "./content-files.ts";
import { EnvFileRefused, EnvKeyThere, envKeySet, envLineProblem, envLockPath, LOCK_WAIT_MS, lockPython, PYTHON, setEnvLine, sweepEnvTemps } from "./env-file.ts";
import { notify, tell } from "./notify.ts";
import { OWNER } from "./instance.ts";
import { redact } from "./redact.ts";
import { secretBlock } from "./chat-blocks.ts";
import { recordSent } from "./sent-blocks.ts";
import { every } from "./timers.ts";
import * as comms from "./comms.ts";
import * as features from "./features.ts";
import * as people from "./people.ts";
import * as square from "./square.ts";
import * as vault from "./vault.ts";
import { profileOf } from "./asks.ts";
import type { Action, Param } from "./agent-routes.ts";
import {
  boundSay, doneSay, FILE_ONLY_NO_FILER, FILER_GONE, frozenSay, interruptedSay, isOsPlace, lineSay, loadStartedSay, lockedSay, OS_PLACES, osPlace, partSay,
  placeKey, placeLabel, PM_REFUSED, readSay, refusedSay, REPLACE_ONLY, replaceSay, sealedSay, setAsideSay, soFarSay, takenSay, UNDER_WAY, unknownSay, whereLines,
  type Place,
} from "../src/lib/secret-card.ts";

type Handler = (req: IncomingMessage, res: ServerResponse, url: URL, params: string[]) => unknown;
type Kit = { on: (method: string, pattern: string, h: Handler) => void; json: (res: ServerResponse, code: number, body: unknown) => void; agentOf: (req: IncomingMessage) => string | null };

const ID = /^SEC-[0-9A-F]{8}$/;
const TALK = /^[A-Za-z0-9_.:-]{1,128}$/;
const TOKEN = /^[A-Za-z0-9_-]{16,64}$/;
const DAY = 86_400_000, OPEN_MAX = 5, VALUE_MAX = 8192, BODY_MAX = 16 * 1024;
// every refusal here is written for the owner (plain: true lets the card show it as it is, src/lib/plain-error.ts)
const bad = (msg: string, code = 400, extra?: Record<string, unknown>) => new ContentError(code, msg, { plain: true, ...extra });
const iso = (ms = Date.now()) => new Date(ms).toISOString();
const UNSAFE_HOOK = "The password manager hook on this OS isn't set up safely, so it wasn't run. Nothing was saved.";
export const SIGN_IN_FIRST = "Secrets can only be handed over with the owner sign-in on. Turn it on first.";
const filer = () => config.secrets.filer;
const HOOK_NO_LOCK = "The OS's settings file can't be locked on this computer, so the password manager hook wasn't run. Nothing was sent.";
/** Test-only stand-ins (fix pass 2): under the test runner only (NODE_ENV=test), from the JSON file BWOS_TEST_SECRET_KNOBS
 *  names, read at each use. Never on a real OS. */
function knob(name: string): unknown {
  const file = process.env.BWOS_TEST_SECRET_KNOBS;
  if (process.env.NODE_ENV !== "test" || !file) return undefined;
  try { return (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>)[name]; } catch { return undefined; }
}

// ── storage: the request, never the value ────────────────
mkdirSync(DATA, { recursive: true });
const FILE = join(DATA, "secret-asks.sqlite");
if (!existsSync(FILE)) writeFileSync(FILE, "", { mode: 0o600 }); else chmodSync(FILE, 0o600);
const db = new DatabaseSync(FILE);
db.exec("pragma journal_mode = wal; pragma busy_timeout = 5000;");
db.exec(`
  create table if not exists secret_asks (
    id text primary key, agent text not null, profile text, talk text, name text not null, place text not null default '',
    env text, why text not null default '', by_owner integer not null default 0, state text not null default 'waiting',
    filed text not null default 'no', loaded text not null default 'no', created_at text not null, saved_at text, closed_at text);
  create index if not exists secret_asks_agent on secret_asks(agent, state);
`);
// the columns fix pass 1 added (a store from before gets them once; nothing in it changes otherwise)
{
  const has = new Set((db.prepare("pragma table_info(secret_asks)").all() as { name: string }[]).map((c) => c.name));
  for (const [col, type] of [["op", "text"], ["token", "text"], ["claim", "text"], ["taken", "text"], ["said", "text"], ["tell", "integer not null default 1"],
    ["interrupted", "integer not null default 0"], ["attempt_at", "text"], ["note", "text not null default ''"], ["note_talk", "text"],
    ["note_tries", "integer not null default 0"], ["note_after", "text"], ["taken_mark", "text"], ["kind", "text not null default ''"]] as const) {
    if (!has.has(col)) db.exec(`alter table secret_asks add column ${col} ${type}`);
  }
  db.exec("create unique index if not exists secret_asks_token on secret_asks(token) where token is not null");
  for (const r of db.prepare("select id from secret_asks where op is null").all() as { id: string }[])
    db.prepare("update secret_asks set op = ? where id = ?").run(newOp(), r.id);
  db.exec("update secret_asks set filed = 'unknown' where filed = 'failed'"); // (the build before said "failed" for any non-zero exit)
}
// A save that was going when the OS stopped: the request is the owner's again, marked, its outcome as it was recorded
// (a hook that may have run is "unknown"; the card says so and offers the same retry).
db.prepare("update secret_asks set state = 'waiting', claim = null, interrupted = 1 where state = 'saving'").run();
sweepEnvTemps(ENV_FILE); // a temp file a killed write left beside the env file holds every key

type Row = { id: string; agent: string; profile: string | null; talk: string | null; name: string; place: string; env: string | null;
  why: string; by_owner: number; state: "waiting" | "saving" | "saved" | "closed" | "expired"; filed: "no" | "unknown" | "yes";
  // "started": the write into the place began and the OS didn't live to say how it ended (fix pass 2, B4)
  loaded: "no" | "yes" | "failed" | "started"; created_at: string; saved_at: string | null; op: string; token: string | null; claim: string | null;
  taken: string | null; taken_mark: string | null; said: string | null; tell: number; interrupted: number; note: "" | "waiting" | "sent" | "failed"; note_talk: string | null;
  note_tries: number;
  // "locked-note": a locked note's own save (server/messages.ts fileLocked). Its value is the note's, so it's never a card:
  // nobody can finish it with another value, or set it aside, from anywhere but the note
  kind: "" | "locked-note" };
const rowOf = (id: string) => db.prepare("select * from secret_asks where id = ?").get(id) as Row | undefined;
function newOp() { return `op-${randomBytes(8).toString("hex")}`; }
const newId = () => `SEC-${randomBytes(4).toString("hex").toUpperCase()}`;
// a waiting request runs out after a day (read lazily: every read and every give looks first). One that may have filed,
// or may have been loaded, stays until it's saved or set aside: letting it run out would lose track of where it went.
const expire = () => db.prepare("update secret_asks set state = 'expired', closed_at = ? where state = 'waiting' and filed = 'no' and loaded != 'started' and created_at < ?").run(iso(), iso(Date.now() - DAY));
/** Something may already have happened: it may be filed, or its loading began. Its name and its choices hold from now. */
const touched = (r: Pick<Row, "filed" | "loaded">) => r.filed !== "no" || r.loaded === "started";

const listeners = new Set<() => void>();
export function onSecretsChanged(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; }
const changed = () => { for (const fn of listeners) { try { fn(); } catch { console.error("[secrets] A change listener failed."); } } };

const nameOf = (r: Pick<Row, "agent" | "profile">) =>
  config.hermes.profiles.find((p) => p.id === r.profile)?.name ?? (r.agent ? r.agent.charAt(0).toUpperCase() + r.agent.slice(1) : OWNER);
function placeOfRow(r: Pick<Row, "place" | "env">): Place {
  const id = r.place.slice(3);
  return r.place === "agent" ? { kind: "agent", env: r.env ?? "" } : r.place.startsWith("os:") && isOsPlace(id) ? { kind: "os", id } : { kind: "none" };
}

// ── what an agent may ask for ────────────────────────────
function cleanName(v: unknown) {
  const name = typeof v === "string" ? redact(v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim()) : "";
  if (name.length < 3 || name.length > 80) throw bad("name is the words it will be saved under: 3 to 80 characters on one line");
  if (name.startsWith("-") || name.includes('"')) throw bad("name can't start with a dash or hold a double quote");
  return name;
}
function placeOf(raw: unknown, env: unknown, profile: string | null): Place {
  const p = raw === undefined || raw === null ? "" : typeof raw === "string" ? raw.trim() : null;
  const which = `place is left out (the password manager only), agent (with env), or one of ${Object.keys(OS_PLACES).map((id) => `os:${id}`).join(", ")}`;
  if (p === "") {
    if (!filer()) throw bad(`This OS has no password manager connected, so say where it goes: ${which.slice(which.indexOf("agent"))}`);
    return { kind: "none" };
  }
  if (p === "agent") {
    if (!profile) throw bad("place agent loads it into your own Hermes settings, and you have none on this OS");
    const name = typeof env === "string" ? env.trim() : "";
    if (!name) throw bad("place agent needs env: the UPPER_SNAKE name it goes in, like MADE_UP_API_KEY");
    try { vault.checkName(name); } catch (e: any) { throw bad(e.message); }
    return { kind: "agent", env: name };
  }
  const id = p?.slice(3) ?? "";
  if (p?.startsWith("os:") && isOsPlace(id)) return { kind: "os", id };
  throw bad(which);
}
/** Whether a key is there now, read from the file itself (fix pass 2, C2), never from what the running OS holds: the env
 *  file can change under it (by hand, a script). The write checks again under the file's lock (C3). */
function isSet(p: Place, profile: string | null) {
  if (p.kind === "os") return envKeySet(ENV_FILE, osPlace(p.id).env);
  if (p.kind !== "agent" || !profile) return false;
  try { return vault.list(profile).vars.some((v) => v.name === p.env); } catch { return false; }
}

// Resolve the destination once, before the owner sees the card. An unavailable
// configured manager must never turn a manager-only request into a readable one.
function agentDestination(b: Record<string, unknown>, name: string, profile: string | null): Place {
  const omitted = b.place == null || (typeof b.place === "string" && !b.place.trim());
  if (filer() || !profile || !omitted) return placeOf(b.place, b.env, profile);
  // A label is not a setting name. Use a separate namespace and distinguish
  // labels that normalize to the same text, even across retries and restarts.
  const stem = name.toUpperCase().replace(/[^A-Z0-9]+/g, "_").slice(0, 47).replace(/^_+|_+$/g, "") || "KEY";
  const suffix = createHash("sha256").update(name).digest("hex").slice(0, 10).toUpperCase();
  return placeOf("agent", b.env ?? `VAULT_${stem}_${suffix}`, profile);
}

export function ask(input: any, agent: string) {
  const b = input ?? {};
  expire();
  const profile = profileOf(agent);
  const name = cleanName(b.name), place = agentDestination(b, name, profile);
  const why = redact(String(b.why ?? "").replace(/\s+/g, " ").trim()).slice(0, 200);
  const talk = b.talk === undefined || b.talk === null || b.talk === "" ? null : String(b.talk);
  if (talk !== null && !TALK.test(talk)) throw bad("talk is the id of the chat you're in, if you know it");
  const dup = db.prepare("select * from secret_asks where agent = ? and by_owner = 0 and state in ('waiting', 'saving') and name = ? and place = ? and coalesce(env, '') = ?")
    .get(agent, name, placeKey(place), place.kind === "agent" ? place.env : "") as Row | undefined;
  if (dup) return { ...mineShape(dup), duplicate: true };
  const open = Number((db.prepare("select count(*) n from secret_asks where agent = ? and by_owner = 0 and state in ('waiting', 'saving')").get(agent) as { n: number }).n);
  if (open >= OPEN_MAX) throw bad(`You already have ${OPEN_MAX} requests waiting on ${OWNER}. Wait for those before asking again.`, 429);
  const id = newId();
  db.prepare("insert into secret_asks (id, agent, profile, talk, name, place, env, why, created_at, op) values (?,?,?,?,?,?,?,?,?,?)")
    .run(id, agent, profile, talk, name, placeKey(place), place.kind === "agent" ? place.env : null, why, iso(), newOp());
  const r = rowOf(id)!;
  changed();
  // who is asking, never what for (summaries only, notify.ts)
  notify({ category: "approvals", urgency: "high", key: `secret:${id}`, url: features.on("approvals") ? "/?crew=approvals" : "/?view=command", title: `${nameOf(r)} is asking for a secret` });
  return { ...mineShape(r), duplicate: false };
}
// (a request being saved reads as waiting to its agent: nothing has happened yet that it could act on)
const mineShape = (r: Row) => ({ id: r.id, name: r.name, place: r.place || null, ...(r.place === "agent" && { env: r.env }), state: r.state === "saving" ? "waiting" : r.state,
  outcome: { filed: r.filed, loaded: r.loaded === "started" ? "unknown" : r.loaded } });
export function mine(agent: string) {
  expire();
  return (db.prepare("select * from secret_asks where agent = ? and by_owner = 0 and (state in ('waiting', 'saving') or created_at >= ?) order by created_at desc limit 50")
    .all(agent, iso(Date.now() - 7 * DAY)) as Row[]).map(mineShape);
}

// This is a withdrawal by the requester, not an owner reply. Do not post
// an owner "set aside" receipt back into the agent's ongoing conversation.
function withdraw(id: string, agent: string) {
  expire();
  if (!agent || !ID.test(id)) throw bad("There's no such request.", 404);
  const done = db.prepare(`update secret_asks set state = 'closed', closed_at = ?
    where id = ? and agent = ? and by_owner = 0 and state = 'waiting'
      and filed = 'no' and loaded = 'no' and interrupted = 0`).run(iso(), id, agent);
  if (done.changes) {
    changed();
    return { id, state: "closed" };
  }
  const r = rowOf(id);
  if (!r || r.agent !== agent || r.by_owner) throw bad("There's no such request.", 404);
  if (r.state === "saving") throw bad("A save is in progress. Check again when it finishes.", 409);
  if (r.state === "waiting") throw bad("A save may have started. Only the owner can set this card aside.", 409);
  return { id, state: r.state };
}

// ── the owner: the cards, giving, setting aside ──────────
/** Where a request stands, in the owner's words, when it isn't simply waiting (null then). */
function statusOf(r: Row): string | null {
  const place = placeOfRow(r);
  if (r.loaded === "started" && place.kind !== "none") return loadStartedSay(placeLabel(place, nameOf(r)));
  if (r.interrupted) return interruptedSay(r.name, r.filed);
  if (r.filed === "unknown") return unknownSay(r.name);
  if (r.filed === "yes" && r.loaded === "failed" && place.kind !== "none") return partSay(r.name, placeLabel(place, nameOf(r)));
  return null;
}
function card(r: Row) {
  const place = placeOfRow(r), agent = nameOf(r);
  return {
    id: r.id, agent, profile: r.profile, talk: r.talk, name: r.name, place: r.place || null, why: r.why, byOwner: !!r.by_owner,
    where: whereLines({ place, agent, filer: !!filer() }), replaces: isSet(place, r.profile) ? replaceSay(place, agent) : null,
    // their own lines: "<agent> will be able to read this value." (bold), "<agent> never sees what you type."
    read: r.profile ? readSay(place, agent) : null, sealed: r.profile ? sealedSay(place, agent) : null,
    filed: r.filed, loaded: r.loaded, created: r.created_at, saving: r.state === "saving",
    // the name can't change once it may be in the password manager; Replace it is offered only right after "taken"
    frozen: touched(r), taken: r.taken !== null && r.taken === r.name, replaceable: !!r.taken_mark, status: statusOf(r),
  };
}
export type SecretCard = ReturnType<typeof card>;
export function list() {
  expire();
  // an owner-started request is a card only once something may have happened (it's otherwise still in its own box)
  const waiting = (db.prepare("select * from secret_asks where state in ('waiting', 'saving') and kind = '' and (by_owner = 0 or filed != 'no' or interrupted = 1 or loaded = 'started') order by created_at").all() as Row[]).map(card);
  const places = Object.entries(OS_PLACES).map(([id, p]) => ({ id: `os:${id}`, label: p.label, set: envKeySet(ENV_FILE, p.env) }));
  return { waiting, filer: !!filer(), places, now: Date.now() };
}
export const waitingCards = () => list().waiting;

// One hand-over at a time across requests (two cards saved together run one after the other). A second Save of the same
// request never waits here: it's refused on arrival by the claim (fix pass 2, B1).
let turn: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(f: () => Promise<T>): Promise<T> {
  const run = turn.then(f, f);
  turn = run.catch(() => {});
  return run;
}

/** The name a box's save landed under in the password manager, by its token; null when it isn't known to have. */
export const savedAs = (token: string) => {
  const r = db.prepare("select * from secret_asks where token = ? and (state = 'saved' or filed = 'yes')").get(token) as Row | undefined;
  return r ? r.name : null;
};
export type Given = { state: "saved"; id: string; name: string; say: string; again?: true };
/** The recorded outcome of a request that's already saved: a repeated give answers with it and runs nothing. */
const recorded = (r: Row): Given => ({ state: "saved", id: r.id, name: r.name, say: r.said ?? `Saved as "${r.name}".`, again: true });

/** Claim the request (one transaction): the row a save may now work on, or the recorded outcome of one already saved.
 *  An owner-started request is found by its box's token, and made here on its first save. */
function claimRow(input: Record<string, unknown>, claim: string, kind: Row["kind"]): { row: Row } | { done: Given } {
  db.exec("begin immediate");
  try {
    let r: Row | undefined;
    if (input.id !== undefined) {
      const id = String(input.id);
      r = ID.test(id) ? rowOf(id) : undefined;
      if (!r || r.kind) throw bad("There's no such request.", 404);
    } else {
      const token = input.token;
      if (typeof token !== "string" || !TOKEN.test(token)) throw bad("Open the box again and type the value there. Nothing was saved.");
      r = db.prepare("select * from secret_asks where token = ?").get(token) as Row | undefined;
      // one that ran out with nothing done is started again by its own press (a locked note's save keeps one token for as
      // long as the note lasts, and that can be longer than a day)
      if (r?.state === "expired" && !touched(r)) {
        db.prepare("update secret_asks set state = 'waiting', closed_at = null, created_at = ? where id = ?").run(iso(), r.id);
        r = rowOf(r.id)!;
      }
      // the box's choices as they are now: on its first save, and again on a later one while nothing has happened yet
      // (a refused key, a place changed in the box); once something may have been filed, the request stays as it was
      const fresh = !r || (r.state === "waiting" && !touched(r) && !r.interrupted);
      if (!fresh && r!.state === "waiting") {
        // a retry is tied to what was started (fix pass 2, B2): another place, agent or setting name is refused before
        // the value is used, so nothing filed under one place is loaded into another
        const profile = input.agent === undefined || input.agent === null ? null : String(input.agent);
        let same = profile === r!.profile;
        try { const p = placeOf(input.place, input.env, profile); same &&= placeKey(p) === r!.place && (p.kind !== "agent" || p.env === r!.env); } catch { same = false; }
        if (!same) throw bad(boundSay(placeOfRow(r!), nameOf(r!)), 409, { id: r!.id });
      }
      if (fresh) {
        const profile = input.agent === undefined || input.agent === null ? null : String(input.agent);
        if (profile !== null && !config.hermes.profiles.some((p) => p.id === profile)) throw bad("That agent isn't on this OS.");
        const talk = profile && typeof input.talk === "string" && TALK.test(input.talk) ? input.talk : null;
        const place = placeOf(input.place, input.env, profile), env = place.kind === "agent" ? place.env : null, tell = input.tell === false ? 0 : 1;
        if (!r) {
          const id = newId();
          db.prepare("insert into secret_asks (id, agent, profile, talk, name, place, env, why, by_owner, created_at, op, token, tell, kind) values (?,?,?,?,?,?,?,?,1,?,?,?,?,?)")
            .run(id, "", profile, talk, cleanName(input.name), placeKey(place), env, "", iso(), newOp(), token, tell, kind);
          r = rowOf(id)!;
        } else {
          db.prepare("update secret_asks set profile = ?, talk = ?, name = ?, place = ?, env = ?, tell = ?, taken = case when taken = ? then taken else null end, taken_mark = case when taken = ? then taken_mark else null end where id = ?")
            .run(profile, talk, cleanName(input.name), placeKey(place), env, tell, cleanName(input.name), cleanName(input.name), r.id);
          r = rowOf(r.id)!;
        }
      }
    }
    if (!r) throw bad("There's no such request.", 404);
    if (r.state === "saved") { db.exec("commit"); return { done: recorded(r) }; }
    if (r.state === "saving") throw bad(UNDER_WAY, 409);
    if (r.state === "closed") throw bad("This request was set aside.", 409);
    if (r.state === "expired") throw bad(`This request ran out after a day. Ask ${nameOf(r)} to ask again.`, 409);
    if (input.agent !== undefined && input.id !== undefined && input.agent !== r.profile) throw bad(`This request is ${nameOf(r)}'s. Give it in ${nameOf(r)}'s chat.`, 409);
    db.prepare("update secret_asks set state = 'saving', claim = ? where id = ? and state = 'waiting'").run(claim, r.id);
    db.exec("commit");
    return { row: rowOf(r.id)! };
  } catch (e) {
    try { db.exec("rollback"); } catch {}
    throw e;
  }
}

/** A hand-over: a waiting request (`id`), or one the owner starts (`token` from its box, `name`, `place`, `env`, `agent`
 *  for whose chat, `talk`, `tell`). `name` renames (until it may be filed), `replace` only right after "taken",
 *  `warned` says the owner saw "This replaces …". The web route and the phone line both come here. */
export async function give(input: Record<string, unknown>, kind: Row["kind"] = ""): Promise<Given> {
  const value = input.value;
  if (typeof value !== "string" || value.length < 1 || value.length > VALUE_MAX) throw bad("Type or paste a value of 1 to 8,192 characters.");
  expire();
  // the claim is taken on arrival: a second Save of the same request is refused here, never queued behind the first
  const claim = randomBytes(8).toString("hex");
  const got = claimRow(input, claim, kind);
  if ("done" in got) return got.done;
  return oneAtATime(() => saveClaimed(got.row, claim, input, value));
}
async function saveClaimed(r: Row, claim: string, input: Record<string, unknown>, value: string): Promise<Given> {
  const mineNow = (set: Record<string, string | number | null>) => {
    const keys = Object.keys(set);
    db.prepare(`update secret_asks set ${keys.map((k) => `${k} = ?`).join(", ")} where id = ? and claim = ?`).run(...keys.map((k) => set[k]), r.id, claim);
  };
  let finished = false;
  try {
    const place = placeOfRow(r), agent = nameOf(r), frozen = touched(r);
    let name = r.name;
    if (input.name !== undefined) {
      const asked = cleanName(input.name);
      if (asked !== r.name) {
        if (frozen) throw bad(frozenSay(r.name), 409, { id: r.id });
        name = asked;
      }
    }
    // Replace it hands the hook back the mark it gave with "taken" (C4); no mark, no replacing
    const replace = input.replace === true;
    if (replace && (r.taken !== name || !r.taken_mark)) throw bad(REPLACE_ONLY, 409, { id: r.id });

    // 1. what the place can hold: one line wherever it goes, and the characters its reader keeps as typed
    //    (refused: the value itself is what to change; the card outlines its box until it's edited)
    if (/[\r\n]/.test(value)) throw bad(lineSay(place, agent, "line"), 400, { refused: true });
    if (place.kind === "os") { const problem = envLineProblem(value); if (problem) throw bad(lineSay(place, agent, problem), 400, { refused: true }); }
    // (the agent's settings are read with python-dotenv: what the Vault can't write so it reads back exactly is refused
    //  here, before anything is filed: a ${...} it would expand, a broken character, a backslash at the end; vault.cantHold)
    if (place.kind === "agent" && (value.includes("\0") || value.includes("${") || vault.cantHold(value) !== null)) throw bad(lineSay(place, agent, "char"), 400, { refused: true });
    // 2. never success when nothing would run
    if (!filer() && place.kind === "none") throw bad(FILE_ONLY_NO_FILER, 409);
    if (!filer() && r.filed !== "no") throw bad(FILER_GONE, 503, { id: r.id });
    // 3. a key set there since the card said nothing about one: one more press, with the warning showing (not for a
    //    load the OS didn't live to finish: the key there may be this request's own)
    if (place.kind !== "none" && r.loaded !== "started" && isSet(place, r.profile) && input.warned !== true) {
      const warn = replaceSay(place, agent);
      throw bad(`${warn} ${soFarSay(r.filed)} Press Replace key to overwrite it.`, 409, { replaces: warn, id: r.id });
    }
    // 4. the service's own look at the key, when it has a harmless one
    let checked = false;
    if (place.kind === "os" && osPlace(place.id).checks === "Square") {
      const said = await square.checkKey(value);
      const soFar = frozen ? ` ${soFarSay(r.filed)}` : "";
      if (said === "refused") throw bad(refusedSay("Square", frozen) + soFar, 400, { refused: true });
      if (said === "forbidden") throw bad(osPlace(place.id).forbidden! + soFar, 400, { refused: true });
      if (said !== "accepted") throw bad(`Couldn't check the key with Square. Nothing was ${frozen ? "changed this time" : "saved"}. Try again.${soFar}`, 502);
      checked = true;
    }
    // 5. the password manager: the attempt recorded first, then the hook, which gets the request's op id
    let filed: Row["filed"] = r.filed;
    if (filer()) {
      if (!runsExactly()) { console.error("[secrets] The password manager hook wasn't run: this computer can't run the checked file exactly (/proc/self/fd)."); throw bad(NO_EXACT_RUN, 503); }
      const hook = checkedHook(filer());
      if ("problem" in hook) { console.error(`[secrets] The password manager hook wasn't run: ${hook.problem}.`); throw bad(UNSAFE_HOOK, 503); }
      let run: HookRun, before: Row["filed"];
      try {
        const pause = knob("pauseMs"), paused = knob("paused"); // (tests: a window after the check, to swap the file at its path)
        if (typeof pause === "number") { if (typeof paused === "string") writeFileSync(paused, ""); await new Promise((r) => setTimeout(r, pause)); }
        before = r.filed;
        mineNow({ filed: "unknown", name, attempt_at: iso(), taken: null, taken_mark: null });
        changed();
        run = await runHook(hook, name, r.op, value, replace ? r.taken_mark : null);
      } finally { closeSync(hook.fd); }
      if (!run.ran) {
        // the hook never started: nothing it could have done. Another hook still holds the lock (one that outlived the
        // OS, B3): for a request that may already be filed, the same honest words as a hook that couldn't say
        mineNow({ filed: before });
        changed();
        if (run.why === "busy") throw before === "no" ? bad(UNDER_WAY, 409) : bad(unknownSay(name), 502, { unknown: true, id: r.id });
        console.error(`[secrets] The password manager hook wasn't run (${run.why === "unsafe" ? "the settings file's lock couldn't be taken" : "it couldn't be started"}).`);
        throw bad(run.why === "unsafe" ? HOOK_NO_LOCK : `The password manager hook couldn't be started. Nothing was ${before === "no" ? "saved" : "changed this time"}.`, 503, before === "no" ? {} : { id: r.id });
      }
      const code = run.code;
      // "taken": the hook's mark for the item it found is kept (never shown or logged) and handed back on Replace; an
      // answer without one the OS can keep offers only a new name
      if (code === 3) {
        const mark = markOf(run.out);
        mineNow({ filed: before, taken: name, taken_mark: mark });
        changed();
        // (`frozen`: whether the name still holds, as it stands now; the card's own copy of the request may be from mid-save)
        throw bad(takenSay(name), 409, { taken: true, replaceable: !!mark, frozen: touched({ filed: before, loaded: r.loaded }), id: r.id });
      }
      if (code === 5) { mineNow({ filed: before }); changed(); throw bad(lockedSay(name), 409, { taken: true, replaceable: false, frozen: touched({ filed: before, loaded: r.loaded }), id: r.id }); }
      if (code === 4) { mineNow({ filed: before }); changed(); throw bad(before === "no" ? PM_REFUSED : `${PM_REFUSED.replace("Nothing was saved.", "Nothing was changed this time.")} ${soFarSay(before)}`, 502, { id: r.id }); }
      if (code !== 0) { changed(); throw bad(unknownSay(name), 502, { unknown: true, id: r.id }); } // (filed stays "unknown")
      filed = "yes";
      mineNow({ filed });
    }
    // 6. the place: "loading started" is recorded first, so a write the OS doesn't live to finish reads as uncertain,
    //    never runs out, and a retry finishes it under the same name (fix pass 2, B4)
    if (place.kind !== "none") {
      // checked again at the write, under the file's lock (C3): a key that turned up since the owner saw the card is
      // never written over unless the owner was warned (or it's this request's own unfinished load)
      const ifAbsent = input.warned !== true && r.loaded !== "started";
      mineNow({ loaded: "started" });
      try {
        if (place.kind === "os") {
          const w = await setEnvLine(ENV_FILE, osPlace(place.id).env, value, { ifAbsent });
          if (!w.synced) console.error("[secrets] The env file was replaced, but its folder couldn't be flushed to disk.");
          keepSecret(osPlace(place.id).env, value);
        } else vault.setVar(r.profile!, place.env, value, { ifAbsent });
        if (knob("dieAfterLoad") === true) process.kill(process.pid, "SIGKILL"); // (tests: the OS stops right after the write)
      } catch (e) {
        // nothing was written (both writes are all or nothing): back to how it stood, unless an earlier load is still unsure
        if (e instanceof EnvKeyThere || e instanceof vault.VarThere) {
          mineNow({ loaded: r.loaded });
          changed();
          const warn = replaceSay(place, agent);
          throw bad(`${warn} ${soFarSay(filed)} Press Replace key to overwrite it.`, 409, { replaces: warn, id: r.id });
        }
        mineNow({ loaded: r.loaded === "started" ? "started" : filed === "yes" ? "failed" : r.loaded });
        // (the error's kind only: a message from below never reaches the log or the owner)
        console.error(`[secrets] Couldn't load a handed-over value into ${placeKey(place)} (${e instanceof EnvFileRefused ? "the env file refused it" : (e as any)?.code ?? "error"}).`);
        const into = placeLabel(place, agent);
        if (filed === "yes") {
          changed();
          const why = e instanceof EnvFileRefused ? ` ${e.message.replace(/ Nothing was saved\.(?: Try again\.)?$/, "")}` : "";
          throw bad(`Filed it in the password manager, but couldn't load it into ${into}.${why} Try again.`, 500, { id: r.id });
        }
        throw bad(e instanceof EnvFileRefused ? e.message : `Couldn't load it into ${into}. Nothing was saved.`, 500);
      }
    }
    const said = doneSay({ name, place, agent, filed: filed === "yes", checked });
    const tell = !!r.profile && (!r.by_owner || !!r.tell);
    // (an agent's request whose chat isn't known: the chat it was given in, when that's the agent's)
    const noteTalk = r.talk ?? (typeof input.talk === "string" && TALK.test(input.talk) && input.agent === r.profile ? input.talk : null);
    mineNow({ state: "saved", name, filed, loaded: place.kind === "none" ? "no" : "yes", said, saved_at: iso(), claim: null, taken: null, taken_mark: null, interrupted: 0,
      note: tell ? "waiting" : "", note_talk: noteTalk, note_tries: 0, note_after: null });
    finished = true;
    changed();
    if (tell) void deliverNotes();
    return { state: "saved", id: r.id, name, say: said };
  } finally {
    // anything short of saved gives the request back, as recorded, to whoever tries next
    if (!finished) { db.prepare("update secret_asks set state = 'waiting', claim = null, interrupted = 0 where id = ? and claim = ?").run(r.id, claim); changed(); }
  }
}

export function close(id: string) {
  expire();
  const r = ID.test(id) ? rowOf(id) : undefined;
  if (!r || r.kind) throw bad("There's no such request.", 404);
  if (r.state === "saving") throw bad("A save for this request is under way, so it can't be set aside now.", 409);
  const tell = !!r.profile && !r.by_owner;
  // (the note goes to the chat the request came from, as a saved one's does)
  const done = db.prepare("update secret_asks set state = 'closed', closed_at = ?, note = ?, note_talk = coalesce(note_talk, talk), note_tries = 0, note_after = null where id = ? and state = 'waiting'")
    .run(iso(), tell ? "waiting" : "", id);
  // (a card still on screen for one that's saved: its receipt, not "set aside", fix pass 2 B5)
  if (!Number(done.changes)) return r.state === "saved" ? { message: `Already saved as "${r.name}".`, state: "saved" as const, say: r.said ?? `Saved as "${r.name}".` } : { message: "It isn't waiting any more." };
  changed();
  if (tell) void deliverNotes(); // the agent is told once, by the OS, in the chat it asked from
  return { message: "Set aside." };
}

// ── the note to the agent: from the OS, into the chat the request came from ──
const NOTE_TRIES = 40;
function noteFor(r: Row): string {
  const place = placeOfRow(r), saved = r.state === "saved";
  const lines: string[] = [];
  if (saved && place.kind === "agent") lines.push(`It's in your own settings as ${place.env}.`);
  lines.push(saved ? "The value never entered this chat; don't ask for it to be pasted." : `${OWNER} set it aside; don't ask for it in chat.`);
  lines[lines.length - 1] += ` (Request ${r.id}, ${saved ? "saved" : "set aside"})`;
  return secretBlock(config.instance.product, saved ? r.said ?? `Saved as "${r.name}".` : setAsideSay(r.name, r.filed), lines);
}
const later = (r: Row) => {
  const tries = r.note_tries + 1;
  if (tries >= NOTE_TRIES) {
    db.prepare("update secret_asks set note = 'failed', note_tries = ? where id = ?").run(tries, r.id);
    console.error(`[secrets] The note to ${nameOf(r)} about request ${r.id} couldn't be delivered.`);
    return;
  }
  db.prepare("update secret_asks set note_tries = ?, note_after = ? where id = ?").run(tries, iso(Date.now() + Math.min(5_000 * 2 ** tries, 600_000)), r.id);
};
async function deliverOne(r: Row) {
  if (!r.profile || !config.hermes.profiles.some((p) => p.id === r.profile)) { db.prepare("update secret_asks set note = 'failed' where id = ?").run(r.id); return; }
  let sid = r.note_talk;
  if (sid) {
    const can = comms.chatWritable(r.profile, sid);
    if (can === "unknown") return later(r); // nobody can say yet: wait, never guess
    if (can !== "yes") sid = null; // a chat from Discord or one that's gone: a new chat with the agent
  }
  if (sid && comms.running(r.profile, sid)) return; // a reply is going there: the note goes after it (no try spent)
  if (!sid) {
    try { sid = (await comms.createSession(r.profile)).id ?? null; } catch { sid = null; }
    if (!sid) return later(r);
    db.prepare("update secret_asks set note_talk = ? where id = ?").run(sid, r.id); // (so a crash now never makes a second chat)
  }
  const block = noteFor(r);
  recordSent(r.profile, comms.chatRoot(r.profile, sid), block); // the OS's own words: history shows a receipt, never the owner
  const ended = comms.runStarted(r.profile, sid);
  let res: Response;
  try { res = await comms.openChatStream(r.profile, sid, block); } catch { ended(); return later(r); }
  if (!res.ok) { await res.body?.cancel().catch(() => {}); ended(); return later(r); }
  db.prepare("update secret_asks set note = 'sent' where id = ?").run(r.id);
  // read Hermes' reply to the end (a stream left unread interrupts the agent's run)
  void comms.readChatStream(r.profile, sid, res, () => {}).finally(ended);
}
let delivering = false, again = false;
/** Every note that's due, oldest first (the OS calls this after a save and on its own loop, so a restart loses none). */
export async function deliverNotes() {
  if (delivering) { again = true; return; }
  delivering = true;
  try {
    do {
      again = false;
      const due = db.prepare("select * from secret_asks where note = 'waiting' and (note_after is null or note_after <= ?) order by coalesce(saved_at, closed_at)").all(iso()) as Row[];
      for (const r of due) { try { await deliverOne(r); } catch { later(r); } }
    } while (again);
  } finally { delivering = false; }
}

// ── the hook: who may run, and how ───────────────────────
/** The folders the OS hands its agents (and the shared scratch folders): a hook inside one could be swapped by an agent.
 *  Agents on the same Unix user can write wherever that user can; this keeps the hook out of the places the OS itself
 *  invites them to write. */
function agentFolders() {
  const real = (p: string) => { try { return realpathSync(p); } catch { return resolve(p); } };
  return [HERMES_HOME, join(homedir(), ".hermes"), DATA, config.library.root, config.agentFiles.root, config.nas.root,
    ...config.workspaces.map((w) => w.path), ...config.projects.roots.map((r) => r.path), ...config.content.roots.map((r) => r.path),
    tmpdir(), "/tmp", "/var/tmp", "/dev/shm"].filter(Boolean).flatMap((p) => [resolve(p), real(p)]);
}
const inside = (path: string, dir: string) => path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);
// a folder writable by its group is safe only when that group is this user's own (no other members)
function ownGroup(gid: number) {
  try {
    return readFileSync("/etc/group", "utf8").split("\n").some((l) => {
      const [name, , id, members = ""] = l.split(":");
      return Number(id) === gid && name === userInfo().username && !members.trim();
    });
  } catch { return false; }
}
type Hook = { real: string; fd: number };
/** A folder above a program: this user's or root's, and changeable only by them (a folder writable by its group is safe
 *  only when that group is this user's own, with no other members). */
function folderProblem(real: string): string | null {
  const uid = process.getuid?.();
  for (let dir = dirname(real); ; dir = dirname(dir)) {
    const d = statSync(dir);
    if (d.uid !== uid && d.uid !== 0) return "a folder above it belongs to someone else";
    if (d.mode & 0o002 || (d.mode & 0o020 && !ownGroup(d.gid))) return "a folder above it can be changed by others";
    if (dir === dirname(dir)) return null;
  }
}
/** The hook's interpreter, when it's a script (fix pass 2, D2): read from the open file's first line, as the kernel reads
 *  it. An absolute interpreter passes the same checks as the hook (this user's or the system's own program, writable by
 *  nobody else, its folders too); /usr/bin/env with exactly one plain name is allowed, found on the hook's own fixed PATH
 *  (system folders only). Anything else isn't run. */
function interpreterProblem(fd: number): string | null {
  const head = Buffer.alloc(256), n = readSync(fd, head, 0, 256, 0);
  if (n < 2 || head[0] !== 0x23 || head[1] !== 0x21) return null; // not a script: it runs as itself
  const end = head.indexOf(0x0a);
  if (end < 0 || end >= n) return "its first line is too long to check";
  const [interp = "", ...rest] = head.subarray(2, end).toString("utf8").replace(/\r$/, "").trim().split(/[ \t]+/);
  if (interp === "/usr/bin/env" && !(rest.length === 1 && /^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(rest[0]))) return "its first line asks /usr/bin/env for more than one plain name";
  if (!isAbsolute(interp)) return "its interpreter isn't named by an absolute path";
  let real: string;
  try { real = realpathSync(interp); } catch { return "its interpreter isn't there"; }
  const st = statSync(real), uid = process.getuid?.();
  if (!st.isFile() || (st.uid !== uid && st.uid !== 0) || st.mode & 0o022 || !(st.mode & 0o111)) return "its interpreter must be this user's or the system's own program, writable by nobody else";
  const folder = folderProblem(real);
  return folder ? `its interpreter: ${folder}` : null;
}
/** The configured hook, opened once and checked as it was opened (fix pass 2, D5): the open file (this user's own
 *  program, writable by nobody else), every folder above it, its interpreter (D2), and that it's outside the folders the
 *  OS hands its agents. What runs is exactly this open file (runHook), whatever is put at its path after. The caller
 *  closes `fd`. */
function checkedHook(path: string): Hook | { problem: string } {
  if (!isAbsolute(path)) return { problem: "secrets.filer isn't an absolute path" };
  let real: string, fd: number;
  try { real = realpathSync(path); fd = openSync(real, constants.O_RDONLY | constants.O_NOFOLLOW); } catch { return { problem: "secrets.filer isn't there" }; }
  const no = (problem: string) => { closeSync(fd); return { problem }; };
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.uid !== process.getuid?.() || st.mode & 0o022 || !(st.mode & 0o100)) return no("it must be this user's own program, writable by nobody else");
    const folder = folderProblem(real);
    if (folder) return no(folder);
    if (agentFolders().some((dir) => inside(real, dir) || inside(resolve(path), dir))) return no("it's inside a folder the OS hands its agents");
    const interp = interpreterProblem(fd);
    if (interp) return no(interp);
  } catch { return no("it couldn't be checked"); }
  return { real, fd };
}
/** Why the hook may not run, in a few words for the log, or null. */
export function hookProblem(path: string): string | null {
  const h = checkedHook(path);
  if ("problem" in h) return h.problem;
  closeSync(h.fd);
  return null;
}
/** Where the checked file can be run exactly as it was checked: Linux, through /proc/self/fd (D4). */
const runsExactly = () => process.platform === "linux" && existsSync("/proc/self/fd") && knob("noExactRun") !== true;
const NO_EXACT_RUN = "This computer can't run the password manager hook exactly as it was checked, so it wasn't run. Nothing was sent.";
/** The hook's whole environment (D1): this fixed PATH, HOME and LANG; nothing of the service's, no test stand-ins. */
const HOOK_PATH = "/usr/sbin:/usr/bin:/sbin:/bin";
/** The mark a hook prints with "taken" (its first line: letters, digits and :._- only, 200 at most), or null. */
const markOf = (out: string) => { const m = out.split("\n")[0].replace(/\r$/, ""); return /^[A-Za-z0-9:._-]{1,200}$/.test(m) ? m : null; };
/** What a run of the hook came to: it ran (its exit code, or null when it couldn't say: killed, timed out; and the first
 *  of what it printed), or it never started (the lock was held, couldn't be taken, or the hook couldn't be started). */
type HookRun = { ran: true; code: number | null; out: string } | { ran: false; why: "busy" | "unsafe" | "start" };
/** The hook runs holding the OS settings file's kernel lock (server/env-file.ts: the same lock every writer of that file
 *  takes), so a hook that outlives the OS (a restart while it ran) keeps the lock until it ends, and a retry can't start a
 *  second one meanwhile (fix pass 2, B3). A small helper (Hermes-free system Python, -I -B) takes the lock, hands it to
 *  the hook and becomes the hook: fd 3 is the checked file, fd 4 says "locked" (closed by the exec itself, so its end
 *  means the hook is running) or why not. */
const RUN_HOOK = lockPython(4, `os.set_inheritable(lk, True)
os.set_inheritable(4, False)
say("locked")
try:
    os.execv("/proc/self/fd/3", ["/proc/self/fd/3"] + sys.argv[3:])
except OSError:
    say("noexec")
    sys.exit(70)
`);
/** Run the checked hook: no shell, PATH, HOME and LANG only, `--name <name> --op <op>` (and `--replace --mark <mark>`),
 *  the value on stdin only (written once the hook is running), the first line it prints kept (4 KB at most), killed with
 *  everything it started at the time limit. It runs through the very open file that was checked (/proc/self/fd/3), so a
 *  file put at its path since is never what runs. */
function runHook(hook: Hook, name: string, op: string, value: string, mark: string | null): Promise<HookRun> {
  return new Promise((done) => {
    const fd = hook.fd; // (the caller closes it)
    let lock: string;
    try { lock = envLockPath(ENV_FILE); } catch { return done({ ran: false, why: "unsafe" }); }
    const args = ["--name", name, "--op", op, ...(mark ? ["--replace", "--mark", mark] : [])];
    let child: ChildProcess;
    try {
      child = spawn(PYTHON, ["-I", "-B", "-c", RUN_HOOK, lock, String(LOCK_WAIT_MS / 1000), ...args],
        // (PATH fixed, HOME, LANG: nothing else, not even a test stand-in)
        { stdio: ["pipe", "pipe", "ignore", fd, "pipe"], detached: true,
          env: childEnv({ bare: true, standIns: false, extra: { PATH: HOOK_PATH } }) });
    } catch { return done({ ran: false, why: "start" }); }
    let status = "", out = "", finished = false, timedOut = false, exited: { code: number | null; signal: NodeJS.Signals | null } | null = null;
    let grace: NodeJS.Timeout | undefined;
    const killAll = () => { try { process.kill(-child.pid!, "SIGKILL"); } catch {} };
    const result = (): HookRun => {
      const first = status.split("\n")[0];
      if (first === "busy") return { ran: false, why: "busy" };
      if (first === "unsafe") return { ran: false, why: "unsafe" };
      if (first !== "locked" || status.includes("noexec")) return { ran: false, why: "start" };
      return { ran: true, code: timedOut || !exited || exited.signal ? null : exited.code, out };
    };
    const finish = () => { if (finished) return; finished = true; clearTimeout(timer); clearTimeout(grace); killAll(); done(result()); };
    const timer = setTimeout(() => { timedOut = true; killAll(); }, Number(process.env.BWOS_SECRET_FILER_MS) || 30_000);
    child.once("error", () => { status = ""; finish(); });
    child.stdin!.on("error", () => {});
    child.stdout!.on("data", (c: Buffer) => { if (out.length < 4096) out += c.toString("utf8"); });
    const said = child.stdio[4] as NodeJS.ReadableStream;
    said.on("data", (c: Buffer) => { status += c.toString("utf8"); });
    // fd 4 ends at the exec: the hook is running, and only now gets the value
    said.on("end", () => { if (status === "locked\n") child.stdin!.end(value); else child.stdin!.end(); });
    child.once("exit", (code, signal) => { exited = { code, signal }; grace = setTimeout(finish, 1000); });
    child.once("close", finish);
  });
}

// ── the routes and the catalog ───────────────────────────
/** A body read in fixed words: an error here never echoes what was sent (JSON.parse's own message quotes it). */
async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > BODY_MAX) throw bad("That's too long to hand over here. Nothing was saved.", 413);
    chunks.push(c);
  }
  if (!chunks.length) return {};
  let v: unknown;
  try { v = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); } catch { v = null; }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw bad("Couldn't read that. Nothing was saved. Try again.");
  return v as Record<string, unknown>;
}

const P = (type: Param["type"], desc: string, more: Partial<Param> = {}): Param => ({ type, desc, ...more });
export const ACTIONS: Action[] = [
  { name: "secrets.ask", method: "POST", path: "/os/api/agent/secrets/asks", summary: `Ask ${OWNER} for a key or password. ${OWNER} types it into a private card in the OS or the phone app; the OS uses the connected password manager or defaults to your own Hermes vault if you have a profile. You're told only where it went, never the value. Never ask for one in chat.`, params: {
    name: P("string", "what it will be saved under, 3 to 80 characters, e.g. \"Square production token\"", { required: true }),
    place: P("string", `leave it out for the connected password manager or, without one, your Hermes vault. Choose agent (your own Hermes settings, with env; ${OWNER} is told you can read it), or one of this OS's own: ${Object.entries(OS_PLACES).map(([id, p]) => `os:${id} (${p.label})`).join(", ")}`),
    env: P("string", "the UPPER_SNAKE setting name for your Hermes vault. Required for explicit place agent. Without a manager and with place omitted, a name is generated if needed."),
    why: P("string", "one line: what it's for"),
    talk: P("string", "the id of the chat you're in, if you know it"),
  } },
  { name: "secrets.list", method: "GET", path: "/os/api/agent/secrets/asks", summary: "Your secret requests and how they ended: waiting, saved, closed (set aside) or expired, and whether each was filed (yes, no, or unknown: it may be in the password manager) and loaded. Never a value." },
  { name: "secrets.close", method: "POST", path: "/os/api/agent/secrets/asks/:id/close",
    summary: "When the owner asks you to cancel a secret request, withdraw your own waiting card. Use secrets.list to find its id. If several match, ask which one. Saved values never change.",
    params: { id: P("string", "request id from secrets.ask or secrets.list", { required: true, in: "path" }) } },
];

export function register({ on, json, agentOf }: Kit) {
  on("POST", "/os/api/agent/secrets/asks", async (req, res) => json(res, 200, ask(await readBody(req), agentOf(req)!)));
  on("GET", "/os/api/agent/secrets/asks", (req, res) => json(res, 200, { asks: mine(agentOf(req)!) }));
  on("POST", "/os/api/agent/secrets/asks/:id/close", async (req, res, _u, [id]) => {
    await readBody(req);
    json(res, 200, withdraw(decodeURIComponent(id), agentOf(req)!));
  });
  // The owner's: any Authorization header at all is refused (an agent key, with the cookie or not, an empty one), and the
  // owner must really be signed in, so an OS that asks nobody to sign in never takes a value here.
  const NO_AGENTS = { error: `Only ${OWNER} can hand over a secret, signed in.`, plain: true };
  const owner = (h: Handler): Handler => (req, res, u, p) => {
    if (req.headers.authorization !== undefined) return json(res, 403, NO_AGENTS);
    if (!people.authOn()) return json(res, 403, { error: SIGN_IN_FIRST, plain: true });
    if (people.personOf(req)?.role !== "owner") return json(res, 403, NO_AGENTS);
    return h(req, res, u, p);
  };
  on("GET", "/os/api/secrets/asks", owner((_q, res) => json(res, 200, list())));
  on("POST", "/os/api/secrets/asks/:id/give", owner(async (req, res, _u, [id]) => { const { token: _t, ...b } = await readBody(req); json(res, 200, await give({ ...b, id: decodeURIComponent(id) })); }));
  on("POST", "/os/api/secrets/asks/:id/close", owner(async (req, res, _u, [id]) => { await readBody(req); json(res, 200, close(decodeURIComponent(id))); }));
  on("POST", "/os/api/secrets/give", owner(async (req, res) => { const { id: _drop, ...b } = await readBody(req); json(res, 200, await give(b)); }));
  // the owner's open pages read the cards again at once (a new card shows as it's asked, not at the next slow look)
  onSecretsChanged(() => tell(() => true, "secrets", {}, true));
  // the notes to agents: on their own loop too, so one that couldn't go (a reply was running, Hermes was away, the OS
  // restarted) goes later
  every("secret-notes", "Secret notes to agents", 15_000, async () => { await deliverNotes(); }, { first: 3_000, on: () => features.on("crew"), what: "Tells an agent its secret request was saved or set aside" });
}

// ── the phone line (server/app-line/index.ts) ────────────
/** A waiting request as a phone's Need (only for an app whose boot features name "secret-card"). */
export const needs = () => waitingCards().map((c) => ({
  kind: "secret" as const, id: `secret:${c.id}`, agent: c.agent, name: c.name, where: c.where,
  ...(c.read ? { read: c.read } : {}), ...(c.sealed ? { sealed: c.sealed } : {}),
  ...(c.replaces ? { replaces: c.replaces } : {}), ...(c.status ? { status: c.status } : {}), ...(c.frozen ? { frozen: true as const } : {}),
}));
