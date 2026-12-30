// The phone line and adapter are supplied together by the app release.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
} from "node:fs";
import { hostname, networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import { parseEnv } from "node:util";
import { parse } from "yaml";
import { freePort, patchEnv, patchYaml, profiles, random, read, restore, save, write } from "./hermes.mjs";

const release = join(import.meta.dirname, "../phone-line");
export const plugin = join(release, "hermes-plugin/bwapp");
export const line = join(release, "line.mjs");
export const shared = ["BWAPP_ADMIN_KEY", "BWOS_APP_LINE_LOCAL_KEY"];
export const versionMessage = "Phones need a different Hermes version. You can add them after an update.";
export const unknownMessage = "I couldn’t check your Hermes version. Run setup again to add phones.";
export const updateMessage = "Update Hermes to connect your phone, then run setup again.";
export const networkMessage = "Phones are off. Connect to your home network and run setup again to add them.";
export const wslMessage = "Phones can’t connect to Baselyn OS on Windows yet.";

// The manifest uses comma-separated Python version specifiers. Reject unknown
// syntax and prereleases rather than guessing whether a new gateway is supported.
export function supported(version, range) {
  if (!/^\d+\.\d+\.\d+$/.test(version) || typeof range !== "string") return false;
  const actual = version.split(".").map(Number);
  return range.split(",").every((part) => {
    const match = /^(>=|<=|==|!=|<|>)\s*(\d+\.\d+(?:\.\d+)?)$/.exec(part.trim());
    if (!match) return false;
    const wanted = [...match[2].split(".").map(Number), 0];
    const diff = actual.map((n, i) => n - wanted[i]).find(Boolean) ?? 0;
    return { ">": diff > 0, ">=": diff >= 0, "==": diff === 0, "!=": diff !== 0, "<": diff < 0, "<=": diff <= 0 }[
      match[1]
    ];
  });
}

export function phoneVersionIssue(cli, query = spawnSync) {
  const result = query(cli, ["--version"], { encoding: "utf8", timeout: 120000, stdio: ["ignore", "pipe", "pipe"] });
  const version = result.stdout?.match(/Hermes(?: Agent)?\s+v?(\d+\.\d+\.\d+)(?=\s|$)/i)?.[1];
  if (result.status !== 0 || !version) return "unknown";
  // The adapter's runtime guard also excludes the gap between its tested 1.x releases.
  if (supported(version, ">=1.0.4,<1.1.2")) return "update";
  return supported(version, parse(read(join(plugin, "plugin.yaml"))).requires_hermes) ? null : "version";
}

// Networks inside this computer (containers, virtual machines, VPNs), where no phone can be.
const INSIDE = /^(docker|veth|br-|bridge\d|virbr|utun|tun\d|tap\d|wg|tailscale|zt|vmnet|vboxnet|cni|flannel|podman|lxc|lxd|incus)/;
/** This computer's address at home. `kept` (the one in use) stays for as long as the computer has it, so plugging in a
 *  cable doesn't move the phones. */
export function address(interfaces = networkInterfaces(), kept) {
  const found = Object.entries(interfaces).flatMap(([name, ips]) =>
    INSIDE.test(name)
      ? []
      : (ips ?? [])
          .filter(
            (i) =>
              !i.internal && i.family === "IPv4" && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.address),
          )
          .map((i) => i.address),
  );
  return found.includes(kept) ? kept : found[0];
}

/** This computer's own name on the home network, where it answers to one: a paired phone still finds it there after the
 *  router has given it another address. */
export function localName(mac = process.platform === "darwin", run = spawnSync) {
  let name = "";
  if (mac) name = run("scutil", ["--get", "LocalHostName"], { encoding: "utf8", timeout: 5000 }).stdout ?? "";
  else if (existsSync("/run/avahi-daemon/pid")) name = hostname().split(".")[0];
  name = name.trim().toLowerCase();
  return /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(name) ? name + ".local" : null;
}

export function lineEnv(folder) {
  return { BWAPP_CONFIG_PATH: join(folder, "config.json"), BWAPP_ENV_PATH: join(folder, "keys.env") };
}

/** The phone line answers, on an address this computer has. `count`: how many agents must be on it (left out: any). */
export function healthy(folder, count, checkOS = true) {
  const env = lineEnv(folder);
  const host = JSON.parse(read(env.BWAPP_CONFIG_PATH) || "null")?.direct?.host;
  if (!host || address(undefined, host) !== host) return false;
  const result = spawnSync(process.execPath, [line, "--health"], { env, timeout: 5000, encoding: "utf8" });
  if (result.status !== 0) return false;
  try {
    const report = JSON.parse(result.stdout);
    return (
      report.status === "up" && (count === undefined || report.hermes === count) && (!checkOS || report.os === "up")
    );
  } catch {
    return false;
  }
}

function privateFolder(path) {
  mkdirSync(path, { mode: 0o700, recursive: true });
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || realpathSync(path) !== path)
    throw Error("Choose a private local folder for the phone line");
  chmodSync(path, 0o700);
}

// Re-evaluated in the service process, including at login or after a reboot.
function direct(host, port, name = localName()) {
  // direct sets the listener. The QR code only advertises entries from routes.
  return { direct: { host, port, route: "home" }, routes: [host, name].filter(Boolean).map((h) => `http://${h}:${port}`) };
}

export async function bindAddress(file, host, name) {
  const config = JSON.parse(read(file));
  host ??= address(undefined, config.direct.host);
  if (!host) return false;
  const port = await freePort(config.direct.port, host);
  Object.assign(config, direct(host, port, name));
  save(file, config);
  return true;
}

function digest(folder) {
  const hash = createHash("sha256");
  function visit(path) {
    for (const file of readdirSync(path).sort()) {
      if (file === "__pycache__") continue;
      const src = join(path, file),
        stat = lstatSync(src);
      hash.update(file + "\0");
      if (stat.isDirectory()) visit(src);
      else if (stat.isFile()) hash.update(readFileSync(src));
      else throw Error("Unexpected file in the phone plug-in");
    }
  }
  visit(folder);
  return hash.digest("hex");
}

function copyPlugin(journal, persist, target, source) {
  const bundled = digest(source);
  const existing = lstatSync(target, { throwIfNoEntry: false });
  let saved = journal.plugins.find((entry) => entry.target === target);
  if (!saved) {
    saved = { target, parent: existsSync(dirname(target)), backup: existing ? join(journal.backups, random()) : null };
    journal.plugins.push(saved);
    journal.pending = true;
    persist();
  }
  if (saved.backup && !lstatSync(saved.backup, { throwIfNoEntry: false })) {
    mkdirSync(journal.backups, { mode: 0o700, recursive: true });
    renameSync(target, saved.backup);
  }
  const current = existsSync(target) ? digest(target) : null;
  if (current === bundled) return;
  journal.pending = true;
  persist();
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  const staged = target + "." + random();
  cpSync(source, staged, { recursive: true });
  if (current) {
    // Retain a profile's local changes even when replacing our own copy.
    const old = join(journal.backups, random());
    mkdirSync(journal.backups, { mode: 0o700, recursive: true });
    renameSync(target, old);
    if (current === saved.hash) rmSync(old, { recursive: true });
  }
  renameSync(staged, target);
  saved.hash = bundled;
  persist();
}

export function removePlugins(journal, persist) {
  restore(journal, persist);
  while (journal.plugins.length) {
    const { target, backup, hash, parent } = journal.plugins.at(-1);
    if (!backup || lstatSync(backup, { throwIfNoEntry: false })) {
      if (existsSync(target)) {
        if (digest(target) === hash) rmSync(target, { recursive: true });
        else {
          mkdirSync(journal.backups, { recursive: true, mode: 0o700 });
          renameSync(target, join(journal.backups, random()));
        }
      }
      if (backup) renameSync(backup, target);
      if (!parent && existsSync(dirname(target)) && !readdirSync(dirname(target)).length) rmdirSync(dirname(target));
    }
    journal.plugins.pop();
    persist();
  }
}

function pluginOptions(doc) {
  const cfg = doc.toJS() ?? {};
  const enabled = cfg.plugins?.enabled ?? [],
    disabled = cfg.plugins?.disabled ?? [];
  if (!Array.isArray(enabled) || !Array.isArray(disabled)) throw Error("Check the Hermes plugin list");
  return {
    "plugins.enabled": [...new Set([...enabled, "bwapp"])],
    ...(disabled.includes("bwapp") ? { "plugins.disabled": disabled.filter((name) => name !== "bwapp") } : {}),
    "platforms.bwapp.enabled": true,
    ...(!doc.hasIn(["streaming", "enabled"]) ? { "streaming.enabled": true } : {}),
    ...(!doc.hasIn(["streaming", "cursor"]) ? { "streaming.cursor": "" } : {}),
    "display.platforms.bwapp.streaming": true,
    "display.platforms.bwapp.tool_progress": "off",
    "display.platforms.bwapp.interim_assistant_messages": false,
    "display.platforms.bwapp.show_reasoning": false,
    "display.platforms.bwapp.long_running_notifications": false,
  };
}

export function provision(folder, hh, cfg, journal, persist, host, source = plugin) {
  privateFolder(folder);
  for (const sub of ["state", "admin", "os", "bridge", "handoff"]) privateFolder(join(folder, sub));
  const { BWAPP_CONFIG_PATH: file, BWAPP_ENV_PATH: keyFile } = lineEnv(folder);
  const previous = JSON.parse(read(file) || "null");
  const keys = parseEnv(read(keyFile));
  const list = profiles(hh);
  const config = {
    id: previous?.id ?? random().slice(0, 32),
    name: cfg.instance.product,
    owner: cfg.instance.owner,
    database: join(folder, "state/line.sqlite"),
    handoff: join(folder, "handoff"),
    adminSocket: join(folder, "admin/line.sock"),
    osSocket: join(folder, "os/line.sock"),
    bridgeSocket: join(folder, "bridge/line.sock"),
    ...direct(host, previous?.direct.port ?? 4102),
    profiles: list.map(({ id, name }) => ({
      id,
      name,
      bridgeKeyEnv: "BRIDGE_" + Buffer.from(id).toString("hex").toUpperCase(),
    })),
  };
  if (Buffer.byteLength(config.bridgeSocket) > 100 || list.length > 32) throw Error("Phone line limits exceeded");
  const names = [...shared, "BWAPP_NOISE_PRIVATE", ...config.profiles.map((p) => p.bridgeKeyEnv)];
  for (const name of names) keys[name] ||= random();
  if (new Set(names.map((n) => keys[n])).size !== names.length || names.some((n) => !/^[0-9a-f]{64}$/.test(keys[n])))
    throw Error("Check the phone line settings");
  const content = names.map((n) => n + "=" + keys[n] + "\n").join("");
  const changed = JSON.stringify(config) !== JSON.stringify(previous) || content !== read(keyFile);
  if (changed) {
    journal.restart = true;
    persist();
    write(keyFile, content);
    save(file, config);
  }
  for (const [i, profile] of list.entries()) {
    copyPlugin(journal, persist, join(dirname(profile.file), "plugins/bwapp"), source);
    patchYaml(journal, persist, profile, pluginOptions(profile.doc));
    patchEnv(journal, persist, profile.file, {
      BWAPP_LINE_URL: "unix://" + config.bridgeSocket,
      BWAPP_ALLOWED_USERS: "bwapp-owner",
      BWAPP_LINE_HANDOFF: config.handoff,
      BWAPP_LINE_KEY: keys[config.profiles[i].bridgeKeyEnv],
    });
  }
  cfg.appLine = {
    ...cfg.appLine,
    adminSocket: config.adminSocket,
    osSocket: config.osSocket,
    uploadSpool: config.handoff,
  };
  return Object.fromEntries(shared.map((n) => [n, keys[n]]));
}
