// Find-in-page for a rendered conversation (Crew → Search, and the chat or room it opens). Matches become CSS Custom
// Highlight ranges, so the DOM is never touched: React's tree and the sanitized Markdown HTML stay exactly as rendered.
// Text in buttons and [data-nofind] (name/time labels) is skipped. Matching rules: src/lib/crew-find.ts.
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { matcher, parseTerms } from "../lib/crew-find";
import { useStore } from "../lib/store";
import { IconButton } from "./ui";

export type Find = { count: number; at: number; next: () => boolean; prev: () => boolean; go: (i: number) => void };

// ident: which conversation (a new one starts over at `focus`); version: its content changed (recount, stay put).
// focus: a message id (data-doc) to start at, or "last" (stepping back from the next conversation).
export function useFind(root: RefObject<HTMLElement | null>, scroller: RefObject<HTMLElement | null>, q: string, ident: unknown, version: unknown, focus?: number | "last" | null): Find {
  const re = useMemo(() => matcher(parseTerms(q)), [q]);
  const [ranges, setRanges] = useState<Range[]>([]);
  const [at, setAt] = useState(0);
  const [reveal, setReveal] = useState(0);
  const prev = useRef<{ re: RegExp | null; ident: unknown; focus: unknown }>({ re: null, ident: undefined, focus: undefined });

  useEffect(() => {
    const el = root.current;
    const out: Range[] = [];
    if (el && re) {
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
        acceptNode: (n) => (n.parentElement?.closest("button, [data-nofind], textarea, input") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
      });
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        for (const m of (n.nodeValue ?? "").matchAll(re)) {
          if (!m[0]) continue;
          const r = document.createRange();
          r.setStart(n, m.index!); r.setEnd(n, m.index! + m[0].length);
          out.push(r);
        }
      }
    }
    const p = prev.current;
    // start over on a new search, conversation or focus, and when the text first arrives (a chat loads after mount)
    if (p.re?.source !== re?.source || p.ident !== ident || p.focus !== focus || (!ranges.length && out.length)) {
      const docOf = (r: Range) => (r.startContainer.parentElement?.closest("[data-doc]") as HTMLElement | null)?.dataset.doc;
      const i = focus === "last" ? out.length - 1 : focus != null ? out.findIndex((r) => docOf(r) === String(focus)) : 0;
      setAt(Math.max(0, i));
      if (out.length) setReveal((n) => n + 1);
    } else {
      // same search, more text (a gap opened, a reply streamed in): stay on the match you were on
      const cur = ranges[at];
      const j = cur ? out.findIndex((r) => r.startContainer === cur.startContainer && r.startOffset === cur.startOffset) : -1;
      setAt(j >= 0 ? j : Math.min(at, Math.max(0, out.length - 1)));
    }
    setRanges(out);
    prev.current = { re, ident, focus };
  }, [re, ident, version, focus]);

  // highlights: every match, and the current one on top
  useEffect(() => {
    if (typeof Highlight === "undefined" || !("highlights" in CSS)) return;
    CSS.highlights.set("crew-hit", new Highlight(...ranges));
    if (ranges[at]) CSS.highlights.set("crew-hit-now", new Highlight(ranges[at])); else CSS.highlights.delete("crew-hit-now");
    return () => { CSS.highlights.delete("crew-hit"); CSS.highlights.delete("crew-hit-now"); };
  }, [ranges, at]);

  // scroll the current match to the upper third — on the next frame, after the view's own scroll-to-bottom effects
  useEffect(() => {
    if (!reveal) return;
    const f = requestAnimationFrame(() => {
      const r = ranges[at], sc = scroller.current;
      if (!r || !sc) return;
      const rr = r.getBoundingClientRect(), sr = sc.getBoundingClientRect();
      // a chat box floating over the end of the thread (components/ChatFloat.tsx) hides what's behind it: the visible
      // part ends at the box's top (no box: the scroller's bottom, as before)
      const floor = parseFloat(getComputedStyle(sc).getPropertyValue("--chat-float-h")) || 0, seen = sr.height - floor;
      if (rr.top < sr.top + 48 || rr.bottom > sr.bottom - floor - 48) {
        const by = rr.top - sr.top - seen / 3;
        // with a box, the jump is instant and the box's hook is told where the reader now is straight away, so a word
        // streaming in next can't pull them back to the end mid-jump (no box: smooth, as before)
        if (floor) { sc.scrollBy({ top: by, behavior: "instant" }); sc.dispatchEvent(new Event("chat-reveal")); }
        else sc.scrollBy({ top: by, behavior: document.documentElement.dataset.motion === "reduce" ? "auto" : "smooth" });
      }
    });
    return () => cancelAnimationFrame(f);
  }, [reveal]);

  const go = (i: number) => { setAt(i); setReveal((n) => n + 1); };
  return {
    count: ranges.length, at, go,
    next: () => (at < ranges.length - 1 ? (go(at + 1), true) : false),
    prev: () => (at > 0 ? (go(at - 1), true) : false),
  };
}

export const FindCount = ({ find }: { find: Find }) => <span className="mono cs-count">{find.count ? `${find.at + 1} of ${find.count}` : "no matches"}</span>;

// The find bar Crew → Search leaves on a chat or room it opened ("Open in chat"): same highlights, ▲/▼, Enter.
// It shows only on that conversation (target), and × clears it.
export function OpenedFind({ target, root, scroller, version }: { target: string; root: RefObject<HTMLElement | null>; scroller: RefObject<HTMLElement | null>; version: unknown }) {
  const { s, d } = useStore();
  const on = s.crewFind?.target === target;
  const [q, setQ] = useState(s.crewFind?.q ?? "");
  useEffect(() => { if (on) setQ(s.crewFind!.q); }, [on, s.crewFind?.q]);
  const find = useFind(root, scroller, on ? q : "", target, version);
  if (!on) return null;
  const step = (back: boolean) => { if (!(back ? find.prev() : find.next()) && find.count) find.go(back ? find.count - 1 : 0); };
  return (
    <div className="cs-find">
      <label className="cs-find-q">
        <Search size={13} />
        <input value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find in this chat"
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); step(e.shiftKey); } if (e.key === "Escape") d({ type: "crewFind", find: null }); }} />
      </label>
      <FindCount find={find} />
      <IconButton label="Previous match" title="Previous match (Shift+Enter)" icon={<ChevronUp size={14} />} disabled={!find.count} onClick={() => step(true)} />
      <IconButton label="Next match" title="Next match (Enter)" icon={<ChevronDown size={14} />} disabled={!find.count} onClick={() => step(false)} />
      <IconButton label="Close find" icon={<X size={14} />} onClick={() => d({ type: "crewFind", find: null })} />
    </div>
  );
}
