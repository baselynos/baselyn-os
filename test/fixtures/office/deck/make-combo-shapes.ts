// chart-combo-shapes-ppt.pptx: from PowerPoint's own re-save of the combination deck (chart-combo-ppt.pptx), written by
// the editor's own package code, then opened cleanly and re-saved by PowerPoint on this Mac (office-check): a line on a
// second category axis of its own, shown, with three categories of its own (slide 1, its axPos t, crossing at nought;
// slide 5, crossing at the values' max), a line on a bar chart's own axes (slide 3), a stacked area chart whose running
// totals go below nought (slide 4) and a stacked column chart with values below nought (slide 5). Its PDF is what
// test/office-deck-combo.test.ts holds the drawing to.
//   node test/fixtures/office/deck/make-combo-shapes.ts out.pptx   (then office-check out.pptx, and keep its re-save)
import { readFileSync, writeFileSync } from "node:fs";
const W = new URL("../../../../", import.meta.url).pathname.replace(/\/$/, "");
const { openPkg, edit, relsOf } = await import(`${W}/src/office/deck/pptx/pkg.ts`);
const { checkedSave, chartProblems } = await import(`${W}/src/office/deck/pptx/check.ts`);
const { el, elsOf, every, first, put } = await import(`${W}/src/office/deck/pptx/xml.ts`);
const { deckInfo } = await import(`${W}/src/office/deck/pptx/model.ts`);
const { SER_ORDER } = await import(`${W}/src/office/deck/pptx/chart-schema.ts`);
let p = openPkg(readFileSync(`${W}/test/fixtures/office/deck/chart-combo-ppt.pptx`));
const chartOf = (i: number) => relsOf(p, deckInfo(p).slides[i].part).find((r: any) => r.type.endsWith("/chart"))!.part;
const plotOf = (x: any) => first(first(x, "c:chart"), "c:plotArea")!;
const axis = (pl: any, id: string) => elsOf(pl).find((k: any) => /Ax$/.test(k.tag) && first(k, "c:axId")?.attrs.val === id);
const strLit = (xs: string[]) => el("c:strLit", {}, [el("c:ptCount", { val: xs.length }), ...xs.map((x, i) => el("c:pt", { idx: i }, [el("c:v", {}, [x])]))]);
const numLit = (xs: number[]) => el("c:numLit", {}, [el("c:formatCode", {}, ["General"]), el("c:ptCount", { val: xs.length }), ...xs.map((x, i) => el("c:pt", { idx: i }, [el("c:v", {}, [String(x)])]))]);
// slide 1: the line on its own category axis, shown at the top, Jan, Feb, Mar
p = edit(p, chartOf(0), (x: any) => {
  const pl = plotOf(x), line = first(pl, "c:lineChart")!, ser = first(line, "c:ser")!, cat = axis(pl, every(line, "c:axId")[0].attrs.val)!;
  first(cat, "c:delete")!.attrs.val = "0"; first(cat, "c:axPos")!.attrs.val = "t";
  first(ser, "c:cat")!.kids = [strLit(["Jan", "Feb", "Mar"])]; first(ser, "c:val")!.kids = [numLit([5, 15, 10])];
});
// slide 3: the line on the bar chart's own axes (categories up the side, values across)
p = edit(p, chartOf(2), (x: any) => {
  const pl = plotOf(x), bar = first(pl, "c:barChart")!, line = first(pl, "c:lineChart")!, ids = every(bar, "c:axId").map((a: any) => a.attrs.val), was = every(line, "c:axId").map((a: any) => a.attrs.val);
  every(line, "c:axId").forEach((a: any, k: number) => (a.attrs.val = ids[k]));
  pl.kids = pl.kids.filter((k: any) => !(typeof k !== "string" && /Ax$/.test(k.tag) && was.includes(first(k, "c:axId")?.attrs.val)));
});
// slide 4: the area chart stacked, a second area series below nought
p = edit(p, chartOf(3), (x: any) => {
  const area = first(plotOf(x), "c:areaChart")!; first(area, "c:grouping")!.attrs.val = "stacked";
  const ser = el("c:ser", {}, [el("c:idx", { val: 3 }), el("c:order", { val: 3 }), el("c:tx", {}, [el("c:v", {}, ["Returns"])]), el("c:cat", {}, [strLit(["Q1", "Q2", "Q3", "Q4"])]), el("c:val", {}, [numLit([-180, -250, 40, -260])])]);
  const last = every(area, "c:ser").pop()!; area.kids.splice(area.kids.indexOf(last) + 1, 0, ser);
});
// slide 5: the stacked columns' South below nought now and then
p = edit(p, chartOf(4), (x: any) => {
  const pl = plotOf(x), s = every(first(pl, "c:barChart")!, "c:ser")[1]; first(s, "c:val")!.kids = [numLit([90, -140, 170, -60])];
  // (and its line on a category axis of its own crossing at the values' max: Jan, Feb, Mar)
  const line = first(pl, "c:lineChart")!, ser = first(line, "c:ser")!, cat = axis(pl, every(line, "c:axId")[0].attrs.val)!;
  first(cat, "c:delete")!.attrs.val = "0"; first(cat, "c:axPos")!.attrs.val = "t"; first(cat, "c:crosses")!.attrs.val = "max";
  first(ser, "c:cat")!.kids = [strLit(["Jan", "Feb", "Mar"])]; first(ser, "c:val")!.kids = [numLit([5, 15, 10])];
});
for (const i of [0, 2, 3, 4]) console.log(i + 1, chartProblems(p, chartOf(i)));
writeFileSync(process.argv[2], checkedSave(p));
console.log("written");
