// Calls into ops.ts from the page: through the worker when the browser can start one, on the main thread otherwise.
import type { CopyRights, Edits, LiveAnswer, PdfInfo, ToMake } from "./ops.ts";
import type { FieldValue } from "./model.ts";
import type { FillPreview, FormResult } from "./formview.ts";
import type { Found as Place, Made } from "./findfields.ts";
import type { Paper, Part } from "./combine.ts";
import type { Found, RedactMark, RedactOptions, RedactReport } from "./redact.ts";
import type { TextLine } from "./textedit.ts";
import type { OptimiseReport } from "./optimise.ts";
import { PRODUCER } from "./model.ts";

type Calls = {
  inspect: (bytes: Uint8Array, password?: string) => Promise<PdfInfo>;
  repairForView: (bytes: Uint8Array) => Promise<Uint8Array | null>;
  applyEdits: (bytes: Uint8Array, edits: Edits, opts?: { password?: string; dropSignatures?: boolean }) => Promise<Uint8Array>;
  forPrint: (bytes: Uint8Array, edits: Edits | null, opts?: { password?: string }) => Promise<{ bytes: Uint8Array; cut: string }>;
  protectCopy: (bytes: Uint8Array, edits: Edits | null, o: { password?: string; open: string; owner?: string; rights: CopyRights }) => Promise<Uint8Array>;
  findFields: (bytes: Uint8Array, opts?: { password?: string }) => Promise<Place[]>;
  formResult: (bytes: Uint8Array, edits: Edits, opts?: { password?: string }) => Promise<FormResult>;
  formLive: (key: string, gen: number, edits: Edits, opts?: { password?: string; bytes?: Uint8Array }) => Promise<LiveAnswer>;
  formLiveDrop: (key: string) => Promise<void>;
  previewFill: (bytes: Uint8Array, edits: Edits, values: Record<string, FieldValue>, opts?: { password?: string }) => Promise<FillPreview>;
  makeFillable: (bytes: Uint8Array, edits: Edits | null, list: ToMake[], opts?: { password?: string }) => Promise<{ bytes: Uint8Array; fields: Made[]; refused: { name: string; why: string }[] }>;
  combine: (parts: Part[], opts?: { paper?: Paper; bookmarks?: boolean }) => Promise<Uint8Array>;
  combineNoted: (parts: Part[], opts?: { paper?: Paper; bookmarks?: boolean }) => Promise<{ bytes: Uint8Array; notes: string[] }>;
  pageNotes: (bytes: Uint8Array, edits: Edits, opts?: { password?: string }) => Promise<string[]>;
  split: (bytes: Uint8Array, groups: number[][], password?: string) => Promise<Uint8Array[]>;
  redact: (bytes: Uint8Array, marks: RedactMark[], opts?: RedactOptions) => Promise<{ bytes: Uint8Array; report: RedactReport }>;
  findText: (bytes: Uint8Array, terms: string[], password?: string, inside?: boolean) => Promise<Found[]>;
  leftovers: (bytes: Uint8Array, marks: RedactMark[], password?: string) => Promise<number>;
  lineAt: (bytes: Uint8Array, index: number, x: number, y: number, password?: string) => Promise<TextLine | null>;
  canReuse: (bytes: Uint8Array, index: number, line: TextLine, text: string, password?: string) => Promise<boolean>;
  optimise: (bytes: Uint8Array, opts?: { dpi?: number; quality?: number; password?: string }) => Promise<{ bytes: Uint8Array; report: OptimiseReport }>;
};
let worker: Worker | null | false = null, seq = 0;
const waiting = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>();
const fail = (message: string, code: string | null = null) => Object.assign(new Error(message), { code });

function start(): Worker | false {
  try {
    const w = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (e: MessageEvent<{ id: number; out?: unknown; error?: string; code?: string | null }>) => {
      const p = waiting.get(e.data.id);
      if (!p) return;
      waiting.delete(e.data.id);
      if (e.data.error !== undefined) p.no(fail(e.data.error, e.data.code)); else p.ok(e.data.out);
    };
    w.onerror = () => { // the worker itself failed to load or crashed: fall back to the main thread from here on
      worker = false;
      for (const [id, p] of waiting) { waiting.delete(id); p.no(fail("The PDF worker stopped. Try that again.")); }
    };
    return w;
  } catch { return false; }
}

const onMain = <K extends keyof Calls>(fn: K, args: unknown[]) => Promise.all([import("./ops.ts"), import("./combine.ts"), import("./redact.ts"), import("./textedit.ts"), import("./optimise.ts")]).then(([ops, more, red, te, op]) => ({ ...ops, ...more, ...red, ...te, ...op }[fn] as (...a: any[]) => Promise<any>)(...args)) as ReturnType<Calls[K]>;
/** Run one of the file operations. Errors keep their `code` ("password", "locked", "broken") across the worker; one the
 *  worker can't do there (code "main-thread": a browser that can't start pdf.js's worker from a worker) runs here. */
export function runOps<K extends keyof Calls>(fn: K, ...args: Parameters<Calls[K]>): ReturnType<Calls[K]> {
  if (worker === null) worker = start();
  if (worker === false) return onMain(fn, args);
  const id = ++seq, w = worker;
  // (the worker gets a copy of the arguments: nothing is transferred, so they're still here to run again)
  return new Promise((ok, no) => { waiting.set(id, { ok, no: (e) => ((e as { code?: string }).code === "main-thread" ? onMain(fn, args).then(ok, no) : no(e)) }); w.postMessage({ id, fn, args, producer: PRODUCER }); }) as ReturnType<Calls[K]>;
}
