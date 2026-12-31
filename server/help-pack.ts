// The standard how-to videos (AGENTS.md §6z): the ones every Baselyn OS can show, kept at baselynos.app and fetched by
// this server, so a new OS has a video beside its Help answers from the first day. Nothing is fetched until Help or
// Training is opened, and a video only when somebody plays it. What was fetched stays in data/help-videos/ and plays from
// there after that.
//   • Who gets them (config help.standard): unset, an OS with no how-to videos of its own; true, every OS, its own first;
//     false, nobody, and this server never asks.
//   • The browser never talks to baselynos.app: this server asks, and says nothing about whose OS it is.
//   • Every file is checked against the size and sha256 its list gives before it's kept or shown.
import { createHash } from "node:crypto";
import { copyFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config, DATA } from "./config.ts";
import type { HelpLesson, HelpLessons } from "./help.ts";

const HOME = "https://baselynos.app/help-videos/1/"; // 1 = the shape of the list; a new shape gets a new folder there
export const DIR = join(DATA, "help-videos");
const INDEX = join(DIR, "index.json"), BEFORE = join(DIR, "before.json"), FILES = join(DIR, "files");
/** How a standard video's files are named to the browser. No Library folder can be called this (help.ts lessonsFolder). */
export const PREFIX = "~standard/";
const MAX_INDEX = 2_000_000, MAX_FILE = 60_000_000, DAY = 24 * 3600_000, AGAIN = 10 * 60_000, AT_ONCE = 3;
const NAME = /^[0-9a-f]{32}\.(mp4|jpg|vtt)$/;

const err = (code: number, message: string) => Object.assign(new Error(message), { code });

/** Where the list and the files are: https, or this machine (a test, a try-out). Anything else is nowhere. */
export function source(raw: unknown = config.help?.standardUrl): URL | null {
  if (raw === undefined || raw === null || raw === "") return process.env.NODE_ENV === "test" ? null : new URL(HOME); // a test never asks the real one
  const u = typeof raw === "string" ? URL.parse(raw.endsWith("/") ? raw : `${raw}/`) : null;
  if (!u || u.username || u.password || u.search || u.hash) return null;
  return u.protocol === "https:" || (u.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)) ? u : null;
}

/** Does this OS show them? Its own videos (or a Library that can't be read right now) keep them away unless config says true. */
export function wanted(own: HelpLessons, libraryThere: boolean): boolean {
  const say = config.help?.standard;
  if (say === false || !source()) return false;
  return say === true || (libraryThere && own.empty === true);
}

type Files = Map<string, { size: number; sha256: string }>;
type Pack = { lessons: HelpLesson[]; files: Files };
type Parse = (m: any, pick: (key: string) => string | null) => HelpLesson | null;

/** The list as it came → its lessons and the files they name. A lesson or a file that isn't right is left out. */
export function readPack(text: string, parse: Parse): Pack | null {
  let j: any;
  try { j = JSON.parse(text); } catch { return null; }
  if (j?.format !== 1 || !Array.isArray(j.lessons)) return null;
  const files: Files = new Map(), seen = new Set<string>(), lessons: HelpLesson[] = [];
  for (const m of j.lessons.slice(0, 300)) {
    const mine: Files = new Map();
    const l = parse(m, (key) => {
      const f = m?.files?.[key], name = typeof f?.name === "string" ? f.name : "";
      if (!NAME.test(name) || !name.endsWith(key.slice(key.lastIndexOf("."))) || !/^[0-9a-f]{64}$/.test(f.sha256) || !f.sha256.startsWith(name.slice(0, 32))) return null;
      if (!Number.isInteger(f.size) || f.size < 1 || f.size > MAX_FILE) return null;
      mine.set(name, { size: f.size, sha256: f.sha256 });
      return PREFIX + name;
    });
    if (!l || seen.has(l.id)) continue;
    seen.add(l.id);
    lessons.push(l);
    for (const [k, v] of mine) files.set(k, v);
  }
  return lessons.length ? { lessons, files } : null;
}

let pack: Pack | null = null, looked = false; // what's in use; the copy on disk is read once
let before: Files = new Map(); // the list before it: a page still open from then keeps playing
let asked = 0, checked = 0; // when the list was last asked for, and last came
let asking: Promise<void> | null = null;

async function get(path: string, max: number, ms: number): Promise<Response> {
  const base = source();
  if (!base) throw err(503, "no address for the how-to videos");
  const r = await fetch(new URL(path, base), { redirect: "error", signal: AbortSignal.timeout(ms), headers: { "user-agent": "Baselyn-OS" } });
  if (!r.ok || !r.body) { void r.body?.cancel().catch(() => {}); throw err(502, `answered ${r.status}`); }
  if (Number(r.headers.get("content-length") ?? 0) > max) { void r.body.cancel().catch(() => {}); throw err(502, "too big"); }
  return r;
}

async function refresh(parse: Parse, now: number) {
  asked = now;
  const r = await get("index.json", MAX_INDEX, 10_000);
  const parts: Buffer[] = [];
  let size = 0;
  for await (const c of r.body as any) { size += c.length; if (size > MAX_INDEX) throw err(502, "too big"); parts.push(Buffer.from(c)); }
  const text = Buffer.concat(parts).toString("utf8"), next = readPack(text, parse);
  if (!next) throw err(502, "not a list of how-to videos");
  mkdirSync(FILES, { recursive: true, mode: 0o700 });
  writeFileSync(`${INDEX}.part`, text, { mode: 0o600 });
  if (existsSync(INDEX)) copyFileSync(INDEX, BEFORE);
  renameSync(`${INDEX}.part`, INDEX);
  before = pack?.files ?? new Map();
  pack = next;
  checked = now;
  // a video that was made again has a new name: the old one goes with the list after, and so does a download that was cut off
  for (const n of readdirSync(FILES)) if (!next.files.has(n) && !before.has(n) && !getting.has(n.replace(/\.part$/, ""))) rmSync(join(FILES, n), { force: true });
}

/** The standard videos' lessons, or null when they've never come. The list is asked for once a day, behind the answer when
 *  there's a copy already; without one the first look waits for it, and a miss is tried again after ten minutes. */
export async function lessons(parse: Parse, now = Date.now()): Promise<HelpLesson[] | null> {
  if (!looked) {
    looked = true;
    try { pack = readPack(readFileSync(INDEX, "utf8"), parse); if (pack) checked = statSync(INDEX).mtimeMs; } catch {}
    try { before = readPack(readFileSync(BEFORE, "utf8"), parse)?.files ?? before; } catch {}
  }
  if (now - checked > DAY && (now - asked > AGAIN || asking)) {
    asking ??= refresh(parse, now).catch((e) => console.error(`bwos: the how-to videos' list didn't come (${e?.message ?? e})`)).finally(() => { asking = null; });
    if (!pack) await asking;
  }
  return pack?.lessons ?? null;
}

const getting = new Map<string, Promise<string>>();
const good = new Map<string, number>(); // a kept file that was read through and is right, by when it was written
let busy = 0;
const line: (() => void)[] = [];

/** A standard video's file on this machine, fetched on its first use. Only what the list names; two asks share one fetch.
 *  A kept one is read through once per start: one that went bad on the disk (a power cut) is fetched again. */
export async function file(path: string): Promise<string> {
  const name = path.slice(PREFIX.length), f = path.startsWith(PREFIX) ? pack?.files.get(name) ?? before.get(name) : undefined;
  if (!f) throw err(404, "not a how-to video file");
  const at = join(FILES, name);
  const when = written(at, f.size);
  if (when && good.get(name) === when) return at;
  let p = getting.get(name);
  if (!p) getting.set(name, p = keptOrFetched(name, f, at).finally(() => getting.delete(name)));
  return p;
}

/** When a kept file was written, or 0 when it isn't there or isn't the right size. */
function written(at: string, size: number): number {
  try { const s = statSync(at); return s.size === size ? s.mtimeMs : 0; } catch { return 0; }
}

async function keptOrFetched(name: string, f: { size: number; sha256: string }, at: string): Promise<string> {
  const when = written(at, f.size);
  if (when) {
    const sha = createHash("sha256");
    try { for await (const c of createReadStream(at)) sha.update(c); if (sha.digest("hex") === f.sha256) { good.set(name, when); return at; } } catch {}
  }
  await download(name, f, at);
  good.set(name, written(at, f.size));
  return at;
}

async function download(name: string, f: { size: number; sha256: string }, at: string): Promise<void> {
  if (busy >= AT_ONCE) await new Promise<void>((go) => line.push(go)); // the one that ends hands its place on
  else busy++;
  const part = `${at}.part`;
  try {
    mkdirSync(FILES, { recursive: true, mode: 0o700 });
    const r = await get(`files/${name}`, f.size, 120_000), sha = createHash("sha256"), out = createWriteStream(part, { mode: 0o600 });
    let size = 0;
    try {
      await new Promise<void>((ok, no) => {
        out.on("error", no);
        (async () => {
          for await (const c of r.body as any) {
            size += c.length;
            if (size > f.size) throw err(502, "longer than it should be");
            sha.update(c);
            if (!out.write(c)) await new Promise<void>((go) => out.once("drain", go));
          }
          out.end((e?: Error | null) => (e ? no(e) : ok())); // the last write can fail too (a full disk)
        })().catch(no);
      });
    } finally { out.destroy(); }
    if (size !== f.size || sha.digest("hex") !== f.sha256) throw err(502, "not the file its list names");
    renameSync(part, at);
  } catch (e: any) {
    rmSync(part, { force: true });
    console.error(`bwos: a how-to video didn't come (${name}: ${e?.message ?? e})`);
    throw err(502, "That video couldn't be fetched. Try again in a moment.");
  } finally {
    const next = line.shift();
    if (next) next(); else busy--;
  }
}

/** For the tests: as after a restart. */
export function restart() { pack = null; looked = false; asked = 0; checked = 0; before = new Map(); good.clear(); }
export const kept = () => (existsSync(FILES) ? readdirSync(FILES).sort() : []);
