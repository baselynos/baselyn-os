// The same sentences on the phone and in the owner's browser.
import { messageId } from "./message-send.ts";
import type { ItemView, UndoRefusal, UndoView } from "./messages";

/** What follows the name. The browser shows a contact's own name in a `<bdi>`, so its letters cannot reorder the line. */
export const REMOVED_TAIL = " took back a message";
export const removedLine = (sender?: string) => `${sender ?? "You"}${REMOVED_TAIL}`;
export function undoStatus(undo?: UndoView) {
  switch (undo?.state) {
    case "taking-back": return "Taking back…";
    case "waiting": return "Waiting for their OS";
    case "failed": return "Their OS hasn’t confirmed it.";
  }
}

// The first receipt can arrive after a live update. Waiting and failed can
// replace one another. Neither can return to the first attempt.
const rank = (undo?: UndoView) => undo?.state === "taken-back" ? 3
  : undo?.state === "waiting" || undo?.state === "failed" ? 2 : 1;

export function removedRow(row: ItemView, prior?: ItemView): ItemView {
  if (prior && (!row.removed || rank(prior.undo) > rank(row.undo))) return prior;
  const { seq, id, dir, at, undo } = row;
  return { seq, id, dir, at, kind: "text", removed: true, undo };
}

export const UNDO_SEND = "Undo send";
export const TOO_LATE = "It’s too late to take this back.";
export const UNDO_FAILED = "Couldn’t take it back. Try again.";

export function canUndo(row: ItemView, now: number) {
  return row.dir === "out" && !row.removed && row.undo?.state === "available" &&
    (row.kind === "text" || (row.kind === "share" && row.share?.kind === "file")) &&
    Number.isSafeInteger(row.undo.until) && now < row.undo.until;
}

export function acceptedRemoval(value: unknown, target?: Pick<ItemView, "id" | "seq" | "at">): ItemView | undefined {
  const row = value as ItemView | null;
  if (row?.removed !== true || typeof row.id !== "string" || !messageId.test(row.id) ||
      !Number.isSafeInteger(row.seq) || row.seq < 1 || !Number.isSafeInteger(row.at) || row.at < 1 ||
      (target && (row.id !== target.id || row.seq !== target.seq || row.at !== target.at)) ||
      row.dir !== "out" || row.kind !== "text") return;
  switch (row.undo?.state) {
    case "failed": return isUndoRefusal(row.undo.reason) ? removedRow(row) : undefined;
    case "taking-back": case "waiting": case "taken-back":
      return removedRow(row);
  }
}

export const UNKNOWN_UNDO = "Your OS didn’t get the take-back.";
export const TRY_AGAIN = "Try again";
export const CHECK_UNDO = "Check the chat to see if this was taken back.";
const NO_ROOM = "Your OS couldn’t take it back right now. Try again in a moment.";
const refusals: Record<UndoRefusal, string> = {
  expired: TOO_LATE,
  unsupported: "’s OS can’t take messages back yet.",
  identity: "Check their identity before taking this back.",
  destination: "This chat can’t take messages back right now.",
  queue: NO_ROOM,
  storage: NO_ROOM,
  "wrong-side": UNDO_FAILED,
  restricted: UNDO_FAILED,
  "send-changed": UNDO_FAILED,
};
export const isUndoRefusal = (reason: unknown): reason is UndoRefusal =>
  typeof reason === "string" && Object.hasOwn(refusals, reason);
export const undoRefusal = (reason: UndoRefusal, name: string) =>
  (reason === "unsupported" ? name : "") + refusals[reason];

export const WITHDRAWN = "That message was taken back.";

// Per link, for this page only. Never keep a message body, URL or file here.
// An ID can appear twice in the change list (removal and confirmation).
export class RemovalHistory {
  revision = 0;
  generation = 0;
  minimum = 0;
  private removed = new Map<string, ItemView | undefined>();

  reset() {
    this.revision = this.minimum = 0;
    this.generation++;
  }

  has(id: string) { return this.removed.has(id); }

  observe(revision: number, ids: string[] = []) {
    const delta = revision - this.revision;
    if (delta < 0 || revision < this.minimum) return "stale";
    if (!delta) return "same";
    this.revision = revision;
    for (const id of ids.slice(-delta)) if (!this.has(id)) this.removed.set(id, undefined);
    if (delta > ids.length) {
      this.generation++;
      return "reset";
    }
    return "changed";
  }

  apply(row: ItemView) {
    if (!row.removed && !this.has(row.id)) return row;
    const prior = this.removed.get(row.id);
    // A change ID can arrive before its page. This stand-in is display only.
    // Only the OS's own removed rows participate in the progress comparison.
    if (!row.removed) return prior ?? removedRow({ ...row, undo: { state: row.dir === "out" ? "taking-back" : "taken-back" } });
    const line = removedRow(row, prior);
    this.removed.set(row.id, line);
    return line;
  }
}
