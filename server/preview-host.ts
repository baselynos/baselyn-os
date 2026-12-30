// Publish Preview: one page from a project's Shared files put on the owner's preview host
// (bruceworks-preview 1.1.0, preview.example.com) at a private public link, until a set day.
//   • Where the owner API is and its token come from config `projects.preview`: a mode-600 env file holding
//     PREVIEW_OWNER_URL, PREVIEW_OWNER_TOKEN and PREVIEW_PUBLIC (can be the same env file another tool on
//     the host reads, so the token has one home), or `ownerUrl` + a mode-600 `tokenFile`. Read on every call, so a
//     changed file needs no restart. No config, or a file that can't be used: Publish Preview isn't offered.
//   • The token and the owner API's address never leave this file: not to the browser, not to a log, not to an error.
//   • Every call is fenced (server/remote-fence.ts: no metadata or link-local addresses, checked again on connect),
//     never follows a redirect, and gives up after 15 s.
import { readFileSync, statSync } from "node:fs";
import type { Agent } from "undici";
import { config } from "./config.ts";
import { ContentError } from "./content-files.ts";
import { FenceError, fencedLookup, remoteOrigin } from "./remote-fence.ts";

export const PAGE_MAX = 8 * 1024 * 1024; // the preview host's own cap
export const DAYS_MAX = 90;
const TIMEOUT_MS = Number(process.env.BWOS_PREVIEW_TIMEOUT_MS) || 15_000;
const TOKEN = /^[A-Za-z0-9_-]{32}$/;
const PACIFIC = "America/Los_Angeles"; // the day the preview host counts in
const bad = (message: string, code = 502) => new ContentError(code, message);

type Host = { owner: URL; token: string; publicOrigin: string | null };

/** KEY=VALUE lines (export, quotes and comments allowed), as a shell `set -a; . file` would read them. */
function parseEnv(text: string) {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    let value = m[2];
    if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, "");
    out[m[1]] = value;
  }
  return out;
}

/** A private file's text: refused when anyone but its owner may read it (mode 600, as the env file is kept). */
function privateText(path: string) {
  const st = statSync(path);
  if (!st.isFile() || (st.mode & 0o077) !== 0) throw new Error("not private");
  return readFileSync(path, "utf8");
}

const origin = (value: string) => {
  const url = URL.parse(value.trim());
  return url && (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password ? url.origin : null;
};

let warned = "";
const warnOnce = (why: string) => {
  if (warned === why) return;
  warned = why;
  console.error(`bwos: Publish Preview is off: ${why}`); // never the token or the address
};

/** The preview host as configured right now, or null (not set up here, or its files can't be used). */
function host(): Host | null {
  const c = config.projects.preview;
  if (!c) return null;
  let env: Record<string, string> = {};
  try {
    if (c.envFile) env = parseEnv(privateText(c.envFile));
  } catch { warnOnce("its env file is missing or readable by others (it must be mode 600)"); return null; }
  let token = env.PREVIEW_OWNER_TOKEN ?? "";
  if (c.tokenFile) {
    try { token = privateText(c.tokenFile).trim(); } catch { warnOnce("its token file is missing or readable by others (it must be mode 600)"); return null; }
  }
  const ownerText = c.ownerUrl || env.PREVIEW_OWNER_URL || "";
  let owner: URL;
  try { owner = remoteOrigin(ownerText); } catch { if (ownerText || token) warnOnce("its owner address isn't usable"); return null; }
  if (!token || /[\s\x00-\x1f\x7f]/.test(token) || token.length > 512) { warnOnce("no usable owner token"); return null; }
  const publicText = c.publicUrl || env.PREVIEW_PUBLIC || "";
  const publicOrigin = publicText ? origin(publicText) : null;
  if (publicText && !publicOrigin) { warnOnce("its public address isn't usable"); return null; }
  warned = "";
  return { owner, token, publicOrigin };
}

export const configured = () => host() !== null;

let dispatcher: Agent | undefined;
async function fenced() {
  if (!dispatcher) {
    const { Agent } = await import("undici");
    dispatcher = new Agent({ connect: { lookup: fencedLookup() as any, timeout: TIMEOUT_MS }, headersTimeout: TIMEOUT_MS, bodyTimeout: TIMEOUT_MS });
  }
  return dispatcher;
}

const UNREACHABLE = "Couldn’t reach the preview server. Check that it’s running, then try again.";

async function call(h: Host, method: string, path: string, headers: Record<string, string> = {}, body?: Buffer) {
  const target = new URL(path, h.owner);
  if (target.origin !== h.owner.origin) throw bad(UNREACHABLE);
  let res: Response;
  try {
    res = await fetch(target, {
      method, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS), dispatcher: await fenced(),
      headers: { authorization: `Bearer ${h.token}`, accept: "application/json", "user-agent": "bruce-works-os", ...headers },
      body: body as BodyInit | undefined,
    } as RequestInit);
  } catch (error: any) {
    if (error?.cause instanceof FenceError || error?.cause?.code === "EFENCE") throw bad("The preview server’s address is one this OS never calls.");
    throw bad(UNREACHABLE);
  }
  if (res.type === "opaqueredirect" || res.status === 0 || (res.status >= 300 && res.status < 400)) {
    await res.body?.cancel().catch(() => {});
    throw bad("The preview server sent this OS somewhere else, so nothing was sent on.");
  }
  let data: any = null;
  try {
    const text = await res.text();
    data = text.length <= 64_000 ? JSON.parse(text) : null;
  } catch { data = null; }
  return { status: res.status, data };
}

/** HTTP header values are bytes: the label goes over as plain ASCII (the full label stays in the OS). */
function asciiLabel(label: string) {
  return label.normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[‐-―]/g, "-").replace(/[‘’]/g, "'")
    .replace(/[“”]/g, "\"").replace(/…/g, "...").replace(/[^\x20-\x7e]/g, "").replace(/\s+/g, " ").trim().slice(0, 120) || "Project preview";
}

/** YYYY-MM-DD, `days` after today in Pacific time (the preview host's own day). */
export function pacificDay(days: number, from = new Date()) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: PACIFIC, year: "numeric", month: "2-digit", day: "2-digit" }).format(from);
  const at = new Date(`${today}T12:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}
export const pacificToday = () => pacificDay(0);

export type Published = { token: string; url: string; until: string; mode: "interactive" | "static" };

/** Put one page on the preview host. Throws a ContentError in plain words; never says the token or the address. */
export async function publish(page: Buffer, label: string, until: string, interactive: boolean): Promise<Published> {
  const h = host();
  if (!h) throw bad("Publish Preview isn’t set up on this OS.", 503);
  const mode = interactive ? "interactive" : "static";
  const r = await call(h, "POST", "/owner/v1/previews", {
    "content-type": "text/html; charset=utf-8", "x-preview-label": asciiLabel(label), "x-preview-until": until, "x-preview-mode": mode,
  }, page);
  if (r.status === 401 || r.status === 403) throw bad("The preview server didn’t accept this OS. Its setup needs a look.");
  if (r.status === 413) throw bad("This page is over 8 MB, too big to publish.", 413);
  if (r.status === 400) throw bad("The preview server turned this page down. Check that it’s one whole web page, then try again.", 400);
  if (r.status !== 201 && r.status !== 200) throw bad("The preview server couldn’t publish the page. Try again in a minute.");
  const token = typeof r.data?.token === "string" ? r.data.token : "";
  if (!TOKEN.test(token)) throw bad("The preview server answered in a way this OS doesn’t understand.");
  let url: string;
  if (h.publicOrigin) url = `${h.publicOrigin}/p/${token}`;
  else {
    const given = typeof r.data?.url === "string" ? URL.parse(r.data.url) : null;
    if (!given || !/^https?:$/.test(given.protocol) || given.username || given.password || given.pathname !== `/p/${token}`)
      throw bad("The preview server answered in a way this OS doesn’t understand.");
    url = given.origin + given.pathname;
  }
  const day = typeof r.data?.until === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r.data.until) ? r.data.until : until;
  const servedMode = r.data?.mode === "static" || r.data?.mode === "interactive" ? r.data.mode : "static";
  if (interactive && servedMode !== "interactive") {
    // a preview server before 1.1.0 ignores the mode and keeps a static copy: take that straight back down
    await call(h, "DELETE", `/owner/v1/previews/${token}`, { "x-why": "needed an interactive page" }).catch(() => {});
    throw bad("The preview server is an older version that can’t run interactive pages. Untick Interactive, or update it first.", 409);
  }
  return { token, url, until: day, mode: servedMode };
}

/** Take a page down. Gone already (404 or 410) counts as down. */
export async function takeDown(token: string) {
  const h = host();
  if (!h) throw bad("Publish Preview isn’t set up on this OS.", 503);
  if (!TOKEN.test(token)) throw bad("That preview couldn’t be found.", 404);
  const r = await call(h, "DELETE", `/owner/v1/previews/${token}`, { "x-why": "taken down from the project page" });
  if (r.status === 401 || r.status === 403) throw bad("The preview server didn’t accept this OS. Its setup needs a look.");
  if (r.status !== 200 && r.status !== 404 && r.status !== 410) throw bad("The preview server couldn’t take the page down. Try again in a minute.");
}
