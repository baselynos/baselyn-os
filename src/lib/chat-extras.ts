// What an agent's reply in a Crew chat can carry besides Markdown and MEDIA: lines, as plain lines and plain fenced blocks that read fine anywhere they aren't drawn (Discord, the phone app, an
// export). Pure functions, no React, so `node --test test/chat-extras.test.ts` runs them on their own:
//   • splitChoices: a run of `CHOICE: <answer>` lines at the very end of a reply → buttons under it (src/views/chat-extras.tsx)
//   • splitDrafts: ```draft <title> fenced blocks → cards with a Copy button
//   • livePages: which linked .html files to draw live inside the message
//   • bindSaved / newestReply: after a turn, ids for the rows the page drew, and whether a reply is still the newest
// What the agent writes never becomes markup here: a choice's text and a draft's title and text are plain strings,
// drawn as text by React.

import { withoutPictureLines } from "./chat-steps.ts";

// A line that is a choice, with the list marks and backticks a MEDIA: line may carry (src/views/comms.tsx MEDIA_LINE).
// At most three spaces before it: four or more (or a tab) is an indented code block, not a choice. Never inside a block
// quote ("> CHOICE: …"): quoted text is someone's words being shown, not an answer on offer.
const LEAD = String.raw`^ {0,3}(?:[*-](?: {1,4}|\t)?)*`;
const CHOICE_LINE = new RegExp(`${LEAD}\`?CHOICE:[ \t]*([^\n]*?)\`?[ \t]*$`);
// the start of what may still become one while a reply streams in: "", "- ", "C", "CHO", "- `CHOICE: Bl"…
const CHOICE_START = new RegExp(`${LEAD}\`?(?:C(?:H(?:O(?:I(?:C(?:E(?::[^\n]*)?)?)?)?)?)?)?$`);
const MIN_CHOICES = 2, MAX_CHOICES = 6, MAX_CHOICE = 120;

// What could make what a button shows differ from what it sends, or hide part of it: control characters (and line
// breaks) become a space; format characters (bidi overrides and isolates, zero-width marks), private-use, unassigned
// and surrogate code points, and every default-ignorable one (variation selectors, tag characters, Hangul fillers…)
// are taken out. Then runs of spaces are made one.
const CONTROL = /\p{Cc}/gu;
const HIDDEN = /[\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Default_Ignorable_Code_Point}]/gu;
const tidy = (s: string) => s.normalize("NFC").replace(CONTROL, " ").replace(HIDDEN, "").normalize("NFC").replace(/\s+/g, " ").trim();
/** The plain text a button shows and sends: the same string, with nothing hidden in it. */
export const cleanChoice = (s: string) => tidy(s);
/** What two choices are compared on: two that look the same (compatibility forms, case) are the same choice. */
//  Lower, upper, lower again, then NFKC: "Straße", "STRASSE" and "STRAẞE" (capital sharp s) all fold to "strasse".
const sameKey = (s: string) => tidy(s.normalize("NFKC")).toLowerCase().toUpperCase().toLowerCase().normalize("NFKC");

// ── Fenced blocks ────────────────────────────────────────
// Found first, before anything else in a reply is read: a CHOICE: or MEDIA: line inside a code block or a ```draft
// block (closed or not) is that block's text. A fence can sit inside a container, as Markdown draws it:
//   • a block quote: every line of the block carries the quote's marks ("> "), the fence lines too; the block ends at its
//     closing fence or at the first line with fewer marks (the quote ended, and a fenced block has no lazy lines)
//   • a list item ("- ```"): the block's lines are indented under the item; it ends at its closing fence or at the first
//     non-blank line indented less than the item's text
// Such a fence is `nested`: it hides what's in it like any other, but it's never a draft card (it's drawn where it is).
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const QUOTE_MARK = /^ {0,3}>[ \t]?/;
const LIST_MARK = /^ {0,3}(?:[*+-]|\d{1,9}[.)])[ \t]+/;
/** The line with up to `most` block-quote marks taken off its front, and how many there were. */
function unquote(line: string, most = Infinity) {
  let depth = 0, rest = line, m: RegExpMatchArray | null;
  while (depth < most && (m = rest.match(QUOTE_MARK))) { rest = rest.slice(m[0].length); depth++; }
  return { depth, rest };
}
type Fence = { from: number; to: number; info: string; closed: boolean; nested: boolean }; // line indexes, both fence lines included
function fences(lines: string[]): Fence[] {
  const out: Fence[] = [];
  for (let i = 0; i < lines.length; i++) {
    const q = unquote(lines[i]);
    let body = q.rest, indent = 0, m: RegExpMatchArray | null;
    for (let k = 0; k < 4 && (m = body.match(LIST_MARK)); k++) { indent += m[0].length; body = body.slice(m[0].length); }
    const f = body.match(FENCE);
    if (!f || (f[1][0] === "`" && f[2].includes("`"))) continue;
    const mark = f[1], close = new RegExp(`^ {0,${3 + indent}}${mark[0] === "`" ? "`" : "~"}{${mark.length},}[ \\t]*$`);
    let j = i + 1, closed = false;
    for (; j < lines.length; j++) {
      const l = unquote(lines[j], q.depth);
      if (l.depth < q.depth) break; // the quote ended, and the block with it
      if (indent && l.rest.trim() && l.rest.length - l.rest.trimStart().length < indent && !close.test(l.rest)) break; // the list item ended
      if (close.test(l.rest)) { closed = true; break; }
    }
    const to = closed ? j : j - 1;
    out.push({ from: i, to, info: f[2].trim(), closed, nested: q.depth > 0 || indent > 0 });
    i = to;
  }
  return out;
}
/** For each line of `text`: whether it's part of a fenced block (its fence lines included). */
function fenced(lines: string[]) {
  const inside = lines.map(() => false);
  for (const f of fences(lines)) for (let i = f.from; i <= f.to; i++) inside[i] = true;
  return inside;
}

/** `choices`: 2 to 6 buttons from a run of CHOICE: lines at the very end of `text` (blank lines between them are fine),
 *  outside every fenced block, each 1 to 120 characters once cleaned, none starting with "/" (a chat command), no two
 *  alike. Anything else, one lone line, seven, or a CHOICE: line with words after it, stays ordinary text. While the
 *  reply is still `streaming`, a run at the end (and a last line that may still turn into one) is held back so raw lines
 *  never flash up and get swapped; no buttons until it's done. */
export function splitChoices(text: string, streaming = false): { body: string; choices: string[] } {
  const lines = text.split("\n"), inside = fenced(lines);
  let end = lines.length;
  if (streaming && end && !inside[end - 1] && CHOICE_START.test(lines[end - 1])) end--; // the line being written now
  let start = end, seen = 0;
  for (let i = end - 1; i >= 0; i--) {
    if (inside[i]) break;
    if (!lines[i].trim()) { start = i; continue; }
    if (!CHOICE_LINE.test(lines[i])) break;
    start = i; seen++;
  }
  if (streaming) return { body: seen || end < lines.length ? lines.slice(0, start).join("\n").replace(/\s+$/, "") : text, choices: [] };
  if (seen < MIN_CHOICES || seen > MAX_CHOICES) return { body: text, choices: [] };
  const raw = lines.slice(start).filter((l) => l.trim()).map((l) => l.match(CHOICE_LINE)![1]);
  const choices = raw.map(cleanChoice), keys = choices.map(sameKey);
  if (choices.some((c, i) => !c || c.length > MAX_CHOICE || c.startsWith("/") || keys[i].startsWith("/")) || new Set(keys).size !== keys.length) return { body: text, choices: [] };
  return { body: lines.slice(0, start).join("\n").replace(/\s+$/, ""), choices };
}

export type Part = { kind: "md"; text: string } | { kind: "draft"; title: string; text: string; open: boolean };
/** The reply in order: Markdown, and the ```draft blocks (info word `draft`, then an optional title) as their own parts
 *  with their text exactly as written. A ```draft inside another fenced block is that block's text. An unclosed one
 *  runs to the end (`open`), as Markdown would draw it. */
export function splitDrafts(text: string): Part[] {
  const lines = text.split("\n"), out: Part[] = [];
  let at = 0;
  const md = (to: number) => { const t = lines.slice(at, to).join("\n"); if (t.trim()) out.push({ kind: "md", text: t }); };
  for (const f of fences(lines)) {
    const word = f.info.split(/\s+/)[0] ?? "";
    if (f.nested || word.toLowerCase() !== "draft") continue; // (one in a quote or a list stays where Markdown draws it)
    md(f.from);
    const title = cleanChoice(f.info.slice(word.length)).slice(0, 80);
    out.push({ kind: "draft", title, text: lines.slice(f.from + 1, f.closed ? f.to : lines.length).join("\n"), open: !f.closed });
    at = f.to + 1;
  }
  md(lines.length);
  return out;
}

// ── MEDIA: lines ─────────────────────────────────────────
// A MEDIA line is usually alone on its line and its path may contain spaces (NAS folders like "65 - AI Agents"), so the
// whole line is taken; inline MEDIA:/path mentions (no spaces) are picked up too. Only outside fenced blocks.
const MEDIA_LINE = /^[ \t>*-]*`?MEDIA:(\/[^\n`]+?)`?[ \t]*$/;
const MEDIA_INLINE = /MEDIA:(\/[^\s)"'`<>\]]+)/g;
/** The paths a reply links (MEDIA: lines and mentions outside fenced blocks, in order, once each) and its text with the
 *  MEDIA: lines taken out. The blank lines they leave are tidied only outside fenced blocks: a block's text (a draft's
 *  above all, which Copy gives back) stays exactly as written. */
export function mediaLines(text: string): { clean: string; found: string[] } {
  const lines = text.split("\n"), inside = fenced(lines), found: string[] = [];
  const kept = lines.map((line, i) => {
    if (inside[i]) return { line, fenced: true };
    const m = line.match(MEDIA_LINE);
    if (m) { found.push(m[1].trim()); return { line: "", fenced: false }; } // (its place stays a blank line, as before)
    for (const x of line.matchAll(MEDIA_INLINE)) if (!found.some((f) => f.startsWith(x[1]))) found.push(x[1]);
    return { line, fenced: false };
  });
  const all = [...new Set(found)];
  if (!all.length) return { clean: text, found: [] };
  // at most one empty line in a row, and no blank lines or spaces at either end: outside fenced blocks only
  const out: typeof kept = [];
  for (const k of kept) if (k.fenced || k.line || !out.length || out.at(-1)!.fenced || out.at(-1)!.line) out.push(k);
  while (out.length && !out[0].fenced && !out[0].line.trim()) out.shift();
  while (out.length && !out.at(-1)!.fenced && !out.at(-1)!.line.trim()) out.pop();
  if (out.length && !out[0].fenced) out[0] = { ...out[0], line: out[0].line.trimStart() };
  if (out.length && !out.at(-1)!.fenced) out[out.length - 1] = { ...out.at(-1)!, line: out.at(-1)!.line.trimEnd() };
  return { clean: out.map((k) => k.line).join("\n"), found: all };
}

/** The linked files to draw as live pages: .html / .htm ones. While a reply streams, only those on finished lines (a
 *  path still being written would ask the server about half a name). */
export function livePages(docs: string[], text: string, streaming = false) {
  const done = streaming ? text.slice(0, text.lastIndexOf("\n") + 1) : text;
  return docs.filter((p) => /\.html?$/i.test(p) && (!streaming || done.includes(p)));
}

/** Clamp a height a page reported to the frame's floor and cap (both whole pixels). */
export function fitHeight(reported: unknown, floor: number, cap: number) {
  const n = typeof reported === "number" && Number.isFinite(reported) ? reported : floor;
  return Math.round(Math.max(floor, Math.min(cap, Math.max(floor, n))));
}

/** Following a live page's height (src/preview/parts.tsx FitFrame). A page's own scripts can report as often as they
 *  like, and one whose height depends on its frame's height makes the frame bounce between two sizes. `offer` takes a
 *  height already clamped, and gives back the height to set, or null for no change: a repeat is dropped, and after
 *  `reversals` changes of direction or `changes` changes in all it stops following, settling on the tallest height it
 *  was offered (so nothing is cut off) and ignoring the page from then on. */
export function heightFollower({ reversals = 3, changes = 30 } = {}) {
  let last: number | null = null, dir = 0, turns = 0, made = 0, tallest = 0, done = false;
  return {
    offer(h: number): number | null {
      if (done || !Number.isFinite(h)) return null;
      tallest = Math.max(tallest, h);
      if (h === last) return null;
      if (last !== null) { const d = Math.sign(h - last); if (dir && d !== dir) turns++; dir = d; }
      made++;
      if (turns >= reversals || made >= changes) { done = true; const settle = tallest === last ? null : tallest; last = tallest; return settle; }
      last = h;
      return h;
    },
    get settled() { return done; },
  };
}

// ── After a turn: ids for the rows this page drew ────────
// `own`: an owner's message this page sent (src/views/comms.tsx); `turn`: a reply this page streamed. Those, a steer and
// a line from the OS are the page's own rows; everything else on screen came from the chat's history.
type Row = { role: string; content: string; mid?: number | string | null; steer?: string; failed?: boolean; own?: boolean; turn?: string };
type Saved = Row & { pending?: boolean };
const hasId = (r: Row) => r.mid !== undefined && r.mid !== null && r.mid !== "";
const local = (r: Row) => !!r.own || !!r.turn || !!r.steer || r.role === "system";
// The page's words and Hermes' saved copy of them: the same, or the same once the lines Hermes adds for a picture are off
const sameWords = (page: string, saved: string) => page.trim() === saved.trim() || page.trim() === withoutPictureLines(saved).trim();
const sameRow = (a: Row, b: Row) => a.role === b.role && a.content.trim() === b.content.trim() && String(a.mid ?? "") === String(b.mid ?? "");
// The saved messages from `j` on, matched in order to the rows from `i` on that have no id yet (same role, same words),
// each given its id in `out`; rows only this page has (a line from the OS, a queued or interrupt row, a steer Hermes
// didn't save as its own message) are passed over. Stops at the first that doesn't match, or one still being written.
// Gives back how many saved messages were matched.
function bindRun<T extends Row>(out: T[], i: number, saved: readonly Saved[], j: number) {
  let n = 0;
  for (const s of saved.slice(j)) {
    if (s.pending || !hasId(s) || (s.role !== "user" && s.role !== "assistant")) break;
    const same = (r: T) => !hasId(r) && r.role === s.role && sameWords(r.content, s.content);
    // (a steer Hermes didn't save as a message of its own is passed over too)
    while (i < out.length && (out[i].role === "system" || out[i].steer === "queued" || out[i].steer === "interrupt" || (out[i].steer === "sent" && !same(out[i])))) i++;
    const r = out[i];
    if (!r || !same(r)) break;
    out[i] = { ...r, mid: s.mid, ...savedSteps(r, s) };
    n++;
    i++;
  }
  return n;
}
// A reply this page drew from the stream takes what the history saved once it's bound to its saved copy (server/comms.ts
// messageTurns): its time (from the owner's message to the reply's last row) and, when the steps are the same ones in
// the same order, each step's time, result and state. The stream's start preview is only what went in, and Hermes can
// finish a call with no result preview, so the saved result is the one a step shows. The owner's message takes the files
// the server says the OS took in (server/chat-files.ts), when the history has them.
type Saveds = { seconds?: unknown; files?: unknown; tools?: { name?: unknown; seconds?: unknown; output?: unknown; state?: unknown; pics?: unknown; chat?: unknown }[] };
function savedSteps(r: Row, s: Saved): Saveds {
  const mine = r as Saveds, theirs = s as Saveds, out: Saveds = {};
  if (typeof theirs.seconds === "number") out.seconds = theirs.seconds;
  if (Array.isArray(theirs.files) && theirs.files.length) out.files = theirs.files;
  const a = mine.tools, b = theirs.tools;
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((t, k) => t?.name === b[k]?.name))
    out.tools = a.map((t, k) => {
      const saved = b[k], next = { ...t };
      if (typeof saved.seconds === "number") next.seconds = saved.seconds;
      if (typeof saved.output === "string") next.output = saved.output;
      if (saved.state === "done" || saved.state === "failed") next.state = saved.state;
      // its pictures as the server read them from the whole result (the stream's preview is clipped, or missing)
      if (saved.pics && typeof saved.pics === "object") next.pics = saved.pics;
      if (typeof saved.chat === "string") next.chat = saved.chat;
      return next;
    });
  return out;
}
/** The history read once a turn has ended (src/views/comms.tsx) has one job: give the rows this page drew for that turn
 *  (the owner's message, the reply) their message ids, so a reply's CHOICE: buttons can bind to it and a tap counts as
 *  picked only once the owner's message is really saved after it. It never replaces the transcript: nothing is added,
 *  removed or reworded, so rows only this page has (a steer, a failure or Stop line) stay. The saved messages after the
 *  newest one the screen already has an id for are matched, in order, to the rows without an id after that point (same
 *  role, same words); queued and interrupt rows are passed over (not sent yet), and so is a steer that doesn't match.
 *  The first that doesn't match ends it. Gives back the same list when nothing changed. */
export function bindSaved<T extends Row>(cur: T[], saved: readonly Saved[]): T[] {
  const known = new Set(cur.filter(hasId).map((r) => String(r.mid)));
  let from = -1;
  for (let j = saved.length - 1; j >= 0; j--) if (hasId(saved[j]) && known.has(String(saved[j].mid))) { from = j; break; }
  let at = -1;
  for (let i = cur.length - 1; i >= 0; i--) if (hasId(cur[i])) { at = i; break; }
  const out = [...cur];
  return bindRun(out, at + 1, saved, from + 1) ? out : cur;
}

/** The chat's history, landing after this page has drawn something of its own in that chat since it asked (src/views/
 *  comms.tsx: a reply it's streaming there, or one that has finished meanwhile; the chat opened again just before its
 *  queued message went, or a message sent while the chat was still loading). The page's own rows (`own`, `turn`, a
 *  steer, a line from the OS) are never reworded or dropped; the history replaces only the history in front of them
 *  and gives ids to the rows the page drew. Nothing lost, nothing doubled.
 *  Where the page's own rows start in the history: at the first row on screen whose id the history has (everything
 *  saved before it goes in front, in place of what the screen had there). With no such row, at the newest saved owner's
 *  message with the words of the page's first message, but only when everything Hermes saved after it is what the page
 *  drew after it, in order (the reply still being written may be half saved): the same words asked in an older turn,
 *  or a message with nothing saved after it, can't be told from this one, so it stays unbound and everything saved goes
 *  in front of the page's rows. Gives back the same list when nothing changed. */
export function mergeSaved<T extends Row>(cur: T[], saved: readonly Saved[]): T[] {
  if (!saved.length) return cur;
  const strip = ({ pending, ...r }: Saved) => r as T;
  const where = new Map<string, number>();
  saved.forEach((s, j) => { if (hasId(s)) where.set(String(s.mid), j); });
  const ci = cur.findIndex((r) => hasId(r) && where.has(String(r.mid)));
  if (ci >= 0) {
    const head = saved.slice(0, where.get(String(cur[ci].mid))).filter((s) => !s.pending).map(strip);
    const front = cur.slice(0, ci), kept = front.filter(local);
    const same = !kept.length && front.length === head.length && front.every((r, x) => sameRow(r, head[x]));
    const out = bindSaved(same ? cur : [...head, ...kept, ...cur.slice(ci)], saved);
    // The page ends on a saved message and the history goes on after it (an answer saved once the run had ended, or
    // the chat moved on somewhere else): those follow, up to one still being written. A page that ends on a row of its
    // own (a reply it's writing, a failure or Stop line, a steer) is left as it is: what's saved after may be that row.
    const end = out.at(-1), j = end && hasId(end) ? where.get(String(end.mid)) : undefined;
    if (j === undefined) return out;
    const more: T[] = [];
    for (const s of saved.slice(j + 1)) { if (s.pending) break; more.push(strip(s)); }
    return more.length ? [...out, ...more] : out;
  }
  let h = 0;
  while (h < cur.length && !local(cur[h])) h++;
  const mine = cur.slice(h);
  const pi = mine.findIndex((r) => r.role === "user" && !r.steer);
  let k = -1;
  if (pi >= 0) for (let j = saved.length - 1; j >= 0; j--) if (saved[j].role === "user" && sameWords(mine[pi].content, saved[j].content)) { k = j; break; }
  // this turn's own message only when Hermes saved something after it, all of it the page's rows (or still being written)
  if (k >= 0) {
    const n = k + 1 < saved.length ? bindRun([...mine.slice(pi)], 0, saved, k) : 0;
    if (n < 1 || !saved.slice(k + n).every((s) => s.pending) || k + 1 >= saved.length) k = -1;
  }
  const head = (k < 0 ? saved : saved.slice(0, k)).filter((s) => !s.pending).map(strip);
  const next = [...head, ...mine];
  if (k >= 0) bindRun(next, head.length, saved, k);
  return next.length === cur.length && next.every((r, x) => sameRow(r, cur[x])) ? cur : next;
}

/** Whether the reply at `i` is still the newest message in the chat's history, as far as this page knows: nothing after
 *  it has an id (nothing saved after it), and what this page drew after it is only an answer that never got a reply (an
 *  owner's message with no id, then a failure or Stop line). An answer still waiting, or a reply this page streamed that
 *  hasn't got its id yet, means the chat may have moved on. */
export function newestReply(list: readonly Row[], i: number) {
  const after = list.slice(i + 1).filter((r) => r.role !== "system");
  if (after.some(hasId)) return false;
  if (after.some((r) => r.role === "assistant" && !r.failed)) return false;
  return !after.length || after.at(-1)!.role === "assistant";
}

// A fenced code block's language, as marked put it on the block (class "language-…", after the Markdown sanitizer in
// src/components/ui.tsx, which keeps nothing else): the name its header strip shows, in plain words ("bash", "json",
// "python"…), and the highlight.js language it's coloured as (src/preview/highlight.ts knows which it can do). Short
// forms read as the language they stand for; a name with anything odd in it shows nothing and isn't coloured. The name
// is drawn as text, never markup.
const FENCE_NAMES: Record<string, string> = {
  js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript", node: "javascript",
  ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript",
  py: "python", python3: "python", sh: "bash", shell: "bash", zsh: "bash", console: "bash", terminal: "bash",
  yml: "yaml", md: "markdown", htm: "html", xhtml: "html", svg: "xml", patch: "diff", jsonc: "json", json5: "json",
};
const FENCE_COLOUR: Record<string, string> = { html: "xml" };
export function fenceLanguage(className: string | null | undefined): { name: string; colour: string } | null {
  const m = /^language-([a-z][a-z0-9+#-]{0,19})$/i.exec((className ?? "").trim());
  if (!m) return null;
  // own entries only: a fence named "constructor" or "toString" is that word, never something every object inherits
  const word = m[1].toLowerCase();
  const name = Object.hasOwn(FENCE_NAMES, word) ? FENCE_NAMES[word] : word;
  return { name, colour: Object.hasOwn(FENCE_COLOUR, name) ? FENCE_COLOUR[name] : name };
}
