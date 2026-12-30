// A NAS that stops answering, or answers with errors (2026-12-26 review). The OS has one thread, and Node four more for
// every file it reads: neither may be left waiting on a share. What was last known stays on screen, said to be offline;
// nothing turns into an owner with no projects; and it all comes back by itself. test/hung-disk.mjs is the bad share.
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, type ChildProcess } from "node:child_process";
import { closeSync, constants, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_KEY, client, sandbox, start, stop, TOKEN, useSandbox, type Box } from "./helpers.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, biz: string, ctl: string;
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const set = (what: string) => writeFileSync(join(ctl, what), "");
/** The share answers again: whoever waits on the pipe is let go, until nobody does. */
async function letGo() {
  rmSync(join(ctl, "hang"), { force: true }); rmSync(join(ctl, "broken"), { force: true });
  for (let quiet = 0; quiet < 10;) {
    try { closeSync(openSync(join(ctl, "pipe"), constants.O_WRONLY | constants.O_NONBLOCK)); quiet = 0; } catch { quiet++; }
    await new Promise((r) => setTimeout(r, 15));
  }
}
const PROJECTS = 4;
before(async () => {
  box = await sandbox();
  biz = join(box.dir, "nas", "20 - Business"); ctl = join(box.dir, "ctl");
  mkdirSync(ctl); execFileSync("mkfifo", [join(ctl, "pipe")]);
  for (let p = 0; p < PROJECTS; p++) for (const [at, body] of [["Docs/plan.md", "x"], ["Assets/Images/one.png", png], ["project.json", JSON.stringify({ name: `Venture ${p}`, kind: "mine" })]] as const) {
    mkdirSync(join(biz, `Venture ${p}`, at, ".."), { recursive: true });
    writeFileSync(join(biz, `Venture ${p}`, at), body);
  }
  const cfg = JSON.parse(readFileSync(join(box.dir, "config.json"), "utf8"));
  cfg.projects = { roots: [{ path: biz, kind: "mine" }] };
  writeFileSync(join(box.dir, "config.json"), JSON.stringify(cfg));
  srv = await start(box, { NODE_OPTIONS: `--import ${join(import.meta.dirname, "hung-disk.mjs")}`, HUNG_UNDER: biz, HUNG_CTL: ctl });
  api = client(box);
  await known();
});
afterEach(letGo);
after(async () => { if (srv) await stop(srv); if (box) rmSync(box.dir, { recursive: true, force: true }); });

type List = { roots: { online: boolean }[]; projects: { id: string; counts: { docs: number; assets: number; counting?: boolean } }[] };
/** An answer within `ms`, or the words that it never came. */
const within = <T>(work: Promise<T>, ms: number, what: string) => Promise.race([work, new Promise<never>((_, no) => setTimeout(() => no(new Error(`${what}: no answer in ${ms} ms`)), ms).unref())]);
const list = async (q = "", ms = 20_000) => (await within(api.get(`/os/api/projects${q}`), ms, `projects${q}`)).data as List;
const said = (l: List) => [l.roots[0].online, ...l.projects.map((p) => [p.id, p.counts.docs, p.counts.assets])];
const WHOLE = Array.from({ length: PROJECTS }, (_, i) => [`venture-${i}`, 1, 1]);
/** Everything read and counted, and the tree known. */
async function known() {
  assert.deepEqual(said(await list("?fresh=1")), [true, ...WHOLE]);
  assert.equal((await api.get("/os/api/library/tree")).data.projects.length, PROJECTS);
}
/** The longest the smallest page was kept waiting while `work` went on. */
async function held(work: () => Promise<unknown>) {
  let on = true, worst = 0;
  const watch = (async () => { while (on) { const t = performance.now(); await within(fetch(`${box.base}/os/login`).then((r) => r.text()), 4000, "/os/login"); worst = Math.max(worst, performance.now() - t); await new Promise((r) => setTimeout(r, 5)); } })();
  try { await work(); } finally { on = false; }
  await watch;
  return worst;
}

test("a share that can't be listed is offline, with what was there last; never online with no projects", async () => {
  set("broken");
  for (const q of ["?fresh=1", ""]) assert.deepEqual(said(await list(q)), [false, ...WHOLE], q);
  // and an agent asking is told the same (the agent bridge)
  const bridge = await (await fetch(`${box.base}/os/api/agent/projects`, { headers: { authorization: `Bearer ${AGENT_KEY}` } })).json() as List;
  assert.deepEqual([bridge.roots.map((r) => r.online), bridge.projects.length], [[false], PROJECTS]);
  await letGo();
  assert.deepEqual(said(await list("?fresh=1")), [true, ...WHOLE]);
});

test("a share that stops answering holds nobody up, and a fresh ask still gets its answer", async () => {
  set("hang");
  const worst = await held(async () => {
    const [fresh, plain] = await Promise.all([list("?fresh=1"), list("")]);
    for (const l of [fresh, plain]) assert.deepEqual(said(l), [false, ...WHOLE]);
    // once it's known, every ask is quick, whatever it's about
    const t = performance.now();
    const asks = await within(Promise.all(["projects?fresh=1", "library/tree", "library/list?folder=~venture-1&recursive=1", "library/list?folder=~&recursive=1&projects=venture-1,venture-2", "library/thumb?path=~venture-1/Images/one.png&w=80",
      "library/file?path=~venture-1/Images/one.png", "projects/venture-1", "projects/venture-1/area/docs", "projects/venture-1/latest"].map(async (p) => [p, await api.get(`/os/api/${p}`)] as const)), 6000, "asks while it's away");
    assert.ok(performance.now() - t < 3000, `they took ${Math.round(performance.now() - t)} ms`);
    for (const [p, r] of asks) {
      if (/^projects(\?|\/venture-1$)|tree/.test(p)) assert.equal(r.status, 200, `${p}: ${JSON.stringify(r.data)}`);
      else { assert.equal(r.status, 503, p); assert.match(r.data.error, /isn.t (answering|reachable)/, p); }
    }
    const tree = asks[1][1].data;
    assert.deepEqual([tree.projectsOffline, tree.projects.map((p: any) => p.count)], [["20 - Business"], WHOLE.map(() => 1)], "the tree as it was, said to be offline");
    // the Library is another shared folder, and it answers: a save into it goes through
    const kept = await within(fetch(`${box.base}/os/api/library/upload?folder=Inbox&name=kept.txt`, { method: "POST", headers: { cookie: `bwos=${TOKEN}` }, body: "x" }), 3000, "a save to the healthy one");
    assert.equal(kept.status, 200);
    // nor does a save wait on it: it's told so
    assert.equal((await within(api.post("/os/api/projects", { name: "New One", kind: "mine" }), 3000, "a new project")).status, 503);
    // and the OS's other files are still read (Node has four threads for all of them)
    for (let i = 0; i < 8; i++) await within(api.get("/os/api/library/list?folder=~venture-2&recursive=1").then(() => api.get("/os/api/skills")), 3000, "other files");
  });
  assert.ok(worst < 700, `/os/login waited ${Math.round(worst)} ms`);
  await letGo();
  assert.ok(!existsSync(join(biz, "New One")));
  assert.deepEqual(said(await list("?fresh=1")), [true, ...WHOLE], "back by itself");
  const file = await fetch(`${box.base}/os/api/library/file?path=${encodeURIComponent("~venture-1/Images/one.png")}`, { headers: { cookie: `bwos=${TOKEN}` } });
  assert.deepEqual([file.status, Buffer.from(await file.arrayBuffer()).equals(png)], [200, true], "a file is sent whole");
});

test("each shared folder has its own line: a stuck one holds two of Node's file threads at most, and never keeps the others from being read", async () => {
  const own = await sandbox(), clock = Date.now;
  try {
    const cfg = JSON.parse(readFileSync(join(own.dir, "config.json"), "utf8")), [mine, theirs] = ["Mine", "Theirs"].map((n) => join(own.dir, "nas", n));
    for (const d of [mine, theirs]) mkdirSync(d, { recursive: true });
    cfg.projects = { roots: [{ path: mine, kind: "mine" }, { path: theirs, kind: "client" }] };
    writeFileSync(join(own.dir, "config.json"), JSON.stringify(cfg));
    useSandbox(own);
    const share = await import("../server/share-fs.ts"), library = await import("../server/library.ts"), { open: openAside, readFile } = await import("node:fs/promises");
    const pipe = join(ctl, "pipe"), at = join(library.writableFolder("Inbox").abs, "x.png");
    assert.ok(share.shared(at) && !share.shared(join(own.dir, "elsewhere", "x")));
    let out = 0;
    const stuck = () => { out++; return openAside(pipe, "r"); }; // (nobody writes to it: it keeps its thread)
    const ask = (dir: string) => share.onShare(stuck, { at: join(dir, "x"), ms: 150, tidy: (h) => void h.close() }).then(() => "answered", (e) => e.code);
    assert.deepEqual([...new Set(await within(Promise.all(Array.from({ length: 12 }, () => ask(mine))), 3000, "twelve asks"))], [503]);
    /** The stuck one is refused at once; the Library and the other root answer, and take a save. */
    const others = async (when: string) => {
      const t = performance.now();
      await assert.rejects(share.stat(mine), share.ShareAway, when);
      assert.ok(performance.now() - t < 50, `refused at once ${when}`);
      assert.deepEqual([share.hung(mine), share.hung(theirs), share.hung(at)], [true, false, false], when);
      assert.ok(library.writableFolder("Inbox").abs && (await share.stat(theirs)).isDirectory(), when);
      assert.equal(await within(readFile(join(own.dir, "config.json"), "utf8").then((x) => x.length > 0), 1000, "a file of the OS's own"), true);
    };
    assert.equal(out, 2);
    await others("at first");
    for (const min of [11, 60]) { Date.now = () => clock() + min * 60_000; await others(`after ${min} minutes`); }
    Date.now = clock;
    assert.equal(out, 2, "and it's asked nothing more");
    await letGo();
    assert.equal(share.hung(), false);
    await share.stat(mine); // and it's asked again

    // the time an ask is given counts from when it was asked, its wait behind others included, and a wait isn't a share gone
    const busy = Array.from({ length: 10 }, () => share.onShare(() => new Promise((r) => setTimeout(r, 60)), { at: mine }));
    const t = performance.now();
    await assert.rejects(share.onShare(async () => 1, { at: mine, ms: 15 }), share.ShareAway);
    assert.ok(performance.now() - t < 55, `told after ${Math.round(performance.now() - t)} ms`);
    assert.equal(share.hung(mine), false);
    await Promise.all(busy);
  } finally { Date.now = clock; rmSync(own.dir, { recursive: true, force: true }); }
});

test("a count with nothing to count doesn't end all counting", async () => {
  const own = await sandbox();
  const cfg = JSON.parse(readFileSync(join(own.dir, "config.json"), "utf8")), root = join(own.dir, "nas", "Empty For Now");
  mkdirSync(root, { recursive: true });
  cfg.projects = { roots: [{ path: root, kind: "mine" }] };
  writeFileSync(join(own.dir, "config.json"), JSON.stringify(cfg));
  const os = await start(own);
  try {
    const ask = async () => ((await client(own).get("/os/api/projects")).data as List).projects;
    assert.deepEqual(await ask(), []);
    mkdirSync(join(root, "First One", "Docs"), { recursive: true });
    writeFileSync(join(root, "First One", "Docs", "a.md"), "x");
    let now = await ask();
    for (let i = 0; i < 20 && now[0]?.counts.counting; i++) { await new Promise((r) => setTimeout(r, 100)); now = await ask(); }
    assert.deepEqual([now[0].id, now[0].counts.docs, now[0].counts.counting], ["first-one", 1, undefined]);
  } finally { await stop(os); rmSync(own.dir, { recursive: true, force: true }); }
});
