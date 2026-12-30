// Family → Kitchen through the server (server/kitchen.ts), for the fix pass: a kitchen.json whose times the rules read
// aren't real is never rewritten (refused whole, its bytes kept); an unexpected failure is answered in fixed plain words,
// never the raw error; a scan is checked whole before anything is asked outside. One OS on this machine, made-up data,
// no network (the lookup is pointed nowhere).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { sandbox, start, stop, client, configure, type Box } from "./helpers.ts";
import { zoned } from "../src/lib/when.ts";

const TZ = "America/Los_Angeles";
const FAM = "family@test.example";
const NOW = zoned(2026, 12, 7, 11, 0, TZ).toISOString();
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
const file = () => join(box.dir, "data", "kitchen.json");

before(async () => {
  box = await sandbox();
  const state = join(box.dir, "gcal.json");
  writeFileSync(state, JSON.stringify({ calendars: { [FAM]: [] } }));
  configure(box, (c) => {
    c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Mira" }] };
    c.family = { calendar: FAM, kitchen: true };
  });
  srv = await start(box, { BWOS_FAMILY_PYTHON: "python3", BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py", BWOS_FAMILY_TOKEN: state, BWOS_KITCHEN_NOW: NOW });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); });

test("a file that parses but holds a time the rules can't read is never rewritten: refused whole, its bytes kept", async () => {
  const r = await api.post("/os/api/family/kitchen/do", { kind: "house.add", name: "Eggs" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const e = r.data.view.house[0];
  assert.equal((await api.post("/os/api/family/kitchen/do", { kind: "house.gone", id: e.id, how: "used", rev: e.rev })).status, 200);
  const s = JSON.parse(readFileSync(file(), "utf8"));
  s.house[0].gone.at = "sometime";
  const bytes = JSON.stringify(s);
  writeFileSync(file(), bytes);
  const no = await api.post("/os/api/family/kitchen/do", { kind: "house.add", name: "Milk" });
  assert.equal(no.status, 503);
  assert.match(no.data.error, /couldn't be opened, so nothing was changed/);
  assert.equal(readFileSync(file(), "utf8"), bytes, "not a byte changed");
  s.house[0].gone.at = new Date(Date.parse(NOW)).toISOString();
  writeFileSync(file(), JSON.stringify(s));
});

test("something unexpected is answered in fixed plain words, never the error itself", async () => {
  const r = await api.raw("POST", "/os/api/family/kitchen/do", new TextEncoder().encode("{ not json"), { "content-type": "application/json" });
  assert.equal(r.status, 400);
  assert.equal(r.data.error, "That isn't something Kitchen does.");
  assert.equal(r.data.kitchen, true);
  // a change shaped wrong deep inside, where the rules don't expect it
  const odd = await api.post("/os/api/family/kitchen/do", { kind: "dish.add", dish: { name: "Soup", ingredients: [{ name: "Salt", price: { toFixed: 1 } }] } });
  assert.ok([400, 500].includes(odd.status), String(odd.status));
  assert.doesNotMatch(String(odd.data.error), /TypeError|undefined|is not a function|at /);
  assert.equal(odd.data.kitchen, true);
});

test("a scan is checked whole first: a place or a format that isn't one is refused before anything else", async () => {
  const r = await api.post("/os/api/family/kitchen/do", { kind: "scan", code: "0012345678905", place: "garage", park: true });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /where it's kept/);
  const f = await api.post("/os/api/family/kitchen/do", { kind: "scan", code: "04252614", format: "upce", park: true });
  assert.equal(f.status, 200, JSON.stringify(f.data));
  assert.deepEqual(f.data.view.unnamed.map((u: any) => u.code), ["0042100005264"], "a UPC-E, kept as the product it is");
});
