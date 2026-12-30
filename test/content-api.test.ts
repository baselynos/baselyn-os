// End-to-end: the real server, a temp "NAS", and every promise the Content workspace makes about files and access.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { crc32 } from "node:zlib";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, client, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const crcHex = (b: Buffer) => (crc32(b) >>> 0).toString(16);
const state: Record<string, any> = {};

before(async () => { box = await sandbox(); srv = await start(box); api = client(box); });
after(async () => { if (srv) await stop(srv); });

async function waitUpload(id: string) {
  for (let i = 0; i < 100; i++) {
    const r = await api.get(`/os/api/content/uploads/${id}`);
    if (r.data.state !== "verifying" && r.data.state !== "open") return r.data;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("upload never finished");
}
async function upload(pid: string, buf: Buffer, name: string, dest: string, chunk = 256 * 1024) {
  const s = await api.post(`/os/api/content/${pid}/uploads`, { name, size: buf.length, dest });
  assert.equal(s.status, 200, JSON.stringify(s.data));
  let off = s.data.received;
  while (off < buf.length) {
    const part = buf.subarray(off, Math.min(off + chunk, buf.length));
    const r = await api.put(`/os/api/content/uploads/${s.data.id}?offset=${off}`, new Uint8Array(part), { "x-chunk-crc32": crcHex(part) });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    off = r.data.received;
  }
  await api.post(`/os/api/content/uploads/${s.data.id}/complete`);
  return { start: s.data, done: await waitUpload(s.data.id) };
}

test("the app refuses requests without the login cookie; share and agent paths have their own keys", async () => {
  assert.equal((await fetch(`${box.base}/os/api/content`)).status, 403);
  assert.equal((await fetch(`${box.base}/os/api/agent/content`)).status, 403);
  assert.equal((await fetch(`${box.base}/os/api/agent/content`, { headers: { authorization: "Bearer wrong-key-wrong-key-wrong-key" } })).status, 403);
  assert.equal((await fetch(`${box.base}/os/api/content`, { headers: { cookie: `bwos=${TOKEN}` } })).status, 200);
  // an unknown Host header is refused (DNS-rebinding guard also covers share links); fetch can't forge Host, so use http
  const { request } = await import("node:http");
  const status = await new Promise<number>((res, rej) => request({ host: "127.0.0.1", port: box.port, path: `/os/share/${"a".repeat(43)}`, headers: { host: "evil.example" } }, (r) => { r.resume(); res(r.statusCode!); }).on("error", rej).end());
  assert.ok(status === 403 || status === 303, `unknown host → ${status}`); // refused (403) or sent to the login page
});

test("New video project creates one folder with the YouTube Studio layout and starter files", async () => {
  const r = await api.post("/os/api/content", { title: "AI Didn't Replace Me", folder: { mode: "create", rootId: "yt" } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.folderError, null);
  assert.equal(r.data.code, "OP-01");
  assert.equal(r.data.folder, "[1] AI Didn't Replace Me");
  const abs = join(box.yt, r.data.folder);
  for (const f of ["README.md", "01-script/script.md", "00-admin/asset-manifest.csv", "00-admin/production-brief.md", "05-video-clips/raw", "07-exports/final", "08-thumbnail/concepts"]) {
    assert.ok(existsSync(join(abs, f)), f);
  }
  state.p = r.data;
  const d = await api.get(`/os/api/content/${r.data.id}`);
  assert.equal(d.data.folder.abs, abs, "the page shows the real folder path");
  // a second project gets the next number, never the same folder
  const r2 = await api.post("/os/api/content", { title: "Second video", folder: { mode: "create", rootId: "yt" } });
  assert.equal(r2.data.folder, "[2] Second video");
  state.p2 = r2.data;
});

test("an offline NAS root is reported and nothing is created on local disk", async () => {
  const r = await api.post("/os/api/content", { title: "Offline one", folder: { mode: "create", rootId: "offline" } });
  assert.equal(r.status, 200);
  assert.match(r.data.folderError, /offline/);
  assert.equal(r.data.folder, null);
  assert.ok(!existsSync(join(box.dir, "not-mounted")), "offline root must not be recreated");
  const f = await api.post(`/os/api/content/${r.data.id}/folder`, { mode: "create", rootId: "offline" });
  assert.equal(f.status, 503);
});

test("unsafe folder and file paths are refused", async () => {
  const pid = state.p2.id;
  await api.post(`/os/api/content/${pid}/folder`, { mode: "unlink" });
  for (const folder of ["../outside", "a/b", "..", "/etc", ".hidden", "_inbox", ""]) {
    const r = await api.post(`/os/api/content/${pid}/folder`, { mode: "link", rootId: "yt", folder });
    assert.ok([400, 404].includes(r.status), `${folder} → ${r.status}`);
  }
  assert.equal((await api.post(`/os/api/content/${pid}/folder`, { mode: "link", rootId: "nope", folder: "x" })).status, 400);
  // symlink inside the project pointing outside the root
  const outside = join(box.dir, "secret");
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, "passwd.txt"), "secret");
  symlinkSync(outside, join(box.yt, state.p.folder, "escape"));
  const pid1 = state.p.id;
  for (const rel of ["../../../secret/passwd.txt", "escape/passwd.txt", "/etc/passwd"]) {
    const r = await api.post(`/os/api/content/${pid1}/assets/register`, { rel });
    assert.ok([400, 404].includes(r.status), `${rel} → ${r.status} ${JSON.stringify(r.data)}`);
  }
  // relink p2 for later tests
  const re = await api.post(`/os/api/content/${pid}/folder`, { mode: "link", rootId: "yt", folder: "[2] Second video" });
  assert.equal(re.status, 200, JSON.stringify(re.data));
  // one folder can't belong to two projects
  const dup = await api.post("/os/api/content", { title: "Dup", folder: { mode: "link", rootId: "yt", folder: "[2] Second video" } });
  assert.match(dup.data.folderError, /already OP-02/);
});

test("script saves to 01-script/script.md, and an outside edit is never silently overwritten", async () => {
  const pid = state.p.id;
  const d = await api.get(`/os/api/content/${pid}`);
  const text = "# Script\n\nCOLD OPEN\nI used to be the person everybody called for everything.\nThen I started using AI like a coworker.\n\nCTA\nSubscribe for part two.\n";
  const w = await api.put(`/os/api/content/${pid}/script`, { text, baseSha: d.data.script.sha });
  assert.equal(w.status, 200, JSON.stringify(w.data));
  const file = join(box.yt, state.p.folder, "01-script", "script.md");
  assert.equal(readFileSync(file, "utf8"), text);
  state.sha = w.data.sha;
  // Mira edits the file on the NAS
  writeFileSync(file, text.replace("Subscribe", "Hit subscribe"));
  const stale = await api.put(`/os/api/content/${pid}/script`, { text: text + "more", baseSha: state.sha });
  assert.equal(stale.status, 409);
  assert.match(stale.data.current, /Hit subscribe/);
  assert.equal(readFileSync(file, "utf8"), text.replace("Subscribe", "Hit subscribe"), "outside edit kept");
  // "keep mine" overwrites on purpose, with the outside version saved in history
  const forced = await api.put(`/os/api/content/${pid}/script`, { text, baseSha: state.sha, force: true });
  assert.equal(forced.status, 200);
  const revs = await api.get(`/os/api/content/${pid}/script/revisions`);
  const rev = await api.get(`/os/api/content/${pid}/script/revisions/${revs.data[0].id}`);
  assert.match(rev.data.text, /Hit subscribe/);
  state.sha = forced.data.sha;
  state.text = text;
});

test("a note pinned to a passage follows it through outside edits, and a deleted passage is flagged", async () => {
  const pid = state.p.id;
  const quote = "Then I started using AI like a coworker.";
  const start = state.text.indexOf(quote);
  // attach a Library file to the note (stored once, linked)
  writeFileSync(join(box.library, "Inbox", "Bruce", "desk-shot.png"), randomBytes(2000));
  const lib = await api.post(`/os/api/content/${pid}/assets/library`, { path: "Inbox/Bruce/desk-shot.png" });
  assert.equal(lib.status, 200, JSON.stringify(lib.data));
  const c = await api.post(`/os/api/content/${pid}/comments`, { start, end: start + quote.length, body: "show the command center dashboard here", assetIds: [lib.data.id], baseSha: state.sha });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  assert.equal(c.data.quote, quote);
  assert.equal(c.data.assets[0].name, "desk-shot.png");
  state.comment = c.data;
  state.libAsset = lib.data;

  const file = join(box.yt, state.p.folder, "01-script", "script.md");
  writeFileSync(file, "# Script\n\nHOOK\nNew opening line.\n\n" + state.text.slice("# Script\n\n".length));
  let d = await api.get(`/os/api/content/${pid}`);
  let got = d.data.comments.find((x: any) => x.id === c.data.id);
  assert.equal(got.state, "ok");
  assert.equal(d.data.script.text.slice(got.start, got.end), quote);

  writeFileSync(file, "# Script\n\nTotally rewritten.\n");
  d = await api.get(`/os/api/content/${pid}`);
  got = d.data.comments.find((x: any) => x.id === c.data.id);
  assert.equal(got.state, "orphaned");
  assert.equal(got.quote, quote, "keeps the old words so Bruce knows what it was about");

  // reattach to a new passage
  const t = d.data.script.text;
  const s = t.indexOf("Totally rewritten.");
  const re = await api.patch(`/os/api/content/${pid}/comments/${c.data.id}`, { reattach: { start: s, end: s + 18 } });
  assert.equal(re.data.state, "ok");
  assert.equal(re.data.quote, "Totally rewritten.");
  state.sha = d.data.script.sha;
});

test("uploads: chunk checks, interruption survives a server restart, then resume and verify on disk", async () => {
  const pid = state.p.id;
  const clip = randomBytes(700 * 1024 + 3);
  const s = await api.post(`/os/api/content/${pid}/uploads`, { name: "a-roll take 1.mov", size: clip.length, dest: "a-roll" });
  assert.equal(s.status, 200, JSON.stringify(s.data));
  assert.equal(s.data.dest.rel, `${state.p.folder}/05-video-clips/raw/a-roll`);
  const c1 = clip.subarray(0, 256 * 1024);
  // corrupted in transit → refused, nothing written
  const bad = await api.put(`/os/api/content/uploads/${s.data.id}?offset=0`, new Uint8Array(c1), { "x-chunk-crc32": "deadbeef" });
  assert.equal(bad.status, 422);
  const ok = await api.put(`/os/api/content/uploads/${s.data.id}?offset=0`, new Uint8Array(c1), { "x-chunk-crc32": crcHex(c1) });
  assert.equal(ok.data.received, c1.length);
  // wrong offset → told where to resume
  const skip = await api.put(`/os/api/content/uploads/${s.data.id}?offset=999`, new Uint8Array(c1), { "x-chunk-crc32": crcHex(c1) });
  assert.equal(skip.status, 409);
  assert.equal(skip.data.received, c1.length);
  // completing early is refused
  assert.equal((await api.post(`/os/api/content/uploads/${s.data.id}/complete`)).status, 409);

  // the server restarts mid-upload
  await stop(srv);
  srv = await start(box);

  // dropping the same file again resumes the same upload
  const again = await api.post(`/os/api/content/${pid}/uploads`, { name: "a-roll take 1.mov", size: clip.length, dest: "a-roll" });
  assert.equal(again.data.id, s.data.id);
  assert.equal(again.data.resumed, true);
  assert.equal(again.data.received, c1.length);
  let off = again.data.received;
  while (off < clip.length) {
    const part = clip.subarray(off, off + 256 * 1024);
    off = (await api.put(`/os/api/content/uploads/${s.data.id}?offset=${off}`, new Uint8Array(part), { "x-chunk-crc32": crcHex(part) })).data.received;
  }
  await api.post(`/os/api/content/uploads/${s.data.id}/complete`);
  const done = await waitUpload(s.data.id);
  assert.equal(done.state, "done", JSON.stringify(done));
  assert.equal(done.sha256, sha(clip));
  const onDisk = join(box.yt, state.p.folder, "05-video-clips", "raw", "a-roll", "a-roll take 1.mov");
  assert.equal(done.abs, onDisk, "the UI is told the exact path");
  assert.equal(sha(readFileSync(onDisk)), sha(clip), "the bytes on disk are the bytes sent");
  assert.ok(!readdirSync(join(box.yt, state.p.folder, "05-video-clips", "raw", "a-roll")).some((n) => n.endsWith(".part")), "no partial left behind");
  assert.match(readFileSync(join(box.yt, state.p.folder, "00-admin", "asset-manifest.csv"), "utf8"), /05-video-clips\/raw\/a-roll\/a-roll take 1\.mov,uploaded .*sha256/);
  state.clip = clip;
  state.clipAsset = done.assetId;
});

test("duplicates: identical bytes link the existing file; same name with different bytes never overwrites", async () => {
  const pid = state.p.id;
  const same = await upload(pid, state.clip, "a-roll take 1.mov", "a-roll");
  assert.equal(same.done.state, "done");
  assert.equal(same.done.deduped, true);
  assert.equal(same.done.assetId, state.clipAsset);
  assert.equal(same.start.possibleDuplicate.sameSize, true, "the UI warned before uploading");
  const dir = join(box.yt, state.p.folder, "05-video-clips", "raw", "a-roll");
  assert.deepEqual(readdirSync(dir).filter((n) => !n.startsWith(".")), ["a-roll take 1.mov"]);

  const other = randomBytes(1000);
  const diff = await upload(pid, other, "a-roll take 1.mov", "a-roll");
  assert.equal(diff.done.deduped, false);
  assert.match(diff.done.finalRel, /a-roll take 1-1\.mov$/);
  assert.equal(sha(readFileSync(join(dir, "a-roll take 1.mov"))), sha(state.clip), "original untouched");
  assert.equal(sha(readFileSync(join(dir, "a-roll take 1-1.mov"))), sha(other));
});

test("an abandoned upload can be discarded; its partial file is removed", async () => {
  const pid = state.p.id;
  const s = await api.post(`/os/api/content/${pid}/uploads`, { name: "broll.mp4", size: 5000, dest: "b-roll" });
  const part = join(box.yt, state.p.folder, "05-video-clips", "raw", "b-roll", `.bwos-upload-${s.data.id}.part`);
  assert.ok(existsSync(part));
  const r = await api.del(`/os/api/content/uploads/${s.data.id}`);
  assert.equal(r.data.state, "aborted");
  assert.ok(!existsSync(part));
});

test("assets are searchable by the note, the passage, the project and tags", async () => {
  await api.patch(`/os/api/content/assets/${state.clipAsset}`, { tags: ["desk rig", "a-roll"] });
  const byNote = await api.get(`/os/api/content/assets?q=${encodeURIComponent("command center dashboard")}`);
  assert.deepEqual(byNote.data.map((a: any) => a.name), ["desk-shot.png"]);
  assert.equal(byNote.data[0].uses[0].quote, "Totally rewritten.");
  const byPassage = await api.get(`/os/api/content/assets?q=${encodeURIComponent("totally rewritten")}`);
  assert.equal(byPassage.data[0].name, "desk-shot.png");
  const byTag = await api.get(`/os/api/content/assets?q=${encodeURIComponent("desk rig")}`);
  assert.equal(byTag.data[0].id, state.clipAsset);
  const byProject = await api.get(`/os/api/content/assets?q=OP-01&kind=video`);
  assert.ok(byProject.data.every((a: any) => a.kind === "video") && byProject.data.length >= 1);
});

test("needs: real tasks with owner/status/asset; agents only suggest", async () => {
  const pid = state.p.id;
  const n = await api.post(`/os/api/content/${pid}/needs`, { kind: "b-roll", label: "Server rack close-up", owner: "bruce", commentId: state.comment.id });
  assert.equal(n.data.status, "todo");
  assert.equal(n.data.suggestedBy, null);
  const u = await api.patch(`/os/api/content/${pid}/needs/${n.data.id}`, { status: "done", assetId: state.clipAsset });
  assert.equal(u.data.status, "done");
  assert.equal(u.data.asset.id, state.clipAsset);
});

test("editor link: read-only, only this project's chosen files, ZIP, revocation and expiry", async () => {
  const pid = state.p.id;
  // p2 gets its own file — must never be reachable through p1's link
  const p2file = await upload(state.p2.id, randomBytes(500), "other-client.png", "image");
  assert.equal(p2file.done.state, "done");
  const cross = await api.post(`/os/api/content/${pid}/shares`, { assetIds: [p2file.done.assetId] });
  assert.equal(cross.status, 400, "can't share another project's asset");

  const s = await api.post(`/os/api/content/${pid}/shares`, { assetIds: [state.clipAsset, state.libAsset.id], days: 7, note: "Cut to the beats in order." });
  assert.equal(s.status, 200, JSON.stringify(s.data));
  const link = box.base + s.data.path;
  const list = await api.get(`/os/api/content/${pid}`);
  assert.ok(!JSON.stringify(list.data.shares).includes(s.data.path.split("/").pop()), "the token is never listed again");

  const page = await fetch(link); // no cookie
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Cut to the beats in order/);
  assert.match(html, /show the command center dashboard here/);
  assert.match(html, /Totally rewritten/);
  assert.ok(!html.includes("<script"), "no scripts on the share page");
  assert.match(page.headers.get("content-security-policy")!, /default-src 'none'/);
  assert.equal(page.headers.get("referrer-policy"), "no-referrer");

  const f = await fetch(`${link}/file/${state.clipAsset}`);
  assert.equal(f.status, 200);
  assert.equal(sha(Buffer.from(await f.arrayBuffer())), sha(state.clip));
  assert.match(f.headers.get("content-disposition")!, /attachment/);
  assert.equal((await fetch(`${link}/file/${p2file.done.assetId}`)).status, 404, "other project's file");
  assert.equal((await fetch(`${link}/file/..%2F..%2Fetc%2Fpasswd`)).status, 404);
  assert.equal((await fetch(link, { method: "POST" })).status, 405);
  assert.equal((await fetch(`${box.base}/os/share/${"A".repeat(43)}`)).status, 404, "made-up token");
  // the link can't reach the app API
  assert.equal((await fetch(`${box.base}/os/api/content/${pid}`, { headers: { referer: link } })).status, 403);

  const z = await fetch(`${link}/zip`);
  assert.equal(z.status, 200);
  const zbuf = Buffer.from(await z.arrayBuffer());
  assert.equal(zbuf.length, Number(z.headers.get("content-length")));
  const zfile = join(box.dir, "handoff.zip");
  writeFileSync(zfile, zbuf);
  const names = execFileSync("python3", ["-c", "import zipfile,sys;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print('\\n'.join(z.namelist()))", zfile]).toString().trim().split("\n");
  assert.deepEqual(names.sort(), ["edit-notes.md", "media/05-video-clips/raw/a-roll/a-roll take 1.mov", "media/Library/desk-shot.png", "script.md"].sort());

  const r = await api.post(`/os/api/content/shares/${s.data.share.id}/revoke`);
  assert.ok(r.data.revokedAt);
  assert.equal((await fetch(link)).status, 410);
  assert.equal((await fetch(`${link}/file/${state.clipAsset}`)).status, 410);

  const s2 = await api.post(`/os/api/content/${pid}/shares`, { assetIds: [], days: 1 });
  const db = new DatabaseSync(join(box.dir, "data", "content.sqlite"));
  db.prepare("update shares set expires_at = ? where id = ?").run(new Date(Date.now() - 1000).toISOString(), s2.data.share.id);
  db.close();
  assert.equal((await fetch(box.base + s2.data.path)).status, 410);
});

test("agents: create ideas, propose drafts, pin notes by quote, suggest needs — never change status or the script", async () => {
  const pid = state.p.id;
  const agent = (method: string, path: string, body?: unknown) =>
    fetch(`${box.base}/os/api/agent/content${path}`, { method, headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined })
      .then(async (r) => ({ status: r.status, data: await r.json() }));
  const idea = await agent("POST", "/ideas", { url: "https://example.com/post", title: "Outlier: AI agents at home", note: "from the digest" });
  assert.equal(idea.data.createdBy, "mira");
  const view = await agent("GET", `/${pid}`);
  assert.equal(view.status, 200);
  assert.ok(view.data.script.text.includes("Totally rewritten."));
  const note = await agent("POST", `/${pid}/comments`, { quote: "Totally rewritten.", body: "B-roll: typing on the keyboard" });
  assert.equal(note.status, 200, JSON.stringify(note.data));
  assert.equal(note.data.author, "mira");
  const miss = await agent("POST", `/${pid}/comments`, { quote: "words that are not there", body: "x" });
  assert.equal(miss.status, 422);
  const need = await agent("POST", `/${pid}/needs`, { kind: "screen", label: "Screen recording of the dashboard", status: "done" });
  assert.equal(need.data.status, "todo", "agents can't create finished work");
  assert.equal(need.data.suggestedBy, "mira");
  const draft = await agent("POST", `/${pid}/drafts`, { body: "# Script\n\nMira's version.\n", note: "tighter hook" });
  assert.equal(draft.data.state, "proposed");
  assert.equal((await agent("PATCH", `/${pid}`, { status: "published" })).status, 400);
  const upd = await agent("PATCH", `/${pid}`, { nextAction: "Bruce: review Mira's draft" });
  assert.equal(upd.data.nextAction, "Bruce: review Mira's draft");
  // The owner sees it all in "What changed", attributed
  const act = await api.get("/os/api/content/activity");
  assert.ok(act.data.some((a: any) => a.actor === "mira" && a.action === "draft.propose"));
  // the script is untouched until the owner accepts
  const file = join(box.yt, state.p.folder, "01-script", "script.md");
  assert.equal(readFileSync(file, "utf8"), "# Script\n\nTotally rewritten.\n");
  const d = await api.get(`/os/api/content/${pid}`);
  const acc = await api.post(`/os/api/content/${pid}/drafts/${draft.data.id}`, { action: "accept", baseSha: d.data.script.sha });
  assert.equal(acc.data.state, "accepted");
  assert.equal(readFileSync(file, "utf8"), "# Script\n\nMira's version.\n");
});

test("remove: an empty project is deleted and frees its code; one with a folder or work is only archived, then restored", async () => {
  const stray = await api.post("/os/api/content", {});
  assert.equal(stray.data.title, "Untitled");
  assert.equal((await api.get(`/os/api/content/${stray.data.id}`)).data.deletable, true);
  assert.equal((await api.del(`/os/api/content/${stray.data.id}`)).status, 200);
  assert.equal((await api.get(`/os/api/content/${stray.data.id}`)).status, 404);
  const next = await api.post("/os/api/content", { title: "The real next video" });
  assert.equal(next.data.code, stray.data.code, "the deleted project's code goes to the next video");
  await api.del(`/os/api/content/${next.data.id}`);
  // no folder and no files, but words saved on its Details (its brief, a next step, a ship date): never "empty"
  for (const words of [{ fields: { notes: "The story about the ladder." } }, { nextAction: "Call the shop" }, { blocker: "No light" }, { waitingOn: "The client" },
    { fields: { sources: [{ url: "https://example.com/a", title: "" }] } }, { fields: { titles: ["A title idea"] } }, { fields: { shipDate: "2027-01-05" } }]) {
    const written = (await api.post("/os/api/content", { title: "Only words" })).data;
    assert.equal((await api.put(`/os/api/content/${written.id}`, words)).status, 200);
    assert.equal((await api.get(`/os/api/content/${written.id}`)).data.deletable, false, JSON.stringify(words));
    const no = await api.del(`/os/api/content/${written.id}`);
    assert.equal(no.status, 409);
    assert.match(no.data.error, /words on its Details.*archive it instead/);
    // taken out again, it's empty again
    await api.put(`/os/api/content/${written.id}`, { nextAction: "", blocker: "", waitingOn: "", fields: { notes: " ", sources: [], titles: [], shipDate: null } });
    assert.equal((await api.del(`/os/api/content/${written.id}`)).status, 200);
  }
  // a project with a folder (and files) is never deleted — only archived, and nothing on disk changes
  assert.equal((await api.get(`/os/api/content/${state.p2.id}`)).data.deletable, false);
  const refused = await api.del(`/os/api/content/${state.p2.id}`);
  assert.equal(refused.status, 409);
  assert.match(refused.data.error, /a folder.*archive it instead/);
  assert.ok((await api.put(`/os/api/content/${state.p2.id}`, { archived: true })).data.archivedAt);
  assert.ok(!(await api.get("/os/api/content")).data.projects.some((p: any) => p.id === state.p2.id), "archived leaves the list");
  assert.deepEqual((await api.get("/os/api/content/archived")).data.map((p: any) => p.id), [state.p2.id]);
  assert.ok(existsSync(join(box.yt, state.p2.folder)));
  await api.put(`/os/api/content/${state.p2.id}`, { archived: false });
  assert.ok((await api.get("/os/api/content")).data.projects.some((p: any) => p.id === state.p2.id), "restored");
  assert.deepEqual((await api.get("/os/api/content/archived")).data, []);
});

test("everything persists across a restart", async () => {
  await stop(srv);
  srv = await start(box);
  const d = await api.get(`/os/api/content/${state.p.id}`);
  assert.equal(d.data.project.code, "OP-01");
  assert.ok(d.data.comments.length >= 2);
  assert.ok(d.data.needs.length >= 2);
  assert.ok(d.data.assets.some((a: any) => a.id === state.clipAsset && !a.missing));
  const st = await api.get("/os/api/content/storage");
  assert.equal(st.data.roots.find((r: any) => r.id === "offline").mounted, false);
  assert.equal(st.data.roots.find((r: any) => r.id === "yt").mounted, true);
});

test("the old content.json episode list migrates once, with a backup", async () => {
  await stop(srv);
  const b2 = await sandbox();
  mkdirSync(join(b2.dir, "data"), { recursive: true });
  writeFileSync(join(b2.dir, "data", "content.json"), JSON.stringify([
    { id: "op-01", op: "OP-01", title: "AI Didn't Replace Me", stage: "shoot", shipDate: null, outcome: "o", context: "c", constraints: "k", notes: "n", assets: ["OP-01 AI Didnt Replace Me/x.png"], updatedAt: "2026-09-28T07:57:25.998Z" },
    { id: "op-02", op: "OP-02", title: "Tour", stage: "idea", shipDate: "2026-10-05", outcome: "", context: "", constraints: "", notes: "", assets: [], updatedAt: "2026-09-28T10:18:14.498Z" },
  ]));
  const s2 = await start(b2);
  try {
    const c2 = client(b2);
    const l = await c2.get("/os/api/content");
    assert.deepEqual(l.data.projects.map((p: any) => [p.id, p.code, p.status]), [["op-01", "OP-01", "ready-to-record"], ["op-02", "OP-02", "idea"]]);
    assert.equal(l.data.projects[1].fields.shipDate, "2026-10-05");
    assert.ok(readdirSync(join(b2.dir, "data")).some((n) => n.startsWith("content.json.pre-sqlite-")));
    assert.ok(existsSync(join(b2.dir, "data", "content.json")), "original left in place");
  } finally { await stop(s2); }
  srv = await start(box); // for after()
});
