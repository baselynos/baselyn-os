// What the owner's OS takes from a family copy is bounded (server/family-sync.ts; review round 1, 2026-11-28). A made-up
// copy that misbehaves stands in for Kira's VM: an answer that never ends is cut off as soon as it passes the limit (not
// read to the end first), a page with more changes than a pass takes is taken a page at a time, a page whose shape is
// wrong has nothing in it run, and neither sync request follows a redirect. Each case failed on the code before the fix.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import type { AddressInfo } from "node:net";
import { configure, sandbox, start, stop, client, type Box } from "./helpers.ts";
import { zoned } from "../src/lib/when.ts";

const TZ = "America/Los_Angeles";
const FAM = "family@test.example";
const KEY = "family-sync-limit-key-" + "l".repeat(24);
const NOW = zoned(2026, 12, 7, 10, 0, TZ).toISOString();
let box: Box, os: ChildProcess, fake: Server, base = "";
// what the made-up copy does with each request (a test sets it), and every request it saw
let onChanges: (since: number, res: ServerResponse) => void = (_s, res) => res.end(JSON.stringify({ latest: 0, items: [] }));
let onFeed: (res: ServerResponse) => void = (res) => res.end(JSON.stringify({ ok: true }));
let seen: string[] = [];
// (a copy on round two: its Kitchen changes say so, kv 2)
const change = (seq: number, what: string) => ({ id: seq.toString(16).padStart(12, "0"), seq, at: new Date().toISOString(), kind: "kitchen", kv: 2, action: { kind: "leftover", what } });
const house = () => { try { return JSON.parse(readFileSync(join(box.dir, "data", "kitchen.json"), "utf8")).house.map((h: any) => h.name) as string[]; } catch { return []; } };

before(async () => {
  fake = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    if (req.url?.startsWith("/elsewhere")) return res.end("{}");
    if (req.url?.startsWith("/os/api/family-sync/changes")) return onChanges(Number(new URL(req.url, "http://x").searchParams.get("since")), res);
    if (req.url === "/os/api/family-sync/feed") { req.resume(); req.on("end", () => onFeed(res)); return; }
    res.statusCode = 404; res.end("{}");
  });
  await new Promise<void>((r) => fake.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
  box = await sandbox();
  const state = join(box.dir, "gcal.json");
  writeFileSync(state, JSON.stringify({ calendars: { [FAM]: [] } }));
  configure(box, (c) => {
    c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Mira" }] };
    c.family = { calendar: FAM, kitchen: true, remotes: { kira: base } };
  });
  os = await start(box, {
    BWOS_FAMILY_KEYS: `kira:${KEY}`, BWOS_FAMILY_SYNC_MS: "3600000", BWOS_FAMILY_SYNC_SOON_MS: "3600000",
    BWOS_FAMILY_PYTHON: "python3", BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py", BWOS_FAMILY_TOKEN: state, BWOS_KITCHEN_NOW: NOW, BWOS_KITCHEN_TICK_MS: "3600000",
  });
});
after(async () => { if (os) await stop(os); fake?.closeAllConnections(); await new Promise((r) => fake?.close(r)); });
const sync = async () => { seen = []; const r = await client(box).post("/os/api/family/sync"); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data.results[0]; };

test("an answer that keeps coming is cut off as soon as it passes the limit, and none of it is used", async () => {
  onChanges = (_s, res) => {
    // a real change first, then padding that never ends
    res.write(`{"latest":1,"items":[${JSON.stringify(change(1, "Never taken"))}],"pad":"`);
    const chunk = "x".repeat(64_000);
    const t = setInterval(() => { if (!res.write(chunk)) { /* back-pressure: keep going anyway */ } }, 1);
    res.on("close", () => clearInterval(t));
  };
  const t0 = Date.now();
  const r = await sync();
  assert.ok(Date.now() - t0 < 8_000, `cut off while reading (${Date.now() - t0} ms), not left to run to the end`);
  assert.equal(r.ok, false);
  assert.match(r.error, /sent more than \d+ KB, so none of it was used/);
  assert.ok(!house().includes("Never taken"));
});

test("a page with more changes than a pass takes: one page a pass, the rest on the next", async () => {
  const all = Array.from({ length: 250 }, (_, k) => change(k + 1, `Leftover ${k + 1}`));
  // the copy ignores the page size it's asked for and sends everything
  onChanges = (since, res) => res.end(JSON.stringify({ latest: 250, items: all.filter((c) => c.seq > since) }));
  const first = await sync();
  assert.equal(first.pulled, 200, JSON.stringify(first));
  assert.match(seen[0], /since=0&limit=200/, "and it asks for a page");
  assert.equal(seen.filter((s) => s.startsWith("GET")).length, 1, "one page a pass");
  const second = await sync();
  assert.equal(second.pulled, 50);
  assert.equal(house().filter((n) => n.startsWith("Leftover ")).length, 250);
});

test("a page whose shape is wrong has nothing in it run", async () => {
  // a good change, then one numbered out of order: the whole page is refused before the first one runs
  onChanges = (_s, res) => res.end(JSON.stringify({ latest: 260, items: [change(251, "Not this either"), change(251, "Same number again")] }));
  const r = await sync();
  assert.equal(r.ok, false);
  assert.match(r.error, /isn't a list of answers, so none of it was used/);
  assert.ok(!house().includes("Not this either"));
  for (const bad of [{ latest: "260", items: [] }, { latest: 260, items: {} }, { latest: 251, items: [change(252, "Past latest")] }, { latest: 260, items: [null] }]) {
    onChanges = (_s, res) => res.end(JSON.stringify(bad));
    assert.equal((await sync()).ok, false, JSON.stringify(bad));
  }
  assert.ok(!house().includes("Past latest"));
});

test("neither sync request follows a redirect", async () => {
  onChanges = (_s, res) => { res.statusCode = 307; res.setHeader("location", `${base}/elsewhere/changes`); res.end(); };
  const r = await sync();
  assert.equal(r.ok, false);
  assert.match(r.error, /answered with a redirect, which isn't followed/);
  assert.ok(!seen.some((s) => s.includes("/elsewhere")), "the place it pointed to was never asked");
  onChanges = (_s, res) => res.end(JSON.stringify({ latest: 260, items: [] }));
  onFeed = (res) => { res.statusCode = 308; res.setHeader("location", `${base}/elsewhere/feed`); res.end(); };
  await client(box).post("/os/api/family/kitchen/do", { kind: "leftover", what: "Something new to send" });
  const f = await sync();
  assert.equal(f.ok, false);
  assert.match(f.error, /answered with a redirect, which isn't followed/);
  assert.ok(!seen.some((s) => s.includes("/elsewhere")));
});
