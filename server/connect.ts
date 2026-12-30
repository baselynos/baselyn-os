// Connect your computer (Settings → Sign-ins; Robin's Mac "needs that same connector for his OS", and
// "that should help kira too"). The owner's own computer gets what the owner's Mac has: the `bwos` CLI and the `bwos-mcp`
// connector for Claude, with a key of its own to this OS's agent door (/os/api/agent/*, build never destroy, AGENTS.md
// §10). The owner's Mac fetched its key over SSH from the VM; another person's computer has no SSH into theirs, so here the
// OS hands the key over itself:
//   1. The owner, signed in, presses Connect a computer. The OS makes a setup code: one use, ten minutes.
//   2. They paste one line into a terminal on that computer: curl <this OS>/os/connect/<code> | sh. The script it gets
//      holds no key. It checks for Node, installs the small files, and only then
//   3. claims the key (POST /os/connect/<code>/claim): made at that moment, sent once, never shown, never logged. The
//      computer keeps it in its Keychain (macOS) or a file only its owner can read. The OS keeps only its SHA-256
//      (data/connect-keys.json, 600), with the computer's name and when it was last used, so the owner can see what's
//      connected and take one off.
//   4. On a Mac it also starts sending that computer's own Claude Code and Codex use to this OS every 30 minutes, as
//      token counts only (scripts/bwos-usage.mjs, server/usage-devices.ts), so Crew → AI usage shows the computer beside
//      the agent.
//   5. It also becomes a computer the OS can render on (scripts/bwos-worker.mjs, server/workers.ts):
//      it fetches its own render kit, so nobody sets that up by hand on each computer.
// Only the owner's sign-in makes a code or removes a computer: an agent key is refused, so no agent can mint itself a
// way in or hand one out. The code is the only credential on the two /os/connect routes, which is why it is long,
// short-lived and single-use, and why wrong ones are counted.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, join, resolve } from "node:path";
import { config, DATA } from "./config.ts";
import { PRODUCT } from "./instance.ts";

const ROOT = resolve(import.meta.dirname, "..");
const FILE = join(DATA, "connect-keys.json");
const TTL_MS = Number(process.env.BWOS_CONNECT_TTL_MS) || 10 * 60_000;
const MAX_PENDING = 5, MAX_COMPUTERS = 20, MAX_BAD = 20, BAD_WINDOW_MS = 10 * 60_000;
/** Who a connected computer's Claude is at the agent door (its writes are logged under this name). */
export const AGENT = "claude";

export class ConnectError extends Error {
  code: number; // an HTTP status, where the server's routes look for one
  constructor(code: number, message: string) { super(message); this.code = code; }
}

export type Computer = { id: string; agent: string; label: string; createdAt: string; lastUsedAt: string | null };
type Stored = Computer & { hash: string };

const sha = (v: string) => createHash("sha256").update(v).digest("hex");
const same = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

// ── the computers that are connected (their keys' hashes) ─
let computers: Stored[] = load();
function load(): Stored[] {
  try {
    const j = JSON.parse(readFileSync(FILE, "utf8"));
    return Array.isArray(j) ? j.filter((c) => c && typeof c.id === "string" && typeof c.hash === "string" && /^[a-f0-9]{64}$/.test(c.hash)) : [];
  } catch { return []; }
}
function save() {
  mkdirSync(dirname(FILE), { recursive: true });
  const tmp = `${FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(computers, null, 2), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, FILE);
}
const shown = (c: Stored): Computer => ({ id: c.id, agent: c.agent, label: c.label, createdAt: c.createdAt, lastUsedAt: c.lastUsedAt });
export const list = () => computers.map(shown);

let usedSavedAt = 0;
/** Which agent this bearer key is, when it's a connected computer's; null otherwise. */
export const agentFor = (key: string): string | null => computerFor(key)?.agent ?? null;
/** The connected computer this bearer key is (its id and name: a render worker's, server/workers.ts); null otherwise. */
export function computerFor(key: string, record = true): Computer | null {
  if (key.length < 48 || !computers.length) return null;
  const h = sha(key), hit = computers.find((c) => same(c.hash, h));
  if (!hit) return null;
  // when it was last used, written down at most every ten minutes (every request would be a write)
  if (record) {
    const now = Date.now();
    if (!hit.lastUsedAt || now - Date.parse(hit.lastUsedAt) > 10 * 60_000) {
      hit.lastUsedAt = new Date(now).toISOString();
      if (now - usedSavedAt > 5_000) { usedSavedAt = now; try { save(); } catch { /* the key still works */ } }
    }
  }
  return shown(hit);
}
export function remove(id: string) {
  const i = computers.findIndex((c) => c.id === id);
  if (i < 0) throw new ConnectError(404, "That computer isn't connected.");
  const [gone] = computers.splice(i, 1);
  save();
  return shown(gone);
}

// ── setup codes: in memory only, so a restart ends them ───
type Pending = { hash: string; expires: number; origin: string };
let pending: Pending[] = [];
let bad: number[] = [];
const live = () => (pending = pending.filter((p) => p.expires > Date.now()));
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "os";
/** What the connector is called on the computer ("blue-anchor-rw-os"), and the name its key is kept under there. */
// The installed service identifier follows the configured instance, even when its display name changes.
export const connectorName = () => slug(config.instance.product);
const service = () => `${connectorName()}-agent`;

/** A setup command for the address the owner's browser is on (already checked against the allowed hosts). */
export function start(origin: string) {
  let u: URL;
  try { u = new URL(origin); } catch { throw new ConnectError(400, "That isn't an address."); }
  if (!/^https?:$/.test(u.protocol) || u.pathname !== "/" || u.search || u.hash || u.username || u.password) throw new ConnectError(400, "That isn't this OS's address.");
  if (computers.length >= MAX_COMPUTERS) throw new ConnectError(409, `${MAX_COMPUTERS} computers are connected already. Take one off first.`);
  const code = randomBytes(20).toString("hex");
  live();
  pending.push({ hash: sha(code), expires: Date.now() + TTL_MS, origin: u.origin });
  pending = pending.slice(-MAX_PENDING);
  return { command: `curl -fsS ${u.origin}/os/connect/${code} | sh`, expiresAt: new Date(Date.now() + TTL_MS).toISOString(), minutes: Math.round(TTL_MS / 60_000) };
}

function find(code: string): Pending {
  bad = bad.filter((t) => t > Date.now() - BAD_WINDOW_MS);
  if (bad.length >= MAX_BAD) throw new ConnectError(429, "Too many wrong setup codes. Wait ten minutes, then make a new one in Settings.");
  const h = /^[a-f0-9]{40}$/.test(code) ? sha(code) : "", hit = h ? live().find((p) => same(p.hash, h)) : undefined;
  if (!hit) { bad.push(Date.now()); throw new ConnectError(404, "That setup command has run out or was already used. Make a new one in Settings → Sign-ins."); }
  return hit;
}

const FILES = ["bwos-lib.mjs", "bwos.mjs", "bwos-mcp.mjs", "bwos-usage.mjs", "bwos-worker.mjs"];
const MARK = "BWOS_CONNECT_FILE_END";
/** The setup script for a live code: the installer with this OS's address and names filled in and its files in it. No key. */
function script(code: string) {
  const p = find(code);
  const fill = (s: string) => s.replaceAll("__BWOS_URL__", p.origin).replaceAll("__BWOS_CODE__", code).replaceAll("__BWOS_NAME__", connectorName())
    .replaceAll("__BWOS_SERVICE__", service()).replaceAll("__BWOS_PRODUCT__", PRODUCT.replace(/[^A-Za-z0-9 ._-]/g, "")).replaceAll("__BWOS_AGENT__", AGENT);
  const files = FILES.map((f) => {
    const body = readFileSync(join(ROOT, "scripts", f), "utf8");
    if (body.includes(MARK)) throw new ConnectError(500, "The connector's files can't be sent as they are.");
    return `cat > "$DIR/${f}" <<'${MARK}'\n${body.endsWith("\n") ? body : `${body}\n`}${MARK}\n`;
  }).join("");
  return fill(readFileSync(join(ROOT, "scripts", "bwos-connect.sh"), "utf8")).replace("# __BWOS_FILES__\n", () => files);
}

/** The key, once: the code is spent, a new key is made and only its hash is kept. */
function claim(code: string, name: string) {
  const p = find(code);
  pending = pending.filter((x) => x !== p);
  if (computers.length >= MAX_COMPUTERS) throw new ConnectError(409, `${MAX_COMPUTERS} computers are connected already. Take one off first.`);
  const key = randomBytes(32).toString("hex");
  const label = name.replace(/[^\p{L}\p{N} ._'-]/gu, "").trim().slice(0, 60) || "A computer";
  computers.push({ id: randomBytes(6).toString("hex"), agent: AGENT, label, createdAt: new Date().toISOString(), lastUsedAt: null, hash: sha(key) });
  save();
  return key;
}

/** GET /os/connect/<code> (the script) and POST /os/connect/<code>/claim (the key). The code is the credential. */
export async function handle(req: IncomingMessage, res: ServerResponse, pathname: string) {
  const text = (status: number, body: string) => { res.writeHead(status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" }); res.end(body); };
  try {
    const m = pathname.match(/^\/os\/connect\/([^/]+)(\/claim)?$/);
    if (!m) return text(404, "not found\n");
    if (!m[2]) {
      if (req.method !== "GET") return text(405, "GET only\n");
      return text(200, script(m[1]));
    }
    if (req.method !== "POST") return text(405, "POST only\n");
    let raw = "";
    for await (const chunk of req as AsyncIterable<Buffer>) { raw += chunk; if (raw.length > 2048) return text(413, "too long\n"); }
    return text(200, `${claim(m[1], new URLSearchParams(raw).get("name") ?? "")}\n`);
  } catch (e: any) {
    // a script piped to sh: an error has to be something sh says out loud and stops on, never something it runs
    const message = e instanceof ConnectError ? e.message : "This OS couldn't set that up.";
    if (!(e instanceof ConnectError)) console.error("connect:", e?.message ?? e);
    return text(e instanceof ConnectError ? e.code : 500, `${message}\n`);
  }
}

export const overview = () => ({ computers: list(), agent: AGENT, connector: connectorName(), max: MAX_COMPUTERS, there: existsSync(join(ROOT, "scripts", "bwos-connect.sh")) });
