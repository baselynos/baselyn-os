// The built page's own files (dist/), as the browser asks for them.
// - A file of the program that isn't there answers 404, never the page itself: a window left open across an update asks
//   for the old build's pieces, and HTML in place of a script is an error no retry can fix.
// - The builds before this one stay for KEEP_DAYS, so that window goes on working: the server keeps them itself (every
//   way of updating an OS ends in its restart), beside the data an update never touches, as second names for the same
//   files where the disk allows (no space taken while a file is in both).
// - The build packs every text file ahead of time (scripts/build-pieces.ts): the packed one goes to a browser that takes
//   it, and the front door passes it on as it is. Only one that was unpacked here and came to the very bytes of the plain
//   file beside it is ever sent (provePacked, as the server starts); until then, and for any other, the plain one goes.
import { randomUUID } from "node:crypto";
import { existsSync, realpathSync, statSync, type Stats } from "node:fs";
import { copyFile, link, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { brotliDecompress, gunzip } from "node:zlib";

const DAY = 86_400_000;
export const KEEP_DAYS = 7;
const KEEP_BYTES = 200 * 1024 * 1024;
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

export type UiFile = { path: string; cache: string; headers: Record<string, string> } | "page" | "missing";
/** A file that's really in this folder: a link that leads out of it isn't. */
function fileIn(dir: string, p: string): Stats | null {
  try { const real = realpathSync(p), s = statSync(real); return s.isFile() && real.startsWith(realpathSync(dir) + sep) ? s : null; } catch { return null; }
}
const PACKED = { br: ".br", gzip: ".gz" } as const;
const stamp = (s: Stats) => `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}`;
/** packed file → the plain one it was proved to be, both as they were then (a file changed since is proved again). */
const proven = new Map<string, string>();
/** Unpack every packed file of these folders and compare it with its plain one: one at a time, off the main thread. */
export async function provePacked(dirs: readonly string[]): Promise<number> {
  const unpack = { ".br": promisify(brotliDecompress), ".gz": promisify(gunzip) }, seen = new Set(proven.values());
  for (const p of proven.keys()) if (!existsSync(p)) proven.delete(p);
  let good = 0;
  for (const dir of dirs) for (const name of await readdir(dir).catch(() => [])) {
    const ext = name.slice(-3) as keyof typeof unpack, packed = join(dir, name), plain = packed.slice(0, -3);
    if (!unpack[ext]) continue;
    const p = fileIn(dir, packed), s = p && fileIn(dir, plain);
    if (!p || !s) continue;
    const pair = `${stamp(p)} ${stamp(s)}`;
    if (!seen.has(pair)) try { // (a kept file is mostly the build's own under a second name: proved already)
      const [a, b] = await Promise.all([readFile(packed), readFile(plain)]);
      if (!(await unpack[ext](a, { maxOutputLength: b.length + 1 })).equals(b)) throw new Error("another file's");
    } catch { proven.delete(packed); continue; }
    seen.add(pair);
    proven.set(packed, pair);
    good++;
  }
  return good;
}

/** The encodings a browser takes, best first ("br;q=0" is a no). */
export function packing(accept: string): ("br" | "gzip")[] {
  const ok = new Map(accept.toLowerCase().split(",").map((part) => {
    const [name, ...params] = part.split(";").map((x) => x.trim());
    const q = params.find((x) => x.startsWith("q="));
    return [name, q ? Number(q.slice(2)) || 0 : 1] as const;
  }));
  return (["br", "gzip"] as const).filter((n) => (ok.get(n) ?? 0) > 0);
}

/** What a path of the page is: a file (with how long it may be kept, and packed where the browser takes that), the page
 *  itself (any address the OS doesn't serve is a place in the app), or a piece of the program that isn't there. */
export function uiFile(dist: string, kept: string, pathname: string, req: { accept?: string; range?: boolean }): UiFile {
  let abs: string, dir = resolve(dist);
  try { abs = resolve(dist, "." + decodeURIComponent(pathname)); } catch { return "missing"; }
  const piece = /^\/assets\//.test(pathname) || abs.startsWith(join(dist, "assets") + sep);
  let is = abs.startsWith(dir + sep) ? fileIn(dir, abs) : null;
  if (!is) {
    if (!piece) return "page";
    const name = abs.slice(join(resolve(dist), "assets").length + 1);
    is = NAME.test(name) ? fileIn((dir = kept), join(kept, name)) : null;
    if (!is) return "missing";
    abs = join(kept, name);
  }
  if (abs === join(resolve(dist), "index.html")) return "page";
  const cache = piece ? "public, max-age=31536000, immutable" : "no-cache";
  if (!piece) return { path: abs, cache, headers: {} };
  const mine = stamp(is), ready = (n: keyof typeof PACKED) => { const p = proven.has(abs + PACKED[n]) ? fileIn(dir, abs + PACKED[n]) : null; return !!p && proven.get(abs + PACKED[n]) === `${stamp(p)} ${mine}`; };
  if (!ready("br") && !ready("gzip")) return { path: abs, cache, headers: {} };
  // (a part of a file is a part of the plain one, as before)
  const as = req.range ? undefined : packing(req.accept ?? "").find(ready);
  return { path: as ? abs + PACKED[as] : abs, cache, headers: { vary: "accept-encoding", ...(as ? { "content-encoding": as } : {}) } };
}

/** Keep this build's files for the windows that are open when the next one comes, and drop what's been gone too long.
 *  Run as the server starts and once a day, holding nobody up; two servers at it at once (an update's old and new one)
 *  only do the same work twice. `gone`: when a file was first seen to be out of the build. `failed`: how many couldn't be
 *  kept, and why the first one couldn't. */
export async function keepPieces(dist: string, kept: string, now = Date.now(), limit = KEEP_BYTES): Promise<{ added: number; dropped: number; failed: number; why: string }> {
  const from = join(dist, "assets"), mine = `.part-${randomUUID()}`; // (a name no other server uses)
  let failed = 0, why = "";
  if (!existsSync(from)) return { added: 0, dropped: 0, failed, why };
  await mkdir(kept, { recursive: true });
  const listFile = join(kept, "..", "kept-pieces.json");
  let gone: Record<string, number> = {};
  try { gone = JSON.parse(await readFile(listFile, "utf8")) ?? {}; } catch { /* the first time, or it was lost: counted from now */ }
  const names = async (dir: string) => (await readdir(dir, { withFileTypes: true })).filter((e) => e.isFile() && NAME.test(e.name)).map((e) => e.name);
  const current = new Set(await names(from)), have = new Set(await names(kept));
  let added = 0, dropped = 0;
  for (const name of current) {
    if (have.has(name)) continue;
    const part = join(kept, `${mine}-${name}`);
    try { await link(join(from, name), part).catch(() => copyFile(join(from, name), part)); await rename(part, join(kept, name)); added++; }
    catch (e: any) { failed++; why ||= e?.code ?? e?.name ?? "error"; }
    await rm(part, { force: true }).catch(() => {}); // (renaming one name of a file onto another of the same file leaves both)
  }
  // what a server that was stopped half-way left behind
  for (const name of await readdir(kept)) if (name.startsWith(".part-") && !name.startsWith(mine) && now - (await stat(join(kept, name)).then((s) => s.ctimeMs, () => now)) > DAY) await rm(join(kept, name), { force: true });
  const next: Record<string, number> = {}, old: { name: string; at: number; size: number }[] = [];
  for (const name of have) {
    if (current.has(name)) continue;
    const at = typeof gone[name] === "number" && gone[name] <= now ? gone[name] : now;
    next[name] = at;
    old.push({ name, at, size: await stat(join(kept, name)).then((s) => s.size, () => 0) });
  }
  let bytes = 0;
  for (const f of old.sort((a, b) => b.at - a.at)) { // the newest first: what's over the size is the oldest
    bytes += f.size;
    if (now - f.at <= KEEP_DAYS * DAY && bytes <= limit) continue;
    await rm(join(kept, f.name), { force: true });
    delete next[f.name];
    dropped++;
  }
  const part = `${listFile}.${randomUUID()}.part`;
  try { await writeFile(part, JSON.stringify(next)); await rename(part, listFile); } finally { await rm(part, { force: true }); }
  return { added, dropped, failed, why };
}
