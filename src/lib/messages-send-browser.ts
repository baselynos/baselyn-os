import { acceptedRemoval } from "./message-undo";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, ApiError } from "./api";
import { keyIn } from "./secret-shape";
import { draftKey, readDraft, useDraft, writeCheckedDraft } from "./drafts";
import type { ItemView } from "./messages";
import { CHECK_CHAT, CHECK_UNAVAILABLE, CHECKING_SEND, DRAFT_NOT_CLEARED, DRAFT_UNREADABLE, DRAFT_UNSAVED, messageId,
  readSendOutcome, refusalSentence, SEND_SET_ASIDE, SEND_UNKNOWN, sentTextRow } from "./message-send";

type Pending = { operation: string; draft: string };
type Action = "send" | "check" | "retry" | "set-aside" | "reset";
const REQUEST_MS = 12_000;
const running = new Map<string, Promise<void>>();

function readCopy(key: string): Pending | null | undefined {
  try {
    const raw = sessionStorage.getItem(key);
    if (raw === null) return null;
    const saved = JSON.parse(raw);
    if (saved === null) return null;
    if (typeof saved?.operation === "string" && messageId.test(saved.operation) &&
        typeof saved.draft === "string" && saved.draft.trim() && saved.draft.length <= 8000)
      return { operation: saved.operation, draft: saved.draft };
  } catch { /* A read failure is different from a missing operation. */ }
  return undefined;
}

function readPending(key: string) {
  const pending = readCopy(key);
  return pending === undefined ? readCopy(key) : pending;
}

function clearPending(key: string) {
  try {
    sessionStorage.removeItem(key);
    return sessionStorage.getItem(key) === null;
  } catch { return false; }
}

export function useBrowserMessageText(id: string, path: string, accepted: (item: ItemView) => void) {
  const key = draftKey("messages", id), sendKey = key + ":send";
  const [text, setText] = useDraft(key, "", (v) => (keyIn(v) ? undefined : v)); // (a key pasted here is never written to the tab's draft)
  const [pending, setPending] = useState(() => readPending(sendKey));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(pending === undefined ? DRAFT_UNREADABLE : pending ? CHECK_CHAT : "");
  const [retryable, setRetryable] = useState(false);
  const [unsupported, setUnsupported] = useState(false);
  const visit = useRef<object | null>(null);
  const done = useRef(accepted);
  useLayoutEffect(() => { done.current = accepted; }, [accepted]);
  useLayoutEffect(() => { visit.current = {}; return () => { visit.current = null; }; }, [key]);

  const run = useCallback(async (action: Action, draft = "") => {
    const here = visit.current;
    const stillHere = () => !!here && visit.current === here;
    if (!stillHere()) return;
    const inFlight = running.get(key);
    if (inFlight) {
      if (action !== "check") return;
      await inFlight;
      if (!stillHere() || running.has(key)) return;
    }
    let saved = readPending(sendKey);
    if (action === "set-aside" || action === "reset") {
      // A repeat read can recover a valid copy. Start fresh is only for a copy that still can't be read.
      if (action === "reset" && saved !== undefined) {
        setPending(saved);
        setNotice(saved ? CHECK_CHAT : "");
        return;
      }
      if (!clearPending(sendKey)) {
        setNotice(DRAFT_NOT_CLEARED);
        return;
      }
      if (action === "set-aside" && saved && readDraft(key, "") === saved.draft) writeCheckedDraft(key, "");
      setPending(null);
      setNotice(action === "set-aside" ? SEND_SET_ASIDE : "");
      return;
    }
    if (saved === undefined) {
      setPending(undefined);
      setNotice(DRAFT_UNREADABLE);
      return;
    }
    if (action === "send") {
      if (saved || !draft.trim()) return;
      // getRandomValues also works on the existing home-network browser route.
      const operation = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join("");
      saved = { operation, draft };
      if (!writeCheckedDraft(sendKey, saved)) {
        const cleared = clearPending(sendKey);
        setPending(cleared ? null : readPending(sendKey));
        setNotice(cleared ? DRAFT_UNSAVED : DRAFT_NOT_CLEARED);
        return;
      }
    }
    if (!saved) {
      setPending(null);
      return;
    }
    const body = { text: saved.draft.trim(), operation: saved.operation };
    const request = async (lookup: boolean) => {
      if (lookup && stillHere()) setNotice(CHECKING_SEND);
      const signal = AbortSignal.timeout(REQUEST_MS);
      try {
        const reply = await api<unknown>(path + (lookup ? "/text-result" : "/text-once"), { method: "POST", json: body, signal });
        if (lookup && reply && typeof reply === "object" && "status" in reply && reply.status === "unknown")
          return { status: "unknown" } as const;
        return readSendOutcome<ItemView>(reply, value =>
          value && typeof value === "object" && "removed" in value && value.removed
            ? acceptedRemoval(value) : sentTextRow(value));
      } catch (error) {
        if (signal.aborted) return { status: "timeout" } as const;
        if (lookup && error instanceof ApiError && error.status === 404) return { status: "unavailable" } as const;
        return { status: "uncertain" } as const;
      }
    };
    let release!: () => void;
    running.set(key, new Promise<void>(resolve => { release = resolve; }));
    setPending(saved);
    setBusy(true);
    setNotice("");
    setRetryable(false);
    try {
      let result = await request(action === "check");
      if (action !== "check" && result.status === "uncertain" && stillHere()) result = await request(true);
      if (result.status === "accepted" || result.status === "refused") {
        const current = readDraft(key, "");
        // (typed on meanwhile: that draft stays as its own box keeps it, which never saves a key)
        const draftCleared = result.status !== "accepted" || current !== saved.draft || writeCheckedDraft(key, "");
        const cleared = draftCleared && clearPending(sendKey);
        if (!stillHere()) return;
        setPending(cleared ? null : saved);
        setNotice(!cleared ? DRAFT_NOT_CLEARED : result.status === "refused" ? refusalSentence(result.reason) : "");
        if (result.status === "accepted") done.current(result.item);
      } else if (stillHere()) {
        setUnsupported(result.status === "unavailable");
        setRetryable(result.status === "unknown");
        setNotice(result.status === "unknown" ? SEND_UNKNOWN : result.status === "unavailable" ? CHECK_UNAVAILABLE : CHECK_CHAT);
      }
    } finally {
      running.delete(key);
      release();
      if (stillHere()) setBusy(false);
    }
  }, [key, path, sendKey]);

  useEffect(() => {
    if (document.visibilityState === "visible") void run("check");
  }, [run]);
  return { text, setText, busy, pending, notice, retryable, unsupported,
    check: () => void run("check"), retry: () => { if (retryable) void run("retry"); },
    setAside: () => void run("set-aside"), reset: () => void run("reset"), send: () => void run("send", text) };
}
