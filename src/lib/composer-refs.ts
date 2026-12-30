// Inline file/image name references in the chat composer:
// when a file or photo is attached while typing, its [name] drops right at the
// cursor so the message can talk about each picture in order.

export type TextSelection = { start: number; end: number };

const NO_SPACE_BEFORE = /[\s(\[{'"`\u2018\u201c]$/;
const NO_SPACE_AFTER = /^[\s.,!?;:)\]}'"`\u2019\u201d]/;

/** Format one attachment's inline reference token. */
export function fileRefToken(name: string): string {
  const clean = name.trim().replace(/[\r\n]+/g, " ");
  return clean ? `[${clean}]` : "";
}

/** Insert one or more attachment names at `selection`, keeping spacing tidy on both sides. */
export function insertFileRefs(
  text: string,
  selection: TextSelection | null | undefined,
  names: string[],
): { text: string; cursor: number } {
  const tokens = names.map(fileRefToken).filter(Boolean);
  if (!tokens.length) {
    const pos = selection ? Math.max(0, Math.min(text.length, selection.end)) : text.length;
    return { text, cursor: pos };
  }
  const len = text.length;
  const start = selection ? Math.max(0, Math.min(len, selection.start)) : len;
  const end = selection ? Math.max(start, Math.min(len, selection.end)) : len;
  const before = text.slice(0, start);
  const after = text.slice(end);
  const joined = tokens.join(" ");
  const lead = before.length > 0 && !NO_SPACE_BEFORE.test(before) ? " " : "";
  const trail = after.length === 0 || !NO_SPACE_AFTER.test(after) ? " " : "";
  const inserted = `${lead}${joined}${trail}`;
  const next = `${before}${inserted}${after}`;
  return { text: next, cursor: before.length + inserted.length };
}

/** Remove one occurrence of `[name]` from the draft when its attachment chip is removed. */
export function removeFileRef(text: string, name: string): string {
  const token = fileRefToken(name);
  if (!token) return text;
  const idx = text.indexOf(token);
  if (idx < 0) return text;
  const before = text.slice(0, idx);
  const after = text.slice(idx + token.length);
  // Collapse a single extra space left behind on the same line, never newlines.
  if (before.endsWith(" ") && after.startsWith(" ")) return before + after.slice(1);
  if (before.endsWith(" ") && (after.length === 0 || /^[\n.,!?;:)\]}]/.test(after))) return before.slice(0, -1) + after;
  if ((before.length === 0 || before.endsWith("\n")) && after.startsWith(" ")) return before + after.slice(1);
  return before + after;
}
