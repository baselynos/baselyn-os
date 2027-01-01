// Pages: Notion-style pages and databases (AGENTS.md §6o). The shapes the server (server/pages.ts) and
// the UI (views/pages/) share, and the rules both sides apply: what a block is, what a database's properties and views
// are, what a value may be, and the inline-HTML allowlist. Pure: no DOM, no Node, so both sides and the tests import it.
//
// The model, in one breath: a page is a title, an icon and a list of blocks. A database is a page whose schema lists
// properties (columns) and views (table, board, calendar, gallery, list); its rows are pages too, each with property
// values and a body of its own. A relation links rows of two databases; the other database sees it as a computed
// "linked from" column (backrel) and can roll it up (a count, a sum, a percent done).

// ── ids ──────────────────────────────────────────────────
export const ID_RE = /^[a-z0-9]{12}$/;
export const isId = (v: unknown): v is string => typeof v === "string" && ID_RE.test(v);
const ALNUM = "abcdefghijklmnopqrstuvwxyz0123456789";
/** A fresh 12-character id (pages, blocks, properties, options, views). */
export function newId(): string {
  const a = new Uint8Array(12);
  globalThis.crypto.getRandomValues(a);
  return Array.from(a, (b) => ALNUM[b % 36]).join("");
}

// ── limits ───────────────────────────────────────────────
export const LIMITS = {
  title: 300, icon: 16, blocks: 4000, text: 20_000, depth: 3, props: 60, options: 200, views: 20, rows: 10_000,
  relation: 500, value: 5000, filters: 20, sorts: 5,
} as const;

// ── inline text: the allowlist ───────────────────────────
// A block's text is a small piece of HTML, the way a contenteditable line holds it. Only this survives, on the way in
// (the server, before anything is stored) and on the way out (the UI, before anything is shown):
//   b, i, u, s, code, br                       plain formatting (strong→b, em→i, strike/del→s)
//   a href="http(s)://… | mailto:…"            links; they open in a new tab, never javascript:, data: or anything else
//   span class="mention" data-ref="<page id>"  an @-link to a page (or a row); what backlinks are built from
//   span data-color="<color>"                  colored text
// Every other tag is dropped (its text kept, except script/style/template/iframe/object, which go entirely), every other
// attribute is dropped, and text is escaped. An agent or an import can hand the server anything; this is the gate.
export const COLORS = ["default", "grey", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"] as const;
export type Color = (typeof COLORS)[number];
const isColor = (v: unknown): v is Color => typeof v === "string" && (COLORS as readonly string[]).includes(v);
const DROP_WITH_CONTENT = new Set(["script", "style", "template", "iframe", "object", "embed", "noscript", "svg", "math", "head", "title", "textarea", "select"]);
const RENAME: Record<string, string> = { strong: "b", em: "i", strike: "s", del: "s" };
const SIMPLE = new Set(["b", "i", "u", "s", "code"]);
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,8}|#39);/gi, (m, e: string) => {
    const k = e.toLowerCase();
    if (k in ENTITIES) return ENTITIES[k];
    if (k.startsWith("#x")) { const n = parseInt(k.slice(2), 16); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ""; }
    if (k.startsWith("#")) { const n = parseInt(k.slice(1), 10); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ""; }
    return m;
  });
}
export const escapeText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (s: string) => escapeText(s).replace(/"/g, "&quot;");
/** A link the allowlist keeps: http(s) or mailto, nothing else. */
export function safeHref(raw: string): string | null {
  const v = decodeEntities(raw).trim().replace(/[\u0000-\u001f\u007f\s]+/g, "");
  if (/^https?:\/\/[^/]/i.test(v) || /^mailto:[^\s]+@/i.test(v)) return v.slice(0, 2000);
  return null;
}
function attrsOf(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tag))) out[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? "";
  return out;
}
/** Inline HTML → the allowlisted subset (see above). Idempotent: clean(clean(x)) === clean(x). */
export function cleanInline(html: unknown, max: number = LIMITS.text): string {
  if (typeof html !== "string" || !html) return "";
  const src = html.length > max * 4 ? html.slice(0, max * 4) : html;
  const out: string[] = [];
  const open: string[] = []; // the clean tags open right now (names as written out: b, i, a, span…)
  let dropDepth = 0, dropTag = "";
  const re = /<!--[\s\S]*?(?:-->|$)|<\/?([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)|(<)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const [whole, rawName, rest, text, lone] = m;
    if (text !== undefined || lone !== undefined) { if (!dropDepth) out.push(escapeText(decodeEntities(text ?? "<"))); continue; }
    if (!rawName) continue; // a comment
    const closing = whole[1] === "/";
    const name = rawName.toLowerCase();
    if (DROP_WITH_CONTENT.has(name)) {
      if (!closing && !/\/\s*$/.test(rest)) { if (!dropDepth) dropTag = name; if (name === dropTag) dropDepth++; }
      else if (closing && name === dropTag && dropDepth) dropDepth--;
      continue;
    }
    if (dropDepth) continue;
    if (name === "br") { out.push("<br>"); continue; }
    if (["div", "p", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre"].includes(name)) { if (closing && out.length) out.push("<br>"); continue; }
    const tag = RENAME[name] ?? name;
    if (closing) {
      const at = open.lastIndexOf(tag);
      if (at < 0) continue;
      while (open.length > at) out.push(`</${open.pop()}>`);
      continue;
    }
    const a = attrsOf(rest);
    if (SIMPLE.has(tag)) { out.push(`<${tag}>`); open.push(tag); continue; }
    if (tag === "a") {
      const href = a.href !== undefined ? safeHref(a.href) : null;
      if (!href) continue; // the text stays, the link goes
      out.push(`<a href="${escapeAttr(href)}" target="_blank" rel="noopener noreferrer">`); open.push("a");
      continue;
    }
    if (tag === "span") {
      if (/(^|\s)mention(\s|$)/.test(a.class ?? "") && isId(a["data-ref"])) { out.push(`<span class="mention" data-ref="${a["data-ref"]}">`); open.push("span"); continue; }
      if (isColor(a["data-color"]) && a["data-color"] !== "default") { out.push(`<span data-color="${a["data-color"]}">`); open.push("span"); continue; }
      out.push("<span>"); open.push("span"); // kept so its closing tag pairs up; carries nothing
      continue;
    }
  }
  while (open.length) out.push(`</${open.pop()}>`);
  let s = out.join("").replace(/<span><\/span>/g, "").replace(/(<br>)+$/, "");
  s = s.replace(/<span>([^<]*)<\/span>/g, "$1");
  if (s.length > max) s = cleanInline(s.slice(0, max), max * 2); // cut, then close whatever the cut left open
  return s;
}
/** The words in a block's text (for search, titles and previews): tags out, entities decoded, spaces tidied. */
export const plainText = (html: string) => decodeEntities(html.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]*>/g, "")).replace(/ /g, " ").replace(/[ \t]+/g, " ").trim();
/** The page ids a piece of inline text @-mentions. */
export function mentionsIn(html: string): string[] {
  const out = new Set<string>();
  for (const m of html.matchAll(/data-ref="([a-z0-9]{12})"/g)) out.add(m[1]);
  return [...out];
}

// ── blocks ───────────────────────────────────────────────
export const BLOCK_TYPES = ["text", "h1", "h2", "h3", "bullet", "number", "todo", "toggle", "quote", "callout", "divider", "code", "pagelink", "dbview"] as const;
export type BlockType = (typeof BLOCK_TYPES)[number];
export type Block = {
  id: string;
  type: BlockType;
  /** inline HTML (allowlisted); a code block's text is plain */
  text?: string;
  /** todo */
  checked?: boolean;
  /** toggle: open or closed; its body is `children` */
  open?: boolean;
  /** toggle body, or a list item's nested items */
  children?: Block[];
  /** callout */
  emoji?: string;
  color?: Color;
  /** code */
  lang?: string;
  /** pagelink: the page (or row) it links to */
  page?: string;
  /** dbview: the database shown here, which of its views, and a filter on top of the view's own */
  db?: string;
  view?: string;
  filter?: Filter[];
};
const isBlockType = (v: unknown): v is BlockType => typeof v === "string" && (BLOCK_TYPES as readonly string[]).includes(v);
const NEST = new Set<BlockType>(["toggle", "bullet", "number", "todo", "callout", "quote"]);
/** A block list as it may be stored: unknown types become text, ids made when missing or repeated, text cleaned, at
 *  most LIMITS.blocks in all and LIMITS.depth deep. */
export function cleanBlocks(raw: unknown, depth = 0, seen = new Set<string>(), count = { n: 0 }): Block[] {
  if (!Array.isArray(raw)) return [];
  const out: Block[] = [];
  for (const r of raw) {
    if (count.n >= LIMITS.blocks) break;
    if (!r || typeof r !== "object") continue;
    const x = r as Record<string, unknown>;
    const type: BlockType = isBlockType(x.type) ? x.type : "text";
    let id = isId(x.id) && !seen.has(x.id) ? x.id : newId();
    while (seen.has(id)) id = newId();
    seen.add(id); count.n++;
    const b: Block = { id, type };
    if (type === "code") b.text = typeof x.text === "string" ? x.text.slice(0, LIMITS.text) : "";
    else if (type !== "divider" && type !== "pagelink" && type !== "dbview") b.text = cleanInline(x.text);
    if (type === "todo") b.checked = x.checked === true;
    if (type === "toggle") b.open = x.open === true;
    if (type === "callout") { b.emoji = cleanIcon(x.emoji) || "💡"; if (isColor(x.color)) b.color = x.color; }
    if (type === "code" && typeof x.lang === "string") b.lang = x.lang.replace(/[^a-z0-9+#-]/gi, "").slice(0, 20);
    if (type === "pagelink") { if (!isId(x.page)) continue; b.page = x.page; }
    if (type === "dbview") {
      if (!isId(x.db)) continue;
      b.db = x.db;
      if (isId(x.view)) b.view = x.view;
      const f = cleanFilters(x.filter); if (f.length) b.filter = f;
    }
    if (NEST.has(type) && depth < LIMITS.depth && Array.isArray(x.children) && x.children.length) {
      const kids = cleanBlocks(x.children, depth + 1, seen, count);
      if (kids.length) b.children = kids;
    }
    if (type !== "text" && type !== "code" && isColor(x.color) && type !== "callout" && x.color !== "default") b.color = x.color;
    out.push(b);
  }
  return out;
}
/** Every block, depth first (toggle bodies and nested items included). */
export function* walk(blocks: Block[]): Generator<Block> {
  for (const b of blocks) { yield b; if (b.children) yield* walk(b.children); }
}
/** What a page's body says, as words (search), and which pages it points at (backlinks). */
export function bodyFacts(blocks: Block[]): { text: string; links: string[] } {
  const words: string[] = [];
  const links = new Set<string>();
  for (const b of walk(blocks)) {
    if (b.text) { words.push(b.type === "code" ? b.text : plainText(b.text)); if (b.type !== "code") for (const id of mentionsIn(b.text)) links.add(id); }
    if (b.page) links.add(b.page);
  }
  return { text: words.join("\n").slice(0, 200_000), links: [...links] };
}
/** One emoji (or a short word an import brought along): what a page or callout icon may be. */
export function cleanIcon(v: unknown): string {
  if (typeof v !== "string") return "";
  const s = v.trim().replace(/[<>&"'\u0000-\u001f]/g, "");
  return [...s].slice(0, 4).join("").slice(0, LIMITS.icon).trim();
}
export const cleanTitle = (v: unknown) => (typeof v === "string" ? plainText(v).replace(/\s+/g, " ").slice(0, LIMITS.title) : "");

// ── databases: properties ────────────────────────────────
export const PROP_TYPES = ["title", "text", "number", "select", "multi", "status", "date", "checkbox", "url", "email", "relation", "backrel", "rollup", "created", "updated"] as const;
export type PropType = (typeof PROP_TYPES)[number];
export const COMPUTED: readonly PropType[] = ["backrel", "rollup", "created", "updated"];
export type Option = { id: string; name: string; color: Color };
export type RollupFn = "count" | "count-where" | "percent-where" | "sum" | "avg" | "min" | "max";
/** How a number shows. "ungrouped" has no thousands comma: a year, or a code. */
export const NUMBER_FORMATS = ["number", "percent", "dollar", "ungrouped"] as const;
export type NumberFormat = (typeof NUMBER_FORMATS)[number];
/** A number the way its column shows it (`locale`: the reader's own when it's left out). */
export function numberText(n: number, format: NumberFormat = "number", locale?: string) {
  if (format === "percent") return `${n}%`;
  return n.toLocaleString(locale, format === "dollar" ? { style: "currency", currency: "USD" } : { useGrouping: format === "number" });
}
export type Prop = {
  id: string; name: string; type: PropType;
  /** select, multi, status */
  options?: Option[];
  /** number: how to show it */
  format?: NumberFormat;
  /** relation: the database it links to */
  to?: string;
  /** backrel: the database whose relation points here, and which of its properties that is */
  from?: string; via?: string;
  /** rollup: over which relation/backrel property, with what */
  rel?: string; fn?: RollupFn; of?: string; where?: string;
  /** synced from somewhere else (School): shown, never edited here */
  locked?: boolean;
};
export const PROP_LABEL: Record<PropType, string> = {
  title: "Title", text: "Text", number: "Number", select: "Select", multi: "Multi-select", status: "Status", date: "Date",
  checkbox: "Checkbox", url: "Link", email: "Email", relation: "Relation", backrel: "Linked from", rollup: "Rollup",
  created: "Created", updated: "Last edited",
};
const isPropType = (v: unknown): v is PropType => typeof v === "string" && (PROP_TYPES as readonly string[]).includes(v);
function cleanOptions(raw: unknown): Option[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>(), names = new Set<string>();
  const out: Option[] = [];
  for (const r of raw.slice(0, LIMITS.options)) {
    if (!r || typeof r !== "object") continue;
    const x = r as Record<string, unknown>;
    const name = cleanTitle(x.name).slice(0, 100);
    if (!name || names.has(name.toLowerCase())) continue;
    let id = isId(x.id) && !seen.has(x.id) ? x.id : newId();
    while (seen.has(id)) id = newId();
    seen.add(id); names.add(name.toLowerCase());
    out.push({ id, name, color: isColor(x.color) ? x.color : "default" });
  }
  return out;
}
const STATUS_DEFAULT = (): Option[] => [
  { id: newId(), name: "Not started", color: "grey" }, { id: newId(), name: "In progress", color: "yellow" }, { id: newId(), name: "Done", color: "green" },
];
// a status that says nothing is left to do: "Done" (the default list's) and its plain twins anywhere; School's others
// (lib/school.ts isDone) only on School's own status, because "Submitted" on someone's own list may still have a date to keep
const FINISHED = new Set(["done", "complete", "completed"]), SCHOOL_FINISHED = new Set(["submitted", "graded", "excused"]);
/** Whether a row is finished, so its dates aren't late: it has a status, and every one it has says so. One the owner
 *  called something else can't be told, so that row counts as open and its date still shows as late. */
export function rowFinished(props: Prop[], values: Record<string, Value>) {
  const said = props.filter((p) => p.type === "status").map((p) => {
    const name = p.options?.find((o) => o.id === values[p.id])?.name.trim().toLowerCase() ?? "";
    return FINISHED.has(name) || (!!p.locked && SCHOOL_FINISHED.has(name));
  });
  return said.length > 0 && said.every(Boolean);
}
/** A database's property list as it may be stored. Exactly one title property, always first; ids unique; options clean. */
export function cleanProps(raw: unknown): Prop[] {
  const list = Array.isArray(raw) ? raw.slice(0, LIMITS.props) : [];
  const seen = new Set<string>();
  const out: Prop[] = [];
  let title: Prop | null = null;
  for (const r of list) {
    if (!r || typeof r !== "object") continue;
    const x = r as Record<string, unknown>;
    const type: PropType = isPropType(x.type) ? x.type : "text";
    let id = isId(x.id) && !seen.has(x.id) ? x.id : newId();
    while (seen.has(id)) id = newId();
    const name = cleanTitle(x.name).slice(0, 100) || PROP_LABEL[type];
    const p: Prop = { id, name, type };
    if (type === "title") { if (title) continue; title = p; seen.add(id); continue; }
    if (type === "select" || type === "multi") p.options = cleanOptions(x.options);
    if (type === "status") { const o = cleanOptions(x.options); p.options = o.length ? o : STATUS_DEFAULT(); }
    if (type === "number") { const f = NUMBER_FORMATS.find((n) => n === x.format); if (f && f !== "number") p.format = f; }
    if (type === "relation") { if (!isId(x.to)) continue; p.to = x.to; }
    if (type === "backrel") { if (!isId(x.from) || !isId(x.via)) continue; p.from = x.from; p.via = x.via; }
    if (type === "rollup") {
      if (!isId(x.rel)) continue;
      p.rel = x.rel;
      p.fn = (["count", "count-where", "percent-where", "sum", "avg", "min", "max"] as const).find((f) => f === x.fn) ?? "count";
      if (isId(x.of)) p.of = x.of;
      if (typeof x.where === "string") p.where = x.where.slice(0, 100);
    }
    if (x.locked === true) p.locked = true;
    seen.add(id);
    out.push(p);
  }
  if (!title) { let id = newId(); while (seen.has(id)) id = newId(); title = { id, name: "Name", type: "title" }; }
  return [title, ...out];
}
export const titleProp = (props: Prop[]) => props.find((p) => p.type === "title")!;

// ── databases: views, filters, sorts ─────────────────────
export const VIEW_TYPES = ["table", "board", "calendar", "gallery", "list"] as const;
export type ViewType = (typeof VIEW_TYPES)[number];
export const FILTER_OPS = ["is", "is-not", "contains", "not-contains", "empty", "not-empty", "before", "after", "on-or-before", "on-or-after", "within-days", "checked", "unchecked", "gt", "lt"] as const;
export type FilterOp = (typeof FILTER_OPS)[number];
/** `values`: for "is" / "is-not" on a property with choices, the choices ticked (any of them; none ticked filters nothing). */
export type Filter = { prop: string; op: FilterOp; value?: string | number; values?: string[] };
/** The choices an "is" / "is-not" filter names: the ticked ones, or the one an older filter kept in `value`. */
export const filterValues = (f: Filter): string[] => (f.values?.length ? f.values : f.value !== undefined && f.value !== "" ? [String(f.value)] : []);
export type Sort = { prop: string; dir: "asc" | "desc" };
export type View = {
  id: string; name: string; type: ViewType;
  /** board: the select/status/multi property its columns come from */
  group?: string;
  /** table, list, gallery: the select/status/multi property its rows are split into groups by (each group folds shut) */
  sections?: string;
  /** calendar: the date property it lays rows out by */
  date?: string;
  /** gallery/board cards: which properties show on a card */
  show?: string[];
  /** table: hidden columns and column widths */
  hidden?: string[];
  widths?: Record<string, number>;
  filter?: Filter[];
  sort?: Sort[];
};
/** What a view can be grouped by: a property with a fixed set of choices. */
export const GROUPABLE: PropType[] = ["select", "status", "multi"];
function cleanFilters(raw: unknown): Filter[] {
  if (!Array.isArray(raw)) return [];
  const out: Filter[] = [];
  for (const r of raw.slice(0, LIMITS.filters)) {
    if (!r || typeof r !== "object") continue;
    const x = r as Record<string, unknown>;
    if (!isId(x.prop) || !(FILTER_OPS as readonly string[]).includes(x.op as string)) continue;
    const f: Filter = { prop: x.prop, op: x.op as FilterOp };
    if (typeof x.value === "string") f.value = x.value.slice(0, 200);
    else if (typeof x.value === "number" && Number.isFinite(x.value)) f.value = x.value;
    if (Array.isArray(x.values) && (f.op === "is" || f.op === "is-not")) {
      const v = [...new Set((x.values as unknown[]).filter((o): o is string => typeof o === "string" && !!o).map((o) => o.slice(0, 200)))].slice(0, 50);
      if (v.length) { f.values = v; delete f.value; }
    }
    out.push(f);
  }
  return out;
}
export function cleanViews(raw: unknown, props: Prop[]): View[] {
  const ids = new Set(props.map((p) => p.id));
  const list = Array.isArray(raw) ? raw.slice(0, LIMITS.views) : [];
  const seen = new Set<string>();
  const out: View[] = [];
  for (const r of list) {
    if (!r || typeof r !== "object") continue;
    const x = r as Record<string, unknown>;
    const type: ViewType = (VIEW_TYPES as readonly string[]).includes(x.type as string) ? (x.type as ViewType) : "table";
    let id = isId(x.id) && !seen.has(x.id) ? x.id : newId();
    while (seen.has(id)) id = newId();
    seen.add(id);
    const v: View = { id, name: cleanTitle(x.name).slice(0, 60) || VIEW_LABEL[type], type };
    if (isId(x.group) && ids.has(x.group)) v.group = x.group;
    if (isId(x.sections) && props.some((p) => p.id === x.sections && GROUPABLE.includes(p.type))) v.sections = x.sections;
    if (isId(x.date) && ids.has(x.date)) v.date = x.date;
    if (Array.isArray(x.show)) v.show = (x.show as unknown[]).filter((p): p is string => isId(p) && ids.has(p)).slice(0, LIMITS.props);
    if (Array.isArray(x.hidden)) v.hidden = (x.hidden as unknown[]).filter((p): p is string => isId(p) && ids.has(p)).slice(0, LIMITS.props);
    if (x.widths && typeof x.widths === "object") {
      const w = Object.entries(x.widths as Record<string, unknown>).filter(([k, n]) => ids.has(k) && typeof n === "number" && n >= 60 && n <= 900);
      if (w.length) v.widths = Object.fromEntries(w.map(([k, n]) => [k, Math.round(n as number)]));
    }
    const f = cleanFilters(x.filter).filter((q) => ids.has(q.prop)); if (f.length) v.filter = f;
    if (Array.isArray(x.sort)) {
      const s = (x.sort as unknown[]).filter((q): q is Sort => !!q && typeof q === "object" && isId((q as any).prop) && ids.has((q as any).prop))
        .slice(0, LIMITS.sorts).map((q) => ({ prop: q.prop, dir: q.dir === "desc" ? "desc" as const : "asc" as const }));
      if (s.length) v.sort = s;
    }
    out.push(v);
  }
  if (!out.length) out.push({ id: newId(), name: "Table", type: "table" });
  return out;
}
export const VIEW_LABEL: Record<ViewType, string> = { table: "Table", board: "Board", calendar: "Calendar", gallery: "Gallery", list: "List" };
export type Schema = { props: Prop[]; views: View[] };
export function cleanSchema(raw: unknown): Schema {
  const x = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const props = cleanProps(x.props);
  return { props, views: cleanViews(x.views, props) };
}
/** A new database: a title, Tags, a date and one table view. */
export function newSchema(): Schema {
  const props: Prop[] = [
    { id: newId(), name: "Name", type: "title" },
    { id: newId(), name: "Tags", type: "multi", options: [] },
    { id: newId(), name: "Date", type: "date" },
  ];
  return { props, views: [{ id: newId(), name: "Table", type: "table" }] };
}

// ── values ───────────────────────────────────────────────
export type Value = string | number | boolean | string[] | null;
export type Values = Record<string, Value>;
export const DATE_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/;
/** One property's value as it may be stored (computed and title properties store nothing: the title is the page's). */
export function cleanValue(p: Prop, v: unknown): Value | undefined {
  if (v === null) return null;
  switch (p.type) {
    case "text": return typeof v === "string" ? cleanInline(v, LIMITS.value) : undefined;
    case "number": return typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : undefined;
    case "select": case "status": return typeof v === "string" && p.options?.some((o) => o.id === v) ? v : undefined;
    case "multi": return Array.isArray(v) ? [...new Set(v.filter((o): o is string => typeof o === "string" && !!p.options?.some((x) => x.id === o)))] : undefined;
    case "date": return typeof v === "string" && DATE_RE.test(v) ? v : undefined;
    case "checkbox": return v === true || v === false ? v : undefined;
    case "url": return typeof v === "string" ? (v.trim() === "" ? null : safeHref(/^[a-z]+:/i.test(v.trim()) ? v : `https://${v.trim()}`)) ?? undefined : undefined;
    case "email": return typeof v === "string" && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(v.trim()) ? v.trim().slice(0, 300) : v === "" ? null : undefined;
    case "relation": return Array.isArray(v) ? [...new Set(v.filter(isId))].slice(0, LIMITS.relation) : undefined;
    default: return undefined; // title + computed
  }
}
/** A row's values against its database's properties: unknown properties dropped, bad values dropped. */
export function cleanValues(props: Prop[], raw: unknown): Values {
  const x = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out: Values = {};
  for (const p of props) {
    if (!(p.id in x)) continue;
    const v = cleanValue(p, x[p.id]);
    if (v !== undefined && v !== null && !(Array.isArray(v) && !v.length) && v !== "") out[p.id] = v;
  }
  return out;
}

// ── wire shapes ──────────────────────────────────────────
export type PageKind = "page" | "db";
/** A page in the tree (no body). */
export type PageNode = { id: string; parent: string | null; kind: PageKind; title: string; icon: string; fav: boolean; sort: number; updatedAt: string; source?: string;
  /** shared with the agents: they can read it and everything inside it, and add to it (AGENTS.md §6o) */
  agents?: boolean; madeBy?: string;
  /** kept in step with somewhere else (School): its name and the locked properties come from there */
  synced?: boolean;
  /** the project (server/projects.ts) it belongs to: it's listed under that project while the OS is scoped to it */
  project?: string };
/** A database row, as a view needs it. */
export type Row = { id: string; title: string; icon: string; values: Values; sort: number; createdAt: string; updatedAt: string; by: string; synced?: boolean };
/** One page in full. */
export type Page = PageNode & {
  /** the database this page is a row of, and its values (null for an ordinary page) */
  db: string | null; values: Values;
  body: Block[]; cover: string | null; rev: number; by: string; createdAt: string;
  /** kind "db": its properties and views, and its rows */
  schema?: Schema; rows?: Row[];
  /** pages and rows that link here */
  backlinks: { id: string; title: string; icon: string; db: string | null }[];
  /** a row: the database it belongs to, with its properties */
  table?: { id: string; title: string; icon: string; schema: Schema };
  /** the databases its relations, linked-from columns and rollups reach (their rows, for titles and math) */
  linked?: Record<string, Linked>;
};
export type Linked = { title: string; icon: string; schema: Schema; rows: Row[] };
export const COVERS = ["dusk", "olive", "amber", "sky", "rose", "grid"] as const;
export type Cover = (typeof COVERS)[number];

// ── views: filter, sort, group (used by the UI; the server stays out of presentation) ─────────────
/** Today on this device's own calendar (YYYY-MM-DD). Not toISOString: that's UTC, which is tomorrow by evening in the US. */
export const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const today = () => localDay();
const asText = (p: Prop, v: Value | undefined): string => {
  if (v === null || v === undefined) return "";
  if (p.type === "select" || p.type === "status") return p.options?.find((o) => o.id === v)?.name ?? "";
  if (p.type === "multi") return (v as string[]).map((id) => p.options?.find((o) => o.id === id)?.name ?? "").join(", ");
  if (typeof v === "string") return plainText(v);
  return String(v);
};
export type Computed = Record<string, Value>;
/** Does a row pass one filter? `get` reads a property's value for that row (stored or computed). */
export function passes(f: Filter, p: Prop | undefined, v: Value | undefined, title = ""): boolean {
  if (!p) return true;
  const val = p.type === "title" ? title : v;
  const empty = val === null || val === undefined || val === "" || (Array.isArray(val) && !val.length);
  const q = typeof f.value === "number" ? f.value : (f.value ?? "");
  switch (f.op) {
    case "empty": return empty;
    case "not-empty": return !empty;
    case "checked": return val === true;
    case "unchecked": return val !== true;
    case "is": case "is-not": if (Array.isArray(val) || p.options) {
      // a property with choices (or a relation): any of the ones named; none named filters nothing
      const want = filterValues(f); if (!want.length) return true;
      const hit = Array.isArray(val) ? val.some((x) => want.includes(x)) : typeof val === "string" && want.includes(val);
      return f.op === "is" ? hit : !hit;
    }
  }
  switch (f.op) {
    case "is": return Array.isArray(val) ? val.includes(String(q)) : p.type === "select" || p.type === "status" ? val === q : asText(p, val as Value).toLowerCase() === String(q).toLowerCase();
    case "is-not": return Array.isArray(val) ? !val.includes(String(q)) : p.type === "select" || p.type === "status" ? val !== q : asText(p, val as Value).toLowerCase() !== String(q).toLowerCase();
    case "contains": return (p.type === "title" ? String(val ?? "") : asText(p, val as Value)).toLowerCase().includes(String(q).toLowerCase());
    case "not-contains": return !(p.type === "title" ? String(val ?? "") : asText(p, val as Value)).toLowerCase().includes(String(q).toLowerCase());
    case "gt": return typeof val === "number" && val > Number(q);
    case "lt": return typeof val === "number" && val < Number(q);
    case "before": return typeof val === "string" && val.slice(0, 10) < String(q || today());
    case "after": return typeof val === "string" && val.slice(0, 10) > String(q || today());
    case "on-or-before": return typeof val === "string" && val.slice(0, 10) <= String(q || today());
    case "on-or-after": return typeof val === "string" && val.slice(0, 10) >= String(q || today());
    case "within-days": {
      if (typeof val !== "string") return false;
      const d = (Date.parse(val.slice(0, 10) + "T12:00:00Z") - Date.parse(today() + "T12:00:00Z")) / 864e5;
      return d >= 0 && d <= Number(q || 7);
    }
  }
}
export function compare(p: Prop | undefined, a: Value | undefined, b: Value | undefined, ta = "", tb = ""): number {
  if (!p) return 0;
  const x = p.type === "title" ? ta : a, y = p.type === "title" ? tb : b;
  const ex = x === null || x === undefined || x === "", ey = y === null || y === undefined || y === "";
  if (ex || ey) return ex === ey ? 0 : ex ? 1 : -1; // empties last
  if (typeof x === "number" && typeof y === "number") return x - y;
  if (typeof x === "boolean" && typeof y === "boolean") return Number(x) - Number(y);
  if ((p.type === "select" || p.type === "status") && p.options) return p.options.findIndex((o) => o.id === x) - p.options.findIndex((o) => o.id === y);
  return asText(p, x as Value).localeCompare(asText(p, y as Value), undefined, { numeric: true, sensitivity: "base" });
}
/** A row's computed values: linked-from rows, rollups, created and edited times. `all` is every database's rows, by id. */
export function computeRow(row: Row, props: Prop[], ctx: { rowsOf: (db: string) => Row[]; propsOf: (db: string) => Prop[] }): Computed {
  const out: Computed = {};
  const linked: Record<string, string[]> = {};
  for (const p of props) {
    if (p.type === "relation") linked[p.id] = (row.values[p.id] as string[] | undefined) ?? [];
    if (p.type === "backrel" && p.from && p.via) { const ids = ctx.rowsOf(p.from).filter((r) => ((r.values[p.via!] as string[] | undefined) ?? []).includes(row.id)).map((r) => r.id); linked[p.id] = ids; out[p.id] = ids; }
    if (p.type === "created") out[p.id] = row.createdAt;
    if (p.type === "updated") out[p.id] = row.updatedAt;
  }
  for (const p of props) {
    if (p.type !== "rollup" || !p.rel) continue;
    const relProp = props.find((q) => q.id === p.rel);
    const target = relProp?.type === "relation" ? relProp.to : relProp?.type === "backrel" ? relProp.from : undefined;
    if (!target) continue;
    const ids = new Set(linked[p.rel] ?? []);
    const rows = ctx.rowsOf(target).filter((r) => ids.has(r.id));
    const tProps = ctx.propsOf(target);
    const of = tProps.find((q) => q.id === p.of);
    const nums = of ? rows.map((r) => r.values[of.id]).filter((n): n is number => typeof n === "number") : [];
    const hit = (r: Row) => {
      if (!of) return false;
      const v = r.values[of.id];
      if (of.type === "checkbox") return v === true;
      if (of.type === "select" || of.type === "status") return !!p.where && of.options?.find((o) => o.id === v)?.name.toLowerCase() === p.where.toLowerCase();
      return v !== undefined && v !== null && v !== "";
    };
    switch (p.fn) {
      case "count": out[p.id] = rows.length; break;
      case "count-where": out[p.id] = rows.filter(hit).length; break;
      case "percent-where": out[p.id] = rows.length ? Math.round((rows.filter(hit).length / rows.length) * 100) : 0; break;
      case "sum": out[p.id] = nums.reduce((a, b) => a + b, 0); break;
      case "avg": out[p.id] = nums.length ? Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 100) / 100 : null; break;
      case "min": out[p.id] = nums.length ? Math.min(...nums) : null; break;
      case "max": out[p.id] = nums.length ? Math.max(...nums) : null; break;
    }
  }
  return out;
}
/** A view's rows: its filters (and an inline block's on top), then its sorts (else the manual order). */
export function viewRows(rows: Row[], props: Prop[], view: View, extra: Filter[] = [], computed: (r: Row) => Computed = () => ({})): Row[] {
  const byId = new Map(props.map((p) => [p.id, p]));
  const filters = [...(view.filter ?? []), ...extra];
  const val = (r: Row, id: string) => (id in r.values ? r.values[id] : computed(r)[id]);
  const out = rows.filter((r) => filters.every((f) => passes(f, byId.get(f.prop), val(r, f.prop), r.title)));
  const sorts = view.sort ?? [];
  const blank = (p: Prop | undefined, v: Value | undefined, t: string) => { const x = p?.type === "title" ? t : v; return x === null || x === undefined || x === "" || (Array.isArray(x) && !x.length); };
  return out.sort((a, b) => {
    for (const s of sorts) {
      const p = byId.get(s.prop), ea = blank(p, val(a, s.prop), a.title), eb = blank(p, val(b, s.prop), b.title);
      if (ea !== eb) return ea ? 1 : -1; // empties last, whichever way the sort runs
      const c = compare(p, val(a, s.prop), val(b, s.prop), a.title, b.title); if (c) return s.dir === "desc" ? -c : c;
    }
    return a.sort - b.sort;
  });
}
/** Board columns: one per option (in the property's order), then "No <property>" for the rest. */
export function groupRows(rows: Row[], p: Prop | undefined): { key: string; name: string; color: Color; rows: Row[] }[] {
  if (!p?.options) return [{ key: "", name: "All", color: "default", rows }];
  const cols = p.options.map((o) => ({ key: o.id, name: o.name, color: o.color, rows: [] as Row[] }));
  const none = { key: "", name: `No ${p.name}`, color: "default" as Color, rows: [] as Row[] };
  for (const r of rows) {
    const v = r.values[p.id];
    const keys = Array.isArray(v) ? v : typeof v === "string" ? [v] : [];
    const hits = cols.filter((c) => keys.includes(c.key));
    if (hits.length) for (const c of hits) c.rows.push(r); else none.rows.push(r);
  }
  return [...cols, none];
}
/** Fractional ordering: a sort key between two neighbours (either may be missing). */
export const between = (a?: number, b?: number) => (a === undefined && b === undefined ? 1 : a === undefined ? b! - 1 : b === undefined ? a + 1 : (a + b) / 2);
