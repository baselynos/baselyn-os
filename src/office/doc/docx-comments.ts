// Comments in a Word file: reading the threads (who, when, what, replies, resolved) and writing them back. The words
// live in comments.xml (ECMA-376 Part 1 §17.13.4); Word 2013+ keeps a reply's parent and the resolved state in
// commentsExtended.xml, keyed by the paraId of each comment's last paragraph; Word 2016+ adds a durable id
// (commentsIds.xml) and the UTC time (commentsExtensible.xml), and lists the authors in people.xml ([MS-DOCX] §2.3.x,
// §2.5.x). Where a comment sits in the text is the editor's `comment` mark; docx-write.ts puts its range markers back.
// No DOM: runs in Node too.
import { all, kids, parseXml, textOf, type X } from "../xml.ts";
import { CT, NS, Pkg, REL, appendToRoot, escAttr, escText, openRoot, parseAt, rootAttr, rootOf, setRootAttr, type XS } from "./ooxml.ts";

export type DocComment = {
  id: string;          // w:id: unique in the file, a number
  author: string; initials: string;
  date: string;        // w:date as Word writes it (local time, "Z" on the end) — what Word shows
  text: string;        // the words, one line per paragraph
  parent?: string;     // the comment this one answers (a reply)
  done?: boolean;      // resolved
};
export type CommentSource = { xml: string; paraId?: string; durableId?: string; dateUtc?: string; was: string; words?: string };
export type CommentsRead = { list: DocComment[]; src: Record<string, CommentSource> };

const attr = escAttr;
const text = escText;
export const sameComment = (a: DocComment) => JSON.stringify([a.id, a.author, a.initials, a.date, a.text, a.parent ?? null, !!a.done]);
/** What comments.xml holds of a comment (its reply link and resolved state live in commentsExtended.xml): while this
 *  is the same, the comment goes back exactly as Word wrote it, links, pictures and line breaks included. */
export const sameWords = (a: DocComment) => JSON.stringify([a.id, a.author, a.initials, a.date, a.text]);
/** A paragraph's words in reading order: text, a tab as a tab, a line break as a new line. */
const wordsOf = (p: X) => { let t = ""; const walk = (x: X) => { for (const k of x.kids) if (typeof k !== "string") { if (k.tag === "w:t") t += textOf(k); else if (k.tag === "w:tab") t += "\t"; else if (k.tag === "w:br" || k.tag === "w:cr") t += "\n"; else if (k.tag !== "w:pPr" && k.tag !== "w:rPr") walk(k); } }; walk(p); return t; };

/** The threads in a package (an empty list when it has none). */
export function readComments(read: (name: string) => string | undefined, base: string): CommentsRead {
  const src = read(`${base}comments.xml`);
  if (!src) return { list: [], src: {} };
  const root = parseAt(src);
  const ex = read(`${base}commentsExtended.xml`), ids = read(`${base}commentsIds.xml`), cex = read(`${base}commentsExtensible.xml`);
  const exX = ex ? parseAt(ex) : undefined, idsX = ids ? parseAt(ids) : undefined, cexX = cex ? parseAt(cex) : undefined;
  const extended = new Map(kids(exX, "w15:commentEx").map((e) => [e.attrs["w15:paraId"], e]));
  const durable = new Map(kids(idsX, "w16cid:commentId").map((e) => [e.attrs["w16cid:paraId"], e.attrs["w16cid:durableId"]]));
  const utc = new Map(kids(cexX, "w16cex:commentExtensible").map((e) => [e.attrs["w16cex:durableId"], e.attrs["w16cex:dateUtc"]]));
  const list: DocComment[] = [], out: Record<string, CommentSource> = {};
  const byPara = new Map<string, string>();
  for (const c of kids(root, "w:comment") as XS[]) {
    const id = c.attrs["w:id"];
    if (id === undefined) continue;
    const paras = all(c, "w:p");
    const paraId = paras.length ? paras[paras.length - 1].attrs["w14:paraId"] : undefined;
    const words = paras.map(wordsOf).join("\n");
    const item: DocComment = { id, author: c.attrs["w:author"] ?? "", initials: c.attrs["w:initials"] ?? "", date: c.attrs["w:date"] ?? "", text: words };
    if (paraId) byPara.set(paraId, id);
    list.push(item);
    out[id] = { xml: src.slice(c.s, c.e), paraId, durableId: paraId ? durable.get(paraId) : undefined, was: "" };
    if (out[id].durableId) out[id].dateUtc = utc.get(out[id].durableId!);
  }
  for (const item of list) {
    const e = out[item.id].paraId ? extended.get(out[item.id].paraId!) : undefined;
    if (e?.attrs["w15:done"] === "1") item.done = true;
    const parent = e?.attrs["w15:paraIdParent"];
    if (parent && byPara.has(parent)) item.parent = byPara.get(parent);
    out[item.id].was = sameComment(item);
    out[item.id].words = sameWords(item);
  }
  return { list, src: out };
}

/** A paraId / durableId: 8 hex digits under 0x80000000 ([MS-DOCX]: ST_LongHexNumber values Word accepts), unused. */
function freshId(used: Set<string>) {
  for (;;) {
    const v = Math.floor(Math.random() * 0x7ffffffe) + 1;
    const s = v.toString(16).toUpperCase().padStart(8, "0");
    if (!used.has(s)) { used.add(s); return s; }
  }
}
/** A comment Word wrote without paraIds: its last paragraph gets one, so a reply's paraIdParent and the resolved state
 *  in commentsExtended.xml have something to point at ([MS-DOCX]: they key on the last paragraph's w14:paraId). */
export function withParaId(xml: string, paraId: string): string {
  const ps = [...xml.matchAll(/<w:p(?=[\s>/])[^>]*>/g)];
  const last = ps[ps.length - 1];
  if (!last) return xml;
  const at = last.index! + 4, textId = /\bw14:textId=/.test(last[0]) ? "" : ' w14:textId="77777777"';
  return `${xml.slice(0, at)} w14:paraId="${paraId}"${textId}${xml.slice(at)}`;
}
/** Word's own form of a comment's date: local time, written with a "Z". */
export function wordDate(d = new Date()) {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:00Z`;
}
export const initialsOf = (name: string) => name.split(/\s+/).filter(Boolean).map((w) => [...w][0]!.toUpperCase()).join("").slice(0, 4) || "?";

/**
 * Write the threads back. Nothing changed: every comment part stays as it was. Otherwise comments.xml is rebuilt — a
 * comment that didn't change goes back exactly as it was, an edited or new one is written fresh — and the three
 * Word 2013+ parts are rebuilt from it, so replies, resolved state and durable ids match. `keep` are comments the
 * editor can't place (they sit in a header, a note, a text box): always written.
 */
export function writeComments(pkg: Pkg, main: string, base: string, list: DocComment[], src: Record<string, CommentSource>, styles: { text: () => string; ref: () => string }) {
  // (comment ids look like numbers, so an object lists them in number order: compare as sets)
  const before = Object.values(src).map((s) => s.was).sort().join("\n"), now = list.map(sameComment).sort().join("\n");
  if (before === now) return;
  const used = new Set<string>(Object.values(src).flatMap((s) => [s.paraId, s.durableId].filter(Boolean) as string[]));
  const paraOf = new Map<string, string>(), durableOf = new Map<string, string>(), utcOf = new Map<string, string>();
  let body = "";
  for (const c of list) {
    const s = src[c.id];
    const para = s?.paraId ?? freshId(used);
    paraOf.set(c.id, para);
    durableOf.set(c.id, s?.durableId ?? freshId(used));
    utcOf.set(c.id, s?.dateUtc ?? new Date().toISOString().replace(/\.\d+Z$/, "Z"));
    if (s && s.xml && (s.words ?? sameWords(c)) === sameWords(c)) { body += s.paraId ? s.xml : withParaId(s.xml, para); continue; }
    const lines = c.text.split("\n");
    const paras = lines.map((line, i) => {
      const last = i === lines.length - 1;
      const pid = last ? para : freshId(used);
      const mark = i === 0 ? `<w:r><w:rPr><w:rStyle w:val="${styles.ref()}"/></w:rPr><w:annotationRef/></w:r>` : "";
      return `<w:p w14:paraId="${pid}" w14:textId="77777777"><w:pPr><w:pStyle w:val="${styles.text()}"/></w:pPr>${mark}${line ? `<w:r><w:t xml:space="preserve">${text(line)}</w:t></w:r>` : ""}</w:p>`;
    }).join("");
    body += `<w:comment w:id="${attr(c.id)}" w:author="${attr(c.author)}" w:date="${attr(c.date)}" w:initials="${attr(c.initials)}">${paras}</w:comment>`;
  }
  const head = (tag: string, ns: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<${tag} ${ns}>`;
  const wns = `xmlns:w="${NS.w}" xmlns:r="${NS.r}" xmlns:w14="${NS.w14}" xmlns:mc="${NS.mc}" mc:Ignorable="w14"`;
  // the root keeps its own namespace declarations (verbatim comments may use any of them), plus what new ones need
  const old = pkg.read(`${base}comments.xml`);
  let doc = old && rootOf(old)?.name === "w:comments" ? openRoot(old) : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:comments ${wns}></w:comments>`;
  for (const [p, uri] of [["w", NS.w], ["r", NS.r], ["w14", NS.w14], ["mc", NS.mc]]) doc = setRootAttr(doc, `xmlns:${p}`, uri, true);
  const ign = rootAttr(doc, "mc:Ignorable") ?? "";
  if (!/(^|\s)w14(\s|$)/.test(ign)) doc = setRootAttr(doc, "mc:Ignorable", `w14 ${ign}`.trim());
  const r = rootOf(doc)!;
  pkg.write(`${base}comments.xml`, `${doc.slice(0, r.tagEnd + 1)}${body}</w:comments>`);
  const byId = new Map(list.map((c) => [c.id, c]));
  pkg.write(`${base}commentsExtended.xml`, head("w15:commentsEx", `xmlns:w15="${NS.w15}" xmlns:mc="${NS.mc}" mc:Ignorable="w15"`) + list.map((c) => {
    const parent = c.parent && byId.has(c.parent) ? paraOf.get(c.parent) : undefined;
    return `<w15:commentEx w15:paraId="${paraOf.get(c.id)}"${parent ? ` w15:paraIdParent="${parent}"` : ""} w15:done="${c.done ? 1 : 0}"/>`;
  }).join("") + "</w15:commentsEx>");
  pkg.write(`${base}commentsIds.xml`, head("w16cid:commentsIds", `xmlns:w16cid="${NS.w16cid}" xmlns:mc="${NS.mc}" mc:Ignorable="w16cid"`) + list.map((c) => `<w16cid:commentId w16cid:paraId="${paraOf.get(c.id)}" w16cid:durableId="${durableOf.get(c.id)}"/>`).join("") + "</w16cid:commentsIds>");
  pkg.write(`${base}commentsExtensible.xml`, head("w16cex:commentsExtensible", `xmlns:w16cex="${NS.w16cex}" xmlns:mc="${NS.mc}" mc:Ignorable="w16cex"`) + list.map((c) => `<w16cex:commentExtensible w16cex:durableId="${durableOf.get(c.id)}" w16cex:dateUtc="${utcOf.get(c.id)}"/>`).join("") + "</w16cex:commentsExtensible>");
  // the parts and how document.xml reaches them
  const rel = (part: string, type: string, ct: string) => { pkg.contentType(`${base}${part}`, ct); pkg.addRel(main, type, part); };
  rel("comments.xml", REL.comments, CT.comments);
  rel("commentsExtended.xml", REL.commentsExtended, CT.commentsExtended);
  rel("commentsIds.xml", REL.commentsIds, CT.commentsIds);
  rel("commentsExtensible.xml", REL.commentsExtensible, CT.commentsExtensible);
  // everyone who wrote one is in people.xml (Word lists reviewers from it)
  const people = pkg.read(`${base}people.xml`);
  const known = new Set(people ? all(parseXml(people), "w15:person").map((p) => p.attrs["w15:author"] ?? "") : []); // (read with the parser: either quote, any entity)
  const add = [...new Set(list.map((c) => c.author))].filter((a) => a && !known.has(a)).map((a) => `<w15:person w15:author="${attr(a)}"/>`).join("");
  if (add) {
    if (people) pkg.write(`${base}people.xml`, appendToRoot(people, add));
    else { pkg.write(`${base}people.xml`, head("w15:people", `xmlns:w15="${NS.w15}" xmlns:mc="${NS.mc}" mc:Ignorable="w15"`) + add + "</w15:people>"); rel("people.xml", REL.people, CT.people); }
  }
}

/** Comment ids that appear anywhere in a piece of XML (inside an island the editor keeps whole). */
export const commentIdsIn = (xml: string) => [...xml.matchAll(/<w:comment(?:RangeStart|RangeEnd|Reference)\b[^>]*\bw:id="([^"]+)"/g)].map((m) => m[1]);
export type { X };
/** A new comment's w:id: after every comment's, and after every id the file has used (`taken`: a comment deleted here
 *  can leave anchors in what the editor keeps whole until the file is saved; its number isn't given out again). */
export const nextCommentId = (list: DocComment[], taken: Iterable<string> = []) => String(Math.max(-1, ...[...list.map((c) => c.id), ...taken].map(Number).filter((n) => isFinite(n))) + 1);
/** A piece of XML without these comments' anchors: their range starts and ends, and the runs holding their references. */
export function dropAnchors(xml: string, ids: string[]): string {
  if (!ids.length) return xml;
  const one = `(?:${ids.map((i) => i.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`;
  // only the anchors themselves; a run the reference leaves with nothing but its properties goes too (one with words
  // in it, like a content control's <w:r><w:t>KEEP</w:t><w:commentReference/></w:r>, stays with its words)
  const ref = new RegExp(`<w:commentReference\\b[^>]*\\bw:id="${one}"[^>]*\\/>`, "g");
  return xml
    .replace(new RegExp(`<w:r\\b[^>]*>(?:(?!<\\/w:r>)[\\s\\S])*?<w:commentReference\\b[^>]*\\bw:id="${one}"[^>]*\\/>(?:(?!<\\/w:r>)[\\s\\S])*?<\\/w:r>`, "g"), (run: string) => {
      const left = run.replace(ref, "");
      return /^<w:r\b[^>]*>(?:<w:rPr>(?:(?!<\/w:rPr>)[\s\S])*<\/w:rPr>|<w:rPr\/>)?<\/w:r>$/.test(left) ? "" : left;
    })
    .replace(new RegExp(`<w:comment(?:RangeStart|RangeEnd|Reference)\\b[^>]*\\bw:id="${one}"[^>]*\\/>`, "g"), "");
}
