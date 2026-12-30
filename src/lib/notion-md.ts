// Pages → Import from Notion, the pure half: Notion's "Markdown & CSV" export turned into Pages blocks, databases and
// values. server/pages-import.ts reads the zip and stores the result. Pure (no DOM, no Node) so it can be tested alone.
//
// What Notion's export looks like: every page is "<Title> <32 hex id>.md", the pages inside it are in a folder of the
// same name, a database is "<Title> <id>.csv" (newer exports add "<Title> <id>_all.csv" with every property) and its
// rows' own pages are in the folder "<Title> <id>/". Links between pages are relative paths to those files.
import { cleanInline, newId, type Block, type BlockType, type Prop, type PropType, type Value, type Option, COLORS } from "./pages-model.ts";

export const NOTION_ID = /([0-9a-f]{32})(?=(?:_all)?(?:\.md|\.csv)?$)/i;
/** "Reading list 1a2b…(32).md" → { title: "Reading list", id: "1a2b…" } (no id: the whole name is the title). */
export function nameOf(file: string): { title: string; id: string | null } {
  const base = file.split("/").pop()!.replace(/(_all)?\.(md|csv)$/i, "");
  const m = /^(.*?)\s+([0-9a-f]{32})$/i.exec(base);
  return m ? { title: m[1].trim(), id: m[2].toLowerCase() } : { title: base.trim(), id: null };
}
/** The Notion page ids a link points at: a relative path ending in "<id>.md" / ".csv" (URL-encoded or not). */
export function linkedId(href: string): string | null {
  let h = href;
  try { h = decodeURIComponent(href); } catch { /* a bare % */ }
  const own = /^page:([a-z0-9]{12})$/.exec(h.trim()); // how an agent links a page (blocksToMarkdown writes these)
  if (own) return own[1];
  const m = /([0-9a-f]{32})(?:_all)?\.(md|csv)(?:#.*)?$/i.exec(h) ?? /notion\.so\/[^\s)]*?([0-9a-f]{32})/i.exec(h);
  return m ? m[1].toLowerCase() : null;
}

// ── inline Markdown → the inline HTML Pages stores ───────
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** `ref(notionId)` gives the new page id for a link to another imported page (or null to keep it as plain text). */
export function inline(md: string, ref: (notionId: string) => string | null = () => null): string {
  const codes: string[] = [];
  let s = md.replace(/`([^`]+)`/g, (_, c) => `\u0000${codes.push(esc(c)) - 1}\u0000`);
  s = esc(s);
  s = s.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, alt) => (alt ? `🖼 ${alt}` : "🖼"));
  s = s.replace(/\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)(?:\s+&quot;[^&]*&quot;)?\)/g, (_, text: string, href: string) => {
    const nid = linkedId(href.replace(/&amp;/g, "&"));
    const to = nid ? ref(nid) : null;
    if (to) return `<span class="mention" data-ref="${to}">${text}</span>`;
    if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href)) return `<a href="${href}">${text}</a>`;
    return text;
  });
  s = s.replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, "<b>$2</b>");
  s = s.replace(/(^|[^*\w])\*(?=\S)(.+?)(?<=\S)\*(?!\*)/g, "$1<i>$2</i>").replace(/(^|[^_\w])_(?=\S)(.+?)(?<=\S)_(?!\w)/g, "$1<i>$2</i>");
  s = s.replace(/~~(?=\S)(.+?)(?<=\S)~~/g, "<s>$1</s>");
  s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[Number(i)]}</code>`);
  return cleanInline(s);
}

// ── a page's Markdown → blocks ───────────────────────────
type Line = { indent: number; text: string };
const indentOf = (raw: string) => { const m = /^[ \t]*/.exec(raw)![0]; return Math.floor(m.replace(/\t/g, "    ").length / 2); };
/** A Notion page's Markdown → blocks. `skipTitle` drops the leading "# Title" (it's the page's title), `skipProps` the
 *  "Key: Value" lines Notion writes under a database row's title (the values come from the CSV). */
export function markdownBlocks(md: string, ref: (notionId: string) => string | null = () => null, opts: { skipTitle?: boolean; skipProps?: boolean } = {}): { title: string; blocks: Block[]; images: number } {
  const raw = md.replace(/\r\n?/g, "\n").replace(/^﻿/, "").split("\n");
  let i = 0, title = "", images = 0;
  while (i < raw.length && !raw[i].trim()) i++;
  if (opts.skipTitle !== false && /^#\s+/.test(raw[i] ?? "")) { title = raw[i].replace(/^#\s+/, "").trim(); i++; }
  if (opts.skipProps) {
    let j = i; while (j < raw.length && !raw[j].trim()) j++;
    const start = j;
    while (j < raw.length && /^[^:\n]{1,60}:\s/.test(raw[j]) && !/^https?:/i.test(raw[j])) j++;
    if (j > start) i = j;
  }
  const lines: Line[] = raw.slice(i).map((r) => ({ indent: indentOf(r), text: r.replace(/^[ \t]+/, "") }));
  const root: Block[] = [];
  const stack: { indent: number; list: Block[] }[] = [{ indent: -1, list: root }];
  const listFor = (indent: number) => {
    while (stack.length > 1 && stack[stack.length - 1].indent >= indent) stack.pop();
    return stack[stack.length - 1].list;
  };
  const push = (indent: number, b: Block, nests: boolean) => {
    const list = listFor(indent);
    list.push(b);
    if (nests) stack.push({ indent, list: (b.children = []) });
  };
  for (let k = 0; k < lines.length; k++) {
    const { indent, text } = lines[k];
    if (!text.trim()) continue;
    if (/^```/.test(text)) {
      const lang = text.slice(3).trim();
      const body: string[] = [];
      for (k++; k < lines.length && !/^```/.test(lines[k].text); k++) body.push(raw[i + k].replace(new RegExp(`^[ \\t]{0,${indent * 2}}`), ""));
      push(indent, { id: newId(), type: "code", text: body.join("\n"), ...(lang ? { lang: lang.replace(/[^a-z0-9+#-]/gi, "").slice(0, 20) } : {}) }, false);
      continue;
    }
    if (/^<aside>/i.test(text)) {
      const body: string[] = [];
      for (; k < lines.length; k++) { const t = lines[k].text; body.push(t.replace(/<\/?aside>/gi, "")); if (/<\/aside>/i.test(t)) break; }
      const joined = body.map((x) => x.trim()).filter(Boolean);
      const emoji = /^(\p{Extended_Pictographic}[️‍\p{Extended_Pictographic}]*)/u.exec(joined[0] ?? "")?.[1];
      if (emoji) joined[0] = joined[0].slice(emoji.length).trim();
      push(indent, { id: newId(), type: "callout", emoji: emoji ?? "💡", text: joined.map((x) => inline(x.replace(/^<\/?p>|<\/?p>$/g, ""), ref)).filter(Boolean).join("<br>") }, false);
      continue;
    }
    if (/^(---+|\*\*\*+|___+)$/.test(text.trim())) { push(indent, { id: newId(), type: "divider" }, false); continue; }
    if (/^\|.*\|$/.test(text.trim())) { // a Markdown table: kept as monospaced text (a table isn't a database)
      const rows: string[] = [];
      for (; k < lines.length && /^\|.*\|$/.test(lines[k].text.trim()); k++) rows.push(lines[k].text.trim());
      k--;
      push(indent, { id: newId(), type: "code", text: rows.filter((r) => !/^\|[\s:|-]+\|$/.test(r)).join("\n") }, false);
      continue;
    }
    if (/^!\[[^\]]*\]\([^)]+\)\s*$/.test(text)) { images++; push(indent, { id: newId(), type: "text", text: inline(text, ref) }, false); continue; }
    let m: RegExpExecArray | null;
    if ((m = /^(#{1,6})\s+(.*)$/.exec(text))) { const type: BlockType = m[1].length === 1 ? "h1" : m[1].length === 2 ? "h2" : "h3"; push(indent, { id: newId(), type, text: inline(m[2], ref) }, false); continue; }
    if ((m = /^[-*+]\s+\[( |x|X)\]\s+(.*)$/.exec(text))) { push(indent, { id: newId(), type: "todo", checked: m[1].toLowerCase() === "x", text: inline(m[2], ref) }, true); continue; }
    if ((m = /^[-*+]\s+(.*)$/.exec(text))) { push(indent, { id: newId(), type: "bullet", text: inline(m[1], ref) }, true); continue; }
    if ((m = /^\d+[.)]\s+(.*)$/.exec(text))) { push(indent, { id: newId(), type: "number", text: inline(m[1], ref) }, true); continue; }
    if ((m = /^>\s?(.*)$/.exec(text))) {
      const q = [m[1]];
      while (k + 1 < lines.length && /^>\s?/.test(lines[k + 1].text)) { k++; q.push(lines[k].text.replace(/^>\s?/, "")); }
      push(indent, { id: newId(), type: "quote", text: q.map((x) => inline(x, ref)).join("<br>") }, false);
      continue;
    }
    // a link alone on its line to another page: Notion's sub-page / linked page block
    if ((m = /^\[([^\]]+)\]\(([^)\s]+)\)\s*$/.exec(text))) {
      const nid = linkedId(m[2]); const to = nid ? ref(nid) : null;
      if (to) { push(indent, { id: newId(), type: "pagelink", page: to }, false); continue; }
    }
    // a paragraph: lines until a blank line or a block marker
    const para = [text];
    while (k + 1 < lines.length && lines[k + 1].text.trim() && lines[k + 1].indent === indent && !/^(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|```|<aside>|\||!\[|---|\*\*\*)/.test(lines[k + 1].text)) { k++; para.push(lines[k].text); }
    push(indent, { id: newId(), type: "text", text: para.map((x) => inline(x, ref)).join("<br>") }, false);
  }
  const prune = (list: Block[]) => { for (const b of list) { if (b.children && !b.children.length) delete b.children; else if (b.children) prune(b.children); } };
  prune(root);
  return { title, blocks: root, images };
}

// ── CSV ──────────────────────────────────────────────────
/** RFC 4180 CSV (quotes, doubled quotes, newlines inside quotes, a BOM). */
export function parseCsv(text: string): string[][] {
  const s = text.replace(/^﻿/, "");
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; continue; }
    if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && s[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== ""));
}

// ── a column's type, from its header and values ──────────
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
/** Notion's dates: "October 4, 2026", "October 4, 2026 3:00 PM", "2026/10/04", "2026-10-04", "Oct 4, 2026", a range "… → …". */
export function parseDate(v: string): string | null {
  const s = v.split(/\s+→\s+|\s+->\s+/)[0].trim();
  let m = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?/.exec(s);
  if (m) return fmt(+m[1], +m[2], +m[3], m[4] ? +m[4] : null, m[5] ? +m[5] : null);
  m = /^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})(?:\s+(\d{1,2}):(\d{2})\s*(AM|PM)?)?/i.exec(s);
  if (m) {
    const mo = MONTHS.findIndex((x) => x.startsWith(m![1].toLowerCase().slice(0, 3))) + 1;
    if (!mo) return null;
    let h = m[4] ? +m[4] : null;
    if (h !== null && m[6]) { if (m[6].toUpperCase() === "PM" && h < 12) h += 12; if (m[6].toUpperCase() === "AM" && h === 12) h = 0; }
    return fmt(+m[3], mo, +m[2], h, m[5] ? +m[5] : null);
  }
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s); // US style
  if (m) return fmt(+m[3], +m[1], +m[2], null, null);
  return null;
}
const fmt = (y: number, mo: number, d: number, h: number | null, mi: number | null) => {
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || y < 1900 || y > 2200) return null;
  const day = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  return h === null ? day : `${day}T${String(h).padStart(2, "0")}:${String(mi ?? 0).padStart(2, "0")}`;
};
const NUM = /^[-+]?\$?\s?[\d,]*\.?\d+\s?%?$/;
export const parseNumber = (v: string) => { const n = Number(v.replace(/[$,%\s]/g, "")); return Number.isFinite(n) ? n : null; };
/** Relation cells: "Psychology (Psychology%20abc….md), Biology (…)" → the linked Notion ids. */
export function relationIds(v: string): string[] {
  const out: string[] = [];
  for (const m of v.matchAll(/\(([^()]*?[0-9a-f]{32}[^()]*?)\)/gi)) { const id = linkedId(m[1]); if (id) out.push(id); }
  for (const m of v.matchAll(/notion\.so\/\S*?([0-9a-f]{32})/gi)) out.push(m[1].toLowerCase());
  return [...new Set(out)];
}
/** Split a multi-select cell: "Psych, Biology" (Notion doesn't quote options with commas, so neither do we). */
export const splitMulti = (v: string) => v.split(/,\s*/).map((x) => x.trim()).filter(Boolean);

export type Column = { name: string; type: PropType; format?: Prop["format"]; options?: Option[] };
/** What a CSV column holds. The first column is always the title. */
export function inferColumn(name: string, values: string[], first: boolean): Column {
  if (first) return { name, type: "title" };
  const vs = values.map((v) => v.trim()).filter(Boolean);
  const n = vs.length;
  const lower = name.toLowerCase();
  if (!n) return { name, type: /date|due|deadline|when/.test(lower) ? "date" : "text" };
  if (vs.every((v) => relationIds(v).length > 0)) return { name, type: "relation" };
  if (vs.every((v) => /^(yes|no|true|false)$/i.test(v))) return { name, type: "checkbox" };
  if (vs.every((v) => parseDate(v))) return { name, type: "date" };
  if (vs.every((v) => NUM.test(v))) return { name, type: "number", ...(vs.some((v) => v.includes("$")) ? { format: "dollar" as const } : vs.some((v) => v.endsWith("%")) ? { format: "percent" as const } : {}) };
  if (vs.every((v) => /^https?:\/\/\S+$/i.test(v))) return { name, type: "url" };
  if (vs.every((v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v))) return { name, type: "email" };
  const avg = vs.reduce((a, v) => a + v.length, 0) / n;
  const tokens = vs.flatMap(splitMulti);
  const distinctTokens = new Set(tokens.map((t) => t.toLowerCase())).size;
  const distinct = new Set(vs.map((v) => v.toLowerCase())).size;
  const few = (k: number) => k <= Math.max(12, Math.ceil(n / 3)) && k <= 60;
  const options = (list: string[]) => {
    const seen = new Map<string, string>();
    for (const t of list) if (!seen.has(t.toLowerCase())) seen.set(t.toLowerCase(), t);
    return [...seen.values()].slice(0, 200).map((t, i) => ({ id: newId(), name: t.slice(0, 100), color: COLORS[1 + (i % (COLORS.length - 1))] }));
  };
  if (/^status$/i.test(name) && few(distinct)) return { name, type: "status", options: options(vs) };
  if (vs.some((v) => v.includes(",")) && few(distinctTokens) && tokens.every((t) => t.length <= 40)) return { name, type: "multi", options: options(tokens) };
  // a select only when values repeat (or the name says it's a category): two different course codes are just text
  if (few(distinct) && avg <= 40 && n >= 2 && (distinct < n || /type|category|priority|kind|stage|level|group|tier/i.test(name))) return { name, type: "select", options: options(vs) };
  return { name, type: "text" };
}
/** One CSV cell → a value for its column (relations are resolved by the caller, which knows the new ids). */
export function cellValue(col: Column, raw: string): Value | undefined {
  const v = raw.trim();
  if (!v) return undefined;
  switch (col.type) {
    case "text": return esc(v).replace(/\n/g, "<br>").slice(0, 5000);
    case "number": return parseNumber(v) ?? undefined;
    case "date": return parseDate(v) ?? undefined;
    case "checkbox": return /^(yes|true)$/i.test(v);
    case "url": return /^https?:\/\//i.test(v) ? v.slice(0, 2000) : undefined;
    case "email": return v.slice(0, 300);
    case "select": case "status": return col.options?.find((o) => o.name.toLowerCase() === v.toLowerCase())?.id;
    case "multi": { const ids = splitMulti(v).map((t) => col.options?.find((o) => o.name.toLowerCase() === t.toLowerCase())?.id).filter((x): x is string => !!x); return ids.length ? ids : undefined; }
    default: return undefined;
  }
}

// ── blocks → Markdown (what agents read: AGENTS.md §6o) ──
const unInline = (html: string, title: (id: string) => string) => html
  .replace(/<span class="mention" data-ref="([a-z0-9]{12})">[^<]*<\/span>/g, (_, id) => `[${title(id)}](page:${id})`)
  .replace(/<a href="([^"]+)"[^>]*>(.*?)<\/a>/g, "[$2]($1)")
  .replace(/<\/?b>/g, "**").replace(/<\/?i>/g, "*").replace(/<\/?s>/g, "~~").replace(/<\/?u>/g, "").replace(/<code>(.*?)<\/code>/g, "`$1`")
  .replace(/<br>/g, "\n").replace(/<[^>]+>/g, "")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
/** A page body as Markdown. `title(id)` names a linked page; a database shown on the page becomes a line saying so. */
export function blocksToMarkdown(blocks: Block[], title: (id: string) => string = () => "a page", depth = 0): string {
  const pad = "  ".repeat(depth), out: string[] = [];
  let n = 0;
  for (const b of blocks) {
    const t = b.text !== undefined && b.type !== "code" ? unInline(b.text, title) : b.text ?? "";
    n = b.type === "number" ? n + 1 : 0;
    switch (b.type) {
      case "h1": out.push(`${pad}# ${t}`); break;
      case "h2": out.push(`${pad}## ${t}`); break;
      case "h3": out.push(`${pad}### ${t}`); break;
      case "bullet": out.push(`${pad}- ${t}`); break;
      case "number": out.push(`${pad}${n}. ${t}`); break;
      case "todo": out.push(`${pad}- [${b.checked ? "x" : " "}] ${t}`); break;
      case "toggle": out.push(`${pad}- ${t}`); break;
      case "quote": out.push(t.split("\n").map((l) => `${pad}> ${l}`).join("\n")); break;
      case "callout": out.push(`${pad}> ${b.emoji ?? "💡"} ${t}`); break;
      case "code": out.push(`${pad}\`\`\`${b.lang ?? ""}\n${t}\n${pad}\`\`\``); break;
      case "divider": out.push(`${pad}---`); break;
      case "pagelink": out.push(`${pad}[${title(b.page!)}](page:${b.page})`); break;
      case "dbview": out.push(`${pad}[Database: ${title(b.db!)}](page:${b.db})`); break;
      default: out.push(`${pad}${t}`);
    }
    if (b.children?.length) out.push(blocksToMarkdown(b.children, title, depth + 1));
  }
  return out.filter((x) => x !== "").join("\n");
}
