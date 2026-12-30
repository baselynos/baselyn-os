// deploy/secrets/file-to-bitwarden.py, the reference password-manager hook for the secret card, against a fake `bw`
// that records every call. The value reaches bw only on stdin (bw encode, then bw create item / bw edit item), never an
// argument, an environment or a file; the session is only in the signed-in commands (never bw encode); the item carries
// the OS's operation id in a field of its own, so a retry with the same id finishes its own item instead of answering
// "taken"; a taken name is refused with exit 3 and the item's mark (fix pass 2, C4) unless --replace --mark with that
// mark still the item's after a fresh sync, and an item it may not replace (shared with another collection or
// organization, not a login) with exit 5; a refusal that changed nothing is exit 4; anything it can't confirm is exit 1.
// bw and the session helper are checked right before each use, their folders too (D3). Its output is "saved as <name>",
// or the mark. Nothing here talks to a real vault.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dirname, "..", "deploy", "secrets", "file-to-bitwarden.py");
const VALUE = "QJWfiler9d1c-made-up value with 'quotes' and \"more\" $HOME";
const OP = "op-0123456789abcdef", OP2 = "op-fedcba9876543210";

// (the hook refuses a program in a folder anyone but this user or root can change, so these live under ~/.cache, never in
// /tmp or a checkout that's group-writable)
const made: string[] = [];
after(() => { for (const d of made) { chmodSync(d, 0o700); rmSync(d, { recursive: true, force: true }); } });
function setup() {
  mkdirSync(join(homedir(), ".cache"), { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(join(homedir(), ".cache", "bwos-filer-test-")), tmp = join(dir, "tmp");
  made.push(dir);
  mkdirSync(tmp);
  const filer = join(dir, "file-to-bitwarden.py");
  copyFileSync(SCRIPT, filer);
  chmodSync(filer, 0o700);
  writeFileSync(join(dir, "session"), `#!/bin/sh\nenv > '${dir}/session-env'\nprintf 'made-up-session\\n'\n`, { mode: 0o700 });
  // (flags, as files in dir: "race" = the item's id changes right after bw get item; "bump" = the item changes (a new
  //  revision date) right after bw get item; "loosen" = after the first lookup its own folder becomes group-writable;
  //  "lose" = create answers but keeps nothing; "commit-fail" = create keeps the item, then exits 1)
  writeFileSync(join(dir, "bw.mjs"), `#!${process.execPath}
import fs from "node:fs";
const dir = ${JSON.stringify(dir)}, args = process.argv.slice(2), state = dir + "/vault.json";
const items = fs.existsSync(state) ? JSON.parse(fs.readFileSync(state, "utf8")) : [];
const stdin = process.stdin.isTTY ? "" : fs.readFileSync(0, "utf8");
fs.appendFileSync(dir + "/bw-log.jsonl", JSON.stringify({ args, env: process.env, stdin }) + "\\n");
const [verb, what, id] = args;
if (verb === "encode") { if (process.env.BW_SESSION) process.exit(9); }
else if (process.env.BW_SESSION !== "made-up-session") process.exit(1);
const save = () => fs.writeFileSync(state, JSON.stringify(items));
const flag = (f) => fs.existsSync(dir + "/" + f);
const rev = () => "2026-12-09T10:00:" + String(fs.readFileSync(dir + "/bw-log.jsonl", "utf8").split("\\n").length).padStart(2, "0") + ".000Z";
if (verb === "encode") process.stdout.write(Buffer.from(stdin).toString("base64"));
else if (verb === "sync") process.stdout.write("Syncing complete.");
else if (verb === "list") {
  if (flag("loosen")) fs.chmodSync(dir, 0o775);
  const col = args[args.indexOf("--collectionid") + 1], q = args[args.indexOf("--search") + 1].toLowerCase();
  process.stdout.write(JSON.stringify(items.filter((i) => i.collectionIds.includes(col) && i.name.toLowerCase().includes(q))));
} else if (verb === "get") {
  const item = items.find((i) => i.id === id);
  process.stdout.write(JSON.stringify(item));
  if (flag("race") && item) { item.id = item.id + "-new"; save(); }
  if (flag("bump") && item) { item.revisionDate = rev(); save(); }
} else if (verb === "create" && what === "item") {
  const item = { ...JSON.parse(Buffer.from(stdin, "base64").toString()), id: "item-" + items.length, revisionDate: rev() };
  if (!flag("lose")) { items.push(item); save(); }
  if (flag("commit-fail")) process.exit(1);
  process.stdout.write(JSON.stringify(item));
} else if (verb === "edit" && what === "item") { const at = items.findIndex((i) => i.id === id); items[at] = { ...JSON.parse(Buffer.from(stdin, "base64").toString()), revisionDate: rev() }; save(); process.stdout.write(JSON.stringify(items[at])); }
else process.exit(1);
`, { mode: 0o700 });
  const conf = { session: join(dir, "session"), collection: "col-made-up", organization: "org-made-up", bw: join(dir, "bw.mjs"), lock: join(dir, "lock") };
  const configure = (patch: Record<string, unknown> = {}) => writeFileSync(join(dir, "file-to-bitwarden.json"), JSON.stringify({ ...conf, ...patch }), { mode: 0o600 });
  configure();
  const run = (args: string[], input = VALUE) => spawnSync(filer, args, { input, encoding: "utf8", env: { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: dir, LANG: "C.UTF-8", TMPDIR: tmp } });
  const calls = () => existsSync(join(dir, "bw-log.jsonl")) ? readFileSync(join(dir, "bw-log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
  const vault = () => existsSync(join(dir, "vault.json")) ? JSON.parse(readFileSync(join(dir, "vault.json"), "utf8")) : [];
  const put = (items: unknown[]) => writeFileSync(join(dir, "vault.json"), JSON.stringify(items));
  const flag = (f: string) => writeFileSync(join(dir, f), "");
  const login = (over: Record<string, unknown> = {}) => ({ id: "item-old", organizationId: "org-made-up", collectionIds: ["col-made-up"], type: 1, name: "Made up login", fields: [], login: { password: "made-up-old" }, revisionDate: "2026-12-01T10:00:00.000Z", ...over });
  return { dir, tmp, run, calls, vault, put, flag, configure, login };
}
const opOf = (item: { fields?: { name: string; value: string }[] }) => (item.fields ?? []).filter((f) => f.name === "bwos-op").map((f) => f.value);

test("files a new item through bw encode then bw create item, the value on stdin only, the op in its own field, and says only \"saved as <name>\"", () => {
  const { run, calls, vault, tmp, dir } = setup();
  const r = run(["--name", "Square production token", "--op", OP]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "saved as Square production token\n");
  assert.equal(r.stderr, "");
  const items = vault();
  assert.equal(items.length, 1);
  assert.equal(items[0].name, "Square production token");
  assert.deepEqual(items[0].collectionIds, ["col-made-up"]);
  assert.equal(items[0].organizationId, "org-made-up");
  assert.equal(items[0].login.password, VALUE, "never trimmed or changed");
  assert.deepEqual(opOf(items[0]), [OP], "the operation id, in a field of its own");
  assert.ok(!JSON.stringify(items[0].fields).includes("QJWfiler"), "the field never holds the value");
  const log = calls();
  assert.deepEqual(log.map((c) => c.args.slice(0, 2).join(" ")), ["sync", "list items", "encode", "create item", "list items"]);
  for (const c of log) {
    assert.ok(!JSON.stringify(c.args).includes("QJWfiler"), `never an argument: bw ${c.args[0]}`);
    assert.ok(!JSON.stringify(c.env).includes("QJWfiler"), `never the environment: bw ${c.args[0]}`);
    assert.equal(c.env.BW_SESSION, c.args[0] === "encode" ? undefined : "made-up-session", `the session only where it's needed: bw ${c.args[0]}`);
  }
  for (const c of log.filter((c) => c.args[0] === "list")) assert.equal(c.stdin, "", "a lookup never gets the value: the hook's stdin isn't passed on");
  assert.ok(log[2].stdin.includes("QJWfiler"), "bw encode gets the item on stdin");
  assert.ok(!log[3].stdin.includes("QJWfiler"), "bw create item gets it encoded, on stdin");
  assert.deepEqual(readdirSync(tmp), [], "no temp file");
  assert.ok(!readFileSync(join(dir, "session-env"), "utf8").includes("QJWfiler"), "the session helper never gets the value");
});

test("the program it runs is named in full: an absolute python3 on its first line, and bw only by an absolute path", () => {
  assert.match(readFileSync(SCRIPT, "utf8").split("\n")[0], /^#!\/usr\/bin\/python3 -I$/);
  const { run, configure, vault } = setup();
  for (const bw of [undefined, "bw", "./bw.mjs"]) {
    configure({ bw });
    const r = run(["--name", "Made up login", "--op", OP]);
    assert.equal(r.status, 4, `bw ${String(bw)}: refused, nothing changed`);
    assert.equal(r.stdout + r.stderr, "");
  }
  assert.deepEqual(vault(), []);
});

test("a taken name: exit 3 with the item's mark, nothing changed; --replace --mark edits that one item, checking its id and mark again first", () => {
  const { run, vault, calls } = setup();
  assert.equal(run(["--name", "Made up login", "--op", OP]).status, 0);
  const taken = run(["--name", "Made up login", "--op", OP2], "made-up-second");
  assert.equal(taken.status, 3);
  const mark = `item-0:${vault()[0].revisionDate}`;
  assert.equal(taken.stdout, `${mark}\n`, "one line: the item's mark");
  assert.equal(taken.stderr, "");
  assert.equal(vault()[0].login.password, VALUE);
  const bare = run(["--name", "Made up login", "--op", OP2, "--replace"], "made-up-second");
  assert.equal(bare.status, 4, "replacing without the mark is refused");
  const before = calls().length;
  const replaced = run(["--name", "Made up login", "--op", OP2, "--replace", "--mark", mark], "made-up-second");
  assert.equal(replaced.status, 0, replaced.stderr);
  assert.equal(vault().length, 1);
  assert.equal(vault()[0].id, "item-0", "the same item");
  assert.equal(vault()[0].login.password, "made-up-second");
  assert.deepEqual(opOf(vault()[0]), [OP2], "one op field, the replacing save's");
  assert.deepEqual(calls().slice(before).map((c) => c.args.slice(0, 2).join(" ")), ["sync", "list items", "get item", "encode", "sync", "list items", "edit item", "list items"]);
});

test("C4: an item changed since the owner saw \"taken\" (before the look, or between it and the edit) is taken again with its new mark, never edited", () => {
  const { run, vault, put, login, flag, calls } = setup();
  put([login()]);
  const stale = run(["--name", "Made up login", "--op", OP, "--replace", "--mark", "item-old:2026-11-30T10:00:00.000Z"], "made-up-second");
  assert.deepEqual([stale.status, stale.stdout], [3, "item-old:2026-12-01T10:00:00.000Z\n"]);
  flag("bump"); // changed after the first look, before the edit
  const late = run(["--name", "Made up login", "--op", OP, "--replace", "--mark", "item-old:2026-12-01T10:00:00.000Z"], "made-up-second");
  assert.equal(late.status, 3);
  assert.match(late.stdout, /^item-old:2026-12-09T10:00:\d\d\.000Z\n$/, "its new mark");
  assert.ok(!calls().some((c) => c.args[0] === "edit"), "never edited");
  assert.equal(vault()[0].login.password, "made-up-old");
  for (const bad of ["has space", "x".repeat(201), ""]) assert.equal(run(["--name", "Made up login", "--op", OP, "--replace", "--mark", bad]).status, 4, `mark ${JSON.stringify(bad)}`);
  assert.equal(run(["--name", "Made up login", "--op", OP, "--mark", "item-old:x"]).status, 4, "a mark without --replace");
});

test("D3: bw and the session helper are checked right before each use, their folders too: anyone else able to change them refuses", () => {
  // bw, or the session helper, in a folder its group can change: refused before it's run
  for (const key of ["bw", "session"] as const) {
    const { run, configure, calls, dir, vault } = setup();
    const loose = join(dir, "loose");
    mkdirSync(loose, { mode: 0o775 });
    chmodSync(loose, 0o775);
    copyFileSync(join(dir, key === "bw" ? "bw.mjs" : "session"), join(loose, key));
    chmodSync(join(loose, key), 0o700);
    configure({ [key]: join(loose, key) });
    const r = run(["--name", "Made up login", "--op", OP]);
    assert.equal(r.status, 4, key);
    assert.deepEqual([calls().length, existsSync(join(dir, "session-env")), vault().length], [0, false, 0], `${key}: nothing run, nothing filed`);
  }
  // bw's own folder loosened after its first use: the next use is refused, nothing was written
  const { run, flag, calls, vault } = setup();
  flag("loosen");
  const r = run(["--name", "Made up login", "--op", OP]);
  assert.equal(r.status, 4);
  assert.deepEqual(calls().map((c) => c.args[0]), ["sync", "list"], "nothing after the folder changed");
  assert.equal(vault().length, 0);
});

test("a retry with the same operation id finishes its own item: no \"taken\", no second item", () => {
  const { run, vault, flag, dir } = setup();
  flag("commit-fail");
  const first = run(["--name", "Made up login", "--op", OP]);
  assert.equal(first.status, 1, "bw kept it and then failed: the hook can't confirm it");
  assert.equal(first.stdout + first.stderr, "");
  assert.equal(vault().length, 1, "(it is there)");
  rmSync(join(dir, "commit-fail"));
  const again = run(["--name", "Made up login", "--op", OP], "made-up-retyped");
  assert.equal(again.status, 0, again.stderr);
  assert.equal(vault().length, 1);
  assert.equal(vault()[0].login.password, "made-up-retyped");
  assert.deepEqual(opOf(vault()[0]), [OP]);
  assert.equal(run(["--name", "Made up login", "--op", OP2], "made-up-other").status, 3, "another save's op: taken");
});

test("an item it may not replace (in another collection too, another organization, not a login): exit 5, nothing changed", () => {
  for (const over of [{ collectionIds: ["col-made-up", "col-someone-else"] }, { organizationId: "org-other" }, { type: 2 }]) {
    const { run, vault, put, login } = setup();
    put([login(over)]);
    for (const args of [["--name", "Made up login", "--op", OP], ["--name", "Made up login", "--op", OP, "--replace", "--mark", "item-old:2026-12-01T10:00:00.000Z"]]) {
      const r = run(args, "made-up-second");
      assert.equal(r.status, 5, `${JSON.stringify(over)} ${args.join(" ")}`);
      assert.equal(r.stdout + r.stderr, "");
    }
    assert.equal(vault()[0].login.password, "made-up-old");
  }
});

test("the item changing between the check and the edit: refused (exit 4) and never edited", () => {
  const { run, vault, put, login, flag, calls } = setup();
  put([login()]);
  flag("race");
  const r = run(["--name", "Made up login", "--op", OP, "--replace", "--mark", "item-old:2026-12-01T10:00:00.000Z"], "made-up-second");
  assert.equal(r.status, 4);
  assert.ok(!calls().some((c) => c.args[0] === "edit"), "no edit");
  assert.equal(vault()[0].login.password, "made-up-old");
});

test("a write it can't see on the read-back is exit 1 (not confirmed), never \"saved\"", () => {
  const { run, flag } = setup();
  flag("lose");
  const r = run(["--name", "Made up login", "--op", OP]);
  assert.equal(r.status, 1);
  assert.equal(r.stdout + r.stderr, "");
});

test("a bad call, a bad setup, a locked vault, two items by the name or no value: exit 4, nothing changed", () => {
  const { run, vault, dir, put, login } = setup();
  for (const args of [[], ["--name"], ["--name", "x"], ["--name", "x", "--op"], ["--name", "x", "--op", "op-1"], ["--name", "x", "--op", "op-0123456789ABCDEF"],
    ["--name", "x", "--op", OP, "--force"], ["--value", "x"], ["--name", "x", "--name", "y", "--op", OP]]) {
    assert.equal(run(args).status, 4, args.join(" "));
  }
  assert.equal(run(["--name", "Another made up", "--op", OP], "").status, 4, "no value");
  chmodSync(join(dir, "file-to-bitwarden.json"), 0o666);
  assert.equal(run(["--name", "Another made up", "--op", OP]).status, 4, "a config others can change is refused");
  chmodSync(join(dir, "file-to-bitwarden.json"), 0o600);
  put([login(), login({ id: "item-two" })]);
  assert.equal(run(["--name", "Made up login", "--op", OP, "--replace", "--mark", "item-old:2026-12-01T10:00:00.000Z"]).status, 4, "two items by that name: which one isn't clear");
  writeFileSync(join(dir, "session"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  const locked = run(["--name", "Another made up", "--op", OP]);
  assert.equal(locked.status, 4, "no session, nothing filed");
  assert.equal(locked.stdout + locked.stderr, "");
  assert.equal(vault().length, 2);
});
