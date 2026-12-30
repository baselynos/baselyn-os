// OS-only completion marks. Never writes to a calendar provider or source task.
import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fsyncSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { civil, type CalendarEvent } from "../src/lib/calendar.ts";

export const CHECKOFF_API = "/os/api/atlas/calendar/checkoffs";
const MAX_MARKS = 10000, MAX_BYTES = 1_500_000;
const valid = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}\/\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d))?$/.test(v) && civil(v.slice(65, 75)) && (v.length === 75 || Number.isFinite(Date.parse(v.slice(65))));

export function calendarCheckoffKey(e: Pick<CalendarEvent, "id" | "sourceId" | "start" | "allDay">) {
  return createHash("sha256").update(JSON.stringify([e.sourceId, e.id])).digest("hex") + "/" + (e.allDay ? e.start : new Date(e.start).toISOString());
}

const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";

function ensureDir(dir: string, create: boolean) {
  if (create) {
    try { mkdirSync(dir, { mode: 0o700 }); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
  }
  const st = lstatSync(dir), real = realpathSync(dir);
  const darwinAlias = process.platform === "darwin" && (dir.startsWith("/var/") || dir.startsWith("/tmp/")) && real === "/private" + dir;
  if (!st.isDirectory() || st.uid !== process.getuid?.() || (st.mode & 0o077) !== 0 || (real !== dir && !darwinAlias)) {
    throw Error("private calendar directory required");
  }
}

function load(dir: string): Set<string> {
  let fd: number;
  try {
    ensureDir(dir, false);
    fd = openSync(join(dir, "marks.json"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    if (missing(e)) return new Set();
    throw e;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.uid !== process.getuid?.() || (st.mode & 0o077) !== 0 || st.size > MAX_BYTES) throw Error("unsafe calendar marks");
    const x = JSON.parse(readFileSync(fd, "utf8"));
    if (x?.version !== 1 || !Array.isArray(x.completed) || x.completed.length > MAX_MARKS || !x.completed.every(valid)) throw Error("invalid calendar marks");
    return new Set(x.completed);
  } finally {
    closeSync(fd);
  }
}

const tryFsync = (fd: number) => {
  try { fsyncSync(fd); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ERR_ACCESS_DENIED") throw e; }
};

function save(dir: string, completed: Set<string>) {
  if (completed.size > MAX_MARKS) throw Error("calendar marks full");
  ensureDir(dir, true);
  const tmp = join(dir, `.${randomUUID()}.tmp`);
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    try {
      writeFileSync(fd, JSON.stringify({ version: 1, completed: [...completed] }));
      tryFsync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, join(dir, "marks.json"));
    const d = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try { tryFsync(d); } finally { closeSync(d); }
  } finally {
    try { unlinkSync(tmp); } catch { /* best-effort cleanup of temp file */ }
  }
}

type Handler = (req: IncomingMessage, res: ServerResponse, url: URL) => unknown;
export function registerCalendarCheckoffs(d: {
  on: (method: string, path: string, handler: Handler) => void;
  json: (res: ServerResponse, status: number, value: unknown) => void;
  owner: (req: IncomingMessage) => boolean;
  enabled: () => boolean;
  dir: string;
}) {
  const handler: Handler = async (req, res, url) => {
    res.setHeader("cache-control", "private, no-store");
    res.setHeader("cross-origin-resource-policy", "same-origin");
    const deny = (status: number) => d.json(res, status, { error: status === 503 ? "Calendar completion marks are unavailable." : "Calendar completion request refused." });
    if (!d.owner(req)) return deny(403);
    if (!d.enabled()) return deny(404);
    if (url.search) return deny(400);
    try {
      if (req.method === "GET") return d.json(res, 200, { completed: [...load(d.dir)] });
      if (req.method !== "POST") return deny(405);
      const origin = req.headers.origin, site = req.headers["sec-fetch-site"];
      try {
        const o = new URL(origin ?? "");
        if (!["http:", "https:"].includes(o.protocol) || o.origin !== origin || o.host !== req.headers.host || (site !== undefined && site !== "same-origin" && site !== "none")) return deny(403);
      } catch {
        return deny(403);
      }
      if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(String(req.headers["content-type"] ?? ""))) return deny(415);
      if (Number(req.headers["content-length"] ?? 0) > 512) return deny(413);
      const chunks: Buffer[] = [];
      let n = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        const b = Buffer.from(chunk);
        n += b.length;
        if (n > 512) { res.setHeader("connection", "close"); req.resume(); return deny(413); }
        chunks.push(b);
      }
      let x;
      try { x = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); } catch { return deny(400); }
      if (!x || Object.keys(x).length !== 2 || !valid(x.key) || typeof x.done !== "boolean") return deny(400);
      if (!d.enabled() || !d.owner(req)) return deny(403);
      const completed = load(d.dir);
      if (completed.has(x.key) !== x.done) {
        if (x.done) completed.add(x.key);
        else completed.delete(x.key);
        save(d.dir, completed);
      }
      return d.json(res, 200, { key: x.key, done: x.done });
    } catch {
      return deny(503);
    }
  };
  for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]) d.on(method, CHECKOFF_API, handler);
}
