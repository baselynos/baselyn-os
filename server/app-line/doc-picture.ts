// A first-page preview of plain text, read only from the document's checked descriptor. HTML is reduced to text
// before building our own SVG. No document markup, styles, links or resources are passed to the renderer.
import type { FileHandle } from "node:fs/promises";
import { extname } from "node:path";
import sharp from "sharp";
import { redact } from "../redact.ts";

const EXTENSIONS = new Set([".txt", ".md", ".markdown", ".csv", ".html", ".htm", ".pdf"]);
const MAX_INPUT = 16 * 1024, COLUMNS = 54, LINES = 30, PAGE_HEIGHT = 620;
export const documentPicture = (name: string) => EXTENSIONS.has(extname(name).toLowerCase());

function htmlText(html: string) {
  // Drop script, style and head contents, including an unclosed block in a clipped prefix.
  // Each scan advances through the source once, even for malformed HTML.
  let skip = "", from = 0, text = "";
  for (const match of html.matchAll(/<!--[^]*?(?:-->|$)|<[^<>]*>/g)) {
    if (!skip) text += html.slice(from, match.index);
    from = match.index + match[0].length;
    const tag = /^<\s*(\/?)([a-z][\w-]*)\b/i.exec(match[0]);
    if (!tag) continue;
    const name = tag[2].toLowerCase();
    if (skip) {
      if (tag[1] && name === skip) skip = "";
    } else if (!tag[1] && (name === "script" || name === "style" || name === "head")) {
      skip = name;
    } else if (/^(br|p|div|li|h[1-6]|tr|section|article)$/.test(name)) {
      text += "\n";
    }
  }
  return skip ? text : text + html.slice(from);
}

const XML: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };
const escaped = (line: string) => line.replace(/[&<>"']/g, (ch) => XML[ch]);

/** `max`: how much of the file is read (a first page's worth, unless the reader asks for more). */
export async function readDocumentText(handle: Pick<FileHandle, "read">, name: string, size: number, signal: AbortSignal, max = MAX_INPUT): Promise<string | null> {
  try {
    if (size === 0 || signal.aborted) return null;
    const input = Buffer.alloc(Math.min(size, max));
    let used = 0;
    while (used < input.length && !signal.aborted) {
      const { bytesRead } = await handle.read(input, used, input.length - used, used);
      if (!bytesRead) break;
      used += bytesRead;
    }
    if (signal.aborted) return null;
    const clipped = size > used;
    let text = new TextDecoder("utf-8", { fatal: true }).decode(input.subarray(0, used), { stream: clipped });
    if (/(?![\t\r\n])\p{Cc}/u.test(text)) return null;
    if (/\.html?$/i.test(name)) text = htmlText(text);
    text = text.replace(/\r\n?/g, "\n");
    if (clipped) text = text.slice(0, Math.max(0, text.lastIndexOf("\n")));
    text = redact(text).replace(/[\t\p{Bidi_Control}\ufffe\uffff]/gu, " ").trim();
    if (!text) return null;
    return text;
  } catch { return null; }
}

export async function firstPage(handle: FileHandle, name: string, size: number, width: number, signal: AbortSignal): Promise<Buffer | null> {
  try {
    const text = await readDocumentText(handle, name, size, signal);
    if (!text) return null;
    const lines: string[] = [];
    for (const line of text.split("\n", LINES)) {
      const chars = Array.from(line);
      for (let at = 0; at < Math.max(chars.length, 1) && lines.length < LINES; at += COLUMNS) {
        lines.push(escaped(chars.slice(at, at + COLUMNS).join("")));
      }
      if (lines.length === LINES) break;
    }
    const words = lines.map((line, i) => `<text x="38" y="${51 + i * 17}">${line}</text>`).join("");
    const page = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${PAGE_HEIGHT}" xml:space="preserve">
      <rect width="100%" height="100%" fill="#fcfaf4"/>
      <g fill="#292927" font-family="monospace" font-size="12">${words}</g>
    </svg>`;
    const bytes = await sharp(Buffer.from(page), { limitInputPixels: width * PAGE_HEIGHT })
      .timeout({ seconds: 2 }).webp({ quality: 78 }).toBuffer();
    return signal.aborted ? null : bytes;
  } catch { return null; }
}
