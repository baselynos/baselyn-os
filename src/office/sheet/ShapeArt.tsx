// Draws the shapes and text boxes of one drawing anchor (shape.ts reads them): each outline in SVG, its text laid
// over it. A shape with no fill on a dark sheet gets its text and lines lightened, as cell text does.
import { useId, type CSSProperties } from "react";
import { geomPath, isLine, type ShapeView } from "./shape.ts";

const DASH: Record<string, string> = { dash: "6 3", sysDash: "3 1", dot: "1 2", sysDot: "1 1", lgDash: "9 3", dashDot: "6 3 1 3", lgDashDot: "9 3 1 3", sysDashDot: "3 1 1 1" };
const PT = 4 / 3; // px per point: shapes are sized in real pixels, so their text is too
export function ShapeArt({ shapes, w, h, tone }: { shapes: ShapeView[]; w: number; h: number; tone: (color: string, onFill: boolean) => string }) {
  const id = useId().replace(/:/g, "");
  return (
    <div className="sh-shapes" style={{ width: w, height: h }}>
      {shapes.map((s, i) => {
        const x = s.x * w, y = s.y * h, sw = Math.max(1, s.w * w), sh = Math.max(1, s.h * h), filled = !!s.fill;
        const stroke = s.line ? tone(s.line.color, filled) : "none", sw2 = s.line ? s.line.w : 0;
        const flip = s.flipH || s.flipV ? `translate(${s.flipH ? sw : 0} ${s.flipV ? sh : 0}) scale(${s.flipH ? -1 : 1} ${s.flipV ? -1 : 1})` : undefined;
        const box: CSSProperties = { left: x, top: y, width: sw, height: sh, ...(s.rot ? { transform: `rotate(${s.rot}deg)` } : {}) };
        const mark = (kind: string | undefined, end: "s" | "e") => (kind ? `url(#${id}${i}${end})` : undefined);
        return (
          <div key={i} className="sh-shape" style={box}>
            <svg width={sw} height={sh} aria-hidden>
              {s.line && (s.line.head || s.line.tail) && (
                <defs>
                  {(["s", "e"] as const).map((e) => <marker key={e} id={`${id}${i}${e}`} viewBox="0 0 10 10" refX={e === "e" ? 9 : 1} refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse"><path d="M0 0L10 5L0 10Z" fill={stroke} /></marker>)}
                </defs>
              )}
              {isLine(s)
                ? <line x1={s.flipH ? sw : 0} y1={s.flipV ? sh : 0} x2={s.flipH ? 0 : sw} y2={s.flipV ? 0 : sh} stroke={stroke} strokeWidth={sw2} strokeDasharray={s.line?.dash ? DASH[s.line.dash] : undefined} strokeOpacity={s.line?.alpha} markerStart={mark(s.line?.head, "s")} markerEnd={mark(s.line?.tail, "e")} />
                : <path d={geomPath(s, sw, sh)} transform={flip} fill={s.fill ? s.fill.color : "none"} fillOpacity={s.fill?.alpha} stroke={stroke} strokeWidth={sw2} strokeDasharray={s.line?.dash ? DASH[s.line.dash] : undefined} strokeOpacity={s.line?.alpha} strokeLinejoin="round" />}
            </svg>
            {s.text.some((p) => p.runs.length) && (
              <div className={`sh-shape-text${s.wrap ? "" : " nowrap"}`} style={{ padding: `${s.inset[1]}px ${s.inset[2]}px ${s.inset[3]}px ${s.inset[0]}px`, justifyContent: s.anchor === "middle" ? "center" : s.anchor === "bottom" ? "flex-end" : "flex-start", ...(s.vert ? { writingMode: "vertical-rl" } : {}) }}>
                {s.text.map((p, k) => (
                  <div key={k} style={{ textAlign: p.align, fontSize: p.size * PT, minHeight: p.size * PT * 1.2 }}>
                    {p.runs.map((r, j) => r.t === "\n" ? <br key={j} /> : (
                      <span key={j} style={{ fontSize: r.size * PT, fontWeight: r.b ? 700 : 400, fontStyle: r.i ? "italic" : undefined, textDecoration: [r.u ? "underline" : "", r.x ? "line-through" : ""].join(" ").trim() || undefined, color: tone(r.color ?? "#000000", filled), ...(r.font && !/^(Calibri|Aptos( Narrow)?)$/.test(r.font) && /^[\w .-]{1,40}$/.test(r.font) ? { fontFamily: `"${r.font}", var(--ui)` } : {}) }}>{r.t}</span>
                    ))}
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
