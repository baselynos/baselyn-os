// The words of something said out loud, put together from two answers about the same clip (why: server/spoken.ts). Pure, so
// it is tested on words alone.

/** What makes a word that word: case and the marks around it don't. Amounts, signs, symbols, units and a hyphen inside it do
 *  ("$1.50", "-5", "C++", "5'", "re-sign"). */
const bare = (word: string) => {
  const w = word.toLowerCase().replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/^[–—]$/, "-");
  return /\d/.test(w) ? w.replace(/[.,!?;:…]+$/, "") : w.replace(/^[("'[¿¡]+(?=.)|(?<=.)[.,!?;:…"')\]]+$/g, "");
};
const split = (text: string) => text.split(/\s+/).filter(Boolean);
/** Only marks a writer puts between words: nothing was said there. (A dash may be "to": "5 – 7".) */
const mark = (word: string) => /^[.,!?;:…"“”'’]+$/.test(word);

/** Which words of `a` and `b` are the same, in order (the longest such run through both). */
function pairs(a: string[], b: string[]): [number, number][] {
  const wide = b.length + 1, best = new Uint16Array((a.length + 1) * wide);
  for (let i = a.length; i--;) for (let j = b.length; j--;)
    best[i * wide + j] = a[i] === b[j] ? best[(i + 1) * wide + j + 1] + 1 : Math.max(best[(i + 1) * wide + j], best[i * wide + j + 1]);
  const out: [number, number][] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) out.push([i++, j++]);
    else if (best[(i + 1) * wide + j] >= best[i * wide + j + 1]) i++; else j++;
  }
  return out;
}

/** 1 when two words are the same, 0 when nothing in them is. */
function alike(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return 1 - row[b.length] / Math.max(a.length, b.length, 1);
}
/** Its consonants, those a listener mixes up written as one. */
const sound = (word: string) => word.replace(/ph/g, "f").replace(/ck|q|c(?!h)/g, "k").replace(/v/g, "b").replace(/z/g, "s").replace(/(.)\1+/g, "$1").replace(/[aeiouyhw']/g, "") || word;
/** Words a sentence turns on: never a misheard name. */
const PLAIN = new Set(("i you he she it we they me him her us them my your his its our their this that these those a an the and or but if so as not no nor never yes "
  + "don't can't won't didn't doesn't isn't wasn't aren't couldn't shouldn't wouldn't to of in on at by for from with out up off is am are was were be been do does did "
  + "have has had will would can could should may might must go get got all any some more most one two three four five six seven eight nine ten zero none").split(" "));
/** After these comes a thing, and a name only as part of one: "the Harborline job", but "check the mirror before you go". */
const BEFORE_A_THING = new Set("the a an this that these those my your his her its our their some any no another every each".split(" "));
/** ... and with one of these, or nothing, after the name there is no such thing. */
const AFTER_A_THING = new Set("before after over under above below behind near into onto across around through against between inside outside because when while until since than then again too there here today tonight tomorrow".split(" "));
/** Is the name what these words sound like: one word or two that were heard for it, and nothing else? */
const misheard = (mine: string[], name: string[]) => !mine.some((w) => PLAIN.has(w) || /[^\p{L}\p{M}']/u.test(w))
  && alike(sound(mine.join("")), sound(name.join(""))) >= 0.6 && alike(mine.join(""), name.join("")) >= 0.5;

/** The plain answer's words, written the way the neater one has them, and how much of it the neater one had (0 to 1).
 *  Where the two heard something else in the same place, the plain one is right, unless the other has one of `names`
 *  there, the plain words sound like it, and a name can stand there. What the neater one left out stays; what only it has
 *  is let go of. */
export function merge(plain: string, neater: string, names: string[] = []): { text: string; share: number } {
  const a = split(plain).filter((w) => !mark(w)), b = split(neater).filter((w) => !mark(w));
  if (!a.length || !b.length || a.length * b.length > 4_000_000) return { text: plain, share: 0 };
  const known = new Set(names.flatMap(split).map(bare)), both = pairs(a.map(bare), b.map(bare)), out: string[] = [];
  let i = 0, j = 0;
  for (const [x, y] of [...both, [a.length, b.length]]) {
    const mine = a.slice(i, x).map(bare), other = b.slice(j, y).map(bare), next = bare(a[x] ?? "");
    const thing = i > 0 && BEFORE_A_THING.has(bare(a[i - 1])), noThing = !next || PLAIN.has(next) || AFTER_A_THING.has(next) || /[.,!?;:]$/.test(a[x - 1] ?? "");
    const name = mine.length && mine.length <= 4 && other.length && other.every((w) => known.has(w)) && misheard(mine, other) && !(thing && noThing);
    out.push(...(name ? b.slice(j, y) : a.slice(i, x)));
    if (x < a.length) out.push(b[y]);
    i = x + 1;
    j = y + 1;
  }
  return { text: out.join(" "), share: both.length / a.length };
}

const FILLER = /^(?:u+h+|u+m+|uh+m+|e+rm+|hmm+|mmm+)$/;
/** Said twice in a row only by a tongue finding its words. ("very very", "no no" and "the can can" are meant.) */
const STUTTER = new Set("i i'm i'll the a an and of my your it's we're".split(" "));
const ENDS = /[.!?]$/;
/** A point that ends no sentence: "3 p.m. today", "Dr. ". */
const SHORTENED = /(?:\.\p{L}|\b(?:mr|mrs|ms|dr|st|vs|etc|no|ave|jr|sr|inc|co|dept|approx))\. $/iu;

/** Each sentence with its capital and, in English, fillers and stumbles out and "new line" and "new paragraph" done (unless
 *  `lines` is off: Documents does its own). Nothing else changes. */
export function neat(text: string, { lines = true, language = "en" } = {}): string {
  const english = /^en/i.test(language), capitals = (s: string) => s
    .replace(/(?<=^|\n|[.!?] )\p{Ll}/gu, (letter: string, at: number, all: string) => SHORTENED.test(all.slice(0, at)) ? letter : letter.toUpperCase()).trim();
  if (!english) return capitals(text);
  const out: string[] = [], words = split(text);
  for (const [at, word] of words.entries()) {
    const said = bare(word), last = out.at(-1) ?? "";
    // ("the UH office" and "a 5 um filter" are no fillers)
    if (FILLER.test(said) && !/\p{Lu}{2}/u.test(word) && !/\d$/.test(last)) {
      // A sentence that ended on the filler ends on the word before it.
      const end = /[^.]([.!?])$/.exec(word)?.[1];
      if (end && last && !ENDS.test(last)) out[out.length - 1] = last.replace(/[,;:]$/, "") + end;
      continue;
    }
    // Nor is one letter after another: "A A B C".
    const letters = said.length === 1 && (bare(words[at + 1] ?? "").length < 2 || bare(out.at(-2) ?? "").length === 1);
    if (said && said === bare(last) && STUTTER.has(said) && !letters && !ENDS.test(last)) out.pop();
    out.push(word);
  }
  return capitals(out.join(" ")
    // Only as words of their own: "a new line of work" stays.
    .replace(/(^|[.!?,]) ?new (line|paragraph)(?:[.,!]|$) ?/gi, (all, before: string, what: string) => !lines ? all : (before === "," ? "" : before) + (what.toLowerCase() === "line" ? "\n" : "\n\n"))
    .replace(/(?<![\p{L}\p{N}.'’-])i(?=$|[\s,!?;:]|['’](?:m|ll|ve|d)\b|\.(?:\s|$))/gu, "I"));
}
