// Runs the Security Check once (server/security-check/checker.py) on one website and brings back what it found, as plain
// words and points. The checker reads only what any visitor sees (public addresses only, a dozen connections at most, a
// robots.txt "no" obeyed). It's a process of its own with no key or setting of this OS in its environment, killed with
// everything it started at two minutes. What it copied from the site (its evidence) is dropped here: only the checker's
// own sentences go any further, checked and cut to size.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { networkInterfaces } from "node:os";
import { fileURLToPath } from "node:url";
import { childEnv } from "./child-env.ts";
import { ContentError } from "./content-files.ts";
import { python3 } from "./python3.ts";
import { SECURITY_STATUSES, type SecurityFix, type SecurityItem, type SecurityRun } from "../src/lib/project-security.ts";

const CHECKER = fileURLToPath(new URL("./security-check/checker.py", import.meta.url));
// (test runs only: a stand-in, so no test ever reaches a real site)
const standIn = process.env.NODE_ENV === "test" ? process.env.BWOS_SECURITY_CHECKER : undefined;
const DEADLINE_MS = process.env.NODE_ENV === "test" && Number(process.env.BWOS_SECURITY_MS) > 0 ? Number(process.env.BWOS_SECURITY_MS) : 125_000;
const OUT_MAX = 4 * 1024 * 1024;
const bad = (message: string, code = 400) => new ContentError(code, message);
const NO_ANSWER = "The check stopped without an answer. Try again.";

/** The one website name in what the owner typed or pasted: "https://www.harborbakery.com/menu" is www.harborbakery.com. */
export function siteName(value: unknown): string {
  const ask = "Type the website’s address, like harborbakery.com.";
  const typed = typeof value === "string" ? value.trim() : "";
  if (!typed || typed.length > 500) throw bad(ask);
  let url: URL;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`); } catch { throw bad(ask); }
  const host = url.hostname.replace(/\.$/, "");
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port) throw bad(ask);
  if (host.length > 253 || !/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,63}|xn--[a-z0-9-]{1,59})$/.test(host)) throw bad(ask);
  return host;
}

const line = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "");
const code = (v: unknown) => (typeof v === "string" && /^[a-z0-9_]{1,24}$/.test(v) ? v : "");
const rows = (v: unknown, max: number): Record<string, unknown>[] => (Array.isArray(v) ? v.slice(0, max).filter((x) => x && typeof x === "object") : []);
/** What the checker said, held to the shape it's meant to have; null when it isn't that. */
function readRecord(v: any, site: string): SecurityRun | null {
  if (!v || typeof v !== "object" || v.domain !== site) return null;
  const items = rows(v.checks, 60).map((c): SecurityItem => ({
    code: code(c.code), label: line(c.label, 120), group: line(c.group, 60), status: SECURITY_STATUSES.find((s) => s === c.status) ?? "unknown", fact: line(c.fact, 300),
  })).filter((c) => c.code && c.label);
  if (!items.length) return null;
  const known = new Set(items.map((c) => c.code));
  const fixes = rows(v.fixes, 60).map((f): SecurityFix => ({
    code: code(f.code), title: line(f.title, 160), wrong: line(f.wrong, 600), do: line(f.do, 600), who: line(f.who, 80), effort: line(f.effort, 60), tech: line(f.tech, 300),
    gain: Number.isSafeInteger(f.gain) ? Math.min(100, Math.max(0, f.gain as number)) : 0,
  })).filter((f) => known.has(f.code) && f.title);
  const score = Number.isSafeInteger(v.score) && v.score >= 0 && v.score <= 100 ? v.score as number : null;
  return { id: randomUUID(), at: new Date().toISOString(), site, score, band: line(v.band, 60), items, fixes };
}

/** This machine's IPv6 addresses: what's in the same network is the owner's own, never a website to check. */
const ownAddresses = () => Object.values(networkInterfaces()).flatMap((all) => all ?? []).filter((a) => a.family === "IPv6" && !a.internal).map((a) => a.address).slice(0, 100);
/** One check of one site. `signal` stops it. */
export function checkSite(site: string, signal?: AbortSignal): Promise<SecurityRun> {
  return new Promise((resolve, reject) => {
    const python = python3();
    if (!python) return reject(bad("The Security Check needs Python 3 on this OS.", 503));
    const child = spawn(python, ["-I", "-B", standIn || CHECKER], { env: childEnv({ bare: true }), stdio: ["pipe", "pipe", "ignore"], detached: true });
    // the whole group, so a TLS probe it started goes with it
    const stop = () => { try { process.kill(-child.pid!, "SIGKILL"); } catch { child.kill("SIGKILL"); } };
    let why: string | null = null, size = 0;
    const end = (words: string) => { why ??= words; stop(); };
    const timer = setTimeout(() => end("The site took too long to answer, so the check was stopped. Try again later."), DEADLINE_MS);
    const cancel = () => end("The check was stopped.");
    signal?.addEventListener("abort", cancel, { once: true });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => { size += chunk.length; if (size > OUT_MAX) end(NO_ANSWER); else chunks.push(chunk); });
    child.stdin.on("error", () => {}); // (it may stop before reading its request)
    child.on("error", () => { why ??= "The Security Check couldn’t start on this OS."; });
    child.on("close", () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      if (why) return reject(bad(why, 502));
      let said: any = null;
      try { said = JSON.parse(Buffer.concat(chunks, size).toString("utf8").trim().split("\n").at(-1) ?? ""); } catch { /* below */ }
      if (typeof said?.refused === "string") return reject(bad(`That address can’t be checked: ${line(said.refused, 200)}.`));
      const run = readRecord(said?.record, site);
      if (!run) return reject(bad(NO_ANSWER, 502));
      resolve(run);
    });
    child.stdin.end(JSON.stringify({ host: site, name: site, own: ownAddresses() }));
    if (signal?.aborted) cancel();
  });
}
