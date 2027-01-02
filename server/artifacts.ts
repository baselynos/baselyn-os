// Artifacts on the server (docs/ARTIFACTS.md): the shelf, the owner's routes, and what an agent may do.
// - Data: data/artifacts (folder 700, files 600, server/private-store.ts). index.json is the shelf; beside it each version's
//   page (<id>.<n>.html), its picture (<id>.<n>.webp) and what the page saved (<id>.saved.json).
// - A page is content from outside, whoever made it: it leaves here only inside the closed box (src/artifacts/box.ts), under a policy that
//   gives it an origin of its own. It never sees the OS, a cookie or another page.
// - An agent makes one and sends a new version of it; the one before is kept. It never deletes, hides or pins.
// - A new version is opened once in a closed Chrome (artifact-shot.ts) for its picture and what goes wrong in it, which the agent
//   is told. No Chrome, or a busy one: it's on the shelf all the same, with a drawn cover.
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import type { IncomingMessage } from "node:http";
import type { Kit } from "./addon-kit.ts";
import type { Action, Param } from "./agent-routes.ts";
import { agentLink } from "./app-link.ts";
import { config, DATA, profileName } from "./config.ts";
import { ContentError } from "./content-files.ts";
import * as features from "./features.ts";
import { OWNER } from "./instance.ts";
import * as people from "./people.ts";
import { privateStore } from "./private-store.ts";
import * as projects from "./projects.ts";
import { boxed, POLICY, SANDBOX } from "../src/artifacts/box.ts";
import { cleanKept, cleanSaved, cleanSent, HTML_MAX, ID, inOrder, KINDS, kindOf, linkTo, SAVED_MAX, VERSIONS, type Item, type Saved, type Version } from "../src/artifacts/model.ts";
import { taken, type Kept } from "../src/artifacts/saver.ts";
import { look } from "./artifact-shot.ts";

/** Its folder is private: Files, the Library, previews, chat links and zips never open it (server/index.ts). */
export const DIR = join(DATA, "artifacts");
const store = privateStore(DIR);
const INDEX = "index.json", MOST = 300, ROOM = 1024 * 1024 * 1024;
const BROKEN = "Your artifacts can't be read on your OS. Nothing was changed. Ask your agent to check them.";
const GONE = "That artifact isn't here any more.";
/** A refusal written for the owner: the screen and the phone show it as it is. */
const bad = (message: string, code = 400) => new ContentError(code, message, { plain: true });
const now = () => new Date().toISOString();
const pageFile = (id: string, n: number) => `${id}.${n}.html`, pictureFile = (id: string, n: number) => `${id}.${n}.webp`, savedFile = (id: string) => `${id}.saved.json`;

// ── the shelf ────────────────────────────────────────────
let mem: Item[] | null = null, broken = false;
const isItem = (a: any): a is Item => !!a && typeof a === "object" && ID.test(a.id) && typeof a.title === "string" && !!kindOf(a.kind) && typeof a.updatedAt === "string"
  && Array.isArray(a.versions) && a.versions.length > 0 && a.versions.every((v: any) => Number.isInteger(v?.n) && v.n > 0) && a.versions.some((v: any) => v.n === a.version) && Number.isInteger(a.saves) && Number.isInteger(a.starts);
function shelf(): Item[] {
  if (mem) return mem;
  if (broken) throw bad(BROKEN, 503);
  try {
    const text = store.read(INDEX), j = text === null ? { version: 1, items: [] } : JSON.parse(text);
    if (j?.version !== 1 || !Array.isArray(j.items) || !j.items.every(isItem)) throw new Error("not a shelf this OS knows");
    return (mem = j.items);
  } catch (e: any) {
    broken = true;
    console.error(`artifacts: the shelf can't be read (${e?.code ?? "its shape"})`);
    throw bad(BROKEN, 503);
  }
}
function keep(items: Item[]) {
  store.write(INDEX, JSON.stringify({ version: 1, items }));
  mem = items;
}
const write = (a: Item) => { keep(shelf().map((x) => (x.id === a.id ? a : x))); return a; };
export function one(id: string): Item {
  return (ID.test(id) ? shelf().find((x) => x.id === id) : undefined) ?? (() => { throw bad(GONE, 404); })();
}
export const list = (): Item[] => inOrder(shelf());
/** A version's page, as it was sent. */
export function html(a: Item, n = a.version): string {
  if (!a.versions.some((v) => v.n === n)) throw bad("That version isn't kept any more.", 404);
  return store.read(pageFile(a.id, n)) ?? (() => { throw bad(GONE, 404); })();
}
export const picture = (a: Item, n = a.version): Buffer | null => (a.versions.find((v) => v.n === n)?.picture ? store.bytes(pictureFile(a.id, n)) : null);
function kept(id: string): Kept {
  const text = store.read(savedFile(id));
  try { return cleanKept(text === null ? null : JSON.parse(text)); } catch { return cleanKept(null); }
}
/** What was done in it: words by name. */
export const saved = (id: string): Saved => kept(id).saved;

// ── what may be written ──────────────────────────────────
function words(v: unknown, max: number, what: string, must = false): string {
  if (v !== undefined && v !== null && typeof v !== "string") throw bad(`${what} is plain words.`);
  const s = (v ?? "").toString().replace(/[\p{Cc}\p{Bidi_Control}]+/gu, " ").replace(/\s+/g, " ").trim();
  if (must && !s) throw bad(`${what} is missing.`);
  if (s.length > max) throw bad(`${what} can be ${max} characters at most.`);
  return s;
}
function page(v: unknown): { text: string; size: number } {
  if (typeof v !== "string" || !v.includes("<")) throw bad("Send the whole page as html: one self-contained file.");
  const size = Buffer.byteLength(v);
  if (size > HTML_MAX) throw bad(`That page is ${(size / 1e6).toFixed(1)} MB. It can be 2 MB at most: make its pictures smaller, or draw them.`, 413);
  return { text: v.replace(/\0/g, ""), size };
}
function projectOf(v: unknown): Item["project"] {
  if (v === undefined || v === null || v === "") return null;
  const p = typeof v === "string" && features.on("projects") ? projects.resolveRef(v) : undefined;
  if (!p) throw projects.absent(v) ?? bad("There's no project by that name. Leave it out, or take the id from projects.list.", 404);
  return { id: p.id, name: p.name };
}
function room(more: number) {
  if (store.used() + more > ROOM) throw bad(`The artifacts shelf is full. ${OWNER} can delete some that aren't needed any more.`, 507);
}
export function make(b: Record<string, unknown>, by: string): Item {
  const items = shelf(), { text, size } = page(b.html), kind = b.kind === undefined ? "page" : kindOf(b.kind);
  if (!kind) throw bad(`The kind is one of: ${Object.keys(KINDS).join(", ")}.`);
  if (items.length >= MOST) throw bad(`There are ${MOST} artifacts already. ${OWNER} can delete some that aren't needed any more.`, 507);
  const title = words(b.title, 60, "The title", true), about = words(b.about, 160, "The line about it"), project = projectOf(b.project);
  room(size);
  let id: string;
  do id = `a-${randomBytes(4).toString("hex")}`; while (items.some((x) => x.id === id));
  const at = now(), a: Item = { id, title, about, kind, project, by, madeAt: at, updatedAt: at, version: 1, versions: [{ n: 1, at, by, size, picture: false }], pinned: false, away: false, savedAt: null, saves: 0, starts: 0 };
  store.write(pageFile(id, 1), text);
  keep([a, ...items]);
  return a;
}
/** A new version, or new words about it. What it saved stays. One that was put away comes back. */
export function update(id: string, b: Record<string, unknown>, by: string): { item: Item; fresh: boolean } {
  const was = one(id), sent = b.html === undefined ? null : page(b.html), kind = b.kind === undefined ? was.kind : kindOf(b.kind);
  if (!kind) throw bad(`The kind is one of: ${Object.keys(KINDS).join(", ")}.`);
  const a: Item = { ...was, kind, title: b.title === undefined ? was.title : words(b.title, 60, "The title", true), about: b.about === undefined ? was.about : words(b.about, 160, "The line about it"), project: b.project === undefined ? was.project : projectOf(b.project) };
  if (!sent) return { item: write({ ...a, updatedAt: now() }), fresh: false };
  room(sent.size);
  const at = now(), n = Math.max(...was.versions.map((v) => v.n)) + 1, all: Version[] = [{ n, at, by, size: sent.size, picture: false }, ...was.versions];
  store.write(pageFile(id, n), sent.text);
  const item = write({ ...a, updatedAt: at, version: n, versions: all.slice(0, VERSIONS), away: false });
  for (const old of all.slice(VERSIONS)) for (const f of [pageFile(id, old.n), pictureFile(id, old.n)]) store.remove(f);
  return { item, fresh: true };
}
/** The owner's own changes: its name, its place on the shelf, which version opens. */
export function edit(id: string, b: Record<string, unknown>): Item {
  const a = { ...one(id) };
  if (b.title !== undefined) a.title = words(b.title, 60, "The title", true);
  if (b.pinned !== undefined) a.pinned = b.pinned === true;
  if (b.away !== undefined) { a.away = b.away === true; if (a.away) a.pinned = false; }
  if (b.version !== undefined) {
    if (!a.versions.some((v) => v.n === b.version)) throw bad("That version isn't kept any more.", 404);
    a.version = b.version as number;
  }
  return write(a);
}
/** What changed in a page goes into what the OS has, word by word: another screen's words stay. What it has already, or what
 *  is from before a Start Over, is left out (saver.ts `taken`); the answer says so by its counts. */
export function save(id: string, v: unknown): { saves: number; was: number; start: number } {
  const a = one(id), sent = cleanSent(v), most = `A page can save about ${SAVED_MAX.toLocaleString("en-US")} characters.`;
  if (!sent) throw bad(most, 413);
  const { kept: now, ...counts } = taken(kept(id), { saves: a.saves, start: a.starts }, sent);
  if (!now) return counts;
  if (!cleanSaved(now.saved)) throw bad(most, 413);
  store.write(savedFile(id), JSON.stringify(now));
  write({ ...a, savedAt: new Date().toISOString(), saves: counts.saves });
  return counts;
}
/** Start Over: what it saved goes, and nothing sent from before it counts any more. */
export function clear(id: string): Item {
  const a = one(id);
  const now = write({ ...a, savedAt: null, saves: a.saves + 1, starts: a.starts + 1 });
  store.remove(savedFile(id));
  return now;
}
export function remove(id: string) {
  const a = one(id);
  keep(shelf().filter((x) => x.id !== id)); // off the shelf first: a file left behind is only a file
  for (const f of [savedFile(id), ...a.versions.flatMap((v) => [pageFile(id, v.n), pictureFile(id, v.n)])]) store.remove(f);
}

/** Opens the newest version once, in the OS's own closed Chrome: its picture goes on the shelf, and what went wrong goes
 *  back to the agent. `null`: it wasn't looked at (no Chrome here, or too many waiting). */
export async function check(id: string): Promise<string[] | null> {
  const a = one(id), n = a.version;
  const seen = await look(boxed(html(a, n), { saved: {}, most: SAVED_MAX })).catch(() => null);
  if (!seen) return null;
  const still = shelf().find((x) => x.id === id);
  if (seen.picture && still?.versions.some((v) => v.n === n)) {
    store.write(pictureFile(id, n), seen.picture);
    write({ ...still, versions: still.versions.map((v) => (v.n === n ? { ...v, picture: true } : v)) });
  }
  return seen.problems;
}
/** The page as a screen opens it, with what it saved. */
export const opened = (a: Item, n = a.version) => { const had = saved(a.id); return boxed(html(a, n), { saved: had, most: SAVED_MAX, from: { start: a.starts, saves: a.saves, saved: had } }); };

// ── agents ───────────────────────────────────────────────
const P = (type: Param["type"], desc: string, more: Partial<Param> = {}): Param => ({ type, desc, ...more });
const A = "/os/api/agent/artifacts", WHICH = P("string", "the artifact's id, from artifacts.list", { required: true, in: "path" });
const TITLE = "what it's called, in Title Case, 60 characters at most", ABOUT = "one plain line: what it's for", KIND = `one of: ${Object.keys(KINDS).join(", ")}`, PROJECT = "the project it's for (id or name from projects.list)";
export const HOW = [
  "One self-contained HTML file, 2 MB at most. It opens full screen on a phone, a tablet and a computer: fit every size, work by touch first, and never scroll sideways. On a phone it runs to the bottom edge: a button fixed there sits at max(16px, env(safe-area-inset-bottom)).",
  "The bar above it takes the colour of the page's own background (body's background-color), also when a script changes that. Follow light and dark with prefers-color-scheme, and say `color-scheme: light dark` when you do.",
  `Scripts, styles and fonts may come from ${["cdnjs", "jsdelivr", "unpkg", "Tailwind's CDN", "jQuery's CDN", "Google Fonts"].join(", ")}. Nothing else loads from the network: put pictures and sound inside the page, or draw them.`,
  `localStorage works, is kept with the artifact on this OS, and follows ${OWNER} from the phone to the computer (about ${SAVED_MAX.toLocaleString("en-US")} characters). Read it back with artifacts.get: that's how you see what was ticked, picked or scored.`,
  "alert, confirm, prompt, pop-up windows and downloads do nothing: draw your own. A link to a web page asks first; a link that starts with / (like /?project=…) opens that place in the OS.",
  "Sound waits for the first touch. Never put a key, a password or anybody's private details in the page.",
  "Keep the same artifact: send a new version with artifacts.update instead of making another. The older versions stay.",
  `Give ${OWNER} the link you get back. It opens inside the app on the phone.`,
];
const domain = config.allowedHosts.find((h) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(h) && !/^\d+(\.\d+){3}$/.test(h));
const link = (a: Item) => agentLink((domain ? `https://${domain}` : "") + linkTo(a.id));
const brief = (a: Item) => ({ id: a.id, title: a.title, about: a.about, kind: a.kind, project: a.project, by: a.by, version: a.version, versions: a.versions.length, updatedAt: a.updatedAt, savedAt: a.savedAt, ...(a.away ? { putAway: true } : {}), link: link(a) });
export const ACTIONS: Action[] = [
  { name: "artifacts.list", method: "GET", path: A, summary: `The Artifacts shelf: small games, 3D worlds, demos, wireframes and one-page tools made for ${OWNER}, which open full screen in the OS and in the phone app. Says how to make one.` },
  { name: "artifacts.get", method: "GET", path: `${A}/:id`, summary: `One artifact: its versions and what ${OWNER} saved in it (answers, ticks, scores). With html, its page too.`, params: { id: WHICH, html: P("boolean", "true for the page itself", { in: "query" }) } },
  { name: "artifacts.make", method: "POST", path: A, summary: `Make an artifact: an interactive page ${OWNER} opens full screen inside the OS and the phone app (a game, a 3D world, a demo, a wireframe, a one-page tool). It's opened once here, and the answer lists what went wrong in it. Read \`how\` in artifacts.list first.`, params: {
    title: P("string", TITLE, { required: true, literal: true }), about: P("string", ABOUT, { literal: true }), kind: P("string", KIND), html: P("string", "the whole page (CLI: @file.html)", { required: true }), project: P("string", PROJECT),
  } },
  { name: "artifacts.update", method: "PUT", path: `${A}/:id`, summary: "Send a new version of an artifact, or new words about it. The version before is kept, and so is what was saved in it.", params: {
    id: WHICH, html: P("string", "the whole new page (CLI: @file.html)"), title: P("string", TITLE, { literal: true }), about: P("string", ABOUT, { literal: true }), kind: P("string", KIND), project: P("string", PROJECT),
  } },
];
async function answer(id: string, fresh: boolean) {
  const wrong = fresh ? await check(id) : null, a = one(id);
  return { artifact: brief(a), link: link(a), ...(fresh ? (wrong === null ? { looked: false, note: "It's on the shelf. It couldn't be opened here to check it, so try it yourself." } : { looked: true, problems: wrong, ...(wrong.length ? { note: "Fix these and send a new version with artifacts.update." } : {}) }) : {}) };
}

export function register({ on, json, body: sent, agentOf }: Pick<Kit, "on" | "json" | "body" | "agentOf">) {
  const body = async (req: IncomingMessage, max: number): Promise<Record<string, any>> => { const b = await sent(req, max); return b && typeof b === "object" && !Array.isArray(b) ? b : {}; };
  const NO = { error: "Only the owner's own screen can do that." };
  const mine = (method: string, pattern: string, h: Parameters<Kit["on"]>[2]) =>
    on(method, pattern, (req, res, url, params) => ("authorization" in req.headers || people.personOf(req)?.role !== "owner" ? json(res, 403, NO) : h(req, res, url, params)));
  const B = "/os/api/artifacts", version = (url: URL) => { const v = url.searchParams.get("v"); return v === null ? undefined : /^\d{1,6}$/.test(v) ? Number(v) : -1; };
  const whole = () => ({ items: list().map((a) => ({ ...a, maker: profileName(a.by) })) });
  mine("GET", B, (_q, res) => json(res, 200, whole()));
  // The page. Its own headers say it all again, so it's as closed when its address is opened by itself.
  mine("GET", `${B}/:id/page`, (_q, res, url, [id]) => {
    const text = Buffer.from(opened(one(id), version(url)));
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8", "content-length": text.length, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "x-frame-options": "SAMEORIGIN",
      "content-security-policy": `${POLICY}; base-uri 'none'; frame-ancestors 'self'; sandbox ${SANDBOX}`,
    });
    res.end(text);
  });
  mine("GET", `${B}/:id/picture`, (_q, res, url, [id]) => {
    const pic = picture(one(id), version(url));
    if (!pic) return json(res, 404, { error: "No picture of that one." });
    res.writeHead(200, { "content-type": "image/webp", "content-length": pic.length, "cache-control": "private, max-age=31536000, immutable", "x-content-type-options": "nosniff" });
    res.end(pic);
  });
  mine("PATCH", `${B}/:id`, async (req, res, _u, [id]) => { edit(id, await body(req, 4_000)); json(res, 200, whole()); });
  mine("POST", `${B}/:id/save`, async (req, res, _u, [id]) => json(res, 200, save(id, await body(req, SAVED_MAX * 8 + 1000))));
  mine("POST", `${B}/:id/clear`, (_q, res, _u, [id]) => { clear(id); json(res, 200, whole()); });
  mine("DELETE", `${B}/:id`, (_q, res, _u, [id]) => { remove(id); json(res, 200, whole()); });

  const who = (req: IncomingMessage) => agentOf(req)!, BODY = HTML_MAX * 3; // (a page as JSON is longer than the page)
  on("GET", A, (_q, res) => json(res, 200, { artifacts: list().map(brief), kinds: KINDS, how: HOW }));
  on("GET", `${A}/:id`, (_q, res, url, [id]) => { const a = one(id); json(res, 200, { artifact: { ...brief(a), history: a.versions.map((v) => ({ version: v.n, at: v.at, by: v.by, size: v.size })) }, saved: saved(id), ...(/^(1|true)$/.test(url.searchParams.get("html") ?? "") ? { html: html(a) } : {}) }); });
  on("POST", A, async (req, res) => { const a = make(await body(req, BODY), who(req)); json(res, 200, await answer(a.id, true)); });
  on("PUT", `${A}/:id`, async (req, res, _u, [id]) => { const { fresh } = update(id, await body(req, BODY), who(req)); json(res, 200, await answer(id, fresh)); });
}
