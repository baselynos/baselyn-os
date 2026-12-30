// How a cell's words go onto lines, the one rule the grid, autofit (ops.ts fitRows, the editor's growRows) and the
// PDF (sheet-pdf.ts) all use, so all three agree: a line break typed in the cell (Alt+Enter) starts a new line; with
// wrapping on, words go onto the line while they fit and the next starts a new one, a space at a line's end taking no
// room; a word longer than the line is broken where it has to be, as Excel breaks it. Each caller measures in its own
// units (the grid's pixels in its font, the PDF's points in Excel's widths). No DOM.
// Built from Microsoft's help on wrapping text in a cell and on line breaks (Alt+Enter), and what Excel draws.

/** A piece of a line: some of one run's words, and how wide they are. */
export type Piece<R> = { text: string; run: R; w: number };
export type Line<R> = { pieces: Piece<R>[]; w: number };

/** Runs of text (each its own look, `run`) laid out in lines no wider than `width` (`wrap` false: one line per line
 *  break, however long). A line's width leaves out the space at its end. */
export function layoutRuns<R>(runs: readonly { text: string; run: R }[], width: number, wrap: boolean, measure: (text: string, run: R) => number): Line<R>[] {
  const lines: Line<R>[] = [{ pieces: [], w: 0 }];
  let used = 0; // with the space at the end
  const put = (text: string, run: R, w: number) => {
    const line = lines[lines.length - 1], last = line.pieces[line.pieces.length - 1];
    if (last && last.run === run) { last.text += text; last.w += w; } else line.pieces.push({ text, run, w });
    used += w;
  };
  const newLine = () => { finish(); lines.push({ pieces: [], w: 0 }); used = 0; };
  const finish = () => { const line = lines[lines.length - 1]; line.w = line.pieces.reduce((a, p) => a + p.w, 0) - trailing(line); };
  const trailing = (line: Line<R>) => { const last = line.pieces[line.pieces.length - 1], sp = last?.text.match(/ +$/)?.[0]; return sp ? measure(sp, last.run) : 0; };
  for (const { text, run } of runs) {
    text.replace(/\r\n?/g, "\n").split("\n").forEach((para, n) => {
      if (n > 0) newLine();
      if (!wrap) { if (para) put(para, run, measure(para, run)); return; }
      for (const word of para.split(/(?<= )/)) {
        if (!word) continue;
        const bare = word.replace(/ +$/, ""), w = measure(word, run), wb = bare ? measure(bare, run) : 0;
        if (used > 0 && used + wb > width + 1e-6) newLine();
        if (wb > width + 1e-6 && bare.length > 1) {
          // longer than a whole line: as many characters as fit on each line
          let rest = word;
          while (rest) {
            let k = 1;
            while (k < rest.length && measure(rest.slice(0, k + 1).replace(/ +$/, ""), run) <= width - used + 1e-6) k++;
            if (used > 0 && measure(rest.slice(0, k).replace(/ +$/, ""), run) > width - used + 1e-6) { newLine(); continue; }
            const part = rest.slice(0, k);
            put(part, run, measure(part, run));
            rest = rest.slice(k);
            if (rest) newLine();
          }
          continue;
        }
        put(word, run, w);
      }
    });
  }
  finish();
  return lines;
}
/** Plain text in lines (one run). */
export const wrapLines = (text: string, width: number, wrap: boolean, measure: (text: string) => number): string[] =>
  layoutRuns([{ text, run: 0 }], width, wrap, (t) => measure(t)).map((l) => l.pieces.map((p) => p.text).join(""));

// ── How wide, how tall ──────────────────────────────────
const SERIF = /times|cambria|georgia|garamond|palatino|book antiqua|serif/i, MONO = /courier|consolas|menlo|monaco|mono/i, ARIAL = /arial|helvetica|verdana|tahoma|segoe/i;
// Approximate advance widths (thousandths of an em) of Calibri, Excel's usual cell font, for the printable ASCII
// characters from the space on (anything else counts as half an em); other families scaled from it.
const CALIBRI = [226, 326, 401, 498, 507, 715, 682, 221, 303, 303, 498, 498, 250, 306, 252, 386, 507, 507, 507, 507, 507, 507, 507, 507, 507, 507, 268, 268, 498, 498, 498, 463, 894,
  579, 544, 533, 615, 488, 459, 631, 623, 252, 319, 520, 420, 855, 646, 662, 517, 673, 543, 459, 487, 642, 567, 890, 519, 487, 468, 307, 386, 307, 498, 498, 291,
  479, 525, 423, 525, 498, 305, 471, 525, 229, 239, 455, 229, 799, 525, 527, 525, 525, 349, 391, 335, 525, 452, 715, 433, 453, 395, 314, 460, 314, 498];
/** How wide `t` is at `size` points in `family` (as near as Calibri's widths scaled to the family go), each character a
 *  whole number of points, as Excel for Mac sets its words when it prints (at 72 to the inch). */
export function textPt(t: string, family: string, bold: boolean, size: number): number {
  // (Aptos Narrow, Excel's newer cell font, has Calibri's digits and narrower letters)
  const k = MONO.test(family) ? 1.18 : ARIAL.test(family) ? 1.1 : SERIF.test(family) ? 1.0 : /^aptos$/i.test(family) ? 1.08 : 1, narrow = /aptos narrow/i.test(family);
  let w = 0;
  for (const ch of t) {
    const c = ch.normalize("NFKD").codePointAt(0)!, em = c >= 32 && c <= 126 ? CALIBRI[c - 32] : 500, digit = c >= 48 && c <= 57;
    w += Math.round((k * (narrow && !digit ? 0.95 : 1) * (bold && !digit ? em * 1.03 : em) * size) / 1000);
  }
  return w;
}
/** How many pixels the grid draws a size in points at (11 points is its 13 px). */
export const gridPx = (sizePt: number) => (sizePt === 11 ? 13 : Math.max(8, Math.min(480, Math.round((13 * sizePt) / 11))));
/** How tall rows of `lines` lines of a font `sizePt` points big are, as Excel fits them (about 1.3 times the size a
 *  line, to a whole pixel: 15 points a line for 11, 26.25 for 20). */
export const linesPx = (lines: number, sizePt: number) => Math.round((Math.max(1, lines) * sizePt * 1.3 * 4) / 3);

