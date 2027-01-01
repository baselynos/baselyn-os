// scripts/check-suite-boat.mjs rents machines and sends them this repo's code, so what's held here is: every test file
// runs exactly once, private code stays home unless its owner says otherwise, the API key goes to the API only, and no
// sandbox outlives the run, whatever happens to it.
// The real script runs in a throwaway repo against a stand-in boat.dev on this machine. Nothing leaves it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { split } from "../scripts/check-suite-boat.mjs";

const SCRIPT = "scripts/check-suite-boat.mjs";
const KEY = "boat_test_key_that_must_never_be_shown";
const INVOICE = ["test/finance-card.test.ts", "test/finance-lock.test.ts"];
const FILES = [...Array.from({ length: 11 }, (_, i) => `test/t${i}.test.ts`), "test/two words é.test.ts"];
const PRIVATE = "addons/foo/test/x.test.ts";

const clean = (): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_|BWOS_|BOAT_|NODE_TEST_CONTEXT$)/.test(k))); // that last one makes a test run inside a test run do nothing
function put(file: string, text: string) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); }
function git(cwd: string, ...args: string[]) {
  const r = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { cwd, encoding: "utf8", env: clean() });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

type Call = { method: string; path: string; body: any; auth?: string; confirm?: string };
type Box = { id: string; asked: any; looks: number; files: Map<string, Buffer>; env: any; deleted: boolean };
type Result = { exitCode: number; stdout: string };
type Mock = Awaited<ReturnType<typeof boat>>;

const block = (files: string[]) => `\n== boat: passed-files-start ==\n${files.join("\n")}\n== boat: passed-files-end ==\n`;
const passes = (files: string[]): Result => ({ exitCode: 0, stdout: `== gate: passed in 7s\n${block(files)}` });

/** boat.dev as its docs describe it. `result` is how a shard ends; null is one that never does. */
async function boat(result: (files: string[], box: Box) => Result | null = passes) {
  const calls: Call[] = [], boxes: Box[] = [], saved: any[] = [];
  const read = async (req: IncomingMessage) => { const parts: Buffer[] = []; for await (const c of req) parts.push(c as Buffer); return Buffer.concat(parts); };
  const on = { create: (_n: number): [number, any] | null => null, remove: (_id: string): number => 202, answer: Promise.resolve() };
  const server = createServer(async (req, res) => {
    const raw = await read(req), url = new URL(req.url!, "http://boat"), path = url.pathname;
    const body = /json/.test(req.headers["content-type"] ?? "") && raw.length ? JSON.parse(raw.toString()) : null;
    calls.push({ method: req.method!, path, body, auth: req.headers.authorization, confirm: req.headers["x-ascii-confirm-delete"] as string });
    const send = (status: number, answer: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(answer)); };
    const box = boxes.find((b) => path.includes(`/${b.id}`))!;
    const what = path.replace(/^\/(api\/sandboxes|signed)(\/bx_\w+)?/, "$1");
    if (what === "signed") {
      if (req.headers.authorization) return send(400, { message: "a signed address takes no key" });
      box.files.set("/tmp/bwos-src.tar.gz", raw); return send(200, {});
    }
    if (req.headers.authorization !== `Bearer ${KEY}`) return send(401, { code: "unauthorized", message: `bad key ${req.headers.authorization}` });
    if (path === "/api/saved-snapshots") { saved.push(body); return send(202, { status: "saving" }); }
    if (path.startsWith("/api/saved-snapshots/")) return send(200, { snapshot: { name: path.split("/").at(-1), status: "ready" } });
    if (path === "/api/sandboxes" && req.method === "POST") {
      const refused = on.create(boxes.length);
      if (refused) return send(...refused);
      const b: Box = { id: `bx_${"abcdefgh"[boxes.length]}2345678`, asked: body, looks: 0, files: new Map(), env: null, deleted: false };
      boxes.push(b);
      await on.answer;
      return send(202, { ok: true, status: "provisioning", sandbox: { id: b.id, state: "provisioning" } });
    }
    if (path === "/api/sandboxes" && req.method === "GET") {
      const label = url.searchParams.get("label") ?? "";
      const [k, v] = label.split("=");
      const list = boxes
        .filter((b) => !b.deleted && (!label || b.asked?.labels?.[k] === v))
        .map((b) => ({ id: b.id, labels: b.asked?.labels ?? {} }));
      return send(200, { sandboxes: list });
    }
    if (!box || box.deleted) return send(404, { code: "not_found", message: "no such sandbox" });
    if (req.method === "DELETE") {
      if (req.headers["x-ascii-confirm-delete"] !== box.id) return send(409, { code: "confirmation_required", message: "say the id twice" });
      const status = on.remove(box.id);
      if (status === 202) box.deleted = true;
      return send(status, {});
    }
    if (what === "api/sandboxes") return send(200, { sandbox: { id: box.id, state: ++box.looks < 3 ? "provisioning" : "ready" } });
    if (what.endsWith("/upload-url")) return send(200, { url: `http://127.0.0.1:${port}/signed/${box.id}?sig=secret`, method: "PUT" });
    if (what.endsWith("/files") && req.method === "PUT") { box.files.set(body.path, Buffer.from(body.content, body.encoding)); return send(200, {}); }
    if (what.endsWith("/commands")) { box.env = body.env; return send(200, { type: "command.started", processId: 41 }); }
    if (what.endsWith("/commands/41")) {
      const r = result(listOf(box), box);
      if (!r) return send(200, { running: true, exitCode: null, stdout: "", stderr: "", stdoutNextOffset: 0, stderrNextOffset: 0 });
      const all = Buffer.from(r.stdout), from = Number(url.searchParams.get("stdoutOffset"));
      let to = Math.min(all.length, from + 90); // in pieces, like a long log, each cut on a whole character
      while (to < all.length && (all[to] & 0xc0) === 0x80) to--;
      return send(200, { running: false, exitCode: r.exitCode, stdout: all.subarray(from, to).toString(), stderr: "", stdoutNextOffset: to, stderrNextOffset: 0, more: to < all.length });
    }
    send(404, { code: "unknown", message: path });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return { calls, boxes, saved, on, base: `http://127.0.0.1:${port}/api`, close: () => { server.closeAllConnections(); server.close(); } };
}
const listOf = (b: Box) => (b.files.get("/tmp/bwos-shard.files")?.toString() ?? "").split("\n").filter(Boolean);

type Place = { dir: string; repo: string; home: string; env: NodeJS.ProcessEnv };
async function place(extra: Record<string, string>, run: (p: Place) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "bwos-boat-test-")), repo = join(dir, "repo"), home = join(dir, "home"), tmp = join(dir, "tmp");
  try {
    for (const d of [repo, home, tmp]) mkdirSync(d);
    git(repo, "init", "-q", "-b", "main");
    mkdirSync(join(repo, "scripts"));
    cpSync(join(import.meta.dirname, "..", SCRIPT), join(repo, SCRIPT));
    FILES.forEach((f, i) => put(join(repo, f), `// ${"x".repeat(i * 3000)}\n`));
    for (const f of INVOICE) put(join(repo, f), "// prints a PDF\n");
    put(join(repo, "test/helpers.ts"), "// not a test file\n");
    put(join(repo, "addons/defs.ts"), "// core's own\n");
    put(join(repo, ".gitignore"), ".env\n");
    for (const [f, text] of Object.entries(extra)) put(join(repo, f), text);
    git(repo, "add", "-A"); git(repo, "commit", "-qm", "A build");
    put(join(repo, ".env"), "SECRET=stays-home\n");
    await run({ dir, repo, home, env: { ...clean(), HOME: home, TMPDIR: tmp, BWOS_BOAT_POLL_MS: "5" } });
    assert.deepEqual(readdirSync(tmp), [], "no copy of the code is left on this computer");
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
function start(p: Place, args: string[], env: NodeJS.ProcessEnv = {}) {
  const child = spawn(process.execPath, [SCRIPT, ...args], { cwd: p.repo, env: { ...p.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  for (const s of [child.stdout, child.stderr]) s.on("data", (c) => (out += c));
  const limit = setTimeout(() => child.kill("SIGKILL"), 60_000);
  const done = new Promise<{ status: number | null; out: string; last: string }>((r) => child.on("close", (status) => {
    clearTimeout(limit);
    assert.ok(!out.includes(KEY), "the key is never shown");
    assert.ok(!out.includes("sig=secret"), "nor is a signed address");
    r({ status, out, last: out.trim().split("\n").at(-1) ?? "" });
  }));
  return { child, done };
}
const check = (p: Place, args: string[], env: NodeJS.ProcessEnv = {}) => start(p, args, env).done;
const online = (m: Mock) => ({ BOAT_API_KEY: KEY, BWOS_BOAT_API_BASE: m.base });
const lines = (file: string) => readFileSync(file, "utf8").split("\n").filter(Boolean).sort();
const allDeleted = (m: Mock) => { assert.ok(m.boxes.length); assert.deepEqual(m.boxes.filter((b) => !b.deleted).map((b) => b.id), [], "every sandbox is deleted"); };

test("the split: every file once, the biggest first, the shards about even", () => {
  const files = Array.from({ length: 200 }, (_, i) => ({ file: `test/f ${i} é.test.ts`, size: (i * 7919) % 60_000 }));
  const size = new Map(files.map((f) => [f.file, f.size])), parts = split(files, 4);
  assert.equal(parts.length, 4);
  assert.deepEqual(parts.flat().sort(), files.map((f) => f.file).sort());
  for (const p of parts) assert.deepEqual(p.map((f: string) => size.get(f)), p.map((f: string) => size.get(f)!).sort((a: number, b: number) => b - a));
  const loads = parts.map((p: string[]) => p.reduce((n, f) => n + size.get(f)! + 8000, 0));
  assert.ok(Math.max(...loads) - Math.min(...loads) <= 68_000, `${loads}`);
  assert.equal(split(files, 99).length, 12, "twelve at most");
  assert.equal(split(files.slice(0, 2), 4).length, 2, "never an empty shard: no files would mean all of them");
  assert.throws(() => split([files[0], files[0]], 2), /every test file once/);
});

test("a dry run needs no key and calls nothing", () => place({}, async (p) => {
  const m = await boat();
  try {
    const r = await check(p, ["--dry-run", "--shards", "3"], { BWOS_BOAT_API_BASE: m.base });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, new RegExp(`dry run of ${git(p.repo, "rev-parse", "--short", "HEAD")}`));
    assert.match(r.out, /privacy: fine to send/);
    assert.match(r.out, /12 test files over 3 shards/);
    assert.equal([...r.out.matchAll(/boat-shard-\d: (\d+) files/g)].reduce((n, x) => n + Number(x[1]), 0), FILES.length);
    assert.deepEqual(m.calls, []);
  } finally { m.close(); }
}));

test("no key, uncommitted changes, an unknown option, plain http to another machine: it says so and sends nothing", () => place({}, async (p) => {
  let r = await check(p, []);
  assert.equal(r.status, 1);
  assert.match(r.last, /^== suite check: FAILED: no boat\.dev API key.*docs\/BOAT-CI\.md/);
  r = await check(p, [], { BOAT_API_KEY: KEY, BWOS_BOAT_API_BASE: "http://boat.example/api" });
  assert.match(r.last, /FAILED: .*must be https/);
  r = await check(p, ["--shard", "2"]);
  assert.match(r.last, /FAILED: don't know "--shard"/);
  put(join(p.repo, "test/new.test.ts"), "");
  r = await check(p, ["--dry-run"]);
  assert.equal(r.status, 1);
  assert.match(r.last, /FAILED: uncommitted changes.*test\/new\.test\.ts/);
  r = await check(p, ["--dry-run", "--allow-dirty"]);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /NOTE: only the commit is checked.*test\/new\.test\.ts[^]*12 test files/);
}));

test("private add-ons and house files are refused before anything is sent, until the owner allows it", async () => {
  const m = await boat();
  try {
    await place({ [PRIVATE]: "// private\n" }, async (p) => {
      let r = await check(p, [], online(m));
      assert.equal(r.status, 1);
      assert.match(r.last, /FAILED: this commit has private add-ons \(addons\/foo\).*BWOS_BOAT_ALLOW_PRIVATE=1.*Nothing was sent/);
      r = await check(p, [], { ...online(m), BWOS_BOAT_ALLOW_HOUSE: "1" });
      assert.equal(r.status, 1, "the yes for house files isn't one for private add-ons");
      assert.match((await check(p, ["--dry-run"])).out, /privacy: REFUSED/);
      writeFileSync(join(p.dir, "list"), `${FILES[0]}\n`);
      r = await check(p, ["--files-from", join(p.dir, "list")], online(m));
      assert.equal(r.status, 1, "a list without add-on tests still sends the whole commit");
      assert.deepEqual(m.calls, []);
      r = await check(p, ["--from-check-suite", "--shards", "2"], { ...online(m), BWOS_BOAT_ALLOW_PRIVATE: "1" });
      assert.equal(r.status, 0, r.out);
      assert.ok(m.boxes.flatMap(listOf).includes(PRIVATE));
    });
    await place({ "addons/quiet/addon.ts": "// an add-on without tests is private too\n" }, async (p) => assert.match((await check(p, [], online(m))).last, /private add-ons/));
    await place({ "deploy/vm/core-house-only": "deploy/vm/\n" }, async (p) => {
      assert.match((await check(p, [], online(m))).last, /FAILED: .*house files.*BWOS_BOAT_ALLOW_HOUSE=1/);
      const swaps = join(p.home, ".config/bruce-works-os/boat-swaps");
      for (const yes of ["BWOS_BOAT_ALLOW_HOUSE", "BWOS_BOAT_ALLOW_PRIVATE"]) {
        rmSync(swaps, { force: true });
        assert.match((await check(p, ["--dry-run"], { [yes]: "1" })).out, /privacy: REFUSED: .*real network addresses.*boat-swaps/, "allowed, but there's no list of made-up addresses");
        assert.match((await check(p, [], { ...online(m), [yes]: "1" })).last, /FAILED: .*boat-swaps.*Nothing was sent/);
        put(swaps, "192.168.50. = 192.168.70.\n");
        assert.match((await check(p, ["--dry-run"], { [yes]: "1" })).out, /privacy: fine to send/);
      }
    });
  } finally { m.close(); }
});

test("real addresses are swapped for made-up ones in what's sent, never in the repo, and one that's left stops it", async () => {
  const m = await boat();
  const doc = "The OS is at http://192.168.50.13:3000, the phone door at 192.168.51.100, the edge at 198.51.100.7.\n";
  const picture = Buffer.from([0x89, 0x50, 0xff, 0x00, 0xfe, 0x80, 0x0a]).toString("latin1");
  try {
    await place({ "deploy/vm/core-house-only": "deploy/vm/\n", "deploy/vm/core-leak-patterns": "# house\n192\\.168\\.5[01]\\.\n198\\.51\\.100\\.7\n166457\nhomebox\n",
      "docs/HOUSE.md": doc, "test/door.ts": "export const OURS = /^192\\.168\\.50\\.13$/, AT = '192.168.50.13';\n" }, async (p) => {
      writeFileSync(join(p.repo, "picture.bin"), Buffer.from(picture, "latin1")); git(p.repo, "add", "-A"); git(p.repo, "commit", "-qm", "A picture");
      const swaps = join(p.home, ".config/bruce-works-os/boat-swaps"), env = { ...online(m), BWOS_BOAT_ALLOW_HOUSE: "1" };
      for (const [list, why] of [["192.168.50. = 192.168.6.\n", /line 1: the made-up one must be as long/], ["# ok\n192.168.50.\n", /line 2: write it as/], ["192. = 193.\n", /line 1: write it as/],
        ["192.168.50. = 192.168.51.\n192.168.51. = 192.168.52.\n", /a made-up one has a real one in it/],
        ["192.168.50. = 192.168.70.\n192.168.51. = 192.168.71.\n", /1 kind of real address would still be in what's sent.*Nothing was sent/]] as const) {
        put(swaps, list);
        const r = await check(p, [], env);
        assert.equal(r.status, 1, list); assert.match(r.last, why);
        assert.doesNotMatch(r.out, /192\.168\.5|198\.51/, "the message never shows the address");
        assert.doesNotMatch((await check(p, ["--dry-run"], env)).out, /fine to send/);
      }
      assert.deepEqual(m.calls, [], "nothing was sent, and no machine was made");
      put(swaps, "# ours\n192.168.50. = 192.168.70.\n192.168.51. = 192.168.71.\n198.51.100.7 = 203.0.113.44\n192\\.168\\.5[01]\\. = 192\\.168\\.7[01]\\.\n");
      assert.match((await check(p, ["--dry-run"], env)).out, /privacy: fine to send, with \d+ real addresses and names swapped for made-up ones/);
      const r = await check(p, ["--shards", "1"], env);
      assert.equal(r.status, 0, r.out);
      assert.match(r.out, /\d+ real addresses and names swapped for made-up ones in the copy that's sent/);
      const tar = join(p.dir, "sent.tar.gz"), to = join(p.dir, "sent");
      writeFileSync(tar, m.boxes[0].files.get("/tmp/bwos-src.tar.gz")!); mkdirSync(to);
      assert.equal(spawnSync("tar", ["-xzf", tar, "-C", to], { encoding: "utf8" }).stderr, "", "the packed commit is whole");
      assert.equal(readFileSync(join(to, "docs/HOUSE.md"), "utf8"), "The OS is at http://192.168.70.13:3000, the phone door at 192.168.71.100, the edge at 203.0.113.44.\n");
      assert.equal(readFileSync(join(to, "test/door.ts"), "utf8"), "export const OURS = /^192\\.168\\.70\\.13$/, AT = '192.168.70.13';\n", "a pattern and what it looks for stay together");
      assert.equal(readFileSync(join(to, "picture.bin"), "latin1"), picture, "other files byte for byte");
      assert.equal(spawnSync("grep", ["-rlE", "192[.\\\\]+168[.\\\\]+5|198[.]51[.]100[.]7", to], { encoding: "utf8" }).stdout, "", "not one real address is left");
      assert.equal(readFileSync(join(p.repo, "docs/HOUSE.md"), "utf8"), doc, "the repo's own copy keeps the real ones");
      allDeleted(m);
    });
    await place({ "docs/192.168.50.13.md": "x\n" }, async (p) => {
      put(join(p.home, ".config/bruce-works-os/boat-swaps"), "192.168.50. = 192.168.70.\n");
      const before = m.calls.length;
      assert.match((await check(p, [], online(m))).last, /a file's name has a real address or name in it. Nothing was sent/);
      assert.equal(m.calls.length, before);
    });
  } finally { m.close(); }
});

test("names are swapped, and what the owner keeps home is never sent: its add-on comes off the lists, its tests run here, a portrait goes as a plain picture", async () => {
  const m = await boat();
  const lists = (id: string, more = "") => `import keep from "./keep/${id}.ts";\nimport our_money from "./money/${id}.ts"; // ours\n${more}export const ALL = [\n  keep,\n  our_money,\n];\n`;
  const files = {
    "addons/client.ts": lists("client", "// our_money is a word here too\n"), "addons/server.ts": lists("server"), "addons/keep/client.ts": "export default 1;\n", "addons/keep/server.ts": "export default 1;\n",
    "addons/money/client.ts": "export default 'what Marisol earns';\n", "addons/money/server.ts": "export default 2;\n",
    "addons/money/test/sum.test.ts": 'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { existsSync } from "node:fs";\ntest("here", () => assert.ok(!existsSync("./broken")));\n',
    "test/own-data.ts": "// a data folder of its own\n", "docs/HOME.md": "Marisol signs in as marisol.\n", "docs/RUNBOOK.md": "how the house is set up\n", "docs/screens/a.txt": "a\n", "docs/screens/b.txt": "b\n",
    "public/brand/owner.jpg": "the owner's face", ".gitignore": ".env\nnode_modules\n",
  };
  try {
    await place(files, async (p) => {
      const own = join(p.home, ".config/bruce-works-os"), env = { ...online(m), BWOS_BOAT_ALLOW_PRIVATE: "1" };
      put(join(own, "boat-swaps"), "Marisol = Theresa\n".replace("Theresa", "Theresa".slice(0, 7)) + "marisol = theresa\n");
      for (const [list, why] of [["/etc/passwd\n", /line 1: write a file/], ["# ok\n../x\n", /line 2: write a file/], ["docs/screens/ = plain.jpg\n", /line 1: write a file/], ["public/brand/owner.jpg = nowhere.jpg\n", /line 1: what should go in its place isn't there/]] as const) {
        put(join(own, "boat-keep-home"), list);
        assert.match((await check(p, [], env)).last, why);
        assert.doesNotMatch((await check(p, ["--dry-run"], env)).out, /fine to send/);
      }
      assert.deepEqual(m.calls, [], "a list that can't be read sends nothing");
      put(join(own, "plain.jpg"), "plain");
      put(join(own, "boat-keep-home"), "# ours\naddons/money/\ndocs/RUNBOOK.md\ndocs/screens/\npublic/brand/owner.jpg = plain.jpg\ndocs/not-in-this-one.md\n");
      const dry = (await check(p, ["--dry-run"], env)).out;
      assert.match(dry, /fine to send, with 2 real addresses and names swapped for made-up ones and 7 files kept home or swapped for a plain one/);
      assert.match(dry, /left out there: .*addons\/money\/test\/sum\.test\.ts/);

      const passed = join(p.dir, "passed");
      let r = await check(p, ["--shards", "2", "--from-check-suite", "--passed-out", passed], env);
      assert.equal(r.status, 1, "a test that stays home and can't run here isn't a pass");
      assert.match(r.out, /NOT run: addons\/money\/test\/sum\.test\.ts/);
      assert.ok(!lines(passed).includes("addons/money/test/sum.test.ts"));
      mkdirSync(join(p.repo, "node_modules"));
      r = await check(p, ["--shards", "1", "--from-check-suite", "--passed-out", passed], env);
      assert.equal(r.status, 0, r.out);
      assert.match(r.out, /passed here: addons\/money\/test\/sum\.test\.ts/);
      assert.ok(lines(passed).includes("addons/money/test/sum.test.ts"));
      assert.ok(!m.boxes.flatMap(listOf).some((f) => f.startsWith("addons/money/")));

      const tar = join(p.dir, "sent.tar.gz"), to = join(p.dir, "sent");
      writeFileSync(tar, m.boxes.at(-1)!.files.get("/tmp/bwos-src.tar.gz")!); mkdirSync(to);
      assert.equal(spawnSync("tar", ["-xzf", tar, "-C", to], { encoding: "utf8" }).stderr, "");
      for (const f of ["addons/money", "docs/RUNBOOK.md", "docs/screens"]) assert.ok(!existsSync(join(to, f)), f);
      assert.equal(readFileSync(join(to, "addons/client.ts"), "utf8"), 'import keep from "./keep/client.ts";\n// our_money is a word here too\nexport const ALL = [\n  keep,\n];\n');
      assert.equal(readFileSync(join(to, "addons/server.ts"), "utf8"), 'import keep from "./keep/server.ts";\nexport const ALL = [\n  keep,\n];\n');
      assert.equal(readFileSync(join(to, "public/brand/owner.jpg"), "utf8"), "plain");
      assert.equal(readFileSync(join(to, "docs/HOME.md"), "utf8"), "Theresa signs in as theresa.\n");
      assert.equal(spawnSync("grep", ["-rli", "marisol", to], { encoding: "utf8" }).stdout, "");
      assert.equal(git(p.repo, "status", "--porcelain"), "", "the repo itself is as it was");
      assert.match(readFileSync(join(p.repo, "addons/client.ts"), "utf8"), /our_money/);

      // another commit than the one in this folder: this folder's code would be the wrong one to run
      const old = git(p.repo, "rev-parse", "HEAD");
      put(join(p.repo, "docs/HOME.md"), "newer\n"); git(p.repo, "add", "-A"); git(p.repo, "commit", "-qm", "Newer");
      r = await check(p, ["--shards", "1", "--sha", old], env);
      assert.match(r.last, /NOT run: test\/finance-card\.test\.ts test\/finance-lock\.test\.ts addons\/money\/test\/sum\.test\.ts/);
      put(join(p.repo, "broken"), ""); git(p.repo, "add", "-A"); git(p.repo, "commit", "-qm", "Broken");
      r = await check(p, ["--shards", "1", "--from-check-suite"], env);
      assert.equal(r.status, 1, "one that fails here fails the run");
      assert.match(r.out, /FAILED here, twice: addons\/money\/test\/sum\.test\.ts/);
      allDeleted(m);
    });
  } finally { m.close(); }
});

test("a good run: each file once, only the commit sent, the key only to the API, second tries named, every sandbox deleted", () => place({}, async (p) => {
  const odd = "test/two words é.test.ts";
  const m = await boat((files) => {
    const r = passes(files);
    return files.includes(odd) ? { ...r, stdout: `== gate: second try: ${odd} passed by itself after it failed once ("a slow moment")\n${r.stdout}` } : r;
  });
  try {
    put(join(p.home, ".config/bruce-works-os/boat-api-key"), `# the key\n\n  ${KEY}  \n`);
    put(join(p.home, ".config/bruce-works-os/boat.env"), "BWOS_BOAT_SHARDS=3\nBWOS_BOAT_SIZE=large\nPATH=/nowhere\n");
    const passed = join(p.dir, "passed");
    writeFileSync(passed, "test/earlier.test.ts\n");
    const r = await check(p, ["--passed-out", passed], { BWOS_BOAT_API_BASE: m.base, BWOS_BOAT_SIZE: "small", BWOS_BOAT_TEMPLATE: "ready-made" });
    assert.equal(r.status, 0, r.out);
    assert.match(r.last, new RegExp(`^== suite check: PASSED ${git(p.repo, "rev-parse", "--short", "HEAD")}: the whole suite on boat\\.dev \\(3 shards\\) in \\d+s; NOT run: .*; passed on a second try: ${odd}$`));
    assert.match(r.out, /passed on boat-shard-1: \d+ files in 7s/);
    assert.equal(m.boxes.length, 3, "boat.env's shards");
    assert.deepEqual(m.boxes.flatMap(listOf).sort(), [...FILES].sort(), "every file once, the invoice ones left out");
    assert.deepEqual(lines(passed), [...FILES, "test/earlier.test.ts"].sort());
    for (const b of m.boxes) {
      const { ci, type, ttlSeconds, from, noEnv } = b.asked;
      assert.deepEqual({ ci, type, ttlSeconds, from, noEnv }, { ci: true, type: "small", ttlSeconds: 3600, from: "ready-made", noEnv: true });
      assert.equal(b.env.BOAT_COUNT, String(listOf(b).length));
      assert.equal(b.env.TZ, Intl.DateTimeFormat().resolvedOptions().timeZone, "the clock of whoever asks");
    }
    assert.equal(m.boxes.filter((b) => b.env.BOAT_TYPECHECK).length, 1, "one typecheck is enough");
    const uploads = m.calls.filter((c) => c.path.startsWith("/signed/"));
    assert.equal(uploads.length, 3);
    assert.ok(uploads.every((c) => c.method === "PUT" && c.auth === undefined), "no key on the signed address");
    assert.ok(!JSON.stringify(m.calls.map((c) => c.body)).includes(KEY), "nor in anything a sandbox is given");
    const tar = join(p.dir, "sent.tar.gz");
    writeFileSync(tar, m.boxes[0].files.get("/tmp/bwos-src.tar.gz")!);
    const sent = spawnSync("tar", ["-tzf", tar], { encoding: "utf8" }).stdout;
    assert.match(sent, /test\/t0\.test\.ts/);
    assert.doesNotMatch(sent, /\.env/);
    const script = join(p.dir, "run.sh");
    writeFileSync(script, m.boxes[0].files.get("/tmp/bwos-run.sh")!);
    assert.equal(spawnSync("bash", ["-n", script], { encoding: "utf8" }).stderr, "");
    allDeleted(m);
  } finally { m.close(); }
}));

test("a shard that fails: exit 1 with its output, what did pass is still recorded, every sandbox deleted", () => place({}, async (p) => {
  const bad = "test/t10.test.ts";
  const m = await boat((files) => (files.includes(bad)
    ? { exitCode: 1, stdout: `✖ the one that broke\n== gate: tests failed (above) after 9s\n${block([...files.filter((f) => f !== bad), "test/made-up.test.ts"])}` }
    : passes(files)));
  try {
    const passed = join(p.dir, "passed");
    const r = await check(p, ["--shards", "3", "--passed-out", passed], online(m));
    assert.equal(r.status, 1);
    assert.match(r.out, /FAILED on boat-shard-\d \(\d+ of \d+ files passed\):\n✖ the one that broke/);
    assert.equal([...r.out.matchAll(/passed on boat-shard/g)].length, 2);
    assert.match(r.last, /^== suite check: FAILED \w+: the whole suite on boat-shard-\d \(above\)\. Nothing was pushed\.$/);
    assert.deepEqual(lines(passed), FILES.filter((f) => f !== bad).sort(), "not the failed one, nor one this shard wasn't given");
    allDeleted(m);
  } finally { m.close(); }
}));

test("a run that ended well without the gate's own word for it isn't a pass", () => place({}, async (p) => {
  const m = await boat(() => ({ exitCode: 0, stdout: "== gate: TESTS SKIPPED\n" }));
  try {
    const r = await check(p, ["--from-check-suite"], online(m));
    assert.equal(r.status, 1, r.out);
    assert.doesNotMatch(r.out, /== suite check: (PASSED|FAILED)/, "check-suite.sh has the last word");
    allDeleted(m);
  } finally { m.close(); }
}));

test("one sandbox refused: nothing runs, and the ones that did start are deleted", () => place({}, async (p) => {
  const m = await boat();
  m.on.create = (n) => (n === 2 ? [403, { code: "ci_needs_plan", message: "CI needs a plan." }] : null);
  try {
    const r = await check(p, [], online(m));
    assert.equal(r.status, 1);
    assert.match(r.last, /FAILED: couldn't get 4 sandboxes: .*403 ci_needs_plan: CI needs a plan\.\. Nothing was checked/);
    assert.ok(!m.calls.some((c) => c.path.endsWith("/commands")));
    allDeleted(m);
  } finally { m.close(); }
}));

test("a sandbox that won't be deleted is tried again, then named", () => place({}, async (p) => {
  const m = await boat();
  let tries = 0;
  m.on.remove = (id) => (id === "bx_a2345678" ? 500 : ++tries === 1 ? 503 : 202);
  try {
    const r = await check(p, ["--shards", "2"], online(m));
    assert.match(r.out, /COULDN'T DELETE bx_a2345678\./);
    assert.deepEqual(m.boxes.map((b) => b.deleted), [false, true]);
  } finally { m.close(); }
}));

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  test(`${signal} in the middle of the tests: every sandbox is deleted before it ends`, () => place({}, async (p) => {
    const m = await boat(() => null);
    try {
      const { child, done } = start(p, ["--shards", "3"], online(m));
      for (const until = Date.now() + 30_000; m.boxes.filter((b) => b.env).length < 3;) {
        assert.ok(Date.now() < until && child.exitCode === null, "the shards started");
        await new Promise((r) => setTimeout(r, 10));
      }
      child.kill(signal);
      const r = await done;
      assert.equal(r.status, signal === "SIGINT" ? 130 : 143, r.out);
      assert.match(r.out, /stopped before it finished/);
      assert.doesNotMatch(r.out, /PASSED/);
      allDeleted(m);
    } finally { m.close(); }
  }));
}

test("whoever reads the output goes away: it still finishes and deletes every sandbox", () => place({}, async (p) => {
  let over = false;
  const m = await boat((files) => (over ? passes(files) : null));
  try {
    const { child, done } = start(p, ["--shards", "2"], online(m));
    for (const until = Date.now() + 30_000; m.boxes.filter((b) => b.env).length < 2;) { assert.ok(Date.now() < until && child.exitCode === null); await new Promise((r) => setTimeout(r, 10)); }
    child.stdout.destroy(); child.stderr.destroy();
    over = true;
    assert.equal((await done).status, 0);
    allDeleted(m);
  } finally { m.close(); }
}));

test("stopped while the sandboxes are still being made: it waits to hear which, and deletes them", () => place({}, async (p) => {
  const m = await boat();
  let answer = () => {};
  m.on.answer = new Promise<void>((r) => (answer = r));
  try {
    const { child, done } = start(p, ["--shards", "2"], online(m));
    for (const until = Date.now() + 30_000; m.boxes.length < 2;) { assert.ok(Date.now() < until && child.exitCode === null); await new Promise((r) => setTimeout(r, 10)); }
    child.kill("SIGTERM");
    setTimeout(answer, 300);
    assert.equal((await done).status, 143);
    allDeleted(m);
  } finally { m.close(); }
}));

test("--files-from runs those files only, and refuses one that isn't in the commit", () => place({}, async (p) => {
  const m = await boat(), list = join(p.dir, "list"), some = ["test/two words é.test.ts", "test/t3.test.ts"];
  try {
    writeFileSync(list, `${some[0]}\n\n${some[1]}\r\n${some[0]}\n`);
    const r = await check(p, ["--files-from", list], online(m));
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(m.boxes.flatMap(listOf).sort(), [...some].sort());
    assert.match(r.last, /PASSED \w+: 2 listed test files on boat\.dev/, "never called the whole suite");
    const before = m.calls.length;
    writeFileSync(list, "test/gone.test.ts\n");
    assert.match((await check(p, ["--files-from", list], online(m))).last, /FAILED: not a test file in this commit: test\/gone\.test\.ts/);
    assert.equal(m.calls.length, before);
  } finally { m.close(); }
}));

test("--sha pins the exact commit even after HEAD advances, and refuses invalid SHAs", () => place({}, async (p) => {
  const m = await boat();
  try {
    const firstSha = git(p.repo, "rev-parse", "HEAD");
    // Advance HEAD with a new commit containing a new test file
    writeFileSync(join(p.repo, "test/later.test.ts"), "// added later\n");
    git(p.repo, "add", "test/later.test.ts");
    git(p.repo, "commit", "-qm", "Later commit");
    const r = await check(p, ["--sha", firstSha, "--shards", "2"], online(m));
    assert.equal(r.status, 0, r.out);
    assert.ok(!m.boxes.flatMap(listOf).includes("test/later.test.ts"), "checked the pinned SHA, not the newer HEAD");
    assert.match(r.last, new RegExp(`PASSED ${firstSha.slice(0, 7)}:`));
    const bad = await check(p, ["--sha", "not-a-sha"], online(m));
    assert.equal(bad.status, 1);
    assert.match(bad.last, /--sha must be a full 40-character commit SHA/);
    allDeleted(m);
  } finally { m.close(); }
}));

test("SIGTERM during retrying creation stops scheduling new retries and reconciles silently created sandboxes by label", () => place({}, async (p) => {
  const m = await boat();
  let createHits = 0;
  // Simulate a server that created a sandbox before its HTTP response was lost as 503
  m.on.create = () => {
    createHits++;
    if (createHits === 1) {
      const label = m.calls.at(-1)?.body?.labels;
      m.boxes.push({ id: "bx_z9999999", asked: { labels: label }, looks: 0, files: new Map(), env: null, deleted: false });
    }
    return [503, { code: "unavailable", message: "try later" }];
  };
  try {
    const { child, done } = start(p, ["--shards", "1"], { ...online(m), BWOS_BOAT_POLL_MS: "500", BWOS_BOAT_CLEANUP_WAIT_MS: "1000" });
    for (const until = Date.now() + 10_000; createHits < 1;) {
      assert.ok(Date.now() < until && child.exitCode === null);
      await new Promise((r) => setTimeout(r, 10));
    }
    child.kill("SIGTERM");
    const r = await done;
    assert.equal(r.status, 143, r.out);
    assert.equal(createHits, 1, "no retry scheduled after SIGTERM began shutdown");
    assert.ok(m.calls.some((c) => c.method === "GET" && c.path === "/api/sandboxes"), "reconciled run label after lost creation response");
    allDeleted(m);
  } finally { m.close(); }
}));

test("invalid BWOS_BOAT_CLEANUP_WAIT_MS fails cleanly up front before creating any sandbox", () => place({}, async (p) => {
  const m = await boat();
  try {
    const r = await check(p, ["--shards", "1"], { ...online(m), BWOS_BOAT_CLEANUP_WAIT_MS: "not-a-number" });
    assert.equal(r.status, 1, r.out);
    assert.match(r.last, /BWOS_BOAT_CLEANUP_WAIT_MS must be a whole number/);
    assert.deepEqual(m.boxes, [], "no sandbox was created");
  } finally { m.close(); }
}));

test("--setup-template saves a machine with the tools, sends no code, and deletes the one it used", () => place({ [PRIVATE]: "" }, async (p) => {
  const m = await boat(() => ({ exitCode: 0, stdout: "== boat: ready\n" }));
  try {
    const r = await check(p, ["--setup-template"], online(m));
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(m.saved, [{ sandboxId: m.boxes[0].id, name: "bwos-ci" }]);
    assert.equal(m.boxes[0].asked.ci, false);
    assert.deepEqual([...m.boxes[0].files.keys()], ["/tmp/bwos-run.sh"]);
    assert.equal(readFileSync(join(p.home, ".config/bruce-works-os/boat-template-id"), "utf8"), "bwos-ci\n");
    allDeleted(m);
    assert.ok(!existsSync(join(p.home, ".config/bruce-works-os/boat-api-key")), "the key isn't written anywhere");
  } finally { m.close(); }
}));
