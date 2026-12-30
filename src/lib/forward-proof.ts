import {
  forwardInput, NO_OWNER_WORDS, OUTSIDE_END, OUTSIDE_HEADER, OWNER_WORDS, visibleText,
  type ForwardData, type ForwardSource,
} from "./outside-material.ts";

export const sourceNames = { messages: "Messages", selected: "Selected words or file", share: "Shared from another app", legacy: "Earlier phone share" };
export type ForwardView = { source: ForwardSource; note: string; quote: string };
export const forwardWords = ({ note, quote }: ForwardView) => [note, quote].filter(Boolean).join("\n\n");
export const forwardTitle = ({ source, note }: ForwardView) => note || sourceNames[source.kind];

export type ForwardSpan = {
  kind: ForwardSource["kind"]; at?: number; start: number; length: number;
  note: number; sender: number; names: number[];
};
export const canonicalForward = (text: string) => text.replace(/\r\n?/g, "\n");
const offset = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const name = (s: string) => visibleText(s).replace(/\s+/g, " ").trim();
const end = "\n\n" + OUTSIDE_END;
const outside = "\n\n" + OUTSIDE_HEADER + "\n\n";
const filesHead = "The attached files came from this same source.";
const pathHead = " (saved on this machine at ";

export function forwardSpan(data: ForwardData, input: string): ForwardSpan | undefined {
  const { forwarded, text, files } = data;
  const note = canonicalForward(forwarded.note?.trim() ?? "");
  const body = canonicalForward(forwardInput(forwarded.note ?? "", text, forwarded, files));
  const start = canonicalForward(input).lastIndexOf(body);
  if (start < 0) return;
  return { kind: forwarded.kind, at: forwarded.at, start, length: body.length, note: note.length,
    sender: visibleText(name(forwarded.sender ?? "").slice(0, 200), true).length,
    names: files.map(f => (name(f.name ?? "") || "File").length) };
}

/** Takes only the spans covered by a verified receipt. Headings check the recorded boundaries. */
export function unpackForward(input: string, r: ForwardSpan): ForwardView | undefined {
  if (!r || typeof r.kind !== "string" || !Object.hasOwn(sourceNames, r.kind)
    || (r.at !== undefined && (typeof r.at !== "number" || !Number.isFinite(r.at)))
    || ![r.start, r.length, r.note, r.sender].every(offset) || r.sender > 200
    || !Array.isArray(r.names) || !r.names.every(n => offset(n) && n > 0)
    || r.start > input.length || r.length > input.length - r.start) return;
  const body = input.slice(r.start, r.start + r.length);
  const head = r.note ? OWNER_WORDS + "\n" : NO_OWNER_WORDS;
  const noteEnd = head.length + r.note;
  if (!body.startsWith(head) || !body.startsWith(outside, noteEnd) || !body.endsWith(end)) return;
  const quoteStart = noteEnd + outside.length;
  if (quoteStart > body.length - end.length) return;
  const quoted = body.slice(quoteStart, -end.length).split("\n");
  if (!quoted.every(line => line.startsWith("> "))) return;
  const lines = quoted.map(line => line.slice(2));
  if (lines[0] !== "Source: " + sourceNames[r.kind] || !lines[1]?.startsWith("Sender: ") || !lines[2]?.startsWith("Time: ")) return;
  const sender = lines[1].slice("Sender: ".length);
  if (r.sender ? sender.length !== r.sender : sender !== "Sender unknown") return;
  const tail = lines.length - r.names.length;
  const stop = r.names.length ? tail - 2 : tail;
  if (stop < 3 || (r.names.length && (lines[stop] !== "" || lines[stop + 1] !== filesHead))
    || (stop > 3 && lines[3] !== "")) return;
  const names: string[] = [];
  for (const [i, length] of r.names.entries()) {
    const row = lines[tail + i];
    const fields = "Attachment: ".length + length;
    if (!row.startsWith("Attachment: ") || fields > row.length) return;
    if (fields !== row.length) {
      if (!row.startsWith(pathHead, fields) || !row.endsWith(")")) return;
      try { if (typeof JSON.parse(row.slice(fields + pathHead.length, -1)) !== "string") return; }
      catch { return; }
    }
    names.push(row.slice("Attachment: ".length, fields));
  }
  return {
    source: { kind: r.kind, ...(r.sender && { sender }), ...(r.at !== undefined && { at: r.at }) },
    note: body.slice(head.length, noteEnd),
    quote: [lines.slice(4, stop).join("\n"), ...names].filter(Boolean).join("\n"),
  };
}

// A conservative model-context filter only. A look-alike paste remains plain in every display.
// Older histories may have been clipped before the end marker or have OS context before the wrapper.
export function mayHoldForward(text: string) {
  const input = canonicalForward(text);
  for (const header of [OWNER_WORDS + "\n", NO_OWNER_WORDS + "\n"]) {
    const start = input.indexOf(header);
    if (start >= 0 && (start === 0 || input[start - 1] === "\n") && input.includes(outside + "> Source: ", start + header.length - 1))
      return true;
  }
  return false;
}
