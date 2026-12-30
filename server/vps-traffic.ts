// Edge VPS traffic (Web → Public · HTTPS). Every public site reaches home through the VPS (Caddy → Tailscale → the LAN), and
// Hetzner bills only what the VPS sends out, against what the plan includes; what comes in is free. vnStat on the VPS
// counts it by day and by month (installed 2026-11-09). This reads that over SSH with this host's own key, plus the
// interface's counters since the VPS last started, which give a monthly pace before vnStat has a month of its own.
// One fixed, read-only command with nothing from the request in it; the answer is kept ten minutes.
import { execFile } from "node:child_process";
import { config } from "./config.ts";
import { childEnv } from "./child-env.ts";

export type Usage = { rx: number; tx: number };
export type Day = Usage & { date: string };
export type Month = Usage & { month: string };
export type Reading = {
  boot: (Usage & { at: string }) | null; // the public interface's counters since the VPS last started
  counting: string | null; // when vnStat started counting (ISO); null when vnStat isn't on the VPS
  month: Month | null; // this calendar month (the VPS's clock, UTC), as far as vnStat has counted it
  today: Day | null;
  days: Day[]; // up to the last 31 days vnStat has, oldest first
  months: Month[]; // every month vnStat has, oldest first
};
export type Traffic = { on: false } | ({ on: true; name: string; includedGB: number; checkedAt: string; error?: string } & Reading);

const EMPTY: Reading = { boot: null, counting: null, month: null, today: null, days: [], months: [] };

/** The command run on the VPS. iface is checked by the config (a plain interface name). */
export const command = (iface: string) => [
  "echo boot $(awk '/^btime/{print $2}' /proc/stat)",
  `echo dev $(cat /sys/class/net/${iface}/statistics/rx_bytes /sys/class/net/${iface}/statistics/tx_bytes)`,
  `if command -v vnstat >/dev/null; then vnstat -i ${iface} --json d 62; echo; vnstat -i ${iface} --json m 24; echo; else echo novnstat; fi`,
].join("; ");

const pad = (n: number) => String(n).padStart(2, "0");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
const dayOf = (d: any) => (d && Number.isInteger(d.year) && Number.isInteger(d.month) && Number.isInteger(d.day) ? `${d.year}-${pad(d.month)}-${pad(d.day)}` : null);
const monthOf = (d: any) => (d && Number.isInteger(d.year) && Number.isInteger(d.month) ? `${d.year}-${pad(d.month)}` : null);

/** Reads what the command printed. Anything it doesn't recognise is skipped, never trusted. */
export function parse(out: string, now = new Date()): Reading {
  const r: Reading = { ...EMPTY, days: [], months: [] };
  let vnstat = false;
  for (const line of out.split("\n").map((l) => l.trim()).filter(Boolean)) {
    const w = line.split(/\s+/);
    if (w[0] === "boot" && /^\d{9,11}$/.test(w[1] ?? "")) {
      r.boot = { at: new Date(Number(w[1]) * 1000).toISOString(), rx: r.boot?.rx ?? 0, tx: r.boot?.tx ?? 0 };
    } else if (w[0] === "dev" && /^\d+$/.test(w[1] ?? "") && /^\d+$/.test(w[2] ?? "")) {
      r.boot = { at: r.boot?.at ?? "", rx: Number(w[1]), tx: Number(w[2]) };
    } else if (line.startsWith("{")) {
      let j: any;
      try { j = JSON.parse(line); } catch { continue; }
      const i = j?.interfaces?.[0];
      if (!i?.traffic) continue;
      vnstat = true;
      const created = Number(i.created?.timestamp);
      if (Number.isFinite(created) && created > 0) r.counting = new Date(created * 1000).toISOString();
      if (Array.isArray(i.traffic.day)) {
        r.days = i.traffic.day.map((d: any) => ({ date: dayOf(d.date), rx: num(d.rx), tx: num(d.tx) })).filter((d: any) => d.date);
      }
      if (Array.isArray(i.traffic.month)) {
        r.months = i.traffic.month.map((m: any) => ({ month: monthOf(m.date), rx: num(m.rx), tx: num(m.tx) })).filter((m: any) => m.month);
      }
    }
  }
  if (r.boot && !r.boot.at) r.boot = null; // counters without a start time can't give a pace
  r.days.sort((a, b) => a.date.localeCompare(b.date));
  r.days = r.days.slice(-31);
  r.months.sort((a, b) => a.month.localeCompare(b.month));
  if (vnstat) {
    const today = now.toISOString().slice(0, 10), month = today.slice(0, 7);
    r.today = r.days.find((d) => d.date === today) ?? { date: today, rx: 0, tx: 0 };
    r.month = r.months.find((m) => m.month === month) ?? { month, rx: 0, tx: 0 };
  }
  return r;
}

function run(ssh: string, iface: string): Promise<string> {
  return new Promise((done, fail) => {
    execFile("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "-o", "ServerAliveInterval=5", "-o", "ServerAliveCountMax=2", "--", ssh, command(iface)],
      { timeout: 25_000, maxBuffer: 2 << 20, env: childEnv({ groups: ["ssh"] }) }, (e, out, err) => {
        if (e && !out) return fail(new Error((err || e.message).trim().split("\n").pop() || "no answer"));
        done(out);
      });
  });
}

const TTL = 10 * 60_000, TTL_FAILED = 60_000;
let cache: { at: number; value: Traffic } | null = null;
let inflight: Promise<Traffic> | null = null;

export async function read(fresh = false): Promise<Traffic> {
  const v = config.vps;
  if (!v) return { on: false };
  const age = cache ? Date.now() - cache.at : Infinity;
  if (cache && !fresh && age < ("error" in cache.value && cache.value.error ? TTL_FAILED : TTL)) return cache.value;
  inflight ??= (async (): Promise<Traffic> => {
    const base = { on: true as const, name: v.name, includedGB: v.includedGB, checkedAt: new Date().toISOString() };
    try {
      const r = parse(await run(v.ssh, v.iface));
      if (!r.boot && !r.month) return { ...base, ...r, error: "The VPS answered, but without any traffic numbers." };
      return { ...base, ...r, ...(r.month ? {} : { error: "vnStat isn't on the VPS, so there's no day-by-day count; the pace below is from its counters since it started." }) };
    } catch (e: any) {
      // the last good numbers stay on screen, with what went wrong this time
      const last = cache?.value.on ? cache.value : null;
      return { ...base, ...(last ? { ...last, checkedAt: last.checkedAt } : EMPTY), error: `Couldn't reach the VPS: ${String(e.message ?? e).slice(0, 160)}` };
    }
  })().then((t) => { cache = { at: Date.now(), value: t }; return t; }).finally(() => { inflight = null; });
  return inflight;
}
