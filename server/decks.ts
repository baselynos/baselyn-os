// Slides for a video project: short Field Manual decks the owner screen-records himself talking through (present mode in
// the UI). The deck lives in the database (so it works before a folder exists); "Export" writes each slide as a PNG
// plus the speaker notes into the project's 02-creative/slides/<deck>/ for the editor. "Draft from script" asks
// Codex / Claude / an agent for a first pass in the brand's layouts — the owner edits from there.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { IncomingMessage } from "node:http";
import * as C from "./content.ts";
import * as F from "./content-files.ts";
import { ContentError } from "./content-files.ts";
import { ask, helperFor } from "./ai.ts";
import { parseJsonAnswer } from "./codex.ts";
import { cleanSlides, LAYOUTS, type Slide } from "../src/lib/slides.ts";
import { named, STOCK } from "./instance.ts";

const db = C.db;
db.exec(`
  create table if not exists decks (
    id text primary key, project_id text not null references projects(id), title text not null, slides text not null default '[]',
    author text not null, export_dir text, exported_at text, created_at text not null, updated_at text not null);
  create index if not exists decks_project on decks(project_id);
`);
type Row = Record<string, unknown>;
const now = () => new Date().toISOString();
const newId = () => randomUUID().replace(/-/g, "").slice(0, 12);
const J = <T,>(s: unknown, d: T): T => { try { return typeof s === "string" ? JSON.parse(s) : d; } catch { return d; } };

export type Deck = { id: string; projectId: string; title: string; slides: Slide[]; author: string; exportDir: string | null; exportedAt: string | null; createdAt: string; updatedAt: string };
const shape = (r: Row): Deck => ({
  id: r.id as string, projectId: r.project_id as string, title: r.title as string, slides: cleanSlides(J(r.slides, [])), author: r.author as string,
  exportDir: (r.export_dir as string) ?? null, exportedAt: (r.exported_at as string) ?? null, createdAt: r.created_at as string, updatedAt: r.updated_at as string,
});
export function get(id: string) {
  const r = db.prepare("select * from decks where id = ?").get(id) as Row | undefined;
  if (!r) throw new ContentError(404, "deck not found");
  return shape(r);
}
export const list = (projectId: string) => (db.prepare("select * from decks where project_id = ? order by created_at").all(projectId) as Row[]).map(shape);

export function create(projectId: string, input: any, by = "bruce") {
  const p = C.get(projectId);
  const id = newId(), t = now();
  const title = String(input?.title ?? "").trim().slice(0, 120) || `${p.code} slides`;
  const slides = cleanSlides(input?.slides);
  db.prepare("insert into decks (id, project_id, title, slides, author, created_at, updated_at) values (?,?,?,?,?,?,?)").run(id, projectId, title, JSON.stringify(slides), by, t, t);
  C.log(by, "deck.create", projectId, `${p.code}: ${by === "bruce" ? "new" : "proposed"} slide deck “${title}” (${slides.length} slides)`);
  return get(id);
}

/** Slides added into an existing deck after position `after` (default: the end). */
export function insert(id: string, slides: Slide[], after?: unknown) {
  const d = get(id);
  const at = typeof after === "number" && after >= 0 ? Math.min(after + 1, d.slides.length) : d.slides.length;
  return update(id, { slides: [...d.slides.slice(0, at), ...slides, ...d.slides.slice(at)] });
}

export function update(id: string, input: any) {
  const d = get(id);
  const title = typeof input?.title === "string" && input.title.trim() ? input.title.trim().slice(0, 120) : d.title;
  const slides = Array.isArray(input?.slides) ? cleanSlides(input.slides) : d.slides;
  db.prepare("update decks set title = ?, slides = ?, updated_at = ? where id = ?").run(title, JSON.stringify(slides), now(), id);
  return get(id);
}

export function remove(id: string, by = "bruce") {
  const d = get(id);
  db.prepare("delete from decks where id = ?").run(id);
  C.log(by, "deck.delete", d.projectId, `deleted slide deck “${d.title}”${d.exportDir ? ` (its export in ${d.exportDir} stays on disk)` : ""}`);
  return { ok: true };
}

// ── Draft from the script ──
const LAYOUT_GUIDE = LAYOUTS.map((l) => `- "${l.id}": ${l.hint}`).join("\n");
const DRAFTER = named(`You turn Bruce's material — his video script, or a file about what he wants to talk about (notes, an old deck) — into a short slide deck he will screen-record himself talking through.
Brand: Bruce Works "Field Manual" — squared away, plain jobsite English. Headlines ALL CAPS, short (2–6 words).
Checklists, not lectures. No emoji. Never use: game-changer, revolutionary, 10x, effortless, magic, synergy, disrupt.
Use ONLY facts in the material; don't invent numbers, clients or results. Slides support the talk — few words on them;
what he says goes in "notes" (2–4 sentences of talking points in his words, taken from the material).
Layouts (pick per slide):
${LAYOUT_GUIDE}
Fields: layout, label (section label like "BLK 1 · THE PROBLEM"), title (headline; wrap the ONE key word or phrase in ==…== to highlight it — at most one per slide),
sub (one bottom line, optional), items (array of {head, text}; cards 2–4, steps/list 3–5, compare exactly 2 with text lines separated by \\n,
proof exactly 3 with heads SITUATION / THE BRIEF / OUTCOME, bars 2–5 with numeric "value" and the one to highlight "hi": true — only with real numbers from the script),
tag (title slide only, like "OP-01 // TOPIC"), ground ("night" default, "bone" for steps/proof), notes.
Start with a "title" slide and end with a clear call to action. 6–12 slides.
Return ONLY JSON: {"title": "deck title", "slides": [ … ]}`);

export async function draftFromScript(projectId: string, input: any, by = "bruce") {
  const p = C.get(projectId);
  const script = F.readScript(C.needFolder(p)).text.trim();
  if (script.replace(/^#.*$/m, "").trim().length < 200) throw new ContentError(400, "the script is too short to draft slides from — write a bit more first");
  return draft(projectId, { via: input?.via, model: input?.model, label: "SCRIPT", text: script, what: "the script" }, by);
}

/** Slides drafted from a file the owner picked (notes on what he wants to talk about, or an old deck's words and notes). */
export async function draftFromText(projectId: string, input: { via?: string; model?: unknown; name: string; text: string; deckId?: string; after?: unknown }, by = "bruce") {
  const d = await draft(projectId, { via: input.via, model: input.model, label: `SOURCE FILE (${input.name}) — ${named("what Bruce wants to talk about; use its facts, not its layout")}`, text: input.text, what: input.name, into: input.deckId, after: input.after }, by);
  return d;
}

async function draft(projectId: string, input: { via?: string; model?: unknown; label: string; text: string; what: string; into?: string; after?: unknown }, by: string) {
  const p = C.get(projectId);
  const via = helperFor(input.via);
  const prompt = `VIDEO: ${p.code} “${p.title}”\n${p.fields.topic ? `TOPIC: ${p.fields.topic}\n` : ""}${p.fields.outcome ? `OUTCOME FOR THE VIEWER: ${p.fields.outcome}\n` : ""}\n${input.label}:\n${input.text.slice(0, 40_000)}`;
  const out = await ask(via, DRAFTER, prompt, { timeoutMs: 300_000, model: input.model });
  const j = parseJsonAnswer(out.text);
  const slides = cleanSlides(j?.slides);
  // the title slide gets the OP tag and the owner in the photo panel unless the draft chose otherwise
  for (const s of slides) if (s.layout === "title") {
    s.tag ||= `${p.code} // ${p.title}`.toUpperCase().slice(0, 60);
    if (STOCK) s.image ??= { src: "/brand/bruce-full.jpg", x: 50, y: 30 };
  }
  if (!slides.length) throw new ContentError(502, `${out.via} didn't return any usable slides — try again or pick another helper`);
  const who = `${out.via}${out.model && out.model !== out.via ? ` (${out.model})` : ""}`;
  const deck = input.into ? insert(input.into, slides, input.after) : create(projectId, { title: String(j?.title ?? "").slice(0, 100) || `${p.code} — draft by ${out.via}`, slides }, out.via);
  C.log(by, "deck.draft", projectId, `${p.code}: ${who} drafted ${slides.length} slides from ${input.what}`);
  return deck;
}

// ── Export: PNGs rendered in the owner's browser, written into the project folder ──
const MARK = ".bwos-deck";
function exportDir(d: Deck) {
  const p = C.get(d.projectId);
  const ref = C.needFolder(p);
  const base = F.fileName(d.title).replace(/[.]+$/, "").slice(0, 50) || "slides";
  const owns = (rel: string) => { const f = F.inProject(ref, `${rel}/${MARK}`); return existsSync(f.abs) && readFileSync(f.abs, "utf8").trim() === d.id; };
  if (d.exportDir && existsSync(F.inProject(ref, d.exportDir).abs) && owns(d.exportDir)) return { ref, rel: d.exportDir };
  // a fresh folder, or one this deck already owns — never write into a folder something else made
  for (let i = 1; i < 50; i++) {
    const rel = `02-creative/slides/${base}${i > 1 ? ` (${i})` : ""}`;
    const f = F.inProject(ref, rel);
    if (!existsSync(f.abs)) {
      mkdirSync(f.abs, { recursive: true });
      writeFileSync(join(f.abs, MARK), d.id);
      db.prepare("update decks set export_dir = ? where id = ?").run(rel, d.id);
      return { ref, rel };
    }
    if (owns(rel)) { db.prepare("update decks set export_dir = ? where id = ?").run(rel, d.id); return { ref, rel }; }
  }
  throw new ContentError(409, "couldn't find a free slides folder");
}

const PNG_MAX = 25 * 1024 * 1024;
async function readPng(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > PNG_MAX) throw new ContentError(413, "slide image too large"); chunks.push(c); }
  const buf = Buffer.concat(chunks);
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) throw new ContentError(400, "that isn't a PNG");
  return buf;
}

/** One slide's PNG → <export dir>/NN.png (atomic replace — these files are this deck's own output). */
export async function putSlidePng(id: string, n: number, req: IncomingMessage) {
  const d = get(id);
  if (!Number.isInteger(n) || n < 1 || n > d.slides.length) throw new ContentError(400, "no such slide");
  const buf = await readPng(req);
  const { ref, rel } = exportDir(d);
  const name = `${String(n).padStart(2, "0")}.png`;
  const f = F.inProject(ref, `${rel}/${name}`);
  const tmp = `${f.abs}.part-${newId()}`;
  writeFileSync(tmp, buf);
  renameSync(tmp, f.abs);
  return { path: `${rel}/${name}`, bytes: buf.length };
}

/** After the PNGs: speaker notes, drop PNGs past the end (the deck got shorter), record it. */
export function finishExport(id: string, by = "bruce") {
  const d = get(id);
  const { ref, rel } = exportDir(d);
  const dir = F.inProject(ref, rel).abs;
  for (const f of readdirSync(dir)) {
    const m = f.match(/^(\d{2,3})\.png$/);
    if (m && parseInt(m[1]) > d.slides.length) unlinkSync(join(dir, f));
  }
  const notes = [`# ${d.title} — speaker notes`, "", ...d.slides.flatMap((s, i) => [`## ${String(i + 1).padStart(2, "0")} · ${(s.title ?? s.layout).replace(/==/g, "").replace(/\n/g, " ")}`, "", s.notes?.trim() || "_(no notes)_", ""])].join("\n");
  writeFileSync(join(dir, "speaker-notes.md"), notes);
  db.prepare("update decks set exported_at = ? where id = ?").run(now(), id);
  const p = C.get(d.projectId);
  C.log(by, "deck.export", d.projectId, `${p.code}: exported “${d.title}” (${d.slides.length} PNGs + speaker notes) to ${rel}/`);
  return { dir: rel, abs: dir, slides: d.slides.length };
}
