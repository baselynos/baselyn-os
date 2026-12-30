// Comments: the PDF's own annotations, read and written as annotations (never flattened), so Acrobat, Preview, Chrome
// and pdf.js all show them. No DOM. Built from ISO 32000-1 §12.5 (annotations: §12.5.2 the common entries, §12.5.5
// appearance streams, §12.5.6.2 markup annotations and replies /IRT /RT, §12.5.6.4 text (sticky notes), §12.5.6.10
// text markup (/QuadPoints), §12.5.6.14 popups), §7.9.4 (dates), and Adobe's help articles on commenting.
// Rules it keeps:
//  - What's in the file stays as the file has it; a comment is only removed when asked, with its popup and replies.
//  - New comments carry the person's name (the OS's owner, never a fixed name), the time, an /NM id and an appearance
//    stream, so a reader that doesn't draw annotations itself shows them the same.
//  - Highlight, underline and strike-through made here are text markup annotations (/QuadPoints over the words), the
//    way Acrobat makes them: they stay selectable, removable and commentable in every reader.
import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString, type PDFDocument, type PDFObject, type PDFPage } from "@cantoo/pdf-lib";
import { fmt, latin1 } from "./content.ts";
import { KIND_WORDS, type Comment, type Rect } from "./model.ts";
export { KIND_WORDS, type Comment };

const N = (s: string) => PDFName.of(s);
export type CommentKind = "Text" | "Highlight" | "Underline" | "StrikeOut" | "Squiggly" | "Ink" | "FreeText" | "Stamp" | "Square" | "Circle" | "Line" | "Polygon" | "PolyLine" | "Caret" | "FileAttachment" | "Sound" | "Redact";
const text = (o: PDFObject | undefined) => (o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : "");
const num = (o: PDFObject | undefined) => (o instanceof PDFNumber ? o.asNumber() : 0);
/** A PDF date (D:YYYYMMDDHHmmSSOHH'mm) as ISO, or null. */
export function pdfDate(s: string): string | null {
  const m = s.match(/^(?:D:)?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?(Z|[+-]\d{2}'?\d{2}'?)?/);
  if (!m) return null;
  const [, y, mo = "01", d = "01", h = "00", mi = "00", se = "00", z] = m;
  const tz = !z || z === "Z" ? "Z" : `${z.slice(0, 3)}:${z.replace(/'/g, "").slice(3, 5) || "00"}`;
  const t = new Date(`${y}-${mo}-${d}T${h}:${mi}:${se}${tz}`);
  return isNaN(+t) ? null : t.toISOString();
}
export const toPdfDate = (d: Date) => { const p = (n: number) => String(n).padStart(2, "0"); return `D:${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`; };
const hexColor = (a: PDFArray | undefined) => { const v = a?.asArray().map(num) ?? []; if (v.length === 3) return `#${v.map((x) => Math.round(Math.max(0, Math.min(1, x)) * 255).toString(16).padStart(2, "0")).join("")}`; if (v.length === 1) { const g = Math.round(v[0] * 255).toString(16).padStart(2, "0"); return `#${g}${g}${g}`; } return null; };
const SKIP = new Set(["Link", "Widget", "Popup", "PrinterMark", "TrapNet", "Watermark", "3D", "Screen", "Movie", "RichMedia"]);

/** Every comment in the file, page by page, in the order the pages list them. */
export function readComments(doc: PDFDocument): Comment[] {
  const out: Comment[] = [];
  doc.getPages().forEach((p, pi) => {
    const a = p.node.Annots();
    for (let i = 0; a && i < a.size(); i++) {
      const ref = a.get(i), d = a.lookup(i);
      if (!(d instanceof PDFDict)) continue;
      const kind = (d.lookup(N("Subtype")) as PDFName | undefined)?.decodeText() ?? "";
      if (!kind || SKIP.has(kind)) continue;
      const r = d.lookupMaybe(N("Rect"), PDFArray)?.asArray().map(num) ?? [0, 0, 0, 0];
      const irt = d.get(N("IRT"));
      out.push({
        key: ref instanceof PDFRef ? ref.toString() : `p${pi}:${i}`, page: pi, kind,
        rect: [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.abs(r[2] - r[0]), Math.abs(r[3] - r[1])],
        author: text(d.lookup(N("T"))), date: pdfDate(text(d.lookup(N("M"))) || text(d.lookup(N("CreationDate")))), text: text(d.lookup(N("Contents"))), subject: text(d.lookup(N("Subj"))),
        color: hexColor(d.lookupMaybe(N("C"), PDFArray)), replyTo: irt instanceof PDFRef ? irt.toString() : null, state: text(d.lookup(N("State"))) || null,
      });
    }
  });
  return out;
}

/** Take comments out of the file: each with its popup and every reply to it (and replies to those). */
export function dropComments(doc: PDFDocument, keys: string[]): Set<string> {
  if (!keys.length) return new Set();
  const gone = new Set(keys);
  // replies hang off what they reply to: take those along
  for (let grew = true; grew;) {
    grew = false;
    for (const p of doc.getPages()) { const a = p.node.Annots(); for (let i = 0; a && i < a.size(); i++) { const d = a.lookup(i), r = a.get(i); const irt = d instanceof PDFDict ? d.get(N("IRT")) : undefined; if (r instanceof PDFRef && irt instanceof PDFRef && gone.has(irt.toString()) && !gone.has(r.toString())) { gone.add(r.toString()); grew = true; } } }
  }
  const out = new Set<string>();
  doc.getPages().forEach((p, pi) => {
    const a = p.node.Annots();
    if (!a) return;
    const keep = a.asArray().filter((r, i) => {
      const d = r instanceof PDFRef ? doc.context.lookup(r) : r, key = r instanceof PDFRef ? r.toString() : `p${pi}:${i}`;
      if (gone.has(key)) { if (r instanceof PDFRef) out.add(key); return false; }
      const parent = d instanceof PDFDict ? d.get(N("Parent")) : undefined;
      const popup = d instanceof PDFDict && d.get(N("Subtype")) === N("Popup") && parent instanceof PDFRef && gone.has(parent.toString());
      if (popup && r instanceof PDFRef) out.add(r.toString());
      return !popup;
    });
    if (keep.length !== a.size()) p.node.set(N("Annots"), doc.context.obj(keep));
  });
  return out; // what tidy cuts every remaining reference to (§12.5: nothing else may keep them in the file)
}

// ── New comments ─────────────────────────────────────────
export type NewNote = { id: string; page: number; x: number; y: number; text: string; author: string; date: string; color: string; replyTo?: string };
export type NewMarkup = { kind: "Highlight" | "Underline" | "StrikeOut"; page: number; quads: Rect[]; lines: Rect[]; color: string; opacity: number; author: string; date: string; text?: string };
const rgb = (hex: string) => { const m = hex.match(/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i); return m ? [1, 2, 3].map((k) => parseInt(m[k], 16) / 255) : [1, 0.85, 0.2]; };
let seq = 0;
const nm = () => `bwos-${Date.now().toString(36)}-${(++seq).toString(36)}`;
function addAnnot(doc: PDFDocument, page: PDFPage, dict: Record<string, unknown>): PDFRef {
  const ref = doc.context.register(doc.context.obj({ Type: "Annot", P: page.ref, NM: PDFString.of(nm()), ...dict } as any));
  let a = page.node.Annots();
  if (!a) { a = doc.context.obj([]) as PDFArray; page.node.set(N("Annots"), a); }
  a.push(ref);
  return ref;
}
const appearance = (doc: PDFDocument, bbox: Rect, content: string, resources: Record<string, unknown> = {}) =>
  doc.context.register(doc.context.flateStream(latin1(content), { Type: "XObject", Subtype: "Form", BBox: [bbox[0], bbox[1], bbox[0] + bbox[2], bbox[1] + bbox[3]], Resources: doc.context.obj(resources as any) } as any));
const common = (author: string, date: string, color: string, contents?: string) => ({
  T: PDFHexString.fromText(author), M: PDFString.of(toPdfDate(new Date(date))), CreationDate: PDFString.of(toPdfDate(new Date(date))), C: rgb(color), ...(contents ? { Contents: PDFHexString.fromText(contents) } : {}),
});

/** A sticky note (with its popup), or a reply to `replyTo`: an existing comment's key, or a note made in the same save. */
export function addNote(doc: PDFDocument, pages: PDFPage[], n: NewNote, made: Map<string, PDFRef>): PDFRef | null {
  const page = pages[n.page];
  if (!page) return null;
  const parent = n.replyTo ? made.get(n.replyTo) ?? refOf(n.replyTo) : null;
  if (n.replyTo && !parent) return null; // what it replied to is gone
  const S = 20, rect: Rect = [n.x, n.y, S, S];
  const [r, g, b] = rgb(n.color);
  // the note icon: a folded-corner page with three lines (drawn, so every reader shows the same)
  const icon = `q ${fmt(r)} ${fmt(g)} ${fmt(b)} rg 0.35 G 0.8 w\n${fmt(n.x + 1)} ${fmt(n.y + 1)} m ${fmt(n.x + 19)} ${fmt(n.y + 1)} l ${fmt(n.x + 19)} ${fmt(n.y + 14)} l ${fmt(n.x + 14)} ${fmt(n.y + 19)} l ${fmt(n.x + 1)} ${fmt(n.y + 19)} l h B\n0.25 G 1.2 w ${[14, 10, 6].map((dy) => `${fmt(n.x + 4)} ${fmt(n.y + dy)} m ${fmt(n.x + (dy === 14 ? 12 : 16))} ${fmt(n.y + dy)} l S`).join(" ")}\nQ`;
  const dict: Record<string, unknown> = {
    Subtype: "Text", Rect: [rect[0], rect[1], rect[0] + S, rect[1] + S], Name: "Comment", F: 28, Open: false, ...common(n.author, n.date, n.color, n.text),
    ...(parent ? { IRT: parent, RT: "R", Subj: PDFString.of("Reply") } : { Subj: PDFString.of("Note"), AP: doc.context.obj({ N: appearance(doc, rect, icon) }) }),
  };
  const ref = addAnnot(doc, page, dict);
  if (!parent) { // the popup the reader opens it in (Acrobat expects one)
    const pw = 220, ph = 120, mb = page.getMediaBox(), px = Math.min(n.x + S + 4, mb.x + mb.width - pw), py = Math.max(mb.y, n.y + S - ph);
    const popup = addAnnot(doc, page, { Subtype: "Popup", Rect: [px, py, px + pw, py + ph], Parent: ref, Open: false, F: 28 });
    (doc.context.lookup(ref) as PDFDict).set(N("Popup"), popup);
  }
  made.set(n.id, ref);
  return ref;
}
const refOf = (key: string) => { const m = key.match(/^(\d+) (\d+) R$/); return m ? PDFRef.of(+m[1], +m[2]) : null; };

/** Highlight, underline or strike-through over words: /QuadPoints for each line, and an appearance that draws them. */
export function addMarkup(doc: PDFDocument, pages: PDFPage[], m: NewMarkup): PDFRef | null {
  const page = pages[m.page];
  if (!page || !m.quads.length) return null;
  const all = [...m.quads, ...m.lines], x0 = Math.min(...all.map((q) => q[0])), y0 = Math.min(...all.map((q) => q[1])), x1 = Math.max(...all.map((q) => q[0] + q[2])), y1 = Math.max(...all.map((q) => q[1] + q[3]));
  const bbox: Rect = [x0, y0, x1 - x0, y1 - y0], [r, g, b] = rgb(m.color);
  // §12.5.6.10: four points per box, upper left, upper right, lower left, lower right
  const quads = m.quads.flatMap((q) => [q[0], q[1] + q[3], q[0] + q[2], q[1] + q[3], q[0], q[1], q[0] + q[2], q[1]]);
  const fill = (m.kind === "Highlight" ? m.quads : m.lines).map((q) => `${fmt(q[0])} ${fmt(q[1])} ${fmt(q[2])} ${fmt(q[3])} re`).join("\n");
  const hl = m.kind === "Highlight";
  const ap = appearance(doc, bbox, `q ${hl ? "/GS0 gs " : ""}${fmt(r)} ${fmt(g)} ${fmt(b)} rg\n${fill}\nf Q`, hl ? { ExtGState: doc.context.obj({ GS0: doc.context.obj({ Type: "ExtGState", BM: "Multiply", ca: m.opacity, CA: m.opacity }) }) } : {});
  return addAnnot(doc, page, { Subtype: m.kind, Rect: [x0, y0, x1, y1], QuadPoints: quads, F: 4, ...(hl ? { CA: 1 } : {}), Subj: PDFString.of(KIND_WORDS[m.kind]), ...common(m.author, m.date, m.color, m.text), AP: doc.context.obj({ N: ap }) });
}
