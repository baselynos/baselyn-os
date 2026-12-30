// The OS's env file (~/.config/<name>/env): one key set to a new value, every other line left byte for byte
// (server/secret-asks.ts loads an os: place this way). No imports from the rest of the server, so tests can call it.
//
// Who reads that file, so a line written here must mean the same to all of them:
//   - systemd's EnvironmentFile= (deploy/vm/bruce-works-os.service, deploy/template/bwos.service): its own parser,
//     parse_env_file_internal(), modelled in systemdEntries() in both readings of a comment that ends in a backslash
//     (systemd 254 stopped joining the next line to it; Debian 12 still has 252)
//   - a POSIX shell, `set -a && . env` (the by-hand start in docs/INSTALL.md and install.sh)
//   - the Python line rewriters (deploy/vm/sign-in.sh, family-copy-key.sh, scripts/bwos-agent-key-vm.py, and
//     scripts/bw-invoice, which reads one line): str.splitlines(), which also splits on \v \f \x1c-\x1e \x85 \u2028 \u2029
//   - scripts/bwos-lib.mjs, which reads only the BWOS_AGENT_KEYS line
// The form written: NAME='value' when the value has no ', else NAME="value" with \ " ` $ escaped. systemd and the shell
// read both alike. A value one of them would change or drop (a line break, a control character) is refused.
//
// One writer at a time (fix pass 2, E1): a kernel-held lock, flock(2) on .<name>.lock beside the file (the folder
// resolved first, so every writer names the same file), the same lock in all four writers: this file, deploy/vm/sign-in.sh,
// deploy/vm/family-copy-key.sh and scripts/bwos-agent-key-vm.py. The kernel lets go of it when its holder ends, however
// it ends; nobody takes it over by its age or a process id. Node has no flock of its own, so a few lines of Python
// (/usr/bin/python3, fcntl.flock) hold it for the OS: the lock is taken, the helper says so, and it holds it until the
// OS closes the pipe to it or the OS dies (the pipe closes then too). The password-manager hook runs holding this same
// lock (server/secret-asks.ts runHook), so a hook that outlives the OS keeps the next save waiting until it ends.
import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { childEnv } from "./child-env.ts";

/** A refusal in plain words; nothing was written. */
export class EnvFileRefused extends Error {}
const refuse = (words: string): never => { throw new EnvFileRefused(words); };
const UNSAFE = "Couldn't safely change the OS's settings file. Nothing was saved.";

/** Why a value can't be an env line: "line" (a line break), "char" (a character some reader drops or splits on, a
 *  byte-order mark, a Unicode noncharacter, or a lone surrogate that has no UTF-8), or null. systemd 255 refuses a whole
 *  value holding a noncharacter (utf8.c unichar_is_valid: U+FDD0 to U+FDEF and U+xFFFE, U+xFFFF in every plane) and logs
 *  the text around it; a byte-order mark is refused too, since a reader that strips one changes the value. */
export function envLineProblem(value: string): "line" | "char" | null {
  if (/[\r\n]/.test(value)) return "line";
  if (/[\0-\x08\x0b-\x1f\x7f\x85\u2028\u2029\ufeff\ufdd0-\ufdef]/.test(value) || !value.isWellFormed()) return "char";
  for (const ch of value) if ((ch.codePointAt(0)! & 0xfffe) === 0xfffe) return "char";
  return null;
}

export const envLine = (name: string, value: string) =>
  value.includes("'") ? `${name}="${value.replace(/[\\"`$]/g, "\\$&")}"\n` : `${name}='${value}'\n`;

export type EnvEntry = { key: string; value: string; start: number; end: number };

/**
 * The assignments systemd reads from the file, in order, each with the span of text it came from (from the start of its
 * line to just past the line break that ends it). A port of parse_env_file_internal() (systemd 255,
 * src/basic/env-file.c); `oldComments` is the reading before v254, where a comment ending in \ swallows the next line.
 */
export function systemdEntries(text: string, oldComments: boolean): EnvEntry[] {
  const NL = "\n\r", WS = " \t\n\r", NEED_ESCAPE = "\"\\`$";
  const out: EnvEntry[] = [];
  let state = "PRE_KEY", key = "", value: string | null = null, start = 0;
  let keyWs = -1, valueWs = -1; // where trailing white space starts, or -1
  const lineStart = (i: number) => Math.max(text.lastIndexOf("\n", i - 1), text.lastIndexOf("\r", i - 1)) + 1;
  const push = (end: number) => {
    let v = value ?? "";
    if (state === "VALUE" && valueWs >= 0) v = v.slice(0, valueWs);
    out.push({ key: keyWs >= 0 ? key.slice(0, keyWs) : key, value: v, start, end });
    key = ""; value = null;
  };
  const addValue = (c: string) => { value = (value ?? "") + c; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const nlEnd = () => i + (c === "\r" && text[i + 1] === "\n" ? 2 : 1);
    switch (state) {
      case "PRE_KEY":
        if ("#;".includes(c)) state = "COMMENT";
        else if (!WS.includes(c)) { state = "KEY"; keyWs = -1; key = c; start = lineStart(i); }
        break;
      case "KEY":
        if (NL.includes(c)) { state = "PRE_KEY"; key = ""; }
        else if (c === "=") { state = "PRE_VALUE"; valueWs = -1; }
        else { if (!WS.includes(c)) keyWs = -1; else if (keyWs < 0) keyWs = key.length; key += c; }
        break;
      case "PRE_VALUE":
        if (NL.includes(c)) { push(nlEnd()); state = "PRE_KEY"; }
        else if (c === "'") state = "SINGLE";
        else if (c === '"') state = "DOUBLE";
        else if (c === "\\") state = "VALUE_ESCAPE";
        else if (!WS.includes(c)) { state = "VALUE"; addValue(c); }
        break;
      case "VALUE":
        if (NL.includes(c)) { push(nlEnd()); state = "PRE_KEY"; }
        else if (c === "\\") { state = "VALUE_ESCAPE"; valueWs = -1; }
        else { if (!WS.includes(c)) valueWs = -1; else if (valueWs < 0) valueWs = (value ?? "").length; addValue(c); }
        break;
      case "VALUE_ESCAPE":
        state = "VALUE";
        if (!NL.includes(c)) addValue(c);
        break;
      case "SINGLE":
        if (c === "'") state = "PRE_VALUE"; else addValue(c);
        break;
      case "DOUBLE":
        if (c === '"') state = "PRE_VALUE"; else if (c === "\\") state = "DOUBLE_ESCAPE"; else addValue(c);
        break;
      case "DOUBLE_ESCAPE":
        state = "DOUBLE";
        if (NEED_ESCAPE.includes(c)) addValue(c); else if (c !== "\n") addValue("\\" + c);
        break;
      case "COMMENT":
        if (c === "\\") state = "COMMENT_ESCAPE"; else if (NL.includes(c)) state = "PRE_KEY";
        break;
      case "COMMENT_ESCAPE":
        state = !oldComments && NL.includes(c) ? "PRE_KEY" : "COMMENT";
        break;
    }
  }
  if (["PRE_VALUE", "VALUE", "VALUE_ESCAPE", "SINGLE", "DOUBLE", "DOUBLE_ESCAPE"].includes(state)) push(text.length);
  return out;
}

/** The line starts where a shell sourcing the file is between commands: not inside quotes, after a backslash, in a
 *  comment, or in a command substitution. It stops looking at the first here-document or command substitution. */
function shellLineStarts(text: string): Set<number> {
  const starts = new Set([0]);
  let quote = "", comment = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (comment) { if (c === "\n") comment = false; }
    else if (quote === "'") { if (c === "'") quote = ""; continue; }
    else if (c === "\\") { i++; continue; }
    else if (c === "`" || (c === "$" && text[i + 1] === "(") || (!quote && c === "<" && text[i + 1] === "<")) return starts;
    else if (quote) { if (c === quote) quote = ""; continue; }
    else if (c === "'" || c === '"') { quote = c; continue; }
    else if (c === "#" && (i === 0 || /[\s;&|()<>]/.test(text[i - 1]))) { comment = true; continue; }
    if (c === "\n" && !comment) starts.add(i + 1);
  }
  return starts;
}

const lastWord = (key: string) => key.split(/[ \t]+/).at(-1);
const MORE_ON_LINE = "The OS's settings file has something else on the same line as this key, so it wasn't changed. Nothing was saved.";
/** Whether this line, read the way a shell reads it, is one assignment and nothing else (`export` in front allowed): a
 *  second assignment, a command or an operator on the same line would be lost if the line were rewritten. */
function oneAssignment(line: string): boolean {
  const words: string[] = [];
  let word = "", inWord = false, quote = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote === "'") { if (c === "'") quote = ""; else word += c; continue; }
    if (quote === '"') { if (c === '"') quote = ""; else if (c === "\\") { word += line[++i] ?? ""; } else word += c; continue; }
    if (c === "\\") { word += line[++i] ?? ""; inWord = true; continue; }
    if (c === "'" || c === '"') { quote = c; inWord = true; continue; }
    if (c === " " || c === "\t" || c === "\n" || c === "\r") { if (inWord) words.push(word); word = ""; inWord = false; continue; }
    if (c === "#" && !inWord) break;
    if (";&|<>()`".includes(c) || (c === "$" && (line[i + 1] === "(" ))) return false;
    word += c; inWord = true;
  }
  if (quote) return false;
  if (inWord) words.push(word);
  if (words[0] === "export") words.shift();
  return words.length === 1 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]);
}
const others = (text: string, name: string, oldComments: boolean) =>
  JSON.stringify(systemdEntries(text, oldComments).filter((e) => lastWord(e.key) !== name).map((e) => [e.key, e.value]));

/** The file's text with the name's lines taken out and the new one added at the end, checked against both systemd
 *  readings and the shell; refused when no such text exists. */
export function withEnvLine(text: string, name: string, value: string): string {
  const line = envLine(name, value);
  const mine = systemdEntries(text, false).filter((e) => lastWord(e.key) === name);
  const shell = shellLineStarts(text);
  let body = text;
  for (const e of mine.reverse()) {
    if (!shell.has(e.start) || !(e.end === text.length || shell.has(e.end))) refuse(UNSAFE);
    if (!oneAssignment(text.slice(e.start, e.end))) refuse(MORE_ON_LINE);
    body = body.slice(0, e.start) + body.slice(e.end);
  }
  if (body && !body.endsWith("\n")) body += "\n";
  for (const gap of ["", "\n"]) {
    const next = body + gap + line;
    const fine = [false, true].every((old) =>
      others(next, name, old) === others(text, name, old)
      && systemdEntries(next, old).filter((e) => lastWord(e.key) === name).map((e) => e.value).join("\0") === value);
    if (fine && shellLineStarts(next).has(body.length + gap.length)) return next;
  }
  return refuse(UNSAFE);
}

/** What a write did once it got as far as replacing the file: `synced` false when the folder couldn't be flushed after
 *  the rename (the new file is in place and is what every reader sees; only its survival of a power cut is unconfirmed).
 *  Anything that stops a write before the rename throws, and then the file is as it was. */
export type EnvWritten = { synced: boolean };

/** Thrown (nothing written) when `ifAbsent` was asked and the key is set in the file. */
export class EnvKeyThere extends Error {}

/**
 * Set one key in the env file at `path`: refused unless it's a plain file of this user's with one name; written to a
 * temp file beside it (600), renamed over it only if the file is still what was read. The file as it was is kept as
 * <name>.bak-bwos-<ms> (600, the newest two). One write at a time across every writer of the file (the kernel lock
 * above, withEnvLock). `ifAbsent`: write only if the key isn't set in the file as it is under the lock (otherwise
 * EnvKeyThere, nothing written). `beforeRename` is for tests.
 */
export async function setEnvLine(path: string, name: string, value: string, opts: { beforeRename?: () => void | Promise<void>; ifAbsent?: boolean } = {}): Promise<EnvWritten> {
  const problem = envLineProblem(value);
  if (problem === "line") refuse("This has to be one line. Paste it without line breaks. Nothing was saved.");
  if (problem) refuse("This has a character a settings file can't hold. Nothing was saved.");
  return withEnvLock(path, () => writeLine(path, name, value, opts));
}
async function writeLine(path: string, name: string, value: string, opts: { beforeRename?: () => void | Promise<void>; ifAbsent?: boolean }): Promise<EnvWritten> {
  const dir = dirname(path), base = basename(path);
  const old = readPlain(path);
  let text = "";
  try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(old); } catch { refuse(UNSAFE); }
  if (opts.ifAbsent && keyIn(text, name)) throw new EnvKeyThere(name);
  const next = Buffer.from(withEnvLine(text, name, value));

  sweepEnvTemps(path); // a killed save's
  const stamp = (f: string) => f.startsWith(`${base}.bak-bwos-`) && /^\d+$/.test(f.slice(base.length + 10)) ? Number(f.slice(base.length + 10)) : -1;
  const before = readdirSync(dir).map(stamp);
  writeNew(join(dir, `${base}.bak-bwos-${Math.max(Date.now(), ...before.map((n) => n + 1))}`), old);
  for (const f of readdirSync(dir).filter((f) => stamp(f) >= 0).sort((a, b) => stamp(b) - stamp(a)).slice(2)) removeOwn(join(dir, f));

  const tmp = join(dir, `.${base}.tmp-bwos-${randomBytes(6).toString("hex")}`);
  try {
    writeNew(tmp, next);
    await opts.beforeRename?.();
    if (!readPlain(path).equals(old)) refuse("The OS's settings file changed while saving. Nothing was saved. Try again.");
    renameSync(tmp, path);
  } catch (e) {
    removeOwn(tmp); // (at once: a failed save's temp file holds every key)
    throw e;
  }
  // past the rename: the new file is the file; a failure from here on is never reported as "nothing was saved"
  try {
    const d = openSync(dir, constants.O_RDONLY);
    try { fsyncSync(d); } finally { closeSync(d); }
    return { synced: true };
  } catch { return { synced: false }; }
}

/** Temp files a save left beside the env file (a crash mid-write): removed (the OS calls this at start too). */
export function sweepEnvTemps(path: string) {
  const dir = dirname(path), base = basename(path);
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return; }
  for (const f of names) if (f.startsWith(`.${base}.tmp-bwos-`)) removeOwn(join(dir, f));
}

/** Whether the name is set in the file's text, as systemd reads it (either reading). */
export const keyIn = (text: string, name: string) => [false, true].some((old) => systemdEntries(text, old).some((e) => lastWord(e.key) === name));
/** Whether the name is set in the env file at `path` (read as it is now, without the lock: for showing only). */
export function envKeySet(path: string, name: string): boolean {
  try { return keyIn(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readPlain(path)), name); } catch { return false; }
}

export const BUSY = "The OS's settings file is being changed by something else right now. Nothing was saved. Try again.";
export const NO_LOCK = "The OS's settings file can't be locked on this computer, so it wasn't changed. Nothing was saved.";
export const PYTHON = "/usr/bin/python3";
export const LOCK_WAIT_MS = 3_000;
/** The lock file every writer of the env file at `path` takes: .<name>.lock in the file's folder, the folder resolved. */
export function envLockPath(path: string): string {
  let dir: string;
  try { dir = realpathSync(dirname(path)); } catch { return refuse("This OS has no settings file to load it into. Nothing was saved."); }
  return join(dir, `.${basename(path)}.lock`);
}
/** The Python that takes the lock: `path wait-seconds`; it says "unsafe" (not a plain file of this user's), "busy" (still
 *  held by another writer after the wait) or "locked" on `fd`, then does what `after` says. Shared with the hook runner. */
export const lockPython = (fd: number, after: string) => `import fcntl, os, stat, sys, time
path, wait = sys.argv[1], float(sys.argv[2])
def say(word): os.write(${fd}, (word + "\\n").encode())
try:
    lk = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    st = os.fstat(lk)
    if not stat.S_ISREG(st.st_mode) or st.st_uid != os.getuid() or st.st_nlink != 1: raise OSError("not ours")
except OSError:
    say("unsafe"); sys.exit(2)
end = time.monotonic() + wait
while True:
    try:
        fcntl.flock(lk, fcntl.LOCK_EX | fcntl.LOCK_NB); break
    except BlockingIOError:
        if time.monotonic() >= end: say("busy"); sys.exit(75)
        time.sleep(0.05)
${after}`;
const HOLD = lockPython(1, `say("locked")
sys.stdin.buffer.read()  # held until the OS closes the pipe, or dies
`);
/** Run `fn` holding the env file's lock (waiting up to `waitMs` for it): refused with BUSY when another writer still
 *  holds it, NO_LOCK when no lock can be taken at all (no Python, a lock file that isn't a plain file of this user's). */
export async function withEnvLock<T>(path: string, fn: () => T | Promise<T>, waitMs = LOCK_WAIT_MS): Promise<T> {
  const at = envLockPath(path);
  const helper = spawn(PYTHON, ["-I", "-B", "-c", HOLD, at, String(waitMs / 1000)], { stdio: ["pipe", "pipe", "ignore"], env: childEnv({ bare: true }) });
  const ended = new Promise<void>((done) => { helper.once("close", () => done()); helper.once("error", () => done()); });
  helper.stdin!.on("error", () => {});
  const said = await new Promise<string>((done) => {
    let out = "";
    const timer = setTimeout(() => done(""), waitMs + 5_000);
    helper.once("error", () => { clearTimeout(timer); done(""); });
    helper.stdout!.on("data", (c) => { out += c; if (out.includes("\n")) { clearTimeout(timer); done(out.split("\n")[0]); } });
    helper.once("close", () => { clearTimeout(timer); done(out.split("\n")[0]); });
  });
  if (said !== "locked") {
    try { helper.kill("SIGKILL"); } catch {}
    await ended;
    return refuse(said === "busy" ? BUSY : NO_LOCK);
  }
  try { return await fn(); }
  finally { helper.stdin!.end(); await ended; }
}

function readPlain(path: string): Buffer {
  let st;
  try { st = lstatSync(path); } catch { return refuse("This OS has no settings file to load it into. Nothing was saved."); }
  if (!st.isFile() || st.nlink !== 1 || st.uid !== process.getuid?.()) refuse(UNSAFE);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const now = fstatSync(fd);
    if (now.ino !== st.ino || now.dev !== st.dev) refuse(UNSAFE);
    return readFileSync(fd);
  } finally { closeSync(fd); }
}
function writeNew(path: string, bytes: Buffer) {
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    fchmodSync(fd, 0o600);
    for (let at = 0; at < bytes.length;) at += writeSync(fd, bytes, at);
    fsyncSync(fd);
  } catch (e) {
    closeSync(fd);
    removeOwn(path);
    throw e;
  }
  closeSync(fd);
}
function removeOwn(path: string) {
  try { const st = lstatSync(path); if (st.isFile() && st.uid === process.getuid?.()) unlinkSync(path); } catch {}
}
