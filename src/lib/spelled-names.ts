// A list of names to spell right (server/spoken-names.ts), as rules on words alone: the OS and its Settings page share them.

export const MOST_SPELLED = 100;
export const SPELLED_LENGTH = 60;

const pieces = (typed: string) => typed.split(/[,;\n]+/);
/** What was typed, as names: one on each line, or between commas. */
export const splitNames = (typed: string) => spelled(pieces(typed));
/** Is one of the names typed longer than the list takes? */
export const typedTooLong = (typed: string) => pieces(typed).some((name) => name.trim().length > SPELLED_LENGTH);

/** A clean list: no blanks, nothing that isn't a name, each once however it's capitalized (the first spelling stays). */
export function spelled(names: readonly unknown[]): string[] {
  const seen = new Set<string>(), out: string[] = [];
  for (const raw of names) {
    if (typeof raw !== "string") continue;
    const name = raw.normalize("NFC").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>]+/gu, " ").replace(/\s+/g, " ").trim(), key = name.toLowerCase();
    if (!/[\p{L}\p{N}]/u.test(name) || name.length > SPELLED_LENGTH || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}
