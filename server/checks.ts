// Project checklists are stored locally. Each read/modify/write is synchronous within the OS process.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Author } from "../src/lib/project-collab.ts";
import { CHECK_NOTE_MAX, summarizeCheckRun, type CheckItem, type CheckList, type CheckRun } from "../src/lib/checks.ts";
import { leastTrusted, projectSource } from "./project-source.ts";
import { DATA, config } from "./config.ts";
import { ContentError } from "./content-files.ts";
import { absent, find, ID, resolveRef, type Project } from "./projects.ts";

const FILE = join(DATA, "project-checks.json");
const MAX_ITEMS = 200;
export const MAX_BODY = 1_000_000;
const bad = (message: string, code = 400) => new ContentError(code, message);

type StoredRun = CheckRun & { projectPath?: string };
const publicRun = ({ projectPath: _path, ...run }: StoredRun): CheckRun => run;
const previousWriter = (run: CheckRun) => run.changed
  ? leastTrusted(projectSource(run.changed), run.priorSource) : run.priorSource;
const belongsTo = (run: StoredRun, p: Project) =>
  run.projectPath ? run.projectPath === p.path : run.project === p.id;

function readRuns(): StoredRun[] {
  try {
    const runs = JSON.parse(readFileSync(FILE, "utf8"));
    if (Array.isArray(runs)) return runs;
  } catch (e: any) {
    if (e?.code === "ENOENT") return [];
  }
  throw bad("Couldn’t read your build checks.", 500);
}

function saveRuns(runs: StoredRun[]) {
  const temp = `${FILE}.${randomUUID()}.tmp`;
  try {
    mkdirSync(DATA, { recursive: true });
    writeFileSync(temp, JSON.stringify(runs, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(temp, FILE);
  } catch {
    try { rmSync(temp, { force: true }); } catch { /* keep the original save error */ }
    throw bad("Couldn’t save your build checks.", 500);
  }
}

function record(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw bad("Send the build or check details as an object.");
  return value as Record<string, unknown>;
}

function text(value: unknown, label: string, max: number, required = false, multiline = false) {
  if (value === undefined && !required) return "";
  if (typeof value !== "string") throw bad(`${label} must be text.`);
  const cleaned = value.replace(/\r\n?/g, "\n").replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, "").trim();
  const result = multiline ? cleaned : cleaned.replace(/\n/g, " ");
  if (required && !result) throw bad(`${label} is required.`);
  if (result.length > max) throw bad(`${label} can be up to ${max} characters.`);
  return result;
}

function checkId(value: unknown, label: string) {
  if (typeof value !== "string" || !ID.test(value)) throw bad(`${label} must be 1 to 64 characters, starting with a lowercase letter or number and using only lowercase letters, numbers or hyphens.`);
  return value;
}

function flag(value: unknown, label: string) {
  if (value !== undefined && typeof value !== "boolean") throw bad(`${label} must be true or false.`);
  return value;
}

function projectRef(value: unknown, runs: CheckRun[]) {
  const ref = text(value, "Project", 240, true);
  // The ID on a saved checklist can still be used when its project folder is offline.
  const id = ref.toLowerCase();
  if (runs.some((run) => run.project === id)) return id;
  const project = resolveRef(ref);
  if (!project) throw absent(ref) ?? bad("That project couldn’t be found.", 404);
  return project.id;
}

function runNotes(value: unknown) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 30) throw bad("Send up to 30 build notes as a list.");
  return value.map((note) => text(note, "Build note", 1_000, true, true));
}

function itemDefinitions(value: unknown) {
  if (!Array.isArray(value) || !value.length || value.length > MAX_ITEMS) throw bad(`A build needs 1 to ${MAX_ITEMS} checks.`);
  const ids = new Set<string>();
  return value.map((input) => {
    const item = record(input);
    const id = checkId(item.id, "Check ID");
    if (ids.has(id)) throw bad("Each check must have its own ID.");
    ids.add(id);
    const mustPass = flag(item.mustPass, "Must pass"), optional = flag(item.optional, "Optional");
    if (mustPass && optional) throw bad("Choose either Must pass or Optional for a check.");
    return {
      id, group: text(item.group, "Group", 100) || "General", title: text(item.title, "Check title", 180, true),
      doText: text(item.doText, "Do", 1_000, false, true) || undefined, seeText: text(item.seeText, "See", 1_000, false, true) || undefined,
      mustPass, optional,
    };
  });
}

function findRun(runs: StoredRun[], id: string) {
  checkId(id, "Build checklist ID");
  const run = runs.find((r) => r.id === id);
  if (!run) throw bad("That build checklist couldn’t be found.", 404);
  return run;
}

export function list(query: URLSearchParams, defaultStatus: "all" | "open"): CheckList {
  let runs = readRuns();
  const filter = query.get("project");
  if (filter !== null) {
    const project = projectRef(filter, runs);
    runs = runs.filter((run) => run.project === project);
  }
  const status = query.get("status") ?? defaultStatus;
  if (status !== "all" && status !== "open" && status !== "archived") throw bad("Choose open, archived or all build checklists.");
  const open = runs.filter((run) => run.status === "open").length;
  return {
    counts: { total: runs.length, open, archived: runs.length - open },
    runs: runs.filter((run) => status === "all" || run.status === status)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((run) => ({ ...publicRun(run), counts: summarizeCheckRun(run) })),
  };
}

export const get = (id: string) => publicRun(findRun(readRuns(), id));

// Adopt existing checklists by their OS project IDs when sharing is first configured. Store the
// folder too, so a later slug collision cannot move a checklist onto another project's bridge.
export function bindLegacyRuns() {
  const runs = readRuns();
  let changed = false;
  for (const run of runs) {
    if (run.projectPath) continue;
    const project = find(run.project);
    if (project) {
      run.projectPath = project.path;
      changed = true;
    }
  }
  if (changed) saveRuns(runs);
}

export function scopedRuns(project: Project, includeUnbound = false) {
  return readRuns().filter((run) => run.projectPath === project.path || (includeUnbound && !run.projectPath && run.project === project.id))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map((run) => ({ ...publicRun(run), project: project.id }));
}

/** Pushing edits keeps the run's archive status. Even an omitted check stays if the owner has edited it. */
/** `author`: who sent it and with what (server/project-collab.ts authorOf). The first sender stays the author; each
 *  revision is the latest `changed`. */
export function push(input: unknown, by: string, scope?: Project, author?: Author): CheckRun {
  const data = record(input), runs = readRuns();
  const id = data.id === undefined ? undefined : checkId(data.id, "Build checklist ID");
  const project = scope?.id ?? projectRef(data.project, runs);
  const folder = scope ?? find(project);
  const title = text(data.title, "Build checklist title", 180, true);
  const build = text(data.build, "Build", 100);
  const summary = text(data.summary, "What changed", 4_000, false, true);
  const notes = runNotes(data.notes);
  const definitions = itemDefinitions(data.items);
  const matches = id ? runs.filter((run) => run.id === id) : build ? runs.filter((run) => (scope ? run.projectPath === scope.path : folder ? belongsTo(run, folder) : run.project === project) && run.build === build) : [];
  if (matches.length > 1) throw bad("More than one checklist uses that build. Choose a checklist by ID.", 409);
  const old = matches[0];
  if (scope && id && (!old || old.projectPath !== scope.path)) throw bad("That build checklist couldn’t be found.", 404);
  if (old && (folder ? !belongsTo(old, folder) : old.project !== project)) {
    throw bad("That build checklist belongs to another project.", 409);
  }
  const previous = new Map(old?.items.map((item) => [item.id, item]));
  const items: CheckItem[] = definitions.map((definition) => {
    const saved = previous.get(definition.id);
    previous.delete(definition.id);
    return { ...definition, state: saved?.state ?? "", note: saved?.note ?? "", updatedAt: saved?.updatedAt ?? null, updatedBy: saved?.updatedBy ?? null };
  });
  items.push(...[...previous.values()].filter((item) => item.updatedAt !== null));
  if (items.length > MAX_ITEMS) throw bad(`Keep the checklist to ${MAX_ITEMS} checks, including checks already reviewed.`, 409);
  const at = new Date().toISOString();
  const priorSource = old && previousWriter(old);
  const run: StoredRun = {
    projectPath: old?.projectPath ?? folder?.path,
    id: old?.id ?? id ?? randomUUID(), project, title, build, summary, notes, items,
    status: old?.status ?? "open", createdBy: old?.createdBy ?? by, createdAt: old?.createdAt ?? at, updatedBy: by, updatedAt: at,
    ...(old ? old.author && { author: old.author } : author && { author }),
    ...(author && { changed: author }),
    ...(priorSource && { priorSource }),
  };
  saveRuns([run, ...runs.filter((r) => r.id !== run.id)]);
  return publicRun(run);
}

export function updateItem(id: string, itemId: string, input: unknown) {
  const data = record(input), runs = readRuns(), run = findRun(runs, id);
  const item = run.items.find((item) => item.id === checkId(itemId, "Check ID"));
  if (!item) throw bad("That check couldn’t be found.", 404);
  if (!("state" in data) && !("note" in data)) throw bad("Send a result or a note to save.");
  if ("state" in data) {
    if (data.state !== "" && data.state !== "pass" && data.state !== "fail") throw bad("Choose Pass, Fail or clear the result.");
    item.state = data.state;
  }
  if ("note" in data) item.note = text(data.note, "Check note", CHECK_NOTE_MAX, false, true);
  item.updatedAt = run.updatedAt = new Date().toISOString();
  item.updatedBy = run.updatedBy = "owner";
  run.priorSource = previousWriter(run);
  run.changed = { person: config.instance.owner, via: "owner", at: run.updatedAt, agent: null, app: null, model: null, effort: null };
  saveRuns(runs);
  return publicRun(run);
}

export function update(id: string, input: unknown) {
  const { status } = record(input), runs = readRuns(), run = findRun(runs, id);
  if (status !== "open" && status !== "archived") throw bad("Choose open or archived.");
  run.status = status;
  run.updatedAt = new Date().toISOString();
  run.updatedBy = "owner";
  saveRuns(runs);
  return publicRun(run);
}

export function remove(id: string) {
  const runs = readRuns(), run = findRun(runs, id);
  saveRuns(runs.filter((r) => r !== run));
  return { ok: true };
}
