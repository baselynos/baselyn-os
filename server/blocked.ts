// The block list: what the OS never opens from a chat or an agent folder, whoever linked it and wherever it is — logins,
// keys, secrets, databases, a browser profile's cookies and saved logins, and the system's own folders. Used by
// server/linked.ts (files from a chat) and server/media.ts (the agent folders). No imports from the rest of the server,
// so the tests can ask it directly.
import { realpathSync, type BigIntStats } from "node:fs";
import { basename, dirname, extname, join, resolve, sep } from "node:path";

const SYSTEM = /^\/(proc|sys|dev|boot|root|run|etc|snap|lost\+found|var\/(lib|run))(\/|$)/;
const DIRS = new Set([".ssh", ".gnupg", ".config", ".aws", ".azure", ".kube", ".docker", ".password-store", ".pki", ".mozilla", "keyrings", "secure-files"]);
const EXTS = new Set([".pem", ".key", ".p12", ".pfx", ".jks", ".keystore", ".kdbx", ".kdb", ".gpg", ".pgp", ".ovpn",
  ".sqlite", ".sqlite3", ".db", ".db-wal", ".db-shm", ".sqlite-wal", ".sqlite-shm", ".sqlite-journal", ".db-journal", ".ldb"]);
const NAMES = [
  /^\.env(\..+)?$/i,                                                   // .env, .env.local … (not the examples, below)
  /^env\.bak-/i,                                                       // an OS env file's kept copy (sign-in.sh, server/env-file.ts)
  /^\.(netrc|git-credentials|npmrc|pypirc|pgpass|htpasswd|my\.cnf)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)/i,                                      // ssh keys outside ~/.ssh
  /^\.?(auth|credentials?)(\.json|\.ya?ml)?$/i,                       // ~/.codex/auth.json, ~/.claude/.credentials.json
  /^client_secrets?.*\.json$/i, /^(server-)?secrets?(\.(json|ya?ml|toml|txt|env))?$/i, /^\.?tokens?\.(json|txt)$/i,
  /^vapid\.json$/i,                                                    // the OS's own push key
  /^(Cookies|Login Data|Web Data|Local State|Trust Tokens)(-journal)?$/, // a browser profile's logins and cookies
];
const EXAMPLE = /^\.env\.(example|sample|template)$/i;

/** Which file this is, for remembering a private file by what it is (server/files.ts, server/connectors.ts): its device,
 *  its inode and when that inode was made. The inode number alone isn't a file: once a private file is replaced and its
 *  old copy deleted, the filesystem hands that number to the next new file (ext4 does, under load), and a file someone
 *  just wrote (a project's note, a file a chat linked) was refused as private (2026-12-09: two tests that failed only in
 *  the full run). The birth time tells a reused number from the same file under a second name (a hard link keeps it).
 *  Where the filesystem has no birth time it's 0, and the number alone is all there is, as before. */
export const fileIdentity = (st: BigIntStats) => `${st.dev}:${st.ino}:${st.birthtimeNs}`;
const EXTRA_PREFIXES = new Set<string>();

/** Register extra private folders/files (core private stores or ServerAddon.blockedPaths) that must never open through
 *  Files, Library, Preview, Linked or Zip routes. */
export function registerBlockedPaths(paths: readonly string[]) {
  for (const p of paths) {
    if (typeof p === "string" && p.trim()) EXTRA_PREFIXES.add(resolve(p.trim()));
  }
  both = { at: 0, list: [] };
}
/** Where a path really is, as far as it exists: its nearest folder that's there, resolved, with the rest put back (a
 *  private folder that hasn't been made yet, under a data folder reached through a link, still has one real address). */
function realish(path: string): string {
  const rest: string[] = [];
  for (let at = path; ;) {
    try { return join(realpathSync(at), ...rest); } catch {}
    const up = dirname(at);
    if (up === at) return path;
    rest.unshift(basename(at));
    at = up;
  }
}
// each private folder as registered and as it really is, looked up again every few seconds (a folder made after the start)
let both: { at: number; list: string[] } = { at: 0, list: [] };
/** Every registered private folder or file, by the path it was given and by where that really is. */
export function extraBlockedPaths(): readonly string[] {
  if (Date.now() - both.at > 5000 || both.list.length < EXTRA_PREFIXES.size) both = { at: Date.now(), list: [...new Set([...EXTRA_PREFIXES].flatMap((p) => [p, realish(p)]))] };
  return both.list;
}
export function clearExtraBlockedPaths() { EXTRA_PREFIXES.clear(); both = { at: 0, list: [] }; }

/** Why the OS won't open this path from a chat or an agent folder, or null when it may. Checked on the path as written and
 *  again on where it really leads (a link to a key is a key). */
export function blocked(abs: string): string | null {
  const norm = resolve(abs);
  for (const prefix of extraBlockedPaths()) {
    if (norm === prefix || norm.startsWith(prefix === sep ? prefix : prefix + sep)) {
      return "It's inside a private OS data folder.";
    }
  }
  const parts = abs.split("/").filter(Boolean), name = parts[parts.length - 1] ?? "";
  if (SYSTEM.test(abs)) return "It's in one of the system's own folders.";
  if (parts.slice(0, -1).some((p) => DIRS.has(p.toLowerCase()))) return "It's in a folder that holds logins or keys.";
  if (EXAMPLE.test(name)) return null;
  if (EXTS.has(extname(name).toLowerCase())) return "Key, certificate and database files never open here.";
  if (NAMES.some((re) => re.test(name))) return "It looks like a login, a key or a secret.";
  return null;
}
