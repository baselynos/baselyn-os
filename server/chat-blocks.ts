// The blocks the OS puts in front of the owner's message in a Crew chat, and taking them back off wherever a message is
// read (history, the Crew search index, saved transcripts, the export, the phone line). Three kinds, each with its own
// head and end line, at the very start of the message, in any order:
//   [Project brief — from <product>] … [End of project brief]           server/projects.ts brief(): a project chat's first turn
//   [Where we left off — from <product>] … [End of where we left off]   server/project-note.ts: the project's running note
//   [About this chat — from <product>] … [End of chat note]             server/chat-note.ts: what the OS chat window draws
// Pure (no config, no files), so the tests can run it on its own: the caller passes this OS's names (and, for "where we
// left off", the record of what was sent) in.
//   • The chat note comes off only when it is exactly a note this OS writes (the full text of a known version, in this
//     OS's names), then its blank line. Anything that merely looks like one is the owner's text and stays. After the OS
//     is renamed (or the owner's name or pronoun changes) an old note no longer matches and shows in old chats as text:
//     accepted, it's rare and nothing is lost.
//   • The project brief's content varies (it's built from the project record), so it's matched by shape: its head line
//     and its end line each a whole line, at most 30 lines in all, and, where the caller knows the position, only on a
//     chat's first owner message (a chat put into a project later carries it on a later one: the caller says so). The
//     product name is matched loosely: a brief written before the OS was renamed still comes off.
//     A brief anywhere else still comes off when the block right after it is a recorded "where we left off" (below).
//   • "Where we left off" carries a file's text, so it isn't matched by its shape at all: it comes off only when its exact
//     text is one the OS recorded sending to that chat (server/sent-blocks.ts; the caller passes those hashes as `sent`),
//     wherever the chat is filed now. The candidate is its head line through the FIRST whole-line end marker, looked for
//     only in the first LEFT_MAX characters. Every line of the note itself starts with "> " (server/project-note.ts), so
//     nothing the file says can be that end line, or any block's head. A look-alike the owner typed, a block that was
//     never sent to this chat, or one whose record the cap has since dropped stays as text.
//   • A message sent with a picture is stored by Hermes as serialized parts (JSON text: a text part, then image parts);
//     the blocks come off its text part (stripBlocksIn).
//   • Hermes names a chat from its first message, so a title that begins with a block's head words is no title at all
//     (blockTitle).
import { createHash } from "node:crypto";

export const BRIEF_END = "[End of project brief]";
export const NOTE_END = "[End of chat note]";
export const briefHead = (product: string) => `[Project brief — from ${product}]`;
export const noteHead = (product: string) => `[About this chat — from ${product}]`;
export const LEFT_END = "[End of where we left off]";
export const leftHead = (product: string) => `[Where we left off — from ${product}]`;
// The note the OS sends an agent once a secret it asked for is saved or set aside (server/secret-asks.ts): a message of its
// own, never the owner's words. Its first line under the head is the receipt the owner sees in the chat; the request's id
// and how it ended are in its last line, "(Request SEC-…, saved)".
export const SECRET_END = "[End of secret note]";
export const secretHead = (product: string) => `[Secret note — from ${product}]`;
/** The secret note's text: head, the owner's receipt line, the agent's own lines, end. */
export const secretBlock = (product: string, say: string, forAgent: readonly string[]) =>
  [secretHead(product), say, ...forAgent, SECRET_END].join("\n");

export type Names = { product: string; owner: string; pronoun: "he" | "she" | "they" };

/** What the OS records about a "where we left off" block it sent (server/sent-blocks.ts): a hash of its exact text. */
export const blockHash = (block: string) => createHash("sha256").update(block.replace(/\r\n?/g, "\n"), "utf8").digest("hex").slice(0, 32);

// The chat note's wording, by version (server/chat-note.ts NOTE_VERSION picks the one that goes out). Keep every version
// that ever went out: it's how an old chat's note is still known to be the OS's. Every line is true of what
// src/views/comms.tsx draws.
const NOTES: Record<number, (n: Names) => string> = {
  1: ({ product, owner, pronoun }) => {
    const they = pronoun, their = { he: "his", she: "her", they: "their" }[pronoun], theyll = `${they}'ll`;
    return [
      noteHead(product),
      `${owner} reads this in the ${product} chat window, not Discord. It draws Markdown: headings, lists, tables, code blocks with a Copy button. Lead with the answer; use a table to compare, short sections for a long answer, plain words. Don't cut it short like a text message, and don't pad it.`,
      "It also draws these, each on its own line:",
      `- MEDIA:/absolute/path/file : pictures, video and audio play in the message; other files show as a card ${they} can open.`,
      "- MEDIA:/absolute/path/page.html : the page runs live in the message. Good for a chart or a comparison. One self-contained file; outside scripts, fonts and data are blocked. Give the page its own background and text colours; an unstyled page shows black on white.",
      `- CHOICE: <answer> : for ${owner} to pick, end the message with 2 to 6 of these, each short; ${their} tap sends that answer.`,
      `- A block fenced as \`\`\`draft <title> : text ${theyll} copy and send (an email, a post, a text) shows as a card with a Copy button.`,
      "Elsewhere (Discord, the phone) these show as plain text.",
      NOTE_END,
    ].join("\n");
  },
  2: ({ product, owner, pronoun }) => {
    const their = { he: "his", she: "her", they: "their" }[pronoun];
    return [
      noteHead(product),
      `${owner} reads this in the ${product} chat window or the Bruce Works phone app. Lead with the answer in plain words. The OS chat window draws Markdown with headings, lists, tables, and code blocks with Copy. Use a table to compare or short sections for a long answer.`,
      `- CHOICE: <answer> makes buttons in both the OS chat window and the Bruce Works phone app. End the message with 2 to 6 short CHOICE lines. A tap sends ${their} answer as a message.`,
      "In the OS chat window:",
      "- MEDIA:/absolute/path/file on its own line plays pictures, video and audio, or opens other files from a card.",
      "- MEDIA:/absolute/path/page.html runs a live page inside the chat. Use one self-contained file with its own background and text colours. An unstyled page shows black on white. Outside scripts, fonts and data are blocked.",
      "- A block fenced as ```draft <title> makes a card with a Copy button for an email, post or text.",
      NOTE_END,
    ].join("\n");
  },
  3: ({ product, owner, pronoun }) => {
    const their = { he: "his", she: "her", they: "their" }[pronoun];
    return [
      noteHead(product),
      `${owner} reads this in the ${product} chat window or the Baselyn app. Lead with the answer in plain words. The OS chat window draws Markdown with headings, lists, tables, and code blocks with Copy. Use a table to compare or short sections for a long answer.`,
      `- CHOICE: <answer> makes buttons in both the OS chat window and the Baselyn app. End the message with 2 to 6 short CHOICE lines. A tap sends ${their} answer as a message.`,
      "In the OS chat window:",
      "- MEDIA:/absolute/path/file on its own line plays pictures, video and audio, or opens other files from a card.",
      "- MEDIA:/absolute/path/page.html runs a live page inside the chat. Use one self-contained file with its own background and text colours. An unstyled page shows black on white. Outside scripts, fonts and data are blocked.",
      "- A block fenced as ```draft <title> makes a card with a Copy button for an email, post or text.",
      NOTE_END,
    ].join("\n");
  },
};
/** The note of one version, in these names. */
export const noteText = (version: number, names: Names) => (NOTES[version] ?? NOTES[1])(names);
/** Every note this OS has ever written, in these names: the ones that come off a message. */
export const noteTexts = (names: Names) => Object.values(NOTES).map((f) => f(names));

// (up to the FIRST whole-line end marker: an owner who writes that line again in his own words after it keeps them)
const BRIEF = /^\[Project brief — from [^\]\n]{1,80}\]\n(?:(?!\[End of project brief\](?:\n|$))[^\n]*\n){0,28}\[End of project brief\](?:\n+|$)/;

const LEFT_START = "[Where we left off — from ";
export const LEFT_MAX = 12_000;
/** The leading "where we left off" block's exact text (head line through the first whole-line end marker), or null. Only
 *  the first LEFT_MAX characters are ever looked at, whatever the message's length. */
function leftBlock(t: string) {
  if (!t.startsWith(LEFT_START)) return null;
  const window = t.slice(0, LEFT_MAX + 1), end = `\n${LEFT_END}`;
  for (let i = window.indexOf(end); i >= 0; i = window.indexOf(end, i + 1)) {
    const after = i + end.length;
    if (after > LEFT_MAX) return null;
    if (after === t.length || t[after] === "\n") return t.slice(0, after);
  }
  return null;
}

const SECRET_START = "[Secret note — from ", SECRET_MAX = 2_000;
/** The leading secret note's exact text (head line through the first whole-line end marker), or null. */
function secretNote(t: string) {
  if (!t.startsWith(SECRET_START)) return null;
  const end = `\n${SECRET_END}`, i = t.slice(0, SECRET_MAX + 1).indexOf(end);
  if (i < 0) return null;
  const after = i + end.length;
  return after === t.length || t[after] === "\n" ? t.slice(0, after) : null;
}
export type SecretReceipt = { say: string; id: string | null; kind: "saved" | "set aside" };
/** What the owner sees for a secret note: its receipt line, the request it was for, and how it ended. */
export function secretReceipt(block: string): SecretReceipt {
  const lines = block.split("\n"), m = /\(Request (SEC-[0-9A-F]{8}), (saved|set aside)\)/.exec(block);
  return { say: lines[1] ?? "", id: m?.[1] ?? null, kind: m?.[2] === "set aside" ? "set aside" : "saved" };
}

export type StripOpts = {
  /** The full chat notes this OS writes (noteTexts), each matched exactly. None: no note comes off. */
  notes?: readonly string[];
  /** Whether the project brief may come off this message: false where the caller knows it isn't the place for one. */
  brief?: boolean;
  /** The hashes (blockHash) of the "where we left off" blocks the OS sent this chat (server/sent-blocks.ts). None: no
   *  such block comes off. */
  sent?: ReadonlySet<string>;
};

/** The owner's own words, and which of the OS's blocks were in front of them. Line ends come back as "\n". */
export function stripBlocks(text: string, { notes = [], brief = true, sent }: StripOpts = {}): Stripped {
  let t = text.replace(/\r\n?/g, "\n"), hadBrief = false, hadNote = false, hadLeft = false;
  // A secret note is a message of its own: it comes off only when its exact text is one the OS recorded sending this
  // chat, like "where we left off", and then the message is the OS's receipt, never the owner's words.
  const s = sent?.size ? secretNote(t) : null;
  if (s !== null && sent!.has(blockHash(s))) {
    const r = secretReceipt(s);
    return { text: t.slice(s.length).replace(/^\n+/, ""), brief: false, note: false, left: false, secret: r };
  }
  for (let i = 0; i < 3; i++) {
    const b = !hadBrief ? BRIEF.exec(t) : null;
    if (b && brief) { t = t.slice(b[0].length); hadBrief = true; continue; }
    // A brief where the caller doesn't expect one (a chat filed into a project part-way, then taken out again: its brief
    // rode a later message) comes off only together with the recorded "where we left off" block right after it, which
    // is the OS's own proof that this message is one it sent with its blocks in front.
    if (b && !hadLeft && sent?.size) {
      const rest = t.slice(b[0].length), l = leftBlock(rest);
      if (l !== null && sent.has(blockHash(l))) { t = rest.slice(l.length).replace(/^\n+/, ""); hadBrief = hadLeft = true; continue; }
    }
    // (an owner who pastes, byte for byte, a block the OS already sent this same chat in front of a message has it taken
    // off too: accepted, the hash is the only proof kept, and that text was the OS's to begin with)
    const l = !hadLeft && sent?.size ? leftBlock(t) : null;
    if (l !== null && sent!.has(blockHash(l))) { t = t.slice(l.length).replace(/^\n+/, ""); hadLeft = true; continue; }
    const n = hadNote ? undefined : notes.find((x) => t === x || t.startsWith(`${x}\n\n`));
    if (n !== undefined) { t = t.slice(Math.min(t.length, n.length + 2)); hadNote = true; continue; }
    break;
  }
  return { text: t, brief: hadBrief, note: hadNote, left: hadLeft };
}
export type Stripped = { text: string; brief: boolean; note: boolean; left: boolean; secret?: SecretReceipt };

// How Hermes (v0.23.2, hermes_state_messages.py _encode_content) writes a message that isn't plain text, a picture
// message's parts above all, into its database: this sentinel, then the JSON. Its API hands the parts back decoded; only
// the OS's direct readers of state.db (Crew search, the phone line's history) see the stored form.
const STORED_JSON = "\u0000json:";
/** A message as Hermes stored it: plain text, or serialized parts (a JSON list of {type, text?, …}, bare or with Hermes'
 *  sentinel in front). The blocks come off its first text part and the rest is left as it was; `text` is the message in
 *  the form it came in (the sentinel kept). */
export function stripBlocksIn(raw: string, opts: StripOpts = {}): Stripped {
  const parts = serializedParts(raw);
  if (!parts) return stripBlocks(raw, opts);
  const none = { text: raw, brief: false, note: false, left: false };
  const i = parts.findIndex((p) => p.type === "text" && typeof p.text === "string");
  if (i < 0) return none;
  const own = stripBlocks(parts[i].text as string, opts);
  if (!own.brief && !own.note && !own.left && !own.secret) return none;
  const next = parts.map((p, j) => (j === i ? { ...p, text: own.text } : p));
  return { ...own, text: (raw.startsWith(STORED_JSON) ? STORED_JSON : "") + JSON.stringify(next) };
}
/** Serialized parts (as the API gave them back in a string, or as state.db stores them, sentinel first), or null when
 *  the text is anything else. The one place the stored form is read: Crew search and the phone line use it too. */
export function serializedParts(raw: string): { type: string; text?: unknown }[] | null {
  const body = raw.startsWith(STORED_JSON) ? raw.slice(STORED_JSON.length) : raw;
  if (!body.startsWith("[")) return null;
  try {
    const v: unknown = JSON.parse(body);
    if (Array.isArray(v) && v.length && v.every((p) => p && typeof p === "object" && typeof (p as any).type === "string")) return v;
  } catch {}
  return null;
}
/** How a direct reader of state.db selects a message's content: as bytes. node:sqlite on Node 22 (the live server's)
 *  hands back a TEXT value only up to its first NUL, so Hermes' stored parts ("\0json:…", a picture message) read as ""
 *  there: the owner's words vanished from Crew search, the phone's history, and the phone's check that a send already
 *  went through (2026-12-05; Node 26 reads the whole value). The bytes are whole; `storedContent` turns them back. */
export const STORED_CONTENT_SQL = "cast(content as blob) as content";
/** A content column selected with STORED_CONTENT_SQL, as text (null stays null). */
export function storedContent(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return value instanceof Uint8Array ? Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("utf8") : String(value);
}
/** A stored message's words: the text parts of serialized parts, joined by a line; anything else as it is. */
export function storedWords(raw: unknown): string {
  const text = String(raw ?? "");
  const parts = serializedParts(text);
  return parts ? parts.flatMap((p) => (p.type === "text" && typeof p.text === "string" ? [p.text] : [])).join("\n") : text;
}

// "[About this chat — from …", "About this chat — from …", "[Project brief …", "[Where we left off …": what a title made
// from a block starts with
const BLOCK_TITLE = /^\s*(?:\[\s*(?:About this chat|Project brief|Where we left off|Secret note)\b|(?:About this chat|Project brief|Where we left off|Secret note)\s*[—–-]\s*from\b)/i;
/** A chat title Hermes made from one of the OS's blocks: it counts as no title. */
export const blockTitle = (title: unknown) => typeof title === "string" && BLOCK_TITLE.test(title);
