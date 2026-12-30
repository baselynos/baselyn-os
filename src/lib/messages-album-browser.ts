import { acceptedRemoval } from "./message-undo";
import { api, ApiError } from "./api";
import { isSendRefusal, messageId, MessageSendProblem, refused, type SendRefusal, type SendOutcome } from "./message-send";
import type { ItemView, PersonView } from "./messages";

const chunk = 65_498;
export const CHECK_ALBUM = "Check the chat to see if this went through.";
export const OWNER_SIGN_IN = "Only the owner's own sign-in opens Messages.";
export const needsSignIn = (error: unknown) => error instanceof ApiError && (error.status === 401 || error.status === 403);

export function albumStop(who: PersonView | undefined, unavailable: boolean): SendRefusal | undefined {
  if (who?.mismatch || who?.unconfirmed || who?.state === "keyChanged") return "identity";
  if (unavailable || who?.state !== "active") return "destination";
  if (!who.albums) return "single-only";
}

type Answer = SendOutcome<ItemView> | { status: "cancelled" | "unfinished" | "access" };
const interrupted = (error: unknown): Answer => needsSignIn(error) ? { status: "access" } : { status: "uncertain" };
type Slot = { transfer: string; offset: number; done: boolean };
type Action = "begin" | "part" | "finish" | "result" | "cancel";
type Reply = { status?: unknown; reason?: unknown; item?: ItemView; slots?: Slot[]; next?: number; done?: boolean };

// randomUUID is unavailable over plain HTTP on a home network.
export function operationId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(bytes, (b, i) => ([4, 6, 8, 10].includes(i) ? "-" : "") + b.toString(16).padStart(2, "0")).join("");
}

async function part(file: File, seq: number) {
  const start = seq * chunk;
  const bytes = new Uint8Array(await file.slice(start, start + chunk).arrayBuffer()
    .catch(() => { throw new MessageSendProblem("file-read"); }));
  if (!bytes.length || bytes.length !== Math.min(chunk, file.size - start)) throw new MessageSendProblem("file-read");
  let raw = "";
  for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(raw);
}

// A job lives only as long as the open composer. Keep the original File objects,
// even if two picks have the same name, size and type. No file data goes into storage.
export function albumUpload(path: string, files: File[], note: string) {
  const input = { operation: operationId(), note, files: files.map(({ name, type: mime, size }) => ({ name, mime, size })) };
  let finishing = false, cancelling = false;
  let request: AbortController | undefined;
  const cancel = () => { cancelling = true; request?.abort(); };

  function receipt(r: Reply): Answer | undefined {
    if (r?.status === "refused" && isSendRefusal(r.reason)) return refused(r.reason);
    if (cancelling && r?.status === "cancelled") return { status: "cancelled" };
    const item = r?.item;
    if (r?.status === "accepted" && item?.removed) {
      const line = acceptedRemoval(item);
      if (line) return { status: "accepted", item: line };
      return { status: "uncertain" };
    }
    if (r?.status === "accepted" && typeof item?.id === "string" && item.kind === "share" && item.share?.kind === "file" &&
        item.dir === "out" && messageId.test(item.id) && Number.isSafeInteger(item.seq) && item.seq > 0 &&
        (item.share.note ?? "") === note && Array.isArray(item.attachments) && item.attachments.length === files.length &&
        item.attachments.every((f, i) => typeof f?.id === "string" && messageId.test(f.id) && f.name === files[i].name &&
          f.size === files[i].size && f.mime === files[i].type)) return { status: "accepted", item };
  }

  async function run(signal: AbortSignal, progress: (line: string) => void, stop: () => SendRefusal | undefined,
    action: "send" | "check" | "resume" = "send"): Promise<Answer> {
    async function call(action: Action, extra = {}) {
      signal.throwIfAborted();
      if (cancelling && action !== "cancel" && action !== "result") throw new Error();
      if (action !== "result" && action !== "cancel") {
        const reason = stop();
        if (reason) throw new MessageSendProblem(reason);
      }
      const json = { ...input, action, ...extra };
      if (new TextEncoder().encode(JSON.stringify(json)).length > 100_000) throw new MessageSendProblem("text-length");
      request = new AbortController();
      if (action === "finish") finishing = true;
      return api<Reply>(path + "/album", { method: "POST", json,
        signal: AbortSignal.any([signal, request.signal, AbortSignal.timeout(30_000)]) });
    }

    let cursor = "begin";
    const retried = new Set<string>();
    async function upload(): Promise<Answer> {
      cursor = "begin";
      const ready = await call("begin");
      const prior = receipt(ready);
      if (prior) return prior;
      if (ready?.status !== "ready" || !Array.isArray(ready.slots) || ready.slots.length !== files.length) throw new Error();
      for (const [i, slot] of ready.slots.entries()) {
        const { offset, done, transfer } = slot, file = files[i];
        if (!Number.isSafeInteger(offset) || offset < 0 || offset > file.size || typeof done !== "boolean" ||
            !messageId.test(transfer) || (offset !== file.size && (done || offset % chunk))) throw new Error();
        if (done) continue;
        progress(`Sending ${i + 1} of ${files.length}`);
        // The last append can be durable before the slot's done flag is.
        const start = offset === file.size ? Math.ceil(offset / chunk) - 1 : offset / chunk;
        for (let seq = start; seq * chunk < file.size; seq++) {
          cursor = i + ":" + seq;
          const r = await call("part", { transfer, seq, data: await part(file, seq) });
          const answer = receipt(r);
          if (answer) return answer;
          if (r?.status !== undefined || r?.next !== seq + 1 || r.done !== ((seq + 1) * chunk >= file.size)) throw new Error();
        }
      }
      const r = await call("finish");
      return receipt(r) ?? { status: "uncertain" };
    }

    // A check only reads the saved result. It never reserves room, appends
    // bytes or finishes: Resume and "Don't send it" are the owner's to choose.
    // If cancellation was interrupted, stick to that choice.
    if (action === "check") {
      try {
        const r = await call("result");
        const answer = receipt(r);
        if (answer) return answer;
        if (r?.status !== "unknown") return { status: "uncertain" };
        if (!cancelling) return { status: "unfinished" };
      } catch (error) {
        return error instanceof MessageSendProblem ? refused(error.reason) : interrupted(error);
      }
    }
    if (action === "resume") finishing = false;
    while (!finishing && !cancelling) {
      try {
        const r = await upload();
        if (r.status !== "uncertain") return r;
      } catch (error) {
        if (signal.aborted) return { status: "uncertain" };
        if (cancelling) break;
        if (needsSignIn(error)) return { status: "access" };
        if (finishing) break;
        if (error instanceof MessageSendProblem) return refused(error.reason);
        // An HTTP refusal needs a correction or restored access. A dropped part
        // instead gets one immediate begin to discover the durable cursor.
        if (error instanceof ApiError) {
          if (error.status === 400 || error.status === 413) return refused("album-limit");
          if (error.status === 404 || error.status === 409) return refused("destination");
          return { status: "uncertain" };
        }
        if (retried.has(cursor)) return { status: "uncertain" };
        retried.add(cursor);
      }
    }
    if (finishing && !cancelling) {
      try {
        const r = await call("result");
        const answer = receipt(r);
        if (answer) return answer;
      } catch (error) { if (!cancelling) return interrupted(error); }
    }
    if (cancelling) {
      try { return receipt(await call("cancel")) ?? { status: "uncertain" }; }
      catch (error) { return interrupted(error); }
    }
    return { status: "uncertain" };
  }
  // Only for a refused operation whose picks are being abandoned. This request
  // must survive closing the composer. If it fails, the OS expires the slots.
  function release() {
    void api(path + "/album", { method: "POST", json: { ...input, action: "cancel" },
      signal: AbortSignal.timeout(30_000) }).catch(() => {});
  }
  return { run, cancel, release, get cancelling() { return cancelling; }, get finishing() { return finishing; } };
}
