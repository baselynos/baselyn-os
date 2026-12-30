// A QR code as plain SVG drawing data (Builds on the project shelf and the share page, 2026-12-11): drawn in the page
// itself, so nothing is fetched to show it (no picture service, no CDN) and a page with `img-src 'self'` still shows it.
// Pure: no DOM, no Node. The encoder is qrcode-generator (already the phone pairing code's); this only turns its modules
// into one SVG path, a run of dark modules in a row at a time.
import QRCode from "qrcode-generator";

/** A QR's size in modules (quiet zone included) and the path that draws its dark modules, or null when `text` is too
 *  long for a QR code (or empty). Medium error correction: a screen shot of a screen still reads. */
export function qrPath(text: string, quiet = 4): { size: number; d: string } | null {
  if (!text || text.length > 1_200) return null;
  let qr: ReturnType<typeof QRCode>;
  try {
    qr = QRCode(0, "M");
    qr.addData(text, "Byte");
    qr.make();
  } catch { return null; }
  const n = qr.getModuleCount(), parts: string[] = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n;) {
      if (!qr.isDark(r, c)) { c++; continue; }
      let run = 1;
      while (c + run < n && qr.isDark(r, c + run)) run++;
      parts.push(`M${c + quiet} ${r + quiet}h${run}v1h-${run}z`);
      c += run;
    }
  }
  return { size: n + quiet * 2, d: parts.join("") };
}

/** The same as a complete <svg> element: black on white whatever the page's theme (a phone's camera needs the contrast),
 *  with presentation attributes only (no style attribute, so a strict style policy is fine), and a label for screen
 *  readers. `label` is escaped here. */
export function qrSvg(text: string, label: string, cls = "qr"): string {
  const q = qrPath(text);
  if (!q) return "";
  const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
  return `<svg class="${esc(cls)}" viewBox="0 0 ${q.size} ${q.size}" role="img" aria-label="${esc(label)}" shape-rendering="crispEdges"><rect width="${q.size}" height="${q.size}" fill="#ffffff"/><path fill="#000000" d="${q.d}"/></svg>`;
}
