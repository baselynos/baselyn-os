// Crew → Schedules: every scheduled thing across the crew (server/schedules.ts): Hermes cron jobs, system timers and
// this server's own loops. A timeline of the next day or week (one row per agent, a mark per run, a line at now), the
// list grouped by who runs it, and a drawer with the whole job, where its output goes, and its stored runs.
// An agent's job can be run, paused and given another time (Hermes' own commands); the rest is only to look at.
// On a computer Crew's Schedules tab opens on the day (`desk`, src/views/schedules-day.tsx), with this page under All.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, Clock, Cog, ListFilter, Pause, Play, Plus, Search, Timer, X, Zap } from "lucide-react";
import { useStore, toast } from "../lib/store";
import { api, post, type SchedData, type SchedItem, type SchedRun, type SchedRunDoc, type SchedTarget } from "../lib/api";
import { ago, bytes } from "../lib/format";
import { usePhone } from "../lib/viewport";
import { demoSchedules } from "../lib/demo";
import { Button, Empty, Field, FoldButton, IconButton, Loading, Markdown, Menu, PageHead, Portrait, Sec, Seg } from "../components/ui";
import type { MenuItem } from "../components/ContextMenu";
import { Dialog, SidePanel, confirmBox } from "../components/Dialog";
import { agentId } from "./comms";
import { INSTANCE } from "../lib/instance";
import { when } from "./crew-when";
import { dayPlan, needsLook, runsUntil, scheduleOf, whenOf, whenWords, type When } from "../lib/schedule-day";
import { WhenPick } from "./when-pick";
import { DayView, type JobAct } from "./schedules-day";
import "./schedules.css";

const MIN = 60_000, H = 60 * MIN, DAY = 24 * H;
const TZ = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return ""; } })();
const keyOf = (i: SchedItem) => `${i.source}/${i.id}`;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

// One fetch for the side panel's count and the page (the server caches its reads for 30 s)
let shared: { data: SchedData | null; error: string | null; at: number } = { data: null, error: null, at: 0 };
const subs = new Set<() => void>();
let inflight: Promise<void> | null = null;
function fetchSchedules(fresh = false) {
  if (inflight && !fresh) return inflight;
  inflight = api<SchedData>(`/os/api/schedules?tz=${encodeURIComponent(TZ)}${fresh ? "&fresh=1" : ""}`)
    .then((data) => { shared = { data, error: null, at: Date.now() }; })
    .catch((e) => { shared = { ...shared, error: e.message, at: Date.now() }; })
    .finally(() => { inflight = null; subs.forEach((f) => f()); });
  return inflight;
}
export function useSchedules(poll: boolean, on = true) {
  const { s } = useStore();
  const [, rerender] = useState(0);
  useEffect(() => {
    if (s.demo || !on) return;
    const f = () => rerender((n) => n + 1);
    subs.add(f);
    if (Date.now() - shared.at > 20_000) fetchSchedules();
    const t = poll ? setInterval(() => { if (!document.hidden) fetchSchedules(); }, 60_000) : null;
    return () => { subs.delete(f); if (t) clearInterval(t); };
  }, [s.demo, poll, on]);
  const demo = useMemo(() => (s.demo ? demoSchedules() : null), [s.demo]);
  return demo ? { data: demo, error: null } : { data: shared.data, error: shared.error };
}

/** The Schedules tab's count on a computer: what its page says needs a look. */
export function useWrongCount(on = true) {
  const { data } = useSchedules(false, on);
  return data ? data.items.filter(needsLook).length : 0;
}
/** Side panel badge: how many jobs are failing right now. */
export function useFailingCount() {
  const { data } = useSchedules(false);
  return data ? data.items.filter((i) => i.health === "failing").length : 0;
}

/** Whose it is, as a person says it: the timers the machine runs for itself are one name. */
const whose = (i: SchedItem) => (i.source === "system" ? "Computer" : i.agent);

// ── small pieces ─────────────────────────────────────────
const KIND: Record<SchedItem["kind"], string> = { agent: "An agent does it", script: "A script", timer: "The computer's own timer", command: "A command", loop: "Part of this OS" };
const markClass = (i: SchedItem) => (i.health === "failing" ? "failing" : "");
function Face({ i }: { i: { source: string; profile: string | null; agent: string } }) {
  if (i.source === "hermes" && i.profile) return <Portrait id={agentId(i.profile)} name={i.agent} size="sm" />;
  return <span className="sc-face">{i.source === "os" ? <Cog size={14} /> : <Timer size={14} />}</span>;
}
/** When it runs next, or why it won't. */
function nextText(i: SchedItem, now: number) {
  if (i.state === "paused") return "Paused";
  if (i.state === "disabled") return "Off";
  if (i.state === "done") return "Finished";
  if (i.late) return `Late, was due ${when(i.nextRunAt)}`;
  // Hermes ticks once a minute, so a next run a few seconds past is simply due, not late
  return !i.nextRunAt ? "Not set" : Date.parse(i.nextRunAt) <= now ? "Due now" : when(i.nextRunAt);
}
/** What's wrong with it, or that it won't run: a row says the first, its panel all of them. */
function wrongs(i: SchedItem) {
  const out: { word: string; tone: "alert" | "" }[] = [];
  if (i.health === "failing") out.push({ word: "Failing", tone: "alert" });
  if (i.late) out.push({ word: "Late", tone: "alert" });
  if (i.deliveryError) out.push({ word: "Answer not sent", tone: "alert" });
  if (i.state === "paused") out.push({ word: "Paused", tone: "" });
  if (i.state === "disabled") out.push({ word: "Off", tone: "" });
  if (i.state === "done") out.push({ word: "Finished", tone: "" });
  if (i.health === "warn") out.push({ word: "Partly done", tone: "" });
  return out;
}

// ── filters ──────────────────────────────────────────────
type Filter = { q: string; src: string; agent: string; state: "" | "active" | "paused" | "failing" | "delivery" | "late" };
const STATE_TEST: Record<Exclude<Filter["state"], "">, (i: SchedItem) => boolean> = {
  active: (i) => i.state === "active", paused: (i) => i.state === "paused" || i.state === "disabled",
  failing: (i) => i.health === "failing", delivery: (i) => !!i.deliveryError, late: (i) => i.late,
};
function matches(i: SchedItem, f: Filter) {
  if (f.src && i.source !== f.src) return false;
  if (f.agent && whose(i) !== f.agent) return false;
  if (f.state && !STATE_TEST[f.state](i)) return false;
  const q = f.q.trim().toLowerCase();
  if (!q) return true;
  const hay = [i.name, whose(i), i.agent, i.id, i.schedule.human, i.schedule.text, i.prompt, i.script, i.model, ...i.deliver.map((d) => d.label)].join(" ").toLowerCase();
  return q.split(/\s+/).every((w) => hay.includes(w));
}

// ── timeline ─────────────────────────────────────────────
type Entry = { item: SchedItem; t: number; past: boolean };
type Tip = { x: number; y: number; t: number; entries: Entry[]; pinned: boolean };

function ticks(t0: number, t1: number, span: "day" | "week", phone: boolean) {
  const out: { t: number; label: string; major: boolean }[] = [];
  const d = new Date(t0);
  if (span === "day") {
    const every = phone ? 6 : 3;
    d.setMinutes(0, 0, 0); d.setHours(d.getHours() + 1);
    for (; +d <= t1; d.setHours(d.getHours() + 1)) {
      if (d.getHours() % every) continue;
      const midnight = d.getHours() === 0;
      out.push({ t: +d, major: midnight, label: midnight ? d.toLocaleDateString("en-US", { weekday: "short" }) : d.toLocaleTimeString("en-US", { hour: "numeric" }).replace(" ", "").toLowerCase() });
    }
  } else {
    d.setHours(24, 0, 0, 0);
    for (; +d <= t1; d.setDate(d.getDate() + 1)) out.push({ t: +d, major: true, label: `${d.toLocaleDateString("en-US", { weekday: phone ? "narrow" : "short" })}${phone ? "" : ` ${d.getDate()}`}` });
  }
  return out;
}

function Timeline({ items, now, span, onOpen }: { items: SchedItem[]; now: number; span: "day" | "week"; onOpen: (i: SchedItem) => void }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(800);
  const [tip, setTip] = useState<Tip | null>(null);
  const phone = usePhone();
  useLayoutEffect(() => {
    if (!wrap.current) return;
    setW(Math.max(280, wrap.current.clientWidth)); // now: a hidden tab gets no observer callback until it's shown
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, Math.round(e.contentRect.width))));
    ro.observe(wrap.current);
    return () => ro.disconnect();
  }, []);
  useEffect(() => setTip(null), [span]);
  useEffect(() => {
    if (!tip?.pinned) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") setTip(null); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [tip?.pinned]);

  const L = phone ? 84 : 158, R = 12, ROW = 30, TOP = 22;
  const t0 = now - (span === "day" ? 2 * H : 12 * H), t1 = now + (span === "day" ? DAY : 7 * DAY);
  const iw = Math.max(60, w - L - R);
  const x = (t: number) => L + ((t - t0) / (t1 - t0)) * iw;
  const tAt = (px: number) => t0 + ((px - L) / iw) * (t1 - t0);
  const dense = (4 * (t1 - t0)) / iw; // runs closer than 4 px read as a band, not marks
  const rows = useMemo(() => {
    const by = new Map<string, SchedItem[]>();
    for (const i of items) by.set(whose(i), [...(by.get(whose(i)) ?? []), i]);
    return [...by.entries()].map(([agent, list]) => {
      const marks: Entry[] = [], bands: { from: number; to: number; item: SchedItem }[] = [];
      for (const i of list) {
        const last = Date.parse(i.lastRunAt ?? "");
        if (last >= t0 && last <= now) marks.push({ item: i, t: last, past: true });
        const up = runsUntil(i, t1).filter((t) => t > now && t <= t1);
        if (!up.length) continue;
        if (i.everyMs && i.everyMs < dense) bands.push({ item: i, from: Math.max(now, up[0] - i.everyMs), to: i.upcomingCut ? t1 : up.at(-1)! });
        else for (const t of up) marks.push({ item: i, t, past: false });
      }
      return { agent, marks, bands };
    });
  }, [items, t0, t1, dense, now]);
  const tk = ticks(t0, t1, span, phone);
  const height = TOP + rows.length * ROW + 4;

  const hit = (mx: number, my: number, pinned: boolean): Tip | null => {
    const r = Math.floor((my - TOP) / ROW), row = rows[r];
    if (!row || mx < L - 4) return null;
    const near = new Map<string, Entry>();
    for (const m of row.marks) {
      const dx = Math.abs(x(m.t) - mx);
      if (dx > (phone ? 9 : 5)) continue;
      const k = keyOf(m.item), had = near.get(k);
      if (!had || Math.abs(x(had.t) - mx) > dx) near.set(k, m);
    }
    for (const b of row.bands) if (mx >= x(b.from) - 3 && mx <= x(b.to) + 3 && !near.has(keyOf(b.item))) near.set(keyOf(b.item), { item: b.item, t: Math.min(Math.max(tAt(mx), b.from), b.to), past: false });
    const entries = [...near.values()].sort((a, b) => a.t - b.t);
    return entries.length ? { x: mx, y: TOP + r * ROW + ROW, t: entries[0].t, entries, pinned } : null;
  };
  const local = (e: React.MouseEvent) => { const b = (e.currentTarget as SVGElement).getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top] as const; };

  return (
    <div className="viz sc-timeline" ref={wrap} onMouseLeave={() => setTip((t) => (t?.pinned ? t : null))}>
      <svg width={w} height={height} role="img" aria-label={`Scheduled runs, ${span === "day" ? "the next 24 hours" : "the next 7 days"}`}
        onMouseMove={(e) => { if (!tip?.pinned && !phone) { const [mx, my] = local(e); setTip(hit(mx, my, false)); } }}
        onClick={(e) => {
          const [mx, my] = local(e), h = hit(mx, my, true);
          if (h && h.entries.length === 1 && !phone) { onOpen(h.entries[0].item); setTip(null); }
          else setTip(h);
        }}>
        <rect x={L} y={TOP} width={Math.max(0, x(now) - L)} height={rows.length * ROW} className="sc-past" />
        {tk.map((k) => (
          <g key={k.t}>
            <line x1={x(k.t)} x2={x(k.t)} y1={TOP - 4} y2={height - 4} className={k.major ? "viz-grid sc-major" : "viz-grid"} />
            {Math.abs(x(k.t) - x(now) - 14) > 26 && <text x={x(k.t)} y={12} className="viz-axis" textAnchor="middle">{k.label}</text>}
          </g>
        ))}
        {rows.map((r, n) => {
          const y = TOP + n * ROW;
          return (
            <g key={r.agent}>
              <line x1={0} x2={w} y1={y + ROW} y2={y + ROW} className="viz-grid" />
              <text x={0} y={y + ROW / 2 + 4} className="sc-row-label">{phone && r.agent.length > 11 ? `${r.agent.slice(0, 10)}…` : r.agent}</text>
              {r.bands.map((b, k) => ( // a run every few minutes: a dashed rail
                <line key={keyOf(b.item)} x1={x(b.from)} x2={Math.max(x(b.from) + 2, x(b.to))} y1={y + ROW - 7 - (k % 3) * 5} y2={y + ROW - 7 - (k % 3) * 5}
                  className={`sc-band ${markClass(b.item)}`} />
              ))}
              {r.marks.map((m, k) => (
                <rect key={k} x={x(m.t) - 1} y={y + 5} width={2.5} height={ROW - 12 - Math.min(r.bands.length, 3) * 5} className={`sc-mark ${markClass(m.item)} ${m.past ? "past" : ""}`} />
              ))}
            </g>
          );
        })}
        <line x1={x(now)} x2={x(now)} y1={TOP - 6} y2={height - 2} className="sc-now" />
        <text x={x(now) + 4} y={TOP - 8} className="sc-now-label">Now</text>
        {tip && <line x1={tip.x} x2={tip.x} y1={TOP} y2={height - 4} className="viz-cross" />}
      </svg>
      {tip && (
        <div className={`viz-tip sc-tip ${tip.pinned ? "pinned" : ""}`} style={{ left: Math.max(4, Math.min(tip.x + 12, w - 268)), top: Math.min(tip.y + 4, height + 4) }}>
          <div className="viz-tip-head">{new Date(tip.t).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}</div>
          {tip.entries.slice(0, 6).map((e) => (
            <button key={keyOf(e.item)} className="sc-tip-row" onClick={() => { onOpen(e.item); setTip(null); }}>
              <span className="ellipsis">{e.item.name}</span>
              <small>{e.past ? "Ran " : ""}{new Date(e.t).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}{e.past ? "" : ` · ${e.item.schedule.human}`}</small>
            </button>
          ))}
          {tip.entries.length > 6 && <div className="dim small">And {tip.entries.length - 6} more</div>}
          {tip.pinned && <IconButton className="sc-tip-x" label="Close" onClick={() => setTip(null)} icon={<X size={12} />} />}
        </div>
      )}
    </div>
  );
}

// ── list ─────────────────────────────────────────────────
const FOLD_KEY = "bwos.schedules.folded";
function useFolds() {
  const [f, set] = useState<Record<string, boolean>>(() => { try { return JSON.parse(localStorage.getItem(FOLD_KEY) ?? "{}"); } catch { return {}; } });
  const toggle = (k: string, def: boolean) => { const n = { ...f, [k]: !(f[k] ?? def) }; set(n); try { localStorage.setItem(FOLD_KEY, JSON.stringify(n)); } catch {} };
  return [f, toggle] as const;
}

function Row({ i, now, on, onOpen }: { i: SchedItem; now: number; on: boolean; onOpen: () => void }) {
  const wrong = wrongs(i)[0];
  return (
    <button type="button" className={`list-row sc-row ${on ? "on" : ""} ${i.state !== "active" ? "off" : ""}`} onClick={onOpen} title={i.lastRunAt ? `Last ran ${when(i.lastRunAt)}` : "Hasn't run yet"}>
      <span className="list-row-main">
        <span className="list-row-title">{i.name}</span>
        <span className="list-row-meta">{i.schedule.human}</span>
      </span>
      {wrong ? <span className={`need-state ${wrong.tone}`}>{wrong.word}</span> : <span className="sc-next num">{nextText(i, now)}</span>}
    </button>
  );
}

// ── the job, its targets and its runs ────────────────────
function Job({ i, now, onClose, acts, desk }: { i: SchedItem; now: number; onClose: () => void; acts: JobAct; desk: boolean }) {
  const { s } = useStore();
  const [runs, setRuns] = useState<{ runs: SchedRun[]; total: number; note: string | null } | null>(null);
  const [runsErr, setRunsErr] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [doc, setDoc] = useState<SchedRunDoc | null>(null);
  const [docErr, setDocErr] = useState<string | null>(null);
  const [full, setFull] = useState(false);
  const [fold, setFold] = useState<"" | "next" | "details">("");
  const base = `/os/api/schedules/${i.source}/${encodeURIComponent(i.id)}/runs`;
  useEffect(() => {
    setRuns(null); setRunsErr(null); setOpen(null); setFold("");
    if (s.demo) { setRuns({ runs: [], total: 0, note: "Sample data keeps no runs." }); return; }
    let live = true;
    api<typeof runs>(base).then((r) => live && setRuns(r)).catch((e) => live && setRunsErr(e.message));
    return () => { live = false; };
  }, [base, s.demo]);
  useEffect(() => {
    setDoc(null); setDocErr(null); setFull(false);
    if (!open) return;
    let live = true;
    api<SchedRunDoc>(`${base}?file=${encodeURIComponent(open)}`).then((r) => live && setDoc(r)).catch((e) => live && setDocErr(e.message));
    return () => { live = false; };
  }, [open, base]);
  const next = i.upcoming.slice(0, 6);
  const kv = (label: string, v: ReactNode) => (v === null || v === undefined || v === "" || v === false ? null : <><dt>{label}</dt><dd>{v}</dd></>);
  const list = wrongs(i);
  const shut = () => (open ? setOpen(null) : onClose()); // Escape and the X go back from a run first

  return (
    <SidePanel className="sc-panel" label={i.name} onClose={shut} title={open ? undefined : i.name}
      actions={open ? <Button kind="ghost" icon={<ArrowLeft size={14} />} onClick={() => setOpen(null)}>{i.name}</Button> : undefined}>
      {open ? (
        <div className="sc-body">
          <div className="sc-run-head">
            <span className="sc-run-when">{doc?.ranAt ? when(doc.ranAt) : "This run"}</span>
            {doc?.status === "failed" && <span className="need-state alert">Failed</span>}
            {doc?.response && <Seg label="What to show" value={full ? "full" : "answer"} onChange={(v) => setFull(v === "full")} options={[{ id: "answer", label: "Answer" }, { id: "full", label: "Whole run" }]} />}
          </div>
          {docErr && <div className="banner alert">{docErr}</div>}
          {!doc && !docErr && <Loading label="Opening…" />}
          {doc?.truncated && <div className="banner">This run is {bytes(doc.size)}. The first {bytes(doc.cap)} are shown.</div>}
          {doc && <Markdown source={full || !doc.response ? doc.markdown : doc.response} />}
        </div>
      ) : (
        <div className="sc-body">
          <p className="sc-line">{whose(i)} · {i.schedule.human}</p>
          {i.lastError && <div className="banner alert sc-err"><div><b>{i.failureStreak > 1 ? `Failed the last ${i.failureStreak} times` : "The last run failed"}</b><pre>{i.lastError}</pre></div></div>}
          {i.deliveryError && <div className="banner alert sc-err"><div><b>Its answer couldn't be sent</b><pre>{i.deliveryError}</pre></div></div>}
          {i.late && <div className="banner alert">Its next run was due {when(i.nextRunAt)} and hasn't happened. The scheduler may have stopped.</div>}
          {i.state === "paused" && <div className="banner">Paused{i.pausedAt ? ` ${when(i.pausedAt)}` : ""}{i.pausedReason ? `: ${i.pausedReason}` : "."}</div>}
          {i.source === "hermes" && <JobButtons i={i} acts={acts} desk={desk} />}

          <dl className="kv sc-kv">
            {i.state === "active" ? kv("Next", nextText(i, now)) : list.some((w) => w.word === "Paused") ? null : kv("Next", nextText(i, now))}
            {kv("Last", i.lastRunAt ? <>{when(i.lastRunAt)}{i.health === "failing" ? ", failed" : i.health === "warn" ? ", partly done" : ""}</> : "Hasn't run yet")}
            {kv("Goes to", i.deliver.length > 0 && i.deliver.map((t, n) => <Dest key={n} t={t} />))}
            {kv("If it fails", i.onFailure.length > 0 && i.onFailure.map((t, n) => <Dest key={n} t={t} />))}
            {kv("Note", i.note)}
          </dl>

          {i.prompt && <section><Sec level={3} label="What It Does" /><p className="sc-prompt">{i.prompt}</p></section>}

          <section>
            <Sec level={3} label="Past Runs" />
            {runsErr && <div className="banner alert">{runsErr}</div>}
            {!runs && !runsErr && <Loading label="Loading the runs…" />}
            {runs?.note && <p className="sc-quiet">{runs.note}</p>}
            {runs && !runs.note && !runs.runs.length && <p className="sc-quiet">No runs kept yet.</p>}
            {!!runs?.runs.length && <div className="panel">{runs.runs.map((r) => (
              <button key={r.file} type="button" className="list-row" onClick={() => setOpen(r.file)}>
                <span className="list-row-main">
                  <span className="list-row-title">{r.ranAt ? when(r.ranAt) : "A run"}</span>
                  <span className="list-row-meta ellipsis">{r.summary ?? (r.status === "silent" ? "Nothing to report" : r.status === "empty" ? "No answer" : "")}</span>
                </span>
                {r.status === "failed" && <span className="need-state alert">Failed</span>}
              </button>
            ))}</div>}
            {runs && runs.total > runs.runs.length && <p className="sc-quiet">The newest {runs.runs.length} of {runs.total}.</p>}
          </section>

          <div className="sc-folds">
            {next.length > 0 && <>
              <FoldButton open={fold === "next"} onToggle={(o) => setFold(o ? "next" : "")} label="Coming up" quiet />
              {fold === "next" && <ul className="sc-next-list num">
                {next.map((t) => <li key={t}>{when(t)}</li>)}
                {i.upcoming.length > next.length && <li className="dim">{i.upcomingCut ? "And on like that all week" : `And ${i.upcoming.length - next.length} more this week`}</li>}
              </ul>}
            </>}
            <FoldButton open={fold === "details"} onToggle={(o) => setFold(o ? "details" : "")} label="Details" quiet />
            {fold === "details" && <dl className="kv sc-kv">
              {kv("Kind", KIND[i.kind])}
              {kv("Set as", <><span className="code">{i.schedule.text}</span>{i.schedule.tz ? ` in ${i.schedule.tz}` : ""}</>)}
              {kv("Runs so far", i.runsDone !== null ? `${i.runsDone.toLocaleString()}${i.runsLimit ? ` of ${i.runsLimit}` : ""}${i.outputs ? `, ${i.outputs} kept` : ""}` : null)}
              {kv("Last answer", i.lastStatus)}
              {kv("Model", i.kind === "agent" ? `${i.model ?? "The agent's own"}${i.provider ? ` through ${i.provider}` : ""}${i.modelNote && i.model ? ` (${i.modelNote})` : ""}` : null)}
              {kv(i.source === "system" ? "Starts" : "Script", i.script && <span className="code">{i.script}</span>)}
              {kv("Skills", i.skills.length ? i.skills.join(", ") : null)}
              {kv("Tools", i.toolsets.length ? i.toolsets.join(", ") : null)}
              {kv("Folder", i.workdir && <span className="code">{i.workdir}</span>)}
              {kv("Sent as", i.deliver.some((t) => t.detail || t.raw) && i.deliver.map((t, n) => <div key={n} className="code">{[t.detail, t.raw].filter(Boolean).join(" · ")}</div>))}
              {kv("Made", i.createdAt ? when(i.createdAt) : null)}
              {kv("ID", <span className="code">{i.id}</span>)}
            </dl>}
          </div>
        </div>
      )}
    </SidePanel>
  );
}
const Dest = ({ t }: { t: SchedTarget }) => <div title={t.detail ?? undefined}>{t.label}</div>;

// ── the page ─────────────────────────────────────────────
// Pause / Resume / Run now / Change Time on an agent's job: Hermes' own commands, run as that agent (server/schedule-actions.ts)
function useJobActs(time: (i: SchedItem) => void): JobAct {
  const { s, d } = useStore();
  const [busy, setBusy] = useState<string | null>(null);
  const act = async (i: SchedItem, action: "pause" | "resume" | "run") => {
    if (action === "run" && !(await confirmBox({ title: `Run ${i.name} now?`, body: `${i.agent} starts it within a minute, and its answer goes where the job sends it.`, yes: "Run now" }))) return;
    setBusy(keyOf(i));
    try {
      await post(`/os/api/schedules/hermes/${encodeURIComponent(i.id)}/${action}`, {});
      toast(d, action === "pause" ? `Paused ${i.name}` : action === "resume" ? `Resumed ${i.name}` : `${i.name} starts within a minute`);
      await fetchSchedules(true);
    } catch (e: any) { toast(d, e.message, true); }
    finally { setBusy(null); }
  };
  return { act: (i, action) => void act(i, action), time, busy, can: !busy && !s.demo };
}
/** (a phone keeps the two it has always had, in their order) */
function JobButtons({ i, acts, desk }: { i: SchedItem; acts: JobAct; desk: boolean }) {
  const run = <Button icon={<Zap size={14} />} disabled={!acts.can || i.state !== "active"} onClick={() => acts.act(i, "run")} title="Run it once now. Its schedule stays as it is.">Run now</Button>;
  const pause = i.state === "paused"
    ? <Button icon={<Play size={14} />} disabled={!acts.can} onClick={() => acts.act(i, "resume")}>Resume</Button>
    : <Button icon={<Pause size={14} />} disabled={!acts.can || i.state !== "active"} onClick={() => acts.act(i, "pause")}>Pause</Button>;
  return <div className="sc-job-acts">{desk ? <>{run}<Button icon={<Clock size={14} />} disabled={!acts.can || i.state === "done"} onClick={() => acts.time(i)}>Change time</Button>{pause}</> : <>{pause}{run}</>}</div>;
}

/** Another time for a job: what it does and where its answer goes stay as they are. */
function ChangeTime({ i, onDone }: { i: SchedItem; onDone: () => void }) {
  const { d } = useStore();
  const [first] = useState<When>(() => whenOf(i, TZ) ?? { kind: "own", text: i.schedule.text });
  const [w, setW] = useState(first);
  const [busy, setBusy] = useState(false);
  const [bad, setBad] = useState<string | null>(null);
  const schedule = scheduleOf(w), changed = !!schedule && schedule !== scheduleOf(first); // (nothing changed: nothing to save, and a job kept on another clock stays on it)
  const save = async () => {
    setBusy(true); setBad(null);
    try {
      // (a line somebody typed stays on the clock the job is kept on; days and a time are this browser's)
      await post(`/os/api/schedules/hermes/${encodeURIComponent(i.id)}/time`, { schedule, timezone: (w.kind === "own" && i.schedule.tz) || TZ });
      toast(d, `${i.name} now runs ${w.kind === "own" ? "at its new time" : whenWords(w)}`);
      await fetchSchedules(true);
      onDone();
    } catch (e: any) { setBad(e.message); }
    finally { setBusy(false); }
  };
  return (
    <Dialog title="Change Time" onClose={onDone} busy={busy}
      footer={<><Button onClick={onDone}>Cancel</Button><Button kind="primary" disabled={busy || !changed} onClick={save}>{busy ? "Saving…" : "Save"}</Button></>}>
      <div className="sc-new">
        <p className="sc-time-now"><b>{i.name}</b><span>Now: {i.schedule.human}</span></p>
        <WhenPick value={w} onChange={setW} zone={i.schedule.tz ?? TZ} />
        {first.kind === "days" && i.schedule.tz !== TZ && w.kind === "days" && <p className="muted">This job runs on another time zone's clock{i.schedule.tz ? ` (${i.schedule.tz.replace(/_/g, " ")})` : ""}. A new time here puts it on yours.</p>}
        {bad && <div className="banner alert" role="alert">Couldn't change it: {bad}</div>}
      </div>
    </Dialog>
  );
}

// A new scheduled job for an agent (hermes cron create, as that agent): what to do, when, and where its answer goes. A
// phone picks the time from a short list; a computer sets the days and the time (when-pick.tsx).
const WHEN_PICKS: [string, string][] = [["Every morning, 8 AM", "0 8 * * *"], ["Weekdays, 9 AM", "0 9 * * 1-5"], ["Every Monday, 9 AM", "0 9 * * 1"], ["Every hour", "every 1h"], ["Every 30 minutes", "every 30m"]];
function NewSchedule({ onDone, desk }: { onDone: () => void; desk: boolean }) {
  const { d } = useStore();
  const [profile, setProfile] = useState(INSTANCE.profiles[0]?.id ?? "");
  const [name, setName] = useState("");
  const [w, setW] = useState<When>({ kind: "days", days: [0, 1, 2, 3, 4, 5, 6], time: "08:00" });
  const [pick, setPick] = useState("0 8 * * *"); // (a phone's; "" = in their own words)
  const [own, setOwn] = useState("");
  const [prompt, setPrompt] = useState("");
  const [deliver, setDeliver] = useState<"local" | "discord">("local");
  const [busy, setBusy] = useState(false);
  const [bad, setBad] = useState<string | null>(null); // said in here: a toast would be behind this box
  const schedule = desk ? scheduleOf(w) : pick || own.trim();
  const save = async () => {
    setBusy(true); setBad(null);
    try {
      await post("/os/api/schedules/new", { profile, name, schedule, prompt, deliver, timezone: TZ });
      toast(d, `Scheduled "${name}" for ${INSTANCE.profiles.find((p) => p.id === profile)?.name ?? "the agent"}`);
      await fetchSchedules(true);
      onDone();
    } catch (e: any) { setBad(e.message); }
    finally { setBusy(false); }
  };
  return (
    <Dialog title="New Schedule" onClose={onDone} busy={busy}
      footer={<><Button onClick={onDone}>Cancel</Button><Button kind="primary" disabled={busy || !name.trim() || !prompt.trim() || !schedule} onClick={save}>{busy ? "Scheduling…" : "Schedule it"}</Button></>}>
      <div className="sc-new">
        <Field label="Who does it"><select className="select" value={profile} onChange={(e) => setProfile(e.target.value)}>{INSTANCE.profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
        <Field label="Name"><input className="input" value={name} maxLength={80} placeholder="Monday money check" onChange={(e) => setName(e.target.value)} /></Field>
        {desk ? <WhenPick value={w} onChange={setW} zone={TZ} /> : <>
          <Field label="When" hint={pick ? "In your time zone." : 'In your time zone. "every 2h", or a cron line like "0 8 * * *".'}>
            <select className="select" value={pick} onChange={(e) => setPick(e.target.value)}>
              {WHEN_PICKS.map(([label, v]) => <option key={v} value={v}>{label}</option>)}
              <option value="">Another time…</option>
            </select>
          </Field>
          {!pick && <Field label="Your own time"><input className="input" value={own} autoFocus placeholder="every 2h" onChange={(e) => setOwn(e.target.value)} /></Field>}
        </>}
        <Field label="What to do" hint="The whole job, the way you'd tell the agent."><textarea className="textarea" rows={4} maxLength={4000} value={prompt} placeholder="Check this week's bills against the budget and tell me anything that looks off. Don't pay or change anything." onChange={(e) => setPrompt(e.target.value)} /></Field>
        <Field label="Its answer goes to"><select className="select" value={deliver} onChange={(e) => setDeliver(e.target.value as "local" | "discord")}><option value="local">Here, with each run</option><option value="discord">Discord, the agent's own channel</option></select></Field>
        {bad && <div className="banner alert" role="alert">Couldn't schedule it: {bad}</div>}
      </div>
    </Dialog>
  );
}

const STATE_WORD: Record<Exclude<Filter["state"], "">, string> = { active: "Running", failing: "Failing", late: "Late", delivery: "Answer not sent", paused: "Paused or off" };
const SRC_WORD: Record<string, string> = { hermes: "Agents' jobs", os: "This OS", system: "The computer's timers" };

export function SchedulesMain({ desk = false }: { /** Crew's own tab on a computer: it opens on the day, and New Chat has the page's one yellow button */ desk?: boolean }) {
  const { s, d } = useStore();
  const { data, error } = useSchedules(true);
  const [f, setF] = useState<Filter>({ q: "", src: "", agent: "", state: "" });
  const [span, setSpan] = useState<"day" | "week">("day");
  const [sel, setSel] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [timing, setTiming] = useState<string | null>(null);
  const [day, setDay] = useState(desk);
  const acts = useJobActs((i) => setTiming(keyOf(i)));
  const [about, setAbout] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [folds, toggleFold] = useFolds();
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []);
  useEffect(() => setNow(Date.now()), [data]);
  // a notification about a job ("?crew=schedules&job=hermes/default.<id>") opens its panel
  useEffect(() => { if (s.schedFocus) setSel(s.schedFocus.key); }, [s.schedFocus?.nonce]);

  const items = data?.items ?? [];
  const shown = items.filter((i) => matches(i, f));
  const agents = [...new Set(items.map(whose))];
  const groups = agents.map((a) => ({ agent: a, rows: shown.filter((i) => whose(i) === a) })).filter((g) => g.rows.length);
  const count = (st: Exclude<Filter["state"], "">) => items.filter(STATE_TEST[st]).length;
  const current = items.find((i) => keyOf(i) === sel) ?? null, changing = items.find((i) => keyOf(i) === timing) ?? null;
  const left = day ? dayPlan(items, now).today.length : 0;
  const set = (p: Partial<Filter>) => setF((x) => ({ ...x, ...p }));
  const reload = async () => {
    if (s.demo) return;
    setBusy(true);
    await fetchSchedules(true);
    setBusy(false);
    if (shared.error) toast(d, shared.error, true); else toast(d, `Checked ${plural(shared.data?.items.length ?? 0, "schedule")}`);
  };
  const stores = data?.sources.find((x) => x.id === "hermes")?.stores ?? [];
  const others = data?.sources.filter((x) => x.id !== "hermes") ?? [];
  // an agent's jobs that couldn't be read are worth a warning; the computer's own timers, only a line at the end (some computers have none)
  const broken = [...stores.filter((x) => x.error).map((x) => ({ words: `${x.agent}'s jobs couldn't be read, so they may be missing here.`, why: x.error! })),
    ...(data?.sources ?? []).filter((x) => x.id === "hermes" && x.error).map((x) => ({ words: "Your agents' jobs couldn't be read, so they may be missing here.", why: x.error! }))];
  const on = [f.state && STATE_WORD[f.state], f.src && SRC_WORD[f.src], f.agent].filter(Boolean).join(", ");
  const sources = [...new Set(items.map((i) => i.source))];
  // one filter: what's wrong first (only what there is), then whose
  const filters = (): MenuItem[] => [
    { label: "Everything", on: !on, onClick: () => set({ state: "", src: "", agent: "" }) },
    "sep",
    ...(Object.keys(STATE_WORD) as Exclude<Filter["state"], "">[]).filter((k) => count(k) || f.state === k)
      .map((k): MenuItem => ({ label: STATE_WORD[k], hint: String(count(k)), on: f.state === k, onClick: () => set({ state: f.state === k ? "" : k }) })),
    ...(sources.length > 1 ? ["sep" as const, ...sources.map((x): MenuItem => ({ label: SRC_WORD[x] ?? x, on: f.src === x, onClick: () => set({ src: f.src === x ? "" : x, agent: "" }) }))] : []),
    ...(agents.length > 1 ? ["sep" as const, ...agents.filter((a) => !f.src || items.some((i) => whose(i) === a && i.source === f.src))
      .map((a): MenuItem => ({ label: a, on: f.agent === a, onClick: () => set({ agent: f.agent === a ? "" : a }) }))] : []),
  ];

  return (
    <div className={`page ${day ? "narrow" : "wide"} sc-page ${desk ? "desk" : ""}`}>
      <PageHead title={!day ? "Schedules" : !data ? "Today" : left ? `${left} More Today` : "Nothing More Today"}
        help="Everything that runs on its own: when it runs next, how the last run went, and where its answer goes. You can run, pause, add or change the time of an agent's jobs. The rest is only to look at."
        actions={<>
          {desk && items.length > 0 && <Seg label="What to show" value={day ? "day" : "all"} onChange={(v) => setDay(v === "day")} options={[{ id: "day", label: "Today" }, { id: "all", label: "All" }]} />}
          {INSTANCE.profiles.length > 0 && <Button kind={desk ? "default" : "primary"} icon={<Plus size={14} />} disabled={s.demo || adding || !data} onClick={() => setAdding(true)}>New Schedule</Button>}
          <Menu label="More for Schedules" align="end" items={[{ label: busy ? "Checking…" : "Check again now", hint: data?.fetchedAt ? `checked ${ago(data.fetchedAt, now)}` : undefined, disabled: busy || s.demo, onClick: reload }]} />
        </>} />
      {adding && <NewSchedule desk={desk} onDone={() => setAdding(false)} />}

      {(error || data?.error) && <div className="banner alert sc-err" role="alert"><span className="grow">Couldn't read the schedules: {error ?? data?.error}</span><Button size="sm" onClick={() => void fetchSchedules(true)}>Try again</Button></div>}
      {broken.map((b) => <div key={b.words} className="banner alert" role="alert" title={b.why}>{b.words}</div>)}
      {!data && !error && <Loading label="Reading schedules…" />}

      {data && !items.length && <Empty title="Nothing runs on its own yet">Give an agent a job, and when to do it.</Empty>}
      {data && items.length > 0 && day && <DayView items={items} now={now} acts={acts} onOpen={(i) => setSel(keyOf(i))} onAll={(failing) => { setDay(false); if (failing) setF({ q: "", src: "", agent: "", state: "failing" }); }} />}
      {data && items.length > 0 && !day && (
        <>
          <div className="sc-find">
            <label className="search-field sc-search">
              <Search size={14} aria-hidden />
              <input className="input" type="search" value={f.q} onChange={(e) => set({ q: e.target.value })} placeholder="Search" title="Names, agents, channels and scripts" aria-label="Search schedules" spellCheck={false} />
            </label>
            <Menu label="Filter" icon={<ListFilter size={14} />} align="end" pressed={!!on} text={on || "Filter"} items={filters} />
          </div>

          <Sec label={span === "day" ? "Next 24 Hours" : "Next 7 Days"} help="Each mark is one run. A dashed line runs every few minutes. Red means its last run failed. Pick a mark to see the job."
            right={<Seg label="How far ahead" value={span} onChange={setSpan} options={[{ id: "day", label: "24 hours" }, { id: "week", label: "7 days" }]} />} />
          <div className="panel sc-timeline-panel">
            {shown.some((i) => i.upcoming.length || i.lastRunAt)
              ? <Timeline items={shown} now={now} span={span} onOpen={(i) => setSel(keyOf(i))} />
              : <p className="sc-quiet">Nothing to show here for that time.</p>}
          </div>

          {!groups.length && <Empty title="No matches" action={<Button onClick={() => setF({ q: "", src: "", agent: "", state: "" })}>Show everything</Button>} />}
          {groups.map((g) => {
            const def = g.rows[0].source === "system"; // system timers start folded: they're the computer's housekeeping
            const folded = !f.q && !on && (folds[g.agent] ?? def);
            // (what's wrong with a folded group's jobs is said on its name: not only the failing ones)
            const bad = g.rows.filter((i) => wrongs(i).some((w) => w.tone === "alert")), failing = bad.every((i) => i.health === "failing");
            return (
              <section key={g.agent} className="sc-group">
                <Sec label={<span className="sc-who"><Face i={g.rows[0]} />{g.rows[0].source === "system" ? "Computer" : g.agent}</span>} open={!folded} onToggle={() => toggleFold(g.agent, def)}
                  right={folded ? bad.length ? <span className="need-state alert">{bad.length} {failing ? "failing" : bad.length === 1 ? "has a problem" : "have a problem"}</span> : <span className="sc-quiet num">{g.rows.length}</span> : undefined} />
                {!folded && <div className="panel">{g.rows.map((i) => <Row key={keyOf(i)} i={i} now={now} on={sel === keyOf(i)} onOpen={() => setSel(keyOf(i))} />)}</div>}
              </section>
            );
          })}

          <div className="sc-about">
            {others.filter((x) => x.error).map((x) => <p key={x.id} className="sc-quiet" title={x.error!}>{SRC_WORD[x.id] ?? x.label} can't be read here.</p>)}
            <FoldButton open={about} onToggle={setAbout} label="Where these come from" quiet />
            {about && <ul className="sc-quiet">
              {stores.map((st) => <li key={st.store}>{st.agent}: {plural(st.jobs, "job")}, with times read in {st.tzLabel}{st.tzSet ? "" : ", the server's time zone"}</li>)}
              {others.filter((x) => !x.error).map((x) => <li key={x.id}>{SRC_WORD[x.id] ?? x.label}: {x.count}</li>)}
              {(data.tzLabel || data.tz) && <li>Times on this page are in {data.tzLabel || data.tz}</li>}
            </ul>}
          </div>
        </>
      )}
      {current && <Job i={current} now={now} acts={acts} desk={desk} onClose={() => setSel(null)} />}
      {changing && <ChangeTime i={changing} onDone={() => setTiming(null)} />}
    </div>
  );
}
