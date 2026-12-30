import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { issue, redeem } from "../server/first-open.ts";
import { parse } from "yaml";
import {
  agentKeys,
  agentNames,
  configure,
  giveTools,
  profiles,
  read,
  restore,
  running,
} from "../deploy/get/hermes.mjs";
import { manage, service, show } from "../deploy/get/service.mjs";
import { TOKEN, sandbox, start, stop } from "./helpers.ts";
import { findChrome, launch } from "./cdp.ts";

function folder(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "baselyn home & "));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

test("a cut-off pipe and a machine without Hermes leave no files", (t) => {
  const home = folder(t);
  const script = readFileSync(join(import.meta.dirname, "../deploy/get.sh"), "utf8");
  const env = { HOME: home, HERMES_HOME: join(home, "absent"), PATH: "/usr/bin:/bin" };
  for (const input of [script.slice(0, script.length / 2), script.slice(0, script.lastIndexOf("baselyn_install"))]) {
    spawnSync("bash", [], { env, input });
    assert.deepEqual(readdirSync(home), []);
  }
  const missing = spawnSync("bash", [], { env, input: script, encoding: "utf8" });
  assert.equal(missing.status, 1);
  assert.match(
    missing.stdout.trim(),
    /^Install Hermes Agent first at https:\/\/hermes-agent\.nousresearch\.com\/ and try again\.$/,
  );
  assert.deepEqual(readdirSync(home), []);
});

test("run by an agent from a chat, setup stops before it changes anything", (t) => {
  const home = folder(t);
  const hermes = join(home, ".hermes"),
    script = join(import.meta.dirname, "../deploy/get.sh");
  mkdirSync(join(home, ".local/bin"), { recursive: true });
  mkdirSync(hermes);
  writeFileSync(join(home, ".local/bin/hermes"), "#!/bin/sh\nexit 9\n", { mode: 0o700 });
  const go = (extra = {}) =>
    spawnSync("bash", [script, "--repo", join(home, "absent")], {
      env: { HOME: home, HERMES_HOME: hermes, PATH: "/usr/bin:/bin", ...extra },
      encoding: "utf8",
    });
  const words = /^Run this yourself, in a Terminal window/;
  assert.match(go({ _HERMES_GATEWAY: "1" }).stdout, words);
  // Hermes doesn't always say so: the gateway is then one of the shell's own parents.
  writeFileSync(join(hermes, "gateway.pid"), JSON.stringify({ pid: process.pid, kind: "hermes-gateway" }, null, 1));
  assert.match(go().stdout, words);
  assert.equal(existsSync(join(home, ".local/opt")), false);
});

test("WSL without user services stops before creating any Baselyn files", (t) => {
  const home = folder(t);
  const bin = join(home, ".local/bin");
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(home, ".hermes"));
  for (const name of ["hermes", "systemctl", "curl", "git"])
    writeFileSync(join(bin, name), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  const result = spawnSync("bash", [join(import.meta.dirname, "../deploy/get.sh")], {
    env: { HOME: home, WSL_DISTRO_NAME: "Ubuntu", PATH: "/usr/bin:/bin" },
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /\/etc\/wsl\.conf/);
  assert.match(result.stdout, /\[boot\].*systemd=true/s);
  assert.match(result.stdout, /wsl --shutdown/);
  assert.deepEqual(readdirSync(join(home, ".local")), ["bin"]);
  assert.deepEqual(readdirSync(join(home, ".hermes")), []);
  assert.ok(!existsSync(join(home, ".config")));
});

test("on Linux, setup names the missing build tools before downloading the OS", (t) => {
  for (const WSL_DISTRO_NAME of ["", "Ubuntu"]) {
    const home = folder(t);
    const bin = join(home, ".local/bin");
    mkdirSync(bin, { recursive: true });
    mkdirSync(join(home, ".hermes"));
    for (const name of ["hermes", "systemctl", "python3"])
      writeFileSync(join(bin, name), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    writeFileSync(join(bin, "uname"), "#!/bin/sh\necho Linux\n", { mode: 0o700 });
    const result = spawnSync("/bin/bash", [join(import.meta.dirname, "../deploy/get.sh")], {
      env: { HOME: home, WSL_DISTRO_NAME, PATH: bin },
      encoding: "utf8",
    });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /sudo apt install build-essential python3/);
    assert.deepEqual(readdirSync(join(home, ".local")), ["bin"]);
  }
});

test("a gateway counts as running only while its process is there", () => {
  assert.ok(running(JSON.stringify({ pid: process.pid })));
  assert.ok(running(String(process.pid)));
  const gone = spawnSync(process.execPath, ["-e", "console.log(process.pid)"], { encoding: "utf8" }).stdout.trim();
  for (const record of ["", "{", "null", "0", "1", "-5", gone, JSON.stringify({ pid: Number(gone) })])
    assert.equal(running(record), false, record);
});

test("opening the browser never waits for it to close", async () => {
  const begin = (end?: (child: EventEmitter) => void) => () => {
    const child = Object.assign(new EventEmitter(), { unref() {} });
    if (end) setImmediate(() => end(child));
    return child;
  };
  assert.equal(await show(false, "page", false, begin() as any, 20), true);
  assert.equal(await show(false, "page", false, begin((c) => c.emit("exit", 0)) as any), true);
  assert.equal(await show(false, "page", false, begin((c) => c.emit("exit", 3)) as any), false);
  assert.equal(await show(false, "page", false, begin((c) => c.emit("error", new Error("missing"))) as any), false);
});

test("WSL passes only the private file path to the Windows opener, outside the command", async () => {
  const file = "/home/one & two/.config/baselyn-os/Open Baselyn.html";
  const begin = (cmd: string, args: string[], options: any) => {
    assert.equal(cmd, "powershell.exe");
    assert.ok(args.includes("-NoProfile"));
    assert.ok(!args.join(" ").includes(file));
    assert.match(args.at(-1)!, /-LiteralPath \$env:BASELYN_OPEN/);
    assert.equal(options.env.BASELYN_OPEN, file);
    assert.match(options.env.WSLENV, /BASELYN_OPEN\/p/);
    const child = Object.assign(new EventEmitter(), { unref() {} });
    setImmediate(() => child.emit("exit", 0));
    return child;
  };
  assert.equal(await show(false, file, true, begin as any), true);
});

test("only the newest ticket works, once and for less than ten minutes", (t) => {
  const file = join(folder(t), "ticket"),
    now = Date.now();
  const old = issue(file, TOKEN, now),
    ticket = issue(file, TOKEN, now);
  assert.equal(redeem(file, TOKEN, old, now), false);
  assert.equal(redeem(file, "wrong", ticket, now), false);
  assert.equal(redeem(file, TOKEN, ticket, now - 1), false);
  assert.equal(redeem(file, TOKEN, ticket, now + 600_000), false);
  assert.equal(redeem(file, TOKEN, ticket, now + 599_999), true);
  assert.equal(redeem(file, TOKEN, ticket, now + 599_999), false);
});

test("only a direct same-origin first open sets the existing owner cookie", async (t) => {
  const box = await sandbox(),
    file = join(box.dir, "first");
  const srv = await start(box, { BWOS_FIRST_OPEN: file });
  t.after(() => stop(srv));
  const url = box.base + "/os/login/first",
    ticket = issue(file, TOKEN);
  const page = await (await fetch(url)).text();
  assert.match(page, /history.replaceState/);
  assert.ok(!page.includes(ticket) && !page.includes(TOKEN));
  const post = (extra = {}) =>
    fetch(url, { method: "POST", headers: { origin: box.base, "x-baselyn-open": ticket, ...extra } });
  for (const headers of [
    { origin: "https://example.org" },
    { "x-forwarded-for": "127.0.0.1" },
    { "sec-fetch-site": "cross-site" },
  ]) {
    assert.equal((await post(headers)).status, 403);
  }
  const pair = await Promise.all([post(), post()]);
  assert.deepEqual(pair.map((r) => r.status).sort(), [204, 403]);
  const cookie = pair.find((r) => r.status === 204)!.headers.get("set-cookie")!;
  assert.match(cookie, /HttpOnly; SameSite=Strict/);
  const me = await fetch(box.base + "/os/api/me", { headers: { cookie: cookie.split(";")[0] } });
  assert.equal(((await me.json()) as any).role, "owner");
});

const found = findChrome();
test("a used link opens the OS for a browser that's signed in, and says what to do in one that isn't", { skip: "bin" in found ? undefined : found.why, timeout: 60_000 }, async (t) => {
  const box = await sandbox(),
    file = join(box.dir, "first");
  const srv = await start(box, { BWOS_FIRST_OPEN: file });
  const chrome = await launch((found as { bin: string }).bin);
  t.after(async () => { await chrome.close(); await stop(srv); });
  const link = box.base + "/os/login/first#" + issue(file, TOKEN);
  const page = await chrome.newPage({ width: 900, height: 600 });
  const words = "document.body.innerText";
  await page.goto(box.base + "/os/login/first#0000000000000." + "0".repeat(64));
  await page.waitFor(`${words}.includes("This Link Was Already Used")`, "what to do next");
  assert.match(await page.eval<string>(words), /Run the install command again/);
  if (process.env.BWOS_SHOTS) writeFileSync(join(process.env.BWOS_SHOTS, "used-link.png"), await page.shot());
  await page.goto(link);
  await page.waitFor("location.pathname === '/'", "the OS, signed in");
  await page.goto(link + "x"); // the same browser again, with a link that no longer counts
  await page.waitFor("location.pathname === '/'", "the OS again");
  assert.equal(await page.eval<number>("fetch('/os/api/me').then((r) => r.status)"), 200);
});

test("a shared gateway keeps working keys, adds one per live profile, and backs out just its own edits", async (t) => {
  const home = folder(t),
    key = "sample-existing-key-for-test-only";
  const api = createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/health") return res.end('{"platform":"hermes-agent"}');
    if (req.url !== "/v1/capabilities" || req.headers.authorization !== "Bearer " + key) res.statusCode = 401;
    res.end("{}");
  });
  await new Promise<void>((ok) => api.listen(0, "127.0.0.1", ok));
  t.after(() => api.close());
  const port = (api.address() as { port: number }).port;
  const file = join(home, ".env"),
    original = `API_SERVER_PORT=${port}\nAPI_SERVER_KEY='${key}'\n`;
  writeFileSync(file, original);
  const state = { changes: [] as any[], backups: join(home, "backups") };
  assert.ok((await configure(home, state, () => {})).ready);
  assert.deepEqual(state.changes, []);
  for (const dir of ["sales-team", "author", "empty", "gone", ".deleted"])
    mkdirSync(join(home, "profiles", dir), { recursive: true });
  for (const dir of ["sales-team", "author", "gone"])
    writeFileSync(join(home, "profiles", dir, "config.yaml"), "agent:\n  name: " + dir + "\n");
  writeFileSync(join(home, "profiles/.deleted/gone"), "deleted");
  const other = join(home, "profiles/author/.env");
  writeFileSync(other, "PLAN=local\n");
  const result = await configure(home, state, () => {});
  assert.deepEqual(
    result.list.map((p: any) => p.name),
    ["Hermes", "author", "sales-team"],
  );
  assert.equal(new Set(result.list.map((p: any) => p.key)).size, 3);
  assert.equal(result.list[0].key, key);
  for (const change of state.changes) assert.equal(statSync(change.backup).mode & 0o777, 0o600);
  const count = state.changes.length;
  await configure(home, state, () => {});
  assert.equal(state.changes.length, count);
  writeFileSync(other, read(other) + "LATER=yes\n");
  restore(state, () => {});
  assert.equal(read(file), original);
  assert.equal(read(other), "PLAN=local\nLATER=yes\n");
  assert.equal(existsSync(join(home, "profiles/sales-team/.env")), false);
  assert.equal(profiles(home).length, 3);
});

test("turning on a disabled API backs up the YAML and leaves later changes alone on removal", async (t) => {
  const home = folder(t);
  const yaml = join(home, "config.yaml");
  const occupied = createServer((_req, res) => res.end("{}"));
  await new Promise<void>((ok) => occupied.listen(0, "127.0.0.1", ok));
  t.after(() => occupied.close());
  const port = (occupied.address() as { port: number }).port;
  const original = `# existing preferences\nplatforms:\n  api_server:\n    enabled: false\n    host: 0.0.0.0\n    port: ${port}\n`;
  writeFileSync(yaml, original);
  const state = { changes: [] as any[], backups: join(home, "backups") };
  await configure(home, state, () => {});
  assert.equal(read(state.changes[0].backup), original);
  assert.match(read(yaml), /enabled: true/);
  assert.match(read(yaml), /host: 127\.0\.0\.1/);
  assert.notEqual(profiles(home)[0].port, port);
  assert.ok(read(yaml).includes("port: " + profiles(home)[0].port));
  assert.match(read(join(home, ".env")), /API_SERVER_HOST=127\.0\.0\.1/);
  writeFileSync(yaml, read(yaml) + "language: en\n");
  restore(state, () => {});
  assert.equal(read(yaml), original + "language: en\n");
  assert.equal(existsSync(join(home, ".env")), false);
});

test("LaunchAgents quote paths, keep secrets out of the plist and load, restart and unload in the user's GUI", (t) => {
  const home = folder(t),
    args = [home + "/node", "--env-file=" + home + "/env", "server/start.ts"];
  const unit = service({
    mac: true,
    home,
    name: "baselyn-os",
    args,
    cwd: home,
    path: "/bin",
    hermes: home,
    log: home + "/log",
  });
  const calls: string[] = [];
  let loaded = false;
  const invoke = (cmd: string, argv: string[]) => {
    assert.equal(cmd, "launchctl");
    if (argv[0] === "print") return loaded;
    if (argv[0] === "bootstrap") loaded = true;
    if (argv[0] === "bootout") loaded = false;
    calls.push(argv[0]);
    return true;
  };
  manage(true, unit, "start", false, invoke);
  const plist = read(unit.file);
  assert.match(plist, /&amp;/);
  assert.doesNotMatch(plist, /BWOS_TOKEN|HERMES_KEY/);
  assert.match(plist, /<key>KeepAlive<\/key><true\/>/);
  manage(true, unit, "start", false, invoke);
  manage(true, unit, "start", true, invoke);
  manage(true, unit, "remove", false, invoke);
  assert.deepEqual(calls, ["bootstrap", "kickstart", "bootout"]);
  assert.equal(existsSync(unit.file), false);
});

test("every agent gets the OS's tools under its own name, and removal leaves the settings as they were", (t) => {
  const home = folder(t);
  mkdirSync(join(home, "profiles/juno"), { recursive: true });
  const own = "# mine\nagent:\n  name: Nova\nmcp_servers:\n  files:\n    command: files-server\n";
  const juno = "mcp_servers:\nagent:\n  name: Juno\n"; // a heading with nothing under it
  const [main, second] = [join(home, "config.yaml"), join(home, "profiles/juno/config.yaml")];
  writeFileSync(main, own);
  writeFileSync(second, juno);
  const state = { changes: [] as any[], pending: false, backups: join(home, "backups") };
  const list = profiles(home);
  const where = { command: "/opt/node", script: "/opt/a core/bwos-mcp.mjs", env: "/conf/env", url: "http://127.0.0.1:4100" };
  const give = () => giveTools(state, () => {}, list, agentNames(list), where);
  give();
  assert.ok(state.pending, "Hermes restarts to read them");
  const entry = (file: string) => parse(read(file)).mcp_servers.baselyn;
  assert.deepEqual(entry(main), {
    command: "/opt/node",
    args: ["/opt/a core/bwos-mcp.mjs"],
    env: { BWOS_ENV: "/conf/env", BWOS_URL: "http://127.0.0.1:4100", BWOS_AGENT: "nova" },
  });
  assert.equal(entry(second).env.BWOS_AGENT, "juno");
  assert.equal(parse(read(main)).mcp_servers.files.command, "files-server");
  const count = state.changes.length;
  give();
  assert.equal(state.changes.length, count, "a second run changes nothing");
  writeFileSync(main, read(main) + "language: en\n");
  restore(state, () => {});
  assert.equal(read(main), own + "language: en\n");
  assert.equal(read(second), juno);
});

test("two agents never share a name on their keys, and a key that's there stays", () => {
  const names = (...list: [string, string][]) => [...agentNames(list.map(([id, name]) => ({ id, name }))).values()];
  assert.deepEqual(names(["default", "Hermes"], ["sky-blue", "Sky Blue"]), ["hermes", "sky-blue"]);
  assert.deepEqual(names(["default", "Nova"], ["other", "nova"]), ["default", "other"]);
  assert.deepEqual(names(["default", "Nova"], ["nova", "Juno"]), ["default", "juno"]);
  assert.deepEqual(names(["default", "山"]), ["default"]);
  const first = agentKeys("", ["nova"]);
  assert.match(first, /^nova:[a-f0-9]{64}$/);
  const more = agentKeys(first, ["nova", "juno"]).split(",");
  assert.equal(more[0], first);
  assert.match(more[1], /^juno:[a-f0-9]{64}$/);
});
