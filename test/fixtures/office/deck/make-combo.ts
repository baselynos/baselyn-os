// chart-combo-ppt.pptx: combination charts made through pptxgenjs's public API (the OS's own .pptx exporter), then
// each series' children put in its own kind's schema order by the editor's own package code (pptxgenjs writes a
// line or area series with a bar series' c:invertIfNegative, and c:marker after c:dLbls), then opened and re-saved by
// PowerPoint on this Mac (office-check: it opened cleanly). Slides: column and line on a secondary value axis; column
// and line on one axis; bar and line; area and line; stacked column and line. PowerPoint's PDF of it is what the
// drawing is held to (test/office-deck-combo.test.ts).
//   node test/fixtures/office/deck/make-combo.ts out.pptx   (then office-check out.pptx, and keep its re-save)
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { openPkg, edit, names } from "../../../../src/office/deck/pptx/pkg.ts";
import { checkedSave } from "../../../../src/office/deck/pptx/check.ts";
import { elsOf, every, isX, type X } from "../../../../src/office/deck/pptx/xml.ts";
import { SER_ORDER, FAMILY } from "../../../../src/office/deck/pptx/chart-schema.ts";
const PptxGenJS = createRequire(import.meta.url)("pptxgenjs");
const P: any = PptxGenJS.default ?? PptxGenJS;
const pptx = new P();
pptx.layout = "LAYOUT_16x9";
pptx.author = "Test Author";
const labels = ["Q1", "Q2", "Q3", "Q4"], box = { x: 0.6, y: 0.9, w: 8.8, h: 4.4 };
const slide = (title: string) => { const s = pptx.addSlide(); s.addText(title, { x: 0.5, y: 0.2, w: 9, h: 0.6, fontSize: 24 }); return s; };
const sec = { secondaryValAxis: true, secondaryCatAxis: true };
const axes2 = { valAxes: [{ showValAxisTitle: true, valAxisTitle: "Units" }, { showValAxisTitle: true, valAxisTitle: "Margin", valGridLine: { style: "none" } }], catAxes: [{ catAxisTitle: "Quarter" }, { catAxisHidden: true }] };
const units = [{ name: "North", labels, values: [120, 180, 150, 220] }, { name: "South", labels, values: [90, 140, 170, 160] }], margin = [{ name: "Margin", labels, values: [12, 18, 9, 21] }];
slide("Column and line, secondary axis").addChart([{ type: pptx.ChartType.bar, data: units, options: { barDir: "col" } }, { type: pptx.ChartType.line, data: margin, options: sec }], { ...box, showLegend: true, legendPos: "b", showTitle: true, title: "Units and margin", ...axes2 });
slide("Column and line, one axis").addChart([{ type: pptx.ChartType.bar, data: units, options: { barDir: "col" } }, { type: pptx.ChartType.line, data: [{ name: "Target", labels, values: [100, 150, 160, 200] }], options: {} }], { ...box, showLegend: true, legendPos: "r" });
slide("Bar and line").addChart([{ type: pptx.ChartType.bar, data: units, options: { barDir: "bar" } }, { type: pptx.ChartType.line, data: margin, options: sec }], { ...box, showLegend: true, legendPos: "b", ...axes2 });
slide("Area and line").addChart([{ type: pptx.ChartType.area, data: [units[0]], options: {} }, { type: pptx.ChartType.line, data: margin, options: sec }], { ...box, showLegend: true, legendPos: "t", ...axes2 });
slide("Stacked column and line").addChart([{ type: pptx.ChartType.bar, data: units, options: { barDir: "col", barGrouping: "stacked" } }, { type: pptx.ChartType.line, data: margin, options: sec }], { ...box, showLegend: true, legendPos: "b", ...axes2 });
let p = openPkg(new Uint8Array(await pptx.write({ outputType: "nodebuffer" })));
for (const part of names(p).filter((n: string) => /charts\/chart\d+\.xml$/.test(n))) p = edit(p, part, (x: X) => {
  for (const g of elsOf(elsOf(elsOf(x).find((k) => k.tag === "c:chart")).find((k) => k.tag === "c:plotArea")).filter((k) => FAMILY[k.tag])) {
    const order = SER_ORDER[FAMILY[g.tag]];
    for (const s of every(g, "c:ser")) s.kids = s.kids.filter((k) => !isX(k) || order.includes(k.tag)).sort((a, b) => (isX(a) && isX(b) ? order.indexOf(a.tag) - order.indexOf(b.tag) : 0));
  }
});
writeFileSync(process.argv[2], checkedSave(p));
