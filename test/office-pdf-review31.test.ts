// Review round 31. Combine walked a bookmark's action chain in the source itself, writing a go-to's page there as a
// number while it was copied (combine.ts bookmarkAction), so the next bookmark sharing that action (iText writes one
// action object for several bookmarks) read a number where its page was and lost its go-to. A copy only reads its
// source now: the chain is walked in a copy of its own, and the result is kept per source action, so bookmarks that
// shared one share it in the combined file too. The property makes such files at random (bookmarks and links sharing
// actions and chains, named and explicit destinations, pages twice), combines them or inserts one into another, and
// holds every bookmark and link to what it should do, and every source to what it was from its first copy on
// (`watchSources`, which round 26's property runs under too).
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef, PDFString, type PDFObject, type PDFPage } from "@cantoo/pdf-lib";
import { applyEdits } from "../src/office/pdf/ops.ts";
import { combine } from "../src/office/pdf/combine.ts";
import { explicitDest } from "../src/office/pdf/outline.ts";
import { watchSources } from "./office-pdf-untouched.ts";

const N = (s: string) => PDFName.of(s);
const save = (doc: PDFDocument) => doc.save({ updateFieldAppearances: false });
const rng = (seed: number) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

type Step = { kind: "go"; to: number; named: boolean } | { kind: "web" | "next" | "clear" | "script" };
const label = (s: Step) => (s.kind === "go" ? `go ${s.to + 1}` : s.kind);
/** An action chain as the file holds it: each step its own object (indirect, as iText writes them), each /Next the next. */
function chain(doc: PDFDocument, pages: PDFPage[], steps: Step[]): PDFRef {
  const ctx = doc.context;
  let next: PDFRef | undefined;
  for (const s of [...steps].reverse()) {
    const o: Record<string, unknown> = s.kind === "go" ? { S: "GoTo", D: s.named ? PDFString.of(`_Toc${s.to}`) : [pages[s.to].ref, "Fit"] }
      : s.kind === "web" ? { S: "URI", URI: PDFString.of("https://example.com/") } : s.kind === "next" ? { S: "Named", N: "NextPage" }
      : s.kind === "clear" ? { S: "ResetForm" } : { S: "JavaScript", JS: PDFString.of("app.alert('hi');") };
    if (next) o.Next = next;
    next = ctx.register(ctx.obj(o as never));
  }
  return next!;
}
/** What a step list does (`bookmark`: its head, a lone go-to, is a page jump: readOutline reads it so). */
const lone = (steps: Step[]) => steps.length === 1 && steps[0].kind === "go";

/** Every bookmark, depth first: its title, what it does ("page N" of the file, "web", "next", "script"…), and its /A. */
function marks(doc: PDFDocument): { line: string; a?: string }[] {
  const pages = doc.getPages(), out: { line: string; a?: string }[] = [], at = (o: PDFObject | undefined) => (o instanceof PDFRef ? doc.context.lookup(o) : o);
  const where = (d: PDFObject | undefined) => { const x = explicitDest(doc, d), q = pages.findIndex((p) => p.node === at(x?.get(0))); return q >= 0 ? `page ${q + 1}` : "nowhere"; };
  const walk = (it: PDFDict | undefined, depth: number) => {
    for (; it; it = it.lookupMaybe(N("Next"), PDFDict)) {
      const steps: string[] = [];
      if (it.has(N("Dest"))) steps.push(where(it.get(N("Dest"))));
      steps.push(...stepsOf(doc, it.get(N("A")), where));
      const a = it.get(N("A"));
      out.push({ line: `${"  ".repeat(depth)}${(it.lookup(N("Title")) as PDFString).decodeText()}: ${steps.join(", ")}`, ...(a instanceof PDFRef ? { a: a.toString() } : {}) });
      walk(it.lookupMaybe(N("First"), PDFDict), depth + 1);
    }
  };
  walk(doc.catalog.lookupMaybe(N("Outlines"), PDFDict)?.lookupMaybe(N("First"), PDFDict), 0);
  return out;
}
function stepsOf(doc: PDFDocument, o: PDFObject | undefined, where: (d: PDFObject | undefined) => string, seen = new Set<PDFDict>()): string[] {
  const a = o instanceof PDFRef ? doc.context.lookup(o) : o;
  if (a instanceof PDFArray) return a.asArray().flatMap((x) => stepsOf(doc, x, where, seen));
  if (!(a instanceof PDFDict) || seen.has(a)) return [];
  seen.add(a);
  const s = a.get(N("S")), here = s === N("GoTo") ? where(a.get(N("D"))) : s === N("URI") ? "web" : s === N("Named") ? "next" : s === N("ResetForm") ? "clear" : s === N("JavaScript") ? "script" : String(s);
  return [here, ...stepsOf(doc, a.get(N("Next")), where, seen)];
}

/** Three pages; bookmarks "A" and "B" share one go-to-then-web chain to page 2, "C" and "D" one go-to page 2 with the
 *  page named, "E" and "F" one web-then-page-2 chain; "G" goes to page 3 alone, as iText writes them all. */
async function shared() {
  const doc = await PDFDocument.create(), ctx = doc.context, pages = [1, 2, 3].map(() => doc.addPage([400, 300]));
  doc.catalog.set(N("Names"), ctx.obj({ Dests: ctx.obj({ Names: pages.flatMap((p, i) => [PDFString.of(`_Toc${i}`), ctx.obj([p.ref, "Fit"])]) }) }));
  const ab = chain(doc, pages, [{ kind: "go", to: 1, named: false }, { kind: "web" }]), cd = chain(doc, pages, [{ kind: "go", to: 1, named: true }, { kind: "next" }]);
  const ef = chain(doc, pages, [{ kind: "web" }, { kind: "go", to: 1, named: false }]), g = chain(doc, pages, [{ kind: "go", to: 2, named: false }]);
  const items: [string, PDFRef][] = [["A", ab], ["B", ab], ["C", cd], ["D", cd], ["E", ef], ["F", ef], ["G", g]];
  const root = ctx.nextRef(), refs = items.map(() => ctx.nextRef());
  items.forEach(([title, a], i) => ctx.assign(refs[i], ctx.obj({ Title: PDFString.of(title), Parent: root, ...(i ? { Prev: refs[i - 1] } : {}), ...(i < items.length - 1 ? { Next: refs[i + 1] } : {}), A: a } as never)));
  ctx.assign(root, ctx.obj({ Type: "Outlines", First: refs[0], Last: refs[items.length - 1], Count: items.length }));
  doc.catalog.set(N("Outlines"), root);
  return save(doc);
}

test("R31 bookmarks sharing one action (as iText writes them), combined: each goes where the action goes, the second as the first (it lost its go-to), and they share it in the combined file; the source is only read", async () => {
  const watch = watchSources();
  try {
    const src = await shared(), other = await PDFDocument.create(); other.addPage([400, 300]);
    const whole = await PDFDocument.load(await combine([{ kind: "pdf", name: "other.pdf", bytes: await save(other) }, { kind: "pdf", name: "a.pdf", bytes: src }]));
    const m = marks(whole);
    assert.deepEqual(m.map((x) => x.line), ["other: page 1", "a: page 2", "  A: page 3, web", "  B: page 3, web", "  C: page 3, next", "  D: page 3, next", "  E: web, page 3", "  F: web, page 3", "  G: page 4"]);
    for (const [x, y] of [[2, 3], [4, 5], [6, 7]]) assert.ok(m[x].a && m[x].a === m[y].a, `${m[x].line} and ${m[y].line} share one action, as in the source`);
    assert.deepEqual(watch.changed(), [], "nothing of the source changed from its first copy on");
    // page 2 left out: each loses its go-to alone, both alike; page 2 twice: the first copy's, both alike
    const part = await PDFDocument.load(await combine([{ kind: "pdf", name: "other.pdf", bytes: await save(other) }, { kind: "pdf", name: "a.pdf", bytes: src, pages: [0, 2] }]));
    assert.deepEqual(marks(part).map((x) => x.line), ["other: page 1", "a: page 2", "  A: web", "  B: web", "  C: next", "  D: next", "  E: web", "  F: web", "  G: page 3"]);
    const twice = await PDFDocument.load(await combine([{ kind: "pdf", name: "other.pdf", bytes: await save(other) }, { kind: "pdf", name: "a.pdf", bytes: src, pages: [1, 1, 2] }]));
    assert.deepEqual(marks(twice).map((x) => x.line), ["other: page 1", "a: page 2", "  A: page 2, web", "  B: page 2, web", "  C: page 2, next", "  D: page 2, next", "  E: web, page 2", "  F: web, page 2", "  G: page 4"]);
    assert.deepEqual(watch.changed(), [], "nothing of either source changed from its first copy on");
  } finally { watch.stop(); }
});

// ── The property ──
type Mark = { title: string; steps: Step[] | null; dest?: number; pool?: number; kids: Mark[] };
type Link = { id: string; on: number; steps: Step[]; aa: boolean };
async function randomSource(r: () => number, tag: string) {
  const doc = await PDFDocument.create(), np = 1 + Math.floor(r() * 4), pages = Array.from({ length: np }, () => doc.addPage([400, 300])), ctx = doc.context;
  doc.catalog.set(N("Names"), ctx.obj({ Dests: ctx.obj({ Names: pages.flatMap((p, i) => [PDFString.of(`_Toc${i}`), ctx.obj([p.ref, "Fit"])]) }) }));
  const step = (): Step => { const k = Math.floor(r() * 7); return k < 3 ? { kind: "go", to: Math.floor(r() * np), named: r() < 0.4 } : ({ kind: (["web", "next", "clear", "script"] as const)[k - 3] }); };
  const steps = () => Array.from({ length: 1 + Math.floor(r() * 3) }, step);
  const pool = Array.from({ length: 1 + Math.floor(r() * 3) }, () => { const s = steps(); return { steps: s, ref: chain(doc, pages, s) }; });
  let n = 0;
  const item = (depth: number): Mark => {
    const title = `${tag}${++n}`, k = r(), kids = depth < 2 && r() < 0.35 ? Array.from({ length: 1 + Math.floor(r() * 2) }, () => item(depth + 1)) : [];
    if (k < 0.2) return { title, steps: null, dest: Math.floor(r() * np), kids };
    if (k < 0.65) { const p = Math.floor(r() * pool.length); return { title, steps: pool[p].steps, pool: p, kids }; }
    if (k < 0.9) return { title, steps: steps(), kids };
    return { title, steps: null, kids };
  };
  const top = Array.from({ length: 2 + Math.floor(r() * 4) }, () => item(0));
  const write = (list: Mark[], parent: PDFRef) => {
    const refs = list.map(() => ctx.nextRef());
    list.forEach((m, i) => {
      const o: Record<string, unknown> = { Title: PDFString.of(m.title), Parent: parent, ...(i ? { Prev: refs[i - 1] } : {}), ...(i < list.length - 1 ? { Next: refs[i + 1] } : {}) };
      if (m.dest !== undefined) o.Dest = [pages[m.dest].ref, "Fit"];
      else if (m.pool !== undefined) o.A = pool[m.pool].ref;
      else if (m.steps) o.A = chain(doc, pages, m.steps);
      if (m.kids.length) { const k = write(m.kids, refs[i]); o.First = k[0]; o.Last = k[k.length - 1]; o.Count = m.kids.length; }
      ctx.assign(refs[i], ctx.obj(o as never));
    });
    return refs;
  };
  const root = ctx.nextRef(), refs = write(top, root);
  ctx.assign(root, ctx.obj({ Type: "Outlines", First: refs[0], Last: refs[refs.length - 1], Count: top.length }));
  doc.catalog.set(N("Outlines"), root);
  // links, some sharing an action of the pool (as the bookmarks do), on random pages
  const links: Link[] = [];
  for (let l = 0; l < 1 + Math.floor(r() * 4); l++) {
    const on = Math.floor(r() * np), p = r() < 0.5 ? Math.floor(r() * pool.length) : -1, s = p >= 0 ? pool[p].steps : steps(), id = `${tag}-link${l + 1}`;
    const link = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Link", Rect: [20, 20 + 30 * l, 120, 40 + 30 * l], Border: [0, 0, 0], Contents: PDFString.of(id), A: p >= 0 ? pool[p].ref : chain(doc, pages, s) }));
    const an = pages[on].node.lookupMaybe(N("Annots"), PDFArray);
    if (an) an.push(link); else pages[on].node.set(N("Annots"), ctx.obj([link]));
    // (round 32) now and then an /AA /E (the pointer coming in) opening a web page, beside an /A that may die
    const aa = r() < 0.3;
    if (aa) (ctx.lookup(link) as PDFDict).set(N("AA"), ctx.obj({ E: ctx.obj({ S: "URI", URI: PDFString.of("https://example.com/enter") }) }));
    links.push({ id, on, steps: s, aa });
  }
  return { bytes: await save(doc), np, top, links };
}
/** What a step list leaves in a copy: a go-to only when its page is in it (`page`: where that page is in the result),
 *  a web page, the next page and a script always, a Clear all never (no form here to clear: round 28). */
const left = (steps: Step[], page: (to: number) => number | undefined) => steps.flatMap((s) => (s.kind === "go" ? (page(s.to) === undefined ? [] : [`page ${page(s.to)! + 1}`]) : s.kind === "clear" ? [] : [s.kind]));
/** A source's bookmarks as Combine should bring them (`page`: where a source page is, its first copy), with which pool
 *  action each that still acts went through. */
function expectMarks(list: Mark[], page: (p: number) => number | undefined, depth: number): { line: string; pool?: number }[] {
  return list.flatMap((m) => {
    const kids = expectMarks(m.kids, page, depth + 1), pad = "  ".repeat(depth);
    // a page jump (a /Dest, or a lone go-to: readOutline reads both so) stays when its page came; its kids go up a
    // level when it doesn't
    const jump = m.dest ?? (m.steps && lone(m.steps) ? (m.steps[0] as { to: number }).to : undefined);
    if (jump !== undefined) { const q = page(jump); return q === undefined ? expectMarks(m.kids, page, depth) : [{ line: `${pad}${m.title}: page ${q + 1}` }, ...kids]; }
    if (!m.steps) return kids.length ? [{ line: `${pad}${m.title}: ` }, ...kids] : [];
    const s = left(m.steps, page);
    if (!s.length) return kids.length ? [{ line: `${pad}${m.title}: ` }, ...kids] : expectMarks(m.kids, page, depth);
    return [{ line: `${pad}${m.title}: ${s.join(", ")}`, ...(m.pool !== undefined ? { pool: m.pool } : {}) }, ...kids];
  });
}
const copiesOf = (parts: number[][]) => parts.flatMap((which, p) => which.map((x, i) => `${p}:${which.slice(0, i).filter((y) => y === x).length}`));

test("R31 property: random PDFs whose bookmarks and links share actions and chains (go-tos by page and by name, web pages, next page, Clear all, scripts), random pages of each, some twice, combined or one inserted into the other (some of its pages deleted): every bookmark and link does what its chain leaves, in its own copy, bookmarks that shared an action share it, and no source changes from its first copy on", { timeout: 300_000 }, async () => {
  const runs = Number(process.env.BWOS_SHARED_PROPERTY ?? 60), watch = watchSources();
  let marked = 0, sharedSeen = 0, linksSeen = 0, inserts = 0, cut = 0, aaOnly = 0;
  try {
    for (let seed = 1; seed <= runs; seed++) {
      const r = rng(31_000 + seed), srcs = [await randomSource(r, "a"), await randomSource(r, "b")];
      const which = srcs.map((s) => Array.from({ length: 1 + Math.floor(r() * 4) }, () => Math.floor(r() * s.np)));
      const insert = r() < 0.4, all0 = Array.from({ length: srcs[0].np }, (_, i) => i);
      if (insert) { which[0] = r() < 0.25 ? all0 : all0.filter(() => r() < 0.5); if (!which[0].length) which[0] = [Math.floor(r() * all0.length)]; }
      const n0 = which[0].length, at = Math.floor(r() * (n0 + 1)), why = `seed ${seed}: pages ${JSON.stringify(which)}${insert ? `, the second's inserted at ${at}` : ""}`;
      let bytes: Uint8Array;
      if (insert) {
        const refs: unknown[] = which[0].map((i) => ({ id: `b${i}`, src: "base", index: i, rot: 0, box: [0, 0, 0, 0], rotate: 0 }));
        refs.splice(at, 0, ...which[1].map((index, k) => ({ id: `x${k}`, src: "o", index, rot: 0, box: [0, 0, 0, 0], rotate: 0 })));
        bytes = await applyEdits(srcs[0].bytes, { pages: refs, objects: [], form: {}, sources: { o: { bytes: srcs[1].bytes, name: "b.pdf" } } } as never);
        inserts++; if (n0 < all0.length) cut++;
      } else bytes = await combine(srcs.map((s, i) => ({ kind: "pdf" as const, name: `${"ab"[i]}.pdf`, bytes: s.bytes, pages: which[i] })));
      assert.deepEqual(watch.changed(), [], `${why}: no source changed from its first copy on`);
      const out = await PDFDocument.load(bytes);
      const laid = copiesOf(which), copy = insert ? [...laid.slice(0, at), ...laid.slice(n0), ...laid.slice(at, n0)] : laid;
      const flat = which.flatMap((w) => w), srcPage = insert ? [...flat.slice(0, at), ...flat.slice(n0), ...flat.slice(at, n0)] : flat;
      // links: each does what its chain leaves in its own copy (a go-to to that copy's page), or is gone with nothing left
      const got = new Map<string, string>();
      out.getPages().forEach((pg, p) => {
        const an = pg.node.lookupMaybe(N("Annots"), PDFArray), pages = out.getPages();
        for (let i = 0; an && i < an.size(); i++) {
          const l = an.lookupMaybe(i, PDFDict);
          if (l?.get(N("Subtype")) !== N("Link")) continue;
          const where = (d: PDFObject | undefined) => { const x = explicitDest(out, d), q = pages.findIndex((x2) => x2.node === (x?.get(0) instanceof PDFRef ? out.context.lookup(x.get(0) as PDFRef) : x?.get(0))); return q >= 0 ? `page ${q + 1}` : "nowhere"; };
          const enter = l.lookupMaybe(N("AA"), PDFDict)?.lookupMaybe(N("E"), PDFDict)?.get(N("S")) === N("URI") ? " +enter" : "";
          got.set(`${copy[p]}|${srcPage[p]}|${(l.lookup(N("Contents")) as PDFString).decodeText()}`, stepsOf(out, l.get(N("A")), where).join(", ") + enter);
        }
      });
      for (const c of new Set(copy)) {
        const i = Number(c.split(":")[0]), here = copy.map((x, p) => (x === c ? p : -1)).filter((p) => p >= 0);
        const page = (to: number) => here.find((p) => srcPage[p] === to);
        for (const l of srcs[i].links) {
          for (const p of here.filter((q) => srcPage[q] === l.on)) {
            const steps = left(l.steps, page).join(", "), want = l.aa ? `${steps} +enter` : steps || "(gone)", key = `${c}|${l.on}|${l.id}`;
            if (l.aa && !steps) aaOnly++;
            assert.equal(got.get(key) ?? "(gone)", want, `${why}: ${l.id} on page ${p + 1} (copy ${c}) does what its chain leaves`);
            linksSeen++;
          }
        }
      }
      // bookmarks (Combine brings them; Insert doesn't)
      if (!insert) {
        const m = marks(out), starts = [0, which[0].length], want: { line: string; pool?: number; part?: number }[] = [];
        srcs.forEach((s, i) => {
          want.push({ line: `${"ab"[i]}: page ${starts[i] + 1}` });
          const page = (p: number) => { const k = which[i].indexOf(p); return k < 0 ? undefined : starts[i] + k; };
          want.push(...expectMarks(s.top, page, 1).map((x) => ({ ...x, part: i })));
        });
        assert.deepEqual(m.map((x) => x.line), want.map((x) => x.line), `${why}: every bookmark does what its chain leaves`);
        // bookmarks that went through one action of their source share it here
        const byPool = new Map<string, Set<string | undefined>>();
        want.forEach((x, k) => { if (x.pool !== undefined) { const key = `${x.part}:${x.pool}`; byPool.set(key, (byPool.get(key) ?? new Set()).add(m[k].a)); } });
        for (const [key, refs] of byPool) { assert.equal(refs.size, 1, `${why}: the bookmarks of action ${key} share one action (${[...refs].join(" ")})`); assert.ok([...refs][0], `${why}: action ${key} is an object of its own`); }
        sharedSeen += [...byPool.values()].length; marked += m.length;
      }
    }
  } finally { watch.stop(); }
  if (runs >= 60) assert.ok(marked > 300 && sharedSeen > 40 && linksSeen > 100 && inserts > 10 && cut > 3 && aaOnly > 5, `every kind seen (${marked} bookmarks, ${sharedSeen} shared actions, ${linksSeen} links, ${aaOnly} kept for their /AA alone, ${inserts} inserted, ${cut} with pages deleted)`);
  console.log(`# shared-actions property: ${runs} combinations (${inserts} inserted, ${cut} of them with pages deleted), ${marked} bookmarks, ${sharedSeen} shared actions, ${linksSeen} links (${aaOnly} kept for their /AA alone)`);
});
