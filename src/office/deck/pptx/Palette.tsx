// The colour picker the toolbar opens: the deck's theme colours, each with PowerPoint's lighter and darker steps (written
// as theme colours, so they follow the theme), a row of standard colours, "none" where it applies, and "More colours…"
// (the browser's own picker). Chrome in the skin's tokens; the swatches are the deck's colours as they'll be drawn.
import { useEffect, useRef, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { colorOf, css, type ClrMap, type Scheme } from "./color";
import { el } from "./xml";

const THEME = ["bg1", "tx1", "bg2", "tx2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6"];
const NAMES: Record<string, string> = { bg1: "Background 1", tx1: "Text 1", bg2: "Background 2", tx2: "Text 2", accent1: "Accent 1", accent2: "Accent 2", accent3: "Accent 3", accent4: "Accent 4", accent5: "Accent 5", accent6: "Accent 6" };
const STANDARD = ["C00000", "FF0000", "FFC000", "FFFF00", "92D050", "00B050", "00B0F0", "0070C0", "002060", "7030A0"];
type Step = { label: string; mods: [string, number][] };
// lighter / darker steps: a light colour gets darker steps, a dark one lighter steps, the rest some of each
function steps(lum: number): Step[] {
  if (lum > 0.8) return [5, 15, 25, 35, 50].map((d) => ({ label: `${d}% darker`, mods: [["lumMod", (100 - d) * 1000]] }));
  if (lum < 0.2) return [50, 35, 25, 15, 5].map((l) => ({ label: `${l}% lighter`, mods: [["lumMod", (100 - l) * 1000], ["lumOff", l * 1000]] }));
  return [
    ...[80, 60, 40].map((l) => ({ label: `${l}% lighter`, mods: [["lumMod", (100 - l) * 1000], ["lumOff", l * 1000]] as [string, number][] })),
    ...[25, 50].map((d) => ({ label: `${d}% darker`, mods: [["lumMod", (100 - d) * 1000]] as [string, number][] })),
  ];
}
const spec = (val: string, mods: [string, number][]) => `scheme:${val}${mods.length ? `:${mods.map(([k, v]) => `${k}=${v}`).join(",")}` : ""}`;

export function Palette({ at, scheme, map, none, onPick, onClose }: { at: { x: number; y: number }; scheme: Scheme; map: ClrMap; none?: string; onPick: (color: string | "none") => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null), more = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const away = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    setTimeout(() => addEventListener("pointerdown", away), 0);
    addEventListener("keydown", esc);
    return () => { removeEventListener("pointerdown", away); removeEventListener("keydown", esc); };
  }, []);
  const ctx = { scheme, map };
  const color = (val: string, mods: [string, number][] = []) => colorOf(el("a:schemeClr", { val }, mods.map(([k, v]) => el(`a:${k}`, { val: v }))), ctx);
  const pick = (c: string | "none") => { onPick(c); onClose(); };
  const cols = THEME.map((val) => {
    const base = color(val), lum = base ? (0.2126 * base.r + 0.7152 * base.g + 0.0722 * base.b) / 255 : 0.5;
    return { val, base, steps: steps(lum) };
  });
  const left = Math.min(at.x, innerWidth - 250), top = Math.min(at.y, innerHeight - 260);
  return createPortal(
    <div ref={ref} className="pptx-palette" style={{ left, top }} onMouseDown={(e) => e.preventDefault()} role="dialog" aria-label="Colours">
      <div className="label">Theme colours</div>
      <div className="pptx-swatches">
        {cols.map((c) => <button key={c.val} title={NAMES[c.val]} aria-label={NAMES[c.val]} style={{ "--swatch": css(c.base) } as CSSProperties} onClick={() => pick(spec(c.val, []))} />)}
        {[0, 1, 2, 3, 4].map((row) => cols.map((c) => { const st = c.steps[row]; return <button key={`${c.val}${row}`} title={`${NAMES[c.val]}, ${st.label}`} aria-label={`${NAMES[c.val]}, ${st.label}`} style={{ "--swatch": css(color(c.val, st.mods)) } as CSSProperties} onClick={() => pick(spec(c.val, st.mods))} />; }))}
      </div>
      <div className="label">Standard colours</div>
      <div className="pptx-swatches">{STANDARD.map((h) => <button key={h} title={`#${h}`} aria-label={`Colour #${h}`} style={{ "--swatch": `#${h}` } as CSSProperties} onClick={() => pick(`#${h}`)} />)}</div>
      <div className="pptx-palette-acts">
        {none && <button className="btn ghost sm" onClick={() => pick("none")}>{none}</button>}
        <button className="btn ghost sm" onClick={() => { const i = more.current as (HTMLInputElement & { showPicker?: () => void }) | null; if (i?.showPicker) i.showPicker(); else i?.click(); }}>More colours…</button>
        <input ref={more} type="color" className="pptx-palette-more" onChange={(e) => pick(e.target.value)} tabIndex={-1} aria-hidden />
      </div>
    </div>,
    document.body,
  );
}
