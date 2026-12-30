// The pure half of the phone-page kit: the block helpers a page builds with, and the checks every request and every
// answer goes through (kit.ts runs them, in one place each). Nothing here reads the config, a switch or a file.
import { redact } from "../../redact.ts";
import { fail, pageOffset } from "../shared.ts";
import type { FileRef, PageAct, PageAction, PageBlock, PageCan, PageDoc, PageField, PageForm, PageLink, ScanFormat } from "../protocol/messages.ts";

type Of<K extends PageBlock["kind"]> = Extract<PageBlock, { kind: K }>;
type Row = Of<"row">;
type Pair = { label: string; value: string | null | undefined };

/** The largest page the kit sends. A longer list sends its first rows and a `next` (see `slice`). */
export const MAX_BYTES = 1024 * 1024;
const LIMITS = { area: 60, path: 300, q: 200, cursor: 200, id: 200, row: 200, text: 20_000 };

// ---- building a page ----

// a piece with nothing in it (no words, no link, no files) is left out, so a page can pass what it has as it is
const filled = <T extends object>(more: T) => Object.fromEntries(Object.entries(more).filter(([, value]) =>
  value !== undefined && value !== null && value !== "" && !(Array.isArray(value) && !value.length))) as T;

/** A document the server prepares. Its access check stays on the server with the transfer. */
export type PageContent = PageDoc & { allowed?: () => boolean };

/** A page: its title, its blocks, and anything else a `PageDoc` takes (sub, tabs, search, empty, actions, every, next). */
export const doc = (title: string, blocks: (PageBlock | null | false | undefined)[], more: Omit<PageContent, "v" | "title" | "blocks"> = {}): PageContent =>
  ({ v: 1, title, ...more, blocks: blocks.filter((block): block is PageBlock => !!block) });

/** A numbered heading. `count` is the small words on its right ("3", "2 of 5"). */
export const section = (label: string, count?: string | number, alert?: boolean): PageBlock =>
  ({ kind: "section", label, ...(count === undefined ? {} : { count: String(count) }), ...(alert ? { alert } : {}) });
/** One line of a list. Give it an `id` whenever a button or a tick box acts on it. */
export const row = (title: string, more: Omit<Row, "kind" | "title"> = {}): PageBlock => ({ kind: "row", title, ...filled(more) });
export const card = (title: string, more: Omit<Of<"card">, "kind" | "title"> = {}): PageBlock => ({ kind: "card", title, ...filled(more) });
/** Two to four big numbers. */
export const stats = (...items: Of<"stats">["items"]): PageBlock => ({ kind: "stats", items: items.slice(0, 4) });
export const meter = (label: string, value: number, max: number, say: string, alert = false): PageBlock =>
  ({ kind: "meter", label, value, max, say, ...(alert ? { tone: "alert" as const } : {}) });
export const text = (words: string, look?: Of<"text">["look"]): PageBlock => ({ kind: "text", text: words, ...(look ? { look } : {}) });
export const markdown = (words: string): PageBlock => ({ kind: "markdown", text: words });
/** Label and value pairs. A pair with no value is left out; with none left, so is the block. */
export function fields(...pairs: Pair[]): PageBlock | null {
  const items = pairs.flatMap(({ label, value }) => value ? [{ label, value }] : []);
  return items.length ? { kind: "fields", items } : null;
}
/** A file card. A file that could not be offered to this phone (`null`) is left out. */
export const file = (ref: FileRef | null, sub?: string): PageBlock | null => ref ? { kind: "file", file: ref, ...(sub ? { sub } : {}) } : null;
export function pictures(items: { file: FileRef | null; label?: string }[]): PageBlock | null {
  const shown = items.flatMap((item) => item.file ? [{ ...item, file: item.file }] : []);
  return shown.length ? { kind: "pictures", items: shown } : null;
}
export const buttons = (...actions: PageAction[]): PageBlock | null => actions.length ? { kind: "buttons", actions } : null;
/** A "scan a barcode" button bound to one of the page's actions (`act`, a key of `actions`): each code the phone's
 *  camera reads is pressed as that action with `act.text` the code. The kit sends it only to an app that draws it
 *  (`os.page`'s `can`), so keep a typed way in on the page too (a button with `ask`) for an older app. */
export const scan = (act: string, label: string, hint?: string): PageBlock => ({ kind: "scan", act, label, ...(hint ? { hint } : {}) });

/** An address a phone may be sent as a link, or null: https only, with no sign-in in it (`user:password@`), and
 *  nothing in it the OS's redaction would cover (a key in a query, a webhook's own secret). `to.url` asks it when a
 *  page makes a link and `seal` asks it again for every link that leaves, so no page can send any other. */
export function safeUrl(url: unknown): string | null {
  if (typeof url !== "string" || url.length > 2000 || !/^https:\/\//i.test(url)) return null;
  let parsed: URL;
  try { parsed = new URL(url); } catch { return null; }
  return parsed.protocol !== "https:" || parsed.username || parsed.password || redact(url) !== url ? null : url;
}

/** Where a tap goes. `to.file` takes the FileRef `ctx.ref` made (null = no link). */
export const to = {
  path: (path: string, area?: string): PageLink => area ? { path, area } : { path },
  file: (ref: FileRef | null): PageLink | undefined => ref ? { file: ref.ref } : undefined,
  talk: (talk: string): PageLink => ({ talk }),
  url: (url: string): PageLink | undefined => safeUrl(url) ? { url } : undefined,
  need: (need: string): PageLink => ({ need }),
};

/** One screenful of a long list: `const { rows, next } = slice(all, ctx.cursor)`, then send `next` with the page. */
export function slice<T>(all: T[], cursor: string | null, size = 60) {
  const from = pageOffset(cursor ?? undefined), rows = all.slice(from, from + size);
  return { rows, next: from + size < all.length ? String(from + size) : null };
}

/** One screenful of a long list that is in groups (projects by state, sites by machine): each group's heading, with
 *  how many it holds, above its first row, in whichever part that falls. A part that continues a group carries no
 *  heading for it. `all` is the whole list in order; `group` names a row's group; `draw` makes its row. */
export function grouped<T>(all: T[], cursor: string | null, group: (item: T) => { key: string; label: string }, draw: (item: T) => PageBlock, size = 60) {
  const { rows, next } = slice(all, cursor, size), from = pageOffset(cursor ?? undefined), holds = new Map<string, number>();
  for (const item of all) holds.set(group(item).key, (holds.get(group(item).key) ?? 0) + 1);
  const blocks = rows.flatMap((item, i) => {
    const mine = group(item), before = from + i > 0 ? all[from + i - 1] : undefined;
    return before !== undefined && group(before).key === mine.key ? [draw(item)] : [section(mine.label, holds.get(mine.key)), draw(item)];
  });
  return { blocks, next };
}

// ---- checking what a phone sent ----

export type PageInput = { area: string; path: string; q: string; cursor: string | null; act: PageAct | null; can: PageCan[] };
/** The page pieces this OS knows an app may say it draws (`os.page`'s `can`); any other word is left out. */
export const CAN: readonly PageCan[] = ["scan", "details", "slide", "choose", "icons", "docpics", "steps", "doors", "checkline", "buildcard", "upload", "data", "songcheck", "songcover", "cardpicture", "film"];
/** A form's field keys, and how many a Confirm may carry (docs/PAGE-SCAN.md §9). */
const FIELD_KEY = /^[a-z][a-zA-Z0-9]{0,30}$/, MAX_FIELDS = 16, FIELD_TEXT = 2000;
export const MAX_PAGE_UPLOADS = 20;
export const SCAN_FORMATS: readonly ScanFormat[] = ["ean13", "ean8", "upca", "upce"];

function short(value: unknown, limit: number, say: string, empty = true) {
  if (typeof value !== "string" || value.length > limit || (!empty && !value) || /[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)) fail("failed", say);
  return value as string;
}

/** `os.page`'s request, checked before any page sees it. A page still checks `act.id` and `act.row` against its own. */
export function checkInput(p: unknown): PageInput {
  const again = "Open this page again from the OS tab.";
  if (!p || typeof p !== "object" || Array.isArray(p)) fail("failed", again);
  const { area, path, q, cursor, act, can } = p as Record<string, unknown>;
  const input: PageInput = {
    area: short(area, LIMITS.area, again, false),
    path: path === undefined ? "" : short(path, LIMITS.path, again),
    q: q === undefined ? "" : short(q, LIMITS.q, "Search for something shorter.").trim(),
    cursor: cursor === undefined || cursor === null ? null : short(cursor, LIMITS.cursor, "This page is out of date. Open it again.", false),
    act: null,
    // what the app says it draws: a short list of words; a word this OS doesn't know is left out, anything else is
    // as if it said nothing (an older app)
    can: Array.isArray(can) && can.length <= 16 ? CAN.filter((word) => can.includes(word)) : [],
  };
  if (act !== undefined && act !== null) {
    const stale = "That button is out of date. Open this page again.";
    if (typeof act !== "object" || Array.isArray(act)) fail("failed", stale);
    const { id, row: on, text: typed, on: wanted, format } = act as Record<string, unknown>;
    input.act = { id: short(id, LIMITS.id, stale, false) };
    if (on !== undefined) input.act.row = short(on, LIMITS.row, stale, false);
    // A tick row says what it should become, so two phones ticking the same row cannot undo each other.
    if (wanted !== undefined) { if (typeof wanted !== "boolean") fail("failed", stale); input.act.on = wanted; }
    // a scan may say what kind of barcode its scanner read (docs/PAGE-SCAN.md); anything else isn't a scan's
    if (format !== undefined) { if (!SCAN_FORMATS.includes(format as ScanFormat)) fail("failed", "That code couldn't be read. Try again."); input.act.format = format as ScanFormat; }
    if (typed !== undefined) {
      if (typeof typed !== "string" || typed.length > LIMITS.text || typed.includes("\0")) fail("failed", "That is too long. Enter something shorter.");
      input.act.text = typed;
    }
    const files = (act as Record<string, unknown>).files;
    if (files !== undefined) {
      if (!Array.isArray(files) || files.length < 1 || files.length > MAX_PAGE_UPLOADS
        || files.some((id) => typeof id !== "string" || !/^[0-9a-f]{32}$/.test(id)) || new Set(files).size !== files.length)
        fail("failed", "Pick up to 20 files to add.");
      input.act.files = files;
    }
    // a form's Confirm (round three): a few keys, each with words
    const sent = (act as Record<string, unknown>).fields;
    if (sent !== undefined) {
      const entries = sent && typeof sent === "object" && !Array.isArray(sent) ? Object.entries(sent) : null;
      if (!entries || entries.length > MAX_FIELDS || entries.some(([k, v]) => !FIELD_KEY.test(k) || typeof v !== "string" || v.length > FIELD_TEXT || v.includes("\0"))) fail("failed", "That form couldn't be read. Try again.");
      input.act.fields = Object.fromEntries(entries) as Record<string, string>;
    }
  }
  return input;
}

// ---- checking what the OS sends back ----

/** Every string in the answer, through one function (kit.ts passes the OS's redaction). Keys and numbers are untouched. */
export function mapStrings<T>(value: T, change: (text: string, key?: string) => string, key?: string): T {
  if (typeof value === "string") return change(value, key) as T;
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, change, key)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapStrings(item, change, key)])) as T;
  return value;
}

const linkOk = (open: unknown) => !open || typeof open !== "object" || !("url" in open) || safeUrl((open as { url: unknown }).url) !== null;

/** A form the kit may send (`PageDoc.form`): whole and within the app's limits, or null (it is then left out). */
export function formOk(form: unknown): form is PageForm {
  const f = form as PageForm;
  const str = (v: unknown, max: number, need = true) => typeof v === "string" ? v.length <= max && (!need || !!v.trim()) : !need && v === undefined;
  const field = (x: PageField) => !!x && typeof x === "object" && FIELD_KEY.test(x.key) && str(x.label, 60)
    && (x.show === undefined || (FIELD_KEY.test(x.show.key) && str(x.show.is, 60)))
    && (x.kind === "text" ? str(x.value, x.max, false) && str(x.hint, 200, false) && Number.isInteger(x.max) && x.max > 0 && x.max <= FIELD_TEXT
      : x.kind === "count" ? [x.value, x.min, x.max].every(Number.isInteger) && x.min <= x.value && x.value <= x.max
      : x.kind === "choice" ? Array.isArray(x.options) && x.options.length >= 2 && x.options.length <= 6 && x.options.every((o) => str(o.value, 60) && str(o.label, 40)) && (x.value === undefined || x.options.some((o) => o.value === x.value))
      : x.kind === "date" ? str(x.value, 40, false) && str(x.guess, 80, false) && str(x.hint, 200) : false);
  const picture = f?.picture === undefined || (!!f.picture && typeof f.picture === "object" && typeof f.picture.ref === "string" && f.picture.kind === "picture");
  return !!f && typeof f === "object" && picture && str(f.act, LIMITS.id) && str(f.row, LIMITS.row) && str(f.title, 200) && str(f.note, 300, false) && str(f.confirm, 30) && str(f.skip, 30)
    && Array.isArray(f.fields) && f.fields.length >= 1 && f.fields.length <= 8 && f.fields.every(field) && new Set(f.fields.map((x) => x.key)).size === f.fields.length;
}
function fitActions<T extends { actions?: PageAction[] }>(piece: T, can: readonly PageCan[]): T {
  const { actions, ...rest } = piece;
  if (!actions?.length) return piece;
  const plain = actions.filter((action) => (!action.choose || can.includes("choose")) && (!action.upload || can.includes("upload")))
    // the film camera (docs/PAGE-FILM.md): an app without one keeps the button if it can still pick a file, or loses it
    .flatMap((action) => {
      if (!action.film || can.includes("film")) return [action];
      const { film: _film, ...rest } = action;
      return action.upload ? [rest] : [];
    });
  if (plain.length === actions.length && plain.every((action, i) => action === actions[i])) return piece;
  return { ...rest, ...(plain.length ? { actions: plain } : {}) } as T;
}

const CHECK_STATE = { left: "Left", pass: "Pass", fail: "Fail" };
const BUILD_PHONE = { ios: "iPhone", android: "Android" };
function plainProjectBlock(block: PageBlock, can: readonly PageCan[]): PageBlock[] {
  if (block.kind === "steps") {
    if (can.includes("steps")) {
      const { act, ...rest } = block;
      return [{ ...rest, ...(act && can.includes("choose") ? { act } : {}) }];
    }
    const now = block.items.findIndex((item) => item.state === "now");
    const stage = now < 0 ? "Stage: Not set" : `Stage: ${block.items[now].label} (${now + 1} of ${block.items.length})`;
    return [text([stage, block.say].filter(Boolean).join(" · "))];
  }
  if (block.kind === "doors" && !can.includes("doors")) return block.items.map((item) =>
    row(item.label, { value: item.count, sub: item.say, tone: item.tone, open: item.open }));
  if (block.kind === "check") {
    const { actions = [] } = fitActions(block, can);
    if (can.includes("checkline")) return [{ ...block, actions }];
    return [row(block.title, { id: block.id, value: CHECK_STATE[block.state], lines: 6,
      sub: [block.must ? "Must pass" : "", block.do && `Do · ${block.do}`, block.see && `See · ${block.see}`, block.note].filter(Boolean).join("\n"),
      actions })];
  }
  if (block.kind === "build" && !can.includes("buildcard")) return [card(block.version, {
    id: block.id, label: BUILD_PHONE[block.platform], body: [block.sub, block.say].filter(Boolean).join("\n"),
    open: block.open, files: block.file ? [block.file] : undefined,
    actions: block.share ? [{ id: block.share.act, label: block.share.on ? "Stop sharing" : "Put on the share link", owner: block.share.owner,
      confirm: block.share.on ? "Take this build off the share link?" : "Put this build on the share link?" }] : undefined,
  })];
  return [block];
}

/** Fit the page to the capabilities this app named, including the actions it can press. */
export function fitFor(page: PageDoc, can: readonly PageCan[]): PageDoc {
  let blocks = can.includes("scan") ? page.blocks : page.blocks.filter((block) => block.kind !== "scan");
  blocks = blocks.flatMap((block) => plainProjectBlock(block, can)).flatMap((block): PageBlock[] => {
    if (block.kind === "buttons" || block.kind === "card") {
      let fitted = fitActions(block, can);
      if (fitted.kind === "card" && fitted.picture && !can.includes("cardpicture")) { const { picture: _picture, ...plain } = fitted; fitted = plain; }
      return fitted.kind === "buttons" && !fitted.actions?.length ? [] : [fitted];
    }
    if (block.kind !== "row") return [block];
    const { slide, icon, check, cover, ...rest } = fitActions(block, can);
    // A slide names an action that remains on this row.
    return [{ ...rest,
      ...(icon && can.includes("icons") ? { icon } : {}),
      ...(check && can.includes("songcheck") ? { check } : {}),
      ...(cover && can.includes("songcover") ? { cover } : {}),
      ...(slide && can.includes("slide") && rest.actions?.some((action) => action.id === slide) ? { slide } : {}),
    }];
  });
  const { form, data, ...rest } = fitActions(page, can);
  const { drawn, ...plainForm } = form ?? ({} as PageForm);
  return { ...rest, blocks, ...(form && can.includes("details") && formOk(form) ? { form: drawn !== undefined && can.includes("data") ? form : plainForm } : {}),
    // a native screen's facts go only to an app that draws that screen (`can: ["data"]`)
    ...(data !== undefined && can.includes("data") ? { data } : {}) };
}

/** The answer's last check: it is a page, it only links to an address `safeUrl` passes, it re-asks no faster than every 5 seconds, and its
 *  JSON fits in `MAX_BYTES`. Returns the bytes to send. */
export function seal(page: PageDoc): Buffer {
  if (!page || page.v !== 1 || typeof page.title !== "string" || !Array.isArray(page.blocks)) fail("failed", "This page could not be put together. Try again.");
  const blocks = page.blocks.filter((block) => block && typeof block.kind === "string").map((block) => {
    if ((block.kind === "row" || block.kind === "card" || block.kind === "build") && !linkOk(block.open)) { const { open: _open, ...rest } = block; return rest; }
    if (block.kind === "doors") return { ...block, items: block.items.filter((item) => linkOk(item.open)) };
    return block;
  });
  const out: PageDoc = { ...page, blocks, ...(page.every === undefined ? {} : { every: Math.max(5, Math.round(page.every) || 5) }) };
  const bytes = Buffer.from(JSON.stringify(out));
  if (bytes.length > MAX_BYTES) fail("too-big", "This page is too long to send. Open it on your OS.");
  return bytes;
}
