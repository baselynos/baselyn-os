// The year recap (docs/RECAP.md; Crew → Year Recap, and the phone's own screen): what a year with the crew came to.
//   • The counting is done on a thread of its own (server/recap-worker.ts) into data/recap/counts.db: once a night, and
//     when the page is opened and it's more than an hour old. The OS only reads the few thousand numbers it left.
//   • Whose thinking it was, and what it would have cost, come from the usage ledger (server/usage-ledger.ts), where the
//     OS keeps one; without it the agents' own steps say who did what, and there's no money in the recap.
//   • Nothing leaves the OS, and nothing is written anywhere but data/recap/.
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { childEnv } from "./child-env.ts";
import { stateDb } from "./comms.ts";
import { config, DATA } from "./config.ts";
import * as features from "./features.ts";
import type { Job, Said } from "./recap-worker.ts";
import { every } from "./timers.ts";
import * as ledger from "./usage-ledger.ts";
import { ENOUGH } from "../src/lib/recap/enough.ts";
import { habitsOf, LAUGHS } from "../src/lib/recap/habits.ts";
import type { Recap, RecapAnswer, RecapKind } from "../src/lib/recap/types.ts";
import { addDays, titleOf } from "../src/lib/recap/words.ts";

const DIR = join(DATA, "recap"), COUNTS = join(DIR, "counts.db");
const STALE_MS = 60 * 60_000;
export type Tally = { agent: string; kind: string; key: string; n: number };
type Ledger = { /** each agent's tokens that year, by its name */ tokens: Record<string, number>; used: number; paid: number } | null;

/** One year's numbers → its recap, or null when there's too little to look back on. The numbers are the owner's alone and
 *  their agents' (`settled`, server/recap-people.ts). */
export function recapOf(year: number, rows: Tally[], ctx: { agents: { id: string; name: string }[]; ledger: Ledger }): Recap | null {
  const of = (kind: string) => rows.filter((r) => r.kind === kind);
  const sum = (list: { n: number }[]) => list.reduce((a, r) => a + r.n, 0);

  const byDay = new Map<string, number>();
  for (const r of of("ask:day")) byDay.set(r.key, (byDay.get(r.key) ?? 0) + r.n);
  const messages = sum([...byDay.values()].map((n) => ({ n }))), on = [...byDay.keys()].sort();
  if (messages < ENOUGH) return null;
  const from = on[0], to = on.at(-1)!, days: number[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(byDay.get(d) ?? 0);
  const hours = Array.from({ length: 24 }, () => 0);
  for (const r of of("ask:hour")) hours[Number(r.key)] += r.n;

  let run = 0, quiet = 0, streak = { days: 0, end: 0 }, gap = { days: 0, back: 0 };
  days.forEach((n, i) => {
    if (n) { if (quiet > gap.days) gap = { days: quiet, back: n }; quiet = 0; if (++run > streak.days) streak = { days: run, end: i }; } else { run = 0; quiet++; }
  });
  const best = days.indexOf(Math.max(...days)), bestDay = addDays(from, best);
  const kinds = new Map<RecapKind, number>();
  for (const r of of("step:kind")) kinds.set(r.key as RecapKind, (kinds.get(r.key as RecapKind) ?? 0) + r.n);
  const lengths = of("ask:length").map((r) => [Number(r.key), r.n] as const).sort((a, b) => a[0] - b[0]), told = lengths.reduce((a, [, n]) => a + n, 0);
  const at = (part: number) => { let left = part * told; for (const [n, many] of lengths) { left -= many; if (left <= 0) return n; } return lengths.at(-1)?.[0] ?? 0; };
  const times = (kind: string) => { const n: Record<string, number> = {}; for (const r of of(kind)) n[r.key] = (n[r.key] ?? 0) + r.n; return n; };
  const say = times("say"), laugh = times("laugh"), said = (word: string) => say[word] ?? 0;

  const steps = of("step:day"), all = sum(steps);
  const worked = ctx.agents.map((a) => ({ id: a.id, name: a.name, messages: sum(of("ask:day").filter((r) => r.agent === a.id)), steps: sum(steps.filter((r) => r.agent === a.id)), tokens: ctx.ledger?.tokens[a.name] ?? 0 }))
    .filter((a) => a.messages || a.steps || a.tokens);
  const thought = sum(worked.map((a) => ({ n: a.tokens }))), size = (a: (typeof worked)[number]) => (thought ? a.tokens / thought : all ? a.steps / all : a.messages / messages);
  const most = (kind: string) => Math.max(0, ...of(kind).map((r) => r.n));
  const recap: Omit<Recap, "title"> = {
    v: 1, year, from, to, messages, hours, days, late: of("ask:late").length ? Math.max(...of("ask:late").map((r) => r.n)) : null,
    streak: { days: streak.days, from: addDays(from, streak.end - streak.days + 1), to: addDays(from, streak.end) }, gap,
    best: { day: bestDay, messages: days[best], steps: sum(steps.filter((r) => r.key === bestDay)) },
    steps: all, asked: sum(of("step:asked")), jobs: sum(of("job:day")), kinds: [...kinds].map(([kind, n]) => ({ kind, n })).sort((a, b) => b.n - a.n),
    work: { minutes: most("work:minutes"), steps: most("work:steps") },
    lengths: { one: sum(of("ask:length").filter((r) => r.key === "01")), median: at(0.5), longest: most("ask:longest"), mix: [0.05, 0.16, 0.28, 0.4, 0.5, 0.62, 0.74, 0.86, 0.95].map(at) },
    said: { please: said("please"), thanks: said("thanks"), laugh: said("laugh"), sorry: said("sorry"), praise: said("praise") },
    laughs: LAUGHS.map((how) => ({ how, n: laugh[how] ?? 0 })).filter((l) => l.n).sort((a, b) => b.n - a.n), habits: habitsOf(times("habit"), messages),
    replyWords: sum(of("reply:words")),
    agents: worked.map((a) => ({ id: a.id, name: a.name, share: size(a), messages: a.messages, steps: a.steps })).sort((a, b) => b.share - a.share),
    money: ctx.ledger && ctx.ledger.used > 0 ? { used: ctx.ledger.used, paid: ctx.ledger.paid } : null,
  };
  return { ...recap, title: titleOf(recap) };
}

// ── counting ─────────────────────────────────────────────
let far = 0, countedAt = 0, note = "", waiting: Promise<string> | null = null;
/** Counts what's new, on its own thread. One at a time: whoever asks meanwhile gets the one that's going. */
function count(): Promise<string> {
  return waiting ??= new Promise<string>((yes, no) => {
    mkdirSync(DIR, { recursive: true, mode: 0o700 });
    far = 0;
    const job: Job = { counts: COUNTS, timezone: config.jot?.timezone || "America/Los_Angeles", owner: config.instance.owner, agents: config.hermes.profiles.map((p) => ({ id: p.id, file: stateDb(p.id) })) };
    const w = new Worker(new URL("./recap-worker.ts", import.meta.url), { workerData: job, env: childEnv({ bare: true }) });
    w.unref();
    let ended = "";
    w.on("message", (m: Said) => {
      if (!("done" in m)) { far = m.of ? m.at / m.of : 1; return; }
      const missed = m.missed.map((id) => config.hermes.profiles.find((p) => p.id === id)?.name ?? "an agent");
      ended = m.read ? `${m.read.toLocaleString("en-US")} new rows counted` : "nothing new";
      note = missed.length ? `${missed.join(" and ")} couldn't be read this time. The numbers catch up tonight.` : "";
      countedAt = Date.now(); kept.clear();
    });
    w.on("error", no);
    w.on("exit", () => (ended ? yes(ended) : no(new Error("the count stopped before it was done"))));
  }).finally(() => { waiting = null; });
}
every("year-recap", "Year Recap count", 24 * 3_600_000, count, { first: 20 * 60_000, what: "Counts the year’s messages and steps for Crew → Year Recap: numbers only, never what was said", on: () => features.on("recap") });

// ── the answer ───────────────────────────────────────────
const kept = new Map<number, { at: number; recap: Recap | null }>();
function read<T>(fn: (db: DatabaseSync) => T, none: T): T {
  if (!existsSync(COUNTS)) return none;
  const db = new DatabaseSync(COUNTS, { readOnly: true });
  try { db.exec("pragma busy_timeout = 200"); return fn(db); } catch { return none; } finally { db.close(); }
}
const years = () => read((db) => (db.prepare("select year from settled where kind = 'ask:day' group by year having sum(n) >= ? order by year desc").all(ENOUGH) as { year: number }[]).map((r) => r.year), [] as number[]);
/** Everything has been counted at least once on this OS. */
export const counted = () => read((db) => !!db.prepare("select 1 from mark where agent = '*'").get(), false);
/** The year to open on: the newest there is, but all of January still looks back on the one that just ended. */
export const yearFor = (have: number[], now: Date) => (now.getMonth() === 0 && have.includes(now.getFullYear() - 1) ? now.getFullYear() - 1 : have[0] ?? now.getFullYear());
async function money(year: number): Promise<Ledger> {
  if (!features.on("usage")) return null;
  await ledger.ready();
  const days = ledger.history().filter((d) => d.day.startsWith(`${year}-`)), tokens: Record<string, number> = {};
  if (!days.length) return null;
  for (const d of days) if (d.source === "Hermes") tokens[d.name] = (tokens[d.name] ?? 0) + d.tokens;
  const paid = (ledger.summary()?.plans?.months ?? []).filter((m) => m.month.startsWith(`${year}-`)).reduce((a, m) => a + m.total, 0);
  return { tokens, used: days.reduce((a, d) => a + (d.cost ?? 0), 0), paid };
}
/** A year's recap as it stands. `fresh` starts a count when the last is over an hour old (a page somebody opened); the
 *  answer never waits for it: it's what's counted so far, with how far along the counting is. */
export async function answer(year: number | null, fresh = true): Promise<RecapAnswer> {
  if (fresh && !waiting && Date.now() - countedAt > STALE_MS) void count().catch((e) => { countedAt = Date.now() - STALE_MS + 60_000; console.error("Year Recap:", e?.message ?? e); });
  // (the first count of all fills in agent by agent: half a year would be a wrong one, so nothing is shown until it's done)
  if (waiting && !counted()) return { recap: null, counting: far, years: [] };
  const now = new Date(), have = years(), wanted = year ?? yearFor(have, now), was = kept.get(wanted);
  let recap = was && Date.now() - was.at < 60_000 ? was.recap : undefined;
  if (recap === undefined) {
    const rows = read((db) => db.prepare("select agent, kind, key, n from settled where year = ?").all(wanted) as Tally[], []);
    recap = recapOf(wanted, rows, { agents: config.hermes.profiles, ledger: await money(wanted) });
    kept.set(wanted, { at: Date.now(), recap });
  }
  return { recap, counting: waiting ? far : null, years: have, ...(note ? { note } : {}) };
}
