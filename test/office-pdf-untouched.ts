// (Review round 31) A copy only reads its source. While `watchSources` is on, every PDF that pages are copied from
// (Combine, Insert from another PDF: both go through PDFDocument.copyPages) is written down object by object the first
// time pages are copied from it; `changed()` says which of its objects are no longer what they were. Whatever runs
// before the first copy (the source's buttons given their states before some of its pages stay behind, round 23: once,
// the same for every copy) isn't held against it; anything after is, since a later copy, or a later read of the same
// source, would see it changed.
import { createHash } from "node:crypto";
import { PDFDocument, PDFStream, type PDFObject } from "@cantoo/pdf-lib";

const shape = (o: PDFObject) => (o instanceof PDFStream ? `${o.dict.toString()} stream ${createHash("sha256").update(o.getContents()).digest("hex")}` : o.toString());
function snapshot(doc: PDFDocument): Map<string, string> {
  const m = new Map<string, string>();
  for (const [ref, o] of doc.context.enumerateIndirectObjects()) m.set(ref.toString(), shape(o));
  m.set("trailer", `${doc.context.trailerInfo.Root} ${doc.context.trailerInfo.Info ?? ""}`);
  return m;
}
export function watchSources() {
  const proto = PDFDocument.prototype as unknown as { copyPages: (src: PDFDocument, idx: number[]) => Promise<unknown> };
  const orig = proto.copyPages, seen = new Map<PDFDocument, Map<string, string>>();
  proto.copyPages = function (this: PDFDocument, src: PDFDocument, idx: number[]) { if (!seen.has(src)) seen.set(src, snapshot(src)); return orig.call(this, src, idx); };
  return {
    /** Every object of a source that changed, was added or went since its first copy ("<ref>: before → after"). */
    changed(): string[] {
      const out: string[] = [];
      for (const [doc, before] of seen) {
        const now = snapshot(doc);
        for (const [k, v] of before) if (now.get(k) !== v) out.push(`${k}: ${v.slice(0, 160)} → ${(now.get(k) ?? "(gone)").slice(0, 160)}`);
        for (const k of now.keys()) if (!before.has(k)) out.push(`${k}: added ${now.get(k)!.slice(0, 160)}`);
      }
      seen.clear();
      return out;
    },
    stop() { proto.copyPages = orig; },
  };
}
