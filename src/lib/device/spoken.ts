// A written reply as a person would say it. The same file in the OS (src/lib/device/spoken.ts) and the app
// (app/src/device/spoken.ts), like names.ts and pack.ts: change both. Pure, so both can test it.
//
//   spokenReply(md, "main")  the point of it: the opening, a short list's items, what it asks and the answers it offers. Says when there's more.
//   spokenReply(md, "all")   every sentence, with the things nobody reads out loud named instead (code, a table, a page).
//
// Nothing is reworded or added to what the reply claims: sentences are kept or left out whole.
export type ReadAmount = "main" | "all";
export const READ_AMOUNT: ReadAmount = "main";
export const readAmount = (value: unknown): ReadAmount => (value === "all" ? "all" : READ_AMOUNT);

export const MORE = "The rest is on your screen.";
const WHOLE = 360;   // a reply this short is read whole
const LEAD = 300;    // about 20 seconds of opening
const BARE = 90;     // less than this isn't an opening yet
const ITEMS = 5;     // a longer list is counted, not read
const ITEM = 150;    // a longer item is told by its first sentence, or counted

type Block =
  | { kind: "text" | "heading"; text: string }
  | { kind: "list"; items: string[] }
  | { kind: "code" | "page" | "draft" }
  | { kind: "picks"; items: string[] }
  | { kind: "table"; columns: string[]; rows: number };

const EXT = "html?|md|txt|pdf|docx?|xlsx?|pptx?|csv|json|ya?ml|toml|tsx?|jsx?|mjs|cjs|py|sh|swift|kt|css|sql|log|png|jpe?g|webp|gif|svg|heic|mp4|mov|webm|mp3|wav|m4a|zip|apk|ipa";
const FILE = new RegExp(`^[^\\n]*\\.(?:${EXT})(?::\\d+(?::\\d+)?)?$`, "i");
const HTML_TAG = /<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>/gi;
const PAGE = /<!doctype html|<html[\s>]|<(?:body|head|div|section|table|svg|main)[\s>][\s\S]*<\/(?:body|head|div|section|table|svg|main)>/i;
// letters and digits run together: a commit, a message id, a task number. Never a word, a year or a plain number.
const ID = /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,64}\b|\b[a-z]?[0-9a-f]{8}-[0-9a-f-]{8,}\b|\b[a-z]{1,3}(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{8,}\b|\b[A-Z]{2,}-\d{6,}(?:-\d+)?\b|\b0\d{6,}\b|#\d{6,}\b|\b[A-Z]\d{6,}\b/g;

/** "/Volumes/x/2026-12-24_left-bar__claude.html" -> "left bar" */
export function fileName(path: string): string {
  let name = path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
  name = name.replace(/:\d+(?::\d+)?$/, "").replace(new RegExp(`\\.(?:${EXT})$`, "i"), "")
    .replace(/__[a-z]+$/i, "").replace(/^\d{4}-\d{2}-\d{2}[ _-]*/, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  return /\p{L}/u.test(name) ? name : "";
}

/** What's inside `backticks`: a word or two stays, a file is named, anything typed into a computer is left out. */
function code(raw: string): string {
  const c = raw.trim();
  if (FILE.test(c) || /^(?:~|\.{0,2})?\/\S/.test(c)) return fileName(c) || "a file";
  if (c.length > 40 || /[{}()[\]<>|=;$\\]|--|\s-\w|::|\/\w+\//.test(c)) return "";
  return c.replace(/(?<=\w)_(?=\w)/g, " ");
}

/** One stretch of words with its marks taken off. */
function words(raw: string): string {
  let t = raw;
  t = t.replace(/!\[([^[\]]{0,400})\]\((?:<[^>\n]*>|(?:[^()\n]|\([^)\n]*\))*)\)/g, (_m, alt) => alt);
  t = t.replace(/\[\[(?:[^[\]|\n]{0,400}\|)?([^[\]\n]{1,400})\]\]/g, (_m, to) => (to.includes("/") ? fileName(to) : to));
  t = t.replace(/\[([^[\]\n]{1,400})\]\((?:<[^>\n]*>|(?:[^()\n]|\([^)\n]*\))*)\)/g, (_m, label) => (FILE.test(label.trim()) ? fileName(label.trim()) || "a file" : label));
  t = t.replace(/`([^`\n]+)`/g, (_m, c) => code(c));
  t = t.replace(HTML_TAG, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
  t = t.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s)>\]]*[^\s)>\].,;:!?]/gi, "a link");
  // a bare path or file name: its name, so "saved to /Volumes/a/b/plan.html" is "saved to plan"
  t = t.replace(/(?<![\w/])(?:~|\.{1,2})?\/(?:[\w.@-]+\/)+[\w.@-]*[\w/-]/g, (p) => fileName(p) || "a file");
  t = t.replace(new RegExp(`\\b[\\w-]+(?:\\.[\\w-]+)*[\\w-]\\.(?:${EXT})(?::\\d+)*(?![\\w])`, "gi"), (f) => (/^(?:three|node|next|vue|d3)\.js$/i.test(f) ? f.replace(/\.js$/i, " J S") : fileName(f)));
  t = t.replace(ID, "\u0002").replace(/\u0002\s*(?:→|=>)\s*|\u0002/g, "");
  t = t.replace(/(\*\*\*|\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, "$2").replace(/(^|[\s("“])[*_](?=\S)([^*_\n]+?)[*_](?=[\s).,!?:;"”]|$)/g, "$1$2").replace(/~~(.+?)~~/g, "$1").replace(/\*\*/g, "");
  t = t.replace(/(?<=[a-z]{2})_(?=[a-z])/g, " ").replace(/(?<=\b[a-z]{3,}-[a-z]{3,})-(?=[a-z]{3,}\b)/g, " ");
  // an emoji often stands where the full stop would: "Nice one 🎉 Phone upright" is two sentences
  t = t.replace(/(?<=[\p{L}\p{N}"”'’)])\s*(?:\p{Extended_Pictographic}[\p{Emoji_Modifier}\uFE0F\u200D]*)+\s+(?=[\p{Lu}“"])/gu, ". ");
  t = t.replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\uFE0F\u200D]/gu, "");
  t = t.replace(/\s*(?:→|⟶|➜|=>)\s*/g, " to ").replace(/[•·]/g, ",").replace(/(?<![\w~])~\s?(?=\$?\d)/g, "about ");
  // what's left when the thing between them went: "()", "( , )", "commit ."
  for (let i = 0; i < 2; i++) t = t.replace(/[([]\s*[,;:/&+-]*\s*[)\]]/g, "").replace(/([([])\s*[,;:]\s*/g, "$1").replace(/\s*[,;:]\s*([)\]])/g, "$1");
  t = t.replace(/\b(?:commit|branch|build id|id|hash|sha|task|message|session)\s*(?=[,.;:)]|$)/gi, (m, at: number, all: string) => (at && raw.length !== all.length && /(?:\b(?:as|in|at|is|to|from|on)\s)$/i.test(all.slice(0, at)) ? "" : m));
  t = t.replace(/\b(?:as|at|in|from|is|to|on)(?=\s*[,.;)](?:\s|$))/gi, (m, at: number, all: string) => (/\s$/.test(all.slice(0, at)) && !raw.includes(all.slice(Math.max(0, at - 12), at + m.length + 1)) ? "" : m));
  return t.replace(/[ \t\n]+/g, " ").replace(/ +([.,!?;:)])/g, "$1").replace(/([,;:])(?:\s*[,;:])+/g, "$1").replace(/([.!?])\s*[,;:](?=\s|$)/g, "$1").replace(/,\s*([.!?])/g, "$1").replace(/\.{2}(?!\.)/g, ".").trim();
}

function blocks(md: string): Block[] {
  let t = md.replace(/\r\n?/g, "\n").replace(/^[ \t]*MEDIA:\S.*$/gm, "").replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  const out: Block[] = [];
  t = t.replace(/^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?(?:^[ \t]*\1[ \t]*$|$(?![\s\S]))/gm, (m) => `\n\u0001${/^[ \t]*(?:```|~~~)[ \t]*draft\b/.test(m) ? "draft" : PAGE.test(m) ? "page" : "code"}\n`);
  t = t.replace(/```[\s\S]*?(?:```|$)/g, "\n\u0001code\n");
  t = t.replace(/<(style|script|svg|head)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, "\n\u0001page\n");
  if (PAGE.test(t)) { // a page written straight into the reply: from its first tag to its last
    const from = t.search(/<!doctype html|<html[\s>]|<[a-z][a-z0-9-]*[\s>]/i), to = t.lastIndexOf(">");
    if (from >= 0 && to > from) t = `${t.slice(0, from)}\n\u0001page\n${t.slice(to + 1)}`;
  }
  // the answers offered as buttons at the very end ("CHOICE: Send it")
  const picks: string[] = [], lines = t.trimEnd().split("\n");
  while (lines.length) {
    const last = lines[lines.length - 1], pick = /^ {0,3}(?:[-*] +)?`?CHOICE:(.*?)`?[ \t]*$/.exec(last);
    if (last.trim() && !pick) break;
    const w = pick ? words(pick[1]) : "";
    if (w) picks.unshift(w);
    lines.pop();
  }
  let text: string[] = [], list: string[] | null = null, rows: string[] | null = null, gap = false;
  const endText = () => { if (text.length) { const w = words(text.join(" ")); if (w) out.push({ kind: "text", text: w }); text = []; } };
  const endList = () => { if (list) { const items = list.map(words).filter((x) => /[\p{L}\p{N}]/u.test(x)); if (items.length) out.push({ kind: "list", items }); list = null; } };
  const endRows = () => {
    if (!rows) return;
    const cells = rows.map((r) => r.replace(/^\||\|$/g, "").split("|").map((c) => words(c)));
    out.push({ kind: "table", columns: cells[0].filter(Boolean), rows: Math.max(0, cells.length - 1) });
    rows = null;
  };
  const end = () => { endText(); endList(); endRows(); };
  for (const raw of lines) {
    const line = raw.replace(/^[ \t]*(?:>[ \t]?)+/, "").trimEnd();
    if (!line.trim()) { gap = true; endText(); endRows(); continue; }
    const mark = /^\u0001(code|page|draft)$/.exec(line.trim());
    if (mark) { end(); const kind = mark[1] as "code" | "page" | "draft"; if (out[out.length - 1]?.kind !== kind) out.push({ kind }); gap = false; continue; }
    if (/^[ \t]*([-*_][ \t]*){3,}$/.test(line)) { end(); gap = false; continue; }
    if (/^[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(?:\|[ \t]*:?-{2,}:?[ \t]*)*\|?[ \t]*$/.test(line)) continue;
    if (/^[ \t]*\|.*\|[ \t]*$/.test(line)) { endText(); endList(); (rows ??= []).push(line.trim()); gap = false; continue; }
    const head = /^[ \t]{0,3}#{1,6}[ \t]+(.*?)[ \t]*#*$/.exec(line);
    if (head) { end(); const w = words(head[1]).replace(/[.:;,]+$/, ""); if (w) out.push({ kind: "heading", text: w }); gap = false; continue; }
    const item = /^([ \t]*)(?:[-*+•]|\d{1,3}[.)])[ \t]+(.*)$/.exec(line);
    if (item) { endText(); endRows(); (list ??= []).push(item[2]); gap = false; continue; }
    if (list && (!gap || /^[ \t]{2,}/.test(line))) { list[list.length - 1] += ` ${line.trim()}`; gap = false; continue; }
    endList(); endRows(); gap = false;
    text.push(line.trim());
  }
  end();
  if (picks.length) out.push({ kind: "picks", items: picks });
  return out;
}

const ABBR = /(?:\b(?:Mr|Mrs|Ms|Dr|St|Jr|Sr|Mt|Ft|vs|etc|e\.g|i\.e|Inc|Co|Corp|Ltd|No|Ave|Blvd|Rd|approx|Sgt|Cpl|Pvt|Capt|Lt|Col|Gen|a\.m|p\.m)\.|\b[A-Z]\.)$/;
function sentencesOf(text: string): string[] {
  const out: string[] = [];
  for (const s of text.split(/(?<=[.!?…]["')\]”’]?)\s+/).map((x) => x.trim()).filter(Boolean)) {
    if (out.length && ABBR.test(out[out.length - 1])) out[out.length - 1] += ` ${s}`; else out.push(s);
  }
  return out;
}
const stop = (s: string, leads = false) => (/[.!?…]["')\]”’]?$/.test(s) || (leads && s.endsWith(":")) ? s : `${s.replace(/[\s,;:–—-]+$/, "")}.`);
const several = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

const oneOf = (x: string[], or: string) => (x.length > 1 ? `${x.slice(0, -1).join(", ")} ${or} ${x[x.length - 1]}` : x[0]);
const offer = (items: string[]) => stop(`You can pick ${oneOf(items.map((x) => x.replace(/[.,;:]+$/, "")), "or")}`);

function table(b: Extract<Block, { kind: "table" }>): string {
  const cols = b.columns.slice(0, 4);
  return cols.length ? `There's a table on your screen: ${oneOf(cols, "and")}.` : "There's a table on your screen.";
}
/** An item in a few words: the bold or first sentence of it. Empty when even that is long. */
function gist(item: string): string {
  const first = sentencesOf(item)[0] ?? "";
  const short = first.length <= ITEM ? first : (/^(.{4,60}?)(?:: | [–—] )/.exec(first)?.[1] ?? "");
  return short ? stop(short) : "";
}

function whole(list: Block[]): string {
  return list.map((b, n) => b.kind === "text" ? stop(b.text, n + 1 < list.length) : b.kind === "heading" ? stop(b.text)
    : b.kind === "list" ? b.items.map((x) => stop(x)).join("\n") : b.kind === "table" ? table(b)
    : b.kind === "picks" ? offer(b.items) : `There's ${b.kind === "code" ? "code" : `a ${b.kind}`} on your screen.`).join("\n");
}

export function spokenReply(md: string, amount: ReadAmount = READ_AMOUNT): string {
  const list = blocks(md), all = whole(list);
  if (amount === "all" || all.length <= WHOLE) return all;
  const last = list[list.length - 1], picks = last?.kind === "picks" ? offer(last.items) : "";
  if (picks) list.pop();

  const said: string[] = [];
  let used = 0, i = 0, cut = false, shown = "";
  // the opening: whole sentences, up to the first list, table or code. Its title is left out, and a heading ends it,
  // unless there's hardly been anything yet ("2 sessions", then "Top Accomplishments")
  for (; i < list.length; i++) {
    const b = list[i];
    if (b.kind === "heading" && used < BARE) { if (used) said.push(stop(b.text)); continue; }
    if (b.kind !== "text") break;
    for (const s of sentencesOf(b.text)) {
      if (used && used + s.length > LEAD) { cut = true; break; }
      said.push(stop(s, i + 1 < list.length)); used += s.length + 1;
    }
    if (cut) break;
  }
  // the list it leads into: a short one is told item by item, a long one is counted
  const next = list[i];
  if (!cut && next?.kind === "list") {
    const gists = next.items.map(gist);
    if (next.items.length <= ITEMS && gists.every(Boolean)) {
      said.push(...gists);
      cut = next.items.some((x, n) => stop(x) !== gists[n]);
      i++;
    } else shown = several(next.items.length, "item");
  } else if (!cut && next && next.kind !== "text" && next.kind !== "heading") shown = next.kind === "code" ? "code" : next.kind === "table" ? "a table" : `a ${next.kind}`;
  // something named, not read, and whatever comes after it, in one line
  if (shown) { i++; said.push(`There ${next!.kind === "list" ? "are" : "is"} ${shown}${i < list.length ? " and more" : ""} on your screen.`.replace("There is", "There's")); }
  else if (i < list.length) cut = true;
  // what it asks, which comes at the end: the questions in its last part, or the one the part before ends on, then the answers it offers
  const asks = list.slice(i).filter((b) => b.kind === "text" || b.kind === "list").slice(-2)
    .flatMap((b, n, two) => (b.kind === "text" ? sentencesOf(b.text).slice(n === two.length - 1 ? 0 : -1) : b.kind === "list" ? b.items.flatMap(sentencesOf) : []))
    .filter((s) => /\?["')\]”’]?$/.test(s) && !said.includes(s)).slice(-3);
  const title = list[0];
  if (!said.length && title?.kind === "heading") { said.push(stop(title.text)); cut = true; } // nothing but headings
  if (cut) said.push(MORE);
  return [...said, ...asks, picks].filter(Boolean).join("\n");
}
