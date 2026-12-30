// A range's two markers, kept in the editor as zero-width marks (islandMark): a bookmark's (§17.13.6.2 bookmarkStart,
// §17.13.6.1 bookmarkEnd), a move's (§17.13.5.24–27 moveFrom/moveTo RangeStart/End), an editing permission's (§17.13.7),
// and what keeps such a range whole while its words are edited. Word keeps a bookmark with the words left of it: delete
// words that take in its start or its end, and the bookmark now starts (or ends) where they were; only deleting both
// ends takes it away. The editor does the same, for every such range: a transaction that takes away one half of a range
// whose other half stays puts the half back where the deletion was. No DOM; no import from the rest of the editor.
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Mapping } from "@tiptap/pm/transform";
import type { Node as PmNode } from "@tiptap/pm/model";

/** What a marker is: a bookmark's start (its id and name) or end (its id). */
export function markerOf(xml: string): { start?: boolean; end?: boolean; id: string; name?: string } | null {
  const s = /^<w:bookmarkStart\b[^>]*?\bw:id="([^"]*)"[^>]*?\bw:name="([^"]*)"|^<w:bookmarkStart\b[^>]*?\bw:name="([^"]*)"[^>]*?\bw:id="([^"]*)"/.exec(xml);
  if (s) return { start: true, id: s[1] ?? s[4], name: (s[2] ?? s[3]).replace(/&amp;/g, "&") };
  const e = /^<w:bookmarkEnd\b[^>]*?\bw:id="([^"]*)"/.exec(xml);
  return e ? { end: true, id: e[1] } : null;
}

/** What a range marker is: which kind of range, its id (a bookmark's, a move's, a permission's), start or end. */
export function rangeOf(xml: string): { kind: string; id: string; start: boolean } | null {
  const m = /^<w:(bookmark|moveFromRange|moveToRange|perm)(Start|End)\b[^>]*?\bw:id="([^"]*)"/.exec(xml);
  return m ? { kind: m[1], id: m[3], start: m[2] === "Start" } : null;
}

/** A range's marker: one of the editor's (`own`: it can be put back), or one inside something kept whole (a table of
 *  contents, a content control: its XML holds it, and it stays as long as that does). */
type Half = { node: PmNode; pos: number; own: boolean };
const RANGES = /<w:(bookmark|moveFromRange|moveToRange|perm)(Start|End)\b[^>]*?\bw:id="([^"]*)"/g;
/** Each range's markers in a document, by its kind and id. `islands`: the kept XML the markers stand for. */
function halves(doc: PmNode, islands: Record<string, string>): Map<string, { start?: Half; end?: Half }> {
  const out = new Map<string, { start?: Half; end?: Half }>();
  const put = (k: string, start: boolean, h: Half) => { const e = out.get(k) ?? {}; e[start ? "start" : "end"] = h; out.set(k, e); };
  doc.descendants((n, pos) => {
    const xml = String(n.attrs.xml || (typeof n.attrs.id === "string" ? islands[n.attrs.id] : "") || "");
    if (n.type.name === "islandMark") { const m = rangeOf(xml); if (m) put(`${m.kind}:${m.id}`, m.start, { node: n, pos, own: true }); return false; }
    if ((n.type.name === "island" || n.type.name === "islandBlock" || n.type.name === "toc") && xml) for (const x of xml.matchAll(RANGES)) put(`${x[1]}:${x[3]}`, x[2] === "Start", { node: n, pos, own: false });
    return !n.isLeaf;
  });
  return out;
}
const REVISIONS = new Set(["insertion", "deletion", "formatChange"]);

/** A move's range markers whose move has nothing tracked left (its content all decided, or taken out untracked): where
 *  they are, last first. The writer leaves them out of the file (docx-write.ts deadMove), so the editor drops them too
 *  (this plugin, and stories.ts decision for a decision made without the editor's plugins). */
export function deadMoveMarkers(doc: PmNode, islands: Record<string, string>): { pos: number; size: number }[] {
  const live = new Set<string>(), names = new Map<string, string>(), found: { pos: number; size: number; id: string }[] = [];
  doc.descendants((n, pos) => {
    for (const m of n.marks) if ((m.type.name === "insertion" || m.type.name === "deletion") && m.attrs.move) live.add(String(m.attrs.move));
    for (const k of ["pIns", "pDel"]) if (n.attrs?.[k]?.move) live.add(String(n.attrs[k].move));
    if (n.type.name !== "islandMark") return true;
    const x = String(n.attrs.xml || islands[n.attrs.id] || ""), m = /^<w:move(?:From|To)Range(Start|End)\b[^>]*?\bw:id="([^"]+)"/.exec(x);
    if (m) { found.push({ pos, size: n.nodeSize, id: m[2] }); const name = m[1] === "Start" ? /\bw:name="([^"]+)"/.exec(x)?.[1] : undefined; if (name) names.set(m[2], name); }
    return false;
  });
  return found.filter((f) => { const name = names.get(f.id); return !!name && !live.has(name); }).reverse();
}

/** The plugin: after every edit, a range that lost one marker gets it back where the words it marked now begin (a lost
 *  start) or end (a lost end). */
export const keepBookmarksKey = new PluginKey("docKeepBookmarks");
export function keepBookmarks(islands: () => Record<string, string>) {
  return new Plugin({
    key: keepBookmarksKey,
    appendTransaction(trs: readonly Transaction[], before: EditorState, after: EditorState) {
      if (!trs.some((t) => t.docChanged)) return null;
      const isl = islands(), was = halves(before.doc, isl);
      const now = halves(after.doc, isl), mapping = new Mapping();
      for (const t of trs) mapping.appendMapping(t.mapping);
      const tr = after.tr, orphans: number[] = [];
      for (const [id, w] of was) {
        const n = now.get(id);
        if (!w.start || !w.end || !n || (!!n.start === !!n.end)) continue;
        const lost = n.start ? w.end : w.start, other = (n.start ?? n.end)!;
        // a half inside something kept whole went with it: the other goes too, as the save leaves it out (a half alone
        // is no range)
        if (!lost.own) { if (other.own) orphans.push(other.pos); continue; }
        // where the deletion was (words typed over it fall inside the bookmark), kept on the right side of the half left
        let pos = tr.mapping.map(mapping.map(lost.pos, n.start ? 1 : -1));
        const there = tr.mapping.map(other.pos, n.start ? 1 : -1);
        pos = n.start ? Math.max(pos, there + other.node.nodeSize) : Math.min(pos, there);
        let $p = tr.doc.resolve(pos);
        if (!$p.parent.inlineContent) { const near = TextSelection.findFrom($p, n.start ? -1 : 1, true); if (!near) continue; $p = near.$from; }
        if (!$p.parent.canReplaceWith($p.index(), $p.index(), lost.node.type)) continue;
        tr.insert($p.pos, lost.node.mark(lost.node.marks.filter((m) => !REVISIONS.has(m.type.name))));
      }
      // (where they are now: what was put back above moved them)
      for (const p of orphans.map((o) => tr.mapping.map(o)).sort((a, b) => b - a)) if (tr.doc.nodeAt(p)?.type.name === "islandMark") tr.delete(p, p + 1);
      // and a move that has nothing tracked left loses its range markers
      for (const f of deadMoveMarkers(tr.doc, isl)) tr.delete(f.pos, f.pos + f.size);
      return tr.docChanged ? tr : null;
    },
  });
}
