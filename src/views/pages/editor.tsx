// Pages: the block editor. A page body is a list of blocks (lib/pages-model.ts); each line is its own contenteditable,
// so typing never re-renders the text under the caret. The structure (split, merge, indent, turn into, move) changes
// the block list and the caret is put back where it belongs. Typed shortcuts, like Notion's:
//   /            the command menu (a block type, a sub-page, a database, a link to a page)
//   @            link a page (a mention, which shows as "Linked from" on that page)
//   # ## ###     headings · - or * a bullet · 1. a numbered item · [] a to-do · > a quote · ``` code · --- a divider
//   ⌘B ⌘I ⌘U ⌘⇧S ⌘E ⌘K  bold, italic, underline, strikethrough, code, link · Tab / ⇧Tab indent and outdent a list item
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ChevronRight, GripVertical, Plus, Trash2, Copy, Type } from "lucide-react";
import { useTouchInput } from "../../components/ContextMenu";
import { cleanInline, newId, plainText, walk, type Block, type BlockType } from "../../lib/pages-model";
import { anchorOf, caretAnchor, ItemList, MenuPop, Popover, PromptPop, useListNav, IconPicker, type Anchor, type Item } from "./menus";
import { createPage, recent, saveSchema, search, softly, useDebounced, useTree } from "./data";
import { DbBlock } from "./db";
import { IconButton } from "../../components/ui";

// ── text positions inside one line ───────────────────────
function texts(el: Node): Text[] { const out: Text[] = []; const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) out.push(n as Text); return out; }
export function caretOffset(el: HTMLElement): number | null {
  const s = window.getSelection();
  if (!s?.rangeCount || !el.contains(s.anchorNode)) return null;
  const r = document.createRange(); r.selectNodeContents(el); r.setEnd(s.anchorNode!, s.anchorOffset);
  return r.toString().length;
}
function rangeAt(el: HTMLElement, start: number, end = start): Range {
  const r = document.createRange();
  const t = texts(el);
  const point = (off: number): [Node, number] => {
    let acc = 0;
    for (const n of t) { if (acc + n.length >= off) return [n, off - acc]; acc += n.length; }
    return t.length ? [t[t.length - 1], t[t.length - 1].length] : [el, el.childNodes.length];
  };
  const [a, ao] = point(start), [b, bo] = point(end);
  r.setStart(a, ao); r.setEnd(b, bo);
  return r;
}
export function setCaret(el: HTMLElement, off: number | "end" | "start") {
  el.focus({ preventScroll: true });
  const len = (el.textContent ?? "").length;
  const r = off === "end" ? rangeAt(el, len) : off === "start" ? rangeAt(el, 0) : rangeAt(el, Math.min(off, len));
  const s = window.getSelection(); s?.removeAllRanges(); s?.addRange(r);
  el.closest(".pg-blk")?.scrollIntoView({ block: "nearest" });
}
const htmlOf = (frag: DocumentFragment) => { const d = document.createElement("div"); d.append(frag); return d.innerHTML; };
function splitAtCaret(el: HTMLElement): { before: string; after: string } {
  const s = window.getSelection()!;
  const r = s.getRangeAt(0);
  r.deleteContents();
  const a = document.createRange(); a.selectNodeContents(el); a.setEnd(r.startContainer, r.startOffset);
  const b = document.createRange(); b.selectNodeContents(el); b.setStart(r.startContainer, r.startOffset);
  return { before: htmlOf(a.cloneContents()), after: htmlOf(b.cloneContents()) };
}
const atLineEdge = (el: HTMLElement, edge: "top" | "bottom") => {
  const c = caretAnchor(); if (!c) return true;
  const r = el.getBoundingClientRect();
  return edge === "top" ? c.y - r.top < (c.h ?? 18) * 0.9 : r.bottom - (c.y + (c.h ?? 18)) < (c.h ?? 18) * 0.9;
};
const isEmpty = (html: string | undefined) => !plainText(html ?? "") && !/<br>/.test(html ?? "");

// ── the block list as a tree ─────────────────────────────
type Loc = { list: Block[]; i: number; parent: Block | null };
function locate(list: Block[], id: string, parent: Block | null = null): Loc | null {
  for (let i = 0; i < list.length; i++) {
    if (list[i].id === id) return { list, i, parent };
    if (list[i].children) { const f = locate(list[i].children!, id, list[i]); if (f) return f; }
  }
  return null;
}
/** The editable lines in reading order (a closed toggle's body is skipped): for the arrow keys and merging. */
function order(list: Block[], out: Block[] = []): Block[] {
  for (const b of list) { out.push(b); if (b.children && (b.type !== "toggle" || b.open)) order(b.children, out); }
  return out;
}
const EDITABLE = new Set<BlockType>(["text", "h1", "h2", "h3", "bullet", "number", "todo", "toggle", "quote", "callout", "code"]);
const LISTISH = new Set<BlockType>(["bullet", "number", "todo"]);
const NESTS = new Set<BlockType>(["bullet", "number", "todo", "toggle", "quote", "callout"]);
const CONTINUES = new Set<BlockType>(["bullet", "number", "todo"]);
const PLACEHOLDER: Partial<Record<BlockType, string>> = {
  text: "Type / for commands, @ to link a page", h1: "Heading 1", h2: "Heading 2", h3: "Heading 3", bullet: "List", number: "List",
  todo: "To-do", toggle: "Toggle", quote: "Quote", callout: "Write something", code: "Code",
};
const MARKDOWN: [RegExp, BlockType][] = [[/^#$/, "h1"], [/^##$/, "h2"], [/^###$/, "h3"], [/^[-*]$/, "bullet"], [/^1[.)]$/, "number"], [/^\[\s?\]$/, "todo"], [/^>$/, "quote"], [/^```$/, "code"]];

type Menu = { kind: "slash" | "mention"; id: string; start: number; at: Anchor } | null;
type Focus = { id: string; at: number | "start" | "end" } | null;

export function BlockEditor({ pageId, blocks: initial, onChange, onOpen, readOnly = false }: {
  pageId: string; blocks: Block[]; onChange: (b: Block[]) => void; onOpen: (id: string) => void; readOnly?: boolean;
}) {
  const doc = useRef<Block[]>(initial.length ? structuredClone(initial) : [{ id: newId(), type: "text", text: "" }]);
  const [, bump] = useState(0);
  const focus = useRef<Focus>(null);
  const [menu, setMenu] = useState<Menu>(null);
  const [query, setQuery] = useState("");
  const [blockMenu, setBlockMenu] = useState<{ id: string; at: Anchor } | null>(null);
  const [linkAt, setLinkAt] = useState<{ el: HTMLElement; range: Range; at: Anchor } | null>(null);
  const [emojiFor, setEmojiFor] = useState<{ id: string; at: Anchor } | null>(null);
  const drag = useRef<string | null>(null);
  const [dropAt, setDropAt] = useState<{ id: string; side: "before" | "after" } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  // a finger or the Pencil: the grip isn't draggable (Safari would lift it instead of opening its menu) and the + beside
  // it is put away for a finger's room (pages.css), so the grip's menu adds a line below and moves the block instead
  const touchIn = useTouchInput();

  // the blocks are read once: a page that changed somewhere else remounts the editor (PageView keys it on a reset count)

  const commit = useCallback((refocus?: Focus) => { if (refocus !== undefined) focus.current = refocus; bump((n) => n + 1); onChange(structuredClone(doc.current)); }, [onChange]);
  const changedText = useCallback(() => onChange(structuredClone(doc.current)), [onChange]);
  useLayoutEffect(() => {
    const f = focus.current; if (!f) return;
    focus.current = null;
    const el = root.current?.querySelector<HTMLElement>(`[data-ed="${f.id}"]`);
    if (el) setCaret(el, f.at);
  });

  const elOf = (id: string) => root.current?.querySelector<HTMLElement>(`[data-ed="${id}"]`) ?? null;
  const textOf = (id: string) => { const el = elOf(id); return el ? el.innerHTML : locate(doc.current, id)?.list[0]?.text ?? ""; };
  const sync = (id: string) => { const l = locate(doc.current, id); const el = elOf(id); if (l && el) l.list[l.i].text = l.list[l.i].type === "code" ? el.innerText : el.innerHTML; };

  // ── structure ──────────────────────────────────────────
  const insertAfter = (id: string, b: Block, asChild = false) => {
    const l = locate(doc.current, id); if (!l) return;
    const cur = l.list[l.i];
    if (asChild) (cur.children ??= []).unshift(b); else l.list.splice(l.i + 1, 0, b);
  };
  const remove = (id: string) => { const l = locate(doc.current, id); if (l) l.list.splice(l.i, 1); if (!doc.current.length) doc.current.push({ id: newId(), type: "text", text: "" }); };
  const turnInto = (id: string, type: BlockType) => {
    const l = locate(doc.current, id); if (!l) return;
    const b = l.list[l.i];
    sync(id);
    b.type = type;
    if (type === "todo") b.checked ??= false;
    if (type === "toggle") b.open ??= true;
    if (type === "callout") b.emoji ??= "💡";
    if (type === "code") b.text = plainText(b.text ?? "");
    if (!NESTS.has(type) && b.children?.length) { l.list.splice(l.i + 1, 0, ...b.children); delete b.children; }
    commit({ id, at: "end" });
  };
  const indent = (id: string) => {
    const l = locate(doc.current, id); if (!l || l.i === 0) return;
    const prev = l.list[l.i - 1];
    if (!NESTS.has(prev.type)) return;
    sync(id);
    const at = caretOffset(elOf(id)!) ?? "end";
    const [b] = l.list.splice(l.i, 1);
    (prev.children ??= []).push(b);
    if (prev.type === "toggle") prev.open = true;
    commit({ id, at });
  };
  const outdent = (id: string) => {
    const l = locate(doc.current, id); if (!l?.parent) return false;
    const p = locate(doc.current, l.parent.id)!;
    sync(id);
    const at = caretOffset(elOf(id)!) ?? "end";
    const [b] = l.list.splice(l.i, 1);
    // the items after it come along as its own children, as in Notion
    const rest = l.list.splice(l.i);
    if (rest.length) (b.children ??= []).push(...rest);
    if (!l.parent.children?.length) delete l.parent.children;
    p.list.splice(p.i + 1, 0, b);
    commit({ id, at });
    return true;
  };

  // ── keys ───────────────────────────────────────────────
  const onKey = (e: React.KeyboardEvent<HTMLElement>, b: Block) => {
    const el = e.currentTarget;
    if (menu && menu.id === b.id && navRef.current?.(e)) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === "b" || k === "i" || k === "u") { e.preventDefault(); document.execCommand(k === "b" ? "bold" : k === "i" ? "italic" : "underline"); sync(b.id); changedText(); return; }
      if (k === "s" && e.shiftKey) { e.preventDefault(); document.execCommand("strikeThrough"); sync(b.id); changedText(); return; }
      if (k === "e") { e.preventDefault(); wrapCode(el); sync(b.id); changedText(); return; }
      if (k === "k") { e.preventDefault(); const s = window.getSelection(); if (s?.rangeCount && !s.isCollapsed) setLinkAt({ el, range: s.getRangeAt(0).cloneRange(), at: caretAnchor() ?? anchorOf(el) }); return; }
    }
    if (b.type === "code") {
      if (e.key === "Tab") { e.preventDefault(); document.execCommand("insertText", false, "  "); return; }
      if (e.key === "Enter" && !(mod || e.shiftKey)) return; // a newline inside the code
      if (e.key === "Enter" && mod) { e.preventDefault(); sync(b.id); const nb: Block = { id: newId(), type: "text", text: "" }; insertAfter(b.id, nb); commit({ id: nb.id, at: "start" }); return; }
    }
    if (e.key === "Enter" && !e.shiftKey && b.type !== "code") {
      e.preventDefault();
      if (CONTINUES.has(b.type) && isEmpty(el.innerHTML)) { if (!outdent(b.id)) turnInto(b.id, "text"); return; }
      const { before, after } = splitAtCaret(el);
      const l = locate(doc.current, b.id)!;
      l.list[l.i].text = before;
      const type: BlockType = CONTINUES.has(b.type) ? b.type : "text";
      const nb: Block = { id: newId(), type, text: after, ...(type === "todo" ? { checked: false } : {}) };
      // Enter in an open toggle with text starts its body; a split in front of a line's children keeps them below
      if (b.type === "toggle" && b.open && !after) { insertAfter(b.id, nb, true); }
      else if (b.children?.length && !after && CONTINUES.has(b.type)) { b.children.unshift(nb); }
      else insertAfter(b.id, nb);
      el.innerHTML = before;
      commit({ id: nb.id, at: "start" });
      return;
    }
    if (e.key === "Enter" && e.shiftKey && b.type !== "code") { e.preventDefault(); document.execCommand("insertLineBreak"); sync(b.id); changedText(); return; }
    if (e.key === "Tab") { e.preventDefault(); if (e.shiftKey) outdent(b.id); else indent(b.id); return; }
    const sel = window.getSelection();
    const collapsed = !!sel?.isCollapsed;
    const off = caretOffset(el);
    if (e.key === "Backspace" && collapsed && off === 0) {
      e.preventDefault();
      if (b.type !== "text") { if (LISTISH.has(b.type) && outdent(b.id)) return; turnInto(b.id, "text"); return; }
      const l = locate(doc.current, b.id)!;
      if (l.parent && l.i === 0 && !l.list.slice(1).length) { if (outdent(b.id)) return; }
      const seq = order(doc.current);
      const at = seq.findIndex((x) => x.id === b.id);
      const prev = seq.slice(0, at).reverse().find(Boolean);
      if (!prev) return;
      if (!EDITABLE.has(prev.type)) { remove(prev.id); commit({ id: b.id, at: "start" }); return; }
      sync(prev.id); sync(b.id);
      const join = plainText(prev.text ?? "").length;
      prev.text = prev.type === "code" ? (prev.text ?? "") + plainText(b.text ?? "") : (prev.text ?? "") + (b.text ?? "");
      const kids = locate(doc.current, b.id)!.list[locate(doc.current, b.id)!.i].children;
      remove(b.id);
      if (kids?.length) { const pl = locate(doc.current, prev.id)!; pl.list.splice(pl.i + 1, 0, ...kids); }
      const pel = elOf(prev.id); if (pel) pel.innerHTML = prev.type === "code" ? "" : cleanInline(prev.text);
      if (pel && prev.type === "code") pel.textContent = prev.text ?? "";
      commit({ id: prev.id, at: join });
      return;
    }
    if (e.key === "Delete" && collapsed && off === (el.textContent ?? "").length) {
      const seq = order(doc.current);
      const next = seq[seq.findIndex((x) => x.id === b.id) + 1];
      if (!next) return;
      e.preventDefault();
      if (!EDITABLE.has(next.type)) { remove(next.id); commit({ id: b.id, at: off ?? "end" }); return; }
      sync(b.id); sync(next.id);
      b.text = (b.text ?? "") + (next.text ?? "");
      remove(next.id);
      el.innerHTML = cleanInline(b.text);
      commit({ id: b.id, at: off ?? "end" });
      return;
    }
    if ((e.key === "ArrowUp" || e.key === "ArrowDown") && collapsed && !e.shiftKey && atLineEdge(el, e.key === "ArrowUp" ? "top" : "bottom")) {
      const seq = order(doc.current).filter((x) => EDITABLE.has(x.type));
      const i = seq.findIndex((x) => x.id === b.id);
      const to = seq[i + (e.key === "ArrowUp" ? -1 : 1)];
      if (to) { e.preventDefault(); focus.current = { id: to.id, at: e.key === "ArrowUp" ? "end" : "start" }; bump((n) => n + 1); }
      else if (e.key === "ArrowUp") { e.preventDefault(); root.current?.closest(".pg-page")?.querySelector<HTMLElement>(".pg-title")?.focus(); }
    }
  };
  const wrapCode = (el: HTMLElement) => {
    const s = window.getSelection(); if (!s?.rangeCount || s.isCollapsed || !el.contains(s.anchorNode)) return;
    const r = s.getRangeAt(0); const c = document.createElement("code"); c.append(r.extractContents()); r.insertNode(c);
  };

  // ── typing: shortcuts and the two menus ─────────────────
  const onInput = (e: React.FormEvent<HTMLElement>, b: Block) => {
    const el = e.currentTarget;
    const l = locate(doc.current, b.id); if (!l) return;
    if (b.type === "code") { l.list[l.i].text = el.innerText; changedText(); return; }
    const off = caretOffset(el) ?? 0;
    const plain = el.textContent ?? "";
    const before = plain.slice(0, off);
    // a Markdown shortcut: the marker then a space, at the start of the line
    const m = /^(\S{1,3}) $|^(\S{1,3}) $/.exec(before);
    if (m && b.type === "text") {
      const marker = m[1] ?? m[2];
      const hit = MARKDOWN.find(([re]) => re.test(marker));
      if (hit) { rangeAt(el, 0, off).deleteContents(); l.list[l.i].text = el.innerHTML; turnInto(b.id, hit[1]); return; }
    }
    if (/^---$/.test(plain) && b.type === "text") { l.list[l.i] = { id: b.id, type: "divider" }; const nb: Block = { id: newId(), type: "text", text: "" }; insertAfter(b.id, nb); commit({ id: nb.id, at: "start" }); return; }
    l.list[l.i].text = el.innerHTML;
    // the "/" and "@" menus open on the character typed after a space or at the start
    const ch = before.slice(-1), prevCh = before.slice(-2, -1);
    if ((ch === "/" || ch === "@") && (!prevCh || /\s/.test(prevCh))) {
      setMenu({ kind: ch === "/" ? "slash" : "mention", id: b.id, start: off - 1, at: caretAnchor() ?? anchorOf(el) });
      setQuery("");
    } else if (menu && menu.id === b.id) {
      if (off <= menu.start) setMenu(null);
      else { const q = plain.slice(menu.start + 1, off); if (q.length > 40 || /\s\s/.test(q)) setMenu(null); else setQuery(q); }
    }
    changedText();
  };
  const onPaste = (e: React.ClipboardEvent<HTMLElement>, b: Block) => {
    const text = e.clipboardData.getData("text/plain");
    e.preventDefault();
    if (b.type === "code" || !text.includes("\n")) { document.execCommand("insertText", false, text); sync(b.id); changedText(); return; }
    // several lines: each is a block (with the same Markdown shortcuts as typing)
    const lines = text.replace(/\r/g, "").split("\n");
    const el = elOf(b.id)!;
    const { before, after } = splitAtCaret(el);
    const l = locate(doc.current, b.id)!;
    l.list[l.i].text = before + escape(lines[0]);
    el.innerHTML = cleanInline(l.list[l.i].text);
    let last = b.id;
    for (const raw of lines.slice(1)) {
      const md = /^(#{1,3}|[-*]|1[.)]|\[\s?\]|>)\s+(.*)$/.exec(raw);
      const type: BlockType = md ? (MARKDOWN.find(([re]) => re.test(md[1]))?.[1] ?? "text") : /^---+$/.test(raw.trim()) ? "divider" : "text";
      const nb: Block = type === "divider" ? { id: newId(), type } : { id: newId(), type, text: escape(md ? md[2] : raw), ...(type === "todo" ? { checked: false } : {}) };
      insertAfter(last, nb); last = nb.id;
    }
    const tail = locate(doc.current, last)!;
    const tailText = tail.list[tail.i].text ?? "";
    if (tail.list[tail.i].type !== "divider") tail.list[tail.i].text = tailText + after;
    commit({ id: last, at: plainText(tailText).length });
  };
  const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  // ── the menus' choices ─────────────────────────────────
  const tree = useTree();
  const clearTrigger = (id: string) => {
    const el = elOf(id); if (!el || !menu) return;
    const off = caretOffset(el) ?? menu.start + 1 + query.length;
    rangeAt(el, menu.start, Math.max(menu.start + 1, off)).deleteContents();
    sync(id);
  };
  const pickSlash = async (it: Item) => {
    if (!menu) return;
    const id = menu.id;
    clearTrigger(id); setMenu(null);
    const l = locate(doc.current, id); if (!l) return;
    const cur = l.list[l.i];
    const emptyLine = isEmpty(elOf(id)?.innerHTML);
    const place = (b: Block) => { if (emptyLine) { l.list.splice(l.i, 1, b); } else insertAfter(id, b); }; // an empty line becomes what was picked
    if ((BLOCK_ITEMS as readonly string[]).includes(it.id)) {
      const type = it.id as BlockType;
      if (type === "divider") { const d: Block = { id: newId(), type: "divider" }; place(d); const nb: Block = { id: newId(), type: "text", text: "" }; insertAfter(d.id, nb); commit({ id: nb.id, at: "start" }); return; }
      if (emptyLine || cur.type === "text") { turnInto(id, type); return; }
      const nb: Block = { id: newId(), type, text: "", ...(type === "todo" ? { checked: false } : {}), ...(type === "toggle" ? { open: true } : {}), ...(type === "callout" ? { emoji: "💡" } : {}) };
      insertAfter(id, nb); commit({ id: nb.id, at: "start" }); return;
    }
    if (it.id === "page") {
      const pg = await createPage({ parent: pageId, title: "" });
      place({ id: newId(), type: "pagelink", page: pg.id }); commit(null); onOpen(pg.id); return;
    }
    if (it.id.startsWith("db-")) {
      const view = it.id.slice(3) as "table" | "board" | "calendar" | "gallery" | "list";
      const pg = await createPage({ parent: pageId, kind: "db", title: "" });
      const schema = pg.schema!;
      if (view !== "table") {
        const v = { id: newId(), name: view[0].toUpperCase() + view.slice(1), type: view } as any;
        if (view === "board") { const st = { id: newId(), name: "Status", type: "status" } as any; schema.props.push(st); v.group = st.id; }
        if (view === "calendar") v.date = schema.props.find((p) => p.type === "date")?.id;
        await saveSchema(pg.id, { props: schema.props, views: [v, ...schema.views] });
      }
      place({ id: newId(), type: "dbview", db: pg.id }); const nb: Block = { id: newId(), type: "text", text: "" };
      const at = locate(doc.current, l.list.find((x) => x.type === "dbview" && x.db === pg.id)?.id ?? id); if (at) at.list.splice(at.i + 1, 0, nb);
      commit({ id: nb.id, at: "start" }); return;
    }
    if (it.id.startsWith("linkdb-")) { place({ id: newId(), type: "dbview", db: it.id.slice(7) }); commit(null); return; }
    if (it.id.startsWith("linkpage-")) { place({ id: newId(), type: "pagelink", page: it.id.slice(9) }); commit(null); return; }
  };
  const pickMention = async (it: Item) => {
    if (!menu) return;
    const id = menu.id;
    let target = it.id, title = it.label;
    if (it.id.startsWith("new:")) { const pg = await createPage({ parent: pageId, title: it.id.slice(4) }); target = pg.id; title = pg.title || "Untitled"; }
    const el = elOf(id); if (!el) return;
    const off = caretOffset(el) ?? menu.start + 1 + query.length;
    const r = rangeAt(el, menu.start, Math.max(menu.start + 1, off));
    r.deleteContents();
    const span = document.createElement("span"); span.className = "mention"; span.dataset.ref = target; span.contentEditable = "false"; span.textContent = title;
    r.insertNode(span);
    const space = document.createTextNode(" "); span.after(space);
    const s = window.getSelection(); const after = document.createRange(); after.setStartAfter(space); after.collapse(true); s?.removeAllRanges(); s?.addRange(after);
    setMenu(null);
    sync(id); changedText();
  };

  // the "/" menu's items, filtered by what's typed after it
  const dbs = (tree?.pages ?? []).filter((p) => p.kind === "db");
  const slashItems = useMemo<Item[]>(() => {
    const all: Item[] = [
      ...BLOCK_MENU.map((x) => ({ ...x, group: "Basic blocks" })),
      { id: "page", label: "Page", hint: "A page inside this one", icon: "📄", group: "Pages" },
      ...(["table", "board", "calendar", "gallery", "list"] as const).map((v) => ({ id: `db-${v}`, label: `${v[0].toUpperCase()}${v.slice(1)} database`, hint: "A new database, here", icon: DB_ICON[v], group: "Databases" })),
      ...dbs.map((d) => ({ id: `linkdb-${d.id}`, label: `${d.title || "Untitled"}`, hint: "Show this database here", icon: d.icon || "🗂️", group: "Linked database" })),
      ...(tree?.pages ?? []).filter((p) => p.kind === "page" && p.id !== pageId).slice(0, 200).map((p) => ({ id: `linkpage-${p.id}`, label: p.title || "Untitled", hint: "Link to this page", icon: p.icon || "📄", group: "Link to page" })),
    ];
    const q = query.trim().toLowerCase();
    if (!q) return all.filter((x) => x.group !== "Link to page" && x.group !== "Linked database").concat(all.filter((x) => x.group === "Linked database").slice(0, 5));
    return all.filter((x) => x.label.toLowerCase().includes(q) || (ALIASES[x.id] ?? "").includes(q)).slice(0, 40);
  }, [query, tree, pageId]);
  const mentionQ = useDebounced(menu?.kind === "mention" ? query : "", 150);
  const [mentionItems, setMentionItems] = useState<Item[]>([]);
  useEffect(() => {
    if (menu?.kind !== "mention") return;
    let live = true;
    (mentionQ ? search(mentionQ).then((r) => r.results) : recent().then((r) => r.recent)).then((rs) => {
      if (!live) return;
      const items: Item[] = rs.filter((r) => r.id !== pageId).map((r) => ({ id: r.id, label: r.title || "Untitled", icon: r.icon || (r.kind === "db" ? "🗂️" : "📄"), hint: r.db ? "Row" : r.kind === "db" ? "Database" : undefined }));
      if (mentionQ) items.push({ id: `new:${mentionQ}`, label: `New page “${mentionQ}”`, icon: <Plus size={14} />, hint: "Inside this page" });
      setMentionItems(items);
    }).catch(() => {});
    return () => { live = false; };
  }, [mentionQ, menu?.kind, pageId]);
  const items = menu?.kind === "slash" ? slashItems : mentionItems;
  const nav = useListNav(items, (it) => void softly(menu?.kind === "slash" ? pickSlash(it) : pickMention(it)));
  const navRef = useRef<((e: React.KeyboardEvent) => boolean) | null>(null);
  navRef.current = (e) => { if (e.key === "Escape") { e.preventDefault(); setMenu(null); return true; } return nav.onKey(e); };

  // ── dragging blocks ─────────────────────────────────────
  const onDragStart = (e: React.DragEvent, id: string) => { drag.current = id; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", id); };
  const onDragOver = (e: React.DragEvent, id: string) => {
    if (!drag.current || drag.current === id) return;
    e.preventDefault();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setDropAt({ id, side: e.clientY < r.top + r.height / 2 ? "before" : "after" });
  };
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const from = drag.current, to = dropAt; drag.current = null; setDropAt(null);
    if (!from || !to || from === to.id) return;
    for (const x of walk(locate(doc.current, from)?.list[locate(doc.current, from)!.i].children ?? [])) if (x.id === to.id) return; // not into itself
    const src = locate(doc.current, from); if (!src) return;
    for (const b of order(doc.current)) if (EDITABLE.has(b.type)) sync(b.id);
    const [moved] = src.list.splice(src.i, 1);
    const dst = locate(doc.current, to.id); if (!dst) { src.list.splice(src.i, 0, moved); return; }
    dst.list.splice(dst.i + (to.side === "after" ? 1 : 0), 0, moved);
    commit(null);
  };

  // ── one block ───────────────────────────────────────────
  const numberOf = (list: Block[], i: number) => { let n = 1; for (let k = i - 1; k >= 0 && list[k].type === "number"; k--) n++; return n; };
  const renderList = (list: Block[], depth = 0): React.ReactNode => list.map((b, i) => (
    <div key={b.id} className={`pg-blk t-${b.type} ${dropAt?.id === b.id ? `drop-${dropAt.side}` : ""} ${b.color ? `c-${b.color}` : ""}`} data-blk={b.id}
      onDragOver={(e) => onDragOver(e, b.id)} onDrop={onDrop} onDragLeave={() => dropAt?.id === b.id && setDropAt(null)}>
      {!readOnly && (
        <div className="pg-handle" contentEditable={false}>
          <IconButton className="pg-add" label="Add a block below" icon={<Plus size={14} />} onClick={() => { for (const x of order(doc.current)) if (EDITABLE.has(x.type)) sync(x.id); const nb: Block = { id: newId(), type: "text", text: "" }; insertAfter(b.id, nb); commit({ id: nb.id, at: "start" }); setTimeout(() => { const el = elOf(nb.id); if (el) { el.textContent = "/"; setCaret(el, 1); el.dispatchEvent(new InputEvent("input", { bubbles: true })); } }, 30); }} />
          <IconButton className="pg-grip" label="Move this block, or more" title="Drag to move · click for more" icon={<GripVertical size={14} />} draggable={!touchIn} onDragStart={(e) => onDragStart(e, b.id)} onDragEnd={() => { drag.current = null; setDropAt(null); }}
            onClick={(e) => setBlockMenu({ id: b.id, at: anchorOf(e.currentTarget) })} />
        </div>
      )}
      <div className="pg-blk-row">
        {b.type === "bullet" && <span className="pg-mark" aria-hidden="true">{["•", "◦", "▪"][depth % 3]}</span>}
        {b.type === "number" && <span className="pg-mark num" aria-hidden="true">{numberOf(list, i)}.</span>}
        {b.type === "todo" && <button type="button" className={`pg-check ${b.checked ? "on" : ""}`} role="checkbox" aria-checked={!!b.checked} onClick={() => { sync(b.id); b.checked = !b.checked; commit(null); }} disabled={readOnly}>{b.checked ? "✓" : ""}</button>}
        {b.type === "toggle" && <button type="button" className={`pg-tog ${b.open ? "open" : ""}`} aria-expanded={!!b.open} aria-label={b.open ? "Close" : "Open"} onClick={() => { sync(b.id); b.open = !b.open; commit(null); }}><ChevronRight size={14} /></button>}
        {b.type === "callout" && <button type="button" className="pg-callout-ic" onClick={(e) => !readOnly && setEmojiFor({ id: b.id, at: anchorOf(e.currentTarget) })}>{b.emoji ?? "💡"}</button>}
        {EDITABLE.has(b.type) ? (
          <Line b={b} readOnly={readOnly} onKey={onKey} onInput={onInput} onPaste={onPaste} onBlur={() => { sync(b.id); changedText(); }} />
        ) : b.type === "divider" ? (
          <hr className="pg-hr" />
        ) : b.type === "pagelink" ? (
          <PageLink id={b.page!} onOpen={onOpen} />
        ) : b.type === "dbview" ? (
          <DbBlock dbId={b.db!} viewId={b.view} filter={b.filter} onOpen={onOpen} onView={(v) => { b.view = v; commit(null); }} />
        ) : null}
      </div>
      {b.children && (b.type !== "toggle" || b.open) && <div className="pg-kids">{renderList(b.children, depth + 1)}</div>}
      {b.type === "toggle" && b.open && !b.children?.length && !readOnly && (
        <button type="button" className="pg-kids pg-empty-kid" onClick={() => { const nb: Block = { id: newId(), type: "text", text: "" }; (b.children ??= []).push(nb); commit({ id: nb.id, at: "start" }); }}>Empty toggle. Click to add a line.</button>
      )}
    </div>
  ));

  const blockItems = (id: string): Item[] => {
    const l = locate(doc.current, id), b = l?.list[l.i];
    return [
      // (also where the + is put away for a finger's room, a trackpad on an iPad included: pages.css, pointer: coarse)
      ...((touchIn || matchMedia("(pointer: coarse)").matches) && l ? [
        { id: "add", label: "Add a line below", icon: <Plus size={13} /> },
        { id: "up", label: "Move up", icon: <ArrowUp size={13} />, ...(l.i === 0 ? { hint: "Already first" } : {}) },
        { id: "down", label: "Move down", icon: <ArrowDown size={13} />, ...(l.i === l.list.length - 1 ? { hint: "Already last" } : {}) },
      ] : []),
      { id: "dup", label: "Duplicate", icon: <Copy size={13} /> },
      ...(b && EDITABLE.has(b.type) ? BLOCK_MENU.filter((x) => x.id !== b.type && x.id !== "divider").map((x) => ({ ...x, id: `turn:${x.id}`, group: "Turn into", hint: undefined })) : []),
      { id: "del", label: "Delete", icon: <Trash2 size={13} />, danger: true },
    ];
  };
  const onBlockMenu = (it: Item) => {
    const id = blockMenu?.id; if (!id) return;
    for (const x of order(doc.current)) if (EDITABLE.has(x.type)) sync(x.id);
    if (it.id === "del") { remove(id); commit(null); return; }
    if (it.id === "add") { const nb: Block = { id: newId(), type: "text", text: "" }; insertAfter(id, nb); commit({ id: nb.id, at: "start" }); return; }
    if (it.id === "up" || it.id === "down") { // within its own list, one place (a block's lines inside a toggle stay inside it)
      const l = locate(doc.current, id)!, to = l.i + (it.id === "up" ? -1 : 1);
      if (to < 0 || to >= l.list.length) return;
      [l.list[l.i], l.list[to]] = [l.list[to], l.list[l.i]]; commit(null); return;
    }
    if (it.id === "dup") { const l = locate(doc.current, id)!; const copy = structuredClone(l.list[l.i]); for (const x of walk([copy])) x.id = newId(); l.list.splice(l.i + 1, 0, copy); commit(null); return; }
    if (it.id.startsWith("turn:")) turnInto(id, it.id.slice(5) as BlockType);
  };

  return (
    <div className="pg-blocks" ref={root}>
      {renderList(doc.current)}
      {!readOnly && (
        <button type="button" className="pg-add-line" onClick={() => {
          const last = doc.current[doc.current.length - 1];
          if (last && last.type === "text" && isEmpty(textOf(last.id))) { focus.current = { id: last.id, at: "start" }; bump((n) => n + 1); return; }
          const nb: Block = { id: newId(), type: "text", text: "" }; doc.current.push(nb); commit({ id: nb.id, at: "start" });
        }} aria-label="Add a line" />
      )}
      {menu && (
        <Popover at={menu.at} onClose={() => setMenu(null)} width={menu.kind === "slash" ? 320 : 300} keep={(t) => !!(t as HTMLElement)?.closest?.(`[data-ed="${menu.id}"]`)}>
          <div className="pg-pop-h">{menu.kind === "slash" ? (query ? `Blocks matching “${query}”` : "Blocks") : (query ? `Pages matching “${query}”` : "Link a page")}</div>
          <ItemList items={items} active={nav.active} onHover={nav.setActive} onPick={(it) => void softly(menu.kind === "slash" ? pickSlash(it) : pickMention(it))} empty={menu.kind === "mention" ? "No pages match" : "Nothing matches"} />
        </Popover>
      )}
      {blockMenu && <MenuPop at={blockMenu.at} items={blockItems(blockMenu.id)} onPick={onBlockMenu} onClose={() => setBlockMenu(null)} />}
      {linkAt && <PromptPop at={linkAt.at} label="Link address" placeholder="https://…" onClose={() => setLinkAt(null)} onDone={(v) => {
        const href = /^[a-z]+:/i.test(v.trim()) ? v.trim() : `https://${v.trim()}`;
        const s = window.getSelection(); s?.removeAllRanges(); s?.addRange(linkAt.range);
        if (v.trim()) document.execCommand("createLink", false, href); else document.execCommand("unlink");
        const id = linkAt.el.dataset.ed; if (id) { sync(id); changedText(); }
      }} />}
      {emojiFor && <IconPicker at={emojiFor.at} onClose={() => setEmojiFor(null)} onPick={(e) => { const l = locate(doc.current, emojiFor.id); if (l) { l.list[l.i].emoji = e || "💡"; commit(null); } }} />}
    </div>
  );
}

/** One editable line. Its HTML is written once (and again only when the block's text changes from outside), so the
 *  caret never jumps while typing. */
function Line({ b, readOnly, onKey, onInput, onPaste, onBlur }: {
  b: Block; readOnly: boolean;
  onKey: (e: React.KeyboardEvent<HTMLElement>, b: Block) => void; onInput: (e: React.FormEvent<HTMLElement>, b: Block) => void;
  onPaste: (e: React.ClipboardEvent<HTMLElement>, b: Block) => void; onBlur: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const shown = useRef<string | null>(null);
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return;
    const want = b.type === "code" ? (b.text ?? "") : cleanInline(b.text ?? "");
    const have = b.type === "code" ? el.innerText : el.innerHTML;
    if (shown.current === null || (document.activeElement !== el && have !== want && shown.current !== b.text)) {
      if (b.type === "code") el.textContent = want; else el.innerHTML = want;
      shown.current = b.text ?? "";
    }
  });
  const Tag = b.type === "code" ? "pre" : "div";
  return (
    <Tag ref={ref as any} className={`pg-txt ${b.type === "todo" && b.checked ? "done" : ""}`} data-ed={b.id} contentEditable={!readOnly} suppressContentEditableWarning spellCheck={b.type !== "code"}
      data-ph={PLACEHOLDER[b.type] ?? ""} onKeyDown={(e) => onKey(e, b)} onInput={(e) => { shown.current = (e.currentTarget as HTMLElement)[b.type === "code" ? "innerText" : "innerHTML"]; onInput(e, b); }} onPaste={(e) => onPaste(e, b)} onBlur={onBlur}
      onClick={(e) => { const m = (e.target as HTMLElement).closest(".mention") as HTMLElement | null; if (m?.dataset.ref) { e.preventDefault(); window.dispatchEvent(new CustomEvent("pg:open", { detail: m.dataset.ref })); } }} />
  );
}

function PageLink({ id, onOpen }: { id: string; onOpen: (id: string) => void }) {
  const tree = useTree();
  const p = tree?.pages.find((x) => x.id === id);
  return (
    <button type="button" className="pg-pagelink" onClick={() => onOpen(id)}>
      <span className="pg-pagelink-ic">{p?.icon || (p?.kind === "db" ? "🗂️" : "📄")}</span><span>{p ? p.title || "Untitled" : "A page that's been moved to the trash"}</span>
    </button>
  );
}

const BLOCK_ITEMS = ["text", "h1", "h2", "h3", "bullet", "number", "todo", "toggle", "quote", "callout", "code", "divider"] as const;
const BLOCK_MENU: Item[] = [
  { id: "text", label: "Text", hint: "Just start writing", icon: <Type size={14} /> },
  { id: "h1", label: "Heading 1", hint: "A big section heading", icon: "H1" },
  { id: "h2", label: "Heading 2", hint: "A medium heading", icon: "H2" },
  { id: "h3", label: "Heading 3", hint: "A small heading", icon: "H3" },
  { id: "bullet", label: "Bulleted list", hint: "- then a space", icon: "•" },
  { id: "number", label: "Numbered list", hint: "1. then a space", icon: "1." },
  { id: "todo", label: "To-do", hint: "[] then a space", icon: "☐" },
  { id: "toggle", label: "Toggle", hint: "Hide what's inside", icon: "▸" },
  { id: "quote", label: "Quote", hint: "> then a space", icon: "❝" },
  { id: "callout", label: "Callout", hint: "Make it stand out", icon: "💡" },
  { id: "code", label: "Code", hint: "``` then a space", icon: "</>" },
  { id: "divider", label: "Divider", hint: "--- on its own line", icon: "—" },
];
const DB_ICON = { table: "▦", board: "▥", calendar: "📅", gallery: "▣", list: "☰" };
const ALIASES: Record<string, string> = { h1: "title heading1 #", h2: "heading2 ##", h3: "heading3 ###", bullet: "ul list unordered", number: "ol ordered", todo: "checkbox task check", toggle: "collapse details", code: "snippet", divider: "line hr rule separator", page: "subpage new", "db-table": "spreadsheet grid", "db-board": "kanban", "db-calendar": "dates schedule" };
