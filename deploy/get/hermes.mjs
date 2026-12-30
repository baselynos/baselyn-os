// Current Hermes shares one gateway listener across profiles. A named profile authenticates
// /p/<id>/ with its own .env, never the default profile's key.
import { randomBytes, createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { parseEnv } from "node:util";
import { createServer } from "node:net";
import { parseDocument } from "yaml";

export const read = (path) => (existsSync(path) ? readFileSync(path, "utf8") : "");
export const random = () => randomBytes(32).toString("hex");
export function write(path, text) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = path + "." + random();
  writeFileSync(tmp, text, { mode: 0o600, flag: "wx" });
  renameSync(tmp, path);
}
export const save = (file, data) => write(file, JSON.stringify(data, null, 2) + "\n");
const sha = (text) => createHash("sha256").update(text).digest("hex");
export function profiles(home) {
  const root = join(home, "profiles");
  const dirs = existsSync(root) ? readdirSync(root, { withFileTypes: true }) : [];
  const names = dirs.filter(
    (d) =>
      d.isDirectory() &&
      /^[a-z0-9][a-z0-9_-]{0,63}$/.test(d.name) &&
      d.name !== "default" &&
      !existsSync(join(root, ".deleted", d.name)) &&
      ["config.yaml", ".env", "SOUL.md", "profile.yaml", "auth.json", "state.db"].some((f) =>
        existsSync(join(root, d.name, f)),
      ),
  );
  return [{ id: "default", dir: home }, ...names.map((d) => ({ id: d.name, dir: join(root, d.name) }))].map(
    ({ id, dir }) => {
      const file = join(dir, ".env"),
        yaml = join(dir, "config.yaml");
      const env = parseEnv(read(file));
      const doc = parseDocument(read(yaml), { logLevel: "silent" });
      if (doc.errors.length) throw Error("Hermes settings could not be read");
      const settings = doc.toJS() ?? {};
      const api = settings.platforms?.api_server ?? {};
      const extra = { ...api, ...api.extra };
      const name = [
        settings.agent?.name,
        settings.display?.agent_name,
        settings.agent_name,
        env.HERMES_AGENT_NAME,
      ].find((n) => typeof n === "string" && n.trim());
      const key = env.API_SERVER_KEY || (id === "default" && extra.key) || "";
      return {
        id,
        name: name?.trim().slice(0, 40) || (id === "default" ? "Hermes" : id),
        file,
        env,
        key,
        doc,
        yaml,
        host: extra.host || env.API_SERVER_HOST || "127.0.0.1",
        port: Number(extra.port || env.API_SERVER_PORT || 8642),
      };
    },
  );
}
export async function freePort(start, host = "127.0.0.1") {
  for (let port = start; port <= 65535; port++) {
    const free = await new Promise((resolve, reject) => {
      const socket = createServer();
      socket.once("error", (e) => (e.code === "EADDRINUSE" ? resolve(false) : reject(e)));
      socket.listen(port, host, () => socket.close(() => resolve(true)));
    });
    if (free) return port;
  }
  throw Error("No free port");
}
/** Whether the process a gateway wrote down (`gateway.pid`) is still there: the file outlives a crash. */
export function running(record) {
  let pid = 0;
  try {
    const saved = JSON.parse(record);
    pid = Number(saved?.pid ?? saved);
  } catch {}
  if (!Number.isInteger(pid) || pid < 2) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}
export async function probe(url, key) {
  try {
    const response = await fetch(url, {
      redirect: "error",
      signal: AbortSignal.timeout(3000),
      headers: key ? { authorization: "Bearer " + key } : {},
    });
    return response.ok && (await response.json());
  } catch {
    return false;
  }
}
export async function connected(base, list) {
  if ((await probe(base + "/health"))?.platform !== "hermes-agent") return false;
  for (const { id, key } of list) {
    if (!key || !(await probe(base + (id === "default" ? "" : "/p/" + id) + "/v1/capabilities", key))) return false;
  }
  return true;
}

// Journal the exact old bytes before the atomic rename. A retry can recover even between those
// two operations. Only restore our own settings when someone has edited other lines since.
export function change(state, persist, file, after, fields = []) {
  const before = read(file);
  if (before === after) return;
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw Error("Settings are linked to another location");
  const backup = join(state.backups, random());
  write(backup, before);
  state.changes.push({ file, backup, existed: !!stat, hash: sha(after), fields });
  state.pending = true;
  persist();
  write(file, after);
}
const line = (key) => new RegExp("^[ \\t]*(?:export[ \\t]+)?" + key + "[ \\t]*=[^\\n]*(?:\\n|$)", "gm");
export function patchEnv(state, persist, file, values) {
  const old = read(file),
    fields = [],
    existing = parseEnv(old);
  let text = old;
  for (const [key, value] of Object.entries(values)) {
    if (existing[key] === value) continue;
    if (/[\r\n'\0]/.test(value)) throw Error("Unexpected setting");
    const inserted = key + "=" + (/^[A-Za-z0-9.]+$/.test(value) ? value : "'" + value + "'") + "\n";
    fields.push({ key, hash: sha(inserted) });
    text = text.replace(line(key), "").replace(/([^\n])$/, "$1\n") + inserted;
  }
  change(state, persist, file, text, fields);
}

// Record only the paths and our values. The original, potentially sensitive YAML
// remains in the private backup. A later change to another path must survive.
export function patchYaml(state, persist, profile, options) {
  const fields = [];
  const doc = parseDocument(read(profile.yaml), { logLevel: "silent" });
  if (doc.errors.length) throw Error("Check your Hermes settings");
  for (const [name, value] of Object.entries(options)) {
    const path = name.split(".");
    const previous = doc.getIn(path);
    if (JSON.stringify(previous) === JSON.stringify(value)) continue;
    // A heading with nothing under it (`mcp_servers:`) can't take a setting.
    for (let i = 1; i < path.length; i++)
      if (doc.hasIn(path.slice(0, i)) && doc.getIn(path.slice(0, i)) === null) doc.deleteIn(path.slice(0, i));
    // Hermes uses a YAML reader that treats bare "off" as boolean false.
    const node = doc.createNode(value);
    if (value === "off") node.type = "QUOTE_DOUBLE";
    doc.setIn(path, node);
    fields.push({ path, hash: sha(JSON.stringify(value)) });
  }
  if (fields.length) change(state, persist, profile.yaml, String(doc), fields);
}

/** What each agent is called on its key to the OS: its own name, the way the OS reads it back (server/asks.ts,
 *  profileOf), or its profile's id when two agents would share one. Give it the OS's own list of agents. */
export function agentNames(list) {
  const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return new Map(
    list.map((p) => {
      const name = slug(p.name);
      const taken = list.some((o) => o !== p && (o.id === name || slug(o.name) === name));
      return [p.id, taken || !/^[a-z0-9]/.test(name) ? p.id : name];
    }),
  );
}
/** Gives every agent the OS's tools (scripts/bwos-mcp.mjs): add a task, save a note, ask the owner for a go. The key
 *  stays in the OS's own env file, where the tools read it. Hermes' settings only say where that is. */
export function giveTools(state, persist, list, names, { command, script, env, url }) {
  for (const p of list) {
    const at = "mcp_servers.baselyn.";
    patchYaml(state, persist, p, {
      [at + "command"]: command,
      [at + "args"]: [script],
      [at + "env.BWOS_ENV"]: env,
      [at + "env.BWOS_URL"]: url,
      [at + "env.BWOS_AGENT"]: names.get(p.id),
    });
  }
}
/** The OS's list of agent keys with one for each of `names`. Keys that are there already stay as they are. */
export function agentKeys(current, names) {
  const pairs = (current ?? "").split(",").filter(Boolean);
  const has = new Set(pairs.map((pair) => pair.split(":")[0]));
  return [...pairs, ...[...names].filter((name) => !has.has(name)).map((name) => name + ":" + random())].join(",");
}

function restoreYaml(old, current, fields) {
  const doc = parseDocument(current, { logLevel: "silent" });
  const original = parseDocument(old, { logLevel: "silent" });
  if (doc.errors.length || original.errors.length) throw Error("Check the changed Hermes settings");
  // Earlier installations only journaled a change to the API switch.
  if (!fields.length) fields = [{ path: ["platforms", "api_server", "enabled"], hash: sha("true") }];
  let edited = false;
  for (const { path, hash } of fields) {
    if (!doc.hasIn(path)) continue;
    const now = doc.getIn(path),
      before = original.getIn(path);
    const normalizedOff =
      path.join(".") === "display.platforms.bwapp.tool_progress" && now === false && hash === sha('"off"');
    if (!normalizedOff && sha(JSON.stringify(now)) !== hash) {
      // A user can enable more plug-ins after installation.
      if (path[0] !== "plugins" || !Array.isArray(now?.toJSON?.())) continue;
      const list = now.toJSON().filter((name) => name !== "bwapp");
      if (before?.toJSON?.().includes("bwapp")) list.push("bwapp");
      doc.setIn(path, list);
    } else if (original.hasIn(path)) doc.setIn(path, original.getIn(path, true));
    else {
      doc.deleteIn(path);
      for (let i = path.length - 1; i; i--) {
        const parent = path.slice(0, i);
        if (original.hasIn(parent) || doc.getIn(parent)?.items?.length !== 0) break;
        doc.deleteIn(parent);
      }
    }
    edited = true;
  }
  if (!edited) return current;
  if (JSON.stringify(doc.toJS()) === JSON.stringify(original.toJS())) return old;
  return String(doc);
}

export function restore(state, persist) {
  while (state.changes.length) {
    const { file, backup, existed, hash, fields } = state.changes.at(-1);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (stat && !stat.isFile()) throw Error("Settings moved. Backup: " + backup);
    const current = read(file),
      old = readFileSync(backup, "utf8");
    if (current !== old && existsSync(file)) {
      if (sha(current) === hash) {
        if (existed) write(file, old);
        else unlinkSync(file);
      } else {
        let merged = current;
        if (file.endsWith(".yaml")) merged = restoreYaml(old, current, fields);
        else
          for (const { key, hash: added } of fields) {
            const currentLines = merged.match(line(key)) ?? [];
            if (currentLines.length === 1 && sha(currentLines[0]) === added)
              merged = merged.replace(line(key), () => (old.match(line(key)) ?? []).join(""));
          }
        if (merged !== current) write(file, merged);
      }
    }
    state.changes.pop();
    persist();
  }
}

export async function configure(home, state, persist) {
  const list = profiles(home),
    first = list[0];
  if (!Number.isInteger(first.port) || first.port < 1 || first.port > 65535) throw Error("Invalid gateway port");
  const health = await probe("http://127.0.0.1:" + first.port + "/health");
  const live = health?.platform === "hermes-agent";
  const port = live ? first.port : await freePort(first.port);
  const base = "http://127.0.0.1:" + port;
  const bound = first.host === "127.0.0.1" && (!first.env.API_SERVER_HOST || first.env.API_SERVER_HOST === first.host);
  if (live && bound && (await connected(base, list))) return { list, base, ready: true };
  for (const p of list) {
    const edits = {};
    if (!p.key) edits.API_SERVER_KEY = p.key = random();
    if (typeof p.key !== "string" || p.key.length < 16 || /[\r\n]/.test(p.key))
      throw Error("Check the existing Hermes API key");
    if (p === first) {
      if (!live || !bound) {
        edits.API_SERVER_ENABLED = "true";
        edits.API_SERVER_HOST = "127.0.0.1";
        edits.API_SERVER_PORT = String(port);
      }
      if (list.length > 1) edits.GATEWAY_MULTIPLEX_PROFILES = "true";
      // An explicit YAML address can take precedence over environment fallbacks.
      const options = {};
      if (p.doc.getIn(["platforms", "api_server", "enabled"]) === false) options["platforms.api_server.enabled"] = true;
      for (const prefix of ["platforms.api_server", "platforms.api_server.extra"]) {
        if (p.doc.hasIn([...prefix.split("."), "host"])) options[prefix + ".host"] = "127.0.0.1";
        if (p.doc.hasIn([...prefix.split("."), "port"])) options[prefix + ".port"] = port;
      }
      patchYaml(state, persist, p, options);
    }
    patchEnv(state, persist, p.file, edits);
  }
  return { list, base, ready: false };
}
