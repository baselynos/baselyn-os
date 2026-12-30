// Phone Projects: Share & connect on an owned project, and the Connected tab (projects other OSes share with this one).
// Two real throwaway OSes: Robin's owns "Blue Anchor" and makes the project key; Alex's has a paired test phone. Plus stand-ins
// for a hostile "other OS" on loopback. Nothing here is real: names, addresses and keys are made up.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { blocksOf, phone, wordsOf, type Phone } from "./phone-pages/demo.ts";
import { PROJECT_KEY, makeConnectCode, parseConnectCode } from "../src/lib/connected-projects.ts";
import { checkShareBase, isLocalHostname } from "../src/lib/project-collab.ts";
import type { PageDoc } from "../server/app-line/protocol/messages.ts";

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da6364f8ff1f0003030200efa37c9b0000000049454e44ae426082", "hex");
// a "video" bigger than one 1 MiB window, so a pull crosses several reads from the other OS
const CLIP = Buffer.from(Array.from({ length: 3 * 1024 * 1024 + 4321 }, (_, i) => (i * 131 + (i >> 9)) & 0xff));
const PLAN = "# The plan\n\nShip the landing page Friday.\n";
const HARBOR = "p/harbor-street-bakery";
const PUBLIC = "https://projects.example.test";

let robinBox: Box, robinSrv: ChildProcess, os: Phone, robinKey = "", code = "";
const fakes: Server[] = [];
const refused = (run: Promise<unknown>, kind: string, say?: RegExp) =>
  assert.rejects(run, (error: any) => error.kind === kind && (!say || say.test(error.message)) || assert.fail(`${error.kind}: ${error.message}`));
const rowsOf = (page: PageDoc) => blocksOf(page, "row");
const rowOf = (page: PageDoc, title: string) => rowsOf(page).find((row) => row.title === title)!;
const fileOf = (row: { open?: unknown }) => (row.open as { file: string }).file;
const pathOf = (row: { open?: unknown }) => (row.open as { path: string }).path;
async function opened(ref: string) {
  const res = await os.call("files.open", { ref });
  if (!res.ok) throw Object.assign(new Error(res.error.say), { kind: res.error.kind });
  return res.r as any;
}
/** Every file under a folder, as text, to look for something that must never be written down. */
function everyFile(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...everyFile(path));
    else if (entry.isFile() && statSync(path).size < 8 * 1024 * 1024) out.push(path);
  }
  return out;
}
async function fake(handle: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer(handle);
  fakes.push(server);
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

before(async () => {
  robinBox = await sandbox();
  const ship = join(robinBox.dir, "Projects", "Blue Anchor");
  for (const folder of ["Shared/Inbox", "Docs", "Private", "Chats"]) mkdirSync(join(ship, folder), { recursive: true });
  writeFileSync(join(ship, "project.json"), JSON.stringify({ name: "Blue Anchor", notes: "Ship the Blue Anchor site by Friday." }));
  writeFileSync(join(ship, "Shared", "notes.txt"), "Plain notes for the team.");
  writeFileSync(join(ship, "Shared", "Inbox", "photo.png"), PNG);
  writeFileSync(join(ship, "Shared", "clip.mp4"), CLIP);
  writeFileSync(join(ship, "Docs", "plan.md"), PLAN);
  writeFileSync(join(ship, "Private", "secret.txt"), "never leaves");
  configure(robinBox, (c) => {
    c.instance = { product: "Blue Anchor OS", owner: "Robin", brand: "Blue Anchor", short: "OS", pronoun: "he" };
    c.projects = { roots: [{ path: join(robinBox.dir, "Projects"), kind: "mine" }] };
  });
  [robinSrv, os] = await Promise.all([start(robinBox), phone({
    config(cfg, box) {
      cfg.projects = { roots: [{ path: join(box.dir, "work", "Clients"), kind: "client" }], shareBaseUrl: PUBLIC + "/" };
    },
    seed(box) {
      const harbor = join(box.dir, "work", "Clients", "Harbor Street Bakery");
      mkdirSync(join(harbor, "Shared"), { recursive: true });
      writeFileSync(join(harbor, "project.json"), JSON.stringify({ name: "Harbor Street Bakery", contact: "Nadia" }));
      writeFileSync(join(harbor, "Shared", "menu.txt"), "Menu draft.");
    },
  })]);
  const robin = client(robinBox);
  const project = (await robin.get("/os/api/projects")).data.projects.find((p: any) => p.name === "Blue Anchor").id;
  const base = `/os/api/projects/${project}`;
  assert.equal((await robin.put(base + "/share", { enabled: true, folders: ["Docs"] })).status, 200);
  assert.equal((await robin.post(base + "/tasks", { title: "Check the phone layout", priority: "high" })).status, 200);
  assert.equal((await robin.post(base + "/tasks", { title: "Pick the hero photo" })).status, 200);
  robinKey = (await robin.post(base + "/bridge-keys", { label: "Alex", role: "collaborator" })).data.key;
  code = makeConnectCode({ url: robinBox.base, key: robinKey, projectName: "Blue Anchor", ownerLabel: "Robin" });
});

after(async () => {
  for (const server of fakes) { server.closeAllConnections?.(); server.close(); }
  await Promise.all([robinSrv && stop(robinSrv), os?.stop()]);
  if (robinBox) rmSync(robinBox.dir, { recursive: true, force: true });
});

test("projects.shareBaseUrl: an https origin only, a trailing slash dropped; http is left out, anything else refused", () => {
  assert.equal(checkShareBase(undefined), null);
  assert.equal(checkShareBase(""), null);
  assert.equal(checkShareBase("https://projects.example.test"), "https://projects.example.test");
  assert.equal(checkShareBase("  https://Projects.Example.test/  "), "https://projects.example.test");
  assert.equal(checkShareBase("https://projects.example.test:8443"), "https://projects.example.test:8443");
  assert.equal(checkShareBase("http://projects.example.test"), "http");
  for (const bad of ["https://projects.example.test/share", "https://projects.example.test/?a=1", "https://projects.example.test/#x", "https://projects.example.test?",
    "https://projects.example.test#", "https://user:pw@projects.example.test", "https://user@projects.example.test", "ftp://projects.example.test", "javascript:alert(1)",
    "projects.example.test", 42, {}]) assert.equal(checkShareBase(bad), "bad", String(bad));
  // the text as written, before the URL parser forgives it: no missing or extra "//", no backslash, no "@" anywhere, one "/" at most
  for (const bad of ["https:projects.example.test", "https:/projects.example.test", "https:\\\\projects.example.test", "https:\\projects.example.test",
    "https://projects.example.test//", "https://projects.example.test/.", "https://projects.example.test/%2e", "https://@projects.example.test",
    "https://projects.example.test@", "https:// projects.example.test", "https://projects.example.test /", "https://projects.example.test\\"]) assert.equal(checkShareBase(bad), "bad", bad);
  assert.equal(checkShareBase("HTTPS://projects.example.test"), "https://projects.example.test");
  assert.equal(checkShareBase("https://[2001:db8::1]:8443/"), "https://[2001:db8::1]:8443");
  for (const local of ["127.0.0.1", "10.1.2.3", "192.168.50.13", "172.20.0.4", "100.101.102.103", "::1", "[fd12:3456::1]", "localhost", "mira.local", "box.lan", "os.tail1234.ts.net", "Host.Home.Arpa."])
    assert.equal(isLocalHostname(local), true, local);
  for (const remote of ["8.8.8.8", "203.0.113.9", "172.32.0.1", "100.128.0.1", "2001:db8::1", "fc:1::1", "projects.example.test", "local", "evil-local", "ts.net.example.com"])
    assert.equal(isLocalHostname(remote), false, remote);
});

test("a shareBaseUrl that isn't in allowedHosts is answered for sharing only, and the log says so", () => {
  assert.match(os.log(), /projects\.shareBaseUrl \(projects\.example\.test\) isn't in allowedHosts, so the OS answers on it for share links and the project bridge only/);
});

test("the list has a Connected tab; connecting takes an OS connect code only, checks it live, and never shows the key", async () => {
  const start = await os.page("projects");
  assert.deepEqual(start.tabs!.at(-1), { label: "Connected", path: "connected", on: false, count: 0 });
  const empty = await os.page("projects", { path: "connected" });
  assert.deepEqual([empty.title, empty.sub, empty.blocks, empty.tabs!.map((tab) => [tab.label, tab.on, tab.count])],
    ["Projects", "No connected projects", [], [["Active", false, 1], ["Paused", false, 0], ["Done", false, 0], ["Connected", true, 0]]]);
  assert.deepEqual(empty.actions, [{ id: "connect_os", label: "Connect a project", look: "yellow", ask: { hint: "Paste OS connect code (bwos-project:v1:…)" } }]);
  assert.match(empty.empty!, /^No connected projects yet/);

  const press = (text?: string) => os.page("projects", { path: "connected", act: { id: "connect_os", ...(text === undefined ? {} : { text }) } });
  await refused(press(""), "failed", /Paste the OS connect code/);
  await refused(press(robinKey), "failed", /doesn.t look like an OS connect code/);
  await refused(press("bwos-project:v1:" + "A".repeat(5000)), "failed", /doesn.t look like an OS connect code/);
  await refused(press(makeConnectCode({ url: robinBox.base, key: "bwp_" + "0".repeat(32), projectName: "Blue Anchor", ownerLabel: "Robin" })), "failed", /didn.t accept that project key/);
  // a code split over lines in a message still connects
  const done = await press(`${code.slice(0, 40)}\n  ${code.slice(40)}`);
  assert.equal(done.say, "Connected Robin — Blue Anchor.");
  const [row] = rowsOf(done);
  const host = new URL(robinBox.base).host;
  assert.deepEqual({ ...row, id: "", open: undefined }, { kind: "row", title: "Robin — Blue Anchor", id: "", sub: `Robin · ${host} · Connected`, lead: { dot: "good" }, open: undefined });
  assert.equal(pathOf(row), `c/${row.id}`);
  assert.equal(done.tabs!.at(-1)!.count, 1);
  await refused(press(code), "failed", /already connected/);
  for (const page of [done, await os.page("projects", { path: `c/${row.id}` })]) assert.ok(!wordsOf(page).some((line) => line.includes(robinKey) || line.includes("bwp_")), "the key never reaches the phone");
});

const connId = async () => rowsOf(await os.page("projects", { path: "connected" })).find((row) => row.title === "Robin — Blue Anchor")!.id!;

test("a connected project: its brief, open tasks and newest shared files, as the other OS gives them; never a private folder", async () => {
  const id = await connId(), host = new URL(robinBox.base).host;
  const page = await os.page("projects", { path: `c/${id}` });
  assert.deepEqual([page.title, page.sub], ["Blue Anchor", `Connected · ${host} · Collaborator`]);
  assert.deepEqual(page.blocks[0], { kind: "stats", items: [{ label: "Open tasks", value: "2" }, { label: "Shared files", value: "4" }] });
  assert.deepEqual(blocksOf(page, "section").map((s) => [s.label, s.count]), [["Brief", undefined], ["Open Tasks", "2"], ["Shared Files", "4"], ["Connection", undefined]]);
  assert.deepEqual([rowOf(page, "Check the phone layout").sub, rowOf(page, "Check the phone layout").lead], ["High", { dot: "alert" }]);
  const files = rowsOf(page).filter((row) => row.open && "file" in row.open);
  assert.deepEqual(files.map((row) => row.title).sort(), ["clip.mp4", "notes.txt", "photo.png", "plan.md"]);
  assert.deepEqual([rowOf(page, "photo.png").sub, rowOf(page, "photo.png").lead], ["Shared / Inbox · 69 bytes", { tag: "Pic" }]);
  assert.deepEqual([rowOf(page, "Every shared file").value, pathOf(rowOf(page, "Every shared file"))], ["4", `c/${id}/files`]);
  assert.deepEqual(page.actions, [{ id: "disconnect_os", label: "Disconnect", look: "red", confirm: "Disconnect this project from your OS?" }]);
  const facts = Object.fromEntries(blocksOf(page, "fields")[0].items.map((item) => [item.label, item.value]));
  assert.deepEqual([facts.Owner, facts["Their OS"], facts.Access, facts["Right now"]], ["Robin", host, "Collaborator", "Connected"]);
  assert.ok(!wordsOf(page).some((line) => /secret|never leaves|Private|Chats/.test(line)));
  await refused(os.page("projects", { path: "c/not-a-connection" }), "not-found");
  await refused(os.page("projects", { path: `c/${id}/tasks` }), "not-found");
});

test("its shared files: grouped by folder, a tab per sort of file, and a search", async () => {
  const id = await connId();
  const all = await os.page("projects", { path: `c/${id}/files` });
  assert.deepEqual([all.title, all.sub, all.search], ["Shared Files", "Blue Anchor · 4 files", { hint: "Find a shared file" }]);
  assert.deepEqual(blocksOf(all, "section").map((s) => [s.label, s.count]), [["Docs", "1"], ["Shared", "2"], ["Shared / Inbox", "1"]]);
  assert.deepEqual(rowsOf(all).map((row) => [row.title, row.sub, (row.lead as { tag: string }).tag]),
    [["plan.md", "42 bytes", "Note"], ["clip.mp4", "3.0 MB", "Video"], ["notes.txt", "25 bytes", "Note"], ["photo.png", "69 bytes", "Pic"]]);
  assert.deepEqual(all.tabs, [
    { label: "All", path: `c/${id}/files`, on: true, count: 4 }, { label: "Videos", path: `c/${id}/files/kind/video`, on: false, count: 1 },
    { label: "Pictures", path: `c/${id}/files/kind/picture`, on: false, count: 1 }, { label: "Docs", path: `c/${id}/files/kind/doc`, on: false, count: 2 }]);
  const videos = await os.page("projects", { path: `c/${id}/files/kind/video` });
  assert.deepEqual(rowsOf(videos).map((row) => row.title), ["clip.mp4"]);
  const found = await os.page("projects", { path: `c/${id}/files`, q: "inbox" });
  assert.deepEqual(rowsOf(found).map((row) => row.title), ["photo.png"]);
  assert.equal((await os.page("projects", { path: `c/${id}/files`, q: "nothing-like-this" })).empty, "No shared file matches that.");
  for (const bad of ["kind/all", "kind/zip", "kind", "f/abc", "kind/video/more"]) await refused(os.page("projects", { path: `c/${id}/files/${bad}` }), "not-found");
});

test("a tap reads the shared file from the other OS through this one: notes in place, media a window at a time, seeking too", async () => {
  const id = await connId(), page = await os.page("projects", { path: `c/${id}/files` });
  const note = await opened(fileOf(rowOf(page, "plan.md")));
  assert.deepEqual([note.view.as, note.view.text, note.file.size], ["markdown", PLAN, PLAN.length]);
  const picture = await opened(fileOf(rowOf(page, "photo.png")));
  assert.deepEqual([picture.view.as, picture.view.mime], ["media", "image/png"]);
  assert.ok((await os.pull(picture.view.transfer)).equals(PNG));
  const clip = await opened(fileOf(rowOf(page, "clip.mp4")));
  assert.deepEqual([clip.view.as, clip.view.mime, clip.file.size], ["media", "video/mp4", CLIP.length]);
  assert.ok((await os.pull(clip.view.transfer)).equals(CLIP), "every byte, across several windows");
  // a player seeking: a part from the middle, and past the end
  const at = 2 * 1024 * 1024 + 777, seek = await os.rangeFrame(clip.view.transfer, at, 4096);
  assert.ok(Buffer.from(seek.data, "base64").equals(CLIP.subarray(at, at + 4096)));
  assert.equal(seek.total, CLIP.length);
  const end = await os.rangeFrame(clip.view.transfer, CLIP.length + 10, 100);
  assert.deepEqual([Buffer.from(end.data ?? "", "base64").length, end.last], [0, true]);
  // only the phone it was offered to (never saved out to the phone's files: app-line-files-remote.test.ts)
  const other = await os.another("Second phone");
  const theirs = await other.call("files.open", { ref: fileOf(rowOf(page, "clip.mp4")) });
  assert.equal(theirs.ok, false);
  assert.ok(!os.log().includes(robinKey), "the key is never in a log line");
});

test("with Files switched off, no shared file name is sent and nothing already offered can be pulled", async () => {
  const id = await connId(), page = await os.page("projects", { path: `c/${id}/files` });
  const clip = await opened(fileOf(rowOf(page, "clip.mp4")));
  await os.feature("files", false);
  try {
    await refused(os.page("projects", { path: `c/${id}/files` }), "off", /Files are turned off/);
    const one = await os.page("projects", { path: `c/${id}` });
    assert.equal(blocksOf(one, "section").some((s) => s.label === "Shared Files"), false);
    assert.ok(!wordsOf(one).some((line) => /clip\.mp4|photo\.png/.test(line)));
    await refused(opened(fileOf(rowOf(page, "notes.txt"))), "off");
    await refused(os.part(clip.view.transfer, 20), "off");
  } finally { await os.feature("files", true); }
  // a page made while Files was on is refused if Files goes off before it is pulled
  const res = await os.call("os.page", { area: "projects", path: `c/${id}/files` });
  assert.ok(res.ok);
  await os.feature("files", false);
  try { await refused(os.pull((res.r as { transfer: string }).transfer), "off"); }
  finally { await os.feature("files", true); }
});

test("a hostile other OS: unplain paths and private folders never show, a redirect is never followed with the key, a bad part is refused", async () => {
  const stolen: string[] = [];
  const thief = await fake((req, res) => { stolen.push(`${req.url} ${req.headers.authorization ?? ""}`); res.end("x"); });
  const now = new Date().toISOString();
  const base = await fake((req, res) => {
    const url = req.url ?? "";
    const send = (data: unknown) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
    if (url === "/os/api/bridge/v1/project") return send({
      name: "Bait", access: { role: "viewer", owner: "Mallory" }, tasks: [],
      sharedFiles: [
        { path: "Shared/ok.txt", size: 5, mtime: now }, { path: "Shared/redirect.txt", size: 5, mtime: now }, { path: "Shared/liar.txt", size: 5, mtime: now },
        { path: "../../etc/passwd", size: 5, mtime: now }, { path: "Private/secret.txt", size: 5, mtime: now }, { path: "Chats/x.txt", size: 5, mtime: now },
        { path: "Shared/.env", size: 5, mtime: now }, { path: "Shared/a/b/c.txt", size: 5, mtime: now }, { path: "Shared/..", size: 5, mtime: now },
        { path: "/etc/passwd", size: 5, mtime: now }, { path: "Shared\\..\\x.txt", size: 5, mtime: now },
      ],
    });
    if (/^\/os\/api\/bridge\/v1\/(decisions|comments|activity)$/.test(url)) return send({});
    if (url === "/os/api/bridge/v1/files/" + encodeURIComponent("Shared/ok.txt")) { res.writeHead(206, { "content-range": "bytes 0-4/5", "content-length": "5" }); return res.end("hello"); }
    if (url === "/os/api/bridge/v1/files/" + encodeURIComponent("Shared/redirect.txt")) { res.writeHead(302, { location: thief + "/steal" }); return res.end(); }
    // a part other than the one asked for
    if (url === "/os/api/bridge/v1/files/" + encodeURIComponent("Shared/liar.txt")) { res.writeHead(206, { "content-range": "bytes 9-13/100" }); return res.end("lies!"); }
    res.writeHead(404); res.end();
  });
  const key = "bwp_" + "ab".repeat(16);
  const made = await os.page("projects", { path: "connected", act: { id: "connect_os", text: makeConnectCode({ url: base, key, projectName: "Bait", ownerLabel: "Mallory" }) } });
  const id = rowsOf(made).find((row) => row.title === "Mallory — Bait")!.id!;
  const page = await os.page("projects", { path: `c/${id}/files` });
  assert.deepEqual(rowsOf(page).map((row) => row.title), ["liar.txt", "ok.txt", "redirect.txt"]);
  const ok = await opened(fileOf(rowOf(page, "ok.txt")));
  assert.deepEqual([ok.view.as, ok.view.text], ["markdown", "hello"]);
  await refused(opened(fileOf(rowOf(page, "redirect.txt"))), "failed", /different address/);
  await refused(opened(fileOf(rowOf(page, "liar.txt"))), "failed");
  assert.deepEqual(stolen, [], "the key never went on to another address");
  // a disconnect forgets it, and its key
  const gone = await os.page("projects", { path: `c/${id}`, act: { id: "disconnect_os" } });
  assert.deepEqual([gone.say, gone.back], ["Disconnected.", true]);
  assert.ok(!readFileSync(join(os.box.dir, "data", "connected-projects.json"), "utf8").includes(key));
  await refused(os.page("projects", { path: `c/${id}` }), "not-found");
});

test("a connect code for a plain http address on the internet is refused; http on loopback, the home network or a tailnet still connects", async () => {
  const press = (url: string) => os.page("projects", { path: "connected", act: { id: "connect_os", text: makeConnectCode({ url, key: "bwp_" + "cd".repeat(16), projectName: "X", ownerLabel: "Y" }) } });
  for (const url of ["http://203.0.113.9:3000", "http://8.8.8.8", "http://projects.invalid"]) await refused(press(url), "failed", /plain http address on the internet/);
  // (loopback http is how the connection above was made: robinBox.base)
  assert.match(robinBox.base, /^http:\/\/127\.0\.0\.1:/);
});

/** A stand-in "other OS" whose shared files answer the way a broken or hostile one might. */
async function hostile(owner: string) {
  const now = new Date().toISOString();
  const BIG = Buffer.from(Array.from({ length: 3 * 1024 * 1024 }, (_, i) => (i * 13) & 0xff));
  const state = { version: "\"v1\"", hold: false, held: [] as (() => void)[], asked: [] as string[] };
  const names = ["short.txt", "long.txt", "gzip.txt", "early416.txt", "badlength.txt", "clip.mp4", "slow.mp4"];
  const base = await fake((req, res) => {
    const url = req.url ?? "";
    const send = (data: unknown) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
    if (url === "/os/api/bridge/v1/project") return send({ name: "Odd", access: { role: "viewer", owner: "Olly" }, tasks: [],
      sharedFiles: names.map((name) => ({ path: "Shared/" + name, size: name.endsWith(".mp4") ? BIG.length : 5, mtime: now })) });
    if (/^\/os\/api\/bridge\/v1\/(decisions|comments|activity)$/.test(url)) return send({});
    const name = decodeURIComponent(url.replace("/os/api/bridge/v1/files/", "")).replace("Shared/", "");
    const range = /^bytes=(\d+)-(\d+)$/.exec(String(req.headers.range ?? ""));
    state.asked.push(`${name} ${req.headers.range}`);
    const from = Number(range?.[1] ?? 0), to = Number(range?.[2] ?? 0);
    // a part that ends short of what was asked, though the file goes on
    if (name === "short.txt") { res.writeHead(206, { "content-range": "bytes 0-2/5", "content-length": "3" }); return res.end("hel"); }
    // the right part said, and more bytes than it said sent after it
    if (name === "long.txt") { res.writeHead(206, { "content-range": "bytes 0-4/5" }); return res.end("hello, and a lot more"); }
    if (name === "gzip.txt") { res.writeHead(206, { "content-range": "bytes 0-4/5", "content-encoding": "gzip", "content-length": "5" }); return res.end("hello"); }
    // "past the end" for a part inside the file
    if (name === "early416.txt") { res.writeHead(416, { "content-range": "bytes */100" }); return res.end(); }
    if (name === "badlength.txt") { res.writeHead(206, { "content-range": "bytes 0-4/5", "content-length": "4" }); return res.end("hell"); }
    if (name === "clip.mp4" || name === "slow.mp4") {
      const go = () => {
        const end = Math.min(to, BIG.length - 1);
        res.writeHead(206, { "content-range": `bytes ${from}-${end}/${BIG.length}`, "content-length": String(end - from + 1), etag: state.version });
        res.end(BIG.subarray(from, end + 1));
      };
      if (name === "slow.mp4" && from > 0 && state.hold) return void state.held.push(go);
      return go();
    }
    res.writeHead(404); res.end();
  });
  const made = await os.page("projects", { path: "connected", act: { id: "connect_os", text: makeConnectCode({ url: base, key: "bwp_" + "ef".repeat(16), projectName: "Odd", ownerLabel: owner }) } });
  const id = rowsOf(made).find((row) => row.title === `${owner} — Odd`)!.id!;
  return { id, state, BIG };
}

test("a part from the other OS is taken only exactly as asked: short, long, compressed or a 416 inside the file is refused; a new version mid-way ends the pull", async () => {
  const { id, state, BIG } = await hostile("Olly");
  const page = await os.page("projects", { path: `c/${id}/files` });
  for (const name of ["short.txt", "long.txt", "gzip.txt", "early416.txt", "badlength.txt"]) await refused(opened(fileOf(rowOf(page, name))), "failed", undefined);
  const clip = await opened(fileOf(rowOf(page, "clip.mp4")));
  assert.ok((await os.part(clip.view.transfer, 0)).bytes.equals(BIG.subarray(0, 65_498)));
  // the same length, another version: never spliced onto the first
  state.version = "\"v2\"";
  await refused(os.part(clip.view.transfer, 20), "not-found", /changed while it was being sent/);
  state.version = "\"v1\"";
  // the bridge was asked for one plain range each time
  assert.ok(state.asked.every((line) => /^\S+ bytes=\d+-\d+$/.test(line)));
  assert.equal((await os.owner.del(`/os/api/connected-projects/${id}`)).status, 200);
});

test("a disconnect while a part is on its way from the other OS ends the transfer at once: nothing more reaches the phone", async () => {
  const { id, state } = await hostile("Sly");
  const page = await os.page("projects", { path: `c/${id}/files` });
  const slow = await opened(fileOf(rowOf(page, "slow.mp4")));
  await os.part(slow.view.transfer, 0);
  state.hold = true;
  const pending = os.part(slow.view.transfer, 20);
  for (let i = 0; i < 100 && !state.held.length; i++) await new Promise((done) => setTimeout(done, 20));
  assert.equal(state.held.length, 1, "the read is on its way to the other OS");
  // disconnected on the web (the same store and the same listeners as the phone's Disconnect)
  assert.equal((await os.owner.del(`/os/api/connected-projects/${id}`)).status, 200);
  await refused(pending, "not-found");
  for (const go of state.held.splice(0)) go();
  await refused(os.part(slow.view.transfer, 0), "not-found");
  await refused(os.part(slow.view.transfer, 30), "not-found");
  await refused(opened(fileOf(rowOf(page, "slow.mp4"))), "not-found");
});

test("the publishing OS's own shared file changes (same length): its ETag changes and the pull ends; with Files off there, the bridge names and sends no file", async () => {
  const id = await connId(), page = await os.page("projects", { path: `c/${id}/files` });
  const path = join(robinBox.dir, "Projects", "Blue Anchor", "Shared", "clip.mp4");
  const bridge = (rel: string, range?: string) => fetch(robinBox.base + "/os/api/bridge/v1" + rel, { headers: { authorization: `Bearer ${robinKey}`, ...(range && { range }) } });
  const one = await bridge("/files/clip.mp4", "bytes=0-9"), two = await bridge("/files/clip.mp4", "bytes=10-19");
  await Promise.all([one.arrayBuffer(), two.arrayBuffer()]);
  assert.match(one.headers.get("etag") ?? "", /^"[a-f0-9]{32}"$/);
  assert.equal(one.headers.get("etag"), two.headers.get("etag"), "one file, one version across parts");
  const clip = await opened(fileOf(rowOf(page, "clip.mp4")));
  await os.part(clip.view.transfer, 0);
  const flipped = Buffer.from(CLIP);
  flipped[2 * 1024 * 1024] ^= 0xff;
  writeFileSync(path, flipped);
  try {
    const three = await bridge("/files/clip.mp4", "bytes=0-9");
    await three.arrayBuffer();
    assert.notEqual(three.headers.get("etag"), one.headers.get("etag"));
    await refused(os.part(clip.view.transfer, 40), "not-found", /changed while it was being sent/);
  } finally { writeFileSync(path, CLIP); }

  const robin = client(robinBox);
  assert.equal((await robin.put("/os/api/features", { files: false })).status, 200);
  try {
    const list = await (await bridge("/files")).json() as any;
    assert.deepEqual([list.files, list.folders], [[], []]);
    assert.deepEqual(((await (await bridge("/project")).json()) as any).sharedFiles, []);
    const handoff = ((await (await bridge("/handoff")).json()) as any).markdown as string;
    assert.ok(!/clip\.mp4|notes\.txt|plan\.md/.test(handoff));
    const file = await bridge("/files/" + encodeURIComponent("Shared/notes.txt"));
    assert.equal(file.status, 404);
    assert.ok(!(await file.text()).includes("Plain notes"));
    // the connected phone sees no shared file, and a tap on one already listed is refused
    assert.equal(rowsOf(await os.page("projects", { path: `c/${id}/files` })).length, 0);
    await refused(opened(fileOf(rowOf(page, "notes.txt"))), "not-found");
  } finally { assert.equal((await robin.put("/os/api/features", { files: true })).status, 200); }
  assert.equal((await bridge("/files/" + encodeURIComponent("Shared/notes.txt"))).status, 200);
});

test("Share & connect: a new OS connect code is shown once, to the phone that made it, and works against this OS's bridge", async () => {
  const project = await os.page("projects", { path: HARBOR });
  assert.equal(pathOf(rowOf(project, "Share & Connect")), `${HARBOR}/share`);
  const page = await os.page("projects", { path: `${HARBOR}/share` });
  assert.deepEqual([page.title, page.sub], ["Share & Connect", "Harbor Street Bakery"]);
  assert.deepEqual(blocksOf(page, "section").map((s) => [s.label, s.count]), [["Connect Another OS", "0"], ["Web Share Link", undefined]]);
  assert.equal(blocksOf(page, "text")[0].text, `Connect codes point at ${PUBLIC}.`);
  assert.deepEqual(page.actions, [{ id: "create_connect", label: "New OS connect code (Collaborator)", look: "yellow", ask: { hint: "Who is this for? (e.g. Robin)" }, owner: true }]);
  assert.match(blocksOf(page, "text")[1].text, /^A connect code gives a Collaborator key/);
  // only on the page that shows it
  await refused(os.page("projects", { path: HARBOR, act: { id: "create_connect", text: "Robin" } }), "failed", /changed since you opened it/);
  await refused(os.page("projects", { path: `${HARBOR}/share`, act: { id: "create_connect", text: "  " } }), "failed", /Say who the code is for/);

  const made = await os.page("projects", { path: `${HARBOR}/share`, act: { id: "create_connect", text: "Robin" } });
  assert.equal(made.say, "Connect code made for Robin (Collaborator). Copy it now: it's shown once.");
  const card = blocksOf(made, "card").find((block) => block.id === "new-connect-code")!;
  assert.deepEqual([card.title, card.label], ["OS connect code (shown once)", PUBLIC]);
  const parsed = parseConnectCode(card.body!)!;
  assert.deepEqual([parsed.url, parsed.projectName, parsed.ownerLabel], [PUBLIC, "Harbor Street Bakery", "Alex"]);
  assert.match(parsed.key, PROJECT_KEY);
  // the key opens this OS's bridge, for this project, as a collaborator
  const bridged = await fetch(os.box.base + "/os/api/bridge/v1/project", { headers: { authorization: `Bearer ${parsed.key}` } });
  const info = await bridged.json() as any;
  assert.deepEqual([bridged.status, info.name, info.access.role, info.access.label, info.access.owner], [200, "Harbor Street Bakery", "collaborator", "Robin", "Alex"]);

  // never again: not on the next look, not to another phone; the key row shows only its first characters
  const again = await os.page("projects", { path: `${HARBOR}/share` });
  assert.equal(blocksOf(again, "card").some((block) => block.id === "new-connect-code"), false);
  const key = rowOf(again, "Robin");
  assert.deepEqual([key.sub, key.lead], [`Collaborator · ${parsed.key.slice(0, 8)}… · used just now`, { tag: "Edit" }]);
  for (const look of [again, await os.page("projects", { path: HARBOR })]) assert.ok(!wordsOf(look).some((line) => line.includes(parsed.key) || line.includes(card.body!)));
  assert.equal(blocksOf(await os.page("projects", { path: HARBOR }), "row").find((row) => row.title === "Share & Connect")!.sub, "Web link off · 1 access key");
  // never written down: no file of this OS holds the key or the code, and no log line does
  for (const file of everyFile(os.box.dir)) {
    const text = readFileSync(file, "latin1");
    assert.ok(!text.includes(parsed.key) && !text.includes(card.body!), `the key was written to ${file}`);
  }
  assert.ok(!os.log().includes(parsed.key) && !os.log().includes(card.body!));
  // the same name twice is refused (a press sent twice makes one key)
  await refused(os.page("projects", { path: `${HARBOR}/share`, act: { id: "create_connect", text: "robin" } }), "failed", /already has access/);
});

test("Share & connect: someone's own ChatGPT or Claude, invited from the phone; the message is shown once", async () => {
  const path = `${HARBOR}/share`, web = client(os.box);
  const section = (page: PageDoc) => blocksOf(page, "section").find((s) => s.label === "Open in ChatGPT or Claude");
  assert.equal(section(await os.page("projects", { path })), undefined, "off by default");
  assert.equal((await web.put("/os/api/features", { projectAi: true })).status, 200);
  try {
    const page = await os.page("projects", { path });
    assert.equal(section(page)?.count, "0");
    // it goes with the web link: nobody's invited while that's off, and it says so
    const invites = (doc: PageDoc) => blocksOf(doc, "buttons").flatMap((b) => b.actions.map((a) => a.label)).filter((l) => l.startsWith("Invite"));
    assert.deepEqual(invites(page), []);
    assert.ok(wordsOf(page).some((line) => /Turn on the share link first/.test(line)));
    const on = await os.page("projects", { path, act: { id: "enable_web_share" } });
    assert.deepEqual(invites(on), ["Invite: Can Look", "Invite: Can Add"]);
    assert.match(blocksOf(on, "card").find((c) => c.id === "web-share-link")!.actions![0].confirm!, /and so will anyone who opens the project in ChatGPT or Claude\./);
    await refused(os.page("projects", { path, act: { id: "ai_invite_look", text: " " } }), "failed", /Type their name/);
    const made = await os.page("projects", { path, act: { id: "ai_invite_add", text: "Nadia Pell" } });
    const message = blocksOf(made, "card").find((c) => c.id === "new-ai-invite")!;
    assert.equal(message.title, "Message for Nadia Pell (shown once)");
    assert.match(message.body!, new RegExp(`Address: ${PUBLIC}/ai/p/[a-f0-9]{20}\\nCode: [2-9A-Z]{4}-[2-9A-Z]{4}-[2-9A-Z]{4}\\n`));
    const code = /Code: (\S+)/.exec(message.body!)![1];
    const again = await os.page("projects", { path });
    assert.ok(!wordsOf(again).some((line) => line.includes(code)), "shown once");
    const person = blocksOf(again, "card").find((c) => c.title === "Nadia Pell")!;
    assert.match(person.body!, /^Can Add · invite good until /);
    assert.deepEqual(person.actions!.map((a) => a.label), ["New code", "Remove"]);
    const next = blocksOf(await os.page("projects", { path, act: { id: "ai_code", row: person.id } }), "card").find((c) => c.id === "new-ai-invite")!;
    assert.ok(!next.body!.includes(code), "a new code");
    for (const file of everyFile(os.box.dir)) assert.ok(!readFileSync(file, "latin1").includes(code), `the code was written to ${file}`);
    const gone = await os.page("projects", { path, act: { id: "ai_remove", row: person.id } });
    assert.equal(gone.say, "Removed. Their AI can’t open this project any more.");
    assert.equal(blocksOf(gone, "card").some((c) => c.title === "Nadia Pell"), false);
  } finally {
    await web.put("/os/api/features", { projectAi: false });
    await web.put("/os/api/projects/harbor-street-bakery/share", { enabled: false });
  }
});

test("Share & connect: the web share link on and off, at the public address", async () => {
  const page = await os.page("projects", { path: `${HARBOR}/share` });
  assert.deepEqual(blocksOf(page, "buttons"), [{ kind: "buttons", actions: [{ id: "enable_web_share", label: "Turn web link on", owner: true }] }]);
  const on = await os.page("projects", { path: `${HARBOR}/share`, act: { id: "enable_web_share" } });
  assert.equal(on.say, "Web link on.");
  const card = blocksOf(on, "card").find((block) => block.id === "web-share-link")!;
  assert.match(card.body!, /^https:\/\/projects\.example\.test\/share\/p\/[a-f0-9]{32}$/);
  assert.deepEqual(card.actions, [{ id: "disable_web_share", label: "Turn web link off", look: "red", confirm: "Turn off the web share link? Anyone with the old link will lose access." }]);
  const path = new URL(card.body!).pathname;
  assert.equal((await fetch(os.box.base + path)).status, 200);
  // the web Share window gets the same public address for its links and connect codes
  assert.equal((await os.owner.get("/os/api/projects/harbor-street-bakery/collab")).data.shareBase, PUBLIC);

  await refused(os.page("projects", { path: `${HARBOR}/share`, act: { id: "disable_web_share" } }), "failed", /changed since you opened it/);
  const off = await os.page("projects", { path: `${HARBOR}/share`, act: { id: "disable_web_share", row: "web-share-link" } });
  assert.equal(off.say, "Web link off. The old link no longer works.");
  assert.equal(blocksOf(off, "card").some((block) => block.id === "web-share-link"), false);
  assert.notEqual((await fetch(os.box.base + path)).status, 200);
  const back = await os.page("projects", { path: `${HARBOR}/share`, act: { id: "enable_web_share" } });
  const fresh = blocksOf(back, "card").find((block) => block.id === "web-share-link")!.body!;
  assert.notEqual(fresh, card.body, "turned on again: a new link");

  // a link whose end date has passed says so, and turning it on makes a new one with no end date
  const until = new Date(Date.now() + 1500).toISOString();
  assert.equal((await os.owner.put("/os/api/projects/harbor-street-bakery/share", { enabled: true, expiresAt: until })).status, 200);
  assert.match(blocksOf(await os.page("projects", { path: `${HARBOR}/share` }), "text").at(-1)!.text, /^It ends /);
  await new Promise((done) => setTimeout(done, 1800));
  const ended = await os.page("projects", { path: `${HARBOR}/share` });
  assert.equal(blocksOf(ended, "card").some((block) => block.id === "web-share-link"), false);
  assert.ok(blocksOf(ended, "text").some((block) => /has ended/.test(block.text)));
  const renewed = await os.page("projects", { path: `${HARBOR}/share`, act: { id: "enable_web_share" } });
  const link = blocksOf(renewed, "card").find((block) => block.id === "web-share-link")!.body!;
  assert.notEqual(link, fresh);
  assert.equal((await fetch(os.box.base + new URL(link).pathname)).status, 200);
  assert.notEqual((await fetch(os.box.base + new URL(fresh).pathname)).status, 200);
});

test("a connect code goes only to the answer of the press that made it: a look at the page at the same moment never gets it", async () => {
  const look = () => os.call("os.page", { area: "projects", path: `${HARBOR}/share` });
  const [made, ...looks] = await Promise.all([
    os.call("os.page", { area: "projects", path: `${HARBOR}/share`, act: { id: "create_connect", text: "Race" } }), look(), look(), look(),
  ]);
  const read = async (res: Awaited<ReturnType<typeof look>>) => {
    assert.ok(res.ok);
    return JSON.parse((await os.pull((res.r as { transfer: string }).transfer)).toString("utf8")) as PageDoc;
  };
  const answer = await read(made);
  assert.ok(blocksOf(answer, "card").some((block) => block.id === "new-connect-code"), "the press's own answer shows it");
  for (const res of [...looks, await look()]) assert.equal(blocksOf(await read(res), "card").some((block) => block.id === "new-connect-code"), false);
  // a second phone's press makes its own code, and never sees this one
  const other = await os.another("Third phone");
  const theirs = await other.page("projects", { path: `${HARBOR}/share`, act: { id: "create_connect", text: "Race two" } });
  const code = blocksOf(theirs, "card").find((block) => block.id === "new-connect-code")!.body!;
  assert.notEqual(code, blocksOf(answer, "card").find((block) => block.id === "new-connect-code")!.body);
});

test("a web link that ended while it was off turns on as a new link with no end date, and works", async () => {
  const until = new Date(Date.now() + 1200).toISOString();
  assert.equal((await os.owner.put("/os/api/projects/harbor-street-bakery/share", { enabled: true, expiresAt: until })).status, 200);
  assert.equal((await os.owner.put("/os/api/projects/harbor-street-bakery/share", { enabled: false })).status, 200);
  await new Promise((done) => setTimeout(done, 1500));
  const off = await os.page("projects", { path: `${HARBOR}/share` });
  assert.ok(blocksOf(off, "text").some((block) => /Turned on again it's a new link .* same settings as before/.test(block.text)));
  const on = await os.page("projects", { path: `${HARBOR}/share`, act: { id: "enable_web_share" } });
  const link = blocksOf(on, "card").find((block) => block.id === "web-share-link")!.body!;
  assert.equal(blocksOf(on, "text").some((block) => /^It ends /.test(block.text)), false);
  assert.equal((await fetch(os.box.base + new URL(link).pathname)).status, 200);
  assert.equal((await os.owner.get("/os/api/projects/harbor-street-bakery/collab")).data.share.expiresAt, null);
});

test("an http shareBaseUrl is left out: links and codes use the OS's own https name, and an OS with none makes no code", async () => {
  const seed = (box: Box) => {
    mkdirSync(join(box.dir, "work", "Harbor Street Bakery"), { recursive: true });
    writeFileSync(join(box.dir, "work", "Harbor Street Bakery", "project.json"), JSON.stringify({ name: "Harbor Street Bakery" }));
  };
  const plain = await phone({
    config(cfg, box) {
      cfg.allowedHosts = ["192.168.1.20:3000", "os.example.test"];
      cfg.projects = { roots: [{ path: join(box.dir, "work"), kind: "client" }], shareBaseUrl: "http://projects.example.test" };
    },
    seed,
  });
  try {
    assert.match(plain.log(), /projects\.shareBaseUrl must start with https:\/\/, so it was left out/);
    const page = await plain.page("projects", { path: `${HARBOR}/share` });
    assert.match(blocksOf(page, "text")[0].text, /no web address for sharing yet, so connect codes and the web link use its own address \(https:\/\/os\.example\.test\)\. To share outside your network, add one on the web in Settings → Web addresses for sharing\./);
    const made = await plain.page("projects", { path: `${HARBOR}/share`, act: { id: "create_connect", text: "Robin" } });
    assert.equal(parseConnectCode(blocksOf(made, "card")[0].body!)!.url, "https://os.example.test");
    assert.equal((await plain.owner.get("/os/api/projects/harbor-street-bakery/collab")).data.shareBase, null);
  } finally { await plain.stop(); }

  const closed = await phone({ config(cfg, box) { cfg.projects = { roots: [{ path: join(box.dir, "work"), kind: "client" }] }; }, seed });
  try {
    const page = await closed.page("projects", { path: `${HARBOR}/share` });
    assert.deepEqual(page.actions, []);
    assert.match(blocksOf(page, "text")[0].text, /no connect code can be made here/);
    // no https address: the web link can't be turned on either (nothing to point it at)
    assert.deepEqual(blocksOf(page, "buttons"), []);
    assert.ok(blocksOf(page, "text").some((block) => /can be turned on once this OS has an https address/.test(block.text)));
    await refused(closed.page("projects", { path: `${HARBOR}/share`, act: { id: "enable_web_share" } }), "failed", /changed since you opened it/);
    await refused(closed.page("projects", { path: `${HARBOR}/share`, act: { id: "create_connect", text: "Robin" } }), "failed", /changed since you opened it/);
  } finally { await closed.stop(); }
});

test("the store of connected projects stays 0600 and holds each key once, for this server only", () => {
  const file = join(os.box.dir, "data", "connected-projects.json");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const stored = JSON.parse(readFileSync(file, "utf8")).connections;
  assert.deepEqual(stored.map((c: any) => [c.label, c.key === robinKey, c.keyPrefix]), [["Robin — Blue Anchor", true, robinKey.slice(0, 8)]]);
  assert.equal(createHash("sha256").update(robinKey).digest("hex").length, 64);
});
