// gen.pptx: a deck made through pptxgenjs's public API (a master with placeholders and a background, bar / line / pie /
// doughnut charts with their own colours, a table with a merged row and rows of height 0, bullets and numbering, a link,
// a picture in an oval, sections). Checked: PowerPoint opens it cleanly, and its PDF matches the OS's.
//   node test/fixtures/office/deck/make-gen.ts out.pptx picture.png
import { readFileSync, writeFileSync } from "node:fs";
import PptxGenJS from "pptxgenjs";
const P: any = (PptxGenJS as any).default ?? PptxGenJS;
const pptx = new P();
pptx.layout = "LAYOUT_16x9";
pptx.author = "Test Author";
const png = "image/png;base64," + readFileSync(process.argv[3]).toString("base64");
pptx.defineSlideMaster({ title: "MASTER", background: { color: "F1F5F9" }, objects: [
  { rect: { x: 0, y: 5.2, w: "100%", h: 0.425, fill: { color: "0F172A" } } },
  { text: { text: "Quarterly review", options: { x: 0.3, y: 5.25, w: 5, h: 0.3, color: "FFFFFF", fontSize: 10 } } },
  { placeholder: { options: { name: "title", type: "title", x: 0.5, y: 0.3, w: 9, h: 0.8, fontSize: 30, bold: true, color: "0F172A" }, text: "" } },
  { placeholder: { options: { name: "body", type: "body", x: 0.5, y: 1.3, w: 9, h: 3.7, fontSize: 16 }, text: "" } },
], slideNumber: { x: 9.3, y: 5.25, color: "FFFFFF", fontSize: 10 } });
pptx.addSection({ title: "Numbers" });
let s = pptx.addSlide({ masterName: "MASTER", sectionTitle: "Numbers" });
s.addText("Bars and lines", { placeholder: "title" });
const labels = ["Q1", "Q2", "Q3", "Q4"];
s.addChart(pptx.ChartType.bar, [{ name: "2025", labels, values: [12, 18, 15, 22] }, { name: "2026", labels, values: [14, 21, 19, 27] }], { x: 0.5, y: 1.3, w: 4.4, h: 3.6, showLegend: true, legendPos: "b", showTitle: true, title: "Sales" });
s.addChart(pptx.ChartType.line, [{ name: "Visits", labels, values: [120, 150, 135, 190] }], { x: 5.1, y: 1.3, w: 4.4, h: 3.6, showTitle: true, title: "Visits" });
s.addNotes("Bars first, then the line.");
s = pptx.addSlide({ masterName: "MASTER", sectionTitle: "Numbers" });
s.addText("Shares", { placeholder: "title" });
s.addChart(pptx.ChartType.pie, [{ name: "Share", labels: ["North", "South", "East", "West"], values: [35, 25, 22, 18] }], { x: 0.5, y: 1.3, w: 4.4, h: 3.6, showLegend: true, legendPos: "r" });
s.addChart(pptx.ChartType.doughnut, [{ name: "Mix", labels: ["Web", "Store"], values: [64, 36] }], { x: 5.1, y: 1.3, w: 4.4, h: 3.6, showLegend: true, legendPos: "b" });
pptx.addSection({ title: "Details" });
s = pptx.addSlide({ masterName: "MASTER", sectionTitle: "Details" });
s.addText("The plan", { placeholder: "title" });
s.addText([{ text: "First step", options: { bullet: true } }, { text: "A detail under it", options: { bullet: true, indentLevel: 1 } }, { text: "Second step", options: { bullet: { type: "number" } } }, { text: "Third step", options: { bullet: { type: "number" } } }, { text: "Read more", options: { hyperlink: { url: "https://example.com/" } } }], { placeholder: "body" });
s = pptx.addSlide({ masterName: "MASTER", sectionTitle: "Details" });
s.addText("A table and a picture", { placeholder: "title" });
s.addTable([[{ text: "Item", options: { bold: true, fill: { color: "0F172A" }, color: "FFFFFF" } }, { text: "Cost", options: { bold: true, fill: { color: "0F172A" }, color: "FFFFFF" } }], ["Wrench", "$12"], [{ text: "Total across both", options: { colspan: 2, align: "right" } }]], { x: 0.5, y: 1.3, w: 4.5, colW: [3, 1.5], border: { type: "solid", pt: 1, color: "94A3B8" }, fontSize: 14 });
s.addImage({ data: png, x: 5.5, y: 1.3, w: 3.6, h: 2.7, rounding: true });
s.addShape(pptx.ShapeType.roundRect, { x: 5.5, y: 4.2, w: 3.6, h: 0.7, fill: { color: "4FD1C5" }, line: { color: "0F172A", width: 2 }, rectRadius: 0.2 });
s.addText("Rounded", { x: 5.5, y: 4.2, w: 3.6, h: 0.7, align: "center", valign: "middle", color: "0F172A", fontSize: 18 });
writeFileSync(process.argv[2], await pptx.write({ outputType: "nodebuffer" }));
