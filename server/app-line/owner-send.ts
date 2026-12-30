import { randomUUID } from "node:crypto";
import { config } from "../config.ts";
import { removeExport } from "./handoff.ts";
import { fail, LineFailure } from "./shared.ts";
import type { LineError } from "./protocol/messages.ts";

type OwnerInput = { agent: string; text: string; key: string; talk?: string; files?: string[] };
type Receipt = { talk: string; message: string };
type Export = { path: string; name: string; mime: string; size: number };
export type GeneratedExport = { ref: string; prepare: (signal: AbortSignal) => Promise<Export> };
type Pending = {
  input: OwnerInput; resolve: (receipt: Receipt) => void; reject: (error: unknown) => void;
  finish: () => void; exports: Set<string>; generated?: GeneratedExport;
};
const unavailable = () => new LineFailure("busy", "The phone line isn't available. Try again in a moment.");
const idPattern = /^[a-zA-Z0-9_-]{1,96}$/;
let sendOnLine: ((input: OwnerInput, signal?: AbortSignal, generated?: GeneratedExport) => Promise<Receipt>) | undefined;

export function sayAsOwner(input: OwnerInput, signal?: AbortSignal, generated?: GeneratedExport) {
  if (!input || typeof input.agent !== "string" || !idPattern.test(input.agent) || typeof input.key !== "string" || !idPattern.test(input.key)
      || typeof input.text !== "string" || Buffer.byteLength(input.text) > 256 * 1024 || (!input.text.trim() && !input.files?.length)
      || (input.talk !== undefined && (typeof input.talk !== "string" || input.talk.length > 512))
      || (input.files !== undefined && (!Array.isArray(input.files) || new Set(input.files).size !== input.files.length
        || input.files.some((ref) => typeof ref !== "string" || !ref || ref.length > 1024))))
    fail("failed", "Check the message and its files, then try again.");
  const { agent, key, text, talk, files } = input;
  if (!sendOnLine) throw unavailable();
  return sendOnLine({ agent, key, text, talk, files }, signal, generated);
}

export function ownerLink(send: (frame: unknown) => void, exportRef: (ref: string, signal: AbortSignal) => Promise<Export>) {
  const pending = new Map<string, Pending>();
  const submit = (input: OwnerInput, signal?: AbortSignal, generated?: GeneratedExport) => {
    signal?.throwIfAborted();
    if (pending.size >= 24 || [...pending.values()].some(({ input: other }) =>
      other.agent === input.agent && other.files?.some((ref) => input.files?.includes(ref)))) throw unavailable();
    const id = randomUUID();
    return new Promise<Receipt>((resolve, reject) => {
      const finish = () => { pending.delete(id); clearTimeout(timer); signal?.removeEventListener("abort", abort); };
      const abort = () => { finish(); send({ t: "cancel", id }); reject(signal?.reason ?? unavailable()); };
      const timer = setTimeout(abort, 120_000).unref();
      pending.set(id, { input, resolve, reject, finish, exports: new Set(), generated });
      signal?.addEventListener("abort", abort, { once: true });
      send({ t: "agent.say", id, ...input });
    });
  };
  sendOnLine = submit;
  return {
    result(frame: { id: string; ok?: boolean; talk?: unknown; message?: unknown; error?: LineError }) {
      const entry = pending.get(frame.id);
      if (!entry) return;
      entry.finish();
      if (frame.ok && typeof frame.talk === "string" && typeof frame.message === "string") {
        entry.resolve({ talk: frame.talk, message: frame.message });
      } else entry.reject(frame.error ? new LineFailure(frame.error.kind, frame.error.say) : unavailable());
      const spool = config.appLine.uploadSpool;
      if (spool) for (const path of entry.exports) {
        try { removeExport(spool, path); }
        catch { console.warn("[app-line] Could not clear a finished export."); }
      }
    },
    async export(input: { ref?: unknown; agent?: unknown }, signal: AbortSignal) {
      if (typeof input.ref !== "string" || typeof input.agent !== "string") fail("not-found", "That file isn't available to send.");
      const ref = input.ref, agent = input.agent;
      const entry = [...pending.values()].find(({ input }) => input.agent === agent && input.files?.includes(ref));
      if (!entry) fail("not-found", "That file isn't part of this message.");
      const result = await (entry.generated?.ref === ref ? entry.generated.prepare(signal) : exportRef(ref, signal));
      entry.exports.add(result.path);
      return result;
    },
    close() {
      if (sendOnLine === submit) sendOnLine = undefined;
      for (const entry of pending.values()) { entry.finish(); entry.reject(unavailable()); }
    },
  };
}
