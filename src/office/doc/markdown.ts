// Markdown and plain text ⇄ the editor's document. Markdown keeps words and structure (headings, lists, tables, quotes,
// code, links, bold / italic / strike, and underline / highlight / sub / sup as the small HTML tags Markdown allows);
// it has nowhere to keep fonts, colours, spacing, indents or page setup — the editor says so, and Word / PDF export do.
// Plain text is one paragraph per line. No DOM: runs in Node too.
import { marked, type Token, type Tokens } from "marked";
import { isPageBreak, pageBreakParagraph, type Mark, type PNode } from "./model.ts";
import { noteNumbers, notesInOrder, type DocNote, type NotePr } from "./notes.ts";
import { accepted, gone, pieceWords } from "./accepted.ts";

const PAGE_BREAK = "<!-- pagebreak -->";
const HTML_MARK: Record<string, Mark["type"]> = { u: "underline", ins: "underline", sub: "subscript", sup: "superscript", mark: "highlight", b: "bold", strong: "bold", i: "italic", em: "italic", s: "strike", del: "strike" };
const unescape = (s: string) => s.replace(/&(amp|lt|gt|quot|#39);/g, (_, e: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[e]!);

function inline(tokens: Token[] | undefined, marks: Mark[] = []): PNode[] {
  const out: PNode[] = [];
  const open: Mark[] = []; // marks switched on by <u>, <mark>… until their closing tag
  const text = (t: string, extra: Mark[] = []) => { const m = [...marks, ...open, ...extra]; if (t) out.push(m.length ? { type: "text", text: t, marks: m } : { type: "text", text: t }); };
  for (const t of tokens ?? []) {
    switch (t.type) {
      case "text": case "escape": if ((t as Tokens.Text).tokens?.length) out.push(...inline((t as Tokens.Text).tokens, [...marks, ...open])); else text(unescape((t as Tokens.Text).text)); break;
      case "strong": out.push(...inline((t as Tokens.Strong).tokens, [...marks, ...open, { type: "bold" }])); break;
      case "em": out.push(...inline((t as Tokens.Em).tokens, [...marks, ...open, { type: "italic" }])); break;
      case "del": out.push(...inline((t as Tokens.Del).tokens, [...marks, ...open, { type: "strike" }])); break;
      case "codespan": text(unescape((t as Tokens.Codespan).text), [{ type: "code" }]); break;
      case "br": out.push({ type: "hardBreak" }); break;
      case "link": { const href = (t as Tokens.Link).href; out.push(...inline((t as Tokens.Link).tokens, /^(https?:|mailto:)/i.test(href) ? [...marks, ...open, { type: "link", attrs: { href } }] : [...marks, ...open])); break; }
      case "image": { const im = t as Tokens.Image; if (/^data:image\/(png|jpeg|gif);base64,/.test(im.href)) out.push({ type: "image", attrs: { src: im.href, ...(im.text ? { alt: im.text } : {}) } }); else text(im.text ? `[picture: ${im.text}]` : "[picture]"); break; }
      case "html": {
        const m = /^<\s*(\/)?\s*([a-z]+)[^>]*>$/i.exec((t as Tokens.HTML).text.trim());
        const kind = m ? HTML_MARK[m[2].toLowerCase()] : undefined;
        if (m && m[2].toLowerCase() === "br") out.push({ type: "hardBreak" });
        else if (kind && m![1]) { const i = open.map((x) => x.type).lastIndexOf(kind); if (i >= 0) open.splice(i, 1); }
        else if (kind) open.push(kind === "highlight" ? { type: "highlight", attrs: {} } : ({ type: kind } as Mark));
        else text((t as Tokens.HTML).text);
        break;
      }
      default: if ("text" in t && typeof t.text === "string") text(unescape(t.text));
    }
  }
  return out;
}
const para = (content: PNode[]): PNode => (content.length ? { type: "paragraph", content } : { type: "paragraph" });

function blocks(tokens: Token[]): PNode[] {
  const out: PNode[] = [];
  for (const t of tokens) {
    switch (t.type) {
      case "heading": out.push({ type: "heading", attrs: { level: Math.min(4, (t as Tokens.Heading).depth) }, content: inline((t as Tokens.Heading).tokens) }); break;
      case "paragraph": case "text": out.push(para(inline((t as Tokens.Paragraph).tokens ?? [{ type: "text", raw: t.raw, text: (t as Tokens.Text).text } as Token]))); break;
      case "blockquote": out.push({ type: "blockquote", content: blocks((t as Tokens.Blockquote).tokens) }); break;
      case "code": out.push({ type: "codeBlock", content: (t as Tokens.Code).text ? [{ type: "text", text: (t as Tokens.Code).text }] : undefined }); break;
      case "hr": out.push({ type: "horizontalRule" }); break;
      case "list": {
        const l = t as Tokens.List;
        out.push({ type: l.ordered ? "orderedList" : "bulletList", content: l.items.map((it) => {
          const inner = blocks(it.tokens);
          if (it.task && inner[0]?.type === "paragraph") inner[0].content = [{ type: "text", text: it.checked ? "[x] " : "[ ] " }, ...(inner[0].content ?? [])];
          return { type: "listItem", content: inner.length && inner[0].type === "paragraph" ? inner : [{ type: "paragraph" }, ...inner] };
        }) });
        break;
      }
      case "table": {
        const tb = t as Tokens.Table;
        const cell = (c: Tokens.TableCell, head: boolean, align: string | null): PNode => ({ type: head ? "tableHeader" : "tableCell", content: [align && align !== "left" ? { type: "paragraph", attrs: { textAlign: align }, content: inline(c.tokens) } : para(inline(c.tokens))] });
        out.push({ type: "table", content: [{ type: "tableRow", content: tb.header.map((c, i) => cell(c, true, tb.align[i])) }, ...tb.rows.map((r) => ({ type: "tableRow", content: r.map((c, i) => cell(c, false, tb.align[i])) }))] });
        break;
      }
      case "html": if ((t as Tokens.HTML).text.trim() === PAGE_BREAK) out.push(pageBreakParagraph()); else if ((t as Tokens.HTML).text.trim()) out.push(para([{ type: "text", text: (t as Tokens.HTML).text.trim() }])); break;
      case "space": break;
    }
  }
  // an empty content array isn't valid for a text block: drop it
  for (const n of out) if (Array.isArray(n.content) && !n.content.length) delete n.content;
  return out;
}

export function fromMarkdown(md: string): PNode {
  const content = blocks(marked.lexer(md.replace(/^\ufeff/, ""), { gfm: true, breaks: false }));
  return { type: "doc", content: content.length ? content : [{ type: "paragraph" }] };
}
export function fromText(text: string): PNode {
  const lines = text.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
  return { type: "doc", content: lines.map((l) => (l ? { type: "paragraph", content: [{ type: "text", text: l }] } : { type: "paragraph" })) };
}

// ── the other way ──
const esc = (s: string) => s.replace(/([\\`*_[\]<>])/g, "\\$1").replace(/^(\s*)(#{1,6}\s|[-+]\s|\d+\.\s|>)/gm, "$1\\$2");
// the note numbers of the document being written (set by toMarkdown / toText for one call)
let labels = new Map<string, string>();
/** Where a page break falls in a code paragraph's line (mdBlocks closes the fence there, marks the break, and goes on). */
const CODE_BREAK = "\u0000page\u0000";
/** A paragraph's words as Markdown; `plain`, inside a code fence: the same walk, its words as they are (no escapes, no
 *  formatting, which a fence shows as written), a field's shown words and a note's number kept. */
function mdInline(nodes: PNode[] | undefined, plain = false): string {
  let out = "";
  for (const n of nodes ?? []) {
    if (n.type === "noteRef") { if (!gone(n)) out += `[^${labels.get(String(n.attrs?.nid)) ?? "*"}]`; continue; }
    if (n.type === "hardBreak") { out += plain ? "\n" : "  \n"; continue; }
    if (n.type === "image") { out += `![${String(n.attrs?.alt ?? "").replace(/[[\]]/g, "")}](${n.attrs?.src ?? ""})`; continue; }
    if (n.type === "island" && gone(n)) continue; // a deleted field, picture…: gone, as accepted
    // (a page break in a paragraph: the paragraph goes on after it, past the break Markdown marks between blocks)
    if (isPageBreak(n)) { out += plain ? CODE_BREAK : `\n\n${PAGE_BREAK}\n\n`; continue; }
    if (n.type === "island") { const w = pieceWords(n); out += plain ? w || `[${n.attrs?.label ?? ""}]` : n.attrs?.kind === "note" ? `<sup>${esc(w)}</sup>` : esc(w || `[${n.attrs?.label ?? ""}]`); continue; }
    if (n.type !== "text" || !n.text) continue;
    if (gone(n)) continue; // tracked deletions: the text as if accepted
    if (plain) { out += n.text; continue; }
    const has = (k: string) => n.marks?.some((m) => m.type === k);
    const lead = /^\s*/.exec(n.text)![0], trail = n.text.length > lead.length ? /\s*$/.exec(n.text)![0] : "";
    let t = n.text.slice(lead.length, n.text.length - trail.length);
    if (!t) { out += n.text; continue; }
    if (has("code")) t = `\`${t.replace(/`/g, "'")}\``; else t = esc(t);
    if (has("bold")) t = `**${t}**`;
    if (has("italic")) t = `*${t}*`;
    if (has("strike")) t = `~~${t}~~`;
    if (has("underline")) t = `<u>${t}</u>`;
    if (has("superscript")) t = `<sup>${t}</sup>`;
    if (has("subscript")) t = `<sub>${t}</sub>`;
    if (has("highlight")) t = `<mark>${t}</mark>`;
    const link = n.marks?.find((m) => m.type === "link") as Extract<Mark, { type: "link" }> | undefined;
    if (link) t = `[${t}](${link.attrs.href.replace(/[()\s]/g, encodeURIComponent)})`;
    out += lead + t + trail;
  }
  return out;
}
function mdBlocks(nodes: PNode[] | undefined, tight = false): string {
  const parts: string[] = [];
  // (a Word document's paragraphs in a code style, side by side: one fenced code block, a line each, read by the same
  // walk as any paragraph's; a page break in one closes the fence, is marked, and the code goes on after it)
  let code: string[] | null = null;
  const flush = () => { if (code) parts.push("```\n" + code.join("\n") + "\n```"); code = null; };
  for (const n of nodes ?? []) {
    if (n.type === "paragraph" && n.attrs?.codeStyle) {
      const pieces = mdInline(n.content, true).split(CODE_BREAK);
      pieces.forEach((piece, k) => { if (k) { flush(); parts.push(PAGE_BREAK); } if (piece || pieces.length === 1) (code ??= []).push(piece); });
      continue;
    }
    flush();
    switch (n.type) {
      case "heading": parts.push(`${"#".repeat(Math.min(6, Number(n.attrs?.level) || 1))} ${mdInline(n.content)}`); break;
      case "paragraph": parts.push(mdInline(n.content)); break;
      case "blockquote": parts.push(mdBlocks(n.content).split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n")); break;
      case "codeBlock": parts.push("```\n" + (n.content ?? []).map((t) => t.text ?? "").join("") + "\n```"); break;
      case "horizontalRule": parts.push("---"); break;
      case "pageBreak": parts.push(PAGE_BREAK); break;
      case "image": parts.push(mdInline([n])); break;
      case "islandBlock": parts.push(esc(pieceWords(n) || `[${n.attrs?.label ?? ""}]`)); break;
      case "toc": parts.push(((n.attrs?.entries ?? []) as { level: number; text: string; page: string }[]).map((e) => `${"  ".repeat(Math.max(0, e.level - 1))}- ${esc(e.text)}${e.page ? ` (${e.page})` : ""}`).join("\n")); break;
      case "bulletList": case "orderedList":
        parts.push((n.content ?? []).map((item, i) => {
          const lead = n.type === "orderedList" ? `${i + (Number(n.attrs?.start) || 1)}. ` : "- ";
          return lead + mdBlocks(item.content, true).split("\n").map((l, k) => (k && l ? " ".repeat(lead.length) + l : l)).join("\n");
        }).join("\n"));
        break;
      case "table": {
        const rows = (n.content ?? []).map((r) => (r.content ?? []).map((c) => mdBlocks(c.content, true).replace(/\n+/g, "<br>").replace(/\|/g, "\\|") || " "));
        if (!rows.length) break;
        const cols = Math.max(...rows.map((r) => r.length));
        const line = (r: string[]) => `| ${Array.from({ length: cols }, (_, i) => r[i] ?? " ").join(" | ")} |`;
        parts.push([line(rows[0]), `| ${Array(cols).fill("---").join(" | ")} |`, ...rows.slice(1).map(line)].join("\n"));
        break;
      }
    }
  }
  flush();
  return parts.join(tight ? "\n" : "\n\n");
}
/** The notes, their formats and the kept pieces' XML (a document's model has all three). */
type WithNotes = { notes?: Record<string, DocNote>; notePr?: NotePr; source?: { islands?: Record<string, string> } };
/** A document as Markdown; its footnotes and endnotes as Markdown footnotes ([^1] … [^1]: words) at the end. Markdown
 *  and text are the accepted text of the document (accepted.ts). */
export function toMarkdown(text: PNode, extra: WithNotes = {}) {
  const { doc, notes: all } = accepted({ doc: text, notes: extra.notes, source: extra.source });
  labels = noteNumbers(doc, extra.notePr, true);
  const body = mdBlocks(doc.content);
  const notes = notesInOrder(doc, all ?? {}, true).map((n) => `[^${labels.get(n.nid)}]: ${mdBlocks(n.content, true).replace(/\n/g, " ")}`);
  labels = new Map();
  return (notes.length ? `${body}\n\n${notes.join("\n")}` : body).replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}
export function toText(text: PNode, extra: WithNotes = {}): string {
  const { doc, notes: all } = accepted({ doc: text, notes: extra.notes, source: extra.source });
  const nums = noteNumbers(doc, extra.notePr, true);
  const line = (n: PNode): string => (n.type === "text" ? (gone(n) ? "" : n.text ?? "") : n.type === "hardBreak" ? "\n" : n.type === "island" ? (isPageBreak(n) ? (gone(n) ? "" : "\f") : pieceWords(n)) : n.type === "noteRef" ? (gone(n) ? "" : `[${nums.get(String(n.attrs?.nid)) ?? "*"}]`) : (n.content ?? []).map(line).join(""));
  const walk = (nodes: PNode[] | undefined, out: string[], prefix = "") => {
    for (const n of nodes ?? []) {
      if (n.type === "paragraph" || n.type === "heading" || n.type === "codeBlock") out.push(prefix + line(n));
      else if (n.type === "bulletList" || n.type === "orderedList") (n.content ?? []).forEach((item, i) => { const sub: string[] = []; walk(item.content, sub); sub.forEach((l, k) => out.push(`${prefix}${k ? "  " : n.type === "orderedList" ? `${i + 1}. ` : "- "}${l}`)); });
      else if (n.type === "table") for (const r of n.content ?? []) out.push(prefix + (r.content ?? []).map((c) => { const sub: string[] = []; walk(c.content, sub); return sub.join(" "); }).join("\t"));
      else if (n.type === "horizontalRule") out.push(prefix + "----------");
      else if (n.type === "pageBreak") out.push("\f");
      else if (n.type === "islandBlock") out.push(prefix + pieceWords(n));
      else if (n.type === "toc") for (const e of (n.attrs?.entries ?? []) as { level: number; text: string; page: string }[]) out.push(`${prefix}${"  ".repeat(Math.max(0, e.level - 1))}${e.text}${e.page ? `\t${e.page}` : ""}`);
      else walk(n.content, out, prefix);
    }
  };
  const out: string[] = [];
  walk(doc.content, out);
  const notes = notesInOrder(doc, all ?? {}, true);
  if (notes.length) { out.push("", "----------"); for (const n of notes) { const sub: string[] = []; walk(n.content, sub); out.push(`[${nums.get(n.nid)}] ${sub.join(" ")}`); } }
  return out.join("\n") + "\n";
}
