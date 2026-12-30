// What dictated words do in the text, with no DOM: the spoken commands ("new paragraph", "new line"), the space a
// piece needs before it, and putting a piece in at the cursor (replacing what's selected) the way typing does, so
// with Track Changes on it's an insertion signed with the owner's name (track.ts records it like typing).
import { Slice } from "@tiptap/pm/model";
import { Selection, type EditorState, type TextSelection, type Transaction } from "@tiptap/pm/state";
import { oneContainer, placeName, plainMarks, reversibly, tableAt, trackAuthor, trackKey, tracking, untrackable } from "./track.ts";
import { replaceRows, rowsRange } from "./rows.ts";
import { acceptedBefore } from "./accepted.ts";

export type Piece = { text: string } | { cmd: "para" | "line" };

// a command is said on its own: "…the end. New paragraph. Next…", with whatever punctuation Whisper put around it
const COMMAND = /(^|[\s.,;:!?]+)(new paragraph|new line)(?=$|[\s.,;:!?]+)[.,;:!?]*/gi;

/** A piece of dictation as text and the commands said in it. */
export function dictationPieces(said: string): Piece[] {
  const out: Piece[] = [];
  let at = 0;
  for (const m of said.matchAll(COMMAND)) {
    const before = said.slice(at, m.index! + m[1].length).trim();
    if (before) out.push({ text: before });
    out.push({ cmd: /paragraph/i.test(m[2]) ? "para" : "line" });
    at = m.index! + m[0].length;
  }
  const rest = said.slice(at).trim();
  if (rest) out.push({ text: rest });
  return out;
}

/** The text as it goes in after what's before the cursor: a space first unless it starts a line, follows a space or
 *  is punctuation; a capital first when it starts a paragraph, a line or a sentence. */
export function spaced(before: string, text: string): string {
  const starts = !before.trim() || /\n\s*$/.test(before) || /[.!?]["'’”)]?\s*$/.test(before);
  // the first letter, whatever its alphabet ("école" → "École", "привет" → "Привет"), and only that
  const t = starts ? text.replace(/^([^\p{L}\p{N}]*)(\p{Ll})/u, (_, lead: string, c: string) => lead + c.toUpperCase()) : text;
  if (!before || /\s$/.test(before) || /^[\s.,;:!?)\]'’”]/.test(t)) return t;
  return ` ${t}`;
}

/** Where a take goes: the cursor (or selection) when the mic was pressed, followed through every edit made since (the
 *  owner's own typing, other pieces, Track Changes' own steps), so a piece that comes back late lands where it was
 *  said, never in whatever is selected by then. A selection's edges hold on to it from inside: words typed just before
 *  or just after it meanwhile stay outside it, and a late piece replaces only what was selected. */
export class TakePoint {
  from: number; to: number;
  constructor(from: number, to: number) { this.from = from; this.to = to; }
  map(tr: Transaction) {
    const range = this.to > this.from;
    this.from = tr.mapping.map(this.from, 1);
    this.to = Math.max(this.from, tr.mapping.map(this.to, range ? -1 : 1));
  }
}

/** Puts one piece of dictation in at the take's point, one transaction per step (each from the editor's state after the
 *  last, so Track Changes has recorded it, and the point has followed it: `dispatch` maps the point through every
 *  transaction it applies). The selection is left where the owner put it. False when nothing was said; throws (a
 *  plain sentence) when Track changes is on and the point is where a change can't be marked. */
export function dictate(state: () => EditorState, point: TakePoint, said: string, send: (tr: Transaction) => void): boolean {
  const pieces = dictationPieces(said);
  if (!pieces.length) return false;
  if (!tracking(state())) { put(state, point, pieces, send); return true; }
  // with Track changes on, the words go in only if it could put them back exactly: tried on a copy first (track.ts
  // reversibly), the take's point followed through the trial as the editor follows it, then put back
  const was = { from: point.from, to: point.to };
  reversibly(state, send, (state, send) => put(state, point, pieces, send), NOT_REVERSIBLE, { follow: (t) => point.map(t), reset: () => { point.from = was.from; point.to = was.to; } });
  return true;
}
/** What dictation that Track changes couldn't put back says. */
export const NOT_REVERSIBLE = "Dictation didn't go in: Track changes couldn't have put it back exactly, so nothing was changed. Dictate somewhere else, or turn Track changes off.";
function put(state: () => EditorState, point: TakePoint, pieces: Piece[], send: (tr: Transaction) => void) {
  // the owner's selection stays theirs: Track Changes records the words without moving it to them. Each step replaces
  // from..to; the point goes just past what it put in (collapsed at `to` first, so it follows the step to the end of
  // the new words), where the next piece follows on.
  let to = 0;
  const dispatch = (tr: Transaction) => { point.from = point.to = to; send(tr.setMeta(trackKey, { keepSelection: true })); };
  for (const p of pieces) {
    // across a table's edge: whole rows go first, as Word's selection takes them, and the words with them (deleted, with
    // Track changes on), then the words go in where they were (rows.ts)
    {
      const st0 = state(), size0 = st0.doc.content.size, f0 = Math.min(point.from, size0), rows = rowsRange(st0.doc, f0, Math.min(Math.max(point.to, f0), size0));
      if (rows) { const tr = st0.tr, at = replaceRows(tr, rows, Slice.empty, trackAuthor(st0)); to = at; send(tr.setMeta(trackKey, { ...tr.getMeta(trackKey), keepSelection: true })); point.from = point.to = at; }
    }
    const st = state();
    // the point, inside a paragraph (if what it was in is gone, the nearest place that takes text)
    const size = st.doc.content.size;
    let from = Math.min(point.from, size);
    to = Math.min(Math.max(point.to, from), size);
    // (a selection over several paragraphs is replaced as typing replaces it: they join, tracked when Track Changes is on)
    const $from = st.doc.resolve(from);
    if (!$from.parent.isTextblock || !st.doc.resolve(to).parent.isTextblock) {
      const near = Selection.near(st.doc.resolve(from)) as TextSelection;
      from = to = near.$from.pos;
      point.from = point.to = from;
    }
    const $at = st.doc.resolve(from);
    // with Track changes on, the words are a tracked insertion: not where one can't be marked (a code block)
    const no = tracking(st) ? untrackable(st.doc, from, to) : null;
    if (no) throw new Error(`Dictation can't go into ${placeName(no)} while Track changes is on: tracked changes can't be marked there. Dictate outside it, or turn Track changes off.`);
    // nor replace words across a list's, a quote's or a table cell's edge (the blocks around them would change shape)
    if (tracking(st) && !oneContainer(st.doc, from, to)) throw new Error("Dictation can't replace words across the edge of a list, a quote or a table cell while Track changes is on: it couldn't put them back exactly. Select less, or turn Track changes off.");
    // (from outside a table into its cells, or out of them, other than across whole rows: it would take more of the
    // table than was selected)
    if (tableAt(st.doc.resolve(from)) !== tableAt(st.doc.resolve(to))) throw new Error("Dictation can't replace words from outside a table into its cells, or out of them: it would take more of the table than was selected. Select the words outside the table, or inside one cell.");
    if ("cmd" in p) {
      const br = st.schema.nodes.hardBreak;
      if (p.cmd === "line") { if (br) dispatch(st.tr.replaceWith(from, to, br.create())); continue; }
      // a new paragraph (a new item, in a list), as Enter makes one
      const tr = from < to ? st.tr.delete(from, to) : st.tr;
      const at = tr.mapping.map(from), $p = tr.doc.resolve(at);
      dispatch(tr.split(at, $p.depth >= 2 && $p.node(-1).type.name === "listItem" ? 2 : 1));
      continue;
    }
    // typing replaces the selection and keeps the formatting at the cursor; so does this, at the take's point, spaced
    // and capitalised from the words before it as they read accepted (words marked deleted don't count). The words
    // never take a tracked change's mark from the text around them: inside a deleted word they'd be deleted too;
    // with Track changes on, the recorder marks them as the owner's insertion
    const marks = plainMarks(from === to ? $at.marks() : ($at.marksAcross(st.doc.resolve(to)) ?? $at.marks()));
    dispatch(st.tr.replaceWith(from, to, st.schema.text(spaced(acceptedBefore($at), p.text), marks)));
  }
}

/** After the browser hands over the mic: if that start was called off meanwhile (Stop, Esc, the document closed, the
 *  page left), stop the mic and its meter at once and say so. */
export function calledOff(start: number, now: number, live: boolean, stream: { getTracks(): { stop(): void }[] }, ctx: { close(): Promise<unknown> }): boolean {
  if (start === now && live) return false;
  stream.getTracks().forEach((t) => t.stop());
  ctx.close().catch(() => {});
  return true;
}

/** Whether a finished piece of a take goes to Whisper: only while the take is still the current one (not thrown away
 *  since), and only with sound in it. */
export const worthSending = (take: number, now: number, peak: number, bytes: number) => take === now && peak >= 0.003 && bytes >= 200;

// ── which mics are on, so one that's on is always in view ──
/** A mic that's recording: where it is ("document": the toolbar's, "helper": the helper panel's question box) and
 *  how to stop it (Stop: what was said so far is still written). */
export type LiveMic = { id: number; where: string; stop: () => void };
const LIVE = new Map<number, LiveMic>();
const watchers = new Set<() => void>();
let nextMic = 0;
const tell = () => { for (const f of watchers) f(); };
/** A mic starts recording; the function returned says it stopped. */
export function micOn(where: string, stop: () => void): () => void {
  const id = ++nextMic;
  LIVE.set(id, { id, where, stop });
  tell();
  return () => { if (LIVE.delete(id)) tell(); };
}
/** The mics recording now. */
export const micsLive = (): LiveMic[] => [...LIVE.values()];
/** Told whenever a mic starts or stops. */
export function onMics(f: () => void): () => void { watchers.add(f); return () => { watchers.delete(f); }; }
/** Everything recording in one place (`where`) stops, as Stop stops it: what was said up to then is still written.
 *  The helper panel's mic stops this way the moment the panel is hidden (the Comments tab, folded). */
export function stopMics(where: string): number {
  const mine = micsLive().filter((m) => m.where === where);
  for (const m of mine) m.stop();
  return mine.length;
}
