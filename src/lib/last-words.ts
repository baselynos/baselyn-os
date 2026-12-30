// A chat's newest words as one plain line for its row, and whether they end on a question for the owner. Pure, shared by
// the server's list (server/crew-list.ts) and demo mode. The marks go (headings, bullets, bold, links' addresses, code,
// tables), the words stay as they were written.
import { mediaLines, splitChoices } from "./chat-extras.ts";

const MAX = 220;
/** An ask's number (server/asks.ts) says nothing to a person: "what happens in ASK-B5F901AA" → "what happens in the ask". */
export const noCodes = (t: string) => t.replace(/\s*\(ASK-[0-9A-F]{8}\)/g, "").replace(/\b(asks?\s+|the\s+)?ASK-[0-9A-F]{8}\b/g, (_m, before: string | undefined, at: number) => (/^ask/i.test(before ?? "") ? before!.trim() : at ? "the ask" : "The ask"));
const flat = (t: string) => t.replace(/\s+/g, " ").trim();
const cut = (t: string) => (t.length > MAX ? `${t.slice(0, MAX).replace(/[\uD800-\uDBFF]$/, "").trimEnd()}…` : t);

/** Markdown as plain paragraphs, code blocks and tables left out. */
export function paragraphs(text: string): string[] {
  return text.replace(/\r\n?/g, "\n").replace(/^ {0,3}(```|~~~)[\s\S]*?(^ {0,3}\1[^\n]*$|$(?![\s\S]))/gm, "\n").split("\n")
    .filter((l) => !/^\s*\|.*\|\s*$/.test(l) && !/^\s*([-*_]\s*){3,}$/.test(l))
    .map((l) => l.replace(/^\s*(?:>\s?)+/, "").replace(/^\s*#{1,6}\s+(.*?)\s*#*\s*$/, "$1\n").replace(/^\s*(?:[-*+•]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?/, ""))
    .join("\n").replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\[([^\]]+)\]\((?:<[^>]*>|[^)\s]*)(?:\s+"[^"]*")?\)/g, "$1")
    .replace(/<\/?[a-z][^>\n]{0,200}>/gi, "").replace(/(\*\*|__|~~|`+)(?=\S)([\s\S]*?\S)\1/g, "$2").replace(/(^|[\s("'“])[*_](\S(?:[^*_\n]*\S)?)[*_](?=$|[\s.,;:!?)"'”])/g, "$1$2")
    .split(/\n\s*\n/).map(flat).filter(Boolean);
}

// a paragraph's sentences, word by word (a "?" inside a link's address ends nothing: its word goes on)
function sentences(p: string): string[] {
  const out: string[] = [];
  let at: string[] = [];
  for (const w of p.split(" ")) { at.push(w); if (/[.!?…]["'”’)\]]*$/.test(w)) { out.push(at.join(" ")); at = []; } }
  return at.length ? [...out, at.join(" ")] : out;
}
const CLOSER = /^\W*(?:is there |do you (?:need|want) |need )?(?:anything|what) else\b/i; // ("Anything else?" waits for nobody)

/** `line`: what the row shows (the question when it asks one, else how it starts), or null when there are no words.
 *  `asks`: the last paragraph asks something, or it ends in answers to pick from. */
export function lastWords(text: string): { line: string | null; asks: boolean } {
  const { body, choices } = splitChoices(noCodes(text)), { clean, found } = mediaLines(body), paras = paragraphs(clean);
  const end = paras.at(-1) ?? "", asked = sentences(end).filter((q) => /\?["'”’)\]]*$/.test(q) && !CLOSER.test(q));
  if (asked.length || choices.length) return { line: cut(asked.at(-1) ?? (end || choices.join(", "))), asks: true };
  if (!paras.length) return { line: found.length ? (found.length === 1 ? "Sent a file" : `Sent ${found.length} files`) : null, asks: false };
  let line = paras[0];
  for (let i = 1; line.length < 40 && i < paras.length; i++) line += ` ${paras[i]}`; // ("Done, the owner." alone says little)
  return { line: cut(line), asks: false };
}
