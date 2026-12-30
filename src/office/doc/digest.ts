// A Word file's content, story by story, for comparing two copies of it: each paragraph's words, the bold / italic /
// underline / hidden runs in it, its numbering, its alignment, its mark's formatting, a cell that continues the merge
// above, each table's shape, and how many revision elements are left. The Word oracle compares the OS's copy with Word's
// by it (test/office-doc-oracle.test.ts), and every Accept / Reject all is cross-checked by it against the same changes
// decided in the file's XML (crosscheck.ts). No DOM.
import { unzipSync } from "fflate";
import { parseAt, readXml, type XS } from "./ooxml.ts";

export type Para = { t: string; f?: string; m?: string; n?: string; jc?: string; vm?: string };
export type StoryDigest = { p: Para[]; left: number; tb?: string[] };
export type Digest = Record<string, StoryDigest>;
const REV = /^w:(ins|del|moveFrom|moveTo|(moveFrom|moveTo|customXmlIns|customXmlDel|customXmlMoveFrom|customXmlMoveTo)Range(Start|End)|rPrChange|pPrChange|tblPrChange|trPrChange|tcPrChange|sectPrChange|tblGridChange|tblPrExChange|numberingChange|cellIns|cellDel|cellMerge|delText|delInstrText)$/;
const kids = (x: XS | undefined, tag?: string) => (x ? (x.kids.filter((k) => typeof k !== "string" && (!tag || k.tag === tag)) as XS[]) : []);
const kid = (x: XS | undefined, tag: string) => kids(x, tag)[0];
const off = (x: XS | undefined) => !x || /^(0|false|off)$/.test(x.attrs["w:val"] ?? "");
const flags = (rPr: XS | undefined) => (!off(kid(rPr, "w:b")) ? "b" : "") + (!off(kid(rPr, "w:i")) ? "i" : "") + (kid(rPr, "w:u") && kid(rPr, "w:u")!.attrs["w:val"] !== "none" ? "u" : "") + (!off(kid(rPr, "w:vanish")) ? "v" : "");
const textOf = (x: XS) => x.kids.map((k) => (typeof k === "string" ? k : "")).join("");
/** Revision elements under x, not counting a text box inside (its own story) or Word's VML copy of a drawing. */
const countRevs = (x: XS): number => kids(x).reduce((n, c) => n + (REV.test(c.tag) ? 1 : 0) + (c.tag === "w:txbxContent" || c.tag === "mc:Fallback" ? 0 : countRevs(c)), 0);

/** Each table in a story (a text box's aside), as its shape: per row, each cell's grid column, span and whether it
 *  starts or continues a vertical merge (a start with nothing continuing it is no merge: Word drops those). */
function tables(x: XS): string[] {
  const out: string[] = [];
  const walk = (y: XS) => {
    for (const c of kids(y)) {
      if (c.tag === "w:txbxContent" || c.tag === "mc:Fallback") continue;
      if (c.tag !== "w:tbl") { walk(c); continue; }
      const rows = kids(c, "w:tr").map((tr) => {
        let col = Number(kid(kid(tr, "w:trPr"), "w:gridBefore")?.attrs["w:val"] ?? 0) || 0;
        return kids(tr, "w:tc").map((tc) => {
          const pr = kid(tc, "w:tcPr"), span = Number(kid(pr, "w:gridSpan")?.attrs["w:val"] ?? 1) || 1, vm = kid(pr, "w:vMerge");
          const cell = { col, span, m: vm ? (vm.attrs["w:val"] === "restart" ? "R" : "C") : "" };
          col += span;
          return cell;
        });
      });
      out.push(rows.map((r, i) => r.map((cell) => {
        const goesOn = cell.m === "R" && (rows[i + 1] ?? []).some((d) => d.col === cell.col && d.m === "C");
        return `${cell.col}:${cell.span}${cell.m === "C" ? "C" : goesOn ? "R" : ""}`;
      }).join(",")).join("|"));
      for (const tr of kids(c, "w:tr")) for (const tc of kids(tr, "w:tc")) walk(tc); // tables inside its cells
    }
  };
  walk(x);
  return out;
}

/** A saved .docx, story by story (its bytes, or its parts). */
export function digest(file: Uint8Array | Record<string, Uint8Array>): Digest {
  const zip = file instanceof Uint8Array ? unzipSync(file) : file;
  const read = (name: string) => (zip[name] ? readXml(zip[name]) : "");
  const numbering = parseAt(read("word/numbering.xml") || "<w:numbering/>");
  const abs = new Map(kids(numbering, "w:abstractNum").map((a) => [a.attrs["w:abstractNumId"], a]));
  const nums = new Map(kids(numbering, "w:num").map((n) => [n.attrs["w:numId"], abs.get(kid(n, "w:abstractNumId")?.attrs["w:val"] ?? "")]));
  const numOrder = new Map<string, number>();
  const boxes: XS[] = [];
  const para = (pEl: XS): Para => {
    const pPr = kid(pEl, "w:pPr");
    const segs: [string, string][] = [];
    const push = (s: string, f: string) => { if (!s) return; const last = segs[segs.length - 1]; if (last && last[1] === f) last[0] += s; else segs.push([s, f]); };
    const findBoxes = (x: XS) => { for (const c of kids(x)) { if (c.tag === "mc:Fallback") continue; if (c.tag === "w:txbxContent") boxes.push(c); else findBoxes(c); } };
    const inline = (x: XS) => {
      for (const c of kids(x)) {
        if (c.tag === "w:r") {
          const f = flags(kid(c, "w:rPr"));
          for (const k of kids(c)) {
            if (k.tag === "w:t" || k.tag === "w:delText") push(textOf(k), f);
            else if (k.tag === "w:tab") push("\t", f);
            else if (k.tag === "w:br" || k.tag === "w:cr") push("\n", f);
            else if (k.tag === "w:noBreakHyphen") push("-", f);
            else if (k.tag === "w:footnoteReference") push("[fn]", "");
            else if (k.tag === "w:endnoteReference") push("[en]", "");
            else if (k.tag === "w:drawing" || k.tag === "w:pict" || k.tag === "mc:AlternateContent" || k.tag === "w:object") findBoxes(k);
          }
        } else if (c.tag === "w:sdt") inline(kid(c, "w:sdtContent") ?? c);
        else if (/^w:(ins|del|moveFrom|moveTo|hyperlink|smartTag|customXml|fldSimple|dir|bdo)$/.test(c.tag)) inline(c);
        else if (c.tag === "mc:AlternateContent") inline(kid(c, "mc:Choice") ?? c);
      }
    };
    inline(pEl);
    const out: Para = { t: segs.map((s) => s[0]).join("") };
    if (segs.some((s) => s[1])) out.f = segs.map((s) => `${s[1]}:${s[0]}`).join("|");
    const m = flags(kid(pPr, "w:rPr"));
    if (m) out.m = m;
    const numPr = kid(pPr, "w:numPr"), numId = kid(numPr, "w:numId")?.attrs["w:val"];
    if (numId && numId !== "0") {
      const ilvl = Number(kid(numPr, "w:ilvl")?.attrs["w:val"] ?? 0);
      if (!numOrder.has(numId)) numOrder.set(numId, numOrder.size + 1);
      const lvl = kids(nums.get(numId), "w:lvl").find((l) => Number(l.attrs["w:ilvl"]) === ilvl);
      out.n = `${numOrder.get(numId)}.${ilvl}.${kid(lvl, "w:numFmt")?.attrs["w:val"] ?? "?"}`;
    }
    const jc = kid(pPr, "w:jc")?.attrs["w:val"];
    if (jc && jc !== "left" && jc !== "start") out.jc = jc;
    return out;
  };
  const blocks = (x: XS | undefined, out: Para[] = []): Para[] => {
    for (const c of kids(x)) {
      if (c.tag === "w:p") out.push(para(c));
      else if (c.tag === "w:tbl") for (const tr of kids(c, "w:tr")) for (const tc of kids(tr, "w:tc")) {
        // a cell that continues the merge above says so on its first paragraph (a restart with nothing under it is
        // no merge at all: Word drops those, so they aren't told apart)
        const vm = kid(kid(tc, "w:tcPr"), "w:vMerge"), at = out.length;
        blocks(tc, out);
        if (vm && vm.attrs["w:val"] !== "restart" && out[at]) out[at].vm = "cont";
      }
      else if (c.tag === "w:sdt") blocks(kid(c, "w:sdtContent"), out);
      else if (/^w:(customXml|ins|del|moveFrom|moveTo)$/.test(c.tag)) blocks(c, out);
    }
    return out;
  };
  const story = (x: XS | undefined): StoryDigest => ({ p: blocks(x), left: x ? countRevs(x) : 0, tb: x ? tables(x) : [] });
  const out: Digest = {};
  const doc = parseAt(read("word/document.xml")), body = kid(doc, "w:body");
  out.body = story(body);
  // the headers and footers the last section names, by kind
  const rels = new Map(kids(parseAt(read("word/_rels/document.xml.rels") || "<R/>"), "Relationship").map((r) => [r.attrs.Id, r.attrs.Target]));
  for (const ref of [...kids(kid(body, "w:sectPr"), "w:headerReference"), ...kids(kid(body, "w:sectPr"), "w:footerReference")]) {
    const part = rels.get(ref.attrs["r:id"]);
    if (part) out[`${ref.tag === "w:headerReference" ? "header" : "footer"}:${ref.attrs["w:type"]}`] = story(parseAt(read(`word/${part.replace(/^\/?word\//, "")}`)));
  }
  // the notes, in the order the text refers to them
  for (const kind of ["footnote", "endnote"]) {
    const part = parseAt(read(`word/${kind}s.xml`) || "<x/>");
    const byId = new Map(kids(part, `w:${kind}`).map((n) => [n.attrs["w:id"], n]));
    const refs: string[] = [];
    const walk = (x: XS) => { for (const c of kids(x)) { if (c.tag === `w:${kind}Reference`) refs.push(c.attrs["w:id"]); else if (c.tag !== "w:txbxContent" && c.tag !== "mc:Fallback") walk(c); } };
    walk(body!);
    refs.forEach((id, i) => { out[`${kind}:${i + 1}`] = story(byId.get(id)); });
  }
  boxes.forEach((b, i) => { out[`textbox:${i + 1}`] = story(b); });
  return out;
}

/** Where two digests differ, story by story (empty: they match). */
export function differences(os: Digest, word: Digest): string[] {
  const out: string[] = [];
  for (const s of [...new Set([...Object.keys(word), ...Object.keys(os)])]) {
    const a = os[s], b = word[s];
    if (!a || !b) { out.push(`${s}: ${a ? "only the OS has it" : "the OS lost it"}`); continue; }
    if (a.left !== b.left) out.push(`${s}: ${a.left} revision element(s) left, Word ${b.left}`); // (Word itself can leave one: a row a join went into)
    if (b.tb && JSON.stringify(a.tb ?? []) !== JSON.stringify(b.tb)) out.push(`${s}: tables ${JSON.stringify(a.tb)}, Word ${JSON.stringify(b.tb)}`); // (answers recorded with table shapes)
    if (a.p.length !== b.p.length) out.push(`${s}: ${a.p.length} paragraphs, Word ${b.p.length} (${JSON.stringify(a.p.map((x) => x.t))} vs ${JSON.stringify(b.p.map((x) => x.t))})`);
    else a.p.forEach((x, i) => {
      for (const k of ["t", "f", "m", "n", "jc", "vm"] as const) if ((x[k] ?? "") !== (b.p[i][k] ?? "")) out.push(`${s} ¶${i + 1} ${k}: ${JSON.stringify(x[k] ?? "")}, Word ${JSON.stringify(b.p[i][k] ?? "")}`);
    });
  }
  return out;
}

/** Where two copies of the same document decided two ways differ (empty: they agree): words, formatting, numbering,
 *  merges, each table's shape, and the revisions left. */
export function disagreements(a: Digest, b: Digest): string[] {
  const out: string[] = [];
  for (const s of [...new Set([...Object.keys(a), ...Object.keys(b)])]) {
    const x = a[s], y = b[s];
    if (!x || !y) { out.push(`${s}: only one has it`); continue; }
    if (x.left !== y.left) out.push(`${s}: ${x.left} revision element(s) left, against ${y.left}`);
    if (JSON.stringify(x.tb ?? []) !== JSON.stringify(y.tb ?? [])) out.push(`${s}: tables ${JSON.stringify(x.tb)} against ${JSON.stringify(y.tb)}`);
    if (x.p.length !== y.p.length) out.push(`${s}: ${x.p.length} paragraphs against ${y.p.length} (${JSON.stringify(x.p.map((q) => q.t))} against ${JSON.stringify(y.p.map((q) => q.t))})`);
    else x.p.forEach((q, i) => { for (const k of ["t", "f", "m", "n", "jc", "vm"] as const) if ((q[k] ?? "") !== (y.p[i][k] ?? "")) out.push(`${s} ¶${i + 1} ${k}: ${JSON.stringify(q[k] ?? "")} against ${JSON.stringify(y.p[i][k] ?? "")}`); });
  }
  return out;
}
