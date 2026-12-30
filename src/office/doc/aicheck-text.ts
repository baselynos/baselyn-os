// AI check (aicheck.tsx): the words Winston AI reads, where each sentence it scored is in the document now, and the
// highlight that marks the ones that read as written by AI. The highlight is a decoration, never part of the document:
// it isn't saved, exported or tracked. It follows the words through every edit until the next check or Clear, and a
// sentence whose own words change (typed over, reworked, formatted) loses its mark: its score was for the old words.
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node as PmNode } from "@tiptap/pm/model";
import { acceptedChars, goneRow } from "./accepted-text.ts";

import { band } from "../../lib/aicheck-score.ts";
export { band, type Band } from "../../lib/aicheck-score.ts";

/** The document's words as Winston reads them: each text block as it reads with every change accepted (no deleted
 *  words, no pictures, fields or markers), one block a line. */
export function checkText(doc: PmNode): string {
  const lines: string[] = [];
  doc.descendants((node) => {
    if (goneRow(node)) return false; // (a deleted row's words: gone, as accepted)
    if (!node.isTextblock) return;
    const t = acceptedChars(node).replace(/￼/g, "").trim();
    if (t) lines.push(t);
    return false;
  });
  return lines.join("\n");
}

// one character as matching sees it: spaces, line breaks and invisible characters don't count (Winston may space or
// break lines its own way), curly quotes, dashes and the ellipsis read as their plain forms, and case doesn't count
const ZW = /[​-‍⁠﻿￼]/;
function canon(c: string): string {
  if (/\s/.test(c) || ZW.test(c)) return "";
  if (c === "‘" || c === "’" || c === "‛") return "'";
  if (c === "“" || c === "”" || c === "‟") return '"';
  if (c === "‐" || c === "‑" || c === "‒" || c === "–" || c === "—" || c === "−") return "-";
  if (c === "…") return "...";
  return c.toLowerCase();
}
const canonical = (s: string) => s.split("").map(canon).join("");

export type Spot = { from: number; to: number };
/** Where each sentence is in the document now (null: it isn't there any more). Sentences come in reading order, so each
 *  is looked for from where the one before ended, then from the top. Deleted words are never matched. */
export function locate(doc: PmNode, sentences: readonly string[]): (Spot | null)[] {
  let flat = "";
  const at: number[] = []; // flat's characters → their document positions
  doc.descendants((node, pos) => {
    if (goneRow(node)) return false;
    if (!node.isTextblock) return;
    const t = acceptedChars(node);
    for (let i = 0; i < t.length; i++) { const c = canon(t[i]); for (let k = 0; k < c.length; k++) { flat += c[k]; at.push(pos + 1 + i); } }
    return false;
  });
  let from = 0;
  return sentences.map((s) => {
    const q = canonical(s);
    if (!q) return null;
    let i = flat.indexOf(q, from);
    if (i < 0) i = flat.indexOf(q);
    if (i < 0) return null;
    from = i + q.length;
    return { from: at[i], to: at[i + q.length - 1] + 1 };
  });
}

// ── The highlight ──
export type AiMark = Spot & { i: number; score: number };
type Meta = { marks?: AiMark[]; hidden?: boolean };
type St = { deco: DecorationSet; hidden: boolean };
export const aiKey = new PluginKey<St>("docAiCheck");
// where a transaction changed the document, in the document it leaves: words typed, taken out or replaced, and marks
// put on or taken off (a tracked deletion, bold)
function changed(tr: Transaction): Spot[] {
  const out: Spot[] = [];
  tr.steps.forEach((step, i) => {
    const rest = tr.mapping.slice(i + 1);
    let any = false;
    step.getMap().forEach((_a, _b, from, to) => { any = true; out.push({ from: rest.map(from, -1), to: rest.map(to, 1) }); });
    const m = step as unknown as { from?: unknown; to?: unknown };
    if (!any && typeof m.from === "number" && typeof m.to === "number") out.push({ from: rest.map(m.from, -1), to: rest.map(m.to, 1) });
  });
  return out;
}
const hits = (c: Spot, d: Spot) => (c.from < d.to && c.to > d.from) || (c.from === c.to && c.from > d.from && c.from < d.to);
const decorate = (doc: PmNode, marks: AiMark[]) => DecorationSet.create(doc, marks
  .filter((m) => band(m.score) !== "human" && m.from < m.to && m.to <= doc.content.size)
  .map((m) => Decoration.inline(m.from, m.to, { class: `doc-ai doc-ai-${band(m.score)}` }, { ai: m.i })));
/** The highlight's plugin (the editor gets it through AiMarks). */
export const aiMarksPlugin = () => new Plugin({
  key: aiKey,
  state: {
    init: (): St => ({ deco: DecorationSet.empty, hidden: false }),
    apply(tr, old): St {
      const meta = tr.getMeta(aiKey) as Meta | undefined;
      // (hidden, the marks still follow every edit, so they're in the right place when shown again)
      let deco = meta?.marks ? decorate(tr.doc, meta.marks) : old.deco;
      if (!meta?.marks && tr.docChanged && deco !== DecorationSet.empty) {
        deco = deco.map(tr.mapping, tr.doc);
        const edits = changed(tr), gone = deco.find().filter((d) => edits.some((c) => hits(c, d)));
        if (gone.length) deco = deco.remove(gone);
      }
      return { deco, hidden: meta?.hidden ?? old.hidden };
    },
  },
  props: { decorations: (state) => { const st = aiKey.getState(state); return st && !st.hidden ? st.deco : null; } },
});
export const AiMarks = Extension.create({ name: "docAiCheck", addProseMirrorPlugins: () => [aiMarksPlugin()] });
const send = (state: EditorState, dispatch: (tr: Transaction) => void, meta: Meta) => dispatch(state.tr.setMeta(aiKey, meta).setMeta("addToHistory", false));
/** Put the highlight on these sentences (an empty list takes it off). */
export const showMarks = (state: EditorState, dispatch: (tr: Transaction) => void, marks: AiMark[]) => send(state, dispatch, { marks, hidden: false });
/** Hide the highlight, or show it again. */
export const hideMarks = (state: EditorState, dispatch: (tr: Transaction) => void, hidden: boolean) => send(state, dispatch, { hidden });
/** Where a highlighted sentence is now (its words followed through every edit since the check), or null. */
export function markAt(state: EditorState, i: number): Spot | null {
  const found = aiKey.getState(state)?.deco.find(undefined, undefined, (spec) => spec.ai === i) ?? [];
  return found.length ? { from: found[0].from, to: found[0].to } : null;
}
