// Office on the phone: the documents, sheets, decks and PDFs opened lately, newest first, as the OS's own Office screen
// lists them. A tap opens the file in the app's viewer. Read-only: making and editing stay on the OS.
//   ""  docs  sheets  decks  pdfs      the recent files, one tab per kind
import { extOf, type OfficeKind, type OfficeRecent } from "../../../src/lib/office.ts";
import * as office from "../../office.ts";
import { catalogTitle } from "../files.ts";
import { count, cut, definePage, doc, fail, finder, row, say, section, size, slice, text, to, type FileHome, type PageCtx } from "./kit.ts";

const TABS: { path: string; label: string; kind: OfficeKind | null; none: string }[] = [
  { path: "", label: "All", kind: null, none: "Nothing has been opened in Office lately." },
  { path: "docs", label: "Documents", kind: "doc", none: "No documents opened lately." },
  { path: "sheets", label: "Sheets", kind: "sheet", none: "No sheets opened lately." },
  { path: "decks", label: "Decks", kind: "deck", none: "No decks opened lately." },
  { path: "pdfs", label: "PDFs", kind: "pdf", none: "No PDFs opened lately." },
];
const TAG: Record<OfficeKind, string> = { doc: "Doc", sheet: "Sheet", deck: "Deck", pdf: "PDF" };
const HOMES: FileHome[] = ["library", "projects", "files"];
const PART = 20, FRESH = 30_000;
const tagOf = (file: OfficeRecent) => /^(md|markdown|txt)$/.test(extOf(file.name)) ? "Note" : TAG[file.kind];
const whereOf = (file: OfficeRecent) => file.where.replace(/ → |\//g, " · ");
/** When it was last opened: "3 hr ago" for today, then only the day. */
const opened = (at: string) => say.lately(at);

// the recent list checks every file is still there: read it at most twice a minute for the OS tab's row
let last: { at: number; files: OfficeRecent[] } | null = null;
const recent = (fresh: boolean) => (!fresh && last && Date.now() - last.at < FRESH ? last : (last = { at: Date.now(), files: office.recent() })).files;

/** A recent file as a row that opens on this phone, or null when it lives where a phone cannot be handed it. */
async function fileRow(file: OfficeRecent, ctx: PageCtx) {
  let abs: string;
  try { abs = office.fileOf(file.loc).abs; } catch { return null; }
  for (const home of HOMES) {
    const ref = await ctx.ref.file(abs, home, whereOf(file));
    if (ref) return row(cut(ref.name, 90), { sub: `${cut(whereOf(file), 70)} · ${size(file.size)}`, lead: { tag: tagOf(file) }, value: opened(file.at), open: to.file(ref) });
  }
  return null;
}

async function list(tab: (typeof TABS)[number], ctx: PageCtx) {
  const all = recent(true), find = ctx.q, has = finder(find);
  const shown = all.filter((file) => (!tab.kind || file.kind === tab.kind) && has(cut(catalogTitle(file.name), 90), whereOf(file)));
  const { rows: part, next } = slice(shown, ctx.cursor, PART);
  const rows = ctx.on("files") ? await Promise.all(part.map((file) => fileRow(file, ctx))) : [];
  const here = rows.filter((found) => found !== null), away = part.length - here.length;
  return doc("Office", [
    here.length && !ctx.cursor ? section(find ? "Found" : "Opened Lately", shown.length) : null,
    ...here,
    away ? text(ctx.on("files") ? `${count(away, "more file")} can only be opened on your OS.` : "Files are turned off on your OS, so these can't be opened from the phone.", "quiet") : null,
  ], {
    sub: count(all.length, "recent file"),
    tabs: TABS.map((item) => ({ label: item.label, path: item.path, on: item === tab, count: all.filter((file) => !item.kind || file.kind === item.kind).length })),
    search: { hint: "Find a file" }, empty: find ? "No recent file matches that." : tab.none, next,
  });
}

export default definePage({
  area: "office",
  fact() { const n = recent(false).length; return n ? { fact: count(n, "recent file") } : null; },
  page(ctx) {
    const tab = ctx.parts.length <= 1 ? TABS.find((item) => item.path === (ctx.parts[0] ?? "")) : undefined;
    return tab ? list(tab, ctx) : fail("not-found", "That page is no longer there. Go back and open it again.");
  },
});
