// The built page's files (server/ui-files.ts): a piece of the program that isn't there is a 404 and never the page; the
// build before stays for windows still open, for a week and up to a size; and each text file goes packed to a browser
// that takes it, with the same words, name and keeping time as the plain one.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync } from "node:zlib";
import type { ChildProcess } from "node:child_process";
import { KEEP_DAYS, keepPieces, packing, provePacked, uiFile } from "../server/ui-files.ts";
import { sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";

const dir = mkdtempSync(join(tmpdir(), "bwos-ui-files-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const CODE = "export const words = 'the same screen';\n".repeat(400), DAY = 86_400_000;
/** A made-up build: the page, and these pieces (packed the way the build packs them). */
function build(dist: string, pieces: string[]) {
  rmSync(dist, { recursive: true, force: true });
  mkdirSync(join(dist, "assets"), { recursive: true });
  writeFileSync(join(dist, "index.html"), `<!doctype html><html><head><title>x</title></head><body>${pieces.join(" ")}</body></html>`);
  writeFileSync(join(dist, "icon.svg"), "<svg/>");
  for (const p of pieces) {
    writeFileSync(join(dist, "assets", p), CODE + p);
    writeFileSync(join(dist, "assets", `${p}.br`), brotliCompressSync(CODE + p));
    writeFileSync(join(dist, "assets", `${p}.gz`), gzipSync(CODE + p));
  }
}

test("the encodings a browser takes: the smallest first, and q=0 is a no", () => {
  assert.deepEqual(packing("gzip, deflate, br, zstd"), ["br", "gzip"]);
  assert.deepEqual(packing("gzip"), ["gzip"]);
  assert.deepEqual(packing("br;q=0, gzip;q=0.5"), ["gzip"]);
  assert.deepEqual(packing(""), []);
});

test("a path of the page is a file, the page itself, or a piece that isn't there; never outside the build", async () => {
  const dist = join(dir, "a"), kept = join(dir, "a-kept");
  build(dist, ["calendar-1.js"]);
  await provePacked([join(dist, "assets")]);
  const at = (p: string, accept = "") => uiFile(dist, kept, p, { accept });
  for (const p of ["/", "/index.html", "/calendar", "/some/place", "/../../etc/passwd"]) assert.equal(at(p), "page", p);
  for (const p of ["/assets/gone-9.js", "/assets/", "/assets", "/assets/../../secret", "/assets/%2e%2e%2findex.htmlx", "/assets/.part-x.js", "/%E0%A4%A", "/assets/x/y.js"]) assert.notEqual(typeof at(p), "object", p);
  for (const p of ["/assets/gone-9.js", "/assets/.part-x.js", "/assets/x/y.js"]) assert.equal(at(p), "missing", p);
  assert.deepEqual(at("/icon.svg"), { path: join(dist, "icon.svg"), cache: "no-cache", headers: {} });
  const file = at("/assets/calendar-1.js", "gzip, br") as { path: string; headers: Record<string, string>; cache: string };
  assert.deepEqual([file.path, file.headers["content-encoding"], file.headers.vary, file.cache], [join(dist, "assets", "calendar-1.js.br"), "br", "accept-encoding", "public, max-age=31536000, immutable"]);
  const part = uiFile(dist, kept, "/assets/calendar-1.js", { accept: "br", range: true }) as { path: string; headers: Record<string, string> };
  assert.equal(part.path, join(dist, "assets", "calendar-1.js"), "a part of a file is cut from the plain one");
});

test("the last builds' files stay a week, and no longer than the size allows; the newest go last", async () => {
  const dist = join(dir, "b"), kept = join(dir, "b-kept", "files"), t0 = Date.now();
  const there = () => readdirSync(kept).filter((f) => f.endsWith(".js")).sort();
  build(dist, ["shell-1.js", "calendar-1.js"]);
  await keepPieces(dist, kept, t0);
  build(dist, ["shell-2.js", "calendar-1.js"]); // the update: only the shell changed
  await keepPieces(dist, kept, t0 + DAY);
  assert.deepEqual(there(), ["calendar-1.js", "shell-1.js", "shell-2.js"]);
  await provePacked([join(dist, "assets"), kept]);
  const old = uiFile(dist, kept, "/assets/shell-1.js", { accept: "br" }) as { path: string; headers: Record<string, string> };
  assert.equal(brotliDecompressSync(readFileSync(old.path)).toString(), `${CODE}shell-1.js`, "a window from before still gets its own piece, packed too");
  // six days on it's still there, eight days after it went it isn't, and what's in the build never goes
  await keepPieces(dist, kept, t0 + DAY + 6 * DAY);
  assert.ok(there().includes("shell-1.js"));
  await keepPieces(dist, kept, t0 + DAY + (KEEP_DAYS + 1) * DAY);
  assert.deepEqual(there(), ["calendar-1.js", "shell-2.js"]);
  // the size: with room for one old build only, the older one goes
  build(dist, ["shell-3.js"]);
  await keepPieces(dist, kept, t0 + 20 * DAY);
  build(dist, ["shell-4.js"]);
  await keepPieces(dist, kept, t0 + 21 * DAY, CODE.length * 1.5);
  assert.deepEqual(there(), ["shell-3.js", "shell-4.js"]);
});

test("a kept list that can't be read, or a build that isn't there, stops nothing", async () => {
  const dist = join(dir, "c"), kept = join(dir, "c-kept", "files");
  assert.deepEqual(await keepPieces(dist, kept), { added: 0, dropped: 0, failed: 0, why: "" });
  build(dist, ["shell-1.js"]);
  mkdirSync(join(dir, "c-kept"), { recursive: true });
  writeFileSync(join(dir, "c-kept", "kept-pieces.json"), "not json");
  assert.equal((await keepPieces(dist, kept)).added, 3);
});

test("a link that leads out of the build, or out of the kept files, isn't one of them", () => {
  const dist = join(dir, "d"), kept = join(dir, "d-kept"), secret = join(dir, "secret.txt");
  build(dist, ["shell-1.js"]);
  mkdirSync(kept, { recursive: true });
  writeFileSync(secret, "not the program's");
  symlinkSync(secret, join(dist, "assets", "out-1.js")); symlinkSync(secret, join(dist, "out.txt")); symlinkSync(secret, join(kept, "old-1.js"));
  symlinkSync(join(dist, "assets", "shell-1.js"), join(dist, "assets", "same-1.js"));
  assert.equal(uiFile(dist, kept, "/assets/out-1.js", {}), "missing");
  assert.equal(uiFile(dist, kept, "/assets/old-1.js", {}), "missing");
  assert.equal(uiFile(dist, kept, "/out.txt", {}), "page");
  assert.equal(typeof uiFile(dist, kept, "/assets/same-1.js", {}), "object", "one that stays inside is fine");
});

test("a packed file goes out only when it's proved to be that very file packed", async () => {
  const dist = join(dir, "e"), kept = join(dir, "e-kept"), assets = join(dist, "assets");
  const as = (name: string, accept = "br, gzip") => (uiFile(dist, kept, `/assets/${name}`, { accept }) as { headers: Record<string, string> }).headers["content-encoding"];
  build(dist, ["shell-1.js", "other-1.js", "cut-1.js"]);
  writeFileSync(join(assets, "other-1.js.br"), brotliCompressSync(`${CODE}something else`)); // (one build's packed file beside another's plain one)
  writeFileSync(join(assets, "cut-1.js.br"), readFileSync(join(assets, "cut-1.js.br")).subarray(0, 20)); // (a copy that stopped half-way)
  assert.equal(as("shell-1.js"), undefined, "not before it's proved");
  await provePacked([assets]);
  assert.deepEqual([as("shell-1.js"), as("other-1.js"), as("cut-1.js"), as("other-1.js", "br")], ["br", "gzip", "gzip", undefined]);
  writeFileSync(join(assets, "shell-1.js"), `${CODE}changed by hand`);
  assert.equal(as("shell-1.js"), undefined, "nor once the plain one is another");
});

test("two servers starting at once keep the same files without tripping over each other, and leave nothing half-done", async () => {
  const dist = join(dir, "f"), kept = join(dir, "f-kept", "files");
  build(dist, Array.from({ length: 40 }, (_, i) => `piece-${i}.js`));
  const all = await Promise.all([1, 2, 3, 4].map(() => keepPieces(dist, kept)));
  assert.deepEqual(all.map((r) => r.failed), [0, 0, 0, 0]);
  assert.deepEqual(readdirSync(kept).sort(), readdirSync(join(dist, "assets")).sort());
  assert.deepEqual(readdirSync(join(kept, "..")).sort(), ["files", "kept-pieces.json"]);
});

test("a file that can't be kept is counted, with why", async () => {
  const dist = join(dir, "g"), kept = join(dir, "g-kept", "files");
  build(dist, ["shell-1.js"]);
  mkdirSync(join(kept, "shell-1.js"), { recursive: true }); // (something in its place)
  const r = await keepPieces(dist, kept);
  assert.deepEqual([r.added, r.failed, r.why], [2, 1, "EISDIR"]);
});

// ── a running OS ─────────────────────────────────────────
let box: Box, srv: ChildProcess, dist = "";
before(async () => { box = await sandbox(); dist = join(box.dir, "ui"); build(dist, ["shell-1.js"]); srv = await start(box, { BWOS_DIST: dist }); });
after(async () => { if (srv) await stop(srv); });
const raw = (path: string, headers: Record<string, string> = {}, signedIn = true) => new Promise<{ status: number; headers: Record<string, any>; body: Buffer }>((ok, no) => {
  request(box.base + path, { headers: { ...(signedIn ? { cookie: `bwos=${TOKEN}` } : {}), ...headers } }, (res) => {
    const parts: Buffer[] = [];
    res.on("data", (c) => parts.push(c)).on("end", () => ok({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(parts) })).on("error", no);
  }).on("error", no).end();
});

test("over the wire: packed, plain, a part, a missing piece, an old one, and nothing without a sign-in", async () => {
  const plain = await raw("/assets/shell-1.js");
  assert.equal(plain.body.toString(), `${CODE}shell-1.js`);
  assert.equal(plain.headers["content-encoding"], undefined);
  // (the plain one until the packed one is proved, a moment after the start)
  const ends = Date.now() + 5000;
  while (!(await raw("/assets/shell-1.js", { "accept-encoding": "br" })).headers["content-encoding"] && Date.now() < ends) await new Promise((r) => setTimeout(r, 20));
  const br = await raw("/assets/shell-1.js", { "accept-encoding": "gzip, deflate, br" });
  assert.deepEqual([br.headers["content-encoding"], br.headers["content-type"], br.headers.vary, Number(br.headers["content-length"])], ["br", "text/javascript", "accept-encoding", br.body.length]);
  assert.match(br.headers["cache-control"], /immutable/);
  assert.equal(brotliDecompressSync(br.body).toString(), plain.body.toString(), "the same file either way");
  const gz = await raw("/assets/shell-1.js", { "accept-encoding": "gzip" });
  assert.equal(gunzipSync(gz.body).toString(), plain.body.toString());
  const part = await raw("/assets/shell-1.js", { "accept-encoding": "br", range: "bytes=0-9" });
  assert.deepEqual([part.status, part.body.toString(), part.headers["content-encoding"]], [206, CODE.slice(0, 10), undefined]);

  const gone = await raw("/assets/shell-0.js");
  assert.equal(gone.status, 404);
  assert.match(gone.headers["content-type"], /^text\/plain/);
  assert.doesNotMatch(gone.body.toString(), /<html|<!doctype/i, "never the page in place of a script");
  const page = await raw("/calendar", { "accept-encoding": "gzip" });
  assert.deepEqual([page.status, page.headers["content-encoding"]], [200, "gzip"]);
  assert.match(gunzipSync(page.body).toString(), /shell-1\.js/, "any other address is still a place in the app");
  assert.equal((await raw("/assets/shell-1.js", {}, false)).status, 303, "the pieces stay behind the sign-in");

  // an update while a window is open: the files are swapped, the server restarts, and the old window's piece still comes
  assert.ok(existsSync(join(box.dir, "data", "ui-pieces", "files", "shell-1.js")), "kept as the server started");
  build(dist, ["shell-2.js"]);
  assert.equal((await raw("/assets/shell-1.js")).status, 200, "between the files going and the restart");
  await stop(srv);
  srv = await start(box, { BWOS_DIST: dist });
  assert.equal((await raw("/assets/shell-1.js")).body.toString(), `${CODE}shell-1.js`);
  assert.equal((await raw("/assets/shell-2.js")).status, 200);
  assert.equal((await raw("/assets/shell-0.js")).status, 404);
});
