// Crew → Usage: AI spend. The same numbers as Mira's 8 AM "Daily AI spend report" (server/ai-spend.ts runs Hermes's own
// collectors and prices tokens at OpenRouter's rates), laid out as a dashboard: the rolling 7 days up top, 30 days of
// daily cost by model, the Codex weekly quota against an even pace, then the breakdown by model and by agent, the
// remote bots as that report found them, and the owner's plans. Everything is API-equivalent value, not a bill. Where
// Studio's Google engine is set up, Google (Antigravity) too: the AI plan's limits (agy's own usage report) with the
// week's Gemini line, and the pictures and tokens the OS ran on it, not priced (server/agy-usage.ts). All time is the
// forever ledger on the NAS (server/usage-ledger.ts): every day since counting began, by month, model and machine.
// Charts follow the dataviz rules: thin marks, 2px surface gaps, one axis, legend for 2+ series, a hover readout per
// day, and every number also in a table.
// Another person's OS (spend.source "own": scripts/ai_spend_own.py) counts its own Hermes agent and shows the plan that
// agent's sign-in is on: the plan's name, whose account it is and its weekly limit, with a way to add it to Your plans.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useStore, toast } from "../lib/store";
import { api, post, put } from "../lib/api";
import { ago } from "../lib/format";
import { Button, IconButton, Loading, PageHead, Sec } from "../components/ui";
import { demoClaudeUsage, demoGoogleUsage, demoUsage, demoXaiUsage } from "../lib/demo";
import { Agent, has, STOCK } from "../lib/instance";
import { demoChart, isUsageChart, type UsageChart } from "../lib/usage-chart";
import { UsageOverview } from "./usage-overview";

type Tok = { input: number; output: number; cache_read: number; cache_write: number };
type Cost = { low: number; high: number; rateBy: "table" | "name"; catalogId: string } | null;
type ModelRow = { model: string; tokens: Tok; total: number; cost: Cost };
type Lane = { models: ModelRow[]; tokens: number; low: number; high: number; complete: boolean };
type Day = { date: string; lanes: Record<string, { tokens: number; low: number; high: number }>; models: Record<string, { tokens: number; low: number; high: number; priced: boolean }> };
type Win = { usedPercent: number | null; resetAt: number | null; windowSeconds: number | null } | null;
type Spend = {
  available: boolean; error?: string; generatedAt?: string; tz?: string; window?: { start: string; end: string; days: number };
  source?: "report" | "own"; // "own": this machine's own Hermes agent, counted by the OS itself (another person's OS)
  // provider and account (the sign-in's email) only with source "own": the subscription the agent runs on
  quota?: { error: string | null; plan?: string | null; weekly?: Win; short?: Win; limitReached?: boolean; provider?: string | null; account?: string | null };
  hermes?: Lane & { errors: string[]; extraProfiles: string[]; agents: { profile: string; tokens: number; low: number; high: number; sessions?: number }[] };
  claudeCode?: Lane & { available: boolean }; codexCli?: Lane & { available: boolean };
  // other machines' Claude Code, Codex and Antigravity (the MacBook, test laptop, server/usage-devices.ts), as of when each last counted
  devices?: { id: string; label: string; generatedAt: string; sessions: { claudeCode?: number; codexCli?: number; antigravity?: number }; claudeCode: Lane; codexCli: Lane; antigravity?: Lane }[];
  rates?: Record<string, { catalogId: string; by: string; input?: number; output?: number; cache_read?: number; cache_write?: number }>;
  catalog?: { ok: boolean; error: string | null; source: string }; daily?: Day[];
};
type Fleet = { asOf: string | null; rows: { label: string; tokens: number; route: string | null; low?: number | null; high?: number | null; partial?: boolean }[]; note: string | null };
type Plan = { id: string; name: string; kind: "monthly" | "prepaid" | "payg"; amount: number; note?: string };
type OR = { ok: boolean; error: string | null; usageTotal: number | null; usageDaily: number | null; usageWeekly: number | null; usageMonthly: number | null; limit: number | null; limitRemaining: number | null; credits: number | null; creditsUsed: number | null };
type Run = { running: boolean; startedAt: string | null; endedAt: string | null; error: string | null };
type GTotals = { images: number; takes: number; failed: number; tests: number; by: Record<string, number>; tokens: { input: number; output: number; thinking: number; cacheRead: number } };
type GoogleUsage = {
  reading: { at: string; groups: { name: string; buckets: { window: string; name: string; left: number; resetAt: string | null }[] }[] } | null;
  error: { at: string; message: string } | null;
  weekly: { usedPercent: number; resetAt: number; windowSeconds: number } | null;
  history: { at: string; usedPercent: number }[]; last7: GTotals; last30: GTotals;
};
type ClaudeLimit = { name: string; window: "session" | "weekly"; scope: string | null; used: number; resets: string | null; resetAt: string | null };
type ClaudeUsage = {
  reading: { at: string; limits: ClaudeLimit[] } | null; error: { at: string; message: string } | null; unsupported: string | null;
  weekly: { usedPercent: number; resetAt: number; windowSeconds: number } | null; history: { at: string; usedPercent: number }[];
};
type XTotals = { clips: number; seconds: number; failed: number; by: Record<string, number> };
type XaiUsage = { last7: XTotals; last30: XTotals; allowance: string };
type LSum = { tokens: number; low: number; high: number; unpriced: number };
type Ledger = {
  available: boolean; dir: string; error: string | null; writtenAt: string | null; files: number; firstDay: string | null; lastDay: string | null; total: LSum;
  months: ({ month: string } & LSum)[]; models: ({ model: string } & LSum)[]; lanes: ({ machine: string; tool: string; firstDay: string; lastDay: string } & LSum)[];
  agents: ({ agent: string } & LSum)[]; billed: ({ via: string } & LSum)[];
  openrouter: { firstDay: string; firstUsage: number; lastDay: string; lastUsage: number; credits: number | null } | null;
  plans: { total: number; firstMonth: string; months: { month: string; total: number; byPlan: Record<string, number>; owner: boolean }[] } | null;
  rates: { firstDay: string; current: LRate[]; changes: { model: string; day: string; before: LRate; after: LRate }[] } | null;
};
type LRate = { model: string; fromDay: string; lastSeen: string; by: string; input: number; output: number; cache_read: number; cache_write: number };
type Overview = { chart?: UsageChart; spend: Spend | null; fleet: Fleet; quotaHistory: { at: string; usedPercent: number; resetAt: number | null }[]; plans: Plan[]; openrouter: OR; run: Run; canRefresh: boolean; google?: GoogleUsage | null; claude?: ClaudeUsage | null; xai?: XaiUsage | null; ledger?: Ledger | null };

const usd = (v: number | null | undefined, digits = 0) =>
  v === null || v === undefined || !Number.isFinite(v) ? "—" : `$${v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
const range = (lo: number, hi: number) => (Math.round(lo) === Math.round(hi) ? usd(lo, lo < 10 ? 2 : 0) : `${usd(lo, lo < 10 ? 2 : 0)}–${usd(hi, hi < 10 ? 2 : 0)}`);
const short$ = (v: number) => (v >= 1000 ? `$${(v / 1000).toFixed(v >= 10_000 ? 0 : 1)}k` : `$${Math.round(v)}`);
const tok = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(0)}K` : String(n));
const dayLabel = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const longDay = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const monthLabel = (m: string) => new Date(`${m}-01T12:00:00`).toLocaleDateString("en-US", { month: "short", year: "numeric" });
const weekday = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
const when = (epoch: number) => new Date(epoch * 1000).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" });
const agentName = (p: string) => (p === "mira/default" ? (STOCK ? "Mira" : Agent) : p === "default" ? Agent : p.charAt(0).toUpperCase() + p.slice(1));
// The plan a sign-in reports, as its owner knows it: "ChatGPT Pro". A plan word the OS doesn't know is shown as the
// sign-in gave it ("ChatGPT Prolite"), never renamed by guess. PLAN_PRICE: the list price a month where it's certain,
// only as the starting amount of a plan the owner adds (they can change it before saving).
const PLAN_BRAND: Record<string, string> = { "openai-codex": "ChatGPT", codex: "ChatGPT", openai: "ChatGPT", anthropic: "Claude", "claude-code": "Claude" };
const PLAN_PRICE: Record<string, number> = { "ChatGPT Plus": 20, "ChatGPT Pro": 200 };
const planLabel = (q: Spend["quota"]) => {
  const plan = String(q?.plan ?? "").trim();
  if (!plan) return "";
  const brand = PLAN_BRAND[String(q?.provider ?? "").toLowerCase()] ?? "";
  return `${brand} ${plan.charAt(0).toUpperCase()}${plan.slice(1)}`.trim();
};
const monthlyOf = (plans: Plan[]) => plans.filter((p) => p.kind === "monthly").reduce((a, p) => a + p.amount, 0);
// A clean tick step (1/2/5 × 10ⁿ) for about four gridlines.
function niceStep(v: number) {
  const raw = Math.max(v, 1) / 4, exp = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / exp;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * exp;
}
function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(800);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(300, Math.round(e.contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}
// a column segment: square at the bottom, 4px rounded top only when it's the top of the stack
const colPath = (x: number, y: number, w: number, h: number, round: boolean) => {
  if (h <= 0) return "";
  const r = round ? Math.min(4, w / 2, h) : 0;
  return `M${x},${y + h}V${y + r}${r ? `Q${x},${y} ${x + r},${y}` : ""}H${x + w - r}${r ? `Q${x + w},${y} ${x + w},${y + r}` : ""}V${y + h}Z`;
};

// ── Daily cost at API prices: columns stacked by model (top three + Other), the last 7 days marked ──
const SERIES = ["s1", "s2", "s3"] as const;
function DailyChart({ days, keys, perDay, lastN }: { days: Day[]; keys: string[]; perDay: number; lastN: number }) {
  const [wrap, w] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const H = 250, L = 50, R = 12, T = 14, B = 26, GAP = 2;
  const iw = w - L - R, ih = H - T - B;
  const val = (d: Day, k: string) => (k === "other" ? Object.entries(d.models).filter(([m]) => !keys.includes(m)).reduce((a, [, v]) => a + v.low, 0) : d.models[k]?.low ?? 0);
  const stack = [...keys, "other"];
  const totals = days.map((d) => stack.reduce((a, k) => a + val(d, k), 0));
  const top = Math.max(perDay, ...totals, 1);
  const step = niceStep(top), ymax = Math.ceil((top * 1.05) / step) * step;
  const slot = iw / Math.max(1, days.length), bw = Math.min(24, slot * 0.68);
  const y = (v: number) => T + ih - (v / ymax) * ih;
  const yTicks = Array.from({ length: Math.round(ymax / step) + 1 }, (_, i) => step * i);
  const every = Math.ceil(days.length / Math.max(2, Math.floor(iw / 64)));
  const bandX = L + slot * (days.length - lastN);
  const hd = hover !== null ? days[hover] : null;
  return (
    <div className="viz" ref={wrap}>
      <svg width={w} height={H} role="img" aria-label={`Daily AI cost at API prices for the last ${days.length} days, by model`}>
        <rect x={bandX} y={T} width={L + iw - bandX} height={ih} className="viz-band" />
        <text x={bandX + 6} y={T + 11} className="viz-axis">Last 7 days</text>
        {yTicks.map((v) => (
          <g key={v}>
            <line x1={L} x2={L + iw} y1={y(v)} y2={y(v)} className="viz-grid" />
            <text x={L - 8} y={y(v) + 3.5} className="viz-axis" textAnchor="end">{short$(v)}</text>
          </g>
        ))}
        {days.map((d, i) => {
          const x = L + slot * i + (slot - bw) / 2;
          let acc = 0;
          const segs = stack.map((k) => ({ k, v: val(d, k) })).filter((s) => s.v > 0);
          return (
            <g key={d.date} className={hover === i ? "viz-col hot" : "viz-col"}>
              {segs.map((s, j) => {
                const y0 = y(acc), y1 = y(acc + s.v);
                acc += s.v;
                const topSeg = j === segs.length - 1;
                const h = Math.max(0, y0 - y1 - (topSeg ? 0 : GAP));
                return <path key={s.k} d={colPath(x, y1 + (topSeg ? 0 : GAP), bw, h, topSeg)} className={`viz-fill ${s.k === "other" ? "other" : SERIES[keys.indexOf(s.k)]}`} />;
              })}
            </g>
          );
        })}
        {days.map((d, i) => (days.length - 1 - i) % every === 0 && ( // spaced back from today, so today is always labelled and never crowded
          <text key={d.date} x={L + slot * i + slot / 2} y={H - 8} className="viz-axis" textAnchor="middle">{dayLabel(d.date)}</text>
        ))}
        {perDay > 0 && <line x1={L} x2={L + iw} y1={y(perDay)} y2={y(perDay)} className="viz-ref" />}
        {days.map((d, i) => (
          <rect key={d.date} x={L + slot * i} y={T} width={slot} height={ih} fill="transparent" tabIndex={0} aria-label={`${weekday(d.date)}: ${usd(totals[i])} at API prices`}
            onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onMouseLeave={() => setHover(null)} onBlur={() => setHover(null)} />
        ))}
      </svg>
      {hd && (
        <div className="viz-tip" style={{ left: Math.max(4, Math.min(L + slot * hover! + slot + 8, w - 232)), top: 8, width: 224 }}>
          <div className="viz-tip-head">{weekday(hd.date)}</div>
          {stack.map((k) => {
            const lo = val(hd, k);
            if (!lo) return null;
            const hi = k === "other" ? Object.entries(hd.models).filter(([m]) => !keys.includes(m)).reduce((a, [, v]) => a + v.high, 0) : hd.models[k]?.high ?? lo;
            return <div key={k}><i className={`sw ${k === "other" ? "other" : SERIES[keys.indexOf(k)]}`} />{k === "other" ? "Other" : k}<b>{range(lo, hi)}</b></div>;
          })}
          <div className="viz-tip-total">At API prices<b>{usd(totals[hover!], totals[hover!] < 10 ? 2 : 0)}+</b></div>
          <div className="dim">{tok(Object.values(hd.models).reduce((a, v) => a + v.tokens, 0))} tokens{Object.values(hd.models).some((v) => !v.priced) ? " · some unpriced" : ""}</div>
          {perDay > 0 && <div><i className="sw ref" />Plans, per day<b>{usd(perDay, 2)}</b></div>}
        </div>
      )}
    </div>
  );
}

// ── a weekly limit (Codex's quota, Google's Gemini limit) through the current week, against an even pace ──
function QuotaChart({ samples, resetAt, windowSeconds, label = "Codex weekly quota" }: { samples: { at: string; usedPercent: number }[]; resetAt: number; windowSeconds: number; label?: string }) {
  const [wrap, w] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const H = 190, L = 40, R = 12, T = 12, B = 24;
  const iw = w - L - R, ih = H - T - B;
  const t1 = resetAt * 1000, t0 = t1 - windowSeconds * 1000;
  const x = (t: number) => L + ((Math.min(Math.max(t, t0), t1) - t0) / (t1 - t0)) * iw;
  const y = (p: number) => T + ih - (Math.min(100, Math.max(0, p)) / 100) * ih;
  const pts = samples.map((s) => ({ t: Date.parse(s.at), p: s.usedPercent })).filter((s) => s.t >= t0 && s.t <= t1).sort((a, b) => a.t - b.t);
  const nowT = Date.now();
  if (pts.length) pts.push({ t: Math.min(nowT, t1), p: pts[pts.length - 1].p }); // holds at the last reading until now
  const line = pts.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.p).toFixed(1)}`).join("");
  const area = pts.length ? `${line}L${x(pts[pts.length - 1].t).toFixed(1)},${y(0)}L${x(pts[0].t).toFixed(1)},${y(0)}Z` : "";
  const days = Array.from({ length: Math.round(windowSeconds / 86400) + 1 }, (_, i) => t0 + i * 86_400_000);
  const last = pts[pts.length - 1];
  const hp = hover !== null ? pts[hover] : null;
  const onMove = (e: React.MouseEvent<SVGRectElement>) => {
    const mx = e.clientX - e.currentTarget.getBoundingClientRect().left + L;
    let best = 0, bd = Infinity;
    pts.forEach((p, i) => { const dd = Math.abs(x(p.t) - mx); if (dd < bd) { bd = dd; best = i; } });
    setHover(best);
  };
  return (
    <div className="viz" ref={wrap}>
      <svg width={w} height={H} role="img" aria-label={`${label} used: ${last?.p ?? 0}%, resets ${when(resetAt)}`}>
        {[0, 25, 50, 75, 100].map((p) => (
          <g key={p}><line x1={L} x2={L + iw} y1={y(p)} y2={y(p)} className="viz-grid" /><text x={L - 8} y={y(p) + 3.5} className="viz-axis" textAnchor="end">{p}%</text></g>
        ))}
        {days.map((t, i) => i < days.length - 1 && (
          <text key={t} x={x(t + 43_200_000)} y={H - 7} className="viz-axis" textAnchor="middle">{new Date(t + 43_200_000).toLocaleDateString("en-US", { weekday: "short" })}</text>
        ))}
        <line x1={x(t0)} x2={x(t1)} y1={y(0)} y2={y(100)} className="viz-ref" />
        <text x={x(t0 + (t1 - t0) * 0.62) + 6} y={y(62) - 6} className="viz-direct dim">Even pace</text>
        <line x1={x(nowT)} x2={x(nowT)} y1={T} y2={T + ih} className="viz-now" />
        {area && <path d={area} className="viz-area s2" />}
        {line && <path d={line} className="viz-line s2" />}
        {last && <circle cx={x(last.t)} cy={y(last.p)} r={4.5} className="viz-dot s2" />}
        {last && <text x={Math.min(x(last.t) + 9, L + iw - 40)} y={y(last.p) - 8} className="viz-direct">{last.p}%</text>}
        {hp && <line x1={x(hp.t)} x2={x(hp.t)} y1={T} y2={T + ih} className="viz-cross" />}
        {hp && <circle cx={x(hp.t)} cy={y(hp.p)} r={4.5} className="viz-dot s2" />}
        <rect x={L} y={T} width={iw} height={ih} fill="transparent" onMouseMove={onMove} onMouseLeave={() => setHover(null)} />
      </svg>
      {hp && (
        <div className="viz-tip" style={{ left: Math.max(4, Math.min(x(hp.t) + 12, w - 196)), top: 8, width: 188 }}>
          <div className="viz-tip-head">{new Date(hp.t).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" })}</div>
          <div><i className="sw s2" />Used<b>{hp.p}%</b></div>
          <div><i className="sw ref" />Even pace<b>{Math.round(((hp.t - t0) / (t1 - t0)) * 100)}%</b></div>
        </div>
      )}
    </div>
  );
}

function Bars({ rows }: { rows: { name: string; value: number; hi: number; sub: string }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="bars">
      {rows.map((r) => (
        <div key={r.name} className="bar-row spend-bar" title={`${r.name}: ${range(r.value, r.hi)} at API prices · ${r.sub}`}>
          <span className="bar-name">{r.name}</span>
          <span className="bar-track"><span className="bar-fill s1" style={{ width: `${Math.max(0.5, (r.value / max) * 100)}%` }} /></span>
          <span className="bar-val">{usd(r.value, r.value < 10 ? 2 : 0)}</span>
          <span className="bar-sub">{r.sub}</span>
        </div>
      ))}
    </div>
  );
}

function Tile({ label, value, sub, tone, children }: { label: string; value: string; sub?: string; tone?: "good" | "warn"; children?: React.ReactNode }) {
  return (
    <div className={`stat ${tone ?? ""}`}>
      <div className="label">{label}</div>
      <div className="v">{value}</div>
      {children}
      {sub && <div className="note">{sub}</div>}
    </div>
  );
}

// `signedIn`: the plan this OS's agent is signed in on (another person's OS), offered as a row until it's in the list.
function PlansEditor({ plans, onSaved, signedIn }: { plans: Plan[]; onSaved: (p: Plan[]) => void; signedIn?: { name: string; account: string | null } | null }) {
  const { s, d } = useStore();
  const [rows, setRows] = useState<Plan[]>(plans);
  useEffect(() => setRows(plans), [plans]);
  const dirty = JSON.stringify(rows) !== JSON.stringify(plans);
  const upd = (i: number, patch: Partial<Plan>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const offer = signedIn && !rows.some((r) => r.name.trim().toLowerCase() === signedIn.name.toLowerCase()) ? signedIn : null;
  return (
    <div className="panel set-panel">
      {offer && (
        <div className="plan-actions" style={{ borderBottom: "var(--border-w) solid var(--line)", flexWrap: "wrap" }}>
          <span className="grow" style={{ minWidth: 220 }}>{Agent} is signed in on <b>{offer.name}</b>{offer.account ? <> ({offer.account})</> : ""}. Add it with what's paid for it a month, and this page sets your use against it.</span>
          <Button size="sm" onClick={() => setRows([...rows, { id: `plan-${Date.now()}`, name: offer.name, kind: "monthly", amount: PLAN_PRICE[offer.name] ?? 0 }])}><Plus size={12} /> Add {offer.name}</Button>
        </div>
      )}
      {rows.map((r, i) => (
        <div key={i} className="plan-row">
          <input className="input" value={r.name} onChange={(e) => upd(i, { name: e.target.value })} />
          <select className="select" value={r.kind} onChange={(e) => upd(i, { kind: e.target.value as Plan["kind"] })}>
            <option value="monthly">Monthly</option><option value="prepaid">Prepaid credit</option><option value="payg">Pay as you go</option>
          </select>
          <label className="plan-amt">$<input className="input mono" type="number" min={0} step="1" value={r.amount} disabled={r.kind === "payg"} onChange={(e) => upd(i, { amount: Number(e.target.value) })} /></label>
          <IconButton label={`Remove ${r.name || "this plan"}`} title="Remove" onClick={() => setRows(rows.filter((_, j) => j !== i))} icon={<Trash2 size={13} />} />
        </div>
      ))}
      <div className="plan-actions">
        <Button kind="ghost" size="sm" onClick={() => setRows([...rows, { id: `plan-${Date.now()}`, name: "New plan", kind: "monthly", amount: 0 }])}><Plus size={12} /> Add</Button>
        <span className="grow" />
        <span className="dim" style={{ fontSize: 12 }}>Monthly plans set what you paid, and the per-day line on the chart.</span>
        <Button kind="primary" size="sm" disabled={!dirty || s.demo} onClick={async () => {
          try { const saved = await put<Plan[]>("/os/api/usage/plans", { plans: rows }); onSaved(saved); toast(d, "Plans saved"); }
          catch (e: any) { toast(d, e.message, true); }
        }}>Save plans</Button>
      </div>
    </div>
  );
}

// ── Google (Antigravity): the AI plan's limits and what the OS ran on it, not priced ──
const pctLeft = (v: number | undefined) => (v === undefined ? "—" : `${Math.round(v * 100)}%`);
const resetDay = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "—");
// ── All time: what each month's plans cost, by hand for the months before the OS kept them ──
const thisMonth = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date()).slice(0, 7);
function PlanHistoryEditor({ l, current, onSaved, onClose }: { l: Ledger; current: string[]; onSaved: () => void; onClose: () => void }) {
  const { s, d } = useStore();
  const had = useMemo(() => new Map((l.plans?.months ?? []).map((m) => [m.month, m])), [l]);
  const months = useMemo(() => [...new Set([thisMonth(), ...l.months.map((m) => m.month), ...had.keys()])].sort().reverse(), [l, had]);
  const [names, setNames] = useState(() => [...new Set([...current, ...(l.plans?.months ?? []).flatMap((m) => Object.keys(m.byPlan))])]);
  const start = useMemo(() => Object.fromEntries(months.map((m) => [m, Object.fromEntries(Object.entries(had.get(m)?.byPlan ?? {}).map(([k, v]) => [k, String(v)]))])), [months, had]);
  const [vals, setVals] = useState<Record<string, Record<string, string>>>(start);
  const [extra, setExtra] = useState("");
  const [busy, setBusy] = useState(false);
  const changed = months.filter((m) => names.some((n) => (vals[m]?.[n] ?? "") !== (start[m]?.[n] ?? "")));
  const set = (m: string, n: string, v: string) => setVals({ ...vals, [m]: { ...vals[m], [n]: v } });
  const save = async () => {
    setBusy(true);
    try {
      await put("/os/api/usage/plan-history", { months: changed.map((m) => ({ month: m, plans: names.map((n) => ({ name: n, amount: Number(vals[m]?.[n] || 0) })).filter((p) => p.amount > 0) })) });
      toast(d, `Saved ${changed.length} month${changed.length === 1 ? "" : "s"}`);
      onSaved();
      onClose();
    } catch { toast(d, "Couldn’t save your plan history. Try again in a moment.", true); }
    setBusy(false);
  };
  return (
    <div className="panel set-panel" style={{ marginTop: 12 }}>
      <div className="table-wrap"><table className="table">
        <thead><tr><th>Month</th>{names.map((n) => <th key={n} className="num">{n}</th>)}</tr></thead>
        <tbody>{months.map((m) => (
          <tr key={m}>
            <td>{monthLabel(m)}{had.get(m)?.owner ? "" : had.has(m) ? <span className="dim"> · from Your plans</span> : ""}</td>
            {names.map((n) => (
              <td key={n} className="num"><label className="plan-amt">$<input className="input mono" type="number" min={0} step="1" style={{ width: 80 }} value={vals[m]?.[n] ?? ""} placeholder="0" onChange={(e) => set(m, n, e.target.value)} /></label></td>
            ))}
          </tr>
        ))}</tbody>
      </table></div>
      <div className="plan-actions">
        <input className="input" placeholder="Another plan's name" value={extra} onChange={(e) => setExtra(e.target.value)} style={{ maxWidth: 200 }} />
        <Button kind="ghost" size="sm" disabled={!extra.trim() || names.includes(extra.trim())} onClick={() => { setNames([...names, extra.trim()]); setExtra(""); }}><Plus size={12} /> Add a column</Button>
        <span className="grow" />
        <span className="dim" style={{ fontSize: 12 }}>A month you save here is yours: Your plans no longer changes it.</span>
        <Button kind="ghost" size="sm" onClick={onClose}>Cancel</Button>
        <Button kind="primary" size="sm" disabled={!changed.length || busy || s.demo} onClick={save}>{busy ? "Saving…" : `Save${changed.length ? ` ${changed.length} month${changed.length === 1 ? "" : "s"}` : ""}`}</Button>
      </div>
    </div>
  );
}

// ── All time: the ledger on the NAS ──
function LedgerSection({ num, l, current, onSaved }: { num: string; l: Ledger; current: string[]; onSaved: () => void }) {
  const [allModels, setAllModels] = useState(false);
  const [editing, setEditing] = useState(false);
  const [showRates, setShowRates] = useState(false);
  const per1m = (v: number) => `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: v < 1 ? 3 : 2 })}`;
  const rt = l.rates;
  const or = l.openrouter, paidPerUse = l.billed.find((b) => b.via === "openrouter"), pl = l.plans;
  const paidIn = new Map((pl?.months ?? []).map((m) => [m.month, m.total]));
  const folder = l.dir.split("/").slice(-2).join(" / ");
  const other = l.lanes.find((x) => x.machine !== (STOCK ? "Mira" : Agent)); // another machine's logs only reach back so far
  const models = allModels ? l.models : l.models.slice(0, 8);
  return (
    <>
      <Sec label={l.firstDay ? `All Time · Since ${longDay(l.firstDay)}` : "All Time"} />
      {l.error && <div className="banner" style={{ marginBottom: 12 }}>{l.error}</div>}
      {l.firstDay ? (
        <>
          <div className="stats">
            <Tile label="At API prices, all time" value={range(l.total.low, l.total.high)} sub={l.total.unpriced ? `${tok(l.total.unpriced)} tokens have no known price and aren't in it` : "What the same work would cost on the API"} />
            {pl && <Tile label="Paid in plans, all time" value={usd(pl.total)} sub={`Since ${monthLabel(pl.firstMonth)} · ${pl.months.length} month${pl.months.length === 1 ? "" : "s"} of monthly plans`} />}
            {pl && pl.total > 0 && <Tile label="Plans covered, all time" value={`×${(l.total.low / pl.total).toFixed(l.total.low / pl.total >= 10 ? 0 : 1)}`}
              sub={l.total.low > pl.total ? `at least ${usd(l.total.low - pl.total)} you didn't pay` : undefined} tone="good" />}
            <Tile label="Tokens, all time" value={tok(l.total.tokens)} sub={l.agents.length ? l.agents.slice(0, 5).map((a) => `${a.agent} ${tok(a.tokens)}`).join(" · ") : undefined} />
            {or && <Tile label={`OpenRouter, since ${dayLabel(or.firstDay)}`} value={usd(or.lastUsage - or.firstUsage, 2)}
              sub={`Cash, read daily · ${usd(or.lastUsage, 2)} spent in all${or.credits !== null ? ` · ${usd(or.credits - or.lastUsage, 2)} credit left` : ""}`} />}
          </div>
          <div className="usage-cols">
            <div>
              <div className="table-wrap"><table className="table">
                <thead><tr><th>Month</th><th className="num">Tokens</th><th className="num">At API prices</th><th className="num">Plans paid</th></tr></thead>
                <tbody>
                  {[...l.months].reverse().map((m) => (
                    <tr key={m.month}><td>{monthLabel(m.month)}</td><td className="mono num">{tok(m.tokens)}</td><td className="mono num">{range(m.low, m.high)}</td><td className="mono num">{paidIn.has(m.month) ? usd(paidIn.get(m.month)) : "—"}</td></tr>
                  ))}
                  <tr><td><b>All time</b></td><td className="mono num"><b>{tok(l.total.tokens)}</b></td><td className="mono num"><b>{range(l.total.low, l.total.high)}</b></td><td className="mono num"><b>{pl ? usd(pl.total) : "—"}</b></td></tr>
                </tbody>
              </table></div>
              {!editing && <Button kind="ghost" size="sm" style={{ marginTop: 8 }} onClick={() => setEditing(true)}>{pl ? "Edit plan history" : "Add what you paid each month"}</Button>}
              <div className="panel" style={{ padding: 16, marginTop: 12 }}>
                <Bars rows={l.lanes.map((x) => ({ name: x.tool === "Hermes" ? "Hermes agents" : `${x.tool} · ${x.machine}`, value: x.low, hi: x.high, sub: `${tok(x.tokens)} tokens · since ${dayLabel(x.firstDay)}` }))} />
              </div>
            </div>
            <div className="panel" style={{ padding: 16 }}>
              <Bars rows={models.map((m) => ({ name: m.model, value: m.low, hi: m.high, sub: `${tok(m.tokens)} tokens${m.unpriced ? " · no rate" : ""}` }))} />
              {l.models.length > 8 && <Button kind="ghost" size="sm" style={{ marginTop: 8 }} onClick={() => setAllModels(!allModels)}>{allModels ? "Top 8 only" : `All ${l.models.length} models`}</Button>}
            </div>
          </div>
        </>
      ) : !l.error && <div className="dim">The first count is on its way.</div>}
      {editing && l.firstDay && <PlanHistoryEditor l={l} current={current} onSaved={onSaved} onClose={() => setEditing(false)} />}
      {rt && l.firstDay && (
        <div className="panel" style={{ padding: 16, marginTop: 12 }}>
          <div className="label dim" style={{ marginBottom: 8 }}>Prices per million tokens. Each day keeps the price it had.</div>
          {rt.firstDay > l.firstDay && <div className="dim" style={{ fontSize: 12, marginBottom: 8 }}>Days before {longDay(rt.firstDay)} use the first prices seen.</div>}
          {rt.changes.length ? rt.changes.map((c) => (
            <div key={`${c.model}:${c.day}`} className="mono" style={{ fontSize: 12, marginBottom: 4 }}>
              {c.model}: {per1m(c.before.input)} in · {per1m(c.before.output)} out → <b>{per1m(c.after.input)} in · {per1m(c.after.output)} out</b> per 1M from {longDay(c.day)}
            </div>
          )) : <div className="dim" style={{ fontSize: 12 }}>No price has changed since {longDay(rt.firstDay)}.</div>}
          <Button kind="ghost" size="sm" style={{ marginTop: 8 }} onClick={() => setShowRates(!showRates)}>{showRates ? "Hide" : "Show"} the prices ({rt.current.length} models)</Button>
          {showRates && (
            <div className="table-wrap"><table className="table" style={{ marginTop: 8 }}>
              <thead><tr><th>Model</th><th>Since</th><th className="num">Input</th><th className="num">Cache read</th><th className="num">Cache write</th><th className="num">Output</th></tr></thead>
              <tbody>{rt.current.map((r) => (
                <tr key={r.model}><td className="mono">{r.model}{r.by === "name" ? " *" : ""}</td><td>{longDay(r.fromDay)}</td>
                  <td className="mono num">{per1m(r.input)}</td><td className="mono num">{per1m(r.cache_read)}</td><td className="mono num">{per1m(r.cache_write)}</td><td className="mono num">{per1m(r.output)}</td></tr>
              ))}</tbody>
            </table></div>
          )}
        </div>
      )}
      <div className="dim spend-note">
        Each day is saved in {folder}, one CSV a month you can open in Numbers{l.writtenAt ? `, last written ${ago(l.writtenAt)}` : ""}. A day's count only goes up while the logs still have it, and never goes away.
        {paidPerUse && <> Paid per use through OpenRouter: {tok(paidPerUse.tokens)} tokens of it; the rest ran on the plans.</>}
        {other && <> {other.machine} first reported use on {longDay(other.firstDay)}.</>}
      </div>
    </>
  );
}

function GoogleSection({ num, g }: { num: string; g: GoogleUsage }) {
  const groups = g.reading?.groups ?? [];
  const t = (x: GTotals) => x.tokens.input + x.tokens.output + x.tokens.thinking;
  const ran = (label: string, x: GTotals) => (
    <tr key={label}>
      <td>{label}</td>
      <td className="mono num">{x.images}</td>
      <td className="mono num">{x.takes}{x.failed ? ` (${x.failed} failed)` : ""}</td>
      <td className="mono num">{x.tests}</td>
      <td className="mono num" title={`input ${x.tokens.input.toLocaleString()} · output ${x.tokens.output.toLocaleString()} · thinking ${x.tokens.thinking.toLocaleString()} · cache read ${x.tokens.cacheRead.toLocaleString()}`}>{t(x) ? tok(t(x)) : "—"}</td>
    </tr>
  );
  return (
    <>
      <Sec label="Google Limits and Studio" />
      {g.weekly && (
        <div className="panel" style={{ padding: "12px 12px 4px", position: "relative" }}>
          <QuotaChart samples={g.history} resetAt={g.weekly.resetAt} windowSeconds={g.weekly.windowSeconds} label="Google weekly Gemini limit" />
        </div>
      )}
      {g.error && <div className="banner" style={{ margin: "8px 0" }}>The last limits check said: {g.error.message}</div>}
      <div className="usage-cols">
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Models</th><th className="num">Weekly left</th><th className="num">5-hour left</th><th>Weekly resets</th></tr></thead>
          <tbody>
            {groups.map((gr) => {
              const w = gr.buckets.find((b) => b.window === "weekly"), h = gr.buckets.find((b) => b.window === "5h");
              return <tr key={gr.name}><td>{gr.name}</td><td className="mono num">{pctLeft(w?.left)}</td><td className="mono num">{pctLeft(h?.left)}</td><td className="mono dim">{resetDay(w?.resetAt)}</td></tr>;
            })}
            {!groups.length && <tr><td colSpan={4} className="dim">Not read yet.</td></tr>}
          </tbody>
        </table></div>
        <div className="table-wrap"><table className="table">
          <thead><tr><th>The OS ran</th><th className="num">Pictures</th><th className="num">Studio takes</th><th className="num">Tests</th><th className="num">Tokens</th></tr></thead>
          <tbody>{ran("Last 7 days", g.last7)}{ran("Last 30 days", g.last30)}</tbody>
        </table></div>
      </div>
      {Object.keys(g.last30.by).length > 0 && (
        <div className="dim spend-note">
          Pictures by who asked, 30 days: {Object.entries(g.last30.by).sort((a, b) => b[1] - a[1]).map(([who, n]) => `${who === "owner" ? "you in Studio" : agentName(who)} ${n}`).join(" · ")}.
        </div>
      )}
      <div className="dim spend-note">
        {g.reading ? `Read ${ago(g.reading.at)}. ` : ""}Studio's pictures use the Gemini limit. Above the even-pace line, it runs out before it resets. Google gives no price for these, so they aren't in the dollar amounts.
      </div>
    </>
  );
}

// ── Claude: the plan's limits, from Claude Code's own /usage (no model call) ──
function ClaudeSection({ num, c }: { num: string; c: ClaudeUsage }) {
  const limits = c.reading?.limits ?? [];
  return (
    <>
      <Sec label="Claude Limits" />
      {c.weekly && (
        <div className="panel" style={{ padding: "12px 12px 4px", position: "relative" }}>
          <QuotaChart samples={c.history} resetAt={c.weekly.resetAt} windowSeconds={c.weekly.windowSeconds} label="Claude weekly limit (all models)" />
        </div>
      )}
      {c.unsupported && <div className="banner" style={{ margin: "8px 0" }}>This Claude Code ({c.unsupported}) doesn't answer /usage by itself, so the OS doesn't ask it (that would spend a request). Updating Claude Code brings the limits back.</div>}
      {limits.length > 0 && (
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Limit</th><th className="num">Used</th><th className="num">Left</th><th>Resets</th></tr></thead>
          <tbody>{limits.map((l) => (
            <tr key={l.name}><td>{l.window === "session" ? "5-hour session" : l.name}</td><td className="mono num">{Math.round(l.used * 100)}%</td><td className="mono num">{Math.round((1 - l.used) * 100)}%</td><td className="mono dim">{l.resetAt ? resetDay(l.resetAt) : l.resets ?? "—"}</td></tr>
          ))}</tbody>
        </table></div>
      )}
      <div className="dim spend-note">
        {c.reading ? `Read ${ago(c.reading.at)}. ` : ""}The limits are your account's, across every device. Above the even-pace line, it runs out before it resets.
        {c.error && <> The last check said: {c.error.message}</>}
      </div>
    </>
  );
}

// ── xAI (Grok): the clips made on the SuperGrok sign-in; xAI publishes no allowance for it ──
function XaiSection({ num, x }: { num: string; x: XaiUsage }) {
  const made = (label: string, t: XTotals) => (
    <tr key={label}><td>{label}</td><td className="mono num">{t.clips}</td><td className="mono num">{t.seconds ? `${t.seconds} s` : "—"}</td><td className="mono num">{t.failed}</td></tr>
  );
  const by = Object.entries(x.last30.by).sort((a, b) => b[1] - a[1]);
  return (
    <>
      <Sec label="Grok Clips" />
      <div className="table-wrap"><table className="table">
        <thead><tr><th>Grok Imagine clips</th><th className="num">Made</th><th className="num">Length</th><th className="num">Failed</th></tr></thead>
        <tbody>{made("Last 7 days", x.last7)}{made("Last 30 days", x.last30)}</tbody>
      </table></div>
      <div className="dim spend-note">
        {x.allowance} Grok says so when the limit is reached. It's part of the plan, so it has no price here.
        {by.length > 0 && <> Clips by who asked, 30 days: {by.map(([who, n]) => `${who === "owner" ? "you" : agentName(who)} ${n}`).join(" · ")}.</>}
      </div>
    </>
  );
}

export function UsageMain() {
  const { s, d } = useStore();
  const [data, setData] = useState<Overview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showDays, setShowDays] = useState(false);

  const load = (fresh = false) => {
    if (s.demo) { setData({ ...(demoUsage as unknown as Overview), chart: demoChart(), google: has("googleImages") ? demoGoogleUsage() : null, claude: demoClaudeUsage(), xai: has("video") ? demoXaiUsage() : null }); return Promise.resolve(); }
    return api<Overview>(`/os/api/usage${fresh ? "?fresh=1" : ""}`).then((o) => { setData(o); setErr(null); }).catch(() => setErr("Couldn’t load usage. Try again in a moment."));
  };
  useEffect(() => { load(); }, [s.demo]);

  const refresh = async () => {
    if (s.demo) return;
    setBusy(true);
    try {
      await post<Run>("/os/api/usage/refresh", {});
      for (let i = 0; i < 60; i++) { // the collector takes about 6 s
        await new Promise((r) => setTimeout(r, 2000));
        const r = await api<Run>("/os/api/usage/refresh");
        if (!r.running) { await load(); toast(d, r.error ? "Couldn’t refresh usage." : "Up to date", !!r.error); break; }
      }
    } catch { toast(d, "Couldn’t refresh usage. Try again in a moment.", true); }
    setBusy(false);
  };

  const chart = data && isUsageChart(data.chart) ? data.chart : null;
  const sp = data?.spend?.available ? data.spend : null;
  const asOf = chart?.asOf || sp?.generatedAt;
  const own = sp?.source === "own"; // another person's OS: its own agent's use, against the plan its sign-in is on
  const plans = data?.plans ?? [];
  const monthly = monthlyOf(plans), perWeek = (monthly * 12) / 52, perDay = (monthly * 12) / 365;
  const days = sp?.daily ?? [];
  // the three models that cost the most over the 30 days get their own colour; the rest are "Other"
  const keys = useMemo(() => {
    const t: Record<string, number> = {};
    for (const x of days) for (const [m, v] of Object.entries(x.models)) t[m] = (t[m] ?? 0) + v.low;
    return Object.entries(t).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([m]) => m);
  }, [days]);
  const devices = sp?.devices ?? [];
  const here = STOCK ? (own ? Agent : "Mira") : Agent; // the machine this OS's agents run on, by the name its owner knows
  const onMira = devices.length ? ` · ${here}` : ""; // with another machine reporting, say where each lane ran
  const lanes = sp ? [
    // another person's OS with one agent calls it by name, as the rest of that OS does
    { id: "hermes", name: own && (sp.hermes?.agents ?? []).length <= 1 ? Agent : "Hermes agents", lane: sp.hermes!, on: true },
    { id: "codexCli", name: `Codex CLI${onMira}`, lane: sp.codexCli!, on: !!sp.codexCli?.available },
    { id: "claude", name: `Claude Code${onMira}`, lane: sp.claudeCode!, on: !!sp.claudeCode?.available },
    ...devices.flatMap((d) => [
      { id: `${d.id}:claudeCode`, name: `Claude Code · ${d.label}`, lane: d.claudeCode, on: d.claudeCode.tokens > 0 },
      { id: `${d.id}:codexCli`, name: `Codex · ${d.label}`, lane: d.codexCli, on: d.codexCli.tokens > 0 },
      ...(d.antigravity ? [{ id: `${d.id}:antigravity`, name: `Antigravity · ${d.label}`, lane: d.antigravity, on: d.antigravity.tokens > 0 }] : []),
    ]),
  ] : [];
  // where it ran: Mira (her agents, her Codex and Claude Code) and each other machine
  const machines = sp ? [
    { name: here, low: (sp.hermes?.low ?? 0) + (sp.codexCli?.low ?? 0) + (sp.claudeCode?.low ?? 0), high: (sp.hermes?.high ?? 0) + (sp.codexCli?.high ?? 0) + (sp.claudeCode?.high ?? 0),
      tokens: (sp.hermes?.tokens ?? 0) + (sp.codexCli?.tokens ?? 0) + (sp.claudeCode?.tokens ?? 0), sub: own ? `${Agent}'s own machine` : "Hermes agents, Codex CLI, Claude Code" },
    ...devices.map((d) => ({
      name: d.label,
      low: d.claudeCode.low + d.codexCli.low + (d.antigravity?.low ?? 0),
      high: d.claudeCode.high + d.codexCli.high + (d.antigravity?.high ?? 0),
      tokens: d.claudeCode.tokens + d.codexCli.tokens + (d.antigravity?.tokens ?? 0),
      sub: [
        `Claude Code ${d.sessions.claudeCode ?? 0} sessions`,
        `Codex ${d.sessions.codexCli ?? 0}`,
        ...(d.sessions.antigravity ? [`Antigravity ${d.sessions.antigravity}`] : []),
        `counted ${ago(d.generatedAt)}`,
      ].join(" · "),
    })),
  ] : [];
  const stale = devices.filter((d) => Date.now() - Date.parse(d.generatedAt) > 3 * 3_600_000);
  const lo = lanes.reduce((a, l) => a + (l.lane?.low ?? 0), 0), hi = lanes.reduce((a, l) => a + (l.lane?.high ?? 0), 0);
  const tokens = lanes.reduce((a, l) => a + (l.lane?.tokens ?? 0), 0);
  const quota = sp?.quota, weekly = quota?.weekly;
  const signedOn = own ? planLabel(quota) : "";
  const or = data?.openrouter;
  const models = lanes.flatMap((l) => (l.lane?.models ?? []).map((m) => ({ ...m, lane: l.name })));
  const unpriced = models.filter((m) => !m.cost);
  const byName = models.filter((m) => m.cost?.rateBy === "name");
  const prepaid = plans.filter((p) => p.kind === "prepaid");
  const g = data?.google ?? null, c = data?.claude ?? null, x = data?.xai ?? null;
  const L = data?.ledger && (data.ledger.firstDay || data.ledger.error) ? data.ledger : null;
  const lNum = sp ? (devices.length ? 7 : 6) - (own ? 1 : 0) : 1, gNum = lNum + (L ? 1 : 0), nn = (n: number) => String(n).padStart(2, "0");

  return (
    <div className="page wide spend au-page">
      <PageHead title="AI Usage" actions={<div className="au-updated">
        {asOf && Number.isFinite(Date.parse(asOf)) && <span>Updated {ago(asOf)}</span>}
        <Button size="sm" disabled={busy || !data?.canRefresh || s.demo} onClick={refresh}
          title={data?.canRefresh ? "Collect the numbers again now" : "Refresh is unavailable on this OS"} icon={<RefreshCw size={13} className={busy ? "spin" : ""} />}>
          {busy ? "Refreshing…" : "Refresh"}
        </Button>
      </div>} />
      {err && <div className="banner alert au-err" role="alert"><span className="grow">{err}</span><Button size="sm" onClick={() => load(true)}>Try again</Button></div>}
      {chart ? <UsageOverview data={chart} /> : data && <div className="banner">The usage chart is unavailable. You can still check the reports below.</div>}
      {!data && !err && <Loading label="Loading AI usage…" />}

      {data && <details className="au-fold au-reports" open={!chart}>
        <summary><ChevronDown size={16} /> Detailed Reports</summary>
        {!sp && <p>The weekly report is unavailable. Other saved reports appear below.</p>}
      {sp && (
        <>
          <div className="stats">
            <Tile label="Last 7 days at API prices" value={range(lo, hi)}
              sub={lanes.filter((l) => l.on).map((l) => `${l.name} ${l.lane.low ? range(l.lane.low, l.lane.high) : l.lane.tokens ? (l.lane.complete ? range(l.lane.low, l.lane.high) : "not priced") : "—"}`).join(" · ")} />
            <Tile label="You paid, same 7 days" value={own && !monthly ? "—" : usd(perWeek)} sub={monthly ? `${usd(monthly)}/month in plans` : own && signedOn ? `Add ${signedOn} below with what's paid for it` : "Add your monthly plans below"} />
            <Tile label="Plans covered" value={perWeek ? `×${(lo / perWeek).toFixed(lo / perWeek >= 10 ? 0 : 1)}` : "—"}
              sub={perWeek ? `at least ${usd(lo - perWeek)} you didn't pay` : undefined} tone="good" />
            {L?.firstDay && <Tile label="All time at API prices" value={range(L.total.low, L.total.high)} sub={`Since ${longDay(L.firstDay)} · ${tok(L.total.tokens)} tokens · saved in your ledger`} />}
            <Tile label={own ? (signedOn ? `${signedOn} · weekly limit` : "The plan's weekly limit") : `Codex weekly quota${quota?.plan ? ` · ${quota.plan}` : ""}`} value={weekly?.usedPercent == null ? "—" : `${weekly.usedPercent}% used`}
              sub={quota?.error ?? ([own && quota?.account ? quota.account : "", weekly?.resetAt ? `Resets ${when(weekly.resetAt)}` : ""].filter(Boolean).join(" · ") || undefined)} tone={quota?.limitReached ? "warn" : undefined}>
              {weekly?.usedPercent != null && <div className="meter signal"><i style={{ width: `${Math.min(100, weekly.usedPercent)}%` }} /></div>}
            </Tile>
            {g && (
              <Tile label="Google weekly limit · Gemini" value={g.weekly ? `${g.weekly.usedPercent}% used` : "—"}
                sub={g.weekly ? `Resets ${when(g.weekly.resetAt)}` : g.error?.message ?? "Not read yet"} tone={g.weekly && g.weekly.usedPercent >= 90 ? "warn" : undefined}>
                {g.weekly && <div className="meter signal"><i style={{ width: `${Math.min(100, g.weekly.usedPercent)}%` }} /></div>}
              </Tile>
            )}
            {c?.weekly && (
              <Tile label="Claude weekly limit · all models" value={`${c.weekly.usedPercent}% used`} sub={`Resets ${when(c.weekly.resetAt)}`} tone={c.weekly.usedPercent >= 90 ? "warn" : undefined}>
                <div className="meter signal"><i style={{ width: `${Math.min(100, c.weekly.usedPercent)}%` }} /></div>
              </Tile>
            )}
            <Tile label="Tokens, 7 days" value={tok(tokens)} sub={lanes.filter((l) => l.on && l.lane.tokens).map((l) => `${l.name} ${tok(l.lane.tokens)}`).join(" · ")} />
            <Tile label="OpenRouter" value={or?.ok ? usd(or.usageWeekly ?? or.usageMonthly, 2) : "—"}
              sub={or?.ok ? `${or.usageWeekly !== null ? "this week" : "this month"} · ${or.credits !== null && or.creditsUsed !== null ? `${usd(or.credits - or.creditsUsed, 2)} credit left` : `total ${usd(or.usageTotal, 2)}`}` : or?.error ?? "Not connected"} />
            {prepaid.map((p) => <Tile key={p.id} label={p.name} value={usd(p.amount)} sub={p.note ?? "Prepaid credit"} />)}
          </div>

          <Sec label={`Daily Cost at API Prices · ${days.length} Days`} help="The low end of each day's range. Point at a day for all of it." />
          <div className="viz-legend spend-legend">
            {keys.map((k, i) => <span key={k}><i className={`sw box ${SERIES[i]}`} />{k}</span>)}
            {days.some((x) => Object.keys(x.models).some((m) => !keys.includes(m))) && <span><i className="sw box other" />Other</span>}
            {perDay > 0 && <span><i className="sw ref" />Your plans, per day</span>}
          </div>
          <div className="panel" style={{ padding: "12px 12px 4px", position: "relative" }}>
            {days.length ? <DailyChart days={days} keys={keys} perDay={perDay} lastN={7} /> : <div className="dim" style={{ padding: 20 }}>No usage in the last 30 days.</div>}
          </div>
          <Button kind="ghost" size="sm" style={{ marginTop: 8 }} onClick={() => setShowDays(!showDays)}>{showDays ? "Hide" : "Show"} the days as a table</Button>
          {showDays && (
            <div className="table-wrap"><table className="table" style={{ marginTop: 8 }}>
              <thead><tr><th>Day</th><th>{lanes[0]?.name ?? "Hermes agents"}</th><th>Codex CLI{onMira}</th>{devices.map((d) => <th key={d.id}>{d.label}</th>)}<th>Tokens</th></tr></thead>
              <tbody>{[...days].reverse().map((x) => (
                <tr key={x.date}>
                  <td className="mono">{weekday(x.date)}</td>
                  <td className="mono">{x.lanes.hermes?.tokens ? range(x.lanes.hermes.low, x.lanes.hermes.high) : "—"}</td>
                  <td className="mono">{x.lanes.codexCli?.tokens ? range(x.lanes.codexCli.low, x.lanes.codexCli.high) : "—"}</td>
                  {devices.map((d) => { const l = x.lanes[`device:${d.id}`]; return <td key={d.id} className="mono">{l?.tokens ? range(l.low, l.high) : "—"}</td>; })}
                  <td className="mono">{tok(Object.values(x.models).reduce((a, v) => a + v.tokens, 0))}</td>
                </tr>
              ))}</tbody>
            </table></div>
          )}

          {weekly?.resetAt && weekly.windowSeconds && (
            <>
              <Sec label={own ? `${signedOn || "The Plan's"} Weekly Limit · This Week` : "Codex Weekly Quota · This Week"} />
              <div className="panel" style={{ padding: "12px 12px 4px", position: "relative" }}>
                <QuotaChart samples={data!.quotaHistory} resetAt={weekly.resetAt} windowSeconds={weekly.windowSeconds} label={own ? `${signedOn || "The plan's"} weekly limit` : undefined} />
              </div>
              <div className="dim spend-note">{own
                ? `The limit is the whole account's${quota?.account ? ` (${quota.account})` : ""}, so anything else signed in on it counts too. Above the even-pace line, it runs out before it resets.`
                : "Above the even-pace line, it runs out before it resets."}</div>
            </>
          )}

          <Sec label="By Model · Last 7 Days" />
          <div className="table-wrap"><table className="table spend-models">
            <thead><tr><th>Model</th><th>Where</th><th className="num">Input</th><th className="num">Output</th><th className="num">Cache read</th><th className="num">Cache write</th><th className="num">At API prices</th><th className="num" title="For a million tokens: in, then out">Price, in · out</th></tr></thead>
            <tbody>
              {models.map((m) => {
                const r = sp.rates?.[m.model], k = keys.indexOf(m.model);
                return (
                  <tr key={`${m.lane}:${m.model}`}>
                    <td className="mono"><i className={`sw box ${k >= 0 ? SERIES[k] : "other"}`} />{m.model}{!own && m.cost?.rateBy === "name" ? " *" : ""}</td>
                    <td>{m.lane}</td>
                    <td className="mono num">{tok(m.tokens.input)}</td><td className="mono num">{tok(m.tokens.output)}</td>
                    <td className="mono num">{tok(m.tokens.cache_read)}</td><td className="mono num">{tok(m.tokens.cache_write)}</td>
                    <td className="mono num">{m.cost ? range(m.cost.low, m.cost.high) : "No price"}</td>
                    <td className="mono num dim">{r ? `$${r.input ?? "?"} · $${r.output ?? "?"}` : "—"}</td>
                  </tr>
                );
              })}
              {!models.length && <tr><td colSpan={8} className="dim">No usage in the last 7 days.</td></tr>}
            </tbody>
          </table></div>
          <div className="dim spend-note">
            {!own && byName.length > 0 && <>* Priced by its OpenRouter name; the 8 AM report shows it as "rate unavailable" (its rate table doesn't list it yet). </>}
            {unpriced.length > 0 && <>{unpriced.length} model{unpriced.length > 1 ? "s have" : " has"} no known price, so {unpriced.length > 1 ? "they aren't" : "it isn't"} in the totals. </>}
            {!own && !sp.claudeCode?.available && <>Claude Code{onMira}: no usage logs on {devices.length ? here : "this machine"} (the OS runs it without saving sessions), so it isn't priced. That isn't $0. </>}
            {devices.map((d) => <span key={d.id}>{d.label}: counted {ago(d.generatedAt)}. </span>)}
            {stale.length > 0 && <b>{stale.map((d) => d.label).join(", ")} hasn't reported in over 3 hours (asleep or off?), so its last 7 days end when it last counted. </b>}
            {(sp.hermes?.extraProfiles ?? []).length > 0 && <>Also read: {sp.hermes!.extraProfiles.map(agentName).join(", ")} (the 8 AM report lists four agents). </>}
          </div>

          {devices.length > 0 && (
            <>
              <Sec label="By Machine · Last 7 Days" />
              <div className="panel" style={{ padding: 16 }}>
                <Bars rows={machines.map((m) => ({ name: m.name, value: m.low, hi: m.high, sub: `${tok(m.tokens)} tokens · ${m.sub}` }))} />
              </div>
            </>
          )}

          <div className={own ? undefined : "usage-cols"}>
            <div>
              <Sec label="By Agent · Last 7 Days" />
              <div className="panel" style={{ padding: 16 }}>
                <Bars rows={(sp.hermes?.agents ?? []).map((a) => ({ name: agentName(a.profile), value: a.low, hi: a.high, sub: `${tok(a.tokens)} tokens${a.sessions != null ? ` · ${a.sessions} session${a.sessions === 1 ? "" : "s"}` : ""}` }))} />
              </div>
            </div>
            {!own && <div>
              <Sec label="Remote Bots · Last 7 Days" />
              <div className="panel" style={{ padding: "8px 0" }}>
                {(data!.fleet?.rows ?? []).map((r) => (
                  <div key={r.label} className="row" style={{ cursor: "default" }}>
                    <span className="ellipsis">{r.label}</span>
                    <span className="mono dim ellipsis" style={{ fontSize: 12 }}>{r.route ?? ""}</span>
                    <span className="count">{r.low != null && r.high != null ? `${range(r.low, r.high)} · ` : ""}{tok(r.tokens)} tokens{r.low == null ? " · not priced" : r.partial ? " · part not priced" : ""}</span>
                  </div>
                ))}
                {!(data!.fleet?.rows ?? []).length && <div className="row dim" style={{ cursor: "default" }}>{data!.fleet?.note ?? "None reported."}</div>}
                {data!.fleet?.asOf && <div className="row dim" style={{ cursor: "default", fontSize: 12 }}>From {here}'s 8 AM report · {ago(data!.fleet.asOf)}</div>}
              </div>
            </div>}
          </div>
          <div className="dim spend-note">
            What the same work would cost at API prices, not bills.
            {sp.catalog && !sp.catalog.ok && <> OpenRouter's rates couldn't be fetched, so dollar amounts are missing.</>}
          </div>
        </>
      )}

      {L && <LedgerSection num={nn(lNum)} l={L} current={plans.filter((p) => p.kind === "monthly").map((p) => p.name)} onSaved={() => void load()} />}
      {g && <GoogleSection num={nn(gNum)} g={g} />}
      {c && <ClaudeSection num={nn(gNum + (g ? 1 : 0))} c={c} />}
      {x && <XaiSection num={nn(gNum + (g ? 1 : 0) + (c ? 1 : 0))} x={x} />}

      </details>}
      {data && (
        <details className="au-fold au-plans">
          <summary><ChevronDown size={16} /> Your Plans</summary>
          <PlansEditor plans={plans} onSaved={(p) => setData({ ...data, plans: p })} signedIn={signedOn ? { name: signedOn, account: quota?.account ?? null } : null} />
        </details>
      )}
    </div>
  );
}
