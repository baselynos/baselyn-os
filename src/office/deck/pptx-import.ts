// A PowerPoint file (.pptx) → a deck the OS can show and edit. Best effort, and said so: each slide is rebuilt from its
// title, its text (as bullets or two columns), its pictures and its speaker notes. The design — positions, colours,
// fonts, shapes, animations, transitions — doesn't come across; tables become lines of text; charts and diagrams are
// left out. No DOM (fflate + src/office/xml.ts): runs in Node too. The .pptx itself is never written.
import { strFromU8, unzipSync } from "fflate";
import { all, decode, els, has, kid, kids, parseXml, path, type X } from "../xml.ts";
import { isOsAuthor } from "../../lib/office.ts";
import { cleanDeck, type DeckFile, type Slide, type SlideItem } from "../../lib/slides.ts";

export type ImportedDeck = { deck: DeckFile; warnings: string[]; ours: boolean };
const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif" };
const id = () => Math.random().toString(36).slice(2, 10);
const b64 = (bytes: Uint8Array) => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };

export function importPptx(bytes: Uint8Array, title = "Presentation"): ImportedDeck {
  let zip: Record<string, Uint8Array>;
  try { zip = unzipSync(bytes, { filter: (f) => /^(_rels\/\.rels|docProps\/core\.xml|ppt\/.*)$/.test(f.name) && !/\.(bin|wmf|emf|tif|tiff|mp4|mov|m4a|mp3|wav)$/i.test(f.name) && f.originalSize < 60_000_000 }); }
  catch { throw new Error("This doesn't look like a PowerPoint file (.pptx). Old .ppt files need to be saved as .pptx first."); }
  const xml = (name: string) => (zip[name] ? parseXml(strFromU8(zip[name])) : undefined);
  const rels = (part: string) => {
    const r = xml(`${part.slice(0, part.lastIndexOf("/") + 1)}_rels/${part.slice(part.lastIndexOf("/") + 1)}.rels`);
    return Object.fromEntries(els(r).map((x) => [x.attrs.Id, { target: x.attrs.Target ?? "", type: x.attrs.Type ?? "" }]));
  };
  const resolve = (from: string, target: string) => {
    if (target.startsWith("/")) return target.slice(1);
    const parts = from.slice(0, from.lastIndexOf("/") + 1).split("/").filter(Boolean);
    for (const seg of target.split("/")) { if (seg === "..") parts.pop(); else if (seg !== ".") parts.push(seg); }
    return parts.join("/");
  };
  const main = (() => { const r = xml("_rels/.rels"); return (els(r).find((x) => /officeDocument$/.test(x.attrs.Type ?? ""))?.attrs.Target ?? "ppt/presentation.xml").replace(/^\//, ""); })();
  const pres = xml(main);
  if (!pres) throw new Error("This PowerPoint file has no presentation inside it. It may be damaged.");
  const presRels = rels(main);
  const parts = kids(kid(pres, "p:sldIdLst"), "p:sldId").map((s) => presRels[s.attrs["r:id"]]).filter(Boolean).map((r) => resolve(main, r.target));

  const count: Record<string, number> = {};
  const note = (k: string, n = 1) => { count[k] = (count[k] ?? 0) + n; };
  // the text of a shape: one string per paragraph, sub-levels indented with a dash
  const paras = (tx: X | undefined) => kids(tx, "a:p").map((p) => {
    const lvl = Number(kid(p, "a:pPr")?.attrs.lvl ?? 0);
    const t = els(p).map((c) => (c.tag === "a:r" || c.tag === "a:fld" ? all(c, "a:t").map((x) => x.kids.filter((k) => typeof k === "string").join("")).join("") : c.tag === "a:br" ? "\n" : "")).join("");
    return { text: t.replace(/\u000b/g, "\n").trim(), lvl };
  }).filter((p) => p.text);

  const slides: Slide[] = [];
  parts.forEach((part, index) => {
    const x = xml(part);
    const tree = path(x, "p:cSld", "p:spTree");
    if (!tree) return;
    const r = rels(part);
    let title = "", sub = "";
    const bodies: { text: string; lvl: number }[][] = [], loose: string[] = [], pics: string[] = [];
    const walk = (node: X) => {
      for (const c of els(node)) {
        if (c.tag === "p:grpSp") walk(c);
        else if (c.tag === "mc:AlternateContent") walk(kid(c, "mc:Fallback") ?? kid(c, "mc:Choice") ?? c);
        else if (c.tag === "p:sp") {
          const ph = path(c, "p:nvSpPr", "p:nvPr", "p:ph"), ps = paras(kid(c, "p:txBody"));
          const type = ph ? ph.attrs.type ?? "body" : null;
          if (!ps.length) continue;
          const joined = ps.map((p) => p.text).join("\n");
          if ((type === "title" || type === "ctrTitle") && !title) title = joined;
          else if (type === "subTitle" && !sub) sub = joined;
          else if (type === "body" || type === "obj") bodies.push(ps);
          else if (type === "sldNum" || type === "dt" || type === "ftr") continue;
          else loose.push(...ps.map((p) => p.text));
        } else if (c.tag === "p:pic") {
          const rid = all(c, "a:blip")[0]?.attrs["r:embed"], rel = rid ? r[rid] : undefined;
          const file = rel ? resolve(part, rel.target) : "", data = zip[file], type = MIME[file.split(".").pop()?.toLowerCase() ?? ""];
          if (data && type && data.length < 8_000_000) pics.push(`data:${type};base64,${b64(data)}`); else note("pictures");
        } else if (c.tag === "p:graphicFrame") {
          const tbl = all(c, "a:tbl")[0];
          if (tbl) { note("tables"); bodies.push(kids(tbl, "a:tr").map((tr) => ({ text: kids(tr, "a:tc").map((tc) => paras(kid(tc, "a:txBody")).map((p) => p.text).join(" ")).join("  |  "), lvl: 0 })).filter((p) => p.text.replace(/[\s|]/g, ""))); }
          else if (has(c, "c:chart")) note("charts"); else note("diagrams");
        } else if (c.tag === "p:cxnSp") continue;
      }
    };
    walk(tree);
    if (has(x, "p:timing")) note("animations");
    if (kid(x, "p:transition") || has(x, "p:transition")) note("transitions");
    const notesRel = Object.values(r).find((v) => /notesSlide$/.test(v.type));
    const notesX = notesRel ? xml(resolve(part, notesRel.target)) : undefined;
    const notes = all(notesX, "p:sp").filter((sp) => path(sp, "p:nvSpPr", "p:nvPr", "p:ph")?.attrs.type === "body").flatMap((sp) => paras(kid(sp, "p:txBody")).map((p) => p.text)).join("\n").slice(0, 4000) || undefined;

    const base = { ground: "bone" as const, notes, from: undefined };
    const toItems = (ps: { text: string; lvl: number }[]): SlideItem[] => {
      const out: SlideItem[] = [];
      for (const p of ps) { if (p.lvl > 0 && out.length) out[out.length - 1].text = `${out[out.length - 1].text}\n– ${p.text}`.slice(0, 600); else out.push({ head: "", text: p.text.slice(0, 600) }); }
      return out;
    };
    const textBodies = bodies.filter((b) => b.length);
    if (!title && loose.length) title = loose.shift()!;
    if (index === 0 && !textBodies.length) slides.push({ id: id(), layout: "title", ...base, title: title.slice(0, 400), sub: (sub || loose.join(" · ")).slice(0, 400), image: pics[0] ? { src: pics.shift()!, x: 50, y: 50 } : null });
    else if (!textBodies.length && !loose.length && pics.length) slides.push({ id: id(), layout: "image", ...base, title: title.slice(0, 400), sub: sub.slice(0, 400), image: { src: pics.shift()!, x: 50, y: 50 } });
    else if (!textBodies.length && !loose.length) slides.push({ id: id(), layout: "section", ...base, title: title.slice(0, 400), sub: sub.slice(0, 400) });
    else if (textBodies.length === 2 && textBodies.every((b) => b.length <= 8)) slides.push({ id: id(), layout: "columns", ...base, title: title.slice(0, 400), sub: sub.slice(0, 400), items: textBodies.map((b) => ({ head: "", text: b.map((p) => `${"  ".repeat(p.lvl)}${p.text}`).join("\n").slice(0, 600) })) });
    else {
      const items = toItems([...textBodies.flat(), ...loose.map((t) => ({ text: t, lvl: 0 }))]);
      for (let i = 0; i < Math.max(1, items.length); i += 8) {
        slides.push({ id: id(), layout: "bullets", ...base, notes: i ? undefined : notes, title: (i ? `${title} (continued)` : title).slice(0, 400), sub: i ? "" : sub.slice(0, 400), items: items.slice(i, i + 8) });
        if (i) note("split");
      }
    }
    for (const src of pics) { slides.push({ id: id(), layout: "image", ...base, notes: undefined, title: title.slice(0, 400), image: { src, x: 50, y: 50 } }); note("ownslide"); }
  });

  const n = (k: string) => count[k] ?? 0, s = (k: number, one: string, many: string) => (k === 1 ? one : many.replace("#", String(k)));
  const warnings = ["Each slide was rebuilt from its title, text, pictures and notes. The original design (positions, colours, fonts, shapes) isn't shown."];
  if (n("animations") || n("transitions")) warnings.push("Animations and transitions don't come across.");
  if (n("tables")) warnings.push(s(n("tables"), "A table became", "# tables became") + " lines of text.");
  const gone = [n("charts") && s(n("charts"), "a chart", "# charts"), n("diagrams") && s(n("diagrams"), "a diagram", "# diagrams"), n("pictures") && s(n("pictures"), "a picture in a format browsers can't show", "# pictures in a format browsers can't show")].filter(Boolean);
  if (gone.length) warnings.push(`Left out: ${gone.join(", ")}.`);
  if (n("split") || n("ownslide")) warnings.push("Crowded slides were split: long lists continue on the next slide, and extra pictures got slides of their own.");
  const core = zip["docProps/core.xml"] ? strFromU8(zip["docProps/core.xml"]) : "";
  return { deck: cleanDeck({ title, theme: "plain", slides }), warnings, ours: isOsAuthor(decode(/<dc:creator>([^<]*)<\/dc:creator>/.exec(core)?.[1] ?? "")) };
}
