// The accepted text of the document: the document as it reads with every tracked change accepted, made the one way
// the review bar's Accept all makes it (track.ts decide, stories.ts decideIslands / decideNotes, held to Word's own
// answers by test/office-doc-oracle.test.ts). Every view promised as "accepted" goes through `accepted()`: the PDF,
// Markdown and text exports, the word count, and the text a helper is sent. So deleted words, deleted table rows (and
// the footnotes referred to only from them) are gone, a paragraph mark that goes joins its words to the next, and a
// kept piece (a content control, a text box) reads as its own XML with its changes accepted. No DOM: runs in Node too.
import { getSchema } from "@tiptap/core";
import type { Node as PmNode, ResolvedPos, Schema } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { docExtensions } from "./extensions.ts";
import { zipSync } from "fflate";
import { stats, type DocSettings, type PNode } from "./model.ts";
import { gone } from "./accepted-text.ts";
import type { DocxSource } from "./docx-keep.ts";
import { BAND_FIELDS, importDocx } from "./docx-import.ts";
import { Pkg } from "./ooxml.ts";
import type { DocNote } from "./notes.ts";
import { decided, decideNotes, decision, headerFooterParts, keptXmlOf, settled, xmlRevisions, type Decision } from "./stories.ts";

let base: Schema | undefined;
/** The editor's schema, made once (the extensions with their defaults: the nodes and marks are the same). */
const schemaOf = () => (base ??= getSchema(docExtensions()));

const REV_MARKS = new Set(["insertion", "deletion", "formatChange"]);
/** Whether anything in a story is still to be decided (the common case, nothing, costs one walk). */
function unsettled(n: PNode, islands: Record<string, string>): boolean {
  if (n.marks?.some((m) => REV_MARKS.has(m.type))) return true;
  const a = n.attrs;
  if (a && (a.pIns || a.pDel || a.pChange || a.pMark || a.pSect || a.rRev || (n.type === "toc" && a.ins))) return true;
  if (a && xmlRevisions(keptXmlOf(n.type, a, islands)).length) return true; // (every kind that keeps XML: stories.ts KEPT_KINDS)
  return !!n.content?.some((c) => unsettled(c, islands));
}

/** One story (the text, or a note's blocks as a document) with every change in it accepted. `headings`, when given,
 *  gets each heading of the story as it is (in document order, as a table of contents counts them: toc.ts) mapped to
 *  its index among the accepted story's headings, or -1 when accepting takes it away (its row deleted, its paragraph
 *  mark joining it to a paragraph that isn't a heading). */
function acceptStory(doc: PNode, schema: Schema, islands: Record<string, string>, headings?: number[]): PNode {
  if (!unsettled(doc, islands)) {
    if (headings) { let i = 0; const walk = (n: PNode) => { if (n.type === "heading") headings.push(i++); else n.content?.forEach(walk); }; walk(doc); }
    return doc;
  }
  const st = EditorState.create({ schema, doc: schema.nodeFromJSON(doc) });
  const tr = decision(st, true, {}, islands), done = settled(st, tr);
  if (headings) {
    const after: number[] = [];
    tr.doc.descendants((n, pos) => { if (n.type.name !== "heading") return true; after.push(pos); return false; });
    st.doc.descendants((n, pos) => {
      if (n.type.name !== "heading") return true;
      const r = tr.mapping.mapResult(pos + 1, 1), $at = tr.doc.resolve(r.pos);
      headings.push($at.parent.type.name === "heading" && $at.depth ? after.indexOf($at.before()) : -1);
      return false;
    });
  }
  return done.doc.toJSON() as PNode;
}

export type Story = { doc: PNode; notes?: Record<string, DocNote>; source?: { islands?: Record<string, string> }; settings?: DocSettings; decisions?: Decision[] };
/** The header and footer values, accepted: everything the importer reads from the bands' stories with every change
 *  accepted (docx-import.ts band(), BAND_FIELDS: the lines, the page number's place and the words before it), after
 *  the review decisions made so far (Accept / Reject all reach the headers and footers too: stories.ts decided). A
 *  value set in Page setup is the owner's own and stays. */
function acceptedBands(settings: DocSettings, source: DocxSource, decisions: Decision[]): DocSettings {
  if (!decisions.length) return settings; // (opened accepted already)
  const pkg = new Pkg(source.zip), zip: Record<string, Uint8Array> = { ...source.zip };
  for (const part of headerFooterParts(pkg, source.main)) zip[part] = new TextEncoder().encode(decided(pkg.read(part) ?? "", decisions));
  const now = importDocx(zipSync(zip)).model.settings, out: Record<string, unknown> = { ...settings };
  for (const k of BAND_FIELDS) if (settings[k] === source.settings[k]) out[k] = now[k];
  return out as DocSettings;
}
/** The accepted text of the document: the text and its notes as Accept all leaves them. Everything else in the model
 *  (settings, note formats, the source) comes back as it was; nothing is changed in place. `headings`: see acceptStory
 *  (the PDF's page numbers for a table of contents and cross-references, which count the headings as they are). */
export function accepted<M extends Story>(m: M, editorSchema?: Schema | null, headings?: number[]): M {
  const schema = editorSchema ?? schemaOf(); // (an editor being taken down has none any more)
  const islands = m.source?.islands ?? {};
  const doc = acceptStory(m.doc, schema, islands, headings);
  const notes = m.notes ? decideNotes(m.notes, schema, true, {}, islands) : m.notes;
  const src = m.source as DocxSource | undefined;
  const settings = m.settings && src?.zip && src.settings ? acceptedBands(m.settings, src, m.decisions ?? []) : m.settings;
  return doc === m.doc && notes === m.notes && settings === m.settings ? m : { ...m, doc, notes, settings };
}
export { acceptedChars, gone, goneRow, pieceWords } from "./accepted-text.ts";
/** A heading as Accept all leaves it, with the heading it is now: `index` its place among all the headings now (what
 *  the PDF counts pages by), `node` the heading now (its bookmark, where a table of contents links), its level and
 *  words the accepted ones. */
export type AcceptedHeading = { index: number; node: PNode; level: number; text: string };
/** The document's headings as Accept all leaves them: one in a deleted row, or one whose words all go, or joined into a
 *  paragraph that isn't a heading, is gone (what a table of contents and a cross-reference list). */
export function acceptedHeadings(doc: PNode, islands: Record<string, string> = {}, schema?: Schema | null): AcceptedHeading[] {
  const map: number[] = [];
  const acc = accepted({ doc, source: { islands } }, schema, map).doc;
  const list = (d: PNode) => { const out: PNode[] = []; const walk = (n: PNode) => { if (n.type === "heading") out.push(n); else n.content?.forEach(walk); }; walk(d); return out; };
  const words = (n: PNode): string => (n.type === "text" ? n.text ?? "" : (n.content ?? []).map(words).join(""));
  const now = list(acc), out: AcceptedHeading[] = [], at = new Map<number, number>();
  list(doc).forEach((h, i) => {
    const j = map[i], a = j !== undefined && j >= 0 ? now[j] : undefined;
    if (!a || !words(a).trim()) return;
    const e = { index: i, node: h, level: Number(a.attrs?.level) || 1, text: words(a).trim() };
    // two headings joined into one: the one left is the later (it keeps its own properties and mark)
    if (at.has(j)) out[at.get(j)!] = e; else { at.set(j, out.length); out.push(e); }
  });
  return out;
}
/** The word count: of the accepted text. */
export const acceptedStats = (m: Story, schema?: Schema | null) => stats(accepted(m, schema).doc);

/** The accepted text just before a place in a paragraph, its last `n` characters (what dictation and a helper's
 *  insertion read their spacing and capitals from): words marked deleted left out, a line break as "\n", anything else
 *  that isn't text as "\ufffc"; at the start of a paragraph whose paragraph mark before it is deleted, the words of the
 *  one before, as accepting joins them. */
export function acceptedBefore($at: ResolvedPos, n = 3): string {
  const read = (block: PmNode, upto: number) => {
    let s = "";
    block.forEach((c, off) => {
      if (off >= upto || gone(c)) return;
      s += c.isText ? c.text!.slice(0, upto - off) : c.type.name === "hardBreak" ? "\n" : "\ufffc";
    });
    return s;
  };
  let out = read($at.parent, $at.parentOffset);
  if ($at.depth) {
    const up = $at.node($at.depth - 1);
    for (let i = $at.index($at.depth - 1) - 1; out.length < n && i >= 0; i--) {
      const prev = up.child(i);
      if (!prev.isTextblock || !prev.attrs.pDel) break;
      out = read(prev, prev.content.size) + out;
    }
  }
  return out.slice(-n);
}
