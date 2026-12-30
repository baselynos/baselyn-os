// AI check in Documents (src/office/doc/aicheck.tsx): the open document's words go to Winston AI (gowinston.ai; API
// docs at docs.gowinston.ai, read 2026-10-20) and come back as a human score, 0–100 (low = reads as written by AI), with
// a score for each sentence, so the owner sees which lines read as machine-written before a proposal goes out. The key
// is WINSTON_API_KEY in the env file (never in config, never sent to the browser); with none, the check isn't offered.
// The owner's only: an agent key gets 403 (server/index.ts). Winston charges a credit a word, so nothing is sent until
// the owner presses Check; the count it last reported is kept in data/office/aicheck.json (600) so the panel can say
// what's left first. Each check goes in the activity log (the file, the score, the credits; never the words). Nothing
// of the text is kept here. School checks a file in an assignment's My work the same way (checkFile, from
// server/school-routes.ts): a Word, Markdown or text file, read here as the editor would read it.
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { DATA } from "./config.ts";
import * as C from "./content.ts";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { toText } from "../src/office/doc/markdown.ts";
import { secret } from "./child-env.ts";

const fail = (code: number, message: string) => Object.assign(new Error(message), { code });
// Winston's own limits: 300 characters at least (under 600 it calls the result unreliable), 150,000 at most a request
export const TEXT_MIN = 300, TEXT_SHAKY = 600, TEXT_MAX = 150_000, NAME_MAX = 300, WAIT = 90_000;
const BASE = () => (process.env.BWOS_WINSTON_URL ?? "https://api.gowinston.ai").replace(/\/+$/, "");
const key = () => (secret("WINSTON_API_KEY") ?? "").trim();
const FILE = join(DATA, "office", "aicheck.json");

/** Whether this OS has a Winston key to check with. */
export const aiCheckOn = () => !!key();

type Kept = { credits: number | null; at: string | null };
function kept(): Kept {
  if (!existsSync(FILE)) return { credits: null, at: null };
  try { const v = JSON.parse(readFileSync(FILE, "utf8")); return { credits: Number.isFinite(v.credits) ? v.credits : null, at: typeof v.at === "string" ? v.at : null }; }
  catch { return { credits: null, at: null }; }
}
function keep(k: Kept) {
  mkdirSync(join(DATA, "office"), { recursive: true, mode: 0o700 });
  const tmp = `${FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(k), { mode: 0o600 });
  renameSync(tmp, FILE);
}

/** What the panel shows before a check: on or not, and the credits Winston last said were left (null: not asked yet). */
export const status = () => ({ on: aiCheckOn(), ...kept() });

export type Sentence = { text: string; score: number };
export type Check = {
  score: number; sentences: Sentence[]; chars: number; shaky: boolean;
  credits: { used: number | null; left: number | null }; readability: number | null; version: string | null; language: string | null;
  // hidden characters Winston found that are used to fool detectors (zero-width spaces, look-alike letters)
  tricks: { zeroWidth: boolean; lookAlike: boolean };
};
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const pct = (v: unknown) => { const n = num(v); return n === null ? null : Math.max(0, Math.min(100, Math.round(n))); };

/** Score the document's words with Winston. `text` is what the editor reads (every change accepted); `name` is only
 *  for the activity log. */
export async function check(input: any, by = "owner", options: { exactScores?: boolean; capture?: (provider: unknown) => void } = {}): Promise<Check> {
  if (!aiCheckOn()) throw fail(503, "AI check needs a Winston AI key, and none is set up on this OS (WINSTON_API_KEY in the env file).");
  const text = typeof input?.text === "string" ? input.text.trim() : "";
  const name = typeof input?.name === "string" ? input.name.slice(0, NAME_MAX) : "a document";
  if (text.length < TEXT_MIN) throw fail(400, `Winston needs at least ${TEXT_MIN} characters to score; this has ${text.length}.`);
  if (text.length > TEXT_MAX) throw fail(400, `Winston scores up to ${TEXT_MAX.toLocaleString()} characters at a time; this has ${text.length.toLocaleString()}. Check it a section at a time.`);
  let r: Response;
  try {
    r = await fetch(`${BASE()}/v2/ai-content-detection`, {
      method: "POST",
      headers: { authorization: `Bearer ${key()}`, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ text, sentences: true, language: "auto" }),
      signal: AbortSignal.timeout(WAIT),
    });
  } catch (e: any) {
    throw fail(502, e?.name === "TimeoutError" ? "Winston didn't answer in 90 seconds. Try again." : `Couldn't reach Winston: ${e?.message ?? e}`);
  }
  let d: any = null;
  if (options.capture) {
    const chunks: Buffer[] = [];
    let size = 0;
    const reader = r.body?.getReader();
    try {
      while (reader) {
        const next = await reader.read();
        if (next.done) break;
        const bytes = Buffer.from(next.value);
        size += bytes.length;
        if (size > 2_000_000) { await reader.cancel().catch(() => {}); throw fail(502, "Winston's response was too large."); }
        chunks.push(bytes);
      }
    } catch { throw fail(502, "Winston's response could not be read safely."); }
    finally { reader?.releaseLock(); }
    const bytes = Buffer.concat(chunks);
    try { d = JSON.parse(bytes.toString("utf8")); } catch { /* captured even when invalid JSON */ }
    options.capture({ httpStatus: r.status, contentType: r.headers.get("content-type"), rawBodyBase64: bytes.toString("base64"), body: d });
  } else d = await r.json().catch(() => null);
  if (!r.ok) {
    const said = typeof d?.description === "string" ? d.description : typeof d?.error === "string" ? d.error : "";
    if (r.status === 401 || r.status === 403) throw fail(502, "Winston turned the key down. Check WINSTON_API_KEY in the env file.");
    if (r.status === 402) throw fail(402, "Out of Winston credits. Add credits at gowinston.ai, then check again.");
    if (r.status === 429) throw fail(429, "Winston is limiting how fast checks go. Try again in a minute.");
    if (r.status === 400) throw fail(400, `Winston couldn't score this${said ? `: ${said}` : "."}`);
    throw fail(502, `Winston answered ${r.status}${said ? `: ${said}` : ""}`);
  }
  const scoreOf = options.exactScores ? (v: unknown) => { const n = num(v); return n !== null && n >= 0 && n <= 100 ? n : null; } : pct;
  const score = scoreOf(d?.score);
  if (score === null) throw fail(502, "Winston answered without a score.");
  // (a list of {text, score}, the documented shape being a single one of those)
  const sentences: Sentence[] = (Array.isArray(d?.sentences) ? d.sentences : d?.sentences && typeof d.sentences === "object" ? [d.sentences] : [])
    .filter((s: any) => typeof s?.text === "string" && s.text.trim() && num(s?.score) !== null)
    .slice(0, 5000)
    .map((s: any) => ({ text: s.text, score: scoreOf(s.score) }))
    .filter((s: { text: string; score: number | null }): s is Sentence => s.score !== null);
  const out: Check = {
    score, sentences, chars: text.length, shaky: text.length < TEXT_SHAKY,
    credits: { used: num(d?.credits_used), left: num(d?.credits_remaining) },
    readability: pct(d?.readability_score), version: typeof d?.version === "string" ? d.version : null, language: typeof d?.language === "string" ? d.language : null,
    tricks: { zeroWidth: d?.attack_detected?.zero_width_space === true, lookAlike: d?.attack_detected?.homoglyph_attack === true },
  };
  if (out.credits.left !== null) keep({ credits: out.credits.left, at: new Date().toISOString() });
  C.log(by, "office.aicheck", null, `AI check on ${name}: human score ${score}, ${text.length.toLocaleString()} characters${out.credits.used !== null ? `, ${out.credits.used.toLocaleString()} credits` : ""}`);
  return out;
}

// ── A file, for School: the kinds the document editor opens ──
export const FILE_KINDS = [".docx", ".md", ".markdown", ".txt"], FILE_MAX = 25 * 1024 ** 2;
/** A file's words as the document editor reads them (a Word file through its own importer, every change accepted). */
export function textOf(abs: string): string {
  const ext = extname(abs).toLowerCase();
  if (!FILE_KINDS.includes(ext)) throw fail(400, "AI check reads Word (.docx), Markdown and text files. For a PDF, check the Word file it was made from.");
  if (statSync(abs).size > FILE_MAX) throw fail(400, "That file is too big to check (over 25 MB).");
  try {
    if (ext !== ".docx") return readFileSync(abs, "utf8");
    const r = importDocx(new Uint8Array(readFileSync(abs)));
    return toText(r.model.doc, r.model);
  } catch (e: any) { throw fail(400, `Couldn't read ${basename(abs)}: ${e?.message ?? e}`); }
}
/** Check a file (an absolute path the caller has already made sure of). */
export const checkFile = (abs: string, by = "bruce") => check({ text: textOf(abs), name: basename(abs) }, by);
