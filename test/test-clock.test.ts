// The test clock (test/clock.ts): a test process whose made-up data has a "today" in it, the OS it starts and the
// browser it drives all read one clock, kept clear of midnight in the OS's zone, so a file never seeds one day and
// checks the next. This holds its arithmetic, and that a process on it really reads that way.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLOCK_ENV, CLOCK_GAP_MS, CLOCK_START_ENV, clockShift, untilMidnight } from "./clock.ts";

const ON = join(import.meta.dirname, "clock-on.ts");
/** What a fresh process on the test clock reads, with this environment. */
function reads(env: NodeJS.ProcessEnv, code: string) {
  const out = execFileSync(process.execPath, ["--import", ON, "--input-type=module", "-e", code], { env: { PATH: process.env.PATH, ...env }, encoding: "utf8" });
  return JSON.parse(out);
}

test("time to midnight is counted in the OS's own zone, summer and winter", () => {
  assert.equal(untilMidnight("America/Los_Angeles", Date.parse("2026-12-05T07:59:00Z")), 60_000); // 11:59 PM PST
  assert.equal(untilMidnight("America/Los_Angeles", Date.parse("2026-07-01T06:58:30.250Z")), 89_750); // 11:58:30.25 PM PDT
  assert.equal(untilMidnight("America/Los_Angeles", Date.parse("2026-12-05T08:00:00Z")), 86_400_000); // midnight itself: a whole day
  assert.equal(untilMidnight("UTC", Date.parse("2026-12-05T12:00:00Z")), 12 * 3600_000);
});

test("the clock is set back only within two hours of the zones' midnights, and then to exactly two hours before it", () => {
  assert.ok(CLOCK_GAP_MS > 45 * 60_000, "longer than the gate's whole run (deploy/gate.sh)");
  assert.equal(clockShift(Date.parse("2026-12-05T20:00:00Z")), 0); // noon in Los Angeles
  assert.equal(clockShift(Date.parse("2026-12-06T05:59:59Z")), 0); // 9:59:59 PM
  assert.equal(clockShift(Date.parse("2026-12-06T06:00:00Z")), 0); // 10 PM: two hours left
  assert.equal(clockShift(Date.parse("2026-12-06T07:58:00Z")), -(1 * 3600_000 + 58 * 60_000)); // 11:58 PM reads 10 PM
  assert.equal(clockShift(Date.parse("2026-07-01T06:30:00Z")), -(1 * 3600_000 + 30 * 60_000)); // 11:30 PM PDT reads 10 PM
  // UTC's last two hours (2 to 4 PM in Los Angeles in winter) are set back to 10 PM UTC, 2 PM there
  assert.equal(clockShift(Date.parse("2026-12-05T23:59:00Z")), -(1 * 3600_000 + 59 * 60_000));
  assert.equal(clockShift(Date.parse("2026-12-05T21:59:00Z")), 0);
  // one zone at a time: 11:30 PM in Los Angeles is 7:30 AM in UTC, nowhere near UTC's midnight
  assert.equal(clockShift(Date.parse("2026-12-06T07:30:00Z"), ["UTC"]), 0);
  for (let at = Date.parse("2026-12-05T00:00:00Z"); at < Date.parse("2026-12-07T00:00:00Z"); at += 7 * 60_000 + 13_000) {
    const read = at + clockShift(at);
    for (const zone of ["America/Los_Angeles", "UTC"]) assert.ok(untilMidnight(zone, read) >= CLOCK_GAP_MS - 1000, `${new Date(at).toISOString()} reads ${new Date(read).toISOString()}`);
  }
});

test("a process on the test clock reads it everywhere: new Date(), Date.now(), Date(), and Dates still are Dates", () => {
  const got = reads({ [CLOCK_ENV]: String(-3 * 3600_000) }, `
    import { statSync } from "node:fs";
    const real = performance.timeOrigin + performance.now();
    console.log(JSON.stringify({ now: Date.now() - real, made: new Date().getTime() - real, called: Date.parse(Date()) - real,
      given: new Date(0).getTime(), parsed: Date.parse("2026-12-05T00:00:00Z"), stat: statSync(".").mtime instanceof Date, own: new Date() instanceof Date }));`);
  for (const key of ["now", "made"]) assert.ok(Math.abs(got[key] + 3 * 3600_000) < 2000, `${key}: ${got[key]}`);
  assert.ok(Math.abs(got.called + 3 * 3600_000) < 3000, `Date(): ${got.called}`);
  assert.deepEqual([got.given, got.parsed, got.stat, got.own], [0, Date.parse("2026-12-05T00:00:00Z"), true, true]);
});

test("a run that starts at 11:59:50 PM reads 10 PM, and one that starts at noon reads noon", () => {
  const ask = `const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hourCycle: "h23", hour: "numeric", minute: "numeric" }).formatToParts(Date.now()).map((x) => [x.type, x.value]));
    console.log(JSON.stringify(p.hour + ":" + p.minute));`;
  assert.equal(reads({ [CLOCK_START_ENV]: "2026-12-06T07:59:50Z" }, ask), "22:00");
  assert.equal(reads({ [CLOCK_START_ENV]: "2026-12-05T20:00:10Z" }, ask), "12:00");
});

// 2026-12-05 on Mira, 3:41 PM (within two hours of UTC midnight, so the clock was on): the phone line's agent card read a
// skill dated 04:05:06.000 as 04:05:05.999. A shift with odd milliseconds turns a whole-second file time into a
// fraction of a second on disk, which doesn't survive the round trip (seconds as a double, cut to nanoseconds).
test("the test clock runs a whole number of seconds off, so a file time on the second reads back on the second", () => {
  const dir = mkdtempSync(join(tmpdir(), "bwos-clock-"));
  try {
    const got = reads({ [CLOCK_ENV]: "-7080123" }, `
      import { statSync, utimesSync, writeFileSync } from "node:fs";
      import { clockInUse } from ${JSON.stringify(join(import.meta.dirname, "clock.ts"))};
      const out = [];
      for (const [i, iso] of ["2030-02-03T04:05:06.000Z", "2026-12-05T08:00:00.000Z", "2001-09-09T01:46:41.000Z"].entries()) {
        const f = ${JSON.stringify(join(dir, "f"))} + i; writeFileSync(f, "x");
        const stamp = new Date(iso); utimesSync(f, stamp, stamp);
        out.push([new Date(statSync(f).mtimeMs).toISOString(), statSync(f).mtime.toISOString()]);
      }
      console.log(JSON.stringify({ shift: clockInUse(), out }));`);
    assert.equal(got.shift, -7080000, "on the whole second");
    assert.deepEqual(got.out, ["2030-02-03T04:05:06.000Z", "2026-12-05T08:00:00.000Z", "2001-09-09T01:46:41.000Z"].map((iso) => [iso, iso]));
    // a run that starts on an odd millisecond: its clock is on the second too
    const started = reads({ [CLOCK_START_ENV]: "2026-12-06T07:58:00.123Z" }, `
      import { clockInUse } from ${JSON.stringify(join(import.meta.dirname, "clock.ts"))};
      console.log(JSON.stringify(clockInUse()));`);
    assert.equal(Math.abs(started % 1000), 0, `shift ${started}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a process on the test clock sees file times on it too: a file written now is now, and a time it gives a file reads back", () => {
  const dir = mkdtempSync(join(tmpdir(), "bwos-clock-"));
  try {
    const got = reads({ [CLOCK_ENV]: String(-3 * 3600_000) }, `
      import fs, { statSync, utimesSync, writeFileSync } from "node:fs";
      import { lstat, open, stat, utimes } from "node:fs/promises";
      const f = ${JSON.stringify(join(dir, "made.txt"))}, g = ${JSON.stringify(join(dir, "dated.txt"))};
      writeFileSync(f, "x"); writeFileSync(g, "x");
      const ago = (ms) => Math.round((Date.now() - Number(ms)) / 1000);
      const h = await open(f), viaHandle = ago((await h.stat()).mtimeMs); await h.close();
      const lent = await new Promise((done) => fs.stat(f, (e, st) => done(ago(st.mtimeMs))));
      const age = { sync: ago(statSync(f).mtimeMs), date: ago(statSync(f).mtime.getTime()), promise: ago((await stat(f)).mtimeMs),
        big: ago((await lstat(f, { bigint: true })).mtimeMs), bigDate: ago((await lstat(f, { bigint: true })).mtime.getTime()), handle: viaHandle, callback: lent };
      const hourAgo = new Date(Date.now() - 3600_000);
      utimesSync(g, hourAgo, hourAgo); const back = ago(statSync(g).mtimeMs);
      await utimes(g, hourAgo.getTime() / 1000 - 3600, hourAgo.getTime() / 1000 - 3600);
      console.log(JSON.stringify({ age, back, backAsync: ago(statSync(g).mtimeMs) }));`);
    assert.deepEqual(Object.values(got.age).map((s) => Math.abs(s as number) <= 2), Object.values(got.age).map(() => true), JSON.stringify(got.age));
    assert.ok(Math.abs(got.back - 3600) <= 2 && Math.abs(got.backAsync - 7200) <= 2, JSON.stringify(got));
    // and to another process, on the machine's own clock, the file it dated two hours back is two hours old (not five)
    const real = Math.round((Date.now() - statSync(join(dir, "dated.txt")).mtimeMs) / 1000);
    assert.ok(Math.abs(real - 2 * 3600) <= 2, String(real));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
