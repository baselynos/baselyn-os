// App builds on the project shelf (§6i, Shelf → Builds) and the share page's App Builds card: .apk files found in a
// project's Builds/ folder with their fingerprints, iPhone builds by their TestFlight link, the agent actions and the
// handoff, the owner's upload and download, and the share link's rule: an Android build downloads only for a visitor
// signed in with the link's collaborator PIN, and what it hands out is the OS's own private copy of the file as it was
// shared (a file changed in Builds/ afterwards never reaches a visitor). Builds/ itself is never shared as files.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { AGENT_KEY, TOKEN, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { apkName, buildSize, byPlatform, labelFromFile, shortPrint, testflightUrl } from "../src/lib/project-builds.ts";
import { qrPath, qrSvg } from "../src/lib/qr-svg.ts";

const OWNER = "/os/api/projects/alpha";
const AGENT = "/os/api/agent/projects/alpha";
const BRIDGE = "/os/api/bridge/v1";
const PIN = "harbor-4821";
const TF = "https://testflight.apple.com/join/AbCd1234";
const FILE_MAX = 300_000; // the test server's own limit (BWOS_BUILDS_FILE_MAX), in place of 1 GB

// ── The rules, on their own ───────────────────────────────
test("a TestFlight link is https on testflight.apple.com's join link, nothing else", () => {
  assert.equal(testflightUrl(TF), TF);
  assert.equal(testflightUrl(`  ${TF}/ `), `${TF}/`);
  for (const bad of [
    "javascript:alert(1)", "http://testflight.apple.com/join/AbCd1234", "https://testflight.apple.com.evil.test/join/AbCd1234",
    "https://evil.test/join/AbCd1234", "https://user:pw@testflight.apple.com/join/AbCd1234", "https://testflight.apple.com:8443/join/AbCd1234",
    "https://testflight.apple.com/join/AbCd1234?x=1", "https://testflight.apple.com/join/AbCd1234#x", "https://testflight.apple.com/",
    "https://testflight.apple.com/join/../x", "https://apps.apple.com/app/id1", "data:text/html,<b>", "", 7, null,
    "https://testflight.apple.com/join/Ab Cd", "https://TESTFLIGHT.apple.com.evil.test/join/AbCd1234",
    // a bare "?" or "#" (the URL parser reads them as an empty query or fragment, and would keep them in the link)
    "https://testflight.apple.com/join/AbCd1234?", "https://testflight.apple.com/join/AbCd1234#", "https://testflight.apple.com/join/AbCd1234/?#",
  ]) assert.equal(testflightUrl(bad), null, String(bad));
  // the URL parser lower-cases a host: an upper-case spelling of Apple's own is Apple's own
  assert.equal(testflightUrl("https://TestFlight.Apple.com/join/AbCd1234"), TF);
});

test("an Android file is a plain .apk name straight in Builds/; sizes read plainly", () => {
  for (const [given, want] of [["app.apk", "app.apk"], ["Builds/app.APK", "app.APK"], ["My App 1.2.apk", "My App 1.2.apk"]]) assert.equal(apkName(given), want);
  for (const bad of ["app.zip", "../app.apk", "Builds/sub/app.apk", ".app.apk", "a\nb.apk", "", "Builds/", "/etc/x.apk", 7]) assert.equal(apkName(bad), null, String(bad));
  assert.equal(labelFromFile("app-release_1.2.apk"), "app release 1.2");
  assert.equal(shortPrint("a".repeat(64)), "aaaa aaaa aaaa aaaa … aaaa aaaa aaaa aaaa");
  assert.deepEqual([500, 1024, 980 * 1024, 1024 ** 2, 1.25 * 1024 ** 2, 12 * 1024 ** 2, 12.4 * 1024 ** 2, 1024 ** 3].map(buildSize),
    ["500 B", "1 KB", "980 KB", "1 MB", "1.3 MB", "12 MB", "12 MB", "1 GB"]);
});

test("Latest is always a logged build: files nobody logged wait in their own list, the ones that aren't apps last", () => {
  const groups = byPlatform([
    { platform: "android", date: "2026-12-01", createdAt: "2026-12-01T01:00:00Z", n: 1 },
    { platform: "android", date: "2026-12-03", createdAt: "2026-12-03T01:00:00Z", n: 2 },
    { platform: "android", date: "2026-12-03", createdAt: "2026-12-03T05:00:00Z", n: 3 },
    { platform: "android", date: "2026-12-09", createdAt: "2026-12-09T05:00:00Z", n: 5, found: true, now: { state: "ok" } },
    { platform: "android", date: "2026-12-10", createdAt: "2026-12-10T05:00:00Z", n: 6, found: true, now: { state: "not-apk" } },
    { platform: "android", date: "2026-12-04", createdAt: "2026-12-04T05:00:00Z", n: 7, found: true, now: { state: "working" } },
    { platform: "ios", date: "2026-11-01", createdAt: "2026-11-01T00:00:00Z", n: 4 },
  ] as const);
  assert.deepEqual(groups.map((g) => [g.platform, g.latest?.n, g.older.map((o) => o.n), g.found.map((o) => o.n)]),
    [["android", 3, [2, 1], [5, 7, 6]], ["ios", 4, [], []]]);
  // nothing logged yet: no Latest, the files wait to be logged
  const none = byPlatform([{ platform: "android", date: "2026-12-09", createdAt: "x", found: true, now: { state: "ok" } }] as const);
  assert.deepEqual([none[0].latest, none[0].found.length], [null, 1]);
});

test("a QR code is drawn as plain SVG in the page: black on white, no script, the label escaped", () => {
  const q = qrPath("https://os.example.test/share/p/abc#builds")!;
  assert.ok(q.size >= 29 && /^(M\d+ \d+h\d+v1h-\d+z)+$/.test(q.d));
  const svg = qrSvg("https://x.test", `say "<hi>"`);
  assert.match(svg, /^<svg class="qr" viewBox="0 0 \d+ \d+" role="img" aria-label="say &quot;&lt;hi&gt;&quot;"/);
  assert.ok(!/style=|<script|href/i.test(svg));
  assert.equal(qrSvg("", "x"), "");
  assert.equal(qrPath("x".repeat(5000)), null);
});

// ── Against a real server ─────────────────────────────────
let box: Box, srv: ChildProcess, owner: ReturnType<typeof client>, alpha: string, builds: string, ref: string, data: string, copies: string, pause: string;
const apk = (size: number) => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), randomBytes(size)]);
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
let release: Buffer;

async function call(method: string, path: string, { key, body, cookie, headers = {} }: { key?: string; body?: unknown; cookie?: string; headers?: Record<string, string> } = {}) {
  const res = await fetch(box.base + path, {
    method, redirect: "manual", headers: {
      ...(key && { authorization: `Bearer ${key}` }), ...(cookie && { cookie }), ...(body !== undefined && !(body instanceof Uint8Array) && { "content-type": "application/json" }), ...headers,
    },
    body: body === undefined ? undefined : body instanceof Uint8Array ? body as Uint8Array<ArrayBuffer> : JSON.stringify(body),
  });
  const buf = Buffer.from(await res.arrayBuffer());
  const text = buf.toString("utf8");
  let data: any = text;
  if (text && res.headers.get("content-type")?.includes("application/json")) data = JSON.parse(text);
  return { status: res.status, data, buf, headers: res.headers, text };
}
const agent = (method: string, path: string, body?: unknown) => call(method, path, { key: AGENT_KEY, body });
function ok(r: { status: number; data: any }) {
  assert.equal(r.status, 200, r.status === 200 ? undefined : JSON.stringify(r.data).slice(0, 300));
  return r.data;
}
async function postForm(path: string, fields: Record<string, string>) {
  const res = await fetch(box.base + path, {
    method: "POST", redirect: "manual", body: new URLSearchParams(fields).toString(),
    headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" },
  });
  await res.text();
  return { status: res.status, cookie: (res.headers.get("set-cookie") ?? "").split(";")[0] };
}
const owned = (path: string, init: RequestInit = {}) => fetch(box.base + path, { ...init, headers: { cookie: `bwos=${TOKEN}`, ...(init.headers as Record<string, string>) } });
/** Wait for a file the test server writes (its pause point), 10 s at most. */
async function until(path: string) {
  for (let i = 0; i < 400; i++) { if (existsSync(path)) return; await new Promise((go) => setTimeout(go, 25)); }
  throw new Error(`never saw ${path}`);
}
const copyFiles = () => (existsSync(copies) ? readdirSync(copies).filter((n) => n.endsWith(".apk")) : []);

before(async () => {
  box = await sandbox();
  const root = join(box.dir, "Projects");
  alpha = join(root, "Alpha");
  for (const folder of ["Assets", "Docs", "Shared"]) mkdirSync(join(alpha, folder), { recursive: true });
  writeFileSync(join(alpha, "project.json"), JSON.stringify({ name: "Alpha" }));
  writeFileSync(join(box.dir, "outside.apk"), apk(64));
  configure(box, (c) => {
    c.projects = { roots: [{ path: root, kind: "mine" }] };
    c.allowedHosts = ["os.example.test"];
  });
  pause = join(box.dir, "pause");
  srv = await start(box, { BWOS_BUILDS_FILE_MAX: String(FILE_MAX), BWOS_BUILDS_TEST_PAUSE: pause, BWOS_SHARE_STREAMS: "1" });
  owner = client(box);
  builds = join(alpha, "Builds");
  data = join(box.dir, "data");
  copies = join(data, "project-builds-shared");
  ref = "p_" + createHash("sha256").update(alpha).digest("hex").slice(0, 16);
});
after(async () => {
  if (srv) await stop(srv);
  if (box) rmSync(box.dir, { recursive: true, force: true });
});

test("no Builds folder yet: an empty list, nothing fails", async () => {
  const view = ok(await owner.get(OWNER + "/builds"));
  assert.deepEqual([view.builds, view.folder.exists, view.link.url, view.uploadSupported], [[], false, null, process.platform === "linux"]);
  assert.deepEqual(ok(await agent("GET", AGENT + "/builds")).builds, []);
});

test("Builds/: .apk files found by themselves, newest first, with their fingerprints; links, second names, non-apps and big files apart", async () => {
  mkdirSync(builds);
  release = apk(200_000);
  writeFileSync(join(builds, "app-release.apk"), release);
  writeFileSync(join(builds, "not-an-app.apk"), "hello, this isn't a zip");
  writeFileSync(join(builds, "huge.apk"), apk(FILE_MAX + 10));
  writeFileSync(join(builds, "readme.txt"), "notes");
  writeFileSync(join(builds, ".hidden.apk"), apk(10));
  symlinkSync(join(box.dir, "outside.apk"), join(builds, "linked.apk"));
  linkSync(join(box.dir, "outside.apk"), join(builds, "second-name.apk"));
  const view = ok(await owner.get(OWNER + "/builds"));
  assert.equal(view.folder.exists, true);
  const names = view.builds.map((b: any) => b.file).sort();
  assert.deepEqual(names, ["app-release.apk", "huge.apk", "not-an-app.apk"]);
  const app = view.builds.find((b: any) => b.file === "app-release.apk");
  assert.deepEqual([app.found, app.platform, app.label, app.shared, app.now.state, app.now.sha256, app.sha256, app.size],
    [true, "android", "app release", false, "ok", sha(release), sha(release), release.length]);
  assert.match(app.download, new RegExp(`^/os/api/projects/alpha/builds/f-[a-f0-9]{16}/download\\?ref=${ref}$`));
  assert.equal(app.link.kind, "os");
  const notApp = view.builds.find((b: any) => b.file === "not-an-app.apk");
  assert.deepEqual([notApp.now.state, notApp.download, notApp.link], ["not-apk", null, null]);
  // a file over the limit is never read for a fingerprint, and can't be logged
  const huge = view.builds.find((b: any) => b.file === "huge.apk");
  assert.deepEqual([huge.now.state, huge.now.sha256], ["too-big", null]);
  assert.equal((await agent("POST", AGENT + "/builds", { platform: "android", file: "Builds/huge.apk" })).status, 413);
  rmSync(join(builds, "huge.apk"));
  // the same again: the same fingerprint (worked out once per file version)
  assert.equal(ok(await owner.get(OWNER + "/builds")).builds.find((b: any) => b.file === "app-release.apk").now.sha256, sha(release));
});

let androidId = "", iosId = "";
test("agents log builds (never shared), TestFlight links checked, duplicates and non-apps refused", async () => {
  for (const [body, status] of [
    [{ platform: "web" }, 400],
    [{ platform: "android" }, 400],
    [{ platform: "android", file: "Builds/missing.apk" }, 404],
    [{ platform: "android", file: "Builds/not-an-app.apk" }, 400],
    [{ platform: "android", file: "../outside.apk" }, 400],
    [{ platform: "android", file: "Builds/linked.apk" }, 404],
    [{ platform: "android", file: "Builds/app-release.apk", shared: true }, 403],
    [{ platform: "ios", label: "1.0", testflight: "javascript:alert(1)" }, 400],
    [{ platform: "ios", label: "1.0", testflight: "http://testflight.apple.com/join/AbCd1234" }, 400],
    [{ platform: "ios", label: "1.0", testflight: "https://evil.test/join/AbCd1234" }, 400],
    [{ platform: "ios", label: "1.0", testflight: `${TF}?` }, 400],
    [{ platform: "ios", label: "1.0", testflight: `${TF}#` }, 400],
    [{ platform: "ios", label: "1.0", testflight: TF, file: "Builds/app-release.apk" }, 400],
    [{ platform: "ios", testflight: TF }, 400],
    [{ platform: "android", file: "Builds/app-release.apk", date: "2026-02-30" }, 400],
  ] as [unknown, number][]) assert.equal((await agent("POST", AGENT + "/builds", body)).status, status, JSON.stringify(body));
  // the words a person reads: plain, never a field's spelling
  assert.equal((await agent("POST", AGENT + "/builds", { platform: "web" })).data.error, "Choose the platform: Android or iPhone.");
  const a = ok(await agent("POST", AGENT + "/builds", {
    platform: "android", file: "Builds/app-release.apk", label: "1.0 (Build 12)", notes: "<script>alert(1)</script>\nFixed the login screen.‮", date: "2026-12-10", model: "Opus 5.5", effort: "high",
  }));
  androidId = a.id;
  assert.deepEqual([a.file, a.sha256, a.size, a.shared, a.label, a.notes], ["Builds/app-release.apk", sha(release), release.length, false, "1.0 (Build 12)", "<script>alert(1)</script>\nFixed the login screen."]);
  assert.equal(a.copy, undefined, "where a private copy is kept is never told");
  assert.equal((await agent("POST", AGENT + "/builds", { platform: "android", file: "Builds/app-release.apk" })).status, 409);
  const i = ok(await agent("POST", AGENT + "/builds", { platform: "ios", label: "1.0 (Build 12)", testflight: TF, notes: "Same build on iPhone.", date: "2026-12-09" }));
  iosId = i.id;
  assert.equal((await agent("POST", AGENT + "/builds", { platform: "ios", label: "1.0 (build 12)", testflight: TF })).status, 409);
  const list = ok(await agent("GET", AGENT + "/builds"));
  const logged = list.builds.find((b: any) => b.id === androidId);
  assert.deepEqual([logged.logged, logged.file, logged.sha256, logged.fileSha256, logged.fileState, logged.fileChanged, logged.onLink],
    [true, "Builds/app-release.apk", sha(release), sha(release), "ok", false, false]);
  assert.equal(list.link, "off");
  assert.ok(!JSON.stringify(list).includes("/os/api/projects/"), "no OS addresses for agents");
  // the owner's view: the logged one replaces the found one
  const view = ok(await owner.get(OWNER + "/builds"));
  assert.equal(view.builds.filter((b: any) => b.file === "app-release.apk").length, 1);
  // the AI handoff carries the latest of each
  const handoff = ok(await agent("GET", AGENT + "/handoff"));
  assert.deepEqual(handoff.handoff.shelf.builds.map((b: any) => [b.platform, b.label, b.onLink]), [["android", "1.0 (Build 12)", false], ["ios", "1.0 (Build 12)", false]]);
  assert.ok(handoff.markdown.includes("## Latest App Builds"));
  assert.ok(handoff.markdown.includes(`> iPhone\n> 1.0 (Build 12)\n> 2026-12-09\n> <${TF}>\n`));
});

test("the owner's own routes: a key is refused, a page that showed another folder gets nothing", async () => {
  for (const [method, path, body] of [["GET", "/builds"], ["POST", "/builds", { platform: "ios", label: "x", testflight: TF }], ["PATCH", `/builds/${androidId}`, { shared: true }],
    ["DELETE", `/builds/${androidId}`], ["GET", `/builds/${androidId}/download`], ["HEAD", `/builds/${androidId}/download`], ["POST", "/builds/upload?name=x.apk", new Uint8Array(apk(10))]] as [string, string, unknown?][]) {
    assert.equal((await call(method, OWNER + path, { key: AGENT_KEY, body })).status, 403, `${method} ${path}`);
  }
  assert.equal((await owner.patch(`${OWNER}/builds/${androidId}`, { shared: true, projectRef: "p_0000000000000000" })).status, 409);
  assert.equal((await owner.patch(`${OWNER}/builds/${androidId}`, { shared: "yes" })).data.error, "Choose whether it’s shared on the link: on or off.");
});

test("the owner's download: exact bytes and headers, HEAD, a range, If-Range, a non-app refused", async () => {
  const view = ok(await owner.get(OWNER + "/builds"));
  const app = view.builds.find((b: any) => b.id === androidId);
  const res = await owned(app.download);
  const bytes = Buffer.from(await res.arrayBuffer());
  assert.ok(bytes.equals(release));
  assert.equal(res.headers.get("content-type"), "application/vnd.android.package-archive");
  assert.equal(res.headers.get("content-disposition"), `attachment; filename="app-release.apk"; filename*=UTF-8''app-release.apk`);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  const etag = res.headers.get("etag");
  assert.equal(etag, `"sha256-${sha(release)}"`, "its tag is the fingerprint");
  // HEAD: the whole file's headers, a range asked for or not
  for (const headers of [{}, { range: "bytes=10-19" }]) {
    const head = await owned(app.download, { method: "HEAD", headers });
    assert.equal(head.status, 200, JSON.stringify(headers));
    assert.equal(head.headers.get("content-length"), String(release.length));
    assert.equal((await head.arrayBuffer()).byteLength, 0);
  }
  const part = await owned(app.download, { headers: { range: "bytes=10-19" } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), `bytes 10-19/${release.length}`);
  assert.ok(Buffer.from(await part.arrayBuffer()).equals(release.subarray(10, 20)));
  // If-Range: the same tag, the part; another tag (the file changed since), the whole file
  const same = await owned(app.download, { headers: { range: "bytes=0-3", "if-range": etag! } });
  assert.equal(same.status, 206);
  assert.ok(Buffer.from(await same.arrayBuffer()).equals(release.subarray(0, 4)));
  const stale = await owned(app.download, { headers: { range: "bytes=0-3", "if-range": `"sha256-${"0".repeat(64)}"` } });
  assert.equal(stale.status, 200);
  assert.ok(Buffer.from(await stale.arrayBuffer()).equals(release));
  const notApp = ok(await owner.get(OWNER + "/builds")).builds.find((b: any) => b.file === "not-an-app.apk");
  assert.equal((await owner.get(`${OWNER}/builds/${notApp.id}/download`)).status, 404);
  assert.equal((await owner.get(`${OWNER}/builds/${iosId}/download`)).status, 404);
});

test("the owner's upload: into Builds/ under its own name, never over a file, only an Android app file", async () => {
  const up = apk(5_000);
  const first = await owner.raw("POST", `${OWNER}/builds/upload?name=${encodeURIComponent("New Build.apk")}&ref=${ref}`, new Uint8Array(up), { "content-type": "application/vnd.android.package-archive" });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.deepEqual([first.data.file, first.data.size], ["New Build.apk", up.length]);
  assert.equal(statSync(join(builds, "New Build.apk")).mode & 0o777, 0o644);
  const again = await owner.raw("POST", `${OWNER}/builds/upload?name=New%20Build.apk`, new Uint8Array(apk(10)), { "content-type": "application/octet-stream" });
  assert.equal(again.data.file, "New Build (2).apk");
  for (const [name, body] of [["x.apk", Buffer.from("not a zip at all")], ["x.zip", apk(10)], [".x.apk", apk(10)], ["e.apk", Buffer.alloc(0)]] as [string, Buffer][]) {
    const r = await owner.raw("POST", `${OWNER}/builds/upload?name=${encodeURIComponent(name)}`, new Uint8Array(body), { "content-type": "application/octet-stream" });
    assert.equal(r.status, 400, name);
  }
  // a name with folders in it keeps only its last part, as a browser sends it: into Builds/, never above it
  const climb = await owner.raw("POST", `${OWNER}/builds/upload?name=${encodeURIComponent("../../x.apk")}`, new Uint8Array(apk(10)), { "content-type": "application/octet-stream" });
  assert.deepEqual([climb.status, climb.data.file], [200, "x.apk"]);
  assert.ok(existsSync(join(builds, "x.apk")));
  // a long name leaves room for " (500)": every copy of it still a name Builds/ lists
  const long = "L".repeat(300) + ".apk";
  const kept = await owner.raw("POST", `${OWNER}/builds/upload?name=${long}`, new Uint8Array(apk(10)), { "content-type": "application/octet-stream" });
  assert.equal(kept.status, 200);
  assert.ok(kept.data.file.length <= 174 && apkName(kept.data.file.replace(/\.apk$/, " (500).apk")), kept.data.file);
  const second = await owner.raw("POST", `${OWNER}/builds/upload?name=${long}`, new Uint8Array(apk(10)), { "content-type": "application/octet-stream" });
  assert.equal(second.data.file, kept.data.file.replace(/\.apk$/, " (2).apk"));
  assert.ok(ok(await owner.get(OWNER + "/builds")).builds.some((b: any) => b.file === second.data.file), "the second copy is listed");
  // nothing left half-written, nothing outside Builds/
  assert.deepEqual(readdirSync(builds).filter((n) => n.startsWith(".upload")), []);
  assert.ok(!existsSync(join(alpha, "x.apk")));
  const found = ok(await owner.get(OWNER + "/builds")).builds.find((b: any) => b.file === "New Build.apk");
  assert.equal(found.now.sha256, sha(up));
});

test("an upload over the limit is refused, said or sent; one cut off leaves nothing behind", async () => {
  // said: a length over the limit, refused before a byte is kept
  const said = await owner.raw("POST", `${OWNER}/builds/upload?name=said.apk`, new Uint8Array(apk(FILE_MAX + 100)), { "content-type": "application/octet-stream" });
  assert.equal(said.status, 413);
  assert.equal(said.data.error, "Android app files can be up to 1 GB here.");
  // sent: no length said, more bytes than the limit
  const big = apk(FILE_MAX + 100);
  const body = new ReadableStream({ start(c) { for (let at = 0; at < big.length; at += 16_384) c.enqueue(big.subarray(at, at + 16_384)); c.close(); } });
  const sent = await fetch(box.base + `${OWNER}/builds/upload?name=sent.apk`, { method: "POST", body, duplex: "half", headers: { cookie: `bwos=${TOKEN}` } } as RequestInit);
  assert.equal(sent.status, 413);
  await sent.text();
  // cut off: half of what it said it would send, then the connection closes
  await new Promise<void>((done) => {
    const req = request(box.base + `${OWNER}/builds/upload?name=cut.apk`, { method: "POST", headers: { cookie: `bwos=${TOKEN}`, "content-length": "100000" } });
    req.on("error", () => done());
    req.write(apk(40_000), () => setTimeout(() => { req.destroy(); done(); }, 200));
  });
  for (let i = 0; i < 80 && readdirSync(builds).some((n) => n.startsWith(".upload")); i++) await new Promise((go) => setTimeout(go, 25));
  assert.deepEqual(readdirSync(builds).filter((n) => n.startsWith(".upload") || /^(said|sent|cut)/.test(n)), [], "no temp file, no half a build");
  // and the OS takes the next upload as ever (the two places for an upload are free again)
  for (let n = 0; n < 3; n++) assert.equal((await owner.raw("POST", `${OWNER}/builds/upload?name=after.apk`, new Uint8Array(apk(10)), { "content-type": "application/octet-stream" })).status, 200);
});

test("Builds/ is never shared as files: not chosen, not saved, not listed, not opened (share page, bridge, export)", async () => {
  // the share link on, with files; Builds offered as a folder that can't be ticked
  ok(await owner.put(OWNER + "/share", { enabled: true, showFiles: true }));
  const collab = ok(await owner.get(OWNER + "/collab"));
  assert.deepEqual(collab.folderChoices.find((c: any) => c.name === "Builds"), { name: "Builds", blocked: true, why: "Shared as App Builds" });
  for (const name of ["Builds", "builds", "BUILDS"]) assert.equal((await owner.put(OWNER + "/share", { enabled: true, showFiles: true, folders: [name] })).status, 400, name);
  // a selection saved before Builds was reserved (written straight into the store) still shares nothing from it
  const file = join(data, "project-collab.json"), store = JSON.parse(readFileSync(file, "utf8"));
  const scope = store.scopes.find((s: any) => s.share?.project === "alpha");
  scope.share.folders = ["Builds", "Docs"];
  writeFileSync(file, JSON.stringify(store, null, 2));
  writeFileSync(join(alpha, "Docs", "plan.txt"), "the plan");
  const shareView = ok(await owner.get(OWNER + "/collab"));
  assert.deepEqual(shareView.share.folders, ["Docs"]);
  assert.ok(shareView.sharedFiles.some((f: any) => f.path === "Docs/plan.txt"), "a folder ticked as files still works");
  assert.ok(!shareView.sharedFiles.some((f: any) => f.path.toLowerCase().startsWith("builds/")), "the owner's list");
  const token = shareView.share.token, page = "/share/p/" + token;
  const html = await (await fetch(box.base + page)).text();
  assert.ok(!html.includes("app-release.apk") && !html.includes("Builds%2F"), "the share page lists none of Builds/");
  for (const path of [`${page}/files/${encodeURIComponent("Builds/app-release.apk")}`, `${page}/raw/${encodeURIComponent("Builds/app-release.apk")}`, `${page}/files/${encodeURIComponent("builds/app-release.apk")}`]) {
    const r = await fetch(box.base + path, { redirect: "manual" });
    assert.equal(r.status, 404, path);
    assert.ok(!(await r.text()).startsWith("PK"), path);
  }
  // the bridge: a viewer key lists and opens nothing from it
  const { key } = ok(await owner.post(OWNER + "/bridge-keys", { label: "Reviewer", role: "viewer" }));
  const listed = ok(await call("GET", BRIDGE + "/files", { key }));
  assert.ok(!listed.files.some((f: any) => /^builds\//i.test(f.path)) && !listed.folders.includes("Builds"));
  const opened = await call("GET", `${BRIDGE}/files/${encodeURIComponent("Builds/app-release.apk")}`, { key });
  assert.equal(opened.status, 404);
  assert.ok(!opened.buf.subarray(0, 2).equals(Buffer.from("PK")));
  // the static export: no file from Builds/
  const bundle = ok(await owner.get(OWNER + "/share-bundle"));
  assert.ok(!bundle.files.some((f: any) => /^builds\//i.test(f.path)));
  ok(await owner.put(OWNER + "/share", { enabled: false }));
});

test("a store row this can't read never breaks the rest, and is kept as it was", async () => {
  const file = join(data, "project-builds.json"), store = JSON.parse(readFileSync(file, "utf8"));
  const scope = store.scopes.find((s: any) => s.builds.some((b: any) => b.id === androidId));
  const path = scope.path;
  store.scopes.unshift(null, { path: 7 }, { path: "/nowhere", builds: "not a list" });
  scope.builds.push(null, { id: "odd", platform: "android", label: "Odd", file: "../../etc/passwd", shared: true, date: "2026-12-01", createdAt: "x" }, { id: androidId, platform: "ios" });
  writeFileSync(file, JSON.stringify(store, null, 2));
  const view = ok(await owner.get(OWNER + "/builds"));
  assert.ok(view.builds.some((b: any) => b.id === androidId && b.platform === "android"), "the good rows read as ever");
  assert.ok(!view.builds.some((b: any) => b.id === "odd"));
  // a change is saved, and the rows it couldn't read are written back as they were
  ok(await owner.patch(`${OWNER}/builds/${iosId}`, { notes: "Same build on iPhone." }));
  const after = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(after.scopes.filter((s: any) => s === null).length, 1);
  assert.ok(after.scopes.some((s: any) => s?.path === 7) && after.scopes.some((s: any) => s?.path === "/nowhere"));
  assert.ok(after.scopes.find((s: any) => s?.path === path).builds.some((b: any) => b?.id === "odd"));
  // (back as it was, for what follows)
  for (const s of after.scopes) if (s?.path === path) s.builds = s.builds.filter((b: any) => b && b.id !== "odd" && !(b.id === androidId && b.platform === "ios"));
  after.scopes = after.scopes.filter((s: any) => s?.path === path);
  writeFileSync(file, JSON.stringify(after, null, 2));
});

// ── The share page ────────────────────────────────────────
let token = "", page = "";
const getPage = async (cookie = "") => {
  const res = await fetch(box.base + page, { headers: cookie ? { cookie } : {} });
  return { status: res.status, html: await res.text(), headers: res.headers };
};
const download = (cookie = "", headers: Record<string, string> = {}, id = androidId, method = "GET") =>
  fetch(box.base + `${page}/build/${id}`, { method, redirect: "manual", headers: { ...(cookie && { cookie }), ...headers } });

test("shared builds: off until the owner says so; sharing keeps a private copy; the page shows them; no PIN, no download", async () => {
  const share = ok(await owner.put(OWNER + "/share", { enabled: true }));
  token = share.token;
  page = "/share/p/" + token;
  assert.ok(!(await getPage()).html.includes('id="builds"'), "nothing shared yet");
  assert.deepEqual(copyFiles(), []);
  ok(await owner.patch(`${OWNER}/builds/${androidId}`, { shared: true, projectRef: ref }));
  ok(await owner.patch(`${OWNER}/builds/${iosId}`, { shared: true }));
  // the private copy: one file, the exact bytes, private to the OS
  assert.equal(copyFiles().length, 1);
  assert.ok(readFileSync(join(copies, copyFiles()[0])).equals(release));
  assert.equal(statSync(copies).mode & 0o777, 0o700);
  assert.equal(statSync(join(copies, copyFiles()[0])).mode & 0o777, 0o600);
  const view = ok(await owner.get(OWNER + "/builds"));
  const shareUrl = `https://os.example.test${page}#builds`;
  assert.deepEqual([view.link.url, view.link.pin], [shareUrl, false]);
  const a = view.builds.find((b: any) => b.id === androidId);
  assert.deepEqual([a.onLink, a.sharedCopy, a.link], [true, true, { url: shareUrl, kind: "share" }]);
  assert.ok(!JSON.stringify(view).includes(copyFiles()[0]), "where the copy is kept is never told");
  const { status, html, headers } = await getPage();
  assert.equal(status, 200);
  assert.ok(html.includes('id="builds"') && html.includes("App Builds") && html.includes(">Latest<"));
  assert.ok(html.includes("Downloading the Android build needs a collaborator PIN"));
  assert.ok(!html.includes(`/build/${androidId}`), "no download link without a PIN");
  assert.ok(html.includes(`href="${TF}"`) && html.includes("Open TestFlight"));
  assert.ok(html.includes("On Android, allow installing from your browser when asked.") && html.includes("Opens in Apple’s TestFlight app."));
  // release notes as text, never markup; no script anywhere; the QR codes are drawn in the page
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(!/<script/i.test(html));
  // the Android QR code opens the link's own https address at #builds (never one made from the request), the iPhone one TestFlight
  assert.ok(html.includes(qrPath(shareUrl)!.d), "the Android QR code opens this page at #builds, over https");
  assert.ok(!html.includes(qrPath(`${box.base}${page}#builds`)!.d), "never the address the request came in on");
  assert.ok(html.includes(qrPath(TF)!.d), "the iPhone QR code opens TestFlight");
  assert.ok(!html.includes(sha(release)), "no fingerprint for a visitor who can't download it");
  const policy = headers.get("content-security-policy")!;
  assert.match(policy, /img-src 'self'; font-src 'self'/);
  assert.ok(!policy.includes("unsafe-inline"));
  assert.ok(!/ style="/.test(html), "no inline style attribute");
  // a proxy's word can't change the QR code
  const proxied = await (await fetch(box.base + page, { headers: { "x-forwarded-proto": "http", "x-forwarded-host": "evil.test" } })).text();
  assert.ok(proxied.includes(qrPath(shareUrl)!.d) && !proxied.includes("evil.test"));
  // no PIN on the link: the download itself is refused, before anything is opened
  const res = await download();
  assert.equal(res.status, 403);
  assert.ok(!(await res.text()).startsWith("PK"));
});

let cookie = "";
/** The link turned on again (a new link: the old one stays retired) with the PIN, and Robin signed in on it. */
async function relink() {
  const share = ok(await owner.put(OWNER + "/share", { enabled: true, pin: PIN, collaboratorEnabled: true }));
  token = share.token;
  page = "/share/p/" + token;
  cookie = (await postForm(page + "/sign-in", { name: "Robin", pin: PIN })).cookie;
  assert.ok(cookie.startsWith("bwos_share="));
}
test("with a PIN: refused before signing in, the private copy after it; HEAD, ranges and If-Range", async () => {
  ok(await owner.put(OWNER + "/share", { enabled: true, pin: PIN, collaboratorEnabled: true }));
  assert.equal(ok(await owner.get(OWNER + "/builds")).link.pin, true);
  const locked = await getPage();
  assert.ok(locked.html.includes("Sign in with the collaborator PIN on this page to download the Android build."));
  assert.ok(!locked.html.includes(`/build/${androidId}`) && !locked.html.includes(sha(release)));
  const before = await download();
  assert.equal(before.status, 401);
  assert.ok((await before.text()).includes("Enter your name and the collaborator PIN to download the Android build."));
  // a made-up cookie is no sign-in
  assert.equal((await download("bwos_share=e30.AAAA")).status, 401);
  const signIn = await postForm(page + "/sign-in", { name: "Robin", pin: PIN });
  assert.equal(signIn.status, 303);
  cookie = signIn.cookie;
  const open = await getPage(cookie);
  assert.ok(open.html.includes(`href="${page}/build/${androidId}" download>Download for Android`));
  // the fingerprint, folded under Verify download, for a visitor who can download it
  assert.match(open.html, new RegExp(`<details class="build-verify"><summary>Verify download</summary>[\\s\\S]*${sha(release)}`));
  const res = await download(cookie);
  assert.equal(res.status, 200);
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(release));
  assert.equal(res.headers.get("content-type"), "application/vnd.android.package-archive");
  assert.equal(res.headers.get("content-disposition"), `attachment; filename="app-release.apk"; filename*=UTF-8''app-release.apk`);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  assert.equal(res.headers.get("content-length"), String(release.length));
  const etag = res.headers.get("etag")!;
  assert.equal(etag, `"sha256-${sha(release)}"`);
  const part = await download(cookie, { range: "bytes=-100" });
  assert.equal(part.status, 206);
  assert.ok(Buffer.from(await part.arrayBuffer()).equals(release.subarray(release.length - 100)));
  // HEAD: 200 and the whole length, a range or not
  for (const headers of [{}, { range: "bytes=0-9" }]) {
    const head = await download(cookie, headers, androidId, "HEAD");
    assert.equal(head.status, 200, JSON.stringify(headers));
    assert.equal(head.headers.get("content-length"), String(release.length));
    assert.equal((await head.arrayBuffer()).byteLength, 0);
  }
  // If-Range: a tag that isn't this build's gets the whole file, this build's own the part
  const stale = await download(cookie, { range: "bytes=0-9", "if-range": `"sha256-${"1".repeat(64)}"` });
  assert.equal(stale.status, 200);
  assert.ok(Buffer.from(await stale.arrayBuffer()).equals(release));
  const dated = await download(cookie, { range: "bytes=0-9", "if-range": "Wed, 21 Oct 2015 07:28:00 GMT" });
  assert.equal(dated.status, 200);
  await dated.arrayBuffer();
  const fresh = await download(cookie, { range: "bytes=0-9", "if-range": etag });
  assert.equal(fresh.status, 206);
  assert.ok(Buffer.from(await fresh.arrayBuffer()).equals(release.subarray(0, 10)));
  // only shared Android builds: an iPhone build, an unknown id, a path that climbs out
  assert.equal((await download(cookie, {}, iosId)).status, 404);
  assert.equal((await download(cookie, {}, "00000000-0000-0000-0000-000000000000")).status, 404);
  for (const bad of [`${page}/build/..%2f..%2foutside.apk`, `${page}/build/../../outside.apk`, `${page}/build/not-an-id`]) {
    const r = await fetch(box.base + bad, { redirect: "manual", headers: { cookie } });
    assert.notEqual(r.status, 200, bad);
    assert.ok(!(await r.text()).startsWith("PK"), bad);
  }
  assert.equal((await fetch(box.base + `${page}/build/${androidId}`, { method: "POST", headers: { cookie } })).status, 405);
});

test("the share link hands out the copy as shared: a file changed or gone in Builds/ never reaches a visitor", async () => {
  // changed in Builds/ after it was shared: the page and the download stay the copy that was shared
  const replaced = apk(200_000);
  writeFileSync(join(builds, "app-release.apk"), replaced);
  const view = ok(await owner.get(OWNER + "/builds"));
  const a = view.builds.find((b: any) => b.id === androidId);
  assert.deepEqual([a.now.state, a.onLink, a.sharedCopy], ["changed", true, true]);
  const agentView = ok(await agent("GET", AGENT + "/builds")).builds.find((b: any) => b.id === androidId);
  assert.deepEqual([agentView.sha256, agentView.fileSha256, agentView.fileChanged, agentView.onLink], [sha(release), sha(replaced), true, true]);
  const handoff = ok(await agent("GET", AGENT + "/handoff"));
  assert.ok(handoff.markdown.includes("> On the share link\n> The file changed since it was logged\n"));
  assert.ok((await getPage(cookie)).html.includes(`/build/${androidId}`));
  const served = await download(cookie);
  assert.equal(served.status, 200);
  assert.ok(Buffer.from(await served.arrayBuffer()).equals(release), "the copy that was shared, not the file as it is now");
  // gone from Builds/ altogether: the page is drawn from what's saved (nothing is opened for it), and the copy still goes
  renameSync(join(builds, "app-release.apk"), join(box.dir, "app-release.aside"));
  assert.ok((await getPage(cookie)).html.includes(`/build/${androidId}`));
  const still = await download(cookie);
  assert.ok(Buffer.from(await still.arrayBuffer()).equals(release));
  renameSync(join(box.dir, "app-release.aside"), join(builds, "app-release.apk"));
  // the owner takes the file as it is now: a new copy, the old one gone, the new bytes handed out
  const before = copyFiles();
  ok(await owner.patch(`${OWNER}/builds/${androidId}`, { refresh: true }));
  const after = copyFiles();
  assert.equal(after.length, 1);
  assert.notEqual(after[0], before[0]);
  const now = await download(cookie);
  assert.ok(Buffer.from(await now.arrayBuffer()).equals(replaced));
  release = replaced;
});

test("a changed file can't be shared, and a copy that changed is never handed out (409)", async () => {
  // unshared: the copy goes; the file changes; sharing it again is refused until the owner takes the file as it is
  ok(await owner.patch(`${OWNER}/builds/${androidId}`, { shared: false }));
  assert.deepEqual(copyFiles(), []);
  const changed = apk(200_000);
  writeFileSync(join(builds, "app-release.apk"), changed);
  const refused = await owner.patch(`${OWNER}/builds/${androidId}`, { shared: true });
  assert.equal(refused.status, 409);
  assert.equal(refused.data.error, "This file changed since the build was logged. Use the file as it is now first, then share it.");
  assert.deepEqual(copyFiles(), [], "no copy is made of a file that isn't the one logged");
  ok(await owner.patch(`${OWNER}/builds/${androidId}`, { refresh: true }));
  ok(await owner.patch(`${OWNER}/builds/${androidId}`, { shared: true }));
  release = changed;
  // the copy itself changed under the OS (it never should): refused, never sent
  const [name] = copyFiles();
  writeFileSync(join(copies, name), Buffer.concat([release, Buffer.from("more")]), { mode: 0o600 });
  const res = await download(cookie);
  assert.equal(res.status, 409);
  assert.ok(!(await res.text()).startsWith("PK"));
  writeFileSync(join(copies, name), Buffer.from(release.map((b, i) => (i === 100 ? b ^ 1 : b))), { mode: 0o600 });
  const flipped = await download(cookie);
  assert.equal(flipped.status, 409, "a copy of the right size whose bytes changed");
  await flipped.text();
  // shared again from the file: a good copy
  ok(await owner.patch(`${OWNER}/builds/${androidId}`, { shared: false }));
  ok(await owner.patch(`${OWNER}/builds/${androidId}`, { shared: true }));
  const good = await download(cookie);
  assert.ok(Buffer.from(await good.arrayBuffer()).equals(release));
});

test("what changes while a download waits counts: a new PIN, unsharing, the link off (the answer is the link as it is now)", async () => {
  const held = async (change: () => Promise<unknown>) => {
    writeFileSync(pause + ".armed", "");
    const going = download(cookie);
    await until(pause + ".waiting");
    await change();
    writeFileSync(pause, "");
    const res = await going;
    return { status: res.status, text: await res.text() };
  };
  // the PIN changed meanwhile: signed out, nothing sent
  const pin = await held(() => owner.put(OWNER + "/share", { enabled: true, pin: "tide-pool-1357" }));
  assert.equal(pin.status, 401);
  assert.ok(!pin.text.startsWith("PK") && pin.text.includes("Enter your name and the collaborator PIN"));
  const again = await postForm(page + "/sign-in", { name: "Robin", pin: "tide-pool-1357" });
  cookie = again.cookie;
  // unshared meanwhile
  const unshared = await held(() => owner.patch(`${OWNER}/builds/${androidId}`, { shared: false }));
  assert.equal(unshared.status, 404);
  assert.ok(!unshared.text.startsWith("PK"));
  ok(await owner.patch(`${OWNER}/builds/${androidId}`, { shared: true }));
  // the PIN cleared meanwhile: no PIN on the link now
  const cleared = await held(() => owner.put(OWNER + "/share", { enabled: true, clearPin: true }));
  assert.equal(cleared.status, 403);
  ok(await owner.put(OWNER + "/share", { enabled: true, pin: PIN, collaboratorEnabled: true }));
  cookie = (await postForm(page + "/sign-in", { name: "Robin", pin: PIN })).cookie;
  // the link turned off meanwhile: gone (and nothing of the project on the answer)
  const off = await held(() => owner.put(OWNER + "/share", { enabled: false }));
  assert.equal(off.status, 410);
  assert.ok(!off.text.includes("Alpha") && !off.text.startsWith("PK"));
  await relink();
  const fine = await download(cookie);
  assert.equal(fine.status, 200);
  await fine.arrayBuffer();
});

test("a visitor who leaves before the download starts holds no place to stream (the test server has one)", async () => {
  writeFileSync(pause + ".armed", "");
  const stop = new AbortController();
  const leaving = fetch(box.base + `${page}/build/${androidId}`, { signal: stop.signal, headers: { cookie } }).catch(() => null);
  await until(pause + ".waiting");
  stop.abort();
  await leaving;
  await until(pause + ".closed"); // the server has seen the visitor go
  writeFileSync(pause, "");
  rmSync(pause + ".closed", { force: true });
  // the one place is free: the next download is the file, never "busy"
  for (let n = 0; n < 3; n++) {
    const res = await download(cookie);
    assert.equal(res.status, 200, `download ${n + 1}`);
    assert.ok(Buffer.from(await res.arrayBuffer()).equals(release));
  }
});

test("the handoff says a shared build is on the link only while the link is on", async () => {
  ok(await owner.put(OWNER + "/share", { enabled: false }));
  const handoff = ok(await agent("GET", AGENT + "/handoff"));
  // Each build is a quoted block, with its platform and status on separate lines.
  const lines = handoff.markdown.split("\n\n").filter((l: string) => /^> (Android|iPhone)$/m.test(l));
  assert.equal(lines.length, 2);
  assert.ok(lines.every((l: string) => !l.toLowerCase().includes("on the share link")), lines.join("\n"));
  assert.ok(lines.every((l: string) => l.includes("> Shared, but not on the link right now")), lines.join("\n"));
  assert.equal(ok(await agent("GET", AGENT + "/builds")).builds.find((b: any) => b.id === androidId).onLink, false);
  await relink();
});

test("a changed PIN signs everyone out; unsharing takes the card off and the copy away; taking a build off the list keeps its file", async () => {
  ok(await owner.put(OWNER + "/share", { enabled: true, pin: "new-pin-2468" }));
  assert.equal((await download(cookie)).status, 401);
  ok(await owner.patch(`${OWNER}/builds/${androidId}`, { shared: false }));
  ok(await owner.patch(`${OWNER}/builds/${iosId}`, { shared: false }));
  assert.ok(!(await getPage()).html.includes('id="builds"'));
  assert.deepEqual(copyFiles(), []);
  // shared again, then taken off the list: the copy goes, the file stays
  ok(await owner.patch(`${OWNER}/builds/${androidId}`, { shared: true }));
  assert.equal(copyFiles().length, 1);
  assert.equal(ok(await owner.del(`${OWNER}/builds/${androidId}?ref=${ref}`)).ok, true);
  assert.deepEqual(copyFiles(), []);
  assert.ok(existsSync(join(builds, "app-release.apk")));
  // the file is back on the list as found
  assert.ok(ok(await owner.get(OWNER + "/builds")).builds.some((b: any) => b.file === "app-release.apk" && b.found));
  // a found file shared by the owner straight away: logged, copied, on the link
  const shared = ok(await owner.post(OWNER + "/builds", { platform: "android", file: "app-release.apk", label: "1.0 (Build 13)", shared: true, projectRef: ref }));
  assert.equal(shared.shared, true);
  assert.equal(copyFiles().length, 1);
  assert.ok(ok(await owner.get(OWNER + "/builds")).builds.find((b: any) => b.id === shared.id).onLink);
});

test("an agent asking about a folder that went away gets plain words, never a path on the disk", async () => {
  // it went a moment ago and the project list hasn't seen it (a folder that comes or goes changes its root's own time,
  // server/projects.ts, so that's held still here): the project is found, its folder isn't there
  const root = join(box.dir, "Projects"), aside = join(root, "Alpha-away"), then = new Date(1_700_000_000_000);
  utimesSync(root, then, then);
  ok(await agent("GET", AGENT + "/builds"));
  renameSync(alpha, aside);
  utimesSync(root, then, then);
  try {
    for (const [method, body] of [["GET"], ["POST", { platform: "android", file: "Builds/x.apk" }]] as [string, unknown?][]) {
      const r = await agent(method, AGENT + "/builds", body);
      assert.ok(r.status >= 400 && r.status < 500, `${method}: ${r.status}`);
      assert.doesNotMatch(r.text, /\/(tmp|home|var|private)\/|ENOENT|errno|lstat|realpath/, `${method}: ${r.text}`);
    }
  } finally { renameSync(aside, alpha); }
});
