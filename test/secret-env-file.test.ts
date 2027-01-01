// server/env-file.ts: one key set in the OS's env file, as Lane E's secret card loads an os: place. Every reader we ship
// (systemd's EnvironmentFile=, a shell sourcing it, the Python line rewriters in deploy/vm) must read the same value,
// every other line stays byte for byte, and a write that can't be made safely changes nothing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUSY, envLineProblem, envLockPath, EnvKeyThere, setEnvLine, sweepEnvTemps, systemdEntries } from "../server/env-file.ts";

const NAME = "SQUARE_ACCESS_TOKEN";
const SIGN_IN = join(import.meta.dirname, "..", "deploy", "vm", "sign-in.sh");
const HOUSE = !existsSync(SIGN_IN) && "deploy/vm isn't in this checkout (the public copy)";
const OTHER = "# The OS's secrets (chmod 600)\nBWOS_TOKEN=owner-made-up-token-xxxxxxxxxxxx\nexport HERMES_KEY_MIRA='made up'\n\nXAI_API_KEY=\"fake-xai-key\"\n";

const box = () => mkdtempSync(join(tmpdir(), "bwos-envfile-"));
function envFile(text: string, mode = 0o600) {
  const dir = box(), path = join(dir, "env");
  writeFileSync(path, text, { mode });
  chmodSync(path, mode);
  return { dir, path };
}
// what systemd ends up with for a name (the last good line wins), in both readings of a comment that ends in a backslash
const systemdSays = (text: string, name: string, oldComments: boolean) =>
  systemdEntries(text, oldComments).filter((e) => e.key === name).at(-1)?.value;
// what a shell sourcing the file (set -a; . env) ends up with
const shellSays = (shell: string, path: string, name: string) => {
  const r = spawnSync(shell, ["-c", `set -a; . "$1"; printf %s "$${name}"`, "sh", path], { encoding: "utf8", env: { PATH: process.env.PATH ?? "" } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};

const AWKWARD = [
  "EAAAfake-plain-0123456789", "has a space", "  spaces at both ends  ", "hash # not a comment", "#starts-with-hash",
  ";starts-with-semicolon", "dollar $HOME and ${PATH} and $(id)", "back\\slash and ends with \\", "single ' quote",
  "double \" quote", "both ' and \" and \\ and $ and `tick`", "equals=sign==", "semi;colon & amp | pipe > gt < lt",
  "tab\there", "unicode ünï € 鍵", "'", "\"", "\\", "$", "`", "= ' \\' \\\" \\$ \\`",
];

test("awkward values read the same in systemd, dash and bash; other lines stay byte for byte", async () => {
  for (const value of AWKWARD) {
    const { path } = envFile(OTHER);
    await setEnvLine(path, NAME, value);
    const text = readFileSync(path, "utf8");
    assert.ok(text.startsWith(OTHER), `other lines unchanged for ${JSON.stringify(value)}`);
    assert.equal(text.split("\n").filter(Boolean).length, OTHER.split("\n").filter(Boolean).length + 1, "one line added");
    for (const old of [false, true]) assert.equal(systemdSays(text, NAME, old), value, `systemd (${old ? "before" : "since"} v254) reads ${JSON.stringify(value)}`);
    for (const shell of ["dash", "bash"]) assert.equal(shellSays(shell, path, NAME), value, `${shell} reads ${JSON.stringify(value)}`);
    // the others still read as they did
    assert.equal(systemdSays(text, "XAI_API_KEY", false), "fake-xai-key");
    assert.equal(shellSays("dash", path, "HERMES_KEY_MIRA"), "made up");
  }
});

test("the Python line rewriters keep the line as written (sign-in.sh adds a sign-in after it)", { skip: HOUSE }, async () => {
  for (const value of AWKWARD) {
    const { path } = envFile(OTHER);
    await setEnvLine(path, NAME, value);
    const ours = readFileSync(path, "utf8").split("\n").find((l) => l.startsWith(NAME + "="));
    const r = spawnSync("bash", [SIGN_IN, "add", "robin", "viewer"], { input: "made-up-code-xxxxxxxxxxxxxxxxxxxx", encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: tmpdir(), BWOS_ENV: path } });
    assert.equal(r.status, 0, r.stderr);
    const after = readFileSync(path, "utf8");
    assert.ok(after.split("\n").includes(ours!), `sign-in.sh left ${JSON.stringify(value)}'s line alone`);
    assert.equal(systemdSays(after, NAME, false), value);
    assert.equal(shellSays("dash", path, NAME), value);
  }
});

test("a value no reader can agree on is refused, in words that say why, and the file isn't touched", async () => {
  assert.equal(envLineProblem("one\ntwo"), "line");
  assert.equal(envLineProblem("one\rtwo"), "line");
  assert.equal(envLineProblem("one\r\n"), "line");
  for (const bad of ["nul\0", "bell\x07", "del\x7f", "vt\x0b", "ff\x0c", "fs\x1c", "gs\x1d", "rs\x1e", "nel\x85", "ls ", "ps ", "lone \ud800 surrogate", "lone \udc00"]) {
    assert.equal(envLineProblem(bad), "char", JSON.stringify(bad));
  }
  assert.equal(envLineProblem("tab\tis fine"), null);
  const { path } = envFile(OTHER);
  for (const bad of ["two\nlines", "nul\0", "ls x"]) await assert.rejects(() => setEnvLine(path, NAME, bad), (e: Error) => !e.message.includes(bad) && /line|character/.test(e.message));
  assert.equal(readFileSync(path, "utf8"), OTHER);
});

test("old lines for the name go (export ones too); everything else, CRLF and comments included, is left exactly", async () => {
  const before = [
    "# top\r\n", "A=1\r\n", "SQUARE_ACCESS_TOKEN=old-one\n", "B=\"multi\nline\"\n", "  export SQUARE_ACCESS_TOKEN='old two'\n",
    "# another comment\n", "C=keep me\n", "D='last line, no newline'",
  ];
  const { path } = envFile(before.join(""));
  await setEnvLine(path, NAME, "new-made-up-value");
  const keep = before.filter((l) => !l.includes(NAME));
  assert.equal(readFileSync(path, "utf8"), keep.join("") + "\nSQUARE_ACCESS_TOKEN='new-made-up-value'\n");
  const text = readFileSync(path, "utf8");
  assert.equal(systemdEntries(text, false).filter((e) => e.key.endsWith(NAME)).length, 1);
  assert.equal(systemdSays(text, "B", false), "multi\nline");
  assert.equal(shellSays("dash", path, NAME), "new-made-up-value");
});

test("a comment ending in a backslash: the line goes after a blank one, so older systemd doesn't swallow it", async () => {
  const { path } = envFile("A=1\n# ends in a backslash \\\n");
  await setEnvLine(path, NAME, "made-up");
  const text = readFileSync(path, "utf8");
  assert.equal(text, "A=1\n# ends in a backslash \\\n\nSQUARE_ACCESS_TOKEN='made-up'\n");
  for (const old of [false, true]) assert.equal(systemdSays(text, NAME, old), "made-up");
});

test("a file that ends inside a quote is refused: nothing after it would be read as written", async () => {
  for (const text of ["A=\"never closed\n", "A='never closed\n"]) {
    const { path } = envFile(text);
    await assert.rejects(() => setEnvLine(path, NAME, "made-up"), /Nothing was saved/);
    assert.equal(readFileSync(path, "utf8"), text);
  }
  // a last line that ends in a backslash: the blank line after it ends it for systemd and the shell alike
  const { path } = envFile("A=ok \\\n");
  await setEnvLine(path, NAME, "made-up");
  assert.equal(readFileSync(path, "utf8"), "A=ok \\\n\nSQUARE_ACCESS_TOKEN='made-up'\n");
  for (const old of [false, true]) assert.equal(systemdSays(readFileSync(path, "utf8"), NAME, old), "made-up");
  assert.equal(shellSays("dash", path, NAME), "made-up");
});

test("mode 600, one copy of the file before, newest two kept", async () => {
  const { dir, path } = envFile(OTHER, 0o640);
  for (let n = 0; n < 4; n++) await setEnvLine(path, NAME, `made-up-${n}`);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  const backups = readdirSync(dir).filter((f) => f.startsWith("env.bak-bwos-"));
  assert.equal(backups.length, 2);
  for (const b of backups) assert.equal(statSync(join(dir, b)).mode & 0o777, 0o600);
  assert.ok(backups.map((b) => readFileSync(join(dir, b), "utf8")).sort().join("|").includes("made-up-2"), "the newest copies are the ones kept");
  assert.deepEqual(readdirSync(dir).filter((f) => f.includes("tmp")), [], "no temp file left");
});

test("killed between the temp file and the rename: the old file is still there, whole", async () => {
  const { dir, path } = envFile(OTHER);
  const script = `import { setEnvLine } from ${JSON.stringify(join(import.meta.dirname, "..", "server", "env-file.ts"))};
await setEnvLine(process.argv[1], "${NAME}", "made-up-never-saved", { beforeRename: () => process.kill(process.pid, "SIGKILL") });`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script, path], { encoding: "utf8" });
  assert.equal(r.signal, "SIGKILL");
  assert.equal(readFileSync(path, "utf8"), OTHER);
  // the next save clears what the killed one left
  await setEnvLine(path, NAME, "made-up-saved");
  assert.deepEqual(readdirSync(dir).filter((f) => f.includes("tmp")), []);
  assert.equal(systemdSays(readFileSync(path, "utf8"), NAME, false), "made-up-saved");
});

test("a file changed while saving, a link, or a missing file: refused, nothing written", async () => {
  const { path } = envFile(OTHER);
  await assert.rejects(() => setEnvLine(path, NAME, "made-up", { beforeRename: () => writeFileSync(path, OTHER + "Z=1\n") }), /changed while/);
  assert.equal(readFileSync(path, "utf8"), OTHER + "Z=1\n");
  const dir = box(), link = join(dir, "env");
  symlinkSync(path, link);
  await assert.rejects(() => setEnvLine(link, NAME, "made-up"), /Nothing was saved/);
  await assert.rejects(() => setEnvLine(join(dir, "nope"), NAME, "made-up"), /no settings file/);
});

test("a byte-order mark and Unicode noncharacters are refused (systemd 255 refuses a value holding one); other letters are fine", async () => {
  for (const bad of ["﻿made-up", "made﻿up", "made-up﷐", "made-up﷯", "made-up￾", "made-up￿", "made-up\u{1fffe}", "made-up\u{10ffff}"])
    assert.equal(envLineProblem(bad), "char", JSON.stringify(bad));
  for (const fine of ["made-up﷏", "made-upﷰ", "made-up \u{1f511} key", "made-up\u{10fffd}"]) assert.equal(envLineProblem(fine), null, JSON.stringify(fine));
  const { path } = envFile(OTHER);
  await assert.rejects(() => setEnvLine(path, NAME, "made-up﷐"), /character/);
  assert.equal(readFileSync(path, "utf8"), OTHER);
});

test("the name's line holding something else too (a second assignment, a command): refused, so nothing on it is lost", async () => {
  for (const line of [`${NAME}=old OTHER_KEY=kept`, `${NAME}=old; echo made-up`, `export ${NAME}=old && true`, `${NAME}=old|cat`]) {
    const text = `A=1\n${line}\nB=2\n`;
    const { path } = envFile(text);
    await assert.rejects(() => setEnvLine(path, NAME, "made-up"), (e: Error) => e.message === "The OS's settings file has something else on the same line as this key, so it wasn't changed. Nothing was saved.", line);
    assert.equal(readFileSync(path, "utf8"), text);
  }
  // a comment after it, or quotes holding what looks like more, is one assignment
  for (const line of [`${NAME}=old # was the test key`, `${NAME}='old two=three; four'`, `export ${NAME}="old"`]) {
    const { path } = envFile(`A=1\n${line}\n`);
    await setEnvLine(path, NAME, "made-up-new");
    assert.equal(readFileSync(path, "utf8"), `A=1\n${NAME}='made-up-new'\n`, line);
  }
});

// Someone else holding the env file's lock: a process with flock(2) on it, as every writer takes it (server/env-file.ts).
const HOLD = `import fcntl, os, sys, time
fd = os.open(sys.argv[1], os.O_RDWR | os.O_CREAT, 0o600)
fcntl.flock(fd, fcntl.LOCK_EX)
print("held", flush=True)
time.sleep(float(sys.argv[2]))`;
async function holdLock(path: string, seconds: number): Promise<ChildProcess> {
  const p = spawn("/usr/bin/python3", ["-I", "-c", HOLD, envLockPath(path), String(seconds)], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise<void>((done, fail) => { p.stdout!.once("data", () => done()); p.once("exit", () => fail(new Error("the holder ended"))); });
  return p;
}
const gone = (p: ChildProcess) => new Promise<void>((done) => { if (p.exitCode !== null || p.signalCode) done(); else p.once("exit", () => done()); });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("one writer at a time: a kernel lock, waited on, never taken over by its age; a holder that dies lets go at once", async () => {
  const { dir, path } = envFile(OTHER);
  const holder = await holdLock(path, 60);
  // a lock file an hour old means nothing: only whether a living holder has it
  const old = (Date.now() - 3_600_000) / 1000;
  utimesSync(envLockPath(path), old, old);
  const started = Date.now();
  await assert.rejects(() => setEnvLine(path, NAME, "made-up-busy"), (e: Error) => e.message === BUSY);
  assert.ok(Date.now() - started >= 2500, "it waited for the other writer first");
  assert.equal(readFileSync(path, "utf8"), OTHER);
  // the holder dies (killed: no chance to let go itself): the kernel lets go, and the next write goes at once
  holder.kill("SIGKILL");
  await gone(holder);
  const quick = Date.now();
  await setEnvLine(path, NAME, "made-up-after-the-holder-died");
  assert.ok(Date.now() - quick < 2000, `${Date.now() - quick} ms`);
  assert.equal(systemdSays(readFileSync(path, "utf8"), NAME, false), "made-up-after-the-holder-died");
  // the lock is one file, in the file's folder resolved, kept (a lock file is never taken over or removed)
  assert.equal(envLockPath(join(dir, ".", "env")), join(dir, ".env.lock"));
  const st = lstatSync(join(dir, ".env.lock"));
  assert.ok(st.isFile() && (st.mode & 0o777) === 0o600);
  // a lock file that isn't a plain file of this user's: no lock can be taken, so nothing is written
  const other = envFile(OTHER);
  symlinkSync(join(other.dir, "elsewhere"), join(other.dir, ".env.lock"));
  await assert.rejects(() => setEnvLine(other.path, NAME, "made-up"), (e: Error) => e.message === "The OS's settings file can't be locked on this computer, so it wasn't changed. Nothing was saved.");
  assert.equal(readFileSync(other.path, "utf8"), OTHER);
  assert.equal(existsSync(join(other.dir, "elsewhere")), false);
});

test("a slow writer still living past 30 seconds is never walked in on (Node and sign-in.sh both wait, then refuse)", { skip: HOUSE, timeout: 60_000 }, async () => {
  const { path } = envFile(OTHER);
  const holder = await holdLock(path, 40);
  await sleep(31_000);
  await assert.rejects(() => setEnvLine(path, NAME, "made-up-late"), (e: Error) => e.message === BUSY);
  const r = spawnSync("bash", [SIGN_IN, "add", "robin", "viewer"], { input: "made-up-code-xxxxxxxxxxxxxxxxxxxx", encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: tmpdir(), BWOS_ENV: path } });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /being changed by something else right now; nothing changed/);
  assert.equal(readFileSync(path, "utf8"), OTHER, "nothing walked in on the living writer");
  holder.kill("SIGKILL");
  await gone(holder);
});

test("two writers racing: each waits its turn, and every write is there after", { skip: HOUSE }, async () => {
  const { path } = envFile(OTHER);
  const script = spawn("bash", [SIGN_IN, "add", "robin", "viewer"], { stdio: ["pipe", "ignore", "pipe"], env: { PATH: process.env.PATH ?? "", HOME: tmpdir(), BWOS_ENV: path } });
  script.stdin!.end("made-up-code-xxxxxxxxxxxxxxxxxxxx");
  const ended = new Promise<number | null>((done) => script.once("exit", (code) => done(code)));
  await Promise.all([setEnvLine(path, "MADE_UP_A", "made-up-a"), setEnvLine(path, "MADE_UP_B", "made-up-b"), setEnvLine(path, "MADE_UP_C", "made-up-c")]);
  assert.equal(await ended, 0);
  const text = readFileSync(path, "utf8");
  for (const [k, v] of [["MADE_UP_A", "made-up-a"], ["MADE_UP_B", "made-up-b"], ["MADE_UP_C", "made-up-c"]]) assert.equal(systemdSays(text, k, false), v, k);
  assert.match(text, /^BWOS_USERS=robin:viewer:made-up-code-x+$/m);
  assert.ok(text.startsWith(OTHER.slice(0, 30)), "the other lines stay");
});

test("ifAbsent: under the lock, a key already in the file is left alone and nothing is written", async () => {
  const { path } = envFile(OTHER + `${NAME}='made-up-already'\n`);
  await assert.rejects(() => setEnvLine(path, NAME, "made-up-new", { ifAbsent: true }), EnvKeyThere);
  assert.equal(systemdSays(readFileSync(path, "utf8"), NAME, false), "made-up-already");
  const fresh = envFile(OTHER);
  await setEnvLine(fresh.path, NAME, "made-up-new", { ifAbsent: true });
  assert.equal(systemdSays(readFileSync(fresh.path, "utf8"), NAME, false), "made-up-new");
});

test("a failure before the rename leaves the file and no temp file; one after it is reported as written, never \"nothing saved\"", async () => {
  const { dir, path } = envFile(OTHER);
  await assert.rejects(() => setEnvLine(path, NAME, "made-up-never", { beforeRename: () => { throw new Error("made-up failure"); } }), /made-up failure/);
  assert.equal(readFileSync(path, "utf8"), OTHER);
  assert.deepEqual(readdirSync(dir).filter((f) => f.includes("tmp")), [], "the failed save's temp file went at once");
  assert.deepEqual(await setEnvLine(path, NAME, "made-up-one"), { synced: true });
  // the folder can be written but not opened to flush it: the new file is in place, and the answer says it wasn't flushed
  const written = await setEnvLine(path, NAME, "made-up-two", { beforeRename: () => chmodSync(dir, 0o300) });
  chmodSync(dir, 0o700);
  assert.deepEqual(written, { synced: false });
  assert.equal(systemdSays(readFileSync(path, "utf8"), NAME, false), "made-up-two");
});

test("temp files a killed save left are swept (the OS does it at start): only its own, by name", async () => {
  const { dir, path } = envFile(OTHER);
  writeFileSync(join(dir, ".env.tmp-bwos-0a1b2c3d4e5f"), "made-up whole file", { mode: 0o600 });
  writeFileSync(join(dir, ".env.tmp-other"), "not ours", { mode: 0o600 });
  writeFileSync(join(dir, ".envy.tmp-bwos-0a1b2c3d4e5f"), "another file's", { mode: 0o600 });
  sweepEnvTemps(path);
  assert.deepEqual(readdirSync(dir).sort(), [".env.tmp-other", ".envy.tmp-bwos-0a1b2c3d4e5f", "env"]);
});

test("each of the four writers honors a lock another holds; all name the same file (BWOS_ENV too); copies are 600 from the start", { skip: HOUSE }, async () => {
  const FAMILY = join(import.meta.dirname, "..", "deploy", "vm", "family-copy-key.sh");
  const AGENT_KEY_VM = join(import.meta.dirname, "..", "scripts", "bwos-agent-key-vm.py");
  const edit = /EDIT=\$\(cat <<'PY'\n([\s\S]*?)\nPY\n\)/.exec(readFileSync(FAMILY, "utf8"))![1];
  // bwos-agent-key-vm.py ends by restarting the OS: a stand-in systemctl that only notes it was asked, first on PATH,
  // and a home of its own, so nothing on this machine is touched
  const home = box(), bin = join(home, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "systemctl"), `#!/bin/sh\necho "$@" >> "${join(home, "systemctl.asked")}"\n`, { mode: 0o755 });
  const runs: Record<string, (path: string) => ReturnType<typeof spawnSync>> = {
    "sign-in.sh": (path) => spawnSync("bash", [SIGN_IN, "add", "robin", "viewer"], { input: "made-up-code-xxxxxxxxxxxxxxxxxxxx", encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: tmpdir(), BWOS_ENV: path } }),
    "family-copy-key.sh": (path) => spawnSync("python3", ["-I", "-c", edit, path, "BWOS_FAMILY_SYNC_KEY", "set"], { input: "made-up-family-key-xxxxxxxxxxxxxxxx", encoding: "utf8", env: { PATH: process.env.PATH ?? "" } }),
    // (BWOS_ENV names the file: that install's own default doesn't exist in this home, so it must be read)
    "bwos-agent-key-vm.py": (path) => spawnSync("python3", ["-I", AGENT_KEY_VM, "madeupagent", "--quiet"], { encoding: "utf8", env: { PATH: `${bin}:${process.env.PATH ?? ""}`, HOME: home, BWOS_ENV: path } }),
  };
  for (const [who, run] of Object.entries(runs)) {
    // the OS's own writer holds the lock (paused before its rename): the script waits, then refuses, changing nothing
    const { dir, path } = envFile(OTHER, 0o640);
    let busy: ReturnType<typeof spawnSync> | null = null;
    await setEnvLine(path, "MADE_UP_FIRST", "made-up-first", { beforeRename: () => { busy = run(path); } });
    assert.notEqual(busy!.status, 0, who);
    assert.match(String(busy!.stderr), /being changed by something else right now; nothing changed/, who);
    assert.equal(systemdSays(readFileSync(path, "utf8"), "MADE_UP_FIRST", false), "made-up-first", `${who} left the OS's write alone`);
    // a script holding it: the OS waits, then refuses (the python holder stands in for a script mid-write)
    const holder = await holdLock(path, 30);
    await assert.rejects(() => setEnvLine(path, NAME, "made-up-held"), (e: Error) => e.message === BUSY);
    holder.kill("SIGKILL");
    await gone(holder);
    // free: the script writes, and its copy of the file as it was is 600 from the start (the file itself is 640 here)
    chmodSync(path, 0o640);
    const done = run(path);
    assert.equal(done.status, 0, `${who}: ${done.stderr}`);
    const copies = readdirSync(dir).filter((f) => f.startsWith("env.bak-") && !f.startsWith("env.bak-bwos-"));
    if (who !== "family-copy-key.sh" || copies.length) assert.ok(copies.length >= 1, `${who} kept a copy`);
    for (const c of copies) assert.equal(statSync(join(dir, c)).mode & 0o777, 0o600, `${who}: ${c}`);
    assert.deepEqual(readdirSync(dir).filter((f) => /tmp|^\.env\.[^l]/.test(f)), [], `${who}: no temp file left`);
  }
  // bwos-agent-key-vm.py no longer writes through a temp name anyone could guess: a link put there in advance is left
  // alone, and so is what it points at
  const { dir, path } = envFile(OTHER);
  const victim = join(dir, "victim");
  writeFileSync(victim, "made-up victim\n");
  symlinkSync(victim, `${path}.tmp-agentkey`);
  assert.equal(runs["bwos-agent-key-vm.py"](path).status, 0);
  assert.equal(readFileSync(victim, "utf8"), "made-up victim\n");
  assert.match(readFileSync(path, "utf8"), /^BWOS_AGENT_KEYS=madeupagent:[0-9a-f]{64}$/m);
  assert.match(readFileSync(join(home, "systemctl.asked"), "utf8"), /--user restart bruce-works-os/, "the stand-in systemctl was what it asked");
});

// BWOS_REAL_SYSTEMD=1: systemd itself reads each file, in a transient user unit that only prints its environment
// (`systemd-run --user`; nothing else on the machine is touched). Off by default: not every machine has a user manager.
test("the real systemd reads every awkward value as written", { skip: process.env.BWOS_REAL_SYSTEMD ? false : "set BWOS_REAL_SYSTEMD=1 to ask the real systemd" }, async () => {
  const run = (path: string) => spawnSync("systemd-run", ["--user", "--wait", "--pipe", "--quiet", "--collect", "-p", `EnvironmentFile=${path}`, "/usr/bin/env", "-0"], { encoding: "utf8", timeout: 30_000 });
  const read = (path: string): Record<string, string> => {
    const r = run(path);
    assert.equal(r.status, 0, r.stderr);
    return Object.fromEntries(r.stdout.split("\0").filter(Boolean).map((kv) => [kv.slice(0, kv.indexOf("=")), kv.slice(kv.indexOf("=") + 1)]));
  };
  for (const value of AWKWARD) {
    const { path } = envFile(OTHER);
    const before = read(path);
    await setEnvLine(path, NAME, value);
    const env = read(path);
    assert.equal(env[NAME], value, `systemd reads ${JSON.stringify(value)}`);
    assert.equal(env.XAI_API_KEY, "fake-xai-key");
    // the file's other lines read as they did (systemd skips an "export NAME=" line altogether, before and after)
    for (const k of ["BWOS_TOKEN", "XAI_API_KEY", "HERMES_KEY_MIRA"]) assert.equal(env[k], before[k], k);
  }
  // and why a noncharacter is refused: written by hand, systemd won't start the unit at all (systemd 255 on Helios,
  // 2026-12-09), or at least doesn't give it back as written
  const odd = "made-up\ufdd0";
  const { path } = envFile(`${NAME}='${odd}'\n`);
  const r = run(path);
  assert.ok(r.status !== 0 || !r.stdout.includes(`${NAME}=${odd}\0`));
});
