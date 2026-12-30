// Working formulas out. A graph of who reads whom is kept beside the workbook, so an edit recalculates only the cells
// that changed and the ones that depend on them, in dependency order; a loop of cells that read each other becomes
// #CIRC! instead of spinning. Results are stored back on the cells (v), which is what the file's cached values are.
// Rules it keeps: no DOM; never throws for a bad formula (that's #NAME? or #VALUE! in the cell); no recursion through
// cells (a 50,000-row chain of =A1+1 is walked in order, not nested calls).
import { MAX_COLS, MAX_ROWS, bounds, eachCell, editor, getCell, inRect, overlaps, parseRect, pushAll, rectA1, rowHidden, type Book, type Cell, type Editor, type Rect, type Scalar, type Sheet } from "./model.ts";
import { paramKey, parse, splitName, type Node, type SRef } from "./formula.ts";
import { srefArea } from "./table.ts";
import { withCalendar } from "./format.ts";
import { ARRAY_ARGS, DATABASE, ERR, LAZY, Lambda, TEXT_MOST, VOLATILE, block, call, cellAt, compare, errOf, full, grid, hasFunction, isArea, isArr, isErr, placewise, single, sizeOf, sizedArr, toNum, toText, type Area, type Arr, type Ctx, type Item, type Val } from "./functions.ts";

// ── One formula ──────────────────────────────────────────
function binary(op: string, a: Item, b: Item): Item {
  if (isErr(a)) return a;
  if (isErr(b)) return b;
  // & cuts its text at 32,767 characters, where CONCAT and REPT give #VALUE! (Excel's answers in round 16's oracle)
  if (op === "&") { const t = toText(a) + toText(b); return t.length > TEXT_MOST ? t.slice(0, TEXT_MOST) : t; }
  if (op === "=" || op === "<>" || op === "<" || op === ">" || op === "<=" || op === ">=") {
    const d = compare(a, b);
    return op === "=" ? d === 0 : op === "<>" ? d !== 0 : op === "<" ? d < 0 : op === ">" ? d > 0 : op === "<=" ? d <= 0 : d >= 0;
  }
  const x = toNum(a), y = toNum(b);
  if (isErr(x)) return x;
  if (isErr(y)) return y;
  if (op === "+") return x + y;
  if (op === "-") return x - y;
  if (op === "*") return x * y;
  if (op === "/") return y === 0 ? ERR.DIV0 : x / y;
  if (x === 0 && y < 0) return ERR.DIV0;
  const p = Math.pow(x, y);
  return Number.isFinite(p) ? p : ERR.NUM;
}
function unary(op: string, a: Item): Item {
  const x = toNum(a);
  return isErr(x) ? x : op === "-" ? -x : op === "%" ? x / 100 : x;
}
const many = (v: Val) => isArr(v) || (isArea(v) && (v.r1 !== v.r2 || v.c1 !== v.c2));
// an operator over ranges works cell by cell (what SUMPRODUCT((A1:A9="x")*B1:B9) relies on)
function spread(a: Val, b: Val, ctx: Ctx, fn: (x: Item, y: Item) => Item): Val {
  if (ctx.legacy && !ctx.inArray) { if (isArea(a) && many(a)) a = single(a, ctx); if (isArea(b) && many(b)) b = single(b, ctx); } // an older formula: its own row's cell (=IF(A:A="x",…) in row 5 reads A5)
  if (!many(a) && !many(b)) return fn(single(a, ctx), single(b, ctx));
  const A = block(isArea(a) && !many(a) ? single(a, ctx) : a, ctx), B = block(isArea(b) && !many(b) ? single(b, ctx) : b, ctx);
  // (worked out over what a huge block's clipped read holds; its true size goes along, so a spill of it is as big as
  // Excel's, and what it makes of the blanks past that goes along as its fill: A:A="" is TRUE all the way down)
  return placewise([A, B], ([x, y]) => fn(x, y));
}
/** A defined name that is a reference, as INDIRECT reads one: its cells (a constant or a formula, even one that makes a
 *  reference, is none: Excel's INDIRECT("Rate") and INDIRECT of an OFFSET name are #REF!). */
function refOfName(ctx: Ctx, nm: string): Area | null {
  const node = ctx.name?.(nm);
  if (node?.t !== "ref") return null;
  const v = ev(node, { ...ctx, scope: undefined, omit: undefined });
  return isArea(v) ? v : null;
}
function ev(n: Node, ctx: Ctx): Val {
  switch (n.t) {
    case "num": case "str": case "bool": return n.v;
    case "empty": return null;
    case "err": return errOf(n.v);
    case "name": { // a LET or LAMBDA name in reach, else a defined name: its formula, worked out where it's used (a name that loops back is #NAME?)
      const bound = ctx.scope?.get(paramKey(n.v));
      if (bound !== undefined) return bound;
      if ((ctx as Ctx & { depth?: number }).depth! > 8) return ERR.NAME;
      const node = ctx.name?.(n.v);
      if (!node) return ERR.NAME;
      // a defined name's formula is worked out in its own scope (the workbook's or its sheet's), never with the LET or
      // LAMBDA names in reach where it's used: Tax = Rate*2 means the defined Rate inside =LET(Rate,100,Tax)
      const inner = { ...ctx, scope: undefined, omit: undefined, depth: ((ctx as Ctx & { depth?: number }).depth ?? 0) + 1 } as Ctx;
      return ev(node, inner);
    }
    case "ref": { const sid = n.ref.sheet === undefined ? ctx.sid : ctx.sheetId(n.ref.sheet); return sid === undefined ? ERR.REF : { sid, r1: n.ref.r1, c1: n.ref.c1, r2: n.ref.r2, c2: n.ref.c2 }; }
    case "sref": { const a = ctx.sref?.(n.s) ?? "#REF!"; return typeof a === "string" ? errOf(a) : a; }
    case "spill": { const sid = n.ref.sheet === undefined ? ctx.sid : ctx.sheetId(n.ref.sheet); return (sid !== undefined && ctx.spill?.(sid, n.ref.r1, n.ref.c1)) || ERR.REF; }
    case "arr": return n.rows.map((row) => row.map((x) => ev(x, ctx) as Item));
    case "un": { const x = ev(n.x, ctx); return many(x) && !(ctx.legacy && !ctx.inArray && isArea(x)) ? placewise([block(x, ctx)], ([v]) => unary(n.op, v)) : unary(n.op, single(x, ctx)); }
    case "bin": return spread(ev(n.a, ctx), ev(n.b, ctx), ctx, (a, b) => binary(n.op, a, b));
    case "fn": {
      const own = ctx.scope?.get(paramKey(n.name)); // a LAMBDA a LET named, or a parameter that is one
      if (own instanceof Lambda) return invoke(own, n.args, ctx);
      if (Object.hasOwn(MADE, n.name)) return MADE[n.name](n.args, ctx);
      const lazy = Object.hasOwn(LAZY, n.name) ? LAZY[n.name] : undefined;
      if (lazy) return lazy(n.args, (m) => ev(m, ctx), ctx);
      if (!hasFunction(n.name) && ctx.name) { // a defined name that is a LAMBDA (Name Manager's own functions)
        const node = ctx.name(n.name);
        if (node) { const f = ev(node, { ...ctx, scope: undefined, omit: undefined }); if (f instanceof Lambda) return invoke(f, n.args, ctx); if (isErr(f)) return f; }
      }
      const actx = ctx.legacy && !ctx.inArray && ARRAY_ARGS.has(n.name) ? { ...ctx, inArray: true } : ctx;
      // (which values were written but left empty: callOnce says what each stands for, EMPTY_AS, else left out)
      const empty = n.args.flatMap((a, i) => (a.t === "empty" ? [i] : []));
      return call(n.name, n.args.map((a) => ev(a, actx)), ctx, empty.length ? empty : undefined);
    }
    case "call": { const f = ev(n.f, ctx); return f instanceof Lambda ? invoke(f, n.args, ctx) : isErr(f) ? f : ERR.VALUE; }
  }
}

// ── LET, LAMBDA and the functions that take one ──────────
// Built from Microsoft's help articles on LET, LAMBDA, MAP, REDUCE, SCAN, BYROW, BYCOL, MAKEARRAY and ISOMITTED, and
// what Excel for Mac worked out for them (excel-lambda.xlsx). Names are lexical: a LAMBDA keeps the LET names it was
// made among; a parameter left out is empty (ISOMITTED says so); too many values, or a missing required one, is #VALUE!.
const LAM_DEPTH = 1024; // a LAMBDA that calls itself (through its defined name) stops here, or where the stack runs out first, with #NUM!
function invoke(fn: Lambda, args: Node[], ctx: Ctx): Val { return apply(fn, args.map((a) => (a.t === "empty" ? undefined : ev(a, ctx))), ctx); }
function apply(fn: Lambda, vals: (Val | undefined)[], ctx: Ctx): Val {
  if (vals.length > fn.params.length) return ERR.VALUE;
  const lam = (ctx.lam ?? 0) + 1;
  if (lam > LAM_DEPTH) return ERR.NUM;
  const scope = new Map(fn.scope ?? []), omit = new Set<string>();
  for (let k = 0; k < fn.params.length; k++) {
    const v = vals[k], p = fn.params[k];
    if (v === undefined) { if (k < fn.optional) return ERR.VALUE; scope.set(p, null); omit.add(p); } else { scope.set(p, v); omit.delete(p); }
  }
  return ev(fn.body, { ...ctx, scope, omit, lam });
}
/** One value from what a LAMBDA gave back for one place of MAP, SCAN, BYROW, BYCOL or MAKEARRAY (a block there is #CALC!). */
function one(v: Val, ctx: Ctx): Item {
  if (v instanceof Lambda) return ERR.CALC;
  if (isArea(v)) return v.r1 === v.r2 && v.c1 === v.c2 ? ctx.at(v.sid, v.r1, v.c1) : ERR.CALC;
  if (isArr(v)) { const [h, w] = sizeOf(v); return h === 1 && w === 1 ? cellAt(v, 0, 0) ?? null : ERR.CALC; }
  return v;
}
const fnArg = (n: Node | undefined, ctx: Ctx): Lambda | Error => { if (!n) return ERR.VALUE; const f = ev(n, ctx); return f instanceof Lambda ? f : isErr(f) ? f : ERR.VALUE; };
const MAX_MADE = 200_000; // MAKEARRAY and friends stay inside the sheet's cell cap
const MADE: Record<string, (a: Node[], ctx: Ctx) => Val> = {
  LET: (a, ctx) => {
    if (a.length < 3 || a.length % 2 === 0) return ERR.VALUE;
    let inner: Ctx = ctx;
    for (let k = 0; k + 1 < a.length; k += 2) {
      const nm = a[k];
      if (nm.t !== "name") return ERR.NAME;
      const v = ev(a[k + 1], inner);
      inner = { ...inner, scope: new Map(inner.scope ?? []).set(paramKey(nm.v), v) };
    }
    return ev(a[a.length - 1], inner);
  },
  LAMBDA: (a, ctx) => {
    if (!a.length) return ERR.VALUE;
    const params: string[] = [];
    let optional = -1;
    for (const p of a.slice(0, -1)) {
      const opt = p.t === "sref" ? !p.s.table && !p.s.items.length && !!p.s.c1 && !p.s.c2 : p.t === "name" && /^_xlop\./i.test(p.v);
      if (p.t !== "name" && !opt) return ERR.VALUE;
      if (opt) { if (optional < 0) optional = params.length; } else if (optional >= 0) return ERR.VALUE; // optional ones come last
      const key = paramKey(p.t === "name" ? p.v : (p as { s: SRef }).s.c1!);
      if (params.includes(key)) return ERR.VALUE;
      params.push(key);
    }
    return new Lambda(params, optional < 0 ? params.length : optional, a[a.length - 1], ctx.scope);
  },
  ISOMITTED: (a, ctx) => (a.length === 1 && a[0].t === "name" ? !!ctx.omit?.has(paramKey(a[0].v)) : a.length === 1 ? false : ERR.VALUE),
  MAP: (a, ctx) => {
    if (a.length < 2) return ERR.VALUE;
    const fn = fnArg(a[a.length - 1], ctx);
    if (!(fn instanceof Lambda)) return fn;
    const ms = a.slice(0, -1).map((x) => grid(ev(x, ctx), ctx)), rows = Math.max(...ms.map((m) => m.length)), cols = Math.max(...ms.map((m) => m[0]?.length ?? 0));
    if (rows * cols > MAX_MADE) return ERR.NUM;
    const out: Arr = [];
    for (let r = 0; r < rows; r++) { const row: Item[] = []; for (let c = 0; c < cols; c++) row.push(one(apply(fn, ms.map((m) => { const v = m[r]?.[c]; return v === undefined ? ERR.NA : v; }), ctx), ctx)); out.push(row); } // (a blank cell is a blank, not #N/A)
    return out;
  },
  REDUCE: (a, ctx) => {
    if (a.length !== 3) return ERR.VALUE;
    const fn = fnArg(a[2], ctx);
    if (!(fn instanceof Lambda)) return fn;
    let acc: Val = a[0].t === "empty" ? 0 : ev(a[0], ctx);
    for (const row of grid(ev(a[1], ctx), ctx)) for (const v of row) acc = apply(fn, [acc, v], ctx);
    return acc;
  },
  SCAN: (a, ctx) => {
    if (a.length !== 3) return ERR.VALUE;
    const fn = fnArg(a[2], ctx);
    if (!(fn instanceof Lambda)) return fn;
    let acc: Val = a[0].t === "empty" ? 0 : ev(a[0], ctx);
    return grid(ev(a[1], ctx), ctx).map((row) => row.map((v) => { acc = apply(fn, [acc, v], ctx); return one(acc, ctx); }));
  },
  BYROW: (a, ctx) => {
    if (a.length !== 2) return ERR.VALUE;
    const fn = fnArg(a[1], ctx);
    return fn instanceof Lambda ? grid(ev(a[0], ctx), ctx).map((row) => [one(apply(fn, [[row]], ctx), ctx)]) : fn;
  },
  BYCOL: (a, ctx) => {
    if (a.length !== 2) return ERR.VALUE;
    const fn = fnArg(a[1], ctx);
    if (!(fn instanceof Lambda)) return fn;
    const m = grid(ev(a[0], ctx), ctx);
    return [(m[0] ?? []).map((_v, c) => one(apply(fn, [m.map((row) => [row[c]])], ctx), ctx))];
  },
  MAKEARRAY: (a, ctx) => {
    if (a.length !== 3) return ERR.VALUE;
    const r = toNum(single(ev(a[0], ctx), ctx)), c = toNum(single(ev(a[1], ctx), ctx));
    if (isErr(r)) return r;
    if (isErr(c)) return c;
    const rows = Math.trunc(r), cols = Math.trunc(c);
    if (rows < 1 || cols < 1) return ERR.VALUE;
    if (rows * cols > MAX_MADE) return ERR.NUM;
    const fn = fnArg(a[2], ctx);
    if (!(fn instanceof Lambda)) return fn;
    return Array.from({ length: rows }, (_x, i) => Array.from({ length: cols }, (_y, j) => one(apply(fn, [i + 1, j + 1], ctx), ctx)));
  },
};
function result(v: Val, ctx: Ctx): { v: Scalar; e?: 1 } {
  let x = single(v, ctx);
  if (x === null) x = 0; // a formula that lands on an empty cell shows 0, as in Excel
  if (isErr(x)) return { v: x.message, e: 1 };
  if (typeof x === "number") {
    if (!Number.isFinite(x)) return { v: "#NUM!", e: 1 };
    x = Number(x.toPrecision(15)); // 0.1 + 0.2 is 0.3
    if (Object.is(x, -0)) x = 0;
  }
  return { v: x };
}

// ── Defined names ────────────────────────────────────────
/** name → its formula text, as seen from a sheet: that sheet's own name first, then the workbook's. */
type Names = (name: string, sid: number) => string | null;
// The finder is kept per names list and per list of sheets (ids and names, in order): renaming, adding, deleting or
// moving a sheet gives a new one, so Two!Rate is found as New!Rate once Two is renamed New.
const finders = new WeakMap<object, { sheets: string; f: Names }>();
function namesOf(book: Book): Names {
  const list = book.names;
  if (!list?.length) return () => null;
  const sheets = book.sheets.map((s) => `${s.id}:${s.name.toLowerCase()}`).join("|");
  const had = finders.get(list);
  if (had && had.sheets === sheets) return had.f;
  const by = new Map<string, { ref: string; sid?: number }[]>(), ids = new Map(book.sheets.map((s) => [s.name.toLowerCase(), s.id]));
  for (const n of list) { const k = n.name.toLowerCase(); const a = by.get(k); if (a) a.push(n); else by.set(k, [n]); }
  const f: Names = (name, sid) => {
    // Sheet2!Rate: that sheet's own name, else the workbook's (Excel reads E!Amount as the workbook's Amount when E has
    // none of its own; review round 8); a plain name: this sheet's own, else the workbook's
    const q = name.includes("!") ? splitName(name) : { name };
    const a = by.get(q.name.toLowerCase());
    if (!a) return null;
    if (q.sheet !== undefined) { const id = ids.get(q.sheet.toLowerCase()); const hit = id !== undefined ? a.find((x) => x.sid === id) ?? a.find((x) => x.sid === undefined) : undefined; return hit ? hit.ref : null; }
    const hit = a.find((x) => x.sid === sid) ?? a.find((x) => x.sid === undefined);
    return hit ? hit.ref : null;
  };
  finders.set(list, { sheets, f });
  return f;
}
/** The references a formula reads, through the defined names it uses (a name's own names too, a few levels deep). */
function refsThrough(p: ReturnType<typeof parse>, names: Names, sid: number, depth = 0): { refs: ReturnType<typeof parse>["refs"]; fns: string[]; srefs: SRef[]; unknown: string[] } {
  const called = p.fns.filter((f) => !hasFunction(f)); // a defined name called like a function: a LAMBDA, whose cells count too
  if ((!p.names.length && !called.length) || depth > 8) return { refs: p.refs, fns: p.fns, srefs: p.srefs, unknown: [] };
  const refs = [...p.refs], fns = [...p.fns], srefs = [...p.srefs], unknown: string[] = [];
  for (const nm of [...p.names, ...called]) {
    const ref = names(nm, sid);
    if (ref === null) { unknown.push(nm); continue; }
    const inner = refsThrough(parse(ref), names, sid, depth + 1);
    pushAll(refs, inner.refs); pushAll(fns, inner.fns); pushAll(srefs, inner.srefs); pushAll(unknown, inner.unknown);
  }
  return { refs, fns, srefs, unknown };
}
/** What a formula on a sheet reads and calls once the defined names it uses (LAMBDA names too) are looked through, and
 *  the names it uses that nothing defines. */
export const readsThrough = (book: Book, f: string, sid: number) => refsThrough(parse(f), namesOf(book), sid);
/** Where an Excel table reference points from a cell (sheet id, row, column); the graph keeps one for the tables as they are. */
type Tables = (s: SRef, sid: number, r: number, c: number) => Area | string;
const tablesOf = (book: Book): Tables => (s, sid, r, c) => srefArea(book, s, sid, r, c);
const tableSig = (book: Book) => book.sheets.some((s) => s.tables?.length) ? JSON.stringify(book.sheets.map((s) => (s.tables ?? []).map((t) => [s.id, t.name, t.at, t.header, t.totals, t.cols.map((c) => c.name)]))) : "";

// ── Who reads whom ───────────────────────────────────────
const KS = 2 ** 34, KC = 16384; // a cell's key: sheet id · 2^34 + row · 2^14 + column
const keyOf = (sid: number, r: number, c: number) => sid * KS + r * KC + c;
type Prec = { cells: number[]; ranges: Area[] };
type Bucket = Map<number, Area[]>; // dependent → the areas it reads here
type Graph = {
  sig: string; ids: Map<string, number>; names: Names; tables: Tables; prec: Map<number, Prec>; cellDeps: Map<number, Set<number>>; cols: Map<number, Bucket>; tall: Map<number, Bucket>; wide: Map<number, Bucket>; vol: Set<number>; sk: Set<number>;
  clear: { sid: number; rect: Rect }[]; // spills whose formula went: their values are taken away on the next run
  wake: number[];                      // dynamic arrays to work out again (a cell where they spill, or want to, changed)
};
const graphs = new WeakMap<Book, Graph>();
const sheetSig = (book: Book) => book.sheets.map((s) => `${s.id}:${s.name.toLowerCase()}`).sort().join("|") + (book.names?.length ? `|${JSON.stringify(book.names.map((n) => [n.name, n.ref, n.sid]))}` : "");
const sigOf = (book: Book) => `${sheetSig(book)}#${tableSig(book)}`;
// A range is filed where a changed cell will look for it: a short one under each 64-row block it covers (and, when it's
// narrow, each column), so a cell only checks the ranges near it: a 20,000-row sheet of =SUM(A1:H1) is 64 checks a cell,
// not 20,000. A tall one (a whole column) is filed under its columns, or its sheet when it's wide too.
const NARROW = 32, SHORT = 64 * 32, BLOCKS = 2 ** 14;
const colKey = (sid: number, c: number) => sid * KC + c, blockKey = (sid: number, c: number, r: number) => (sid * KC + c) * BLOCKS + (r >> 6);
function bucketsOf(g: Graph, a: Area, make: boolean): Bucket[] {
  const out: Bucket[] = [];
  const get = (m: Map<number, Bucket>, k: number) => { let b = m.get(k); if (!b && make) m.set(k, (b = new Map())); if (b) out.push(b); };
  const tall = a.r2 - a.r1 >= SHORT;
  if (a.c2 - a.c1 >= NARROW) { if (tall) get(g.wide, -1 - a.sid); else for (let r = a.r1 & ~63; r <= a.r2; r += 64) get(g.wide, a.sid * BLOCKS + (r >> 6)); }
  else if (tall) for (let c = a.c1; c <= a.c2; c++) get(g.tall, colKey(a.sid, c));
  else for (let c = a.c1; c <= a.c2; c++) for (let r = a.r1 & ~63; r <= a.r2; r += 64) get(g.cols, blockKey(a.sid, c, r));
  return out;
}
function link(g: Graph, key: number, sid: number, f: string) {
  const p0 = parse(f), p = p0.names.length || p0.fns.some((x) => !hasFunction(x)) ? { ...p0, ...refsThrough(p0, g.names, sid) } : p0, prec: Prec = { cells: [], ranges: [] };
  // a table reference reads the cells it means today (the graph is made again when a table changes shape)
  const fromTables: { sheet?: undefined; r1: number; c1: number; r2: number; c2: number; sid: number }[] = [];
  if (p.srefs.length) {
    g.sk.add(key);
    const rest = key - sid * KS, r = Math.floor(rest / KC), c = rest % KC;
    for (const s of p.srefs) { const a = g.tables(s, sid, r, c); if (typeof a !== "string") fromTables.push(a); }
  }
  for (const ref of [...p.refs, ...fromTables]) {
    const tsid = "sid" in ref ? ref.sid : ref.sheet === undefined ? sid : g.ids.get(ref.sheet.toLowerCase());
    if (tsid === undefined) continue;
    if (ref.r1 === ref.r2 && ref.c1 === ref.c2) {
      const k = keyOf(tsid, ref.r1, ref.c1);
      prec.cells.push(k);
      let s = g.cellDeps.get(k);
      if (!s) g.cellDeps.set(k, (s = new Set()));
      s.add(key);
    } else {
      const a: Area = { sid: tsid, r1: ref.r1, c1: ref.c1, r2: ref.r2, c2: ref.c2 };
      prec.ranges.push(a);
      for (const b of bucketsOf(g, a, true)) { const list = b.get(key); if (list) list.push(a); else b.set(key, [a]); }
    }
  }
  g.prec.set(key, prec);
  if (p.fns.some((n) => VOLATILE.has(n) || DATABASE.has(n))) g.vol.add(key); // (the database functions: a computed criterion's cells, functions.ts DATABASE)
}
function unlink(g: Graph, key: number) {
  const prec = g.prec.get(key);
  if (!prec) return;
  for (const k of prec.cells) { const s = g.cellDeps.get(k); if (s) { s.delete(key); if (!s.size) g.cellDeps.delete(k); } }
  for (const a of prec.ranges) for (const b of bucketsOf(g, a, false)) b.delete(key);
  g.prec.delete(key);
  g.vol.delete(key);
  g.sk.delete(key);
}
function buildGraph(book: Book): Graph {
  const g: Graph = { sig: sigOf(book), ids: new Map(book.sheets.map((s) => [s.name.toLowerCase(), s.id])), names: namesOf(book), tables: tablesOf(book), prec: new Map(), cellDeps: new Map(), cols: new Map(), tall: new Map(), wide: new Map(), vol: new Set(), sk: new Set(), clear: [], wake: [] };
  for (const sh of book.sheets) eachCell(sh, (r, c, cell) => { if (cell.f !== undefined) link(g, keyOf(sh.id, r, c), sh.id, cell.f); });
  return g;
}
function dependents(g: Graph, key: number): number[] {
  const sid = Math.floor(key / KS), rest = key - sid * KS, r = Math.floor(rest / KC), c = rest % KC;
  const out: number[] = [], direct = g.cellDeps.get(key);
  if (direct) for (const d of direct) out.push(d);
  for (const b of [g.cols.get(blockKey(sid, c, r)), g.tall.get(colKey(sid, c)), g.wide.get(sid * BLOCKS + (r >> 6)), g.wide.get(-1 - sid)]) if (b) for (const [d, areas] of b) for (const a of areas) if (r >= a.r1 && r <= a.r2 && c >= a.c1 && c <= a.c2) { out.push(d); break; }
  return out;
}
const same = (a: Cell | undefined, b: Cell | undefined) => a === b || (a?.v === b?.v && a?.f === b?.f && a?.e === b?.e);
// ── Dynamic arrays: where each spills ────────────────────
type Anchor = { r: number; c: number; rect: Rect };
const anchorCache = new WeakMap<object, Anchor[]>();
/** The cells of a sheet that spill (or want to): their block, read from each chunk once. */
function anchorsOf(sh: Sheet): Anchor[] {
  const out: Anchor[] = [];
  for (const [k, ch] of sh.chunks) {
    let list = anchorCache.get(ch);
    if (!list) {
      list = [];
      for (const [i, cell] of ch) { const ref = cell.a ?? cell.sp; const q = ref ? parseRect(ref) : null; if (q) list.push({ r: (k << 6) + (i >> 14), c: i & 16383, rect: q }); }
      anchorCache.set(ch, list);
    }
    for (const x of list) out.push(x);
  }
  return out;
}
/** The dynamic array a cell belongs to (its formula's cell and block), when it holds one or a value one spilled. */
export function spillAt(sh: Sheet, r: number, c: number): { r: number; c: number; rect: Rect } | null {
  for (const an of anchorsOf(sh)) if (inRect(an.rect, r, c) || (an.r === r && an.c === c)) return an;
  return null;
}
/** The cells that differ between two versions of a workbook; the graph is brought from `prev` to `next` on the way. */
function carry(g: Graph, prev: Book, next: Book): number[] {
  const changed: number[] = [], old = new Map(prev.sheets.map((s) => [s.id, s]));
  for (const sh of next.sheets) {
    const was = old.get(sh.id)!;
    // merged cells and tables block a spill too: when they change, every array on the sheet is worked out again
    if (was.merges !== sh.merges || was.tables !== sh.tables) for (const an of [...anchorsOf(was), ...anchorsOf(sh)]) g.wake.push(keyOf(sh.id, an.r, an.c));
    if (was.chunks === sh.chunks) continue;
    let anchors: Anchor[] | null = null;
    const visit = (k: number, a: ReadonlyMap<number, Cell> | undefined, b: ReadonlyMap<number, Cell> | undefined) => {
      const base = (k << 6) * KC, seen = (i: number, x: Cell | undefined, y: Cell | undefined) => {
        if (same(x, y) && x?.a === y?.a && !!x?.g === !!y?.g) return;
        const key = sh.id * KS + base + i; // i is already (row in chunk)·2^14 + column
        changed.push(key);
        if (x?.f !== y?.f) { if (x?.f !== undefined) unlink(g, key); if (y?.f !== undefined) link(g, key, sh.id, y.f); }
        // a spilling formula replaced or removed: what it spilled goes
        const r = (k << 6) + (i >> 14), c = i & 16383;
        // (and what read its block is worked out again: the block may have been kept empty, its formula on a loop)
        if (x?.a && x.f !== undefined && (y?.f !== x.f || y.a !== x.a)) {
          const q = parseRect(x.a);
          if (q) { g.clear.push({ sid: sh.id, rect: q }); if ((q.r2 - q.r1 + 1) * (q.c2 - q.c1 + 1) <= SPILL_MAX) for (let rr = q.r1; rr <= q.r2; rr++) for (let cc = q.c1; cc <= q.c2; cc++) if (rr !== r || cc !== c) changed.push(keyOf(sh.id, rr, cc)); }
        }
        // a cell where an array spills (or wants to) changed by hand: that array is worked out again (#SPILL!, or spilling now)
        if (!y?.g && (x?.g || !x || x.v === null || !y || y.v === null)) {
          anchors ??= [...anchorsOf(was), ...anchorsOf(sh)];
          for (const an of anchors) if (inRect(an.rect, r, c) && (an.r !== r || an.c !== c)) g.wake.push(keyOf(sh.id, an.r, an.c));
        }
      };
      if (b) for (const [i, y] of b) seen(i, a?.get(i), y);
      if (a) for (const [i, x] of a) if (!b?.has(i)) seen(i, x, undefined);
    };
    for (const [k, b] of sh.chunks) { const a = was.chunks.get(k); if (a !== b) visit(k, a, b); }
    for (const [k, a] of was.chunks) if (!sh.chunks.has(k)) visit(k, a, undefined);
  }
  return changed;
}

// ── Recalculating ────────────────────────────────────────
const NONE: number[] = [];
/** Whether a cell of an array's block (other than its own) holds something of its own: a value or formula that isn't
 *  one the array spilled there. */
function ownIn(ed: Editor, q: Rect, r: number, c: number): boolean {
  if ((q.r2 - q.r1 + 1) * (q.c2 - q.c1 + 1) > SPILL_MAX) return false;
  for (let rr = q.r1; rr <= q.r2; rr++) for (let cc = q.c1; cc <= q.c2; cc++) {
    if (rr === r && cc === c) continue;
    const x = ed.get(rr, cc);
    if (x && !x.g && (x.v !== null || x.f !== undefined)) return true;
  }
  return false;
}
const SPILL_MAX = 200_000; // the most cells one array spills into (the editor's own cap on a workbook)
/** Test only: a block bigger than `clipOver` cells is read only as far as its sheet holds anything (its true size and
 *  blank runs kept: tail.ts). 0 clips every block that reaches past the data, Infinity none (review round 9's
 *  differential test works each formula out both ways). */
export const engineKnobs = { clipOver: SPILL_MAX };
function run(book: Book, g: Graph, seeds: Iterable<number> | null, again = false): { book: Book; ghosts: number[] } {
  const eds = new Map<number, Editor>(), sheets = new Map<number, Sheet>();
  for (const sh of book.sheets) { eds.set(sh.id, editor(sh)); sheets.set(sh.id, sh); }
  const ghosts: number[] = []; // spilled values that changed: what reads them is worked out on the next pass
  // spills whose formula went: their values go (the cell's own format stays)
  for (const { sid, rect } of g.clear.splice(0)) {
    const ed = eds.get(sid);
    if (ed) for (let r = rect.r1; r <= rect.r2; r++) for (let c = rect.c1; c <= rect.c2; c++) { const x = ed.get(r, c); if (x?.g) { ed.set(r, c, x.s ? { v: null, s: x.s } : undefined); ghosts.push(keyOf(sid, r, c)); } }
  }
  // everything downstream of the seeds, and the edges between them
  const out = new Map<number, number[]>(), indeg = new Map<number, number>(), queue: number[] = [];
  const visit = (k: number) => { if (!out.has(k)) { out.set(k, NONE); queue.push(k); } };
  // worked out from scratch: values an array spilled whose formula is gone (or no longer spills over them) go first
  if (!seeds) for (const sh of book.sheets) {
    let owners: Rect[] | null = null;
    eachCell(sh, (r, c, cell) => {
      if (!cell.g) return;
      owners ??= anchorsOf(sh).filter((an) => getCell(sh, an.r, an.c)?.a !== undefined).map((an) => an.rect);
      if (!owners.some((q) => inRect(q, r, c))) { eds.get(sh.id)!.set(r, c, cell.s ? { v: null, s: cell.s } : undefined); ghosts.push(keyOf(sh.id, r, c)); }
    });
  }
  if (seeds) { for (const k of seeds) visit(k); for (const k of g.wake.splice(0)) visit(k); if (!again) for (const k of g.vol) visit(k); } else for (const k of g.prec.keys()) visit(k);
  // a dynamic array is read through the cells it spills into: what reads those depends on it (so a chain of arrays,
  // each reading the next one's spill, is worked out in one pass, in order)
  const spillDeps = (k: number): number[] => {
    const sid = Math.floor(k / KS), rest = k - sid * KS, r = Math.floor(rest / KC), c = rest % KC, cell = eds.get(sid)?.get(r, c);
    const q = cell?.dyn && cell.a ? parseRect(cell.a) : null;
    if (!q || (q.r2 - q.r1 + 1) * (q.c2 - q.c1 + 1) > SPILL_MAX) return NONE;
    // a cell of the block holding something of its own blocks the array: it spills nothing, so nothing reads through it
    // (else a loop kept empty, its block typed into, would be a loop for ever and lose what was typed, see below)
    if (ownIn(eds.get(sid)!, q, r, c)) return NONE;
    const more: number[] = [];
    for (let rr = q.r1; rr <= q.r2; rr++) for (let cc = q.c1; cc <= q.c2; cc++) if (rr !== r || cc !== c) for (const d of dependents(g, keyOf(sid, rr, cc))) if (d !== k) more.push(d);
    return more;
  };
  for (let i = 0; i < queue.length; i++) {
    const own = dependents(g, queue[i]), via = spillDeps(queue[i]), deps = via.length ? [...new Set([...own, ...via])] : own;
    out.set(queue[i], deps);
    for (const d of deps) { indeg.set(d, (indeg.get(d) ?? 0) + 1); visit(d); }
  }
  // in dependency order; what's left over sits on a loop, or downstream of one
  const order: number[] = queue.filter((k) => !indeg.get(k));
  const release = (k: number) => { for (const d of out.get(k)!) { const n = indeg.get(d)! - 1; indeg.set(d, n); if (n === 0) order.push(d); } };
  let done = 0;
  const drain = () => { for (; done < order.length; done++) release(order[done]); };
  drain();
  // what's left sits on a loop or reads one (is downstream of one, or upstream of another): the loops are the cells of
  // a strongly connected group of two or more, or a cell reading itself (Tarjan's, without recursion); they show
  // #CIRC!, and everything else is worked out in order once the loops it reads are
  const loops = new Set<number>();
  if (order.length < queue.length) {
    const left = queue.filter((k) => indeg.get(k)! > 0), inLeft = new Set(left);
    const index = new Map<number, number>(), low = new Map<number, number>(), stack: number[] = [], on = new Set<number>();
    let next = 0;
    for (const root of left) {
      if (index.has(root)) continue;
      const work: [number, number][] = [[root, 0]];
      index.set(root, next); low.set(root, next); next++; stack.push(root); on.add(root);
      while (work.length) {
        const top = work[work.length - 1], [v, i] = top, deps = out.get(v)!;
        if (i < deps.length) {
          top[1]++;
          const w = deps[i];
          if (!inLeft.has(w)) continue;
          if (!index.has(w)) { index.set(w, next); low.set(w, next); next++; stack.push(w); on.add(w); work.push([w, 0]); }
          else if (on.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!));
          continue;
        }
        work.pop();
        if (work.length) { const u = work[work.length - 1][0]; low.set(u, Math.min(low.get(u)!, low.get(v)!)); }
        if (low.get(v) === index.get(v)) {
          const group: number[] = [];
          let w: number;
          do { w = stack.pop()!; on.delete(w); group.push(w); } while (w !== v);
          if (group.length > 1 || deps.includes(v)) for (const x of group) loops.add(x);
        }
      }
    }
    for (const k of loops) for (const d of out.get(k)!) if (!loops.has(d)) { const n = indeg.get(d)! - 1; indeg.set(d, n); if (n === 0) order.push(d); }
    drain();
  }

  const pending = new Set<number>(), active = new Set<number>(), ranges = new Map<string, Arr>();
  for (const k of queue) if (g.prec.has(k)) pending.add(k);
  const put = (k: number, v: { v: Scalar; e?: 1 }) => {
    const sid = Math.floor(k / KS), rest = k - sid * KS, r = Math.floor(rest / KC), c = rest % KC, ed = eds.get(sid)!, cell = ed.get(r, c);
    if (!cell || (cell.v === v.v && cell.e === v.e)) return;
    const { e: _e, ...keep } = cell;
    ed.set(r, c, v.e ? { ...keep, v: v.v, e: 1 } : { ...keep, v: v.v });
  };
  let depth = 0;
  const at = (sid: number, r: number, c: number): Item => {
    const cell = eds.get(sid)?.get(r, c);
    if (!cell) return null;
    if (cell.f !== undefined && (pending.size || active.size)) {
      const k = keyOf(sid, r, c);
      if (active.has(k)) return ERR.CIRC;
      if (pending.has(k)) { if (depth > 200) return ERR.CIRC; work(k); return at(sid, r, c); } // only reached through OFFSET / INDIRECT
    }
    return cell.e ? errOf(cell.v as string) : cell.v;
  };
  const base = {
    at,
    arr(a: Area): Arr {
      const sh = sheets.get(a.sid);
      if (!sh) return [[ERR.REF]];
      let { r2, c2 } = a;
      // read whole up to a spill's worth of cells; a huge block (a whole column) only as far as the sheet has anything,
      // its true size kept with it (functions.ts sizedArr)
      if ((r2 - a.r1 + 1) * (c2 - a.c1 + 1) > engineKnobs.clipOver) { const b = bounds(sh); r2 = Math.min(r2, Math.max(b.rows - 1, a.r1)); c2 = Math.min(c2, Math.max(b.cols - 1, a.c1)); }
      // (kept by the block asked for, not the part read: E!C:C cut to C1:C4 is not E!C1:C4, whose true size is its own)
      const id = `${a.sid}:${a.r1}:${a.c1}:${a.r2}:${a.c2}`;
      let m = ranges.get(id);
      if (m) return m;
      m = [];
      for (let r = a.r1; r <= r2; r++) { const row: Item[] = new Array(c2 - a.c1 + 1); for (let c = a.c1; c <= c2; c++) row[c - a.c1] = at(a.sid, r, c); m.push(row); }
      sizedArr(m, a.r2 - a.r1 + 1, a.c2 - a.c1 + 1);
      if (depth <= 1) ranges.set(id, m); // deeper than that a cell still being worked out may be inside it
      return m;
    },
    sheetId: (name: string) => g.ids.get(name.toLowerCase()),
    formulaAt: (sid: number, r: number, c: number) => eds.get(sid)?.get(r, c)?.f,
    hidden: (sid: number, r: number): 0 | 1 | 2 => { const sh = sheets.get(sid); return !sh ? 0 : rowHidden(sh, r); },
    spill: (sid: number, r: number, c: number): Area | null => {
      const cell = eds.get(sid)?.get(r, c);
      if (!cell || cell.f === undefined) return null;
      if (pending.has(keyOf(sid, r, c))) at(sid, r, c); // worked out first, so its block is the one it has now
      const now = eds.get(sid)!.get(r, c), q = now?.a ? parseRect(now.a) : null;
      return q ? { sid, ...q } : { sid, r1: r, c1: c, r2: r, c2: c }; // a blocked one: its own cell, so #SPILL! carries on (as in Excel)
    },
  };
  /** Spill a dynamic array's block from (r, c), or say why it can't (#SPILL!): what was there, merged cells, a table, another spill. */
  const spillOut = (sid: number, r: number, c: number, m0: Arr): { first: Item } | null => {
    // (a block that holds less than it is, small enough to spill, spills laid out in full: TAKE(A:A+1,10) is ten values)
    const [trueRows, trueCols] = sizeOf(m0), whole = trueRows * trueCols <= SPILL_MAX && (m0.length !== trueRows || (m0[0]?.length ?? 0) !== trueCols) ? full(m0) : m0;
    const m = isErr(whole) ? m0 : whole;
    const ed = eds.get(sid)!, sh = sheets.get(sid)!, rows = m.length, cols = m[0]?.length ?? 0;
    const rect: Rect = { r1: r, c1: c, r2: r + rows - 1, c2: c + cols - 1 }, cell = ed.get(r, c)!;
    const was = cell.a ? parseRect(cell.a) : null;
    let blocked = trueRows * trueCols > SPILL_MAX || rows * cols > SPILL_MAX || rect.r2 >= MAX_ROWS || rect.c2 >= MAX_COLS || sh.merges.some((q) => overlaps(q, rect)) || !!sh.tables?.some((t) => overlaps(t.at, rect));
    if (!blocked) {
      const others = anchorsOf(sh).filter((an) => (an.r !== r || an.c !== c) && overlaps(an.rect, rect));
      for (let rr = r; rr <= rect.r2 && !blocked; rr++) for (let cc = c; cc <= rect.c2 && !blocked; cc++) {
        if (rr === r && cc === c) continue;
        const x = ed.get(rr, cc);
        if (x && !x.g && (x.v !== null || x.f !== undefined)) blocked = true;
        else if (x?.g && others.some((an) => inRect(an.rect, rr, cc) && !(was && inRect(was, rr, cc)))) blocked = true;
      }
    }
    // what it spilled before and doesn't now goes
    const keep = blocked ? null : rect;
    if (was) for (let rr = was.r1; rr <= was.r2; rr++) for (let cc = was.c1; cc <= was.c2; cc++) {
      if ((rr === r && cc === c) || (keep && inRect(keep, rr, cc))) continue;
      const x = ed.get(rr, cc);
      if (x?.g) { ed.set(rr, cc, x.s ? { v: null, s: x.s } : undefined); ghosts.push(keyOf(sid, rr, cc)); }
    }
    const { a: _a, sp: _sp, ...rest } = ed.get(r, c)!;
    if (blocked) { ed.set(r, c, { ...rest, sp: rectA1(rect) }); return null; }
    for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
      if (!i && !j) continue;
      const v = m[i][j], x = ed.get(r + i, c + j), e = isErr(v), val: Scalar = e ? (v as Error).message : v === null ? 0 : (v as Scalar);
      if (x?.g && x.v === val && !!x.e === e) continue;
      ed.set(r + i, c + j, { v: val, g: 1, ...(e ? { e: 1 as const } : {}), ...(x?.s ? { s: x.s } : {}) });
      ghosts.push(keyOf(sid, r + i, c + j));
    }
    ed.set(r, c, rows * cols > 1 ? { ...rest, a: rectA1(rect) } : rest);
    return { first: m[0][0] }; // (a blank first value is a value: only null itself means blocked)
  };
  const names = namesOf(book), tables = tablesOf(book);
  /** What a formula in (sid, r, c) sees; evalAt works another formula out as if it were in a cell (the D-functions'
   *  computed criteria, one record at a time). */
  const cellCtx = (sid: number, r: number, c: number, legacy: boolean): Ctx => {
    const ctx: Ctx = {
      ...base, sid, r, c, name: (nm) => { const f = names(nm, sid); return f === null ? null : parse(f).ast; }, nameRef: (nm) => refOfName(ctx, nm), sref: (s) => tables(s, sid, r, c), ...(legacy ? { legacy: true } : {}),
      evalAt: (f, s2, r2, c2) => { const q = parse(f); return q.ast ? ev(q.ast, cellCtx(s2, r2, c2, true)) : ERR.NAME; },
    };
    return ctx;
  };
  function work(k: number) {
    pending.delete(k);
    const sid = Math.floor(k / KS), rest = k - sid * KS, r = Math.floor(rest / KC), c = rest % KC, cell = eds.get(sid)?.get(r, c);
    if (!cell || cell.f === undefined) return;
    const p = parse(cell.f);
    let v: { v: Scalar; e?: 1 };
    if (!p.ast) v = { v: "#NAME?", e: 1 };
    else {
      active.add(k); depth++;
      try {
        const ctx = cellCtx(sid, r, c, !cell.dyn && !cell.a);
        const raw = ev(p.ast, ctx);
        if (cell.dyn) { // Excel 365's arrays: a block spills from here
          const m = isArr(raw) ? raw : isArea(raw) && (raw.r1 !== raw.r2 || raw.c1 !== raw.c2) ? ctx.arr(raw) : null;
          if (m && (sizeOf(m)[0] > 1 || sizeOf(m)[1] > 1)) { const out = spillOut(sid, r, c, m); v = out === null ? { v: "#SPILL!", e: 1 } : result(out.first, ctx); }
          else { if (cell.a || cell.sp) spillOut(sid, r, c, [[null]]); v = result(raw, ctx); }
        } else if (cell.a) { // a legacy array formula fills its own fixed block (#N/A where the result runs out)
          const q = parseRect(cell.a), m = isArr(raw) || isArea(raw) ? block(raw, ctx) : [[single(raw, ctx)]], [mh, mw] = sizeOf(m);
          if (q) for (let rr = q.r1; rr <= q.r2; rr++) for (let cc = q.c1; cc <= q.c2; cc++) {
            if (rr === r && cc === c) continue;
            const ri = mh === 1 ? 0 : rr - q.r1, ci = mw === 1 ? 0 : cc - q.c1, x = ri >= mh || ci >= mw ? ERR.NA : cellAt(m, ri, ci) ?? null;
            const ed = eds.get(sid)!, old = ed.get(rr, cc), e = isErr(x), val: Scalar = e ? (x as Error).message : x === null ? 0 : (x as Scalar);
            if (old?.g && old.v === val && !!old.e === e) continue;
            ed.set(rr, cc, { v: val, g: 1, ...(e ? { e: 1 as const } : {}), ...(old?.s ? { s: old.s } : {}) });
            ghosts.push(keyOf(sid, rr, cc));
          }
          v = result(cellAt(m, 0, 0) ?? null, ctx);
        } else v = result(raw, ctx);
      } catch (err) { v = { v: err instanceof RangeError ? "#NUM!" : "#VALUE!", e: 1 }; } // (a LAMBDA calling itself past what the stack holds: #NUM!, as at Excel's own limit)
      active.delete(k); depth--;
    }
    put(k, v);
  }
  // a formula on a loop shows #CIRC!; one that spilled takes back what it spilled (worked out from the loop), keeping
  // its block, so the loop through it is still a loop the next time (and in the file, which says the block), but only
  // while the block is still empty: a cell of it holding something of its own (typed, pasted, a table's header) would be
  // written as the array's and lost, so the array lets go of its block instead
  for (const k of loops) {
    pending.delete(k);
    const sid = Math.floor(k / KS), rest = k - sid * KS, r = Math.floor(rest / KC), c = rest % KC, ed = eds.get(sid), cell = ed?.get(r, c);
    const q = cell?.dyn && cell.a ? parseRect(cell.a) : null;
    if (ed && q) for (let rr = q.r1; rr <= q.r2; rr++) for (let cc = q.c1; cc <= q.c2; cc++) { if (rr === r && cc === c) continue; const x = ed.get(rr, cc); if (x?.g) { ed.set(rr, cc, x.s ? { v: null, s: x.s } : undefined); ghosts.push(keyOf(sid, rr, cc)); } }
    if (ed && cell && q && ownIn(ed, q, r, c)) { const { a: _a, e: _e, ...keep } = cell; ed.set(r, c, { ...keep, v: "#CIRC!", e: 1 }); }
    else put(k, { v: "#CIRC!", e: 1 });
  }
  for (const k of order) if (pending.has(k)) work(k);

  let changed = false;
  const next = book.sheets.map((sh) => { const ed = eds.get(sh.id)!; if (ed.touched()) changed = true; return ed.done(); });
  const outBook = changed ? { ...book, sheets: next } : book;
  graphs.set(outBook, g);
  // a spill withdrawn leaves its cells empty: an array that wanted them (#SPILL!) is worked out again on the next pass
  if (ghosts.length) {
    const freed = new Map<number, [number, number][]>();
    for (const k of ghosts) { const sid = Math.floor(k / KS), rest = k - sid * KS, r = Math.floor(rest / KC), c = rest % KC; const list = freed.get(sid); if (list) list.push([r, c]); else freed.set(sid, [[r, c]]); }
    for (const sh of next) {
      const cells = freed.get(sh.id);
      if (!cells) continue;
      for (const an of anchorsOf(sh)) {
        if (!getCell(sh, an.r, an.c)?.sp) continue;
        if (cells.some(([r, c]) => inRect(an.rect, r, c) && !getCell(sh, r, c)?.g && (getCell(sh, r, c)?.v ?? null) === null)) ghosts.push(keyOf(sh.id, an.r, an.c));
      }
    }
  }
  return { book: outBook, ghosts };
}
/** Run, then again for what read values an array spilled (a few passes at most: arrays feeding arrays). */
function settleRuns(book: Book, g: Graph, seeds: Iterable<number> | null): Book {
  return withCalendar(!!book.pkg?.date1904, () => settleOn(book, g, seeds)); // dates on the workbook's own calendar
}
// Worked out to a fixed point: another pass for what read values an array spilled or took back, until nothing changes.
// (The order above has each array before what reads its spill, so a pass is needed only when a spill changed shape.
// The bound is no cap on the work: a pass that changes something works out at least one more formula for good, so
// there can't be more passes than formulas; it only stops a pathological flip-flop between two arrays.)
function settleOn(book: Book, g: Graph, seeds: Iterable<number> | null): Book {
  let r = run(book, g, seeds);
  const most = g.prec.size + 2;
  for (let i = 0; i < most && r.ghosts.length; i++) r = run(r.book, g, r.ghosts, true);
  return r.book;
}
function graphFor(next: Book, prev?: Book | null): { g: Graph; seeds: number[] | null } {
  const mine = graphs.get(next);
  if (mine && (!prev || prev === next)) return { g: mine, seeds: prev ? [] : null };
  const sig = sigOf(next);
  if (prev) {
    const g = graphs.get(prev);
    if (g && g.sig === sig) { graphs.delete(prev); return { g, seeds: carry(g, prev, next) }; }
    // the sheets themselves changed (or the graph went to another version): start over, but only what differs is a seed;
    // when only a table changed shape, the formulas that read tables are seeds too
    const fresh = buildGraph(next), sameSheets = sheetSig(prev) === sheetSig(next);
    const scratch: Graph = { ...fresh, prec: new Map(), cellDeps: new Map(), cols: new Map(), tall: new Map(), wide: new Map(), vol: new Set(), sk: new Set(), clear: [], wake: [] };
    const diff = sameSheets ? carry(scratch, prev, next) : null;
    pushAll(fresh.clear, scratch.clear); pushAll(fresh.wake, scratch.wake);
    return { g: fresh, seeds: diff && (sigOf(prev) === sig ? diff : [...diff, ...fresh.sk]) };
  }
  return { g: buildGraph(next), seeds: null };
}
/** Recalculate after a change. With `prev` (the workbook before it) only what changed and its dependents are worked out; without, everything. */
export function recalc(next: Book, prev?: Book | null): Book {
  const { g, seeds } = graphFor(next, prev);
  return settleRuns(next, g, seeds);
}
/** A workbook fresh from a file: keep the results it came with, work out only formulas that have none and the ones that change by themselves (TODAY, RAND). */
export function settle(book: Book): Book {
  const g = buildGraph(book), seeds: number[] = [];
  // (and the newer errors a file can only say as #VALUE!: #SPILL!, #CALC!… sit behind a rich value, vm, or, written
  // here, on a dynamic formula; working those out again shows the real one)
  for (const sh of book.sheets) eachCell(sh, (r, c, cell) => { if (cell.f !== undefined && (cell.v === null || (cell.e && cell.v === "#VALUE!" && (cell.dyn || cell.m?.includes("vm="))))) seeds.push(keyOf(sh.id, r, c)); });
  return settleRuns(book, g, seeds);
}
/** Function names and defined names the formulas use that this editor can't work out. */
export function unknownNames(book: Book): { functions: string[]; names: string[] } {
  const fns = new Set<string>(), names = new Set<string>(), defined = namesOf(book);
  for (const sh of book.sheets) eachCell(sh, (_r, _c, cell) => {
    if (cell.f === undefined) return;
    const p = parse(cell.f);
    for (const n of p.fns) if (!hasFunction(n) && !defined(n, sh.id)) fns.add(n); // a defined name called like a function is a LAMBDA
    for (const n of p.names) if (!defined(n, sh.id)) names.add(n);
  });
  return { functions: [...fns].sort(), names: [...names].sort() };
}
/** Work one formula out against a workbook without storing it (the status strip, tests). */
function evaluateWith<T>(book: Book, si: number, f: string, r: number, c: number, take: (raw: Val, ctx: Ctx) => T, failed: (text: string) => T): T {
  const p = parse(f), ids = new Map(book.sheets.map((s) => [s.name.toLowerCase(), s.id])), byId = new Map(book.sheets.map((s) => [s.id, s]));
  if (!p.ast) return failed("#NAME?");
  const at = (sid: number, rr: number, cc: number): Item => { const cell = byId.get(sid)?.chunks.get(rr >> 6)?.get(((rr & 63) << 14) | cc); return !cell ? null : cell.e ? errOf(cell.v as string) : cell.v; };
  const ctx: Ctx = {
    sid: book.sheets[si].id, r, c, at,
    arr: (a) => { const big = (a.r2 - a.r1 + 1) * (a.c2 - a.c1 + 1) > engineKnobs.clipOver, b = bounds(byId.get(a.sid)!), r2 = big ? Math.min(a.r2, Math.max(b.rows - 1, a.r1)) : a.r2, c2 = big ? Math.min(a.c2, Math.max(b.cols - 1, a.c1)) : a.c2, m: Arr = []; for (let rr = a.r1; rr <= r2; rr++) { const row: Item[] = []; for (let cc = a.c1; cc <= c2; cc++) row.push(at(a.sid, rr, cc)); m.push(row); } return sizedArr(m, a.r2 - a.r1 + 1, a.c2 - a.c1 + 1); },
    sheetId: (name) => ids.get(name.toLowerCase()),
    formulaAt: (sid, rr, cc) => byId.get(sid)?.chunks.get(rr >> 6)?.get(((rr & 63) << 14) | cc)?.f,
    name: (nm) => { const f = namesOf(book)(nm, book.sheets[si].id); return f === null ? null : parse(f).ast; },
    nameRef: (nm) => refOfName(ctx, nm),
    sref: (s) => srefArea(book, s, book.sheets[si].id, r, c),
    hidden: (sid, rr) => { const sh = byId.get(sid); return !sh ? 0 : rowHidden(sh, rr); },
    evalAt: (f2, s2, r2, c2) => { const q = parse(f2); return q.ast ? ev(q.ast, { ...ctx, sid: s2, r: r2, c: c2, legacy: true }) : ERR.NAME; },
  };
  try { return withCalendar(!!book.pkg?.date1904, () => take(ev(p.ast!, ctx), ctx)); } catch (err) { return failed(err instanceof RangeError ? "#NUM!" : "#VALUE!"); }
}
/** Work one formula out against a workbook without storing it (the status strip, tests). */
export function evaluate(book: Book, si: number, f: string, r = 0, c = 0): Scalar {
  return evaluateWith(book, si, f, r, c, (raw, ctx) => result(raw, ctx).v, (t) => t);
}
/** Test only: one formula worked out, a block laid out in full (each error as its text), else its one value. */
export function evaluateWhole(book: Book, si: number, f: string, r = 0, c = 0): Scalar | Scalar[][] {
  return evaluateWith<Scalar | Scalar[][]>(book, si, f, r, c, (raw, ctx) => {
    // (a single value, or a block of one place, is what the cell shows, read as the engine reads it: result)
    if (!isArr(raw) && !(isArea(raw) && (raw.r1 !== raw.r2 || raw.c1 !== raw.c2))) return result(raw, ctx).v;
    if (isArr(raw) && sizeOf(raw)[0] === 1 && sizeOf(raw)[1] === 1) return result(raw, ctx).v;
    const m = full(isArr(raw) ? raw : ctx.arr(raw));
    return isErr(m) ? m.message : m.map((row) => row.map((v) => (isErr(v) ? v.message : v)));
  }, (t) => t);
}
