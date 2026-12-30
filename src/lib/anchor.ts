// Script comments are pinned to a passage by what it says, not just where it sits: the quoted text plus a little
// context either side (the W3C Web Annotation text-quote selector), with the last known offsets as a hint.
// Shared by the server (re-anchoring after the file changes on disk) and the editor (live, while typing).

export type Anchor = { quote: string; prefix: string; suffix: string; start: number; end: number };
// ok: the passage is where the comment says. edited: the passage's words changed, but its surroundings pin it.
// orphaned: the passage is gone. The comment keeps its old quote and waits to be reattached.
export type AnchorState = "ok" | "edited" | "orphaned";
export type Placed = { start: number; end: number; state: AnchorState };

const CTX = 32;

export function makeAnchor(text: string, start: number, end: number): Anchor {
  const s = Math.max(0, Math.min(start, end, text.length));
  const e = Math.min(text.length, Math.max(start, end, 0));
  return { quote: text.slice(s, e), prefix: text.slice(Math.max(0, s - CTX), s), suffix: text.slice(e, e + CTX), start: s, end: e };
}

// how many characters of `prefix` match the text just before i / of `suffix` just after i
function backMatch(text: string, i: number, prefix: string) {
  let n = 0;
  while (n < prefix.length && i - n - 1 >= 0 && text[i - n - 1] === prefix[prefix.length - 1 - n]) n++;
  return n;
}
function fwdMatch(text: string, i: number, suffix: string) {
  let n = 0;
  while (n < suffix.length && i + n < text.length && text[i + n] === suffix[n]) n++;
  return n;
}
function occurrences(text: string, needle: string) {
  const out: number[] = [];
  if (!needle) return out;
  for (let i = text.indexOf(needle); i !== -1 && out.length < 500; i = text.indexOf(needle, i + 1)) out.push(i);
  return out;
}

export function resolveAnchor(text: string, a: Anchor): Placed {
  if (!a.quote) return { start: a.start, end: a.start, state: "orphaned" };
  if (text.slice(a.start, a.end) === a.quote) return { start: a.start, end: a.end, state: "ok" };

  // The passage moved: take the occurrence whose surroundings match best, then the one nearest where it was.
  let best = -1, bestScore = -1, bestDist = Infinity;
  for (const i of occurrences(text, a.quote)) {
    const score = backMatch(text, i, a.prefix) + fwdMatch(text, i + a.quote.length, a.suffix);
    const dist = Math.abs(i - a.start);
    if (score > bestScore || (score === bestScore && dist < bestDist)) { best = i; bestScore = score; bestDist = dist; }
  }
  if (best >= 0) return { start: best, end: best + a.quote.length, state: "ok" };

  // The words inside changed: find the text that used to surround it and anchor to whatever sits between.
  // Needs real context on both sides (or a document edge); one side alone can't say where the passage ends.
  const minCtx = 8;
  const startsAtTop = a.prefix === "" && a.start === 0;
  const endsAtBottom = a.suffix === "";
  if ((a.prefix.length < minCtx && !startsAtTop) || (a.suffix.length < minCtx && !endsAtBottom)) {
    return { start: a.start, end: a.start, state: "orphaned" };
  }
  const lefts = startsAtTop ? [0] : occurrences(text, a.prefix).map((i) => i + a.prefix.length);
  const rights = endsAtBottom ? [text.length] : occurrences(text, a.suffix);
  const maxGap = Math.max(a.quote.length * 3, a.quote.length + 200);
  let pick: [number, number] | null = null, pickDist = Infinity;
  for (const l of lefts) {
    for (const r of rights) {
      const gap = r - l;
      if (gap <= 0 || gap > maxGap) continue;
      const dist = Math.abs(l - a.start);
      if (dist < pickDist) { pick = [l, r]; pickDist = dist; }
    }
  }
  if (pick) return { start: pick[0], end: pick[1], state: "edited" };
  return { start: a.start, end: a.start, state: "orphaned" };
}

// One edit in a textarea = one contiguous change. Find it from the before/after text.
export type Change = { at: number; removed: number; inserted: number };
export function diffOne(before: string, after: string): Change | null {
  if (before === after) return null;
  const max = Math.min(before.length, after.length);
  let p = 0;
  while (p < max && before[p] === after[p]) p++;
  let s = 0;
  while (s < max - p && before[before.length - 1 - s] === after[after.length - 1 - s]) s++;
  return { at: p, removed: before.length - p - s, inserted: after.length - p - s };
}

// Carry a passage's range through an edit, so typing around or inside it keeps the comment on it.
// Returns null when the edit deleted the whole passage.
export function mapRange(r: { start: number; end: number }, c: Change): { start: number; end: number } | null {
  const { start: a, end: b } = r;
  const cEnd = c.at + c.removed;
  const d = c.inserted - c.removed;
  if (cEnd <= a) return { start: a + d, end: b + d };                                            // entirely before
  if (c.at >= b) return { start: a, end: b };                                                    // entirely after
  if (c.at <= a && cEnd >= b && c.removed > 0) return null;                                       // swallowed the passage
  if (c.at >= a && cEnd <= b) return { start: a, end: b + d };                                   // inside it
  if (c.at < a) return { start: c.at + c.inserted, end: b + d };                                 // clipped its start
  return { start: a, end: c.at + c.inserted };                                                    // clipped its end
}
