// Vault — the owner hands secrets and private files to an agent without them ever touching chat.
//   • Variables go straight into that profile's Hermes .env (~/.hermes/.env for Mira, profiles/<p>/.env for the rest).
//     Hermes re-reads the profile .env every turn, so a new key works on the agent's next message — no restart.
//   • Values are write-only: never returned, never logged. Listing shows names + length only.
//   • Files go to <profile home>/secure-files/ (dir 700, files 600). They are never served back to the browser.
import { chmodSync, closeSync, copyFileSync, createWriteStream, existsSync, fchmodSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import type { IncomingMessage } from "node:http";
import { config, DATA } from "./config.ts";

const HERMES = join(homedir(), ".hermes");
const AUDIT = join(DATA, "vault-audit.log");
const NAME_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
// Keys the fleet and this OS depend on — visible in the list, not editable from the UI.
const PROTECTED = /^(API_SERVER_|DISCORD_|TELEGRAM_|BLUEBUBBLES_|WEBHOOK_|HERMES_|GATEWAY_|HONCHO_)/;

function home(profile: string) {
  if (!config.hermes.profiles.some((p) => p.id === profile)) throw new Error("unknown profile");
  return profile === "default" ? HERMES : join(HERMES, "profiles", profile);
}
const envPath = (profile: string) => join(home(profile), ".env");
const filesDir = (profile: string) => join(home(profile), "secure-files");

const audit = (line: string) => {
  try { appendFileSync(AUDIT, `${new Date().toISOString()} ${line}\n`, { mode: 0o600 }); } catch {}
};

function parseNames(text: string) {
  const out = new Map<string, number>();
  for (const raw of text.split("\n")) {
    const m = raw.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, "");
    out.set(m[1], v.length);
  }
  return out;
}

// Hermes reads the .env with python-dotenv, so a value is written the way python-dotenv gives it back exactly: as it is
// when it's only plain characters, else in single quotes, where python-dotenv decodes exactly two escapes, \\ and \'
// (so every backslash and every single quote is escaped, backslashes first). A value ending in a backslash is refused
// (cantHold): python-dotenv 1.2.2 reads its written end, \\', as an escaped quote and runs on to the next quote in the
// file. test/vault-dotenv.test.ts reads the file back with python-dotenv itself.
function quote(v: string) {
  if (/^[A-Za-z0-9_\-./:@+=,%~]*$/.test(v)) return v;
  return `'${v.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}
// python-dotenv expands ${NAME} (and ${NAME:-default}) anywhere in a value, quoted or not, and has no way to escape it
const EXPANDS = /\$\{[^}:]*(?::-[^}]*)?\}/;
/** Why a value can't be kept in an agent's .env exactly as given (null: it can). Said before anything is written. */
export function cantHold(value: string): string | null {
  if (!value.length) return "Value is empty";
  if (/[\r\n\0]/.test(value)) return "This value has more than one line, and the Vault keeps one line per key. Use a secure file for it.";
  if (!value.isWellFormed()) return "This value has characters that can't be saved as they are.";
  if (EXPANDS.test(value)) return "Part of this value looks like ${NAME}, which the agent would read as another setting, so it can't be saved exactly. Use a secure file for it.";
  if (value.endsWith("\\")) return "This value ends with a backslash, which the agent can't read back exactly. Use a secure file for it.";
  return null;
}

function backup(path: string) {
  if (!existsSync(path)) return;
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  const dest = `${path}.bak-bwos-${stamp}`;
  copyFileSync(path, dest);
  chmodSync(dest, 0o600);
  // keep only the 5 newest vault backups (they contain secrets)
  const dir = path.slice(0, path.lastIndexOf("/"));
  const olds = readdirSync(dir).filter((f) => f.startsWith(".env.bak-bwos-")).sort().reverse().slice(5);
  for (const f of olds) rmSync(join(dir, f), { force: true });
}

/** The .env replaced whole, never rewritten in place: the new text written beside it under a new name (mode 600),
 *  flushed, then renamed over it, so a reader (Hermes, every turn) or a stop half way sees the old file or the new one,
 *  never half. A .env that is a link: the file it leads to is the one replaced, and the link stays. */
function replaceWhole(path: string, text: string) {
  let real = path;
  try { real = realpathSync(path); } catch (e: any) { if (e?.code !== "ENOENT") throw e; }
  // a .env its owner made read-only stays as it is (as a write in place refused it)
  try { if (!(statSync(real).mode & 0o200)) throw Object.assign(new Error("The agent's .env is read-only, so it wasn't changed."), { code: "EACCES" }); }
  catch (e: any) { if (e?.code !== "ENOENT") throw e; }
  // a copy a stop left beside it (a replace cut off before its rename) holds every key: gone first (only this server
  // writes these, one save at a time)
  for (const f of readdirSync(dirname(real))) if (/^\.env\.tmp-bwos-[0-9a-f]{16}$/.test(f)) rmSync(join(dirname(real), f), { force: true });
  const tmp = join(dirname(real), `.env.tmp-bwos-${randomBytes(8).toString("hex")}`);
  const fd = openSync(tmp, "wx", 0o600);
  try {
    writeFileSync(fd, text);
    fchmodSync(fd, 0o600);
    fsyncSync(fd);
  } catch (e) { closeSync(fd); rmSync(tmp, { force: true }); throw e; }
  closeSync(fd);
  // (tests only: stop dead here, the new text written beside the .env and not renamed yet)
  if (process.env.NODE_ENV === "test" && process.env.BWOS_VAULT_CRASH_AT === "rename") process.kill(process.pid, "SIGKILL");
  try { renameSync(tmp, real); } catch (e) { rmSync(tmp, { force: true }); throw e; }
  try { const d = openSync(dirname(real), "r"); try { fsyncSync(d); } finally { closeSync(d); } } catch { /* the rename itself, where the system can */ }
}

export function list(profile: string) {
  const env = envPath(profile);
  const names = existsSync(env) ? parseNames(readFileSync(env, "utf8")) : new Map();
  const dir = filesDir(profile);
  const files = existsSync(dir)
    ? readdirSync(dir).filter((f) => !f.startsWith(".")).map((f) => {
        const st = statSync(join(dir, f));
        return { name: f, size: st.size, mtime: st.mtime.toISOString(), path: join(dir, f) };
      })
    : [];
  return {
    envPath: env, filesDir: dir,
    vars: [...names.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, length]) => ({ name, length, protected: PROTECTED.test(name) })),
    files,
  };
}

/** The rules for a variable's name: UPPER_SNAKE, and never one the gateway or the OS manages (a secret card's agent
 *  place goes by them too, server/secret-asks.ts). */
export function checkName(name: string) {
  if (!NAME_RE.test(name)) throw new Error("Name must be UPPER_SNAKE_CASE (letters, digits, underscores), 2–64 chars");
  if (PROTECTED.test(name)) throw new Error(`${name} is managed by the gateway/OS — change it on the VM, not here`);
}

/** setVar with `ifAbsent` found the name already set: nothing was written (the secret card checks again at the write). */
export class VarThere extends Error {}

// A save another part of the OS must be able to finish once (Messages' Save to Vault): its id, as a comment line written
// in the same replace as the value (python-dotenv skips comments), so after a stop it can tell "written" from "not yet".
const OP = /^[A-Za-z0-9_-]{8,64}$/;
const markLine = (op: string) => `# bwos-messages-save ${op}`;
const lines = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "").split("\n");
/** Whether the save with this id is in the agent's .env (its value and its mark were written together). */
export function hasMark(profile: string, op: string): boolean {
  return OP.test(op) && lines(envPath(profile)).includes(markLine(op));
}
/** The save with this id is finished: its mark taken out (the .env replaced whole; nothing else changes). */
export function dropMark(profile: string, op: string) {
  const path = envPath(profile);
  if (!hasMark(profile, op)) return;
  replaceWhole(path, lines(path).filter((l) => l !== markLine(op)).join("\n"));
}
/** A key as the .env has it now (its lines' fingerprint, or "none"), to tell later whether it changed meanwhile. */
export function keyState(profile: string, name: string): string {
  if (!NAME_RE.test(name)) throw new Error("bad name");
  const re = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=.*$`);
  const found = lines(envPath(profile)).filter((l) => re.test(l));
  return found.length ? createHash("sha256").update(found.join("\n")).digest("hex") : "none";
}

/** `ifAbsent`: write only if the name isn't set in the file as it is now (read and written in one step), else VarThere.
 *  `op`: a save another part of the OS finishes once (see hasMark): its mark goes in with the value. */
export function setVar(profile: string, name: string, value: string, opts: { ifAbsent?: boolean; op?: string } = {}) {
  checkName(name);
  if (typeof value !== "string") throw new Error("Value is empty");
  const cant = cantHold(value);
  if (cant) throw new Error(cant);
  if (opts.op !== undefined && !OP.test(opts.op)) throw new Error("bad save id");
  const path = envPath(profile);
  const text = existsSync(path) ? readFileSync(path, "utf8") : "";
  const line = `${name}=${quote(value)}`;
  // one line per name, read line by line as Hermes reads the file: the first line for the name becomes the new one and
  // any later line for it goes, so no older value is left behind for the reader (which takes the last). Built from the
  // lines, never by a pattern replace, so a value holding $&, $` or $' is written exactly as given.
  const isName = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`);
  const rows = text.split("\n");
  const first = rows.findIndex((l) => isName.test(l));
  const replaced = first >= 0;
  if (replaced && opts.ifAbsent) throw new VarThere(`${name} is already set`);
  backup(path);
  let next = replaced ? rows.flatMap((l, i) => (i === first ? [line] : isName.test(l) ? [] : [l])).join("\n") : `${text}${text && !text.endsWith("\n") ? "\n" : ""}${line}\n`;
  if (opts.op !== undefined && !next.split("\n").includes(markLine(opts.op))) next += `${next && !next.endsWith("\n") ? "\n" : ""}${markLine(opts.op)}\n`;
  // the .env replaced whole (see replaceWhole): a reader or a stop half way sees the old file or the new one
  replaceWhole(path, next);
  audit(`set ${profile} ${name} (${replaced ? "replaced" : "added"})`);
  return { ok: true, replaced };
}

export function removeVar(profile: string, name: string) {
  if (!NAME_RE.test(name)) throw new Error("bad name");
  if (PROTECTED.test(name)) throw new Error(`${name} is managed by the gateway/OS`);
  const path = envPath(profile);
  if (!existsSync(path)) return { ok: true };
  backup(path);
  const re = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=.*\\n?`, "gm");
  replaceWhole(path, readFileSync(path, "utf8").replace(re, ""));
  audit(`remove ${profile} ${name}`);
  return { ok: true };
}

export async function addFile(profile: string, name: string, body: IncomingMessage) {
  const dir = filesDir(profile);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const clean = basename(name).replace(/[\u0000-\u001f<>:"\\|?*]/g, "").trim();
  if (!clean || clean.startsWith(".")) throw new Error("bad file name");
  const dest = join(dir, clean);
  await pipeline(body, createWriteStream(dest, { mode: 0o600 }));
  chmodSync(dest, 0o600);
  audit(`file ${profile} ${clean} (${statSync(dest).size} bytes)`);
  return { name: clean, path: dest };
}

export function removeFile(profile: string, name: string) {
  const dest = join(filesDir(profile), basename(name));
  if (!existsSync(dest)) throw new Error("not found");
  rmSync(dest);
  audit(`file-remove ${profile} ${basename(name)}`);
  return { ok: true };
}
