// Demo mode's sample workbook: a made-up corner shop's budget. Nothing in it is real (names, numbers, places).
// The lead turns it into a file with writeXlsx; the tests use it as a small workbook with a bit of everything.
import { fromRows, newBook, styleId, editor, withSheet, type Book, type Scalar, type Style } from "./model.ts";
import { dateSerial } from "./format.ts";
import { recalc } from "./engine.ts";

type In = Scalar | { f: string } | undefined;
function paint(book: Book, si: number, r1: number, c1: number, r2: number, c2: number, style: Style): Book {
  const ed = editor(book.sheets[si]);
  for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) { const cell = ed.get(r, c) ?? { v: null }; ed.set(r, c, { ...cell, s: styleId(book, { ...(cell.s ? book.styles.list[cell.s] : {}), ...style }) }); }
  return withSheet(book, si, ed.done());
}
export function demoBook(): Book {
  let book = newBook(["Budget", "Notes"]);
  const months = ["Jan", "Feb", "Mar"];
  const income: [string, number, number, number][] = [["Counter sales", 18400, 19150, 21300], ["Online orders", 6200, 7050, 8125], ["Workshops", 1500, 1200, 2400]];
  const costs: [string, number, number, number][] = [["Stock", 9800, 10250, 11600], ["Rent", 3200, 3200, 3200], ["Wages", 6400, 6400, 6900], ["Utilities", 640, 610, 585], ["Marketing", 450, 900, 700]];
  const rows: In[][] = [["Corner Shop budget", undefined, undefined, undefined, undefined, undefined], ["Item", ...months, "Total", "Share"]];
  const line = (r: number) => `SUM(B${r}:D${r})`;
  rows.push(["Income"]);
  income.forEach((x, i) => rows.push([...x, { f: line(4 + i) }, { f: `E${4 + i}/$E$7` }]));
  rows.push(["Total income", { f: "SUM(B4:B6)" }, { f: "SUM(C4:C6)" }, { f: "SUM(D4:D6)" }, { f: "SUM(E4:E6)" }, { f: "E7/$E$7" }]);
  rows.push(["Costs"]);
  costs.forEach((x, i) => rows.push([...x, { f: line(9 + i) }, { f: `E${9 + i}/$E$14` }]));
  rows.push(["Total costs", { f: "SUM(B9:B13)" }, { f: "SUM(C9:C13)" }, { f: "SUM(D9:D13)" }, { f: "SUM(E9:E13)" }, { f: "E14/$E$14" }]);
  rows.push([]);
  rows.push(["Profit", { f: "B7-B14" }, { f: "C7-C14" }, { f: "D7-D14" }, { f: "E7-E14" }, { f: "E16/E7" }]);
  rows.push(["Average month", { f: "AVERAGE(B16:D16)" }]);
  rows.push(["On track?", { f: 'IF(E16>=15000,"Yes","Behind plan")' }]);
  book = fromRows(book, 0, rows);
  const money = "$#,##0.00", pct = "0.0%", head: Style = { b: 1, fill: "#2B3A42", color: "#FFFFFF" };
  book = paint(book, 0, 0, 0, 0, 0, { b: 1, size: 14 });
  book = paint(book, 0, 1, 0, 1, 5, head);
  book = paint(book, 0, 1, 1, 1, 5, { ah: "right" });
  book = paint(book, 0, 3, 1, 16, 4, { nf: money });
  book = paint(book, 0, 3, 5, 15, 5, { nf: pct });
  for (const r of [2, 7]) book = paint(book, 0, r, 0, r, 5, { b: 1, fill: "#E8EEF1", color: "#1F2A30" });
  for (const r of [6, 13, 15]) book = paint(book, 0, r, 0, r, 5, { b: 1, bt: { s: "thin" } });
  book = paint(book, 0, 15, 1, 15, 4, { nf: `${money};[Red](${money})` });
  book = withSheet(book, 0, { ...book.sheets[0], colW: new Map([[0, 170], [4, 116]]), freeze: { rows: 2, cols: 0 }, merges: [{ r1: 0, c1: 0, r2: 0, c2: 5 }] });
  book = fromRows(book, 1, [
    ["Date", "Note", "Owner"],
    [dateSerial(2026, 1, 12), "Workshop prices go up in March", "Ada"],
    [dateSerial(2026, 2, 3), "New supplier quote for stock", "Milo"],
    [dateSerial(2026, 3, 20), "Review the marketing spend", "Ada"],
    [],
    ["Profit so far", { f: "Budget!E16" }],
  ]);
  book = paint(book, 1, 0, 0, 0, 2, head);
  book = paint(book, 1, 1, 0, 3, 0, { nf: "m/d/yyyy" });
  book = paint(book, 1, 5, 1, 5, 1, { nf: money, b: 1 });
  book = withSheet(book, 1, { ...book.sheets[1], colW: new Map([[1, 260]]), freeze: { rows: 1, cols: 0 } });
  return recalc(book);
}
