// How the OS writes the name of an area, a feature switch or a view: Title Case.
// One rule, shared by the registry's guard test and anything that has to make a name from words it was given; the phone
// app's own copy is bw-app's app/src/nav/title.ts and says the same.
//   - each word starts with a capital, and so does each part after a hyphen or a slash ("Clean-Out", "Bids/Quotes");
//   - small joining words stay lower case unless they are the first or the last word;
//   - a word that already has a capital anywhere is left as it is ("iPod", "GitHub", "OS", "YouTube");
//   - numbers, symbols and spacing are never touched, and an empty or non-string value comes back as it was.

const SMALL = new Set(["a", "an", "and", "the", "of", "for", "in", "on", "to", "or", "with", "at", "by", "from", "vs"]);

/** One piece of a word (between hyphens or slashes): its first letter up, after any opening quote or bracket. */
function lift(piece: string): string {
  if (/\p{Lu}/u.test(piece)) return piece;
  const at = piece.search(/[^"'“‘([]/u);
  if (at < 0 || !/\p{Ll}/u.test(piece[at])) return piece;
  return piece.slice(0, at) + piece[at].toUpperCase() + piece.slice(at + 1);
}

/** The word's letters alone, lower case: "and," → "and". */
const bare = (word: string) => word.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "").toLowerCase();

/** A name in Title Case: "AI usage" → "AI Usage", "notes and reminders" → "Notes and Reminders". */
export function titleCase<T>(name: T): T | string {
  if (typeof name !== "string" || !name) return name;
  const parts = name.split(/(\s+)/);
  const words = parts.map((part, i) => (/\S/.test(part) ? i : -1)).filter((i) => i >= 0);
  const first = words[0], last = words[words.length - 1];
  return parts.map((part, i) => {
    if (!/\S/.test(part)) return part;
    return part.split(/([-/])/).map((piece, k) => {
      if (k % 2 === 1) return piece;
      if (k === 0 && i !== first && i !== last && SMALL.has(bare(piece)) && !/\p{Lu}/u.test(piece)) return piece;
      return lift(piece);
    }).join("");
  }).join("");
}

/** True when the name already reads as the rule writes it. */
export const isTitleCase = (name: string): boolean => titleCase(name) === name;
