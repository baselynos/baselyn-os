// The Canvas client. One address, and the rules that keep it to that address:
//   • Every call that carries the access token goes to the configured Canvas address and nowhere else. Redirects are
//     never followed blindly: one that stays on that address is followed (by hand); one that leaves it is refused, and so
//     is a "next page" link or a confirm-upload link that points somewhere else.
//   • File bytes are the one thing Canvas hands to another host (its own file storage): a download redirect, and the
//     upload address of step 2 of a submission. Those hosts are an allowlist — Canvas's own (*.instructure.com,
//     *.inscloudgate.net) plus config `school.fileHosts` — https only, and the token is never sent to them.
//   • https only. A private or loopback address isn't a Canvas site (tests and sandboxes set BWOS_SCHOOL_FAKE=1 to reach a
//     fake one on 127.0.0.1).
// Pagination follows `Link: <…>; rel="next"`. A 403 "Rate Limit Exceeded" (or a 429) is waited out and tried again.
// Errors come back as CanvasError with a sentence a person can read; never the token, never a full URL.
import { createWriteStream, openAsBlob, unlinkSync } from "node:fs";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { FAKE, FILE_HOSTS } from "./school-settings.ts";

export type CanvasFail = "address" | "auth" | "forbidden" | "missing" | "rate" | "host" | "network" | "canvas" | "size";
export class CanvasError extends Error {
  kind: CanvasFail; code: number; status: number | null; said: string;
  constructor(kind: CanvasFail, code: number, message: string, status: number | null = null, said = "") { super(message); this.kind = kind; this.code = code; this.status = status; this.said = said; }
}
const fail = (kind: CanvasFail, code: number, message: string, status: number | null = null, said = "") => new CanvasError(kind, code, message, status, said);

function blockedIp(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  const x = ip.toLowerCase();
  if (x === "::" || x === "::1") return true;
  if (x.startsWith("::ffff:")) return blockedIp(x.slice(7));
  return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(x);
}
const bare = (host: string) => host.replace(/^\[|\]$/g, "").toLowerCase();
const isLoopback = (host: string) => ["127.0.0.1", "localhost", "::1"].includes(bare(host));
const localName = (host: string) => /^(localhost|.*\.local|.*\.localhost|.*\.internal|.*\.lan|.*\.home\.arpa)$/i.test(bare(host)) || (isIP(bare(host)) !== 0 && blockedIp(bare(host)));

/** "myschool.instructure.com" / "https://myschool.instructure.com/login" → "https://myschool.instructure.com". */
export function canvasOrigin(input: unknown): string {
  let v = String(input ?? "").trim();
  if (!v) throw fail("address", 400, "Type your school's Canvas address, like https://myschool.instructure.com");
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) v = `https://${v}`;
  let u: URL;
  try { u = new URL(v); } catch { throw fail("address", 400, "That doesn't look like a web address. It should be like https://myschool.instructure.com"); }
  if (u.username || u.password) throw fail("address", 400, "Leave the user name and password out of the address.");
  const fake = FAKE && isLoopback(u.hostname);
  if (u.protocol !== "https:" && !(fake && u.protocol === "http:")) throw fail("address", 400, "A Canvas address starts with https://");
  if (!fake && localName(u.hostname)) throw fail("address", 400, "That's an address on this network, not a Canvas site.");
  if (!fake && !u.hostname.includes(".")) throw fail("address", 400, "That doesn't look like a Canvas address. It should be like https://myschool.instructure.com");
  return u.origin;
}
// With BWOS_SCHOOL_FAKE set (tests, a sandbox) the only thing ever contacted is this machine: a test can't reach a real
// Canvas by mistake, whatever address it's given.
function onlyHere(u: URL) {
  if (FAKE && !isLoopback(u.hostname)) throw fail("host", 400, `This OS is set up for a fake Canvas on this machine (BWOS_SCHOOL_FAKE), so it won't contact ${u.host}.`);
}
/** The name must lead to the public internet: a Canvas address that resolves to this network is refused. */
export async function assertPublic(origin: string) {
  const host = bare(new URL(origin).hostname);
  onlyHere(new URL(origin));
  if (FAKE && isLoopback(host)) return;
  let addrs: { address: string }[];
  try { addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }); }
  catch (e: any) { throw fail("network", 502, `Couldn't find ${host} (${e?.code ?? "no answer"}). Check the address.`); }
  if (!addrs.length || addrs.some((a) => blockedIp(a.address))) throw fail("host", 400, `${host} leads to an address on this network, not a Canvas site. Refused.`);
}

/** May Canvas hand file bytes to this address? Its own address, its own storage hosts, or one the config lists. */
export function fileHostOk(u: URL, origin: string): boolean {
  if (u.origin === origin) return true;
  if (u.username || u.password) return false;
  const host = u.host.toLowerCase(), name = bare(u.hostname);
  const listed = FILE_HOSTS.some((h) => (h.startsWith("*.") ? name.endsWith(h.slice(1)) : h === host || h === name));
  if (FAKE && u.protocol === "http:" && isLoopback(name)) return listed;
  if (u.protocol !== "https:" || (u.port && u.port !== "443") || localName(name)) return false;
  return listed || /(^|\.)instructure\.com$/.test(name) || /(^|\.)inscloudgate\.net$/.test(name);
}
/** The calendar feed link: https, an .ics under /feeds/calendars/, on the Canvas address or on *.instructure.com. */
export function feedAddress(input: unknown, canvas: string | null): URL {
  const v = String(input ?? "").trim().replace(/^webcal:\/\//i, "https://");
  let u: URL;
  try { u = new URL(v); } catch { throw fail("address", 400, "Paste the whole calendar feed link from Canvas → Calendar → Calendar Feed (it ends in .ics)."); }
  const fake = FAKE && isLoopback(u.hostname);
  if (u.protocol !== "https:" && !(fake && u.protocol === "http:")) throw fail("address", 400, "The calendar feed link has to start with https://");
  if (u.username || u.password) throw fail("address", 400, "Leave the user name and password out of the link.");
  const onCanvas = !!canvas && u.origin === canvas, instructure = /(^|\.)instructure\.com$/.test(bare(u.hostname)) && (!u.port || u.port === "443");
  if (!onCanvas && !instructure && !(fake && !canvas)) throw fail("host", 400, canvas ? `That link isn't on your Canvas address (${new URL(canvas).host}). Only a Canvas calendar feed can be linked.` : "That isn't a Canvas link. Add your school's Canvas address above first, then paste its calendar feed link.");
  if (!/\.ics$/i.test(u.pathname)) throw fail("address", 400, "That isn't a calendar feed link: it should end in .ics (Canvas → Calendar → Calendar Feed).");
  return u;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const BACKOFF = FAKE && process.env.BWOS_SCHOOL_BACKOFF_MS ? Number(process.env.BWOS_SCHOOL_BACKOFF_MS) : 2000;
const RETRIES = 5, TIMEOUT = 30_000, TRANSFER_TIMEOUT = 15 * 60_000;
const UA = "bwos-school/1";

/** What Canvas said went wrong, as a short line (its JSON error messages; never a page of HTML). */
export function canvasSays(text: string): string {
  const t = String(text ?? "").trim();
  if (!t || t.startsWith("<")) return "";
  const out: string[] = [];
  const walk = (v: any, depth: number) => {
    if (out.length >= 3 || depth > 5 || v == null) return;
    if (Array.isArray(v)) { v.forEach((x) => walk(x, depth + 1)); return; }
    if (typeof v !== "object") return;
    if (typeof v.message === "string" && v.message.trim()) out.push(v.message.trim());
    for (const [k, x] of Object.entries(v)) if (k !== "message") walk(x, depth + 1);
  };
  try { walk(JSON.parse(t.replace(/^while\(1\);/, "")), 0); } catch { return t.split("\n")[0].slice(0, 160); }
  return [...new Set(out)].join("; ").replace(/\s+/g, " ").slice(0, 300);
}
function fromStatus(status: number, text: string, headers: Headers, host: string): CanvasError {
  const said = canvasSays(text);
  const tail = said ? ` Canvas said: “${said}”` : "";
  if (status === 401 && (headers.has("www-authenticate") || /invalid access token|token.*(expired|revoked)|expired.*token/i.test(said)))
    return fail("auth", 401, "Canvas didn't accept the access token. Make a new one in Canvas (Account → Settings → New Access Token) and connect again.", status, said);
  if (status === 401 || status === 403) return fail("forbidden", 403, `Canvas says you're not allowed to do that.${tail}`, status, said);
  if (status === 404) return fail("missing", 404, "Canvas couldn't find that. It may have been removed, or it isn't open to you.", status, said);
  if (status >= 500) return fail("canvas", 502, `Canvas (${host}) is having trouble right now (it answered ${status}). Try again in a bit.`, status, said);
  return fail("canvas", 502, `Canvas wouldn't do that (it answered ${status}).${tail}`, status, said);
}
const network = (e: any, host: string) => fail("network", 502, e?.name === "TimeoutError" ? `Canvas (${host}) took too long to answer.` : `Couldn't reach Canvas at ${host} (${e?.cause?.code ?? e?.code ?? e?.name ?? "no answer"}).`);
const nextLink = (h: string | null) => { for (const m of (h ?? "").matchAll(/<([^>]+)>\s*;\s*rel="?([a-z]+)"?/gi)) if (m[2].toLowerCase() === "next") return m[1]; return null; };
/** The file name a download says it has (Content-Disposition), if it says. */
function dispositionName(h: string | null): string | null {
  const star = h?.match(/filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/)?.[1];
  if (star) { try { return decodeURIComponent(star.trim()); } catch {} }
  return h?.match(/filename\s*=\s*"([^"]+)"/)?.[1] ?? h?.match(/filename\s*=\s*([^;\s]+)/)?.[1] ?? null;
}
type Query = Record<string, string | number | boolean | (string | number)[] | undefined>;

export type Canvas = ReturnType<typeof canvas>;
export function canvas(origin: string, token: string) {
  const host = new URL(origin).host;
  const auth = { authorization: `Bearer ${token}` };
  const stats = { calls: 0, waits: 0 };
  const refuse = (u: URL) => fail("host", 502, `Canvas pointed to another address (${u.host}). This OS only talks to ${host}, so that was refused.`);
  const url = (path: string, query?: Query) => {
    const u = new URL(path, origin);
    for (const [k, v] of Object.entries(query ?? {})) { if (v === undefined) continue; for (const x of Array.isArray(v) ? v : [v]) u.searchParams.append(k, String(x)); }
    return u;
  };

  // one call with the token: only ever to the Canvas address, redirects by hand, rate limits waited out
  async function call(method: string, to: URL, body?: BodyInit): Promise<{ status: number; text: string; headers: Headers }> {
    let target = to, waited = 0;
    for (let hop = 0; ;) {
      if (target.origin !== origin) throw refuse(target);
      onlyHere(target);
      stats.calls++;
      let r: Response;
      try { r = await fetch(target, { method, headers: { ...auth, accept: "application/json+canvas-string-ids, application/json", "user-agent": UA }, body, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT) }); }
      catch (e) { throw network(e, host); }
      const loc = r.headers.get("location");
      if (r.status >= 300 && r.status < 400 && loc) {
        await r.body?.cancel().catch(() => {});
        if (method !== "GET" || ++hop > 3) throw fail("canvas", 502, "Canvas kept redirecting instead of answering.", r.status);
        try { target = new URL(loc, target); } catch { throw fail("canvas", 502, "Canvas sent a redirect that isn't an address.", r.status); }
        continue;
      }
      const text = await r.text().catch(() => "");
      if (r.status === 429 || (r.status === 403 && /rate limit exceeded/i.test(text))) {
        if (waited >= RETRIES) throw fail("rate", 429, "Canvas is asking this OS to slow down. It'll try again at the next sync.", r.status);
        const after = Number(r.headers.get("retry-after"));
        stats.waits++;
        await sleep(Math.min(30_000, Number.isFinite(after) && after > 0 ? after * 1000 : BACKOFF * 2 ** waited));
        waited++;
        continue;
      }
      if (!r.ok) throw fromStatus(r.status, text, r.headers, host);
      return { status: r.status, text, headers: r.headers };
    }
  }
  const parse = (text: string) => { try { return JSON.parse(text.replace(/^while\(1\);/, "")); } catch { throw fail("canvas", 502, `${host} answered, but not the way Canvas does. Check the Canvas address.`); } };

  return {
    origin, host, stats,
    async get<T = any>(path: string, query?: Query): Promise<T> { return parse((await call("GET", url(path, query))).text); },
    /** Every page of a list (Canvas pages with a Link header). */
    async all<T = any>(path: string, query?: Query, maxPages = 40): Promise<T[]> {
      const out: T[] = [];
      let next: URL | null = url(path, query);
      for (let page = 0; next && page < maxPages; page++) {
        const r = await call("GET", next);
        const data = parse(r.text);
        if (!Array.isArray(data)) throw fail("canvas", 502, `${host} answered, but not with a list. Check the Canvas address.`);
        out.push(...data);
        const link = nextLink(r.headers.get("link"));
        try { next = link ? new URL(link, origin) : null; } catch { next = null; }
      }
      return out;
    },
    async post<T = any>(path: string, form: [string, string][]): Promise<T> {
      const body = new URLSearchParams();
      for (const [k, v] of form) body.append(k, v);
      return parse((await call("POST", url(path), body)).text);
    },
    /** A file Canvas serves → `dest` (which must not exist). Stops, and leaves nothing behind, past `maxBytes`. */
    async download(fileUrl: string, dest: string, maxBytes: number): Promise<{ size: number; name: string | null }> {
      let target: URL;
      try { target = new URL(fileUrl, origin); } catch { throw fail("canvas", 502, "Canvas gave a file link that isn't an address."); }
      for (let hop = 0; hop < 5; hop++) {
        const own = target.origin === origin;
        if (!own && !fileHostOk(target, origin)) throw refuse(target);
        onlyHere(target);
        stats.calls++;
        let r: Response;
        try { r = await fetch(target, { headers: { ...(own ? auth : {}), "user-agent": UA }, redirect: "manual", signal: AbortSignal.timeout(TRANSFER_TIMEOUT) }); }
        catch (e) { throw network(e, target.host); }
        const loc = r.headers.get("location");
        if (r.status >= 300 && r.status < 400 && loc) {
          await r.body?.cancel().catch(() => {});
          try { target = new URL(loc, target); } catch { throw fail("canvas", 502, "Canvas sent a redirect that isn't an address.", r.status); }
          continue;
        }
        if (!r.ok || !r.body) throw fromStatus(r.status, await r.text().catch(() => ""), r.headers, target.host);
        const declared = Number(r.headers.get("content-length"));
        if (Number.isFinite(declared) && declared > maxBytes) { await r.body.cancel().catch(() => {}); throw fail("size", 413, "bigger than the size limit"); }
        const out = createWriteStream(dest, { flags: "wx", mode: 0o644 });
        let size = 0;
        try {
          await new Promise<void>((done, bad) => { out.once("open", () => done()); out.once("error", bad); });
          for await (const chunk of r.body as any as AsyncIterable<Uint8Array>) {
            size += chunk.length;
            if (size > maxBytes) throw fail("size", 413, "bigger than the size limit");
            if (!out.write(chunk)) await new Promise<void>((res) => out.once("drain", () => res()));
          }
          await new Promise<void>((done, bad) => { out.once("error", bad); out.end(() => done()); });
        } catch (e: any) {
          out.destroy();
          try { unlinkSync(dest); } catch {}
          throw e instanceof CanvasError ? e : network(e, target.host);
        }
        return { size, name: dispositionName(r.headers.get("content-disposition")) };
      }
      throw fail("canvas", 502, "Canvas kept redirecting instead of sending the file.");
    },
    /** Canvas's three-step upload for a submission: ask for a slot, send the bytes where it says, confirm. */
    async uploadForSubmission(courseId: string, assignmentId: string, file: { abs: string; name: string; size: number; type: string }): Promise<{ id: string; name: string; size: number }> {
      const slot = parse((await call("POST", url(`/api/v1/courses/${courseId}/assignments/${assignmentId}/submissions/self/files`),
        new URLSearchParams({ name: file.name, size: String(file.size), content_type: file.type }))).text);
      let target: URL;
      try { target = new URL(String(slot?.upload_url ?? ""), origin); } catch { throw fail("canvas", 502, "Canvas didn't say where to send the file."); }
      if (!fileHostOk(target, origin)) throw refuse(target);
      onlyHere(target);
      const form = new FormData();
      for (const [k, v] of Object.entries(slot?.upload_params ?? {})) form.append(k, String(v));
      form.append(typeof slot?.file_param === "string" ? slot.file_param : "file", await openAsBlob(file.abs, { type: file.type }), file.name); // the file goes last
      stats.calls++;
      let r: Response;
      try { r = await fetch(target, { method: "POST", body: form, headers: { "user-agent": UA }, redirect: "manual", signal: AbortSignal.timeout(TRANSFER_TIMEOUT) }); } // no token: this isn't always Canvas
      catch (e) { throw network(e, target.host); }
      const loc = r.headers.get("location");
      let made: any = null;
      if ((r.status === 201 || (r.status >= 300 && r.status < 400)) && loc) {
        await r.body?.cancel().catch(() => {});
        let confirm: URL;
        try { confirm = new URL(loc, target); } catch { throw fail("canvas", 502, "Canvas didn't confirm the upload."); }
        made = parse((await call("GET", confirm)).text); // back on Canvas, with the token: call() refuses any other address
      } else if (r.ok) made = await r.json().catch(() => null);
      else throw fromStatus(r.status, await r.text().catch(() => ""), r.headers, target.host);
      if (!made?.id) throw fail("canvas", 502, "Canvas didn't confirm the upload, so nothing was submitted.");
      return { id: String(made.id), name: String(made.display_name ?? made.filename ?? file.name), size: Number(made.size ?? file.size) };
    },
  };
}

/** The calendar feed: one GET, no token (the link is the credential), never to another address. */
export async function fetchFeed(u: URL, maxBytes = 5_000_000): Promise<string> {
  onlyHere(u);
  let r: Response;
  try { r = await fetch(u, { headers: { accept: "text/calendar, */*;q=0.5", "user-agent": UA }, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT) }); }
  catch (e) { throw network(e, u.host); }
  if (r.status >= 300 && r.status < 400) { await r.body?.cancel().catch(() => {}); throw fail("host", 502, `The calendar feed on ${u.host} redirected somewhere else, so it was refused. Copy the link again from Canvas → Calendar → Calendar Feed.`); }
  if (r.status === 401 || r.status === 403 || r.status === 404) { await r.body?.cancel().catch(() => {}); throw fail("missing", 404, "Canvas didn't recognise that calendar feed link. Copy it again from Canvas → Calendar → Calendar Feed."); }
  if (!r.ok) { await r.body?.cancel().catch(() => {}); throw fail("canvas", 502, `Canvas (${u.host}) is having trouble right now (it answered ${r.status}). Try again in a bit.`, r.status); }
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > maxBytes) throw fail("size", 413, "That calendar feed is too big to read.");
  const text = buf.toString("utf8");
  if (!/BEGIN:VCALENDAR/i.test(text.slice(0, 2000))) throw fail("canvas", 502, "That link didn't return a calendar. Copy the feed link again from Canvas → Calendar → Calendar Feed.");
  return text;
}
