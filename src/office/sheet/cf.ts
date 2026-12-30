// Conditional formatting: rules that colour cells by their values, read from a worksheet, worked out live as values
// change, and written back the way Excel writes them. No DOM. Built from ECMA-376 Part 1, 18.3.1.10 (cfRule), 18.3.1.11
// (cfvo), 18.3.1.16 / .28 / .49 (colorScale, dataBar, iconSet), 18.18.12 / .42 / .82 (operator, icon set, time period
// types), [MS-XLSX] 2.6 (the x14 extension: newer data bars, icon sets and rules) and [MS-OI29500] (dxf fills), with the
// formula Excel itself writes for each text, date, blank and error rule (seen in files Excel for Mac made).
import { eachIn, getCell, rectA1, type Book, type Cf, type CfRule, type Cfvo, type Rect, type Sheet, type Style } from "./model.ts";
import { fromExcel, shiftFormula, toExcel } from "./formula.ts";
import { evaluate } from "./engine.ts";
import { compare, type Item } from "./functions.ts";
import { colorOf, dxfLook, dxfStyle, type StyleWriter, type StylesDoc } from "./styles.ts";
import { XML_WS, esc, fitTo, kid, kids, local, parse, patchEl, raw, scopeOfMap, standalone, tag, xbool, type El, type Scope } from "./xml.ts";
import { shrinkRanged } from "./ranged.ts";

export const CF_EXT = "{78C0D931-6437-407d-A8EE-F0AAD7539E65}", BAR_EXT = "{B025F937-C7B1-47D3-B67F-A62EFF666E3E}";
const NS_X14 = "http://schemas.microsoft.com/office/spreadsheetml/2009/9/main", NS_XM = "http://schemas.microsoft.com/office/excel/2006/main";
/** Where a kept x14 rule is written again: inside the extension this file writes (x14 and xm bound there, the sheet's
 *  own namespace the default). */
const X14_OUT = scopeOfMap({ "": "http://schemas.openxmlformats.org/spreadsheetml/2006/main", x14: NS_X14, xm: NS_XM });
/** A sheet this writes from nothing: SpreadsheetML its default namespace, r: the relationships'. */
const SHEET_OUT = scopeOfMap({ "": "http://schemas.openxmlformats.org/spreadsheetml/2006/main", r: "http://schemas.openxmlformats.org/officeDocument/2006/relationships" });
const rgb = (hex: string) => `FF${hex.replace("#", "").toUpperCase()}`;
export const parseSqref = (s: string): Rect[] => s.split(XML_WS).filter(Boolean).map((p) => {
  const m = /^\$?([A-Z]{1,3})\$?(\d+)(?::\$?([A-Z]{1,3})\$?(\d+))?$/i.exec(p);
  if (!m) return null;
  const c1 = colOf(m[1]), r1 = Number(m[2]) - 1, c2 = m[3] ? colOf(m[3]) : c1, r2 = m[4] ? Number(m[4]) - 1 : r1;
  return { r1: Math.min(r1, r2), c1: Math.min(c1, c2), r2: Math.max(r1, r2), c2: Math.max(c1, c2) };
}).filter((q): q is Rect => !!q);
const colOf = (s: string) => { let n = 0; for (const ch of s.toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
export const sqrefOf = (ranges: readonly Rect[]) => ranges.map(rectA1).join(" ");

// ── Reading ──────────────────────────────────────────────
type Ctx = { src: string; theme: string[]; styles: StylesDoc | null; base: Scope };
function cfvoOf(el: El): Cfvo {
  const v = el.a.val ?? kid(el, "xm:f")?.t;
  return { t: (el.a.type ?? "num") as Cfvo["t"], ...(v !== undefined ? { v: fromExcel(v) } : {}), ...(!xbool(el.a.gte, true) ? { gt: 1 as const } : {}) };
}
/** The id a 2007 rule's extLst gives its newer-Excel part: every extension looked at, not only the first (review round 9:
 *  another one before the data bar's left the bar's x14 rule unlinked, and one bar became two). */
const linkId = (el: El) => kids(kid(el, "extLst"), "ext").map((e) => (e.a.uri === BAR_EXT ? kid(e, "x14:id")?.t : undefined)).find((t) => !!t)
  ?? kids(kid(el, "extLst"), "ext").map((e) => kid(e, "x14:id")?.t).find((t) => !!t);
function ruleOf(el: El, x: Ctx, linked: Map<string, El>): CfRule {
  // the rule as written goes along: it's written again from itself, what the editor holds patched in (patchEl)
  const a = el.a, r: CfRule = { type: a.type ?? "expression", pri: Number(a.priority) || 0, xml: standalone(x.src, el) };
  if (xbool(a.stopIfTrue)) r.stop = 1;
  if (a.operator) r.op = a.operator;
  const fs = kids(el, "formula").map((f) => fromExcel(f.t));
  if (fs.length) r.f = fs;
  if (a.text !== undefined) r.text = a.text;
  if (a.timePeriod) r.period = a.timePeriod;
  if (a.rank !== undefined) r.rank = Number(a.rank);
  if (xbool(a.percent)) r.pct = 1;
  if (xbool(a.bottom)) r.bottom = 1;
  if (!xbool(a.aboveAverage, true)) r.below = 1;
  if (xbool(a.equalAverage)) r.eq = 1;
  if (a.stdDev !== undefined) r.std = Number(a.stdDev);
  if (a.dxfId !== undefined) { r.dxf = Number(a.dxfId); r.look = dxfStyle(x.styles, r.dxf, x.theme); }
  const cs = kid(el, "colorScale");
  if (cs) r.scale = { v: kids(cs, "cfvo").map(cfvoOf), c: kids(cs, "color").map((c) => colorOf(c.a, x.theme, x.styles?.indexed) ?? "#000000") };
  const db = kid(el, "dataBar");
  if (db) {
    const bar: NonNullable<CfRule["bar"]> = { v: kids(db, "cfvo").map(cfvoOf), c: colorOf(kid(db, "color")?.a, x.theme, x.styles?.indexed) ?? "#638EC6" };
    if (db.a.minLength !== undefined) bar.minL = Number(db.a.minLength);
    if (db.a.maxLength !== undefined) bar.maxL = Number(db.a.maxLength);
    if (!xbool(db.a.showValue, true)) bar.hide = 1;
    const id = linkId(el), ext = id ? linked.get(id) : undefined, xb = kid(ext, "dataBar");
    if (ext && xb) {
      bar.ext = standalone(x.src, ext, X14_OUT); // written into a new extension: its namespaces on itself
      bar.minL = Number(xb.a.minLength ?? 10); bar.maxL = Number(xb.a.maxLength ?? 90);
      if (!xbool(xb.a.gradient, true)) bar.solid = 1;
      const xv = kids(xb, "cfvo");
      if (xv.length === 2) bar.v = xv.map(cfvoOf);
      bar.neg = colorOf(kid(xb, "negativeFillColor")?.a, x.theme) ?? "#FF0000";
      if (xb.a.axisPosition !== "none") bar.axis = colorOf(kid(xb, "axisColor")?.a, x.theme) ?? "#000000";
    }
    r.bar = bar;
  }
  const is = kid(el, "iconSet");
  if (is) r.icons = { set: is.a.iconSet ?? "3TrafficLights1", v: kids(is, "cfvo").map(cfvoOf), ...(xbool(is.a.reverse) ? { rev: 1 as const } : {}), ...(!xbool(is.a.showValue, true) ? { hide: 1 as const } : {}) };
  return r;
}
/** The rules a worksheet part holds: its <conditionalFormatting> blocks and the ones only in its x14 extension. */
export function readCf(src: string, root: El, theme: string[], styles: StylesDoc | null): Cf[] {
  const x: Ctx = { src, theme, styles, base: root.m }, out: Cf[] = [];
  const ext = kids(kid(root, "extLst"), "ext").find((e) => e.a.uri === CF_EXT);
  const linked = new Map<string, El>(), home = new Map<string, El>(), only: { ranges: Rect[]; rules: El[]; el: El }[] = [];
  const baseIds = new Set<string>();
  for (const b of kids(root, "conditionalFormatting")) for (const r of kids(b, "cfRule")) { const id = linkId(r); if (id) baseIds.add(id); }
  for (const b of kids(kid(ext, "x14:conditionalFormattings"), "conditionalFormatting")) {
    const mine: El[] = [];
    for (const r of kids(b, "cfRule")) { if (r.a.id && baseIds.has(r.a.id)) { linked.set(r.a.id, r); home.set(r.a.id, b); } else mine.push(r); }
    if (mine.length) only.push({ ranges: parseSqref(kid(b, "xm:sqref")?.t ?? ""), rules: mine, el: b });
  }
  for (const b of kids(root, "conditionalFormatting")) {
    const ranges = parseSqref(b.a.sqref ?? "");
    // the x14 block its newer rules sat in (pivot, an x14:extLst: review round 9), kept to write them in again
    const x14 = kids(b, "cfRule").map((r) => { const id = linkId(r); return id ? home.get(id) : undefined; }).find((e) => !!e);
    // (each kept standing on its own, every namespace it uses declared on it, and fitted to where it's written: fitTo)
    if (ranges.length) out.push({ ranges, rules: kids(b, "cfRule").map((r) => ruleOf(r, x, linked)), ...(xbool(b.a.pivot) ? { pivot: 1 as const } : {}), xml: standalone(src, b), ...(x14 ? { x14xml: standalone(src, x14) } : {}) });
  }
  for (const b of only) {
    if (!b.ranges.length) continue;
    out.push({
      x14xml: standalone(src, b.el),
      ranges: b.ranges, rules: b.rules.map((el) => {
        const r: CfRule = { type: el.a.type ?? "expression", pri: Number(el.a.priority) || 0, x14: standalone(src, el, X14_OUT) };
        const fs = kids(el, "xm:f").map((f) => fromExcel(f.t));
        if (fs.length) r.f = fs;
        if (el.a.operator) r.op = el.a.operator;
        if (xbool(el.a.stopIfTrue)) r.stop = 1;
        const d = kid(el, "dxf");
        if (d) r.look = dxfLook(d, theme, styles?.indexed);
        const is = kid(el, "iconSet");
        if (is) r.icons = { set: is.a.iconSet ?? "3TrafficLights1", v: kids(is, "cfvo").map(cfvoOf), ...(xbool(is.a.reverse) ? { rev: 1 as const } : {}), ...(!xbool(is.a.showValue, true) ? { hide: 1 as const } : {}) };
        return r;
      }),
    });
  }
  return out;
}

// ── Writing ──────────────────────────────────────────────
const guid = () => `{${[8, 4, 4, 4, 12].map((n) => Array.from({ length: n }, () => "0123456789ABCDEF"[Math.floor(Math.random() * 16)]).join("")).join("-")}}`;
const cfvoXml = (v: Cfvo, x14 = false) => x14
  ? tag("x14:cfvo", { type: v.t, gte: v.gt ? 0 : undefined }, v.v !== undefined && v.t !== "min" && v.t !== "max" && v.t !== "autoMin" && v.t !== "autoMax" ? `<xm:f>${esc(toExcel(v.v))}</xm:f>` : "")
  : tag("cfvo", { type: v.t === "autoMin" ? "min" : v.t === "autoMax" ? "max" : v.t, val: v.v !== undefined ? toExcel(v.v) : undefined, gte: v.gt ? 0 : undefined });
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});
const NUMBER = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;
/** A kept x14 rule (an x14:cfRule as the file wrote it) with what the editor holds put back in its places, read as XML:
 *  the rule's own formulas (its xm:f children, in order) from `fs`, each threshold's formula (an x14:cfvo's xm:f, in
 *  order) from `cfvos`, and its id and priority. Everything else stays exactly as it was. */
function patchX14(xml: string, fs: readonly string[] | undefined, cfvos: readonly Cfvo[] | undefined, set: { id?: string; priority?: number }): string {
  const root = parse(xml), edits: [number, number, string][] = [];
  if (set.id !== undefined || set.priority !== undefined) {
    const a = { ...root.a, ...(set.id !== undefined ? { id: set.id } : {}), ...(set.priority !== undefined ? { priority: String(set.priority) } : {}) };
    edits.push([root.s, root.i === root.e ? root.e : root.i, root.i === root.e ? tag(root.n, a) : tag(root.n, a).slice(0, -2) + ">"]);
  }
  let fi = 0, vi = 0;
  const walk = (el: El, inCfvo: boolean) => {
    for (const k of el.k) {
      const ln = local(k.n);
      if (ln === "f" && k.i !== k.e) {
        const want = inCfvo ? cfvos?.[vi - 1]?.v : fs?.[fi++];
        if (want !== undefined) edits.push([k.i, k.j, esc(toExcel(want))]);
        continue;
      }
      if (ln === "cfvo") { vi++; walk(k, true); continue; }
      walk(k, inCfvo);
    }
  };
  walk(root, false);
  let out = xml;
  for (const [s, e, t] of edits.sort((x, y) => y[0] - x[0])) out = out.slice(0, s) + t + out.slice(e);
  return out;
}
/** The x14 newer-Excel rules use their own formula elements: the kept XML with its formulas brought up to date. A rule
 *  split in two (cells cut and pasted away from the rest of its range) is written twice: the second copy gets an id of
 *  its own, as ids are one per rule. */
function x14Rule(r: CfRule, pri: number, ids: Set<string>): string {
  const id = parse(r.x14!).a.id, fresh = id !== undefined && ids.has(id.toUpperCase()) ? guid() : undefined;
  if (id !== undefined) ids.add((fresh ?? id).toUpperCase());
  return patchX14(r.x14!, r.f, r.icons?.v ?? r.bar?.v ?? r.scale?.v, { priority: pri, ...(fresh ? { id: fresh } : {}) });
}
/** A sheet's rules as XML: the <conditionalFormatting> blocks, and the x14 extension (or null) for newer data bars and rules. */
export function cfXml(cfs: readonly Cf[], sw: StyleWriter, styles: StylesDoc | null, theme: string[], dest: Scope = SHEET_OUT): { base: string; ext: string | null } {
  // where they're written: the sheet's own root (`dest`), and inside the extension this writes (x14 bound there)
  const dest14 = new Map([...dest, ["x14", NS_X14]]);
  // Every element the file had is written again from itself (patchEl, review round 9): what the editor models patched
  // in, every other attribute and child kept as written and where it was. A rule made here is written new.
  const isA = (...names: string[]) => (k: El) => names.includes(local(k.n));
  // a colour as the file wrote it (a theme colour with its tint, a palette index) while it's still the colour it says
  const colorXml = (src: string, el: El | undefined, hex: string) => (!el ? tag("color", { rgb: rgb(hex) }) : colorOf(el.a, theme, styles?.indexed) === hex ? raw(src, el)
    : patchEl(src, el, { rgb: rgb(hex), theme: undefined, tint: undefined, indexed: undefined, auto: undefined }));
  const cfvoOut = (src: string, el: El | undefined, v: Cfvo) => {
    const set = { type: v.t === "autoMin" ? "min" : v.t === "autoMax" ? "max" : v.t, val: v.v !== undefined ? toExcel(v.v) : undefined, gte: v.gt ? 0 : undefined };
    return el ? patchEl(src, el, set) : tag("cfvo", set);
  };
  /** The rule's colorScale, dataBar or iconSet: the file's own patched, its thresholds and colours each the file's own too. */
  const part = (src: string, el: El | undefined, name: string, set: Record<string, string | number | undefined>, vs: readonly Cfvo[], colors: readonly string[]) => {
    const ov = el ? kids(el, "cfvo") : [], oc = el ? kids(el, "color") : [];
    const body = vs.map((v, i) => cfvoOut(src, ov[i], v)).join("") + colors.map((c, i) => colorXml(src, oc[i], c)).join("");
    return el ? patchEl(src, el, set, { mine: isA("cfvo", "color"), body }) : tag(name, set, body);
  };
  const order = cfs.flatMap((b, bi) => b.rules.map((r, ri) => ({ bi, ri, pri: r.pri }))).sort((a, b) => a.pri - b.pri || a.bi - b.bi || a.ri - b.ri);
  // the file's own priorities while they still say the order (each a different whole number from 1); else 1, 2, 3…
  const own = order.every((o, i) => Number.isInteger(o.pri) && o.pri >= 1 && (i === 0 || o.pri > order[i - 1].pri));
  const pri = new Map(order.map((o, i) => [`${o.bi}:${o.ri}`, own ? o.pri : i + 1]));
  let base = "", ext = "";
  const ids = new Set<string>();
  cfs.forEach((b, bi) => {
    if (!b.ranges.length || !b.rules.length) return;
    const sq = sqrefOf(b.ranges);
    let rules = "", newer = "";
    b.rules.forEach((r, ri) => {
      const p = pri.get(`${bi}:${ri}`)!;
      if (r.x14) { newer += x14Rule(r, p, ids); return; }
      // the file's own dxf stays whenever the rule's look is what it read (one that un-bolds, <b val="0"/>, reads as no
      // look at all, and still keeps its dxfId); only a look changed here gets a new one
      const look = r.look && Object.keys(r.look).length ? r.look : null;
      const dxf = r.dxf !== undefined && same(dxfStyle(styles, r.dxf, theme), r.look ?? {}) ? r.dxf : look ? sw.dxf(look) : undefined;
      const fit = r.xml ? fitTo(r.xml, dest) : undefined, src = fit?.xml ?? "", o = fit?.el, sub = (name: string) => (o ? kid(o, name) : undefined);
      let body = (r.f ?? []).map((f) => `<formula>${esc(toExcel(f))}</formula>`).join(""), barExt = "";
      if (r.scale) body += part(src, sub("colorScale"), "colorScale", {}, r.scale.v, r.scale.c);
      if (r.bar) {
        // (its link to its newer part keeps the file's own id, once: a rule split in two gets a new one for the second)
        const bar = r.bar, was = bar.ext ? parse(bar.ext).a.id : undefined, id = was && !ids.has(was.toUpperCase()) ? was : guid();
        ids.add(id.toUpperCase());
        // the base bar is the 2007 one (lengths 10–90 unless the file said otherwise); its newer settings go in the x14 part
        const basic = !bar.ext && bar.minL === 0 && bar.maxL === 100;
        body += part(src, sub("dataBar"), "dataBar", { minLength: bar.ext || basic ? undefined : bar.minL, maxLength: bar.ext || basic ? undefined : bar.maxL, showValue: bar.hide ? 0 : undefined }, bar.v, [bar.c]);
        barExt = `<ext uri="${BAR_EXT}" xmlns:x14="${NS_X14}"><x14:id>${id}</x14:id></ext>`;
        newer += bar.ext ? patchX14(bar.ext, undefined, bar.v, { id })
          : `<x14:cfRule type="dataBar" id="${id}">${tag("x14:dataBar", { minLength: bar.minL ?? 0, maxLength: bar.maxL ?? 100, gradient: bar.solid ? 0 : undefined, axisPosition: bar.axis ? undefined : "none" }, `${bar.v.map((v) => cfvoXml(v.t === "min" ? { t: "autoMin" } : v.t === "max" ? { t: "autoMax" } : v, true)).join("")}${tag("x14:negativeFillColor", { rgb: rgb(bar.neg ?? "#FF0000") })}${bar.axis ? tag("x14:axisColor", { rgb: rgb(bar.axis) }) : ""}`)}</x14:cfRule>`;
      }
      if (r.icons) body += part(src, sub("iconSet"), "iconSet", { iconSet: r.icons.set === "3TrafficLights1" ? undefined : r.icons.set, showValue: r.icons.hide ? 0 : undefined, reverse: r.icons.rev ? 1 : undefined }, r.icons.v, []);
      // its extLst: the file's own other extensions where they were, the bar's link to its newer part first
      const ol = sub("extLst"), isBar = (k: El) => local(k.n) === "ext" && k.a.uri === BAR_EXT;
      body += ol ? (barExt || ol.k.some((k) => !isBar(k)) ? patchEl(src, ol, {}, { mine: isBar, body: barExt, before: () => true }) : "") : barExt ? `<extLst>${barExt}</extLst>` : "";
      const set = {
        type: r.type, dxfId: dxf, priority: p, stopIfTrue: r.stop ? 1 : undefined, aboveAverage: r.below ? 0 : undefined, percent: r.pct ? 1 : undefined, bottom: r.bottom ? 1 : undefined,
        operator: r.op, text: r.text, timePeriod: r.period, rank: r.rank, stdDev: r.std, equalAverage: r.eq ? 1 : undefined,
      };
      rules += o ? patchEl(src, o, set, { mine: isA("formula", "colorScale", "dataBar", "iconSet", "extLst"), body }) : tag("cfRule", set, body);
    });
    const set = { sqref: sq, pivot: b.pivot ? 1 : undefined };
    if (rules) base += b.xml ? ((f) => patchEl(f.xml, f.el, set, { mine: isA("cfRule"), body: rules }))(fitTo(b.xml, dest)) : tag("conditionalFormatting", set, rules);
    // the x14 block as the file had it (its pivot, its x14:extLst), its rules and range what the editor holds
    if (newer) ext += b.x14xml ? ((f) => patchEl(f.xml, f.el, { "xmlns:xm": NS_XM }, { mine: isA("cfRule", "sqref"), body: `${newer}<xm:sqref>${sq}</xm:sqref>` }))(fitTo(b.x14xml, dest14))
      : `<x14:conditionalFormatting xmlns:xm="${NS_XM}">${newer}<xm:sqref>${sq}</xm:sqref></x14:conditionalFormatting>`;
  });
  return { base, ext: ext ? `<ext uri="${CF_EXT}" xmlns:x14="${NS_X14}"><x14:conditionalFormattings>${ext}</x14:conditionalFormattings></ext>` : null };
}

// ── What each kind of rule means ─────────────────────────
/** The formula Excel writes for a text, date, blank or error rule on a range whose first cell is `at` ("A2"). */
export function ruleFormula(r: Pick<CfRule, "type" | "text" | "period" | "op">, at: string): string | undefined {
  const t = `"${(r.text ?? "").replace(/"/g, '""')}"`, d = `ROUNDDOWN(${at},0)`;
  switch (r.type) {
    case "containsText": return `NOT(ISERROR(SEARCH(${t},${at})))`;
    case "notContainsText": return `ISERROR(SEARCH(${t},${at}))`;
    case "beginsWith": return `LEFT(${at},LEN(${t}))=${t}`;
    case "endsWith": return `RIGHT(${at},LEN(${t}))=${t}`;
    case "containsBlanks": return `LEN(TRIM(${at}))=0`;
    case "notContainsBlanks": return `LEN(TRIM(${at}))>0`;
    case "containsErrors": return `ISERROR(${at})`;
    case "notContainsErrors": return `NOT(ISERROR(${at}))`;
    case "timePeriod": return ({
      today: `FLOOR(${at},1)=TODAY()`, yesterday: `FLOOR(${at},1)=TODAY()-1`, tomorrow: `FLOOR(${at},1)=TODAY()+1`,
      last7Days: `AND(TODAY()-FLOOR(${at},1)<=6,FLOOR(${at},1)<=TODAY())`,
      thisWeek: `AND(TODAY()-${d}<=WEEKDAY(TODAY())-1,${d}-TODAY()<=7-WEEKDAY(TODAY()))`,
      lastWeek: `AND(TODAY()-${d}>=(WEEKDAY(TODAY())),TODAY()-${d}<(WEEKDAY(TODAY())+7))`,
      nextWeek: `AND(${d}-TODAY()>(7-WEEKDAY(TODAY())),${d}-TODAY()<(15-WEEKDAY(TODAY())))`,
      thisMonth: `AND(MONTH(${at})=MONTH(TODAY()),YEAR(${at})=YEAR(TODAY()))`,
      lastMonth: `AND(MONTH(${at})=MONTH(EDATE(TODAY(),0-1)),YEAR(${at})=YEAR(EDATE(TODAY(),0-1)))`,
      nextMonth: `AND(MONTH(${at})=MONTH(EDATE(TODAY(),0+1)),YEAR(${at})=YEAR(EDATE(TODAY(),0+1)))`,
    } as Record<string, string>)[r.period ?? ""];
  }
  return undefined;
}
const OPS: Record<string, string> = { lessThan: "<", lessThanOrEqual: "≤", equal: "=", notEqual: "≠", greaterThanOrEqual: "≥", greaterThan: ">", between: "between", notBetween: "not between" };
const PERIODS: Record<string, string> = { today: "today", yesterday: "yesterday", tomorrow: "tomorrow", last7Days: "in the last 7 days", thisWeek: "this week", lastWeek: "last week", nextWeek: "next week", thisMonth: "this month", lastMonth: "last month", nextMonth: "next month" };
export const ICON_SETS: Record<string, string> = {
  "3Arrows": "3 arrows", "3ArrowsGray": "3 grey arrows", "3Flags": "3 flags", "3TrafficLights1": "3 traffic lights", "3TrafficLights2": "3 traffic lights, rimmed", "3Signs": "3 signs", "3Symbols": "3 symbols, circled", "3Symbols2": "3 symbols", "3Stars": "3 stars", "3Triangles": "3 triangles",
  "4Arrows": "4 arrows", "4ArrowsGray": "4 grey arrows", "4RedToBlack": "red to black", "4Rating": "4 ratings", "4TrafficLights": "4 traffic lights", "5Arrows": "5 arrows", "5ArrowsGray": "5 grey arrows", "5Rating": "5 ratings", "5Quarters": "5 quarters", "5Boxes": "5 boxes",
};
/** A rule in a few words, for the rules list. */
export function describe(r: CfRule): string {
  const f = (i: number) => (r.f?.[i] ?? "").replace(/^"(.*)"$/, "$1");
  switch (r.type) {
    case "cellIs": return r.op === "between" || r.op === "notBetween" ? `Value ${OPS[r.op]} ${f(0)} and ${f(1)}` : `Value ${OPS[r.op ?? "equal"] ?? r.op} ${f(0)}`;
    case "expression": return `Formula: =${r.f?.[0] ?? ""}`;
    case "containsText": return `Text contains “${r.text ?? ""}”`;
    case "notContainsText": return `Text doesn't contain “${r.text ?? ""}”`;
    case "beginsWith": return `Text begins with “${r.text ?? ""}”`;
    case "endsWith": return `Text ends with “${r.text ?? ""}”`;
    case "timePeriod": return `Date is ${PERIODS[r.period ?? ""] ?? r.period}`;
    case "top10": return `${r.bottom ? "Bottom" : "Top"} ${r.rank ?? 10}${r.pct ? "%" : ""}`;
    case "aboveAverage": return `${r.below ? "Below" : "Above"} average${r.eq ? " or equal" : ""}${r.std ? ` (${r.std} std dev)` : ""}`;
    case "duplicateValues": return "Duplicate values";
    case "uniqueValues": return "Unique values";
    case "containsBlanks": return "Blank cells";
    case "notContainsBlanks": return "Cells that aren't blank";
    case "containsErrors": return "Cells with errors";
    case "notContainsErrors": return "Cells without errors";
    case "colorScale": return `Colour scale (${r.scale?.c.length ?? 2} colours)`;
    case "dataBar": return "Data bar";
    case "iconSet": return `Icons: ${ICON_SETS[r.icons?.set ?? ""] ?? r.icons?.set}`;
  }
  return r.type;
}

// ── Working it out ───────────────────────────────────────
export type Paint = { fill?: string; color?: string; b?: 1; i?: 1; u?: 1; x?: 1; bar?: { from: number; to: number; color: string; solid?: 1; axis?: number; axisColor?: string }; icon?: { set: string; i: number; n: number }; hide?: 1 };
type Stats = { nums: number[]; min: number; max: number; mean: number; sd: number; counts: Map<string, number>; cut?: number };
const keyOf = (v: unknown) => (typeof v === "string" ? `s${v.toLowerCase()}` : `${typeof v}${v}`);
function lerp(a: string, b: string, t: number) {
  const x = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16)), y = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, "0")).join("")}`;
}
function percentile(sorted: number[], p: number) {
  if (!sorted.length) return 0;
  const k = (sorted.length - 1) * p, lo = Math.floor(k), hi = Math.ceil(k);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (k - lo);
}
const truthy = (v: unknown) => v === true || (typeof v === "number" && v !== 0);
const painters = new WeakMap<Book, Map<number, (r: number, c: number) => Paint | null>>();
/** What the rules on sheet `si` paint on a cell (null: nothing), worked out from the book as it is now. */
export function painter(book: Book, si: number): ((r: number, c: number) => Paint | null) | null {
  const sh = book.sheets[si];
  if (!sh?.cf?.length) return null;
  let byBook = painters.get(book);
  if (!byBook) painters.set(book, (byBook = new Map()));
  let fn = byBook.get(si);
  if (fn) return fn;
  const live = sh.cf.flatMap((b) => b.rules.map((rule) => ({ b, rule }))).sort((a, b) => a.rule.pri - b.rule.pri);
  const stats = new Map<CfRule, Stats>(), memo = new Map<number, Paint | null>();
  const statsOf = (b: Cf, rule: CfRule): Stats => {
    let s = stats.get(rule);
    if (s) return s;
    const nums: number[] = [], counts = new Map<string, number>();
    for (const q of b.ranges) eachIn(sh, q, (_r, _c, cell) => { if (cell.e || cell.v === null || cell.v === "") return; if (typeof cell.v === "number") nums.push(cell.v); const k = keyOf(cell.v); counts.set(k, (counts.get(k) ?? 0) + 1); });
    nums.sort((a, b) => a - b);
    const mean = nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : 0;
    const sd = nums.length > 1 ? Math.sqrt(nums.reduce((a, b) => a + (b - mean) ** 2, 0) / (nums.length - 1)) : 0;
    s = { nums, min: nums[0] ?? 0, max: nums[nums.length - 1] ?? 0, mean, sd, counts };
    if (rule.type === "top10" && nums.length) {
      const n = Math.max(1, Math.min(nums.length, rule.pct ? Math.floor((nums.length * (rule.rank ?? 10)) / 100) || 1 : rule.rank ?? 10));
      s.cut = rule.bottom ? nums[n - 1] : nums[nums.length - n];
    }
    stats.set(rule, s);
    return s;
  };
  const at = (b: Cf, r: number, c: number) => b.ranges.some((q) => r >= q.r1 && r <= q.r2 && c >= q.c1 && c <= q.c2);
  const rel = (b: Cf, f: string, r: number, c: number) => evaluate(book, si, shiftFormula(f, r - b.ranges[0].r1, c - b.ranges[0].c1), r, c);
  const level = (b: Cf, v: Cfvo, s: Stats, r: number, c: number): number => {
    if (v.t === "min" || v.t === "autoMin") return v.t === "autoMin" ? Math.min(0, s.min) : s.min;
    if (v.t === "max" || v.t === "autoMax") return v.t === "autoMax" ? Math.max(0, s.max) : s.max;
    const n = v.v === undefined ? 0 : Number(v.v);
    const x = Number.isFinite(n) ? n : Number(rel(b, v.v!, b.ranges[0].r1, b.ranges[0].c1));
    if (v.t === "percent") return s.min + ((s.max - s.min) * x) / 100;
    if (v.t === "percentile") return percentile(s.nums, x / 100);
    return Number.isFinite(x) ? x : 0;
  };
  const matches = (b: Cf, rule: CfRule, r: number, c: number, v: unknown, err: boolean): boolean => {
    const t = rule.type;
    if (t === "cellIs") {
      if (err) return false;
      const x = (v ?? 0) as Item, a = rel(b, rule.f?.[0] ?? "0", r, c) as Item, d = compare(x, a);
      if (rule.op === "between" || rule.op === "notBetween") {
        const z = rel(b, rule.f?.[1] ?? "0", r, c) as Item, inside = (d >= 0 && compare(x, z) <= 0) || (compare(x, z) >= 0 && d <= 0);
        return rule.op === "between" ? inside : !inside;
      }
      return ({ lessThan: d < 0, lessThanOrEqual: d <= 0, equal: d === 0, notEqual: d !== 0, greaterThanOrEqual: d >= 0, greaterThan: d > 0 } as Record<string, boolean>)[rule.op ?? "equal"] ?? false;
    }
    if (t === "top10") { if (typeof v !== "number" || err) return false; const s = statsOf(b, rule); return s.cut !== undefined && (rule.bottom ? v <= s.cut : v >= s.cut); }
    if (t === "aboveAverage") {
      if (typeof v !== "number" || err) return false;
      const s = statsOf(b, rule), line = s.mean + (rule.below ? -1 : 1) * (rule.std ?? 0) * s.sd;
      return rule.below ? (rule.eq ? v <= line : v < line) : rule.eq ? v >= line : v > line;
    }
    if (t === "duplicateValues" || t === "uniqueValues") { if (v === null || v === "" || err) return false; const n = statsOf(b, rule).counts.get(keyOf(v)) ?? 0; return t === "duplicateValues" ? n > 1 : n === 1; }
    const f = rule.f?.[0] ?? ruleFormula(rule, rectA1({ r1: b.ranges[0].r1, c1: b.ranges[0].c1, r2: b.ranges[0].r1, c2: b.ranges[0].c1 }));
    return f ? truthy(rel(b, f, r, c)) : false;
  };
  fn = (r: number, c: number) => {
    const key = r * 16384 + c;
    if (memo.has(key)) return memo.get(key)!;
    let out: Paint | null = null;
    const cell = getCell(sh, r, c), v = cell?.v ?? null, err = !!cell?.e;
    for (const { b, rule } of live) {
      if (!at(b, r, c)) continue;
      const p: Paint = (out ??= {});
      if (rule.scale) {
        if (p.fill || typeof v !== "number" || err) continue;
        const s = statsOf(b, rule), lv = rule.scale.v.map((x) => level(b, x, s, r, c)), cs = rule.scale.c;
        if (v <= lv[0]) p.fill = cs[0]; else if (v >= lv[lv.length - 1]) p.fill = cs[cs.length - 1];
        else for (let k = 1; k < lv.length; k++) if (v <= lv[k]) { p.fill = lerp(cs[k - 1], cs[k], lv[k] === lv[k - 1] ? 1 : (v - lv[k - 1]) / (lv[k] - lv[k - 1])); break; }
        continue;
      }
      if (rule.bar) {
        if (p.bar || typeof v !== "number" || err) continue;
        const s = statsOf(b, rule), lo = level(b, rule.bar.v[0] ?? { t: "min" }, s, r, c), hi = level(b, rule.bar.v[1] ?? { t: "max" }, s, r, c);
        const minL = (rule.bar.minL ?? 10) / 100, maxL = (rule.bar.maxL ?? 90) / 100, span = hi - lo || 1;
        if ((rule.bar.ext || rule.bar.minL === 0) && lo < 0 && hi > 0) { // newer bars: negatives grow left of an axis at zero
          const axis = -lo / span, to = Math.max(0, Math.min(1, (v - lo) / span));
          p.bar = { from: Math.min(axis, to), to: Math.max(axis, to), color: v < 0 ? rule.bar.neg ?? "#FF0000" : rule.bar.c, solid: rule.bar.solid, axis, axisColor: rule.bar.axis };
        } else {
          const t = Math.max(0, Math.min(1, (v - lo) / span));
          p.bar = { from: 0, to: minL + (maxL - minL) * t, color: rule.bar.c, solid: rule.bar.solid };
        }
        if (rule.bar.hide) p.hide = 1;
        continue;
      }
      if (rule.icons) {
        if (p.icon || typeof v !== "number" || err || rule.icons.set === "NoIcons") continue;
        const s = statsOf(b, rule), n = rule.icons.v.length;
        let i = 0;
        rule.icons.v.forEach((x, k) => { const lv = level(b, x, s, r, c); if (k > 0 && (x.gt ? v > lv : v >= lv)) i = k; });
        p.icon = { set: rule.icons.set, i: rule.icons.rev ? n - 1 - i : i, n };
        if (rule.icons.hide) p.hide = 1;
        continue;
      }
      if (!matches(b, rule, r, c, v, err)) continue;
      const look: Style = rule.look ?? {};
      if (look.fill && !p.fill) p.fill = look.fill;
      if (look.color && !p.color) p.color = look.color;
      for (const k of ["b", "i", "u", "x"] as const) if (look[k] && !p[k]) p[k] = 1;
      if (rule.stop) break;
    }
    if (out && !Object.keys(out).length) out = null;
    memo.set(key, out);
    return out;
  };
  byBook.set(si, fn);
  return fn;
}
/** Whether any rule on the sheet covers a cell (so an empty one there is drawn, in case a rule paints it). */
export const covered = (sh: Sheet, r: number, c: number) => !!sh.cf?.some((b) => b.ranges.some((q) => r >= q.r1 && r <= q.r2 && c >= q.c1 && c <= q.c2));

// ── Changing rules ───────────────────────────────────────
/** Priorities 1…n in the order they're in now (1 is checked first). */
function renumber(cfs: Cf[]): Cf[] {
  const order = cfs.flatMap((b, bi) => b.rules.map((r, ri) => ({ bi, ri, pri: r.pri }))).sort((a, b) => a.pri - b.pri || a.bi - b.bi || a.ri - b.ri);
  const pri = new Map(order.map((o, i) => [`${o.bi}:${o.ri}`, i + 1]));
  return cfs.map((b, bi) => ({ ...b, rules: b.rules.map((r, ri) => (r.pri === pri.get(`${bi}:${ri}`) ? r : { ...r, pri: pri.get(`${bi}:${ri}`)! })) }));
}
const put = (book: Book, si: number, cf: Cf[]): Book => {
  const sh = book.sheets[si], list = renumber(cf.filter((b) => b.ranges.length && b.rules.length));
  return { ...book, sheets: book.sheets.map((s, i) => (i === si ? { ...sh, cf: list.length ? list : undefined } : s)) };
};
/** A new rule on some ranges, checked before every other rule on the sheet (as Excel adds one). */
export function addCf(book: Book, si: number, ranges: Rect[], rule: Omit<CfRule, "pri">): Book {
  if (!ranges.length) return book;
  const cf = [...(book.sheets[si].cf ?? [])];
  cf.push({ ranges, rules: [{ ...rule, pri: -1 } as CfRule] });
  return put(book, si, cf);
}
/** Rule blocks added as they are, each rule checked where its priority puts it among the sheet's (Format Painter's
 *  copies: ops.ts paintFormats). */
export function addBlocks(book: Book, si: number, blocks: readonly Cf[]): Book {
  return blocks.length ? put(book, si, [...(book.sheets[si].cf ?? []), ...blocks]) : book;
}
/** Change one rule (its ranges too: a rule that shared its ranges with others gets a block of its own). */
export function setCf(book: Book, si: number, bi: number, ri: number, rule: CfRule, ranges?: Rect[]): Book {
  const cf = [...(book.sheets[si].cf ?? [])], b = cf[bi];
  if (!b) return book;
  const moved = ranges && sqrefOf(ranges) !== sqrefOf(b.ranges);
  // (a rule changed here is still the file's own element, written again from itself, while it stays the same kind)
  const kept = (r: CfRule): CfRule => ({ ...rule, pri: r.pri, ...(rule.xml === undefined && r.xml && r.type === rule.type ? { xml: r.xml } : {}) });
  if (!moved) cf[bi] = { ...b, rules: b.rules.map((r, i) => (i === ri ? kept(r) : r)) };
  else if (b.rules.length === 1) cf[bi] = { ...b, ranges: ranges! , rules: [kept(b.rules[0])] };
  else { cf[bi] = { ...b, rules: b.rules.filter((_, i) => i !== ri) }; cf.push({ ranges: ranges!, rules: [kept(b.rules[ri])] }); }
  return put(book, si, cf);
}
export function removeCf(book: Book, si: number, bi: number, ri: number): Book {
  const cf = (book.sheets[si].cf ?? []).map((b, i) => (i === bi ? { ...b, rules: b.rules.filter((_, k) => k !== ri) } : b));
  return put(book, si, cf);
}
/** Check a rule one step earlier (-1) or later (+1) than its neighbour. */
export function moveCf(book: Book, si: number, bi: number, ri: number, dir: -1 | 1): Book {
  const cf = book.sheets[si].cf ?? [], all = cf.flatMap((b, i) => b.rules.map((r, k) => ({ i, k, pri: r.pri }))).sort((a, b) => a.pri - b.pri);
  const at = all.findIndex((x) => x.i === bi && x.k === ri), other = all[at + dir];
  if (at < 0 || !other) return book;
  const me = all[at];
  return put(book, si, cf.map((b, i) => ({ ...b, rules: b.rules.map((r, k) => (i === me.i && k === me.k ? { ...r, pri: other.pri } : i === other.i && k === other.k ? { ...r, pri: me.pri } : r)) })));
}
/** The parts of q outside cut. */
export function subtract(q: Rect, cut: Rect): Rect[] {
  if (cut.r1 > q.r2 || cut.r2 < q.r1 || cut.c1 > q.c2 || cut.c2 < q.c1) return [q];
  const out: Rect[] = [], r1 = Math.max(q.r1, cut.r1), r2 = Math.min(q.r2, cut.r2);
  if (q.r1 < cut.r1) out.push({ ...q, r2: cut.r1 - 1 });
  if (q.r2 > cut.r2) out.push({ ...q, r1: cut.r2 + 1 });
  if (q.c1 < cut.c1) out.push({ r1, r2, c1: q.c1, c2: cut.c1 - 1 });
  if (q.c2 > cut.c2) out.push({ r1, r2, c1: cut.c2 + 1, c2: q.c2 });
  return out;
}
/** Clear Rules: from the cells picked (each rule keeps the rest of its cells), or from the whole sheet (null). */
export function clearCf(book: Book, si: number, rects: Rect[] | null): Book {
  const cf = book.sheets[si].cf ?? [];
  if (!cf.length) return book;
  if (!rects) return put(book, si, []);
  // what's left of each rule keeps reading what it read: its formulas written for its new first cell
  const rest = (q: Rect) => rects.reduce<Rect[]>((rs, cut) => rs.flatMap((x) => subtract(x, cut)), [q]);
  return put(book, si, cf.flatMap((b) => shrinkRanged(b, rest, (x, fn) => mapCfFormulas([x], fn)![0])));
}
/** Rules on a sheet with every formula rewritten (a sheet renamed or deleted elsewhere). */
export function mapCfFormulas(cfs: readonly Cf[] | undefined, fn: (f: string) => string): readonly Cf[] | undefined {
  if (!cfs) return cfs;
  let changed = false;
  const out = cfs.map((b) => ({ ...b, rules: b.rules.map((r) => {
    // a threshold that isn't a plain number is a formula, whatever its type ($B$2 as a "num" threshold moves too)
    const f = r.f?.map(fn), v = (list?: Cfvo[]) => list?.map((x) => (x.v && (x.t === "formula" || !NUMBER.test(x.v)) ? { ...x, v: fn(x.v) } : x));
    const next: CfRule = { ...r, ...(f ? { f } : {}), ...(r.scale ? { scale: { ...r.scale, v: v(r.scale.v)! } } : {}), ...(r.bar ? { bar: { ...r.bar, v: v(r.bar.v)! } } : {}), ...(r.icons ? { icons: { ...r.icons, v: v(r.icons.v)! } } : {}) };
    if (JSON.stringify(next) !== JSON.stringify(r)) { changed = true; return next; }
    return r;
  }) }));
  return changed ? out : cfs;
}
