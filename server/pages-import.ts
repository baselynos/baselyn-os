// Pages → Import from Notion (src/lib/notion-md.ts does the converting; server/pages.ts stores it, all or nothing).
// Takes Notion's "Export → Markdown & CSV" zip (the export can be a zip of zips) and rebuilds it under one new page,
// "Imported from Notion": the page tree, every database with its properties guessed from the CSV (dates, numbers,
// checkboxes, selects, multi-selects, statuses, links, relations between databases), each row's own page, and links
// between pages as @-mentions. Pictures and other attachments aren't brought in yet; the summary says how many.
// Only .md and .csv are read, with caps on size and count; nothing is written anywhere but the pages database.
import { unzipSync, strFromU8 } from "fflate";
import type { IncomingMessage } from "node:http";
import { bulkInsert, get, tree, type ImportRow } from "./pages.ts";
import { cellValue, inferColumn, markdownBlocks, nameOf, parseCsv, relationIds, type Column } from "../src/lib/notion-md.ts";
import { newId, walk, type Block, type Prop, type Schema, type Values } from "../src/lib/pages-model.ts";

const fail = (code: number, message: string) => Object.assign(new Error(message), { code });
export const MAX_ZIP = 512 * 1024 ** 2;        // what may be uploaded
const MAX_TEXT = 300 * 1024 ** 2;              // the .md and .csv inside it, uncompressed
const MAX_FILES = 50_000;

export async function readZip(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > MAX_ZIP) throw fail(413, "that export is over 512 MB: export a part of the workspace at a time"); chunks.push(c); }
  if (!size) throw fail(400, "send the zip Notion made (Settings → Export → Markdown & CSV)");
  return Buffer.concat(chunks);
}

type Text = { path: string; text: string };
/** The .md and .csv files in the export (and in any zip inside it), with how many other files were left out. */
function unpack(buf: Uint8Array): { files: Text[]; other: number; images: number } {
  const files: Text[] = [];
  let total = 0, entries = 0, other = 0, images = 0;
  const walkZip = (b: Uint8Array, depth: number) => {
    if (b[0] !== 0x50 || b[1] !== 0x4b) throw fail(400, "that isn't a zip file: in Notion, Settings → Export → Markdown & CSV, then upload the .zip it gives you");
    let out: Record<string, Uint8Array>;
    try {
      out = unzipSync(b, {
        filter: (f) => {
          if (++entries > MAX_FILES) throw fail(413, `the export has more than ${MAX_FILES} files`);
          const name = f.name.replace(/\\/g, "/");
          if (name.endsWith("/") || /(^|\/)__MACOSX\//.test(name) || /(^|\/)\._/.test(name)) return false;
          if (/\.zip$/i.test(name)) return depth < 2 && f.originalSize < MAX_ZIP;
          if (/\.(md|csv)$/i.test(name)) { total += f.originalSize; if (total > MAX_TEXT) throw fail(413, "the pages in that export add up to more than 300 MB of text"); return true; }
          if (/\.(png|jpe?g|gif|webp|heic|svg)$/i.test(name)) images++; else other++;
          return false;
        },
      });
    } catch (e: any) { if (typeof e?.code === "number") throw e; throw fail(400, `that zip couldn't be read (${e?.message ?? e})`); }
    for (const [name, data] of Object.entries(out)) {
      if (/\.zip$/i.test(name)) walkZip(data, depth + 1);
      else files.push({ path: name.replace(/\\/g, "/").replace(/^\/+/, ""), text: strFromU8(data) });
    }
  };
  walkZip(buf, 0);
  return { files, other, images };
}

type Item = { kind: "page" | "db" | "row"; nid: string; id: string; title: string; dir: string; path: string; text?: string; parentNid: string | null; dbNid?: string; csv?: string };

/** Import a Notion export. Returns the new "Imported from Notion" page and what came in. */
export function importNotion(zip: Uint8Array, who = "import") {
  const { files, other, images } = unpack(zip);
  if (!files.length) throw fail(400, "there are no pages in that zip: in Notion, export as Markdown & CSV (not HTML or PDF)");
  // one export folder at the top (Export-…/) is just a wrapper
  const tops = new Set(files.map((f) => f.path.split("/")[0]));
  const strip = tops.size === 1 && files.every((f) => f.path.includes("/")) ? `${[...tops][0]}/` : "";
  const norm = (p: string) => (strip && p.startsWith(strip) ? p.slice(strip.length) : p);
  const dirOf = (p: string) => p.split("/").slice(0, -1).join("/");
  const lastNid = (dir: string) => (dir ? nameOf(dir.split("/").pop()!).id : null);

  // every database (a .csv; the newer "_all.csv" wins when both are there)
  const items = new Map<string, Item>();
  const csvs = files.filter((f) => /\.csv$/i.test(f.path)).sort((a, b) => Number(/_all\.csv$/i.test(a.path)) - Number(/_all\.csv$/i.test(b.path)));
  for (const f of csvs) {
    const p = norm(f.path), { title, id } = nameOf(p);
    const nid = id ?? `csv:${p}`;
    items.set(nid, { kind: "db", nid, id: newId(), title, dir: dirOf(p), path: p, csv: f.text, parentNid: lastNid(dirOf(p)) });
  }
  // every page; a page in a database's folder is one of its rows
  for (const f of files.filter((x) => /\.md$/i.test(x.path))) {
    const p = norm(f.path), { title, id } = nameOf(p);
    const nid = id ?? `md:${p}`;
    const parentNid = lastNid(dirOf(p));
    const parent = parentNid ? items.get(parentNid) : undefined;
    if (items.has(nid) && items.get(nid)!.kind === "db") continue; // a database's own page text: its CSV is the database
    items.set(nid, { kind: parent?.kind === "db" ? "row" : "page", nid, id: newId(), title, dir: dirOf(p), path: p, text: f.text, parentNid, ...(parent?.kind === "db" ? { dbNid: parentNid! } : {}) });
  }
  const ref = (nid: string) => items.get(nid)?.id ?? null;
  const rows: ImportRow[] = [];
  const root = newId();
  const counts = { pages: 0, databases: 0, rows: 0 };
  let sort = 0;

  // databases first: their columns (and which database a relation column points at) decide every row's values
  const dbCols = new Map<string, { cols: Column[]; props: Prop[]; table: string[][] }>();
  const rowDb = new Map<string, string>(); // row nid → its database's nid
  for (const it of items.values()) if (it.kind === "row" && it.dbNid) rowDb.set(it.nid, it.dbNid);
  for (const it of items.values()) {
    if (it.kind !== "db") continue;
    const table = parseCsv(it.csv ?? "");
    const header = table[0] ?? ["Name"];
    const body = table.slice(1);
    const cols = header.map((h, i) => inferColumn(h.trim() || `Column ${i + 1}`, body.map((r) => r[i] ?? ""), i === 0));
    const props: Prop[] = cols.map((c) => ({ id: newId(), name: c.name.slice(0, 100), type: c.type, ...(c.options ? { options: c.options } : {}), ...(c.format ? { format: c.format } : {}) }));
    cols.forEach((c, i) => {
      if (c.type !== "relation") return;
      const targets = new Map<string, number>();
      for (const r of body) for (const nid of relationIds(r[i] ?? "")) { const d = rowDb.get(nid); if (d) targets.set(d, (targets.get(d) ?? 0) + 1); }
      const best = [...targets.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
      if (best && items.get(best)) props[i] = { ...props[i], to: items.get(best)!.id };
      else { cols[i] = { name: c.name, type: "text" }; props[i] = { id: props[i].id, name: props[i].name, type: "text" }; }
    });
    dbCols.set(it.nid, { cols, props, table: body });
  }
  const parentId = (it: Item) => { const p = it.parentNid ? items.get(it.parentNid) : undefined; return p && p.kind !== "row" ? p.id : root; };
  // a link to a database on a page is the database shown there (Notion's inline or linked database)
  const dbIds = new Set([...items.values()].filter((x) => x.kind === "db").map((x) => x.id));
  const dbviews = (blocks: Block[]) => { for (const b of walk(blocks)) if (b.type === "pagelink" && b.page && dbIds.has(b.page)) { (b as any).type = "dbview"; b.db = b.page; delete b.page; } return blocks; };

  // pages and databases, in name order under each parent
  const ordered = [...items.values()].filter((x) => x.kind !== "row").sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
  for (const it of ordered) {
    if (it.kind === "page") {
      const { title, blocks } = markdownBlocks(it.text ?? "", ref, { skipTitle: true });
      rows.push({ id: it.id, parent: parentId(it), db: null, kind: "page", title: title || it.title, body: dbviews(blocks), sort: ++sort, source: "notion" });
      counts.pages++;
    } else {
      const d = dbCols.get(it.nid)!;
      const schema: Schema = { props: d.props, views: [{ id: newId(), name: "Table", type: "table" }] };
      const status = d.props.find((p) => p.type === "status" || p.type === "select");
      if (status) schema.views.push({ id: newId(), name: "Board", type: "board", group: status.id });
      const date = d.props.find((p) => p.type === "date");
      if (date) schema.views.push({ id: newId(), name: "Calendar", type: "calendar", date: date.id });
      rows.push({ id: it.id, parent: parentId(it), db: null, kind: "db", title: it.title, schema, sort: ++sort, source: "notion" });
      counts.databases++;
      // its rows: one per CSV line, each matched to its page (by title, in order) for its body
      const pagesOf = [...items.values()].filter((x) => x.kind === "row" && x.dbNid === it.nid);
      const byTitle = new Map<string, Item[]>();
      for (const r of pagesOf) byTitle.set(r.title.toLowerCase(), [...(byTitle.get(r.title.toLowerCase()) ?? []), r]);
      let rs = 0;
      const used = new Set<string>();
      for (const line of d.table) {
        const title = (line[0] ?? "").trim();
        const match = byTitle.get(title.toLowerCase())?.find((x) => !used.has(x.nid));
        if (match) used.add(match.nid);
        const values: Values = {};
        d.cols.forEach((c, i) => {
          if (i === 0) return;
          if (c.type === "relation") { const ids = relationIds(line[i] ?? "").map((n) => items.get(n)?.id).filter((x): x is string => !!x); if (ids.length) values[d.props[i].id] = ids; return; }
          const v = cellValue(c, line[i] ?? "");
          if (v !== undefined) values[d.props[i].id] = v;
        });
        const body = match?.text ? markdownBlocks(match.text, ref, { skipTitle: true, skipProps: true }).blocks : [];
        rows.push({ id: match?.id ?? newId(), parent: null, db: it.id, kind: "page", title: title.slice(0, 300), body: dbviews(body), values, sort: ++rs, source: "notion" });
        counts.rows++;
      }
      // a row page the CSV didn't list (rare) still comes in, without values
      for (const r of pagesOf) if (!used.has(r.nid)) {
        const { title, blocks } = markdownBlocks(r.text ?? "", ref, { skipTitle: true, skipProps: true });
        rows.push({ id: r.id, parent: null, db: it.id, kind: "page", title: title || r.title, body: dbviews(blocks), values: {}, sort: ++rs, source: "notion" });
        counts.rows++;
      }
    }
  }
  const skipped = images + other;
  const summary: Block[] = [
    { id: newId(), type: "callout", emoji: "📦", text: `Brought in from Notion: ${counts.pages} ${counts.pages === 1 ? "page" : "pages"}, ${counts.databases} ${counts.databases === 1 ? "database" : "databases"} and ${counts.rows} ${counts.rows === 1 ? "row" : "rows"}.${skipped ? ` ${images ? `${images} ${images === 1 ? "picture" : "pictures"}` : ""}${images && other ? " and " : ""}${other ? `${other} other ${other === 1 ? "file" : "files"}` : ""} weren't brought in (attachments come later).` : ""}` },
    ...ordered.filter((x) => parentId(x) === root).map((x) => ({ id: newId(), type: (x.kind === "db" ? "dbview" : "pagelink") as Block["type"], ...(x.kind === "db" ? { db: x.id } : { page: x.id }) })),
  ];
  const last = Math.max(0, ...tree().pages.filter((p) => p.parent === null).map((p) => p.sort));
  rows.unshift({ id: root, parent: null, db: null, kind: "page", title: "Imported from Notion", icon: "📦", body: summary, sort: last + 1, source: "notion" });
  bulkInsert(rows, who);
  return { root, ...counts, skipped: { images, other }, page: get(root) };
}
