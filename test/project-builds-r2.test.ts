// App builds, review round 2 (Sol, Astra): the private copies' check kept apart from the Builds/ fingerprints, by the
// copy's identity, a copy that didn't match read once; a request waiting on that check holds no descriptor; an upload
// refused part-way gets its answer (Connection: close), never a reset; the OS's private names are never listed, opened or
// taken by an upload; second names are left out before the 500 cap; the owner's download keeps the 1 GB limit and sends
// its fingerprint tag even when nothing's known yet; a refused request leaves no private copy; a refresh and a share at
// once never undo each other; no QR code when every web address for sharing failed its check; and what's shared lasts a
// restart (a copy nobody holds swept, the copy checked again from cold).
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { AGENT_KEY, TOKEN, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { BUILD_LABEL_MAX } from "../src/lib/project-builds.ts";
import { qrPath } from "../src/lib/qr-svg.ts";

const OWNER = "/os/api/projects/alpha";
const AGENT = "/os/api/agent/projects/alpha";
const PIN = "harbor-4821";
const SHARE = "https://share.example.test";
const FILE_MAX = 300_000;

let box: Box, srv: ChildProcess, owner: ReturnType<typeof client>, alpha: string, builds: string, ref: string, data: string, copies: string, pause: string, notes: string;
let env: Record<string, string>;
const apk = (size: number) => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), randomBytes(size)]);
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const foundId = (name: string) => "f-" + sha(Buffer.from(name)).slice(0, 16);
const copyFiles = () => (existsSync(copies) ? readdirSync(copies).filter((n) => n.endsWith(".apk")) : []);
const verifies = () => (existsSync(notes) ? readFileSync(notes, "utf8").split("\n").filter((l) => l === "verify").length : 0);
const sleep = (ms: number) => new Promise((go) => setTimeout(go, ms));
async function until(path: string) {
  for (let i = 0; i < 400; i++) { if (existsSync(path)) return; await sleep(25); }
  throw new Error(`never saw ${path}`);
}
function ok(r: { status: number; data: any }) {
  assert.equal(r.status, 200, r.status === 200 ? undefined : JSON.stringify(r.data).slice(0, 300));
  return r.data;
}
const owned = (path: string, init: RequestInit = {}) => fetch(box.base + path, { ...init, headers: { cookie: `bwos=${TOKEN}`, ...(init.headers as Record<string, string>) } });
const agentPost = async (path: string, body: unknown) => {
  const res = await fetch(box.base + path, { method: "POST", headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => null) };
};

before(async () => {
  box = await sandbox();
  const root = join(box.dir, "Projects");
  alpha = join(root, "Alpha");
  builds = join(alpha, "Builds");
  mkdirSync(builds, { recursive: true });
  writeFileSync(join(alpha, "project.json"), JSON.stringify({ name: "Alpha" }));
  configure(box, (c) => {
    c.projects = { roots: [{ path: root, kind: "mine" }], shareBaseUrl: SHARE };
    c.allowedHosts = ["os.example.test"];
    // one of the OS's own private paths (the crew browser's profile, registered as private at the start) as a name in Builds/
    c.agentBrowser = { profileDir: join(builds, "private.apk") };
  });
  pause = join(box.dir, "pause");
  notes = join(box.dir, "notes");
  env = { BWOS_BUILDS_FILE_MAX: String(FILE_MAX), BWOS_BUILDS_TEST_PAUSE: pause, BWOS_BUILDS_TEST_LOG: notes };
  srv = await start(box, env);
  owner = client(box);
  data = join(box.dir, "data");
  copies = join(data, "project-builds-shared");
  ref = "p_" + createHash("sha256").update(alpha).digest("hex").slice(0, 16);
});
after(async () => {
  if (srv) await stop(srv);
  if (box) rmSync(box.dir, { recursive: true, force: true });
});

let good: Buffer;
test("a name the OS keeps private is never listed, opened or taken by an upload", async () => {
  const secret = apk(500);
  writeFileSync(join(builds, "private.apk"), secret);
  good = apk(50_000);
  writeFileSync(join(builds, "ok.apk"), good);
  const view = ok(await owner.get(OWNER + "/builds"));
  assert.deepEqual(view.builds.map((b: any) => b.file), ["ok.apk"]);
  assert.equal((await agentPost(AGENT + "/builds", { platform: "android", file: "Builds/private.apk" })).status, 404);
  assert.equal((await owned(`${OWNER}/builds/${foundId("private.apk")}/download`)).status, 404);
  const up = await owner.raw("POST", `${OWNER}/builds/upload?name=private.apk&ref=${ref}`, new Uint8Array(apk(10)), { "content-type": "application/octet-stream" });
  assert.equal(up.status, 400, JSON.stringify(up.data));
  assert.ok(readFileSync(join(builds, "private.apk")).equals(secret), "never replaced");
  assert.deepEqual(readdirSync(builds).sort(), ["ok.apk", "private.apk"], "no other name, no temp file left");
});

test("second names of one file are left out before the 500 cap: they never crowd out a real build", async () => {
  const source = join(box.dir, "many.apk");
  writeFileSync(source, apk(100));
  for (let n = 0; n < 501; n++) linkSync(source, join(builds, `l-${String(n).padStart(3, "0")}.apk`));
  const now = Date.now() / 1000;
  utimesSync(source, now, now); // the links are all newer than ok.apk
  utimesSync(join(builds, "ok.apk"), now - 86_400, now - 86_400);
  const view = ok(await owner.get(OWNER + "/builds"));
  assert.deepEqual(view.builds.map((b: any) => b.file), ["ok.apk"]);
  for (const n of readdirSync(builds)) if (n.startsWith("l-")) rmSync(join(builds, n));
});

test("the owner's download: over the limit refused (GET and HEAD); the fingerprint tag sent even from cold", async () => {
  writeFileSync(join(builds, "big.apk"), apk(FILE_MAX + 10));
  for (const method of ["GET", "HEAD"]) {
    const r = await owned(`${OWNER}/builds/${foundId("big.apk")}/download?ref=${ref}`, { method });
    assert.equal(r.status, 413, method);
    await r.arrayBuffer();
  }
  rmSync(join(builds, "big.apk"));
  // a file nobody looked at yet: the HEAD works its fingerprint out and sends it as the tag
  const cold = apk(120_000);
  writeFileSync(join(builds, "cold.apk"), cold);
  const head = await owned(`${OWNER}/builds/${foundId("cold.apk")}/download?ref=${ref}`, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("etag"), `"sha256-${sha(cold)}"`);
  const got = await owned(`${OWNER}/builds/${foundId("cold.apk")}/download?ref=${ref}`);
  assert.equal(got.headers.get("etag"), `"sha256-${sha(cold)}"`);
  assert.ok(Buffer.from(await got.arrayBuffer()).equals(cold));
});

test("a refused request leaves no private copy behind (every field checked before the copy is made)", async () => {
  for (const extra of [{ label: "x".repeat(BUILD_LABEL_MAX + 1) }, { label: 7 }, { date: "2026-02-30" }, { notes: 12 }]) {
    const r = await owner.post(OWNER + "/builds", { platform: "android", file: "ok.apk", shared: true, projectRef: ref, ...extra });
    assert.equal(r.status, 400, JSON.stringify(extra));
    assert.deepEqual(copyFiles(), [], JSON.stringify(extra));
  }
  assert.deepEqual(readdirSync(copies).filter((n) => n.startsWith(".copy-")), [], "no half-made copy either");
});

/** An upload that sends on and on while the server refuses it: the answer as it arrives. */
function sendOn(name: string, first: Buffer, chunk: () => Buffer): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolve, reject) => {
    let done = false;
    const req = request(box.base + `${OWNER}/builds/upload?name=${name}&ref=${ref}`, { method: "POST", headers: { cookie: `bwos=${TOKEN}`, "content-type": "application/octet-stream" } });
    req.on("response", (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (body += c));
      res.on("end", () => { done = true; clearInterval(timer); resolve({ status: res.statusCode!, headers: res.headers, body }); req.destroy(); });
      res.on("error", (e) => { if (!done) reject(e); });
    });
    req.on("error", (e) => { if (!done) { clearInterval(timer); reject(e); } });
    req.write(first);
    const timer = setInterval(() => { if (!done && !req.destroyed) req.write(chunk()); }, 5);
  });
}
test("an upload refused part-way gets its answer, with Connection: close, never a reset", async () => {
  for (let round = 0; round < 3; round++) {
    const notApp = await sendOn("bad.apk", Buffer.from("this is not a zip at all".repeat(1000)), () => randomBytes(16_384));
    assert.equal(notApp.status, 400);
    assert.equal(notApp.headers.connection, "close");
    assert.deepEqual(JSON.parse(notApp.body), { error: "That file isn’t an Android app file (.apk)." });
    const tooBig = await sendOn("big.apk", apk(16_000), () => randomBytes(16_384));
    assert.equal(tooBig.status, 413);
    assert.equal(tooBig.headers.connection, "close");
    assert.deepEqual(JSON.parse(tooBig.body), { error: "Android app files can be up to 1 GB here." });
  }
  for (let i = 0; i < 80 && readdirSync(builds).some((n) => n.startsWith(".upload")); i++) await sleep(25);
  assert.deepEqual(readdirSync(builds).filter((n) => n.startsWith(".upload") || n.startsWith("bad") || n.startsWith("big")), []);
  // and the next upload goes as ever
  const next = await owner.raw("POST", `${OWNER}/builds/upload?name=next.apk&ref=${ref}`, new Uint8Array(apk(10)), { "content-type": "application/octet-stream" });
  assert.equal(next.status, 200);
  rmSync(join(builds, "next.apk"));
});

let buildId = "";
test("a refresh and a share at once never undo each other: the share stands, with its copy", async () => {
  buildId = ok(await owner.post(OWNER + "/builds", { platform: "android", file: "ok.apk", label: "1.0", projectRef: ref })).id;
  good = apk(60_000);
  writeFileSync(join(builds, "ok.apk"), good);
  writeFileSync(pause + ".refresh.armed", "");
  const refresh = owner.patch(`${OWNER}/builds/${buildId}`, { refresh: true, projectRef: ref });
  await until(pause + ".refresh.waiting");
  const share = owner.patch(`${OWNER}/builds/${buildId}`, { shared: true, projectRef: ref });
  await sleep(300);
  writeFileSync(pause + ".refresh", "");
  const [r, s] = await Promise.all([refresh, share]);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(s.status, 200, JSON.stringify(s.data));
  const b = ok(await owner.get(OWNER + "/builds")).builds.find((x: any) => x.id === buildId);
  assert.deepEqual([b.shared, b.sharedCopy, b.sha256], [true, true, sha(good)]);
  assert.equal(copyFiles().length, 1);
  assert.ok(readFileSync(join(copies, copyFiles()[0])).equals(good));
});

let page = "", cookie = "";
const download = (method = "GET", headers: Record<string, string> = {}) => fetch(box.base + `${page}/build/${buildId}`, { method, headers: { cookie, ...headers } });
async function serverCopyFds() {
  const dir = `/proc/${srv.pid}/fd`;
  let n = 0;
  for (const fd of readdirSync(dir)) { try { if (readlinkSync(join(dir, fd)).startsWith(copies)) n++; } catch { /* closed meanwhile */ } }
  return n;
}
test("a copy that doesn't match is read once and refused at once after; a request waiting on a check holds no descriptor", async () => {
  const share = ok(await owner.put(OWNER + "/share", { enabled: true, pin: PIN, collaboratorEnabled: true }));
  page = "/share/p/" + share.token;
  const signIn = await fetch(box.base + page + "/sign-in", {
    method: "POST", redirect: "manual", body: new URLSearchParams({ name: "Robin", pin: PIN }).toString(),
    headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" },
  });
  await signIn.text();
  cookie = (signIn.headers.get("set-cookie") ?? "").split(";")[0];
  // checked when it was made: the first download reads nothing again
  const start = verifies();
  const first = await download();
  assert.equal(first.status, 200);
  assert.ok(Buffer.from(await first.arrayBuffer()).equals(good));
  assert.equal(verifies(), start);
  // the copy's bytes changed under the OS (same size): read once, then refused at once, a HEAD too
  const [name] = copyFiles();
  writeFileSync(join(copies, name), Buffer.from(good.map((b, i) => (i === 500 ? b ^ 1 : b))), { mode: 0o600 });
  for (const method of ["GET", "GET", "HEAD", "GET"]) {
    const r = await download(method);
    assert.equal(r.status, 409, method);
    await r.arrayBuffer();
  }
  assert.equal(verifies(), start + 1, "an unchanged bad copy is read once");
  // the right bytes again, a new version of the file: read once more, then served
  writeFileSync(join(copies, name), good, { mode: 0o600 });
  writeFileSync(pause + ".verify.armed", "");
  const heads = Array.from({ length: 20 }, () => download("HEAD"));
  await until(pause + ".verify.waiting");
  await sleep(200);
  assert.ok((await serverCopyFds()) <= 1, "requests waiting on the check hold no descriptor of the copy");
  writeFileSync(pause + ".verify", "");
  for (const r of await Promise.all(heads)) {
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-length"), String(good.length));
    assert.equal(r.headers.get("etag"), `"sha256-${sha(good)}"`);
  }
  assert.equal(verifies(), start + 2, "twenty at once: one read");
  const served = await download();
  assert.ok(Buffer.from(await served.arrayBuffer()).equals(good));
  // (the last bytes arrive a moment before the server has let go of the copy)
  for (const end = Date.now() + 5000; Date.now() < end && (await serverCopyFds());) await sleep(50);
  assert.equal(await serverCopyFds(), 0);
});

test("every web address for sharing failed its check: no share link or QR code for a build, never the OS's own name instead", async () => {
  const shareUrl = `${SHARE}${page}#builds`;
  const view = ok(await owner.get(OWNER + "/builds"));
  const b = view.builds.find((x: any) => x.id === buildId);
  assert.deepEqual([b.onLink, b.link, view.link.blocked], [true, { url: shareUrl, kind: "share" }, null]);
  assert.ok((await (await fetch(box.base + page, { headers: { cookie } })).text()).includes(qrPath(shareUrl)!.d));
  const status = join(data, "share-addresses.json");
  writeFileSync(status, JSON.stringify({ status: { "share.example.test": { state: "unreachable", at: new Date().toISOString(), why: "No answer." } } }), { mode: 0o600 });
  try {
    const failed = ok(await owner.get(OWNER + "/builds"));
    const f = failed.builds.find((x: any) => x.id === buildId);
    assert.equal(f.link, null, "no link, so no QR code");
    assert.equal(f.onLink, true);
    assert.ok(failed.link.blocked);
    const html = await (await fetch(box.base + page, { headers: { cookie } })).text();
    assert.ok(html.includes('id="builds"'), "the card is still there");
    assert.ok(!html.includes(qrPath(shareUrl)!.d), "not the failed address");
    assert.ok(!html.includes(qrPath(`https://os.example.test${page}#builds`)!.d), "never the OS's own name instead");
    assert.ok(!html.includes(qrPath(`${box.base}${page}#builds`)!.d));
  } finally { rmSync(status, { force: true }); }
  assert.ok((await (await fetch(box.base + page, { headers: { cookie } })).text()).includes(qrPath(shareUrl)!.d), "back once it passes");
});

test("after a restart: the build still shared, a copy nobody holds swept, the copy checked again from cold and served", async () => {
  const held = copyFiles();
  assert.equal(held.length, 1);
  const orphan = `${randomUUID()}.apk`, half = `.copy-${randomUUID()}.part`;
  writeFileSync(join(copies, orphan), apk(100), { mode: 0o600 });
  writeFileSync(join(copies, half), apk(100), { mode: 0o600 });
  await stop(srv);
  srv = await start(box, env);
  assert.deepEqual(readdirSync(copies).sort(), held, "only the copy a build holds is left");
  const b = ok(await owner.get(OWNER + "/builds")).builds.find((x: any) => x.id === buildId);
  assert.deepEqual([b.shared, b.sharedCopy, b.onLink], [true, true, true]);
  const start2 = verifies();
  const r = await download();
  assert.equal(r.status, 200);
  assert.ok(Buffer.from(await r.arrayBuffer()).equals(good));
  assert.equal(verifies(), start2 + 1, "checked once, from cold");
  const again = await download();
  await again.arrayBuffer();
  assert.equal(verifies(), start2 + 1);
});
