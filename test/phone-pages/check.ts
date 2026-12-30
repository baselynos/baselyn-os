// Is this a page the app can draw, whole? The app builds a clean copy of whatever the OS sends and silently leaves out
// what it does not know or cannot use (bw-app app/src/line/page.ts). So a field with the wrong shape never fails on the
// phone: it just is not there. `problems` applies the same rules and says, in words, everything the app would drop or
// cut, plus the words rules a machine can check (no ISO dates, no snake_case, no "undefined", no folder paths, no
// row title that runs on). test/app-line-pages-valid.test.ts runs it over every area with its made-up data.
import "../clock-on.ts"; // (first: its made-up times are on the test clock, test/clock.ts)
import type { Area, PageDoc } from "../../server/app-line/protocol/messages.ts";

type Rec = Record<string, unknown>;
type Say = (what: string) => void;
const isRec = (value: unknown): value is Rec => !!value && typeof value === "object" && !Array.isArray(value);
const FILE_KINDS = ["note", "pdf", "doc", "sheet", "slides", "picture", "video", "audio", "other"];
const sound = (words: string) => { try { encodeURIComponent(words); return true; } catch { return false; } };

/** The app's own test of a web address it may open: https, whole, no sign-in part, no unseen characters. */
export function safeUrl(value: unknown) {
  if (typeof value !== "string" || value.length > 2000) return false;
  const found = /^https:\/\/([^/?#\s]+)([/?#][^\s]*)?$/i.exec(value);
  if (!found) return false;
  const host = found[1];
  if (host.includes("@") || host.includes("\\") || !/^[a-z0-9.-]+(:\d{1,5})?$/i.test(host) || !/[a-z0-9]/i.test(host)) return false;
  return !/[\u0000-\u0020\u007f-\u009f\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/.test(value);
}

/** Everything wrong with one page, each as a line that says where. `inFiles`: the Files area, where a folder's own
 *  name and place are what the page is about. An empty list is a page the app draws whole. */
/** `can`: the pieces the app said it draws beyond build 9's ("details": a form after a scan, "slide": a row's slide;
 *  docs/PAGE-SCAN.md §9, §10), as the next build checks them. */
export function problems(page: unknown, inFiles = false, can: string[] = []): string[] {
  const out: string[] = [];
  // ---- the words rules ----
  function shown(words: string, at: string, own = false) {
    // (`own`: the owner's or an agent's own writing, shown as written: a script, a note, a file's name)
    if (/\b(undefined|NaN)\b|\bnull\b/.test(words) && !own) out.push(`${at}: says "${/\b(undefined|NaN|null)\b/.exec(words)![0]}"`);
    if (own) return;
    if (/\d{4}-\d\d-\d\d(T\d\d:\d\d)?/.test(words)) out.push(`${at}: an ISO date ("${/\d{4}-\d\d-\d\d(T\d\d:\d\d(:\d\d)?)?/.exec(words)![0]}")`);
    if (/\b[a-z][a-z0-9]*_[a-z0-9_]+\b/.test(words)) out.push(`${at}: snake_case ("${/\b[a-z][a-z0-9]*_[a-z0-9_]+\b/.exec(words)![0]}")`);
    if (!inFiles && /(^|[\s("'])(~|\.{1,2})?\/[\w.-]+\/[\w.-]/.test(words) && !/https:\/\//.test(words)) out.push(`${at}: a folder path ("${words.slice(0, 60)}")`);
  }
  // ---- the shapes ----
  const keys = (o: Rec, known: string[], at: string) => { for (const key of Object.keys(o)) if (!known.includes(key)) out.push(`${at}: "${key}" is not a field the app knows`); };
  /** Words the app shows. `need`: it leaves the whole piece out when they are missing or blank. */
  function words(o: Rec, key: string, max: number, at: string, need = false, own = false) {
    const value = o[key];
    if (value === undefined) { if (need) out.push(`${at}: no ${key}`); return; }
    if (typeof value !== "string") return void out.push(`${at}: ${key} is not words`);
    if (need && !value.trim()) out.push(`${at}: ${key} is blank`);
    if (value.length > max) out.push(`${at}: ${key} is ${value.length} characters (the app cuts it at ${max})`);
    shown(value, `${at} ${key}`, own);
  }
  const id = (value: unknown, max: number, at: string) => { if (typeof value !== "string" || !value || value.length > max || !sound(value)) out.push(`${at}: not an id the app can hand back`); };
  const flag = (o: Rec, key: string, at: string) => { if (o[key] !== undefined && typeof o[key] !== "boolean") out.push(`${at}: ${key} is not true or false`); };
  const oneOf = (o: Rec, key: string, of: string[], at: string) => { if (o[key] !== undefined && !of.includes(o[key] as string)) out.push(`${at}: ${key} "${String(o[key])}" is not one of ${of.join(", ")}`); };
  function file(value: unknown, at: string) {
    if (!isRec(value)) return void out.push(`${at}: not a file`);
    keys(value, ["ref", "name", "kind", "size", "where", "fileName", "mime"], at);
    id(value.ref, 2000, `${at} ref`);
    words(value, "name", 300, at, true, true);
    oneOf(value, "kind", FILE_KINDS, at);
    if (typeof value.size !== "number" || !Number.isFinite(value.size) || value.size < 0) out.push(`${at}: size is not a number`);
    words(value, "where", 300, at, false, inFiles);
    words(value, "fileName", 300, at, false, true);
    words(value, "mime", 200, at, false, true);
  }
  function link(value: unknown, at: string) {
    if (value === undefined) return;
    if (!isRec(value)) return void out.push(`${at}: not a link`);
    const kinds = ["path", "file", "talk", "url", "need"].filter((kind) => kind in value);
    if (kinds.length !== 1) return void out.push(`${at}: a link is exactly one of path, file, talk, url, need (this has ${kinds.length})`);
    keys(value, kinds[0] === "path" ? ["path", "area"] : kinds, at);
    if (kinds[0] === "path") {
      if (typeof value.path !== "string" || value.path.length > 300 || !sound(value.path)) out.push(`${at}: a path over 300 characters, or not a path`);
      if (value.area !== undefined) id(value.area, 200, `${at} area`);
    } else if (kinds[0] === "file") id(value.file, 2000, at);
    else if (kinds[0] === "talk") id(value.talk, 500, at);
    else if (kinds[0] === "need") id(value.need, 200, at);
    else if (!safeUrl(value.url)) out.push(`${at}: not an https address the app opens`);
  }
  function actions(value: unknown, max: number, at: string) {
    if (value === undefined) return;
    if (!Array.isArray(value)) return void out.push(`${at}: actions is not a list`);
    if (value.length > max) out.push(`${at}: ${value.length} buttons (the app draws ${max})`);
    value.forEach((action, i) => {
      const here = `${at} button ${i + 1}`;
      if (!isRec(action)) return void out.push(`${here}: not a button`);
      keys(action, ["id", "label", "look", "confirm", "ask", "owner", ...(can.includes("upload") ? ["upload"] : []), ...(can.includes("film") ? ["film"] : [])], here);
      // the app's own film camera (docs/PAGE-FILM.md): words or steps, never both, and a way for the take to go
      if (action.film !== undefined) {
        const film = action.film;
        if (!isRec(film)) return void out.push(`${here}: film is not one`);
        keys(film, ["say", "steps", "seconds", "inbox", "clip"], `${here} film`);
        if ((film.clip === undefined) === (action.upload !== undefined)) out.push(`${here}: a film for a clip says which one, and only that`);
        words(film, "say", 6000, `${here} film`, false, true);
        if (film.steps !== undefined && (!Array.isArray(film.steps) || !film.steps.length || film.steps.length > 20 || film.steps.some((step) => typeof step !== "string" || !step.trim() || step.length > 300))) out.push(`${here}: film steps are 1 to 20 lines`);
        if (film.say !== undefined && film.steps !== undefined) out.push(`${here}: film has words and steps`);
        if (film.seconds !== undefined && (!Number.isInteger(film.seconds) || (film.seconds as number) < 1 || (film.seconds as number) > 1800)) out.push(`${here}: film seconds is not 1 to 1800`);
        if ((film.inbox === true) === (action.upload !== undefined)) out.push(`${here}: a film goes up with the button's upload or to the Inbox, one of them`);
      }
      id(action.id, 200, `${here} id`);
      words(action, "label", 80, here, true);
      oneOf(action, "look", ["plain", "yellow", "red"], here);
      words(action, "confirm", 500, here);
      flag(action, "owner", here);
      if (action.ask !== undefined) {
        if (!isRec(action.ask)) return void out.push(`${here}: ask is not a box`);
        keys(action.ask, ["hint", "value", "long"], `${here} ask`);
        words(action.ask, "hint", 200, `${here} ask`, true);
        words(action.ask, "value", 20_000, `${here} ask`, false, true);
        flag(action.ask, "long", `${here} ask`);
      }
    });
    if (value.filter((action) => isRec(action) && action.look === "yellow").length > 1) out.push(`${at}: two yellow buttons`);
  }
  function lead(value: unknown, at: string) {
    if (value === undefined) return;
    if (!isRec(value)) return void out.push(`${at}: not a lead`);
    const forms = ["time", "tag", "face", "picture", "check", "dot"].filter((form) => form in value);
    if (forms.length !== 1) return void out.push(`${at}: a lead is one of time, tag, face, picture, check, dot (this has ${forms.join(" and ") || "none"})`);
    keys(value, forms[0] === "check" ? ["check", "act"] : forms, at);
    if (forms[0] === "time") words(value, "time", 40, at, true);
    else if (forms[0] === "tag") words(value, "tag", 12, at, true);
    else if (forms[0] === "face") id(value.face, 200, `${at} face`);
    else if (forms[0] === "picture") file(value.picture, `${at} picture`);
    else if (forms[0] === "check") { if (typeof value.check !== "boolean") out.push(`${at}: check is not true or false`); id(value.act, 200, `${at} act`); }
    else oneOf(value, "dot", ["alert", "live", "good", "quiet"], at);
  }
  function block(value: unknown, at: string) {
    if (!isRec(value)) return void out.push(`${at}: not a block`);
    const kind = value.kind;
    if (kind === "section") { keys(value, ["kind", "label", "count", "alert"], at); words(value, "label", 80, at, true); words(value, "count", 40, at); flag(value, "alert", at); }
    else if (kind === "row") {
      keys(value, ["kind", "id", "title", "sub", "lines", "lead", "value", "tone", "open", "actions", ...(can.includes("slide") ? ["slide"] : [])], at);
      if (value.slide !== undefined && !(Array.isArray(value.actions) && value.actions.some((a) => isRec(a) && a.id === value.slide))) out.push(`${at}: slide names no button of the row`);
      if (value.id !== undefined) id(value.id, 200, `${at} id`);
      // a row's title is one line of a list: 400 characters is already far more than a phone shows
      words(value, "title", 400, at, true); words(value, "sub", 4000, at); words(value, "value", 80, at);
      if (value.lines !== undefined && (typeof value.lines !== "number" || !Number.isInteger(value.lines) || value.lines < 1 || value.lines > 6)) out.push(`${at}: lines is not 1 to 6`);
      lead(value.lead, `${at} lead`); oneOf(value, "tone", ["alert", "quiet"], at); link(value.open, `${at} open`); actions(value.actions, 8, at);
    } else if (kind === "card") {
      keys(value, ["kind", "id", "label", "title", "body", "files", "open", "actions", "tone", ...(can.includes("cardpicture") ? ["picture"] : [])], at);
      if (value.picture !== undefined) file(value.picture, `${at} picture`);
      if (value.id !== undefined) id(value.id, 200, `${at} id`);
      words(value, "label", 120, at); words(value, "title", 2000, at, true); words(value, "body", 100_000, at);
      if (value.files !== undefined) { if (!Array.isArray(value.files) || value.files.length > 12) out.push(`${at}: more than 12 files, or not a list`); else value.files.forEach((item, i) => file(item, `${at} file ${i + 1}`)); }
      link(value.open, `${at} open`); actions(value.actions, 4, at); oneOf(value, "tone", ["alert"], at);
    } else if (kind === "stats") {
      keys(value, ["kind", "items"], at);
      if (!Array.isArray(value.items) || value.items.length < 1 || value.items.length > 4) return void out.push(`${at}: stats holds 1 to 4 numbers`);
      value.items.forEach((item, i) => { if (!isRec(item)) return void out.push(`${at} number ${i + 1}: not one`); keys(item, ["label", "value", "tone"], `${at} number ${i + 1}`);
        words(item, "label", 60, `${at} number ${i + 1}`, true); words(item, "value", 40, `${at} number ${i + 1}`, true); oneOf(item, "tone", ["alert", "good"], `${at} number ${i + 1}`); });
    } else if (kind === "meter") {
      keys(value, ["kind", "label", "value", "max", "say", "tone"], at);
      words(value, "label", 120, at, true); words(value, "say", 200, at, true); oneOf(value, "tone", ["alert"], at);
      const fill = value.value, max = value.max;
      if (typeof fill !== "number" || typeof max !== "number" || !Number.isFinite(fill) || !Number.isFinite(max) || max <= 0 || fill < 0 || fill > max) out.push(`${at}: a meter needs 0 ≤ value ≤ max and max over 0`);
    } else if (kind === "text") { keys(value, ["kind", "text", "look"], at); words(value, "text", 100_000, at, true, value.look === undefined || value.look === "body"); oneOf(value, "look", ["body", "quiet", "label"], at); }
    else if (kind === "markdown") { keys(value, ["kind", "text"], at); words(value, "text", 100_000, at, true, true); }
    else if (kind === "fields") {
      keys(value, ["kind", "items"], at);
      if (!Array.isArray(value.items) || value.items.length < 1 || value.items.length > 60) return void out.push(`${at}: fields holds 1 to 60 pairs`);
      value.items.forEach((item, i) => { if (!isRec(item)) return void out.push(`${at} pair ${i + 1}: not one`); keys(item, ["label", "value"], `${at} pair ${i + 1}`);
        words(item, "label", 80, `${at} pair ${i + 1}`, true); words(item, "value", 4000, `${at} pair ${i + 1} (${String(item.label)})`, true); });
    } else if (kind === "file") { keys(value, ["kind", "file", "sub"], at); file(value.file, `${at} file`); words(value, "sub", 300, at); }
    else if (kind === "pictures") {
      keys(value, ["kind", "items"], at);
      if (!Array.isArray(value.items) || value.items.length < 1 || value.items.length > 300) return void out.push(`${at}: pictures holds 1 to 300`);
      value.items.forEach((item, i) => { if (!isRec(item)) return void out.push(`${at} picture ${i + 1}: not one`); keys(item, ["file", "thumb", "label"], `${at} picture ${i + 1}`);
        file(item.file, `${at} picture ${i + 1}`); if (item.thumb !== undefined) file(item.thumb, `${at} picture ${i + 1} thumb`); words(item, "label", 120, `${at} picture ${i + 1}`); });
    } else if (kind === "buttons") { keys(value, ["kind", "actions"], at); if (!Array.isArray(value.actions) || !value.actions.length) out.push(`${at}: buttons with no button`); actions(value.actions, 6, at); }
    // a scan button: drawn by an app that said so (os.page's can: ["scan"], docs/PAGE-SCAN.md); the kit sends it to no other
    else if (kind === "scan") { keys(value, ["kind", "act", "label", "hint"], at); id(value.act, 200, `${at} act`); words(value, "label", 80, at, true); words(value, "hint", 200, at); }
    else out.push(`${at}: "${String(kind)}" is not a kind of block the app draws`);
  }

  if (!isRec(page) || page.v !== 1 || !Array.isArray(page.blocks)) return ["not a version 1 page with a list of blocks"];
  keys(page, ["v", "title", "sub", "tabs", "search", "blocks", "empty", "actions", "say", "back", "every", "next", ...(can.includes("details") ? ["form"] : []), ...(can.includes("film") ? ["filed"] : [])], "page");
  if (page.form !== undefined) {
    const f = page.form, at = "form";
    if (!isRec(f)) out.push(`${at}: not a form`);
    else {
      keys(f, ["act", "row", "title", "note", "fields", "confirm", "skip", "picture"], at);
      // (round four: the product's own picture, drawn at the top of the form; build 9 and 10 leave it out unharmed)
      if (f.picture !== undefined) file(f.picture, `${at} picture`);
      id(f.act, 200, `${at} act`); id(f.row, 200, `${at} row`);
      words(f, "title", 200, at, true); words(f, "note", 300, at); words(f, "confirm", 30, at, true); words(f, "skip", 30, at, true);
      if (!Array.isArray(f.fields) || f.fields.length < 1 || f.fields.length > 8) out.push(`${at}: 1 to 8 fields`);
      else f.fields.forEach((x, i) => {
        const here = `${at} field ${i + 1}`;
        if (!isRec(x)) return void out.push(`${here}: not a field`);
        const kinds: Record<string, string[]> = { text: ["value", "hint", "max", "required"], count: ["value", "min", "max"], choice: ["options", "value", "required"], date: ["value", "guess", "hint"] };
        if (!Object.hasOwn(kinds, String(x.kind))) return void out.push(`${here}: "${String(x.kind)}" is not a kind of field the app draws`);
        keys(x, ["kind", "key", "label", "show", ...kinds[String(x.kind)]], here);
        id(x.key, 31, `${here} key`); words(x, "label", 60, here, true); words(x, "hint", 200, here); words(x, "guess", 80, here);
        if (x.kind === "choice") { if (!Array.isArray(x.options) || x.options.length < 2 || x.options.length > 6) out.push(`${here}: 2 to 6 options`); else x.options.forEach((o, j) => { if (!isRec(o)) return; words(o, "label", 40, `${here} option ${j + 1}`, true); }); }
        if (x.kind === "count" && !(Number.isInteger(x.value) && Number.isInteger(x.min) && Number.isInteger(x.max))) out.push(`${here}: a count is whole numbers`);
      });
    }
  }
  words(page, "title", 120, "page", true); words(page, "sub", 200, "page"); words(page, "empty", 500, "page"); words(page, "say", 300, "page"); flag(page, "back", "page");
  if (page.tabs !== undefined) {
    if (!Array.isArray(page.tabs) || page.tabs.length > 12) out.push("page: more than 12 tabs, or not a list");
    else {
      page.tabs.forEach((tab, i) => { const at = `tab ${i + 1}`; if (!isRec(tab)) return void out.push(`${at}: not a tab`); keys(tab, ["label", "path", "on", "count"], at); words(tab, "label", 40, at, true);
        if (typeof tab.path !== "string" || tab.path.length > 300 || !sound(tab.path)) out.push(`${at}: its path is over 300 characters, or not a path`); flag(tab, "on", at);
        if (tab.count !== undefined && (typeof tab.count !== "number" || !Number.isFinite(tab.count))) out.push(`${at}: count is not a number`); });
      if (page.tabs.filter((tab) => isRec(tab) && tab.on === true).length > 1) out.push("page: two tabs are on at once");
    }
  }
  if (page.search !== undefined) { if (!isRec(page.search)) out.push("page: search is not a box"); else { keys(page.search, ["hint"], "search"); words(page.search, "hint", 80, "search", true); } }
  if (page.every !== undefined && (typeof page.every !== "number" || page.every < 5 || page.every > 3600)) out.push("page: every is not 5 to 3600 seconds");
  if (page.next !== undefined && page.next !== null && (typeof page.next !== "string" || !page.next || page.next.length > 2000)) out.push("page: next is not a place to carry on from");
  actions(page.actions, 2, "page");
  if (page.blocks.length > 5000) out.push(`page: ${page.blocks.length} blocks (the app draws 5,000)`);
  page.blocks.forEach((item, i) => block(item, `block ${i + 1} (${isRec(item) ? String(item.kind) : "?"})`));
  const yellow = [...(Array.isArray(page.actions) ? page.actions : []), ...page.blocks.flatMap((item) => isRec(item) && Array.isArray(item.actions) ? item.actions : [])].filter((action) => isRec(action) && action.look === "yellow").length;
  if (yellow > 1) out.push(`page: ${yellow} yellow buttons on one screen`);
  if (!page.blocks.length && !page.empty) out.push("page: no blocks and no line to say why it is empty");
  return out;
}

/** The same for one row of `os.areas`. */
export function areaProblems(area: unknown): string[] {
  const out: string[] = [];
  if (!isRec(area)) return ["not an area"];
  for (const key of Object.keys(area)) if (!["id", "name", "note", "alert", "locked", "open", "screen", "group", "fact", "count", "page", "icon"].includes(key)) out.push(`"${key}" is not a field the app knows`);
  for (const key of ["id", "name"]) if (typeof area[key] !== "string" || !area[key]) out.push(`no ${key}`);
  if (typeof area.note !== "string") out.push("no note");
  for (const key of ["alert", "locked"]) if (typeof area[key] !== "boolean") out.push(`${key} is not true or false`);
  if (area.open !== "page" && area.open !== "screen") out.push("open is not page or screen");
  if (area.open === "screen" ? typeof area.screen !== "string" || !area.screen : area.screen !== null) out.push("screen does not go with open");
  if (area.page !== undefined && area.page !== true) out.push("page is not true");
  if (area.fact !== undefined && (typeof area.fact !== "string" || !area.fact || area.fact.length > 40 || /\d{4}-\d\d-\d\d|\b[a-z]+_[a-z_]+\b|\b(undefined|null|NaN)\b/.test(area.fact))) out.push(`fact "${String(area.fact)}" is not a short plain line`);
  if (area.count !== undefined && (!Number.isInteger(area.count) || (area.count as number) < 1)) out.push("count is not a whole number over 0");
  if (area.icon !== undefined && (typeof area.icon !== "string" || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(area.icon) || area.icon.length > 40)) out.push("icon is not an icon name");
  return out;
}

/** The page paths a page leads to: its tabs, and every row and card that opens another page (its own area's, or the
 *  one the link names). */
export function linksOf(page: PageDoc, area: string): { area: string; path: string }[] {
  const seen = new Set<string>(), out: { area: string; path: string }[] = [];
  const add = (to: string, path: string) => { const key = `${to}\n${path}`; if (!seen.has(key)) { seen.add(key); out.push({ area: to, path }); } };
  for (const tab of page.tabs ?? []) add(area, tab.path);
  for (const item of page.blocks) if ((item.kind === "row" || item.kind === "card") && item.open && "path" in item.open) add(item.open.area ?? area, item.open.path);
  return out;
}
export type { Area };
