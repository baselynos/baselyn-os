// PDF names found as the tokens they are, never as one spelling of their bytes (round 15): a name is "/" and the
// regular characters after it, and a "#" with two hexadecimal digits (either case) in it stands for the byte they
// give, so /ByteRange, /Byte#52ange and /#42yte#52ange are one name. For the few places that look at a file's bytes
// before (or without) parsing it: the signature check (server/office-sign.ts) and whether a file is signed at all
// (signapi.ts). Everything else reads names through the parser (pdf-lib decodes them). Built from ISO 32000-1 §7.2.2
// (white space, delimiters, regular characters) and §7.3.5 (names). No DOM.

const KIND = new Uint8Array(256); // 0: regular, 1: white space, 2: delimiter
for (const c of [0, 9, 10, 12, 13, 32]) KIND[c] = 1;
for (const ch of "()<>[]{}/%") KIND[ch.charCodeAt(0)] = 2;
export const isWhite = (c: number) => KIND[c] === 1;
export const isRegular = (c: number) => KIND[c] === 0;

/** A name's characters (what follows its "/") with every #xx decoded. */
export const decodeName = (raw: string) => raw.replace(/#([0-9A-Fa-f]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
const rawAt = (b: Uint8Array, from: number, to: number) => { let s = ""; for (let k = from; k < to; k++) s += String.fromCharCode(b[k]); return s; };

/** Where the name token that starts at `at` (its "/") ends. */
export function nameEnd(b: Uint8Array, at: number): number {
  let j = at + 1;
  while (j < b.length && KIND[b[j]] === 0) j++;
  return j;
}
/** Every place `want` is written as a name token (the offset of its "/"), however it's spelled; at most `max`. Every
 *  "/" in the bytes is read as the start of a token: what's inside a string or a stream isn't told apart, so a caller
 *  checks what it finds. */
export function nameTokens(b: Uint8Array, want: string, max = Infinity): number[] {
  const out: number[] = [], most = want.length * 3;
  for (let i = b.indexOf(47); i !== -1 && out.length < max; i = b.indexOf(47, i + 1)) {
    let j = i + 1;
    while (j < b.length && KIND[b[j]] === 0 && j - i - 1 <= most) j++;
    const n = j - i - 1;
    if (n < want.length || n > most) continue;
    if (decodeName(rawAt(b, i + 1, j)) === want) out.push(i);
  }
  return out;
}
/** The name token that ends right before `at` (only white space between them), decoded; null when what's there isn't a
 *  name. */
export function nameBefore(b: Uint8Array, at: number): string | null {
  let j = at;
  while (j > 0 && KIND[b[j - 1]] === 1) j--;
  let i = j;
  while (i > 0 && KIND[b[i - 1]] === 0) i--;
  if (i === j || i === 0 || b[i - 1] !== 47) return null;
  return decodeName(rawAt(b, i, j));
}
/** Whether the bytes hold a /ByteRange name, however it's spelled: every signed PDF has one (a signature dictionary's,
 *  §12.8.1). It can also be inside a string or a stream, so this says "maybe signed"; the signature check says which. */
export const mentionsByteRange = (b: Uint8Array) => nameTokens(b, "ByteRange", 1).length > 0;
