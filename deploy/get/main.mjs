import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { homedir, release, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { setTimeout as wait } from "node:timers/promises";
import { execFileSync, spawnSync } from "node:child_process";
import { issue } from "../../server/first-open.ts";
import {
  agentKeys,
  agentNames,
  configure,
  connected,
  freePort,
  giveTools,
  probe,
  profiles,
  random,
  read,
  restore,
  running,
  save,
  write,
} from "./hermes.mjs";
import { manage, run, service, show } from "./service.mjs";
import {
  address,
  phoneVersionIssue,
  updateMessage,
  unknownMessage,
  healthy,
  networkMessage,
  provision,
  removePlugins,
  shared,
  versionMessage,
  wslMessage,
} from "./phones.mjs";

const [mode, deletion] = process.argv.slice(2);
const mac = process.platform === "darwin",
  // The updater runs as a user service, without the Ubuntu window's environment.
  wsl = !!process.env.WSL_DISTRO_NAME || /microsoft/i.test(release()),
  home = homedir(),
  name = "baselyn-os";
const core = resolve(import.meta.dirname, "../.."),
  root = dirname(core);
const conf = join(home, ".config", name),
  data = join(home, ".local", "share", name);
const config = join(conf, "config.json"),
  env = join(conf, "env"),
  record = join(conf, "install.json");
const ticket = join(conf, "first-open"),
  opener = join(conf, "Open Baselyn.html");
const found = resolve(process.env.HERMES_HOME || join(home, ".hermes"));
const state = JSON.parse(read(record) || "null") ?? {
  hermes: found,
  backups: join(conf, "backups"),
  changes: [],
  pending: false,
};
const persist = () => save(record, state);
const hh = state.hermes;
if (mode === "install") state.cli = process.env.BASELYN_CLI;
process.env.HERMES_HOME = hh;
const binFile = join(root, "node-bin");
const nodebin = (mode === "update" ? read(binFile).trim() : process.env.BASELYN_NODE_BIN) || dirname(process.execPath);
const node = join(nodebin, "node");
const path = [
  ...new Set([
    nodebin,
    join(home, ".local/bin"),
    join(hh, "node/bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ]),
].join(":");
const common = { mac, home, cwd: core, hermes: hh, path };
const os = service({
  ...common,
  name,
  args: [node, "--env-file=" + env, "server/start.ts"],
  log: join(root, "service.log"),
});
const gateway = service({
  ...common,
  name: "baselyn-hermes",
  cwd: hh,
  args: [state.cli || "hermes", "-p", "default", "gateway", "run"],
  log: join(root, "gateway.log"),
});
const folder = join(data, "phone-line");
const phone = service({
  ...common,
  name: "baselyn-phones",
  args: [node, "deploy/get/start-line.mjs", folder],
  log: join(root, "phones.log"),
});
const current = () => JSON.parse(read(config) || "null");
const values = () => parseEnv(read(env));
const login = async (port) => {
  try {
    const r = await fetch("http://127.0.0.1:" + port + "/os/login/first", {
      redirect: "error",
      signal: AbortSignal.timeout(2500),
    });
    return r.ok && (await r.text()).includes("X-Baselyn-Open");
  } catch {
    return false;
  }
};
async function until(ready, seconds) {
  for (let i = 0; i < seconds; i++) {
    if (await ready()) return;
    await wait(1000);
  }
  throw Error("Timed out");
}
const warn = () => console.log("I’m restarting Hermes. Chats will pause for a few seconds.");
function gatewayUnit() {
  const dir = dirname(gateway.file);
  return (
    existsSync(dir) &&
    readdirSync(dir).some((f) => {
      if (!(mac ? /^ai\.hermes\.gateway.*\.plist$/ : /^hermes-gateway.*\.service$/).test(f)) return false;
      const text = read(join(dir, f));
      return (
        text.includes(hh) ||
        (hh === join(home, ".hermes") && ["hermes-gateway.service", "ai.hermes.gateway.plist"].includes(f))
      );
    })
  );
}
const gatewayRun = () => read(join(hh, "gateway.pid")).trim();
const existingGateway = () => gatewayUnit() || running(gatewayRun());
/** Restarts Hermes, so it reads its new settings. Returns nothing, or why it's still running with the old ones: a gateway
 *  we can't restart (the owner's own window, an administrator's service, an agent at work) is never taken down. */
function restart() {
  warn();
  if (state.gateway) {
    manage(mac, gateway, "start", true);
    return;
  }
  // Restart the existing user unit directly. A CLI restart can regenerate
  // its definition, losing custom settings the installer does not own.
  if (!mac && hh === join(home, ".hermes") && existsSync(join(dirname(gateway.file), "hermes-gateway.service"))) {
    run("systemctl", ["--user", "restart", "hermes-gateway"]);
    return;
  }
  // Without a service, a plain restart would turn into the gateway itself and never come back to us.
  const argv = ["-p", "default", "gateway", "restart", ...(gatewayUnit() ? [] : ["--detach"])];
  const result = spawnSync(state.cli, argv, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 180000 });
  const said = (result.stdout ?? "") + (result.stderr ?? "");
  console.error(said);
  if (result.status === 0) return;
  state.asked = gatewayRun();
  persist();
  return /refusing to restart/i.test(said) ? "busy" : "stuck";
}
const restartWords = {
  busy: "An agent is in the middle of something, so I didn’t restart Hermes. Run this again when it’s done.",
  stuck: "I can’t restart Hermes from here. Restart it the way you started it, then run this again.",
};
function roster(list) {
  return list.map(({ id, name }) => ({ id, name }));
}
async function open(port, owner) {
  const url = "http://127.0.0.1:" + port + "/os/login/first#" + issue(ticket, owner);
  write(
    opener,
    `<!doctype html><meta charset=utf-8><meta name=referrer content=no-referrer><title>Baselyn OS</title>
<a href="${url}">Open Baselyn OS</a><script>location.replace(${JSON.stringify(url)})</script>\n`,
  );
  console.log("Baselyn OS is ready.");
  if (wsl) console.log("Keep an Ubuntu window open while you use Baselyn OS. After restarting Windows, open Ubuntu again.");
  if (
    !process.env.SSH_CONNECTION &&
    (mac || wsl || process.env.DISPLAY || process.env.WAYLAND_DISPLAY) &&
    (await show(mac, opener, wsl))
  ) {
    console.log("It’s opening in your browser, signed in. After that, open it any time at http://127.0.0.1:" + port);
    return;
  }
  if (wsl) {
    const path = spawnSync("wslpath", ["-w", opener], { encoding: "utf8", timeout: 5000 });
    const file = path.stdout?.trim() || "Linux → " + (process.env.WSL_DISTRO_NAME || "Ubuntu") + " → " + opener;
    console.log("In Windows File Explorer, open " + file + " in the next 10 minutes. It signs you in once.");
  } else console.log("Open " + opener + " on this computer in the next 10 minutes. It signs you in once.");
  console.log("After that, open it any time at http://127.0.0.1:" + port);
  if (wsl) return;
  const user = userInfo().username;
  if (/^[a-zA-Z0-9._-]+$/.test(user)) {
    const host = user + "@" + (address() || "<computer-address>");
    console.log(
      "From another computer on the same network with SSH access, paste this in Terminal. Then open Baselyn.html and keep Terminal open.",
    );
    console.log(
      `scp '${host}:.config/baselyn-os/Open Baselyn.html' Baselyn.html && ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:${port}:127.0.0.1:${port} ${host}`,
    );
  }
}
function initial(port, list, base) {
  const { _note, ...defaults } = JSON.parse(read(join(core, "deploy/template/config.example.json")));
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const product = process.env.BASELYN_TITLE?.trim().slice(0, 40) || "Baselyn OS";
  const owner = process.env.BASELYN_FIRST?.trim().slice(0, 40) || "Me";
  const library = join(home, "Baselyn Library"),
    projects = join(home, "Baselyn Projects");
  for (const dir of [library, projects]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  return {
    ...defaults,
    port,
    host: "127.0.0.1",
    allowedHosts: ["127.0.0.1:" + port, "localhost:" + port],
    instance: { product, owner, pronoun: "they", nav: ["crew"] },
    onboarding: { auto: false, start: true },
    skin: join(core, "skins/baselyn-liquid-glass"),
    jot: { timezone, remind: { via: "off" } },
    browser: { timezone },
    features: {
      ...defaults.features,
      pages: true,
      finance: false,
      memory: false,
      family: false,
      kitchen: false,
      approvals: false,
      usage: false,
      schedules: false,
      content: false,
      youtube: false,
      studio: false,
      spotify: false,
      web: false,
      review: false,
      spaces: false,
      vault: false,
      rooms: list.length > 1,
      demo: false,
    },
    library: { root: library, inboxes: ["Studio"], sources: [] },
    projects: { roots: [{ path: projects, kind: "mine" }] },
    workspaces: [
      { name: "Library", path: library },
      { name: "Projects", path: projects },
    ],
    hermes: { api: base, profiles: roster(list) },
  };
}
/** Newly found profiles join the ones the OS has, without resetting the names it has for those. */
function merged(cfg, list) {
  return roster(list).map((p) => cfg.hermes.profiles.find((o) => o.id === p.id) ?? p);
}
function tools(cfg, list) {
  giveTools(state, persist, list, agentNames(merged(cfg, list)), {
    command: node,
    script: join(core, "scripts/bwos-mcp.mjs"),
    env,
    url: "http://127.0.0.1:" + cfg.port,
  });
}
function saveSettings(cfg, list, base, lineKeys) {
  // Feature choices and a saved look stay as they are.
  cfg.hermes = { ...cfg.hermes, api: base, profiles: merged(cfg, list) };
  const oldEnv = values();
  const settings = {
    ...oldEnv,
    NODE_ENV: "production",
    BWOS_CONFIG: config,
    BWOS_DATA: data,
    BWOS_UNIT: name,
    BWOS_FIRST_OPEN: ticket,
    BWOS_HERMES_HOME: hh,
    BWOS_HERMES_CLI: state.cli,
    BWOS_TOKEN: oldEnv.BWOS_TOKEN || random(),
    BWOS_AGENT_KEYS: agentKeys(oldEnv.BWOS_AGENT_KEYS, agentNames(cfg.hermes.profiles).values()),
  };
  if (lineKeys) Object.assign(settings, lineKeys);
  else if (state.removedPhones) for (const key of shared) delete settings[key];
  for (const key of Object.keys(settings)) if (key.startsWith("HERMES_KEY_")) delete settings[key];
  for (const p of list) settings["HERMES_KEY_" + p.id.toUpperCase()] = p.key;
  const text = Object.entries(settings)
    .sort(([a], [b]) => a.localeCompare(b, "en"))
    .map(([key, value]) => {
      const q = ["'", '"', "`"].find((c) => !value.includes(c));
      if (!q || /[\n\r]/.test(value)) throw Error("Unsupported setting");
      return key + "=" + q + value + q + "\n";
    })
    .join("");
  const changed = text !== read(env) || JSON.stringify(cfg) !== JSON.stringify(current());
  if (changed) {
    state.restart = true;
    persist();
    write(env, text);
    save(config, cfg);
  }
  return settings.BWOS_TOKEN;
}

let step = "read the installation";
function removePhones() {
  if (!state.phone) return;
  state.pending = true;
  persist();
  manage(mac, phone, "remove");
  removePlugins(state.phone, persist);
  delete state.phone;
  state.removedPhones = true;
  persist();
}

function preparePhones(cfg) {
  const previous = JSON.parse(read(join(folder, "config.json")) || "null");
  const host = address(undefined, previous?.direct.host);
  const issue = wsl ? "wsl" : phoneVersionIssue(state.cli);
  // A failed update lookup is not evidence that the installed gateway is
  // incompatible. Leave its running line, profile files and keys untouched.
  if (issue === "unknown") {
    if (!state.phone) {
      state.skip = issue;
      console.log(unknownMessage);
    }
    return null;
  }
  if (issue) {
    console.log(issue === "wsl" ? wslMessage : issue === "update" ? updateMessage : versionMessage);
    state.skip = issue;
    removePhones();
    if (wsl || state.removedPhones) cfg.features.appLine = false;
    return;
  }
  if (!host && !state.phone) {
    console.log(networkMessage);
    state.skip = "network";
    return;
  }
  if (!state.phone && existsSync(phone.file)) throw Error("This phone service already exists");
  if (!state.phone) {
    state.phone = { backups: state.backups, changes: [], plugins: [] };
  }
  if (!state.phone.installed) cfg.features.appLine = true;
  delete state.skip;
  delete state.removedPhones;
  persist();
  const keys = provision(folder, hh, cfg, state.phone, persist, host || previous?.direct.host);
  manage(mac, phone, "start", state.phone.restart || mode === "update");
  state.phone.restart = false;
  persist();
  return keys;
}

function phonesEnabled(cfg) {
  const switches = JSON.parse(read(join(data, "features.json")) || "{}");
  return switches.appLine ?? cfg.features.appLine;
}

async function phonesReady(count, checkOS = true) {
  if (!state.phone) return;
  if (!address()) return console.log(networkMessage);
  await until(() => healthy(folder, count, checkOS), 45);
}

// Called by the managed updater before the OS restarts. Refresh the service
// from the new core even if the adapter itself hasn't changed.
async function update() {
  step = "update the phone line";
  const cfg = current();
  if (!state.os || !cfg) throw Error("Missing installed OS");
  const list = profiles(hh);
  const keys = preparePhones(cfg);
  if (keys === null) return persist();
  tools(cfg, list);
  // An agent at work never holds up an update: Hermes keeps the plug-in it has until its next restart.
  const waits = !!((state.phone?.pending || state.pending) && restart());
  if (keys) state.phone.pending = waits;
  state.pending = waits;
  saveSettings(cfg, list, cfg.hermes.api, keys);
  if (keys) state.phone.installed = true;
  state.restart = false;
  persist();
  // Hermes itself can be stopped or busy: that's no reason to put an OS update back.
  await phonesReady(undefined, false);
}

async function install() {
  if (hh !== found) throw Error("Unexpected Hermes home");
  write(binFile, nodebin);
  if (!state.os && existsSync(os.file)) throw Error("A service already has this name");
  step = "reach your user services";
  if (!mac) {
    if (!wsl && !run("loginctl", ["--no-ask-password", "enable-linger", userInfo().username], false))
      console.log("Baselyn OS may stop when you sign out. Ask your administrator to keep your services running.");
    run("systemctl", ["--user", "show", "-p", "SystemState"]);
  }
  mkdirSync(data, { recursive: true, mode: 0o700 });
  persist();
  step = "connect to Hermes";
  console.log("Connecting your Hermes agents…");
  // The owner has restarted Hermes since we asked: it has every setting written before then.
  if (state.asked !== undefined && running(gatewayRun()) && gatewayRun() !== state.asked) {
    state.pending = false;
    if (state.phone) state.phone.pending = false;
  }
  delete state.asked;
  const { list, base, ready } = await configure(hh, state, persist);
  const cfg = current() ?? initial(await freePort(4100), list, base);
  // Before the phones: removal takes the phones' settings out first, then these, back to the owner's own file.
  tools(cfg, list);
  step = "set up phones";
  const keys = preparePhones(cfg);
  step = "connect to Hermes";
  if (!ready || (keys && state.phone?.pending) || state.pending) {
    if (!state.gateway && !existingGateway()) {
      if (existsSync(gateway.file)) throw Error("Another service has this name");
      state.gateway = true;
      persist();
      manage(mac, gateway, "start");
      console.log("Hermes wasn’t running, so Baselyn OS runs it in the background now.");
    } else {
      const why = restart();
      if (why) throw Object.assign(Error("Hermes was not restarted"), { say: restartWords[why] });
    }
    await until(() => connected(base, list), 90);
  }
  state.pending = false;
  step = "start Baselyn OS";
  if (keys) state.phone.pending = false;
  const owner = saveSettings(cfg, list, base, keys);
  if (keys) state.phone.installed = true;
  state.os = true;
  persist();
  manage(mac, os, "start", state.restart);
  await until(() => login(cfg.port), 60);
  state.restart = false;
  persist();
  step = "connect phones to your agents";
  if (keys && phonesEnabled(cfg)) {
    await phonesReady(list.length);
    if (address()) console.log("To pair the Baselyn app, open Settings → Phones and Alerts.");
  }
  await open(cfg.port, owner);
}

/** Whether each agent's key opens the OS's tools, and its Hermes settings say where they are. */
async function toolsReady(cfg, list) {
  const keys = new Map((values().BWOS_AGENT_KEYS ?? "").split(",").map((pair) => pair.split(":")));
  for (const [id, name] of agentNames(cfg.hermes.profiles)) {
    const p = list.find((p) => p.id === id);
    if (p?.doc.getIn(["mcp_servers", "baselyn", "env", "BWOS_AGENT"]) !== name || !keys.has(name)) return false;
    if (!(await probe("http://127.0.0.1:" + cfg.port + "/os/api/agent/whoami", keys.get(name)))) return false;
  }
  return true;
}
async function check() {
  const cfg = current();
  if (!cfg) {
    console.log("Setup is incomplete. Run the install command again.");
    process.exitCode = 1;
    return;
  }
  const report = (ok, good, fix) => {
    console.log(ok ? good : fix);
    if (!ok) process.exitCode = 1;
  };
  report(
    manage(mac, os, "check") && (await login(cfg.port)),
    "Baselyn OS is running.",
    "Run the install command again to start Baselyn OS.",
  );
  const keys = values(),
    list = profiles(hh);
  const match =
    cfg.hermes.api === "http://127.0.0.1:" + list[0].port &&
    list.length === cfg.hermes.profiles.length &&
    list.every(
      (p) => cfg.hermes.profiles.some((o) => p.id === o.id) && p.key === keys["HERMES_KEY_" + p.id.toUpperCase()],
    );
  report(
    match && (await connected(cfg.hermes.api, list)),
    list.length === 1 ? "Your agent is connected." : "All " + list.length + " agents are connected.",
    "Check your Hermes gateway and run the install command again.",
  );
  report(
    await toolsReady(cfg, list),
    list.length === 1 ? "Your agent has Baselyn’s tools." : "Your agents have Baselyn’s tools.",
    "Run the install command again to give your agents Baselyn’s tools.",
  );
  if (wsl || state.skip === "wsl") console.log(wslMessage);
  else if (!state.phone && state.skip === "unknown") console.log(unknownMessage);
  else if (!state.phone)
    console.log(state.skip === "update" ? updateMessage : state.skip === "version" ? versionMessage : networkMessage);
  else if (!address()) console.log(networkMessage);
  else {
    if (!phonesEnabled(cfg)) console.log("Turn on Phones in Settings → Features to pair.");
    else
      report(
        manage(mac, phone, "check") && healthy(folder, list.length),
        "Phones can pair in Settings → Phones and Alerts.",
        "Phones can’t pair. Run setup again to reconnect the phone line.",
      );
  }
}
function uninstall() {
  step = "stop Baselyn OS";
  if (state.os) manage(mac, os, "remove");
  if (state.gateway) manage(mac, gateway, "remove");
  removePhones();
  step = "restore the Hermes settings";
  if (state.changes.length) {
    state.pending = true;
    persist();
    restore(state, persist);
  }
  if (state.pending && !state.gateway && state.cli && existingGateway() && restart())
    console.log("Baselyn’s settings are out of Hermes. It lets go of them the next time it restarts.");
  Object.assign(state, { pending: false, os: false, gateway: false });
  persist();
  for (const file of [ticket, opener]) rmSync(file, { force: true });
  step = "remove Baselyn OS";
  const changes = execFileSync("git", ["-C", core, "status", "--porcelain"], { encoding: "utf8" });
  if (
    changes ||
    existsSync(join(core, "addons/.catalog.json")) ||
    !run("git", ["-C", core, "merge-base", "--is-ancestor", "HEAD", "origin/main"], false)
  ) {
    const saved = join(home, "Baselyn code " + Date.now());
    renameSync(core, saved);
    console.log("I saved your changed code in " + saved + ".");
  }
  // The owner token and copies of the profile keys have no use after removal.
  rmSync(env, { force: true });
  if (deletion === "yes") rmSync(data, { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
  console.log(
    "Baselyn OS is uninstalled, and its settings are out of Hermes. Your files in Baselyn Library and Baselyn Projects are still in your home folder. " +
      (deletion === "yes" ? "I removed its data." : "Your data is still in " + data + "."),
  );
}

try {
  if (core !== join(home, ".local/opt/baselyn-os/core") || !existsSync(join(root, ".installed-by-baselyn")))
    throw Error("Not an installer copy");
  if (mode === "install") await install();
  else if (mode === "update") await update();
  else if (mode === "check") await check();
  else if (mode === "uninstall") uninstall();
  else throw Error("Unknown action");
} catch (error) {
  console.error(error);
  console.log(error.say ?? "I couldn’t " + step + ".");
  if (!error.say)
    console.log(
      mode === "check"
        ? "Run the install command again to finish setup."
        : "You can run this again. Details are in " + join(root, "install.log") + ".",
    );
  process.exitCode = mode === "check" ? 1 : 10;
}
