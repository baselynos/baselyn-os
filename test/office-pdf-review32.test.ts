// Review round 32. A link left with nothing to do was decided by its /A and /Dest alone, so a link whose /A died (it
// hid a field that went with its page) but whose /AA /E still opened a web page was taken out, and the web page with
// it. "Nothing left to do" is one rule now (outline.ts actsAtAll): no /A, no /Dest and no /AA trigger with an action,
// read after the actions are pruned; and only what did something before goes. Every path that takes out what's left
// with nothing to do goes by it: a file's own links when pages are deleted or come in (follow.ts pinOwnForm), a copy's
// links (dropDeadLinks), links and bookmarks when pages are deleted (tidy.ts), Combine's bookmarks and a redacted
// copy's links. Round 31's property mixes /AA triggers with /A chains that die.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString, type PDFObject } from "@cantoo/pdf-lib";
import { applyEdits, reorderPages } from "../src/office/pdf/ops.ts";
import { combine } from "../src/office/pdf/combine.ts";
import { actsAtAll } from "../src/office/pdf/outline.ts";

const N = (s: string) => PDFName.of(s);
const save = (doc: PDFDocument) => doc.save({ updateFieldAppearances: false });
const web = (doc: PDFDocument, url: string) => doc.context.obj({ S: "URI", URI: PDFString.of(url) });
/** Two pages, a field "Fee" on page 2, and on page 1 four links: one that hides Fee (by its dictionary) and opens a web page as the
 *  pointer comes in (/AA /E), one that hides Fee alone, one that goes to page 2 by its /Dest with an /AA /E, and one
 *  that goes to page 2 alone. */
async function linked() {
  const doc = await PDFDocument.create(), [p1, p2] = [doc.addPage([400, 400]), doc.addPage([400, 400])], ctx = doc.context;
  const fee = doc.getForm().createTextField("Fee"); fee.addToPage(p2, { x: 20, y: 300, width: 150, height: 18 });
  const link = (id: string, y: number, o: Record<string, PDFObject>) => ctx.register(ctx.obj({ Type: "Annot", Subtype: "Link", Rect: [20, y, 120, y + 20], Border: [0, 0, 0], Contents: PDFString.of(id), ...o } as never));
  const hide = () => ctx.obj({ S: "Hide", T: fee.acroField.ref }); // (the field by its dictionary: an entry that goes with its page)
  p1.node.set(N("Annots"), ctx.obj([
    link("hide + enter", 20, { A: hide(), AA: ctx.obj({ E: web(doc, "https://example.com/enter") }) }),
    link("hide", 50, { A: hide() }),
    link("dest + enter", 80, { Dest: ctx.obj([p2.ref, "Fit"]), AA: ctx.obj({ E: web(doc, "https://example.com/enter") }) }),
    link("dest", 110, { Dest: ctx.obj([p2.ref, "Fit"]) }),
  ]));
  return save(doc);
}
/** Each link on page 1: its words, and what it does (its /A's kind, "dest" when it has one, "enter" for /AA /E). */
async function links(bytes: Uint8Array): Promise<string[]> {
  const doc = await PDFDocument.load(bytes), an = doc.getPage(0).node.lookupMaybe(N("Annots"), PDFArray);
  return (an?.asArray() ?? []).map((x) => doc.context.lookup(x) as PDFDict).filter((l) => l.get(N("Subtype")) === N("Link")).map((l) => {
    const does = [l.lookupMaybe(N("A"), PDFDict)?.get(N("S"))?.toString(), l.has(N("Dest")) ? "dest" : undefined, l.lookupMaybe(N("AA"), PDFDict)?.lookupMaybe(N("E"), PDFDict)?.get(N("S")) === N("URI") ? "enter" : undefined].filter(Boolean);
    return `${(l.lookup(N("Contents")) as PDFString).decodeText()}: ${does.join(", ")}`;
  });
}
const KEPT = ["hide + enter: enter", "dest + enter: enter"];

test("R32 page 2 deleted (Fee goes with it): a link whose /A hid Fee but whose /AA /E opens a web page keeps the web page (it was taken out); one with nothing left goes; a /Dest to page 2 goes, and the link with it unless its /AA still does something", async () => {
  assert.deepEqual(await links(await reorderPages(await linked(), [0])), KEPT);
});

test("R32 the same with another file's page coming in (the file's own lists pinned first): the link keeps its web page", async () => {
  const other = await PDFDocument.create(); other.addPage([400, 400]);
  const page = (id: string, src: string, index: number) => ({ id, src, index, rot: 0, box: [0, 0, 0, 0], rotate: 0 });
  const out = await applyEdits(await linked(), { pages: [page("b0", "base", 0), page("x0", "o", 0)], objects: [], form: {}, sources: { o: { bytes: await save(other), name: "other.pdf" } } } as never);
  assert.deepEqual(await links(out), KEPT);
});

test("R32 combined without page 2 (a copy): the same, by the same rule", async () => {
  assert.deepEqual(await links(await combine([{ kind: "pdf", name: "a.pdf", bytes: await linked(), pages: [0] }])), KEPT);
  assert.deepEqual(await links(await combine([{ kind: "pdf", name: "a.pdf", bytes: await linked() }])), ["hide + enter: /Hide, enter", "hide: /Hide", "dest + enter: dest, enter", "dest: dest"], "whole: everything as it was");
});

test("R32 the one rule: an /A, a /Dest, or an /AA trigger holding an action; an empty /AA, a null or an empty array are nothing", async () => {
  const doc = await PDFDocument.create(), ctx = doc.context;
  const d = (o: Record<string, unknown>) => ctx.obj(o as never) as PDFDict;
  assert.deepEqual([
    actsAtAll(ctx, d({ A: web(doc, "https://example.com/") })), actsAtAll(ctx, d({ Dest: [0, "Fit"] })), actsAtAll(ctx, d({ AA: { E: web(doc, "https://example.com/") } })), actsAtAll(ctx, d({ AA: { E: ctx.register(web(doc, "https://example.com/")) } })),
    actsAtAll(ctx, d({})), actsAtAll(ctx, d({ AA: {} })), actsAtAll(ctx, d({ A: null })), actsAtAll(ctx, d({ Dest: [] })), actsAtAll(ctx, d({ AA: { E: null } })), actsAtAll(ctx, { A: undefined }),
  ], [true, true, true, true, false, false, false, false, false, false]);
});
