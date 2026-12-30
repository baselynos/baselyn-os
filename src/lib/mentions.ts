// @1, @2… in a Studio prompt name its reference images in the order they're attached (Studio → Images): the owner types @
// in the prompt to pick one, and the server tells the image model which picture each one is (server/studio.ts).
// Shared by the composer and the server, so both read a mention the same way.

// "@2" on its own: not inside a word or an email address ("a@2" isn't one), and not "@23"
const MENTION = /(^|[^\w@])@([1-9])(?![\w@])/g;

/** The reference numbers a prompt names, each once, smallest first. */
export function mentioned(prompt: string): number[] {
  const seen = new Set<number>();
  for (const m of prompt.matchAll(MENTION)) seen.add(Number(m[2]));
  return [...seen].sort((a, b) => a - b);
}

/** Reference k taken away: its own mentions go (with a space beside them), and @(k+1)… move down one, as the strip does. */
export function dropMention(prompt: string, k: number): string {
  return prompt
    .replace(MENTION, (all, before: string, n: string) => (Number(n) === k ? `${before}\u0000` : Number(n) > k ? `${before}@${Number(n) - 1}` : all))
    .replace(/ \u0000|\u0000 ?/g, "");
}

/** The @… being typed at the caret: where its @ is and what's after it so far. null when the caret isn't in one. */
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const m = before.match(/(^|[\s(["'“])@([\w.-]{0,30})$/);
  return m ? { start: caret - m[2].length - 1, query: m[2] } : null;
}

/** Puts "@n" where the text from `start` to `end` was, with a space after it unless one's there; returns the text and the caret. */
export function putMention(text: string, start: number, end: number, n: number): { text: string; caret: number } {
  const lead = start > 0 && !/[\s(["'“]/.test(text[start - 1]) ? " " : "";
  const rest = text.slice(end), tail = /^\s/.test(rest) ? "" : " ";
  const tok = `${lead}@${n}${tail}`;
  return { text: text.slice(0, start) + tok + rest, caret: start + tok.length };
}
