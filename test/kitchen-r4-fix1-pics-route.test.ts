// Family → Kitchen round four, fix pass 1: the picture route on both OSes, two real servers, nothing reaching the
// network. Each failed on the code before its fix: a picture's answer let the browser keep it a day without asking
// again, so a shared browser showed it after signing out (A-L9); a family copy served the pictures it had while no
// kitchen was shared with it (A-M6). Every picture, product and person here is made up.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import sharp from "sharp";
import { TOKEN, configure, fakeDist, sandbox, start, stop, type Box } from "./helpers.ts";

const FAM = "family@test.example";
const SYNC_KEY = "bruceos-family-key-" + "s".repeat(24);
const MILK = "0012345678905";
let ownerBox: Box, copyBox: Box, ownerOs: ChildProcess, copy: ChildProcess;
const get = (base: string, path: string, headers: Record<string, string> = {}) => fetch(base + path, { headers: { cookie: `bwos=${TOKEN}`, ...headers } });

before(async () => {
  const pic = await sharp({ create: { width: 320, height: 320, channels: 3, background: "#f4f3ef" } }).webp({ quality: 74 }).toBuffer();
  ownerBox = await sandbox();
  copyBox = await sandbox();
  for (const b of [ownerBox, copyBox]) { const d = join(b.dir, "data", "kitchen-pics"); mkdirSync(d, { recursive: true, mode: 0o700 }); writeFileSync(join(d, `${MILK}.webp`), pic, { mode: 0o600 }); }
  const state = join(ownerBox.dir, "gcal.json");
  writeFileSync(state, JSON.stringify({ calendars: { [FAM]: [] } }));
  configure(copyBox, (c) => { c.instance = { product: "Kira OS", owner: "Kira", pronoun: "she" }; c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Alix" }] }; c.family = { replica: true }; });
  configure(ownerBox, (c) => { c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Mira" }] }; c.family = { calendar: FAM, kitchen: true }; });
  [copy, ownerOs] = await Promise.all([
    start(copyBox, { BWOS_DIST: fakeDist(copyBox), BWOS_FAMILY_SYNC_KEY: SYNC_KEY, BWOS_KITCHEN_TICK_MS: "3600000" }),
    start(ownerBox, { BWOS_FAMILY_PYTHON: "python3", BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py", BWOS_FAMILY_TOKEN: state, BWOS_KITCHEN_TICK_MS: "3600000", BWOS_FAMILY_SYNC_MS: "3600000" }),
  ]);
});
after(async () => { if (ownerOs) await stop(ownerOs); if (copy) await stop(copy); });

test("A-L9: a picture is always checked with the OS again before it's shown (no day-long keeping), and an unchanged one costs nothing", async () => {
  const r = await get(ownerBox.base, `/os/api/family/kitchen/pic/${MILK}`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "private, no-cache");
  const tag = r.headers.get("etag")!;
  assert.match(tag, /^"[a-f0-9]{12}"$/);
  await r.arrayBuffer();
  const again = await get(ownerBox.base, `/os/api/family/kitchen/pic/${MILK}`, { "if-none-match": tag });
  assert.equal(again.status, 304);
  assert.equal((await again.arrayBuffer()).byteLength, 0);
  const out = await fetch(ownerBox.base + `/os/api/family/kitchen/pic/${MILK}`, { headers: { "if-none-match": tag } });
  assert.notEqual(out.status, 304, "signed out: never told it's still good");
  assert.notEqual(out.status, 200);
});

test("A-M6: a family copy shows a picture only while a kitchen is shared with it", async () => {
  const r = await get(copyBox.base, `/os/api/family/kitchen/pic/${MILK}`);
  assert.equal(r.status, 404, `no kitchen here, so no picture (${r.status})`);
});
