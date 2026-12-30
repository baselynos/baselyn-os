import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Copy, Undo2 } from "lucide-react";
import { received } from "../studio/skin";
import { copyText, Menu } from "../components/ui";
import { closeMenu, type MenuItem } from "../components/ContextMenu";
import { api, ApiError } from "../lib/api";
import { isDemo } from "../lib/demo-mode";
import { toast, useStore } from "../lib/store";
import type { ItemView, PersonView } from "../lib/messages";
import { messagesOff, removalHistory } from "../lib/messages-data";
import { needsSignIn, operationId, OWNER_SIGN_IN } from "../lib/messages-album-browser";
import { acceptedRemoval, canUndo, CHECK_UNDO, isUndoRefusal, type RemovalHistory, TOO_LATE, undoRefusal, UNDO_FAILED, UNDO_SEND, UNKNOWN_UNDO } from "../lib/message-undo";

// Keep only the operation and status across navigation in this page. Reload
// starts from the current thread. Only an explicit retry of a missing receipt resubmits.
type Attempt = { operation: string; busy: false | "send" | "lookup" | "retry"; access?: boolean; unknown?: boolean };
const operations = new WeakMap<RemovalHistory, Map<string, Attempt>>();
const subs = new Set<() => void>();
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

export function useUndo(row: ItemView, person: PersonView, accepted: (row: ItemView) => void) {
  const history = removalHistory(person.id);
  const msg = row.id;
  const attempt = useSyncExternalStore(subscribe, () => operations.get(history)?.get(msg));
  const [problem, setProblem] = useState("");
  const latest = useRef({ row, person });
  useLayoutEffect(() => { latest.current = { row, person }; }, [row, person]);
  useLayoutEffect(() => () => {
    if (history.has(msg)) operations.get(history)?.delete(msg);
  }, [history, msg]);

  const act = async (action: "send" | "lookup" | "retry" = "send") => {
    if (history.has(msg)) return;
    if (isDemo() || messagesOff()) return setProblem(UNDO_FAILED);
    const current = latest.current.row, who = latest.current.person;
    const name = who.name || "Someone";
    let held = operations.get(history);
    if (!held) operations.set(history, held = new Map());
    const prior = held.get(msg);
    if (prior?.busy || action !== (prior ? prior.unknown ? "retry" : "lookup" : "send")) return;
    const lookup = action === "lookup";
    // A deliberate retry goes back to the OS, which checks the deadline again.
    if (!prior) {
      if (current.undo?.state === "failed") return setProblem(undoRefusal(current.undo.reason, name));
      if (who.unconfirmed || who.mismatch || who.state === "keyChanged") return setProblem(undoRefusal("identity", name));
      if (who.state !== "active") return setProblem(undoRefusal("destination", name));
      if (current.undo?.state !== "available" || !navigator.onLine) return setProblem(UNDO_FAILED);
      if (!canUndo(current, Date.now())) return setProblem(TOO_LATE);
    }
    const operation = prior?.operation ?? operationId();
    const update = (next?: Attempt) => {
      if (next) held.set(msg, next);
      else held.delete(msg);
      subs.forEach(f => f());
    };
    const refuse = (words: string) => { setProblem(words); update(); };
    setProblem("");
    update({ ...prior, operation, busy: action });
    const stillCurrent = () => held.get(msg)?.operation === operation && removalHistory(who.id) === history;
    const path = `/os/api/messages/people/${encodeURIComponent(who.id)}/items/${encodeURIComponent(msg)}/undo`;
    try {
      const result = await api<{ status: string; item?: unknown; reason?: unknown }>(path, {
        method: "POST", json: { operation, ...(lookup && { lookup: true }) }, signal: AbortSignal.timeout(12_000),
      });
      if (!stillCurrent()) return;
      if (lookup && result?.status === "unknown") return update({ operation, busy: false, unknown: true });
      const removed = result?.status === "accepted" && acceptedRemoval(result.item, current);
      if (removed) { accepted(removed); update(); return; }
      if (result?.status === "refused" && isUndoRefusal(result.reason)) return refuse(undoRefusal(result.reason, name));
    } catch (error) {
      if (!stillCurrent()) return;
      if (needsSignIn(error)) return lookup ? update({ operation, busy: false, access: true }) : refuse(OWNER_SIGN_IN);
      if (!lookup && error instanceof ApiError) {
        if (error.status === 404 || error.status === 409) return refuse(undoRefusal("destination", name));
        if (error.status === 400 || error.status === 413) return refuse(UNDO_FAILED);
      }
    }
    // Unclear replies and timeouts always return to a read-only check.
    update({ operation, busy: false });
  };
  return {
    act, problem: !attempt ? problem : attempt.busy === "send" ? "" : attempt.access ? OWNER_SIGN_IN : attempt.unknown ? UNKNOWN_UNDO : CHECK_UNDO,
    busy: !!attempt?.busy, retry: attempt?.unknown,
    check: attempt ? () => void act(attempt.unknown ? "retry" : "lookup") : undefined,
    offer: () => !attempt && !person.mismatch && !person.unconfirmed && person.state === "active" && canUndo(row, Date.now()),
  };
}

const copyable = (row: ItemView) => {
  const text = row.kind === "text" ? row.text : row.share?.kind === "file" ? row.share.note || row.share.title : undefined;
  return text && !received(text) ? text : undefined;
};
/** Whether a message has its dots right now. */
export function useMessageMenu(row: ItemView, undo: ReturnType<typeof useUndo>) {
  const words = copyable(row);
  // Without copyable words, the dots only exist for the lifetime of the offer.
  const until = !words && row.undo?.state === "available" ? row.undo.until : undefined;
  const [, expire] = useState(0);
  useEffect(() => {
    if (!until || until <= Date.now()) return;
    const timer = setTimeout(() => expire(until), until - Date.now());
    return () => clearTimeout(timer);
  }, [until]);
  return !!words || undo.offer();
}

/** The dots themselves, while `useMessageMenu` says there's something behind them. */
export function MessageMenu({ row, undo }: { row: ItemView; undo: ReturnType<typeof useUndo> }) {
  const { d } = useStore();
  const anchor = useRef<HTMLSpanElement>(null);
  const words = copyable(row);
  useLayoutEffect(() => {
    const box = anchor.current;
    return () => { if (box?.querySelector('[aria-expanded="true"]')) closeMenu(); };
  }, []);
  const copy = async (value: string) => {
    const ok = await copyText(value);
    toast(d, ok ? "Copied." : "Couldn’t copy it. Select the text and copy it yourself.", !ok);
  };
  const items = () => {
    const label = row.kind === "text" ? "Copy" : row.share?.note ? "Copy caption" : "Copy file name";
    const list: MenuItem[] = [];
    if (words) list.push({ label, icon: <Copy size={14} />, onClick: () => void copy(words) });
    if (undo.offer()) {
      if (list.length) list.push("sep");
      list.push({ label: UNDO_SEND, danger: true, icon: <Undo2 size={14} />, onClick: () => void undo.act() });
    }
    return list.length ? list : null;
  };
  return <span ref={anchor} className="ma-agent-slot">
    <Menu label="More for this message" items={items} align={row.dir === "out" ? "end" : "start"} />
  </span>;
}
