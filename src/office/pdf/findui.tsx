// Find fields in the editor: the places a flat PDF asks to be filled in (findfields.ts), shown over its pages as soft
// blue boxes. A click on one types into it (sized to fit, sitting on its rule), a check square ticks or unticks, a comb
// takes one character a box; what's typed is the same text, boxed text or check mark the Type, Boxed text and Check
// tools place. One can be dismissed, or all of them; "Make fillable" writes a copy with real form fields there.
import { X, ScanSearch, FileCheck2 } from "lucide-react";
import { at, viewMatrix, type PageRef } from "./model.ts";
import type { Found } from "./findfields.ts";

/** A suggestion on screen: the page it's on (the editor's page id), and the object typed or ticked into it, if any. */
export type Sugg = Found & { pageId: string; obj?: string };
export type FoundCtl = { use: (s: Sugg) => void; dismiss: (id: string) => void };

const KIND = { text: "a place to write", check: "a check box", comb: "a row of boxes" } as const;

/** The suggestions over one page. A text place that's been typed into is hidden (its words show instead); a ticked
 *  square stays, lighter, so a click unticks it. */
export function FoundMarks({ page, turn, scale, list, live, ctl }: { page: PageRef; turn: number; scale: number; list: Sugg[]; live: Set<string>; ctl: FoundCtl }) {
  const m = viewMatrix(page.box, turn, scale);
  return (
    <div className="pdf-found">
      {list.map((s) => {
        if (s.kind !== "check" && s.obj && live.has(s.obj)) return null;
        const [x0, y0] = at(m, s.rect[0], s.rect[1]), [x1, y1] = at(m, s.rect[0] + s.rect[2], s.rect[1] + s.rect[3]);
        const style = { left: Math.min(x0, x1), top: Math.min(y0, y1), width: Math.abs(x1 - x0), height: Math.abs(y1 - y0) };
        const ticked = s.kind === "check" && !!s.obj && live.has(s.obj), what = s.label ? `${s.label} (${KIND[s.kind]})` : KIND[s.kind];
        return (
          <div key={s.id} className={`pdf-sugg ${s.kind}${ticked ? " ticked" : ""}`} style={style} data-sugg={s.id}>
            <button className="pdf-sugg-hit" onClick={() => ctl.use(s)} title={s.kind === "check" ? `${ticked ? "Untick" : "Tick"}: ${what}` : `Fill in: ${what}`} aria-label={s.kind === "check" ? `${ticked ? "Untick" : "Tick"} ${what}` : `Fill in ${what}`} aria-pressed={s.kind === "check" ? ticked : undefined} />
            <button className="pdf-sugg-x" onClick={() => ctl.dismiss(s.id)} title="Not a place to fill in" aria-label={`Dismiss ${what}`}><X size={9} /></button>
          </div>
        );
      })}
    </div>
  );
}

/** The bar while suggestions show: how many, Make fillable, Dismiss all. */
export function FoundBar({ list, pages, busy, onMake, onClear }: { list: Sugg[]; pages: number; busy: boolean; onMake: () => void; onClear: () => void }) {
  const n = list.length, on = new Set(list.map((s) => s.pageId)).size, scans = list.some((s) => s.scan);
  return (
    <div className="pdf-opts pdf-foundbar" role="region" aria-label="Places to fill in">
      <ScanSearch size={13} className="dim" />
      <span className="label">Find fields</span>
      <span role="status">{n ? `${n} place${n === 1 ? "" : "s"} to fill in${pages > 1 ? ` on ${on} page${on === 1 ? "" : "s"}` : ""}` : "Every suggestion dismissed"}</span>
      <span className="dim pdf-hint">Click one to type in it; a square ticks. {scans ? "A scanned page has no words to name its places by. " : ""}Dismiss any that aren't.</span>
      <span className="grow" />
      <button className="btn sm primary" disabled={!n || busy} onClick={onMake} title="Write a copy of this PDF with real form fields at these places, named from their labels, next to this one"><FileCheck2 size={12} /> Make fillable</button>
      <button className="btn sm" onClick={onClear} title="Take every suggestion away (what's typed into them stays)"><X size={12} /> Dismiss all</button>
    </div>
  );
}
