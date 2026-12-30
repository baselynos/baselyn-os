// Every Accept all / Reject all (all, or one reviewer's) is made twice before it's made: the editor's way (track.ts
// decide, stories.ts decision: what the review bar does) and in the file's own XML (stories.ts decideXml, held to Word's
// answers by the Word oracle), the document written out both ways and compared story by story (digest.ts: words,
// formatting, numbering, merges, each table's shape, what's left to decide). When they differ, nothing is changed and
// the owner is told so: the editor never leaves the document other than Word would. No DOM: runs in Node too.
import { strToU8, unzipSync } from "fflate";
import type { Schema } from "@tiptap/pm/model";
import type { DocModel } from "./model.ts";
import { writeDocx } from "./docx-write.ts";
import { decideModel, decideXml, type Which } from "./stories.ts";
import { digest, disagreements } from "./digest.ts";
import { Pkg, REL, readXml, resolveTarget } from "./ooxml.ts";

/** The parts that hold stories: the text, its notes, its headers and footers. */
export function storyParts(files: Record<string, Uint8Array>, main: string): string[] {
  const pkg = new Pkg(files);
  const linked = pkg.rels(main).filter((r) => !r.external && [REL.header, REL.footer, REL.footnotes, REL.endnotes].includes(r.type)).map((r) => resolveTarget(main, r.target));
  return [main, ...linked].filter((p) => p in files);
}
/** A written document with its changes (all, or one reviewer's) decided in its XML. */
export function decidedInXml(files: Record<string, Uint8Array>, main: string, accept: boolean, which: Which = {}): Record<string, Uint8Array> {
  const out = { ...files };
  for (const p of storyParts(files, main)) { const x = readXml(files[p]), y = decideXml(x, accept, which); if (y !== x) out[p] = strToU8(y); }
  return out;
}
/** Where the editor's decision and the XML's differ, for this document (empty: they agree, or it can't be written
 *  as it is, which its save will say). Every decision goes through here: all, one reviewer's, and a single change
 *  (`ids`: found in the written XML by the number the writer gave it, or its own in what's kept whole). */
export function crossCheck(m: DocModel, schema: Schema, accept: boolean, which: Which = {}, editors?: DocModel): string[] {
  const src = m.source;
  if (!src) return [];
  let now: Record<string, Uint8Array>, after: Record<string, Uint8Array>;
  const out: { revIds?: Map<string, string> } = {};
  try {
    now = unzipSync(writeDocx(m, src, out));
    after = unzipSync(writeDocx(editors ?? decideModel(m, schema, accept, which), src)); // (the editor's way, unless given)
  } catch { return []; }
  const inXml: Which = which.ids ? { ...which, ids: which.ids.map((id) => out.revIds?.get(id) ?? out.revIds?.get(id.replace(/^rv:/, "")) ?? id) } : which;
  return disagreements(digest(after), digest(decidedInXml(now, src.main, accept, inXml)));
}
/** What the owner is told when the two ways differ. */
export const CROSS_REFUSAL = "Not done: deciding these changes here wouldn't give what Word gives for this document, so nothing was changed. Accept or reject them one at a time, or decide them in Word.";
