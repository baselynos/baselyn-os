// Pages on the phone: the owner's own pages and databases, to read. A page shows as Markdown, a database as its rows
// (one tab per view, in that view's order), a row with its values. Read-only: writing stays on the OS.
//   ""          the top pages, favorites first         recent      what changed lately
//   p/<id>      one page, database or row              p/<id>/v/<view>   a database through another of its views
import { blocksToMarkdown } from "../../../src/lib/notion-md.ts";
import { bodyFacts, computeRow, plainText, viewRows, walk, type Block, type Page, type PageNode, type Prop, type Row } from "../../../src/lib/pages-model.ts";
import * as pages from "../../pages.ts";
import * as projects from "../../projects.ts";
import { count, cut, definePage, doc, fail, fields, finder, lookup, markdown, pathTo, row, say, section, shown as covered, slice, text, to, type PageBlock, type PageCtx } from "./kit.ts";

const GONE = "That page is no longer there. Go back and open it again.", MAX_TEXT = 60_000;
const name = (page: { title: string }) => cut(covered(page.title), 100) || "Untitled";
const changed = (at: string) => say.lately(at);
const open = (id: string) => to.path(pathTo("p", id));
const tag = (page: { kind: string; db?: string | null }) => page.db ? "Row" : page.kind === "db" ? "Table" : "Page";

// ---- the lists ----

function nodeRow(node: PageNode, all: PageNode[], ctx: PageCtx): PageBlock {
  const inside = all.filter((other) => other.parent === node.id).length;
  const project = node.project && ctx.on("projects") ? projects.find(node.project)?.name ?? "" : "";
  return row(name(node), { lead: { tag: tag(node) }, sub: [inside ? `${inside} inside` : "", cut(project, 40), `changed ${changed(node.updatedAt)}`].filter(Boolean).join(" · "), open: open(node.id) });
}
const TABS = (recent: boolean) => [{ label: "Pages", path: "", on: !recent }, { label: "Recent", path: "recent", on: recent }];

function list(ctx: PageCtx) {
  const all = pages.tree().pages, more = { tabs: TABS(false), search: { hint: "Find a page" }, sub: count(all.length, "page") };
  if (ctx.q) {
    // (the OS's own search reads the pages as written: a hit stays only when the words shown for it still match)
    const has = finder(ctx.q), found = pages.search(ctx.q, 40).results.filter((hit) => has(String(hit.title ?? ""), String(hit.snippet ?? "").replace(/[«»]/g, "")));
    return doc("Pages", [found.length ? section("Found", found.length) : null,
      ...found.map((hit) => row(name(hit as { title: string; icon: string }), { lead: { tag: tag(hit as { kind: string; db: string | null }) }, sub: cut(String(hit.snippet ?? "").replace(/[«»]/g, ""), 140), open: open(String(hit.id)) }))],
    { ...more, empty: "No page matches that." });
  }
  const favorites = all.filter((node) => node.fav), featured = favorites.slice(0, 20);
  const inFavorites = new Set(featured.map((node) => node.id));
  const top = all.filter((node) => !node.parent && !inFavorites.has(node.id));
  const { rows, next } = slice(top, ctx.cursor);
  return doc("Pages", [
    ...(favorites.length && !ctx.cursor ? [section("Favorites", favorites.length), ...featured.map((node) => nodeRow(node, all, ctx))] : []),
    rows.length && !ctx.cursor ? section(featured.length ? "Other Pages" : "All Pages", top.length) : null,
    ...rows.map((node) => nodeRow(node, all, ctx)),
  ], { ...more, empty: "No pages yet. Make one in Pages on your OS.", next });
}

function recent() {
  const found = pages.recent(40).recent;
  return doc("Pages", found.map((hit) => row(name(hit as { title: string; icon: string }), { lead: { tag: tag(hit as { kind: string; db: string | null }) }, open: open(String(hit.id)) })),
    { tabs: TABS(true), sub: "Changed lately", empty: "Nothing has changed lately." });
}

// ---- one page ----

const LISTS = ["bullet", "number", "todo", "toggle"];
/** A page's words as Markdown the phone can show: one paragraph per block, a list kept together, and a link to another
 *  page read as its name (the rows under the words open them). */
function words(page: Page, titleOf: (id: string) => string): PageBlock[] {
  const parts: Block[][] = [];
  for (const block of page.body) {
    const before = parts.at(-1);
    if (before && LISTS.includes(block.type) && before[0].type === block.type) before.push(block);
    else parts.push([block]);
  }
  const whole = covered(parts.map((part) => blocksToMarkdown(part, titleOf)).filter(Boolean).join("\n\n").replace(/\[Database: (?=[^\]]+\]\(page:)/g, "[Table: ").replace(/\[([^\]]*)\]\(page:[a-z0-9]{12}\)/g, "$1")).trim(); // (covered whole, before it is cut to length)
  return whole ? [markdown(whole.slice(0, MAX_TEXT)), ...(whole.length > MAX_TEXT ? [text("The rest of this page is on your OS.", "quiet")] : [])] : [];
}

function numberWords(value: number, format: Prop["format"]) {
  return format === "percent" ? `${value}%` : format === "dollar" ? value.toLocaleString("en-US", { style: "currency", currency: "USD" }) : value.toLocaleString("en-US");
}
function dateWords(value: string) {
  const [day, clock] = value.split("T");
  if (!clock) return say.day(day);
  const [hour, minute] = clock.split(":").map(Number);
  return `${say.day(day)} ${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
}
/** One value of a row in words: a choice by its name, a linked row by its title, a date written out. */
function valueWords(prop: Prop, value: unknown, rowsOf: (db: string) => Row[]): string {
  if (value === undefined || value === null || value === "") return "";
  const names = (ids: unknown, from: { id: string; name?: string; title?: string }[]) => (Array.isArray(ids) ? ids : []).map((id) => from.find((item) => item.id === id)).map((item) => item?.name ?? item?.title ?? "").filter(Boolean).join(", ");
  switch (prop.type) {
    case "text": return cut(plainText(String(value)), 300);
    case "number": return typeof value === "number" ? numberWords(value, prop.format) : "";
    case "select": case "status": return names([value], prop.options ?? []);
    case "multi": return names(value, prop.options ?? []);
    case "date": return dateWords(String(value));
    case "checkbox": return value ? "Yes" : "No";
    case "url": return cut(String(value).replace(/^https?:\/\//, ""), 80);
    case "email": return String(value);
    case "relation": return names(value, rowsOf(prop.to ?? ""));
    case "backrel": return names(value, rowsOf(prop.from ?? ""));
    case "rollup": return typeof value === "number" ? (prop.fn === "percent-where" ? `${value}%` : value.toLocaleString("en-US")) : "";
    case "created": case "updated": return say.when(String(value));
    default: return "";
  }
}
/** Every value of a row, stored and worked out, by property. */
function valuesOf(item: Row, props: Prop[], rowsOf: (db: string) => Row[], propsOf: (db: string) => Prop[]) {
  const worked = computeRow(item, props, { rowsOf, propsOf });
  return props.filter((prop) => prop.type !== "title").map((prop) => ({ prop, words: valueWords(prop, worked[prop.id] ?? item.values[prop.id], rowsOf) }));
}
// a row's line under its name: its first few values, a ticked box by the box's name
const brief = (values: { prop: Prop; words: string }[]) => values.filter(({ prop }) => prop.type !== "created" && prop.type !== "updated")
  .map(({ prop, words: said }) => prop.type === "checkbox" ? (said === "Yes" ? prop.name : "") : prop.type === "number" || prop.type === "rollup" ? (said ? `${prop.name} ${said}` : "") : said)
  .filter(Boolean).slice(0, 3).map((said) => cut(said, 40)).join(" · ");

function one(id: string, view: string | undefined, ctx: PageCtx) {
  let page: Page;
  try { page = pages.get(id); } catch { return fail("not-found", "That page is no longer in Pages."); }
  const all = pages.tree().pages, known = new Map(all.map((node) => [node.id, node.title]));
  const titleOf = (other: string) => known.get(other) || (() => { try { return pages.get(other).title; } catch { return ""; } })() || "a page";
  const inside = all.filter((node) => node.parent === page.id);
  // the pages and tables its words point at
  const childIds = new Set(inside.map((node) => node.id));
  const links = [...new Set([...bodyFacts(page.body).links, ...[...walk(page.body)].flatMap((block) => block.db ? [block.db] : [])])].filter((other) => other !== page.id && !childIds.has(other)).slice(0, 20);
  const around: (PageBlock | null)[] = [
    ...(inside.length ? [section("Inside It", inside.length), ...inside.slice(0, 40).map((node) => nodeRow(node, all, ctx))] : []),
    ...(links.length ? [section("Links on This Page", links.length), ...links.map((other) => row(cut(titleOf(other), 100), { open: open(other) }))] : []),
    ...(page.backlinks.length ? [section("Linked From", page.backlinks.length), ...page.backlinks.slice(0, 10).map((from) => row(name(from), { lead: { tag: tag({ kind: "page", db: from.db }) }, open: open(from.id) }))] : []),
  ];

  if (page.kind === "db" && page.schema) {
    const { props, views } = page.schema, rows = page.rows ?? [];
    const rowsOf = (db: string) => db === page.id ? rows : page.linked?.[db]?.rows ?? [], propsOf = (db: string) => db === page.id ? props : page.linked?.[db]?.schema.props ?? [];
    const shown = view ? lookup(views.find((item) => item.id === view), GONE) : views[0];
    const find = ctx.q, has = finder(find);
    const lines = (shown ? viewRows(rows, props, shown, [], (item) => computeRow(item, props, { rowsOf, propsOf })) : rows)
      .map((item) => ({ item, said: brief(valuesOf(item, props, rowsOf, propsOf)) })).filter(({ item, said }) => has(item.title, said));
    const { rows: part, next } = slice(lines, ctx.cursor);
    return doc(name(page), [
      ...(ctx.cursor ? [] : words(page, titleOf)),
      part.length && !ctx.cursor ? section(find ? "Found" : "Rows", lines.length) : null,
      ...part.map(({ item, said }) => row(name(item), { sub: said, open: open(item.id) })),
      ...(next || ctx.cursor || find ? [] : around),
    ], {
      sub: count(rows.length, "row"), search: { hint: "Find a row" }, next,
      ...(views.length > 1 ? { tabs: views.slice(0, 8).map((item, i) => ({ label: cut(item.name, 24) || "View", path: i === 0 ? pathTo("p", page.id) : pathTo("p", page.id, "v", item.id), on: item === shown })) } : {}),
      empty: find ? "No row matches that." : rows.length ? "Nothing in this view." : "This table has no rows yet.",
    });
  }
  if (view) return fail("not-found", GONE);

  const table = page.table;
  const facts = table ? valuesOf({ id: page.id, title: page.title, icon: page.icon, values: page.values, sort: page.sort, createdAt: page.createdAt, updatedAt: page.updatedAt, by: page.by },
    table.schema.props, (db) => page.linked?.[db]?.rows ?? [], (db) => page.linked?.[db]?.schema.props ?? []) : [];
  const sites = facts.filter(({ prop }) => prop.type === "url").flatMap(({ prop }) => to.url(String(page.values[prop.id] ?? "")) ? [row(cut(prop.name, 60), { sub: "Opens in your browser", open: to.url(String(page.values[prop.id])) })] : []);
  return doc(name(page), [
    fields(...facts.map(({ prop, words: said }) => ({ label: cut(prop.name, 40), value: said }))),
    ...sites,
    ...words(page, titleOf),
    ...around,
    table ? row(`In ${name(table)}`, { lead: { tag: "Table" }, open: open(table.id) }) : null,
  ], { sub: table ? `A row of ${cut(table.title, 60) || "a table"}` : `Changed ${changed(page.updatedAt)}`, empty: "This page is empty." });
}

export default definePage({
  area: "pages",
  fact: () => ({ fact: count(pages.tree().pages.length, "page") }),
  page(ctx) {
    const [first, id, part, view, extra] = ctx.parts;
    if (!first) return list(ctx);
    if (first === "recent" && !id) return recent();
    if (first === "p" && id && !extra && (!part || (part === "v" && view))) return one(id, view, ctx);
    return fail("not-found", GONE);
  },
});
