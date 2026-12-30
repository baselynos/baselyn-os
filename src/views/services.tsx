// Sites directory (Web view): every self-hosted app in this OS's sites file (config sites), grouped by machine,
// with a Public · HTTPS folder and a live up/down check run from the host.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ArrowUpRight, Copy, Globe, House, RefreshCw, Search } from "lucide-react";
import { toast, useStore } from "../lib/store";
import { api } from "../lib/api";
import { ago } from "../lib/format";
import { demoServices } from "../lib/demo";
import { openInWeb } from "../lib/remoteBrowser";
import { Button, copyText, Empty, Loading, Menu, PageHead, Sec } from "../components/ui";
import { openMenu, type MenuItem } from "../components/ContextMenu";
import "./services.css";

type Check = { up: boolean; code: number | null; ms: number; error?: string } | null;
type Svc = { name: string; desc?: string; url?: string; public?: string; alt?: string; probe?: string; tags?: string[]; hint?: string; lan: Check; web: Check };
type Group = { id: string; name: string; host?: string; note?: string; services: Svc[] };
type Data = { checkedAt: string; groups: Group[]; vps?: boolean }; // vps: this OS reads an Edge VPS's traffic

// One shared poll for the side panel and the directory (checks are cached server-side for a minute).
let data: Data | null = null;
let error: string | null = null;
let loading = false;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
let version = 0;
async function load(fresh = false) {
  loading = true; version++; emit();
  try { data = await api<Data>(`/os/api/services${fresh ? "?fresh=1" : ""}`); error = null; }
  catch (e: any) { error = e.message; }
  loading = false; version++; emit();
}
let timer: ReturnType<typeof setInterval> | null = null;
function subscribe(f: () => void) {
  subs.add(f);
  if (subs.size === 1) { if (!data) load(); timer = setInterval(() => load(), 60_000); }
  return () => { subs.delete(f); if (!subs.size && timer) { clearInterval(timer); timer = null; } };
}

function useServices() {
  const { s } = useStore();
  useSyncExternalStore(subscribe, () => version);
  if (s.demo) return { data: demoServices as Data, error: null, loading: false, refresh: () => {} };
  return { data, error, loading, refresh: () => load(true) };
}

const PUBLIC = "public";
const down = (v: Svc) => (v.url && v.lan && !v.lan.up) || (v.public && v.web && !v.web.up);
const hostOf = (u: string) => (u.startsWith("/") ? u : u.replace(/^https?:\/\//, "").replace(/\/$/, ""));
// The streamed Chrome runs on the host, so an OS-relative path needs the host's own address.
const forStream = (v: Svc, u: string) => (u.startsWith("/") ? v.probe ?? u : u);

export function SitesFolders() {
  const { s, d } = useStore();
  const { data, loading, refresh } = useServices();
  const groups = data?.groups ?? [];
  const all = groups.flatMap((g) => g.services);
  const pub = all.filter((v) => v.public);
  const row = (id: string, label: string, list: Svc[]) => {
    const bad = list.filter(down).length;
    return (
      <button key={id} className={`row ${s.webMode === "sites" && s.servicesGroup === id ? "selected" : ""}`} onClick={() => d({ type: "servicesGroup", group: id })}>
        <span className="ellipsis">{label}</span>
        {bad > 0 ? <span className="count alert">{bad} down</span> : <span className="count">{list.length}</span>}
      </button>
    );
  };
  return (
    <>
      {row("", "All Sites", all)}
      {pub.length > 0 && row(PUBLIC, "Public", pub)}
      {groups.length > 0 && <div className="side-section"><span className="label">Machines</span></div>}
      {groups.map((g) => row(g.id, g.name, g.services))}
    </>
  );
}

/** How one address answered, in words: for its line in the row's menu. */
const answered = (c: Check) => (!c ? "Not checked yet" : c.up ? `Answering, ${c.ms} ms` : "No answer");

// One site: a dot (green when it answers), its name, its address; a click opens it in the Web view. Its other addresses,
// your own browser and what it's for wait in the row's menu and behind its name. In the Public folder the internet
// address leads; everywhere else the home one does.
function SiteRow({ v, pub }: { v: Svc; pub?: boolean }) {
  const { d } = useStore();
  const main = pub && v.public ? v.public : v.url ?? v.public ?? "";
  const useWeb = !v.url || (pub && !!v.public);
  const c = useWeb ? v.web : v.lan, bad = down(v);
  const copy = async (u: string) => toast(d, (await copyText(new URL(u, location.href).href)) ? "Address copied" : "Couldn't copy");
  const away = (u: string) => void window.open(u, "_blank", "noopener,noreferrer");
  const items: MenuItem[] = [
    { label: "Open in my own browser", icon: <ArrowUpRight size={14} />, onClick: () => away(main) },
    { label: "Copy its address", icon: <Copy size={14} />, onClick: () => void copy(main) },
    ...(v.url && v.public ? ["sep" as const,
      { label: "Open the home address", note: `${hostOf(v.url)} · ${answered(v.lan)}`, icon: <House size={14} />, onClick: () => openInWeb(d, forStream(v, v.url!)) },
      { label: "Open the public address", note: `${hostOf(v.public)} · ${answered(v.web)}`, icon: <Globe size={14} />, onClick: () => openInWeb(d, forStream(v, v.public!)) }] : []),
    ...(v.alt ? [{ label: "Open it directly", note: `${hostOf(v.alt)}, if its name doesn't resolve`, icon: <ArrowUpRight size={14} />, onClick: () => away(v.alt!) }] : []),
  ];
  // the words at the right: only when something's wrong, or it's on its way out
  const tag = (v.tags ?? []).find((t) => t === "retiring" || t === "legacy");
  return (
    <div className="list-row site-row" onContextMenu={(e) => openMenu(e, items, v.name)}>
      <span className={`dot ${bad ? "blocked" : c?.up ? "available" : "offline"}`} title={answered(c)} />
      <div className="list-row-main">
        <button className="site-open" title={v.desc ? `${v.desc}. Opens in the Web view.` : "Opens in the Web view"} onClick={() => openInWeb(d, forStream(v, main))}><span>{v.name}</span><span className="list-row-meta">{hostOf(main)}</span></button>
        {(v.desc || v.hint) && <span className="help">{[v.desc, v.hint, (v.tags ?? []).join(", ")].filter(Boolean).join(". ")}</span>}
      </div>
      {bad ? <span className="site-mark alert">{c && !c.up ? "No answer" : useWeb ? "Home address down" : "Public address down"}</span> : tag && <span className="site-mark">{tag[0].toUpperCase() + tag.slice(1)}</span>}
      <div className="row-acts"><Menu label={`More for ${v.name}`} size="sm" kind="ghost" align="end" items={items} /></div>
    </div>
  );
}

// ── The Edge VPS's traffic (Public · HTTPS; server/vps-traffic.ts) ──
// Every public site goes out through the VPS, and Hetzner bills what it sends against what the plan includes.
type Usage = { rx: number; tx: number };
type Traffic = { on: false } | {
  on: true; name: string; includedGB: number; checkedAt: string; error?: string;
  boot: (Usage & { at: string }) | null; counting: string | null; month: (Usage & { month: string }) | null;
  today: (Usage & { date: string }) | null; days: (Usage & { date: string })[];
};
// decimal units, as Hetzner counts them (1 TB = 1,000 GB)
const size = (n: number) => n >= 1e12 ? `${(n / 1e12).toFixed(2)} TB` : n >= 1e9 ? `${(n / 1e9).toFixed(n >= 1e11 ? 0 : 1)} GB`
  : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : n >= 1e3 ? `${Math.round(n / 1e3)} KB` : `${Math.round(n)} B`;
const DAY = 86_400_000;
// the VPS counts days and months on its own clock, UTC
const utcDay = (d: string, o: Intl.DateTimeFormatOptions) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { ...o, timeZone: "UTC" });
const onDay = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const plan = (gb: number) => (gb >= 1000 ? `${+(gb / 1000).toFixed(2)} TB` : `${+gb.toFixed(1)} GB`);

/** The traffic, while `on` (the Public page, out of demo mode). bump: Check now asks the VPS again; opening the page
 *  takes what the server has, at most ten minutes old. null until it's known whether this OS has a VPS. */
function useVpsTraffic(on: boolean, bump: number) {
  const [t, setT] = useState<Traffic | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const asked = useRef(bump);
  useEffect(() => {
    if (!on) return;
    let live = true;
    const load = (fresh: boolean) => api<Traffic>(`/os/api/vps-traffic${fresh ? "?fresh=1" : ""}`)
      .then((x) => { if (live) { setT(x); setErr(null); } }, (e) => { if (live) setErr(e.message); });
    load(asked.current !== bump);
    asked.current = bump;
    const timer = setInterval(() => load(false), 10 * 60_000);
    return () => { live = false; clearInterval(timer); };
  }, [on, bump]);
  return { t: on ? t : null, err: on ? err : null };
}

function VpsTraffic({ t, err }: { t: Traffic | null; err: string | null }) {
  if (err) return <div className="banner alert">Traffic couldn't be read: {err}</div>;
  if (!t) return <Loading label="Reading the traffic…" />;
  if (!t.on) return null;
  const included = t.includedGB * 1e9, m = t.month;
  const pct = m ? (m.tx / included) * 100 : 0;
  const since = t.counting && m && t.counting > `${m.month}-01T00:00:00.000Z` ? t.counting : null; // vnStat started this month
  const up = t.boot ? Date.now() - Date.parse(t.boot.at) : 0;
  const pace = t.boot && up >= DAY ? (t.boot.tx / up) * 30 * DAY : null;
  return (
    <div className="vps-traffic">
      {t.error && <div className="banner">{t.error}</div>}
      <div className="stats">
        {m && (
          <div className={`stat ${pct >= 80 ? "warn" : ""}`}>
            <div className="label">Sent in {utcDay(`${m.month}-15`, { month: "long" })}</div>
            <div className="v">{size(m.tx)}</div>
            <div className={`meter ${pct >= 80 ? "" : "signal"}`} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} aria-label="Share of the included traffic used">
              <i style={{ width: `${Math.min(100, Math.max(pct, m.tx ? 0.5 : 0))}%` }} />
            </div>
            <div className="note">{pct < 1 ? "Under 1%" : `${Math.round(pct)}%`} of the {plan(t.includedGB)} the plan includes{since ? ` · counted since ${onDay(since)}` : ""}</div>
          </div>
        )}
        {pace !== null && (
          <div className="stat">
            <div className="label">At this pace</div>
            <div className="v">{size(pace)}</div>
            <div className="note">A month · {size(t.boot!.tx)} sent since the VPS started {onDay(t.boot!.at)}</div>
          </div>
        )}
        {m && (
          <div className="stat">
            <div className="label">Received in {utcDay(`${m.month}-15`, { month: "long" })}</div>
            <div className="v">{size(m.rx)}</div>
            <div className="note">Free: Hetzner bills only what goes out</div>
          </div>
        )}
        {t.today && (
          <div className="stat">
            <div className="label">Sent today</div>
            <div className="v">{size(t.today.tx)}</div>
            <div className="note">Received {size(t.today.rx)}</div>
          </div>
        )}
      </div>
      {t.days.length > 0 && <SentPerDay days={t.days} />}
    </div>
  );
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(800);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(260, Math.round(e.contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}
function niceStep(v: number) {
  const raw = Math.max(v, 1) / 4, exp = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / exp;
  return Math.max(1, (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * exp);
}
// a column: square at the baseline, 4px rounded top
const colPath = (x: number, y: number, w: number, h: number) => {
  if (h <= 0) return "";
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
};

/** What the VPS sent each day (the billed direction), one column a day. */
function SentPerDay({ days }: { days: (Usage & { date: string })[] }) {
  const [wrap, w] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const H = 180, L = 40, R = 6, T = 24, B = 24;
  const iw = w - L - R, ih = H - T - B;
  const most = Math.max(0, ...days.map((d) => d.tx));
  const [unit, label] = most >= 1e9 ? [1e9, "GB"] : [1e6, "MB"];
  const step = niceStep(most / unit), ymax = Math.max(step, Math.ceil(most / unit / step) * step);
  const slot = iw / Math.max(1, days.length), bw = Math.max(1, Math.min(14, slot - 2)); // a 2px gap between columns
  const y = (v: number) => T + ih - (v / unit / ymax) * ih;
  const ticks = Array.from({ length: Math.round(ymax / step) + 1 }, (_, i) => step * i);
  const every = Math.ceil(days.length / Math.max(2, Math.floor(iw / 70)));
  const hd = hover !== null ? days[hover] : null;
  return (
    <div className="panel panel-body vps-days">
      <div className="muted vps-days-name">Sent each day</div>
      <div className="viz" ref={wrap}>
        <svg width={w} height={H} role="img" aria-label={`Sent per day for the last ${days.length} days: ${size(days.reduce((a, d) => a + d.tx, 0))} in all`}>
          <text x={L - 7} y={T - 9} className="viz-axis" textAnchor="end">{label}</text>
          {ticks.map((v) => (
            <g key={v}>
              <line x1={L} x2={L + iw} y1={T + ih - (v / ymax) * ih} y2={T + ih - (v / ymax) * ih} className="viz-grid" />
              <text x={L - 7} y={T + ih - (v / ymax) * ih + 3.5} className="viz-axis" textAnchor="end">{v}</text>
            </g>
          ))}
          {days.map((d, i) => (
            <path key={d.date} d={colPath(L + slot * i + (slot - bw) / 2, y(d.tx), bw, T + ih - y(d.tx))} className={`vps-col${hover === i ? " hot" : ""}`} />
          ))}
          {days.map((d, i) => (days.length - 1 - i) % every === 0 && (
            <text key={d.date} x={L + slot * i + slot / 2} y={H - 7} className="viz-axis" textAnchor={days.length > 1 && i === days.length - 1 ? "end" : "middle"}>{utcDay(d.date, { month: "short", day: "numeric" })}</text>
          ))}
          {days.map((d, i) => (
            <rect key={d.date} x={L + slot * i} y={T} width={slot} height={ih} fill="transparent" tabIndex={0}
              aria-label={`${utcDay(d.date, { weekday: "short", month: "short", day: "numeric" })}: ${size(d.tx)} sent, ${size(d.rx)} received`}
              onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onMouseLeave={() => setHover(null)} onBlur={() => setHover(null)} />
          ))}
        </svg>
        {hd && (
          <div className="viz-tip" style={{ left: Math.max(4, Math.min(L + slot * hover! + slot + 8, w - 188)), top: 8, width: 180 }}>
            <div className="viz-tip-head">{utcDay(hd.date, { weekday: "short", month: "short", day: "numeric" })}</div>
            <div>Sent<b>{size(hd.tx)}</b></div>
            <div>Received<b>{size(hd.rx)}</b></div>
          </div>
        )}
      </div>
    </div>
  );
}

export function SitesMain() {
  const { s } = useStore();
  const { data, error, loading, refresh } = useServices();
  const [q, setQ] = useState("");
  const [bump, setBump] = useState(0);
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 15_000); return () => clearInterval(t); }, []);

  const groups = data?.groups ?? [];
  const sel = s.servicesGroup;
  // Public · HTTPS opens with the Edge VPS's traffic, when this OS has one (never in demo mode: it's real numbers)
  const vps = sel === PUBLIC && !s.demo && !!data?.vps;
  const traffic = useVpsTraffic(vps, bump);
  const match = (v: Svc) => !q || `${v.name} ${v.desc ?? ""} ${v.url ?? ""} ${v.public ?? ""} ${v.alt ?? ""}`.toLowerCase().includes(q.toLowerCase());

  const sections = useMemo(() => {
    if (sel === PUBLIC) return [{ id: PUBLIC, name: "Public", host: "", services: groups.flatMap((g) => g.services.filter((v) => v.public)) }];
    return groups.filter((g) => !sel || g.id === sel);
  }, [groups, sel]);

  const one = sel === PUBLIC ? sections[0] : sel ? groups.find((g) => g.id === sel) : null;
  const title = one ? one.name : "All Sites";
  const help = sel === PUBLIC
    ? "Everything reachable from the internet. Each app keeps its own login."
    : one ? [(one as Group).note, one.host].filter(Boolean).join(" · ")
    : "Every self-hosted app, by machine. Click one to open it here in the streamed browser; its menu has your own browser and its other addresses.";
  const bad = sections.flatMap((g) => g.services).filter(down).length;
  const shown = sections.map((g) => ({ ...g, services: g.services.filter(match) })).filter((g) => g.services.length);

  return (
    <div className="page wide">
      <PageHead title={title} help={help}
        sub={<>{data ? <>{bad > 0 ? <span className="site-bad">{bad} not answering</span> : "All answering"} · Checked {ago(data.checkedAt)}</> : loading ? "Checking…" : ""}</>}
        actions={<Button onClick={() => { refresh(); if (vps) setBump((n) => n + 1); }} disabled={loading} icon={<RefreshCw size={14} className={loading ? "spin" : ""} />}>Check now</Button>} />
      <label className="search-field site-search"><Search size={14} /><input className="input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a site" aria-label="Find a site" /></label>
      {error && <div className="banner alert svc-err" role="alert"><span className="grow">{error}</span><Button size="sm" onClick={refresh}>Try again</Button></div>}
      {!data && !error && <Loading label="Checking sites…" />}
      {data && !shown.length && (q.trim() || groups.some((g) => g.services.length)
        ? <Empty title="No Match" action={<Button onClick={() => setQ("")}>Clear the search</Button>}>No site matches “{q}”.</Empty>
        : <Empty title="No Sites Yet">List your own sites in a JSON file and point <span className="code">sites</span> at it in the server config (docs/INSTALL.md).</Empty>)}
      {vps && (
        <>
          <Sec label={traffic.t?.on ? `${traffic.t.name} Traffic` : "Traffic"} help={`What your public server sends counts against its plan; what it receives is free. Days are counted in UTC.${traffic.t?.on ? ` Checked ${ago(traffic.t.checkedAt)}.` : ""}`} />
          <VpsTraffic t={traffic.t} err={traffic.err} />
        </>
      )}
      {shown.map((g) => (
        <div key={g.id}>
          {(sections.length > 1 || sel === "" || vps) && <Sec label={vps ? "Public Sites" : g.name} help={[(g as Group).note, g.host].filter(Boolean).join(" · ") || undefined} />}
          <div className="panel">{g.services.map((v) => <SiteRow key={`${g.id}:${v.name}`} v={v} pub={sel === PUBLIC} />)}</div>
        </div>
      ))}
    </div>
  );
}
