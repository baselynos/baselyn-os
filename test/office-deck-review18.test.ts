// The review's eighteenth round (Codex on office-parity 9b2ee4f): one test per finding, each failing before its fix,
// and the classes behind them: the helper's Put it in is one step (typing ends first through the editor's own path,
// and the deck that leaves is the base; the very copy previewed goes in, with nothing after it that can change the
// deck); a field is one token in every pass of the text diff, its characters kept all together or none of them; and a
// QName with no prefix in a namespace-resolving attribute is the default namespace's, wherever the default goes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strToU8 } from "fflate";
import { openPkg, savePkg, withParts, xmlOf, type Pkg } from "../src/office/deck/pptx/pkg.ts";
import { deckInfo, notesText } from "../src/office/deck/pptx/model.ts";
import * as E from "../src/office/deck/pptx/edit.ts";
import * as H from "../src/office/deck/pptx/helper.ts";
import { saveProblem } from "../src/office/deck/pptx/check.ts";
import { checkXml } from "../src/office/xml-check.ts";
import { parasFromEdit, readParas, writeParas, type EPara } from "../src/office/deck/pptx/text.ts";
import { deep, el, elsOf, first, parse, parseAsWritten, put, write, writeAlone, writeEl, type X } from "../src/office/deck/pptx/xml.ts";
import { TypingEditor, typeInto } from "./office-deck-fuzz.ts";
/** A part as its text reads, declarations and all (what the writer wrote for it): for building a file another program
 *  might write, and for reading what a part's names mean from the text itself. */
const raw = (x: X) => parseAsWritten(write(x));

const FIX = new URL("./fixtures/office/deck/", import.meta.url);
const basic = () => openPkg(readFileSync(new URL("ppt-basic.pptx", FIX)));
const P = "http://schemas.openxmlformats.org/presentationml/2006/main", A = "http://schemas.openxmlformats.org/drawingml/2006/main", XSI = "http://www.w3.org/2001/XMLSchema-instance";
const ok = (p: Pkg) => assert.equal(saveProblem(p), null, "the save check lets it through");
const words = (p: Pkg, part: string, id: string) => H.parasWords(E.shapeParas(p, part, E.keyOfId(xmlOf(p, part)!, id)!));
/** A deck whose second slide has a text box reading `text` (empty: an empty text box, as the Text box button makes). */
function withBox(text?: string): { p: Pkg; part: string; id: string } {
  const p0 = basic(), part = deckInfo(p0).slides[1].part;
  const [p, key] = E.addShape(p0, part, { kind: "text", box: { x: 100, y: 100, w: 400, h: 60 }, ...(text ? { text } : {}) });
  return { p, part, id: E.idOfKey(xmlOf(p, part)!, key)! };
}

// ── 1 and 2: Put it in, while typing ──
test("R18-1. \"A very good result\" tightened to \"A good result\" while it's being typed in: Put it in ends the typing first, so the \"!\" typed next lands on the helper's words", () => {
  const { p, part, id } = withBox("A very good result");
  const ed = new TypingEditor(p, part);
  ed.start(id);
  const prop: H.Proposal = { slide: part, shapes: [{ id, text: "A good result", was: "A very good result" }] }, plan = H.planFor(ed.p, prop);
  // (the text editor left open over the change, its own copy of the words writes the old ones back: what went wrong)
  const open = new TypingEditor(p, part);
  open.start(id); open.install(plan.pkg!); open.type("!");
  assert.equal(words(open.p, part, id), "A very good result!", "an open text editor over the change writes back what it holds");
  // Put it in: typing ends, the very copy previewed goes in, one undo gives back the deck it went into
  assert.equal(H.putIn(plan, prop, ed.settle, ed.install), null, "put in at once: ending the typing changed nothing");
  assert.equal(ed.typing, null, "the typing ended before the change went in");
  assert.equal(ed.p, plan.pkg, "the deck after is exactly the copy previewed");
  assert.equal(ed.past[ed.past.length - 1], plan.base, "one undo gives back exactly the deck it went into");
  ed.start(id); ed.type("!");
  assert.equal(words(ed.p, part, id), "A good result!", "the \"!\" lands on the helper's words");
  ok(ed.p);
});

test("R18-2. typing in an empty text box when new slides are put in: the box goes as the typing ends, before the base is taken, so the change is worked out again without it, goes in as the preview shows it, and one undo gives back exactly the deck it went into", () => {
  const { p, part, id } = withBox();
  const ed = new TypingEditor(p, part);
  ed.start(id);
  const prop: H.Proposal = { slide: part, slides: [{ title: "Next steps", points: ["Ship it"] }] }, plan = H.planFor(ed.p, prop);
  assert.ok(plan.pkg && E.keyOfId(xmlOf(plan.pkg, part)!, id) !== null, "worked out while the box was there");
  const steps = ed.past.length, put: Pkg[] = [];
  const click = (pl: H.Plan) => H.putIn(pl, prop, ed.settle, (next) => { put.push(ed.p); ed.install(next); });
  const again = click(plan);
  assert.ok(again, "ending the typing took the empty box away: worked out again, shown first");
  assert.equal(put.length, 0, "nothing went in on the old preview");
  assert.equal(ed.past.length, steps + 1, "the box went in the typing's own step");
  assert.equal(E.keyOfId(xmlOf(again!.base, part)!, id), null, "worked out on the deck without the box");
  assert.equal(click(again!), null, "the next click puts it in");
  assert.equal(ed.p, again!.pkg, "the deck after is exactly the copy previewed: no box taken away after it");
  assert.equal(ed.past[ed.past.length - 1], again!.base, "one undo gives back exactly the deck it went into");
  assert.equal(deckInfo(ed.p).slides.length, deckInfo(p).slides.length + 1, "the new slide is in");
  assert.equal(again!.first, 2, "and goes to it");
  ok(ed.p);
});

test("R18-1/2 (class). Put it in after typing: in a box with words or an empty one, typed in or not, more typed before the answer lands or not: the deck after is the preview, one undo gives the deck with all that was typed, typing after lands in the new words", () => {
  let seed = 18;
  const rnd = (n: number) => { seed = (seed + 0x6d2b79f5) >>> 0; let z = seed; z = Math.imul(z ^ (z >>> 15), z | 1); z ^= z + Math.imul(z ^ (z >>> 7), z | 61); return Math.floor((((z ^ (z >>> 14)) >>> 0) / 4294967296) * n); };
  const seen = { again: 0, straight: 0, typedAfter: 0 };
  for (let t = 0; t < 60; t++) {
    const empty = rnd(2) === 0, { p, part, id } = withBox(empty ? undefined : "A very good result for the team");
    const ed = new TypingEditor(p, part);
    ed.start(id);
    for (let k = rnd(3); k > 0; k--) ed.type(` w${k}`);
    const typed = E.keyOfId(xmlOf(ed.p, part)!, id) !== null ? words(ed.p, part, id) : null;
    const asked = ed.settle(), alive = E.keyOfId(xmlOf(asked, part)!, id) !== null;
    const prop: H.Proposal = alive && rnd(3) ? { slide: part, shapes: [{ id, text: "A good result", was: words(asked, part, id) }] } : rnd(2) ? { slide: part, notes: [{ part, text: "Say it plainly.", was: notesText(asked, part).trim() }] } : { slide: part, slides: [{ title: "More", points: ["One"] }] };
    // before the answer: typing again, in the box (if it's there) or in a new empty one
    const b = rnd(3);
    if (b === 1 && alive) { ed.start(id); ed.type(" more"); }
    if (b === 2) { const [q, key] = E.addShape(ed.p, part, { kind: "text", box: { x: 10, y: 10, w: 100, h: 40 } }); ed.commit(q); ed.start(E.idOfKey(xmlOf(q, part)!, key)!); }
    const before = ed.p, plan = H.planFor(ed.p, prop), put: Pkg[] = [];
    const click = (pl: H.Plan) => H.putIn(pl, prop, ed.settle, (next) => { put.push(ed.p); ed.install(next); });
    const again = click(plan), last = again ?? plan;
    if (again) { seen.again++; assert.equal(click(again), null); } else seen.straight++;
    assert.equal(again !== null, ed.past.includes(before) && E.endTyping(before, part, null).pkg === before && put[0] !== before, "worked out again exactly when ending the typing changed the deck");
    assert.deepEqual([put.length, ed.p, put[0], ed.past[ed.past.length - 1]], [1, last.pkg, last.base, last.base], "the preview goes in, on the deck it was worked out on, as one undo step");
    if (typed !== null && alive && b !== 1) assert.equal(words(last.base, part, id), typed, "all that was typed is in the deck it went into");
    if (prop.shapes && E.keyOfId(xmlOf(ed.p, part)!, id) !== null) {
      const want = E.shapeParas(ed.p, part, E.keyOfId(xmlOf(ed.p, part)!, id)!).map((q) => ({ ...q, runs: q.runs.map((x) => ({ ...x })) }));
      typeInto(want, "!");
      ed.start(id); ed.type("!");
      assert.equal(words(ed.p, part, id), H.parasWords(want), "typing after lands in the helper's words");
      assert.ok(words(ed.p, part, id).startsWith("A good result"));
      seen.typedAfter++;
    }
    ok(ed.p);
  }
  assert.ok(seen.again > 5 && seen.straight > 5 && seen.typedAfter > 5, JSON.stringify(seen));
});

// ── 3: a field is one token in every pass ──
const body = (...ps: string[]) => readParas(parse(`<p:txBody xmlns:p="${P}" xmlns:a="${A}"><a:bodyPr/>${ps.map((x) => `<a:p>${x}</a:p>`).join("")}</p:txBody>`));
const written = (ps: EPara[]) => { const t = parse(`<p:txBody xmlns:p="${P}" xmlns:a="${A}"><a:bodyPr/></p:txBody>`); writeParas(t, ps); return elsOf(t).filter((k) => k.tag === "a:p").map((k) => writeEl(k)); };
const shown = (ps: EPara[]) => ps.map((q) => q.runs.map((r) => (r.br ? "\n" : r.raw ? "" : r.text)).join("")).join("\n");
const r_ = (t: string, attrs = "") => `<a:r><a:rPr lang="en-US"${attrs}/><a:t>${t}</a:t></a:r>`;
const f_ = (t: string, id: string, attrs = "") => `<a:fld id="{00000000-0000-4000-8000-${id.padStart(12, "0")}}" type="datetime1"><a:rPr lang="en-US"${attrs}/><a:t>${t}</a:t></a:fld>`;
const runsOf = (ps: EPara[]) => ps.map((q) => q.runs.map((r) => [r.text, !!r.fld, r.rPr?.attrs.b ?? ""]));

test("R18-3. a paragraph that's only a date field showing \"May 1\", edited in the notes to \"May 1st deadline\": the field stays whole, the words typed after it", () => {
  const old = body(f_("May 1", "1", ` b="1"`));
  assert.deepEqual(runsOf(parasFromEdit(old, "May 1st deadline")), [[["May 1", true, "1"], ["st deadline", false, "1"]]]);
  // its words changed: no field, never part of one kept as words
  assert.deepEqual(runsOf(parasFromEdit(old, "May 2")), [[["May 2", false, "1"]]]);
  assert.deepEqual(runsOf(parasFromEdit(old, "June 1")).flat().filter((r) => r[1]), []);
  // among other words: the field where it was, what's typed against it outside it
  const due = body(r_("Due ") + f_("May 1", "1", ` b="1"`) + r_(" please"));
  assert.deepEqual(runsOf(parasFromEdit(due, "Due May 1st please")), [[["Due ", false, ""], ["May 1", true, "1"], ["st", false, "1"], [" please", false, ""]]]);
  assert.deepEqual(runsOf(parasFromEdit(due, "Due May 1 please now")), [[["Due ", false, ""], ["May 1", true, "1"], [" please", false, ""], [" now", false, ""]]]);
  // a word run up against it on the left
  assert.deepEqual(runsOf(parasFromEdit(body(r_("x") + f_("May 1", "1", ` b="1"`)), "xMay 1 more")), [[["x", false, ""], ["May 1", true, "1"], [" more", false, "1"]]]);
  // in the notes, through the editor's own edit
  let p = basic();
  const part = deckInfo(p).slides[0].part;
  p = E.setNotes(p, part, "Placeholder");
  const notes = deep(xmlOf(p, deckInfo(p).slides[0].notes!)!, "a:p").find((q) => deep(q, "a:t").some((t) => t.kids.join("") === "Placeholder"))!;
  const parsed = parse(`<a:p xmlns:a="${A}">${f_("May 1", "7")}</a:p>`);
  notes.kids = parsed.kids;
  assert.equal(notesText(p, part), "May 1");
  const q = E.setNotes(p, part, "May 1st deadline"), x = writeEl(xmlOf(q, deckInfo(q).slides[0].notes!)!);
  assert.match(x, /<a:fld id="\{00000000-0000-4000-8000-000000000007\}" type="datetime1"><a:rPr lang="en-US"\/><a:t>May 1<\/a:t><\/a:fld><a:r><a:rPr lang="en-US"\/><a:t>st deadline<\/a:t><\/a:r>/);
});

test("R18-3 (class). random edits a character at a time, inside and against fields of several words: a field stays one exactly when all its characters are still there, together, with nothing typed among them, and then it's whole", () => {
  let seed = Number(process.env.DECK_PROP_SEED ?? 18) >>> 0;
  const rnd = (n: number) => { seed = (seed + 0x6d2b79f5) >>> 0; let z = seed; z = Math.imul(z ^ (z >>> 15), z | 1); z ^= z + Math.imul(z ^ (z >>> 7), z | 61); return Math.floor((((z ^ (z >>> 14)) >>> 0) / 4294967296) * n); };
  type C = { c: string; f: number }; // a character and the field it's in (-1: none; -2: typed)
  const seen = { kept: 0, gone: 0, against: 0 };
  for (let t = 0; t < Number(process.env.DECK_PROP_RUNS ?? 2000); t++) {
    let cp = 0x4e00, ncp = 0xac00, sp = 0x2190, nf = 0;
    const w = () => Array.from({ length: 1 + rnd(3) }, () => String.fromCodePoint(cp++)).join("");
    // (inside a field, its words apart by marks of their own, each a token as a space is: every character of a field
    // is one of a kind, so whether all of them are still there, together, is never in doubt)
    const gap = () => String.fromCodePoint(sp++);
    const xml: string[] = [], cs: C[][] = [];
    for (let q = 1 + rnd(3); q > 0; q--) {
      let inner = "";
      const line: C[] = [];
      for (let k = rnd(5); k > 0; k--) {
        const sep = rnd(3) === 0 ? "" : rnd(4) === 0 ? "-" : " ";
        if (rnd(2)) { const f = nf++, txt = [w(), ...(rnd(2) ? [gap(), w()] : []), ...(rnd(3) === 0 ? [gap(), w()] : [])].join(""); inner += f_(txt, String(f + 1), ` sz="${1000 + f}"`); for (const c of txt) line.push({ c, f }); }
        else { const txt = w(); inner += r_(txt); for (const c of txt) line.push({ c, f: -1 }); }
        if (sep) { inner += r_(sep); line.push({ c: sep, f: -1 }); }
      }
      xml.push(inner); cs.push(line);
    }
    const old = body(...xml);
    let now: C[] = cs.flatMap((line, q) => (q ? [{ c: "\n", f: -1 }, ...line] : line));
    for (let e = 1 + rnd(3); e > 0; e--) {
      const at = rnd(now.length + 1), n = 1 + rnd(3), how = rnd(3);
      const typed = (): C[] => Array.from({ length: 1 + rnd(3) }, () => ({ c: rnd(5) === 0 ? " " : rnd(9) === 0 ? "\n" : String.fromCodePoint(ncp++), f: -2 }));
      if (how === 0) now.splice(at, n);
      else if (how === 1) now.splice(at, 0, ...typed());
      else now.splice(at, n, ...typed());
    }
    const text = now.map((x) => x.c).join(""), out = parasFromEdit(old, text), what = `${JSON.stringify(shown(old))} → ${JSON.stringify(text)} [${xml.join(" ¶ ")}]`;
    assert.equal(shown(out), text, `${what}: the text typed`);
    const flds = new Map(out.flatMap((q) => q.runs.filter((r) => r.fld && r.text).map((r) => [r.rPr!.attrs.sz, r.text] as const)));
    for (let f = 0; f < nf; f++) {
      const mine = cs.flat().filter((x) => x.f === f), at = now.findIndex((x) => x === mine[0]);
      const together = at >= 0 && mine.every((x, k) => now[at + k] === x);
      const sz = String(1000 + f);
      assert.equal(flds.has(sz), together, `${what}: field ${f} (${mine.map((x) => x.c).join("")}) ${together ? "stays a field" : "is gone as a field"}`);
      if (together) assert.equal(flds.get(sz), mine.map((x) => x.c).join(""), `${what}: field ${f} whole`);
      seen[together ? "kept" : "gone"]++;
      if (together && ((now[at - 1] && /\p{L}/u.test(now[at - 1].c)) || (now[at + mine.length] && /\p{L}/u.test(now[at + mine.length].c)))) seen.against++;
    }
  }
  assert.ok(seen.kept > 500 && seen.gone > 100 && seen.against > 50, JSON.stringify(seen));
});

// ── 4: a QName with no prefix is the default namespace's ──
const names = (xml: string) => { const out: string[] = []; assert.equal(checkXml(xml, out), null, xml); return out; };

test("R18-4. an a:bodyPr in a default namespace with xsi:type=\"CT_TextBodyProperties\": the default is written as the a prefix when the part is read, and the type with it", () => {
  let p = basic();
  const part = deckInfo(p).slides[0].part, x = raw(xmlOf(p, part)!);
  const bp = deep(x, "a:bodyPr")[0];
  Object.assign(bp.attrs, { xmlns: A, "xmlns:xsi": XSI, "xsi:type": "CT_TextBodyProperties" });
  const text = writeEl(x);
  assert.ok(names(text).includes(`{${A}}CT_TextBodyProperties`));
  p = openPkg(savePkg(withParts(p, { [part]: strToU8(text) })));
  const back = write(xmlOf(E.setHidden(p, 0, true), part)!);
  assert.match(back, /xsi:type="a:CT_TextBodyProperties"/);
  assert.deepEqual(names(back).filter((n) => n.endsWith("CT_TextBodyProperties")), [`{${A}}CT_TextBodyProperties`], "it names the same type");
  ok(E.setHidden(p, 0, true));
});

test("R18-4 (class). wherever a subtree goes, an xsi:type with no prefix names the type it named: read into the editor's prefixes, standing on its own, its attributes written onto an element elsewhere; and the XML check reads it so", () => {
  // a piece read under a default namespace, written on its own: its type in that namespace, whatever prefix it has now
  const s = elsOf(parse(`<w xmlns="urn:vendor" xmlns:a="${A}" xmlns:xsi="${XSI}"><a:bodyPr xsi:type="T"/></w>`))[0];
  assert.deepEqual(names(writeAlone(s)), ["{urn:vendor}T"]);
  // pasted where it can't be a placeholder: what it takes from the slide's own a:bodyPr (in a vendor's default
  // namespace there) is written onto a body under another default, or none
  let p = basic();
  const sl = deckInfo(p).slides[1], sx = raw(xmlOf(p, sl.part)!);
  const title = deep(sx, "p:sp").find((sp) => ["title", "ctrTitle"].includes(deep(sp, "p:ph")[0]?.attrs.type ?? ""))!;
  const tb = first(title, "p:txBody") ?? put(title, el("p:txBody", {}, [el("a:bodyPr"), el("a:lstStyle"), el("a:p")]), ["p:nvSpPr", "p:spPr", "p:style", "p:txBody", "p:extLst"]);
  const bp = first(tb, "a:bodyPr")!;
  Object.assign(bp.attrs, { xmlns: "urn:vendor", "xmlns:xsi": XSI, "xsi:type": "T", wrap: "square" });
  p = openPkg(savePkg(withParts(p, { [sl.part]: strToU8(writeEl(sx)) })));
  const x0 = xmlOf(p, sl.part)!;
  assert.deepEqual(names(write(x0)), ["{urn:vendor}T"], "read in: the type is the default namespace's, under whatever prefix it has now");
  const key = E.keyOfId(x0, E.shapeId(deep(x0, "p:sp").find((sp) => ["title", "ctrTitle"].includes(deep(sp, "p:ph")[0]?.attrs.type ?? ""))!)!)!;
  const dest = deckInfo(p).slides.find((d) => /slideLayout7/.test(d.layout ?? ""))!.part;
  const [r, [k]] = E.pasteShapes(p, dest, E.copyShapes(p, sl.part, [key])!);
  ok(r);
  const sh = E.find(xmlOf(r, dest)!, k)!.el;
  assert.equal(deep(sh, "p:ph").length, 0, "pasted as a shape of its own");
  const out = write(xmlOf(r, dest)!);
  assert.ok(names(out).includes("{urn:vendor}T"), names(out).join(" "));
  // the check (corrected in round 19): a QName with no prefix is the default namespace's, or in none where none is
  // declared, and either is well-formed; only a prefix nothing declares is refused
  assert.deepEqual(names(`<a:bodyPr xmlns:a="${A}" xmlns:xsi="${XSI}" xsi:type="CT_TextBodyProperties"/>`), ["{}CT_TextBodyProperties"]);
  assert.deepEqual(names(`<r xmlns="${A}"><a:bodyPr xmlns="" xmlns:a="${A}" xmlns:xsi="${XSI}" xsi:type="CT_TextBodyProperties"/></r>`), ["{}CT_TextBodyProperties"]);
  assert.deepEqual(names(`<a:bodyPr xmlns="${A}" xmlns:a="${A}" xmlns:xsi="${XSI}" xsi:type="CT_TextBodyProperties"/>`), [`{${A}}CT_TextBodyProperties`]);
});
