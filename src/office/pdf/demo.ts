// Demo mode's PDF: a made-up two-page "Parts Order Form", built in the browser with the same library that saves real
// ones. Page 1 has real form fields to fill in place; page 2 is flat, with boxes to try Fill & Sign and the pen on.
// Every name on it is invented.
import { PDFDocument, PDFName, PDFString, StandardFonts, rgb } from "@cantoo/pdf-lib";
import { OS_AUTHOR } from "../../lib/office.ts";

export async function demoPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica), bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.1, 0.1, 0.12), dim = rgb(0.42, 0.42, 0.45), rule = rgb(0.75, 0.75, 0.78), W = 612, H = 792, L = 54;
  const head = (p: ReturnType<typeof doc.addPage>, title: string, sub: string) => {
    p.drawRectangle({ x: 0, y: H - 86, width: W, height: 86, color: rgb(0.11, 0.12, 0.14) });
    p.drawText("NORTHGATE SUPPLY CO.", { x: L, y: H - 40, size: 10, font: bold, color: rgb(0.99, 0.69, 0.1) });
    p.drawText(title, { x: L, y: H - 66, size: 22, font: bold, color: rgb(1, 1, 1) });
    p.drawText(sub, { x: W - L - font.widthOfTextAtSize(sub, 9), y: H - 40, size: 9, font, color: rgb(0.8, 0.8, 0.82) });
  };
  const label = (p: ReturnType<typeof doc.addPage>, t: string, x: number, y: number) => p.drawText(t.toUpperCase(), { x, y, size: 7.5, font: bold, color: dim });

  // ── Page 1: a real form ──
  const p1 = doc.addPage([W, H]), form = doc.getForm();
  head(p1, "Parts Order Form", "Form PO-7 · sample");
  p1.drawText("Fill in the fields below. Everything on this page is a real form field.", { x: L, y: H - 112, size: 10, font, color: dim });
  const field = { borderColor: rule, borderWidth: 0.75, backgroundColor: rgb(0.97, 0.97, 0.98), textColor: ink };
  label(p1, "Ordered by", L, H - 146);
  const name = form.createTextField("ordered_by"); name.addToPage(p1, { x: L, y: H - 174, width: 300, height: 22, font, ...field }); name.setFontSize(11);
  label(p1, "Date", L + 320, H - 146);
  const date = form.createTextField("order_date"); date.addToPage(p1, { x: L + 320, y: H - 174, width: 184, height: 22, font, ...field }); date.setFontSize(11);
  const js = (code: string) => doc.context.obj({ S: PDFName.of("JavaScript"), JS: PDFString.of(code) });
  date.acroField.dict.set(PDFName.of("AA"), doc.context.obj({ F: js('AFDate_FormatEx("mm/dd/yyyy");'), K: js('AFDate_KeystrokeEx("mm/dd/yyyy");') }));
  label(p1, "Part", L, H - 204);
  const part = form.createDropdown("part"); part.addOptions(["Bracket kit BK-20", "Hinge set HS-4", "Drawer slide DS-18", "Shelf pin SP-100"]); part.select("Bracket kit BK-20");
  part.addToPage(p1, { x: L, y: H - 232, width: 300, height: 22, font, ...field }); part.setFontSize(11);
  label(p1, "Quantity", L + 320, H - 204);
  const qty = form.createTextField("quantity"); qty.setMaxLength(4); qty.addToPage(p1, { x: L + 320, y: H - 232, width: 84, height: 22, font, ...field }); qty.setFontSize(11);
  label(p1, "Options", L, H - 262);
  const rush = form.createCheckBox("rush"); rush.addToPage(p1, { x: L, y: H - 286, width: 14, height: 14, ...field });
  p1.drawText("Rush order", { x: L + 22, y: H - 283, size: 11, font, color: ink });
  const gift = form.createCheckBox("packing_slip"); gift.addToPage(p1, { x: L + 150, y: H - 286, width: 14, height: 14, ...field });
  p1.drawText("Include a packing slip", { x: L + 172, y: H - 283, size: 11, font, color: ink });
  label(p1, "Delivery", L, H - 316);
  const ship = form.createRadioGroup("delivery");
  ship.addOptionToPage("Pick up", p1, { x: L, y: H - 340, width: 14, height: 14, ...field });
  p1.drawText("Pick up at the counter", { x: L + 22, y: H - 337, size: 11, font, color: ink });
  ship.addOptionToPage("Deliver", p1, { x: L + 190, y: H - 340, width: 14, height: 14, ...field });
  p1.drawText("Deliver to the shop", { x: L + 212, y: H - 337, size: 11, font, color: ink });
  label(p1, "Notes", L, H - 372);
  const notes = form.createTextField("notes"); notes.enableMultiline(); notes.addToPage(p1, { x: L, y: H - 470, width: W - 2 * L, height: 90, font, ...field }); notes.setFontSize(11);
  p1.drawText("Sample file. Northgate Supply Co. is made up.", { x: L, y: 40, size: 8, font, color: dim });

  // ── Page 2: flat, for Fill & Sign and the pen ──
  const p2 = doc.addPage([W, H]);
  head(p2, "Receiving Slip", "Form RS-2 · sample");
  p2.drawText("This page has no form fields. Click to type, add a check mark, draw, or place a signature.", { x: L, y: H - 112, size: 10, font, color: dim });
  const box = (t: string, x: number, y: number, w: number, h = 24) => { label(p2, t, x, y + h + 6); p2.drawRectangle({ x, y, width: w, height: h, borderColor: rule, borderWidth: 0.75 }); };
  box("Received by (print)", L, H - 180, 300);
  box("Date", L + 320, H - 180, 184);
  label(p2, "Slip number (one digit per box)", L, H - 204);
  for (let i = 0; i < 8; i++) p2.drawRectangle({ x: L + i * 24, y: H - 236, width: 24, height: 24, borderColor: rule, borderWidth: 0.75 });
  label(p2, "Condition", L, H - 264);
  ["All parts present", "Damaged on arrival", "Short shipment"].forEach((t, i) => {
    p2.drawRectangle({ x: L + i * 168, y: H - 290, width: 14, height: 14, borderColor: rule, borderWidth: 0.75 });
    p2.drawText(t, { x: L + i * 168 + 22, y: H - 287, size: 11, font, color: ink });
  });
  box("Sketch or notes (try the pen here)", L, H - 520, W - 2 * L, 190);
  label(p2, "Signature", L, H - 580);
  p2.drawLine({ start: { x: L, y: H - 640 }, end: { x: L + 300, y: H - 640 }, thickness: 0.75, color: ink });
  p2.drawText("x", { x: L, y: H - 636, size: 12, font, color: dim });
  label(p2, "Date signed", L + 320, H - 580);
  p2.drawLine({ start: { x: L + 320, y: H - 640 }, end: { x: W - L, y: H - 640 }, thickness: 0.75, color: ink });
  p2.drawText("Sample file. Northgate Supply Co. is made up.", { x: L, y: 40, size: 8, font, color: dim });

  doc.setTitle("Parts Order Form"); doc.setAuthor("Northgate Supply Co."); doc.setProducer(OS_AUTHOR);
  return doc.save();
}
