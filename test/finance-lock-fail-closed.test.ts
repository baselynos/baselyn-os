// The Finance lock fails closed (build 10 review, 2026-12-02): a lock file that is there but can't be read or doesn't
// hold a PIN hash is locked, never "no PIN set"; only a file that isn't there at all is unset. And the wait after five
// wrong tries is kept on disk, so a restart doesn't hand out five more guesses, and a caller who has to wait is turned
// away before anything is read or hashed. The module is loaded fresh (a query on its URL) to stand in for a restart.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { sandbox, useSandbox } from "./helpers.ts";

const box = await sandbox();
useSandbox(box);
after(() => rmSync(box.dir, { recursive: true, force: true }));
const DATA = join(box.dir, "data"), FILE = join(DATA, "finance-lock.json"), TRIES = join(DATA, "finance-lock-tries.json");
const MARK = join(DATA, "finance-lock-tries.mark");
mkdirSync(DATA, { recursive: true });
let n = 0;
type Lock = typeof import("../server/finance-lock.ts");
const boot = () => import(`../server/finance-lock.ts?boot=${++n}`) as Promise<Lock>;
const UNREADABLE = "Finance's lock can't be read on your OS. Check it on the OS.";
const said = (status: number, message: string | RegExp) => (error: unknown) =>
  (error as { status?: number }).status === status && (typeof message === "string" ? (error as Error).message === message : message.test((error as Error).message));

beforeEach(() => {
  for (const file of [FILE, TRIES]) { try { chmodSync(file, 0o600); } catch { /* not there */ } rmSync(file, { force: true }); }
});

test("only a lock file that isn't there is unset; one that can't be read or isn't a PIN hash stays locked", async (t) => {
  t.mock.method(console, "warn", () => {});
  const lock = await boot();
  assert.equal(lock.isSet(), false, "no file: no PIN");
  lock.check("1234");
  const shapes = ["{not json", "null", "[]", "{}", JSON.stringify({ salt: 1, hash: "ab" }), JSON.stringify({ salt: "00", hash: "zz" }), ""];
  for (const text of shapes) {
    writeFileSync(FILE, text, { mode: 0o600 });
    assert.equal(lock.isSet(), true, `locked with ${JSON.stringify(text)}`);
    assert.throws(() => lock.check("1234"), said(503, UNREADABLE), text);
    assert.throws(() => lock.unlock("1234"), said(503, UNREADABLE), text);
    assert.throws(() => lock.setTime(30), said(503, UNREADABLE), text);
  }
  if (process.getuid?.() !== 0) {
    rmSync(FILE);
    lock.set("4821");
    chmodSync(FILE, 0o000);
    assert.equal(lock.isSet(), true, "a PIN file this OS can't open is still a PIN");
    assert.throws(() => lock.check("4821"), said(503, UNREADABLE));
  }
  assert.equal(JSON.parse(readFileSync(TRIES, "utf8")).tries, 0, "a lock that can't be read costs no tries");
});

test("five wrong tries wait through a restart, kept in a private file; the count of wrong tries is kept too", async () => {
  let lock = await boot();
  lock.set("4821");
  for (const left of [4, 3]) assert.throws(() => lock.check("0000"), said(401, `That's not it. ${left} tries left.`));
  lock = await boot();
  assert.throws(() => lock.check("0000"), said(401, "That's not it. 2 tries left."), "the count survives a restart");
  assert.throws(() => lock.check("0000"), said(401, "That's not it. 1 try left."));
  assert.throws(() => lock.check("0000"), said(429, /Wait 15 minutes/));
  assert.equal(statSync(TRIES).mode & 0o777, 0o600);
  lock = await boot();
  assert.throws(() => lock.check("4821"), said(429, /Wait 15 minutes/), "even the right PIN waits after a restart");
  assert.throws(() => lock.unlock("4821"), said(429, /Wait 15 minutes/));
});

test("a caller who has to wait is turned away before the PIN file is read or hashed", async (t) => {
  t.mock.method(console, "warn", () => {});
  let lock = await boot();
  lock.set("4821");
  for (let i = 0; i < 5; i++) assert.throws(() => lock.check("0000"));
  // With the file now unreadable, an answer of "can't be read" would mean it was opened (and the PIN hashed) first.
  writeFileSync(FILE, "{not json", { mode: 0o600 });
  assert.throws(() => lock.check("4821"), said(429, /Wait 15 minutes/));
  assert.throws(() => lock.unlock("4821"), said(429, /Wait 15 minutes/));
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 16 * 60_000 });
  lock = await boot();
  assert.throws(() => lock.check("4821"), said(503, UNREADABLE), "after the wait the lock is read again, and still locked");
});

test("an unreadable record of wrong tries is a wait, not a fresh five", async (t) => {
  t.mock.method(console, "warn", () => {});
  let lock = await boot();
  lock.set("4821");
  writeFileSync(TRIES, "{not json", { mode: 0o600 });
  lock = await boot();
  assert.throws(() => lock.check("4821"), said(429, /Wait 15 minutes/));
});

// The record of wrong tries can't be taken away to get five more guesses (build 10 review, 2026-12-02, Astra): with a PIN
// set, a record that's missing, damaged or out of range is the wait, and a wrong try that can't be counted is answered as
// locked. The one exception is the first start after this change, when an OS with a PIN had never had a record.
test("setting a PIN writes the record of tries, private", async () => {
  const lock = await boot();
  lock.set("4821");
  assert.deepEqual(JSON.parse(readFileSync(TRIES, "utf8")), { tries: 0, waitUntil: 0 });
  assert.equal(statSync(TRIES).mode & 0o777, 0o600);
});

test("the upgrade: a PIN with no record yet starts at zero once; after that a missing record is the wait", async () => {
  let lock = await boot();
  lock.set("4821");
  rmSync(TRIES);
  rmSync(MARK, { force: true });
  lock = await boot(); // the first start after the upgrade (the owner's OS has a PIN and never had a record)
  assert.throws(() => lock.check("0000"), said(401, "That's not it. 4 tries left."), "a fresh five, this once");
  for (const file of [TRIES, MARK]) assert.equal(statSync(file).mode & 0o777, 0o600, file);
  rmSync(TRIES);
  lock = await boot();
  assert.throws(() => lock.check("4821"), said(429, /Wait 15 minutes/), "taken away later: the wait, even for the right PIN");
  const waited = JSON.parse(readFileSync(TRIES, "utf8"));
  assert.ok(waited.waitUntil > Date.now(), "and the wait is written down");
  rmSync(FILE);
  rmSync(TRIES);
  lock = await boot();
  lock.check("anything"); // no PIN: nothing to guard, so a missing record is nothing
});

test("a record of tries out of range, or with a deadline that makes no sense, is the wait (15 minutes, no more)", async (t) => {
  t.mock.method(console, "warn", () => {});
  const far = Date.now() + 10 * 24 * 60 * 60_000;
  for (const kept of [{ tries: -1, waitUntil: 0 }, { tries: 2.5, waitUntil: 0 }, { tries: 99, waitUntil: 0 }, { tries: "1", waitUntil: 0 },
    { tries: 0, waitUntil: -5 }, { tries: 0, waitUntil: "soon" }, { tries: 0, waitUntil: far }, { tries: 0 }, []]) {
    let lock = await boot();
    rmSync(FILE, { force: true });
    lock.set("4821");
    writeFileSync(TRIES, JSON.stringify(kept), { mode: 0o600 });
    lock = await boot();
    assert.throws(() => lock.check("4821"), said(429, /Wait 15 minutes/), JSON.stringify(kept));
    const mocked = t.mock.timers;
    mocked.enable({ apis: ["Date"], now: Date.now() + 16 * 60_000 });
    lock.check("4821"); // a fresh 15 minutes, never days
    mocked.reset();
  }
});

test("a wrong try that can't be written down is answered as locked", async (t) => {
  if (process.getuid?.() === 0) return t.skip("root writes anywhere");
  t.mock.method(console, "warn", () => {});
  const lock = await boot();
  lock.set("4821");
  chmodSync(DATA, 0o555);
  try {
    assert.throws(() => lock.check("0000"), said(429, /Wait 15 minutes/), "not one of five that the next restart forgets");
    assert.throws(() => lock.check("4821"), said(429, /Wait 15 minutes/));
  } finally { chmodSync(DATA, 0o755); }
});
