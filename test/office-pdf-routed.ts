// A routed form for the countersigning tests and the Acrobat corpus (gap list #1): the soldier's block (name, date,
// days), the supervisor's (name, approves, amount), a total of days and amount in the soldier's block, and a signature
// box for each, the soldier's locking his own block by default. Synthetic: nothing of anyone's.
// With `extras`, the supervisor also has remarks (multi-line, auto size) and a unit (a list box).
import { createHash } from "node:crypto";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFString, type PDFObject } from "@cantoo/pdf-lib";

const N = (s: string) => PDFName.of(s);
export type Box = { name: string; rect: [number, number, number, number]; lock?: Record<string, unknown> };

/** A routed form: the soldier's block (name, date, days), the supervisor's (name, approves, amount), a total of days and
 *  amount in the soldier's block, and a signature box for each (the soldier's locking his own block by default). */
export async function routed(o: { soldierLock?: Record<string, unknown> | null; supervisorLock?: Record<string, unknown> | null; extras?: boolean } = {}) {
  const doc = await PDFDocument.create(), p = doc.addPage([612, 792]), form = doc.getForm(), ctx = doc.context;
  const text = (name: string, y: number, x = 72) => { const t = form.createTextField(name); t.addToPage(p, { x, y, width: 200, height: 20 }); return t; };
  text("Soldier name", 700); text("Soldier date", 670); text("Soldier days", 640);
  const total = text("Total", 610);
  total.acroField.dict.set(N("AA"), ctx.obj({ C: ctx.obj({ S: "JavaScript", JS: PDFString.of('AFSimple_Calculate("SUM", new Array ("Soldier days", "Supervisor amount"));') }) }));
  text("Supervisor name", 700, 330); const amount = text("Supervisor amount", 670, 330);
  const ok = form.createCheckBox("Supervisor approves"); ok.addToPage(p, { x: 330, y: 640, width: 14, height: 14 });
  void amount;
  if (o.extras) { // (countersigning round 2) the supervisor's remarks, a multi-line field at auto size, and her unit, a list box of more rows than show
    const remarks = text("Supervisor remarks", 380, 330); remarks.enableMultiline();
    const unit = form.createOptionList("Supervisor unit"); unit.addOptions(["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel"]); unit.addToPage(p, { x: 330, y: 300, width: 200, height: 36 }); unit.acroField.setDefaultAppearance("/Helv 12 Tf 0 g");
  }
  const boxes: Box[] = [
    { name: "Soldier signature", rect: [72, 480, 272, 540], lock: o.soldierLock === undefined ? { Type: "SigFieldLock", Action: "Include", Fields: [PDFString.of("Soldier name"), PDFString.of("Soldier date"), PDFString.of("Soldier days"), PDFString.of("Total")] } : o.soldierLock ?? undefined },
    { name: "Supervisor signature", rect: [330, 480, 530, 540], lock: o.supervisorLock ?? undefined },
  ];
  const refs = boxes.map((b) => {
    const w = ctx.obj({ Type: "Annot", Subtype: "Widget", FT: "Sig", Rect: [b.rect[0], b.rect[1], b.rect[2], b.rect[3]], F: 4, P: p.ref });
    w.set(N("T"), PDFString.of(b.name));
    if (b.lock) w.set(N("Lock"), ctx.obj(b.lock as never));
    return ctx.register(w);
  });
  const annots = p.node.lookup(N("Annots"), PDFArray);
  for (const r of refs) { annots.push(r); form.acroForm.dict.lookup(N("Fields"), PDFArray).push(r); }
  if (!o.extras) return { bytes: Buffer.from(await doc.save()), boxes };
  // (pdf-lib's save draws the fields and writes a size into their /DA: the remarks are put back to auto after it)
  const again = await PDFDocument.load(await doc.save());
  again.getForm().getTextField("Supervisor remarks").acroField.setDefaultAppearance("/Helv 0 Tf 0 g");
  return { bytes: Buffer.from(await again.save({ updateFieldAppearances: false })), boxes };
}
export const place = (b: Box, l?: { lines: string[] }) => ({ page: 0, rect: [b.rect[0], b.rect[1], b.rect[2] - b.rect[0], b.rect[3] - b.rect[1]] as [number, number, number, number], reason: "", location: "", ...(l ? { look: l } : {}) });
/** Validation data, as Acrobat's "Add Verification Information" writes it (ISO 32000-2 §12.8.4.3): an incremental
 *  update adding the document security store (the certificates, an OCSP answer, a VRI entry for each signature, keyed
 *  by the SHA-1 of its /Contents) or extending the one there; `extensions`: Adobe's extension level 5 declared with it,
 *  as Acrobat does in a PDF 1.7 file; `also`: something else changed in the same update. */
export async function addDss(bytes: Buffer, certs: { der: Buffer }[], o: { extensions?: boolean; also?: (d: PDFDocument) => void } = {}) {
  const d = await PDFDocument.load(bytes, { forIncrementalUpdate: true } as never), ctx = d.context;
  const streams = certs.map((w) => ctx.register(ctx.stream(w.der))), ocsp = ctx.register(ctx.stream(new Uint8Array([0x30, 0x03, 0x0a, 0x01, 0x00])));
  const vri: [string, PDFObject][] = [];
  for (const [, x] of ctx.enumerateIndirectObjects()) if (x instanceof PDFDict && x.has(N("ByteRange")) && x.lookup(N("Contents")) instanceof PDFHexString) {
    vri.push([createHash("sha1").update((x.lookup(N("Contents")) as PDFHexString).asBytes()).digest("hex").toUpperCase(), ctx.obj({ Cert: streams, OCSP: [ocsp], TU: PDFString.of("D:20261013120000Z") })]);
  }
  const store = d.catalog.lookupMaybe(N("DSS"), PDFDict);
  if (store) { const c = store.lookup(N("Certs"), PDFArray), v = store.lookup(N("VRI"), PDFDict); for (const s of streams) c.push(s); for (const [k, e] of vri) v.set(N(k), e); }
  else {
    const v = ctx.obj({}); for (const [k, e] of vri) v.set(N(k), e);
    d.catalog.set(N("DSS"), ctx.register(ctx.obj({ Type: "DSS", Certs: streams, OCSPs: [ocsp], VRI: v })));
    if (o.extensions) d.catalog.set(N("Extensions"), ctx.obj({ ADBE: { BaseVersion: N("1.7"), ExtensionLevel: 5 } }));
  }
  o.also?.(d);
  return Buffer.concat([bytes, Buffer.from(await d.saveIncremental(d.context.snapshot!, { useObjectStreams: false }))]);
}
