// The document editor's own plugin set, without a page (tiptap runs headless in Node): what tableEditing, the trailing
// paragraph and every other plugin do after a transaction happens here as it does in the browser, so a test that types
// or decides goes through the same normalising the editor does.
import { Editor } from "@tiptap/core";
import { EditorState, type Transaction } from "@tiptap/pm/state";
import type { Node as PmNode } from "@tiptap/pm/model";
import { docExtensions } from "../src/office/doc/extensions.ts";
import type { PNode } from "../src/office/doc/model.ts";
import { trackKey, trackPlugin, type TrackOptions } from "../src/office/doc/track.ts";

let editor: Editor | undefined;
/** The headless editor (made once): its schema and plugins are the browser editor's. */
export const realEditor = () => (editor ??= new Editor({ element: null, extensions: docExtensions(), content: { type: "doc", content: [{ type: "paragraph" }] } }));
/** A document in an editor state with every plugin the editor runs; Track changes as `track` says (its own plugin, as
 *  the editor's Tracking extension makes it), else off. One schema for every state. */
export function realState(doc: PNode | PmNode, track?: TrackOptions): EditorState {
  const e = realEditor();
  const json = "toJSON" in doc && typeof (doc as PmNode).toJSON === "function" ? (doc as PmNode).toJSON() : doc;
  const plugins = track ? e.extensionManager.plugins.map((p) => (p.spec.key === trackKey ? trackPlugin(track) : p)) : e.extensionManager.plugins;
  return EditorState.create({ schema: e.schema, doc: e.schema.nodeFromJSON(json), plugins });
}
/** A transaction applied as the editor applies it (its plugins append what they do). */
export const run = (st: EditorState, tr: Transaction) => st.applyTransaction(tr).state;
/** Words typed at a place, as typing puts them in. */
export const typeAt = (st: EditorState, pos: number, text: string) => run(st, st.tr.insertText(text, pos));
/** The place just inside the first text that reads `words`. */
export function posOf(doc: PmNode, words: string): number {
  let at = -1;
  doc.descendants((n, pos) => { if (at < 0 && n.isText && n.text!.includes(words)) at = pos + n.text!.indexOf(words); return at < 0; });
  if (at < 0) throw new Error(`no "${words}" in the document`);
  return at;
}
