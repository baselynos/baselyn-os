// Typing @ in Studio → Images' prompt: pick one of the references (@1, @2…) or a Library picture, which joins them. The
// prompt then names it by its number (src/lib/mentions.ts), and the server tells the image model which picture each is.
import { Fragment, useEffect, useMemo, useState, type RefObject } from "react";
import { thumbUrl } from "../lib/api";
import { useAssets } from "../lib/assets";
import { MAX_REFS } from "./RefPicker";

type Item = { path: string; name: string; n: number | null }; // n: its number when it's already a reference

export function MentionMenu({ query, refs, box, onPick, onClose }: {
  query: string; refs: string[]; box: RefObject<HTMLTextAreaElement | null>; onPick: (path: string) => void; onClose: () => void;
}) {
  const recent = useAssets("", { recursive: true, type: "image", limit: 48 });
  const [at, setAt] = useState(0);
  const q = query.toLowerCase();
  const items = useMemo(() => {
    const nameOf = (p: string) => p.slice(p.lastIndexOf("/") + 1);
    const mine: Item[] = refs.map((p, k) => ({ path: p, name: nameOf(p), n: k + 1 })).filter((r) => !q || String(r.n) === q || r.name.toLowerCase().includes(q));
    const more: Item[] = refs.length >= MAX_REFS ? [] : recent.filter((a) => !refs.includes(a.path) && (!q || a.name.toLowerCase().includes(q))).slice(0, 8).map((a) => ({ path: a.path, name: a.name, n: null }));
    return [...mine, ...more];
  }, [refs, recent, q]);
  useEffect(() => setAt(0), [q]);
  const on = Math.min(at, Math.max(0, items.length - 1));

  // the keys work from the prompt box: ↑ ↓ to move, ↵ or Tab to put it in, Esc to close; anything else is typing.
  // A listener on the box itself runs before React's (at the root), so ↵ never also types a new line.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
      const stop = () => { e.preventDefault(); e.stopPropagation(); };
      if (e.key === "Escape") { stop(); onClose(); }
      else if (!items.length) return;
      else if (e.key === "ArrowDown" || e.key === "ArrowUp") { stop(); setAt((on + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length); }
      else if (e.key === "Enter" || e.key === "Tab") { stop(); onPick(items[on].path); }
    };
    el.addEventListener("keydown", key);
    return () => el.removeEventListener("keydown", key);
  }, [box, items, on, onPick, onClose]);

  return (
    // mousedown is kept from the prompt box, so a click doesn't close the menu before it lands
    <div className="mention-menu" role="listbox" aria-label="Name a reference in the prompt" onMouseDown={(e) => e.preventDefault()}>
      {items.map((it, k) => (
        <Fragment key={it.path}>
          {(k === 0 || (items[k - 1].n === null) !== (it.n === null)) && <div className="ctx-title">{it.n !== null ? "Your References" : "Add from the Library"}</div>}
          <button type="button" role="option" aria-selected={k === on} className={`mention-item ${k === on ? "on" : ""}`} title={it.name}
            onMouseEnter={() => setAt(k)} onClick={() => onPick(it.path)}>
            <img src={thumbUrl(it.path, 80)} alt="" loading="lazy" />
            <span className="mono mention-n">{it.n !== null ? `@${it.n}` : `@${refs.length + 1}`}</span>
            <span className="ellipsis">{it.name}</span>
          </button>
        </Fragment>
      ))}
      {!items.length && (
        <div className="dim mention-none">
          {refs.length >= MAX_REFS ? `No reference called that. ${MAX_REFS} is the most: take one off to add another.` : q ? "No reference or Library picture called that." : "No pictures in the Library yet. Drop or paste one into the prompt."}
        </div>
      )}
      {items.length > 0 && <div className="mention-keys">↑ ↓ TO PICK · ↵ TO PUT IT IN · ESC TO CLOSE</div>}
    </div>
  );
}
