// Boards — Excalidraw canvases (mood boards, diagrams, pasted screenshots), one .excalidraw file per board in the
// Library's Boards/ folder on the NAS, so they open in Excalidraw or Obsidian too. Saves are atomic and checked
// against what the editor loaded (two tabs can't silently clobber each other); a snapshot is kept every 10 minutes.
// "Explain visually": the owner drops text, picks who thinks (Codex, Claude, Mira…), and gets back a Mermaid diagram
// the browser converts into editable Excalidraw shapes.
import sharp from "sharp";
import { fencedGet } from "./unfurl.ts";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { config, DATA } from "./config.ts";
import { ContentError } from "./content-files.ts";
import { ask, helperFor } from "./ai.ts";
import { parseJsonAnswer } from "./codex.ts";
import * as C from "./content.ts";
import { named } from "./instance.ts";

const root = () => config.library.root;
const DIR = () => join(root(), "Boards");
const HISTORY = join(DATA, "board-history");
const MAX = 80 * 1024 * 1024;

function online() {
  if (!existsSync(root())) throw new ContentError(503, "the Library is offline (NAS not mounted) — boards are saved there");
  mkdirSync(DIR(), { recursive: true });
}
const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
// The board id is its file name (without .excalidraw): readable in Finder, safe as a path segment.
const cleanName = (s: string) => String(s ?? "").replace(/[\u0000-\u001f<>:"/\\|?*]/g, "").replace(/\s+/g, " ").trim().replace(/^\.+/, "").slice(0, 80);
function fileOf(id: string) {
  const name = cleanName(id);
  if (!name || name !== id) throw new ContentError(400, "bad board name");
  return join(DIR(), `${name}.excalidraw`);
}

const EMPTY = (name: string) => JSON.stringify({
  type: "excalidraw", version: 2, source: "bruce-works-os", elements: [], appState: { name, viewBackgroundColor: "#ffffff", gridSize: null }, files: {},
});

export function list() {
  if (!existsSync(root())) return { online: false, boards: [] as { id: string; updatedAt: string; size: number }[] };
  mkdirSync(DIR(), { recursive: true });
  const boards = readdirSync(DIR()).filter((f) => f.endsWith(".excalidraw") && !f.startsWith("."))
    .map((f) => { const st = statSync(join(DIR(), f)); return { id: f.slice(0, -".excalidraw".length), updatedAt: st.mtime.toISOString(), size: st.size }; })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { online: true, boards };
}

export function get(id: string) {
  online();
  const f = fileOf(id);
  if (!existsSync(f)) throw new ContentError(404, "board not found");
  const text = readFileSync(f, "utf8");
  return { id, text, sha: sha(text), updatedAt: statSync(f).mtime.toISOString() };
}

export function create(input: any, by = "bruce") {
  online();
  const base = cleanName(input?.name) || "Untitled board";
  let id = base;
  for (let n = 2; existsSync(fileOf(id)); n++) id = `${base} ${n}`;
  writeFileSync(fileOf(id), EMPTY(id), { flag: "wx" });
  C.log(by, "board.create", null, `created board “${id}”`);
  return { id };
}

export function save(id: string, text: string, baseSha: string | null, force = false) {
  online();
  if (typeof text !== "string" || text.length > MAX) throw new ContentError(413, "board is too large to save (80 MB)");
  let parsed: any;
  try { parsed = JSON.parse(text); } catch { throw new ContentError(400, "not a valid board"); }
  if (parsed?.type !== "excalidraw" || !Array.isArray(parsed.elements)) throw new ContentError(400, "not an Excalidraw scene");
  const f = fileOf(id);
  const cur = existsSync(f) ? readFileSync(f, "utf8") : null;
  if (!force && baseSha && cur !== null && sha(cur) !== baseSha) throw new ContentError(409, "this board changed in another tab or app since you opened it", { sha: sha(cur) });
  if (cur) snapshot(id, cur);
  const tmp = join(DIR(), `.${randomUUID().slice(0, 8)}.tmp`);
  writeFileSync(tmp, text, { flag: "wx" });
  renameSync(tmp, f);
  return { sha: sha(text), updatedAt: new Date().toISOString() };
}

function snapshot(id: string, text: string) {
  const dir = join(HISTORY, createHash("sha1").update(id).digest("hex").slice(0, 16));
  mkdirSync(dir, { recursive: true });
  const snaps = readdirSync(dir).sort();
  const last = snaps.at(-1);
  if (last && Date.now() - Number(last.split(".")[0]) < 10 * 60_000) return;
  writeFileSync(join(dir, `${Date.now()}.excalidraw`), text);
  for (const old of snaps.slice(0, Math.max(0, snaps.length + 1 - 30))) { try { unlinkSync(join(dir, old)); } catch {} }
}

export function rename(id: string, name: string, by = "bruce") {
  online();
  const to = cleanName(name);
  if (!to) throw new ContentError(400, "give it a name");
  if (to === id) return { id };
  if (existsSync(fileOf(to))) throw new ContentError(409, `there's already a board called “${to}”`);
  renameSync(fileOf(id), fileOf(to));
  C.log(by, "board.rename", null, `renamed board “${id}” to “${to}”`);
  return { id: to };
}

// Nothing is deleted: boards go to the Library's .archive like every other file.
export function archive(id: string, by = "bruce") {
  online();
  const f = fileOf(id);
  if (!existsSync(f)) throw new ContentError(404, "board not found");
  const dir = join(root(), ".archive");
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  renameSync(f, join(dir, `${stamp}__${basename(f)}`));
  C.log(by, "board.archive", null, `archived board “${id}” (in Library/.archive)`);
  return { ok: true };
}

// ── Explain visually ───────────────────────────────────
const STYLES: Record<string, string> = {
  flow: "a top-down flowchart (flowchart TD) showing how the ideas connect or cause each other",
  steps: "a left-to-right flowchart (flowchart LR) of the steps in order",
  parts: "a flowchart (flowchart TD) with a central idea branching into its parts",
  sequence: "a sequenceDiagram of who sends what to whom — only if the text really is about messages between parties",
};
const EXPLAINER = named(`You explain things visually for Bruce. Turn the text he gives you into ONE clear diagram written in Mermaid,
which will be converted into an editable Excalidraw drawing, plus a short title and summary.
Rules for the Mermaid:
- Plain Mermaid only: no classDef, style, linkStyle, click, HTML, icons, emojis or %% comments.
- At most 18 nodes. Node labels at most 6 words, edge labels at most 4 words. Quote any label with punctuation: A["Like this"].
- Do NOT use subgraphs (the converter can't place them). Show grouping through the flow and labels instead. Node ids are short letters/numbers.
- Explain, don't just restate: show the structure — causes, steps, parts, decisions, or who does what.
Return ONLY JSON, nothing around it:
{"title": "short title", "summary": ["up to 3 bullets, 14 words max each"], "mermaid": "flowchart TD\\n  A[...] --> B[...]"}`);

export async function explain(input: any, by = "bruce") {
  const text = String(input?.text ?? "").trim();
  if (!text) throw new ContentError(400, "paste something to explain");
  if (text.length > 60_000) throw new ContentError(413, "that's a lot — keep it under 60,000 characters");
  const style = STYLES[input?.style] ? input.style : "flow";
  const via = helperFor(input?.via);
  const retry = input?.previous && input?.error
    ? `\n\nYour previous Mermaid failed to parse with: ${String(input.error).slice(0, 500)}\nPrevious Mermaid:\n${String(input.previous).slice(0, 8000)}\nFix it.`
    : "";
  const started = Date.now();
  const out = await ask(via, EXPLAINER, `Draw it as ${STYLES[style]}.\n\nTEXT TO EXPLAIN:\n${text}${retry}`, { timeoutMs: 240_000, model: input?.model });
  const j = parseJsonAnswer(out.text);
  const mermaid = String(j?.mermaid ?? "").replace(/^```(?:mermaid)?\s*|\s*```$/g, "").trim();
  if (!mermaid) throw new ContentError(502, `${out.via} didn't return a diagram`);
  C.log(by, "board.explain", null, `asked ${out.via} to explain ${text.length.toLocaleString()} characters visually`);
  return {
    title: String(j?.title ?? "").slice(0, 120) || "Explained",
    summary: (Array.isArray(j?.summary) ? j.summary : []).map((s: unknown) => String(s).slice(0, 200)).slice(0, 4),
    mermaid, via: out.via, model: out.model, ms: Date.now() - started,
  };
}

// ── Images from the web onto a board ───────────────────
// Dragging a picture from another site (or pasting one that came across as a link) gives the browser a URL, not a
// file, and the site won't let this page read it. The server fetches it behind the same fence as link previews
// (public addresses only, standard ports, redirects re-checked), makes sure it really is an image, and hands back a
// PNG/JPEG no bigger than 2400 px — SVGs are rasterised so nothing active ends up on a board.
export async function webImage(raw: string) {
  const url = String(raw ?? "").trim();
  if (!/^https?:\/\//i.test(url)) throw new ContentError(400, "only web links");
  let got;
  try { got = await fencedGet(url, { maxBytes: 25 * 1024 * 1024, timeoutMs: 12_000, accept: "image/avif,image/webp,image/png,image/jpeg,image/gif,image/svg+xml,image/*;q=0.8" }); }
  catch (e: any) { throw new ContentError(502, `couldn't fetch that image (${String(e?.message ?? e).slice(0, 80)})`); }
  if (got.status >= 400) throw new ContentError(502, `the site answered ${got.status}`);
  let meta;
  try { meta = await sharp(got.body, { failOn: "none", animated: false }).metadata(); } catch { throw new ContentError(415, "that link isn't an image"); }
  if (!meta.width || !meta.height) throw new ContentError(415, "that link isn't an image");
  const img = sharp(got.body, { failOn: "none", animated: false, density: meta.format === "svg" ? 144 : undefined }).rotate().resize(2400, 2400, { fit: "inside", withoutEnlargement: true });
  const alpha = meta.hasAlpha || meta.format === "svg" || meta.format === "png" || meta.format === "gif";
  const body = alpha ? await img.png().toBuffer() : await img.jpeg({ quality: 88, mozjpeg: true }).toBuffer();
  return { body, type: alpha ? "image/png" : "image/jpeg" };
}
