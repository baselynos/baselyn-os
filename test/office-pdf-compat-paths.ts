// The save paths the compatibility round runs over the corpus (test/office-pdf-compat.test.ts, scripts/pdf-corpus.ts):
// fill a form, annotate, place a signature, combine, split, edit text, reduce size, redact, sign digitally. Each says how
// many pages its result has and which pages it leaves as they were.
import { applyEdits, inspect } from "../src/office/pdf/ops.ts";
import { combine, split } from "../src/office/pdf/combine.ts";
import { optimise } from "../src/office/pdf/optimise.ts";
import { redact } from "../src/office/pdf/redact.ts";
import { lineAt } from "../src/office/pdf/textedit.ts";
import { png } from "./office-pdf-helpers.ts";
import type { CorpusFile } from "./office-pdf-corpus.ts";

/** Who signs (server/office-sign.ts signPdfAs's signer) and the function that signs: passed in, so this module needs no
 *  server configuration of its own. */
export type Signer = { sign: (pdf: Buffer, place: { page: number; rect: [number, number, number, number]; reason: string; location: string }) => Promise<Buffer> };
export type Path = { name: string; run: () => Promise<Uint8Array>; pages: number; same: [number, number][] }; // same: [source page, result page] the path doesn't touch
export function savePaths(f: CorpusFile, plain: Uint8Array, info: Awaited<ReturnType<typeof inspect>>, signer: Signer): Path[] {
  const pw = f.user, n = f.pages, all = Array.from({ length: n }, (_, i) => [i, i] as [number, number]);
  const fld = (name?: string) => (name ? info.fields.find((x) => x.name === name) : undefined), radio = fld(f.form?.radio), values: Record<string, string | boolean> = {};
  if (f.form && fld(f.form.text)) values[f.form.text] = "Grace Hopper";
  if (f.form && fld(f.form.check)) values[f.form.check] = true;
  if (radio?.options?.[radio.options.length - 1]) values[radio.name] = radio.options[radio.options.length - 1]; // (a radio group with no appearances has no states to choose from)
  const top = f.name === "huge" ? 14300 : 692;
  return [
    { name: "fill", pages: n, same: all.slice(1), run: () => applyEdits(f.bytes, { pages: null, objects: [], form: values }, { password: pw }) },
    { name: "annotate", pages: n, same: [], run: () => applyEdits(f.bytes, { pages: null, form: {}, objects: [{ id: "m1", page: "b0", type: "mark", kind: "highlight", color: "#ffff00", rects: [[50, top - 12, 150, 20]] }, { id: "n1", page: "b1", type: "note", x: 300, y: 300, w: 20, h: 20, rot: 0, text: "a note", author: "Tester", date: new Date().toISOString(), color: "#ffcc00" }] } as never, { password: pw }) },
    { name: "signature", pages: n, same: f.name === "no-appearances" || f.name === "incremental" ? [] : [[0, 0]] /* (fields drawn again: none drawn, or one whose appearance is stale) */, run: () => applyEdits(f.bytes, { pages: null, form: {}, objects: [{ id: "s1", page: "b1", type: "image", image: "sig", x: 300, y: 150, w: 120, h: 40, rot: 0, sig: true }], images: { sig: { bytes: png(30, 10, [10, 10, 120]), type: "png" } } } as never, { password: pw }) },
    { name: "combine", pages: n + 2, same: all, run: () => combine([{ kind: "pdf", name: "a", bytes: f.bytes, password: pw }, { kind: "pdf", name: "b", bytes: plain }]) },
    { name: "split", pages: n - 1, same: [[1, 0]], run: async () => (await split(f.bytes, [[0], Array.from({ length: n - 1 }, (_, i) => i + 1)], pw))[1] },
    { name: "edit text", pages: n, same: all.slice(1), run: async () => {
      const line = await lineAt(f.bytes, 0, 60, top, pw);
      if (!line) throw new Error("no line of text there");
      return applyEdits(f.bytes, { pages: null, form: {}, objects: [{ id: "e1", page: "b0", type: "textedit", rect: line.rect, trm: line.trm, old: line.text, text: "Edited page one", size: line.size, color: line.color, font: line.font, bold: line.bold, italic: line.italic, reuse: true, fontRes: line.fontRes, embedded: line.embedded, standard: line.standard, inForm: line.inForm, base: line.base }] } as never, { password: pw });
    } },
    { name: "reduce", pages: n, same: all, run: async () => (await optimise(f.bytes, { password: pw })).bytes },
    { name: "redact", pages: n, same: all.slice(1), run: async () => (await redact(f.bytes, [{ page: 0, rects: [[45, top - 7, 200, 30]] }], { password: pw })).bytes },
    { name: "sign", pages: n, same: all, run: async () => Uint8Array.from(await signer.sign(Buffer.from(f.bytes), { page: 1, rect: [300, 200, 150, 40], reason: "", location: "" })) },
  ];
}

