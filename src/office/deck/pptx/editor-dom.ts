// The editable copy of a text body that typing on a slide happens in (Stage.tsx puts it over the shape; read-editor.ts
// reads it back): one div per paragraph (data-p), a span per run (data-k "paragraph:run"; data-fld on a field and
// data-raw on a kept piece, neither typed into; a <br> per line break, data-br), and the editor's own filler (data-zw)
// where an empty paragraph or the line after a trailing break needs one to hold the caret. No JSX, so Node can build it
// with a stand-in document in the tests. And the font helpers drawing shares with it.
import type { Body, Para, Run } from "./model.ts";
import { ZW } from "./read-editor.ts";

const FALLBACK: [RegExp, string][] = [
  [/condensed|narrow|compressed/i, "'Avenir Next Condensed', 'PT Sans Narrow', 'Arial Narrow', 'Liberation Sans Narrow', 'Roboto Condensed', sans-serif"],
  [/^(aptos|calibri|carlito|segoe|corbel|candara)/i, "system-ui, -apple-system, 'Segoe UI', 'Helvetica Neue', Arial, sans-serif"],
  [/^(century gothic|avant ?garde)/i, "'Avenir Next', Futura, 'URW Gothic', sans-serif"],
  [/^tw cen/i, "'Gill Sans', 'Gill Sans MT', Futura, sans-serif"],
  [/^(tahoma|verdana|trebuchet|franklin|gill sans)/i, "'Helvetica Neue', Helvetica, Arial, sans-serif"],
  [/garamond/i, "'EB Garamond', Baskerville, 'Times New Roman', serif"],
  [/^(cambria|georgia|times|book antiqua|palatino|constantia|baskerville|caslon|bodoni|didot)/i, "Georgia, 'Times New Roman', serif"],
  [/^(consolas|courier|lucida console|menlo|monaco|source code|cascadia)/i, "Menlo, Consolas, 'Courier New', monospace"],
];
export const fontStack = (name: string) => `'${name.replace(/'/g, "")}', ${FALLBACK.find(([re]) => re.test(name))?.[1] ?? "'Helvetica Neue', Helvetica, Arial, sans-serif"}`;
export const weightOf = (r: Pick<Run, "bold" | "font">) => (r.bold && !/\b(light|thin)$/i.test(r.font) ? 700 : 400);
const LINE = 1.2;
const spc = (s: { pct?: number; pts?: number }, size: number) => (s.pts !== undefined ? s.pts : s.pct !== undefined ? s.pct * size * LINE : 0);
function runStyle(r: Run, el: HTMLElement) {
  const st = el.style;
  st.fontFamily = fontStack(r.font); st.fontSize = `${r.size}px`; st.fontWeight = String(weightOf(r)); st.fontStyle = r.italic ? "italic" : "normal"; st.color = r.color;
  st.textDecoration = [r.underline && "underline", r.strike && "line-through"].filter(Boolean).join(" ");
  if (r.caps === "all") st.textTransform = "uppercase";
  if (r.spacing) st.letterSpacing = `${r.spacing}px`;
  if (r.highlight) st.background = r.highlight;
}
/** Build the editable copy of a text body. data-p: the paragraph; data-k: "paragraph:run" of the run each span came from. */
export function buildEditor(root: HTMLElement, body: Body) {
  root.textContent = "";
  body.paras.forEach((p: Para, pi) => {
    const div = document.createElement("div");
    div.dataset.p = String(pi);
    const r0 = p.runs.find((r) => r.text) ?? p.end, size = r0.size ?? p.endSize;
    Object.assign(div.style, {
      fontFamily: fontStack(r0.font), fontSize: `${size}px`, // the line's strut is the text's own, as on the slide (Render.tsx)
      textAlign: p.align === "ctr" ? "center" : p.align === "r" ? "right" : p.align === "just" || p.align === "dist" ? "justify" : "left",
      paddingLeft: `${Math.max(0, p.marL)}px`, textIndent: `${p.indent}px`, marginTop: pi ? `${spc(p.before, size)}px` : "0", paddingBottom: `${spc(p.after, size)}px`,
      lineHeight: p.line.pts !== undefined ? `${p.line.pts}px` : String((p.line.pct ?? 1) * LINE), tabSize: `${p.tab}px`,
    } as unknown as CSSStyleDeclaration);
    const bu = p.bullet ?? p.bulletEmpty;
    if (bu) {
      div.dataset.bullet = bu.text;
      div.style.setProperty("--bu-font", bu.font ? fontStack(bu.font) : "inherit");
      div.style.setProperty("--bu-color", bu.color ?? "inherit");
      div.style.setProperty("--bu-size", `${bu.size}px`);
      div.style.setProperty("--bu-w", p.indent < 0 ? `${-p.indent}px` : "auto");
    }
    let any = false;
    for (const r of p.runs) {
      // a line break the author put there is marked, so it isn't taken for the browser's placeholder at a line's end
      // (a paragraph of breaks alone isn't empty: what's typed after one takes its look, from the filler after it)
      if (r.br) { const br = document.createElement("br"); br.dataset.k = `${pi}:${r.src}`; br.dataset.br = "1"; div.appendChild(br); any = true; continue; }
      // a field (slide number, date) is kept whole, as in PowerPoint: it can be formatted or deleted, not typed into
      if (r.fld) { const span = document.createElement("span"); span.dataset.k = `${pi}:${r.src}`; span.dataset.fld = "1"; span.contentEditable = "false"; runStyle(r, span); span.textContent = r.text || ZW; if (!r.text) span.dataset.zw = "1"; div.appendChild(span); any = true; continue; } // an empty one holds the editor's zero-width space (data-zw), so the browser keeps it
      if (r.raw) { const span = document.createElement("span"); span.dataset.k = `${pi}:${r.src}`; span.dataset.raw = "1"; span.contentEditable = "false"; runStyle(r, span); span.textContent = r.text; div.appendChild(span); any = true; continue; }
      const span = document.createElement("span");
      span.dataset.k = `${pi}:${r.src}`;
      runStyle(r, span);
      span.textContent = r.text;
      div.appendChild(span);
      any = true;
    }
    // a line break at the very end: an empty line after it to put the caret on (the editor's zero-width space, marked
    // data-zw, is never read back; one the author typed is)
    // (it carries the break's look and is read back as the break's run: what's typed there takes the break's look,
    // text.ts lookAt)
    if (div.lastChild?.nodeName === "BR") { const br = [...p.runs].reverse().find((r) => r.br)!, z = document.createElement("span"); z.dataset.zw = "1"; z.dataset.k = `${pi}:${br.src}`; runStyle(br, z); z.textContent = ZW; div.appendChild(z); }
    // an empty paragraph: what's typed takes the paragraph's end mark (a:endParaRPr), as in PowerPoint
    if (!any) { const span = document.createElement("span"); span.dataset.k = `${pi}:e`; span.dataset.zw = "1"; runStyle(p.runs[0] ?? p.end, span); span.textContent = ZW; div.appendChild(span); }
    root.appendChild(div);
  });
}
