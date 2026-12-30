// Family's want-to-do list (server/family.ts addWish / dropWish / askWishAgain; AGENTS.md §6t): the owner, or Kira with her
// family sign-in, adds something to fit in (an outing or something at home, with the last day it can happen). The OS
// asks the family agent at once to find free time, the agent files ideas for it (wish: <id>), and the owner hears how it
// went. Kira takes off only what she added and can't ask the agent again; agents only file ideas against the list.
// The calendars are the fake helper (test/fixtures/fake-gcal.py); Hermes is a fake server that plays Otto.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, TOKEN, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { addDays, dayOf } from "../src/lib/family.ts";
import { zoned } from "../src/lib/when.ts";
import { SECRET_NOT_CHAT } from "../src/lib/secret-line.ts";

const TZ = "America/Los_Angeles";
const FAM = "family@test.example", WORK = "work@test.example";
const OTTO_KEY = "otto-hermes-key-" + "o".repeat(20);
const KIRA = "kira-family-token-" + "f".repeat(24);
const FAMILY_ONLY = "Not on your screen. This sign-in is for the Family calendar; ask Bruce for anything else.";
let box: Box, srv: ChildProcess, hermes: Server;
const asked: string[] = [];
let slot = 2;

const today = dayOf(Date.now(), TZ), D = addDays(today, 5);
const at = (day: string, h: number) => { const [y, m, d] = day.split("-").map(Number); return zoned(y, m, d, h, 0, TZ).toISOString(); };
const readJson = (req: IncomingMessage) => new Promise<any>((ok) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { try { ok(JSON.parse(b)); } catch { ok({}); } }); });
const until = async (what: () => Promise<boolean>, ms = 15_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await what()) return; await new Promise((r) => setTimeout(r, 150)); } throw new Error("timed out waiting"); };

async function as(token: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(box.base + path, {
    method, redirect: "manual",
    headers: { ...(token ? { cookie: `bwos=${encodeURIComponent(token)}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch {}
  return { status: r.status, data };
}
const bruce = (m: string, p: string, b?: unknown) => as(TOKEN, m, p, b);
const kira = (m: string, p: string, b?: unknown) => as(KIRA, m, p, b);
const agent = (m: string, p: string, b?: unknown) => as(null, m, p, b, { authorization: `Bearer ${AGENT_KEY}` });
const monthPath = `/os/api/family/month?from=${today}&to=${addDays(today, 40)}&fresh=1`;
const wishIn = async (token: string, id: string) => (await as(token, "GET", monthPath)).data.wishes.find((w: any) => w.id === id);
const notes = async () => JSON.stringify((await bruce("GET", "/os/api/notify?limit=50")).data.items.map((n: any) => [n.title, n.body, n.url]));

before(async () => {
  box = await sandbox();
  const state = join(box.dir, "gcal.json");
  writeFileSync(state, JSON.stringify({ calendars: { [FAM]: [], [WORK]: [] } }));
  // Otto: a want-to-do message gets an idea filed against it (one slot each time), unless it's the one that never fits
  hermes = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    const b = await readJson(req);
    if (req.method === "POST" && req.url === "/p/otto/api/sessions") return res.end(JSON.stringify({ session: { id: `otto-w${asked.length}` } }));
    if (req.method === "POST" && req.url === "/p/otto/v1/chat/completions") {
      const text = String(b.messages?.[0]?.content ?? "");
      asked.push(text);
      const m = text.match(/^Wish ([a-f0-9]{10}): (.+)$/m);
      if (m && !m[2].includes("Never fits")) {
        const day = addDays(D, slot++);
        // (a wish added last may be asked about while the file is ending: once the OS has stopped, there's no one to file
        // to, and Otto says so instead of throwing in here, which failed the whole file on Mira on 2026-12-05)
        const filed = await agent("POST", "/os/api/agent/family/ideas", { wish: m[1], kind: "family", title: m[2], start: at(day, 13), end: at(day, 17), where: "Home", drive: "None" }).catch(() => null);
        if (!filed) { res.statusCode = 502; return res.end(JSON.stringify({ error: "the OS went away" })); }
        return res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: `Filed ${m[2]} for ${day}.` } }] }));
      }
      return res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Nothing fits before then: every free evening is a work night." } }] }));
    }
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((r) => hermes.listen(0, "127.0.0.1", () => r()));
  configure(box, (c) => {
    c.hermes = { api: `http://127.0.0.1:${(hermes.address() as any).port}`, profiles: [{ id: "default", name: "Mira" }, { id: "otto", name: "Otto" }] };
    c.family = { calendar: FAM, work: WORK, bufferMinutes: 60, notes: "Test household." };
  });
  srv = await start(box, { BWOS_USERS: `kira:family:${KIRA}`, BWOS_FAMILY_PYTHON: "python3", BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py", BWOS_FAMILY_TOKEN: state, HERMES_KEY_OTTO: OTTO_KEY });
});
after(async () => { if (srv) await stop(srv); hermes?.close(); });

test("Bruce adds something to do at home: Otto is asked at once, files an idea for it, and Bruce hears where it landed", async () => {
  const by = addDays(today, 12);
  const r = await bruce("POST", "/os/api/family/wishes", { title: "Pumpkin carving day", home: true, by, note: "4 to 5 hours, on a day off" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.where, r.data.by, r.data.kind, r.data.added.role, r.data.dropped], ["Home", by, null, "owner", null]);
  await until(async () => asked.some((t) => t.includes(`Wish ${r.data.id}`)));
  const brief = asked.find((t) => t.includes(`Wish ${r.data.id}`))!;
  assert.match(brief, /^Bruce put this on the Family want-to-do list/m);
  assert.match(brief, /Where: Home \(at home: no drive\)/);
  assert.match(brief, /is the last day it can happen/);
  assert.match(brief, /Note: 4 to 5 hours, on a day off/);
  assert.match(brief, /Household: Test household\./);
  assert.match(brief, new RegExp(`bwos family idea --wish ${r.data.id}`));
  assert.match(brief, /Never book or pay/);
  await until(async () => !!(await wishIn(TOKEN, r.data.id))?.agent?.finishedAt);
  const m = (await bruce("GET", monthPath)).data;
  const idea = m.ideas.find((i: any) => i.wish === r.data.id);
  assert.ok(idea, "the idea is filed against the wish");
  assert.equal(idea.title, "Pumpkin carving day");
  assert.match(await notes(), /Otto found time for Pumpkin carving day/);
  // Otto sees the list, without the turn's own details
  const list = (await agent("GET", "/os/api/agent/family")).data;
  const w = list.wishes.find((x: any) => x.id === r.data.id);
  assert.equal(w.title, "Pumpkin carving day");
  assert.equal(w.agent, undefined);
});

test("what's refused: no title, a day that's passed, the same thing twice, an idea against a wish that isn't on the list", async () => {
  assert.equal((await bruce("POST", "/os/api/family/wishes", { title: " " })).status, 400);
  assert.equal((await bruce("POST", "/os/api/family/wishes", { title: "Old fair", by: addDays(today, -1) })).status, 400);
  assert.equal((await bruce("POST", "/os/api/family/wishes", { title: "Far off", by: addDays(today, 200) })).status, 400);
  assert.equal((await bruce("POST", "/os/api/family/wishes", { title: "pumpkin carving day" })).status, 409, "already on the list");
  const bad = await agent("POST", "/os/api/agent/family/ideas", { wish: "0123456789", title: "x", start: at(addDays(D, 20), 10), end: at(addDays(D, 20), 12) });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /isn't on the want-to-do list/);
  assert.equal((await agent("POST", "/os/api/agent/family/wishes", { title: "x" })).status, 404, "agents don't add to the list: there's no such route for them");
  assert.equal((await agent("POST", "/os/api/family/wishes", { title: "x" })).status, 403, "and the owner's route refuses an agent key");
});

test("a /secret line never goes to Otto as a wish, from Bruce or Kira", async () => {
  const MARK = "ZQXwish3c9a-made-up-value", before = asked.length;
  for (const [who, b] of [[bruce, { title: `/secret MADE_UP_KEY ${MARK}` }], [bruce, { title: "Made up outing", note: `/queue /secret MADE_UP_KEY ${MARK}` }],
    [kira, { title: "Made up outing two", where: `/steer /secret X ${MARK}` }]] as const) {
    const r = await who("POST", "/os/api/family/wishes", b);
    assert.equal(r.status, 400, JSON.stringify(r.data));
    assert.equal(r.data.error, SECRET_NOT_CHAT);
  }
  const m = (await bruce("GET", monthPath)).data;
  assert.ok(!JSON.stringify(m).includes(MARK), "nothing went on the list");
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(asked.length, before, "Otto was asked nothing");
});

test("nothing fits: Bruce is told, reads why, and asks again; Kira sees the line without Otto's reply", async () => {
  const r = await bruce("POST", "/os/api/family/wishes", { title: "Never fits: the night market", by: addDays(today, 6) });
  assert.equal(r.status, 200);
  await until(async () => !!(await wishIn(TOKEN, r.data.id))?.agent?.finishedAt);
  const mine = await wishIn(TOKEN, r.data.id), hers = await wishIn(KIRA, r.data.id);
  assert.match(mine.agent.reply, /every free evening is a work night/);
  assert.deepEqual([hers.agent.reply, hers.agent.session], [null, null], "Otto's reply and chat stay Bruce's");
  assert.match(await notes(), /Otto couldn't fit Never fits: the night market/);
  const turns = asked.filter((t) => t.includes(`Wish ${r.data.id}`)).length;
  const again = await bruce("POST", `/os/api/family/wishes/${r.data.id}/ask`, {});
  assert.equal(again.status, 200);
  await until(async () => asked.filter((t) => t.includes(`Wish ${r.data.id}`)).length === turns + 1);
  assert.deepEqual((await kira("POST", `/os/api/family/wishes/${r.data.id}/ask`, {})).data, { error: FAMILY_ONLY, familyOnly: true }, "asking again is Bruce's");
});

test("Kira adds one too: Otto is told it was her; she takes off only her own, Bruce takes off any", async () => {
  const k = await kira("POST", "/os/api/family/wishes", { title: "Haunted house", by: addDays(today, 10), kind: "date" });
  assert.equal(k.status, 200, JSON.stringify(k.data));
  assert.deepEqual([k.data.added.by, k.data.added.role, k.data.kind], ["kira", "family", "date"]);
  await until(async () => asked.some((t) => t.includes(`Wish ${k.data.id}`)));
  assert.match(asked.find((t) => t.includes(`Wish ${k.data.id}`))!, /^Kira put this on the Family want-to-do list/m);
  const bruces = (await bruce("GET", monthPath)).data.wishes.find((w: any) => w.title === "Pumpkin carving day");
  const no = await kira("POST", `/os/api/family/wishes/${bruces.id}/drop`, {});
  assert.equal(no.status, 403);
  assert.match(no.data.error, /Bruce added that one\. Ask Bruce to take it off\./);
  assert.equal((await kira("POST", `/os/api/family/wishes/${k.data.id}/drop`, {})).status, 200, "her own");
  assert.equal((await kira("POST", `/os/api/family/wishes/${k.data.id}/drop`, {})).status, 409, "only once");
  assert.equal((await bruce("POST", `/os/api/family/wishes/${bruces.id}/drop`, {})).status, 200, "Bruce takes off any");
  const left = (await bruce("GET", monthPath)).data.wishes.map((w: any) => w.title);
  assert.ok(!left.includes("Haunted house") && !left.includes("Pumpkin carving day"), "taken off the list, kept in the file");
  assert.equal((await bruce("POST", "/os/api/family/wishes", { title: "Haunted house" })).status, 200, "and it can go back on");
});
