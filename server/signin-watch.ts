// What real runs say about a CLI's sign-in. Codex's own `login status` kept saying "Logged in using ChatGPT" while its
// token could no longer be refreshed (2026-10-04: every Studio image failed with a 401), so the OS also learns from the
// jobs that actually ran: a run that fails with a sign-in error marks that CLI signed out until a run (or a Test) works
// again. A failure that isn't about signing in says nothing about the sign-in and is ignored. Kept in
// data/signins.json; server/signins.ts listens and raises the notification. Imports only config, so the CLI wrappers
// (codex.ts, ai.ts, studio.ts, motion.ts) can call observe() without an import cycle. agy (Studio's Google engine) has no
// sign-in status command at all, so for it the runs are the whole story: Studio's takes and the Sign-ins Test. Nor
// can the xAI (Grok) sign-in Hermes holds be checked without asking xAI: Studio → Video's clips report here (video.ts).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DATA } from "./config.ts";

export type Cli = "codex" | "claude" | "agy" | "xai-oauth";
export type Seen = { lastOkAt: string | null; lastError: { at: string; message: string } | null; inAt?: string };

const FILE = join(DATA, "signins.json");
// agy says "Authentication expired. Please log back in." or "authentication required"
const AUTH = /sign in again|log ?in again|log back in|not logged in|logged out|failed to authenticate|oauth|unauthori[sz]ed|\b401\b|could not be refreshed|invalid_grant|token (?:has )?expired|session (?:has )?expired|please (?:run )?\/?login|authentication (?:failed|error|required|expired)/i;
export const isAuthError = (text: string) => AUTH.test(text);

function load(): Partial<Record<Cli, Seen>> {
  try { return existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {}; } catch { return {}; }
}
let seen = load();
function save() {
  try {
    mkdirSync(dirname(FILE), { recursive: true });
    writeFileSync(`${FILE}.tmp`, JSON.stringify(seen, null, 1));
    renameSync(`${FILE}.tmp`, FILE);
  } catch (e: any) { console.error("signins:", e?.message ?? e); }
}

const listeners = new Set<(cli: Cli, before: Seen, after: Seen) => void>();
export const onChange = (f: (cli: Cli, before: Seen, after: Seen) => void) => { listeners.add(f); };
export const get = (cli: Cli): Seen => seen[cli] ?? { lastOkAt: null, lastError: null };
/** Whether this OS has ever seen that account signed in. A tool that is only installed, on a new OS, is "not signed in
 *  yet": something the owner may want one day, never an alarm. */
export const everIn = (cli: Cli) => { const s = get(cli); return !!(s.inAt || s.lastOkAt); };
/** A status check found it signed in (the first time is what's kept). */
export function sawIn(cli: Cli) {
  if (everIn(cli)) return;
  seen = { ...seen, [cli]: { ...get(cli), inAt: new Date().toISOString() } };
  save();
}
/** Signed out as far as the last runs know: a sign-in error newer than the last run that worked. */
export const failing = (cli: Cli) => { const s = get(cli); return !!s.lastError && (!s.lastOkAt || s.lastError.at > s.lastOkAt); };

// What the last full check (server/signins.ts) found: "off" (not installed, or never signed in), "down" (signed out), "ok" or "warn".
// Kept in memory only: until the first check after a start, an installed CLI counts as signed in. A run that works
// outranks an older "down": it's signed in again, and a check that started before that run can't take it out.
const checked: Partial<Record<Cli, string>> = {};
const okAt: Partial<Record<Cli, number>> = {}; // the last run that worked, in this process
const checkedAt: Partial<Record<Cli, number>> = {}; // when the check behind `checked` started: an older one never wins
export const setChecked = (cli: Cli, state: string, startedAt: number) => {
  if (startedAt < (checkedAt[cli] ?? -1)) return;
  if ((state === "down" || state === "off") && (okAt[cli] ?? -1) >= startedAt) return;
  checked[cli] = state; checkedAt[cli] = startedAt;
};
/** Offered in the helper pickers: not missing, and not signed out as far as the last check and the last runs know. */
export const usable = (cli: Cli) => checked[cli] !== "off" && checked[cli] !== "down" && !failing(cli);

/** A run finished: ok, or failed with this text. Never throws — the job that called it carries on either way. */
export function observe(cli: Cli, ok: boolean, text = "") {
  try {
    if (ok) { okAt[cli] = Date.now(); if (checked[cli] === "down" || checked[cli] === "off") checked[cli] = "ok"; }
    const before = get(cli);
    let after: Seen;
    if (ok) {
      // one write a minute at most for the common case (runs that keep working)
      if (!before.lastError && before.lastOkAt && Date.now() - Date.parse(before.lastOkAt) < 60_000) return;
      after = { lastOkAt: new Date().toISOString(), lastError: null };
    } else if (isAuthError(text)) {
      after = { ...before, lastError: { at: new Date().toISOString(), message: text.replace(/\s+/g, " ").trim().slice(0, 300) } };
    } else return;
    seen = { ...seen, [cli]: after };
    save();
    for (const f of listeners) { try { f(cli, before, after); } catch (e: any) { console.error("signins:", e?.message ?? e); } }
  } catch (e: any) { console.error("signins:", e?.message ?? e); }
}
