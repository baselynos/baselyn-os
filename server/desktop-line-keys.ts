// Startup-only enrollment. Keep this independent of the router and feature state so a failed check leaves the
// entire relay absent, including its catalog entries.
import { createHash } from "node:crypto";
import { accessSync, closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, type Stats } from "node:fs";
import { dirname } from "node:path";
import { config } from "./config.ts";
import { secret } from "./child-env.ts";

const AGENT_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;
export const desktopKeyDigest = (secret: string) => createHash("sha256").update(secret).digest();

function checkPermissions(path: string, stat: Stats) {
  if (stat.uid !== 0 || (stat.mode & 0o022) !== 0) throw new Error();
  // access(2) checks the real service UID and its groups. Also reject unexpected filesystem errors.
  try { accessSync(path, constants.W_OK); }
  catch (e) {
    if (["EACCES", "EPERM", "EROFS"].includes((e as NodeJS.ErrnoException).code ?? "")) return;
    throw e;
  }
  throw new Error();
}

function readKeysFile(path: string | null) {
  if (!path || !process.getuid?.() || !process.geteuid?.()) throw new Error();
  // A writable ancestor could replace an otherwise protected parent. lstat also refuses symlink components.
  const parents = [];
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    parents.push(dir);
    if (dir === dirname(dir)) break;
  }
  for (const dir of parents.reverse()) {
    const stat = lstatSync(dir);
    if (!stat.isDirectory()) throw new Error();
    checkPermissions(dir, stat);
  }
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || ![0o640, 0o440].includes(stat.mode & 0o7777)) throw new Error();
    checkPermissions(path, stat);
    return readFileSync(fd, "utf8");
  } finally { closeSync(fd); }
}

function parseKeys(raw: string) {
  const entries: unknown = JSON.parse(raw);
  if (!Array.isArray(entries)) throw new Error();
  const occupied = new Set([config.auth.token, ...config.users.keys(), ...config.agentKeys.keys()].filter(Boolean).map((key) => desktopKeyDigest(key).toString("hex")));
  const names = new Map<string, string>();
  return entries.map((entry: unknown) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) || Object.keys(entry).length !== 3) throw new Error();
    const { agentId, displayName, sha256 } = entry as Record<string, unknown>;
    if (typeof agentId !== "string" || !AGENT_ID.test(agentId) ||
        typeof displayName !== "string" || !displayName || displayName.length > 32 ||
        /[\p{Cc}\p{Cf}]/u.test(displayName) || displayName !== displayName.trim().replace(/\s+/gu, " ") ||
        typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256) || occupied.has(sha256) ||
        (names.has(agentId) && names.get(agentId) !== displayName)) throw new Error();
    occupied.add(sha256);
    names.set(agentId, displayName);
    return { agentId, displayName, digest: Buffer.from(sha256, "hex") };
  });
}

function loadKeys() {
  if (!config.featureDefaults.desktopLine) return [];
  if (config.terminals) {
    console.warn("bwos: Desktop browser agent access is unavailable. Disable browser terminals in the server config because they run as the OS service user.");
    return [];
  }
  if (!config.desktopLine.host) return [];
  if (process.env.NODE_ENV !== "test" && !["127.0.0.1", "::1", "localhost"].includes(config.host)) {
    console.warn("bwos: Desktop browser agent access is unavailable. Bind the OS HTTP server to loopback behind the HTTPS proxy.");
    return [];
  }
  try {
    const fixture = process.env.NODE_ENV === "test" ? secret("BWOS_TEST_DESKTOP_AGENT_KEYS") : undefined;
    return parseKeys(fixture ?? readKeysFile(config.desktopLine.keysFile));
  } catch {
    console.warn("bwos: Desktop browser agent access is unavailable. Check the root-owned desktop agent keys file and its permissions.");
    return [];
  }
}

export const desktopAgentKeys = loadKeys();

// Resolve the name explicitly when the relay is active so a system host mapping cannot widen the bind.
export const httpBindHost = desktopAgentKeys.length && config.host === "localhost" ? "127.0.0.1" : config.host;
