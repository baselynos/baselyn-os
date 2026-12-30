#!/usr/bin/env node
// Office check (Mac only, for building Office): opens a .docx / .xlsx / .pptx in the real
// Microsoft Word / Excel / PowerPoint, and reports whether it opened cleanly, what the app sees
// in it (comments, revisions, charts, slides…), plus a PDF and a copy re-saved by the app.
//
//   node scripts/office-check.mjs <file> [--out <dir>] [--keep-open] [--stay]
//
// A run can take up to ~4 minutes when the app is stuck: give the shell that runs it at least 5 minutes, or it is cut
// off before it tidies up and its copy stays open (the next run closes such leftovers).
//
// A file that makes the app show a dialog (Word's "unreadable content", Excel's "We found a
// problem with some content", PowerPoint's "repair") is reported as blocked: that file is broken as
// far as Office is concerned. The dialog's words come back in "dialog". A prompt that names the
// check's own copy is answered by the check (read and pressed through System Events): Excel's repair
// prompt with Yes, and what Excel says it removed comes back in "repairLog"; every other one with
// No / Cancel / OK, which only stops the copy opening. Access prompts and anyone else's dialogs are
// never answered: the app is then reported busy. A one-button notice about the check's own copy
// (a circular reference, say) is pressed and listed in "alerts"; it doesn't make the file blocked.
//
// Safety: the app is only driven when it isn't running or has no documents open, so the owner's
// own documents are never touched, and it is never force-quit (a stuck app is left for a person).
// One run per app at a time (a lock in ~/Library/Caches).
// Prints one JSON object; exit 0 = opened cleanly, 1 = blocked / failed, 3 = app busy.

import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
// a command, never a module: importing it must not open Word, Excel or PowerPoint (it acts at load)
if (!process.argv[1] || ((p) => { try { return realpathSync(p); } catch { return resolve(p); } })(process.argv[1]) !== fileURLToPath(import.meta.url)) throw new Error("office-check.mjs is a command: run it with node, don't import it.");

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--") && args[args.indexOf(a) - 1] !== "--out");
const outArg = args.includes("--out") ? args[args.indexOf("--out") + 1] : null;
const keepOpen = args.includes("--keep-open");
// Leave the app running after the check, with only the check's own copy closed (keeping Word, Excel
// and PowerPoint open is better than opening and closing them for every file). BWOS_OFFICE_STAY=1 does the same.
const stay = args.includes("--stay") || process.env.BWOS_OFFICE_STAY === "1";
if (!file || !existsSync(file)) {
  console.error("usage: node scripts/office-check.mjs <file.docx|.xlsx|.pptx> [--out <dir>] [--stay]");
  process.exit(2);
}

const ext = extname(file).toLowerCase();
const APPS = { ".docx": "Microsoft Word", ".xlsx": "Microsoft Excel", ".pptx": "Microsoft PowerPoint" };
const app = APPS[ext];
if (!app) { console.error(`not an Office file: ${ext}`); process.exit(2); }

const TIMEOUT_S = 120;
const STAGE_ROOT = join(homedir(), "Projects", ".office-check"); // Office's sandbox can reach ~/Projects
const LOCK_ROOT = join(homedir(), "Library", "Caches", "bwos-office-check");
const lockDir = join(LOCK_ROOT, `${app.replace(/ /g, "_")}.lock`);

const osa = (script, ms = (TIMEOUT_S + 30) * 1000) => new Promise((res) => {
  execFile("osascript", ["-e", script], { timeout: ms }, (err, stdout, stderr) =>
    res({ ok: !err, out: String(stdout).trim(), err: err ? String(stderr || err.message).trim() : "", killed: !!err?.killed }));
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (s) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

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
  throw new Error(`timed out waiting for another check of ${app}`);
}
const unlock = () => rmSync(lockDir, { recursive: true, force: true });

const DOCS = { "Microsoft Word": "documents", "Microsoft Excel": "workbooks", "Microsoft PowerPoint": "presentations" };

function script(name, pdfP, reP) {
  if (app === "Microsoft Word") return `with timeout of ${TIMEOUT_S} seconds
tell application "Microsoft Word"
  set d to document "${q(name)}"
  set r to {}
  try
    set end of r to "paragraphs=" & (count of paragraphs of d)
  end try
  try
    set end of r to "tables=" & (count of tables of d)
  end try
  try
    set end of r to "sections=" & (count of sections of d)
  end try
  try
    set end of r to "comments=" & (count of Word comments of d)
  end try
  try
    set end of r to "revisions=" & (count of revisions of d)
  end try
  try
    set end of r to "footnotes=" & (count of footnotes of d)
  end try
  try
    set end of r to "endnotes=" & (count of endnotes of d)
  end try
  try
    set end of r to "inlineShapes=" & (count of inline shapes of d)
  end try
  try
    set end of r to "shapes=" & (count of shapes of d)
  end try
  try
    set end of r to "trackRevisions=" & (track revisions of d)
  end try
  save as d file name "${q(pdfP)}" file format format PDF
  save as d file name "${q(reP)}" file format format document
  set AppleScript's text item delimiters to ";"
  return r as text
end tell
end timeout`;
  if (app === "Microsoft Excel") return `with timeout of ${TIMEOUT_S} seconds
tell application "Microsoft Excel"
  set wb to workbook "${q(name)}"
  set r to {}
  set end of r to "sheets=" & (count of worksheets of wb)
  try
    set end of r to "names=" & (count of named items of wb)
  end try
  repeat with k from 1 to (count of worksheets of wb)
    set ws to worksheet k of wb
    set n to name of ws
    try
      set end of r to n & ".charts=" & (count of chart objects of ws)
    end try
    try
      set end of r to n & ".comments=" & (count of Excel comments of ws)
    end try
    try
      set end of r to n & ".pivots=" & (count of pivot tables of ws)
    end try
    try
      set end of r to n & ".shapes=" & (count of shapes of ws)
    end try
    try
      set end of r to n & ".conditions=" & (count of format conditions of (used range of ws))
    end try
    try
      set end of r to n & ".used=" & (get address of used range of ws)
    end try
  end repeat
  save workbook as wb filename "${q(pdfP)}" file format PDF file format
  -- the staged copy again, by its own unique name and folder; never whichever workbook is in front
  set wb to workbook "${q(name)}"
  if ((full name of wb) as text) does not start with "${q(STAGE_ROOT)}/" then error "not the staged copy"
  save workbook as wb filename "${q(reP)}" file format Excel XML file format
  set AppleScript's text item delimiters to ";"
  return r as text
end tell
end timeout`;
  return `with timeout of ${TIMEOUT_S} seconds
tell application "Microsoft PowerPoint"
  set p to presentation "${q(name)}"
  set r to {}
  set end of r to "slides=" & (count of slides of p)
  repeat with i from 1 to (count of slides of p)
    try
      set end of r to "slide" & i & ".shapes=" & (count of shapes of slide i of p)
    end try
  end repeat
  save p in POSIX file "${q(pdfP)}" as save as PDF
  save p in POSIX file "${q(reP)}" as save as Open XML presentation
  set AppleScript's text item delimiters to ";"
  return r as text
end tell
end timeout`;
}

/** The comments in a .pptx, counted in its own XML: authors, threads, replies, resolved threads, threads on a shape
 *  ([MS-PPTX] ppt/authors.xml, ppt/comments/modernComment_*.xml) and the older form (ppt/comments/comment*.xml). */
async function deckComments(path) {
  const run = (args) => new Promise((res) => execFile("unzip", args, { maxBuffer: 64 << 20 }, (err, out) => res(err ? "" : String(out))));
  const entries = (await run(["-Z1", path])).split("\n").filter(Boolean);
  const read = (n) => run(["-p", path, n]);
  const count = (x, re) => (x.match(re) ?? []).length;
  const out = { authors: 0, threads: 0, replies: 0, resolved: 0, onShapes: 0, olderForm: 0 };
  for (const n of entries) {
    if (/^ppt\/authors\.xml$/.test(n)) out.authors += count(await read(n), /<p188:author\b/g);
    else if (/^ppt\/comments\/modernComment[^/]*\.xml$/.test(n)) { const x = await read(n); out.threads += count(x, /<p188:cm\b/g); out.replies += count(x, /<p188:reply\b/g); out.resolved += count(x, /<p188:cm\b[^>]*\bstatus="resolved"/g); out.onShapes += count(x, /<ac:deMkLst\b/g); }
    else if (/^ppt\/comments\/comment\d+\.xml$/.test(n)) out.olderForm += count(await read(n), /<p:cm\b/g);
  }
  return out;
}

// "get name of documents" with nothing open answers "missing value" (Excel, and Word after a close), not "".
const docNames = (out) => (out ?? "").split(", ").map((n) => n.trim()).filter((n) => n && n !== "missing value");
const alive = (pid) => { try { process.kill(Number(pid), 0); return true; } catch { return false; } };
const STAGED = /-(\d+)(\.office)?\.(docx|xlsx|pptx)$/;

// A check that died (or ran with --keep-open) can leave its own copy open, which would block every later check.
// Such a copy is recognised by its name (<stem>-<pid>…) AND by sitting in a stage folder; its run must be over.
// Those are closed; anything else open is someone's work, and the check leaves the app alone.
async function docsOpen() {
  const running = await osa(`application "${app}" is running`, 15000);
  if (running.out !== "true") return { running: false, docs: 0 };
  const names = await osa(`with timeout of 8 seconds\ntell application "${app}" to get name of ${DOCS[app]}\nend timeout`, 15000);
  if (!names.ok) return { running: true, docs: -1 };
  const open = docNames(names.out);
  // A check's own copy is known by where it lives (the app reports its full path), even after the folder was emptied
  // and the app reopened it on a restart; the file name alone could be anyone's.
  const kind = { "Microsoft Word": "document", "Microsoft Excel": "workbook", "Microsoft PowerPoint": "presentation" }[app];
  const paths = await osa(`with timeout of 8 seconds\ntell application "${app}"\nset r to {}\nrepeat with i from 1 to (count of ${DOCS[app]})\nset end of r to (full name of ${kind} i)\nend repeat\nreturn r\nend tell\nend timeout`, 15000);
  const ours = new Set(paths.ok ? docNames(paths.out).filter((f) => f.startsWith(STAGE_ROOT + "/")).map((f) => basename(f)) : []);
  const stale = open.filter((n) => { const m = STAGED.exec(n); return m && ours.has(n) && !alive(m[1]) && Number(m[1]) !== process.pid; });
  for (const n of stale) await closeOurs(n);
  // The empty untitled document an app opens when it's started on its own (Excel's Book1, Word's Document1) holds
  // nothing: never saved anywhere and unchanged. It's left alone, and doesn't stop the check.
  const blank = await blankDocs();
  const busy = open.filter((n) => !stale.includes(n) && !blank.includes(n));
  return { running: true, docs: busy.length, closed: stale, blank };
}

// The dialogs the app is showing, read through System Events (which answers even while the app itself is stuck;
// a document window, which has a minimise button, isn't one even when it carries a banner):
// [{ i, text, buttons }], or null when they can't be read (no accessibility access); callers then fall back.
const RS = "\u001e", FS = "\u001f";
async function dialogs() {
  const r = await osa(`tell application "System Events"
if not (exists process "${app}") then return ""
tell process "${app}"
set out to ""
repeat with i from 1 to (count of windows)
set sr to ""
try
set sr to subrole of window i
end try
set hasMin to false
try
set hasMin to exists (first button of window i whose subrole is "AXMinimizeButton")
end try
if (sr is "AXDialog" or sr is "AXSystemDialog") and not hasMin then
set t to ""
repeat with k from 1 to (count of static texts of window i)
try
set v to value of static text k of window i
if v is not missing value then set t to t & (v as text) & " "
end try
end repeat
set b to ""
repeat with k from 1 to (count of buttons of window i)
try
set n to name of button k of window i
if n is not missing value then set b to b & (n as text) & "${FS}"
end try
end repeat
set out to out & i & "${FS}${FS}" & t & "${FS}${FS}" & b & "${RS}"
else
try
set out to out & "W${FS}${FS}" & (name of window i as text) & "${RS}"
end try
end if
end repeat
return out
end tell
end tell`, 20000);
  if (!r.ok) return null;
  const recs = r.out.split(RS).filter((x) => x.trim()).map((rec) => rec.split(FS + FS));
  const found = recs.filter(([i]) => i !== "W").map(([i, text = "", buttons = ""]) =>
    ({ i: Number(i), text: text.replace(/\s+/g, " ").trim(), buttons: buttons.split(FS).filter(Boolean) }));
  // the app's other windows (its documents), by title: an alert that names no file is a check's own only when
  // every one of them is a check copy
  found.windows = recs.filter(([i]) => i === "W").map(([, n = ""]) => n.trim()).filter(Boolean);
  return found;
}
const press = (i, button) => osa(`tell application "System Events" to tell process "${app}" to click button "${q(button)}" of window ${i}`, 20000);

// A dialog is this check's to answer only when it names a check copy: this run's own, or one whose run is over
// (the <stem>-<pid> name of a dead pid). Access prompts ("Grant File Access") are never answered.
const ACCESS = /grant|access|permission|allow/i;
const copiesIn = (text) => [...text.matchAll(/-(\d+)(?:\.office)?\.(?:docx|xlsx|pptx)\b/g)].map((m) => m[1]);
// An alert that names no file (Excel's circular references, a links warning…) is the check's when the only documents
// the app shows are check copies: this run's, or a dead run's.
const copyPid = (title) => /-(\d+)(?:\.office)?(?:\.(?:docx|xlsx|pptx))?(?: .*)?$/.exec(title)?.[1];
const onlyCopies = (wins, name) => wins.length > 0 && wins.every((w) => {
  const pid = copyPid(w);
  return !!pid && (name ? w.startsWith(basename(name, extname(name))) : Number(pid) !== process.pid && !alive(pid));
});
const ours = (d, name, wins = []) => !ACCESS.test(d.text) && (
  (name ? d.text.includes(name) : copiesIn(d.text).some((pid) => Number(pid) !== process.pid && !alive(pid)))
  || (!copiesIn(d.text).length && onlyCopies(wins, name)));
const DECLINE = ["No", "Cancel", "OK", "Close", "Don’t Update", "Don't Update"];

// A one-button notice about the check's own copy (Excel's circular references…) isn't a broken file: it's pressed so
// the check goes on, and reported in "alerts". Repair and can't-open prompts are left to answerOurs.
const BROKEN = /found a problem|unreadable content|repair|can.?t (open|read)|couldn.?t (open|read)|experienced an error|not valid/i;
async function dismissAlerts(name, into) {
  const ds = await dialogs();
  const d = ds?.find((x) => ours(x, name, ds.windows) && !BROKEN.test(x.text) && x.buttons.length === 1 && ["OK", "Close"].includes(x.buttons[0]));
  if (!d) return false;
  await press(d.i, d.buttons[0]);
  into.push(d.text);
  return true;
}

// Excel's repair log, the file it writes into its container when "Yes" repairs a workbook: what it removed or fixed.
const EXCEL_TMP = join(homedir(), "Library", "Containers", "com.microsoft.Excel", "Data", "tmp");
function excelRepairLog(stem, since) {
  if (!existsSync(EXCEL_TMP)) return null;
  const f = readdirSync(EXCEL_TMP).filter((n) => n.startsWith(`Repair Result to ${stem}`) && n.endsWith(".xml"))
    .map((n) => join(EXCEL_TMP, n)).filter((p) => statSync(p).mtimeMs >= since).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
  if (!f) return null;
  const xml = readFileSync(f, "utf8");
  return [...xml.matchAll(/<(removedParts?|removedFeatures?|removedRecords?|repairedParts?|repairedRecords?|summary)\b[^>]*?(?:summary="([^"]*)")?[^>]*>([^<]*)/g)]
    .map((m) => (m[3] || m[2] || "").trim()).filter(Boolean);
}

// Answers the repair / "can't open" prompts that name a check copy, so a broken file doesn't leave the app stuck for
// a person. Excel's "found a problem" is answered Yes once, for its repair log; everything else is declined
// (No / Cancel / OK), which only stops the copy opening. Returns what was answered, or null when dialogs can't be read.
async function answerOurs(name, stem, wantLog) {
  const answered = [];
  let log = null;
  for (let round = 0; round < 8; round++) {
    const ds = await dialogs();
    if (ds === null) return answered.length ? { answered, log } : null;
    const repaired = log === "pending" ? ds.find((d) => /was able to open the file by repairing/i.test(d.text)) : null;
    if (repaired) {
      log = excelRepairLog(stem, t0) ?? [];
      const b = ["Delete", ...DECLINE].find((x) => repaired.buttons.includes(x)) ?? repaired.buttons[0];
      if (b) { await press(repaired.i, b); answered.push({ dialog: repaired.text, button: b }); }
      await sleep(2500);
      continue;
    }
    const d = ds.find((x) => ours(x, name, ds.windows));
    if (!d) {
      if (log === "pending" && round < 6) { await sleep(3000); continue; } // Excel is still repairing
      break;
    }
    const yes = wantLog && app === "Microsoft Excel" && log === null && /found a problem with some content/i.test(d.text) && d.buttons.includes("Yes");
    const b = yes ? "Yes" : DECLINE.find((x) => d.buttons.includes(x));
    if (!b) break; // nothing safe to press: left for a person
    await press(d.i, b);
    answered.push({ dialog: d.text, button: b });
    if (yes) log = "pending";
    await sleep(2500);
  }
  if (log === "pending") log = excelRepairLog(stem, t0);
  return { answered, log };
}

async function blankDocs() {
  const kind = { "Microsoft Word": "document", "Microsoft Excel": "workbook", "Microsoft PowerPoint": "presentation" }[app];
  const r = await osa(`with timeout of 8 seconds\ntell application "${app}"\nset r to {}\nrepeat with i from 1 to (count of ${DOCS[app]})\ntry\nset d to ${kind} i\nif (saved of d) and ((full name of d) as text) does not contain "/" then set end of r to (name of d)\nend try\nend repeat\nreturn r\nend tell\nend timeout`, 15000);
  return r.ok ? docNames(r.out) : [];
}

// Per-run folders the first version of this script made (<time>-<pid>), once their run is over.
function tidyStages() {
  if (!existsSync(STAGE_ROOT)) return;
  for (const d of readdirSync(STAGE_ROOT)) { const m = /^\d+-(\d+)$/.exec(d); if (m && !alive(m[1]) && Number(m[1]) !== process.pid) rmSync(join(STAGE_ROOT, d), { recursive: true, force: true }); }
}

async function openAndWait(path, name) {
  const send = () => new Promise((res) => execFile("open", ["-g", "-a", app, path], () => res()));
  await send();
  const start = Date.now();
  const until = start + TIMEOUT_S * 1000;
  const resend = [15_000, 40_000]; // an app that's just starting can drop the open (Excel, busy offering recovered workbooks)
  let last = "";
  while (Date.now() < until) {
    await sleep(2000);
    if (resend.length && Date.now() - start >= resend[0]) { resend.shift(); await send(); }
    const r = await osa(`with timeout of 8 seconds\ntell application "${app}" to get name of ${DOCS[app]}\nend timeout`, 15000);
    if (r.ok && r.out.split(", ").includes(name)) return { ok: true };
    last = r.ok ? `open but not ${name} (${r.out || "nothing open"})` : r.err;
    if (await dismissAlerts(name, alerts)) continue;
    // a repair prompt naming this copy is the answer already: no need to wait out the timeout
    const d = (await dialogs())?.find((x) => x.text.includes(name));
    if (d) return { ok: false, killed: true, err: `dialog: ${d.text}` };
  }
  return { ok: false, killed: true, err: `timed out: ${last}` };
}

// Documents open in the app that aren't this check's own (the owner may open one while a check runs). Asked of the app
// when it answers; when a dialog has it stuck, read from the files it holds open (lsof), so nobody's work is killed.
const OFFICE_FILE = /\.(docx?|docm|dotx|xlsx?|xlsm|xltx|pptx?|pptm|potx|rtf|csv|odt|ods|odp)$/i;
async function othersOpen(stem) {
  const r = await osa(`with timeout of 8 seconds\ntell application "${app}" to get name of ${DOCS[app]}\nend timeout`, 15000);
  if (r.ok) return docNames(r.out).filter((n) => !n.startsWith(stem));
  const pid = await new Promise((res) => execFile("pgrep", ["-x", app], (_e, out) => res(String(out).trim().split("\n")[0] ?? "")));
  if (!pid) return [];
  const files = await new Promise((res) => execFile("lsof", ["-p", pid, "-Fn"], { maxBuffer: 8 << 20 }, (_e, out) => res(String(out))));
  return files.split("\n").filter((l) => l.startsWith("n/")).map((l) => l.slice(1))
    .filter((f) => !f.startsWith(STAGE_ROOT) && (OFFICE_FILE.test(f) || basename(f).startsWith("~$")));
}

async function closeOurs(stem) {
  const kind = { "Microsoft Word": "document", "Microsoft Excel": "workbook", "Microsoft PowerPoint": "presentation" }[app];
  const r = await osa(`with timeout of 20 seconds\ntell application "${app}"\nrepeat with n in (get name of ${DOCS[app]})\nif (n as text) starts with "${q(stem)}" then close ${kind} (n as text) saving no\nend repeat\nend tell\nend timeout`, 30000);
  return r.ok;
}

// Leave the app as it was found: quit it when only this check's documents are open; with anyone else's open, close
// only ours. An app stuck on a dialog is never killed: what it holds can't be listed (an unsaved document has no file),
// so it's left showing the dialog for a person to close, and later runs report it busy until then.
async function cleanUp(stem, stuck) {
  if (stuck) return `${app} is stuck on a dialog and was left open: it may hold someone's unsaved work, so it isn't killed. Someone who can see the screen closes the dialog (Cancel / No); until then checks of ${app} report busy.`;
  const others = await othersOpen(stem);
  if (stay) return (await closeOurs(stem)) ? null : `${app} was left running; the check's own copy may still be open.`;
  if (others.length) return (await closeOurs(stem)) ? null : `Other documents are open in ${app}, so it wasn't quit; the check's own copy may still be open.`;
  const r = await osa(`tell application "${app}" to quit saving no`, 30000);
  if (r.ok) await sleep(1500);
  return r.ok ? null : `${app} didn't quit (${r.err}); it was left running.`;
}

const t0 = Date.now();
const alerts = [];
const result = { file: resolve(file), app, ok: false };
try {
  await lock();
  // An earlier check's prompt still up (its run died or was cut off) is answered (declined) first; any other dialog
  // means the app is someone's to deal with, and this run reports it busy without touching anything.
  const leftover = await answerOurs(null, null, false);
  if (leftover?.answered.length) result.answeredLeftovers = leftover.answered;
  const showing = (await dialogs()) ?? [];
  if (showing.length) {
    result.busy = true;
    result.dialog = showing.map((d) => d.text).join(" | ");
    result.note = `${app} is showing a dialog that isn't a check's own (${result.dialog.slice(0, 200)}). Not touching it; ask someone who can see the screen.`;
    console.log(JSON.stringify(result, null, 2));
    unlock();
    process.exit(3);
  }
  const before = await docsOpen();
  if (before.closed?.length) result.closedLeftovers = before.closed;
  tidyStages();
  if (before.running && before.docs !== 0) {
    result.busy = true;
    result.note = before.docs < 0
      ? `${app} isn't answering: it's most likely showing a dialog (an earlier check's repair prompt, or something of the user's). Not touching it; ask someone who can see the screen to close the dialog.`
      : `${app} has ${before.docs} document(s) open (maybe the user's); not touching it`;
    console.log(JSON.stringify(result, null, 2));
    unlock();
    process.exit(3);
  }
  // One fixed folder per app (the lock makes it this run's alone): Office's sandbox asks once for access to a folder
  // it saves into ("Grant File Access"), and a grant for ~/Projects/.office-check then covers every later run.
  const stage = join(STAGE_ROOT, app.replace(/^Microsoft /, ""));
  mkdirSync(stage, { recursive: true }); // emptied, never removed: the app's access grant belongs to this folder
  for (const f of readdirSync(stage)) rmSync(join(stage, f), { recursive: true, force: true });
  const stem = `${basename(file, ext).replace(/[^\w.\- ]+/g, "_")}-${process.pid}`;
  const inP = join(stage, `${stem}${ext}`);
  const pdfP = join(stage, `${stem}.office.pdf`);
  const reP = join(stage, `${stem}.office${ext}`);
  copyFileSync(file, inP);

  // Opened the way a double-click opens it (Launch Services): opening from AppleScript makes the sandboxed
  // app ask for folder access in a dialog nobody sees.
  const name = basename(inP);
  const opened = await openAndWait(inP, name);
  let reading = opened.ok;
  const watching = (async () => { while (reading) { await sleep(3000); if (reading) await dismissAlerts(name, alerts); } })();
  const r = opened.ok ? await osa(script(name, pdfP, reP)) : opened;
  reading = false;
  await watching;
  if (alerts.length) result.alerts = alerts;
  if (r.ok) {
    result.ok = true;
    result.sees = Object.fromEntries(r.out.split(";").filter(Boolean).map((kv) => { const i = kv.lastIndexOf("="); return [kv.slice(0, i), kv.slice(i + 1)]; }));
  } else {
    const timedOut = r.killed || /-1712|timed out/i.test(r.err);
    result.blocked = timedOut;
    result.error = timedOut
      ? `${app} didn't finish within ${TIMEOUT_S} s: it's showing a dialog. Usually that's "unreadable content" / repair (the file is broken); it can also be "Grant File Access" when the file links to other files on disk. Someone who can see the app's window can tell which. (${r.err})`
      : r.err;
    if (timedOut) {
      const shown = await dialogs();
      const mine = shown?.filter((d) => d.text.includes(name)) ?? [];
      if (mine.length) {
        result.dialog = mine.map((d) => d.text).join(" | ");
        result.error = `${app} won't open it cleanly: "${result.dialog}"`;
      }
      // Answered here, so the app isn't left stuck: Excel's repair prompt with Yes (for its repair log), any other with No.
      const a = await answerOurs(name, stem, true);
      if (a?.answered.length) result.answered = a.answered;
      if (a?.log) result.repairLog = a.log;
    }
  }
  const outDir = outArg ? resolve(outArg) : dirname(resolve(file));
  mkdirSync(outDir, { recursive: true });
  for (const [k, p] of [["pdf", pdfP], ["resaved", reP]]) {
    if (existsSync(p)) { const dst = join(outDir, basename(p).replace(`-${process.pid}`, "")); copyFileSync(p, dst); result[k] = dst; }
  }
  // A deck's comments, as the file had them and as PowerPoint's own re-save keeps them (PowerPoint's scripting dictionary
  // has no PowerPoint 365 comments: its "comments of slide" is an old shape type and answers 0 for them).
  if (ext === ".pptx") { result.commentsIn = await deckComments(file); if (result.resaved) result.comments = await deckComments(result.resaved); }
  // Still stuck only when a dialog is left that the check couldn't answer (or dialogs can't be read at all).
  const stuck = !result.ok && !!result.blocked && ((await dialogs()) ?? [null]).length > 0;
  if (!keepOpen || !result.ok) { const note = await cleanUp(stem, stuck); if (note) result.note = note; }
  // A file still blocked stays where the app is looking, so whoever answers its repair prompt with Yes gets Excel's /
  // Word's repair log (what it removed or fixed) instead of "couldn't find the file". The next run empties the folder.
  if (stuck) result.staged = inP;
  else for (const f of readdirSync(stage)) rmSync(join(stage, f), { recursive: true, force: true });
} catch (e) {
  result.error = String(e?.message ?? e);
} finally {
  unlock();
}
result.seconds = Math.round((Date.now() - t0) / 100) / 10;
console.log(JSON.stringify(result, null, 2));
process.exit(result.ok ? 0 : 1);
