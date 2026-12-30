// Owner's private essay drafts. No Canvas, assignments, auth, config or Hermes credentials here.
// Every revision, original, request and outcome is create-only. A durable scan claim precedes disclosure;
// interrupted claims are inconclusive, never replayed. DATA itself is never chmodded.
import { constants, closeSync, fstatSync, fsyncSync, lstatSync, linkSync, mkdirSync, openSync, readSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { unzipSync } from "fflate";
import { ESSAY_TEXT_MAX, essayWords, type EssayCheck, type EssayDetail, type EssayOriginal, type EssayRevision, type EssayRow, type EssayScan, type EssayStatus } from "../src/lib/school-essays.ts";

export type EssayChecker = {
  status: () => { on: boolean; credits: number | null; at: string | null };
  textOf: (path: string) => Promise<string>;
  check: (input: { text: string; name: string }, capture: (provider: unknown) => void) => Promise<EssayCheck>;
};

type Report = EssayScan & { inputText: string; provider: unknown };
const MAX_FILE = 25 * 1024 ** 2, MAX_JSON = 10 * 1024 ** 2;
const fail = (code: number, message: string): never => { throw Object.assign(new Error(message), { code }); };
const hash = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const now = () => new Date().toISOString();

export function essayId(value: unknown): string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)
    ? value
    : fail(400, "Invalid essay, revision, original or request ID.");
}

function string(value: unknown, max: number, label: string, blank = true): string {
  if (typeof value !== "string" || !value.isWellFormed() || value.length > max || (!blank && !value.trim()) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) {
    return fail(400, `Invalid ${label} (maximum ${max} characters).`);
  }
  return value;
}

function fields(input: any) {
  return { title: string(input?.title, 240, "title", false), instructions: string(input?.instructions, 30_000, "instructions"), text: string(input?.text, ESSAY_TEXT_MAX, "draft") };
}

function privateDir(path: string, create = false) {
  if (create) {
    try { mkdirSync(path, { mode: 0o700 }); syncDir(path); syncDir(dirname(path)); }
    catch (e: any) { if (e.code !== "EEXIST") throw e; }
  }
  let s;
  try { s = lstatSync(path); } catch (e: any) { if (e.code === "ENOENT") return fail(404, "That essay record isn't here."); throw e; }
  if (!s.isDirectory() || s.isSymbolicLink() || s.uid !== process.getuid?.() || (s.mode & 0o7777) !== 0o700 || realpathSync(path) !== path) {
    fail(409, "Essay storage must be private (0700), owned, and free of links.");
  }
}

const DARWIN_ROOT_LINKS = process.platform === "darwin" ? new Set(["/var", "/tmp", "/etc"]) : null;
function ancestors(path: string) {
  for (let p = resolve(path); ; p = dirname(p)) {
    if (DARWIN_ROOT_LINKS?.has(p)) break;
    const s = lstatSync(p);
    if (!s.isDirectory() || s.isSymbolicLink()) fail(409, "Essay storage ancestors must be directories without links.");
    if (!DARWIN_ROOT_LINKS && realpathSync(p) !== p) fail(409, "Essay storage ancestors must be directories without links.");
    if (dirname(p) === p) break;
  }
}

function read(path: string, max = MAX_JSON): Buffer {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (e: any) { if (e.code === "ENOENT") return fail(404, "That essay record isn't here."); return fail(409, "Unsafe essay storage file or link."); }
  try {
    const s = fstatSync(fd);
    if (!s.isFile() || s.nlink !== 1 || s.uid !== process.getuid?.() || (s.mode & 0o7777) !== 0o600 || s.size > max) {
      fail(409, "Essay files must be private (0600), bounded, and free of links.");
    }
    const bytes = Buffer.alloc(s.size);
    let offset = 0;
    while (offset < bytes.length) { const n = readSync(fd, bytes, offset, bytes.length - offset, null); if (!n) break; offset += n; }
    const extra = Buffer.alloc(1), after = fstatSync(fd);
    if (offset !== bytes.length || readSync(fd, extra, 0, 1, null) !== 0 || after.size !== s.size || after.mtimeMs !== s.mtimeMs || after.nlink !== 1 || (after.mode & 0o7777) !== 0o600) {
      fail(409, "Essay file changed while being read.");
    }
    return bytes;
  } finally { closeSync(fd); }
}

function json<T>(path: string): T { return JSON.parse(read(path).toString("utf8")); }
function maybe<T>(path: string): T | null { try { return json<T>(path); } catch (e: any) { if (e.code === 404) return null; throw e; } }
function syncDir(path: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
function present(path: string): boolean {
  try { lstatSync(path); return true; } catch (e: any) { if (e.code === "ENOENT") return false; throw e; }
}
function append(path: string, data: Buffer | object) {
  const temp = join(dirname(path), `.${process.pid}.${randomUUID()}.tmp`);
  const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    try { writeFileSync(fd, Buffer.isBuffer(data) ? data : JSON.stringify(data)); fsyncSync(fd); } finally { closeSync(fd); }
    linkSync(temp, path);
  } finally { unlinkSync(temp); }
  syncDir(dirname(path));
}
function unlock(path: string) { unlinkSync(path); syncDir(dirname(path)); }
const recordNames = (path: string) => readdirSync(path).filter((n) => !/^\.\d+\.[0-9a-f-]+\.tmp$/.test(n));
const validScore = (score: unknown) => typeof score === "number" && Number.isFinite(score) && score >= 0 && score <= 100;
const publicScan = (r: Report): EssayScan => ({
  requestId: r.requestId, essayId: r.essayId, revisionId: r.revisionId, revisionSha256: r.revisionSha256,
  inputSha256: r.inputSha256, at: r.at, state: r.state, finishedAt: r.finishedAt, result: r.result, error: r.error,
});

export class EssayStore {
  private root: string;
  private checker: EssayChecker;
  constructor(dataDir: string, checker: EssayChecker) {
    ancestors(dataDir);
    this.root = join(realpathSync(resolve(dataDir)), "school-essays");
    this.checker = checker;
    if (present(this.root)) { this.ready(); this.recover(); }
  }
  private ready(create = false) {
    ancestors(dirname(this.root));
    privateDir(this.root, create);
    privateDir(join(this.root, "essays"), create);
    privateDir(join(this.root, "scans"), create);
  }
  private gate<T>(name: string, action: () => T): T {
    const path = join(this.root, name);
    try { append(path, { pid: process.pid }); }
    catch (e: any) { if (e.code === "EEXIST") fail(409, "Essay storage is busy or an interrupted transaction needs owner review. Nothing additional was sent."); throw e; }
    try { return action(); } finally { unlock(path); }
  }
  private dir(id: string) {
    this.ready();
    const p = join(this.root, "essays", essayId(id));
    privateDir(p);
    for (const sub of ["revisions", "originals"]) privateDir(join(p, sub));
    return p;
  }
  private scanPath(id: string, kind: "request" | "result") { this.ready(); return join(this.root, "scans", `${essayId(id)}.${kind}.json`); }
  private recover() {
    ancestors(dirname(this.root));
    if (!present(this.root)) return;
    this.ready();
    if (!present(join(this.root, "active.json"))) return;
    this.gate("scan-transaction.json", () => this.recoverLocked());
  }
  private recoverLocked() {
    const lock = maybe<{ requestId: string; pid: number }>(join(this.root, "active.json"));
    if (!lock) return;
    if (Number.isSafeInteger(lock.pid) && lock.pid > 0) {
      try { process.kill(lock.pid, 0); return; } catch (e: any) { if (e.code !== "ESRCH") return; }
    }
    const request = maybe<Report>(this.scanPath(lock.requestId, "request"));
    if (request && !maybe<Report>(this.scanPath(lock.requestId, "result"))) {
      append(this.scanPath(lock.requestId, "result"), {
        ...request, state: "inconclusive", finishedAt: now(), result: null, provider: null,
        error: "The checking process ended before a result was saved. Credit usage is unknown. This request will not be retried.",
      });
    }
    unlock(join(this.root, "active.json"));
  }
  status(): EssayStatus { this.recover(); return { ...this.checker.status(), inflight: present(this.root) && maybe(join(this.root, "active.json")) !== null }; }
  create(input: unknown): EssayDetail {
    this.ready(true);
    const values = fields(input), id = randomUUID(), p = join(this.root, "essays", id);
    privateDir(p, true);
    privateDir(join(p, "revisions"), true);
    privateDir(join(p, "originals"), true);
    const revision: EssayRevision = { ...values, id: randomUUID(), at: now(), sha256: hash(values.text), parent: null, originalId: null };
    append(join(p, "revisions", revision.id + ".json"), revision);
    return this.detail(id);
  }
  detail(id: string): EssayDetail {
    const p = this.dir(id);
    const revisions = recordNames(join(p, "revisions")).map((n) => {
      essayId(n.replace(/\.json$/, ""));
      const r = json<EssayRevision>(join(p, "revisions", n));
      fields(r);
      essayId(r.id);
      if (r.parent !== null) essayId(r.parent);
      if (r.originalId !== null) essayId(r.originalId);
      if (r.id + ".json" !== n || hash(r.text) !== r.sha256) fail(409, "Essay revision integrity check failed.");
      return r;
    });
    const ordered: EssayRevision[] = [];
    let parent: string | null = null;
    while (ordered.length < revisions.length) {
      const next = revisions.filter((r) => r.parent === parent);
      if (next.length !== 1) fail(409, "Essay revision chain needs owner review.");
      ordered.push(next[0]);
      parent = next[0].id;
    }
    const originals = recordNames(join(p, "originals")).filter((n) => n.endsWith(".json")).map((n) => {
      essayId(n.slice(0, -5));
      const o = json<EssayOriginal>(join(p, "originals", n));
      if (o.id + ".json" !== n || !this.validName(o.name) || extname(o.name).toLowerCase() !== o.ext || !Number.isSafeInteger(o.size) || o.size <= 0) fail(409, "Invalid original record.");
      const bytes = read(join(p, "originals", essayId(o.id) + o.ext), MAX_FILE);
      if (bytes.length !== o.size || hash(bytes) !== o.sha256) fail(409, "Original upload integrity check failed.");
      return o;
    });
    const scans = recordNames(join(this.root, "scans")).filter((n) => n.endsWith(".request.json")).map((n) => {
      const request = json<Report>(join(this.root, "scans", n));
      return request.essayId === id ? publicScan(this.report(id, request.requestId)) : null;
    }).filter((s): s is EssayScan => !!s).sort((a, b) => a.at.localeCompare(b.at));
    return { id, revisions: ordered, originals, scans };
  }
  list(): EssayRow[] {
    ancestors(dirname(this.root));
    if (!present(this.root)) return [];
    this.ready();
    return readdirSync(join(this.root, "essays")).map((id) => {
      const d = this.detail(essayId(id)), r = d.revisions.at(-1)!;
      return { id, title: r.title, at: r.at, revisionId: r.id, revisionCount: d.revisions.length, scan: d.scans.filter((s) => s.revisionId === r.id).at(-1) ?? null };
    }).sort((a, b) => b.at.localeCompare(a.at));
  }
  private edit<T>(id: string, action: () => T): T {
    const path = join(this.dir(id), "edit.json");
    try { append(path, { pid: process.pid }); }
    catch (e: any) { if (e.code === "EEXIST") fail(409, "The essay changed or an interrupted save needs owner review. Reload before saving."); throw e; }
    try { return action(); } finally { unlock(path); }
  }
  save(id: string, input: any): EssayDetail {
    const values = fields(input);
    essayId(input?.base);
    return this.edit(id, () => {
      const d = this.detail(id), latest = d.revisions.at(-1)!;
      if (input.base !== latest.id) fail(409, "The essay changed. Reload it before saving; your edited text has not been overwritten.");
      const revision: EssayRevision = { ...values, id: randomUUID(), at: now(), parent: latest.id, sha256: hash(values.text), originalId: null };
      append(join(this.dir(id), "revisions", revision.id + ".json"), revision);
      return this.detail(id);
    });
  }
  private validName(name: unknown): name is string {
    return typeof name === "string" && name.isWellFormed() && /^[^./\\\u0000-\u001f\u007f][^/\\\u0000-\u001f\u007f]{0,199}$/u.test(name) && name.length <= 200 && [".docx", ".txt", ".md", ".markdown"].includes(extname(name).toLowerCase());
  }
  async upload(id: string, name: string, bytes: Buffer, base: string): Promise<EssayDetail> {
    const d = this.detail(id), latest = d.revisions.at(-1)!;
    if (essayId(base) !== latest.id) fail(409, "The essay changed. Reload before importing.");
    const ext = extname(name).toLowerCase();
    if (!this.validName(name)) fail(400, "Choose a simple filename (up to 200 characters): .docx, .md or .txt.");
    bytes = Buffer.from(bytes);
    if (!bytes.length || bytes.length > (ext === ".docx" ? MAX_FILE : 2_000_000)) fail(400, "The upload is empty or too large (Word: 25 MB; text: 2 MB).");
    if (ext === ".docx") {
      let total = 0, entries = 0;
      try {
        unzipSync(bytes, { filter: (f) => { total += f.originalSize; if (++entries > 2000 || total > 64 * 1024 ** 2) fail(400, "Word package is too large when expanded."); return false; } });
      } catch { fail(400, "The Word package is invalid or too large when expanded."); }
    } else {
      try { new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { fail(400, "Text uploads must be valid UTF-8."); }
    }
    const original: EssayOriginal = { id: randomUUID(), name, ext, at: now(), size: bytes.length, sha256: hash(bytes) };
    const p = this.dir(id), abs = join(p, "originals", original.id + ext);
    append(abs, bytes);
    append(join(p, "originals", original.id + ".json"), original);
    let text = "";
    try {
      if (ext === ".docx") {
        const { importDocx } = await import("../src/office/doc/docx-import.ts"), { toText } = await import("../src/office/doc/markdown.ts");
        const imported = importDocx(new Uint8Array(bytes));
        text = toText(imported.model.doc, imported.model);
      } else {
        text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      }
      string(text, ESSAY_TEXT_MAX, "imported draft");
    } catch {
      fail(400, "The original upload was preserved, but its text could not be imported (invalid document or over 500,000 characters). You can download the original.");
    }
    return this.edit(id, () => {
      if (this.detail(id).revisions.at(-1)!.id !== latest.id) fail(409, "The essay changed during import. The original upload was preserved; reload before editing.");
      const revision: EssayRevision = { ...latest, id: randomUUID(), at: now(), parent: latest.id, originalId: original.id, text, sha256: hash(text) };
      append(join(this.dir(id), "revisions", revision.id + ".json"), revision);
      return this.detail(id);
    });
  }
  original(id: string, originalId: string): { name: string; bytes: Buffer } {
    const d = this.detail(id), o = d.originals.find((x) => x.id === essayId(originalId));
    if (!o) return fail(404, "Original upload not found.");
    if (![".docx", ".txt", ".md", ".markdown"].includes(o.ext)) fail(409, "Invalid original record.");
    const bytes = read(join(this.dir(id), "originals", essayId(o.id) + o.ext), MAX_FILE);
    if (bytes.length !== o.size || hash(bytes) !== o.sha256) fail(409, "Original upload integrity check failed.");
    return { name: o.name, bytes };
  }
  report(id: string, requestId: string): Report {
    essayId(id);
    const request = json<Report>(this.scanPath(requestId, "request"));
    if (request.essayId !== id) fail(404, "Scan not found for this essay.");
    const result = maybe<Report>(this.scanPath(requestId, "result")) ?? request;
    if (request.requestId !== requestId || request.state !== "pending" || typeof request.inputText !== "string" || hash(request.inputText) !== request.inputSha256 || !/^[0-9a-f]{64}$/.test(request.revisionSha256)) fail(409, "Scan request integrity check failed.");
    for (const key of ["requestId", "essayId", "revisionId", "revisionSha256", "inputSha256", "inputText", "at"] as const) if (result[key] !== request[key]) fail(409, "Scan outcome integrity check failed.");
    essayId(request.revisionId);
    const revision = json<EssayRevision>(join(this.dir(id), "revisions", request.revisionId + ".json"));
    if (revision.id !== request.revisionId || hash(revision.text) !== revision.sha256 || revision.sha256 !== request.revisionSha256 || revision.text.trim() !== request.inputText) fail(409, "Scan source integrity check failed.");
    if (!["pending", "complete", "inconclusive"].includes(result.state) || (result.state === "complete" ? !validScore(result.result?.score) : result.result !== null)) fail(409, "Invalid saved scan outcome.");
    return result;
  }
  async scan(id: string, input: any): Promise<EssayScan> {
    const requestId = essayId(input?.requestId), revisionId = essayId(input?.revisionId);
    essayId(id);
    if (input?.confirm !== true) fail(400, "Explicit confirmation is required for one paid check.");
    this.recover();
    const prior = maybe<Report>(this.scanPath(requestId, "request"));
    if (prior) {
      if (prior.essayId !== id || prior.revisionId !== revisionId) fail(409, "That request ID already belongs to a different revision.");
      return publicScan(this.report(id, requestId));
    }
    const d = this.detail(id), r = d.revisions.find((x) => x.id === revisionId);
    if (!r) return fail(404, "Revision not found.");
    const text = r.text.trim(), st = this.status();
    if (!st.on) fail(503, "AI check needs a Winston AI key set up on this OS server (WINSTON_API_KEY in the env file).");
    if (text.length < 300 || text.length > 150_000) fail(400, "Winston needs 300 to 150,000 characters. This revision remains untested.");
    if (st.credits !== null && st.credits < essayWords(text)) fail(402, "Known Winston credits are below the approximate word cost. Nothing was sent.");
    const lock = join(this.root, "active.json");
    const request: Report = { requestId, essayId: id, revisionId, revisionSha256: r.sha256, inputSha256: hash(text), inputText: text, at: now(), state: "pending", finishedAt: null, result: null, error: null, provider: null };
    const claimed = this.gate("scan-transaction.json", () => {
      this.recoverLocked();
      const existing = maybe<Report>(this.scanPath(requestId, "request"));
      if (existing) {
        if (existing.essayId !== id || existing.revisionId !== revisionId) fail(409, "That request ID already belongs to a different revision.");
        return false;
      }
      try { append(lock, { requestId, pid: process.pid }); }
      catch (e: any) { if (e.code === "EEXIST") fail(409, "One check is already in progress. No additional request was sent."); throw e; }
      append(this.scanPath(requestId, "request"), request);
      return true;
    });
    if (!claimed) return publicScan(this.report(id, requestId));
    let provider: unknown = null, outcome: Report;
    try {
      const result = await this.checker.check({ text, name: r.title }, (v) => { provider = v; });
      if (!validScore(result?.score)) throw Error("Winston returned no valid Human score.");
      outcome = { ...request, state: "complete", finishedAt: now(), result, provider };
    } catch (e: any) {
      const error = e?.code === 402 ? "Winston reported insufficient credits." : e?.code === 429 ? "Winston rate-limited the request." : "Winston did not return a usable saved result.";
      outcome = { ...request, state: "inconclusive", finishedAt: now(), error: `${error} Credit usage may be unknown. This request will not be retried.`, provider };
    }
    this.gate("scan-transaction.json", () => { append(this.scanPath(requestId, "result"), outcome); unlock(lock); });
    return publicScan(this.report(id, requestId));
  }
}
