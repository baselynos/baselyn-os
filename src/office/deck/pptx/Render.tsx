// Drawing a PowerPoint slide in the browser, from model.ts's plain data. One unit = one point of the slide, scaled to
// whatever width it's shown at, so it stays sharp at any zoom. Geometry, fills and outlines are SVG (the preset and
// custom paths, gradients, pictures clipped to their shape, arrowheads); text is HTML laid out by the browser with
// PowerPoint's insets, anchors, indents, bullets and spacing. Paper is as authored: no skin token reaches a slide.
import { fontStack, weightOf } from "./editor-dom";
export { fontStack, weightOf };
import { memo, useId, type CSSProperties, type ReactNode } from "react";
import type { Stop, Body, Cell, End, FrameShape, GrpShape, Line, Paint, Para, PicShape, Run, Shape, SlideModel, SpShape, TableShape, Xfrm } from "./model";
import { chartSvg } from "./ChartView";
import { PATTERN_CELL, patternPath } from "./patterns";
import type { Look } from "./chart";

export type MediaUrl = (part: string) => string | null;

// fonts PowerPoint decks name that a browser may not have (Office keeps its own fonts to itself): the nearest look-alikes,
// picked by measuring words in PowerPoint's own PDFs of decks in its designs, so lines break where PowerPoint breaks them.
// Office's sans (Aptos, Calibri, Segoe): the system UI font, within about 3% (Helvetica Neue ran 7% wide). Century
// Gothic: Avenir Next, about 6% narrow but as light (Futura comes closer in width, 4%, but the Mac only has its heavier
// Medium; Helvetica Neue ran 7–8% narrow). Garamond: Baskerville, within 2.5% (Georgia ran 13% wide). Tw Cen
// MT: Gill Sans, 5% wide. Condensed faces (Tw Cen MT Condensed): a condensed face, still about 12% wide.
const LINE = 1.2; // a font's single line in PowerPoint is about 1.2 × its size

// ── Paint → SVG ──────────────────────────────────────────
// a two-tone recolour (a:duotone): the picture's grey level picks a colour between the two, dark to light
const hex = (c: string) => { const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(c) ?? /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(c); return m ? [1, 2, 3].map((i) => (m[0].startsWith("rgb") ? Number(m[i]) : parseInt(m[i], 16)) / 255) : [0, 0, 0]; };
function DuoFilter({ id, duo }: { id: string; duo: [string, string] }) {
  const [a, b] = duo.map(hex);
  return (
    <filter id={id} colorInterpolationFilters="sRGB" x="0" y="0" width="100%" height="100%">
      <feColorMatrix type="saturate" values="0" />
      <feComponentTransfer><feFuncR type="table" tableValues={`${a[0]} ${b[0]}`} /><feFuncG type="table" tableValues={`${a[1]} ${b[1]}`} /><feFuncB type="table" tableValues={`${a[2]} ${b[2]}`} /></feComponentTransfer>
    </filter>
  );
}
// A path gradient, as PowerPoint draws one (measured in its PDFs): the colour at a point is the one at t = s^1.9 along the
// stops, s being how far the point is from the focus on its way out (0 at the focus, 1 at the edge), so the middle stays
// light longer than a straight blend. "circle": out to the circle through the box's corners, centred on the box, the
// focus anywhere inside it (SVG's radial gradient with a focal point is exactly that). "rect": out to the box's edges,
// each side's triangle (focus to two corners) blending straight towards that side.
const PATH_FALLOFF = 1.9;
const rgbaOf = (c: string): number[] => { const h = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c); if (h) return [1, 2, 3].map((i) => parseInt(h[i], 16)).concat(1); const m = /rgba?\(([^)]*)\)/.exec(c); if (m) { const v = m[1].split(",").map(Number); return [v[0], v[1], v[2], v[3] ?? 1]; } return [0, 0, 0, 0]; };
function colorAt(stops: Stop[], t: number): string {
  const i = stops.findIndex((s) => s.pos >= t);
  if (i <= 0) return stops[i < 0 ? stops.length - 1 : 0].color;
  const a = stops[i - 1], b = stops[i], k = b.pos > a.pos ? (t - a.pos) / (b.pos - a.pos) : 0, ca = rgbaOf(a.color), cb = rgbaOf(b.color);
  const m = ca.map((v, j) => v + (cb[j] - v) * k);
  return `rgba(${Math.round(m[0])},${Math.round(m[1])},${Math.round(m[2])},${Math.round(m[3] * 1000) / 1000})`;
}
const falloff = (stops: Stop[], n = 16) => Array.from({ length: n + 1 }, (_, k) => <stop key={k} offset={k / n} stopColor={colorAt(stops, (k / n) ** PATH_FALLOFF)} />);
function PaintDefs({ id, paint, w, h, media }: { id: string; paint: Paint; w: number; h: number; media: MediaUrl }) {
  if (paint.kind === "grad") {
    const stops = paint.stops.map((s, i) => <stop key={i} offset={s.pos} stopColor={s.color} />);
    if (paint.radial && paint.path === "rect") {
      const [fx, fy] = (paint.focus ?? [0.5, 0.5]).map((v, i) => v * (i ? h : w)), f = falloff(paint.stops);
      const side = (k: string, x2: number, y2: number, pts: string) => [
        <linearGradient key={`g${k}`} id={`${id}${k}`} gradientUnits="userSpaceOnUse" x1={fx} y1={fy} x2={x2} y2={y2}>{f}</linearGradient>,
        <polygon key={`p${k}`} points={`${fx},${fy} ${pts}`} fill={`url(#${id}${k})`} stroke={`url(#${id}${k})`} strokeWidth={0.5} />,
      ];
      const parts = [side("l", 0, fy, `0,0 0,${h}`), side("r", w, fy, `${w},0 ${w},${h}`), side("t", fx, 0, `0,0 ${w},0`), side("b", fx, h, `0,${h} ${w},${h}`)];
      return <>{parts.map((p) => p[0])}<pattern id={id} patternUnits="userSpaceOnUse" width={w} height={h}>{parts.map((p) => p[1])}</pattern></>;
    }
    if (paint.radial) {
      // the focus stays a hair inside the circle (a focal point on the circle itself draws a cone)
      const cx = w / 2, cy = h / 2, r = Math.hypot(w, h) / 2 || 1, [fx0, fy0] = paint.focus ?? [0.5, 0.5];
      let fx = fx0 * w, fy = fy0 * h;
      const d = Math.hypot(fx - cx, fy - cy);
      if (d > r * 0.995) { fx = cx + ((fx - cx) * r * 0.995) / d; fy = cy + ((fy - cy) * r * 0.995) / d; }
      return <radialGradient id={id} cx={cx} cy={cy} r={r} fx={fx} fy={fy} gradientUnits="userSpaceOnUse">{falloff(paint.stops)}</radialGradient>;
    }
    const a = (paint.angle * Math.PI) / 180, L = (Math.abs(w * Math.cos(a)) + Math.abs(h * Math.sin(a))) / 2;
    return <linearGradient id={id} gradientUnits="userSpaceOnUse" x1={w / 2 - L * Math.cos(a)} y1={h / 2 - L * Math.sin(a)} x2={w / 2 + L * Math.cos(a)} y2={h / 2 + L * Math.sin(a)}>{stops}</linearGradient>;
  }
  if (paint.kind === "patt") {
    // a preset pattern: its 8 × 8 tile, the background then the name's cells in the foreground (patterns.ts)
    const n = 8 * PATTERN_CELL;
    return <pattern id={id} patternUnits="userSpaceOnUse" width={n} height={n}><rect width={n} height={n} fill={paint.bg} /><path d={patternPath(paint.prst)} fill={paint.fg} shapeRendering="crispEdges" /></pattern>;
  }
  if (paint.kind === "img" && paint.tiling) {
    // a picture in tiles: the first one where a:tile's alignment puts it in the box, moved by tx / ty, then over and
    // over; with flip, every other one mirrored across (x), down (y) or both, so the tile repeats as two (or four)
    const url = media(paint.part);
    if (!url) return null;
    const t = paint.tiling, fx = t.flip === "x" || t.flip === "xy", fy = t.flip === "y" || t.flip === "xy";
    const ax = /^(tl|l|bl)$/.test(t.algn) ? 0 : /^(tr|r|br)$/.test(t.algn) ? w - t.w : (w - t.w) / 2, ay = /^(tl|t|tr)$/.test(t.algn) ? 0 : /^(bl|b|br)$/.test(t.algn) ? h - t.h : (h - t.h) / 2;
    const one = (k: string, sx: number, sy: number) => <image key={k} href={url} width={t.w} height={t.h} preserveAspectRatio="none" opacity={paint.alpha} filter={paint.duo ? `url(#${id}d)` : undefined} transform={`translate(${sx < 0 ? 2 * t.w : 0} ${sy < 0 ? 2 * t.h : 0}) scale(${sx} ${sy})`} />;
    return <>
      {paint.duo && <DuoFilter id={`${id}d`} duo={paint.duo} />}
      <pattern id={id} patternUnits="userSpaceOnUse" x={ax + t.tx} y={ay + t.ty} width={t.w * (fx ? 2 : 1)} height={t.h * (fy ? 2 : 1)}>
        {one("a", 1, 1)}{fx && one("x", -1, 1)}{fy && one("y", 1, -1)}{fx && fy && one("xy", -1, -1)}
      </pattern>
    </>;
  }
  if (paint.kind === "img") {
    const url = media(paint.part);
    if (!url) return null;
    const c = paint.crop, sw = 1 - c.l - c.r || 1, sh = 1 - c.t - c.b || 1;
    return <>
      {paint.duo && <DuoFilter id={`${id}d`} duo={paint.duo} />}
      <pattern id={id} patternUnits="userSpaceOnUse" width={w} height={h}><image href={url} x={(-c.l / sw) * w} y={(-c.t / sh) * h} width={w / sw} height={h / sh} preserveAspectRatio="none" opacity={paint.alpha} filter={paint.duo ? `url(#${id}d)` : undefined} /></pattern>
    </>;
  }
  return null;
}
const paintRef = (paint: Paint, id: string) => (paint.kind === "solid" ? paint.color : paint.kind === "none" ? "none" : `url(#${id})`);
const shade = (fill: string) => (fill === "darken" ? "rgba(0,0,0,0.4)" : fill === "darkenLess" ? "rgba(0,0,0,0.2)" : fill === "lighten" ? "rgba(255,255,255,0.4)" : fill === "lightenLess" ? "rgba(255,255,255,0.2)" : null);

// an arrowhead at (x, y) pointing away from (fx, fy)
function arrow(end: End, x: number, y: number, fx: number, fy: number, line: Line, key: string): ReactNode {
  const lw = Math.max(line.width, 1), sz = (k: string) => (k === "sm" ? 2 : k === "lg" ? 5 : 3) * lw;
  const W = sz(end.w), Lh = sz(end.len), a = Math.atan2(y - fy, x - fx), c = Math.cos(a), s = Math.sin(a);
  const P = (u: number, v: number) => `${x + u * c - v * s},${y + u * s + v * c}`;
  const fill = { fill: line.color, stroke: "none" };
  switch (end.type) {
    case "arrow": return <polyline key={key} points={`${P(-Lh, -W / 2)} ${P(0, 0)} ${P(-Lh, W / 2)}`} fill="none" stroke={line.color} strokeWidth={line.width} strokeLinejoin="miter" />;
    case "stealth": return <polygon key={key} points={`${P(0, 0)} ${P(-Lh, -W / 2)} ${P(-Lh * 0.6, 0)} ${P(-Lh, W / 2)}`} {...fill} />;
    case "diamond": return <polygon key={key} points={`${P(Lh / 2, 0)} ${P(0, -W / 2)} ${P(-Lh / 2, 0)} ${P(0, W / 2)}`} {...fill} />;
    case "oval": return <ellipse key={key} cx={x} cy={y} rx={Lh / 2} ry={W / 2} transform={`rotate(${(a * 180) / Math.PI} ${x} ${y})`} {...fill} />;
    default: return <polygon key={key} points={`${P(0, 0)} ${P(-Lh, -W / 2)} ${P(-Lh, W / 2)}`} {...fill} />;
  }
}
// a line's stroke; a gradient line's through its gradient's defs (`gid`: their id), else its first stop
const strokeProps = (l: Line, gid?: string) => ({ stroke: l.paint && gid ? `url(#${gid})` : l.color, strokeWidth: l.width, strokeLinecap: l.cap, strokeLinejoin: l.join, strokeDasharray: l.dash ? l.dash.map((d) => d * l.width).join(" ") : undefined, strokeMiterlimit: 8 });

// ── Text ─────────────────────────────────────────────────
function spacing(s: { pct?: number; pts?: number }, size: number) { return s.pts !== undefined ? s.pts : s.pct !== undefined ? s.pct * size * LINE : 0; }
// a Light or Thin face has no bold of its own, and PowerPoint (on the Mac, in its PDFs) draws such text unbolded
const runCss = (r: Run): CSSProperties => ({
  fontFamily: fontStack(r.font), fontSize: r.size, fontWeight: weightOf(r), fontStyle: r.italic ? "italic" : "normal", color: r.color,
  textDecoration: [r.underline && "underline", r.strike && "line-through"].filter(Boolean).join(" ") || undefined,
  textTransform: r.caps === "all" ? "uppercase" : undefined, fontVariant: r.caps === "small" ? "small-caps" : undefined,
  letterSpacing: r.spacing || undefined, background: r.highlight ?? undefined,
  ...(r.baseline ? { position: "relative", top: -r.baseline * r.size, fontSize: r.size * (Math.abs(r.baseline) > 0.2 ? 0.7 : 1) } : {}),
});
// data-para / data-bu / data-raw let find (Editor.tsx) put a highlight on a match in the drawn words
function ParaView({ p, i, prompt }: { p: Para; i: number; prompt?: string | null }) {
  const first = i === 0;
  const r0 = p.runs.find((r) => r.text) ?? p.end, size = r0.size ?? p.endSize;
  // the paragraph's own font is its first run's, so the line's strut is the text's own (not the page's UI font, which
  // made lines of small text too tall); a bullet adds no height of its own (PowerPoint's lines are as tall as the words)
  const style: CSSProperties = {
    fontFamily: fontStack(r0.font), fontSize: size,
    textAlign: p.align === "ctr" ? "center" : p.align === "r" ? "right" : p.align === "just" || p.align === "dist" ? "justify" : "left",
    paddingLeft: Math.max(0, p.marL), textIndent: p.indent, marginTop: first ? 0 : spacing(p.before, size), paddingBottom: spacing(p.after, size),
    lineHeight: p.line.pts !== undefined ? `${p.line.pts}px` : `${(p.line.pct ?? 1) * LINE}`, direction: p.rtl ? "rtl" : undefined, tabSize: `${p.tab}px`, // a length: a bare number would be that many spaces
  };
  const b = p.bullet;
  return (
    <div style={style} data-para={i} data-pptx-read-para={prompt ? undefined : ""}>
      {b && <span data-bu="" style={{ display: "inline-block", lineHeight: 0, textIndent: 0, minWidth: p.indent < 0 ? -p.indent : undefined, paddingRight: p.indent < 0 ? 0 : "0.4em", fontFamily: b.font ? fontStack(b.font) : undefined, fontSize: b.size, color: b.color ?? undefined, fontWeight: 400, fontStyle: "normal" }}>{b.text}</span>}
      {prompt ? <span style={runCss({ ...(p.runs[0] ?? p.end), color: "#8c8c8c" })}>{prompt}</span>
        : p.runs.length ? p.runs.map((r, j) => (r.br ? <br key={j} /> : <span key={j} style={runCss(r)} data-raw={r.raw ? "" : undefined} data-link={r.link ?? undefined}>{r.text}</span>))
        : <span style={runCss(p.end)} data-zw="">{"\u200b"}</span>}
      {p.runs.length > 0 && p.runs[p.runs.length - 1].br && <span style={runCss(p.end)} data-zw="">{"\u200b"}</span>}
    </div>
  );
}
export function BodyView({ body, box, editKey, children }: { body: Body; box: { l: number; t: number; r: number; b: number }; editKey?: string; children?: ReactNode }) {
  const [li, ti, ri, bi] = body.insets;
  const vertical = body.vert === "vert" || body.vert === "eaVert" || body.vert === "vert270" || body.vert === "mongolianVert";
  const w = box.r - box.l, h = box.b - box.t;
  const outer: CSSProperties = {
    position: "absolute", left: box.l, top: box.t, width: vertical ? h : w, height: vertical ? w : h, boxSizing: "border-box", padding: `${ti}px ${ri}px ${bi}px ${li}px`,
    display: "flex", flexDirection: "column", justifyContent: body.anchor === "ctr" ? "center" : body.anchor === "b" ? "flex-end" : "flex-start",
    alignItems: body.anchorCtr ? "center" : "stretch", overflow: "visible", pointerEvents: "none",
    ...(vertical ? { transformOrigin: "0 0", transform: body.vert === "vert270" ? `translate(0, ${h}px) rotate(-90deg)` : `translate(${w}px, 0) rotate(90deg)` } : {}),
    ...(body.rot ? { transform: `rotate(${body.rot}deg)` } : {}),
    // WordArt stacked: upright letters down each column, the columns left to right (wordArtVert) or right to left
    // (wordArtVertRtl), as PowerPoint draws them
    ...(body.vert === "wordArtVert" || body.vert === "wordArtVertRtl" ? { writingMode: body.vert === "wordArtVert" ? "vertical-lr" as const : "vertical-rl" as const, textOrientation: "upright" as const } : {}),
  };
  const inner: CSSProperties = { whiteSpace: body.wrap ? "pre-wrap" : "pre", overflowWrap: body.wrap ? "break-word" : undefined, columnCount: body.cols > 1 ? body.cols : undefined, columnGap: body.cols > 1 ? body.colGap : undefined, ...(body.cols > 1 ? { columnFill: "auto" as const, height: "100%" } : {}), minWidth: body.wrap ? undefined : "max-content", alignSelf: body.wrap ? undefined : body.paras[0]?.align === "ctr" ? "center" : body.paras[0]?.align === "r" ? "flex-end" : "flex-start" };
  return (
    <div style={outer} data-body={editKey}>
      {children ?? <div style={inner}>{body.paras.map((p, i) => <ParaView key={i} p={p} i={i} prompt={i === 0 ? body.prompt : null} />)}</div>}
    </div>
  );
}

// ── Shapes ───────────────────────────────────────────────
const frame = (x: Xfrm, extra: CSSProperties = {}): CSSProperties => ({ position: "absolute", left: x.x, top: x.y, width: x.w, height: x.h, transform: x.rot ? `rotate(${x.rot}deg)` : undefined, ...extra });
const flip = (x: Xfrm) => (x.flipH || x.flipV ? `translate(${x.flipH ? x.w : 0} ${x.flipV ? x.h : 0}) scale(${x.flipH ? -1 : 1} ${x.flipV ? -1 : 1})` : undefined);
const shadowCss = (s: Shape["shadow"]) => (s ? `drop-shadow(${s.x}px ${s.y}px ${s.blur / 2}px ${s.color})` : undefined);

// an SVG narrower than a layout unit (1/64 px) isn't painted at all, so a straight up-and-down line (no width) would vanish:
// the box is at least 1 wide and tall, and what's drawn overflows it
const atLeast1 = (n: number) => Math.max(n, 1);
function SpView({ s, media, hideText }: { s: SpShape; media: MediaUrl; hideText?: boolean }) {
  const uid = useId().replace(/:/g, "");
  const { w, h } = s.xfrm, fid = `f${uid}`;
  const line = s.line;
  const paths = s.geom.paths;
  return (
    <div style={frame(s.xfrm, { filter: shadowCss(s.shadow) })} data-key={s.layer === 2 ? s.key : undefined}>
      <svg width={atLeast1(w)} height={atLeast1(h)} style={{ position: "absolute", left: 0, top: 0, overflow: "visible" }}>
        <defs><PaintDefs id={fid} paint={s.fill} w={w} h={h} media={media} />{line?.paint && <PaintDefs id={`l${uid}`} paint={line.paint} w={w} h={h} media={media} />}</defs>
        <g transform={flip(s.xfrm)}>
          {paths.map((p, i) => p.fill !== "none" && s.fill.kind !== "none" && <g key={i}><path d={p.d} fill={paintRef(s.fill, fid)} stroke="none" />{shade(p.fill) && <path d={p.d} fill={shade(p.fill)!} stroke="none" />}</g>)}
          {line && paths.map((p, i) => p.stroke && <path key={`s${i}`} d={p.d} fill="none" {...strokeProps(line, `l${uid}`)} />)}
          {line && paths.map((p, i) => [
            line.head && p.start && arrow(line.head, p.start[0], p.start[1], p.start[2], p.start[3], line, `h${i}`),
            line.tail && p.end && arrow(line.tail, p.end[0], p.end[1], p.end[2], p.end[3], line, `t${i}`),
          ])}
        </g>
      </svg>
      {s.body && !hideText && <div style={{ position: "absolute", inset: 0, transform: s.xfrm.flipV ? "rotate(180deg)" : undefined }}><BodyView body={s.body} box={s.geom.text} editKey={s.layer === 2 ? s.key : undefined} /></div>}
      {s.body?.prompt && <div style={{ position: "absolute", inset: 0, border: "1px dashed #9a9a9a", pointerEvents: "none" }} />}
    </div>
  );
}

// in a slide show (`play`), a video plays in its frame (the picture is its poster) and a sound gets a player under its icon
function PicView({ s, media, play }: { s: PicShape; media: MediaUrl; play?: boolean }) {
  const uid = useId().replace(/:/g, "");
  const { w, h } = s.xfrm, url = s.part ? media(s.part) : null, c = s.crop;
  const sw = 1 - c.l - c.r || 1, sh = 1 - c.t - c.b || 1;
  const clip = s.geom.paths[0]?.d;
  return (
    <div style={frame(s.xfrm, { filter: shadowCss(s.shadow) })} data-key={s.layer === 2 ? s.key : undefined}>
      <svg width={atLeast1(w)} height={atLeast1(h)} style={{ position: "absolute", left: 0, top: 0, overflow: "visible" }}>
        <defs>{clip && <clipPath id={`c${uid}`}><path d={clip} /></clipPath>}{s.look.duo && <DuoFilter id={`d${uid}`} duo={s.look.duo} />}{s.line?.paint && <PaintDefs id={`l${uid}`} paint={s.line.paint} w={w} h={h} media={media} />}</defs>
        <g transform={flip(s.xfrm)}>
          {url ? <image href={url} x={(-c.l / sw) * w} y={(-c.t / sh) * h} width={w / sw} height={h / sh} preserveAspectRatio="none" clipPath={clip ? `url(#c${uid})` : undefined} opacity={s.look.opacity < 1 ? s.look.opacity : undefined} style={lookFilter(s.look, s.look.duo ? `url(#d${uid})` : "")} />
            : <rect width={w} height={h} fill="#f2f2f2" stroke="#b0b0b0" strokeDasharray="4 3" />}
          {s.line && s.geom.paths.map((p, i) => <path key={i} d={p.d} fill="none" {...strokeProps(s.line!, `l${uid}`)} />)}
        </g>
      </svg>
      {!url && !(play && s.clip) && <Label text={s.note ?? (s.media ? "Video or sound" : "Picture")} />}
      {play && s.clip && (s.media === "audio"
        ? <audio src={media(s.clip) ?? undefined} controls preload="metadata" onClick={(e) => e.stopPropagation()} style={{ position: "absolute", left: "50%", top: "100%", width: Math.max(w, 260), transform: "translateX(-50%)" }} />
        : <video src={media(s.clip) ?? undefined} poster={url ?? undefined} controls playsInline preload="metadata" onClick={(e) => e.stopPropagation()} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "contain", background: "#000" }} />)}
    </div>
  );
}
const lookFilter = (l: PicShape["look"], duo: string): CSSProperties | undefined => {
  const f = [duo, l.gray && "grayscale(1)", l.bright && `brightness(${1 + l.bright})`, l.contrast && `contrast(${1 + l.contrast})`].filter(Boolean).join(" ");
  return f ? { filter: f } : undefined;
};
const Label = ({ text }: { text: string }) => (
  <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", padding: 6, textAlign: "center", font: "500 11px/1.3 'Helvetica Neue', Arial, sans-serif", color: "#555", pointerEvents: "none", overflow: "hidden" }}>{text}</div>
);

// a table is a grid: each row at least its stored height and taller when its words need it, as PowerPoint grows rows
function TableView({ s }: { s: TableShape }) {
  const edge = (l: Line | null, side: "Left" | "Top" | "Right" | "Bottom"): CSSProperties => (l ? { [`border${side}`]: `${l.width}px ${l.dash ? "dashed" : "solid"} ${l.color}` } : {});
  return (
    <div style={frame(s.xfrm, { height: "auto", minHeight: s.xfrm.h, display: "grid", gridTemplateColumns: s.cols.map((w) => `${w}px`).join(" "), gridTemplateRows: s.rows.map((h) => `minmax(${h}px, auto)`).join(" ") })} data-key={s.layer === 2 ? s.key : undefined}>
      {s.cells.map((c: Cell, i) => {
        const b = c.body, [li, ti, ri, bi] = b.insets;
        const bg = c.fill.kind === "solid" || c.fill.kind === "patt" ? c.fill.color : c.fill.kind === "grad" ? c.fill.stops[0]?.color : undefined;
        return (
          <div key={i} data-cell={`${c.row}:${c.col}`} style={{
            gridColumn: `${c.col + 1} / span ${c.colSpan}`, gridRow: `${c.row + 1} / span ${c.rowSpan}`, background: bg, boxSizing: "border-box", minWidth: 0,
            padding: `${ti}px ${ri}px ${bi}px ${li}px`, display: "flex", flexDirection: "column", justifyContent: b.anchor === "ctr" ? "center" : b.anchor === "b" ? "flex-end" : "flex-start",
            whiteSpace: "pre-wrap", overflowWrap: "break-word", ...edge(c.borders.l, "Left"), ...edge(c.borders.t, "Top"), ...edge(c.borders.r, "Right"), ...edge(c.borders.b, "Bottom"),
          }}>
            <div>{b.paras.map((p, j) => <ParaView key={j} p={p} i={j} />)}</div>
          </div>
        );
      })}
    </div>
  );
}

// a chart area's or plot area's own fill and outline (chart.ts Look), painted as a shape's are
function ChartBack({ look, box, media }: { look: Look; box: { x: number; y: number; w: number; h: number; r?: number }; media: MediaUrl }) {
  const id = `c${useId().replace(/:/g, "")}`;
  return (
    <g transform={`translate(${box.x} ${box.y})`}>
      <defs>{look.fill && <PaintDefs id={id} paint={look.fill} w={box.w} h={box.h} media={media} />}{look.line?.paint && <PaintDefs id={`${id}l`} paint={look.line.paint} w={box.w} h={box.h} media={media} />}</defs>
      <rect width={box.w} height={box.h} rx={box.r} ry={box.r} fill={look.fill ? paintRef(look.fill, id) : "none"} {...(look.line ? strokeProps(look.line, `${id}l`) : { stroke: "none" })} />
    </g>
  );
}

function FrameView({ s, media }: { s: FrameShape; media: MediaUrl }) {
  const url = s.picture ? media(s.picture) : null;
  const data = s.chart;
  return (
    <div style={frame(s.xfrm)} data-key={s.layer === 2 ? s.key : undefined}>
      {data ? chartSvg(data, s.xfrm.w, s.xfrm.h, (key, look, box) => <ChartBack key={key} look={look} box={box} media={media} />)
        : s.kids.length ? s.kids.map((k, i) => <ShapeView key={i} s={k} media={media} />)
        : url ? <img src={url} alt="" style={{ width: "100%", height: "100%", display: "block" }} draggable={false} />
        : <><div style={{ position: "absolute", inset: 0, background: "#f4f4f4", border: "1px dashed #a8a8a8" }} /><Label text={s.label} /></>}
    </div>
  );
}

// a group's children are already placed in its frame (model.ts); the group turns and flips them together
function GrpView({ s, media, hideKey, play }: { s: GrpShape; media: MediaUrl; hideKey?: string; play?: boolean }) {
  const x = s.xfrm;
  return (
    <div style={frame(x)} data-key={s.layer === 2 ? s.key : undefined}>
      <div style={{ position: "absolute", inset: 0, transform: x.flipH || x.flipV ? `scale(${x.flipH ? -1 : 1}, ${x.flipV ? -1 : 1})` : undefined }}>
        {s.kids.map((k, i) => <ShapeView key={i} s={k} media={media} hideKey={hideKey} play={play} />)}
      </div>
    </div>
  );
}

export function ShapeView({ s, media, hideKey, play }: { s: Shape; media: MediaUrl; hideKey?: string; play?: boolean }) {
  switch (s.kind) {
    case "sp": return <SpView s={s} media={media} hideText={hideKey === s.key && s.layer === 2} />;
    case "pic": return <PicView s={s} media={media} play={play} />;
    case "table": return <TableView s={s} />;
    case "frame": return <FrameView s={s} media={media} />;
    case "grp": return <GrpView s={s} media={media} hideKey={hideKey} play={play} />;
  }
}

function Background({ paint, w, h, media }: { paint: Paint; w: number; h: number; media: MediaUrl }) {
  const uid = useId().replace(/:/g, "");
  if (paint.kind === "solid" || paint.kind === "none") return <div style={{ position: "absolute", inset: 0, background: paint.kind === "solid" ? paint.color : "#fff" }} />;
  return <svg width={w} height={h} style={{ position: "absolute", left: 0, top: 0 }}><defs><PaintDefs id={`b${uid}`} paint={paint} w={w} h={h} media={media} /></defs><rect width={w} height={h} fill={`url(#b${uid})`} /></svg>;
}

/** A slide at `width` CSS pixels. `children` draw on top in slide points (selection handles, the text being edited). */
export const SlideView = memo(function SlideView({ model, width, media, hideKey, children, className, play, readSlide }: { model: SlideModel; width: number; media: MediaUrl; hideKey?: string; children?: ReactNode; className?: string; play?: boolean; readSlide?: boolean }) {
  const k = width / model.w;
  return (
    <div className={className} data-pptx-read-slide={readSlide && !model.hidden ? model.number : undefined} style={{ width, height: model.h * k, position: "relative", overflow: "hidden", background: "#fff", lineHeight: "normal", letterSpacing: "normal", textTransform: "none", fontKerning: "normal", userSelect: "none" }}>
      <div style={{ position: "absolute", left: 0, top: 0, width: model.w, height: model.h, transform: `scale(${k})`, transformOrigin: "0 0", color: "#000" }}>
        <Background paint={model.bg} w={model.w} h={model.h} media={media} />
        {model.shapes.map((s, i) => (s.fade
          ? <div key={`${s.layer}:${s.key}:${i}`} className="pptx-trans fade" style={{ position: "absolute", inset: 0, animationDuration: "500ms" }}><ShapeView s={s} media={media} play={play} /></div>
          : <ShapeView key={`${s.layer}:${s.key}:${i}`} s={s} media={media} hideKey={hideKey} play={play} />))}
        {children}
      </div>
    </div>
  );
});
