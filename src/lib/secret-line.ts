// A /secret line never becomes chat (shared by the web and the server, so they can't differ). `/secret NAME` typed in a
// Crew chat opens the private box for a key; the same line anywhere else that carries the owner's words to an agent, or
// hidden behind a send word (`/queue /secret …`) or on a later line, is refused before anything is kept or sent.

/** The Crew composer's send words (src/views/comms.tsx runCommand): `/queue then draft the email` and the like. */
export const SEND_WORDS = ["/steer", "/interrupt", "/now", "/queue"] as const;
/** What every box that would carry the owner's words to an agent says when it holds a /secret line. */
export const SECRET_NOT_CHAT = "A secret doesn't go in chat. Nothing was sent. Open the agent's own chat and type /secret to use the private box.";
/** Said in the chat when more than the name was typed after /secret (a pasted value, most likely): never kept. */
export const ON_THE_BOX = "Type the value in the box, not on the command line.";

// Any line break a text can hold; then, on a line, leading spaces and any number of words in front, then /secret followed
// by a space or the line's end, any letter case. A word in front is: a send word (with or without a space after it, so
// `/queue/secret X` is held too), an @name (in Channels and Rooms an @name in front only says who it goes to), or any
// other slash word followed by a space (a slash word the composer doesn't know goes out as plain text, so it can't hide
// a /secret after it). A path is not a line of slash words: `/api/secret returns 404` is ordinary chat. The three kinds
// can't overlap, so the match is one pass over the line (no backtracking that grows with its length).
// Characters with no width (a pasted line can start with one): taken out before the line is looked at.
const UNSEEN = /[\u200b-\u200d\u2060\ufeff]/g;
const LINE_BREAKS = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/;
const SEND = SEND_WORDS.map((w) => w.slice(1)).join("|");
const WORD = `(?:\\/(?:${SEND})(?=[\\s/@]|$)\\s*|@[^\\s/@]+\\s*|\\/(?!(?:${SEND})(?=[\\s/@]|$))[^\\s/@]+\\s+)`;
const HELD = new RegExp(`^\\s*${WORD}*\\/secret(?:\\s|$)`, "i");
const WRAPPERS = new RegExp(`^\\s*${WORD}*?(?=\\/secret(?:\\s|$))`, "i");
const REPLY_PREFIX = /^ *(?:[>＞|`*_#~+-] *|\d+[.)] +)*/;
const REPLY_HELD = new RegExp(`^${WORD}*\\/secret(?:[\\s*\x60]|$)`, "i");

/** True when any line of the text, after leading spaces and any slash words or @names in front, starts with /secret.
 *  Such a text never goes out as chat or into a saved draft: the web boxes and every server entry check it. */
export function holdsSecretLine(text: string): boolean {
  return typeof text === "string" && text.replace(UNSEEN, "").split(LINE_BREAKS).some((line) => HELD.test(line));
}
/** A saved reply or forward may quote a command in Markdown or in a plain block quote. */
export function holdsPrivateReplyLine(text: string): boolean {
  return typeof text === "string" && text.split(LINE_BREAKS).some(line => REPLY_HELD.test(
    line.replace(/\p{Default_Ignorable_Code_Point}/gu, "").replace(/\p{White_Space}/gu, " ").replace(REPLY_PREFIX, ""),
  ));
}
/** `/secret NAME …`: the name is the first word only, made UPPER_SNAKE; `extra` says more followed, which is never kept. */
export function secretCommand(line: string): { name: string; extra: boolean } | null {
  const m = /^\s*\/secret(?:\s+(\S+))?([\s\S]*)$/i.exec(line);
  if (!m) return null;
  return { name: (m[1] ?? "").toUpperCase().replace(/[^A-Z0-9_]/g, "_"), extra: !!m[2].trim() };
}
/** The /secret command in a box that holds one (the first such line, slash words in front of it left out): the name is
 *  its first word; `extra` says anything else was typed (after the name, or on another line), which is never kept. */
export function secretLineCommand(text: string): { name: string; extra: boolean } | null {
  if (typeof text !== "string") return null;
  const lines = text.replace(UNSEEN, "").split(LINE_BREAKS), i = lines.findIndex((line) => HELD.test(line));
  if (i < 0) return null;
  const c = secretCommand(lines[i].replace(WRAPPERS, ""))!;
  return { name: c.name, extra: c.extra || lines.some((line, j) => j !== i && line.trim() !== "") };
}
