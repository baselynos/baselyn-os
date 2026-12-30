// What a child process the OS starts may see of the OS's environment. The service starts with its
// secrets in its environment (the env file systemd reads: the owner's sign-in BWOS_TOKEN, BWOS_USERS, the agents' keys,
// every API key). A child that inherited them (a coding agent in an OS terminal, a CLI the OS runs) could sign in as
// the owner anywhere in the OS or spend on paid APIs. So:
//   - Every child the server starts gets its environment from childEnv() (or terminalEnv() for an OS terminal), never
//     process.env. test/child-env-guard.test.ts fails on a start in server/ (or addons/) that it can see doesn't.
//   - childEnv() is an ALLOWLIST of enumerated names: a name nobody listed here never reaches a child, so a secret added
//     to the env file next month stays out by default. A child that needs one specific value gets it as an `extra`, at
//     its call site, with a comment saying why.
//   - Last, whatever was assembled loses every name shaped like a credential (…KEY, …TOKEN, …SECRET, …PASSWORD, …AUTH…)
//     or kept for the core (SEALED, in any casing), except the few in CREDENTIAL_NAME_OK, and a proxy or registry
//     address that isn't a plain address (one that doesn't parse, or has a user name, password, query or fragment).
//   - The core's secrets are kept here (secret()) and taken out of process.env by server/seal.ts, the first thing
//     server/index.ts imports, so no module the server loads (or anything one of them starts while loading) sees them.
// What this covers: the server's application imports and the child processes the server starts. Not the dev and test
// launchers (npm run dev, vite, the watch supervisor, node --test), a NODE_OPTIONS preload, or the team space's Docker
// health check: each starts with whatever environment it was launched with. test/child-env-guard.test.ts proves the
// patterns it scans, nothing more. Accepted changes: a terminal takes editor/pager preferences (TERMINAL_EXTRAS) from the
// service's environment, and a bare helper with no PATH searches /usr/local/bin first (DEFAULT_PATH).
// What this doesn't stop: on Linux the service's starting environment stays readable at /proc/<pid>/environ, and the env
// file itself is readable, by anything running as the same Unix user. This stops inheritance (the easy, accidental,
// prompt-injection path), not a determined same-user process.
// Imports nothing (not even node:fs), so server/seal.ts can run it before anything else loads.

export type Env = Record<string, string>;

/** The locale categories (glibc's full set). A locale name is never a credential. */
const LOCALE = ["LC_ALL", "LC_CTYPE", "LC_COLLATE", "LC_MESSAGES", "LC_MONETARY", "LC_NUMERIC", "LC_TIME", "LC_ADDRESS",
  "LC_IDENTIFICATION", "LC_MEASUREMENT", "LC_NAME", "LC_PAPER", "LC_TELEPHONE"];
/** The XDG base directories, the session's runtime folder, and the two session facts a desktop program asks about
 *  (Chrome picks X11 or Wayland from XDG_SESSION_TYPE). Folders and words, never values a vendor put there. */
const XDG = ["XDG_RUNTIME_DIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "XDG_CONFIG_DIRS",
  "XDG_DATA_DIRS", "XDG_SESSION_TYPE", "XDG_CURRENT_DESKTOP"];
/** Names every child may have: where things are, who runs it, its language and clock. None of them is a credential. */
export const SAFE: ReadonlySet<string> = new Set([
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LANGUAGE", "TERM", "COLORTERM", "TZ", "TMPDIR", "TMP", "TEMP",
  "NODE_ENV", ...LOCALE, ...XDG,
  // where a CLI keeps its own sign-in and settings (claude, codex, hermes sign in from files under these): paths only
  "HERMES_HOME", "CODEX_HOME", "CLAUDE_CONFIG_DIR",
]);

/** Further names a call site asks for when its child needs them. */
export const GROUPS = {
  /** a CLI that goes on the internet: this machine's proxy and certificate settings (a proxy with a login in it is dropped) */
  network: ["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "no_proxy", "all_proxy",
    "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE"],
  /** npm itself (Motion's `npm ci`) and nothing else: where its cache, registry and settings file are; never its auth
   *  settings (a registry with a login in it is dropped) */
  npm: ["npm_config_cache", "NPM_CONFIG_CACHE", "npm_config_registry", "NPM_CONFIG_REGISTRY", "npm_config_userconfig", "NPM_CONFIG_USERCONFIG"],
  /** a process that really runs ssh (ssh itself, rsync to host:path): the user's own ssh agent */
  ssh: ["SSH_AUTH_SOCK"],
  /** something that draws on a display or uses the desktop session's bus (Chrome; agy's sign-in keyring) */
  desktop: ["DISPLAY", "XAUTHORITY", "WAYLAND_DISPLAY", "DBUS_SESSION_BUS_ADDRESS"],
} as const;
export type Group = keyof typeof GROUPS;

/** Names whose value is an address that can carry a secret (scheme://user:pass@host, ?access_token=…, #…): passed only
 *  when it's a plain address (plainAddress). */
const URL_VALUED = new Set(["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy",
  "npm_config_registry", "NPM_CONFIG_REGISTRY", "BWOS_SPEND_CATALOG"]);

/** True when an address has a user name or password in it ("https://user:pass@proxy:8080", "user:pass@proxy:8080"). */
export function urlHasLogin(value: string): boolean {
  const s = value.trim();
  const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `http://${s}`;
  try { const u = new URL(full); if (u.username || u.password) return true; } catch {}
  // whatever a URL parser makes of it: an "@" in the part before the path is a login
  return full.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").split(/[/?#]/)[0].includes("@");
}
/** A proxy, registry or price-list address that can carry no secret: it parses as a URL ("proxy.example:3128" is read
 *  as http://…), with no user name or password, no query and no fragment. A proxy or a registry never needs a query. */
export function plainAddress(value: string): boolean {
  const s = value.trim();
  if (!s || /[?#]/.test(s) || urlHasLogin(s)) return false;
  try { new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `http://${s}`); return true; } catch { return false; }
}

// ── Credential-shaped names: the last pass over every environment built here ──
const CREDENTIAL_PART = new Set(["KEY", "KEYS", "APIKEY", "TOKEN", "TOKENS", "SECRET", "SECRETS", "PASSWORD", "PASSWD", "PASS",
  "PASSPHRASE", "CREDENTIAL", "CREDENTIALS", "CREDS", "AUTH", "COOKIE", "COOKIES", "PRIVATE", "SID", "SIGNATURE", "DSN",
  "PAT", "OTP", "PWD", "JWT", "BEARER"]);
/** A name shaped like a credential: a part that says so (GH_PAT, MYSQL_PWD, npm_config_otp, DATABASE_DSN…), a part ending in KEY /
 *  TOKEN / SECRET / PASSWORD (APIKEY, ACCESSTOKEN…), or 1Password's session (OP_SESSION_<account>). SESSION alone isn't
 *  one: DBUS_SESSION_BUS_ADDRESS and XDG_SESSION_TYPE are addresses and words. */
export function credentialShaped(name: string): boolean {
  if (/^OP_SESSION_/i.test(name)) return true;
  return name.toUpperCase().split(/[_\W]+/).some((p) => CREDENTIAL_PART.has(p) || /(?:KEY|TOKEN|SECRET|PASSWORD)S?$/.test(p) && p.length > 3);
}
/** The credential-shaped names a child may still get: a socket and a file path, never a secret themselves. */
const CREDENTIAL_NAME_OK = new Set(["SSH_AUTH_SOCK", "XAUTHORITY"]);

/** The last pass: no credential-shaped name (except CREDENTIAL_NAME_OK), no name the core seals (in any casing: bwos_users
 *  too), no address that isn't a plain one. */
function scrub(env: Env): Env {
  for (const k of Object.keys(env)) {
    if ((credentialShaped(k) && !CREDENTIAL_NAME_OK.has(k)) || sealedName(k.toUpperCase()) || (URL_VALUED.has(k) && !plainAddress(env[k]))) delete env[k];
  }
  return env;
}

/** NODE_OPTIONS can preload code (--require, --import), so a child never gets the service's as it is: only flags in
 *  exactly these shapes, which change no code. Today that's how Node orders DNS answers (the live service sets
 *  --dns-result-order=ipv4first for its network, and the Node CLIs the OS runs need the same to reach the internet). */
const NODE_FLAG_OK = /^--dns-result-order=(?:ipv4first|ipv6first|verbatim)$/;
export function safeNodeOptions(value: string | undefined): string | undefined {
  const flags = (value ?? "").split(/\s+/).filter((f) => NODE_FLAG_OK.test(f));
  return flags.length ? flags.join(" ") : undefined;
}

const testing = () => process.env.NODE_ENV === "test";
/** PATH when the service has none (systemd always sets one; a bare `env -i` start doesn't). /usr/local/bin first, as before. */
export const DEFAULT_PATH = "/usr/local/bin:/usr/bin:/bin";

/**
 * A child's environment: the allowlist (or, `bare`, only PATH, HOME and LANG), the groups asked for, then `extra`
 * (a value of undefined takes that name out), then the last pass (scrub). Only when NODE_ENV=test do the FAKE_* settings
 * that steer the tests' stand-in programs go along; the installer writes NODE_ENV=production.
 */
// `standIns: false`: not even the test runner's FAKE_* stand-ins (a child whose whole environment is fixed: the secret
// card's password manager hook, server/secret-asks.ts)
export function childEnv(o: { bare?: boolean; groups?: readonly Group[]; extra?: Record<string, string | undefined>; standIns?: false } = {}): Env {
  const src = process.env, out: Env = {};
  if (o.bare) {
    out.PATH = src.PATH || DEFAULT_PATH;
    if (src.HOME) out.HOME = src.HOME;
    out.LANG = "C.UTF-8";
  } else {
    const more = new Set<string>((o.groups ?? []).flatMap((g) => GROUPS[g]));
    for (const [k, v] of Object.entries(src)) if (v !== undefined && (SAFE.has(k) || more.has(k))) out[k] = v;
    const node = safeNodeOptions(src.NODE_OPTIONS); // never the service's own, which could preload code
    if (node) out.NODE_OPTIONS = node;
  }
  if (testing() && o.standIns !== false) for (const [k, v] of Object.entries(src)) if (k.startsWith("FAKE_") && v !== undefined) out[k] = v;
  for (const [k, v] of Object.entries(o.extra ?? {})) { if (v === undefined) delete out[k]; else out[k] = v; }
  return scrub(out);
}

// ── OS terminals (server/pty.ts) ──
// The owner's own interactive shells, started as login shells: their profile (~/.profile and the rest) sets their own
// variables when it starts. From the service a terminal gets only childEnv()'s allowlist, the network, ssh and desktop
// groups, and TERMINAL_EXTRAS; nothing else the service had, whatever set it (the env file, a drop-in, launchd).
/** How interactive tools look and which editor and pager they open: preferences, never credentials or their addresses. */
export const TERMINAL_EXTRAS = ["EDITOR", "VISUAL", "PAGER", "MANPAGER", "LESS", "LESSCHARSET", "MANPATH", "INFOPATH",
  "LS_COLORS", "LSCOLORS", "CLICOLOR", "CLICOLOR_FORCE"];

/** An OS terminal's environment: as above, then `extra` (undefined takes a name out), then the same last pass. */
export function terminalEnv(extra: Record<string, string | undefined> = {}): Env {
  const out = childEnv({ groups: ["network", "ssh", "desktop"] });
  for (const k of TERMINAL_EXTRAS) { const v = process.env[k]; if (v !== undefined) out[k] = v; }
  for (const [k, v] of Object.entries(extra)) { if (v === undefined) delete out[k]; else out[k] = v; }
  return scrub(out);
}

// ── The core's secrets ──
// Each is read through secret(), never process.env. sealSecrets() keeps them here and takes them out of process.env.
// A secret only an add-on reads stays in process.env until that add-on reads it through secret() too and it's listed
// here (it never reaches a child either way: childEnv() doesn't pass it).
const SEALED = new Set([
  "BWOS_TOKEN", "BWOS_USERS", "BWOS_AGENT_KEYS", "BWOS_NOTES_RELAY_KEY", "BWOS_FAMILY_KEYS", "BWOS_FAMILY_SYNC_KEY",
  "BWOS_CALL_DESK_KEY", "BWOS_APP_LINE_LOCAL_KEY", "BWAPP_ADMIN_KEY", "BWOS_TEST_DESKTOP_AGENT_KEYS", "BWOS_CATALOG_TOKEN", "BWOS_COMPLETE_KEY",
  "XAI_API_KEY", "SQUARE_ACCESS_TOKEN", "HIGGSFIELD_KEY", "HIGGSFIELD_KEY_ID", "HIGGSFIELD_KEY_SECRET", "WINSTON_API_KEY",
  "ACESTEP_API_KEY", "SPOTIFY_CLIENT_SECRET", "OPENROUTER_API_KEY",
]);
function sealedName(k: string) { return SEALED.has(k) || k.startsWith("HERMES_KEY_"); }
const kept = new Map<string, string>();

/** One of the core's secrets: as the environment set it (a test that sets it later wins), else as sealed at startup. */
export const secret = (name: string): string | undefined => process.env[name] ?? kept.get(name);
export const isSealed = (name: string) => SEALED.has(name);
/** A third-party key handed over while the OS runs (server/secret-asks.ts, after its env file line is written): secret()
 *  answers it at once, and it never goes into process.env. Never one of the OS's own sign-in, agent, team or family keys. */
export function keepSecret(name: string, value: string) {
  if (!SEALED.has(name) || /^(BWOS_|BWAPP_|HERMES_)/.test(name)) throw new Error(`${name} is not one of the core's third-party keys`);
  delete process.env[name];
  kept.set(name, value);
}

/**
 * Keep the core's secrets here and delete them from process.env (server/seal.ts, before the server loads anything
 * else). Returns the names it took out (names only, for a test).
 */
export function sealSecrets(): string[] {
  const gone: string[] = [];
  for (const k of Object.keys(process.env)) {
    if (!sealedName(k)) continue;
    const v = process.env[k];
    if (v !== undefined) kept.set(k, v);
    delete process.env[k];
    gone.push(k);
  }
  return gone;
}
