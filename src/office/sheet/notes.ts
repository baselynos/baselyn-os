// Notes and threaded comments: read from a sheet's comments, threaded-comments and VML parts, changed here, and written
// back the way Excel writes them: a note is a <comment> plus its box in the VML drawing; a thread is the threaded
// comments part plus the plain note Excel keeps beside it for older versions (author "tc=<id>"). No DOM.
// Built from ECMA-376 Part 1, 18.7 (comments), Part 4 (VML, and Excel's x:ClientData for a note), [MS-XLSX] 2.1 / 2.6
// (threaded comments, the person list) and [MS-OI29500], checked against what Excel for Mac writes.
import { MAX_COLS, MAX_ROWS, a1, type Book, type Note, type Person, type Reply, type Sheet, type Thread } from "./model.ts";
import { xmlTrim, all, attrKey, edit, esc, fitTo, kid, kids, local, parse, parseOne, patchEl, raw, scopeOfMap, standalone, tag, textOf, toX, unX, xbool, type El, type Scope } from "./xml.ts";
const xmlTrimOf = (el: El | undefined) => (el ? xmlTrim(el.t) : undefined);

export const REL_THREAD = "http://schemas.microsoft.com/office/2017/10/relationships/threadedComment";
export const REL_PERSON = "http://schemas.microsoft.com/office/2017/10/relationships/person";
export const NS_TC = "http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments";
const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
// where kept pieces are written again: the comments part and the threaded comments part, as this file writes them
const COMMENTS_OUT = scopeOfMap({ "": NS }), TC_OUT = scopeOfMap({ "": NS_TC, x: NS });
const cellOf = (ref: string) => { const m = /^\$?([A-Z]{1,3})\$?(\d+)/i.exec(ref ?? ""); if (!m) return null; let c = 0; for (const ch of m[1].toUpperCase()) c = c * 26 + ch.charCodeAt(0) - 64; return { r: Number(m[2]) - 1, c: c - 1 }; };
const plain = (t: El | undefined) => (!t ? "" : kid(t, "t") && !kid(t, "r") ? unX(kid(t, "t")!.t) : kids(t, "r").map((r) => unX(kid(r, "t")?.t ?? "")).join("") || unX(kid(t, "t")?.t ?? ""));

// ── Reading ──────────────────────────────────────────────
/** A VML drawing's shapes (each standing alone, its namespaces declared on itself), with the cell a note box was drawn
 *  for. Read through the XML scanner, every element by its namespace (VML, Office, Excel's client data). */
function vmlShapes(src: string): { xml: string; el: El; note: { r: number; c: number } | null }[] {
  return all(parse(src), "vml:shape").map((el) => {
    const cd = kid(el, "vx:ClientData"), r = xmlTrimOf(kid(cd, "vx:Row")), c = xmlTrimOf(kid(cd, "vx:Column"));
    const note = cd?.a.ObjectType === "Note" && r && c && /^\d+$/.test(r) && /^\d+$/.test(c) ? { r: Number(r), c: Number(c) } : null;
    return { xml: standalone(src, el), el, note };
  });
}
/** The note boxes of a VML drawing, by the cell each was drawn for. */
export function vmlNotes(src: string | null): Map<string, string> {
  const out = new Map<string, string>();
  if (!src) return out;
  for (const s of vmlShapes(src)) if (s.note) out.set(`${s.note.r}:${s.note.c}`, s.xml);
  return out;
}
export function readNotes(comments: string | null, threaded: string | null, vml: string | null): { notes: Note[]; threads: Thread[] } {
  const boxes = vmlNotes(vml), notes: Note[] = [], threads: Thread[] = [];
  const tcIds = new Set<string>();
  if (threaded) {
    const root = parse(threaded), by = new Map<string, Thread>();
    for (const el of kids(root, "threadedComment")) {
      const at = cellOf(el.a.ref ?? "");
      if (!at) continue;
      const key = `${at.r}:${at.c}`;
      let th = by.get(key);
      if (!th) { const box = boxes.get(key); th = { r: at.r, c: at.c, items: [], ...(box ? { shape: box, at: [at.r, at.c] as const } : {}) }; by.set(key, th); threads.push(th); }
      const item: Reply = { id: el.a.id ?? "", text: unX(kid(el, "text")?.t ?? ""), xml: standalone(threaded, el, TC_OUT), ...(el.a.personId ? { who: el.a.personId } : {}), ...(el.a.dT ? { when: el.a.dT } : {}), ...(el.a.parentId ? { parent: el.a.parentId } : {}), ...(xbool(el.a.done) ? { done: 1 as const } : {}) };
      (th.items as Reply[]).push(item);
      if (!el.a.parentId && el.a.id) tcIds.add(el.a.id.toUpperCase());
    }
  }
  if (comments) {
    const root = parse(comments), authors = kids(kid(root, "authors"), "author").map((a) => unX(a.t));
    for (const el of kids(kid(root, "commentList"), "comment")) {
      const at = cellOf(el.a.ref ?? ""), author = authors[Number(el.a.authorId ?? 0)] ?? "";
      if (!at) continue;
      const t = kid(el, "text"), box = boxes.get(`${at.r}:${at.c}`);
      // the comment as written goes along: written again from itself, what the editor holds patched in (patchEl)
      const cx = standalone(comments, el); // (standing on its own, every namespace it uses declared on it: fitted where it's written)
      // the plain note Excel keeps for a thread belongs to the thread, not to the notes (written again from itself too)
      if (/^tc=/i.test(author)) {
        const th = threads.find((x) => x.r === at.r && x.c === at.c) ?? (tcIds.has(author.slice(3).toUpperCase()) ? threads.find((x) => x.items.some((i) => i.id.toUpperCase() === author.slice(3).toUpperCase())) : undefined);
        if (th || tcIds.has(author.slice(3).toUpperCase())) { if (th) th.cx = cx; continue; }
      }
      notes.push({ r: at.r, c: at.c, text: plain(t), ...(author ? { author } : {}), ...(t ? { xml: standalone(comments, t, COMMENTS_OUT) } : {}), ...(box ? { shape: box, at: [at.r, at.c] as const } : {}), cx });
    }
  }
  return { notes, threads };
}
export function readPeople(src: string | null): Person[] {
  if (!src) return [];
  return kids(parse(src), "person").map((p) => ({ id: p.a.id ?? "", name: p.a.displayName ?? "", ...(p.a.userId ? { user: p.a.userId } : {}), ...(p.a.providerId ? { provider: p.a.providerId } : {}) }));
}

// ── Writing ──────────────────────────────────────────────
/** The plain note Excel writes beside a thread, for versions before threaded comments. */
export function threadFallback(th: Thread): string {
  const [first, ...rest] = th.items.filter((x) => x.text !== undefined);
  return ["[Threaded comment]", "", "Your version of Excel allows you to read this threaded comment; however, any edits to it will get removed if the file is opened in a newer version of Excel. Learn more: https://go.microsoft.com/fwlink/?linkid=870924", "", "Comment:", `    ${first?.text ?? ""}`, ...rest.flatMap((x) => ["Reply:", `    ${x.text}`])].join("\n");
}
const textXml = (text: string) => `<text><t xml:space="preserve">${toX(text)}</t></text>`;
/** The comments part. Every element the file had is written again from itself (patchEl, review round 9): a comment its
 *  attributes (xr:uid, guid, shapeId) and children (commentPr) but for its ref, author and words; the part's root (its
 *  mc:Ignorable, an extLst) but for the authors and the list. `was`: the part as the file had it. */
export function commentsXml(notes: readonly Note[], threads: readonly Thread[], was?: string | null): string | null {
  const items: { r: number; c: number; author: string; body: string; cx?: string }[] = [];
  for (const n of notes) items.push({ r: n.r, c: n.c, author: n.author ?? "", body: n.xml && plain(parse(n.xml)) === n.text ? n.xml : textXml(n.text), ...(n.cx ? { cx: n.cx } : {}) });
  for (const t of threads) { const root = t.items.find((x) => !x.parent) ?? t.items[0]; if (root) items.push({ r: t.r, c: t.c, author: `tc=${root.id}`, body: textXml(threadFallback(t)), ...(t.cx ? { cx: t.cx } : {}) }); }
  if (!items.length) return null;
  items.sort((a, b) => a.r - b.r || a.c - b.c);
  const authors = [...new Set(items.map((x) => x.author))];
  const root0 = was ? parse(was) : null, root = root0 && local(root0.n) === "comments" && root0.u === NS ? root0 : null;
  // the comments are written inside the list: the part's own root's scope, with SpreadsheetML the default (the list is
  // made here, unprefixed; it says so when the root doesn't)
  const own = root && root.m.get("") !== NS, inList: Scope = root ? new Map([...root.m, ["", NS]]) : COMMENTS_OUT;
  const comment = (x: (typeof items)[number]) => {
    const set = { ref: a1(x.r, x.c), authorId: authors.indexOf(x.author) };
    if (!x.cx) return tag("comment", { ...set, shapeId: 0 }, x.body);
    const f = fitTo(x.cx, inList);
    return patchEl(f.xml, f.el, set, { mine: (k) => local(k.n) === "text", body: x.body, before: () => true });
  };
  const decl = own ? ` xmlns="${NS}"` : "";
  const body = `<authors${decl}>${authors.map((a) => `<author>${esc(a)}</author>`).join("")}</authors><commentList${decl}>${items.map(comment).join("")}</commentList>`;
  return root ? patchEl(was!, root, {}, { mine: (k) => local(k.n) === "authors" || local(k.n) === "commentList", body }) : `<comments xmlns="${NS}">${body}</comments>`;
}
export function threadsXml(threads: readonly Thread[], was?: string | null): string | null {
  if (!threads.length) return null;
  const body = threads.flatMap((t) => t.items.map((x) => {
    // a comment as the file wrote it (mentions and all) while its words are the same; only its cell may have moved
    const el = x.xml ? parseOne(x.xml) : undefined, words = kid(el, "text");
    if (el && words && unX(textOf(words)) === x.text) return edit(x.xml!, el, (e) => (e === el ? { set: { ref: a1(t.r, t.c), done: x.done ? "1" : undefined } } : undefined));
    // its words changed: still the file's own element (patchEl), its words new and its mentions, which counted in the old words, gone
    const set = { ref: a1(t.r, t.c), dT: x.when, personId: x.who, id: x.id, parentId: x.parent, done: x.done ? 1 : undefined };
    if (el) return patchEl(x.xml!, el, set, { mine: (k) => local(k.n) === "text" || local(k.n) === "mentions", body: `<text>${toX(x.text)}</text>`, before: () => true });
    return tag("threadedComment", set, `<text>${toX(x.text)}</text>`);
  })).join("");
  // the part's root as the file had it (its own declarations, an extLst), its comments what the editor holds
  const root = was ? parse(was) : null;
  return root && local(root.n) === "ThreadedComments" && root.u === NS_TC ? patchEl(was!, root, {}, { mine: (k) => local(k.n) === "threadedComment", body }) : `<ThreadedComments xmlns="${NS_TC}" xmlns:x="${NS}">${body}</ThreadedComments>`;
}
export function peopleXml(people: readonly Person[]): string {
  return `<personList xmlns="${NS_TC}" xmlns:x="${NS}">${people.map((p) => tag("person", { displayName: p.name, id: p.id, userId: p.user ?? p.name, providerId: p.provider ?? "None" })).join("")}</personList>`;
}
const SHAPETYPE = '<v:shapetype id="_x0000_t202" coordsize="21600,21600" o:spt="202" path="m,l,21600r21600,l21600,xe"><v:stroke joinstyle="miter"/><v:path gradientshapeok="t" o:connecttype="rect"/></v:shapetype>';
/** A note's box for the VML drawing: the file's own (moved to the note's cell) or a new one beside the cell. */
function noteShape(r: number, c: number, shape: string | undefined, at: readonly [number, number] | undefined, id: number, z: number): string {
  if (shape && at) {
    const dr = r - at[0], dc = c - at[1], root = parseOne(shape), spid = attrKey(root, "vo:spid");
    const cd = kid(root, "vx:ClientData"), row = kid(cd, "vx:Row"), col = kid(cd, "vx:Column"), anchor = kid(cd, "vx:Anchor");
    return edit(shape, root, (el) => {
      if (el === root) return { set: { id: `_x0000_s${id}`, ...(spid ? { [spid]: undefined } : {}) } };
      if (el === row) return { text: String(r) };
      if (el === col) return { text: String(c) };
      if (el === anchor) {
        const n = el.t.split(",").map((x) => Number(xmlTrim(x)));
        if (n.length !== 8 || n.some((x) => !Number.isFinite(x))) return undefined;
        return { text: [Math.max(0, n[0] + dc), n[1], Math.max(0, n[2] + dr), n[3], Math.max(0, n[4] + dc), n[5], Math.max(0, n[6] + dr), n[7]].join(", ") };
      }
      return undefined;
    });
  }
  const top = Math.max(0, r - 1);
  return `<v:shape id="_x0000_s${id}" type="#_x0000_t202" style="position:absolute;margin-left:59.25pt;margin-top:1.5pt;width:108pt;height:59.25pt;z-index:${z};visibility:hidden" fillcolor="#ffffe1" o:insetmode="auto"><v:fill color2="#ffffe1"/><v:shadow on="t" color="black" obscured="t"/><v:path o:connecttype="none"/><v:textbox style="mso-direction-alt:auto"><div style="text-align:left"></div></v:textbox><x:ClientData ObjectType="Note"><x:MoveWithCells/><x:SizeWithCells/><x:Anchor>${Math.min(c + 1, MAX_COLS - 1)}, 15, ${top}, 10, ${Math.min(c + 3, MAX_COLS - 1)}, 15, ${Math.min(top + 4, MAX_ROWS - 1)}, 4</x:Anchor><x:AutoFill>False</x:AutoFill><x:Row>${r}</x:Row><x:Column>${c}</x:Column></x:ClientData></v:shape>`;
}
/** The sheet's VML drawing with its note boxes made again (other shapes in it, like old form controls, kept). `block` is
 *  the shape-id block (idmap) this drawing uses, unique in the workbook. */
export function vmlXml(old: string | null, notes: readonly Note[], threads: readonly Thread[], block: number): string | null {
  const root = old ? parse(old) : null, shapes = old ? vmlShapes(old) : [];
  const others = shapes.filter((x) => !x.note);
  const types = root ? all(root, "vml:shapetype") : [];
  const boxes = [...notes, ...threads].sort((a, b) => a.r - b.r || a.c - b.c);
  if (!boxes.length && !others.length) return null;
  const used = new Set(others.map((x) => Number(/^_x0000_s(\d+)$/.exec(x.el.a.id ?? "")?.[1] ?? 0)));
  let next = block * 1024 + 1;
  const made = boxes.map((b, i) => { while (used.has(next)) next++; return noteShape(b.r, b.c, b.shape, b.at, next++, i + 1); });
  const layout = root ? all(root, "vo:shapelayout")[0] : undefined;
  const head = layout ? standalone(old!, layout) : `<o:shapelayout v:ext="edit"><o:idmap v:ext="edit" data="${block}"/></o:shapelayout>`;
  return `<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">${head}${types.some((t) => t.a.id === "_x0000_t202") ? "" : SHAPETYPE}${types.map((t) => standalone(old!, t)).join("")}${others.map((x) => x.xml).join("")}${made.join("")}</xml>`;
}
/** The idmap block a VML drawing says it uses (1 when it doesn't say). */
export const vmlBlock = (src: string | null) => (src ? Number(/^\d+/.exec(all(parse(src), "vo:idmap")[0]?.a.data ?? "")?.[0] ?? 0) || 0 : 0);

// ── Changing notes and threads ───────────────────────────
const put = (book: Book, si: number, patch: Partial<Sheet>): Book => ({ ...book, sheets: book.sheets.map((s, i) => (i === si ? { ...s, ...patch } : s)) });
export const noteAt = (sh: Sheet, r: number, c: number) => sh.notes?.find((n) => n.r === r && n.c === c);
export const threadAt = (sh: Sheet, r: number, c: number) => sh.threads?.find((t) => t.r === r && t.c === c);
/** Write, change or (with an empty text) remove the note on a cell. */
export function setNote(book: Book, si: number, r: number, c: number, text: string, author?: string): Book {
  const sh = book.sheets[si], old = noteAt(sh, r, c), rest = (sh.notes ?? []).filter((n) => n !== old);
  if (!text.trim()) return old ? put(book, si, { notes: rest.length ? rest : undefined }) : book;
  if (old && old.text === text) return book;
  return put(book, si, { notes: [...rest, { ...(old ?? {}), r, c, text, ...(old?.author || author ? { author: old?.author ?? author } : {}) }] });
}
const guid = () => `{${[8, 4, 4, 4, 12].map((n) => Array.from({ length: n }, () => "0123456789ABCDEF"[Math.floor(Math.random() * 16)]).join("")).join("-")}}`;
const stamp = () => new Date().toISOString().replace(/\.\d+Z$/, ".00");
/** The person this OS writes threaded comments as (added to the workbook's list the first time). */
export function me(book: Book, name: string): { book: Book; id: string } {
  const found = book.people?.find((p) => p.name === name && (p.provider ?? "None") === "None");
  if (found) return { book, id: found.id };
  const p: Person = { id: guid(), name, user: name, provider: "None" };
  return { book: { ...book, people: [...(book.people ?? []), p] }, id: p.id };
}
/** A new comment on a cell, or a reply to its thread. */
export function addComment(book: Book, si: number, r: number, c: number, text: string, name: string): Book {
  if (!text.trim()) return book;
  const who = me(book, name), sh = who.book.sheets[si], th = threadAt(sh, r, c), root = th?.items.find((x) => !x.parent) ?? th?.items[0];
  const item: Reply = { id: guid(), who: who.id, when: stamp(), text, ...(root ? { parent: root.id } : {}) };
  const threads = th ? (sh.threads ?? []).map((t) => (t === th ? { ...t, items: [...t.items, item] } : t)) : [...(sh.threads ?? []), { r, c, items: [item] }];
  return put(who.book, si, { threads });
}
/** Mark a thread resolved (or open it again). */
export function resolveThread(book: Book, si: number, r: number, c: number, done: boolean): Book {
  const sh = book.sheets[si], th = threadAt(sh, r, c);
  if (!th) return book;
  return put(book, si, { threads: (sh.threads ?? []).map((t) => (t === th ? { ...t, items: t.items.map((x, i) => (i === 0 || !x.parent ? (done ? { ...x, done: 1 as const } : (({ done: _d, ...rest }) => rest)(x)) : x)) } : t)) });
}
export function removeThread(book: Book, si: number, r: number, c: number): Book {
  const sh = book.sheets[si], rest = (sh.threads ?? []).filter((t) => !(t.r === r && t.c === c));
  return rest.length === (sh.threads?.length ?? 0) ? book : put(book, si, { threads: rest.length ? rest : undefined });
}
/** Notes and threads after rows or columns were inserted (n > 0) or deleted (n < 0) at `at`: they move with their cell, or go with it. */
export function shiftNotes<T extends { r: number; c: number }>(list: readonly T[] | undefined, axis: "row" | "col", at: number, n: number): T[] | undefined {
  if (!list) return undefined;
  const out = list.map((x) => {
    const p = axis === "row" ? x.r : x.c;
    if (p < at) return x;
    if (n < 0 && p < at - n) return null;
    if (p + n >= (axis === "row" ? MAX_ROWS : MAX_COLS)) return null; // pushed off the sheet's edge
    return axis === "row" ? { ...x, r: p + n } : { ...x, c: p + n };
  }).filter((x): x is T => !!x);
  return out.length ? out : undefined;
}
/** Who wrote a comment, by name (the workbook's person list). */
export const personName = (book: Book, id?: string) => book.people?.find((p) => p.id === id)?.name ?? "Someone";
