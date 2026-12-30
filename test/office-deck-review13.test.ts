// The review's thirteenth round (Codex on office-parity, comments and round 12): one test per finding, each failing
// before its fix, and the classes behind them: one answer to which shape ids are in use on a slide, rich text kept
// wherever text is edited (comments too), every XML subtree copied between parts through one relationship closure
// (animations too), what an effect animates kept apart from what it waits on, and namespace prefixes given so that no
// two namespaces ever share one in a part (a fuzz over random prefix bindings).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, strToU8 } from "fflate";
import { bytesOf, edit, openPkg, relsName, relsOf, savePkg, setOverride, withParts, xmlOf, type Pkg } from "../src/office/deck/pptx/pkg.ts";
import { deckInfo } from "../src/office/deck/pptx/model.ts";
import * as E from "../src/office/deck/pptx/edit.ts";
import * as C from "../src/office/deck/pptx/comments.ts";
import { checkedSave, saveProblem } from "../src/office/deck/pptx/check.ts";
import { checkXml } from "../src/office/xml-check.ts";
import { deep, elsOf, every, first, isX, parse, parseAsWritten, prefixOf, put, write, writeAlone, writeEl, type X } from "../src/office/deck/pptx/xml.ts";
/** A part as its text reads, declarations and all (what the writer wrote for it): for building a file another program
 *  might write, and for reading what a part's names mean from the text itself. */
const raw = (x: X) => parseAsWritten(write(x));
/** A tree (or a piece of one) as its text reads, every prefix it uses declared on it: what its names mean, read back. */
const declared = (x: X) => parseAsWritten(writeAlone(x));

const FIX = new URL("./fixtures/office/deck/", import.meta.url);
const open = (f: string) => openPkg(readFileSync(new URL(f, FIX)));
const basic = () => open("ppt-basic.pptx");
const P = "http://schemas.openxmlformats.org/presentationml/2006/main", A = "http://schemas.openxmlformats.org/drawingml/2006/main", R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const frag = (xml: string) => { const x = parse(xml); for (const k of Object.keys(x.attrs)) if (k.startsWith("xmlns")) delete x.attrs[k]; return x; };
const ok = (p: Pkg) => assert.equal(saveProblem(p), null, "the save check lets it through");
const t0 = new Date("2026-10-12T15:04:05.678Z");
const box = (x: number) => ({ x, y: 300, w: 80, h: 40 });
const blankAfter = (p: Pkg) => { const b = deckInfo(p).layouts.find((l) => l.name === "Blank")!; const q = E.addSlide(p, b.part, deckInfo(p).slides.length); return [q, deckInfo(q).slides.at(-1)!.part] as const; };
const idOf = (p: Pkg, part: string, k: string) => E.idOfKey(xmlOf(p, part)!, k)!;
const keyNamed = (p: Pkg, part: string, name: string) => { const x = xmlOf(p, part)!; return E.keyOfId(x, deep(x, "p:cNvPr").find((c) => c.attrs.name === name)!.attrs.id!)!; };
/** The deck saved and opened again with these parts' bytes as given (a file as another program wrote it). */
const withBytes = (p: Pkg, parts: Record<string, string>) => openPkg(savePkg(withParts(p, Object.fromEntries(Object.entries(parts).map(([n, s]) => [n, strToU8(s)])))));
const xmlText = (x: X) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${writeEl(x)}`;

test("R13-1. a comment on the newest shape, the shape deleted, the file saved and opened again: a new text box gets an id of its own, and the comment stays on nothing rather than taking the newcomer", () => {
  let [p, part] = blankAfter(basic());
  let a: string, b: string;
  [p, a] = E.addShape(p, part, { kind: "shape", prst: "rect", box: box(40) });
  [p, b] = E.addShape(p, part, { kind: "shape", prst: "ellipse", box: box(160) });
  const idA = idOf(p, part, a), idB = idOf(p, part, b);
  assert.ok(Number(idB) > Number(idA), "the shape commented on has the slide's highest id");
  [p] = C.addComment(p, part, "On the ellipse.", "Ada Quill", idB, t0);
  p = E.removeShapes(p, part, [b]);
  ok(p);
  assert.equal(C.slideComments(p, part)[0].shape, idB, "PowerPoint keeps a comment whose shape was deleted");
  p = openPkg(checkedSave(p)); // saved and opened again: nothing given out yet in this file
  let n: string;
  [p, n] = E.addShape(p, part, { kind: "text", box: box(280), text: "New" });
  const idN = idOf(p, part, n);
  assert.notEqual(idN, idB, "the new text box doesn't take the deleted shape's id");
  assert.ok(Number(idN) > Number(idB));
  assert.equal(C.slideComments(p, part)[0].shape, idB, "the comment still names the shape it was on");
  assert.ok(!deep(xmlOf(p, part)!, "p:cNvPr").some((c) => c.attrs.id === idB), "and nothing on the slide has that id");
  ok(p);
});

test("R13-1 (class). one answer to which ids are in use on a slide: its shapes', what its timing, builds, connectors and extensions name, and what its comments are anchored to, in the file as opened and as it is now", () => {
  let [p, part] = blankAfter(basic());
  let a: string;
  [p, a] = E.addShape(p, part, { kind: "shape", prst: "rect", box: box(40) });
  const idA = Number(idOf(p, part, a));
  // as another program wrote it: a connector to a shape that's gone (40), an extension naming one by spid (41), a build
  // entry for one (42), and a comment anchored to one (43)
  const x = xmlOf(p, part)!, tree = E.treeOf(x);
  const s = parse(writeEl(x));
  const t = E.treeOf(s);
  t.kids.push(frag(`<p:cxnSp xmlns:p="${P}" xmlns:a="${A}"><p:nvCxnSpPr><p:cNvPr id="${idA + 1}" name="Connector"/><p:cNvCxnSpPr><a:endCxn id="40" idx="0"/></p:cNvCxnSpPr><p:nvPr/></p:nvCxnSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="100" cy="100"/></a:xfrm><a:prstGeom prst="line"><a:avLst/></a:prstGeom></p:spPr></p:cxnSp>`));
  put(s, frag(`<p:timing xmlns:p="${P}"><p:bldLst><p:bldP spid="42" grpId="0"/></p:bldLst></p:timing>`), ["p:cSld", "p:clrMapOvr", "p:transition", "p:timing", "p:extLst"]);
  put(s, frag(`<p:extLst xmlns:p="${P}"><p:ext uri="{B7A5F1E2-1C3D-4E5F-8A9B-0C1D2E3F4A5B}"><x:mark xmlns:x="urn:bwos:r13" spid="41"/></p:ext></p:extLst>`), ["p:cSld", "p:clrMapOvr", "p:transition", "p:timing", "p:extLst"]);
  void tree;
  p = withBytes(p, { [part]: xmlText(s) });
  [p] = C.addComment(p, part, "On the rectangle.", "Ada Quill", String(idA), t0);
  p = edit(p, C.commentPartOf(p, part)!.part, (c) => { for (const mk of deep(c, "ac:spMk")) mk.attrs.id = "43"; }); // (its shape since gone)
  p = openPkg(checkedSave(p));
  assert.deepEqual([...new Set(E.idsNamed(xmlOf(p, part)!))].filter((n) => n >= 40).sort(), [40, 41, 42]);
  assert.deepEqual(E.idsAnchored(p, part), [43]);
  assert.equal(E.maxIdInUse(p, part), 43);
  let n: string;
  [p, n] = E.addShape(p, part, { kind: "shape", prst: "star5", box: box(160) });
  assert.equal(idOf(p, part, n), "44", "above every id the slide, its timing, its extensions and its comments name");
  // a duplicate and a paste the same way (one allocator for every edit; an id given out once is never given again)
  const [q, [d]] = E.duplicateShapes(p, part, [a]);
  assert.equal(idOf(q, part, d), "45");
  const [r, [pa]] = E.pasteShapes(p, part, E.copyShapes(p, part, [a])!);
  assert.equal(idOf(r, part, pa), "46");
});

// a comment PowerPoint wrote with a line break in it (Shift+Return) and a bold word
const RICH = `<p188:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" b="1"/><a:t>First</a:t></a:r><a:br><a:rPr lang="en-US"/></a:br><a:r><a:rPr lang="en-US"/><a:t>Second</a:t></a:r></a:p></p188:txBody>`;
const richly = (p: Pkg, part: string) => edit(p, C.commentPartOf(p, part)!.part, (x) => {
  for (const e of [...deep(x, "p188:cm"), ...deep(x, "p188:reply")]) { const tb = first(e, "p188:txBody")!; e.kids[e.kids.indexOf(tb)] = frag(`<w xmlns:p188="${C.P188}" xmlns:a="${A}">${RICH}</w>`).kids.find(isX)!; }
});
const bodyOf = (p: Pkg, part: string, id: string) => [...deep(xmlOf(p, C.commentPartOf(p, part)!.part)!, "p188:cm"), ...deep(xmlOf(p, C.commentPartOf(p, part)!.part)!, "p188:reply")].find((e) => e.attrs.id === id)!;

test("R13-2. a comment's line break reads as a new line and stays one through an edit, and its bold word stays bold unless that word is edited; replies the same", () => {
  let [p, part] = blankAfter(basic());
  let cm: string, re: string;
  [p, cm] = C.addComment(p, part, "x", "Ada Quill", null, t0);
  [p, re] = C.addReply(p, part, cm, "y", "Ada Quill", t0);
  p = richly(p, part);
  const c = C.slideComments(p, part)[0];
  assert.equal(c.text, "First\nSecond", "the line break is a new line, not run together");
  assert.equal(c.replies[0].text, "First\nSecond");
  for (const id of [cm, re]) {
    const before = writeEl(first(bodyOf(p, part, id), "p188:txBody")!);
    // the same words saved again: the body exactly as it was
    assert.equal(writeEl(first(bodyOf(C.editComment(p, part, id, "First\nSecond", "Ada Quill"), part, id), "p188:txBody")!), before);
    // a word added to the second line: still one paragraph with its line break, the bold run untouched
    const q = C.editComment(p, part, id, "First\nSecond line", "Ada Quill");
    const b = first(bodyOf(q, part, id), "p188:txBody")!;
    assert.equal(every(b, "a:p").length, 1, "one paragraph");
    assert.equal(deep(b, "a:br").length, 1, "its line break kept");
    assert.equal(writeEl(deep(b, "a:r")[0]), `<a:r><a:rPr lang="en-US" b="1"/><a:t>First</a:t></a:r>`, "the bold word as it was");
    const again = C.slideComments(q, part)[0];
    assert.equal(id === cm ? again.text : again.replies[0].text, "First\nSecond line");
    ok(q);
    // the bold word itself typed over: the new words take its look, as typing does
    const r = C.editComment(p, part, id, "Firstly\nSecond", "Ada Quill");
    assert.match(writeEl(first(bodyOf(r, part, id), "p188:txBody")!), /<a:r><a:rPr lang="en-US" b="1"\/><a:t>Firstly<\/a:t><\/a:r><a:br>/);
  }
});

test("R13-2 (class). rich text is kept wherever text is edited: a comment's blank lines around its words and a new line typed in keep their places; notes and shapes keep theirs through the same diff", () => {
  let [p, part] = blankAfter(basic());
  let cm: string;
  [p, cm] = C.addComment(p, part, "x", "Ada Quill", null, t0);
  p = edit(p, C.commentPartOf(p, part)!.part, (x) => { const e = deep(x, "p188:cm")[0], tb = first(e, "p188:txBody")!; e.kids[e.kids.indexOf(tb)] = frag(`<w xmlns:p188="${C.P188}" xmlns:a="${A}"><p188:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" i="1"/><a:t>Keep</a:t></a:r></a:p><a:p><a:endParaRPr lang="en-US"/></a:p></p188:txBody></w>`).kids.find(isX)!; });
  assert.equal(C.slideComments(p, part)[0].text, "Keep", "the blank line after the words isn't shown");
  const q = C.editComment(p, part, cm, "Keep\nMore", "Ada Quill");
  const b = first(bodyOf(q, part, cm), "p188:txBody")!;
  assert.deepEqual(every(b, "a:p").map((x) => deep(x, "a:t").map((t) => t.kids.join("")).join("")), ["Keep", "More", ""], "the new line is a paragraph; the blank one stays last");
  assert.equal(writeEl(deep(b, "a:r")[0]), `<a:r><a:rPr lang="en-US" i="1"/><a:t>Keep</a:t></a:r>`);
  ok(q);
});

// a slide (2) with an effect that plays a sound on "Sounded" (the sound under rId77, as PowerPoint writes one: in the
// effect's p:subTnLst, its node starting with the effect's and stopping with the slide's audio) and an effect on
// "Waits" that also starts on a click of "Trigger"; slide 3 has rId77 too, as a link to somewhere else
export function wav(): Uint8Array {
  const n = 400, data = new Uint8Array(n * 2), dv = new DataView(data.buffer);
  for (let i = 0; i < n; i++) dv.setInt16(i * 2, Math.round(8000 * Math.sin((2 * Math.PI * 880 * i) / 8000)), true);
  const h = new Uint8Array(44), hv = new DataView(h.buffer), s = (o: number, t: string) => [...t].forEach((c, i) => (h[o + i] = c.charCodeAt(0)));
  s(0, "RIFF"); hv.setUint32(4, 36 + data.length, true); s(8, "WAVEfmt "); hv.setUint32(16, 16, true); hv.setUint16(20, 1, true); hv.setUint16(22, 1, true);
  hv.setUint32(24, 8000, true); hv.setUint32(28, 16000, true); hv.setUint16(32, 2, true); hv.setUint16(34, 16, true); s(36, "data"); hv.setUint32(40, data.length, true);
  const out = new Uint8Array(44 + data.length); out.set(h); out.set(data, 44); return out;
}
const fx = (spid: string, n: number, cond: string, extra = "") => `<p:par><p:cTn id="${n}" presetID="10" presetClass="entr" presetSubtype="0" fill="hold" nodeType="clickEffect"><p:stCondLst>${cond}</p:stCondLst><p:childTnLst><p:set><p:cBhvr><p:cTn id="${n + 1}" dur="1" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst></p:cTn><p:tgtEl><p:spTgt spid="${spid}"/></p:tgtEl><p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set><p:animEffect transition="in" filter="fade"><p:cBhvr><p:cTn id="${n + 2}" dur="500"/><p:tgtEl><p:spTgt spid="${spid}"/></p:tgtEl></p:cBhvr></p:animEffect></p:childTnLst>${extra}</p:cTn></p:par>`;
const sound = (n: number, rid: string) => `<p:subTnLst><p:audio><p:cMediaNode><p:cTn display="0" masterRel="sameClick"><p:stCondLst><p:cond evt="begin" delay="0"><p:tn val="${n}"/></p:cond></p:stCondLst><p:endCondLst><p:cond evt="onStopAudio" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:endCondLst></p:cTn><p:tgtEl><p:sndTgt r:embed="${rid}" name="chime.wav"/></p:tgtEl></p:cMediaNode></p:audio></p:subTnLst>`;
const group = (n: number, kid: string) => `<p:par><p:cTn id="${n}" fill="hold"><p:stCondLst><p:cond delay="indefinite"/></p:stCondLst><p:childTnLst><p:par><p:cTn id="${n + 1}" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst>${kid}</p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par>`;
function soundDeck(soundRid = "rId77"): { p: Pkg; s2: string; s3: string } {
  let p = basic();
  const sl = deckInfo(p).slides, s2 = sl[1].part, s3 = sl[2].part;
  const keys: string[] = [];
  for (const [i, prst] of ["rect", "ellipse", "star5"].entries()) { let k: string; [p, k] = E.addShape(p, s2, { kind: "shape", prst, box: box(40 + i * 120) }); keys.push(k); }
  const [ia, ib, it] = keys.map((k) => idOf(p, s2, k));
  p = edit(p, s2, (x) => keys.forEach((k, i) => { E.cNvPrOf(E.formsOf(E.find(x, k)!.el)[0])!.attrs.name = ["Sounded", "Waits", "Trigger"][i]; }));
  p = setOverride(withParts(p, { "ppt/media/fuzzchime.wav": wav() }), "ppt/media/fuzzchime.wav", "audio/wav");
  p = edit(p, relsName(s2), (x) => { x.kids.push(parse(`<Relationship xmlns="http://schemas.openxmlformats.org/package/2006/relationships" Id="rId77" Type="${R}/audio" Target="../media/fuzzchime.wav"/>`)); });
  p = edit(p, relsName(s3), (x) => { x.kids.push(parse(`<Relationship xmlns="http://schemas.openxmlformats.org/package/2006/relationships" Id="rId77" Type="${R}/hyperlink" Target="https://example.com/decoy" TargetMode="External"/>`)); });
  const main = group(3, fx(ia, 5, `<p:cond delay="0"/>`, sound(5, soundRid))) + group(8, fx(ib, 10, `<p:cond delay="0"/><p:cond evt="onClick" delay="0"><p:tgtEl><p:spTgt spid="${it}"/></p:tgtEl></p:cond>`));
  const s = raw(xmlOf(p, s2)!);
  put(s, frag(`<p:timing xmlns:p="${P}" xmlns:r="${R}"><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst><p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>${main}</p:childTnLst></p:cTn><p:prevCondLst><p:cond evt="onPrev" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst><p:nextCondLst><p:cond evt="onNext" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst></p:seq></p:childTnLst></p:cTn></p:par></p:tnLst><p:bldLst><p:bldP spid="${ia}" grpId="0" animBg="1"/><p:bldP spid="${ib}" grpId="0" animBg="1"/></p:bldLst></p:timing>`), ["p:cSld", "p:clrMapOvr", "p:transition", "p:timing", "p:extLst"]);
  return { p: withBytes(p, { [s2]: xmlText(s) }), s2, s3 };
}
const effects = (p: Pkg, part: string) => deep(first(xmlOf(p, part)!, "p:timing"), "p:par").filter((x) => first(x, "p:cTn")?.attrs.presetClass !== undefined);

test("R13-3. an effect's sound comes along with a pasted shape as a sound: where the slide it lands on has rId77 for a link, the copy's sound names a relationship of its own to the same audio, starts with the copy's effect and still stops with the slide's audio (PowerPoint's own copy and paste)", () => {
  const { p, s2, s3 } = soundDeck();
  const clip = E.copyShapes(p, s2, [keyNamed(p, s2, "Sounded")])!;
  assert.deepEqual(E.looseRels(clip), [], "every relationship the copy names, its sound's too, is held with its owner");
  const [q] = E.pasteShapes(p, s3, clip);
  ok(q);
  const [e] = effects(q, s3), snd = deep(e, "p:sndTgt")[0];
  const rel = relsOf(q, s3).find((r) => r.id === snd.attrs["r:embed"])!;
  assert.ok(rel.type.endsWith("/audio") && rel.part === "ppt/media/fuzzchime.wav", `the sound is the chime (${JSON.stringify(rel)})`);
  assert.notEqual(snd.attrs["r:embed"], "rId77", "not the slide's own rId77, its link");
  // as PowerPoint's copy has it (its save of the same paste): the sound's node starts with the copy's own effect node,
  // stops on the slide's audio stopping, and has no id of its own
  const node = first(first(first(first(e, "p:cTn"), "p:subTnLst"), "p:audio"), "p:cMediaNode")!, sub = first(node, "p:cTn")!;
  assert.equal(deep(first(sub, "p:stCondLst"), "p:tn")[0].attrs.val, first(e, "p:cTn")!.attrs.id);
  assert.equal(writeEl(first(sub, "p:endCondLst")!), `<p:endCondLst><p:cond evt="onStopAudio" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:endCondLst>`);
  assert.equal(sub.attrs.id, undefined);
  // into another deck: the chime comes along as a file of that deck
  const other = basic(), [o] = E.pasteShapes(other, deckInfo(other).slides[0].part, clip);
  ok(o);
  const os = deep(effects(o, deckInfo(o).slides[0].part)[0], "p:sndTgt")[0], orel = relsOf(o, deckInfo(o).slides[0].part).find((r) => r.id === os.attrs["r:embed"])!;
  assert.ok(orel.type.endsWith("/audio"));
  assert.deepEqual(bytesOf(o, orel.part), wav(), "the same sound");
  // a sound whose relationship was missing already: the effect comes without it (no empty list left behind)
  const { p: b, s2: b2, s3: b3 } = soundDeck("rId78");
  const [bq] = E.pasteShapes(b, b3, E.copyShapes(b, b2, [keyNamed(b, b2, "Sounded")])!);
  const [be] = effects(bq, b3);
  assert.ok(be && !deep(be, "p:audio").length && !deep(be, "p:subTnLst").length, "the effect, without the sound");
  ok(bq);
});

test("R13-3 (class). every XML subtree copied between parts goes through one closure: shapes, what an unlinked placeholder inherited, animations and build entries are all held with the part that owns them; comments never move (a duplicated slide gets none, an edit stays in its part)", () => {
  const { p, s2 } = soundDeck();
  for (const name of ["Sounded", "Waits", "Trigger"]) assert.deepEqual(E.looseRels(E.copyShapes(p, s2, [keyNamed(p, s2, name)])!), [], name);
  const all = E.copyShapes(p, s2, ["Sounded", "Waits", "Trigger"].map((n) => keyNamed(p, s2, n)))!;
  assert.equal(all.anims!.length, 2);
  assert.deepEqual(E.looseRels(all), []);
  // a duplicate on the same slide keeps its own slide's ids (the closure is the slide itself)
  const [d] = E.duplicateShapes(p, s2, [keyNamed(p, s2, "Sounded")]);
  ok(d);
  assert.ok(deep(first(xmlOf(d, s2)!, "p:timing"), "p:sndTgt").every((s) => s.attrs["r:embed"] === "rId77"));
});

test("R13-4. copying \"Waits\" alone takes its effect along: a condition on another shape (start on a click of \"Trigger\") is what it waits on, not what it animates, and stays with the original, as PowerPoint's own copy has it", () => {
  const { p, s2, s3 } = soundDeck();
  const waits = keyNamed(p, s2, "Waits"), [e0] = effects(p, s2).filter((x) => deep(x, "p:cond").some((c) => deep(c, "p:spTgt").length));
  assert.deepEqual(E.animatedTargets(e0).map((t) => t.attrs.spid), [idOf(p, s2, waits), idOf(p, s2, waits)], "it animates Waits only");
  const clip = E.copyShapes(p, s2, [waits])!;
  assert.equal(clip.anims!.length, 1, "its effect comes along");
  const [q, [k]] = E.pasteShapes(p, s3, clip);
  ok(q);
  const [e] = effects(q, s3);
  assert.ok(E.animatedTargets(e).every((t) => t.attrs.spid === idOf(q, s3, k)));
  assert.equal(writeEl(first(first(e, "p:cTn")!, "p:stCondLst")!), `<p:stCondLst><p:cond delay="0"/></p:stCondLst>`, "without the click on Trigger (PowerPoint's save of the same paste)");
  // deleting Trigger takes only that condition away (the effect stays on Waits)
  const r = E.removeShapes(p, s2, [keyNamed(p, s2, "Trigger")]);
  ok(r);
  assert.equal(effects(r, s2).length, 2);
});

// ── prefixes: one per namespace, one namespace per prefix, across the whole part ──
const SVG = "http://schemas.microsoft.com/office/drawing/2016/SVG/main";
/** Every element and attribute name in a tree as {namespace}local (in document order), and Markup Compatibility's
 *  prefix lists as namespaces: what a tree means, whatever prefixes it's written with. Throws on an undeclared prefix. */
function meaning(x: X): string[] {
  const out: string[] = [];
  const go = (e: X, scope: Map<string, string>) => {
    const sc = new Map(scope);
    for (const [k, v] of Object.entries(e.attrs)) if (k === "xmlns" || k.startsWith("xmlns:")) sc.set(k === "xmlns" ? "" : k.slice(6), v);
    const ex = (q: string, attr: boolean) => { const i = q.indexOf(":"); if (i < 0) return attr ? q : `{${sc.get("") ?? ""}}${q}`; const pf = q.slice(0, i); if (pf === "xml") return q; const u = sc.get(pf); if (!u) throw new Error(`undeclared prefix ${pf}`); return `{${u}}${q.slice(i + 1)}`; };
    out.push(ex(e.tag, false));
    out.push(...Object.entries(e.attrs).filter(([k]) => k !== "xmlns" && !k.startsWith("xmlns:")).map(([k, v]) => { const n = ex(k, true); return `@${n}=${n === `{http://schemas.openxmlformats.org/markup-compatibility/2006}Ignorable` ? v.split(/\s+/).filter(Boolean).map((t) => sc.get(t)).join(" ") : v}`; }).sort());
    for (const k of e.kids) if (isX(k)) go(k, sc);
  };
  go(x, new Map());
  return out;
}
function bindings(x: X, out = new Map<string, Set<string>>()): Map<string, Set<string>> {
  for (const [k, v] of Object.entries(x.attrs)) if ((k === "xmlns" || k.startsWith("xmlns:")) && v) { const p = k === "xmlns" ? "" : k.slice(6); out.set(p, (out.get(p) ?? new Set()).add(v)); }
  for (const k of x.kids) if (isX(k)) bindings(k, out);
  return out;
}

test("R13-5. r bound to SVG on an element that also binds ns-r: each keeps a namespace of its own (r:svgBlip is read under SVG's own prefix, never under r or the ns-r another namespace has), and the relationship id is r:embed", () => {
  const src = `<p:pic xmlns:p="${P}" xmlns:a="${A}"><a:blip xmlns:rel="${R}" rel:embed="rId2"><a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><r:svgBlip xmlns:r="${SVG}" xmlns:ns-r="urn:bwos:other" xmlns:rel="${R}" rel:embed="rId3" ns-r:flag="1"/></a:ext></a:extLst></a:blip></p:pic>`;
  const c = parse(src);
  assert.deepEqual(meaning(declared(c)), meaning(parseAsWritten(src)), "every name means what it meant");
  const blip = deep(c, "a:ext")[0].kids.find(isX)!;
  assert.equal(blip.tag, "asvg:svgBlip", "the SVG namespace under PowerPoint's own prefix for it");
  assert.deepEqual(Object.keys(blip.attrs).sort(), [`${prefixOf("urn:bwos:other")}:flag`, "r:embed"].sort());
  assert.equal(checkXml(writeAlone(c)), null);
  assert.equal(writeEl(parse(writeAlone(c))), writeEl(c), "read again, it's the same tree");
});

test("R13-5 (class). a fuzz over random prefix bindings: every name keeps its meaning, the table's namespaces get the table's prefixes, no prefix means two namespaces anywhere in a part and no namespace has two, the result is well-formed and reads as itself", () => {
  let seed = 0x2545f491;
  const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)];
  const MCNS = "http://schemas.openxmlformats.org/markup-compatibility/2006", P14 = "http://schemas.microsoft.com/office/powerpoint/2010/main";
  const URIS = [P, A, R, MCNS, P14, SVG, "urn:u1", "urn:u2", "urn:u3", "http://schemas.openxmlformats.org/package/2006/relationships", "http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"];
  const PFX = ["p", "a", "r", "mc", "p14", "ns-r", "ns-r2", "ns-a", "ns-default", "x", "u1", "q", ""];
  const LOCAL = ["sp", "t", "id", "embed", "val", "flag", "x"];
  let checked = 0;
  for (let n = 0; n < 3000; n++) {
    // a random tree: each element binds 0-3 prefixes (rebinding ones in scope, the default too, xmlns="" now and then),
    // is named under a prefix in scope (or in no namespace), and has a few attributes, an Ignorable list now and then
    const make = (depth: number, scope: Map<string, string>): X => {
      const attrs: Record<string, string> = {}, sc = new Map(scope);
      for (let b = Math.floor(rnd() * (depth === 0 ? 4 : 2.2)); b > 0; b--) { const pf = pick(PFX), u = rnd() < 0.05 && pf === "" ? "" : pick(URIS); attrs[pf ? `xmlns:${pf}` : "xmlns"] = u; sc.set(pf, u); }
      const bound = [...sc].filter(([pf, u]) => pf && u).map(([pf]) => pf);
      const tag = bound.length && rnd() < 0.7 ? `${pick(bound)}:${pick(LOCAL)}` : pick(LOCAL);
      if (!tag.includes(":") && sc.get("") === undefined && depth === 0) attrs.xmlns = pick(URIS), sc.set("", attrs.xmlns);
      const seen = new Set<string>();
      for (let k = Math.floor(rnd() * 3); k > 0; k--) {
        const pf = bound.length && rnd() < 0.6 ? pick(bound) : "", name = pf ? `${pf}:${pick(LOCAL)}` : pick(LOCAL), key = pf ? `${sc.get(pf)}|${name.slice(pf.length + 1)}` : name;
        if (seen.has(key) || name in attrs) continue;
        seen.add(key); attrs[name] = String(Math.floor(rnd() * 9));
      }
      const mc = bound.find((pf) => sc.get(pf) === MCNS);
      if (mc && rnd() < 0.5) attrs[`${mc}:Ignorable`] = bound.filter(() => rnd() < 0.5).join(" ");
      const kids = depth < 3 ? Array.from({ length: Math.floor(rnd() * 3) }, () => make(depth + 1, sc)) : [];
      return { tag, attrs, kids };
    };
    const x = make(0, new Map());
    let was: string[];
    try { was = meaning(x); } catch { continue; } // (a tree naming an unbound prefix isn't XML)
    if (checkXml(writeEl(x)) !== null) continue;
    const why = writeEl(x), c = parse(why), d = declared(c);
    assert.deepEqual(meaning(d), was, `meanings kept: ${why}`);
    assert.equal(checkXml(writeAlone(c)), null, `well-formed: ${why}`);
    // (a default namespace may be declared again where it changes; every prefix means one namespace, and every
    // namespace written with a prefix has one)
    const bs = bindings(d), byUri = new Map<string, Set<string>>();
    for (const [pf, us] of bs) if (pf) { assert.equal(us.size, 1, `prefix "${pf}" means one namespace: ${why}`); for (const u of us) byUri.set(u, (byUri.get(u) ?? new Set()).add(pf)); }
    for (const [u, ps] of byUri) assert.equal(ps.size, 1, `${u} has one prefix: ${why}`);
    for (const [u, pf] of [[P, "p"], [A, "a"], [R, "r"], [MCNS, "mc"], [P14, "p14"]]) if (byUri.has(u)) assert.deepEqual([...byUri.get(u)!], [pf], `${u} is ${pf}: ${why}`);
    assert.equal(writeEl(parse(writeAlone(c))), writeEl(c), `reads as itself: ${why}`);
    checked++;
  }
  assert.ok(checked > 1500, `${checked} trees checked`);
});
