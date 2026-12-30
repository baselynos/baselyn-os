// The review's fifteenth round (Codex on office-parity 691da99): one test per finding, each failing before its fix, and
// the classes behind them: plain text edited back into a text body (a comment, a reply, speaker notes, the helper's
// rewrite of a shape's words) goes through one character diff over the whole body, paragraph ends and line breaks as
// characters and a field as one piece, so every character kept keeps its run and a field stays a field unless its own
// words go; and what a placeholder inherits from its layout or master stands on its own with that part's bindings
// before it goes into a slide.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strToU8 } from "fflate";
import { addRel, bytesOf, edit, openPkg, relsOf, savePkg, setOverride, withParts, xmlOf, type Pkg } from "../src/office/deck/pptx/pkg.ts";
import { deckInfo, notesText } from "../src/office/deck/pptx/model.ts";
import * as E from "../src/office/deck/pptx/edit.ts";
import * as C from "../src/office/deck/pptx/comments.ts";
import { saveProblem } from "../src/office/deck/pptx/check.ts";
import { checkXml } from "../src/office/xml-check.ts";
import { DIFF_MAX, lookAt, parasFromEdit, readParas, writeParas, type EPara, type ERun } from "../src/office/deck/pptx/text.ts";
import { deep, el, elsOf, first, parse, parseAsWritten, put, write, writeEl, type X } from "../src/office/deck/pptx/xml.ts";
/** A part as its text reads, declarations and all (what the writer wrote for it): for building a file another program
 *  might write, and for reading what a part's names mean from the text itself. */
const raw = (x: X) => parseAsWritten(write(x));

const FIX = new URL("./fixtures/office/deck/", import.meta.url);
const basic = () => openPkg(readFileSync(new URL("ppt-basic.pptx", FIX)));
const P = "http://schemas.openxmlformats.org/presentationml/2006/main", A = "http://schemas.openxmlformats.org/drawingml/2006/main", R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const MC = "http://schemas.openxmlformats.org/markup-compatibility/2006", SVG = "http://schemas.microsoft.com/office/drawing/2016/SVG/main";
const ok = (p: Pkg) => assert.equal(saveProblem(p), null, "the save check lets it through");
const t0 = new Date("2026-10-12T15:04:05.678Z");
/** A text body of these paragraphs (each the inside of an a:p), read. */
const body = (...ps: string[]) => readParas(parse(`<p:txBody xmlns:p="${P}" xmlns:a="${A}" xmlns:mc="${MC}"><a:bodyPr/>${ps.map((x) => `<a:p>${x}</a:p>`).join("")}</p:txBody>`));
/** Paragraphs as written into a text body, each a:p's XML. */
const written = (ps: EPara[]) => { const t = parse(`<p:txBody xmlns:p="${P}" xmlns:a="${A}" xmlns:mc="${MC}"><a:bodyPr/></p:txBody>`); writeParas(t, ps); return elsOf(t).filter((k) => k.tag === "a:p").map((k) => writeEl(k)); };
/** The words of paragraphs as the notes box and the comment panel show them. */
const shown = (ps: EPara[]) => ps.map((q) => q.runs.map((r) => (r.br ? "\n" : r.raw ? "" : r.text)).join("")).join("\n");
const r_ = (t: string, attrs = "") => `<a:r><a:rPr lang="en-US"${attrs}/><a:t>${t}</a:t></a:r>`;
const FLD = `<a:fld id="{5C3E8D2A-1111-4222-8333-944455556666}" type="datetime1"><a:rPr lang="en-US" b="1"/><a:t>10/12/2026</a:t></a:fld>`;

test("R15-1. replacing B in plain \"Area \" + bold \"BOLD\" gives a bold C and a bold \"OLD\": words typed over a word take that word's run", () => {
  const old = body(r_("Area ") + r_("BOLD", ` b="1"`));
  assert.deepEqual(written(parasFromEdit(old, "Area COLD")), [`<a:p>${r_("Area ")}${r_("COLD", ` b="1"`)}<a:endParaRPr lang="en-US" dirty="0"/></a:p>`]);
  // and wherever the replaced stretch starts: at a run's start, inside it, at its end
  const runs = (t: string) => parasFromEdit(old, t)[0].runs.map((r) => [r.text, r.rPr?.attrs.b ?? ""]);
  assert.deepEqual(runs("Area XYOLD"), [["Area ", ""], ["XY", "1"], ["OLD", "1"]]);
  assert.deepEqual(runs("Area BXLD"), [["Area ", ""], ["B", "1"], ["X", "1"], ["LD", "1"]]);
  assert.deepEqual(runs("ArexBOLD"), [["Are", ""], ["x", ""], ["BOLD", "1"]]);
  // the same in speaker notes and in a comment (one diff for all of them)
  let p = basic();
  const part = deckInfo(p).slides[0].part;
  p = E.setNotes(p, part, old);
  p = E.setNotes(p, part, "Area COLD");
  assert.deepEqual(E.notesOf(p, part)![0].runs.map((r) => [r.text, r.rPr?.attrs.b ?? ""]), [["Area ", ""], ["COLD", "1"]]);
  let cm: string;
  [p, cm] = C.addComment(p, part, "x", "Ada Quill", null, t0);
  p = edit(p, C.commentPartOf(p, part)!.part, (x) => { const c = deep(x, "p188:cm")[0], tb = first(c, "p188:txBody")!; writeParas(tb, old); });
  p = C.editComment(p, part, cm, "Area COLD", "Ada Quill");
  assert.deepEqual(deep(first(deep(xmlOf(p, C.commentPartOf(p, part)!.part)!, "p188:cm")[0], "p188:txBody"), "a:r").map((r) => [deep(r, "a:t")[0].kids.join(""), first(r, "a:rPr")?.attrs.b ?? ""]), [["Area ", ""], ["COLD", "1"]]);
  ok(p);
});

test("R15-2. a line end typed before a bold date field leaves it a bold date field on the next line, and joining the lines again leaves it one too", () => {
  const old = body(r_("Due: ") + FLD + r_(" ok"));
  const split = parasFromEdit(old, "Due: \n10/12/2026 ok");
  assert.deepEqual(written(split), [`<a:p>${r_("Due: ")}<a:endParaRPr lang="en-US"/></a:p>`, `<a:p>${FLD}${r_(" ok")}<a:endParaRPr lang="en-US" dirty="0"/></a:p>`], "(the new paragraph's end in the look where the line end was typed)");
  const again = readParas(parse(`<p:txBody xmlns:p="${P}" xmlns:a="${A}"><a:bodyPr/>${written(split).join("")}</p:txBody>`));
  const joined = parasFromEdit(again, "Due: 10/12/2026 ok");
  assert.deepEqual(written(joined), [`<a:p>${r_("Due: ")}${FLD}${r_(" ok")}<a:endParaRPr lang="en-US" dirty="0"/></a:p>`]);
  // words typed beside it leave it whole (after it, in its look: the run before them); one of its own characters
  // gone, it's its words in its look, no longer a field; a line break inside it the same
  assert.deepEqual(written(parasFromEdit(old, "Due: 10/12/2026! ok")), [`<a:p>${r_("Due: ")}${FLD}${r_("!", ` b="1"`)}${r_(" ok")}<a:endParaRPr lang="en-US" dirty="0"/></a:p>`]);
  assert.deepEqual(written(parasFromEdit(old, "Due: 10/12/202 ok")), [`<a:p>${r_("Due: ")}${r_("10/12/202", ` b="1"`)}${r_(" ok")}<a:endParaRPr lang="en-US" dirty="0"/></a:p>`]);
  assert.equal(parasFromEdit(old, "Due: 10/12\n/2026 ok").flatMap((q) => q.runs).filter((r) => r.fld).length, 0);
  // through speaker notes, saved and opened
  let p = basic();
  const part = deckInfo(p).slides[1].part;
  p = E.setNotes(p, part, old);
  p = E.setNotes(p, part, "Due: \n10/12/2026 ok");
  p = openPkg(savePkg(p));
  assert.equal(notesText(p, part), "Due: \n10/12/2026 ok");
  assert.equal(E.notesOf(p, part)![1].runs[0].fld?.attrs.type, "datetime1");
  p = E.setNotes(p, part, "Due: 10/12/2026 ok");
  assert.equal(E.notesOf(p, part)![0].runs[1].fld?.attrs.type, "datetime1");
  assert.equal(E.notesOf(p, part)![0].runs[1].rPr?.attrs.b, "1");
  ok(p);
});

test("R15-3. 21 lines each put in parentheses keep their bold (no limit on how many lines are matched: there's no line matching)", () => {
  // a plain word around a bold one on each line: every word keeps its look
  const many = Array.from({ length: 21 }, (_, i) => [`a${i} `, `B${i}`, ` c${i}`]);
  const o1 = body(...many.map(([x, y, z]) => r_(x) + r_(y, ` b="1"`) + r_(z)));
  const e1 = parasFromEdit(o1, many.map(([x, y, z]) => `(${x}${y}${z})`).join("\n"));
  assert.equal(e1.length, 21);
  e1.forEach((q, i) => assert.deepEqual(q.runs.map((r) => [r.text, r.rPr?.attrs.b ?? ""]), [["(", ""], [many[i][0], ""], [many[i][1], "1"], [many[i][2], ""], [")", ""]], `line ${i + 1}`));
  // all bold, and 200 lines of it
  const lines = Array.from({ length: 200 }, (_, i) => `Line ${i + 1}`);
  const out = parasFromEdit(body(...lines.map((l) => r_(l, ` b="1"`))), lines.map((l) => `(${l})`).join("\n"));
  assert.equal(out.length, 200);
  out.forEach((q, i) => assert.deepEqual(q.runs.map((r) => [r.text, r.rPr?.attrs.b]), [["(", "1"], [lines[i], "1"], [")", "1"]], `line ${i + 1}`));
});

test("R15-1..3 (class). one diff over the whole body, word by word: random word edits on random rich texts with fields keep every kept word in its run, a field a field exactly when its word is kept, a paragraph's properties with its end, an untouched paragraph exactly, one look inside every word typed, words typed where they're typed in the look lookAt gives, and the text typed", () => {
  let seed = Number(process.env.DECK_PROP_SEED ?? 15) >>> 0;
  // (mulberry32: every seed a long stream of its own)
  const rnd = (n: number) => { seed = (seed + 0x6d2b79f5) >>> 0; let z = seed; z = Math.imul(z ^ (z >>> 15), z | 1); z ^= z + Math.imul(z ^ (z >>> 7), z | 61); return Math.floor((((z ^ (z >>> 14)) >>> 0) / 4294967296) * n); };
  // every word in an old body is its own (what's kept is never in doubt); words typed are from elsewhere
  type Atom = { c: string; kind: "run" | "fld" | "br" | "end" | "piece" | "new"; para: number; run: number; word: number; id: number };
  type Tok = Atom[];
  const checked = { kept: 0, fields: 0, gone: 0, untouched: 0, ends: 0, typedOne: 0, lookAt: 0, typo: 0 };
  const isW = (c: string) => /[\p{L}\p{N}]/u.test(c);
  for (let t = 0; t < Number(process.env.DECK_PROP_RUNS ?? 1500); t++) {
    let cp = 0x4e00, ncp = 0xac00, word = 0, aid = 0, run = 0, fields = 0;
    const np = 1 + rnd(5), xml: string[] = [], atoms: Atom[] = [];
    const chars = (n: number) => Array.from({ length: n }, () => String.fromCodePoint(cp++)).join("");
    for (let p = 0; p < np; p++) {
      let inner = rnd(3) ? `<a:pPr marL="${(p + 1) * 1000}"/>` : "";
      for (let k = rnd(5); k > 0; k--) {
        const kind = rnd(10), id = run++;
        if (kind < 5) {
          const ws = Array.from({ length: 1 + rnd(3) }, () => chars(1 + rnd(3)));
          inner += r_(ws.join(" ") + " ", ` sz="${1000 + id}"`);
          ws.forEach((w) => { const wi = word++; for (const c of w) atoms.push({ c, kind: "run", para: p, run: id, word: wi, id: aid++ }); atoms.push({ c: " ", kind: "run", para: p, run: id, word: -1, id: aid++ }); });
        } else if (kind < 7) {
          const w = chars(1 + rnd(3)), f = fields++, wi = word++, sp = run++;
          inner += `<a:fld id="{00000000-0000-4000-8000-${String(f).padStart(12, "0")}}" type="datetime${(f % 13) + 1}"><a:rPr lang="en-US" sz="${1000 + id}" b="1"/><a:t>${w}</a:t></a:fld>${r_(" ", ` sz="${1000 + sp}"`)}`;
          for (const c of w) atoms.push({ c, kind: "fld", para: p, run: id, word: wi, id: aid++ });
          atoms.push({ c: " ", kind: "run", para: p, run: sp, word: -1, id: aid++ });
        } else if (kind < 8) { inner += `<a:br><a:rPr lang="en-US" sz="${1000 + id}"/></a:br>`; atoms.push({ c: "\n", kind: "br", para: p, run: id, word: -1, id: aid++ }); }
        else if (kind < 9) { inner += `<mc:AlternateContent><mc:Choice Requires="a14"/><mc:Fallback>${r_(`[eq${id}]`)}</mc:Fallback></mc:AlternateContent>`; atoms.push({ c: "", kind: "piece", para: p, run: id, word: -1, id: aid++ }); }
        else { const f = fields++; inner += `<a:fld id="{00000000-0000-4000-8000-${String(f).padStart(12, "0")}}" type="slidenum"><a:rPr lang="en-US"/><a:t/></a:fld>`; atoms.push({ c: "", kind: "piece", para: p, run: id, word: -1, id: aid++ }); }
      }
      if (rnd(2)) inner += `<a:endParaRPr lang="en-US" sz="${9000 + p}"/>`;
      xml.push(inner);
      if (p < np - 1) atoms.push({ c: "\n", kind: "end", para: p, run: -1, word: -1, id: aid++ });
    }
    const old = body(...xml);
    // the old text as tokens (a word's characters together; a piece a token of no width), edited a token at a time:
    // some taken out (pieces stay: they show as nothing), new words typed between spaces (a line end now and then), some
    // typed over; or, alone, a typo in one word (a character changed, put in or taken out)
    let toks: Tok[] = [];
    for (const x of atoms) { const l = toks[toks.length - 1]; if (l && x.word >= 0 && l[0].word === x.word) l.push(x); else toks.push([x]); }
    const nw = (): Tok => { const wi = word++; return Array.from({ length: 1 + rnd(3) }, () => ({ c: String.fromCodePoint(ncp++), kind: "new" as const, para: -1, run: -1, word: wi, id: aid++ })); };
    const one = (c: string): Tok => [{ c, kind: "new", para: -1, run: -1, word: -1, id: aid++ }];
    const typed = (): Tok[] => (rnd(4) ? [one(" "), nw(), ...(rnd(2) ? [one(" "), nw()] : []), one(" ")] : rnd(2) ? [one("\n")] : [one(" "), nw(), one("\n"), nw(), one(" ")]);
    const ops: string[] = [];
    const typo = rnd(7) === 0 && toks.some((k) => k[0].word >= 0 && k[0].kind === "run");
    if (typo) {
      const ks = toks.map((k, i) => (k[0].word >= 0 && k[0].kind === "run" ? i : -1)).filter((i) => i >= 0), i = ks[rnd(ks.length)], w = [...toks[i]], at = rnd(w.length), how = w.length > 1 ? rnd(3) : rnd(2);
      if (how === 0) w[at] = { c: String.fromCodePoint(ncp++), kind: "new", para: -1, run: -1, word: w[0].word, id: aid++ };
      else if (how === 1) w.splice(at, 0, { c: String.fromCodePoint(ncp++), kind: "new", para: -1, run: -1, word: w[0].word, id: aid++ });
      else w.splice(at, 1);
      toks[i] = w; ops.push(how === 1 && at === 0 ? "typo@start" : "typo"); // (put in at a word's start: the look before it, lookAt)
    } else for (let e = 1 + rnd(3); e > 0; e--) {
      const at = rnd(toks.length + 1), n = 1 + rnd(3), how = rnd(3);
      const take = () => { const span = toks.slice(at, at + n); toks = [...toks.slice(0, at), ...span.filter((k) => k[0].kind === "piece"), ...toks.slice(at + n)]; };
      if (how === 0) { take(); ops.push("del"); }
      else if (how === 1) { toks.splice(at, 0, ...typed()); ops.push(`ins@${at}`); }
      else { take(); toks.splice(at, 0, ...typed()); ops.push("over"); }
    }
    const now = toks.flat(), text = now.map((x) => x.c).join(""), what = `${JSON.stringify(shown(old))} → ${JSON.stringify(text)} (${ops.join(" ")}) [${xml.join(" ¶ ")}]`;
    const out = parasFromEdit(old, text), xs = written(out);
    assert.equal(shown(out), text, `${what}: the text typed`);
    const where = new Map<string, { r: ERun; q: number }>();
    out.forEach((q, qi) => q.runs.forEach((r) => { if (!r.br && !r.raw) for (const c of r.text) where.set(c, { r, q: qi }); }));
    const ix = new Map(now.map((x, k) => [x.id, k]));
    // what stays a word of its own in the new text: all its characters kept, together, with no word character beside
    const neighbour = (k: number, d: -1 | 1) => { for (let q = k + d; q >= 0 && q < now.length; q += d) if (now[q].kind !== "piece") return now[q]; return null; };
    const wordOf = (w: number) => atoms.filter((x) => x.word === w);
    const keptWord = (w: number) => { const ch = wordOf(w), k0 = ix.get(ch[0].id); if (k0 === undefined || !ch.every((x, q) => now[k0 + q]?.id === x.id)) return false; const l = neighbour(k0, -1), r = neighbour(k0 + ch.length - 1, 1); return !(l && isW(l.c)) && !(r && isW(r.c)); };
    // a kept word that's safe from being let go as a coincidence of a rewrite (text.ts bodyHunks, 2): everything before
    // it (or everything after it) kept, or a field, or kept stretch around it longer than all that was taken out or all
    // that was typed (no replacement around it can be as long)
    const nonNl = (xs: Atom[]) => xs.filter((x) => x.c && x.c !== "\n");
    const oldT = nonNl(atoms), newT = nonNl(now), oldIx = new Map(oldT.map((x, k) => [x.id, k]));
    const gone = oldT.filter((x) => !ix.has(x.id)).length, put = newT.filter((x) => x.kind === "new").length;
    const safe = (w: number) => {
      const ch = wordOf(w);
      if (ch[0].kind === "fld") return true;
      let s = newT.findIndex((x) => x.id === ch[0].id), e = s + ch.length - 1;
      while (s > 0 && newT[s - 1].kind !== "new" && oldIx.get(newT[s - 1].id) === oldIx.get(newT[s].id)! - 1) s--;
      while (e + 1 < newT.length && newT[e + 1].kind !== "new" && oldIx.get(newT[e + 1].id) === oldIx.get(newT[e].id)! + 1) e++;
      const all = (s === 0 && oldIx.get(newT[0].id) === 0) || (e === newT.length - 1 && oldIx.get(newT[e].id) === oldT.length - 1);
      return all || e - s + 1 - 2 > Math.min(gone, put);
    };
    // every kept word keeps its run
    for (let w = 0; w < word; w++) {
      const ch = wordOf(w);
      if (!ch.length || ch[0].kind === "new" || !keptWord(w) || !safe(w)) continue;
      for (const x of ch) assert.equal(where.get(x.c)?.r.rPr?.attrs.sz, String(1000 + x.run), `${what}: ${x.c} (a kept word) keeps its run`);
      checked.kept++;
    }
    // a typo: the word's characters kept keep its run, the one typed in it takes it too
    if (typo && ops[0] === "typo") for (const x of now) if (x.word >= 0 && x.kind !== "new" && wordOf(x.word).some((y) => !ix.has(y.id)) || (x.kind === "new" && atoms.some((y) => y.word === x.word))) {
      const own = atoms.find((y) => y.word === x.word)!;
      assert.equal(where.get(x.c)?.r.rPr?.attrs.sz, String(1000 + own.run), `${what}: ${x.c} in a word with a typo keeps the word's run`);
      checked.typo++;
    }
    // a field stays one exactly when its word is kept
    const fldIn = new Set(out.flatMap((q) => q.runs.filter((r) => r.fld && r.text).map((r) => r.fld!.attrs.id)));
    for (let w = 0; w < word; w++) {
      const ch = wordOf(w);
      if (!ch.length || ch[0].kind !== "fld") continue;
      const id = /<a:fld id="(\{[^}]+\})"[^>]*><a:rPr lang="en-US" sz="(\d+)"/g, all = [...xml.join("").matchAll(id)].find((m) => m[2] === String(1000 + ch[0].run))![1];
      // (its word kept as a word of its own: a field; one of its characters gone or typed among them: words. With words
      // run up against it, its word is no longer one of its own: either may be)
      const k0 = ix.get(ch[0].id), together = k0 !== undefined && ch.every((x, q) => now[k0 + q]?.id === x.id), whole = keptWord(w);
      if (together && !whole) continue;
      assert.equal(fldIn.has(all), whole, `${what}: field ${all} ${whole ? "stays a field" : "is words now"}`);
      checked[whole ? "fields" : "gone"]++;
    }
    // pieces: each at most once
    const piecesOut = out.flatMap((q) => q.runs.filter((r) => r.raw || (r.fld && !r.text)).map((r) => (r.raw ? writeEl(r.raw) : r.fld!.attrs.id)));
    assert.equal(new Set(piecesOut).size, piecesOut.length, `${what}: no piece twice`);
    // every word typed has one look
    for (let w = 0; w < word; w++) {
      const ch = now.filter((x) => x.word === w);
      if (!ch.length || ch.some((x) => x.kind !== "new") || atoms.some((x) => x.word === w)) continue;
      const looks = new Set(ch.map((x) => where.get(x.c)?.r.rPr?.attrs.sz ?? "-"));
      assert.equal(looks.size, 1, `${what}: a word typed has one look`);
      checked.typedOne++;
    }
    // words typed alone (one change, putting words in) take the look lookAt gives where they're typed (or where the
    // same characters beside it would have put them: a space typed beside a space is either one)
    if (ops.length === 1 && ops[0].startsWith("ins")) {
      const k0 = now.findIndex((x) => x.kind === "new"), k1 = now.length - 1 - [...now].reverse().findIndex((x) => x.kind === "new");
      const block = now.slice(k0, k1 + 1), firstWord = block.find((x) => x.word >= 0);
      const before = (k: number) => { for (let q = k - 1; q >= 0; q--) if (now[q].kind !== "piece") return now[q]; return null; };
      const after = (k: number) => { for (let q = k + 1; q < now.length; q++) if (now[q].kind !== "piece") return now[q]; return null; };
      const prev = before(k0), next = after(k1);
      // (inside a paragraph: after something of it, no line end typed)
      if (firstWord && !block.some((x) => x.c === "\n") && prev && prev.kind !== "end" && prev.kind !== "new") {
        const p = prev.para, rs = old[p].runs, ri = (x: Atom) => rs.findIndex((r) => r.rPr?.attrs.sz === String(1000 + x.run) && (x.kind === "br" ? !!r.br : !r.br));
        const places = [prev, ...(block[0].c === prev.c && before(k0 - 1)?.para === p && before(k0 - 1)!.kind !== "end" ? [before(k0 - 1)!] : []), ...(next && block[block.length - 1].c === next.c && next.para === p ? [next] : [])];
        const looks = places.map((x) => lookAt(rs, ri(x) + 1, old[p].end));
        assert.ok(looks.includes(where.get(firstWord.c)?.r.rPr ?? null), `${what}: words typed take the look where they're typed (lookAt)`);
        checked.lookAt++;
      }
    }
    // a paragraph nothing changed in or around (its words, its end and the one before it, and the line ends next to
    // those, none taken out or typed beside; its words safe) goes back exactly as it was
    for (let p = 0; p < np; p++) {
      let s = atoms.findIndex((x) => x.para === p);
      if (s < 0) continue;
      let e = atoms.length - 1 - [...atoms].reverse().findIndex((x) => x.para === p);
      if (p > 0) s = atoms.findIndex((x) => x.kind === "end" && x.para === p - 1);
      while (s > 0 && (atoms[s - 1].c === "\n" || atoms[s - 1].kind === "piece")) s--;
      while (e < atoms.length - 1 && (atoms[e + 1].c === "\n" || atoms[e + 1].kind === "piece")) e++;
      const i0 = ix.get(atoms[s].id);
      if (i0 === undefined || !atoms.slice(s, e + 1).every((x, k) => now[i0 + k]?.id === x.id)) continue;
      if (now[i0 - 1]?.c === "\n" || now[i0 + e - s + 1]?.c === "\n") continue;
      if ((s === 0 && i0 > 0) || (e === atoms.length - 1 && i0 + e - s + 1 < now.length)) continue;
      if (atoms.slice(s, e + 1).some((x) => x.word >= 0 && !safe(x.word))) continue;
      // (and between the safe kept words either side of it, no line end taken out or typed: else which line end is
      // which is the diff's to say)
      const anchor = (x: Atom) => x.word >= 0 && x.kind !== "new" && keptWord(x.word) && safe(x.word);
      let wb = s - 1, wa = e + 1;
      while (wb >= 0 && !anchor(atoms[wb])) wb--;
      while (wa < atoms.length && !anchor(atoms[wa])) wa++;
      const nb = wb >= 0 ? ix.get(atoms[wb].id)! : -1, na = wa < atoms.length ? ix.get(atoms[wa].id)! : now.length;
      if (atoms.slice(wb + 1, wa).some((x) => x.c === "\n" && !ix.has(x.id)) || now.slice(nb + 1, na).some((x) => x.kind === "new" && x.c === "\n")) continue;
      const q = out.findIndex((y) => y.src === old[p].src);
      assert.ok(q >= 0 && xs[q] === writeEl(old[p].src!), `${what}: paragraph ${p} goes back exactly as it was`);
      checked.untouched++;
    }
    // a paragraph's properties go with its end: an end kept between two safe kept words beside it
    for (let p = 0; p < np - 1; p++) {
      const ei = atoms.findIndex((x) => x.kind === "end" && x.para === p), b4 = atoms[ei - 2], af = atoms[ei + 1];
      if (!b4 || b4.word < 0 || b4.para !== p || atoms[ei - 1].c !== " " || !af || af.word < 0) continue;
      const bw = wordOf(b4.word), aw = wordOf(af.word), k = ix.get(atoms[ei - 1].id);
      if (k === undefined || now[k + 1]?.id !== atoms[ei].id || now[k + 2]?.id !== af.id || !keptWord(b4.word) || !keptWord(af.word) || !safe(b4.word) || !safe(af.word) || ix.get(bw[bw.length - 1].id) !== k - 1) continue;
      const q = out[where.get(b4.c)!.q];
      assert.ok(q.pPr === old[p].pPr && q.end === old[p].end, `${what}: paragraph ${p}'s properties stay with its end`);
      checked.ends++;
      void aw;
    }
  }
  for (const [k, v] of Object.entries(checked)) assert.ok(v > 30, `the random edits checked enough of each (${k}: ${v})`);
});

test("R15-1..3 (class). a rewrite is typed over whole: \"On the slide.\\nSecond bold line.\" (two bold words) rewritten as \"Review again\" is one run in the first word's look, never \"R\" kept from one word and \"aga\" from another; two words typed over around a kept one leave it as it was", () => {
  const old = body(r_("On", ` b="1"`) + r_(" the slide.") + `<a:br><a:rPr lang="en-US"/></a:br>` + r_("Second ") + r_("bold", ` b="1"`) + r_(" line."));
  const out = parasFromEdit(old, "Review again");
  assert.deepEqual(out[0].runs.map((r) => [r.text, r.rPr?.attrs.b ?? ""]), [["Review again", "1"]]);
  // more rewrites: every word typed has one look; the text is what was typed
  const rewrites: [string, string][] = [
    ["The quarterly numbers look strong across every region we track.", "Revenue rose in all regions."],
    ["We should probably consider improving the onboarding process soon.", "Improve onboarding."],
    ["Item one\nItem two\nItem three", "One list, three items, all done"],
    ["Alpha beta gamma delta", "Delta gamma beta alpha"],
  ];
  for (const [a, b] of rewrites) {
    const words = a.split(/(\s+)/).filter(Boolean);
    const o = body(...a.split("\n").map((line) => line.split(/(\s+)/).filter(Boolean).map((w, i) => r_(w, i % 4 === 2 ? ` b="1"` : "")).join("")));
    const e = parasFromEdit(o, b);
    assert.equal(shown(e), b);
    // no run changes look inside a word of the new text
    for (const q of e) { let at = 0; const marks: [number, string][] = []; for (const r of q.runs) { marks.push([at, r.rPr?.attrs.b ?? ""]); at += r.text.length; } const t = q.runs.map((r) => r.text).join(""); for (const [m, look] of marks.slice(1)) { const prevLook = marks[marks.findIndex(([x]) => x === m) - 1][1]; if (look !== prevLook) assert.ok(!(/[\p{L}\p{N}]/u.test(t[m - 1] ?? "") && /[\p{L}\p{N}]/u.test(t[m] ?? "")), `${JSON.stringify(b)}: no change of look inside a word (${JSON.stringify(q.runs.map((r) => [r.text, r.rPr?.attrs.b ?? ""]))})`); } }
    void words;
  }
  // two words typed over with a kept word between, longer than either: it stays as it was (its own run)
  const o2 = body(r_("the quick ") + r_("brown", ` b="1"`) + r_(" fox"));
  assert.deepEqual(parasFromEdit(o2, "the slow brown cat")[0].runs.map((r) => [r.text, r.rPr?.attrs.b ?? ""]), [["the ", ""], ["slow", ""], [" ", ""], ["brown", "1"], [" ", ""], ["cat", ""]]);
  // a typo fixed in a bold word: it stays bold
  const o3 = body(r_("a ") + r_("Teh", ` b="1"`) + r_(" end"));
  assert.deepEqual(parasFromEdit(o3, "a The end")[0].runs.filter((r) => r.rPr?.attrs.b === "1").map((r) => r.text).join(""), "The");
});

test("R15 (class). an edit too big to diff is refused with a sentence, never written flat; words added or taken away alone never are", () => {
  const old = body(r_("x".repeat(DIFF_MAX), ` b="1"`));
  assert.throws(() => parasFromEdit(old, "y".repeat(DIFF_MAX)), /Too much changed at once to keep the formatting: delete the old words first, then type or paste the new ones\./);
  assert.equal(parasFromEdit(old, "")[0].runs.length, 0);
  const grown = parasFromEdit(old, "x".repeat(DIFF_MAX) + "z".repeat(3 * DIFF_MAX));
  assert.deepEqual(grown[0].runs.map((r) => [r.text.length, r.rPr?.attrs.b]), [[DIFF_MAX, "1"], [3 * DIFF_MAX, "1"]]);
  // the notes box says so, and the notes stay as they were
  let p = basic();
  const part = deckInfo(p).slides[0].part;
  p = E.setNotes(p, part, old);
  assert.throws(() => E.setNotes(p, part, "y".repeat(DIFF_MAX)), /Too much changed at once/);
});

// ── an svgBlip a placeholder inherits from its layout ──
const scopeOf = (root: X, target: X): Map<string, string> => { const path: X[] = []; const go = (e: X): boolean => { if (e === target) return true; path.push(e); for (const k of elsOf(e)) if (go(k)) return true; path.pop(); return false; }; go(root); const m = new Map<string, string>(); for (const e of [...path, target]) for (const [k, v] of Object.entries(e.attrs)) if (k === "xmlns" || k.startsWith("xmlns:")) m.set(k === "xmlns" ? "" : k.slice(6), v); return m; };
const svgBlips = (x: X) => { const out: { e: X; ns: string | undefined }[] = []; const walk = (e: X, sc: Map<string, string>) => { const m = new Map(sc); for (const [k, v] of Object.entries(e.attrs)) if (k === "xmlns" || k.startsWith("xmlns:")) m.set(k === "xmlns" ? "" : k.slice(6), v); const i = e.tag.indexOf(":"); if (e.tag.slice(i + 1) === "svgBlip") out.push({ e, ns: m.get(i > 0 ? e.tag.slice(0, i) : "") }); elsOf(e).forEach((c) => walk(c, m)); }; walk(x, new Map()); return out; };
/** Slide 2's layout with its title filled with a picture whose SVG is an svgBlip written unprefixed under the layout's
 *  default namespace (`asPrefix`: under that prefix instead, which the slide it's pasted on binds to another namespace). */
function layoutSvgDeck(asPrefix?: string): { p: Pkg; part: string; key: string; layout: string } {
  let p = basic();
  const s = deckInfo(p).slides[1], layout = s.layout!, png = bytesOf(p, Object.keys(p.base).find((n) => /^ppt\/media\/.*\.(png|jpe?g)$/.test(n))!)!;
  p = setOverride(withParts(p, { "ppt/media/r15.svg": strToU8(`<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="#E71224"/></svg>`), "ppt/media/r15.png": png }), "ppt/media/r15.svg", "image/svg+xml");
  let rs: string, rp: string;
  [p, rs] = addRel(p, layout, `${R}/image`, "ppt/media/r15.svg");
  [p, rp] = addRel(p, layout, `${R}/image`, "ppt/media/r15.png");
  const lx = raw(xmlOf(p, layout)!), q = asPrefix ? `${asPrefix}:` : "";
  if (asPrefix) lx.attrs[`xmlns:${asPrefix}`] = SVG; else lx.attrs.xmlns = SVG;
  const title = deep(lx, "p:sp").find((sp) => ["title", "ctrTitle"].includes(deep(sp, "p:ph")[0]?.attrs.type ?? ""))!;
  const pr = first(title, "p:spPr") ?? put(title, el("p:spPr"), ["p:nvSpPr", "p:spPr", "p:style", "p:txBody", "p:extLst"]);
  pr.kids = pr.kids.filter((k) => typeof k === "string" || !/^a:(noFill|solidFill|gradFill|blipFill|pattFill|grpFill)$/.test(k.tag));
  put(pr, el("a:blipFill", {}, [el("a:blip", { "r:embed": rp }, [el("a:extLst", {}, [el("a:ext", { uri: "{96DAC541-7B7A-43D3-8B79-37D633B846F1}" }, [el(`${q}svgBlip`, { "r:embed": rs })])])]), el("a:stretch", {}, [el("a:fillRect")])]), E.SPPR_ORDER);
  p = openPkg(savePkg(withParts(p, { [layout]: strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${writeEl(lx)}`) })));
  const sx = xmlOf(p, s.part)!, key = E.keyOfId(sx, deep(sx, "p:sp").map((sp) => ({ sp, ph: deep(sp, "p:ph")[0] })).filter(({ ph }) => ph && ["title", "ctrTitle"].includes(ph.attrs.type ?? "")).map(({ sp }) => E.shapeId(sp)!)[0])!;
  return { p, part: s.part, key, layout };
}

test("R15-4. an svgBlip a title takes from its layout's default namespace stays in the SVG namespace when the title is pasted where it can't be a placeholder (its inherited picture fill written in)", () => {
  for (const asPrefix of [undefined, "x"]) {
    const { p, part, key, layout } = layoutSvgDeck(asPrefix);
    ok(p);
    const lb = svgBlips(raw(xmlOf(p, layout)!));
    assert.equal(lb.length, 1);
    assert.equal(lb[0].ns, SVG, "the layout reads it in the SVG namespace");
    const clip = E.copyShapes(p, part, [key])!;
    assert.deepEqual(E.looseRels(clip), []);
    // onto the Blank slide (no title there: it lets go of its p:ph, everything it inherited written in); for "x", a
    // slide that binds x to another namespace
    let q = p;
    const dest = deckInfo(q).slides.find((s) => /slideLayout7/.test(s.layout ?? ""))!.part;
    if (asPrefix) { const d = raw(xmlOf(q, dest)!); d.attrs["xmlns:x"] = "urn:bwos:other"; q = openPkg(savePkg(withParts(q, { [dest]: strToU8(writeEl(d)) }))); }
    const [r, [k]] = E.pasteShapes(q, dest, clip);
    ok(r);
    const x = raw(xmlOf(r, dest)!), sh = E.find(x, k)!.el;
    assert.equal(deep(sh, "p:ph").length, 0, "no longer a placeholder");
    const sb = svgBlips(x);
    assert.equal(sb.length, 1, "its picture fill came along with its SVG");
    assert.equal(sb[0].ns, SVG, `the inherited svgBlip is in the SVG namespace (${writeEl(sh).slice(0, 400)})`);
    const rid = Object.entries(sb[0].e.attrs).find(([a]) => a.endsWith(":embed"))![1], rel = relsOf(r, dest).find((rr) => rr.id === rid)!;
    assert.ok(rel.type.endsWith("/image") && /<svg/.test(new TextDecoder().decode(bytesOf(r, rel.part)!)), "naming the SVG on its new slide");
    assert.equal(checkXml(writeEl(x)), null);
    // saved and opened, still so
    const back = openPkg(savePkg(r));
    assert.equal(svgBlips(raw(xmlOf(back, dest)!))[0].ns, SVG);
  }
});
