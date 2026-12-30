import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import {
  cpSync,
  symlinkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
  existsSync,
  readdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { parseEnv } from "node:util";
import { parse } from "yaml";
import { read } from "../deploy/get/hermes.mjs";
import {
  address,
  bindAddress,
  lineEnv,
  localName,
  phoneVersionIssue,
  provision,
  removePlugins,
  supported,
} from "../deploy/get/phones.mjs";

function box(t: TestContext) {
  const home = mkdtempSync(join(realpathSync(process.platform === "darwin" ? "/tmp" : tmpdir()), "line home "));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const folder = join(home, "line"),
    hh = join(home, "hermes"),
    source = join(home, "source");
  for (const dir of [source, hh]) mkdirSync(dir);
  const journal = { backups: join(home, "backups"), plugins: [], changes: [], pending: false, restart: false };
  const cfg = { instance: { product: "Baselyn OS", owner: "Me" }, appLine: {} };
  writeFileSync(join(source, "plugin.yaml"), "name: bwapp\nversion: 1\n");
  const install = () => provision(folder, hh, cfg, journal, () => {}, "192.168.50.12", source);
  return { home, hh, folder, source, journal, cfg, install };
}

test("the shipped adapter decides which Hermes versions may connect", (t) => {
  const earlier = ">=0.23.2,!=1.0.0,!=1.0.1,<1.0.4";
  for (const version of ["0.23.1", "1.0.0", "1.0.1", "1.0.4", "1.1.2", "1.0.3rc1", ""])
    assert.equal(supported(version, earlier), false);
  for (const version of ["0.23.2", "1.0.2", "1.0.3"]) assert.ok(supported(version, earlier));
  assert.ok(supported("1.1.2", ">=1.0.2, <=1.1.2"));
  assert.ok(!supported("1.1.2", "*"));
  const { home } = box(t);
  const cli = join(home, "fake-cli");
  writeFileSync(cli, '#!/bin/sh\necho "Hermes Agent v1.1.2 (release)"\n', { mode: 0o700 });
  const manifest = parse(read(join(import.meta.dirname, "../deploy/phone-line/hermes-plugin/bwapp/plugin.yaml")));
  assert.ok(supported("1.1.2", manifest.requires_hermes));
  assert.equal(phoneVersionIssue(cli), null);
  for (const version of ["1.0.4", "1.0.8", "1.1.0", "1.1.1", "1.2.0"]) {
    writeFileSync(cli, `#!/bin/sh\necho "Hermes Agent v${version} (release)"\n`);
    assert.equal(phoneVersionIssue(cli), version === "1.2.0" ? "version" : "update");
  }
});

test("a new start selects the current private address and never a wildcard, public or Docker address", () => {
  const ip = (address: string) => ({ family: "IPv4", internal: false, address });
  const others = { docker0: [ip("172.17.0.1")], bad: [ip("0.0.0.0"), ip("203.0.113.1"), ip("172.32.0.1")] };
  assert.equal(address(others), undefined);
  for (const host of ["192.168.50.12", "10.0.1.2", "172.31.7.3"])
    assert.equal(address({ ...others, en0: [ip(host)] }), host);
  // a network inside this computer, listed first
  assert.equal(address({ bridge100: [ip("192.168.64.1")], wg0: [ip("10.8.0.2")], en0: [ip("192.168.1.4")] }), "192.168.1.4");
});

test("the address in use stays while the computer has it, and its own name goes in the code beside it", async (t) => {
  const ip = (address: string) => ({ family: "IPv4", internal: false, address });
  const both = { eth0: [ip("192.168.1.9")], wlan0: [ip("192.168.1.4")] };
  assert.equal(address(both, "192.168.1.4"), "192.168.1.4");
  assert.equal(address(both, "192.168.1.77"), "192.168.1.9");
  const says = (stdout: string) => (() => ({ stdout })) as any;
  assert.equal(localName(true, says("Sams-Mac-mini\n")), "sams-mac-mini.local");
  for (const name of ["", "two words", "-x", "a.b", "x".repeat(64)]) assert.equal(localName(true, says(name)), null);
  const { home } = box(t);
  const file = join(home, "config.json");
  writeFileSync(file, JSON.stringify({ id: "x", direct: { host: "192.168.1.4", port: 0, route: "home" }, routes: [] }));
  await bindAddress(file, "127.0.0.1", "sams-mac-mini.local");
  const saved = JSON.parse(read(file));
  assert.deepEqual(saved.routes, ["http://127.0.0.1:0", "http://sams-mac-mini.local:0"]);
  assert.equal(saved.id, "x");
});

test("private line identity, keys and adapter copies survive rerun and update, then restore both profiles", (t) => {
  const { hh, folder, journal, source, cfg, install } = box(t);
  const other = join(hh, "profiles/sky-blue");
  const prior = join(other, "plugins/bwapp");
  mkdirSync(prior, { recursive: true });
  writeFileSync(join(prior, "old.py"), "# original\n");
  const first = "plugins:\n  enabled: [sample]\nstreaming:\n  enabled: false\n  cursor: '*'\n";
  writeFileSync(join(hh, "config.yaml"), first);
  writeFileSync(join(other, ".env"), "LANG=en\n");
  const shared = install();
  const { BWAPP_CONFIG_PATH: config, BWAPP_ENV_PATH: env } = lineEnv(folder);
  for (const path of [config, env]) assert.equal(statSync(path).mode & 0o777, 0o600);
  for (const dir of ["", "state", "admin", "os", "bridge", "handoff"])
    assert.equal(statSync(join(folder, dir)).mode & 0o777, 0o700);
  const keys = parseEnv(read(env)),
    details = JSON.parse(read(config));
  assert.equal(new Set(Object.values(keys)).size, 5);
  assert.ok(
    Object.values(keys).every(
      (v) => /^[0-9a-f]{64}$/.test(v) && !read(config).includes(v) && !JSON.stringify(journal).includes(v),
    ),
  );
  assert.equal(Object.keys(shared).length, 2);
  assert.equal(shared.BWAPP_ADMIN_KEY, keys.BWAPP_ADMIN_KEY);
  assert.equal(shared.BWOS_APP_LINE_LOCAL_KEY, keys.BWOS_APP_LINE_LOCAL_KEY);
  assert.deepEqual(cfg.appLine, {
    adminSocket: details.adminSocket,
    osSocket: details.osSocket,
    uploadSpool: details.handoff,
  });
  for (const [i, dir] of [hh, other].entries()) {
    const yaml = parse(read(join(dir, "config.yaml"))),
      env = parseEnv(read(join(dir, ".env")));
    assert.deepEqual(yaml.streaming, i ? { enabled: true, cursor: "" } : { enabled: false, cursor: "*" });
    assert.equal(yaml.platforms.bwapp.enabled, true);
    assert.equal(yaml.display.platforms.bwapp.tool_progress, "off");
    assert.deepEqual(yaml.plugins.enabled, i ? ["bwapp"] : ["sample", "bwapp"]);
    assert.equal(env.BWAPP_LINE_KEY, keys[details.profiles[i].bridgeKeyEnv]);
    assert.equal(env.BWAPP_LINE_URL, "unix://" + details.bridgeSocket);
    assert.equal(env.BWAPP_LINE_HANDOFF, details.handoff);
    assert.equal(env.BWAPP_ALLOWED_USERS, "bwapp-owner");
  }
  journal.pending = journal.restart = false;
  const count = journal.changes.length;
  install();
  assert.equal(journal.changes.length, count);
  assert.equal(journal.pending || journal.restart, false);
  writeFileSync(join(source, "plugin.yaml"), "name: bwapp\nversion: 2\n");
  install();
  assert.ok(journal.pending);
  assert.deepEqual(keys, parseEnv(read(env)));
  assert.deepEqual(details, JSON.parse(read(config)));
  assert.match(read(join(prior, "plugin.yaml")), /version: 2/);
  removePlugins(journal, () => {});
  assert.equal(read(join(hh, "config.yaml")), first);
  assert.ok(!existsSync(join(hh, ".env")));
  assert.ok(!existsSync(join(hh, "plugins")));
  assert.deepEqual(readdirSync(prior), ["old.py"]);
  assert.equal(read(join(other, ".env")), "LANG=en\n");
  assert.ok(!existsSync(join(other, "config.yaml")));
});

test("uninstall recognizes Hermes normalizing the phone's off setting to false", (t) => {
  const { hh, journal, install } = box(t);
  const file = join(hh, "config.yaml");
  const original = "# a comment\nmodel:   custom\n";
  writeFileSync(file, original);
  install();
  assert.ok(read(file).includes('tool_progress: "off"'));
  const cfg = parse(read(file));
  cfg.display.platforms.bwapp.tool_progress = false;
  writeFileSync(file, JSON.stringify(cfg));
  removePlugins(journal, () => {});
  assert.equal(read(file), original);

  install();
  writeFileSync(file, read(file).replace(/tool_progress: .+/, "tool_progress: all"));
  removePlugins(journal, () => {});
  assert.equal(parse(read(file)).display.platforms.bwapp.tool_progress, "all");
});

test("uninstall leaves changes to other plug-ins, streaming and unrelated settings in place", (t) => {
  const { hh, journal, install } = box(t);
  const file = join(hh, "config.yaml");
  writeFileSync(file, "plugins:\n  enabled: [sample]\n");
  install();
  const cfg = parse(read(file));
  cfg.plugins.enabled.push("later");
  cfg.streaming.cursor = "+";
  cfg.model = "latest";
  writeFileSync(file, JSON.stringify(cfg));
  removePlugins(journal, () => {});
  assert.deepEqual(parse(read(file)), {
    plugins: { enabled: ["sample", "later"] },
    streaming: { cursor: "+" },
    model: "latest",
  });
});

// Exercise the actual shell and update entry points. The service manager and
// HTTP replies are local fixtures. No host CLI, gateway, account or listener.
function installer(t: TestContext) {
  const { home, hh } = box(t);
  const root = join(home, ".local/opt/baselyn-os"),
    core = join(root, "core");
  const conf = join(home, ".config/baselyn-os"),
    bin = join(home, ".local/bin");
  const source = join(import.meta.dirname, "..");
  for (const dir of [
    conf,
    bin,
    join(core, ".git"),
    join(core, "dist"),
    join(core, "node_modules/.bin"),
    join(core, "server"),
  ])
    mkdirSync(dir, { recursive: true });
  cpSync(join(source, "deploy/get"), join(core, "deploy/get"), { recursive: true });
  cpSync(join(source, "server/first-open.ts"), join(core, "server/first-open.ts"));
  const release = join(core, "deploy/phone-line");
  mkdirSync(join(release, "hermes-plugin/bwapp"), { recursive: true });
  writeFileSync(join(release, "hermes-plugin/bwapp/plugin.yaml"), 'name: bwapp\nrequires_hermes: ">=1.1.2,<1.2"\n');
  writeFileSync(join(release, "line.mjs"), 'console.log(JSON.stringify({ status: "up", os: "up", hermes: 1 }));');
  symlinkSync(join(source, "node_modules/yaml"), join(core, "node_modules/yaml"), "dir");
  symlinkSync(process.execPath, join(bin, "node"));
  for (const file of [
    join(root, ".installed-by-baselyn"),
    join(root, "built"),
    join(core, "dist/index.html"),
    join(core, "node_modules/.bin/vite"),
    join(bin, "npm"),
  ])
    writeFileSync(file, "", { mode: 0o700 });
  const cli = join(bin, "hermes");
  writeFileSync(cli, "#!/bin/sh\necho unavailable\n", { mode: 0o700 });
  writeFileSync(join(hh, ".env"), "API_SERVER_KEY=fixture-credential-only\n");
  writeFileSync(
    join(conf, "config.json"),
    JSON.stringify({ port: 4100, instance: { product: "Test", owner: "Me" }, features: {}, hermes: { profiles: [] } }),
  );
  writeFileSync(
    join(core, "deploy/get/service.mjs"),
    `
    import { writeFileSync } from "node:fs";
    import os from "node:os";
    import { syncBuiltinESMExports } from "node:module";
    os.release = () => process.env.TEST_KERNEL || "generic";
    os.networkInterfaces = () => ({ en0: [{ family: "IPv4", internal: false, address: "192.168.50.12" }] });
    syncBuiltinESMExports();
    export { service } from "${pathToFileURL(join(source, "deploy/get/service.mjs"))}";
    export function run(cmd) {
      if (cmd === "loginctl") writeFileSync(process.env.HOME + "/linger", "");
      return true;
    }
    export async function show(_, file) {
      writeFileSync(process.env.HOME + "/opened", file);
      return true;
    }
    export function manage(_, unit, action) {
      if (action === "check") return true;
      writeFileSync(process.env.HOME + "/" + unit.label + ".unit", action + "\\n" + unit.text);
    }
    globalThis.fetch = async url => new Response(url.endsWith("/first") ? "X-Baselyn-Open" : JSON.stringify({ platform: "hermes-agent" }));
  `,
  );
  const env = { HOME: home, HERMES_HOME: hh, PATH: bin + ":/usr/bin:/bin", SSH_CONNECTION: "test" };
  const exec = (action: string, extra = {}) => {
    const update = action === "update";
    const result = spawnSync(
      update ? process.execPath : "/bin/bash",
      update ? [join(core, "deploy/get/main.mjs"), "update"] : [join(source, "deploy/get.sh"), ...(action === "check" ? ["--check"] : [])],
      { env: { ...env, ...extra }, timeout: 5000, encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stdout);
    return result.stdout;
  };
  const unit = (name: string) => join(home, (process.platform === "darwin" ? "app.baselynos." : "") + name + ".unit");
  return { root, conf, bin, cli, exec, unit, hh, env };
}

test("WSL opens the private file without a Linux desktop and skips phones even with a private address", (t) => {
  const { conf, bin, cli, exec, unit, hh, env } = installer(t);
  writeFileSync(cli, "#!/bin/sh\necho Hermes Agent v1.1.2\n");
  writeFileSync(join(bin, "systemctl"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  const windows = { WSL_DISTRO_NAME: "Ubuntu", SSH_CONNECTION: "" };
  for (const action of ["install", "install", "update", "check"]) {
    // The automatic updater has no WSL_DISTRO_NAME in its environment.
    const words = exec(action, action === "update" ? { TEST_KERNEL: "6.18.1-microsoft-standard-WSL2" } : windows);
    assert.match(words, /Phones can’t connect.*Windows yet/);
    assert.doesNotMatch(words, /pair|scp /i);
    if (action === "install") assert.match(words, /Keep an Ubuntu window open/);
    const state = JSON.parse(read(join(conf, "install.json")));
    assert.equal(state.skip, "wsl");
    assert.equal(state.phone, undefined);
    assert.equal(JSON.parse(read(join(conf, "config.json"))).features.appLine, false);
    assert.ok(!existsSync(unit("baselyn-phones")));
    assert.ok(!existsSync(join(hh, "plugins/bwapp")));
    assert.ok(!existsSync(join(env.HOME, "linger")));
  }
  assert.equal(read(join(env.HOME, "opened")), join(conf, "Open Baselyn.html"));
  rmSync(join(env.HOME, "opened"));
  const remote = exec("install", { WSL_DISTRO_NAME: "Ubuntu" });
  assert.ok(!existsSync(join(env.HOME, "opened")));
  assert.match(remote, /File Explorer/);
  assert.doesNotMatch(remote, /scp |\/login\/first#/);
});

test("only a first name suggested from the username is capitalized", (t) => {
  for (const first of ["", "aLeX"]) {
    const { conf, root, exec } = installer(t);
    const file = join(conf, "config.json");
    rmSync(file);
    const template = "deploy/template/config.example.json";
    cpSync(join(import.meta.dirname, "..", template), join(root, "core", template));
    exec("install", { USER: "alex", BASELYN_FIRST: first });
    assert.equal(JSON.parse(read(file)).instance.owner, first || "Alex");
  }
});

test("a linked Node is saved by its stable path for the service and later updates", (t) => {
  const { root, bin, cli, exec, unit } = installer(t);
  exec("install");
  assert.equal(read(join(root, "node-bin")), bin);
  const text = read(unit("baselyn-os"));
  assert.ok(text.includes(join(bin, "node")));
  assert.ok(text.includes(bin + ":"));
  assert.ok(!text.includes(process.execPath));
  writeFileSync(cli, "#!/bin/sh\necho Hermes Agent v1.1.2\n");
  exec("update");
  const line = read(unit("baselyn-phones"));
  assert.ok(line.includes(join(bin, "node")) && line.includes(bin + ":"));
  assert.ok(!line.includes(process.execPath));
});

test("unknown Hermes version leaves a working phone setup alone on reinstall and update", (t) => {
  const { conf, cli, exec, unit } = installer(t);
  const first = exec("install");
  assert.match(first, /couldn.t check.*Hermes version.*run setup again/i);
  const file = join(conf, "install.json");
  writeFileSync(cli, "#!/bin/sh\necho Hermes Agent v1.1.2\n");
  exec("install");
  const { phone, hermes } = JSON.parse(read(file));
  assert.ok(phone.installed);
  // the agent's tools read their key from the OS's own settings, and Hermes' settings hold none
  const { env: tools, args } = parse(read(join(hermes, "config.yaml"))).mcp_servers.baselyn;
  assert.deepEqual(tools, { BWOS_ENV: join(conf, "env"), BWOS_URL: "http://127.0.0.1:4100", BWOS_AGENT: "hermes" });
  assert.match(args[0], /core\/scripts\/bwos-mcp\.mjs$/);
  const key = parseEnv(read(join(conf, "env"))).BWOS_AGENT_KEYS;
  assert.match(key!, /^hermes:[a-f0-9]{64}$/);
  assert.ok(!read(join(hermes, "config.yaml")).includes(key!.split(":")[1]));
  rmSync(unit("baselyn-phones"));
  const settings = read(join(hermes, ".env"));
  const osSettings = read(join(conf, "env"));
  writeFileSync(cli, "#!/bin/sh\nexit 1\n");
  for (const action of ["install", "update"]) {
    exec(action);
    assert.deepEqual(JSON.parse(read(file)).phone, phone);
    assert.ok(!existsSync(unit("baselyn-phones")));
    assert.ok(existsSync(join(hermes, "plugins/bwapp/plugin.yaml")));
    assert.ok(settings === read(join(hermes, ".env")));
    assert.ok(osSettings === read(join(conf, "env")));
  }
});

test("a Hermes started by hand is restarted in the background, and never left stopped", (t) => {
  const { root, conf, cli, exec, unit, hh, env } = installer(t);
  const window = spawn("sleep", ["60"]);
  t.after(() => window.kill());
  const pid = (n: number) => writeFileSync(join(hh, "gateway.pid"), JSON.stringify({ pid: n }));
  const asked = join(root, "asked");
  const hermes = (restart: string) =>
    writeFileSync(
      cli,
      `#!/bin/sh\ncase "$*" in *--version*) echo "Hermes Agent v1.1.2";; *) echo "$*" >> "${asked}"; ${restart};; esac\n`,
    );
  const go = () => spawnSync("/bin/bash", [join(import.meta.dirname, "../deploy/get.sh")], { env, encoding: "utf8" });
  pid(window.pid!);
  // an agent at work: nothing is taken down, and the words say what to do
  hermes("echo 'Refusing to restart the gateway: 1 session is live'; exit 1");
  const busy = go();
  assert.notEqual(busy.status, 0);
  assert.match(busy.stdout, /An agent is in the middle of something/);
  assert.doesNotMatch(busy.stdout, /I couldn’t/);
  assert.match(read(asked), /^-p default gateway restart --detach$/m);
  // a Hermes that can't be restarted from here
  hermes("exit 2");
  assert.match(go().stdout, /Restart it the way you started it, then run this again/);
  // its owner restarted it: setup goes on without asking again
  const before = read(asked);
  const second = spawn("sleep", ["60"]);
  t.after(() => second.kill());
  pid(second.pid!);
  exec("install");
  assert.equal(read(asked), before);
  assert.equal(JSON.parse(read(join(conf, "install.json"))).phone.pending, false);
  assert.ok(!existsSync(unit("baselyn-hermes")));
});

test("a process file left by a crash is no gateway: setup starts one", (t) => {
  const { cli, exec, unit, hh } = installer(t);
  writeFileSync(cli, "#!/bin/sh\necho Hermes Agent v1.1.2\n");
  const gone = spawnSync(process.execPath, ["-e", "console.log(process.pid)"], { encoding: "utf8" }).stdout;
  writeFileSync(join(hh, "gateway.pid"), JSON.stringify({ pid: Number(gone) }));
  exec("install");
  assert.match(read(unit("baselyn-hermes")), /^start/);
});

test("an inconclusive version probe gets two minutes and never means incompatible", () => {
  const result = phoneVersionIssue("fixture", (_file: string, _args: string[], options: { timeout: number }) => {
    assert.equal(options.timeout, 120000);
    return { status: null, error: { code: "ETIMEDOUT" } };
  });
  assert.equal(result, "unknown");
});
