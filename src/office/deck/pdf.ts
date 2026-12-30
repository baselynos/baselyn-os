// Slide pictures → a PDF, one page each (13.33 × 7.5 in for a 16:9 deck). The slides are pictures here, so the PDF looks exactly
// like the deck everywhere; its text can't be selected. Pure apart from the pictures it's handed: PNGs, or JPEGs (told
// apart by their first bytes) for slides full of photographs, which are far smaller that way.
import { OS_AUTHOR } from "../../lib/office.ts";

/** `w` × `h`: the page in points (a .bwdeck is 16:9 at 960 × 540; a PowerPoint deck passes its own slide size). */
export async function picturesToPdf(pngs: Uint8Array[], title = "", w = 960, h = 540): Promise<Uint8Array> {
  const { PDFDocument } = await import("@cantoo/pdf-lib");
  const pdf = await PDFDocument.create();
  pdf.setTitle(title);
  pdf.setProducer(OS_AUTHOR);
  pdf.setCreator(OS_AUTHOR);
  for (const png of pngs) {
    const img = png[0] === 0xff && png[1] === 0xd8 ? await pdf.embedJpg(png) : await pdf.embedPng(png);
    pdf.addPage([w, h]).drawImage(img, { x: 0, y: 0, width: w, height: h });
  }
  if (!pngs.length) pdf.addPage([w, h]);
  return pdf.save();
}
