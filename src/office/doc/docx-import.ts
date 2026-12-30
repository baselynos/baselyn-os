// A Word file (.docx) → a document the editor can hold. Reads the XML directly (fflate + src/office/xml.ts, no DOM, so
// it runs in Node too) instead of going through HTML: that keeps what students need — line spacing, space before/after,
// first-line and hanging indents, alignment, fonts and sizes, page size and margins, the header / footer and its page
// number — and resolves them the way Word does (document defaults → the style chain → the paragraph itself).
// Nothing is thrown away: the whole package rides along (model.source, docx-keep.ts) and every block remembers the
// element it came from, so saving patches the original (docx-write.ts). What the editor doesn't edit — text boxes,
// shapes, charts, SmartArt, equations, fields, content controls, bookmarks, tracked changes, note references — becomes
// an island: shown (its text, its picture or a label) and written back exactly as it was.
import { unzipSync } from "fflate";
import { all, decode, els, has, kid, kids, parseXml, path, textOf, type X } from "../xml.ts";
import { isOsAuthor } from "../../lib/office.ts";
import { FORMAT_MARKS, HEADING, HEADING_SPACE, LIST_INDENT, linedLevel, SECT_TYPES, chars, cleanSettings, clip, lineFactor, toDataUrl, type DocModel, type DocSettings, type Mark, type NumberSpot, type PNode, type ParaAttrs, type SectProps, type SectType } from "./model.ts";
import { onOff, readXml, openRoot, parseAt, resolveTarget, rootOf, settingOn, type XS } from "./ooxml.ts";
import { baseOf, baseline, type DocxSource } from "./docx-keep.ts";
import { commentIdsIn, readComments, type DocComment } from "./docx-comments.ts";
import { NOTE_DEFAULTS, type DocNote, type NoteKind, type NotePr } from "./notes.ts";
import { TOC_INSTR, tocEntriesOf, type TocEntry } from "./toc.ts";
import { decideXml } from "./stories.ts";

export type Imported = { model: DocModel; warnings: string[]; kept: string[]; ours: boolean };

type PPr = { style?: string; jc?: string; line?: number; lineRule?: string; before?: number; after?: number; left?: number; first?: number; numId?: string; ilvl?: number; outline?: number; breakBefore?: boolean; border?: boolean; sect?: SectProps };
type RPr = { style?: string; b?: boolean; i?: boolean; u?: boolean; strike?: boolean; color?: string; sz?: number; font?: string; hl?: string; vert?: string };
type Style = { id: string; name: string; type: string; basedOn?: string; p: PPr; r: RPr; isDefault: boolean };
type Rel = { target: string; external: boolean; type: string };
/** `ind`: a paragraph's own left and first-line indents, in points, as Word lays it out (a list item's next paragraph is
 *  told by them: nest), whatever kind of block it's read as. */
type Item = { li?: { level: number; ordered: boolean; numId: string }; node: PNode; ind?: { left: number; first: number }; cell?: boolean };

const on = onOff;
/** The page setup values read from the header and footer parts (band() below): their running lines, and where the
 *  page number sits with the words before it. Anything that decides those parts reads them all again. */
export const BAND_FIELDS = ["header", "footer", "headerEven", "footerEven", "pageNumber", "pageNumberPrefix"] as const;
// what makes a paragraph hold a tracked change (§17.13.5): inserted / deleted / moved runs or marks, a property change
const num = (v: string | undefined) => (v !== undefined && v !== "" && isFinite(Number(v)) ? Number(v) : undefined);
const def = <T extends object>(o: T): T => { for (const k of Object.keys(o)) if ((o as any)[k] === undefined) delete (o as any)[k]; return o; };
const HL: Record<string, string> = { yellow: "#ffff00", green: "#00ff00", cyan: "#00ffff", magenta: "#ff00ff", blue: "#0000ff", red: "#ff0000", darkBlue: "#000080", darkCyan: "#008080", darkGreen: "#008000", darkMagenta: "#800080", darkRed: "#800000", darkYellow: "#808000", darkGray: "#808080", lightGray: "#c0c0c0", black: "#000000" };
const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", bmp: "image/bmp" };
const SHOWABLE = new Set(["image/png", "image/jpeg", "image/gif"]);
// range markup and other zero-width marks inside a paragraph: kept in place, never shown
const MARKERS = new Set(["w:bookmarkStart", "w:bookmarkEnd", "w:commentRangeStart", "w:commentRangeEnd", "w:permStart", "w:permEnd", "w:moveFromRangeStart", "w:moveFromRangeEnd", "w:moveToRangeStart", "w:moveToRangeEnd", "w:customXmlInsRangeStart", "w:customXmlInsRangeEnd", "w:customXmlDelRangeStart", "w:customXmlDelRangeEnd", "w:customXmlMoveFromRangeStart", "w:customXmlMoveFromRangeEnd", "w:customXmlMoveToRangeStart", "w:customXmlMoveToRangeEnd"]);

function readPPr(x: X | undefined): PPr {
  if (!x) return {};
  const sp = kid(x, "w:spacing"), ind = kid(x, "w:ind"), np = kid(x, "w:numPr"), sect = kid(x, "w:sectPr");
  const first = ind ? (ind.attrs["w:hanging"] !== undefined ? -(num(ind.attrs["w:hanging"]) ?? 0) : num(ind.attrs["w:firstLine"])) : undefined;
  return def({
    style: kid(x, "w:pStyle")?.attrs["w:val"], jc: kid(x, "w:jc")?.attrs["w:val"],
    line: num(sp?.attrs["w:line"]), lineRule: sp?.attrs["w:lineRule"], before: num(sp?.attrs["w:before"]), after: num(sp?.attrs["w:after"]),
    left: num(ind?.attrs["w:left"] ?? ind?.attrs["w:start"]), first,
    numId: np ? kid(np, "w:numId")?.attrs["w:val"] : undefined, ilvl: np ? num(kid(np, "w:ilvl")?.attrs["w:val"]) : undefined,
    outline: num(kid(x, "w:outlineLvl")?.attrs["w:val"]), breakBefore: on(kid(x, "w:pageBreakBefore")),
    border: kid(x, "w:pBdr") ? !!kid(kid(x, "w:pBdr"), "w:bottom") || !!kid(kid(x, "w:pBdr"), "w:top") : undefined,
    sect: sect ? readSect(sect) : undefined,
  });
}
function readRPr(x: X | undefined, theme: Record<string, string> = {}): RPr {
  if (!x) return {};
  const f = kid(x, "w:rFonts"), u = kid(x, "w:u"), c = kid(x, "w:color"), hl = kid(x, "w:highlight"), shd = kid(x, "w:shd");
  const fill = shd?.attrs["w:fill"];
  return def({
    style: kid(x, "w:rStyle")?.attrs["w:val"], b: on(kid(x, "w:b")), i: on(kid(x, "w:i")), u: u ? !/^none$/i.test(u.attrs["w:val"] ?? "single") : undefined,
    strike: on(kid(x, "w:strike")) ?? on(kid(x, "w:dstrike")), color: c ? (/^[0-9a-f]{6}$/i.test(c.attrs["w:val"] ?? "") ? `#${c.attrs["w:val"].toLowerCase()}` : "auto") : undefined,
    sz: num(kid(x, "w:sz")?.attrs["w:val"]), font: f ? f.attrs["w:ascii"] ?? f.attrs["w:hAnsi"] ?? theme[f.attrs["w:asciiTheme"] ?? ""] : undefined,
    hl: hl ? HL[hl.attrs["w:val"]] ?? (hl.attrs["w:val"] === "none" ? "none" : undefined) : fill && /^[0-9a-f]{6}$/i.test(fill) ? `#${fill.toLowerCase()}` : undefined,
    vert: kid(x, "w:vertAlign")?.attrs["w:val"],
  });
}
const plural = (k: number, one: string, many: string) => (k === 1 ? one : many.replace("#", String(k)));

export function importDocx(bytes: Uint8Array): Imported {
  let zip: Record<string, Uint8Array>;
  try { zip = unzipSync(bytes); }
  catch { throw new Error("This doesn't look like a Word document (.docx). Old .doc files need to be saved as .docx first."); }
  const xml = (name: string) => (zip[name] ? parseXml(readXml(zip[name])) : undefined);
  const main = (() => { const r = xml("_rels/.rels"); const t = r && els(r).find((x) => /officeDocument$/.test(x.attrs.Type ?? ""))?.attrs.Target; return (t ?? "word/document.xml").replace(/^\//, ""); })();
  const base = main.includes("/") ? main.slice(0, main.lastIndexOf("/") + 1) : "";
  const src = zip[main] ? readXml(zip[main]) : "";
  const doc = src ? parseAt(src) : undefined;
  const body = kid(doc, "w:body") as XS | undefined;
  if (!doc || !body) throw new Error("This Word file has no document inside it. It may be damaged, or be an older .doc saved with a .docx name.");
  const relsOf = (part: string): Record<string, Rel> => {
    const file = part.slice(part.lastIndexOf("/") + 1), dir = part.slice(0, part.lastIndexOf("/") + 1);
    const r = xml(`${dir}_rels/${file}.rels`);
    return Object.fromEntries(els(r).map((x) => [x.attrs.Id, { target: x.attrs.Target ?? "", external: x.attrs.TargetMode === "External", type: x.attrs.Type ?? "" }]));
  };
  // the text of the part being read (document.xml; footnotes.xml while notes are read): every element is sliced from it
  let partText = src;
  const slice = (x: X) => partText.slice((x as XS).s, (x as XS).e);

  // ── the source: keys, blocks, run templates, islands ──
  const tag = Math.random().toString(36).slice(2, 6);
  let seq = 0;
  const key = () => `${tag}:${(seq++).toString(36)}`;
  const source: DocxSource = { tag, zip, main, head: "", tail: "", sect: "", end: "", blocks: {}, runs: {}, islands: {}, sigs: {}, settings: undefined as unknown as DocSettings };
  const runKeys = new Map<string, string>();
  const runKey = (rPr: X | undefined, marks: Mark[], xmlKey = rPr ? slice(rPr) : "") => {
    // a run with no properties of its own still gets a key when its paragraph's style gave it formatting (a footnote's
    // smaller size): rewritten, it then stays as the style has it instead of turning that into direct formatting
    if (!rPr || !rPr.kids.length) { if (!marks.length) return null; rPr = { tag: "w:rPr", attrs: {}, kids: [] }; xmlKey = ""; }
    const k0 = xmlKey + JSON.stringify(marks);
    let k = runKeys.get(k0);
    if (!k) { k = key(); runKeys.set(k0, k); source.runs[k] = { rpr: rPr, marks }; }
    return k;
  };

  const count: Record<string, number> = {};
  const note = (k: string, n = 1) => { count[k] = (count[k] ?? 0) + n; };

  // ── theme fonts, styles, numbering ──
  const themeX = xml(`${base}theme/theme1.xml`);
  const theme: Record<string, string> = {};
  for (const [k, tg] of [["minor", "a:minorFont"], ["major", "a:majorFont"]] as const) {
    const face = all(themeX, tg)[0] && kid(all(themeX, tg)[0], "a:latin")?.attrs.typeface;
    if (face) for (const suffix of ["HAnsi", "Ascii", "Bidi", "EastAsia"]) theme[`${k}${suffix}`] = face;
  }
  const stylesX = xml(`${base}styles.xml`);
  const dd = kid(stylesX, "w:docDefaults");
  const ddP = readPPr(path(dd, "w:pPrDefault", "w:pPr")), ddR = readRPr(path(dd, "w:rPrDefault", "w:rPr"), theme);
  const styles = new Map<string, Style>();
  for (const s of kids(stylesX, "w:style")) {
    const id = s.attrs["w:styleId"];
    if (id) styles.set(id, { id, name: kid(s, "w:name")?.attrs["w:val"] ?? id, type: s.attrs["w:type"] ?? "paragraph", basedOn: kid(s, "w:basedOn")?.attrs["w:val"], p: readPPr(kid(s, "w:pPr")), r: readRPr(kid(s, "w:rPr"), theme), isDefault: s.attrs["w:default"] === "1" || s.attrs["w:default"] === "true" });
  }
  const normal = [...styles.values()].find((s) => s.type === "paragraph" && s.isDefault) ?? styles.get("Normal");
  const chain = (id: string | undefined): Style[] => { const out: Style[] = []; for (let s = id ? styles.get(id) : undefined, n = 0; s && n < 20; s = s.basedOn ? styles.get(s.basedOn) : undefined, n++) out.unshift(s); return out; };
  const pOf = (id: string | undefined) => chain(id ?? normal?.id).reduce<PPr>((a, s) => ({ ...a, ...s.p }), { ...ddP });
  const rOf = (id: string | undefined) => chain(id).reduce<RPr>((a, s) => ({ ...a, ...s.r }), {});

  const numX = xml(`${base}numbering.xml`);
  const abstract = new Map(kids(numX, "w:abstractNum").map((a) => [a.attrs["w:abstractNumId"], a]));
  const nums = new Map(kids(numX, "w:num").map((n) => [n.attrs["w:numId"], n]));
  const ordered = (numId: string, lvl: number) => {
    const n = nums.get(numId);
    const over = kids(n, "w:lvlOverride").find((o) => o.attrs["w:ilvl"] === String(lvl));
    const l = kid(over, "w:lvl") ?? kids(abstract.get(kid(n, "w:abstractNumId")?.attrs["w:val"] ?? ""), "w:lvl").find((x) => x.attrs["w:ilvl"] === String(lvl));
    return !/^(bullet|none)$/.test(kid(l, "w:numFmt")?.attrs["w:val"] ?? "bullet");
  };

  // ── the document's defaults (Word's Normal style) → settings ──
  const baseP = { ...ddP, ...(normal?.p ?? {}) }, baseR = { ...ddR, ...(normal?.r ?? {}) };
  const size = (baseR.sz ?? 20) / 2, font = baseR.font ?? "Times New Roman";
  const mult = (p: PPr, pt: number) => (p.line === undefined ? 1 : !p.lineRule || p.lineRule === "auto" ? p.line / 240 : Math.max(0.8, p.line / 20 / (pt * lineFactor(font))));
  // the file's own Heading 1–4 (its size, weight, slant, colour, font), so the page and the PDF look as Word shows them
  const headingLooks = () => {
    const out: (DocSettings["headings"] & {})[number][] = [null];
    for (let lv = 1; lv <= 4; lv++) {
      const st = [...styles.values()].find((x) => x.type === "paragraph" && (new RegExp(`^heading\\s*${lv}$`, "i").test(x.name) || x.id === `Heading${lv}`));
      if (!st) { out.push(null); continue; }
      const r = { ...ddR, ...rOf(st.id) };
      out.push({ size: (r.sz ?? baseR.sz ?? 20) / 2, bold: !!r.b, italic: !!r.i, ...(r.color && r.color !== "auto" && /^#[0-9a-f]{6}$/i.test(r.color) && !/^#0{6}$/.test(r.color) ? { color: r.color } : {}), ...(r.font && r.font !== font ? { font: r.font } : {}) });
    }
    // the OS's own look (its files, or a file styled the same) needs no record
    const ours = out.every((h, lv) => !h || (h.bold && !h.italic && !h.color && !h.font && h.size === Math.round(size * HEADING[lv] * 2) / 2));
    return out.some(Boolean) && !ours ? out : undefined;
  };
  const sects = [...all(body, "w:sectPr")].filter((x) => !all(body, "w:txbxContent").some((t) => all(t, "w:sectPr").includes(x)));
  const sect = kid(body, "w:sectPr") ?? sects[sects.length - 1];

  const pg = kid(sect, "w:pgSz"), mar = kid(sect, "w:pgMar");
  const pw = num(pg?.attrs["w:w"]) ?? 12240, ph = num(pg?.attrs["w:h"]) ?? 15840;
  const last = readSect(sect);
  const inch = (k: string, d: number) => (num(mar?.attrs[k]) ?? d * 1440) / 1440;
  // settings.xml, read once by its own encoding; every setting in it is read with the XML parser (ooxml.ts settingOn)
  const settingsText = zip[`${base}settings.xml`] ? readXml(zip[`${base}settings.xml`]) : undefined;
  const settings: DocSettings = cleanSettings({
    page: Math.abs(Math.min(pw, ph) - 11906) < Math.abs(Math.min(pw, ph) - 12240) ? "a4" : "letter",
    margins: { top: Math.abs(inch("w:top", 1)), right: inch("w:right", 1), bottom: Math.abs(inch("w:bottom", 1)), left: inch("w:left", 1) },
    font, size, lineHeight: Math.round(mult(baseP, size) * 100) / 100, spaceBefore: (baseP.before ?? 0) / 20, spaceAfter: (baseP.after ?? 0) / 20, indentFirst: Math.max(0, (baseP.first ?? 0) / 20),
    header: "", footer: "", pageNumber: "none", pageNumberPrefix: "", titlePage: !!on(kid(sect, "w:titlePg")),
    landscape: last.landscape, columns: last.cols, colSpace: last.colSpace, sectType: last.type,
    evenOdd: settingOn(settingsText, "evenAndOddHeaders"), headerEven: "", footerEven: "",
    headings: headingLooks(),
  });

  // ── what notes, comments and fields say, for the islands that stand for them ──
  // a note reference becomes a noteRef; the note's words are read from footnotes.xml / endnotes.xml after the body
  const refs: { nid: string; kind: NoteKind; id: string }[] = [];

  // ── islands ──
  type Inl = PNode | { type: "__break"; xml?: string } | { type: "__page" } | { type: "__tab" };
  type Env = { part: string; rels: Record<string, Rel>; fields: { instr: string; result: boolean }[]; band?: boolean; move?: { from?: string; to?: string }; rev?: number };
  const island = (xmlText: string, kind: string, label: string, text = "", img?: string): PNode => {
    const id = key();
    source.islands[id] = xmlText;
    if (kind !== "marker") note(`island:${label}`);
    return { type: kind === "marker" ? "islandMark" : "island", attrs: def({ id, kind, label, text: text || undefined, img }) }; // its whole text: exports print it (the page shortens it)
  };
  const blockIsland = (xmlText: string, kind: string, label: string, text: string): PNode => {
    const id = key();
    source.islands[id] = xmlText;
    note(`island:${label}`);
    return { type: "islandBlock", attrs: def({ id, kind, label, text: text || undefined }) };
  };
  const paraText = (x: X | undefined) => (x?.tag === "w:p" ? [x] : all(x, "w:p")).map((p) => all(p, "w:t").map(textOf).join("")).filter(Boolean).join("\n");
  const fallbackPicture = (x: X, env: Env): string | undefined => {
    const blip = all(x, "a:blip")[0] ?? all(x, "v:imagedata")[0];
    const rid = blip?.attrs["r:embed"] ?? blip?.attrs["r:id"];
    const rel = rid ? env.rels[rid] : undefined;
    if (!rel || rel.external) return undefined;
    const file = resolveTarget(env.part, rel.target), data = zip[file], type = MIME[file.split(".").pop()!.toLowerCase()];
    return data && type && SHOWABLE.has(type) && data.length < 4_000_000 ? toDataUrl(type, data) : undefined;
  };
  // what a drawing / VML / object is, in words
  const drawingKind = (x: X): [string, string] => {
    if (has(x, "w:txbxContent")) return ["textbox", "Text box"];
    if (has(x, "c:chart") || has(x, "cx:chart")) return ["chart", "Chart"];
    if (has(x, "dgm:relIds")) return ["smartart", "SmartArt"];
    if (has(x, "wpc:wpc")) return ["shape", "Drawing canvas"];
    if (has(x, "wpg:wgp") || has(x, "v:group")) return ["shape", "Group of shapes"];
    if (has(x, "wps:wsp") || has(x, "v:shape") || has(x, "v:oval") || has(x, "v:rect") || has(x, "v:roundrect") || has(x, "v:line")) return ["shape", "Shape"];
    if (has(x, "w14:contentPart") || has(x, "aink:inkTrace")) return ["shape", "Ink"];
    if (has(x, "pic:pic") || has(x, "v:imagedata")) return ["picture", "Picture"];
    return ["shape", "Drawing"];
  };

  // ── inline content ──
  // (what's said of a word stays what it says, a weight, a size, a font or a colour the same as the document's or the
  // paragraph's look too, in a heading as anywhere: a word's own formatting is the file's, never read against a base, so
  // a paragraph's style changing, a heading's too, leaves it alone, as Word does, review rounds 17 and 18; a heading's
  // own look is its style's, drawn from the paragraph, so `heading` asks nothing of its words)
  const marksFor = (r: RPr, link: string | undefined, _heading: boolean): Mark[] => {
    const m: Mark[] = [];
    if (r.b) m.push({ type: "bold" });
    if (r.i) m.push({ type: "italic" });
    if (r.u) m.push({ type: "underline" });
    if (r.strike) m.push({ type: "strike" });
    if (r.vert === "superscript") m.push({ type: "superscript" }); else if (r.vert === "subscript") m.push({ type: "subscript" });
    const ts: Record<string, string> = {};
    if (r.color && r.color !== "auto" && !(link && /^#0(563c1|000ff)$/.test(r.color))) ts.color = r.color;
    if (r.sz) ts.fontSize = `${r.sz / 2}pt`;
    if (r.font) ts.fontFamily = r.font;
    if (Object.keys(ts).length) m.push({ type: "textStyle", attrs: ts });
    if (r.hl && r.hl !== "none") m.push({ type: "highlight", attrs: { color: r.hl } });
    if (link) m.push({ type: "link", attrs: { href: link } });
    return m;
  };
  const picture = (x: X, env: Env, rPr: X | undefined): PNode | null => {
    const blip = all(x, "a:blip")[0];
    const rid = blip?.attrs["r:embed"];
    const rel = rid ? env.rels[rid] : undefined;
    if (!rel || rel.external) return null;
    const file = resolveTarget(env.part, rel.target), data = zip[file], type = MIME[file.split(".").pop()!.toLowerCase()];
    if (!data || !type) return null;
    const ext = all(x, "wp:extent")[0];
    const w = ext ? Math.round(Number(ext.attrs.cx) / 9525) : 0, h = ext ? Math.round(Number(ext.attrs.cy) / 9525) : 0;
    if (has(x, "wp:anchor")) note("floating");
    const alt = all(x, "wp:docPr")[0]?.attrs.descr;
    const wid = key();
    // the run around it (its rPr and this drawing), so an untouched picture goes back exactly as it was
    source.blocks[wid] = { xml: `<w:r>${rPr ? slice(rPr) : ""}${slice(x)}</w:r>`, tpl: x };
    const attrs = def({ src: toDataUrl(type, data), alt: alt || undefined, width: w || undefined, height: h || undefined, wid });
    source.blocks[wid].attrs0 = { width: attrs.width, height: attrs.height };
    return { type: "image", attrs };
  };
  // one child of a run that the editor doesn't edit: kept as a run of its own (the run's properties and that child)
  const runIsland = (rPr: X | undefined, c: X, kind: string, label: string, text = "", img?: string) => island(`<w:r>${rPr ? slice(rPr) : ""}${slice(c)}</w:r>`, kind, label, text, img);
  const runKids = (r: X, rp: RPr, link: string | undefined, heading: boolean, env: Env, out: Inl[], base: RPr = {}) => {
    let rPr = kid(r, "w:rPr");
    const marks = marksFor(rp, link, heading);
    // a tracked formatting change (w:rPrChange) becomes its own mark, remembering the formatting before it; the run's
    // template is its rPr without it (§17.13.5.31)
    const change = env.band ? undefined : kid(rPr, "w:rPrChange") as XS | undefined;
    let fc: Mark | null = null, rkey = rPr ? slice(rPr) : "";
    if (change && rPr) {
      const old = kid(change, "w:rPr"), oldR = readRPr(old, theme);
      const before = marksFor({ ...base, ...rOf(oldR.style), ...oldR }, link, heading).filter((m) => FORMAT_MARKS.includes(m.type));
      fc = { type: "formatChange", attrs: def({ id: change.attrs["w:id"] ?? "", author: change.attrs["w:author"] ?? "", date: change.attrs["w:date"] ?? "", xml: old ? slice(old) : "<w:rPr/>", before }) } as Mark;
      rkey = partText.slice((rPr as XS).s, change.s) + partText.slice(change.e, (rPr as XS).e);
      rPr = { ...rPr, kids: rPr.kids.filter((k) => k !== change) };
    }
    const rk = env.band ? null : runKey(rPr, marks, rkey);
    const ms = [...marks, ...(rk ? [{ type: "wrun", attrs: { k: rk } } as unknown as Mark] : []), ...(fc ? [fc] : [])];
    const push = (text: string) => { if (text) out.push(def({ type: "text", text, marks: ms.length ? ms : undefined })); };
    for (const c of els(r)) {
      const field = env.fields[env.fields.length - 1];
      if (c.tag === "w:fldChar") {
        const t = c.attrs["w:fldCharType"];
        if (t === "begin") env.fields.push({ instr: "", result: false });
        else if (t === "separate" && field) { field.result = true; if (env.band && /^\s*PAGE\b/.test(field.instr)) out.push({ type: "__page" }); }
        else if (t === "end") { const f = env.fields.pop(); if (f && !f.result && env.band && /^\s*PAGE\b/.test(f.instr)) out.push({ type: "__page" }); }
        continue;
      }
      if (c.tag === "w:instrText" || c.tag === "w:delInstrText") { if (field && !field.result) field.instr += textOf(c); continue; }
      if (field && !field.result) continue;                                   // still inside the field's code
      if (field && env.band && /^\s*(PAGE|NUMPAGES)\b/.test(field.instr)) continue; // the field's cached number: the live field replaces it
      switch (c.tag) {
        case "w:rPr": break;
        case "w:t": case "w:delText": push(textOf(c)); break;
        case "w:tab": env.band ? out.push({ type: "__tab" }) : push("\t"); break;
        case "w:br":
          // a page break is a piece of its paragraph (inside a tracked insertion or deletion it carries the change, as
          // words do), never a break between paragraphs
          if (c.attrs["w:type"] === "page") out.push(env.rev ? runIsland(rPr, c, "break", "Page break") : { type: "__break", xml: `<w:r>${rPr ? slice(rPr) : ""}${slice(c)}</w:r>` });
          else if (c.attrs["w:type"] === "column") out.push(runIsland(rPr, c, "break", "Column break"));
          else out.push({ type: "hardBreak" });
          break;
        case "w:cr": out.push({ type: "hardBreak" }); break;
        case "w:noBreakHyphen": push("‑"); break;
        case "w:softHyphen": push("­"); break;
        case "w:lastRenderedPageBreak": break; // where Word last broke the page: a cache it rewrites
        case "w:sym": {
          const code = parseInt(c.attrs["w:char"] ?? "", 16);
          if (env.band) push(code >= 0xf000 ? "•" : code ? String.fromCodePoint(code) : "");
          // (its run as it is, on the piece too: a symbol in its font is the same in any document, so a copy carries it
          // into another one: extensions.ts genericXml)
          else { const sym = runIsland(rPr, c, "symbol", "Symbol", code >= 0xf000 ? "•" : code ? String.fromCodePoint(code) : "?"); sym.attrs!.xml = source.islands[String(sym.attrs!.id)]; out.push(sym); }
          break;
        }
        case "w:drawing": case "w:pict": case "w:object": case "mc:AlternateContent": {
          if (env.band) break;
          const choice = c.tag === "mc:AlternateContent" ? kid(c, "mc:Choice") ?? c : c;
          const [kind, label] = c.tag === "w:object" ? ["object", "Embedded object"] : drawingKind(choice);
          if (kind === "picture" && c.tag === "w:drawing") { const img = picture(c, env, rPr); if (img) { out.push(img); break; } }
          const text = kind === "textbox" ? paraText(all(choice, "w:txbxContent")[0]) : kind === "shape" ? paraText(choice) : "";
          out.push(runIsland(rPr, c, kind, label, text, fallbackPicture(c, env)));
          break;
        }
        case "w:footnoteReference": case "w:endnoteReference": {
          if (env.band) break;
          const kind: NoteKind = c.tag === "w:footnoteReference" ? "footnote" : "endnote";
          // a note with its own mark (a symbol typed instead of the number) stays as it is
          if (on(c.attrs["w:customMarkFollows"] !== undefined ? { tag: "", attrs: { "w:val": c.attrs["w:customMarkFollows"] }, kids: [] } : undefined)) { out.push(runIsland(rPr, c, "note", kind === "footnote" ? "Footnote" : "Endnote", "*")); break; }
          const nid = key(), wid = key();
          source.blocks[wid] = { xml: `<w:r>${rPr ? slice(rPr) : ""}${slice(c)}</w:r>` };
          refs.push({ nid, kind, id: c.attrs["w:id"] ?? "" });
          out.push(def({ type: "noteRef", attrs: { nid, kind, id: c.attrs["w:id"], wid }, marks: ms.length ? ms : undefined }));
          break;
        }
        case "w:footnoteRef": case "w:endnoteRef": if (!env.band) out.push(runIsland(rPr, c, "marker", "Note number")); break;
        case "w:commentReference": if (!env.band) out.push(runIsland(rPr, c, "marker", "Comment")); break;
        default: if (!env.band) out.push(runIsland(rPr, c, "other", c.tag.replace(/^\w+:/, "")));
      }
    }
  };
  // a complex field wholly inside one paragraph (from its begin to its end): an island showing its result, unless it's
  // a hyperlink, which is text with a link the editor can edit
  const fieldDepth = (x: X) => all(x, "w:fldChar").reduce((d, f) => d + (f.attrs["w:fldCharType"] === "begin" ? 1 : f.attrs["w:fldCharType"] === "end" ? -1 : 0), 0) + (x.tag === "w:fldChar" ? (x.attrs["w:fldCharType"] === "begin" ? 1 : x.attrs["w:fldCharType"] === "end" ? -1 : 0) : 0);
  const fieldResult = (xs: X[]) => {
    let depth = 0, sep = false, instr = "", text = "";
    for (const x of xs) for (const c of walkOrder(x)) {
      if (c.tag === "w:fldChar") { const t = c.attrs["w:fldCharType"]; if (t === "begin") depth++; else if (t === "end") depth--; else if (t === "separate" && depth === 1) sep = true; }
      else if ((c.tag === "w:instrText" || c.tag === "w:delInstrText") && depth === 1 && !sep) instr += textOf(c);
      else if ((c.tag === "w:t" || c.tag === "w:delText") && sep && depth >= 1) text += textOf(c);
      else if (c.tag === "w:tab" && sep && depth >= 1) text += "\t";
    }
    return { instr: instr.trim(), text };
  };
  const inlineOf = (p: X, styleR: RPr, heading: boolean, env: Env): Inl[] => {
    const out: Inl[] = [];
    // (`top`: the paragraph's own children, or "rev": a tracked insertion's or deletion's at that level, whose whole
    // fields are read as fields too, carrying the change, as the editor makes them)
    const walk = (x: X, link: string | undefined, top: boolean | "rev") => {
      const cs = els(x);
      for (let i = 0; i < cs.length; i++) {
        const c = cs[i];
        if (c.tag === "w:pPr") continue;
        // a field from here to its end, all inside this paragraph
        if (!env.band && top && !env.fields.length && fieldDepth(c) > 0) {
          let d = 0, j = i;
          for (; j < cs.length; j++) { d += fieldDepth(cs[j]); if (d <= 0) break; }
          if (j < cs.length) {
            const run = cs.slice(i, j + 1), f = fieldResult(run);
            const url = /^HYPERLINK\s+"([^"]+)"/.exec(f.instr)?.[1];
            if (url && top === true && /^(https?:|mailto:)/i.test(url) && !run.some((r) => has(r, "w:drawing") || has(r, "w:fldSimple"))) {
              // the link's text stays editable; its field code is rebuilt as a hyperlink if the paragraph changes
              const sub: Inl[] = [], e2: Env = { ...env, fields: [] };
              for (const r of run) if (r.tag === "w:r") runKids(r, { ...styleR, ...readRPr(kid(r, "w:rPr"), theme) }, url, heading, e2, sub, styleR);
              out.push(...sub.filter((n) => !n.type.startsWith("__")));
            } else {
              const name = /^\s*([A-Z]+)/i.exec(f.instr)?.[1]?.toUpperCase() ?? "FIELD";
              out.push(island(partText.slice((cs[i] as XS).s, (cs[j] as XS).e), "field", `${name} field`, f.text || "", undefined));
              (out[out.length - 1] as PNode).attrs!.title = f.instr;
            }
            i = j;
            continue;
          }
        }
        if (c.tag === "w:r") {
          const own = readRPr(kid(c, "w:rPr"), theme);
          const field = env.fields[env.fields.length - 1];
          const url = field?.result ? /HYPERLINK\s+"([^"]+)"/.exec(field.instr)?.[1] : undefined;
          const href = link ?? url, char = rOf(own.style);
          if (href) { delete char.u; delete char.color; } // the Hyperlink style's own blue underline isn't formatting the writer chose
          // a field's code (its runs kept as they are; a deleted field's code is w:delInstrText, §17.16.13): the run's
          // own, never a field inside a text box the run holds (that box is a text box, its field in it)
          if (!env.band && (kid(c, "w:fldChar") || kid(c, "w:instrText") || kid(c, "w:delInstrText"))) { out.push(island(slice(c), "marker", "Field code")); continue; }
          runKids(c, { ...styleR, ...char, ...own }, href, heading, env, out, styleR);
        } else if (c.tag === "w:hyperlink") {
          const rel = c.attrs["r:id"] ? env.rels[c.attrs["r:id"]] : undefined;
          const href = rel?.external && /^(https?:|mailto:)/i.test(rel.target) ? rel.target : !rel && c.attrs["w:anchor"] ? `#${c.attrs["w:anchor"]}` : undefined;
          // (its runs, or runs inside a tracked insertion or deletion, as the writer nests them: the link outside)
          const plain = (k: X): boolean => k.tag === "w:r" || k.tag === "w:proofErr" || MARKERS.has(k.tag) || (/^w:(ins|del|moveTo|moveFrom)$/.test(k.tag) && els(k).every(plain));
          if (env.band || (href && els(c).every(plain) && !els(c).some((k) => has(k, "w:fldChar")))) walk(c, href, false);
          else out.push(island(slice(c), "link", "Link", paraTextOf(c)));
        } else if (c.tag === "w:proofErr") continue; // spelling marks: Word redoes them
        else if (env.band) {
          if (c.tag === "w:sdt") walk(kid(c, "w:sdtContent") ?? c, link, false);
          else if (c.tag === "w:smartTag" || c.tag === "w:customXml" || c.tag === "w:ins" || c.tag === "w:moveTo") walk(c, link, false);
          else if (c.tag === "w:fldSimple") {
            if (/^\s*PAGE\b/.test(c.attrs["w:instr"] ?? "")) out.push({ type: "__page" });
            else if (!/^\s*NUMPAGES\b/.test(c.attrs["w:instr"] ?? "")) walk(c, link, false);
          }
        } else if (MARKERS.has(c.tag)) {
          // a move's range (moveFrom / moveTo between its start and end) names the move both ends share
          const mv = (env.move ??= {});
          if (c.tag === "w:moveFromRangeStart") mv.from = c.attrs["w:name"]; else if (c.tag === "w:moveFromRangeEnd") mv.from = undefined;
          if (c.tag === "w:moveToRangeStart") mv.to = c.attrs["w:name"]; else if (c.tag === "w:moveToRangeEnd") mv.to = undefined;
          out.push(island(slice(c), "marker", c.tag.replace(/^w:/, "")));
        } else if (c.tag === "w:ins" || c.tag === "w:moveTo" || c.tag === "w:del" || c.tag === "w:moveFrom") {
          // a tracked insertion or deletion (a move's two ends): its content, carrying the revision as a mark (§17.13.5)
          const start = out.length;
          env.rev = (env.rev ?? 0) + 1;
          try { walk(c, link, top ? "rev" : false); } finally { env.rev--; }
          const moved = c.tag === "w:moveTo" ? env.move?.to ?? "move" : c.tag === "w:moveFrom" ? env.move?.from ?? "move" : undefined;
          const rev = { type: c.tag === "w:ins" || c.tag === "w:moveTo" ? "insertion" : "deletion", attrs: def({ id: c.attrs["w:id"] ?? "", author: c.attrs["w:author"] ?? "", date: c.attrs["w:date"] ?? "", move: moved }) } as unknown as Mark;
          // (a range's marker inside it stands outside it: it isn't a run, and isn't inserted or deleted)
          for (let k = start; k < out.length; k++) if (!out[k].type.startsWith("__") && !(out[k].type === "islandMark" && MARKERS.has(`w:${(out[k] as PNode).attrs?.label}`))) out[k] = { ...(out[k] as PNode), marks: [...((out[k] as PNode).marks ?? []), rev] };
          note("tracked");
        }
        else if (c.tag === "w:fldSimple") {
          const instr = c.attrs["w:instr"] ?? "", url = /^\s*HYPERLINK\s+"([^"]+)"/.exec(instr)?.[1];
          if (url && /^(https?:|mailto:)/i.test(url) && els(c).every((k) => k.tag === "w:r")) walk(c, url, false);
          else { out.push(island(slice(c), "field", `${/^\s*([A-Z]+)/i.exec(instr)?.[1]?.toUpperCase() ?? "FIELD"} field`, paraTextOf(c))); (out[out.length - 1] as PNode).attrs!.title = instr.trim(); }
        } else if (c.tag === "m:oMath" || c.tag === "m:oMathPara") out.push(island(slice(c), "equation", "Equation", all(c, "m:t").map(textOf).join("")));
        else if (c.tag === "w:sdt") out.push(island(slice(c), "control", "Content control", paraTextOf(kid(c, "w:sdtContent") ?? c)));
        else out.push(island(slice(c), "other", c.tag.replace(/^\w+:/, ""), paraTextOf(c)));
      }
    };
    walk(p, undefined, true);
    return out;
  };
  // a table of contents: shown as its entries (each heading's words and page number), kept as Word wrote it until it's
  // updated here; a title paragraph (Word's "TOC Heading") is its title
  const tocNode = (xmlText: string, paras: X[], instr: string): PNode => {
    const id = key();
    source.islands[id] = xmlText;
    // the styles its paragraphs use, by what they are (kept on the node: its entries are read again from its XML once
    // a change in it is decided, stories.ts)
    const levels: Record<string, number> = {}, titles: string[] = [];
    for (const p of paras) {
      const sid = kid(kid(p, "w:pPr"), "w:pStyle")?.attrs["w:val"] ?? "", st = styles.get(sid);
      const lv = /^toc\s*(\d)$/i.exec(st?.name ?? "")?.[1];
      if (lv) levels[sid] = Number(lv); else if (/toc heading|^title$/i.test(st?.name ?? "")) titles.push(sid);
    }
    const { entries, title } = tocEntriesOf(paras, levels, titles);
    return { type: "toc", attrs: def({ id, instr: instr || TOC_INSTR, entries, title: title || undefined, levels, titles: titles.length ? titles : undefined }) };
  };
  const paraTextOf = (x: X) => [...walkOrder(x)].filter((c) => c.tag === "w:t" || c.tag === "w:delText" || c.tag === "m:t").map(textOf).join("");

  // ── blocks ──
  // (`direct`: the paragraph's own pPr; a quote's left and first-line indents are that alone, Word's direct indent over
  // its Quote style's, none of its own when it has none, an explicit 0 kept, review round 23's last check and its check)
  const paraAttrs = (eff: PPr, pt: number, kind: "body" | "heading" | "quote" | "item" | "cell" | "code", direct?: PPr): ParaAttrs => {
    const a: ParaAttrs = {};
    const jc = eff.jc === "center" ? "center" : eff.jc === "right" || eff.jc === "end" ? "right" : eff.jc === "both" || eff.jc === "distribute" ? "justify" : null;
    if (jc) a.textAlign = jc;
    if (kind === "item" || kind === "cell") return a;
    const near = (x: number, y: number, tol = 0.26) => Math.abs(x - y) <= tol;
    const lh = Math.round(mult(eff, pt) * 100) / 100, before = (eff.before ?? 0) / 20, after = (eff.after ?? 0) / 20;
    const left = Math.max(0, ((kind === "quote" ? direct?.left : eff.left) ?? 0) / 20), first = ((kind === "quote" ? direct?.first : eff.first) ?? 0) / 20;
    // (a code-style paragraph's own: what differs from the code look, model.ts resolvePara)
    if (!near(lh, kind === "code" ? 1 : settings.lineHeight, 0.011)) a.lineHeight = lh;
    if (!near(before, kind === "heading" ? HEADING_SPACE.before : kind === "code" ? 0 : settings.spaceBefore)) a.spaceBefore = before;
    if (!near(after, kind === "heading" ? HEADING_SPACE.after : kind === "code" ? 0 : settings.spaceAfter)) a.spaceAfter = after;
    if (kind === "quote" ? direct?.left !== undefined : !near(left, 0)) a.indentLeft = left;
    if (kind === "quote" ? direct?.first !== undefined : !near(first, kind === "body" ? settings.indentFirst : 0)) a.indentFirst = first;
    return a;
  };
  const codeNames = (names: string[]) => names.some((n) => n === "code" || n === "html preformatted" || n === "plain text" || n === "source code");
  const headingLevel = (eff: PPr, st: Style | undefined) => {
    for (const s of chain(st?.id).reverse()) { const m = /^heading\s*([1-9])$/i.exec(s.name) ?? /^Heading([1-9])$/.exec(s.id); if (m) return Math.min(4, Number(m[1])); if (/^title$/i.test(s.name)) return 1; }
    return eff.outline !== undefined && eff.outline < 9 ? Math.min(4, eff.outline + 1) : 0;
  };
  function paragraph(p: XS, env: Env, cell: boolean): Item[] {
    const own = readPPr(kid(p, "w:pPr"));
    const st = own.style ? styles.get(own.style) : undefined;
    const eff = { ...pOf(own.style), ...own };
    const names = chain(st?.id).map((s) => s.name.toLowerCase());
    const quote = names.some((n) => n === "quote" || n === "intense quote" || n === "block text");
    // (a paragraph in a quote style is a quote, an outline level on it or its style notwithstanding: Word shows it in
    // the Quote style, and the editor never holds a heading in a quote, review round 20)
    const level = quote ? 0 : headingLevel(eff, st);
    // a paragraph in a code style (Code, Source Code, HTML Preformatted, Plain Text) is a paragraph like any other, in
    // the code style's look (`codeStyle`, drawn by the editor and the PDF from the style): Word has no code blocks,
    // only paragraphs with a style, so its pPr, its runs and its changes all stay as the file has them (review round 15)
    const codeStyled = codeNames(names);
    const isTitle = names.includes("title"), isNormal = !st || st.id === normal?.id;
    // a named style's own look (Subtitle's size, a custom style's colour) becomes direct formatting; headings and quotes have their own
    // (a code style's look is the code look, drawn from the paragraph's codeStyle: its words keep only their own)
    const styleR = level || quote || codeStyled || isNormal ? {} : chain(st?.id).filter((s) => s.id !== normal?.id).reduce<RPr>((a, s) => ({ ...a, ...s.r }), {});
    const inl = inlineOf(p, styleR, !!level, env);
    const li = eff.numId && eff.numId !== "0" && !level ? { level: Math.min(8, eff.ilvl ?? 0), ordered: ordered(eff.numId, eff.ilvl ?? 0), numId: eff.numId } : undefined;
    const pt = settings.size;
    const kind = level ? "heading" : cell ? "cell" : li ? "item" : quote ? "quote" : codeStyled ? "code" : "body";
    const attrs: Record<string, unknown> = paraAttrs(eff, pt, kind, own);
    if (isTitle && !attrs.textAlign && eff.jc === undefined) attrs.textAlign = "center";
    // tracked changes on the paragraph itself: its mark inserted / deleted, its properties changed (§17.13.5.16, .29)
    const ppr = kid(p, "w:pPr"), mark = kid(ppr, "w:rPr"), rev = (x: X | undefined) => (x ? { id: x.attrs["w:id"] ?? "", author: x.attrs["w:author"] ?? "", date: x.attrs["w:date"] ?? "" } : undefined);
    if (kid(mark, "w:ins")) attrs.pIns = rev(kid(mark, "w:ins"));
    if (kid(mark, "w:del")) attrs.pDel = rev(kid(mark, "w:del"));
    // a moved paragraph's mark (§17.13.5.22, .25): gone from here, or arrived here; decided as a deleted / inserted
    // mark is, and written back as a move while it stays one
    if (!attrs.pDel && kid(mark, "w:moveFrom")) attrs.pDel = { ...rev(kid(mark, "w:moveFrom"))!, move: env.move?.from ?? "move" };
    if (!attrs.pIns && kid(mark, "w:moveTo")) attrs.pIns = { ...rev(kid(mark, "w:moveTo"))!, move: env.move?.to ?? "move" };
    // the mark's own formatting changed (§17.13.5.30 in the mark's rPr): what it was, and what it is
    const markChg = kid(mark, "w:rPrChange") as XS | undefined;
    if (markChg) {
      const fmt = (x: X | undefined) => (x ? (x as XS).kids.filter((k) => typeof k !== "string" && !/^w:(ins|del|moveFrom|moveTo|rPrChange)$/.test(k.tag)).map((k) => slice(k as X)).join("") : "");
      attrs.pMark = { ...rev(markChg), was: fmt(kid(markChg, "w:rPr")), now: fmt(mark) };
    }
    // the section this paragraph ends changed its layout (§17.13.5.32 sectPrChange): what it was
    const sectChg = kid(kid(ppr, "w:sectPr"), "w:sectPrChange");
    // (Word's earlier sectPr kept whole: its page size, margins, everything, not just the layout the editor shows)
    if (sectChg) attrs.pSect = { ...rev(sectChg), was: readSect(kid(sectChg, "w:sectPr")), ...(kid(sectChg, "w:sectPr") ? { xml: slice(kid(sectChg, "w:sectPr")!) } : {}) };
    const chg = kid(ppr, "w:pPrChange") as XS | undefined;
    if (chg) {
      const oldP = kid(chg, "w:pPr") as XS | undefined, o = readPPr(oldP);
      // (its earlier style's heading level too, 0 for none, always: rejected in the editor, the paragraph is what that
      // pPr makes it, a heading or a paragraph, whatever it was made since)
      const was = { ...pOf(o.style ?? own.style), ...o }, level0 = headingLevel({ ...pOf(o.style), ...o }, o.style ? styles.get(o.style) : undefined);
      // where the earlier pPr puts the paragraph in the lists, as the editor holds a list (nest): numbered at its level,
      // under the number before it (lined up under a list's text, no number of its own), or out of every list
      // (under the number before: lined up under a level's text with no first-line indent or hanging of its own, as the
      // importer reads a continuation: nest)
      const wasLeft = (was.left ?? 0) / 20, under = li && !level0 && !was.first ? [...Array(li.level + 1).keys()].find((l) => Math.abs(wasLeft - LIST_INDENT * (l + 1)) < 0.5) : undefined;
      const spot = was.numId && was.numId !== "0" && !level0 ? { level: Math.min(8, was.ilvl ?? 0), ordered: ordered(was.numId, was.ilvl ?? 0), numId: was.numId, first: true }
        : li && under !== undefined ? { level: under, ordered: li.ordered, numId: li.numId, first: false } : null;
      // (only when its numbering changed: the same numbering, or the same indent under it, is no move in the lists)
      const moved = (was.numId ?? "0") !== (eff.numId ?? "0") || (was.ilvl ?? 0) !== (eff.ilvl ?? 0) || (!spot && !!li) || (!!spot && !spot.first && !!li);
      // (its earlier spacing read as what it was then: in the code look when its earlier style was a code style)
      const code0 = !level0 && codeNames(chain(o.style).map((x) => x.name.toLowerCase()));
      // (a heading then, its spacing a heading's: review round 20)
      // (and whether it was in a quote style then: Reject puts it back in a quote or takes it out, review round 21)
      const quote0 = !level0 && chain(o.style).some((x) => /^(quote|intense quote|block text)$/.test(x.name.toLowerCase()));
      const kind0 = level0 ? "heading" : spot ? "item" : quote0 ? "quote" : kind === "item" || kind === "quote" ? "body" : kind === "code" || kind === "body" || kind === "heading" ? (code0 ? "code" : "body") : kind;
      attrs.pChange = { ...rev(chg), xml: oldP ? slice(oldP) : "<w:pPr/>", before: { ...paraAttrs(was, pt, kind0, o), level0, code0, quote0, ...(moved ? { list: spot } : {}) } };
    }
    if (attrs.pIns || attrs.pDel || attrs.pChange || attrs.pMark || attrs.pSect) note("tracked");
    const wid = key();
    source.blocks[wid] = { xml: slice(p), tpl: p };
    // a page break is a piece of its paragraph, where Word has it (an inline break the editor draws across the column):
    // the paragraph stays one paragraph, its mark, properties and changes in one place, one that's nothing but its page
    // break too
    const shown = inl.filter((n) => n.type !== "__page" && n.type !== "__tab");
    const groups: PNode[][] = [shown.map((n) => (n.type === "__break" ? island((n as { xml: string }).xml, "break", "Page break") : (n as PNode)))];
    const id = () => wid;
    const make = (content: PNode[], extra: Record<string, unknown>): PNode => {
      // a rule only when it carries nothing a rule can't: no section break, page break before or change of its own
      if (!content.length && !level && eff.border && !li && !Object.keys(extra).length && !attrs.pIns && !attrs.pDel && !attrs.pChange && !attrs.pMark) return { type: "horizontalRule", attrs: { wid: id() } };
      const node: PNode = def({ type: level ? "heading" : "paragraph", attrs: { ...(level ? { level } : {}), ...attrs, ...extra, wid: id(), ...(codeStyled && !level ? { codeStyle: true } : {}) }, content: content.length ? content : undefined });
      return quote ? { type: "blockquote", content: [node] } : node;
    };
    const out: Item[] = [];
    out.push({ li, node: make(groups[0], def({ breakBefore: own.breakBefore ? true : undefined, sect: own.sect })), ind: { left: (eff.left ?? 0) / 20, first: (eff.first ?? 0) / 20 }, ...(cell ? { cell } : {}) });
    const first = out.find((o) => o.node.attrs?.wid === wid)?.node;
    const host = first?.type === "blockquote" ? first.content![0] : first;
    source.blocks[wid].attrs0 = { ...(host?.attrs ?? {}), type0: host?.type, quote0: quote, list0: !!li };
    if (own.sect) note("sectbreak");
    if (own.breakBefore) note("pbb");
    return out;
  }
  function table(t: XS, env: Env): PNode {
    const grid = kids(kid(t, "w:tblGrid"), "w:gridCol").map((g) => Math.max(25, Math.round((num(g.attrs["w:w"]) ?? 0) / 15)));
    const open = new Map<number, PNode>();
    const rows: PNode[] = [], ends: number[] = [], reach: number[] = [];
    // the grid columns a row leaves out (its gridBefore, its gridAfter, a short row's missing end): a cell of their width
    // that's never typed in or written as a cell (docx-write.ts), so the editor's table has Word's grid
    const gapCell = (from: number, n: number): PNode => ({ type: "tableCell", attrs: def({ gap: true, colspan: n, rowspan: 1, colwidth: grid.length >= from + n ? grid.slice(from, from + n) : undefined }), content: [{ type: "paragraph" }] });
    const trs = (x: X): X[] => els(x).flatMap((c) => (c.tag === "w:tr" ? [c] : c.tag === "w:sdt" ? trs(kid(c, "w:sdtContent") ?? c) : c.tag === "w:ins" ? trs(c) : []));
    for (const tr of trs(t) as XS[]) {
      const head = !!on(kid(kid(tr, "w:trPr"), "w:tblHeader"));
      const cells: PNode[] = [];
      let merged = false; // a cell here continues one from above (vMerge): the row is there even with no cell of its own
      // grid columns, counted from the row's gridBefore (§17.4.14): the cells skipped there aren't the row's, and no
      // vertical merge runs through them (nor past the row's last cell)
      let col = Math.max(0, num(kid(kid(tr, "w:trPr"), "w:gridBefore")?.attrs["w:val"]) ?? 0);
      for (const k of [...open.keys()]) if (k < col) open.delete(k);
      if (col) cells.push(gapCell(0, col));
      let real = 0;
      const tcs = (x: X): X[] => els(x).flatMap((c) => (c.tag === "w:tc" ? [c] : c.tag === "w:sdt" ? tcs(kid(c, "w:sdtContent") ?? c) : []));
      for (const tc of tcs(tr) as XS[]) {
        const pr = kid(tc, "w:tcPr");
        const span = Math.max(1, num(kid(pr, "w:gridSpan")?.attrs["w:val"]) ?? 1);
        const vm = kid(pr, "w:vMerge");
        if (vm && vm.attrs["w:val"] !== "restart") { const above = open.get(col); if (above) { above.attrs!.rowspan = (above.attrs!.rowspan ?? 1) + 1; merged = true; col += span; continue; } }
        for (let k = col; k < col + span; k++) open.delete(k);
        const content = blocksOf(tc, env, true);
        const w = grid.length >= col + span ? grid.slice(col, col + span) : undefined;
        const ck = key();
        source.blocks[ck] = { xml: slice(tc), tpl: tc };
        const cellNode: PNode = { type: head ? "tableHeader" : "tableCell", attrs: def({ colspan: span, rowspan: 1, colwidth: w, wid: ck }), content: content.length ? content : [{ type: "paragraph" }] };
        if (vm) open.set(col, cellNode);
        cells.push(cellNode);
        real++;
        col += span;
      }
      for (const k of [...open.keys()]) if (k >= col) open.delete(k);
      const after = Math.max(0, num(kid(kid(tr, "w:trPr"), "w:gridAfter")?.attrs["w:val"]) ?? 0);
      const rk = key();
      source.blocks[rk] = { xml: slice(tr), tpl: tr };
      // a row inserted or deleted (its trPr's w:ins / w:del, §17.13.5.17, .14): decided as a whole
      const rmark = kids(kid(tr, "w:trPr"), "w:ins")[0] ?? kids(kid(tr, "w:trPr"), "w:del")[0];
      const rRev = rmark ? { kind: rmark.tag === "w:ins" ? "ins" : "del", id: rmark.attrs["w:id"] ?? "", author: rmark.attrs["w:author"] ?? "", date: rmark.attrs["w:date"] ?? "" } : undefined;
      if (rRev) note("tracked");
      // (a row made only of cells continuing those above is kept: dropping it would leave their row spans counting it)
      if (real || merged) { rows.push({ type: "tableRow", attrs: def({ wid: rk, rRev }), content: cells }); ends.push(col); reach.push(col + after); }
    }
    // every row reaches the grid's far side: its gridAfter, or a short row's missing end, is a gap there
    const width = Math.max(grid.length, ...reach);
    rows.forEach((r, i) => { if (width > ends[i]) r.content!.push(gapCell(ends[i], width - ends[i])); });
    const tk = key();
    source.blocks[tk] = { xml: slice(t), tpl: t };
    return { type: "table", attrs: { wid: tk }, content: rows };
  }
  // a table kept whole for its cell changes (below), and where a run of paragraphs whose marks are tracked changes
  // (with only range markup between) reaches one: its index after cs[i], or -1
  // (a cell changed anywhere in it, a table in a cell too; never one inside a text box it holds, which is the box's)
  const cellChanged = (x: X): boolean => els(x).some((c) => /^w:cell(Ins|Del|Merge)$/.test(c.tag) || (c.tag !== "w:txbxContent" && cellChanged(c)));
  const keptTable = (x: XS) => x.tag === "w:tbl" && cellChanged(x);
  const markChanged = (p: XS) => els(kid(kid(p, "w:pPr"), "w:rPr")).some((k) => /^w:(ins|del|moveFrom|moveTo)$/.test(k.tag));
  const keptTableAfter = (cs: XS[], i: number): number => {
    for (let j = i; j < cs.length && cs[j].tag === "w:p" && markChanged(cs[j]) && fieldDepth(cs[j]) === 0;) {
      let k = j + 1;
      while (k < cs.length && MARKERS.has(cs[k].tag)) k++;
      if (k < cs.length && keptTable(cs[k])) return k;
      j = k;
    }
    return -1;
  };
  function itemsOf(x: X, env: Env, cell = false): Item[] {
    const out: Item[] = [];
    let pre = "";  // loose markup (a bookmark spanning paragraphs) waits for the block after it
    const cs = els(x) as XS[];
    for (let i = 0; i < cs.length; i++) {
      const c = cs[i];
      const start = out.length;
      const upto = c.tag === "w:p" ? keptTableAfter(cs, i) : -1;
      // paragraphs whose marks are tracked changes, right before a table kept whole: kept with it, since a mark that
      // goes takes its paragraph's words into the table's first cell (Word does it; stories.ts decideXml, in the XML)
      if (upto > i) {
        note("tracked");
        const mv = (env.move ??= {});
        for (const m of cs.slice(i, upto)) if (MARKERS.has(m.tag)) { if (m.tag === "w:moveFromRangeStart") mv.from = m.attrs["w:name"]; else if (m.tag === "w:moveFromRangeEnd") mv.from = undefined; if (m.tag === "w:moveToRangeStart") mv.to = m.attrs["w:name"]; else if (m.tag === "w:moveToRangeEnd") mv.to = undefined; }
        const words = cs.slice(i, upto + 1).flatMap((x) => (x.tag === "w:p" ? [paraText(x)] : x.tag === "w:tbl" ? all(x, "w:p").map(paraText) : []));
        out.push({ node: blockIsland(partText.slice(c.s, cs[upto].e), "table", "Table with tracked cell changes, and the paragraph before it", words.filter(Boolean).join("\n")) });
        i = upto;
      }
      // a field that runs over several paragraphs (an old-style table of contents, an index): one island, kept whole
      else if (c.tag === "w:p" && fieldDepth(c) > 0) {
        let d = 0, j = i;
        for (; j < cs.length; j++) { d += fieldDepth(cs[j]); if (d <= 0) break; }
        if (j < cs.length && j > i) {
          const open = cs.slice(i, j + 1);
          const f = fieldResult(open);
          const name = /^\s*([A-Z]+)/i.exec(f.instr)?.[1]?.toUpperCase() ?? "FIELD";
          const label = name === "TOC" ? "Table of contents" : name === "INDEX" ? "Index" : name === "BIBLIOGRAPHY" ? "Bibliography" : `${name} field`;
          // the field may end at the start of a real paragraph (a heading right after the contents): that paragraph is
          // the document's own, read as usual, and the field's end in it is remembered so an updated table drops it
          // (the end that closes this field: a field put in after it in the same paragraph, a cross-reference, ends later)
          const order = [...walkOrder(cs[j])];
          let depth = cs.slice(i, j).reduce((n, x) => n + fieldDepth(x), 0), endAt = -1;
          order.forEach((x, k) => { if (endAt >= 0 || x.tag !== "w:fldChar") return; const t = x.attrs["w:fldCharType"]; if (t === "begin") depth++; else if (t === "end" && --depth === 0) endAt = k; });
          // (words after the end, deleted ones too: a tracked deletion of the heading's words is still its words)
          const tail = name === "TOC" && j > i && order.slice(endAt + 1).some((x) => (x.tag === "w:t" || x.tag === "w:delText") && textOf(x).trim());
          const last = tail ? j - 1 : j;
          if (name === "TOC") {
            const toc = tocNode(partText.slice(cs[i].s, cs[last].e), cs.slice(i, last + 1), f.instr);
            out.push({ node: toc });
            if (tail) {
              const items = paragraph(cs[j], env, cell);
              const host = items.map((it) => (it.node.type === "blockquote" ? it.node.content![0] : it.node)).find((x) => x.content?.length);
              const endMark = host?.content?.find((x) => x.type === "islandMark" && /w:fldCharType="end"/.test(source.islands[x.attrs?.id] ?? ""));
              if (endMark) toc.attrs!.tail = endMark.attrs!.id;
              out.push(...items);
            }
          } else out.push({ node: blockIsland(partText.slice(cs[i].s, cs[j].e), "field", label, open.map(paraText).join("\n")) });
          i = j;
        } else out.push(...paragraph(c, env, cell));
      } else if (c.tag === "w:p") out.push(...paragraph(c, env, cell));
      // a table with a cell inserted, deleted or merged as a tracked change (§17.13.5.3–.5): kept whole, its changes
      // decided in its XML (stories.ts decideXml), since a cell the editor's table can't mark as one
      else if (keptTable(c)) { note("tracked"); out.push({ node: blockIsland(slice(c), "table", "Table with tracked cell changes", all(c, "w:p").map(paraText).filter(Boolean).join("\n")) }); }
      else if (c.tag === "w:tbl") { const t = table(c, env); if (t.content?.length) out.push({ node: t }); else out.push({ node: blockIsland(slice(c), "table", "Table", "") }); }
      else if (c.tag === "w:sdt") {
        const gallery = all(kid(c, "w:sdtPr"), "w:docPartGallery")[0]?.attrs["w:val"] ?? "";
        const label = /table of contents/i.test(gallery) ? "Table of contents" : /cover/i.test(gallery) ? "Cover page" : gallery || "Content control";
        out.push({ node: /table of contents/i.test(gallery) ? tocNode(slice(c), all(kid(c, "w:sdtContent") ?? c, "w:p"), fieldResult(all(c, "w:p")).instr) : blockIsland(slice(c), "control", label, paraText(kid(c, "w:sdtContent") ?? c)) });
      } else if (c.tag === "w:sectPr" || c.tag === "w:proofErr" || c.tag === "w:tcPr") continue;
      else if (MARKERS.has(c.tag)) {
        // a move's range between paragraphs names the move its paragraphs' marks belong to
        const mv = (env.move ??= {});
        if (c.tag === "w:moveFromRangeStart") mv.from = c.attrs["w:name"]; else if (c.tag === "w:moveFromRangeEnd") mv.from = undefined;
        if (c.tag === "w:moveToRangeStart") mv.to = c.attrs["w:name"]; else if (c.tag === "w:moveToRangeEnd") mv.to = undefined;
        pre += slice(c); continue;
      }
      else out.push({ node: blockIsland(slice(c), "other", c.tag === "w:customXml" ? "Custom XML" : c.tag === "w:altChunk" ? "Imported content" : c.tag.replace(/^\w+:/, ""), paraText(c)) });
      if (pre && out.length > start) {
        const w = out[start].node.attrs?.wid ?? out[start].node.content?.[0]?.attrs?.wid;
        if (w && source.blocks[baseOf(w)]) source.blocks[baseOf(w)].pre = pre;
        else source.islands[out[start].node.attrs?.id] = pre + (source.islands[out[start].node.attrs?.id] ?? "");
        pre = "";
      }
    }
    if (pre) out.push({ node: { type: "__tail", attrs: { xml: pre } } });
    return out;
  }
  // consecutive list paragraphs → nested lists; consecutive quotes and code lines → one block each
  function nest(items: Item[]): PNode[] {
    const out: PNode[] = [];
    let stack: { list: PNode; level: number; ordered: boolean; numId: string }[] = [];
    for (const it of items) {
      // a paragraph after a list item lined up under its text, with no number of its own: that item's next paragraph
      // (the writer writes a list item's later paragraphs so; Word's own "continue the item" is the same), not the end
      // of the list
      const a = it.node.attrs ?? {}, ind = it.ind ?? { left: Number(a.indentLeft) || 0, first: Number(a.indentFirst) || 0 };
      const at = !it.li && it.node.type === "paragraph" && !ind.first ? stack.findLastIndex((s) => Math.abs(ind.left - LIST_INDENT * (s.level + 1)) < 0.5) : -1;
      if (at >= 0) {
        stack = stack.slice(0, at + 1);
        const items = stack[at].list.content!, item = items[items.length - 1];
        const { lineHeight: _l, spaceBefore: _b, spaceAfter: _a, indentLeft: _i, indentFirst: _f, ...rest } = a as Record<string, unknown>; // (an item's own paragraph keeps only its alignment: paraAttrs)
        item.content!.push({ ...it.node, attrs: rest });
        continue;
      }
      if (!it.li) {
        stack = [];
        // (a table cell's paragraph keeps no indent of its own, but one lined up under a list's level with none before it
        // keeps that: a list put back before it makes it that list's next paragraph, as the file reads it then)
        if (it.cell && it.node.type === "paragraph" && !ind.first && linedLevel(ind.left) !== undefined) it.node.attrs = { ...it.node.attrs, indentLeft: LIST_INDENT * (linedLevel(ind.left)! + 1) };
        const last = out[out.length - 1];
        if (it.node.type === "blockquote" && last?.type === "blockquote") last.content!.push(...it.node.content!);
        else out.push(it.node);
        continue;
      }
      while (stack.length && stack[stack.length - 1].level > it.li.level) stack.pop();
      let top = stack[stack.length - 1];
      // (another numbering at the same level, at any level and of either kind, is another list: Word numbers each on
      // its own, so the editor holds them apart and writes each with its own)
      if (top && top.level === it.li.level && (top.ordered !== it.li.ordered || top.numId !== it.li.numId)) { stack.pop(); top = stack[stack.length - 1]; }
      // a level with none above it (Word lets a list start at level 2, or go two levels in at once): an item that holds
      // only the list inside it stands for each level it skips
      while (!top || top.level < it.li.level) {
        const level = top ? top.level + 1 : 0, here = level === it.li.level;
        const list: PNode = { type: here || !top ? (it.li.ordered ? "orderedList" : "bulletList") : top.list.type, attrs: { numId: it.li.numId }, content: [] };
        let parent = top?.list.content![top.list.content!.length - 1];
        if (top && !parent) { parent = { type: "listItem", content: [] }; top.list.content!.push(parent); }
        if (parent) parent.content!.push(list); else out.push(list);
        top = { list, level, ordered: it.li.ordered, numId: it.li.numId };
        stack.push(top);
        if (!here) top.list.content!.push({ type: "listItem", content: [] });
      }
      top.list.content!.push({ type: "listItem", content: [it.node] });
    }
    return out;
  }
  function blocksOf(x: X, env: Env, cell = false): PNode[] {
    const items = itemsOf(x, env, cell);
    const tail = items.find((i) => i.node.type === "__tail");
    const out = nest(items.filter((i) => i.node.type !== "__tail"));
    if (tail && !cell) source.tail = String(tail.node.attrs!.xml);
    else if (tail) { const last = out[out.length - 1]; const w = last?.attrs?.wid; if (w && source.blocks[baseOf(w)]) source.blocks[baseOf(w)].xml += String(tail.node.attrs!.xml); }
    return out;
  }

  const env: Env = { part: main, rels: relsOf(main), fields: [] };
  const content = blocksOf(body, env);
  // the body's own sectPr and what sits around the body's content: written back around whatever the editor holds
  const bodySect = kid(body, "w:sectPr") as XS | undefined;
  const closeAt = src.lastIndexOf("</w:body>");
  source.head = src.slice(0, src.indexOf(">", body.s) + 1);
  source.sect = bodySect ? slice(bodySect) : "";
  source.end = src.slice(closeAt);

  // ── the notes' words: each note the text refers to, read like the body (its paragraphs keep their source too) ──
  const notes: Record<string, DocNote> = {};
  source.notes = {};
  for (const kind of ["footnote", "endnote"] as const) {
    const part = `${base}${kind}s.xml`, text = zip[part] ? readXml(zip[part]) : "";
    if (!text) continue;
    const root = parseAt(text);
    const every = kids(root, `w:${kind}`) as XS[];
    const byId = new Map(every.filter((n) => !n.attrs["w:type"] || n.attrs["w:type"] === "normal").map((n) => [n.attrs["w:id"], n]));
    const used = new Set<string>();
    partText = text;
    const nenv: Env = { part, rels: relsOf(part), fields: [] };
    for (const r of refs.filter((x) => x.kind === kind)) {
      const el = byId.get(r.id);
      if (!el || used.has(r.id)) { notes[r.nid] = { nid: r.nid, kind, content: [{ type: "paragraph" }] }; continue; }
      used.add(r.id);
      const content = blocksOf(el, nenv);
      notes[r.nid] = { nid: r.nid, kind, id: r.id, content: content.length ? content : [{ type: "paragraph" }] };
    }
    partText = src;
    const first = every[0], last = every[every.length - 1];
    // a part with no notes in it may close its root on itself (<w:footnotes …/>): opened, so notes can go inside
    const open = openRoot(text), r = rootOf(open);
    source.notes[kind] = {
      part, head: first ? text.slice(0, first.s) : open.slice(0, r ? r.tagEnd + 1 : open.length), tail: last ? text.slice(last.e) : r && r.close >= 0 ? open.slice(r.close) : `</w:${kind}s>`,
      // separators, continuation notices and notes the text doesn't refer to here (from a text box, a header) stay as they are
      keep: every.filter((n) => (n.attrs["w:type"] && n.attrs["w:type"] !== "normal") || !used.has(n.attrs["w:id"])).map((n) => text.slice(n.s, n.e)).join(""),
      ids: every.map((n) => Number(n.attrs["w:id"])).filter((v) => isFinite(v)),
    };
    if (used.size) note(`${kind}s`, used.size);
  }
  const notePr = readNotePr(settingsText ? parseXml(settingsText) : undefined, sect);

  // ── header / footer: text in three slots (left, centre, right) and where the page number sits ──
  const band = (where: "header" | "footer", kind: "default" | "even" = "default") => {
    const ref = kids(sect, `w:${where}Reference`);
    const rid = (ref.find((r) => r.attrs["w:type"] === kind) ?? (kind === "default" ? ref[0] : undefined))?.attrs["r:id"];
    const into = kind === "even" ? (`${where}Even` as const) : where;
    const rel = rid ? env.rels[rid] : undefined;
    const part = rel ? resolveTarget(main, rel.target) : "";
    // the words the band shows are its story's accepted text (stories.ts decideXml): a deleted word, or a deleted row
    // of a table in it, is never in the page setup's line, the PDF or anything made from it
    const x = part && zip[part] ? parseXml(decideXml(readXml(zip[part]), true)) : undefined;
    if (!x) return;
    const e: Env = { part, rels: relsOf(part), fields: [], band: true };
    let used = 0, simplified = has(x, "w:tbl") || has(x, "w:drawing") || has(x, "w:pict");
    for (const p of all(x, "w:p")) {
      const own = readPPr(kid(p, "w:pPr")), eff = { ...pOf(own.style), ...own };
      const inl = inlineOf(p, {}, false, e);
      if (!inl.some((n) => n.type === "__page" || (n.type === "text" && (n as PNode).text?.trim()))) continue;
      if (used++) { simplified = true; continue; }
      const stops = kids(kid(kid(p, "w:pPr"), "w:tabs"), "w:tab").filter((t) => t.attrs["w:val"] !== "clear").sort((a, b) => Number(a.attrs["w:pos"]) - Number(b.attrs["w:pos"])).map((t) => t.attrs["w:val"]);
      const slotOf = (tabs: number): "left" | "center" | "right" => {
        if (!tabs) return eff.jc === "center" ? "center" : eff.jc === "right" || eff.jc === "end" ? "right" : "left";
        const stop = stops.length ? stops[Math.min(tabs, stops.length) - 1] : tabs === 1 ? "center" : "right";
        return stop === "center" ? "center" : stop === "right" || stop === "end" ? "right" : tabs >= 2 ? "right" : "center";
      };
      const slots: Record<string, { text: string; page: boolean; before: string }> = {};
      let tabs = 0;
      for (const n of inl) {
        if (n.type === "__tab") { tabs++; continue; }
        const s = (slots[slotOf(tabs)] ??= { text: "", page: false, before: "" });
        if (n.type === "__page") { if (!s.page) { s.page = true; s.before = s.text; s.text = ""; } }
        else if (n.type === "text") s.text += (n as PNode).text ?? "";
      }
      const texts: string[] = [];
      for (const [spot, s] of Object.entries(slots)) {
        if (s.page && kind === "even") { if ((s.before + s.text).trim()) texts.push((s.before + s.text).trim()); }
        else if (s.page && settings.pageNumber === "none") { settings.pageNumber = `${where}-${spot}` as NumberSpot; settings.pageNumberPrefix = clip(s.before, 60); if (s.text.trim()) simplified = true; }
        else if ((s.before + s.text).trim()) texts.push((s.before + s.text).trim());
      }
      if (texts.length > 1) simplified = true;
      settings[into] = clip(texts.join("  "), 200);
    }
    if (simplified) note("band");
  };
  band("header");
  band("footer");
  band("header", "even");
  band("footer", "even");
  source.settings = { ...settings, margins: { ...settings.margins } };

  // ── what isn't editable here, in plain words: nothing is lost, but the screen shows some of it simplified ──
  const n = (k: string) => count[k] ?? 0;
  const warnings: string[] = [];
  const kept: string[] = [];
  const islandsBy = Object.entries(count).filter(([k]) => k.startsWith("island:")).map(([k, v]) => [k.slice(7), v] as const);
  const named = (label: string, k: number) => {
    const l = /^[A-Z]{2,}|[a-z][A-Z]/.test(label) ? label : label.toLowerCase(); // PAGEREF, SmartArt keep their capitals
    return k === 1 ? `${/^[aeiouAEIOU]/.test(l) ? "an" : "a"} ${l}` : `${k} ${/box$/.test(l) ? `${l}es` : /s$/.test(l) ? l : `${l}s`}`;
  };
  // (a page break is the editor's own: put in, deleted and decided like words)
  const shown = islandsBy.filter(([l]) => !/^(Inserted|Deleted|Moved here|Moved away|Footnote|Endnote|Comment|Page break)$/.test(l));
  if (shown.length) kept.push(`Shown here but not edited: ${shown.map(([l, k]) => named(l, k)).join(", ")}.${shown.some(([l]) => l === "Text box") ? " Double-click a text box to change its words." : ""}`);
  if (n("floating")) kept.push("Pictures that float beside the text show in line here; the file keeps them where they were.");
  if (n("band")) kept.push("The header and footer show here as a line of text and the page number. They stay as they are unless you change them in Page setup.");

  const core = zip["docProps/core.xml"] ? readXml(zip["docProps/core.xml"]) : "";
  const model: DocModel = { settings, doc: { type: "doc", content: content.length ? content : [{ type: "paragraph" }] }, source };
  // comments: the threads from comments.xml; each range the editor can hold becomes a mark on its text
  const threads = readComments((name) => (zip[name] ? readXml(zip[name]) : undefined), base);
  source.comments = threads.src;
  source.placed = placeComments(model.doc, source, threads.list);
  model.comments = threads.list;
  model.notes = notes;
  model.notePr = notePr;
  const unplaced = threads.list.filter((c) => !source.placed!.includes(c.id)).length;
  if (unplaced) kept.push(`${plural(unplaced, "A comment sits", "# comments sit")} on something the editor keeps as it is; ${unplaced === 1 ? "it's" : "they're"} listed with the others and saved.`);
  baseline(source, model.doc, threads.list, notes);
  model.track = settingOn(settingsText, "trackRevisions");
  return { model, warnings, kept, ours: isOsAuthor(core ? textOf(kid(parseXml(core), "cp:lastModifiedBy")) : "") };
}

/**
 * Comment ranges → the `comment` mark. In document.xml a range is a start marker, an end marker and a reference run
 * (§17.13.4.3–5); the importer made each an invisible island. A comment whose markers all sit directly in the text
 * (not inside a text box, a tracked change, a field…) gets its text marked and its markers dropped: the writer puts
 * them back around whatever the mark covers then, its replies' beside them. A range with no text (a point) marks the
 * character before it. Anything else keeps its markers as islands, untouched. Returns the comments placed.
 */
function placeComments(doc: PNode, source: DocxSource, list: DocComment[]): string[] {
  const marker = (n: PNode): ["s" | "e" | "r", string] | null => {
    if (n.type !== "islandMark") return null;
    const x = source.islands[n.attrs?.id] ?? "";
    const m = /^<w:comment(RangeStart|RangeEnd) w:id="([^"]+)"\/>$/.exec(x) ?? /^<w:r>(?:<w:rPr>(?:(?!<\/w:rPr>).)*<\/w:rPr>|<w:rPr\/>)?<w:comment(Reference) w:id="([^"]+)"\/><\/w:r>$/s.exec(x);
    return m ? [m[1] === "RangeStart" ? "s" : m[1] === "RangeEnd" ? "e" : "r", m[2]] : null;
  };
  const all: PNode[] = [];
  const walk = (n: PNode) => { all.push(n); n.content?.forEach(walk); };
  walk(doc);
  // which comments can be placed: every marker of theirs is a plain island in the text, once each
  const stuck = new Set<string>(), seen = new Map<string, string>();
  for (const n of all) {
    const m = marker(n);
    if (m) seen.set(m[1], (seen.get(m[1]) ?? "") + m[0]);
    else if ((n.type === "island" || n.type === "islandBlock" || n.type === "islandMark") && n.attrs?.id) for (const id of commentIdsIn(source.islands[n.attrs.id] ?? "")) stuck.add(id);
  }
  const byId = new Map(list.map((c) => [c.id, c]));
  const ok = new Set<string>();
  const fine = (id: string) => { const k = [...(seen.get(id) ?? "")].sort().join(""); return !stuck.has(id) && (k === "ers" || k === "r"); };
  for (const c of list) if (!c.parent && fine(c.id)) ok.add(c.id);
  for (const c of list) if (c.parent && ok.has(c.parent) && fine(c.id)) ok.add(c.id);
  for (let round = 0; round < 3; round++) {
    const failed = mark(structuredClone(doc), ok, marker, byId, false);
    if (!failed.length) { mark(doc, ok, marker, byId, true); break; }
    for (const id of failed) { ok.delete(id); for (const c of list) if (c.parent === id) ok.delete(c.id); }
    if (round === 2) ok.clear();
  }
  return [...ok];
}
// Walk the paragraphs in order, dropping placed markers and marking what lies between. `apply` false: a dry run that
// only says which comments couldn't be anchored.
function mark(doc: PNode, ok: Set<string>, marker: (n: PNode) => ["s" | "e" | "r", string] | null, byId: Map<string, DocComment>, apply: boolean): string[] {
  const open = new Set<string>(), covered = new Set<string>(), failed: string[] = [];
  const add = (n: PNode, id: string) => ({ ...n, marks: [...(n.marks ?? []), { type: "comment", attrs: { id } } as unknown as Mark] });
  const visit = (n: PNode) => {
    if (n.type === "paragraph" || n.type === "heading" || n.type === "codeBlock") {
      const out: PNode[] = [], pending: string[] = [];
      const point = (id: string) => {
        // a range with no text: the character before it carries the comment
        for (let i = out.length - 1; i >= 0; i--) {
          const t = out[i];
          if (t.type !== "text" || !t.text) continue;
          const cs = chars(t.text), head = cs.slice(0, -1).join(""), tail = cs[cs.length - 1];
          out.splice(i, 1, ...(head ? [{ ...t, text: head }] : []), add({ ...t, text: tail }, id));
          covered.add(id);
          return;
        }
        pending.push(id);
      };
      for (const c of n.content ?? []) {
        const m = marker(c);
        if (m && ok.has(m[1])) {
          const top = !byId.get(m[1])?.parent;
          if (m[0] === "s" && top) open.add(m[1]);
          if (m[0] === "e" && top) { open.delete(m[1]); if (!covered.has(m[1])) point(m[1]); }
          if (m[0] === "r" && top && !covered.has(m[1])) point(m[1]);
          continue;
        }
        let x = c;
        if (pending.length && c.type === "text" && c.text) {
          const cs = chars(c.text), head = cs[0], rest = cs.slice(1).join("");
          let first: PNode = { ...c, text: head };
          for (const id of pending.splice(0)) { first = add(first, id); covered.add(id); }
          out.push(first);
          if (!rest) continue;
          x = { ...c, text: rest };
        }
        // (a zero-width marker, a bookmark's end, never holds a comment: the words do; nor does code, which holds no
        // marks: the comment runs on past it)
        if (x.type !== "islandMark" && n.type !== "codeBlock") for (const id of open) { x = add(x, id); covered.add(id); }
        out.push(x);
      }
      failed.push(...pending);
      if (apply) n.content = out.length ? out : undefined;
      return;
    }
    n.content?.forEach(visit);
  };
  visit(doc);
  for (const id of ok) if (!byId.get(id)?.parent && !covered.has(id)) failed.push(id);
  return [...new Set(failed)];
}

/** A section's own layout from its sectPr (§17.6.17): how it starts, its orientation, columns and first page. */
export function readSect(x: X | undefined): SectProps {
  const sz = kid(x, "w:pgSz"), cols = kid(x, "w:cols");
  const w = Number(sz?.attrs["w:w"]) || 12240, h = Number(sz?.attrs["w:h"]) || 15840;
  const type = kid(x, "w:type")?.attrs["w:val"] as SectType | undefined;
  return {
    type: type && SECT_TYPES.includes(type) ? type : "nextPage",
    landscape: sz?.attrs["w:orient"] === "landscape" || w > h,
    cols: Math.max(1, Math.min(10, Number(cols?.attrs["w:num"]) || 1)),
    colSpace: cols?.attrs["w:space"] !== undefined ? Math.round(Number(cols.attrs["w:space"]) / 20) : 36,
    titlePage: !!kid(x, "w:titlePg") && !/^(0|false|off)$/.test(kid(x, "w:titlePg")!.attrs["w:val"] ?? "1"),
  };
}

/** How notes are numbered: settings' footnotePr / endnotePr, the section's own over them (§17.11.11, §17.11.4). */
function readNotePr(settings: X | undefined, sect: X | undefined): NotePr {
  const pr: NotePr = { footnote: { ...NOTE_DEFAULTS.footnote }, endnote: { ...NOTE_DEFAULTS.endnote } };
  for (const kind of ["footnote", "endnote"] as const) for (const from of [kid(settings, `w:${kind}Pr`), kid(sect, `w:${kind}Pr`)]) {
    const fmt = kid(from, "w:numFmt")?.attrs["w:val"], start = Number(kid(from, "w:numStart")?.attrs["w:val"]);
    if (fmt) pr[kind].fmt = fmt;
    if (start > 0) pr[kind].start = start;
  }
  return pr;
}

/** Every element under x in document order (x itself first). */
function* walkOrder(x: X): Generator<X> {
  yield x;
  for (const k of x.kids) if (typeof k !== "string") yield* walkOrder(k);
}
