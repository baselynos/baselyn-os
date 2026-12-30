// Short utterances keep long documents playable without cutting off their text.
export function* readingPieces(text: string, max = 220): Generator<string> {
  let rest = text.replace(/[\s\u00ad]+/gu, " ").trim();
  while (rest.length > max) {
    const prefix = rest.slice(0, max + 1);
    let end = 0;
    for (const match of prefix.matchAll(/[.!?][”’"']? (?=\S)/gu)) end = match.index + match[0].length - 1;
    if (end < max / 3) end = prefix.lastIndexOf(" ");
    if (end <= 0) end = max - (/[\uD800-\uDBFF]/u.test(prefix[max - 1]) ? 1 : 0);
    yield rest.slice(0, end).trim();
    rest = rest.slice(end).trimStart();
  }
  if (rest) yield rest;
}

export function localVoice<T extends { localService: boolean; lang: string; default: boolean }>(voices: T[], lang: string): T | undefined {
  const local = voices.filter((v) => v.localService === true);
  const code = lang.toLowerCase();
  return local.find((v) => v.lang.toLowerCase() === code && v.default)
    ?? local.find((v) => v.lang.toLowerCase() === code)
    ?? local.find((v) => v.lang.toLowerCase().split("-")[0] === code.split("-")[0])
    ?? local.find((v) => v.default) ?? local[0];
}

export type ReadPart = { text: string; page?: number };
export type ReadParts = Iterable<ReadPart> | AsyncIterable<ReadPart>;
export type ReadSource = (signal: AbortSignal) => ReadParts;
export const READ_SCAN_NOTE = "No readable text was found. Scanned pages need text recognition (OCR) before they can be read aloud.";
