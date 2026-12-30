// The safe Acrobat driver (Mac only, for building Office), shared by scripts/pdf-check.mjs and scripts/pdf-af-oracle.mjs.
// The owner allowed Acrobat checks on 2026-10-12 ("Yes, allow Acrobat checks").
//
// What Acrobat does is read with Acrobat JavaScript through AppleScript's `do script` (its scripting dictionary), never
// from the screen: no screenshots. Dialogs are read through System Events (as office-check.mjs reads Office's).
//
// Safety, the same rules as office-check.mjs:
//  - Acrobat is only driven when it isn't running or has no documents open; otherwise the run reports it busy and
//    touches nothing. One run at a time (a lock in ~/Library/Caches).
//  - Copies are staged in ~/Projects/.office-check/Acrobat/<stem>-<pid>.pdf and opened with `open -g -a`, the way a
//    double-click opens a file.
//  - Only the run's own document is closed, without saving. Acrobat is quit only when this run started it and nothing
//    else is open; it's never killed.
//  - A prompt is answered only when it names this run's own copy, and only with No / Cancel / OK / Close. Any other
//    window (a sign-in, an update, "make Acrobat your default", a JavaScript permission or folder-access prompt, an
//    alert a script raised) stops the run: it's left on screen, and its exact text comes back in "stopped".
//  - No password is ever typed into Acrobat: a file that asks for one has its prompt cancelled and is reported as needing it.

import { execFile } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

// Importing this does nothing: it only defines. Its functions act only when one of its own commands (pdf-check.mjs,
// pdf-af-oracle.mjs, in this folder) is what node is running; called from anywhere else (a test, another module),
// they refuse before reaching osascript, open or the lock.
const COMMANDS = new Set(["pdf-check.mjs", "pdf-af-oracle.mjs"]);
export function commandOnly() {
  let main = process.argv[1] ? resolve(process.argv[1]) : "";
  try { if (main) main = realpathSync(main); } catch { /* as given */ }
  if (!COMMANDS.has(basename(main)) || dirname(main) !== resolve(import.meta.dirname)) throw new Error("acrobat-driver.mjs acts only for its commands (node scripts/pdf-check.mjs, node scripts/pdf-af-oracle.mjs): imported anywhere else it does nothing.");
}

export const APP_PATH = "/Applications/Adobe Acrobat DC/Adobe Acrobat.app", BUNDLE = "com.adobe.Acrobat.Pro";
export const STAGE = join(homedir(), "Projects", ".office-check", "Acrobat");
const LOCK = join(homedir(), "Library", "Caches", "bwos-office-check", "Acrobat.lock");
export const TIMEOUT_S = 90;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** A string made safe inside an AppleScript string literal. */
export const q = (s) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
export const osa = (script, ms = 30000) => { commandOnly(); return osaRun(script, ms); };
const osaRun = (script, ms) => new Promise((res) => execFile("osascript", ["-e", script], { timeout: ms, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => res({ ok: !err, out: String(stdout).trim(), err: err ? String(stderr || err.message).trim() : "", killed: !!err?.killed })));
const alive = (pid) => { try { process.kill(Number(pid), 0); return true; } catch { return false; } };
export const ACRO = `application id "${BUNDLE}"`;

export async function lock() {
  commandOnly();
  mkdirSync(join(LOCK, ".."), { recursive: true });
  for (const until = Date.now() + 10 * 60_000; Date.now() < until;) {
    try { mkdirSync(LOCK); writeFileSync(join(LOCK, "pid"), String(process.pid)); return; } catch {}
    try { const pid = Number(readFileSync(join(LOCK, "pid"), "utf8")); if (pid && !alive(pid)) { rmSync(LOCK, { recursive: true, force: true }); continue; } } catch {}
    await sleep(2000);
  }
  throw new Error("timed out waiting for another Acrobat check");
}
export const unlock = () => rmSync(LOCK, { recursive: true, force: true });

export const running = async () => (await osa(`tell application "System Events" to (exists (first process whose bundle identifier is "${BUNDLE}"))`, 15000)).out === "true";
/** The documents Acrobat has open, by name; null when it doesn't answer (most likely showing a dialog). */
export async function docs() {
  const r = await osa(`with timeout of 8 seconds\ntell ${ACRO} to get name of every document\nend timeout`, 15000);
  if (!r.ok) return null;
  return r.out.split(", ").map((n) => n.trim()).filter((n) => n && n !== "missing value");
}

// The dialogs Acrobat is showing, read through System Events (which answers even while Acrobat itself is busy), the
// way office-check.mjs reads Office's: a window whose subrole is AXDialog / AXSystemDialog and has no minimise button,
// or a sheet on any window. A document or Home window (it has a minimise button) isn't one.
// [{ i, sheet, title, text, buttons }] with .windows = the other windows' titles; null when they can't be read.
const RS = "\u001e", FS = "\u001f";
export let lastDialogError = "";
export async function dialogs() {
  const r = await osa(`tell application "System Events"
set ps to (every process whose bundle identifier is "${BUNDLE}")
if (count of ps) is 0 then return ""
tell item 1 of ps
set out to ""
repeat with i from 1 to (count of windows)
try
set w to window i
on error
exit repeat
end try
set t to ""
try
set t to name of w
end try
if t is missing value then set t to ""
set sr to ""
try
set sr to subrole of w
end try
set hasMin to false
try
set hasMin to exists (first button of w whose subrole is "AXMinimizeButton")
end try
set targets to {}
if (sr is "AXDialog" or sr is "AXSystemDialog") and not hasMin then
set end of targets to {w, "0"}
else
set out to out & "W${FS}${FS}" & t & "${RS}"
end if
try
repeat with s in (every sheet of w)
set end of targets to {s, "1"}
end repeat
end try
repeat with tg in targets
set e to item 1 of tg
set tx to ""
try
repeat with k from 1 to (count of static texts of e)
try
set v to value of static text k of e
if v is not missing value then set tx to tx & (v as text) & " "
end try
end repeat
end try
try
repeat with k from 1 to (count of text fields of e)
try
set v to description of text field k of e
if v is not missing value then set tx to tx & "[field: " & (v as text) & "] "
end try
end repeat
end try
set b to ""
try
repeat with k from 1 to (count of buttons of e)
try
set n to name of button k of e
if n is not missing value then set b to b & (n as text) & "${FS}"
end try
end repeat
end try
set out to out & i & "${FS}${FS}" & (item 2 of tg) & "${FS}${FS}" & t & "${FS}${FS}" & tx & "${FS}${FS}" & b & "${RS}"
end repeat
end repeat
return out
end tell
end tell`, 25000);
  if (!r.ok) { lastDialogError = r.err; return null; }
  const recs = r.out.split(RS).filter((x) => x.trim()).map((rec) => rec.split(FS + FS));
  const found = recs.filter(([i]) => i !== "W").map(([i, sheet, title = "", text = "", buttons = ""]) =>
    ({ i: Number(i), sheet: sheet === "1", title: title.trim(), text: text.replace(/\s+/g, " ").trim(), buttons: buttons.split(FS).filter(Boolean) }));
  found.windows = recs.filter(([i]) => i === "W").map(([, n = ""]) => n.trim());
  return found;
}
const press = (d, button) => osa(`tell application "System Events" to tell (first process whose bundle identifier is "${BUNDLE}") to click button "${q(button)}" of ${d.sheet ? "sheet 1 of " : ""}window ${d.i}`, 20000);
// Only a prompt that names this run's own copy is answered, and only with one of these (which only stop the copy
// opening, or close a notice about it). A sign-in, update, default-app, JavaScript or access prompt never is.
const DECLINE = ["Cancel", "No", "OK", "Close"];
const NEVER = /sign.?in|log.?in|update|default|javascript|permission|access|allow|trust|account|subscription|license|privacy|cookie/i;
const mine = (d, name) => (d.text.includes(name) || d.title.includes(name)) && !NEVER.test(d.text.replaceAll(name, ""));
export const shown = (d) => ({ title: d.title, text: d.text, buttons: d.buttons });

/** Answers the prompts naming this run's copy; returns null when every one was, else what stopped the run. */
export async function answer(name, into) {
  for (let round = 0; round < 6; round++) {
    // a window opening or closing mid-read makes one read fail: try again before giving up
    let ds = await dialogs();
    for (let t = 0; ds === null && t < 4; t++) { await sleep(1500); ds = await dialogs(); }
    if (ds === null) return { error: `Acrobat's windows couldn't be read: ${lastDialogError}` };
    if (!ds.length) return null;
    const other = ds.find((d) => !mine(d, name));
    if (other) return { stopped: shown(other) };
    const d = ds[0], b = DECLINE.find((x) => d.buttons.includes(x));
    if (!b) return { stopped: shown(d) };
    await press(d, b);
    into.push({ text: d.text, answered: b });
    await sleep(1200);
  }
  return { stopped: { text: "prompts about the copy kept coming back" } };
}

/** Stage a copy of `file` and open it in Acrobat (in the background), answering only the prompts that name the copy.
 *  { result: { file, opened, prompts?, needsPassword?, error?, stopped? }, stop, staged, name }: `stop` = the run must
 *  stop (a prompt it may not answer, or Acrobat not answering). */
export async function openCopy(file) {
  commandOnly();
  const result = { file: resolve(file), ok: false }, prompts = [];
  const stem = `${basename(file, ".pdf").replace(/[^\w.\- ]+/g, "_")}-${process.pid}`, name = `${stem}.pdf`, staged = join(STAGE, name);
  copyFileSync(file, staged);
  await new Promise((res) => execFile("open", ["-g", "-a", APP_PATH, staged], () => res()));
  const until = Date.now() + TIMEOUT_S * 1000;
  let opened = false, missing = 0;
  while (Date.now() < until) {
    await sleep(1500);
    const halt = await answer(name, prompts);
    if (halt) { Object.assign(result, halt, prompts.length ? { prompts } : {}); return { result, stop: true, staged, name }; }
    const open = await docs();
    if (open?.includes(name)) { opened = true; break; }
    // a prompt about the copy was answered (a password, a file that can't be opened) and it didn't open
    if (prompts.length && open !== null && ++missing >= 3) break;
  }
  if (prompts.length) result.prompts = prompts;
  if (prompts.some((p) => /password/i.test(p.text))) result.needsPassword = true;
  // Acrobat declining a file without a word (it does for one with no cross-reference table at all) isn't a reason to stop
  // the run; Acrobat not answering is.
  if (!opened) {
    if (!prompts.length) result.error = `didn't open within ${TIMEOUT_S} s`; else result.opened = false;
    return { result, stop: !prompts.length && (await docs()) === null, staged, name };
  }
  result.opened = true;
  await sleep(800);
  const halt = await answer(name, prompts); // a notice about it once it's open
  if (halt) { Object.assign(result, halt); return { result, stop: true, staged, name }; }
  return { result, stop: false, staged, name };
}

/** Run Acrobat JavaScript (an expression whose value is a string) with `do script`. { ok, out, err }. */
export const doScript = (js, seconds = 60) => osa(`with timeout of ${seconds} seconds\ntell ${ACRO} to do script "${q(js)}"\nend timeout`, (seconds + 15) * 1000);
/** Whether Acrobat marked the document changed. */
export async function modified(name) { const m = await osa(`with timeout of 8 seconds\ntell ${ACRO} to get modified of document "${q(name)}"\nend timeout`, 15000); return m.ok ? m.out === "true" : null; }
/** Close the run's own copy, without saving. { ok, err }. */
export const closeCopy = (name) => osa(`with timeout of 20 seconds\ntell ${ACRO} to close document "${q(name)}" saving no\nend timeout`, 30000);

/** Start a run: the lock, stale copies of dead runs cleared, and Acrobat checked to be free. Returns { startedHere }
 *  or { busy } (the run must touch nothing, and the lock is let go). */
export async function begin() {
  await lock();
  mkdirSync(STAGE, { recursive: true });
  for (const f of readdirSync(STAGE)) { const m = /-(\d+)\.pdf$/.exec(f); if (m && !alive(m[1])) rmSync(join(STAGE, f), { force: true }); }
  if (await running()) {
    const ds = await dialogs();
    if (ds?.length) { unlock(); return { busy: { note: "Acrobat is showing a dialog; not touching it.", stopped: ds.map(shown) } }; }
    const open = await docs();
    if (open === null) { unlock(); return { busy: { note: "Acrobat isn't answering; not touching it." } }; }
    if (open.length) { unlock(); return { busy: { note: `Acrobat has ${open.length} document(s) open; not touching it.` } }; }
    return { startedHere: false };
  }
  return { startedHere: true };
}
/** Before each file: nothing else may have been opened since (someone else's document). null when free, else why not. */
export async function stillFree() {
  if (!(await running())) return null;
  const open = await docs();
  return open === null ? "Acrobat stopped answering" : open.length ? `Acrobat now has ${open.length} other document(s) open; stopped.` : null;
}
/** End a run: Acrobat left as it was found (quit only when this run started it and nothing at all is open or
 *  showing), and the lock let go. */
export async function finish(startedHere, quit = true) {
  try {
    if (startedHere && quit) {
      const open = await docs(), ds = await dialogs();
      if (open !== null && !open.length && ds !== null && !ds.length) await osa(`tell ${ACRO} to quit`, 30000);
    }
  } finally { unlock(); }
}
