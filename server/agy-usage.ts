// Google (Antigravity) usage, where Studio's Google engine is set up (studio.google): for Settings → Sign-ins and
// Crew → AI usage.
//   • The plan's limits: `agy --sandbox --output-format json -p /usage` answers them in a few seconds with no model call
//     (per group of models, the share of the weekly and 5-hour limits left and when each resets). Read at most every 10
//     minutes unless asked for fresh, one at a time; Sign-ins' 15-minute check keeps it current. Each reading that
//     changed goes into data/google-plan.jsonl (the latest kept for a restart, about three weeks for the week's line).
//   • What the OS ran on it: each Google take (the owner's in Studio, or the crew's through images.make) and each
//     Sign-ins ping, with who asked and the tokens agy reported, in data/google-runs.jsonl (60 days). Google publishes
//     no price for an AI Pro picture, so none of it is priced.
//   • A reading is the live sign-in check too (signin-watch.ts): limits read = signed in, a sign-in error = signed out,
//     and anything else (no limits in the answer, another error) says nothing either way.
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config, DATA } from "./config.ts";
import { agyEnv, planUsage, type PlanGroup } from "./agy.ts";
import * as watch from "./signin-watch.ts";
import { childEnv } from "./child-env.ts";

export const AGY_WORK = join(DATA, "studio-google"); // agy's own folder, the one Studio runs it in: never the Library
const PLAN_FILE = join(DATA, "google-plan.jsonl");
const RUNS_FILE = join(DATA, "google-runs.jsonl");
const DAY = 86_400_000;

/** agy with the OS's environment (its updater off), in agy's own folder. Never throws. */
export function runAgy(args: string[], timeoutMs: number): Promise<{ code: number | null; out: string; err: string }> {
  const g = config.studio.google;
  return new Promise((done) => {
    if (!g) return done({ code: null, out: "", err: "the Antigravity CLI isn't set up on this OS (studio.google)" });
    let out = "", err = "", child;
    try {
      mkdirSync(AGY_WORK, { recursive: true });
      child = spawn(g.bin, args, { cwd: AGY_WORK, env: agyEnv(childEnv({ groups: ["network", "desktop"] })), stdio: ["ignore", "pipe", "pipe"] });
    } catch (e: any) { return done({ code: null, out: "", err: e.message }); }
    const kill = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
    child.stdout.on("data", (d) => { if (out.length < 1_000_000) out += d; });
    child.stderr.on("data", (d) => { err = (err + d).slice(-4000); });
    child.on("error", (e) => { clearTimeout(kill); done({ code: null, out, err: err || e.message }); });
    child.on("close", (code) => { clearTimeout(kill); done({ code, out, err }); });
  });
}
export const lastJson = (out: string) => { for (const line of out.trim().split("\n").reverse()) { try { return JSON.parse(line); } catch {} } return null; };
/** Why a run failed, in agy's words: its error, its AGY_ERROR line, the last thing it said. */
export const agyWhy = (j: any, r: { code: number | null; err: string }) => String((typeof j?.error === "string" ? j.error : j?.error?.message)
  || r.err.match(/AGY_ERROR[:\s]+(.+)/)?.[1] || r.err.trim().split("\n").filter(Boolean).at(-1)?.slice(0, 200)
  || (j?.status ? `Google's run ended ${String(j.status).toLowerCase()}` : r.code === null ? "agy took too long" : `agy exited ${r.code}`)).trim();

// ── the plan's limits ────────────────────────────────────
export type Reading = { at: string; groups: PlanGroup[] };
export type Check = { reading: Reading | null; error: string | null };
const readLines = (file: string) => { try { return readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
let lastReading: Reading | null = readLines(PLAN_FILE).at(-1) ?? null;
let lastError: { at: string; message: string } | null = null;
const shape = (gs: PlanGroup[]) => JSON.stringify(gs.map((g) => [g.name, g.buckets.map((b) => [b.window, Math.round(b.left * 1000), b.resetAt])]));
function keep(r: Reading) {
  const same = lastReading && shape(lastReading.groups) === shape(r.groups);
  lastReading = r;
  if (same) return;
  try {
    mkdirSync(DATA, { recursive: true });
    appendFileSync(PLAN_FILE, JSON.stringify(r) + "\n");
    const all = readLines(PLAN_FILE);
    if (all.length > 3000) writeFileSync(PLAN_FILE, all.slice(-2000).map((x) => JSON.stringify(x)).join("\n") + "\n");
  } catch (e: any) { console.error("google usage:", e?.message ?? e); }
}

let current: { p: Promise<Check>; doneAt: number | null; reuse: boolean } | null = null;
/** Read the plan's limits (at most every 10 minutes unless fresh; one at a time). */
export function check(fresh = false): Promise<Check> {
  const was = current;
  if (was && (was.doneAt === null || was.reuse || (!fresh && Date.now() - was.doneAt < 10 * 60_000))) { was.reuse = false; return was.p; }
  const entry: NonNullable<typeof current> = { p: Promise.resolve({ reading: null, error: null }), doneAt: null, reuse: false };
  entry.p = runAgy(["--sandbox", "--output-format", "json", "-p", "/usage"], 30_000).then((r) => {
    const j = lastJson(r.out);
    const groups = j?.status === "SUCCESS" ? planUsage(j) : null;
    const reading = groups ? { at: new Date().toISOString(), groups } : null;
    const error = j?.status === "SUCCESS" ? null : agyWhy(j, r);
    if (reading) { keep(reading); lastError = null; watch.observe("agy", true); }
    else if (error) { lastError = { at: new Date().toISOString(), message: error.slice(0, 300) }; watch.observe("agy", false, error); } // only a sign-in error counts
    entry.doneAt = Date.now();
    return { reading, error };
  });
  current = entry;
  return entry.p;
}
/** The next check (the list a Test refreshes) shows the answer just read, not a second run. */
export const reuseNext = () => { if (current) current.reuse = true; };

// ── what the OS ran on it ────────────────────────────────
export type Tokens = { input: number; output: number; thinking: number; cacheRead: number };
// by: "owner" (Studio, Sign-ins' ping) or the agent that asked (images.make)
export type RunRecord = { at: string; what: "studio" | "test"; by: string; ok: boolean; images: number; model: string; tokens: Tokens | null };
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
/** agy's usage block ({input_tokens, output_tokens, thinking_tokens, cache_read_tokens}), or null without one. */
export const tokensOf = (u: any): Tokens | null => (u && typeof u === "object" ? { input: num(u.input_tokens), output: num(u.output_tokens), thinking: num(u.thinking_tokens), cacheRead: num(u.cache_read_tokens) } : null);
/** A Studio take or a ping finished. Never throws. */
export function recordRun(r: Omit<RunRecord, "at">) {
  try {
    mkdirSync(DATA, { recursive: true });
    appendFileSync(RUNS_FILE, JSON.stringify({ at: new Date().toISOString(), ...r }) + "\n");
    const all = readLines(RUNS_FILE);
    if (all.length > 5000) writeFileSync(RUNS_FILE, all.filter((x) => Date.parse(x.at) >= Date.now() - 60 * DAY).map((x) => JSON.stringify(x)).join("\n") + "\n");
  } catch (e: any) { console.error("google usage:", e?.message ?? e); }
}

function totals(days: number) {
  const since = Date.now() - days * DAY;
  const runs: RunRecord[] = readLines(RUNS_FILE).filter((x) => Date.parse(x.at) >= since);
  const takes = runs.filter((x) => x.what === "studio");
  const sum = (k: keyof Tokens) => runs.reduce((a, x) => a + (x.tokens?.[k] ?? 0), 0);
  const by: Record<string, number> = {};
  for (const x of takes) if (x.images) by[x.by || "owner"] = (by[x.by || "owner"] ?? 0) + x.images;
  return {
    images: takes.reduce((a, x) => a + (x.images || 0), 0), takes: takes.length, failed: takes.filter((x) => !x.ok).length, tests: runs.length - takes.length, by,
    tokens: { input: sum("input"), output: sum("output"), thinking: sum("thinking"), cacheRead: sum("cacheRead") },
  };
}

/** The limits as last read and kept, and what the OS ran, for a caller that must not start a check (the phone's
 *  pages): no CLI is run. */
export const saved = () => (config.studio.google ? { reading: lastReading, last7: totals(7), last30: totals(30) } : null);
/** Only the limits as last read (an area's row in the phone's OS tab). */
export const savedReading = (): Reading | null => (config.studio.google ? lastReading : null);

/** Crew → AI usage: the latest limits, the Gemini weekly line over the current week, and what the OS ran (7 and 30 days). */
export function overview(fresh = false) {
  if (!config.studio.google) return null;
  if (fresh || !current || (current.doneAt !== null && Date.now() - current.doneAt >= 10 * 60_000)) void check(fresh); // the page shows what's known now
  const weekly = (gs: PlanGroup[]) => gs.find((g) => /^gemini models$/i.test(g.name))?.buckets.find((b) => b.window === "weekly");
  const w = lastReading ? weekly(lastReading.groups) : undefined;
  const resetAt = w?.resetAt ? Date.parse(w.resetAt) : null;
  const history = resetAt === null ? [] : readLines(PLAN_FILE).filter((x: Reading) => Date.parse(x.at) >= resetAt - 7 * DAY)
    .map((x: Reading) => ({ at: x.at, w: weekly(x.groups) })).filter((x) => x.w)
    .map((x) => ({ at: x.at, usedPercent: Math.round((1 - x.w!.left) * 100) }));
  return {
    reading: lastReading, error: lastError,
    weekly: w && resetAt !== null ? { usedPercent: Math.round((1 - w.left) * 100), resetAt: Math.round(resetAt / 1000), windowSeconds: 7 * 86_400 } : null,
    history, last7: totals(7), last30: totals(30),
  };
}
