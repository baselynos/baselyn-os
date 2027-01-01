// A line that's invite only (server/message-joining.ts): a stranger is turned away before they learn anything, a code lets
// in one person once, everyone already on the line stays, and only its host makes codes. First the mailbox by itself, then
// two OSes on it, then the service as it's really started.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { takeCode } from "../server/message-joining.ts";
import { moderate } from "../server/message-moderation.ts";
import { createRelay } from "../server/message-relay.ts";
import * as mc from "../server/messages-crypto.ts";
import { freePort, stop } from "./helpers.ts";
import { AGENT_KEY } from "./helpers.ts";
import { FAMILY, listen, overview, side, standIn, until, type StandIn } from "./messages-kit.ts";

const DAY = 86_400_000, dir = mkdtempSync(join(tmpdir(), "bwos-joining-"));
after(() => rmSync(dir, { recursive: true, force: true }));
/** One signed call, as server/messages.ts makes it. */
async function call(origin: string, who: StandIn, op: string, input: object, at = Date.now()) {
  const path = `/v1/${op}`, body = Buffer.from(JSON.stringify(input)), nonce = mc.newId(), link = who.sign.pub;
  const r = await fetch(origin + path, { method: "POST", body, headers: { "x-sign": link, "x-at": `${at}`, "x-nonce": nonce, "x-signature": mc.signDoor(who.sign, { method: "POST", path, link, at, nonce, body }) } });
  return { status: r.status, data: await r.json() as any };
}
const profile = (p: StandIn, more: object = {}) => ({ handle: p.name.toLowerCase(), mode: "public", presence: false, lastSeen: false, card: p.card, box: p.boxKey, ...more });

test("one code, one person, once; a stranger learns nothing; everyone on the line stays on it", async (t) => {
  const file = join(dir, "line.db");
  let now = Date.now();
  // a line that was open, with two people on it
  const open = createRelay(file, () => now), first = `http://127.0.0.1:${await listen(open)}`;
  const host = standIn("Robin"), friend = standIn("Juno");
  for (const p of [host, friend]) assert.equal((await call(first, p, "profile", profile(p), now)).status, 200);
  open.closeAllConnections(); await new Promise((r) => open.close(r));

  const relay = createRelay(file, () => now, { inviteOnly: true }), origin = `http://127.0.0.1:${await listen(relay)}`, db = new DatabaseSync(file);
  t.after(() => { db.close(); relay.closeAllConnections(); relay.close(); });
  const say = (who: StandIn, op: string, input: object = {}) => call(origin, who, op, input, now);
  const codes = (who: StandIn, input: object = {}) => say(who, "codes", input);
  for (const p of [host, friend]) assert.equal((await say(p, "profile", profile(p, { handle: `${p.name.toLowerCase()}_2`, previousHandle: p.name.toLowerCase() }))).status, 200, "already on it: no code, whatever they change");

  const stranger = standIn("Quill");
  assert.equal((await say(stranger, "profile", profile(stranger))).status, 428);
  for (const join of ["AAAA-AAAA-AAAA-AAAA", "no", 7, { a: 1 }, "A".repeat(3000)]) assert.equal((await say(stranger, "profile", profile(stranger, { join }))).status, 410);
  assert.equal((await say(stranger, "profile", profile(stranger, { handle: "juno_2" }))).status, 428, "the same answer for a name that's taken");
  for (const op of ["search", "connect", "sync", "codes"]) assert.equal((await say(stranger, op, { query: "robin", make: "me" })).status, 403);

  // only a host makes codes, and only the operator makes a host
  assert.equal((await codes(host, { make: "Quill" })).status, 403);
  assert.throws(() => moderate(db, "host", "nobody_here", now), /Check the action/);
  assert.deepEqual([moderate(db, "host", "@Robin_2", now), moderate(db, "hosts", undefined, now)], [{ ok: true }, ["robin_2"]]);
  const sync = { decisions: [], ack: [], send: [], active: false };
  assert.equal((await say(host, "sync", { ...sync, box: host.boxKey })).data.host, 1);
  assert.equal((await say(friend, "sync", { ...sync, box: friend.boxKey })).data.host, undefined);
  assert.equal((await codes(friend, { make: "Quill" })).status, 403);

  const made = (await codes(host, { make: "  Quill   at work " })).data;
  assert.match(made.code, /^([A-HJ-NP-Z2-9]{4}-){3}[A-HJ-NP-Z2-9]{4}$/);
  assert.equal(made.ref, made.codes[0].ref, "which one it is, so a screen can say when it runs out, and take it away when it's cancelled");
  assert.deepEqual(made.codes.map((c: any) => [c.who, c.used, c.expires - c.made]), [["Quill at work", null, 14 * DAY]]);
  assert.ok(!JSON.stringify((await codes(host)).data).includes(made.code), "shown once");
  assert.ok(!["", "-wal"].some((end) => { try { return readFileSync(file + end).includes(made.code) || readFileSync(file + end).includes(made.code.replaceAll("-", "")); } catch { return false; } }), "and never kept");

  // a joining that's refused for something else leaves the code good
  assert.equal((await say(stranger, "profile", profile(stranger, { join: made.code, handle: "juno_2" }))).status, 409);
  assert.equal((await say(stranger, "profile", profile(stranger, { join: ` ${made.code.toLowerCase().replaceAll("-", " ")} ` }))).status, 200, "typed by hand, in small letters");
  assert.equal((await say(stranger, "profile", profile(stranger))).status, 200, "and from then on no code");
  const second = standIn("Harbor");
  assert.equal((await say(second, "profile", profile(second, { join: made.code }))).status, 410, "used");
  assert.ok((await codes(host)).data.codes[0].used);
  assert.equal((await codes(host, { cancel: made.codes[0].ref })).status, 404, "nothing left to cancel");

  // two at once with one code: one gets in
  const race = (await codes(host, { make: "whoever is first" })).data.code, both = [standIn("Ember"), standIn("Flint")];
  assert.deepEqual((await Promise.all(both.map((p) => say(p, "profile", profile(p, { join: race }))))).map((r) => r.status).sort(), [200, 410]);
  // cancelled, and run out
  const gone = (await codes(host, { make: "a mistake" })).data;
  assert.equal((await codes(host, { cancel: gone.codes[0].ref })).data.codes.some((c: any) => c.who === "a mistake"), false);
  assert.equal((await say(second, "profile", profile(second, { join: gone.code }))).status, 410);
  const late = moderate(db, "make-code", "Harbor", now) as any;
  now += 14 * DAY + 1;
  second.boxKey = mc.signBox(second.sign, { id: mc.newId(12), pub: second.box.pub, createdAt: now });
  assert.equal((await say(second, "profile", profile(second, { join: late.code }))).status, 410);
  assert.deepEqual(moderate(db, "codes", undefined, now), [], "an old one is cleared away");

  // one that runs out while the joining is still on its way
  const slow = moderate(db, "make-code", "Harbor", now) as any, body = Buffer.from(JSON.stringify(profile(second, { join: slow.code }))), nonce = mc.newId(), link = second.sign.pub, at = now + 14 * DAY - 1000;
  now = at;
  const answer = new Promise<number>((done, fail) => {
    const req = request(`${origin}/v1/profile`, { method: "POST", headers: { "content-length": body.length, "x-sign": link, "x-at": `${at}`, "x-nonce": nonce, "x-signature": mc.signDoor(second.sign, { method: "POST", path: "/v1/profile", link, at, nonce, body }) } }, (r) => { r.resume(); done(r.statusCode!); }).on("error", fail);
    req.write(body.subarray(0, 10));
    setTimeout(() => { now += 2000; req.end(body.subarray(10)); }, 200);
  });
  assert.equal(await answer, 410);

  // somebody who deleted their account is a stranger again, and a host who did isn't one any more
  now += 61_000;
  assert.equal((await say(host, "erase", { confirm: "robin_2" })).data.deleted, true);
  host.boxKey = mc.signBox(host.sign, { id: mc.newId(12), pub: host.box.pub, createdAt: now });
  assert.equal((await say(host, "profile", profile(host, { handle: "robin_3" }))).status, 428);
  assert.deepEqual(moderate(db, "hosts", undefined, now), []);
});

test("a host can't pile codes up, and one still open is never pushed out of the list by who joined since", async (t) => {
  const file = join(dir, "many.db"), relay = createRelay(file, Date.now, { inviteOnly: true }), origin = `http://127.0.0.1:${await listen(relay)}`, db = new DatabaseSync(file);
  t.after(() => { db.close(); relay.closeAllConnections(); relay.close(); });
  const p = standIn("Robin"), first = moderate(db, "make-code", "Robin") as any;
  assert.equal((await call(origin, p, "profile", profile(p, { join: first.code }))).status, 200);
  moderate(db, "host", "robin");
  const waiting = moderate(db, "make-code", "still waiting") as any;
  for (let n = 0; n < 230; n++) { const c = moderate(db, "make-code", `guest ${n}`) as any; assert.ok(takeCode(db, c.code, Date.now())); }
  const list = (await call(origin, p, "codes", {})).data.codes;
  assert.deepEqual([list.length, list[0].ref, list[0].used, list[1].who], [200, waiting.ref, null, "guest 229"]);
  for (let n = 0; n < 49; n++) moderate(db, "make-code", `open ${n}`);
  assert.throws(() => moderate(db, "make-code", "one more"), /Check the action/);
  assert.equal((await call(origin, p, "codes", { make: "one more" })).status, 429);
});

test("a line that's open to anyone asks for no code, and has none to give", async (t) => {
  const file = join(dir, "open.db"), relay = createRelay(file), origin = `http://127.0.0.1:${await listen(relay)}`, db = new DatabaseSync(file);
  t.after(() => { db.close(); relay.closeAllConnections(); relay.close(); });
  const p = standIn("Robin");
  assert.equal((await call(origin, p, "profile", profile(p))).status, 200);
  moderate(db, "host", "robin");
  assert.equal((await call(origin, p, "profile", profile(p))).data.host, undefined, "no Join Codes on its screens");
  assert.equal((await call(origin, p, "codes", { make: "Quill" })).status, 403);
});

test("two OSes: the first save asks for the code, the host's OS makes it, and nobody else there can", { timeout: 120_000 }, async (t) => {
  const file = join(dir, "two.db"), relay = createRelay(file, Date.now, { inviteOnly: true }), db = new DatabaseSync(file);
  const env = { BWOS_MESSAGES_RELAY: `http://127.0.0.1:${await listen(relay)}`, BWOS_MESSAGES_POLL_MS: "300" };
  const [a, b] = await Promise.all([side("Robin", env), side("Juno", env)]);
  t.after(async () => { await Promise.all([stop(a.srv), stop(b.srv)]); db.close(); relay.closeAllConnections(); relay.close(); });
  const AT = "/os/api/messages/network", me = (handle: string, more: object = {}) => ({ handle, mode: "private", presence: false, lastSeen: false, ...more });
  // the very first member: the operator's own code
  const mine = moderate(db, "make-code", "the owner") as any;
  const asked = await a.api.put(AT, me("robin"));
  assert.deepEqual([asked.status, asked.data.joinCode, asked.data.error], [409, true, "This line is invite only. Enter the join code you were given."]);
  const turnedAway = (await overview(a)).network;
  assert.deepEqual([turnedAway.mode, turnedAway.needsCode], ["local", true], "nothing was switched on, and every screen (a phone too) knows to ask for the code");
  assert.equal((await a.api.put(AT, me("robin", { joinCode: mine.code }))).status, 200);
  assert.equal((await overview(a)).network.needsCode, undefined);
  assert.equal((await a.api.post(`${AT}/codes`, { who: "Juno" })).status, 403, "on the line, but not its host");
  moderate(db, "host", "robin");
  await until(() => overview(a), (o) => o.network.lineHost === true, "the OS hears it's the host");

  const made = (await a.api.post(`${AT}/codes`, { who: "Juno" })).data;
  assert.equal(made.ref, made.codes[0].ref);
  assert.deepEqual(made.codes.map((c: any) => [c.who, !!c.used]), [["Juno", false], ["the owner", true]]);
  for (const key of [AGENT_KEY, FAMILY]) for (const [method, path] of [["GET", ""], ["POST", ""], ["DELETE", `/${made.codes[0].ref}`]]) {
    const r = await fetch(`${a.box.base}${AT}/codes${path}`, { method, headers: key === FAMILY ? { cookie: `bwos=${key}` } : { authorization: `Bearer ${key}` } });
    assert.equal(r.status, 403, `${method} ${path}`);
  }
  const wrong = await b.api.put(AT, me("juno", { joinCode: "ABCD-EFGH-JKLM-NPQR" }));
  assert.deepEqual([wrong.status, wrong.data.joinCode], [409, true]); assert.match(wrong.data.error, /doesn’t work/);
  assert.equal((await b.api.put(AT, me("juno", { joinCode: made.code }))).status, 200);
  assert.equal((await b.api.put(AT, me("juno", { presence: true }))).status, 200, "the next save needs none");
  assert.equal((await overview(b)).network.lineHost, undefined);
  assert.ok(!readFileSync(join(b.data, "messages", "links.json"), "utf8").includes(made.code), "the code isn't kept on the OS");
  const spare = (await a.api.post(`${AT}/codes`, { who: "Spare" })).data.codes[0].ref;
  assert.equal((await a.api.del(`${AT}/codes/${spare}`)).data.codes.some((c: any) => c.ref === spare), false);
  assert.equal((await a.api.del(`${AT}/codes/${spare}`)).status, 409);
  assert.equal((await a.api.get(`${AT}/codes`)).data.codes.length, 2);
});

test("the service is invite only unless it's told otherwise, and the operator's command makes the first code", { timeout: 60_000 }, async () => {
  const root = join(import.meta.dirname, "..");
  for (const openTo of [undefined, "1"]) {
    const db = join(dir, `service-${openTo ?? "closed"}.db`), port = await freePort(), p = standIn("Robin");
    const env = { ...process.env, MESSAGES_DB: db, MESSAGES_PORT: `${port}`, MESSAGES_OPEN_TO_ANYONE: openTo };
    if (!openTo) delete env.MESSAGES_OPEN_TO_ANYONE;
    const srv = spawn(process.execPath, ["scripts/messages-service.ts"], { cwd: root, env, stdio: "ignore" }), origin = `http://127.0.0.1:${port}`;
    try {
      await until(() => fetch(`${origin}/health`).then((r) => r.ok, () => false), (ok) => ok, "the mailbox");
      assert.equal((await call(origin, p, "profile", profile(p))).status, openTo ? 200 : 428);
      if (openTo) continue;
      const { code } = JSON.parse(execFileSync(process.execPath, ["scripts/messages-moderation.ts", "make-code", "me"], { cwd: root, env, encoding: "utf8" }));
      assert.equal((await call(origin, p, "profile", profile(p, { join: code }))).status, 200);
    } finally { srv.kill(); await new Promise((r) => srv.exitCode !== null || srv.signalCode ? r(0) : srv.once("exit", r)); }
  }
});
