// The column beside the page: Helper (helper.tsx), Comments (the comment margin, comments.tsx, exactly as it was: each
// thread level with its text) and, on an OS with a Winston AI key, AI check (aicheck.tsx). It opens on Comments when
// the document has comments, else on Helper; it can be folded to a thin rail or made wider, and that choice is
// remembered in this browser.
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronsLeft, ChevronsRight, MessageSquare, PanelRightClose, PanelRightOpen, ScanText, Sparkles } from "lucide-react";
import { stopMics } from "./dictation";
import { IconButton } from "../../components/ui";
import { PanelHead } from "../panel";

export type SideTab = "helper" | "comments" | "aicheck";
const KEY = "bwos.doc.side";
type Shape = { open: boolean; wide: boolean };
const read = (): Shape => { try { const v = JSON.parse(localStorage.getItem(KEY) ?? "{}"); return { open: v.open !== false, wide: v.wide === true }; } catch { return { open: true, wide: false }; } };
/** The column's shape (open or folded, normal or wide), remembered; and which tab shows. */
export function useSide(hasComments: boolean) {
  const [shape, setShape] = useState<Shape>(read);
  const [tab, setTab] = useState<SideTab>(hasComments ? "comments" : "helper");
  const save = (s: Shape) => { setShape(s); try { localStorage.setItem(KEY, JSON.stringify(s)); } catch {} };
  return {
    ...shape, tab, setTab,
    show: (t: SideTab) => { setTab(t); if (!shape.open) save({ ...shape, open: true }); },
    toggle: () => save({ ...shape, open: !shape.open }),
    widen: () => save({ ...shape, wide: !shape.wide }),
  };
}
export type Side = ReturnType<typeof useSide>;
/** Whether the window has room for the column (a phone doesn't: the page gets the width). */
export { useRoomForSide } from "../../lib/viewport";
/** How wide the column is, for fitting the page beside it. */
export const sideWidth = (s: Side) => (s.open ? (s.wide ? 400 : 260) : 30);

export function DocSide({ side, comments, count, helper, aicheck = null, scroll }: { side: Side; comments: ReactNode | null; count: number; helper: (height: number, shown: boolean) => ReactNode; aicheck?: ((height: number) => ReactNode) | null; scroll: React.RefObject<HTMLDivElement | null> }) {
  // the helper stays in view while the page scrolls: as tall as the visible part of the sheet, under the tabs
  // (and never taller than the page beside it, or it slides under the tabs at the end of the page)
  const [height, setHeight] = useState(480);
  const me = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scroll.current, col = me.current?.parentElement?.querySelector<HTMLElement>(".doc-paper"); // the page beside it
    if (!el) return;
    const fit = () => setHeight(Math.max(240, Math.min(el.clientHeight - 64, (col?.clientHeight ?? 1e6) - 48)));
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    if (col) ro.observe(col);
    return () => ro.disconnect();
  }, [scroll, side.open]);
  // the helper stays mounted whatever shows (the Comments tab, the folded rail): what it was asked, its answers and
  // suggestions, and a question half typed are still there when it's opened again. Hidden, it's told so: its mic
  // stops (what was said up to then is still written), so nothing records out of sight
  const tab = (side.tab === "comments" && comments === null) || (side.tab === "aicheck" && !aicheck) ? "helper" : side.tab;
  const helperShown = side.open && tab === "helper";
  useEffect(() => { if (!helperShown) stopMics("helper"); }, [helperShown]);
  return (
    <div className={`doc-side ${!side.open ? "folded" : side.wide ? "wide" : ""}`} data-tab={side.open ? tab : undefined} ref={me} aria-label={side.open ? undefined : "Helper and comments (folded)"}>
      {side.open ? (
        <PanelHead key="head" tabs={{ label: "Helper and comments", value: tab, onChange: side.setTab, items: [
          { id: "helper", label: <><Sparkles size={12} aria-hidden /> Helper</> },
          ...(comments !== null ? [{ id: "comments" as const, label: <><MessageSquare size={12} aria-hidden /> Comments</>, count, countLabel: `${count} comment${count === 1 ? "" : "s"}` }] : []),
          ...(aicheck ? [{ id: "aicheck" as const, label: <><ScanText size={12} aria-hidden /> {side.wide ? "AI Check" : "AI"}</>, title: "AI Check: score how much reads as written by AI (Winston AI)" }] : []),
        ] }} onClose={side.toggle} closeLabel="Fold the panel" closeIcon={<PanelRightClose size={13} />}>
          <IconButton label={side.wide ? "Narrower" : "Wider"} onClick={side.widen} icon={side.wide ? <ChevronsRight size={13} /> : <ChevronsLeft size={13} />} />
        </PanelHead>
      ) : (
        <div key="rail" className="doc-side-rail">
          <IconButton label="Open the helper" onClick={() => side.show("helper")} icon={<Sparkles size={14} />} />
          {comments !== null && <IconButton label={`Open the comments (${count})`} onClick={() => side.show("comments")} icon={<><MessageSquare size={14} />{count > 0 && <i>{count}</i>}</>} />}
          {aicheck && <IconButton label="Open AI check" onClick={() => side.show("aicheck")} icon={<ScanText size={14} />} />}
          <IconButton label="Open the panel" onClick={side.toggle} icon={<PanelRightOpen size={14} />} />
        </div>
      )}
      <div key="helper" className="doc-side-body" hidden={!helperShown}>{helper(height, helperShown)}</div>
      {/* (AI check stays mounted too: its score and list are still there when the tab is opened again) */}
      {aicheck && <div key="aicheck" className="doc-side-body" hidden={!(side.open && tab === "aicheck")}>{aicheck(height)}</div>}
      {side.open && tab === "comments" ? <Fragment key="comments">{comments}</Fragment> : null}
    </div>
  );
}
