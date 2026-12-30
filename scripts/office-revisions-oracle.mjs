#!/usr/bin/env node
// The accept / reject oracle (Mac only, for building Office): has the real Microsoft Word accept and reject the tracked
// changes in each file of the Documents test matrix (test/office-doc-oracle.ts), and records what Word made of them,
// story by story, as the expected answers test/office-doc-oracle.test.ts compares the OS against.
//
//   node scripts/office-revisions-oracle.mjs [--only <case>,<case>…] [--out <dir>] [--write] [--answers <file>]
//
// For each case: Word opens the file, runs Accept all (`accept all revisions`), saves a copy; opens the file again, runs
// Reject all (`reject all revisions`), saves a second copy; and for a case with two reviewers, accepts one reviewer's
// changes and rejects the other's, change by change in every story. Word's copies go to --out (default
// ~/Projects/.office-fixtures/doc/out/oracle; they carry this Mac's user name, so they stay out of git). With --write,
// their digests (no names: words, formatting, numbering, what's left) go to
// test/fixtures/office/doc/revisions/word.json, with a hash of each case's file so the test can tell a stale answer
// (--answers <file> writes them to that file instead: the live test's own copy).
//
// Safety, as scripts/office-check.mjs: the same lock (one Word run at a time, with the checker too), the same stage
// folder Word already has access to (~/Projects/.office-check/Word), Word is only driven when it has no documents open,
// it is never force-quit, and a run that finds Word stuck on a dialog stops and says so. Exit 0 = done, 1 = failed or
// blocked, 3 = Word busy.

import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, copyFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
// a command, never a module: importing it must not open Word (it acts at load)
if (!process.argv[1] || ((p) => { try { return realpathSync(p); } catch { return resolve(p); } })(process.argv[1]) !== fileURLToPath(import.meta.url)) throw new Error("office-revisions-oracle.mjs is a command: run it with node, don't import it.");

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..");
const { cases, digest, fileHash, zipOf } = await import(join(repo, "test", "office-doc-oracle.ts"));

const args = process.argv.slice(2);
const arg = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const only = arg("--only")?.split(",").map((s) => s.trim()).filter(Boolean);
const outDir = resolve(arg("--out") ?? join(homedir(), "Projects", ".office-fixtures", "doc", "out", "oracle"));
const write = args.includes("--write");
const answersTo = arg("--answers"); // fresh answers for the live test, written there instead of the committed file
const expectedPath = join(repo, "test", "fixtures", "office", "doc", "revisions", "word.json");

const APP = "Microsoft Word";
const TIMEOUT_S = 120;
const STAGE = join(homedir(), "Projects", ".office-check", "Word"); // the checker's own folder: Word already may save here
const LOCK_ROOT = join(homedir(), "Library", "Caches", "bwos-office-check");
const lockDir = join(LOCK_ROOT, `${APP.replace(/ /g, "_")}.lock`); // the checker's lock: never both at once

const osa = (script, ms = (TIMEOUT_S + 30) * 1000) => new Promise((res) => {
  execFile("osascript", ["-e", script], { timeout: ms }, (err, stdout, stderr) =>
    res({ ok: !err, out: String(stdout).trim(), err: err ? String(stderr || err.message).trim() : "", killed: !!err?.killed }));
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (s) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
const docNames = (out) => (out ?? "").split(", ").map((n) => n.trim()).filter((n) => n && n !== "missing value");

async function lock() {
  mkdirSync(LOCK_ROOT, { recursive: true });
  const until = Date.now() + 15 * 60_000;
  while (Date.now() < until) {
    try { mkdirSync(lockDir); writeFileSync(join(lockDir, "pid"), String(process.pid)); return; } catch {}
    try {
      const pid = Number(readFileSync(join(lockDir, "pid"), "utf8"));
      const age = Date.now() - statSync(lockDir).mtimeMs;
      let alive = true; try { process.kill(pid, 0); } catch { alive = false; }
      if (!alive || age > 10 * 60_000) { rmSync(lockDir, { recursive: true, force: true }); continue; }
    } catch {}
    await sleep(2000);
  }
  throw new Error("timed out waiting for another Word check");
}
// the lock is renewed as the run goes (the checker counts a lock older than 10 minutes as left behind)
const touchLock = () => { try { writeFileSync(join(lockDir, "pid"), String(process.pid)); } catch {} };
const unlock = () => rmSync(lockDir, { recursive: true, force: true });

const namesOpen = async () => {
  const r = await osa(`with timeout of 8 seconds\ntell application "${APP}" to get name of documents\nend timeout`, 15000);
  return r.ok ? docNames(r.out) : null; // null: Word isn't answering (a dialog)
};
async function openAndWait(path, name) {
  await new Promise((res) => execFile("open", ["-g", "-a", APP, path], () => res()));
  const until = Date.now() + TIMEOUT_S * 1000;
  while (Date.now() < until) {
    await sleep(1500);
    const open = await namesOpen();
    if (open?.includes(name)) return true;
  }
  return false;
}

// What Word does to one open document, then saves it as a copy and closes it.
function script(name, op, savePath, savedName) {
  const act = op.length === 1 && op[0].author === undefined
    ? `${op[0].accept ? "accept" : "reject"} all revisions d`
    // one reviewer's changes, the way Word's own "Accept all changes by…" does it: only that reviewer shown, then
    // accept (or reject) all shown changes
    : `set done to {}
  set v to view of (window 1 of d)
  set show revisions and comments of v to true
  ${op.map((o) => `set visible of every reviewer of v to false
  set visible of reviewer "${q(o.author)}" of v to true
  ${o.accept ? "accept" : "reject"} all shown revisions d
  set end of done to "${o.accept ? "accepted" : "rejected"} ${q(o.author)}'s; " & (count of revisions of d) & " left in the text"`).join("\n  ")}
  set visible of every reviewer of v to true`;
  return `with timeout of ${TIMEOUT_S} seconds
tell application "${APP}"
  set d to document "${q(name)}"
  ${act}
  save as d file name "${q(savePath)}" file format format document
  close document "${q(savedName)}" saving no
  ${act.startsWith("set done") ? `set AppleScript's text item delimiters to "; "
  return done as text` : ""}
end tell
end timeout`;
}

const result = { ok: false, cases: {} };
let stuck = false;
try {
  await lock();
  const running = (await osa(`application "${APP}" is running`, 15000)).out === "true";
  if (running) {
    const open = await namesOpen();
    if (open === null || open.length) {
      console.log(JSON.stringify({ busy: true, note: open === null ? "Word isn't answering (most likely a dialog); not touching it" : `Word has ${open.length} document(s) open; not touching it` }));
      unlock();
      process.exit(3);
    }
  }
  mkdirSync(STAGE, { recursive: true }); // emptied, never removed: Word's access grant belongs to this folder
  for (const f of readdirSync(STAGE)) rmSync(join(STAGE, f), { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const all = cases().filter((c) => !only || only.includes(c.name));
  for (const c of all) {
    const rec = { hash: fileHash(c.files), what: c.what };
    for (const [op, ops] of Object.entries(c.ops)) {
      touchLock();
      const stem = `${c.name}-${op.replace(/[^a-z]+/gi, "_")}-${process.pid}`;
      const inP = join(STAGE, `${stem}.docx`), outP = join(STAGE, `${stem}.word.docx`);
      writeFileSync(inP, zipOf(c.files));
      if (!(await openAndWait(inP, `${stem}.docx`))) { stuck = (await namesOpen()) === null; throw new Error(`${c.name}: Word didn't open the file within ${TIMEOUT_S} s${stuck ? " (it isn't answering: a dialog, most likely a repair prompt)" : ""}`); }
      const r = await osa(script(`${stem}.docx`, ops, outP, `${stem}.word.docx`));
      if (!r.ok) { stuck = r.killed || /-1712|timed out/i.test(r.err); throw new Error(`${c.name} ${op}: ${r.err}`); }
      if (!existsSync(outP)) throw new Error(`${c.name} ${op}: Word saved nothing`);
      const keep = join(outDir, `${c.name}.${op.replace(/[^a-z]+/gi, "-")}.docx`);
      copyFileSync(outP, keep);
      rec[op] = digest(new Uint8Array(readFileSync(outP)));
      process.stderr.write(`${c.name} ${op}: saved${r.out ? ` (${r.out})` : ""}\n`);
    }
    result.cases[c.name] = rec;
  }
  result.ok = true;
} catch (e) {
  result.error = String(e?.message ?? e);
} finally {
  // leave Word as it was found: quit it when nothing else is open; never kill it, and leave it alone when stuck
  if (stuck) result.note = "Word is stuck on a dialog and was left open; someone who can see the screen closes it (Cancel / No).";
  else {
    // this run's own copies (named <case>-<op>-<pid>…) are closed; anyone else's are left, and Word with them
    for (const n of (await namesOpen()) ?? []) if (n.includes(`-${process.pid}.`)) await osa(`with timeout of 20 seconds\ntell application "${APP}" to close document "${q(n)}" saving no\nend timeout`, 30000);
    const open = await namesOpen();
    if (open && !open.length) await osa(`tell application "${APP}" to quit saving no`, 30000);
    else if (open?.length) result.note = `Word has other documents open (${open.length}); it was left running.`;
  }
  try { for (const f of readdirSync(STAGE)) rmSync(join(STAGE, f), { recursive: true, force: true }); } catch {}
  unlock();
}
if (result.ok && answersTo) writeFileSync(answersTo, `${JSON.stringify({ cases: result.cases })}\n`);
if (result.ok && write) {
  const prev = existsSync(expectedPath) ? JSON.parse(readFileSync(expectedPath, "utf8")) : { cases: {} };
  const next = { about: "What Microsoft Word made of each file in test/office-doc-oracle.ts (Accept all, Reject all, one reviewer after another), story by story: scripts/office-revisions-oracle.mjs --write", cases: { ...prev.cases, ...result.cases } };
  mkdirSync(dirname(expectedPath), { recursive: true });
  writeFileSync(expectedPath, `${JSON.stringify(next, null, 1)}\n`);
  result.wrote = expectedPath;
}
console.log(JSON.stringify({ ok: result.ok, error: result.error, note: result.note, wrote: result.wrote, cases: Object.keys(result.cases), out: outDir }, null, 2));
process.exit(result.ok ? 0 : 1);
