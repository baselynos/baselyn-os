// A chart drawn in SVG, live from its cells (chart.ts reads the data). Our own drawing of the common kinds: columns and
// bars (clustered, stacked, 100%), lines, areas, pies, doughnuts, scatter, and a column-and-line combo, with the title,
// the legend, axes with round numbers, gridlines and data labels. Paper: white ground, dark ink, square corners.
import { memo } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { maxOf, minOf, type Book } from "./model.ts";
import { chartData, niceScale, sliceColor, titleText, type Chart, type Data } from "./chart.ts";
import { general } from "./format.ts";
import { OFFICE_THEME } from "./styles.ts";
import { CHART_FONT } from "./print-layout.ts";

const INK = "#262626", SOFT = "#595959", GRID = "#D9D9D9", FONT = "Barlow, system-ui, sans-serif";
const fmt = (v: number, pct: boolean) => (pct ? `${Math.round(v * 100)}%` : Math.abs(v) >= 1e6 || (Math.abs(v) < 1e-3 && v !== 0) ? general(v) : general(Number(v.toPrecision(6))));
const textW = (s: string, size: number) => s.length * size * 0.55;
const clip = (s: string, max: number, size: number) => { if (textW(s, size) <= max) return s; let t = s; while (t.length > 1 && textW(`${t}…`, size) > max) t = t.slice(0, -1); return `${t}…`; };

function legendBox(items: { name: string; color: string }[], pos: Chart["legend"], W: number, H: number) {
  if (!pos || !items.length) return null;
  const side = pos === "r" || pos === "l" || pos === "tr", size = 10, gap = 6;
  const widths = items.map((x) => Math.min(140, textW(x.name, size)) + 18);
  if (side) { const w = Math.min(W * 0.35, maxOf(widths) + 8), h = items.length * (size + gap); return { side, w, h, x: pos === "l" ? 6 : W - w - 4, y: pos === "tr" ? 8 : Math.max(6, (H - h) / 2) }; }
  const w = widths.reduce((a, b) => a + b + 8, 0), h = size + 8;
  return { side, w, h, x: Math.max(4, (W - w) / 2), y: pos === "t" ? 30 : H - h - 4 };
}

function Body({ ch, data, W, H }: { ch: Chart; data: Data; W: number; H: number }) {
  const pie = ch.kind === "pie" || ch.kind === "doughnut";
  const out: React.ReactNode[] = [];
  if (pie) {
    const s = data.series[0];
    if (!s) return null;
    const vals = s.vals.map((v) => Math.max(0, v ?? 0)), total = vals.reduce((a, b) => a + b, 0) || 1;
    const cx = W / 2, cy = H / 2, R = Math.max(8, Math.min(W, H) / 2 - 6), hole = ch.kind === "doughnut" ? (R * (ch.hole ?? 50)) / 100 : 0;
    let a0 = -Math.PI / 2;
    vals.forEach((v, i) => {
      const a1 = a0 + (v / total) * Math.PI * 2, big = a1 - a0 > Math.PI ? 1 : 0, color = pieColor(ch, data, i);
      const p = (a: number, r: number) => `${cx + r * Math.cos(a)} ${cy + r * Math.sin(a)}`;
      const d = v >= total ? (hole ? `M${p(0, R)}A${R} ${R} 0 1 1 ${p(Math.PI, R)}A${R} ${R} 0 1 1 ${p(0, R)}M${p(0, hole)}A${hole} ${hole} 0 1 0 ${p(Math.PI, hole)}A${hole} ${hole} 0 1 0 ${p(0, hole)}Z` : `M${p(0, R)}A${R} ${R} 0 1 1 ${p(Math.PI, R)}A${R} ${R} 0 1 1 ${p(0, R)}Z`)
        : hole ? `M${p(a0, R)}A${R} ${R} 0 ${big} 1 ${p(a1, R)}L${p(a1, hole)}A${hole} ${hole} 0 ${big} 0 ${p(a0, hole)}Z` : `M${cx} ${cy}L${p(a0, R)}A${R} ${R} 0 ${big} 1 ${p(a1, R)}Z`;
      if (v > 0) out.push(<path key={`s${i}`} d={d} fill={color} stroke="#fff" strokeWidth={1} fillRule="evenodd" />);
      if (ch.labels && v > 0) { const m = (a0 + a1) / 2, r = hole ? (R + hole) / 2 : R * 0.65; out.push(<text key={`l${i}`} x={cx + r * Math.cos(m)} y={cy + r * Math.sin(m)} fontSize={10} textAnchor="middle" dominantBaseline="middle" fill="#fff" fontFamily={FONT}>{fmt(s.vals[i] ?? 0, false)}</text>); }
      a0 = a1;
    });
    return <>{out}</>;
  }
  const horiz = ch.kind === "bar", pct = ch.stack === "percent", stacked = !!ch.stack, scatter = ch.kind === "scatter";
  const n = data.cats.length, all = data.series, groups = all.filter((s) => s.axis !== 2), second = all.filter((s) => s.axis === 2);
  // the value range: stacked kinds add up per category (positives and negatives apart)
  let lo = 0, hi = 0;
  if (stacked) for (let i = 0; i < n; i++) { let p = 0, q = 0; const tot = groups.reduce((a, s) => a + Math.abs(s.vals[i] ?? 0), 0) || 1; for (const s of groups.filter((g) => g.kind === ch.kind)) { const v = (s.vals[i] ?? 0) / (pct ? tot : 1); if (v >= 0) p += v; else q += v; } hi = Math.max(hi, p); lo = Math.min(lo, q); }
  for (const s of groups) if (!stacked || s.kind !== ch.kind) for (const v of s.vals) if (v !== null) { hi = Math.max(hi, v); lo = Math.min(lo, v); }
  if (!(ch.kind === "col" || ch.kind === "bar" || ch.kind === "area") && !stacked) { const all = groups.flatMap((s) => s.vals).filter((v): v is number => v !== null); if (all.length) { lo = minOf(all); hi = maxOf(all); if (lo > 0 && lo < hi * 0.6) lo = 0; } }
  const sc = pct ? { min: Math.min(0, Math.floor(lo * 10) / 10), max: 1, step: 0.2 } : niceScale(lo, hi);
  let xsc: { min: number; max: number; step: number } | null = null;
  if (scatter) { const xs = groups.flatMap((s) => (s.xs ?? s.vals.map((_, i) => i + 1))).filter((v): v is number => v !== null); xsc = niceScale(minOf(xs, 0) >= 0 && minOf(xs) > 0 ? minOf(xs) : minOf(xs, 0), maxOf(xs, 1)); }
  const ticks: number[] = []; for (let v = sc.min; v <= sc.max + sc.step / 2; v += sc.step) ticks.push(Number(v.toPrecision(10)));
  const labW = maxOf(ticks.map((t) => textW(fmt(t, pct), 9))) + 8;
  // the second value axis: its own round numbers for its series, labelled on the right (or the top, for bars)
  let sc2: { min: number; max: number; step: number } | null = null;
  if (second.length) { const v2 = second.flatMap((s) => s.vals).filter((v): v is number => v !== null); let lo2 = minOf(v2, 0), hi2 = maxOf(v2, 0); if (second.every((s) => s.kind === "line") && v2.length) { lo2 = minOf(v2); hi2 = maxOf(v2); if (lo2 > 0 && lo2 < hi2 * 0.6) lo2 = 0; } sc2 = niceScale(lo2, hi2); }
  const ticks2: number[] = []; if (sc2) for (let v = sc2.min; v <= sc2.max + sc2.step / 2; v += sc2.step) ticks2.push(Number(v.toPrecision(10)));
  const lab2 = ticks2.length ? maxOf(ticks2.map((t) => textW(fmt(t, false), 9))) + 8 : 0;
  const L = horiz ? Math.min(W * 0.3, maxOf(data.cats.map((c) => textW(c, 9)), 10) + 10) : labW, B = horiz ? 18 : 20, T = horiz && sc2 ? 18 : 6, Rm = sc2 && !horiz ? lab2 : 8;
  const pw = Math.max(10, W - L - Rm), ph = Math.max(10, H - T - B);
  const vPos = (v: number) => (horiz ? L + ((v - sc.min) / (sc.max - sc.min || 1)) * pw : T + ph - ((v - sc.min) / (sc.max - sc.min || 1)) * ph), vPos1 = vPos;
  // gridlines and the value axis
  for (const t of ticks) {
    const p = vPos(t);
    out.push(horiz ? <line key={`g${t}`} x1={p} x2={p} y1={T} y2={T + ph} stroke={GRID} strokeWidth={1} /> : <line key={`g${t}`} x1={L} x2={L + pw} y1={p} y2={p} stroke={GRID} strokeWidth={1} />);
    out.push(horiz ? <text key={`t${t}`} x={p} y={T + ph + 12} fontSize={9} textAnchor="middle" fill={SOFT} fontFamily={FONT}>{fmt(t, pct)}</text> : <text key={`t${t}`} x={L - 5} y={p + 3} fontSize={9} textAnchor="end" fill={SOFT} fontFamily={FONT}>{fmt(t, pct)}</text>);
  }
  const vPos2 = (v: number) => (!sc2 ? vPos(v) : horiz ? L + ((v - sc2.min) / (sc2.max - sc2.min || 1)) * pw : T + ph - ((v - sc2.min) / (sc2.max - sc2.min || 1)) * ph);
  for (const t of ticks2) { const p = vPos2(t); out.push(horiz ? <text key={`t2${t}`} x={p} y={T - 5} fontSize={9} textAnchor="middle" fill={SOFT} fontFamily={FONT}>{fmt(t, false)}</text> : <text key={`t2${t}`} x={L + pw + 5} y={p + 3} fontSize={9} textAnchor="start" fill={SOFT} fontFamily={FONT}>{fmt(t, false)}</text>); }
  const zero = vPos(Math.max(sc.min, Math.min(sc.max, 0)));
  out.push(horiz ? <line key="axis" x1={zero} x2={zero} y1={T} y2={T + ph} stroke={SOFT} /> : <line key="axis" x1={L} x2={L + pw} y1={zero} y2={zero} stroke={SOFT} />);
  // the category axis
  const band = (horiz ? ph : pw) / Math.max(1, n), cPos = (i: number) => (horiz ? T + band * i + band / 2 : L + band * i + band / 2);
  if (!scatter) {
    const every = Math.max(1, Math.ceil((n * 30) / (horiz ? ph : pw)));
    data.cats.forEach((c, i) => { if (i % every) return; out.push(horiz ? <text key={`c${i}`} x={L - 5} y={cPos(i) + 3} fontSize={9} textAnchor="end" fill={SOFT} fontFamily={FONT}>{clip(c, L - 8, 9)}</text> : <text key={`c${i}`} x={cPos(i)} y={T + ph + 13} fontSize={9} textAnchor="middle" fill={SOFT} fontFamily={FONT}>{clip(c, band * every - 2, 9)}</text>); });
  } else if (xsc) {
    for (let v = xsc.min; v <= xsc.max + xsc.step / 2; v += xsc.step) { const x = L + ((v - xsc.min) / (xsc.max - xsc.min || 1)) * pw; out.push(<text key={`x${v}`} x={x} y={T + ph + 13} fontSize={9} textAnchor="middle" fill={SOFT} fontFamily={FONT}>{fmt(Number(v.toPrecision(10)), false)}</text>); }
  }
  const label = (key: string, x: number, y: number, v: number) => ch.labels ? <text key={key} x={x} y={y} fontSize={9} textAnchor="middle" fill={INK} fontFamily={FONT}>{fmt(v, false)}</text> : null;
  // bars and columns
  const bars = all.map((s, k) => ({ s, k })).filter(({ s }) => (s.kind === "col" || s.kind === "bar") && s.axis !== 2);
  if (bars.length) {
    const slots = stacked ? 1 : bars.length, inner = band * (stacked ? 0.6 : 0.68), w = inner / slots;
    const pos = new Array(n).fill(0), neg = new Array(n).fill(0);
    bars.forEach(({ s }, j) => s.vals.forEach((raw, i) => {
      if (raw === null || i >= n) return;
      const tot = pct ? bars.reduce((a, b) => a + Math.abs(b.s.vals[i] ?? 0), 0) || 1 : 1, v = raw / tot;
      const base = stacked ? (v >= 0 ? pos[i] : neg[i]) : 0, top = base + v;
      if (stacked) { if (v >= 0) pos[i] = top; else neg[i] = top; }
      const a = vPos(base), b = vPos(top), off = cPos(i) - inner / 2 + (stacked ? 0 : j * w);
      out.push(horiz ? <rect key={`b${j}:${i}`} x={Math.min(a, b)} y={off} width={Math.abs(b - a)} height={Math.max(1, w - 1)} fill={s.color} /> : <rect key={`b${j}:${i}`} x={off} y={Math.min(a, b)} width={Math.max(1, w - 1)} height={Math.abs(b - a)} fill={s.color} />);
      const lab = label(`bl${j}:${i}`, horiz ? Math.max(a, b) + 12 : off + w / 2, horiz ? off + w / 2 + 3 : Math.min(a, b) - 3, raw);
      if (lab) out.push(lab);
    }));
  }
  // areas (under the lines)
  const areas = groups.filter((s) => s.kind === "area");
  // the second axis' columns sit in their own slots beside nothing (Excel overlays them on the first axis' columns)
  const bars2 = second.filter((s) => s.kind === "col" || s.kind === "bar");
  if (bars2.length) {
    const inner = band * 0.68, w = inner / bars2.length, z2 = vPos2(Math.max(sc2!.min, Math.min(sc2!.max, 0)));
    bars2.forEach((s, j) => s.vals.forEach((v, i) => { if (v === null || i >= n) return; const b = vPos2(v), off = cPos(i) - inner / 2 + j * w; out.push(horiz ? <rect key={`b2${j}:${i}`} x={Math.min(z2, b)} y={off} width={Math.abs(b - z2)} height={Math.max(1, w - 1)} fill={s.color} fillOpacity={0.85} /> : <rect key={`b2${j}:${i}`} x={off} y={Math.min(z2, b)} width={Math.max(1, w - 1)} height={Math.abs(b - z2)} fill={s.color} fillOpacity={0.85} />); }));
  }
  if (areas.length) {
    const acc = new Array(n).fill(0);
    areas.forEach((s, j) => {
      const top = s.vals.map((v, i) => { const tot = pct ? areas.reduce((a, b) => a + Math.abs(b.vals[i] ?? 0), 0) || 1 : 1; return (stacked ? acc[i] : 0) + (v ?? 0) / tot; });
      const pts = top.map((v, i) => `${cPos(i)},${vPos(v)}`), base = stacked ? acc.map((v, i) => `${cPos(i)},${vPos(v)}`).reverse() : [`${cPos(n - 1)},${zero}`, `${cPos(0)},${zero}`];
      out.push(<polygon key={`a${j}`} points={[...pts, ...base].join(" ")} fill={s.color} fillOpacity={stacked ? 1 : 0.85} />);
      if (stacked) top.forEach((v, i) => { acc[i] = v; });
    });
  }
  // lines and scatter
  all.forEach((s, j) => {
    if (s.kind !== "line" && s.kind !== "scatter") return;
    const vPos = s.axis === 2 ? vPos2 : vPos1;
    const xAt = (i: number) => (s.kind === "scatter" && xsc ? L + ((((s.xs?.[i] ?? i + 1) as number) - xsc.min) / (xsc.max - xsc.min || 1)) * pw : cPos(i));
    const pts = s.vals.map((v, i) => (v === null ? null : [xAt(i), vPos(v)] as const)).filter((p): p is readonly [number, number] => !!p);
    if (s.kind === "line" || ch.lines) out.push(<polyline key={`l${j}`} points={pts.map((p) => p.join(",")).join(" ")} fill="none" stroke={s.color} strokeWidth={2.25} strokeLinejoin="round" strokeLinecap="round" />);
    pts.forEach((p, i) => out.push(<circle key={`m${j}:${i}`} cx={p[0]} cy={p[1]} r={s.kind === "scatter" ? 3.5 : 2.5} fill={s.color} />));
    if (ch.labels) s.vals.forEach((v, i) => { if (v !== null) { const lab = label(`ll${j}:${i}`, xAt(i), vPos(v) - 6, v); if (lab) out.push(lab); } });
  });
  return <>{out}</>;
}
function pieColor(_ch: Chart, data: Data, i: number) { return data.series[i]?.color && data.series.length > 1 ? data.series[i].color : PIE[i % PIE.length]; }
let PIE: string[] = [];

export const ChartView = memo(function ChartView({ book, ch, theme, w, h, home }: { book: Book; ch: Chart; theme: string[]; w: number; h: number; home: number }) {
  const data = chartData(book, ch, theme, home);
  PIE = Array.from({ length: Math.max(6, data.cats.length) }, (_, i) => sliceColor(theme, i));
  const title = titleText(book, ch, data, home), pie = ch.kind === "pie" || ch.kind === "doughnut";
  const legendItems = pie ? data.cats.map((c, i) => ({ name: c, color: PIE[i % PIE.length] })) : data.series.map((s) => ({ name: s.name, color: s.color }));
  const lg = legendBox(legendItems, ch.legend, w, h), TT = title ? 26 : 6;
  const inner = { x: 6 + (lg?.side && ch.legend === "l" ? lg.w + 6 : 0), y: TT + (lg && !lg.side && ch.legend === "t" ? lg.h + 4 : 0) };
  const bw = Math.max(20, w - inner.x - 6 - (lg?.side && ch.legend !== "l" ? lg.w + 8 : 0)), bh = Math.max(20, h - inner.y - 6 - (lg && !lg.side && ch.legend === "b" ? lg.h + 4 : 0) - (ch.axes?.x ? 14 : 0));
  const yTitle = ch.axes?.y ? 14 : 0, y2Title = ch.axes?.y2 && ch.series.some((s) => s.axis === 2) ? 14 : 0;
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="sh-chart-svg" role="img" aria-label={title ?? "Chart"}>
      <rect x={0.5} y={0.5} width={w - 1} height={h - 1} fill="#fff" stroke="#BFBFBF" />
      {title && <text x={w / 2} y={18} fontSize={13} textAnchor="middle" fill={INK} fontFamily={FONT}>{clip(title, w - 16, 13)}</text>}
      {ch.axes?.y && <text x={10} y={inner.y + bh / 2} fontSize={10} textAnchor="middle" fill={SOFT} fontFamily={FONT} transform={`rotate(-90 10 ${inner.y + bh / 2})`}>{ch.axes.y}</text>}
      {ch.axes?.x && <text x={inner.x + yTitle + (bw - yTitle) / 2} y={h - (lg && ch.legend === "b" ? lg.h + 8 : 6)} fontSize={10} textAnchor="middle" fill={SOFT} fontFamily={FONT}>{ch.axes.x}</text>}
      {y2Title > 0 && <text x={inner.x + bw - 4} y={inner.y + bh / 2} fontSize={10} textAnchor="middle" fill={SOFT} fontFamily={FONT} transform={`rotate(90 ${inner.x + bw - 4} ${inner.y + bh / 2})`}>{ch.axes!.y2}</text>}
      <g transform={`translate(${inner.x + yTitle} ${inner.y})`}><Body ch={ch} data={data} W={bw - yTitle - y2Title} H={bh} /></g>
      {lg && <g transform={`translate(${lg.x} ${lg.y})`}>
        {legendItems.map((it, i) => {
          const x = lg.side ? 0 : legendItems.slice(0, i).reduce((a, b) => a + Math.min(140, textW(b.name, 10)) + 26, 0), y = lg.side ? i * 16 : 0;
          return <g key={i} transform={`translate(${x} ${y})`}><rect x={0} y={1} width={9} height={9} fill={it.color} /><text x={14} y={9} fontSize={10} fill={INK} fontFamily={FONT}>{clip(it.name, 130, 10)}</text></g>;
        })}
      </g>}
    </svg>
  );
});
/** A chart as SVG markup, `w` × `h` (for a PDF: sheet-pdf.ts draws it as lines and words), its words in the PDF's
 *  own Helvetica. Drawn by this same component in an element of its own, never on screen. */
export function chartSvg(book: Book, home: number, ch: Chart, w: number, h: number): string | null {
  const host = document.createElement("div"), root = createRoot(host);
  try {
    flushSync(() => root.render(<ChartView book={book} ch={ch} theme={book.pkg?.theme ?? OFFICE_THEME} w={w} h={h} home={home} />));
    const svg = host.querySelector("svg");
    return svg ? svg.outerHTML.replace(/font-family="[^"]*"/g, `font-family="${CHART_FONT}"`) : null;
  } finally { root.unmount(); }
}
