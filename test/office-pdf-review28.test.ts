// Review round 28. Scripts are never read for names (test/office-pdf-review26.test.ts: one note for each file going in
// that has scripts of its own, with how many, and the property). The structural findings:
//  2. Insert from another PDF pins the file's own "every field" lists to its own fields before anything comes in: read
//     from its own pages, fields and catalog only, never the pages coming in (they were pinned to the file's fields).
//  5. links and bookmarks go to their own copy's pages in every file, form or not: two PDFs as a word processor exports
//     them (named destinations in the /Names tree, links by /Dest and by GoTo, bookmarks), combined whole, in part, a
//     page twice, and inserted. Combining two plain PDFs dropped every internal link (it was only done for forms).
//  And what else was only done for forms: a plain file's page or link that clears, hides or submits acts on none of
//  another file's fields (it had none of its own), and a file's own list that leaves none of its fields acts on none
//  of the fields coming in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef, PDFString, type PDFPage } from "@cantoo/pdf-lib";
import { insertFrom, pageNotes } from "../src/office/pdf/ops.ts";
import { combine, combineNoted, scriptNote } from "../src/office/pdf/combine.ts";
import { explicitDest, readOutline, type OutlineItem } from "../src/office/pdf/outline.ts";
import { docScripts } from "../src/office/pdf/follow.ts";
import { actionTargets } from "./office-pdf-calcscripts.ts";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

const N = (s: string) => PDFName.of(s);
const act = (doc: PDFDocument, o: Record<string, unknown>) => doc.context.obj(o as never) as PDFDict;
function text(doc: PDFDocument, page: PDFPage, name: string, y: number) { const t = doc.getForm().createTextField(name); t.addToPage(page, { x: 20, y, width: 150, height: 18 }); t.setText("7"); return t; }
function button(doc: PDFDocument, page: PDFPage, name: string, y: number, a: PDFDict) { const b = doc.getForm().createButton(name); b.addToPage("", page, { x: 200, y, width: 60, height: 18 }); b.acroField.getWidgets()[0].dict.set(N("A"), a); return b; }
const save = (doc: PDFDocument) => doc.save({ updateFieldAppearances: false });

/** A PDF as a word processor exports one: `n` pages, a named destination for each in the /Names tree (_Toc0, _Toc1…),
 *  and on each page three links to the next page (by a named /Dest, by a GoTo to a name, by an explicit /Dest), and
 *  bookmarks: a heading per page (by a name), a section under it (by a GoTo, the action an object of its own) and,
 *  under the first, a web link (a URI action, an object of its own). No form. */
async function wordPdf(tag: string, n: number) {
  const doc = await PDFDocument.create(), ctx = doc.context, pages = Array.from({ length: n }, () => doc.addPage([612, 792]));
  doc.catalog.set(N("Names"), ctx.obj({ Dests: ctx.obj({ Names: pages.flatMap((p, i) => [PDFString.of(`_Toc${i}`), ctx.obj([p.ref, "XYZ", 72, 720, 0])]) }) }));
  pages.forEach((p, i) => {
    const to = (i + 1) % n, link = (k: number, o: Record<string, unknown>) => ctx.register(ctx.obj({ Type: "Annot", Subtype: "Link", Rect: [72, 600 - 30 * k, 300, 620 - 30 * k], Border: [0, 0, 0], Contents: PDFString.of(`${tag}${i}-${k}`), ...o }));
    p.node.set(N("Annots"), ctx.obj([
      link(0, { Dest: PDFString.of(`_Toc${to}`) }),
      link(1, { A: act(doc, { S: "GoTo", D: PDFString.of(`_Toc${to}`) }) }),
      link(2, { Dest: ctx.obj([pages[to].ref, "Fit"]) }),
    ]));
  });
  const root = ctx.nextRef(), items = pages.map(() => ctx.nextRef()), sections = pages.map(() => ctx.nextRef()), web = ctx.nextRef();
  pages.forEach((p, i) => {
    ctx.assign(items[i], ctx.obj({ Title: PDFString.of(`${tag} heading ${i + 1}`), Parent: root, Dest: PDFString.of(`_Toc${i}`), First: sections[i], Last: i === 0 ? web : sections[i], Count: i === 0 ? 2 : 1, ...(i > 0 ? { Prev: items[i - 1] } : {}), ...(i < n - 1 ? { Next: items[i + 1] } : {}) }));
    ctx.assign(sections[i], ctx.obj({ Title: PDFString.of(`${tag} section ${i + 1}.1`), Parent: items[i], A: ctx.register(act(doc, { S: "GoTo", D: [p.ref, "XYZ", 72, 400, 0] })), ...(i === 0 ? { Next: web } : {}) }));
  });
  ctx.assign(web, ctx.obj({ Title: PDFString.of(`${tag} website`), Parent: items[0], Prev: sections[0], A: ctx.register(act(doc, { S: "URI", URI: PDFString.of(`https://example.com/${tag}`) })) }));
  ctx.assign(root, ctx.obj({ Type: "Outlines", First: items[0], Last: items[n - 1], Count: n }));
  doc.catalog.set(N("Outlines"), root);
  return save(doc);
}
/** Every link in a file: "its words: page it's on → page it goes to" (pages from 1; 0 when it goes nowhere in the file). */
function linksOf(doc: PDFDocument): string[] {
  const all = doc.getPages(), out: string[] = [];
  all.forEach((p, i) => {
    const an = p.node.lookupMaybe(N("Annots"), PDFArray);
    for (let k = 0; an && k < an.size(); k++) {
      const l = an.lookupMaybe(k, PDFDict);
      if (l?.get(N("Subtype")) !== N("Link")) continue;
      const d = explicitDest(doc, l.get(N("Dest")) ?? l.lookupMaybe(N("A"), PDFDict)?.get(N("D")));
      out.push(`${(l.lookup(N("Contents")) as PDFString).decodeText()}: ${i + 1} → ${all.findIndex((x) => x.node === d?.lookup(0)) + 1}`);
    }
  });
  return out;
}
/** The same, as pdf.js reads the file (a second reader: its own destinations, names looked up in the file's tree). */
async function pdfjsLinks(bytes: Uint8Array): Promise<string[]> {
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0 }), pdf = await task.promise, out: string[] = [];
  try {
    for (let i = 1; i <= pdf.numPages; i++) {
      for (const a of await (await pdf.getPage(i)).getAnnotations()) {
        if (a.subtype !== "Link") continue;
        const d = typeof a.dest === "string" ? await pdf.getDestination(a.dest) : a.dest;
        const to = Array.isArray(d) && d[0] && typeof d[0] === "object" ? (await pdf.getPageIndex(d[0])) + 1 : 0;
        out.push(`${a.contentsObj?.str ?? a.contents}: ${i} → ${to}`);
      }
    }
  } finally { await task.destroy(); }
  return out;
}
/** The links `wordPdf(tag)` puts on its page `i` (from 0), when it's page `on` of the result and its next page is
 *  page `to` (pages from 1). */
const three = (tag: string, i: number, on: number, to: number) => [0, 1, 2].map((k) => `${tag}${i}-${k}: ${on} → ${to}`);
/** The bookmarks, flat: "title @page" (pages from 1), indented by level; a web link with its address. */
function marks(doc: PDFDocument): string[] {
  const out: string[] = [], walk = (l: OutlineItem[], depth: number) => { for (const o of l) { const x = o.action instanceof PDFRef ? doc.context.lookup(o.action) : o.action, a = x instanceof PDFDict ? x : undefined, uri = a?.lookup(N("URI")); out.push(`${"  ".repeat(depth)}${o.title} ${o.page !== null ? `@${o.page + 1}` : uri instanceof PDFString ? uri.decodeText() : "-"}`); walk(o.kids, depth + 1); } };
  walk(readOutline(doc), 0);
  return out;
}

test("R28-5 two PDFs as a word processor exports them (no form), combined whole: every link, by a name, a GoTo or a page, goes to its own file's page, and every bookmark, a web link nested in them too", async () => {
  const bytes = await combine([{ kind: "pdf", name: "a.pdf", bytes: await wordPdf("a", 3) }, { kind: "pdf", name: "b.pdf", bytes: await wordPdf("b", 2) }]), out = await PDFDocument.load(bytes);
  const want = [...three("a", 0, 1, 2), ...three("a", 1, 2, 3), ...three("a", 2, 3, 1), ...three("b", 0, 4, 5), ...three("b", 1, 5, 4)];
  assert.deepEqual(linksOf(out), want, "every link kept, each to its own file's page");
  assert.deepEqual(await pdfjsLinks(bytes), want, "and so pdf.js reads them");
  assert.deepEqual(marks(out), ["a @1", "  a heading 1 @1", "    a section 1.1 @1", "    a website https://example.com/a", "  a heading 2 @2", "    a section 2.1 @2", "  a heading 3 @3", "    a section 3.1 @3", "b @4", "  b heading 1 @4", "    b section 1.1 @4", "    b website https://example.com/b", "  b heading 2 @5", "    b section 2.1 @5"]);
  assert.equal(out.catalog.has(N("AcroForm")), false, "no form made for files with none");
});

test("R28-5 in part, in another order, and a page twice: a link stays exactly when the page it goes to came in its copy, and goes to that copy's page", async () => {
  const a = await wordPdf("a", 3), b = await wordPdf("b", 2);
  let out = await PDFDocument.load(await combine([{ kind: "pdf", name: "a.pdf", bytes: a, pages: [2, 0] }, { kind: "pdf", name: "b.pdf", bytes: b, pages: [1] }]));
  assert.deepEqual(linksOf(out), three("a", 2, 1, 2), "a's page 3 goes to its page 1 (here page 2); a's page 1 went to its page 2 and b's page 2 to its page 1, neither here: those links go");
  assert.deepEqual(marks(out).filter((m) => !/^\S/.test(m)), ["  a heading 1 @2", "    a section 1.1 @2", "    a website https://example.com/a", "  a heading 3 @1", "    a section 3.1 @1", "  b website https://example.com/b", "  b heading 2 @3", "    b section 2.1 @3"], "the bookmarks of the pages that came, at their copy's pages; a web link kept, up a level when its heading's page didn't come");
  out = await PDFDocument.load(await combine([{ kind: "pdf", name: "a.pdf", bytes: a, pages: [0, 1, 0, 1] }]));
  assert.deepEqual(linksOf(out), [...three("a", 0, 1, 2), ...three("a", 0, 3, 4)], "each copy's page 1 goes to that copy's page 2 (page 2's links went to page 3, not here)");
});

test("R28-5 inserted: the file's own links keep going to its pages by its own names, and the pages coming in go to theirs; a link whose page didn't come goes", async () => {
  const a = await wordPdf("a", 3), b = await wordPdf("b", 2);
  const ins = await insertFrom(a, b, null, 1), want = [...three("a", 0, 1, 4), ...three("b", 0, 2, 3), ...three("b", 1, 3, 2), ...three("a", 1, 4, 5), ...three("a", 2, 5, 1)];
  let out = await PDFDocument.load(ins);
  assert.deepEqual(linksOf(out), want);
  assert.deepEqual(await pdfjsLinks(ins), want, "and so pdf.js reads them");
  assert.deepEqual(marks(out), ["a heading 1 @1", "  a section 1.1 @1", "  a website https://example.com/a", "a heading 2 @4", "  a section 2.1 @4", "a heading 3 @5", "  a section 3.1 @5"], "the file's own bookmarks, as they were");
  out = await PDFDocument.load(await insertFrom(a, b, [1, 1], 3));
  assert.deepEqual(linksOf(out), [...three("a", 0, 1, 2), ...three("a", 1, 2, 3), ...three("a", 2, 3, 1)], "b's page 2 went to its page 1, which didn't come: its links go, both copies'");
});

test("R28-2 inserting a form's page with its own Clear all on opening: it clears that page's fields, never the file's own (the file's own were pinned after the pages came in, so it was pinned to the file's)", async () => {
  const base = await PDFDocument.create(), p = base.addPage([400, 300]);
  text(base, p, "Amount", 250);
  p.node.set(N("AA"), base.context.obj({ O: act(base, { S: "ResetForm" }) }));
  const other = await PDFDocument.create(), q = other.addPage([400, 300]);
  text(other, q, "Fee", 250);
  q.node.set(N("AA"), other.context.obj({ O: act(other, { S: "ResetForm" }), C: act(other, { S: "ResetForm", Fields: [PDFString.of("Fee")], Flags: 1, Next: act(other, { S: "ResetForm" }) }) }));
  for (const at of [0, 1]) {
    const out = await PDFDocument.load(await insertFrom(await save(base), await save(other), [0], at)), mine = out.getPage(at === 0 ? 1 : 0), theirs = out.getPage(at);
    const on = (pg: PDFPage, k: string) => pg.node.lookup(N("AA"), PDFDict).lookupMaybe(N(k), PDFDict);
    assert.deepEqual(actionTargets(out, on(mine, "O")!), ["Amount"], `inserted at ${at}: the file's own clears its own Amount`);
    assert.deepEqual(actionTargets(out, on(theirs, "O")!), ["Fee"], `inserted at ${at}: the page coming in clears its own Fee`);
    const c = on(theirs, "C")!;
    assert.deepEqual(actionTargets(out, c), ["Fee"], `inserted at ${at}: all but Fee was nothing in its file; its next one, its Clear all, is its own`);
  }
});

test("R28 a plain file's page or link that clears, hides or submits (it has no fields of its own) acts on none of the form's it's combined with or put in; it goes", async () => {
  const form = await PDFDocument.create(), p = form.addPage([400, 300]);
  text(form, p, "Amount", 250); text(form, p, "Fee", 220);
  const plain = await PDFDocument.create(), q = plain.addPage([400, 300]), ctx = plain.context;
  q.node.set(N("AA"), ctx.obj({ O: act(plain, { S: "ResetForm" }), C: act(plain, { S: "SubmitForm", F: PDFString.of("https://forms.example/in") }) }));
  q.node.set(N("Annots"), ctx.obj([ctx.register(ctx.obj({ Type: "Annot", Subtype: "Link", Rect: [0, 0, 50, 50], Contents: PDFString.of("Hide"), A: act(plain, { S: "Hide", T: PDFString.of("Amount"), Next: act(plain, { S: "URI", URI: PDFString.of("https://example.com/") }) }) }))]));
  const check = (out: PDFDocument, at: number, how: string) => {
    const pg = out.getPage(at).node;
    assert.equal(pg.lookupMaybe(N("AA"), PDFDict)?.has(N("O")) ?? false, false, `${how}: its Clear all goes`);
    assert.equal(pg.lookupMaybe(N("AA"), PDFDict)?.has(N("C")) ?? false, false, `${how}: its submit (of every field: the form's coming in) goes`);
    const link = pg.lookup(N("Annots"), PDFArray).lookup(0, PDFDict), a = link.lookup(N("A"), PDFDict);
    assert.equal(a.get(N("S")), N("URI"), `${how}: its hide of Amount (none of its own) goes, its web link stays`);
  };
  check(await PDFDocument.load(await combine([{ kind: "pdf", name: "form.pdf", bytes: await save(form) }, { kind: "pdf", name: "plain.pdf", bytes: await save(plain) }])), 1, "combined");
  check(await PDFDocument.load(await insertFrom(await save(form), await save(plain), [0], 1)), 1, "inserted");
});

test("R28 a file's own lists that act on none of its fields act on none of the fields coming in: a plain file's Clear all and submit, and a form's all but every one of its fields", async () => {
  const plain = await PDFDocument.create(), q = plain.addPage([400, 300]), ctx = plain.context;
  q.node.set(N("AA"), ctx.obj({ O: act(plain, { S: "ResetForm" }) }));
  plain.catalog.set(N("OpenAction"), act(plain, { S: "SubmitForm", F: PDFString.of("https://forms.example/in") }));
  const form = await PDFDocument.create(), p = form.addPage([400, 300]);
  text(form, p, "Fee", 250);
  let out = await PDFDocument.load(await insertFrom(await save(plain), await save(form), [0], 1));
  assert.equal(out.getPage(0).node.lookupMaybe(N("AA"), PDFDict)?.has(N("O")) ?? false, false, "the plain file's Clear all goes (it cleared nothing)");
  assert.equal(out.catalog.has(N("OpenAction")), false, "and its submit on opening (it sent no field; it would send the Fee coming in)");
  const base = await PDFDocument.create(), b = base.addPage([400, 300]);
  text(base, b, "Amount", 250);
  button(base, b, "Clear", 200, act(base, { S: "ResetForm", Fields: [PDFString.of("Amount"), PDFString.of("Clear")], Flags: 1, Next: act(base, { S: "URI", URI: PDFString.of("https://example.com/") }) }));
  out = await PDFDocument.load(await insertFrom(await save(base), await save(form), [0], 1));
  const a = out.getForm().getButton("Clear").acroField.getWidgets()[0].dict.lookup(N("A"), PDFDict);
  assert.equal(a.get(N("S")), N("URI"), "all but Amount and Clear was nothing in the file: it goes (its next one stays), never clearing the Fee coming in");
});

test("R28 a bookmark that runs a script of the file's own, or names its fields: Combine brings the script byte for byte (counted in its note, as Insert, which brings no bookmarks, doesn't count it), never the other", async () => {
  const doc = await PDFDocument.create(), ctx = doc.context, p = doc.addPage([400, 300]);
  text(doc, p, "Amount", 250);
  const code = 'app.alert("Thanks");', root = ctx.nextRef(), one = ctx.nextRef(), two = ctx.nextRef();
  ctx.assign(one, ctx.obj({ Title: PDFString.of("Say thanks"), Parent: root, Next: two, A: ctx.register(act(doc, { S: "JavaScript", JS: PDFString.of(code) })) }));
  ctx.assign(two, ctx.obj({ Title: PDFString.of("Clear"), Parent: root, Prev: one, A: act(doc, { S: "ResetForm" }) }));
  ctx.assign(root, ctx.obj({ Type: "Outlines", First: one, Last: two, Count: 2 }));
  doc.catalog.set(N("Outlines"), root);
  const bytes = await save(doc), other = await wordPdf("b", 1);
  const { bytes: out, notes } = await combineNoted([{ kind: "pdf", name: "a.pdf", bytes }, { kind: "pdf", name: "b.pdf", bytes: other }]);
  assert.deepEqual(notes, [scriptNote("a.pdf", 1)]);
  const o = await PDFDocument.load(out), a = readOutline(o)[0].kids;
  assert.deepEqual(a.map((x) => x.title), ["Say thanks"], "the Clear bookmark (every field: the other file's too) goes");
  const s = o.context.lookup(a[0].action as PDFRef) as PDFDict;
  assert.equal((s.lookup(N("JS")) as PDFString).decodeText(), code, "the script as it was");
  assert.deepEqual(await pageNotes(other, { pages: [{ id: "b0", src: "base", index: 0, rot: 0, box: [0, 0, 0, 0], rotate: 0 }, { id: "x0", src: "o", index: 0, rot: 0, box: [0, 0, 0, 0], rotate: 0 }], objects: [], form: {}, sources: { o: { bytes, name: "a.pdf" } }, fileName: "b.pdf" } as never), [], "Insert brings no bookmarks: nothing to say");
});

test("R28 a file with no form brings its document scripts too, byte for byte, and its note says so", async () => {
  const plain = await PDFDocument.create(), ctx = plain.context;
  plain.addPage([400, 300]);
  const code = "function greet() { app.alert(\"Hello\"); }";
  plain.catalog.set(N("Names"), ctx.obj({ JavaScript: ctx.obj({ Names: [PDFString.of("greet"), ctx.register(act(plain, { S: "JavaScript", JS: PDFString.of(code) }))] }) }));
  const { bytes, notes } = await combineNoted([{ kind: "pdf", name: "a.pdf", bytes: await wordPdf("a", 1) }, { kind: "pdf", name: "greet.pdf", bytes: await save(plain) }]);
  assert.deepEqual(notes, [scriptNote("greet.pdf", 1)]);
  assert.deepEqual(docScripts(await PDFDocument.load(bytes)).map((d) => [d.key, d.js]), [["greet", code]]);
});
