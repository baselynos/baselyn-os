// Keep this file identical in the OS and app. Only these sentences reach the composer.
const refusalWords = {
  queue: "Try again after their OS picks up your earlier messages.",
  storage: "There isn’t enough room in Messages on your OS.",
  identity: "Check their identity before sending another message.",
  destination: "This chat can’t receive messages right now.",
  "os-unavailable": "Try again when your OS is back.",
  "text-empty": "Write a message before sending.",
  "text-length": "Shorten the message and try again.",
  "send-changed": "Check the chat before sending these words again.",
  "single-only": "This connection can send one file at a time.",
  "album-limit": "Choose up to five files, 24 MB in all.",
  "file-type": "Choose a supported picture, audio file or video up to 24 MB.",
  "file-name": "Give the file a shorter name and try again.",
  "file-read": "Choose the file again to try reading it.",
  "upload-interrupted": "Choose the file again to restart the upload.",
  "upload-busy": "Try again after your OS finishes the other uploads.",
} as const;

export type SendRefusal = keyof typeof refusalWords;
export type SendOutcome<T> = { status: "accepted"; item: T }
  | { status: "refused"; reason: SendRefusal }
  | { status: "uncertain" };

export const refused = (reason: SendRefusal) => ({ status: "refused", reason } as const);
export const isSendRefusal = (value: unknown): value is SendRefusal =>
  typeof value === "string" && Object.hasOwn(refusalWords, value);
export const refusalSentence = (reason: SendRefusal) => refusalWords[reason];
export const CHECKING_SEND = "Checking whether it sent";
export const CHECK_CHAT = "Couldn’t confirm it sent. Check the chat before trying again.";

export const CHECK_AGAIN = "Check again";
export const SEND_ORIGINAL = "Send original message";
export const DONT_SEND = "Don’t send it";
export const START_FRESH = "Start fresh";
export const SEND_SET_ASIDE = "Set aside. If the first try was already on its way, it may still arrive.";
export const SEND_UNKNOWN = "Your OS has no record of this message. Check the chat before sending again.";
export const CHECK_UNAVAILABLE = "This connection can’t check whether the message sent.";
export const DRAFT_UNREADABLE = "Couldn’t read a message you were sending. Check the chat to see if it went.";
export const DRAFT_UNSAVED = "Couldn’t save this draft. Nothing was sent.";
export const DRAFT_NOT_CLEARED = "Couldn’t clear the saved copy of this message. Check the chat before sending again.";

export function readSendOutcome<T>(value: unknown, decodeItem: (item: unknown) => T | undefined): SendOutcome<T> {
  if (value && typeof value === "object" && "status" in value) {
    if (value.status === "refused" && "reason" in value && isSendRefusal(value.reason)) return refused(value.reason);
    if (value.status === "accepted" && "item" in value) {
      const item = decodeItem(value.item);
      if (item) return { status: "accepted", item };
    }
  }
  return { status: "uncertain" };
}

export class MessageSendProblem extends Error {
  readonly reason: SendRefusal;
  constructor(reason: SendRefusal) {
    super(refusalSentence(reason));
    this.reason = reason;
  }
}
export const mediaSendSentence = (error: unknown) =>
  error instanceof MessageSendProblem ? refusalSentence(error.reason) : CHECK_CHAT;

export const messageId = /^[A-Za-z0-9_-]{16,64}$/;
const positiveTime = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 8_640_000_000_000_000;
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

type Mark = { state: "queued" | "sent" | "delivered" | "failed"; waiting?: boolean; sentAt?: number;
  deliveredAt?: number; readAt?: number; openedAt?: number; watchedAt?: number };
function sendMark(value: unknown): Mark | undefined {
  if (!record(value)) return;
  const { state, waiting } = value;
  if (state !== "queued" && state !== "sent" && state !== "delivered" && state !== "failed") return;
  if (waiting !== undefined && typeof waiting !== "boolean") return;
  const mark: Mark = { state, ...(waiting === undefined ? {} : { waiting }) };
  for (const field of ["sentAt", "deliveredAt", "readAt", "openedAt", "watchedAt"] as const) {
    const time = value[field];
    if (time === undefined) continue;
    if (!positiveTime(time)) return;
    mark[field] = time;
  }
  return mark;
}

function textLinks(value: unknown) {
  if (!Array.isArray(value) || value.length > 20) return;
  const links: { url: string; youtube: string | null }[] = [];
  for (const link of value) {
    if (!record(link) || typeof link.url !== "string" ||
        !(link.youtube === null || (typeof link.youtube === "string" && /^[A-Za-z0-9_-]{11}$/.test(link.youtube)))) return;
    try {
      const url = new URL(link.url);
      if (url.protocol !== "http:" && url.protocol !== "https:") return;
    } catch { return; }
    links.push({ url: link.url, youtube: link.youtube });
  }
  return links;
}

/** The typed route returns just the display fields an ordinary text can use. */
export function sentTextRow(value: unknown) {
  if (!record(value)) return;
  const { id, seq, at, text } = value;
  if (value.kind !== "text" || value.dir !== "out" || typeof id !== "string" || !messageId.test(id) ||
      typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 1 || !positiveTime(at) ||
      typeof text !== "string" || !text.trim() || text.length > 8000) return;
  const out = value.out === undefined ? undefined : sendMark(value.out);
  const links = value.links === undefined ? undefined : textLinks(value.links);
  if ((value.out !== undefined && !out) || (value.links !== undefined && !links)) return;
  return { kind: "text" as const, dir: "out" as const, id, seq, at, text, ...(out && { out }), ...(links && { links }) };
}
