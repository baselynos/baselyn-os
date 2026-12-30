// Image Tools for the crew (agent actions imagetools.*, AGENTS.md §6x-2): the same four tools as Studio → Image Tools
// (server/image-tools.ts), so every agent cuts out, resizes, shrinks and traces the same way the owner does. An image
// goes in as a Library path or as the request body (a local file, sent by bwos / bwos-mcp); the result is always a new
// file in the Library, named and filed as the agent's. The original is only read.
import type { IncomingMessage } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { basename, extname } from "node:path";
import * as tools from "./image-tools.ts";
import * as library from "./library.ts";
import * as projects from "./projects.ts";
import { config } from "./config.ts";
import { fileDay, standardName } from "../src/lib/names.ts";

const fail = (code: number, message: string) => new tools.ToolError(code, message);
const Agent = (a: string) => a.charAt(0).toUpperCase() + a.slice(1);
const text = (v: unknown) => (v === undefined || v === null ? "" : String(v).trim());

// One at a time, so a busy agent can't fill the machine the OS runs on. The line is short (each one waiting may hold a
// 60 MB file in memory), then a plain no; a place is taken before the file is read.
const LINE_MAX = 8;
let inLine = 0, last: Promise<unknown> = Promise.resolve();
async function place<T>(job: () => Promise<T>): Promise<T> {
  if (inLine >= LINE_MAX) throw fail(429, "Image Tools is busy with other pictures. Try again in a minute.");
  inLine++;
  try { return await job(); } finally { inLine--; }
}
function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const mine = last.then(job);
  last = mine.catch(() => {});
  return mine;
}

const oneOf = (name: string, v: unknown, allowed: readonly string[], fallback: string) => {
  const s = text(v).toLowerCase();
  if (!s) return fallback;
  if (!allowed.includes(s)) throw fail(400, `${name} is one of ${allowed.join(", ")}`);
  return s;
};
const backdrop = (v: unknown) => {
  const s = text(v).toLowerCase();
  if (!s || s === "transparent") return null;
  if (!["white", "night", "bone", "black"].includes(s) && !/^#[0-9a-f]{6}$/.test(s)) throw fail(400, "background is transparent, white, night, bone, black or a color like #1a2b3c");
  return s;
};
const number = (name: string, v: unknown) => {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw fail(400, `${name} is a number over 0`);
  return n;
};

type Out = Awaited<ReturnType<typeof tools.resize>>;
type Op = { tool: string; label: string; check: (i: any) => { q: URLSearchParams; suffix: (out: Out) => string }; run: (b: Buffer, q: URLSearchParams) => Promise<Out> };
/** What each action asks of the tool, checked before the image is read, and what its file is called. */
const OPS: Record<string, Op> = {
  "remove-bg": {
    tool: "imagetools.cutout", label: "cut the background out of", run: tools.removeBg,
    check: (i) => {
      const q = new URLSearchParams({ model: oneOf("quality", i.quality, ["best", "fast"], "best") === "fast" ? "birefnet-general-lite" : "birefnet-general" });
      const bg = backdrop(i.background);
      if (bg) q.set("bg", bg);
      return { q, suffix: () => "cutout" };
    },
  },
  resize: {
    tool: "imagetools.resize", label: "resized", run: tools.resize,
    check: (i) => {
      const w = number("width", i.width), h = number("height", i.height), bg = backdrop(i.background);
      if (!w && !h) throw fail(400, "give a width, a height or both, in pixels");
      const q = new URLSearchParams({ fit: oneOf("fit", i.fit, ["crop", "fit", "stretch"], "crop") });
      if (w) q.set("w", String(w));
      if (h) q.set("h", String(h));
      if (bg) q.set("bg", bg);
      const format = oneOf("format", i.format, ["png", "jpg", "webp", "avif"], "");
      if (format) q.set("format", format);
      return { q, suffix: (o) => `${o.headers["x-width"]}x${o.headers["x-height"]}` };
    },
  },
  compress: {
    tool: "imagetools.compress", label: "changed the file size of", run: tools.compress,
    check: (i) => {
      const kb = number("targetKB", i.targetKB);
      if (!kb) throw fail(400, "say the file size you need: targetKB (2 MB is 2048)");
      const q = new URLSearchParams({ target: String(Math.round(kb * 1024)), resize: i.allowResize === false || text(i.allowResize) === "false" ? "0" : "1" });
      const format = oneOf("format", i.format, ["png", "jpg", "webp"], "");
      if (format) q.set("format", format);
      return { q, suffix: (o) => `${Math.max(1, Math.round(o.body.length / 1024))}kb` };
    },
  },
  vectorize: {
    tool: "imagetools.vectorize", label: "traced", run: tools.vectorizeImage,
    check: (i) => ({ q: new URLSearchParams({ preset: oneOf("style", i.style, ["poster", "photo", "bw"], "poster") }), suffix: () => "vector" }),
  },
};
export const isOp = (op: string) => Object.hasOwn(OPS, op);

/** Where the result goes: the folder named, the project named, the project the image is from, else the agent's inbox. */
function target(input: any, agent: string, source: string | null) {
  let to = text(input.folder).replace(/^\/+|\/+$/g, "");
  if (!to && text(input.project)) {
    const s = text(input.project);
    const p = projects.resolveRef(s);
    if (!p) throw projects.absent(s) ?? fail(400, `there's no project "${s}" (projects.list has them)`);
    to = `~${p.id}/Images`;
  }
  if (!to && source?.startsWith("~")) to = `${source.split("/")[0]}/Images`;
  to ||= `Inbox/${Agent(agent)}`;
  try { if (library.resolveAsset(to).readOnly) throw new Error(); } catch { throw fail(400, `can't save into "${to}": pick a Library folder (library.list) or a project`); }
  return to;
}

/** The image an agent named by its Library path. */
async function fromLibrary(path: string) {
  let abs: string;
  try { abs = library.resolveAsset(path).abs; } catch { throw fail(400, `not an image in the Library: ${path} (paths from library.list)`); }
  const s = library.typeOf(path) === "image" ? await stat(abs).catch(() => null) : null;
  if (!s?.isFile()) throw fail(400, `not an image in the Library: ${path} (paths from library.list)`);
  if (s.size > tools.MAX_IN) throw fail(413, "that image is over 60 MB");
  return readFile(abs);
}

// the picture's own words: its name without the day and the maker the OS put on it
const stem = (name: string) => basename(name, extname(name)).replace(/^\d{4}-\d{2}-\d{2}_/, "").replace(/__[a-z0-9-]+(-\d+)?$/, "");

/** `allow` runs on every Library path before anything is read or written (an outside AI's permissions), and `live` right
 *  before the save (its access may have been taken away meanwhile). */
export async function run(op: string, input: any, agent: string, opts: { body?: IncomingMessage; allow?: (path: string) => void; live?: () => void } = {}) {
  const o = OPS[op];
  if (!o) throw fail(404, "unknown tool");
  const path = opts.body ? null : text(input.path).replace(/^\/+/, "");
  if (path === "") throw fail(400, "say which image: path (a Library path from library.list), or a local file");
  const { q, suffix } = o.check(input);
  if (path) opts.allow?.(path);
  const folder = target(input, agent, path);
  opts.allow?.(folder);
  return place(async () => {
    // a file sent as the body is read before its turn, so its connection isn't held open unread
    const sent = opts.body ? await tools.readBody(opts.body) : null;
    return inTurn(async () => {
      const out = await o.run(sent ?? await fromLibrary(path!), q);
      opts.live?.();
      const what = text(input.name) ? stem(text(input.name)) : `${stem(path ?? (text(input.from) || "image")).slice(0, 44)}-${suffix(out)}`;
      const note = out.headers["x-note"];
      const saved = library.addGeneratedBuffer(out.body, folder, standardName(what, agent, out.ext, fileDay(Date.now(), config.jot.timezone)), {
        agent, tool: "Image Tools", ...(path ? { source: path } : {}), createdAt: new Date().toISOString(),
      });
      return { path: saved, from: path ?? (text(input.from) || null), width: Number(out.headers["x-width"]), height: Number(out.headers["x-height"]), size: out.body.length, note, tool: o.tool, label: o.label };
    });
  });
}

/** What's ready: three tools run on the OS itself; the cutout needs the image service. */
export async function status() {
  const s = await tools.status();
  return { resize: true, compress: true, vectorize: true, cutout: s.ok, ...(s.ok ? { cutoutModel: s.model } : { why: s.configured ? "The image service isn't answering right now." : "No image service is set up on this OS, so there's no background removal for agents here." }) };
}
