// The test clock: one reading of "now" for the made-up data, the OS that reads it and the browser that shows it.
//
// Many throwaway OSes have "today" in their made-up data (tonight's dinner, today's events, a ship date ten days out),
// written before the OS starts, and their checks work today out again as they read. A file that runs across midnight
// in the OS's zone then has its data on one day and its checks on the next (the kitchen's, in a gate run on
// 2026-12-04). So a test process that makes such data (`import "./clock-on.ts"`, first) decides once, as it starts:
// within CLOCK_GAP_MS of midnight in one of CLOCK_ZONES, its clock is set back to read exactly CLOCK_GAP_MS before that
// midnight, and every Date in it reads that way from then on, running at the real pace. Any other time it isn't touched (shift
// 0). `start()` (test/helpers.ts) hands the same shift to the OS it starts (`--import` of clock-on.ts, `clockChild`), so does
// a fixture's helper process that writes its data through the OS's own modules, and a browser
// test hands it to its pages (`clockScript`), so all three read one clock. Nothing waits and nothing is retried.
//
// A process on the shifted clock sees file times on it too (`runFilesAt`): a file the OS writes now is "just now", not
// two hours ahead, and a time a test gives a file (utimes) is a time on the clock (until 2026-12-05 the Pages and
// Projects pages said "changed Today" on a set-back clock).
//
// CLOCK_GAP_MS is longer than the gate's whole run (deploy/gate.sh: 45 minutes), so no file can reach midnight from
// where the clock puts it. This is test-only: the OS's own code has no clock setting, and doesn't get one.

import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";

/** The zone the made-up OSes run in (`jot.timezone`): test/phone-pages/demo.ts and every area there use it. */
export const TEST_ZONE = "America/Los_Angeles";
/** Every zone a made-up OS on the test clock may run in: Los Angeles, and UTC (the phone line's own test). Their last
 *  two hours before midnight never overlap (UTC's are 2 to 4 PM in Los Angeles, 3 to 5 PM in summer), so setting the
 *  clock back clear of one never puts it near the other's. */
export const CLOCK_ZONES = [TEST_ZONE, "UTC"];
/** How long before midnight the clock reads, at the latest, when a test process starts. */
export const CLOCK_GAP_MS = 2 * 3600_000;
/** The shift (ms) a test OS's clock runs at, handed from the test process to the OS. */
export const CLOCK_ENV = "BWOS_TEST_CLOCK_SHIFT";
/** For proving a fix, never set in the gate: the moment (an ISO time or epoch ms) the real clock is taken to read as
 *  the process starts, so a run can be put just before midnight on purpose. */
export const CLOCK_START_ENV = "BWOS_TEST_CLOCK_START";
/** For proving a fix, never set in the gate: the gap to keep before midnight, in ms (0: the rule is off). */
export const CLOCK_GAP_ENV = "BWOS_TEST_CLOCK_GAP_MS";

/** Time left until the next midnight in `zone`. */
export function untilMidnight(zone: string, now: number) {
  const part = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", hour: "numeric", minute: "numeric", second: "numeric" })
    .formatToParts(now).map((p) => [p.type, Number(p.value)]));
  return ((23 - part.hour) * 3600 + (59 - part.minute) * 60 + (60 - part.second)) * 1000 - (now % 1000);
}

/** How far to set the clock back at `now` (0, or a negative number of ms): never closer to midnight in any of `zones`
 *  than `gap`. */
export function clockShift(now: number, zones = CLOCK_ZONES, gap = CLOCK_GAP_MS) {
  for (const zone of zones) {
    const left = untilMidnight(zone, now);
    if (left < gap) return left - gap;
  }
  return 0;
}

/** Every Date in this realm reads `shift` ms off the real clock (`new Date()`, `Date.now()`, `Date()`); a Date made
 *  from a given time is that time. Self-contained, so a browser page can run its source too (`clockScript`). */
export function runClockAt(shift: number) {
  const Real = Date;
  function TestDate(this: unknown, ...args: unknown[]) {
    if (!new.target) return new Real(Real.now() + shift).toString();
    return Reflect.construct(Real, args.length ? args : [Real.now() + shift], new.target);
  }
  TestDate.prototype = Real.prototype; // so `instanceof Date` holds for every Date, made before or after
  Object.setPrototypeOf(TestDate, Real); // Date.parse, Date.UTC
  TestDate.now = () => Real.now() + shift;
  (globalThis as { Date: unknown }).Date = TestDate;
}

/** File times in this process read on the clock too: what stat says is shifted by `shift` (BigInt stats too: the phone
 *  line reads times from those), and a time handed to utimes is taken back to the machine's clock before it's written.
 *  (Other programs read and write the machine's clock between themselves.) `handle`: a FileHandle's prototype, for its
 *  stat and utimes. */
export function runFilesAt(shift: number, handle?: { stat: Function; utimes: Function }) {
  const TIMES = ["atime", "mtime", "ctime", "birthtime"] as const, ms = BigInt(Math.round(shift)), ns = ms * 1_000_000n;
  const later = <T>(st: T): T => { // (the Date getters are worked out from the …Ms fields, on Node 22 and 26)
    const s = st as Record<string, number | bigint> | undefined;
    if (s && typeof s.mtimeMs === "number") for (const k of TIMES) (s[k + "Ms"] as number) += shift;
    else if (s && typeof s.mtimeMs === "bigint") for (const k of TIMES) { (s[k + "Ms"] as bigint) += ms; (s[k + "Ns"] as bigint) += ns; }
    return st;
  };
  const machine = (t: unknown) => (t instanceof Date ? t.getTime() : Number(t) * 1000) - shift; // utimes takes seconds or a Date
  const f = fs as unknown as Record<string, Function>, p = fs.promises as unknown as Record<string, Function>;
  for (const name of ["statSync", "lstatSync", "fstatSync"]) { const real = f[name]; f[name] = (...a: unknown[]) => later(real(...a)); }
  for (const name of ["stat", "lstat", "fstat"]) {
    const real = f[name];
    f[name] = (...a: unknown[]) => { const done = a.pop() as Function; return real(...a, (e: unknown, st: unknown) => done(e, later(st))); };
  }
  for (const name of ["stat", "lstat"]) { const real = p[name]; p[name] = async (...a: unknown[]) => later(await real(...a)); }
  for (const name of ["utimesSync", "lutimesSync", "futimesSync"]) { const real = f[name]; f[name] = (at: unknown, a: unknown, m: unknown) => real(at, new Date(machine(a)), new Date(machine(m))); }
  for (const name of ["utimes", "lutimes", "futimes"]) { const real = f[name]; f[name] = (at: unknown, a: unknown, m: unknown, done: Function) => real(at, new Date(machine(a)), new Date(machine(m)), done); }
  for (const name of ["utimes", "lutimes"]) { const real = p[name]; p[name] = (at: unknown, a: unknown, m: unknown) => real(at, new Date(machine(a)), new Date(machine(m))); }
  if (handle) {
    const { stat, utimes } = handle;
    handle.stat = async function (this: unknown, ...a: unknown[]) { return later(await stat.apply(this, a)); };
    handle.utimes = function (this: unknown, a: unknown, m: unknown) { return utimes.call(this, new Date(machine(a)), new Date(machine(m))); };
  }
  syncBuiltinESMExports(); // (so `import { statSync } from "node:fs"` gets these too)
}

const SET = Symbol.for("bwos.test-clock");
/** The shift this process's clock runs at, once one was decided (undefined: this process has no test clock). */
export const clockInUse = (): number | undefined => (globalThis as Record<symbol, number | undefined>)[SET];

/** Decide this process's clock once (clock-on.ts does it on import): the shift its OS handed it, else the rule. Its
 *  Dates and its file times then read on it (`handle`: see runFilesAt). */
export function setClock(env: NodeJS.ProcessEnv = process.env, handle?: { stat: Function; utimes: Function }) {
  if (clockInUse() !== undefined) return clockInUse()!;
  let shift: number;
  if (env[CLOCK_ENV] !== undefined) shift = Number(env[CLOCK_ENV]);
  else {
    const start = env[CLOCK_START_ENV] ? (/^\d+$/.test(env[CLOCK_START_ENV]!) ? Number(env[CLOCK_START_ENV]) : Date.parse(env[CLOCK_START_ENV]!)) : Date.now();
    const pretend = start - Date.now();
    shift = pretend + clockShift(start, CLOCK_ZONES, env[CLOCK_GAP_ENV] !== undefined ? Number(env[CLOCK_GAP_ENV]) : CLOCK_GAP_MS);
  }
  if (!Number.isFinite(shift)) throw new Error(`The test clock's shift isn't a number: ${env[CLOCK_ENV] ?? env[CLOCK_START_ENV]}`);
  // whole seconds (rounded up, so a run set to 10 PM never reads 9:59:59; under a second closer to midnight at most): a
  // file time a test gives on the second is then on the second on disk too. With odd milliseconds in the shift it became
  // a fraction of a second there, which a double of seconds can't carry, and 04:05:06.000 read back as 04:05:05.999
  // (the phone line's agent card, Mira, 2026-12-05).
  shift = Math.ceil(shift / 1000) * 1000;
  if (shift) { runClockAt(shift); runFilesAt(shift, handle); }
  (globalThis as Record<symbol, number>)[SET] = shift;
  return shift;
}

/** The same clock for a Node process this one starts (the OS, or a helper that writes made-up data): put `args` before
 *  its script and `env` in its environment. Nothing when this process has no shifted clock. */
export function clockChild() {
  const shift = clockInUse();
  return shift ? { args: ["--import", join(import.meta.dirname, "clock-on.ts")], env: { [CLOCK_ENV]: String(shift) } } : { args: [] as string[], env: {} };
}

/** The same clock for a browser page (`page.init(clockScript())`, before it loads). */
export const clockScript = () => { const shift = clockInUse() ?? 0; return shift ? `(${runClockAt.toString()})(${shift});` : ""; };
