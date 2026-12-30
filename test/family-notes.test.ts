// Notes between the two people's own agents (AGENTS.md §6t, Notes). Two real OS servers: the owner's (config family.noteAgent "mira", a copy for kira) and
// Kira's family copy (her own agent, Alix). What it guards:
// - Only the owner's own agent leaves a note on his OS, only for Kira; only Alix leaves one on hers, only for the owner. Words are
//   capped (refused, never cut), retries are the same note, and an agent can leave so many an hour.
// - A note is data: family.list never has one, and no agent turn is ever given one. Each relay lists only its own
//   person's notes, and marks each delivered once; nobody can mark the other person's.
// - Mira's note reaches Kira's copy with the month; Alix's comes back with her answers, as hers whatever the copy claims;
//   delivered marks travel back. One too old, or past the cap, is refused there and her OS says so.
// - With family-hq beside this repo (FAMILY_HQ_DIR), the end to end: Alix's note reaches Mira's dry-run text and Mira's
//   reaches Alix's, then each is texted once through a fake BlueBubbles, and never again.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFile, execFileSync, type ChildProcess } from "node:child_process";
import { AGENT_KEY, TOKEN, configure, fakeDist, sandbox, start, stop, type Box } from "./helpers.ts";
import { addDays, dayOf } from "../src/lib/family.ts";

const TZ = "America/Los_Angeles";
const FAM = "family@test.example", WORK = "work@test.example";
const OTTO_AGENT_KEY = "otto-agent-key-" + "o".repeat(24);
const KIRA = "kira-family-token-" + "f".repeat(24);
const SYNC_KEY = "bruceos-family-key-" + "s".repeat(24);
const ALIX_KEY = "alix-agent-key-" + "a".repeat(24);
const CLAUDE_KEY = "kiras-laptop-key-" + "c".repeat(24); // another agent key on her OS: never a note agent
const BRUCE_RELAY = "bruce-notes-relay-key-" + "r".repeat(24), KIRA_RELAY = "kira-notes-relay-key-" + "q".repeat(24);
let bruceBox: Box, copyBox: Box, bruceOs: ChildProcess, copy: ChildProcess, hermes: Server, state: string;
const asked: string[] = [];
const D = addDays(dayOf(Date.now(), TZ), 10);

const readJson = (req: IncomingMessage) => new Promise<any>((ok) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { try { ok(JSON.parse(b)); } catch { ok({}); } }); });
async function as(base: string, token: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(base + path, {
    method, redirect: "manual",
    headers: { ...(token ? { cookie: `bwos=${encodeURIComponent(token)}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch {}
  return { status: r.status, data };
}
const key = (k: string) => ({ authorization: `Bearer ${k}` });
const bruce = (m: string, p: string, b?: unknown) => as(bruceBox.base, TOKEN, m, p, b);
const mira = (m: string, p: string, b?: unknown) => as(bruceBox.base, null, m, p, b, key(AGENT_KEY));
const otto = (m: string, p: string, b?: unknown) => as(bruceBox.base, null, m, p, b, key(OTTO_AGENT_KEY));
const alix = (m: string, p: string, b?: unknown) => as(copyBox.base, null, m, p, b, key(ALIX_KEY));
const kira = (m: string, p: string, b?: unknown) => as(copyBox.base, TOKEN, m, p, b);
const kiraSignin = (m: string, p: string, b?: unknown) => as(bruceBox.base, KIRA, m, p, b);
/** The two relays (family-hq, no agent in them), each with its own key on its own OS. */
const bruceRelay = (m: string, p: string) => as(bruceBox.base, null, m, p, undefined, key(BRUCE_RELAY));
const kiraRelay = (m: string, p: string) => as(copyBox.base, null, m, p, undefined, key(KIRA_RELAY));
const refused = (s: number) => s === 401 || s === 403;
const monthPath = `/os/api/family/month?from=${addDays(D, -20)}&to=${addDays(D, 30)}`;
const sync = async () => {
  const r = await bruce("POST", "/os/api/family/sync");
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data.results[0];
};
const copyFile = (f: string) => join(copyBox.dir, "data", f);
/** Write straight into the copy's own list of changes, the way someone with the run of Kira's VM could. */
function forge(change: Record<string, unknown>) {
  const log = JSON.parse(readFileSync(copyFile("family-copy.json"), "utf8"));
  const c = { id: Math.random().toString(16).slice(2, 14).padEnd(12, "0"), at: new Date().toISOString(), ...change, seq: log.seq + 1 };
  writeFileSync(copyFile("family-copy.json"), JSON.stringify({ seq: c.seq, changes: [...log.changes, c] }));
  return c;
}
const BRUCE_ENV = (more: Record<string, string> = {}) => ({
  BWOS_USERS: `kira:family:${KIRA}`, BWOS_FAMILY_KEYS: `kira:${SYNC_KEY}`, BWOS_FAMILY_SYNC_MS: "3600000", BWOS_FAMILY_SYNC_SOON_MS: "3600000",
  BWOS_AGENT_KEYS: `mira:${AGENT_KEY},otto:${OTTO_AGENT_KEY}`, BWOS_NOTES_RELAY_KEY: BRUCE_RELAY,
  BWOS_FAMILY_PYTHON: "python3", BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py", BWOS_FAMILY_TOKEN: state, HERMES_KEY_OTTO: "otto-hermes-key-" + "o".repeat(20), ...more,
});

before(async () => {
  bruceBox = await sandbox();
  copyBox = await sandbox();
  state = join(bruceBox.dir, "gcal.json");
  writeFileSync(state, JSON.stringify({ calendars: { [FAM]: [], [WORK]: [] } }));
  hermes = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    const b = await readJson(req);
    if (req.method === "POST" && /^\/p\/otto\/api\/sessions/.test(req.url ?? "")) return res.end(JSON.stringify({ session: { id: `otto-s${asked.length}` } }));
    if (req.method === "POST" && req.url === "/p/otto/v1/chat/completions") { asked.push(JSON.stringify(b)); return res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "ok" } }] })); }
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((r) => hermes.listen(0, "127.0.0.1", () => r()));
  configure(copyBox, (c) => {
    c.instance = { product: "Kira OS", owner: "Kira", pronoun: "she" };
    c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Alix" }] };
    c.family = { replica: true, noteAgent: "alix" };
  });
  copy = await start(copyBox, { BWOS_DIST: fakeDist(copyBox), BWOS_AGENT_KEYS: `alix:${ALIX_KEY},claude:${CLAUDE_KEY}`, BWOS_FAMILY_SYNC_KEY: SYNC_KEY, BWOS_NOTES_RELAY_KEY: KIRA_RELAY });
  configure(bruceBox, (c) => {
    c.hermes = { api: `http://127.0.0.1:${(hermes.address() as any).port}`, profiles: [{ id: "default", name: "Mira" }, { id: "otto", name: "Otto" }] };
    c.family = { calendar: FAM, work: WORK, bufferMinutes: 60, remotes: { kira: copyBox.base }, noteAgent: "mira" };
  });
  bruceOs = await start(bruceBox, BRUCE_ENV());
});
after(async () => { await stop(bruceOs); await stop(copy); hermes?.close(); });

let toKira: any, toBruce: any;

test("only Bruce's own agent leaves a note on his OS, only for Kira, in its own words (capped, never cut)", async () => {
  const r = await mira("POST", "/os/api/agent/family/notes", { for: "Kira", text: "  Running late,\n\nback by 7 with the groceries  " });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  toKira = r.data;
  assert.deepEqual([toKira.for, toKira.from, toKira.agent, toKira.text, toKira.delivered], ["kira", "bruce", "mira", "Running late, back by 7 with the groceries", null]);
  const again = await mira("POST", "/os/api/agent/family/notes", { for: "kira", text: "Running late, back by 7 with the groceries" });
  assert.equal(again.data.id, toKira.id, "a retry is the same note");
  assert.equal(again.data.duplicate, true);
  assert.equal((await otto("POST", "/os/api/agent/family/notes", { for: "kira", text: "Hi" })).status, 403, "Otto can't");
  assert.equal((await mira("POST", "/os/api/agent/family/notes", { for: "bruce", text: "Hi" })).status, 400, "never one for Bruce himself");
  assert.equal((await mira("POST", "/os/api/agent/family/notes", { for: "dana", text: "Hi" })).status, 400);
  const long = await mira("POST", "/os/api/agent/family/notes", { for: "kira", text: "x".repeat(501) });
  assert.equal(long.status, 400);
  assert.match(long.data.error, /under 500/);
  assert.equal((await mira("POST", "/os/api/agent/family/notes", { for: "kira", text: " \n " })).status, 400);
  assert.equal((await bruce("POST", "/os/api/agent/family/notes", { for: "kira", text: "Hi" })).status, 403, "it's an agent action");
});

test("a note is data: family.list never has one, and each relay reads only its own person's", async () => {
  const list = JSON.stringify((await otto("GET", "/os/api/agent/family")).data);
  assert.ok(!list.includes("groceries") && !/"notes"/.test(list), "the family agent's list has no notes");
  const mine = await bruceRelay("GET", "/os/api/family-notes/waiting");
  assert.equal(mine.status, 200);
  assert.deepEqual(mine.data.notes, []);
  assert.equal((await bruceRelay("POST", `/os/api/family-notes/${toKira.id}/delivered`)).status, 403, "Bruce's relay can't mark hers");
  // no agent key reaches the relay's routes, and the relay's key is no agent key (review round 1, H1)
  for (const k of [AGENT_KEY, OTTO_AGENT_KEY]) {
    assert.ok(refused((await as(bruceBox.base, null, "GET", "/os/api/family-notes/waiting", undefined, key(k))).status), "an agent can't read notes");
    assert.ok(refused((await as(bruceBox.base, null, "POST", `/os/api/family-notes/${toKira.id}/delivered`, undefined, key(k))).status), "or mark one");
  }
  assert.ok(refused((await as(bruceBox.base, null, "GET", "/os/api/agent/family/notes", undefined, key(BRUCE_RELAY))).status), "the relay key opens no agent route");
  assert.ok(refused((await bruce("GET", "/os/api/family-notes/waiting")).status), "nor does Bruce's sign-in (the relay's only)");
  // family.note is offered to Mira alone; nobody is offered reading or marking
  const names = async (k: string) => (await as(bruceBox.base, null, "GET", "/os/api/agent/actions", undefined, key(k))).data.actions.map((a: any) => a.name).filter((n: string) => n.startsWith("family.no") || n === "family.delivered");
  assert.deepEqual(await names(AGENT_KEY), ["family.note"]);
  assert.deepEqual(await names(OTTO_AGENT_KEY), [], "Otto isn't offered notes");
  // The owner sees it in the tab; so does Kira's family sign-in on his OS
  assert.equal((await bruce("GET", monthPath)).data.notes.find((n: any) => n.id === toKira.id)?.text, toKira.text);
  assert.ok((await kiraSignin("GET", monthPath)).data.notes.some((n: any) => n.id === toKira.id));
});

test("Mira's note reaches Kira's copy; her relay lists it, marks it delivered once, and Bruce's OS hears", async () => {
  assert.equal((await kiraRelay("GET", "/os/api/family-notes/waiting")).status, 409, "before the first month, nothing");
  await sync();
  const hers = await kiraRelay("GET", "/os/api/family-notes/waiting");
  assert.equal(hers.status, 200, JSON.stringify(hers.data));
  assert.deepEqual(hers.data.notes.map((n: any) => [n.id, n.text]), [[toKira.id, toKira.text]]);
  // on her copy: Alix is offered leaving a note and, since 2026-11-29, the look at her copy of Kitchen (read only,
  // test/kitchen-agent.test.ts), and nothing else of Family; no agent key reads or marks (H1, H2)
  const cat = (k: string) => as(copyBox.base, null, "GET", "/os/api/agent/actions", undefined, key(k)).then((r) => r.data.actions.map((a: any) => a.name).filter((n: string) => n.startsWith("family.")));
  assert.deepEqual(await cat(ALIX_KEY), ["family.note", "family.kitchen"]);
  assert.deepEqual(await cat(CLAUDE_KEY), [], "another agent key there isn't offered notes");
  for (const k of [ALIX_KEY, CLAUDE_KEY]) assert.ok(refused((await as(copyBox.base, null, "GET", "/os/api/family-notes/waiting", undefined, key(k))).status), "no agent key reads Kira's notes");
  assert.equal((await as(copyBox.base, null, "POST", "/os/api/agent/family/notes", { for: "bruce", text: "From the laptop" }, key(CLAUDE_KEY))).status, 403, "only Alix leaves one there");
  const m = await kiraRelay("POST", `/os/api/family-notes/${toKira.id}/delivered`);
  assert.equal(m.status, 200);
  assert.ok(m.data.delivered);
  assert.deepEqual((await kiraRelay("GET", "/os/api/family-notes/waiting")).data.notes, [], "not listed again, even before the next pass");
  assert.equal((await kiraRelay("POST", `/os/api/family-notes/${toKira.id}/delivered`)).data.already, true);
  assert.ok((await kira("GET", monthPath)).data.notes.find((n: any) => n.id === toKira.id).delivered, "her tab says it was texted");
  await sync();
  assert.ok((await bruce("GET", monthPath)).data.notes.find((n: any) => n.id === toKira.id).delivered, "and so does his");
});

test("Alix's note for Bruce comes back with her answers, as hers whatever the copy claims; Mira's relay takes it once", async () => {
  const r = await alix("POST", "/os/api/agent/family/notes", { for: "bruce", text: "Picking up the kid at 5, no need to leave early" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.pending, true);
  assert.equal((await alix("POST", "/os/api/agent/family/notes", { for: "kira", text: "Hi" })).status, 400, "never one for Kira herself");
  assert.equal((await kira("GET", monthPath)).data.copy.pending.filter((c: any) => c.kind === "note").length, 1, "on its way");
  forge({ kind: "note", text: "Forged words", agent: "mira", from: "bruce", for: "kira" }); // what someone with her VM could write
  forge({ kind: "delivered", noteId: "0123456789" });
  await sync();
  const his = (await bruceRelay("GET", "/os/api/family-notes/waiting")).data.notes;
  assert.deepEqual(his.map((n: any) => [n.from, n.for, n.agent, n.text]), [
    ["kira", "bruce", "alix", "Picking up the kid at 5, no need to leave early"],
    ["kira", "bruce", "agent", "Forged words"],
  ], "from her copy it's hers, for Bruce, never labelled as one of his agents");
  toBruce = his[0];
  assert.equal((await kiraRelay("POST", `/os/api/family-notes/${toBruce.id}/delivered`)).status, 403, "her relay can't mark his");
  assert.equal((await bruceRelay("POST", `/os/api/family-notes/${toBruce.id}/delivered`)).status, 200);
  assert.equal((await bruceRelay("POST", `/os/api/family-notes/${toBruce.id}/delivered`)).data.already, true);
  assert.deepEqual((await bruceRelay("GET", "/os/api/family-notes/waiting")).data.notes.map((n: any) => n.text), ["Forged words"]);
  await bruceRelay("POST", `/os/api/family-notes/${his[1].id}/delivered`);
  await sync();
  assert.ok((await kira("GET", monthPath)).data.notes.find((n: any) => n.id === toBruce.id).delivered, "her tab says Bruce got it");
  assert.ok(!asked.some((a) => /Picking up the kid|groceries|Forged/.test(a)), "no agent was ever given a note");
});

test("review round 1: the CLI takes a note's words as written, a refused note can be sent again, a replayed change is one note, the feed is cleaned", async () => {
  // H3: "@<path>" is words, never a file read off this machine; "-- …" is a value, not a flag
  const secret = join(bruceBox.dir, "secret.txt");
  writeFileSync(secret, "PRIVATE_FROM_DISK");
  const cli = (...args: string[]) => execFileSync(process.execPath, ["scripts/bwos.mjs", ...args], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: bruceBox.dir, BWOS_ENV: "/nonexistent", BWOS_URL: bruceBox.base, BWOS_AGENT_KEY: AGENT_KEY } });
  assert.equal(JSON.parse(cli("family", "note", "--for", "kira", "--text", `@${secret}`)).text, `@${secret}`);
  assert.equal(JSON.parse(cli("family", "note", "--for", "kira", "--text", "-- running late, back by 9")).text, "-- running late, back by 9");
  assert.ok(!JSON.stringify((await bruce("GET", monthPath)).data.notes).includes("PRIVATE_FROM_DISK"));
  // round 2, M2: a flag that takes a value takes the next word as it is ("--done", "--help", "--for=…"), and one with
  // no word after it is an error, never the word "true"
  for (const words of ["--done", "--help", "--for=kira"]) assert.equal(JSON.parse(cli("family", "note", "--for", "kira", "--text", words)).text, words);
  assert.equal(JSON.parse(cli("family", "note", "--text", "--for", "--for", "kira")).text, "--for");
  assert.throws(() => cli("family", "note", "--for", "kira", "--text"), /--text needs a value/);
  assert.ok(!(await bruce("GET", monthPath)).data.notes.some((n: any) => n.text === "true"), "nothing sent as \"true\"");
  // M2: the owner's OS refuses Alix's note (30 already waiting for him); the same words again are a new note, not that one
  const fam = join(bruceBox.dir, "data", "family.json"), ago = new Date(Date.now() - 2 * 3_600_000).toISOString();
  const f = JSON.parse(readFileSync(fam, "utf8"));
  const filler = Array.from({ length: 30 }, (_, i) => ({ id: `ffffff${String(i).padStart(4, "0")}`, for: "bruce", from: "kira", agent: "alix", text: `Filler ${i}`, at: ago, delivered: null }));
  writeFileSync(fam, JSON.stringify({ ...f, notes: [...f.notes, ...filler] }));
  assert.equal((await alix("POST", "/os/api/agent/family/notes", { for: "bruce", text: "Call me when you can" })).status, 200);
  await sync();
  assert.ok((await kira("GET", monthPath)).data.copy.refused.some((r: any) => r.kind === "note" && /waiting/.test(r.why)), "refused: too many waiting");
  const g = JSON.parse(readFileSync(fam, "utf8"));
  writeFileSync(fam, JSON.stringify({ ...g, notes: g.notes.map((n: any) => (/^ffffff/.test(n.id) ? { ...n, delivered: ago } : n)) }));
  const again = await alix("POST", "/os/api/agent/family/notes", { for: "bruce", text: "Call me when you can" });
  assert.equal(again.data.duplicate, undefined, "a new note, not the refused one");
  await sync();
  const called = () => bruceRelay("GET", "/os/api/family-notes/waiting").then((r) => r.data.notes.filter((n: any) => n.text === "Call me when you can"));
  assert.equal((await called()).length, 1, "it reached Bruce's OS");
  // M3: the owner's OS stops mid-pass before it keeps where the pull got to: taking the same changes again makes no second note
  const seq = Math.max(...JSON.parse(readFileSync(copyFile("family-copy.json"), "utf8")).changes.filter((c: any) => c.text === "Call me when you can").map((c: any) => c.seq));
  const syncFile = join(bruceBox.dir, "data", "family-sync.json"), st = JSON.parse(readFileSync(syncFile, "utf8"));
  writeFileSync(syncFile, JSON.stringify({ ...st, kira: { ...st.kira, cursor: seq - 1, results: st.kira.results.filter((r: any) => r.seq < seq) } }));
  await sync();
  assert.equal((await called()).length, 1, "still one");
  // L2: a copy can't label its note as the owner (or his agents)
  forge({ kind: "note", text: "Labelled as him", agent: "bruce" });
  await sync();
  assert.equal((await bruceRelay("GET", "/os/api/family-notes/waiting")).data.notes.find((n: any) => n.text === "Labelled as him")?.agent, "agent");
  for (const n of (await bruceRelay("GET", "/os/api/family-notes/waiting")).data.notes) await bruceRelay("POST", `/os/api/family-notes/${n.id}/delivered`);
  // L1: what the copy keeps from a month is cleaned like a note: no direction overrides or escapes, no empty words
  const feed = { v: 1, at: new Date().toISOString(), person: "kira", owner: "Bruce", from: addDays(D, -40), to: addDays(D, 60), cursor: 0, results: [],
    month: { tz: TZ, bufferMinutes: 60, agent: { profile: "otto", name: "Otto" }, events: [], ideas: [], comingUp: [], wishes: [], errors: [], notesOn: true, notes: [
      { id: "abcabcabc1", for: "kira", from: "bruce", agent: "mira_bot", text: "\u202e\u001b[31mspoof", at: new Date().toISOString(), delivered: null },
      { id: "abcabcabc2", for: "kira", from: "bruce", agent: "mira", text: "   ", at: new Date().toISOString(), delivered: null },
    ] } };
  assert.equal((await as(copyBox.base, null, "POST", "/os/api/family-sync/feed", feed, key(SYNC_KEY))).status, 200);
  const kept = (await kira("GET", monthPath)).data.notes;
  assert.deepEqual(kept.map((n: any) => [n.id, n.agent, n.text]), [["abcabcabc1", "mira_bot", "[31mspoof"]]);
  await sync(); // The owner's OS puts the real month back
});

test("too late or too many: refused on Bruce's OS, and Kira's says so", async () => {
  forge({ kind: "note", text: "Stale words", agent: "alix", at: new Date(Date.now() - 13 * 3_600_000).toISOString() });
  await sync();
  const late = (await kira("GET", monthPath)).data.copy.refused.filter((x: any) => x.kind === "note" && /too long/.test(x.why));
  assert.equal(late.length, 1, "her OS says it took too long");
  // the hour's cap, on her copy (it counts what Alix left there)
  let last = 0;
  for (let i = 0; i < 12 && last !== 429; i++) last = (await alix("POST", "/os/api/agent/family/notes", { for: "bruce", text: `Note number ${i}` })).status;
  assert.equal(last, 429);
  // and on the owner's OS
  for (let i = 0; i < 12 && last !== 429 + 1; i++) { const s = (await mira("POST", "/os/api/agent/family/notes", { for: "kira", text: `Mira note ${i}` })).status; if (s === 429) { last = 430; } }
  assert.equal(last, 430);
  // the hour's notes, two hours old now, so the end to end starts with room on both sides
  const ago = new Date(Date.now() - 2 * 3_600_000).toISOString();
  const fam = join(bruceBox.dir, "data", "family.json"), f = JSON.parse(readFileSync(fam, "utf8"));
  f.notes = f.notes.map((n: any) => ({ ...n, at: ago, delivered: n.delivered ?? ago }));
  writeFileSync(fam, JSON.stringify(f));
  const log = JSON.parse(readFileSync(copyFile("family-copy.json"), "utf8"));
  log.changes = log.changes.map((c: any) => (c.kind === "note" ? { ...c, at: ago } : c));
  writeFileSync(copyFile("family-copy.json"), JSON.stringify(log));
});

test("round 2, M1: with Family switched off, the relay's routes are off too", async () => {
  assert.equal((await bruceRelay("GET", "/os/api/family-notes/waiting")).status, 200);
  assert.equal((await as(bruceBox.base, TOKEN, "PUT", "/os/api/features", { family: false })).status, 200);
  try {
    assert.equal((await bruceRelay("GET", "/os/api/family-notes/waiting")).status, 404);
    assert.equal((await bruceRelay("POST", "/os/api/family-notes/0123456789/delivered")).status, 404);
  } finally {
    assert.equal((await as(bruceBox.base, TOKEN, "PUT", "/os/api/features", { family: true })).status, 200);
  }
  assert.equal((await bruceRelay("GET", "/os/api/family-notes/waiting")).status, 200);
});

test("with notes off in Bruce's OS, neither agent can leave one", async () => {
  await stop(bruceOs);
  configure(bruceBox, (c) => { delete c.family.noteAgent; });
  bruceOs = await start(bruceBox, BRUCE_ENV());
  assert.equal((await mira("POST", "/os/api/agent/family/notes", { for: "kira", text: "Hi" })).status, 409);
  assert.equal((await bruceRelay("GET", "/os/api/family-notes/waiting")).status, 409);
  await sync();
  assert.equal((await alix("POST", "/os/api/agent/family/notes", { for: "bruce", text: "Hi" })).status, 409);
  assert.equal((await kira("GET", monthPath)).data.notesOn, false);
  await stop(bruceOs);
  configure(bruceBox, (c) => { c.family.noteAgent = "mira"; });
  bruceOs = await start(bruceBox, BRUCE_ENV());
  await sync();
  assert.equal((await kira("GET", monthPath)).data.notesOn, true, "on again");
});

// ── the end to end, with family-hq's two relays (FAMILY_HQ_DIR: a family-hq checkout with headsup/notes.py) ──
const HQ = process.env.FAMILY_HQ_DIR ?? "";
test("end to end: Alix's note reaches Mira's dry-run text and Mira's reaches Alix's, then each is texted once", { skip: !HQ || !existsSync(join(HQ, "headsup", "notes.py")) ? "set FAMILY_HQ_DIR to a family-hq checkout" : false }, async () => {
  // a fake BlueBubbles for each side: Mira's (the owner's DM) and Alix's (Kira's DM), recording what's sent
  const fakeBB = async (handle: string) => {
    const sent: string[] = [];
    const s = createServer(async (req, res) => {
      res.setHeader("content-type", "application/json");
      const u = new URL(req.url ?? "/", "http://x");
      if (u.searchParams.get("password") !== "bb-test-password") { res.statusCode = 401; return res.end("{}"); }
      const b = await readJson(req);
      if (u.pathname === "/api/v1/chat/query") return res.end(JSON.stringify({ data: [{ guid: `any;-;${handle}`, chatIdentifier: handle }, { guid: "any;+;group1", chatIdentifier: "group1" }] }));
      if (u.pathname === "/api/v1/message/text") { sent.push(`${b.chatGuid} ${b.message}`); return res.end(JSON.stringify({ data: { guid: `m${sent.length}` } })); }
      if (u.pathname.startsWith("/api/v1/chat/")) return res.end(JSON.stringify({ data: sent.map((t) => ({ isFromMe: true, text: t.split(" ").slice(1).join(" ") })) }));
      res.statusCode = 404; res.end("{}");
    });
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
    return { sent, url: `http://127.0.0.1:${(s.address() as any).port}`, close: () => s.close() };
  };
  const miraBB = await fakeBB("+15550000001"), alixBB = await fakeBB("+15550000002");
  const tmp = join(bruceBox.dir, "hq");
  mkdirSync(tmp, { recursive: true });
  writeFileSync(join(tmp, "config.json"), JSON.stringify({ mode: "live", group_chat: "any;+;group1", handles: { bruce: ["+15550000001"], kira: ["+15550000002"] }, notes: { for: "bruce", os: bruceBox.base, os_env: "/nonexistent" } }));
  writeFileSync(join(tmp, "alix.json"), JSON.stringify({ for: "kira", handle: "+15550000002", os: copyBox.base, os_env: "/nonexistent", env: "/nonexistent" }));
  // async: the fake BlueBubbles servers answer from this process
  const py = (side: "mira" | "alix", args: string[]) => new Promise<string>((ok, fail) => {
    const env = {
      // each relay with its own OS's relay key, never an agent's
      PATH: process.env.PATH ?? "", HOME: tmp, BWOS_NOTES_RELAY_KEY: side === "mira" ? BRUCE_RELAY : KIRA_RELAY,
      BLUEBUBBLES_SERVER_URL: side === "mira" ? miraBB.url : alixBB.url, BLUEBUBBLES_PASSWORD: "bb-test-password",
      FAMILY_HQ_CONFIG: join(tmp, "config.json"), FAMILY_HQ_STATE: join(tmp, "mira-state"), FAMILY_HQ_HERMES_ENV: "/nonexistent",
      ALIX_NOTES_CONFIG: join(tmp, "alix.json"), ALIX_NOTES_STATE: join(tmp, "alix-state"),
    };
    execFile("python3", ["-I", ...args], { cwd: HQ, env, encoding: "utf8", timeout: 60_000 }, (err, stdout, stderr) =>
      err ? fail(new Error(`${side} ${args.join(" ")}: ${err.message} ${stderr}`)) : ok(String(stdout).trim()));
  });
  const miraRun = () => py("mira", ["-c", "import sys; sys.path.insert(0, 'headsup'); import family_headsup as f; print('\\n'.join(f.relay_notes(f.load_config())))"]);
  const alixRun = () => py("alix", ["alix/alix_notes.py"]);
  const miraDry = () => py("mira", ["headsup/family_headsup.py", "--dry-run", "--notes"]);
  const alixDry = () => py("alix", ["alix/alix_notes.py", "--dry-run"]);
  try {
    // made-up words, one each way (the notes above were all delivered or refused)
    const a = await alix("POST", "/os/api/agent/family/notes", { for: "bruce", text: "Grabbing the kid from the sitter at 4:30" });
    assert.equal(a.status, 200, JSON.stringify(a.data));
    await sync();
    for (const n of (await bruceRelay("GET", "/os/api/family-notes/waiting")).data.notes) if (!/sitter at 4:30/.test(n.text)) await bruceRelay("POST", `/os/api/family-notes/${n.id}/delivered`);
    for (const n of (await kiraRelay("GET", "/os/api/family-notes/waiting")).data.notes) await kiraRelay("POST", `/os/api/family-notes/${n.id}/delivered`);
    await sync();
    const m = await mira("POST", "/os/api/agent/family/notes", { for: "kira", text: "Dinner is in the oven, 350 for 20 minutes" });
    assert.equal(m.status, 200, JSON.stringify(m.data));
    await sync();

    assert.equal(await miraDry(), "Would text Bruce:\nFrom Kira (via Alix): Grabbing the kid from the sitter at 4:30");
    assert.equal(await alixDry(), "Would text Kira:\nFrom Bruce (via Mira): Dinner is in the oven, 350 for 20 minutes");
    assert.deepEqual([miraBB.sent, alixBB.sent], [[], []], "a dry run texts nothing");
    assert.equal(await miraDry(), "Would text Bruce:\nFrom Kira (via Alix): Grabbing the kid from the sitter at 4:30", "and marks nothing");

    assert.equal(await miraRun(), "", "nothing printed: the words go only to Bruce's DM");
    assert.equal(await alixRun(), "");
    assert.equal(await miraRun(), "");
    assert.equal(await alixRun(), "");
    assert.deepEqual(miraBB.sent, ["any;-;+15550000001 From Kira (via Alix): Grabbing the kid from the sitter at 4:30"], "once, to Bruce's own chat");
    assert.deepEqual(alixBB.sent, ["any;-;+15550000002 From Bruce (via Mira): Dinner is in the oven, 350 for 20 minutes"], "once, to Kira's own chat");
    await sync();
    assert.equal(await miraDry(), "No notes waiting for Bruce.");
    assert.equal(await alixDry(), "No notes waiting for Kira.");
    const all = (await bruce("GET", monthPath)).data.notes;
    assert.ok(all.filter((n: any) => /sitter at 4:30|oven, 350/.test(n.text)).every((n: any) => n.delivered), "both show as texted in Bruce's tab");
    assert.ok(!asked.some((x) => /sitter at 4:30|oven, 350/.test(x)), "no agent was given either note");
  } finally { miraBB.close(); alixBB.close(); }
});
