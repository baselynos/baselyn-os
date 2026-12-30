// The Edge VPS's traffic (server/vps-traffic.ts): what the VPS prints is read into this month, today, the days and the
// pace since it started; anything else on the line is skipped; ssh gets one fixed command and the login after "--".
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "bwos-vps-"));
writeFileSync(join(dir, "config.json"), JSON.stringify({ host: "127.0.0.1", port: 4197, library: { root: join(dir, "lib") } }));
process.env.BWOS_CONFIG = join(dir, "config.json");
process.env.BWOS_DATA = join(dir, "data");
process.env.BWOS_VPS_SSH = "tester@vps.example";
const vt = await import("../server/vps-traffic.ts");

const iface = (traffic: object) => JSON.stringify({ vnstatversion: "2.12", jsonversion: "2", interfaces: [{ name: "eth0", created: { timestamp: 1794198788 }, traffic }] });
const day = (y: number, m: number, d: number, rx: number, tx: number) => ({ date: { year: y, month: m, day: d }, rx, tx });
const OUT = [
  "boot 1791869520",
  "dev 11531739565 11364830289",
  iface({ total: { rx: 0, tx: 0 }, day: [day(2026, 11, 9, 3_000_000, 2_000_000), day(2026, 11, 8, 5e9, 4e9)] }),
  "",
  iface({ total: { rx: 0, tx: 0 }, month: [{ date: { year: 2026, month: 11 }, rx: 8_003_000_000, tx: 4_002_000_000 }] }),
  "",
].join("\n");
const NOW = new Date("2026-11-09T05:00:00Z");

test("reads the counters since start, vnStat's days and months, and picks this month and today", () => {
  const r = vt.parse(OUT, NOW);
  assert.deepEqual(r.boot, { at: "2026-10-13T05:32:00.000Z", rx: 11531739565, tx: 11364830289 });
  assert.equal(r.counting, new Date(1794198788 * 1000).toISOString());
  assert.deepEqual(r.days.map((d) => d.date), ["2026-11-08", "2026-11-09"]); // oldest first, whatever order vnStat gave
  assert.deepEqual(r.today, { date: "2026-11-09", rx: 3_000_000, tx: 2_000_000 });
  assert.deepEqual(r.month, { month: "2026-11", rx: 8_003_000_000, tx: 4_002_000_000 });
});

test("a new month vnStat hasn't counted yet is zero, not last month", () => {
  const r = vt.parse(OUT, new Date("2026-12-01T00:10:00Z"));
  assert.deepEqual(r.month, { month: "2026-12", rx: 0, tx: 0 });
  assert.deepEqual(r.today, { date: "2026-12-01", rx: 0, tx: 0 });
});

test("without vnStat there's no month or today, only the pace; junk lines are skipped", () => {
  const r = vt.parse(["boot 1791869520", "dev 10 20", "novnstat", "{not json", "dev -5 x", "boot soon", '{"interfaces":[{"traffic":{"day":[{"date":{"year":"x"},"rx":-1}]}}]}'].join("\n"), NOW);
  assert.deepEqual(r.boot, { at: "2026-10-13T05:32:00.000Z", rx: 10, tx: 20 });
  assert.deepEqual(r.days, []);
  // the last line is vnStat-shaped, so a month is known (zero) even though its day was nonsense
  assert.deepEqual(r.month, { month: "2026-11", rx: 0, tx: 0 });
  const bare = vt.parse("boot 1791869520\ndev 10 20\nnovnstat\n", NOW);
  assert.equal(bare.month, null);
  assert.equal(bare.today, null);
  assert.equal(vt.parse("dev 10 20\n", NOW).boot, null); // counters without a start time give no pace
});

test("keeps the last 31 days", () => {
  const days = Array.from({ length: 40 }, (_, i) => day(2026, 10, 1, i, i)).map((d, i) => ({ ...d, date: { year: 2026, month: i < 31 ? 10 : 11, day: (i % 31) + 1 } }));
  const r = vt.parse(iface({ day: days }), NOW);
  assert.equal(r.days.length, 31);
  assert.equal(r.days.at(-1)!.date, "2026-11-09");
});

test("asks the VPS once with a fixed command, the login after --, and keeps the answer", async () => {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const outFile = join(dir, "out.txt"), argsFile = join(dir, "args.txt");
  // read() goes by the real clock (UTC months, as vnStat's VPS keeps them), so the VPS answers with this month's counts,
  // and the next month's too in case the month turns between here and the read: either way this month's are the ones
  // read. (Until 2026-12-05 it answered with November's only, and the test failed in every other month.)
  const ym = (d: Date) => ({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 }), now = new Date();
  const months = [ym(now), ym(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)))];
  writeFileSync(outFile, ["boot 1791869520", "dev 11531739565 11364830289",
    iface({ total: { rx: 0, tx: 0 }, month: months.map((date) => ({ date, rx: 8_003_000_000, tx: 4_002_000_000 })) }), ""].join("\n"));
  writeFileSync(join(bin, "ssh"), `#!/bin/sh\nprintf '%s\\n' "$@" >> "${argsFile}"\ncat "${outFile}"\n`);
  chmodSync(join(bin, "ssh"), 0o755);
  process.env.PATH = `${bin}:${process.env.PATH}`;
  const t = await vt.read();
  assert.equal(t.on, true);
  if (!t.on) return;
  assert.equal(t.name, "Edge VPS");
  assert.equal(t.includedGB, 1000);
  assert.equal(t.error, undefined);
  assert.equal(t.month?.tx, 4_002_000_000);
  const args = readFileSync(argsFile, "utf8").trim().split("\n");
  const dash = args.indexOf("--");
  assert.ok(dash > 0 && args.slice(0, dash).every((a, i) => i % 2 === 0 ? a === "-o" : /^[A-Za-z]+=\w+$/.test(a)), "only -o options before --");
  assert.equal(args[dash + 1], "tester@vps.example");
  assert.equal(args[dash + 2], vt.command("eth0"));
  await vt.read(); // kept: no second call
  assert.equal(readFileSync(argsFile, "utf8").trim().split("\n").filter((a) => a === "--").length, 1);
  await vt.read(true); // Check now
  assert.equal(readFileSync(argsFile, "utf8").trim().split("\n").filter((a) => a === "--").length, 2);
});
