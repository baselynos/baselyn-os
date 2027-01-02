// The phone-page kit. An area's page is one `definePage({...})` in pages/<area>.ts, listed in pages/index.ts.
// The kit does the rest for every page, in one place each: is the area a place and switched on, are the phone's
// `path` / `q` / `cursor` / `act` well formed, is the button one the page really has, every string of the answer
// through the OS's redaction, the size limit, and the transfer the phone pulls. How to write a page: pages/README.md.
import { createHash } from "node:crypto";
import { config } from "../../config.ts";
import * as features from "../../features.ts";
import { isSet as financePinSet } from "../../finance-lock.ts";
import { redact } from "../../redact.ts";
import { isStock, type FeatureKey } from "../../../src/lib/instance-defs.ts";
import { fenceOf, rootOf, type Fence, type Home } from "../fence.ts";
import type { LineFiles, RemotePart } from "../files.ts";
import type { LineInbox } from "../inbox.ts";
import { fail, LineFailure, requireOn } from "../shared.ts";
import type { Area, FileRef, Methods, PageAct, PageAction, PageCan, PageDoc, PageForm } from "../protocol/messages.ts";
import { card, checkInput, doc, fitFor, mapStrings, MAX_PAGE_UPLOADS, seal, type PageContent } from "./doc.ts";
import { DEVICE, KEPT } from "../limits.ts";
import { withoutEmoji } from "../phone-words.ts";
import { areaIcon } from "./icons.ts";
import { IN_SCREEN, mayHavePage, placeDefs, shelfOf } from "./places.ts";
import { reading, turn, type Work } from "./slow.ts";
import { cut as cutWords, makeWords } from "./words.ts";

export * from "./doc.ts";
export { kept, LOADING, pacer, reading, turn, type Work } from "./slow.ts";
export { count, money, size } from "./words.ts";
export { fail, lookup, requireOn, words } from "../shared.ts";
export type { FileRef, PageAct, PageAction, PageBlock, PageCan, PageDoc, PageField, PageForm, PageLink } from "../protocol/messages.ts";

// Every string of an answer goes through this once, as it leaves (`makePages`). `cut` and `finder` use it too.
const clean = (words: string) => redact(words.replace(/\r\n?/g, "\n").replace(/(?![\t\n])[\p{Bidi_Control}\p{Cc}]/gu, ""));
/** Words as a phone is shown them: everything the OS's redaction covers is covered. For a page that splits long
 *  words into lines or pieces: cover the whole first (`shown(note).split("\n")`), never the pieces. */
export const shown = (words: string) => withoutEmoji(clean(words));
// Only display copy loses emoji. Paths, link targets, names used to save files and action IDs stay usable.
const copyFields = new Set(["title", "sub", "label", "body", "text", "name", "where", "empty", "say", "hint", "confirm", "count", "value", "tag", "time", "note", "skip", "guess"]);
const pageWords = (words: string, key?: string) => {
  if (!key || !copyFields.has(key)) return clean(words);
  const display = shown(words);
  return key === "title" || key === "name" || key === "label" ? display.trim() || "Untitled" : display;
};
/** A long line cut at a word, with an ending mark. The whole of it is covered first (the OS's redaction), then cut:
 *  a secret that a cut would break in two could no longer be told from ordinary words. */
export const cut = (words: string, limit: number) => cutWords(clean(words), limit);
/** For a page's search box: `const has = finder(ctx.q)`, then `has(thing.title, thing.note)`. Every typed word must be
 *  in the words given AS THE PHONE IS SHOWN THEM, so a search never finds (or counts) what a page covers. */
export function finder(q: string) {
  const wanted = q.toLowerCase().split(/\s+/).filter(Boolean);
  return (...words: (string | null | undefined)[]) => {
    if (!wanted.length) return true;
    const visible = shown(words.filter(Boolean).join("\n")).toLowerCase();
    return wanted.every((word) => visible.includes(word));
  };
}

/** Dates and times in words, in this OS's own time zone: `say.when(iso)` → "Today 3:00 PM". */
export const say = makeWords(config.jot.timezone);

/** The one line on an area's row in the OS tab. `count` is how many things in it need the owner (a red number). */
export type Fact = { fact?: string; count?: number; alert?: boolean };
/** What an action answers: one quiet line to show, and whether to leave the page it was pressed on. `form`: after a
 *  scan, a small form for what was scanned (docs/PAGE-SCAN.md §9), sent only to an app that says `can: ["details"]`.
 *  `link`: a card put at the top of the page the answer brings, that opens another page of the area (a form that came
 *  back too late: where to finish it, docs/PAGE-SCAN.md §9.2). */
export type Done = { say?: string; back?: boolean; form?: import("../protocol/messages.ts").PageForm; link?: { title: string; body?: string; label?: string; path: string };
  /** The page this answer brings shows a secret once (an OS connect code): it goes out in a transfer that ends
   *  SECRET_TTL after it is made, however often it is pulled, never one that a pull keeps alive. */
  secret?: true;
  /** Receipts for the takes a press put away (docs/PAGE-FILM.md §4), for an app with the film camera. */
  filed?: import("../protocol/messages.ts").Filed[] };

/** Where a file a page offers may live: the Library, a project's folder, a Files workspace, or a Content folder. */
export type FileHome = Home;
/** A remote file's ties: `group` names what it belongs to (a connected project: files.ts `dropRemote` ends all of that
 *  group's transfers at once), `alive` is asked with the switches at the tap and at every part (is that still there). */
export type RemoteOpts = { group?: string; alive?: () => boolean };
export type Refs = {
  /** A file as a card this phone can open. `home` is where it lives; the kit finds that folder from the config
   *  itself, so a page cannot offer a file from anywhere else. `where` is the plain words shown under its name
   *  ("Library", "Harbor Street Bakery · Docs"). Null when it cannot be offered (outside those folders, gone,
   *  blocked, its area switched off): `file()`, `pictures()` and `to.file()` leave a null out. */
  file(path: string, home: FileHome, where: string): Promise<FileRef | null>;
  projectFileOpener?: (file: FileRef) => ReturnType<LineFiles["projectFileOpener"]>;
  /** Long words of the page's own as a note the phone opens. `id` names it inside this area; `read` gives the words
   *  again when the phone opens it (the same words, or the phone is told to open the page again). */
  text(id: string, title: string, read: () => string): FileRef;
  /** A media clip of the page's own (such as a voicemail recording or cover art) that the phone opens in its media player.
   *  Gated by this area's `on` switch and the optional `allowed` check at open and on every chunk. Never exposes a disk path. */
  media(id: string, title: string, fileName: string, size: number, read: () => Buffer | null | Promise<Buffer | null>, allowed?: () => boolean): FileRef | null;
  /** A streamed media file of the page's own (such as a Music MP3), read by descriptor chunk-by-chunk inside `root`.
   *  `fileId`: the file itself as offered (fence.ts `fileIdentity`); `fileVer`: its modified time and size as offered
   *  (`<mtimeNs>.<size>`). A file replaced, or rewritten in place, since is never opened under this reference. */
  mediaFile(id: string, title: string, fileName: string, size: number, resolvePath: () => { abs: string; root: string } | Promise<{ abs: string; root: string }>, fileId?: string, fileVer?: string): FileRef | null;
  /** A file on another machine that this page offers (a connected project's shared file), read a part at a time
   *  through `readPart` (which owns the fetch and its checks). `id` names it inside this area and must change when the
   *  file does. Open only while this area AND Files are on (asked at the tap and at every part); never saved to the
   *  phone's files. Null when it cannot be offered. */
  remote(id: string, title: string, fileName: string, size: number, readPart: RemotePart, where: string, opts?: RemoteOpts): FileRef | null;
  /** A small picture or video poster for a file already offered to the phone. A page can also ask for a document's
   *  first page, gated by the phone's `docpics` capability. Nothing is made until the phone opens it. */
  small(file: FileRef | null, docpics?: boolean): FileRef | null;
};

export type PageCtx = {
  area: FeatureKey;
  /** The page inside the area ("" = its first page), and the same split at "/" with each part decoded. */
  path: string; parts: string[];
  /** What was typed in the page's search box ("" = nothing). */
  q: string;
  /** A `next` this page sent earlier, asking for the rows after it. */
  cursor: string | null;
  /** The button that was just pressed (already run by its handler in `actions`), else null. */
  act: PageAct | null;
  /** Does the phone's app draw this piece (it said so in `os.page`'s `can`)? A page may send a piece anyway: the kit
   *  takes out any the app didn't name before the page leaves. */
  can: (piece: PageCan) => boolean;
  device: string;
  platform?: Methods["boot"]["p"]["platform"];
  signal: AbortSignal;
  ref: Refs;
  /** The fence around one of an area's own folders (../fence.ts), for a page that lists what is in it: `see` says
   *  whether an entry is shown, by the same rules that decide whether a phone may open it. Null when the folder is
   *  not one the OS lists for that area, or cannot be reached. */
  fence(root: string, home: FileHome): Promise<Fence | null>;
  /** A slow read made for this request alone (a walk of folders): `run` gets a `Work` and calls `work.step()` for
   *  every entry. It stops when this request is cancelled, a phone may only have a couple going at once, and one
   *  that runs long is cut short (slow.ts `reading`). */
  read<T>(run: (work: Work) => Promise<T>, deadline?: boolean): Promise<T>;
  /** Require a source area to stay on while the phone downloads this page. */
  requireOnPull(area: FeatureKey): void;
  /** Is another area switched on (before naming a project, linking into another area, …). */
  on(area: FeatureKey): boolean;
  /** The owner's Inbox, for a page whose button sends files up to it (Content → Film). Null where a kit has none. */
  inbox: Pick<LineInbox, "on" | "keep" | "holds" | "fileOf"> | null;
};

export type PageDef = {
  /** The place this page belongs to: a switch id from the registry that pages/places.ts lists as a place. */
  area: FeatureKey;
  /** Only when the area's own switch is not the whole story. Default: the switch. */
  on?: () => boolean;
  /** The area's row in the OS tab. Keep it cheap; a slow or failing one means no fact. */
  fact?: () => Fact | null | Promise<Fact | null>;
  /** Every button this area's pages may show, by `PageAction.id`. A press with any other id is refused before
   *  the page runs. The handler checks `act.row` against real data, does the one thing, and says what happened. */
  actions?: Record<string, (ctx: PageCtx, act: PageAct) => Done | void | Promise<Done | void>>;
  page: (ctx: PageCtx) => PageContent | Promise<PageContent>;
  /** What one of the app's own screens asks while it's open, by `PageAct.id`: answered with `data` alone. No button on a
   *  page offers it, so the kit can't check it against one, and nothing is drawn again: the handler checks all of it (the
   *  path, `act.text`, `act.files`). Only from an app that says it has that screen (`can`). */
  calls?: Record<string, { can: PageCan; run: (ctx: PageCtx, act: PageAct) => unknown }>;
  /** Remember which destination the phone actually opened before it starts a resumable upload. */
  opened?: (ctx: PageCtx, page: PageDoc) => void;
  /** A form's Confirm (`PageAct.fields`), by the form's `act` (the part before any "~"): only from an app that says
   *  `can: ["details"]`, and only for a form the kit sent that phone, on that page, for that row a short while ago (its
   *  receipt). The kit checks the fields against that form's own keys, choices, ranges and lengths first, drops the
   *  ones its `show` hides, answers a repeat of the same Confirm from the receipt, and the handler still checks
   *  `act.row` against real data and the version the form was drawn on. */
  forms?: Record<string, (ctx: PageCtx, act: PageAct) => Done | void | Promise<Done | void>>;
  /** A form's Confirm whose receipt is gone (past ten minutes, the OS restarted): nothing in it is saved, and the scan
   *  was already done, so "scan it again" would do it twice. The page says what to do instead, with a `link` to where
   *  to finish (the thing's own page, the list of what's waiting). Reads only; `act.row` is as the phone sent it. */
  formLost?: (ctx: PageCtx, act: PageAct) => Done | Promise<Done>;
  /** What a scanned code is, as this area counts codes the same (Kitchen: the one product a UPC-A and its EAN-13 are),
   *  for the repeat guard. Default: the text as it came. */
  scanKey?: (text: string, format: PageAct["format"]) => string;
};
export const definePage = (def: PageDef) => def;

/** A button's id that also says what the page showed when it drew the button: `stamped("approve", draft.body)`. The
 *  handler is still `actions.approve`. When the words have changed since, the page no longer has a button with that
 *  id, so the press is refused as out of date (see `offered` below): a yes can only be for the words that were on
 *  screen. */
export const stamped = (id: string, ...shown: string[]) => `${id}~${createHash("sha256").update(shown.join("\0")).digest("hex").slice(0, 16)}`;

/** A path inside an area from its parts: `pathTo("job", id)` → "job/<id>", safe for any id. */
export const pathTo = (...parts: string[]) => parts.map(encodeURIComponent).join("/");

/** How long a page that shows a secret once (an OS connect code) can be pulled after it is made: a fixed end, the same
 *  as the secret's own (pages/projects.ts), so the transfer never outlives it. */
export const SECRET_TTL = 120_000;
const FACT_MS = 1500;
const STALE = "That changed since you opened it. Pull down and try again.";
/** A phone's camera reads the same code many times a second: the same code from the same phone, for the same button,
 *  within this long, is answered with the line it got the first time and done once (docs/PAGE-SCAN.md). */
export const SCAN_AGAIN_MS = 2500;
const SCAN_CODE = /^[\x20-\x7e]{1,200}$/; // what a scan may carry: one line of plain characters (each page checks its own kind)

// Where one page offers a press: among its own buttons (no row), or on the row or card the press names. For a tick
// box it also says what the box shows now.
function offerIn(page: PageDoc, act: PageAct, pickerOnly = false): { check?: boolean; scan?: true; action?: PageAction } | null {
  const match = (actions?: PageAction[]) => actions?.find((action) => action.id === act.id && (!pickerOnly || action.choose));
  if (act.row === undefined) {
    if (page.blocks.some((block) => block.kind === "scan" && block.act === act.id)) return { scan: true };
    const action = match(page.actions) ?? page.blocks.flatMap((block) => block.kind === "buttons" ? block.actions : []).find((a) => a.id === act.id);
    return action ? { action } : null;
  }
  for (const block of page.blocks) {
    if ((block.kind !== "row" && block.kind !== "card" && block.kind !== "check" && block.kind !== "build") || block.id !== act.row) continue;
    if (block.kind === "build") {
      if (!pickerOnly && block.share?.act === act.id) return { action: { id: act.id, label: "Share", owner: block.share.owner } };
    } else {
      const action = match(block.actions);
      if (action) return { action };
      if (!pickerOnly && block.kind === "row" && block.lead && "check" in block.lead && block.lead.act === act.id) return { check: block.lead.check };
    }
  }
  return null;
}

/** How long a form sent after a scan can be Confirmed (and its answer repeated). */
const FORM_MS = 10 * 60_000;
const LOST = "That form was open too long, so nothing in it was saved. Open the page again to finish.";
const SAVED = "That was saved already. Open it on its page to change it again.";
/** A field's value as the form showed it, in words, and the same words however the phone spaced them. */
const shownValue = (f: PageForm["fields"][number]) => ("value" in f && f.value !== undefined ? String(f.value) : "");
const sameWords = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();
/** Only the fields a Confirm changed: one that comes back exactly as the form SHOWED it (the phone is sent words
 *  without emoji, through the OS's redaction) is unchanged, and the page's handler never sees it, so nothing is renamed,
 *  approved or rewritten by being sent back as it was (final fix pass, Astra H5). `form` is the form as it went out. */
export function changedFields(form: PageForm, fields: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(fields)) {
    const f = form.fields.find((x) => x.key === k);
    if (!f) continue;
    const was = shownValue(f);
    const same = f.kind === "count" ? Number(v) === Number(was) : f.kind === "choice" ? v === was : sameWords(v, was);
    if (!same) out[k] = v;
  }
  return out;
}
const formKey = (device: string, area: string, parts: string[], act: string, row: string) => [device, area, parts.join("/"), act, row].join("\0");
/** A Confirm's fields, checked against the form that was sent: only its keys; a choice one of its options, a count a whole
 *  number in its range, words within its length, a needed one filled in. A field the form hides (its `show`) is left
 *  out. Anything else is refused in plain words, never swapped for a default (fix 1, Sol M6 / Astra L4). */
export function fieldsFor(form: PageForm, sent: Record<string, string>): Record<string, string> {
  const known = new Set(form.fields.map((f) => f.key));
  if (Object.keys(sent).some((k) => !known.has(k))) fail("failed", "That form couldn't be read. Try again.");
  const out: Record<string, string> = {};
  const value = (k: string) => (Object.hasOwn(sent, k) ? sent[k] : undefined);
  for (const f of form.fields) {
    if (f.show) { const on = value(f.show.key) ?? (form.fields.find((x) => x.key === f.show!.key) as { value?: unknown } | undefined)?.value; if (on !== f.show.is) continue; }
    const v = value(f.key), what = f.label.replace(/\s*\(optional\)$/i, "").toLowerCase();
    if (f.kind === "text") {
      if (v !== undefined && v.length > f.max) fail("failed", `${f.label.replace(/\s*\(optional\)$/i, "")}: use ${f.max} letters at most.`);
      if (f.required && !(v ?? "").trim()) fail("failed", `Type ${what}, then Confirm.`);
    } else if (f.kind === "count") {
      if (v !== undefined && !(/^\d{1,4}$/.test(v) && Number(v) >= f.min && Number(v) <= f.max)) fail("failed", `${f.label} is a whole number from ${f.min} to ${f.max}.`);
    } else if (f.kind === "choice") {
      // (empty only where the form showed no choice: a way of keeping track or a level has no empty one: Sol 11)
      if (v !== undefined && !(v === "" && f.value === undefined) && !f.options.some((o) => o.value === v)) fail("failed", `Pick one of the choices for ${what}.`);
      if (f.required && !v) fail("failed", `Pick ${what}, then Confirm.`);
    } else if (v !== undefined && v.length > 40) fail("failed", "Type the date as it's printed, like Dec 9 or 12/9.");
    if (v !== undefined) out[f.key] = v;
  }
  return out;
}

/** `files`: the phone line's file store (only what the kit uses of it). `nameOf`: an area's name on this OS. */
export function makePages(defs: readonly PageDef[], files: Pick<LineFiles, "download" | "catalogReference" | "pageText" | "smallReference"> & Partial<Pick<LineFiles, "pageMedia" | "pageFile" | "pageRemote" | "projectFileOpener">>,
    nameOf: (place: { id: string; label: string }) => string = (place) => place.label,
    screenFact: (id: FeatureKey) => Fact | null = () => null,
    inbox: PageCtx["inbox"] = null) {
  const pages = new Map<string, PageDef>();
  for (const def of defs) {
    if (mayHavePage(def.area) && !pages.has(def.area)) pages.set(def.area, def);
    else console.warn(`[app-line] The phone page for "${def.area}" was left out: it is listed twice, or it is not a place that may have one.`);
  }
  function isOn(id: FeatureKey) {
    const own = pages.get(id)?.on;
    if (!own) return features.on(id);
    try { return own(); } catch { return false; }
  }
  const listed = () => placeDefs().filter((place) => isOn(place.id));
  // how many pages each phone asked for in the last minute (../limits.ts DEVICE.pagesPerMinute)
  const asked = new Map<string, number[]>();
  // the last few scans, by phone, area, page, button and code: when, and the line they got
  type Scan = { at: number; done: Done; going: Promise<Done> | null };
  const scans = new Map<string, Scan>();
  // the forms sent after a scan, by phone, area, page, form and row: the form as it was SHOWN (B2), the very scan entry
  // it came from (B3), its Confirm once claimed (`going`: identical ones at once share it) and its answer once done
  // (fix 1: a Confirm is only for a form this phone was sent; a repeat is answered from here)
  type Receipt = { form: PageForm; at: number; scan: { key: string; entry: Scan } | null; going: { digest: string; out: Promise<Done> } | null; done: { digest: string; out: Done } | null };
  const receipts = new Map<string, Receipt>();
  // A picker can sit deep in a list. Remember which part sent it, as a hint for the live button check below.
  const choicePages = new Map<string, string>();
  function count(device: string) {
    const now = Date.now(), lately = (asked.get(device) ?? []).filter((at) => now - at < 60_000);
    if (lately.length >= DEVICE.pagesPerMinute) fail("busy", "That is a lot of pages at once. Wait a moment and try again.");
    if (!asked.has(device) && asked.size >= 256) asked.delete(asked.keys().next().value!);
    asked.set(device, [...lately, now]);
  }

  async function factOf(id: FeatureKey): Promise<Fact> {
    const read = pages.get(id)?.fact ?? (() => screenFact(id));
    let timer: NodeJS.Timeout | undefined;
    try {
      const found = await Promise.race([Promise.resolve().then(read), new Promise<null>((done) => { timer = setTimeout(done, FACT_MS, null); })]);
      if (!found) return {};
      const fact = typeof found.fact === "string" ? cut(shown(found.fact), 40) : "";
      const count = Number.isInteger(found.count) && found.count! > 0 ? Math.min(found.count!, 999) : 0;
      return { ...(fact ? { fact } : {}), ...(count ? { count } : {}), ...(found.alert === true ? { alert: true } : {}) };
    } catch { return {}; }
    finally { clearTimeout(timer); }
  }

  return {
    /** Is this area there right now: switched on, and whatever else its own page asks (files.ts asks, for a file an
     *  area offered). */
    isOn: (id: string) => placeDefs().some((place) => place.id === id) && isOn(id as FeatureKey),
    /** The ids of the places switched on right now (what a tab bar slot may name). */
    ids: () => listed().map((place) => place.id as string),
    /** The icon the OS draws for an area (pages/icons.ts): for a row the line adds itself, like the Inbox. */
    icon: (id: string) => areaIcon(id, isStock(config.instance)),
    async areas(): Promise<Methods["os.areas"]["r"]> {
      // each row's fact starts in a turn of its own, so the list never holds the OS for the sum of them
      const places = listed(), asked: Promise<Fact>[] = [];
      for (const place of places) { asked.push(factOf(place.id)); await turn(); }
      const facts = await Promise.all(asked);
      const stock = isStock(config.instance);
      const areas = places.map((place, i): Area => {
        const { alert = false, ...fact } = facts[i];
        const screen = pages.has(place.id) ? null : IN_SCREEN[place.id] ?? null; // (Rooms: the app's own Crew screen shows them)
        const icon = areaIcon(place.id, stock); // the icon the OS draws for it (pages/icons.ts); none = the app picks
        return { id: place.id, name: pageWords(nameOf(place), "name"), note: fact.fact && fact.fact.length <= 24 ? fact.fact : "", alert, locked: place.id === "finance" && financePinSet(), open: screen ? "screen" : "page", screen,
          group: shelfOf(place), ...(pages.has(place.id) ? { page: true } : {}), ...(icon ? { icon } : {}), ...fact };
      });
      return { areas, pages: 1 };
    },
    async open(request: unknown, device: string, signal: AbortSignal, platform?: PageCtx["platform"]): Promise<{ transfer: string }> {
      const input = checkInput(request);
      count(device);
      const place = placeDefs().find((known) => known.id === input.area) ?? fail("not-found", "That area isn't on your OS.");
      const name = nameOf(place), gate = () => requireOn(isOn(place.id), `${name} is turned off on your OS.`);
      gate();
      const def = pages.get(place.id) ?? fail("off", `${name} is on your OS. It is not on the phone yet.`);
      let parts: string[];
      try { parts = input.path.split("/").filter(Boolean).map(decodeURIComponent); }
      catch { fail("not-found", "That page is no longer there. Go back and open it again."); }
      // one fence a folder for the whole request: what it learns about a folder serves every file offered from it
      const fences = new Map<string, Promise<Fence | null>>();
      const fence = (root: string, home: Home) => { const key = `${home}\0${root}`; let found = fences.get(key); if (!found) fences.set(key, found = fenceOf(root, home)); return found; };
      const sources = new Set<FeatureKey>();
      const ctx: PageCtx = {
        area: place.id, path: input.path, parts, q: input.q, cursor: input.cursor, act: input.act, device, platform, signal, on: features.on, requireOnPull: (area) => sources.add(area), fence, read: (run, deadline) => reading(device, signal, run, deadline),
        can: (piece) => input.can.includes(piece),
        ref: {
          // `via`: this area offered it. A file from another area's folder (Office showing a workspace file) stays
          // open only while both are switched on.
          file: async (path, home, where) => {
            const root = rootOf(path, home);
            return root ? files.catalogReference({ path, root, area: home, where, ...(home === place.id ? {} : { via: place.id }) }, device, await fence(root, home)) : null;
          },
          projectFileOpener: (file) => files.projectFileOpener?.(file.ref, device) ?? null,
          text: (id, title, read) => files.pageText(place.id + ":" + id, pageWords(title, "title"), shown(read()), () => shown(read()), device, () => isOn(place.id), name),
          media: (id, title, fileName, size, read, allowed) => files.pageMedia?.(place.id + ":" + id, pageWords(title, "title"), fileName, size, read, device,
            () => isOn(place.id) && (allowed?.() ?? true), name) ?? null,
          mediaFile: (id, title, fileName, size, resolvePath, fileId, fileVer) => files.pageFile?.(place.id + ":" + id, pageWords(title, "title"), fileName, size, resolvePath, device, () => isOn(place.id), name, fileId, fileVer) ?? null,
          remote: (id, title, fileName, size, readPart, where, opts = {}) =>
            files.pageRemote?.(place.id + ":" + id, pageWords(title, "title"), fileName, size, readPart, device,
              () => isOn(place.id) && features.on("files") && (opts.alive?.() ?? true), where, opts.group) ?? null,
          small: (file, docpics) => file ? files.smallReference(file.ref, device, docpics && input.can.includes("docpics")) : null,
        },
        inbox,
      };
      // A press is a write from a phone, and the OS cannot see whether the app asked "are you sure". So before any
      // handler runs, the page the press names is drawn as it is NOW and the press must be on it: that button, on
      // that row, in the state the row is in today (a long list is followed part by part). A press for a page, a row
      // or a state that is no longer there is refused, and nothing is changed.
      // (the page as it would have been sent to THIS app: a piece it didn't say it draws was never on its screen, so it
      // can't be pressed either: Astra 6)
      const choiceKey = (id: string, row: string) => JSON.stringify([device, place.id, parts, input.q, id, row]);
      async function offered(act: PageAct) {
        if (ctx.can("choose") && act.row !== undefined) {
          const hint = choicePages.get(choiceKey(act.id, act.row)) ?? input.cursor;
          if (hint !== null) {
            const page = fitFor(await def.page({ ...ctx, act: null, cursor: hint }), input.can);
            signal.throwIfAborted();
            const found = offerIn(page, act, true);
            if (found) return found;
          }
        }
        for (let cursor: string | null = null, part = 0; part < 20; part++) {
          const page: PageDoc = fitFor(await def.page({ ...ctx, act: null, cursor }), input.can);
          signal.throwIfAborted();
          const found = offerIn(page, act);
          if (found) return found;
          if (!(cursor = page.next ?? null)) break;
        }
        return fail("failed", STALE);
      }
      let scanRef: Receipt["scan"] = null;
      try {
        const asks = input.act && def.calls && Object.hasOwn(def.calls, input.act.id) ? def.calls[input.act.id] : null;
        if (asks) {
          const { id: _id, text: _text, files: _files, ...rest } = input.act!;
          if (!ctx.can(asks.can) || Object.keys(rest).length) fail("failed", "That button is out of date. Open this page again.");
          const data = mapStrings(await asks.run(ctx, input.act!), clean);
          signal.throwIfAborted();
          gate();
          const bytes = seal({ v: 1, title: name, blocks: [], data });
          return { transfer: files.download(device, () => { gate(); return bytes; }, bytes.length) };
        }
        let done: Done = {};
        if (input.act?.fields !== undefined) {
          if (input.act.files) fail("failed", STALE);
          // a form's Confirm: only from an app that draws forms, only to a form handler the page has, only for a form
          // this phone was sent on this page for this row
          const id = input.act.id.split("~")[0], confirm = input.can.includes("details") && def.forms && Object.hasOwn(def.forms, id) ? def.forms[id] : null;
          if (!confirm) fail("failed", "That button is out of date. Open this page again.");
          const now = Date.now();
          for (const [k, r] of receipts) if (now - r.at > FORM_MS && !r.going) receipts.delete(k);
          const receipt = receipts.get(formKey(device, place.id, parts, input.act.id, input.act.row ?? ""));
          if (!receipt) {
            // gone (ten minutes, a restart): nothing in it is saved, and never "scan it again", which would count the
            // scan a second time: the page's own words and where to finish (final fix pass, Sol 3)
            done = def.formLost ? (await def.formLost(ctx, input.act)) ?? {} : fail("failed", LOST);
          } else {
            const fields = fieldsFor(receipt.form, input.act.fields), digest = createHash("sha256").update(JSON.stringify(Object.entries(fields).sort())).digest("hex");
            if (receipt.done || receipt.going) {
              // the same Confirm again (an answer lost on the way, or sent twice at once): its one answer, nothing done
              // twice or touched; a different one after it is refused
              if ((receipt.done ?? receipt.going)!.digest !== digest) fail("failed", SAVED);
              done = receipt.done ? receipt.done.out : await receipt.going!.out;
            } else {
              // claimed before the handler runs, so identical Confirms at once share one outcome (Sol 12); a failure
              // lets go of the claim, so a try again is a try
              gate();
              const going = Promise.resolve().then(() => confirm(ctx, { ...input.act!, fields: changedFields(receipt.form, fields) })).then((d) => d ?? {});
              receipt.going = { digest, out: going };
              try { done = await going; } finally { receipt.going = null; }
              receipt.done = { digest, out: done };
              // (Confirm readies the camera for the next one: the very scan entry that issued this form, and only while
              // it's still the one in place, can be scanned again now; a newer scan's stays: Astra H4)
              if (receipt.scan && scans.get(receipt.scan.key) === receipt.scan.entry) scans.delete(receipt.scan.key);
              receipt.scan = null;
            }
          }
          gate();
        } else if (input.act) {
          const id = input.act.id.split("~")[0], press = def.actions && Object.hasOwn(def.actions, id) ? def.actions[id] : null;
          if (!press) fail("failed", "That button is out of date. Open this page again.");
          const now = await offered(input.act);
          const upload = now.action?.upload;
          if (upload) {
            if (!input.act.files || input.act.files.length > (upload.max ?? MAX_PAGE_UPLOADS)
              || (upload.choose ? !upload.choose.some(({ value }) => value === input.act!.text) : input.act.text !== undefined))
              fail("failed", "Choose files and try again.");
          } else if (input.act.files) fail("failed", STALE);
          // a tick says what the box should become; one that already shows it is done, and is not done twice
          if (now.check !== undefined && typeof input.act.on !== "boolean") fail("failed", STALE);
          if (now.scan) {
            // a scan carries what the camera read; the same code again from this phone a moment later is the camera
            // seeing it twice: the same line, done once. The key is held before the write (two reads at once share
            // the first one's answer), its window starts when the write is done, and a write that failed holds
            // nothing (review M1, Astra 7). The code is the page's own canonical one (scanKey).
            const code = input.act.text ?? "";
            if (!SCAN_CODE.test(code)) fail("failed", "That code couldn't be read. Try again.");
            let canon = code;
            try { canon = def.scanKey ? def.scanKey(code, input.act.format) : code; } catch { /* the page refuses it below */ }
            // (the page by the path as it was routed, so one shelf spelled two ways is one: Astra 7)
            const key = [device, place.id, parts.join("/"), input.act.id, canon].join("\0"), at = Date.now(), last = scans.get(key);
            for (const [k, x] of scans) if (!x.going && at - x.at > SCAN_AGAIN_MS) scans.delete(k);
            // (a repeat gets the first one's answer whole: its line, and its form for an app that draws one)
            if (last?.going) { scanRef = { key, entry: last }; done = await last.going; }
            else if (last && at - last.at <= SCAN_AGAIN_MS) { scanRef = { key, entry: last }; done = last.done; }
            else {
              const going = Promise.resolve().then(() => press(ctx, input.act!)).then((d) => d ?? {});
              if (scans.size >= 256) { const idle = [...scans].find(([, x]) => !x.going); if (idle) scans.delete(idle[0]); }
              const held: Scan = { at, done: {}, going };
              scans.set(key, held);
              scanRef = { key, entry: held };
              try { done = await going; held.at = Date.now(); held.done = done; held.going = null; }
              catch (error) { if (scans.get(key) === held) scans.delete(key); throw error; }
            }
          } else if (now.check === undefined || now.check !== input.act.on) {
            gate();
            done = (await press(ctx, input.act)) ?? {};
          }
          gate();
        }
        // (the change is made: if the page cannot be drawn again, or the phone has gone, the press still succeeded)
        sources.clear();
        const { allowed, ...page } = done.back ? doc(name, []) : !input.act ? await def.page(ctx) : await Promise.resolve().then(() => def.page(ctx)).catch(() => doc(name, [], { back: true }));
        signal.throwIfAborted();
        // Keep search on a filtered result so the owner can change or clear the query.
        if (!input.q && !page.blocks.length) delete page.search;
        // a piece the app didn't say it draws never leaves (build 6 and older say nothing: they get none; build 9 says
        // "scan" only: no form, no slide)
        const linked = done.link ? { ...page, blocks: [card(done.link.title, { ...(done.link.label ? { label: done.link.label } : {}), ...(done.link.body ? { body: done.link.body } : {}), open: { path: done.link.path } }), ...page.blocks] } : page;
        const fitted = fitFor({ ...linked, ...(done.form ? { form: done.form } : {}) }, input.can);
        // (a native screen's `data` is facts, not page copy: only the OS's redaction, never reworded or emptied of emoji)
        const { data, ...words } = fitted;
        const out: PageDoc = { ...mapStrings({ ...words, ...(done.say ? { say: done.say } : {}), ...(done.back ? { back: true } : {}) }, pageWords),
          ...(data === undefined ? {} : { data: mapStrings(data, clean) }), ...(done.filed && ctx.can("film") ? { filed: done.filed } : {}) };
        // a form that goes out leaves its receipt, with the form as the phone is shown it: only this phone, on this page,
        // can Confirm it, for a while
        if (fitted.form && out.form && input.act && input.act.fields === undefined) {
          if (receipts.size >= 256) receipts.delete(receipts.keys().next().value!);
          const k = formKey(device, place.id, parts, fitted.form.act, fitted.form.row), was = receipts.get(k);
          if (!was?.done && !was?.going) receipts.set(k, { form: out.form, at: Date.now(), scan: scanRef, going: null, done: null });
        }
        const bytes = seal(out);
        if (input.cursor !== null && ctx.can("choose")) for (const block of fitted.blocks) {
          if (block.kind !== "row" || block.id === undefined) continue;
          for (const action of block.actions ?? []) if (action.choose) {
            const key = choiceKey(action.id, block.id);
            choicePages.delete(key);
            if (choicePages.size >= KEPT.refs) choicePages.delete(choicePages.keys().next().value!);
            choicePages.set(key, input.cursor);
          }
        }
        let opened = false;
        return { transfer: files.download(device, () => {
          gate();
          requireOn([...sources].every((area) => features.on(area)), "A source for this page is turned off on your OS.");
          if (!opened) { opened = true; def.opened?.(ctx, fitted); }
          return bytes;
        }, bytes.length, done.secret ? Date.now() + SECRET_TTL : undefined, allowed) };
      } catch (error) {
        if (!(error instanceof LineFailure))
          console.warn(`[app-line] The phone page for "${place.id}" failed: ${clean(String((error as Error)?.message ?? error)).slice(0, 300)}`);
        throw error;
      }
    },
  };
}
export type LinePages = ReturnType<typeof makePages>;
