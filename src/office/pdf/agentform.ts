// Forms for agents (server only: GET /os/api/agent/pdf/fields, POST /os/api/agent/pdf/fill). No DOM: pdf-lib through
// form.ts for the fields, pdf.js (its public text API) for the words printed next to each one.
// Rules it keeps:
//  - Reading tells an agent everything it needs to fill a field well: its type, a label a person would read (the
//    field's tooltip, else the printed words just left of or above it, else its name), its choices with their export
//    values, the current value, whether it's required, read-only or calculated, and where it is.
//  - Filling is strict: every value is checked the way a reader checks it, and what's refused comes back with why.
//    The result is a new file (the caller writes it, never over anything); it's never flattened unless asked, and never
//    signed. A digitally signed PDF is refused (filling it would break the signature), and so is a dynamic XFA form.
import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRef, type PDFDocument, type PDFObject } from "@cantoo/pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { fillForm, freshAppearances, flattenReady, prepareForFlatten, scanForm, type FormField } from "./form.ts";
import { PRODUCER, setProducer, type FieldValue, type Rect } from "./model.ts";
import { makeFillable, openDoc, unflattenable } from "./ops.ts";
import { findIn, type Made } from "./findfields.ts";
import { getCodec } from "./redact.ts";
import { saveTidy } from "./tidy.ts";
import { describeField, type AgentField, type Words } from "./labels.ts";
import { hasXfa } from "./xfa.ts";

/** Whether the PDF carries a digital signature, however its field is drawn (an invisible one has a 0×0 widget):
 *  /AcroForm /SigFlags says signatures exist (§12.7.2), or a signature field has a value, or a signature dictionary
 *  (/ByteRange with /Contents, §12.8.1) is in the file. */
export function isSigned(doc: PDFDocument): boolean {
  const ctx = doc.context, form = doc.catalog.lookupMaybe(PDFName.of("AcroForm"), PDFDict), flags = form?.lookup(PDFName.of("SigFlags"));
  if (flags instanceof PDFNumber && flags.asNumber() & 1) return true;
  const seen = new Set<PDFDict>();
  const field = (o: PDFObject | undefined, ft: string, depth: number): boolean => {
    const d = o instanceof PDFRef ? ctx.lookup(o) : o;
    if (!(d instanceof PDFDict) || seen.has(d) || depth > 40) return false;
    seen.add(d);
    const t = (d.lookup(PDFName.of("FT")) as PDFName | undefined)?.decodeText?.() ?? ft;
    if (t === "Sig" && d.get(PDFName.of("V"))) return true;
    return (d.lookupMaybe(PDFName.of("Kids"), PDFArray)?.asArray() ?? []).some((k) => field(k, t, depth + 1));
  };
  if ((form?.lookupMaybe(PDFName.of("Fields"), PDFArray)?.asArray() ?? []).some((f) => field(f, "", 0))) return true;
  for (const [, o] of ctx.enumerateIndirectObjects()) if (o instanceof PDFDict && o.has(PDFName.of("ByteRange")) && o.has(PDFName.of("Contents"))) return true;
  return false;
}
export type { AgentField } from "./labels.ts";
export type FormReport = { fields: AgentField[]; pages: number; xfa: "none" | "alongside" | "only"; signed: boolean; notes: string[] };
const STD = new URL("../../../node_modules/pdfjs-dist/standard_fonts/", import.meta.url).pathname;

/** The words printed on each page, where they are (pdf.js text content, user space). */
async function words(bytes: Uint8Array): Promise<Words[]> {
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0, standardFontDataUrl: STD, useSystemFonts: false });
  try {
    const pdf = await task.promise, out: Words[] = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const items = (await (await pdf.getPage(i)).getTextContent()).items as { str?: string; transform: number[]; width: number; height: number }[];
      out.push(items.filter((t) => t.str?.trim()).map((t) => ({ str: t.str!.trim(), x: t.transform[4], y: t.transform[5], w: t.width, h: t.height || Math.hypot(t.transform[2], t.transform[3]) || 10 })));
    }
    return out;
  } catch { return []; } finally { await task.destroy(); }
}

/** What a PDF's form holds, for an agent. */
export async function describeForm(bytes: Uint8Array): Promise<FormReport> {
  const doc = await openDoc(bytes), { fields } = scanForm(doc), xfa = hasXfa(doc);
  const signed = isSigned(doc);
  const text = fields.length ? await words(bytes) : [];
  const out: AgentField[] = fields.map((f) => describeField(f, text));
  const notes: string[] = [];
  if (signed) notes.push("This PDF is digitally signed: filling it would break the signature, so pdf.fill refuses it.");
  if (xfa && !fields.length) notes.push("This is a dynamic XFA form (Adobe's own format) with no regular fields: it can only be filled in Adobe Acrobat or Reader.");
  else if (xfa) notes.push("This form also carries XFA. pdf.fill writes the values into it too, or takes it out if the names don't match, and says which.");
  if (out.some((f) => f.calculated)) notes.push("Calculated fields are worked out from the others when you fill: don't set them.");
  if (out.some((f) => f.scripted?.length)) notes.push("Some fields run scripts the OS doesn't run (named in each field's \"scripted\"): check them by hand.");
  return { fields: out, pages: doc.getPageCount(), xfa: !xfa ? "none" : fields.length ? "alongside" : "only", signed, notes };
}

export type FillOut = { bytes: Uint8Array | null; set: string[]; refused: { name: string; why: string }[]; calculated: string[]; warnings: string[]; xfa: "updated" | "removed" | null };
/** Fill a form strictly; the new file's bytes (null when nothing could be set). Never flattened unless asked; never signed. */
export async function fillFile(bytes: Uint8Array, values: Record<string, FieldValue>, opts: { flatten?: boolean; producer?: string } = {}): Promise<FillOut> {
  if (opts.producer) setProducer(opts.producer);
  const doc = await openDoc(bytes), { fields } = scanForm(doc);
  if (isSigned(doc)) throw Object.assign(new Error("This PDF is digitally signed: filling it would break the signature. Ask for an unsigned copy."), { code: 409 });
  if (!fields.length) throw Object.assign(new Error(hasXfa(doc) ? "This is a dynamic XFA form with no regular fields: it can only be filled in Adobe Acrobat or Reader." : "This PDF has no form fields to fill."), { code: 400 });
  const paint = getCodec().drawText, r = fillForm(doc, values, { paint, iso: true }); // (dates as YYYY-MM-DD too: agents needn't format them form by form)
  if (!r.set.length && !r.calculated.length) return { bytes: null, ...r }; // (a fill that only works a stale total out again still writes its file)
  // (every field shows its value, the one generator: form.ts; round 19: a flattened fill goes through the one flatten
  // pipeline, prepareForFlatten, as every flatten does)
  const f = opts.flatten ? prepareForFlatten(doc, { via: "agent", paint }) : freshAppearances(doc, { paint });
  // (round 17) a field whose value can't be drawn is never flattened away: the fill is refused, naming it; unflattened,
  // it keeps its value and readers are asked to draw it (said in the warnings)
  if (opts.flatten && f.unwritten.length) throw Object.assign(new Error(unflattenable(f.unwritten, f.why)), { code: 409 });
  for (const n of f.clipped) if (!r.warnings.some((x) => x.includes(n))) r.warnings.push(`${n}: too long for its box at its text size, so readers show it cut off (the field holds all of it).`);
  for (const n of f.unwritten) if (!r.noAppearance.includes(n)) { r.noAppearance.push(n); r.warnings.push(`${n}: these letters aren't in the form's fonts and couldn't be drawn here, so the reader draws the field (Acrobat does; some readers show it empty until it's clicked).`); }
  if (opts.flatten) { const unpin = flattenReady(doc); try { doc.getForm().flatten({ updateFieldAppearances: false }); } catch (e: any) { unpin(); r.warnings.push(`It couldn't be flattened (${String(e?.message ?? e).slice(0, 100)}), so its fields stay fields.`); } }
  doc.setProducer(PRODUCER); doc.setModificationDate(new Date());
  return { bytes: await saveTidy(doc), ...r };
}

export type PrepareOut = { bytes: Uint8Array | null; fields: Made[]; scanned: number[]; notes: string[] };
/** The fillable copy of a flat PDF (Find fields, findfields.ts): a real form field at every place it asks to be filled in
 *  (a fill-in rule, a box, a check square, a comb, an empty table cell), named from its label and unique; a scanned
 *  page read from its pixels (no labels, so "Box 1"…). Nothing where a field already is. Null bytes when nothing was
 *  found. Never signs, never flattens; a signed PDF is refused. */
export async function prepareFile(bytes: Uint8Array, opts: { producer?: string } = {}): Promise<PrepareOut> {
  if (opts.producer) setProducer(opts.producer);
  const doc = await openDoc(bytes);
  if (isSigned(doc)) throw Object.assign(new Error("This PDF is digitally signed: making it fillable would break the signature. Ask for an unsigned copy."), { code: 409 });
  if (hasXfa(doc) && !scanForm(doc).fields.length) throw Object.assign(new Error("This is a dynamic XFA form (Adobe's own format): it's filled in Adobe Acrobat or Reader, not made fillable here."), { code: 400 });
  const found = await findIn(doc, { bytes, reader: (await import("./pdfread.ts")).pdfjsReader });
  const scanned = [...new Set(found.filter((f) => f.scan).map((f) => f.page))], notes: string[] = [];
  if (scanned.length) notes.push(`Page${scanned.length === 1 ? "" : "s"} ${scanned.map((p) => p + 1).join(", ")} ${scanned.length === 1 ? "is a scan" : "are scans"}: their places were found from the picture, with no words to name them by, so they're "Box 1", "Check 1"….`);
  if (!found.length) return { bytes: null, fields: [], scanned, notes: [...notes, scanForm(doc).fields.length ? "No places to fill in were found that aren't fields already." : "No places to fill in were found: no fill-in lines, empty boxes, check squares or combs."] };
  const r = await makeFillable(bytes, null, found);
  return { bytes: r.bytes, fields: r.fields, scanned, notes };
}
