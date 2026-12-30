// Page stamps: page numbers, a header or footer, Bates numbers, a text or picture watermark, on the pages chosen, with
// position, size and opacity. They're part of the edit (undo works) and drawn into the pages when the file saves; on
// screen they show over each page as they'll print.
import { useState } from "react";
import { Hash, ImagePlus, Stamp as StampIcon, Trash2 } from "lucide-react";
import { mul, parseRange, pageTurn, stampPages, stampPlace, stampText, uid, viewMatrix, viewSize, type FontName, type PageRef, type PageStamp, type StampPos } from "./model.ts";
import { CSS_FONT } from "./layer.tsx";
import { IconButton } from "../../components/ui";
import { Dialog } from "../../components/Dialog";

const KINDS: { id: PageStamp["kind"]; label: string }[] = [
  { id: "number", label: "Page numbers" }, { id: "text", label: "Header or footer" }, { id: "bates", label: "Bates numbers" }, { id: "watermark", label: "Watermark" }, { id: "picture", label: "Picture watermark" },
];
const POS: { id: StampPos; label: string }[] = [{ id: "tl", label: "Top left" }, { id: "tc", label: "Top centre" }, { id: "tr", label: "Top right" }, { id: "bl", label: "Bottom left" }, { id: "bc", label: "Bottom centre" }, { id: "br", label: "Bottom right" }];
export function newStamp(kind: PageStamp["kind"]): PageStamp {
  const base = { id: uid("st"), kind, start: 1, size: 10, color: "#111111", opacity: 1, font: "Helvetica" as FontName, margin: 28, angle: 45, pages: "", pos: "bc" as StampPos, text: "" };
  if (kind === "number") return { ...base, text: "Page {page} of {pages}" };
  if (kind === "text") return { ...base, text: "{file}", pos: "tc" };
  if (kind === "bates") return { ...base, text: "ABC", digits: 6, suffix: "", pos: "br", start: 1 };
  if (kind === "watermark") return { ...base, text: "DRAFT", size: 72, color: "#c7392b", opacity: 0.25, pos: "center" };
  return { ...base, opacity: 0.2, pos: "center", angle: 0, scale: 0.5 };
}
let ruler: CanvasRenderingContext2D | null = null;
const measure = (t: string, s: PageStamp) => { ruler ??= document.createElement("canvas").getContext("2d"); if (!ruler) return t.length * s.size * 0.5; ruler.font = `${s.bold ? "bold " : ""}${s.size}px ${CSS_FONT[s.font]}`; return ruler.measureText(t).width; };

/** The stamps over one page, as they'll be drawn (page n of total, `fileName` for {file}). */
export function StampPreview({ page, n, total, turn, scale, stamps, fileName, images }: { page: PageRef; n: number; total: number; turn: number; scale: number; stamps: PageStamp[]; fileName: string; images: Record<string, string> }) {
  const m = viewMatrix(page.box, turn, scale), saved = pageTurn(page);
  // the text's own frame (y down, as SVG draws text) → the page (turned p.rot about its origin) → the screen
  const frame = (x: number, y: number, deg: number) => { const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r); return `matrix(${mul(m, mul([c, s, -s, c, x, y], [1, 0, 0, -1, 0, 0])).map((v) => +v.toFixed(5)).join(" ")})`; };
  return (
    <svg className="pdf-stamps" aria-hidden>
      {stamps.map((s) => {
        const k = stampPages(s, total).indexOf(n - 1);
        if (k < 0) return null;
        if (s.kind === "picture") {
          const src = s.image ? images[s.image] : undefined, ratio = s.image ? RATIO.get(src ?? "") : undefined;
          if (!src) return null;
          if (ratio === undefined) { const img = new Image(); img.onload = () => RATIO.set(src, img.naturalHeight / img.naturalWidth); img.src = src; }
          const w = viewSize(page.box, saved, 1)[0] * (s.scale ?? 0.5), h = w * (ratio ?? 0.6), p = stampPlace(s, page.box, saved, w, h);
          return <image key={s.id} href={src} x={0} y={-h} width={w} height={h} opacity={s.opacity} transform={frame(p.x, p.y, p.rot)} preserveAspectRatio="none" />;
        }
        const t = stampText(s, n, total, k, fileName), p = stampPlace(s, page.box, saved, measure(t, s));
        return <text key={s.id} x={0} y={0} transform={frame(p.x, p.y, p.rot)} fontSize={s.size} fontFamily={CSS_FONT[s.font]} fontWeight={s.bold ? 700 : 400} fill={s.color} opacity={s.opacity} xmlSpace="preserve">{t}</text>;
      })}
    </svg>
  );
}
const RATIO = new Map<string, number>();

export function StampsDialog({ stamps, count, onChange, onPicture, onClose }: { stamps: PageStamp[]; count: number; onChange: (list: PageStamp[]) => void; onPicture: (file: File) => Promise<string | null>; onClose: () => void }) {
  const [edit, setEdit] = useState<PageStamp | null>(stamps[0] ?? null);
  const set = (p: Partial<PageStamp>) => { if (!edit) return; const n = { ...edit, ...p }; setEdit(n); onChange(stamps.some((s) => s.id === n.id) ? stamps.map((s) => (s.id === n.id ? n : s)) : [...stamps, n]); };
  const add = (kind: PageStamp["kind"]) => { const n = newStamp(kind); setEdit(n); if (kind !== "picture") onChange([...stamps, n]); };
  const badPages = !!edit?.pages.trim() && !parseRange(edit.pages, count);
  const label = (s: PageStamp) => (s.kind === "picture" ? "Picture watermark" : s.kind === "bates" ? `Bates ${stampText(s, 1, count, 0, "")}` : `${KINDS.find((k) => k.id === s.kind)!.label}: ${s.text}`);
  return (
    <Dialog title="Page Numbers, Headers and Watermarks" icon={<StampIcon size={14} aria-hidden />} onClose={onClose} size="wide" className="pdf-modal pdf-stamps-dialog" bodyClassName="pdf-form" footer={<><span className="grow" /><button className="btn primary" onClick={onClose}>Done</button></>}>
          <div className="pdf-row" style={{ justifyContent: "flex-start" }}>{KINDS.map((k) => <button key={k.id} className="btn sm" onClick={() => add(k.id)}>{k.id === "picture" ? <ImagePlus size={12} /> : <Hash size={12} />} {k.label}</button>)}</div>
          {stamps.length > 0 && <div className="pdf-parts">{stamps.map((s) => (
            <div key={s.id} className={`pdf-part${edit?.id === s.id ? " on" : ""}`}><button className="btn sm ghost grow ellipsis" style={{ justifyContent: "flex-start" }} onClick={() => setEdit(s)}>{label(s)}</button>
              <IconButton label="Take it off" onClick={() => { onChange(stamps.filter((x) => x.id !== s.id)); if (edit?.id === s.id) setEdit(null); }} icon={<Trash2 size={13} />} /></div>))}</div>}
          {edit && (
            <div className="pdf-stamp-edit">
              {edit.kind === "picture" ? (
                <label><span className="label">Picture</span><input className="input" type="file" accept="image/*" onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; const key = await onPicture(f); if (key) set({ image: key }); }} /></label>
              ) : edit.kind === "bates" ? (
                <div className="pdf-row" style={{ justifyContent: "flex-start", alignItems: "end" }}>
                  <label><span className="label">Prefix</span><input className="input" value={edit.text} onChange={(e) => set({ text: e.target.value })} /></label>
                  <label><span className="label">First number</span><input className="input pdf-num" type="number" min={0} value={edit.start} onChange={(e) => set({ start: Math.max(0, Math.round(+e.target.value)) })} /></label>
                  <label><span className="label">Digits</span><input className="input pdf-num" type="number" min={1} max={12} value={edit.digits ?? 6} onChange={(e) => set({ digits: Math.max(1, Math.min(12, Math.round(+e.target.value))) })} /></label>
                  <label><span className="label">Suffix</span><input className="input" value={edit.suffix ?? ""} onChange={(e) => set({ suffix: e.target.value })} /></label>
                </div>
              ) : (
                <label><span className="label">Words</span><input className="input" value={edit.text} onChange={(e) => set({ text: e.target.value })} />
                  <span className="dim pdf-note">{"{page}"} is the page number, {"{pages}"} how many there are, {"{date}"} today, {"{file}"} the file's name.{edit.kind === "number" ? " Numbers start at the first number below." : ""}</span></label>
              )}
              <div className="pdf-row" style={{ justifyContent: "flex-start", alignItems: "end" }}>
                {edit.kind !== "watermark" && edit.kind !== "picture" && <label><span className="label">Where</span><select className="select" value={edit.pos} onChange={(e) => set({ pos: e.target.value as StampPos })}>{POS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select></label>}
                {edit.kind === "number" && <label><span className="label">First number</span><input className="input pdf-num" type="number" min={0} value={edit.start} onChange={(e) => set({ start: Math.max(0, Math.round(+e.target.value)) })} /></label>}
                {edit.kind !== "picture" && <>
                  <label><span className="label">Font</span><select className="select" value={edit.font} onChange={(e) => set({ font: e.target.value as FontName })}><option>Helvetica</option><option>Times</option><option>Courier</option></select></label>
                  <label className="pdf-inline"><input type="checkbox" checked={!!edit.bold} onChange={(e) => set({ bold: e.target.checked })} /> Bold</label>
                  <label><span className="label">Size</span><input className="input pdf-num" type="number" min={4} max={200} value={edit.size} onChange={(e) => set({ size: Math.max(4, Math.min(200, +e.target.value || 10)) })} /></label>
                  <label><span className="label">Colour</span><input className="input" type="color" value={edit.color} onChange={(e) => set({ color: e.target.value })} /></label>
                </>}
                {(edit.kind === "watermark" || edit.kind === "picture") && <label><span className="label">Slope</span><input className="input pdf-num" type="number" min={-90} max={90} value={edit.angle} onChange={(e) => set({ angle: Math.max(-90, Math.min(90, +e.target.value || 0)) })} /></label>}
                {edit.kind === "picture" && <label><span className="label">Width (% of page)</span><input className="input pdf-num" type="number" min={5} max={100} value={Math.round((edit.scale ?? 0.5) * 100)} onChange={(e) => set({ scale: Math.max(0.05, Math.min(1, (+e.target.value || 50) / 100)) })} /></label>}
                <label><span className="label">Opacity %</span><input className="input pdf-num" type="number" min={5} max={100} value={Math.round(edit.opacity * 100)} onChange={(e) => set({ opacity: Math.max(0.05, Math.min(1, (+e.target.value || 100) / 100)) })} /></label>
                {edit.kind !== "watermark" && edit.kind !== "picture" && <label><span className="label">Margin (pt)</span><input className="input pdf-num" type="number" min={0} max={200} value={edit.margin} onChange={(e) => set({ margin: Math.max(0, Math.min(200, +e.target.value || 0)) })} /></label>}
              </div>
              <label><span className="label">Pages</span><input className="input" value={edit.pages} onChange={(e) => set({ pages: e.target.value })} placeholder={`All ${count}`} aria-invalid={badPages} />
                <span className="dim pdf-note">{badPages ? `Write page numbers from 1 to ${count}, like 2-${count} or 1, 3.` : "Empty means every page. \"2-\" skips the first page."}</span></label>
            </div>
          )}
          <p className="dim pdf-note">They show on the pages now and are drawn into them when the file saves, marked so screen readers skip them. Undo takes a change back.</p>
        </Dialog>
  );
}
