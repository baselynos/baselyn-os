// Sign-ins (Settings → Sign-ins, and Command's "needs you" when one breaks): every account this OS leans on — Claude
// Code and Codex on this machine, Google (Antigravity) where Studio's Google engine is set up, xAI (Grok) where Studio →
// Video's xAI engine is, the xAI key behind Voice, Spotify, Canvas, the Hermes agents — whether it's signed in, which
// account, since when, what last went wrong, and how to fix it.
//   Checks are local and free: Claude Code's own `auth status`, Codex's `login status` plus the age of its saved
//   sign-in, `agy --version` and agy's usage check (no model call), Hermes' xAI sign-in through the video helper, xAI's
//   key-info endpoint, and the OS's own Spotify/School/Hermes state. On top of that, what real runs reported
//   (signin-watch.ts): Codex can say "Logged in" while its token is dead, and agy has no status command at all. "Test"
//   sends one tiny real request, only when the owner presses it. A sign-in going down raises one System notification
//   (deduped for 12 hours).
// Owner only: agents get a 403 at the route. Nothing secret is ever returned — no tokens, no keys.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { agyLoginCommand, geminiUsage, type Usage } from "./agy.ts";
import * as googleUsage from "./agy-usage.ts";
import * as claudeUsage from "./claude-usage.ts";
import { NO_ALLOWANCE, xaiLoginCommand, xaiVideoOn } from "./xai-oauth.ts";
import * as video from "./video.ts";
import { randomUUID } from "node:crypto";
import { ask, CLAUDE_BIN } from "./ai.ts";
import { codexAnswer, CODEX_BIN } from "./codex.ts";
import * as comms from "./comms.ts";
import { config } from "./config.ts";
import * as features from "./features.ts";
import { notify } from "./notify.ts";
// School is loaded only when it is switched on (importing it opens its database), the way school-routes.ts does
type School = typeof import("./school.ts");
let schoolMod: Promise<School> | null = null;
const school = () => (schoolMod ??= import("./school.ts").catch((e) => { schoolMod = null; throw e; }));
import * as spotify from "./spotify.ts";
import { every } from "./timers.ts";
import * as watch from "./signin-watch.ts";
import { childEnv, secret } from "./child-env.ts";

export type SigninState = "ok" | "warn" | "down" | "off"; // off = not set up, or never signed in, here (not a problem)
export type Fix =
  | { kind: "terminal"; launch: "claude-login" | "codex-login" | "agy-login" | "xai-login"; command: string; label: string }
  | { kind: "settings"; page: string; label: string }
  | { kind: "hint"; text: string };
export type Signin = {
  id: string; name: string; powers: string; state: SigninState; detail: string;
  account: string | null; since: string | null; sinceLabel: string | null;
  lastOkAt: string | null; lastError: { at: string; message: string } | null;
  fix: Fix | null; test: boolean;
};

const FIX_CLAUDE: Fix = { kind: "terminal", launch: "claude-login", command: "claude auth login", label: "Sign in" };
const FIX_CODEX: Fix = { kind: "terminal", launch: "codex-login", command: "codex login --device-auth", label: "Sign in" };
const DAY = 86_400_000;
const STALE_DAYS = 30;

function run(bin: string, args: string[], timeoutMs = 15_000): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((done) => {
    let out = "", err = "";
    let child;
    try { child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"], env: childEnv({ groups: ["network"] }) }); } catch (e: any) { return done({ code: null, out: "", err: e.message }); }
    const kill = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("error", (e) => { clearTimeout(kill); done({ code: null, out, err: err || e.message }); });
    child.on("close", (code) => { clearTimeout(kill); done({ code, out, err }); });
  });
}
const lastLine = (s: string) => s.trim().split("\n").pop()?.slice(0, 200) ?? "";
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const onPath = (bin: string) => bin.includes("/") ? existsSync(bin) : (process.env.PATH ?? "").split(":").some((d) => d && existsSync(join(d, bin)));
const fromRuns = (cli: watch.Cli) => { const s = watch.get(cli); return { lastOkAt: s.lastOkAt, lastError: watch.failing(cli) ? s.lastError : null }; };

// ── each sign-in ─────────────────────────────────────────
// The plan's limits, from Claude Code's own /usage (claude-usage.ts; no model call): the week (all models) and the
// 5-hour session, the way the Google card shows Gemini's
function claudeLimits(c: claudeUsage.Check): string {
  if (!c.reading) return "";
  const { session, week } = claudeUsage.headline(c.reading.limits);
  const when = (l: claudeUsage.Limit) => (l.resetAt ? resets(l.resetAt) : l.resets ? ` (resets ${l.resets})` : "");
  const parts = [week ? `${pct(1 - week.used)} of this week's limit left${when(week)}` : "", session ? `${pct(1 - session.used)} of the 5-hour session` : ""].filter(Boolean);
  return parts.length ? ` ${cap(parts.join("; "))}.` : "";
}

async function claude(fresh = false): Promise<Signin> {
  const base = { id: "claude", name: "Claude Code", powers: "Claude in Motion, slides, X drafts, ideas, boards and YouTube tags", account: null, since: null, sinceLabel: null, ...fromRuns("claude") };
  if (!process.env.BWOS_CLAUDE_BIN && !existsSync(CLAUDE_BIN) && !onPath(CLAUDE_BIN)) return { ...base, state: "off", detail: "Claude Code isn't installed on this machine.", fix: null, test: false };
  const r = await run(CLAUDE_BIN, ["auth", "status"]);
  let j: any = null;
  try { j = JSON.parse(r.out); } catch {}
  if (!j) return { ...base, state: "warn", detail: `Couldn't read Claude Code's sign-in: ${lastLine(r.err || r.out) || `exit ${r.code}`}`, fix: FIX_CLAUDE, test: true };
  const account = [typeof j.email === "string" ? j.email : null, typeof j.subscriptionType === "string" ? `Claude ${cap(j.subscriptionType)}` : j.authMethod ?? null].filter(Boolean).join(" · ") || null;
  if (!j.loggedIn && !watch.everIn("claude")) return { ...base, account: null, state: "off", detail: "Not signed in here yet.", fix: FIX_CLAUDE, test: false };
  if (!j.loggedIn) return { ...base, account, state: "down", detail: "Signed out. Anything set to Claude fails until it's signed in again.", fix: FIX_CLAUDE, test: false };
  watch.sawIn("claude");
  const c = await claudeUsage.check(fresh);
  const now = { ...base, ...fromRuns("claude"), account }; // after the check, which may have just changed them
  if (now.lastError) return { ...now, state: "down", detail: "Claude Code says it's signed in, but the last run failed signing in. Sign in again.", fix: FIX_CLAUDE, test: true };
  return { ...now, state: "ok", detail: `Signed in.${claudeLimits(c)}`, fix: FIX_CLAUDE, test: true };
}

function codexSaved(): { mode: string | null; lastRefresh: string | null } {
  const p = join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "auth.json");
  try {
    const j = JSON.parse(readFileSync(p, "utf8")); // only these two fields leave this function: never the tokens
    return { mode: typeof j.auth_mode === "string" ? j.auth_mode : null, lastRefresh: typeof j.last_refresh === "string" ? j.last_refresh : null };
  } catch { return { mode: null, lastRefresh: null }; }
}

async function codex(): Promise<Signin> {
  const runs = fromRuns("codex");
  const base = { id: "codex", name: "Codex", powers: "Studio images and prompt help, Talk it out, and anything set to Codex", ...runs };
  if (!process.env.BWOS_CODEX_BIN && !onPath(CODEX_BIN)) return { ...base, account: null, since: null, sinceLabel: null, state: "off", detail: "Codex isn't installed on this machine.", fix: null, test: false };
  const r = await run(CODEX_BIN, ["login", "status"]);
  const said = `${r.out}\n${r.err}`;
  const saved = codexSaved();
  const account = saved.mode === "chatgpt" ? "ChatGPT plan" : saved.mode === "apikey" || /api key/i.test(said) ? "API key" : null;
  const common = { ...base, account, since: saved.lastRefresh, sinceLabel: saved.lastRefresh ? "last renewed" : null };
  const signedIn = /logged in/i.test(said) && !/not logged in/i.test(said);
  if (!signedIn && !saved.lastRefresh && !watch.everIn("codex")) return { ...common, state: "off", detail: "Not signed in here yet.", fix: FIX_CODEX, test: false };
  if (signedIn) watch.sawIn("codex");
  if (!signedIn) return { ...common, state: "down", detail: "Signed out. Studio images and anything set to Codex fail until it's signed in again.", fix: FIX_CODEX, test: false };
  if (runs.lastError) return { ...common, state: "down", detail: "Codex says it's signed in, but its last run couldn't renew the sign-in. Sign in again.", fix: FIX_CODEX, test: true };
  const quiet = Math.max(Date.parse(saved.lastRefresh ?? "") || 0, Date.parse(runs.lastOkAt ?? "") || 0);
  if (quiet && Date.now() - quiet > STALE_DAYS * DAY) {
    return { ...common, state: "warn", detail: `Not renewed or used in ${Math.floor((Date.now() - quiet) / DAY)} days. It may have lapsed — press Test.`, fix: FIX_CODEX, test: true };
  }
  return { ...common, state: "ok", detail: "Signed in.", fix: FIX_CODEX, test: true };
}

// Google (Antigravity): Studio's Google engine, listed only where the config sets it up (studio.google; googleImages is
// absent everywhere else, so other people's lists don't change). agy 1.4.2 has no sign-in status command: installed is
// `agy --version`; signed in is what the plan-limits check reads (agy-usage.ts: `agy -p /usage`, a few seconds, no
// model call), and otherwise what the last Studio take or Test said (signin-watch.ts).
const pct = (x: number) => `${Math.round(x * 100)}%`;
const resets = (iso: string | null) => {
  const h = iso ? (Date.parse(iso) - Date.now()) / 3_600_000 : 0;
  return h <= 0 ? "" : h < 48 ? ` (resets in ${Math.max(1, Math.round(h))} h)` : ` (resets in ${Math.round(h / 24)} days)`;
};
// Google publishes no picture count for its plans; the share of the Gemini limit left is what there is
function usageText(u: Usage) {
  const parts = [u.weekly !== null ? `${pct(u.weekly)} of this week's Gemini limit left${resets(u.weeklyReset)}` : "", u.fiveHour !== null ? `${pct(u.fiveHour)} of the 5-hour limit` : ""];
  return `${cap(parts.filter(Boolean).join("; "))}.`;
}

async function agy(fresh: boolean): Promise<Signin | null> {
  const g = config.studio.google;
  if (!g || features.absentAreas().includes("googleImages")) return null;
  const base = { id: "agy", name: "Google (Antigravity)", powers: "Studio images with Google", account: null, since: null, sinceLabel: null };
  const v = await googleUsage.runAgy(["--version"], 15_000);
  if (v.code !== 0) {
    return { ...base, ...fromRuns("agy"), state: "warn", detail: `The Antigravity CLI didn't start (${lastLine(v.err || v.out) || `exit ${v.code}`}), so Studio's Google images fail.`, fix: { kind: "hint", text: `Install agy on this machine, or point studio.google.bin in the config at it (now: ${g.bin}).` }, test: false };
  }
  const c = await googleUsage.check(fresh);
  const u = geminiUsage(c.reading?.groups ?? null);
  const runs = fromRuns("agy"); // after the check, which may have just changed them
  const version = v.out.trim().match(/\d+\.\d+[\w.+-]*/)?.[0];
  const fix: Fix = { kind: "terminal", launch: "agy-login", command: agyLoginCommand(g.bin), label: "Sign in" };
  const common = { ...base, ...runs, account: version ? `agy ${version}` : null, fix, test: true };
  if (runs.lastError) return { ...common, state: "down", detail: "Signed out. Studio's Google images fail until it's signed in again." };
  if (u) return { ...common, state: "ok", detail: `Signed in. ${usageText(u)}` };
  const unread = c.error ? ` agy's usage check said: ${c.error.slice(0, 120)}.` : "";
  if (!runs.lastOkAt) return { ...common, state: "warn", detail: `Installed. No Google run yet to show it's signed in — press Test.${unread}` };
  const quiet = Date.now() - Date.parse(runs.lastOkAt);
  if (quiet > STALE_DAYS * DAY) return { ...common, state: "warn", detail: `Not used in ${Math.floor(quiet / DAY)} days. It may have lapsed — press Test.${unread}` };
  return { ...common, state: "ok", detail: "Signed in, as of the last Google run." };
}

// Test: the plan-limits check, fresh (a few seconds, free). Only when that says nothing either way, one tiny real run
// the way Studio runs agy (its sandbox, its folder, never --dangerously-skip-permissions), under a minute: status
// SUCCESS, or the error that says why. The ping is counted in Crew → AI usage like a Studio take.
async function agyTest(): Promise<{ ok: boolean; message: string }> {
  const g = config.studio.google;
  if (!g) throw Object.assign(new Error(`nothing to test for "agy"`), { code: 400 });
  const c = await googleUsage.check(true);
  googleUsage.reuseNext();
  const u = geminiUsage(c.reading?.groups ?? null);
  if (u) return { ok: true, message: usageText(u) };
  if (c.error && watch.isAuthError(c.error)) return { ok: false, message: c.error };
  const r = await googleUsage.runAgy(["--sandbox", "--model", g.model, "--output-format", "json", "-p", "Reply with the single word ok. Do not use any tools."], 150_000);
  const j = googleUsage.lastJson(r.out);
  const ok = j?.status === "SUCCESS";
  const why = ok ? "" : googleUsage.agyWhy(j, r);
  watch.observe("agy", ok, why);
  googleUsage.recordRun({ what: "test", by: "owner", ok, images: 0, model: g.model, tokens: googleUsage.tokensOf(j?.usage) });
  return { ok, message: why };
}

// xAI (Grok): Studio → Video's Grok Imagine on the owner's SuperGrok sign-in that Hermes holds (studio.video.xai), NEVER the
// xAI API key. The status is the video helper's own (server/xai-video.py in Hermes' Python, a bare environment, no call
// to xAI), and real clips report to signin-watch.ts. Test asks xAI about a clip id that doesn't exist: xAI checks the
// sign-in first, so "not found" means it took it, and nothing is made (2026-10-19, against api.x.ai: no sign-in 401,
// a wrong one 400, the real one 404).
async function xaiOauth(): Promise<Signin | null> {
  if (!xaiVideoOn()) return null;
  const fix: Fix = { kind: "terminal", launch: "xai-login", command: xaiLoginCommand(), label: "Sign in" };
  let s: any = null, err: any = null;
  try { s = await video.xaiRun("status"); } catch (e) { err = e; }
  const runs = fromRuns("xai-oauth"); // after the check, which records a sign-out
  const since = typeof s?.lastRefresh === "string" && !Number.isNaN(Date.parse(s.lastRefresh)) ? s.lastRefresh : null;
  const common = { id: "xai-oauth", name: "xAI (Grok)", powers: "Studio → Video (Grok Imagine)", account: null, ...runs, since, sinceLabel: since ? "last renewed" : null, fix };
  if (err?.extra?.signedIn === false) return { ...common, state: "down", detail: "Signed out. Grok Imagine clips fail until it's signed in again.", test: false };
  if (err) return { ...common, state: "warn", detail: `Couldn't ask Hermes about the xAI sign-in: ${String(err?.message ?? err).slice(0, 160)}`, fix: { kind: "hint", text: "Check studio.video.xai in the config: Hermes' Python (python) and its code (hermes)." }, test: false };
  if (runs.lastError) return { ...common, state: "down", detail: "Hermes holds a sign-in, but xAI refused it on the last try. Sign in again.", test: true };
  return { ...common, state: "ok", detail: `Signed in through Hermes. ${NO_ALLOWANCE}`, test: true };
}
async function xaiTest(): Promise<{ ok: boolean; message: string }> {
  if (!xaiVideoOn()) throw Object.assign(new Error(`nothing to test for "xai-oauth"`), { code: 400 });
  try {
    await video.xaiRun("check", { requestId: randomUUID() });
    return { ok: true, message: "xAI took the sign-in." };
  } catch (e: any) {
    const m = String(e?.message ?? e);
    if (e?.extra?.signedIn === false) return { ok: false, message: m }; // recorded by the runner
    if (/^xAI said 404\b/.test(m)) { watch.observe("xai-oauth", true); return { ok: true, message: "xAI took the sign-in (asked about a clip that doesn't exist, so nothing was made)." }; }
    if (/^xAI said 40[01]\b.*(api key|credential|token|auth)/i.test(m)) { // xAI's words name the API key; ours don't
      const why = "xAI didn't accept the sign-in Hermes holds; sign in again.";
      watch.observe("xai-oauth", false, why);
      return { ok: false, message: why };
    }
    if (/^xAI said 403\b/.test(m)) return { ok: false, message: `xAI refused this account (403); its plan may not allow this use. ${m.replace(/^xAI said 403:?\s*/, "").slice(0, 160)}`.trim() };
    return { ok: false, message: m };
  }
}

let xaiCache: { at: number; value: Signin } | null = null;
async function xai(fresh = false): Promise<Signin> {
  const base = { id: "xai", name: "xAI voice key", powers: "Studio → Voice (text to speech)", since: null, sinceLabel: null, lastOkAt: null, lastError: null, test: true };
  const key = secret("XAI_API_KEY") ?? "";
  const hint: Fix = { kind: "hint", text: "Add XAI_API_KEY to this OS's env file (never the config), then restart it." };
  if (!key) return { ...base, account: null, state: "off", detail: "No xAI key on this machine, so Voice can't speak.", fix: hint, test: false };
  if (!fresh && xaiCache && Date.now() - xaiCache.at < 30 * 60_000) return xaiCache.value;
  let value: Signin;
  try {
    const r = await fetch("https://api.x.ai/v1/api-key", { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000) });
    const d: any = await r.json().catch(() => null);
    if (r.status === 401 || r.status === 403) value = { ...base, account: null, state: "down", detail: "xAI refused the key. Make a new one at console.x.ai and replace it.", fix: hint };
    else if (!r.ok) value = { ...base, account: null, state: "warn", detail: `xAI answered ${r.status}; couldn't check the key.`, fix: hint };
    else if (d?.api_key_blocked || d?.api_key_disabled || d?.team_blocked) value = { ...base, account: d?.name ? `key "${String(d.name).slice(0, 40)}"` : null, state: "down", detail: d?.team_blocked ? "xAI has blocked this team (billing?)." : "This key is blocked or turned off in xAI's console.", fix: hint };
    else value = { ...base, account: d?.name ? `key "${String(d.name).slice(0, 40)}"` : null, state: "ok", detail: "The key works.", fix: hint, lastOkAt: new Date().toISOString() };
  } catch (e: any) {
    value = { ...base, account: null, state: "warn", detail: `Couldn't reach xAI to check the key (${String(e?.message ?? e).slice(0, 80)}).`, fix: hint };
  }
  xaiCache = { at: Date.now(), value };
  return value;
}

function spotifyItem(req: IncomingMessage): Signin {
  const st = spotify.status(req);
  const base = { id: "spotify", name: "Spotify", powers: "The Spotify bar in the title bar", since: st?.connectedAt ?? null, sinceLabel: st?.connectedAt ? "connected" : null, lastOkAt: null, lastError: null, test: false };
  const fix: Fix = { kind: "hint", text: "Open SPOTIFY in the title bar and connect from there." };
  if (!st.configured) return { ...base, account: null, state: "off", detail: "Not set up on this OS.", fix };
  if (!st.connected) return { ...base, account: null, state: "warn", detail: "Set up, but not connected to an account.", fix };
  const who = st.user ? `${st.user.name}${st.user.product ? ` · ${cap(st.user.product)}` : ""}` : null;
  if (!st.redirectOk) return { ...base, account: who, state: "warn", detail: `Connected, but signing in again only works from ${st.redirectUri}.`, fix };
  return { ...base, account: who, state: "ok", detail: "Connected.", fix };
}

async function canvasItem(): Promise<Signin> {
  const s = (await school()).settings();
  const base = { id: "canvas", name: "Canvas (School)", powers: "School: classes, assignments, due dates and handing work in", lastOkAt: s.lastOkAt ?? null, test: false };
  const fix: Fix = { kind: "settings", page: "school", label: "Open School settings" };
  const err = s.lastError && (!s.lastOkAt || (s.lastSyncAt ?? "") >= s.lastOkAt) ? { at: s.lastSyncAt ?? new Date().toISOString(), message: String(s.lastError).slice(0, 300) } : null;
  if (s.mode === "token" && s.canvas) {
    const who = [s.canvas.user, s.canvas.host].filter(Boolean).join(" · ") || s.canvas.host;
    const common = { ...base, account: who, since: s.canvas.connectedAt ?? null, sinceLabel: s.canvas.connectedAt ? "linked" : null, lastError: err };
    if (err && watch.isAuthError(err.message)) return { ...common, state: "down", detail: "Canvas refused the access token. Make a new one in Canvas and paste it in School settings.", fix };
    if (err) return { ...common, state: "warn", detail: "The last sync failed (not a sign-in problem, as far as the error says).", fix };
    return { ...common, state: "ok", detail: "Linked with an access token.", fix };
  }
  if (s.mode === "feed") return { ...base, account: s.feed?.host ?? null, since: s.feed?.addedAt ?? null, sinceLabel: s.feed?.addedAt ? "added" : null, lastError: err, state: err ? "warn" : "ok", detail: "Calendar feed: due dates only, no sign-in needed.", fix };
  return { ...base, account: null, since: null, sinceLabel: null, lastError: null, state: "off", detail: "Not linked to Canvas.", fix };
}

async function hermesItem(): Promise<Signin> {
  const base = { id: "hermes", name: "Hermes agents", powers: "Crew chats, rooms, approvals and agent replies", account: null, since: null, sinceLabel: null, lastOkAt: null, lastError: null, test: false };
  const fix: Fix = { kind: "hint", text: "The Hermes API runs inside the gateway on this machine: check hermes-gateway, and each agent's HERMES_KEY_<ID> in the env file." };
  const p = await comms.profiles();
  const list = p.profiles.filter((x) => !config.fleet.hide.includes(x.id.toLowerCase()));
  if (!p.enabled || !list.length) return { ...base, state: "off", detail: "No Hermes agents on this OS.", fix: null };
  const up = list.filter((x) => x.ok), down = list.filter((x) => !x.ok);
  const names = (xs: typeof list) => xs.map((x) => x.name).join(", ");
  if (!down.length) return { ...base, account: names(up), state: "ok", detail: `${up.length === 1 ? `${up[0].name} answers` : `All ${up.length} answer`}.`, fix };
  if (!up.length) return { ...base, state: "down", detail: `The Hermes API isn't answering for ${names(down)}.`, fix };
  return { ...base, account: names(up), state: "warn", detail: `Not answering for ${names(down)}.`, fix };
}

// ── the list ─────────────────────────────────────────────
// Spotify is read live per request (its sign-in address comes from the request); everything else is checked at most
// every 2 minutes unless asked for fresh.
let cache: { at: number; items: Signin[] } | null = null;
const failed = (e: any): Signin => ({ id: "error", name: "Check failed", powers: "", state: "warn", detail: String(e?.message ?? e).slice(0, 200), account: null, since: null, sinceLabel: null, lastOkAt: null, lastError: null, fix: null, test: false });
export async function list(req: IncomingMessage | null, fresh = false): Promise<{ items: Signin[]; checkedAt: string }> {
  if (fresh || !cache || Date.now() - cache.at >= 2 * 60_000) {
    const startedAt = Date.now();
    const items = (await Promise.all([
      claude(fresh), codex(), agy(fresh), xaiOauth(),
      features.on("voice") ? xai(fresh) : null,
      features.on("school") ? canvasItem() : null,
      features.on("crew") && config.hermes.api ? hermesItem() : null,
    ].map((p) => Promise.resolve(p).catch(failed)))).filter((x): x is Signin => !!x);
    cache = { at: Date.now(), items };
    for (const x of items) alertIf(x);
    // the helper pickers leave out a CLI that isn't installed or is signed out (server/ai.ts thinkers())
    for (const x of items) if (x.id === "claude" || x.id === "codex") watch.setChecked(x.id, x.state, startedAt);
  }
  const items = [...cache.items];
  if (req && features.on("spotify")) items.splice(Math.min(3, items.length), 0, spotifyItem(req));
  return { items, checkedAt: new Date(cache.at).toISOString() };
}

/** What the last check found, without checking again (the overnight review reads this: a check starts the CLIs and
 *  can raise alerts, which is the Sign-ins loop's job). null until the first check since the OS started. */
export const last = (): { items: Signin[]; checkedAt: string } | null => (cache ? { items: [...cache.items], checkedAt: new Date(cache.at).toISOString() } : null);

/** One real request to prove it works: Claude (Haiku, the cheapest), Codex (low effort), Google (agy), xAI (Grok) or the xAI voice key. */
export async function test(id: string, req: IncomingMessage | null) {
  const started = Date.now();
  let ok = false, message = "";
  try {
    if (id === "claude") { await ask("claude", "You are a connection check.", "Reply with exactly: OK", { timeoutMs: 90_000, model: "haiku" }); ok = true; }
    else if (id === "codex") { await codexAnswer("Reply with exactly: OK", { effort: "low", timeoutMs: 120_000 }); ok = true; }
    else if (id === "agy") ({ ok, message } = await agyTest());
    else if (id === "xai-oauth") ({ ok, message } = await xaiTest());
    else if (id === "xai") { const x = await xai(true); ok = x.state === "ok"; message = ok ? "" : x.detail; }
    else throw Object.assign(new Error(`nothing to test for "${id}"`), { code: 400 });
  } catch (e: any) {
    if (e?.code === 400) throw e;
    message = String(e?.message ?? e).replace(/\s+/g, " ").slice(0, 300);
  }
  const { items } = await list(req, true);
  const worked = `Worked in ${((Date.now() - started) / 1000).toFixed(1)} s.`;
  return { ok, message: ok ? [worked, message].filter(Boolean).join(" ") : message || "It didn't work.", item: items.find((x) => x.id === id) ?? null };
}

// ── telling the owner ────────────────────────────────────
const label: Record<string, string> = { claude: "Claude Code", codex: "Codex", agy: "Google (Antigravity)", "xai-oauth": "xAI (Grok)" };
function alertIf(x: Signin) {
  if (x.state !== "down") return;
  notify({
    category: "system", urgency: "high", key: `signin:${x.id}`, windowMs: 12 * 3_600_000,
    title: `${x.name} is signed out`, body: `${x.detail} ${x.powers ? `Used by: ${x.powers}.` : ""}`.trim(), url: "/?view=settings&section=signins",
  });
}
// a real run just failed signing in: say so now, not at the next check
watch.onChange((cli, before, after) => {
  if (after.lastError && after.lastError !== before.lastError && watch.failing(cli)) {
    cache = null;
    if (!watch.everIn(cli)) return; // never signed in here: what was pressed says so itself
    notify({
      category: "system", urgency: "high", key: `signin:${cli}`, windowMs: 12 * 3_600_000,
      // plain words only: the CLI's own error text stays on the Sign-ins page, never in a notice (no raw errors on screen)
      title: `${label[cli]} is signed out`, body: `A ${label[cli]} run just failed signing in. Sign in again in Settings → Sign-ins.`, url: "/?view=settings&section=signins",
    });
  } else if (!after.lastError && before.lastError) cache = null;
});

every("signins", "Sign-ins check", 15 * 60_000, async () => {
  const { items } = await list(null, true);
  const bad = items.filter((x) => x.state === "down").map((x) => x.name);
  return bad.length ? { note: `signed out: ${bad.join(", ")}`, warn: true } : `${items.filter((x) => x.state === "ok").length} signed in`;
}, { first: 90_000, what: "Claude Code, Codex, Google (Antigravity), xAI (Grok), the xAI voice key, Spotify, Canvas and the Hermes agents" });
