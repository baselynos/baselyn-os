// Forms that carry XFA as well as AcroForm fields (many government forms: SF, DD, agency PDFs). Acrobat shows the XFA
// data, so a value written only into the AcroForm field looks empty there. Built from ISO 32000-1 §12.7.8 (XFA forms:
// the /XFA entry, its packets) and the XFA 3.3 specification (the datasets packet, data binding by name: an unnamed
// subform makes no data group). No DOM: a small XML reader that only finds elements and replaces their text, so the
// rest of the packet stays byte for byte as it was.
// What it does: each filled AcroForm field's name (form1[0].#subform[0].Name[0]) is turned into a data path
// (form1 → Name, the n-th of that name) under <xfa:data>, and the value written there. A field that can't be found
// means the XFA can't be kept in step, so it is taken out (readers then use the AcroForm) and the caller says so.
import { PDFArray, PDFDict, PDFName, PDFStream, PDFString, PDFHexString, type PDFDocument, type PDFObject } from "@cantoo/pdf-lib";
import { streamBytes } from "./content.ts";

const N = (s: string) => PDFName.of(s);
type El = { name: string; start: number; openEnd: number; closeStart: number; end: number; empty: boolean; kids: El[] };

/** A minimal XML reader: elements with where their tags start and end (comments, CDATA, PIs skipped). */
export function parseXml(s: string): El[] {
  const root: El = { name: "", start: 0, openEnd: 0, closeStart: s.length, end: s.length, empty: false, kids: [] }, stack = [root];
  let i = 0;
  while (i < s.length) {
    const lt = s.indexOf("<", i);
    if (lt < 0) break;
    if (s.startsWith("<!--", lt)) { const e = s.indexOf("-->", lt + 4); i = e < 0 ? s.length : e + 3; continue; }
    if (s.startsWith("<![CDATA[", lt)) { const e = s.indexOf("]]>", lt + 9); i = e < 0 ? s.length : e + 3; continue; }
    if (s.startsWith("<?", lt) || s.startsWith("<!", lt)) { const e = s.indexOf(">", lt); i = e < 0 ? s.length : e + 1; continue; }
    let k = lt + 1, q = "";
    for (; k < s.length; k++) { const c = s[k]; if (q) { if (c === q) q = ""; } else if (c === "\"" || c === "'") q = c; else if (c === ">") break; }
    const tag = s.slice(lt + 1, k);
    if (tag.startsWith("/")) {
      const name = tag.slice(1).trim();
      for (let d = stack.length - 1; d > 0; d--) if (stack[d].name === name) { const el = stack[d]; el.closeStart = lt; el.end = k + 1; stack.length = d; break; }
    } else {
      const name = tag.match(/^[^\s/>]+/)?.[0] ?? "", empty = /\/\s*$/.test(tag);
      const el: El = { name, start: lt, openEnd: k + 1, closeStart: empty ? k + 1 : -1, end: empty ? k + 1 : -1, empty, kids: [] };
      stack[stack.length - 1].kids.push(el);
      if (!empty) stack.push(el);
    }
    i = k + 1;
  }
  return root.kids;
}
const local = (n: string) => n.replace(/^[^:]*:/, "");
const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The XFA packets: [name, stream] pairs (a single stream is one "xdp" packet). */
function packets(doc: PDFDocument): { form: PDFDict; list: { name: string; stream: PDFStream; index: number }[] } | null {
  const form = doc.catalog.lookupMaybe(N("AcroForm"), PDFDict), x = form?.lookup(N("XFA"));
  if (!form || !x) return null;
  if (x instanceof PDFStream) return { form, list: [{ name: "xdp", stream: x, index: -1 }] };
  if (!(x instanceof PDFArray)) return null;
  const list: { name: string; stream: PDFStream; index: number }[] = [];
  for (let i = 0; i + 1 < x.size(); i += 2) { const n = x.lookup(i), s = x.lookup(i + 1); if (s instanceof PDFStream) list.push({ name: n instanceof PDFString || n instanceof PDFHexString ? n.decodeText() : "", stream: s, index: i + 1 }); }
  return { form, list };
}
export const hasXfa = (doc: PDFDocument) => !!packets(doc);
/** Take the XFA out, so readers use the AcroForm fields (§12.7.8). */
export function removeXfa(doc: PDFDocument) { doc.catalog.lookupMaybe(N("AcroForm"), PDFDict)?.delete(N("XFA")); doc.catalog.delete(N("NeedsRendering")); }

/** An AcroForm field name → the data path: named levels with the n-th of each; unnamed subforms (#subform) and the
 *  page set make no data group. */
export function dataPath(field: string): { name: string; n: number }[] {
  return field.split(".").map((seg) => { const m = seg.match(/^(.*?)(?:\[(\d+)\])?$/)!; return { name: m[1], n: m[2] ? +m[2] : 0 }; }).filter((p) => p.name && !p.name.startsWith("#"));
}

/** Write values into the XFA datasets packet. Values are what the AcroForm holds (a check box's or radio's state name,
 *  a choice's export value). Returns the fields it couldn't place; the caller takes the XFA out when there are any. */
export function syncXfa(doc: PDFDocument, values: { name: string; value: string }[]): { mapped: string[]; unmapped: string[] } | null {
  const p = packets(doc);
  if (!p) return null;
  const ds = p.list.find((x) => x.name === "datasets") ?? p.list.find((x) => x.name === "xdp");
  const bytes = ds ? streamBytes(ds.stream) : null;
  if (!ds || !bytes) return { mapped: [], unmapped: values.map((v) => v.name) };
  let xml = new TextDecoder("utf-8").decode(bytes);
  const find = (els: El[], name: string): El | undefined => { for (const e of els) { if (local(e.name) === name) return e; const k = find(e.kids, name); if (k) return k; } return undefined; };
  const data = find(parseXml(xml), "data");
  if (!data) return { mapped: [], unmapped: values.map((v) => v.name) };
  const edits: { at: El; text: string }[] = [], mapped: string[] = [], unmapped: string[] = [];
  for (const { name, value } of values) {
    const path = dataPath(name);
    let here: El | undefined = data;
    for (const seg of path) { const same: El[] = here!.kids.filter((k) => local(k.name) === seg.name); here = same[seg.n]; if (!here) break; }
    if (!here || here === data || here.kids.length) { unmapped.push(name); continue; } // missing, or a group rather than a value
    edits.push({ at: here, text: value }); mapped.push(name);
  }
  for (const e of edits.sort((a, b) => b.at.start - a.at.start)) {
    const el = e.at;
    if (el.empty) { const open = xml.slice(el.start, el.openEnd).replace(/\s*\/\s*>$/, ">"); xml = xml.slice(0, el.start) + open + esc(e.text) + `</${el.name}>` + xml.slice(el.end); }
    else xml = xml.slice(0, el.openEnd) + esc(e.text) + xml.slice(el.closeStart);
  }
  if (edits.length) {
    const fresh = doc.context.register(doc.context.flateStream(new TextEncoder().encode(xml)));
    const x = p.form.lookup(N("XFA"));
    if (x instanceof PDFArray && ds.index >= 0) x.set(ds.index, fresh); else p.form.set(N("XFA"), fresh);
  }
  return { mapped, unmapped };
}
export const xfaValue = (v: string | boolean | string[], on?: string): string => (typeof v === "boolean" ? (v ? on ?? "1" : on === "1" ? "0" : "") : Array.isArray(v) ? v[0] ?? "" : v);
export type { PDFObject };
