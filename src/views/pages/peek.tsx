// Pages: the side peek, a database row opened beside its database (its title, properties and body), with "open as a
// page" for when it needs the whole screen.
import { useEffect, useState } from "react";
import { Maximize2 } from "lucide-react";
import { Button } from "../../components/ui";
import { SidePanel } from "../../components/Dialog";
import { BlockEditor } from "./editor";
import { RowProps } from "./db";
import { flush, onConflict, save, usePage } from "./data";
import { IconPicker, anchorOf, type Anchor } from "./menus";
import { MusicVideo } from "./music-video";
import { closePeek, usePeek } from "./peek-store";

export function PeekHost({ onOpen }: { onOpen: (id: string) => void }) {
  const peek = usePeek();
  // Escape with the focus on the page behind it closes it too (in it, the panel's own Escape does; over a popover, the
  // popover takes it first)
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && peek && !document.querySelector(".pg-pop")) closePeek(); }; window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [peek]);
  if (!peek) return null;
  const close = () => { void flush(peek.row); closePeek(); };
  return (
    <SidePanel backdrop label="Row" className="pg-peek" onClose={close}
      actions={<Button kind="ghost" size="sm" icon={<Maximize2 size={12} />} onClick={() => { close(); onOpen(peek.row); }}>Open as a page</Button>}>
      <RowBody id={peek.row} onOpen={(id) => { close(); onOpen(id); }} key={peek.row} />
    </SidePanel>
  );
}

function RowBody({ id, onOpen }: { id: string; onOpen: (id: string) => void }) {
  const { page, error } = usePage(id);
  const [reset, setReset] = useState(0);
  const [iconAt, setIconAt] = useState<Anchor | null>(null);
  useEffect(() => onConflict((pid) => { if (pid === id) setReset((n) => n + 1); }), [id]);
  useEffect(() => () => { void flush(id); }, [id]);
  if (error) return <div className="pg-peek-body"><p className="dim">This row isn't here anymore.</p></div>;
  if (!page) return <div className="pg-peek-body"><p className="dim">Loading…</p></div>;
  return (
    <div className="pg-peek-body pg-page">
      <button type="button" className="pg-icon sm" onClick={(e) => setIconAt(anchorOf(e.currentTarget))}>{page.icon || "📄"}</button>
      <TitleField id={id} title={page.title} locked={!!page.synced && !!page.db} />
      <RowProps row={page} onOpen={onOpen} />
      <MusicVideo row={page} />
      <BlockEditor key={`${id}:${reset}`} pageId={id} blocks={page.body} onChange={(body) => save(id, { body })} onOpen={onOpen} />
      {iconAt && <IconPicker at={iconAt} onClose={() => setIconAt(null)} onPick={(icon) => save(id, { icon }, 0)} />}
    </div>
  );
}

/** A page's title: plain text, saved as you type; Enter goes to the first line of the body. */
export function TitleField({ id, title, big = false, locked = false }: { id: string; title: string; big?: boolean; locked?: boolean }) {
  const [el, setEl] = useState<HTMLHeadingElement | null>(null);
  useEffect(() => { if (el && document.activeElement !== el && el.textContent !== title) el.textContent = title; }, [el, title]);
  // a synced row keeps the name it has where it comes from (School)
  if (locked) return <h1 className={`pg-title ${big ? "big" : ""}`} title="Synced: renamed where it comes from">{title || "Untitled"}</h1>;
  return (
    <h1 ref={setEl} className={`pg-title ${big ? "big" : ""}`} contentEditable suppressContentEditableWarning data-ph="Untitled" spellCheck
      onInput={(e) => save(id, { title: (e.currentTarget.textContent ?? "").replace(/\s+/g, " ").slice(0, 300) }, 500)}
      onKeyDown={(e) => {
        if (e.key === "Enter") { e.preventDefault(); const first = e.currentTarget.closest(".pg-page")?.querySelector<HTMLElement>("[data-ed]"); first?.focus(); }
      }}
      onPaste={(e) => { e.preventDefault(); document.execCommand("insertText", false, e.clipboardData.getData("text/plain").replace(/\s+/g, " ")); }} />
  );
}
