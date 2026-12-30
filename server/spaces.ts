// Settings → Spaces (owner only; the `spaces` feature): which tabs each space shows, when the owner changes the
// defaults in src/lib/spaces.ts, and whether his uploads are renamed to the standard file name (src/lib/names.ts).
// data/spaces.json (600; only this file writes it): { views: { work, family, school } | null, known, uploadNames }.
// `known` is every view there was when the choice was made: a view added to the OS later isn't in it, so it shows
// where the defaults put it until the owner says otherwise. Settings is in every space whatever is sent.
// The choice reaches the page with the instance payload (server/instance.ts), so every device starts with it.
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { config, DATA } from "./config.ts";
import { ContentError } from "./content-files.ts";
import { EVERY_SPACE, SPACE_IDS, type SpaceId } from "../src/lib/spaces.ts";
import { fileDay, isStandardName, standardName } from "../src/lib/names.ts";

type Handler = (req: IncomingMessage, res: ServerResponse, url: URL, params: string[]) => unknown;
type Kit = { on: (method: string, pattern: string, h: Handler) => void; json: (res: ServerResponse, code: number, body: unknown) => void; body: (req: IncomingMessage, max?: number) => Promise<any> };
export type SpacesSaved = { views: Record<SpaceId, string[]> | null; known: string[]; uploadNames: "keep" | "standard" };

const FILE = join(DATA, "spaces.json");
const VIEW = /^[a-z][a-zA-Z0-9]{1,23}$/;
const EMPTY: SpacesSaved = { views: null, known: [], uploadNames: "keep" };
const bad = (m: string) => new ContentError(400, m);
const ids = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && VIEW.test(x)))].slice(0, 60) : []);

function clean(raw: any): SpacesSaved {
  const views = raw?.views && typeof raw.views === "object"
    ? Object.fromEntries(SPACE_IDS.map((id) => [id, [...new Set([...ids(raw.views[id]), ...EVERY_SPACE])]])) as Record<SpaceId, string[]>
    : null;
  return { views, known: views ? ids(raw.known) : [], uploadNames: raw?.uploadNames === "standard" ? "standard" : "keep" };
}
let saved: SpacesSaved = (() => { try { return clean(JSON.parse(readFileSync(FILE, "utf8"))); } catch { return EMPTY; } })();
function save(next: SpacesSaved) {
  mkdirSync(DATA, { recursive: true });
  const tmp = `${FILE}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 1), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, FILE);
  saved = next;
  return saved;
}

/** What the page starts with (the instance payload) and what Settings → Spaces shows. */
export const get = (): SpacesSaved => saved;

/** Settings → Spaces: new tab choices ({ views, known }), back to the defaults ({ reset: true }), and/or the upload naming. */
export function set(input: any): SpacesSaved {
  let next: SpacesSaved = { ...saved };
  if (input?.reset === true) next = { ...next, views: null, known: [] };
  else if (input?.views !== undefined) {
    const c = clean({ views: input.views, known: input.known });
    if (!c.views) throw bad("views must say which tabs each of work, family and school shows.");
    if (!c.known.length) throw bad("known must list every tab the OS has right now.");
    next = { ...next, views: c.views, known: c.known };
  }
  if (input?.uploadNames !== undefined) {
    if (input.uploadNames !== "keep" && input.uploadNames !== "standard") throw bad("uploadNames must be keep or standard.");
    next.uploadNames = input.uploadNames;
  }
  return save(next);
}

/** An upload's name: as given, or (when the owner chose it) the standard one, made by the owner on today's date.
 *  A name that's already standard stays. */
export function uploadName(name: string): string {
  if (saved.uploadNames !== "standard" || isStandardName(name)) return name;
  const ext = extname(name);
  return standardName(name.slice(0, name.length - ext.length), config.instance.owner, ext, fileDay(Date.now(), config.jot.timezone));
}

export function register({ on, json, body }: Kit) {
  const NO_AGENTS = { error: `Spaces are ${config.instance.owner}'s to set. Agents can't change them.` };
  on("GET", "/os/api/spaces", (req, res) => (req.headers.authorization ? json(res, 403, NO_AGENTS) : json(res, 200, get())));
  on("PUT", "/os/api/spaces", async (req, res) => (req.headers.authorization ? json(res, 403, NO_AGENTS) : json(res, 200, set(await body(req)))));
}
