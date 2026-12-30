// A document → a Word file (.docx). There is one writer (docx-write.ts): it patches the Word file a document came from.
// A document that didn't come from Word (new, Markdown, text) gets a fresh package first, made here with the `docx`
// package (MIT): the page size and margins, the body font, line spacing and paragraph spacing (Normal style), Heading
// 1–4, Quote, Code and Hyperlink styles, and the header / footer with a live PAGE field. Its body is left empty for the
// writer to fill, so new and opened documents are written the same way. No DOM: runs in Node too.
import {
  Document, Footer, Header, LineRuleType, Packer, PageNumber, Paragraph, Tab, TabStopType, TextRun, type ParagraphChild,
} from "docx";
import { HEADING, HEADING_SPACE, LIST_INDENT, OS_AUTHOR, PAGES, type DocModel, type DocSettings } from "./model.ts";
import { importDocx } from "./docx-import.ts";
import { writeDocx } from "./docx-write.ts";
import type { DocxSource } from "./docx-keep.ts";
import { xmlSafe } from "./ooxml.ts";

const tw = (pt: number) => Math.round(pt * 20);      // points → twips
const half = (pt: number) => Math.round(pt * 2);     // points → half-points

// The header / footer line: three slots (left, centre, right) on tab stops; the page number sits in its slot as a field.
function band(text: string, where: "header" | "footer", s: DocSettings, width: number) {
  const spot = s.pageNumber.startsWith(where) ? (s.pageNumber.split("-")[1] as "left" | "center" | "right") : null;
  if (!text.trim() && !spot) return null;
  const slots: Record<"left" | "center" | "right", TextRun[]> = { left: [], center: [], right: [] };
  if (spot) slots[spot].push(new TextRun({ children: [s.pageNumberPrefix, PageNumber.CURRENT] }));
  if (text.trim()) slots[spot === "left" ? "right" : "left"].push(new TextRun(text));
  const kids: ParagraphChild[] = [...slots.left];
  if (slots.center.length || slots.right.length) kids.push(new TextRun({ children: [new Tab()] }), ...slots.center);
  if (slots.right.length) kids.push(new TextRun({ children: [new Tab()] }), ...slots.right);
  return new Paragraph({ children: kids, tabStops: [{ type: TabStopType.CENTER, position: tw(width / 2) }, { type: TabStopType.RIGHT, position: tw(width) }], spacing: { before: 0, after: 0, line: 240, lineRule: LineRuleType.AUTO }, indent: { left: 0, firstLine: 0 } });
}

/** The fresh package for a new document: everything but the body. What the docx package is handed has the characters
 *  XML forbids taken out first (it escapes &, < and > but passes control characters through). */
export function buildDocx(raw: DocSettings, title = ""): Document {
  const s: DocSettings = { ...raw, font: xmlSafe(raw.font), header: xmlSafe(raw.header), footer: xmlSafe(raw.footer), headerEven: xmlSafe(raw.headerEven), footerEven: xmlSafe(raw.footerEven), pageNumberPrefix: xmlSafe(raw.pageNumberPrefix) };
  title = xmlSafe(title);
  const page = PAGES[s.page];
  const width = page.w - (s.margins.left + s.margins.right) * 72;
  const head = band(s.header, "header", s, width), foot = band(s.footer, "footer", s, width);
  const heading = (n: number) => ({ run: { font: s.font, size: half(Math.round(s.size * HEADING[n] * 2) / 2), bold: true, color: "000000" }, paragraph: { spacing: { before: tw(HEADING_SPACE.before), after: tw(HEADING_SPACE.after), line: Math.round(s.lineHeight * 240), lineRule: LineRuleType.AUTO }, indent: { left: 0, firstLine: 0 }, keepNext: true } });
  return new Document({
    creator: OS_AUTHOR, lastModifiedBy: OS_AUTHOR, title: title || undefined,
    styles: {
      default: {
        document: { run: { font: s.font, size: half(s.size) }, paragraph: { spacing: { line: Math.round(s.lineHeight * 240), lineRule: LineRuleType.AUTO, before: tw(s.spaceBefore), after: tw(s.spaceAfter) }, indent: { firstLine: tw(s.indentFirst) } } },
        heading1: heading(1), heading2: heading(2), heading3: heading(3), heading4: heading(4),
        hyperlink: { run: { color: "0563C1", underline: {} } },
      },
      paragraphStyles: [
        { id: "Quote", name: "Quote", basedOn: "Normal", next: "Normal", run: { italics: true }, paragraph: { indent: { left: tw(LIST_INDENT), firstLine: 0 } } },
        { id: "Code", name: "Code", basedOn: "Normal", run: { font: "Courier New", size: half(Math.max(8, s.size - 2)) }, paragraph: { spacing: { before: 0, after: 0, line: 240, lineRule: LineRuleType.AUTO }, indent: { left: 0, firstLine: 0 } } },
        { id: "Rule", name: "Rule", basedOn: "Normal", paragraph: { indent: { left: 0, firstLine: 0 } } },
      ],
    },
    sections: [{
      properties: {
        page: { size: { width: tw(page.w), height: tw(page.h) }, margin: { top: tw(s.margins.top * 72), right: tw(s.margins.right * 72), bottom: tw(s.margins.bottom * 72), left: tw(s.margins.left * 72), header: 720, footer: 720 } },
        titlePage: s.titlePage,
      },
      headers: head ? { default: new Header({ children: [head] }), ...(s.titlePage ? { first: new Header({ children: [new Paragraph({})] }) } : {}) } : undefined,
      footers: foot ? { default: new Footer({ children: [foot] }), ...(s.titlePage ? { first: new Footer({ children: [new Paragraph({})] }) } : {}) } : undefined,
      children: [new Paragraph({})],
    }],
  });
}

/** A fresh package to write a new document into (its one empty paragraph is replaced by the document's content). */
export async function freshSource(s: DocSettings, title = ""): Promise<DocxSource> {
  const bytes = new Uint8Array(await Packer.toArrayBuffer(buildDocx(s, title)));
  const made = importDocx(bytes).model, source = made.source!;
  // what the package was made with: the page, margins, fonts, spacing, header and footer are these settings; the
  // section's layout (orientation, columns, how it starts) and odd / even pages are left for the writer to put in
  const b = made.settings;
  source.settings = { ...s, margins: { ...s.margins }, landscape: b.landscape, columns: b.columns, colSpace: b.colSpace, sectType: b.sectType, evenOdd: b.evenOdd, headerEven: b.headerEven, footerEven: b.footerEven };
  return source;
}

/** The .docx bytes for a document: the Word file it came from, patched, or a fresh one. */
export async function exportDocx(model: DocModel, title = ""): Promise<Uint8Array> {
  return writeDocx(model, model.source ?? (await freshSource(model.settings, title)));
}
