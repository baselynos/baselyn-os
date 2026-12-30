// Family → Kitchen's barcodes through the server (server/kitchen.ts scan), for round two's final fix pass (Astra 5): a
// scan is checked whole before anything is asked outside: a barcode that isn't text, a "keep it to name later" that
// isn't yes or no, and a house too full to take what a lookup would name all ask nobody. One OS on this machine, the
// lookup a fake on this machine (never the network). Seen failing on the code before its fix. Everything is made up.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { sandbox, start, stop, client, configure, type Box } from "./helpers.ts";
import { apply, codeOf, emptyStore, MAX } from "../src/lib/kitchen.ts";
import { zoned } from "../src/lib/when.ts";

const TZ = "America/Los_Angeles";
const FAM = "family@test.example";
const NOW = zoned(2026, 12, 7, 11, 0, TZ);
let calls = 0;
let fake: Server, box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
const doIt = (a: unknown) => api.raw("POST", "/os/api/family/kitchen/do", a);
const right = (stem: string) => { for (let d = 0; d < 10; d++) { try { return codeOf(stem + d); } catch { /* next */ } } throw new Error("none"); };

before(async () => {
  fake = createServer((_req, res) => { calls++; res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ status: 1, product: { product_name: "Rolled oats" } })); });
  await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
  box = await sandbox();
  const state = join(box.dir, "gcal.json");
  writeFileSync(state, JSON.stringify({ calendars: { [FAM]: [] } }));
  configure(box, (c) => {
    c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Mira" }] };
    c.family = { calendar: FAM, kitchen: true };
  });
  // a kitchen with the outside lookup on, the house full and the barcodes waiting for a name full too
  const s = emptyStore(), owner = { name: "owner", role: "owner" as const };
  let n = 0;
  const ctx = { today: "2026-12-07", nowMs: +NOW, tz: TZ, newId: () => `s${String(++n).padStart(9, "0")}` };
  s.settings.lookup = true;
  for (let i = 0; i < MAX.house; i++) apply(s, { kind: "house.add", name: `Thing ${i}` }, owner, ctx);
  for (let i = 0; i < MAX.unnamed; i++) apply(s, { kind: "scan", code: right(`2100000${String(i).padStart(5, "0")}`), park: true }, owner, ctx);
  mkdirSync(join(box.dir, "data"), { recursive: true });
  writeFileSync(join(box.dir, "data", "kitchen.json"), JSON.stringify(s), { mode: 0o600 });
  srv = await start(box, { BWOS_FAMILY_PYTHON: "python3", BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py", BWOS_FAMILY_TOKEN: state, BWOS_KITCHEN_NOW: NOW.toISOString(),
    BWOS_KITCHEN_LOOKUP_URL: `http://127.0.0.1:${(fake.address() as { port: number }).port}` });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); fake?.close(); });

test("a scan whose barcode isn't text, or whose keep-it-to-name-later isn't yes or no, is refused before anything is asked outside", async () => {
  const code = right("400638133394");
  for (const bad of [{ kind: "scan", code: Number(code) }, { kind: "scan", code: [code] }, { kind: "scan", code, park: "yes" }]) {
    const r = await doIt(bad);
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.equal(r.data.kitchen, true);
  }
  assert.equal(calls, 0, "nothing went out");
});

test("a house too full to take what the lookup would name asks nobody outside; the scan is refused in plain words", async () => {
  const r = await doIt({ kind: "scan", code: right("400638133395"), park: true });
  assert.equal(r.status, 429, JSON.stringify(r.data));
  assert.equal(calls, 0, "no call spent on a scan that can't be kept either way");
});
