// An XML part's bytes as text, the one way every Office reader and writer here takes them: the encoding comes from the
// bytes themselves (XML 1.0 §4.3.3 and Appendix F: a byte-order mark, else the shape of the first characters, else the
// declaration), and a part written again goes out as UTF-8 with its declaration saying so. Shared by Documents and
// Spreadsheets (and their checks before a save). Written for this; no DOM: runs in Node too.

/** What an XML part's bytes say about their own encoding: a byte-order mark, else the first characters' shape (a "<"
 *  as two bytes), UTF-8 when nothing says otherwise. */
export function xmlEncoding(b: Uint8Array): "utf-8" | "utf-16le" | "utf-16be" {
  if (b[0] === 0xff && b[1] === 0xfe) return "utf-16le";
  if (b[0] === 0xfe && b[1] === 0xff) return "utf-16be";
  if (b[0] === 0x3c && b[1] === 0x00) return "utf-16le"; // "<" with no mark
  if (b[0] === 0x00 && b[1] === 0x3c) return "utf-16be";
  return "utf-8";
}
/** An XML part's text, read in the encoding its bytes give (the byte-order mark dropped). Lenient: a bad byte reads as
 *  U+FFFD, so a file with a slip still opens; `encodingProblem` is the strict check a save makes. */
export const decodeXml = (b: Uint8Array) => new TextDecoder(xmlEncoding(b)).decode(b);
/** The encoding an XML declaration names (lower case), read from the declaration's own pseudo-attributes; undefined
 *  when the text has no declaration or it names none. */
export function declaredEncoding(text: string): string | undefined {
  const d = declaration(text);
  return d?.attrs.encoding?.value.toLowerCase();
}
/** The XML declaration at the very start of a text (after a byte-order mark), with each pseudo-attribute's place:
 *  read character by character (version, encoding, standalone, in either quote, XML's white space around "="). */
function declaration(text: string): { start: number; end: number; attrs: Record<string, { value: string; s: number; e: number }> } | null {
  const start = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  if (!text.startsWith("<?xml", start) || !/[ \t\r\n?]/.test(text[start + 5] ?? "")) return null;
  const attrs: Record<string, { value: string; s: number; e: number }> = {};
  let i = start + 5;
  for (;;) {
    while (/[ \t\r\n]/.test(text[i] ?? "")) i++;
    if (text.startsWith("?>", i) || i >= text.length) break;
    let k = i;
    while (k < text.length && /[A-Za-z]/.test(text[k])) k++;
    const name = text.slice(i, k);
    i = k;
    while (/[ \t\r\n]/.test(text[i] ?? "")) i++;
    if (!name || text[i] !== "=") return null;
    i++;
    while (/[ \t\r\n]/.test(text[i] ?? "")) i++;
    const q = text[i];
    if (q !== '"' && q !== "'") return null;
    const close = text.indexOf(q, i + 1);
    if (close < 0) return null;
    attrs[name] = { value: text.slice(i + 1, close), s: i + 1, e: close };
    i = close + 1;
  }
  return { start, end: i + 2, attrs };
}
/** What's wrong with an XML part's bytes as text, or null: they must decode cleanly in the encoding their byte-order
 *  mark or first bytes give (a stray byte, a lone surrogate, an odd length all fail), and a declaration must name that
 *  encoding (XML 1.0 §4.3.3: UTF-8 bytes that say UTF-16 are an error); UTF-16 needs its mark or a declaration. */
export const encodingProblem = (b: Uint8Array): string | null => decodeStrict(b).problem;
/** The strict read a save check makes: the part's text (when its bytes decode at all) and what's wrong, or null. */
export function decodeStrict(b: Uint8Array): { text: string | null; problem: string | null } {
  const enc = xmlEncoding(b);
  let text: string;
  try { text = new TextDecoder(enc, { fatal: true }).decode(b); }
  catch { return { text: null, problem: `its bytes aren't valid ${enc === "utf-8" ? "UTF-8" : "UTF-16"}` }; }
  const said = declaredEncoding(text);
  if (enc === "utf-8") {
    if (said && said !== "utf-8" && !((said === "us-ascii" || said === "ascii") && b.every((x) => x < 0x80))) return { text, problem: `it says it's ${said.toUpperCase()}, but its bytes are UTF-8` };
    return { text, problem: null };
  }
  const mark = (b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff);
  if (said ? said !== "utf-16" && said !== enc : !mark) return { text, problem: said ? `it says it's ${said.toUpperCase()}, but its bytes are ${enc.toUpperCase()}` : "its bytes are UTF-16 with no byte-order mark or declaration" };
  return { text, problem: null };
}
/** A part's text as it goes out as UTF-8 bytes: its byte-order mark dropped and the encoding its declaration names (if
 *  it names one) made UTF-8, so a part read as UTF-16 and written again says what it now is. */
export function asUtf8(text: string): string {
  const out = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text, d = declaration(out), enc = d?.attrs.encoding;
  if (!enc || enc.value.toLowerCase() === "utf-8") return out;
  return out.slice(0, enc.s) + "UTF-8" + out.slice(enc.e);
}
