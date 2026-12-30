// Is a piece of text on a printed page, going by the words read back out of its PDF (server/documents.ts readBack)?
//
// A printed "fi", "ff", "fl", "ffi" or "ffl" is one joined shape, and it comes back as a piece of its own with a space
// either side: "Law Of fi ces", "con fi rming", "Sta ff ing" (measured on the owner's own filed quotes, 2026-12-02). A plain
// "is the client's name in there" then failed for every name with one of those in it. So a space is let through only
// there: before, inside and after such a run of letters. Everywhere else the words must be next to each other exactly as
// asked, so two separate pieces of the page ("$12" and "5.50", or "A" on one line and "B" on the next) never add up to
// something that isn't printed ("$125.50", "AB"). NFKC turns a ligature character (ﬁ) back into its letters; runs of
// white space count as one space; case doesn't matter.
const norm = (w: string) => w.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
const esc = (c: string) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function onPage(words: string, want: string): boolean {
  const w = norm(want);
  if (!w) return false;
  const pattern = w.replace(/f[fil]{1,2}|[^f]+|f/g, (part) => (/^f[fil]/.test(part) ? ` ?${[...part].join(" ?")} ?` : esc(part)));
  return new RegExp(pattern).test(norm(words));
}
