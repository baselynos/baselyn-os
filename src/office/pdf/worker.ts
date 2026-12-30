// The PDF editor's worker: pdf-lib work (reading a form, writing the file) off the main thread, so a save never
// freezes the page being drawn on. One message in ({ id, fn, args }), one out ({ id, out } or { id, error, code }).
import { applyEdits, findFields, forPrint, formLive, formLiveDrop, formResult, inspect, makeFillable, pageNotes, previewFill, protectCopy, repairForView } from "./ops.ts";
import { combine, combineNoted, split } from "./combine.ts";
import { findText, leftovers, redact } from "./redact.ts";
import { canReuse, lineAt } from "./textedit.ts";
import { optimise } from "./optimise.ts";
import { setProducer } from "./model.ts";

const fns = { applyEdits, findFields, makeFillable, formResult, formLive, formLiveDrop, previewFill, forPrint, protectCopy, inspect, repairForView, combine, combineNoted, pageNotes, split, redact, findText, leftovers, lineAt, canReuse, optimise } as const;
self.onmessage = async (e: MessageEvent<{ id: number; fn: keyof typeof fns; args: unknown[]; producer?: string }>) => {
  const { id, fn, args } = e.data;
  setProducer(e.data.producer); // this OS's name: a worker has no page to read it from
  try {
    const out = await (fns[fn] as (...a: any[]) => Promise<unknown>)(...args);
    const bufs = (out instanceof Uint8Array ? [out] : Array.isArray(out) ? out.filter((x) => x instanceof Uint8Array) : out && typeof out === "object" && (out as any).bytes instanceof Uint8Array ? [(out as any).bytes] : []).map((b) => b.buffer as ArrayBuffer);
    (self as unknown as Worker).postMessage({ id, out }, [...new Set(bufs)]);
  } catch (err: any) { (self as unknown as Worker).postMessage({ id, error: String(err?.message ?? err), code: err?.code ?? null }); }
};
