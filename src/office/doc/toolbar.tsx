// The document editor's toolbar: what a student reaches for — styles, font and size, bold / italic / underline, colours,
// alignment, lists, line spacing and paragraph spacing / indents, links, pictures, tables and page breaks.
import { useRef } from "react";
import type { Editor } from "@tiptap/react";
import {
  Baseline, Bold, Highlighter, ImagePlus, Italic, Link2, List, ListIndentDecrease, ListIndentIncrease, ListOrdered, Pilcrow, Plus, Redo2, RemoveFormatting,
  SeparatorHorizontal, Strikethrough, Subscript, Superscript, Table, TextAlignCenter, TextAlignEnd, TextAlignJustify, TextAlignStart, Underline, Undo2,
} from "lucide-react";
import type { MenuItem } from "../../components/ContextMenu";
import { IconButton, Menu } from "../../components/ui";
import { promptBox } from "../../components/Dialog";
import { toolbarKeysTo } from "../keys";
import { FONTS, LINE_HEIGHTS, SIZES, ptOf, type DocSettings, type ParaAttrs } from "./model";
import type { ParaKindName } from "./extensions";

const tick = (on: boolean, label: string) => `${on ? "✓\u00a0" : "\u2003\u00a0"}${label}`; // ticked or not, the labels line up
const HALF = 36; // half an inch, in points
// mousedown is swallowed so a click on the toolbar never takes the selection out of the document
const keep = (e: React.MouseEvent) => e.preventDefault();
// `keys`: its shortcut, in the tooltip and aria-keyshortcuts (never in its name: "Bold", not "Bold (⌘B)")
const B = ({ on, title, keys, onClick, children, disabled }: { on?: boolean; title: string; keys?: string; onClick: (e: React.MouseEvent) => void; children: React.ReactNode; disabled?: boolean }) => (
  <IconButton label={title} keys={keys} pressed={on} disabled={disabled} onMouseDown={keep} onClick={onClick} icon={children} />
);
// a toolbar button that opens a list (Insert ▾): the shared Menu with its arrow
const M = ({ on, title, menu, icon, items }: { on?: boolean; title: string; menu: string; icon: React.ReactNode; items: () => MenuItem[] }) => (
  <Menu caret label={title} title={menu} pressed={on} onMouseDown={keep} icon={icon} items={items} />
);

export function Toolbar({ editor, settings, onImage, onLibrary, onTitlePage, extraInsert = [], children }: { editor: Editor; settings: DocSettings; onImage: (f: File) => void; onLibrary: () => void; onTitlePage: () => void; extraInsert?: MenuItem[]; children?: React.ReactNode }) {
  const file = useRef<HTMLInputElement>(null);
  const c = () => editor.chain().focus();
  const is = (name: string, attrs?: Record<string, unknown>) => editor.isActive(name, attrs);
  const para = (editor.getAttributes(is("heading") ? "heading" : "paragraph") ?? {}) as ParaAttrs;
  const ts = editor.getAttributes("textStyle") as { color?: string | null; fontSize?: string | null; fontFamily?: string | null };
  const block = is("heading", { level: 1 }) ? "h1" : is("heading", { level: 2 }) ? "h2" : is("heading", { level: 3 }) ? "h3" : is("heading", { level: 4 }) ? "h4" : is("blockquote") ? "quote" : is("codeBlock") || is("paragraph", { codeStyle: true }) ? "code" : "p";
  // (every paragraph kind, a list too, through one command that sets the code style as the kind says: extensions.ts
  // WordCode paraKind; code is a Word document's code style, a Markdown document's code block)
  const setBlock = (v: string) => c().paraKind(v as ParaKindName).run();
  const size = ptOf(ts.fontSize) || settings.size;
  const font = (ts.fontFamily ?? "").split(",")[0].replace(/["']/g, "").trim() || settings.font;
  const lh = para.lineHeight ?? settings.lineHeight;
  const align = para.textAlign ?? "left";
  const inTable = is("table");
  const setP = (a: ParaAttrs) => editor.chain().focus().setPara(a).run();

  const paragraphMenu = (): MenuItem[] => {
    const first = para.indentFirst ?? (is("heading") || is("listItem") ? 0 : settings.indentFirst), left = para.indentLeft ?? 0;
    const hanging = first < 0;
    const items: MenuItem[] = [
      { label: tick(first > 0, "First-line indent (½ inch)"), onClick: () => setP({ indentFirst: first > 0 ? 0 : HALF, indentLeft: hanging ? Math.max(0, left - HALF) : left }) },
      { label: tick(hanging, "Hanging indent (½ inch)"), hint: "works cited", onClick: () => setP(hanging ? { indentFirst: 0, indentLeft: Math.max(0, left - HALF) } : { indentFirst: -HALF, indentLeft: left + HALF }) },
      { label: tick(false, "Indent the whole paragraph"), onClick: () => setP({ indentLeft: left + HALF }) },
      { label: tick(false, "Indent less"), disabled: left <= (hanging ? HALF : 0), onClick: () => setP({ indentLeft: Math.max(hanging ? HALF : 0, left - HALF) }) },
      "sep",
      ...[0, 6, 12].map((v) => ({ label: tick((para.spaceBefore ?? (is("heading") ? 12 : settings.spaceBefore)) === v, `Space before: ${v ? `${v} pt` : "none"}`), onClick: () => setP({ spaceBefore: v }) })),
      "sep",
      ...[0, 6, 8, 12].map((v) => ({ label: tick((para.spaceAfter ?? (is("heading") ? 6 : settings.spaceAfter)) === v, `Space after: ${v ? `${v} pt` : "none"}`), onClick: () => setP({ spaceAfter: v }) })),
      "sep",
      { label: tick(false, "Back to the document's defaults"), hint: "Page setup", onClick: () => setP({ lineHeight: null, spaceBefore: null, spaceAfter: null, indentLeft: null, indentFirst: null }) },
    ];
    return items;
  };
  const tableMenu = (): MenuItem[] => inTable ? [
    { label: "Add a row above", onClick: () => c().addRowBefore().run() },
    { label: "Add a row below", onClick: () => c().addRowAfter().run() },
    { label: "Add a column left", onClick: () => c().addColumnBefore().run() },
    { label: "Add a column right", onClick: () => c().addColumnAfter().run() },
    "sep",
    { label: "Merge cells", disabled: !editor.can().mergeCells(), onClick: () => c().mergeCells().run() },
    { label: "Split cell", disabled: !editor.can().splitCell(), onClick: () => c().splitCell().run() },
    { label: "Heading row on / off", onClick: () => c().toggleHeaderRow().run() },
    "sep",
    { label: "Delete row", onClick: () => c().deleteRow().run() },
    { label: "Delete column", onClick: () => c().deleteColumn().run() },
    { label: "Delete table", danger: true, onClick: () => c().deleteTable().run() },
  ] : [2, 3, 4, 5].map((n) => ({ label: `${n} × ${n === 2 ? 2 : 3} table`, onClick: () => c().insertTable({ rows: n === 2 ? 2 : 3, cols: n, withHeaderRow: true }).run() }));
  const insertMenu = (): MenuItem[] => [
    { label: "Picture from this device…", onClick: () => file.current?.click() },
    { label: "Picture from the Library…", onClick: onLibrary },
    { label: "Table", onClick: () => c().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
    { label: "Page break", hint: "⌘↵", onClick: () => c().setPageBreak().run() },
    { label: "Horizontal line", onClick: () => c().setHorizontalRule().run() },
    ...(extraInsert.length ? ["sep" as const, ...extraInsert] : []),
    "sep",
    { label: "Title page", hint: "at the start", onClick: onTitlePage },
  ];
  const link = async () => {
    const prev = editor.getAttributes("link").href as string | undefined;
    const url = await promptBox({ title: "Link", body: "A web or email address. Leave it empty to take the link off.", label: "Link to", value: prev ?? "https://", yes: "Save" });
    if (url === null) return;
    if (!url.trim() || url.trim() === "https://") { c().extendMarkRange("link").unsetLink().run(); return; }
    const href = /^(https?:|mailto:)/i.test(url.trim()) ? url.trim() : `https://${url.trim()}`;
    if (editor.state.selection.empty && !prev) c().insertContent({ type: "text", text: href, marks: [{ type: "link", attrs: { href } }] }).run();
    else c().extendMarkRange("link").setLink({ href }).run();
  };
  return (
    <div className="doc-toolbar" role="toolbar" aria-label="Formatting" onKeyDown={toolbarKeysTo(() => editor.commands.focus())}>
      <B title="Undo" keys="⌘Z" disabled={!editor.can().undo()} onClick={() => c().undo().run()}><Undo2 size={15} /></B>
      <B title="Redo" keys="⌘⇧Z" disabled={!editor.can().redo()} onClick={() => c().redo().run()}><Redo2 size={15} /></B>
      <span className="doc-tb-sep" />
      <select className="select sm doc-tb-style" value={block} onChange={(e) => setBlock(e.target.value)} title="Style" aria-label="Style">
        <option value="p">Normal</option><option value="h1">Heading 1</option><option value="h2">Heading 2</option><option value="h3">Heading 3</option><option value="h4">Heading 4</option><option value="quote">Quote</option><option value="code">Code</option>
      </select>
      <select className="select sm doc-tb-font" value={font} onChange={(e) => (e.target.value === settings.font ? c().unsetFontFamily().run() : c().setFontFamily(e.target.value).run())} title="Font" aria-label="Font">
        {[...new Set([font, settings.font, ...FONTS])].map((f) => <option key={f}>{f}</option>)}
      </select>
      <select className="select sm doc-tb-size" value={size} onChange={(e) => (Number(e.target.value) === settings.size ? c().unsetFontSize().run() : c().setFontSize(`${e.target.value}pt`).run())} title="Size (points)" aria-label="Font size">
        {[...new Set([size, ...SIZES])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n}</option>)}
      </select>
      <span className="doc-tb-sep" />
      <B on={is("bold")} title="Bold" keys="⌘B" onClick={() => c().toggleBold().run()}><Bold size={15} /></B>
      <B on={is("italic")} title="Italic" keys="⌘I" onClick={() => c().toggleItalic().run()}><Italic size={15} /></B>
      <B on={is("underline")} title="Underline" keys="⌘U" onClick={() => c().toggleUnderline().run()}><Underline size={15} /></B>
      <B on={is("strike")} title="Strikethrough" onClick={() => c().toggleStrike().run()}><Strikethrough size={15} /></B>
      <label className="icon-btn doc-tb-color" aria-label="Text colour" title="Text colour (right-click for automatic)" onContextMenu={(e) => { e.preventDefault(); c().unsetColor().run(); }}>
        <Baseline size={15} /><i style={{ background: ts.color ?? "#000000" }} />
        <input type="color" value={/^#[0-9a-f]{6}$/i.test(ts.color ?? "") ? ts.color! : "#000000"} onChange={(e) => c().setColor(e.target.value).run()} aria-label="Text colour" />
      </label>
      <B on={is("highlight")} title="Highlight (click again to remove)" onClick={() => c().toggleHighlight({ color: "#fff59d" }).run()}><Highlighter size={15} /></B>
      <B on={is("superscript")} title="Superscript" onClick={() => c().toggleSuperscript().run()}><Superscript size={15} /></B>
      <B on={is("subscript")} title="Subscript" onClick={() => c().toggleSubscript().run()}><Subscript size={15} /></B>
      <B title="Clear formatting" onClick={() => c().unsetAllMarks().setPara({ textAlign: null, lineHeight: null, spaceBefore: null, spaceAfter: null, indentLeft: null, indentFirst: null }).run()}><RemoveFormatting size={15} /></B>
      <span className="doc-tb-sep" />
      <B on={align === "left"} title="Align left" onClick={() => setP({ textAlign: null })}><TextAlignStart size={15} /></B>
      <B on={align === "center"} title="Centre" onClick={() => setP({ textAlign: "center" })}><TextAlignCenter size={15} /></B>
      <B on={align === "right"} title="Align right" onClick={() => setP({ textAlign: "right" })}><TextAlignEnd size={15} /></B>
      <B on={align === "justify"} title="Justify" onClick={() => setP({ textAlign: "justify" })}><TextAlignJustify size={15} /></B>
      <span className="doc-tb-sep" />
      <B on={is("bulletList")} title="Bulleted list" onClick={() => c().paraKind("bullet").run()}><List size={15} /></B>
      <B on={is("orderedList")} title="Numbered list" onClick={() => c().paraKind("ordered").run()}><ListOrdered size={15} /></B>
      <B title="Indent less" onClick={() => (is("listItem") ? c().liftListItem("listItem").run() : setP({ indentLeft: Math.max(0, (para.indentLeft ?? 0) - HALF) }))}><ListIndentDecrease size={15} /></B>
      <B title="Indent more" onClick={() => (is("listItem") ? c().sinkListItem("listItem").run() : setP({ indentLeft: (para.indentLeft ?? 0) + HALF }))}><ListIndentIncrease size={15} /></B>
      <span className="doc-tb-sep" />
      <select className="select sm doc-tb-lh" value={lh} onChange={(e) => setP({ lineHeight: Number(e.target.value) === settings.lineHeight ? null : Number(e.target.value) })} title="Line spacing" aria-label="Line spacing">
        {[...new Set([lh, ...LINE_HEIGHTS])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n === 1 ? "Single" : n === 2 ? "Double" : String(n)}</option>)}
      </select>
      <M title="Paragraph: spacing and indents" menu="Paragraph" items={paragraphMenu} icon={<Pilcrow size={15} />} />
      <span className="doc-tb-sep" />
      <B on={is("link")} title="Link" onClick={() => void link()}><Link2 size={15} /></B>
      <B title="Picture" onClick={() => file.current?.click()}><ImagePlus size={15} /></B>
      <M on={inTable} title={inTable ? "Table: rows, columns, merge" : "Table"} menu="Table" items={tableMenu} icon={<Table size={15} />} />
      <B title="Page break" keys="⌘↵" onClick={() => c().setPageBreak().run()}><SeparatorHorizontal size={15} /></B>
      <M title="Insert" menu="Insert" items={insertMenu} icon={<Plus size={15} />} />
      {children && <><span className="doc-tb-sep" />{children}</>}
      <input ref={file} type="file" hidden accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml,image/bmp" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) onImage(f); }} />
    </div>
  );
}
