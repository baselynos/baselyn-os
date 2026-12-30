import { useEffect, useState } from "react";
import { ArrowDownWideNarrow, ChartNoAxesColumn, Check, ChevronDown, X } from "lucide-react";
import { costBasis, limitReading, tokenBreakdown, usageView, usageSummary, formatUsage, type UsageScope, type UsageChart, type UsageMetric, type UsagePeriod, type UsageSort } from "../lib/usage-chart";
import "./usage-overview.css";

type Summary = ReturnType<typeof usageSummary>;
type Tab = UsageMetric | "Limits";
const periods: UsagePeriod[] = ["24h", "7d", "30d", "90d", "All"];
const tabs: Tab[] = ["Cost", "Tokens", "Limits"];
const scopes: UsageScope[] = ["All", "Only me", "T3", "Hermes"];
const scopeText: Record<UsageScope, string> = {
  All: "Your devices and agents",
  "Only me": "All your devices and local agents",
  T3: "T3's work is also in your devices' numbers, so it's counted on its own here.",
  Hermes: "Local Hermes agents",
};
const range: Record<UsagePeriod, string> = { "24h": "Last 24 hours", "7d": "Last 7 days", "30d": "Last 30 days", "90d": "Last 90 days", All: "All recorded months" };
const palette = ["var(--au-ink)", "var(--au-clay)", "var(--au-sea)", "var(--au-violet)", "var(--au-gold)", "var(--au-blue)"];
const color = (i: number) => palette[i] ?? `hsl(${(i * 137.51) % 360} 55% 54%)`;
const exact = (value: number | null, metric: UsageMetric) => value === null ? "No data" : value.toLocaleString("en-US", metric === "Cost" ?
  { style: "currency", currency: "USD", maximumFractionDigits: 4 } : { maximumFractionDigits: 0 });
const percentage = (value: number | null, total: number | null) => value !== null && total ? value / total * 100 : null;

function Limits({ data }: { data: UsageChart }) {
  const [now, update] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => update(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  const groups = new Map<string, UsageChart["limits"]>();
  for (const limit of data.limits) {
    if (!groups.has(limit.name)) groups.set(limit.name, []);
    groups.get(limit.name)!.push(limit);
  }
  return <section className="au-limits" aria-label="Current limits">
    {!groups.size && <p>No plan limits have been reported yet.</p>}
    {[...groups].map(([name, group]) => <section key={name}>
      <h2>{name}</h2>
      <div className="au-limit-list">
        {group.map((limit, i) => {
          const { left, marker, pace, reset } = limitReading(limit, now);
          const fill = left <= 10 || name === "Claude" ? "var(--au-clay)" : name === "Google" ? "var(--au-blue)" : "var(--au-ink)";
          return <article key={i}>
            <div className="au-pair"><strong>{limit.label === "This week" ? "Weekly" : limit.label}</strong><span>{pace}</span></div>
            <div className="au-remaining"><b>{left}%</b> left</div>
            <div className="au-meter" role="meter" aria-label={name + " " + limit.label + " remaining"}
              aria-valuemin={0} aria-valuemax={100} aria-valuenow={left} style={{ color: fill }}>
              <i style={{ width: left + "%" }} />
              {marker !== null && <span style={{ left: marker + "%" }} />}
            </div>
            <div className="au-pair"><span title={limit.reset ?? undefined}>{reset}</span><span>{Math.round(limit.used)}% used</span></div>
          </article>;
        })}
      </div>
    </section>)}
    {data.limits.some(l => limitReading(l, now).marker !== null) && <p>The line shows how much would be left at an even pace.</p>}
  </section>;
}

// The same series keeps the same color and position in the stack after a sort or visibility change.
function Stacks({ summary, metric, colors, selected, select }: {
  summary: Summary; metric: UsageMetric; colors: Map<string, string>; selected: number | null; select: (i: number | null) => void;
}) {
  const { labels, rows, peak } = summary;
  const order = new Map([...colors.keys()].map((key, i) => [key, i]));
  const visible = rows.filter((r) => !r.hidden).sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  const [hover, setHover] = useState<number | null>(null);
  const totals = labels.map((_, i) => visible.reduce<number | null>((sum, r) => r.values[i] == null ? sum : (sum ?? 0) + r.values[i]!, null));
  const cursor = hover ?? selected;
  return <div className="au-plot" data-density={labels.length > 40 ? "dense" : labels.length > 12 ? "normal" : "sparse"}>
    <div className="au-plot-readout">
      {cursor !== null && labels[cursor] && <span>{labels[cursor]} · {exact(totals[cursor], metric)}{metric === "Tokens" && totals[cursor] !== null ? " tokens" : ""}</span>}
    </div>
    <div className="au-columns" role="group" aria-label="Usage by date" onMouseLeave={() => setHover(null)}>
      {labels.map((date, i) => {
        const values = visible.filter((r) => r.values[i] != null && r.values[i]! > 0);
        const description = [date, exact(totals[i], metric), ...values.map((r) => r.name + " " + exact(r.values[i], metric))].join(" · ");
        return <button key={i} type="button" className="au-column" aria-label={description}
          title={description} aria-pressed={selected === i} data-empty={totals[i] === null}
          onClick={() => select(selected === i ? null : i)} onMouseEnter={() => setHover(i)}
          onFocus={() => setHover(i)} onBlur={() => setHover(null)}
          onKeyDown={(e) => {
            if (e.key === "Escape") { select(null); setHover(null); return; }
            if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
            e.preventDefault();
            const next = e.key === "ArrowRight" ? e.currentTarget.nextElementSibling : e.currentTarget.previousElementSibling;
            if (next instanceof HTMLButtonElement) next.focus();
          }}>
          <span className="au-stack" style={{ height: peak && totals[i] ? (totals[i]! / peak * 100) + "%" : 0 }}>
            {values.map((row) => <i key={row.id} style={{ flexGrow: row.values[i]! / totals[i]! * 100, background: colors.get(row.id) }} />)}
          </span>
        </button>;
      })}
    </div>
    <div className="au-axis" aria-hidden="true">
      <span>{labels[0]}</span>{labels.length >= 7 && <span>{labels[Math.floor(labels.length / 2)]}</span>}{labels.length > 1 && <span>{labels.at(-1)}</span>}
    </div>
  </div>;
}

function TeamWeek({ team, metric, sort }: { team: UsageChart["team"]; metric: UsageMetric; sort: UsageSort }) {
  const rows = team.map((row) => ({ name: row.name, value: metric === "Cost" ? row.cost : row.tokens })).sort((a, b) => {
    const byName = a.name.localeCompare(b.name);
    if (sort === "Name") return byName;
    if (a.value === null || b.value === null) return Number(a.value === null) - Number(b.value === null) || byName;
    return (sort === "Highest" ? b.value - a.value : a.value - b.value) || byName;
  });
  const peak = Math.max(0, ...rows.map((r) => r.value ?? 0));
  return <section className="au-team" aria-label="Team comparison">
    <h2>Team · Last 7 Days</h2>
    <p>Not counted in your totals.{metric === "Cost" ? " Estimated at API prices." : ""}</p>
    {rows.map((row, i) => <div className="au-remote" key={i}>
      <span>{row.name}</span>
      <span className="au-meter"><i style={{ width: (percentage(row.value, peak) ?? 0) + "%" }} /></span>
      <b title={exact(row.value, metric)}>{row.value === null ? "No data" : formatUsage(row.value, metric)}</b>
    </div>)}
  </section>;
}

export function UsageOverview({ data }: { data: UsageChart }) {
  const [tab, setTab] = useState<Tab>("Tokens");
  const [period, setPeriod] = useState<UsagePeriod>("7d");
  const [scope, setScope] = useState<UsageScope>("All");
  const [sort, setSort] = useState<UsageSort>("Highest");
  const [hidden, setHidden] = useState<string[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [chart, setChart] = useState(true);
  const metric: UsageMetric = tab === "Cost" ? "Cost" : "Tokens";
  const view = usageView(data, scope);
  const summary = usageSummary(view, period, metric, sort, hidden);
  const colors = new Map((scope === "T3" ? view.series : data.series).map((row, i) => [row.id, color(i)]));
  const { labels, rows } = summary;
  const bucket = selected !== null && selected < labels.length ? selected : null;
  const breakdown = scope === "T3" && metric === "Tokens" ? tokenBreakdown(summary, bucket) : [];
  const life = tab === "Limits" ? data.lifetime : view.lifetime;
  const inT3 = scope === "T3" && tab !== "Limits";
  const amount = (row: Summary["rows"][number]) => bucket === null ? row.total : row.values[bucket] ?? null;
  const visible = rows.filter((row) => !row.hidden);
  const total = bucket === null ? summary.total : visible.reduce<number | null>((sum, row) => amount(row) == null ? sum : (sum ?? 0) + amount(row)!, null);
  const toggle = (id: string) => setHidden((ids) => ids.includes(id) ? ids.filter((v) => v !== id) : [...ids, id]);
  const money = metric === "Cost";
  const empty = !rows.length ? "No usage has been reported yet." : !visible.length ? "Choose a source to see usage." : "No readings for this period.";
  const unpriced = money && summary.partial;
  const ranked = bucket === null || sort === "Name" ? rows : [...rows].sort((a, b) => {
    const x = amount(a), y = amount(b);
    if (x === null || y === null) return Number(x === null) - Number(y === null);
    return (sort === "Lowest" ? x - y : y - x) || a.name.localeCompare(b.name);
  });
  return <section className="au-overview" aria-label="AI usage overview">
    {life && <div className="au-pair au-lifetime">
      <div><strong>{inT3 ? "T3 All-Time Tokens" : "All-Time Tokens"}</strong>
        <span>Since {life.first}</span>
        {inT3 && data.t3Lifetime && (data.t3Lifetime.partial > 0 || data.t3Lifetime.unavailable > 0) &&
          <span>{data.t3Lifetime.partial} partial turns · {data.t3Lifetime.unavailable} missing counts</span>}
      </div>
      <b title={"Through " + life.last}>{exact(life.tokens, "Tokens")}</b>
    </div>}
    <div className="au-controls">
      <div className="au-choices" role="group" aria-label="Usage metric">
        {tabs.map((t) => <button key={t} aria-pressed={t === tab} onClick={() => { setTab(t); setSelected(null); }}>{t}</button>)}
      </div>
      {tab !== "Limits" && <div className="au-choices" role="group" aria-label="Usage period">
        {periods.map((p) => <button key={p} title={range[p]} aria-pressed={period === p} onClick={() => { setPeriod(p); setSelected(null); }}>{p}</button>)}
      </div>}
    </div>
    {tab === "Limits" ? <Limits data={data} /> : <>
      <div className="au-source-bar">
        <div className="au-filters" role="group" aria-label="Usage scope">
          {scopes.map((option) => <button key={option} title={scopeText[option]} aria-pressed={scope === option} onClick={() => {
            setScope(option); setHidden([]); setSelected(null);
          }}>{option}</button>)}
        </div>
        {scope === "T3" && <span>{scopeText[scope]}</span>}
      </div>
      <div className="au-layout">
        <div className="au-chart">
          <div className="au-pair">
            <span>{money ? "Estimated API cost" : "Tokens used"}</span>
            <button className="au-toggle" aria-expanded={chart} onClick={() => { setChart(!chart); setSelected(null); }}>
              <ChartNoAxesColumn size={15} />{chart ? "Hide chart" : "Show chart"}
            </button>
          </div>
          <strong className="au-total" title={exact(total, metric)} aria-live="polite">{formatUsage(total, metric)}</strong>
          <div className="au-scope">
            {bucket !== null ? <button onClick={() => setSelected(null)} title="Show period total">{labels[bucket]} <X size={14} /></button> : range[period]}
            {visible.length < rows.length && <span> · {visible.length} of {rows.length} sources</span>}
          </div>
          {chart && (visible.some((r) => r.total !== null) ?
            <Stacks key={scope + period + metric} summary={summary} colors={colors} metric={metric} selected={bucket} select={setSelected} /> :
            <p className="au-empty">{empty}</p>)}
          <div className="au-legend" role="group" aria-label="Visible sources">
            {rows.map((r) => <button key={r.id} aria-pressed={!r.hidden} onClick={() => toggle(r.id)} title={(r.hidden ? "Show " : "Hide ") + r.name}>
              <i className="au-dot" style={{ background: colors.get(r.id) }} />{r.name}
            </button>)}
          </div>
          {money && <p className="au-info">{costBasis(data, period, scope)}{unpriced && " Only known prices are included."}</p>}
        </div>

        <section className="au-breakdown" aria-label="Sources">
          <div className="au-pair au-list-head">
            <h2>Sources</h2>
            <label className="au-sort"><ArrowDownWideNarrow size={15} />
              <select aria-label="Sort sources" value={sort} onChange={(e) => setSort(e.target.value as UsageSort)}>
                <option>Highest</option><option>Lowest</option><option>Name</option>
              </select>
            </label>
          </div>
          <div className="au-rows">
            {ranked.map((r) => {
              const value = amount(r), pct = r.hidden ? null : percentage(value, total);
              return <button className="au-row" key={r.id} data-source={r.id} aria-pressed={!r.hidden} onClick={() => toggle(r.id)}>
                <span className="au-pair">
                  <span className="au-name"><i className="au-dot" style={{ background: colors.get(r.id) }} />{r.name}</span>
                  <b title={exact(value, metric)}>{formatUsage(value, metric)}</b>
                </span>
                <span className="au-meter"><i style={{ background: colors.get(r.id), width: (pct ?? 0) + "%" }} /></span>
                <span className="au-pair au-sub">
                  <span>{r.source}{pct !== null ? ` · ${pct.toFixed(1)}%` : ""}{bucket === null && r.total !== null && !r.hidden && <>
                    {money ? " · " + formatUsage(r.tokens, "Tokens") + " tokens" : r.cost !== null && " · " + formatUsage(r.cost, "Cost") + (r.partial ? " partial est." : " est.")}
                  </>}</span>
                  {r.hidden ? "Hidden" : value === null ? "No data" : <Check aria-label="Included" size={14} />}
                </span>
              </button>;
            })}
            {!rows.length && <p>{empty}</p>}
          </div>
        </section>
      </div>
      {breakdown.length > 0 && <section className="au-parts" aria-label="Token totals">
        {breakdown.map(({ name, tokens }) => <div key={name}><span>{name}</span>
          <b title={exact(tokens, "Tokens")}>{formatUsage(tokens, "Tokens")}</b></div>)}
      </section>}
      {view.note && <p className="au-info">{view.note}</p>}
      {scope === "All" && period === "7d" && data.team.length > 0 && <TeamWeek team={data.team} metric={metric} sort={sort} />}
      {(data.history || data.archive?.length) ? <details className="au-fold" open={period === "All"}>
        <summary><ChevronDown size={16} /> History & Coverage</summary>
        {data.history && <p>{data.history}</p>}
        {!!data.archive?.length && <>
          <p>Older records, kept apart. Some of this may be in T3's numbers too.</p>
          <table className="au-archive"><thead><tr><th>Tool</th><th>First</th><th>Last</th><th>Tokens</th></tr></thead>
            <tbody>{data.archive.map((row, i) => <tr key={i}><td>{row.name}</td><td>{row.first}</td><td>{row.last}</td><td>{formatUsage(row.tokens, "Tokens")}</td></tr>)}</tbody>
          </table>
        </>}
      </details> : null}
    </>}
  </section>;
}
