// The Security Check as a tool inside a project: the owner names the project's own website and
// presses Run; the score, what passed and what to fix stay with the project; a fix becomes a project task; and, only
// while the owner ticks it under "On the page", the people the project is shared with read the newest result (on the
// share page once they're signed in with the PIN, and in their own ChatGPT or Claude).
//   • Only the owner's own sign-in runs one, and only on the one site named for that project. Nobody it's shared with,
//     no project key and no agent key can start one or change the site.
//   • One at a time on the whole OS, off to the side: the page asks how it's going. The run itself is
//     server/security-check.ts.
//   • Only the newest result and the one before it are kept, in the checker's own words (never text from the site).
import { closeSync, lstatSync, mkdirSync, openSync, unlinkSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { DATA, config } from "./config.ts";
import { ContentError } from "./content-files.ts";
import { log } from "./content.ts";
import * as features from "./features.ts";
import { numberedName } from "./files.ts";
import { readJson, writePrivate } from "./private-json.ts";
import * as collab from "./project-collab.ts";
import { inFolder } from "./project-folder.ts";
import { renderSecurityReport } from "./project-share.ts";
import type { Project } from "./projects.ts";
import { checkSite, siteName } from "./security-check.ts";
import { hung, ShareAway } from "./share-fs.ts";
import { fixWords, scoreWords, type ProjectSecurity, type SecurityChange, type SecurityRun, type SharedSecurity } from "../src/lib/project-security.ts";
import { dayKey } from "../src/lib/when.ts";

const bad = (message: string, code = 400) => new ContentError(code, message);

// data/project-security.json (600): one row a project, by its folder. The server is the only writer.
type Row = { path: string; site: string; latest: SecurityRun | null; before: SecurityRun | null; tasks: Record<string, string>; report: { run: string; path: string } | null; /** a report was saved in Docs, this one or one before it */ saved?: true };
type Store = { v: 1; projects: Row[] };
const FILE = join(DATA, "project-security.json");
/** Private, never opened by a file route (server/index.ts). */
export const STORE_PATHS = [FILE];
let kept: Store | null = null;
function store(): Store {
  if (kept) return kept;
  let s: Store;
  try { s = readJson<Store>(FILE, { v: 1, projects: [] }); } catch { throw bad("The Security Check’s results can’t be read on this OS right now.", 503); }
  if (s?.v !== 1 || !Array.isArray(s.projects)) throw bad("The Security Check’s results can’t be read on this OS right now.", 503);
  return (kept = s);
}
function change<T>(edit: (s: Store) => T): T {
  const next = structuredClone(store()), out = edit(next);
  try { writePrivate(FILE, next); } catch { throw bad("Couldn’t save this change. Try again.", 500); }
  kept = next;
  return out;
}
const rowOf = (p: Pick<Project, "path">, s = store()) => s.projects.find((r) => r.path === p.path) ?? null;
function edit(p: Pick<Project, "path">, set: (row: Row) => void) {
  change((s) => {
    let row = rowOf(p, s);
    if (!row) s.projects.push(row = { path: p.path, site: "", latest: null, before: null, tasks: {}, report: null });
    set(row);
  });
}

// ── What's going on ───────────────────────────────────────
type Going = { path: string; site: string; since: string; stop: AbortController };
let going: Going | null = null;
const failed = new Map<string, { at: string; message: string }>();
// switched off: a check that's out stops, and what it finds is dropped
features.onChange(() => { if (!features.on("securityCheck")) going?.stop.abort(); });
process.once("exit", () => going?.stop.abort());

const RANK = { fail: 0, warn: 1, pass: 2 } as const;
function changeOf(row: Row): SecurityChange | null {
  const { latest, before } = row;
  if (!latest || !before) return null;
  const was = new Map(before.items.map((c) => [c.code, c.status]));
  const moved = (way: 1 | -1) => latest.items.filter((c) => {
    const old = was.get(c.code);
    return old && old !== "unknown" && c.status !== "unknown" && Math.sign(RANK[c.status] - RANK[old]) === way;
  }).map((c) => c.label);
  return { since: before.at, score: before.score, better: moved(1), worse: moved(-1) };
}

export function overview(p: Project): ProjectSecurity {
  const row = rowOf(p), all = new Map(collab.ownerTasks(p).map((t) => [t.id, t]));
  const tasks: ProjectSecurity["tasks"] = {};
  for (const [code, id] of Object.entries(row?.tasks ?? {})) { const t = all.get(id); if (t) tasks[code] = { id, done: t.status === "done" }; }
  return {
    site: row?.site || null, running: going?.path === p.path ? { site: going.site, since: going.since } : null, failed: failed.get(p.path) ?? null,
    latest: row?.latest ?? null, change: row ? changeOf(row) : null, tasks,
    report: row?.report && row.report.run === row.latest?.id ? { path: row.report.path } : null,
    docsOnLink: collab.onShareLink(p, "Docs"), saved: !!row?.saved, reports: features.on("files"),
  };
}
/** What the people a project is shared with may read (only while its owner shows it: server/project-collab.ts). */
export function shared(p: Pick<Project, "path">): SharedSecurity | null {
  const row = rowOf(p);
  if (!row?.latest) return null;
  const { at, site, score, band, items, fixes } = row.latest;
  return { at, site, score, band, items, fixes, change: changeOf(row) };
}
collab.setSecurity({ on: () => features.on("securityCheck"), shared });

// ── What the owner does ───────────────────────────────────
/** Start one. The page asks how it's going; what it finds is kept when it ends. */
export function run(p: Project, input: unknown, by: string): ProjectSecurity {
  const asked = input && typeof input === "object" ? (input as Record<string, unknown>).site : undefined;
  const site = siteName(asked ?? rowOf(p)?.site);
  if (going) throw bad(going.path === p.path ? "A check is already running. It takes up to two minutes." : "A check is running on another project. Try again in a couple of minutes.", 409);
  if (rowOf(p)?.site !== site) edit(p, (row) => { Object.assign(row, { site, latest: null, before: null, tasks: {}, report: null }); });
  const mine: Going = going = { path: p.path, site, since: new Date().toISOString(), stop: new AbortController() };
  failed.delete(p.path);
  log(by, "security.run", p.id, `checking ${site}`);
  void checkSite(site, mine.stop.signal).then((found) => {
    if (!features.on("securityCheck")) return;
    edit(p, (row) => {
      if (row.site !== site) return;
      if (row.latest) row.before = row.latest;
      row.latest = found;
    });
    const words = `${scoreWords(found)}, ${fixWords(found).toLowerCase()}`;
    log(by, "security.done", p.id, `${site}: ${words}`);
    // (the result is saved: a line or a notice about it that can't be is no failed check)
    try { collab.sayToOwner(p, by, `${by} checked ${site}: ${words}`, "security", `Security Check done on ${p.name}`, `${site}: ${words}.`); } catch { /* see above */ }
  }).catch((e: any) => {
    const message = e instanceof ContentError ? e.message : "The check couldn’t finish. Try again.";
    failed.set(p.path, { at: new Date().toISOString(), message });
    log(by, "security.failed", p.id, message.slice(0, 120));
  }).finally(() => { if (going === mine) going = null; });
  return overview(p);
}

const latestOf = (p: Project, id: unknown) => {
  const row = rowOf(p);
  if (!row?.latest) throw bad("Run the Security Check first.", 404);
  if (id !== undefined && id !== row.latest.id) throw bad("There’s a newer check. Look at it again.", 409);
  return { row, latest: row.latest };
};
/** A project task from one fix: what's wrong, what to do, and the line for whoever runs the site. One a fix. On the
 *  share link its words are for people signed in; everyone else sees "A security fix". */
export function makeTask(p: Project, input: unknown, by: string): ProjectSecurity {
  const v = input && typeof input === "object" ? input as Record<string, unknown> : {}, { latest } = latestOf(p, v.run);
  const fix = latest.fixes.find((f) => f.code === v.fix);
  if (!fix) throw bad("That’s not on the list any more. Look at it again.", 404);
  if (overview(p).tasks[fix.code]) return overview(p);
  const task = collab.addTask(p, { title: fix.title, note: [`${fix.wrong} ${fix.do}`, `For whoever runs the site: ${fix.tech}`, `From the Security Check of ${latest.site}.`].join("\n\n") }, by, undefined, undefined, { fromSecurity: true });
  edit(p, (row) => { row.tasks[fix.code] = task.id; });
  return overview(p);
}

/** The newest result as a page of its own in the project's Docs, in the look the project is shared in. Never over a file.
 *  With Docs on the share link the owner says yes to that first (`onLink`): anyone with the link can open what's there. */
export function saveReport(p: Project, input: unknown, by: string): ProjectSecurity {
  if (!features.on("files")) throw bad("Files are turned off on this OS, so a report can’t be saved.", 409);
  const asked = input && typeof input === "object" ? input as Record<string, unknown> : {}, { row, latest } = latestOf(p, asked.run);
  if (row.report?.run === latest.id) return overview(p);
  if (asked.onLink !== true && collab.onShareLink(p, "Docs")) throw bad("This project’s Docs folder is on the share link now, so anyone with the link could open the report. Press Save Report again to choose.", 409);
  if (hung(p.root)) throw new ShareAway();
  const html = renderSecurityReport({ ...shared(p)!, project: p.name, owner: config.instance.owner });
  const base = `${dayKey(latest.at, config.jot.timezone)}_security-check-${latest.site.replaceAll(".", "-")}.html`;
  let name = "";
  try {
    name = inFolder(p, (f) => {
      const docs = f.at("Docs");
      try { mkdirSync(docs); } catch (e: any) { if (e?.code !== "EEXIST") throw e; }
      if (!lstatSync(docs).isDirectory()) throw bad("This project’s Docs folder is a link, so nothing is saved there.", 409);
      for (let n = 1; n <= 50; n++) {
        const tried = n === 1 ? base : numberedName(base, n), at = f.at(join("Docs", tried));
        let fd: number;
        try { fd = openSync(at, "wx", 0o644); } catch (e: any) { if (e?.code === "EEXIST") continue; throw e; }
        // (made here, so it's this one's to take off again)
        try { writeFileSync(fd, html); return tried; } catch (e) { try { unlinkSync(at); } catch { /* gone already */ } throw e; } finally { closeSync(fd); }
      }
      throw bad("There are too many reports from today already.", 409);
    });
  } catch (e) {
    if (e instanceof ContentError || e instanceof ShareAway) throw e;
    throw bad("The report couldn’t be saved: the project’s folder isn’t reachable right now.", 503);
  }
  const path = `Docs/${name}`;
  edit(p, (r) => { r.report = { run: latest.id, path }; r.saved = true; });
  collab.shelfLine(p, by, `${by} saved the Security Check report “${name}”`);
  return overview(p);
}

type Kit = {
  on: (method: string, path: string, h: (req: IncomingMessage, res: ServerResponse, url: URL, params: string[]) => void | Promise<void>) => void;
  json: (res: ServerResponse, code: number, value: unknown) => void;
  body: (req: IncomingMessage, max?: number) => Promise<any>;
};
/** The owner's own sign-in only: never an agent key, a project key, a viewer or a family sign-in. */
export function registerOwner({ on, json, body }: Kit, ownerOf: (req: IncomingMessage) => string | null) {
  const route = (method: string, suffix: string, act: (p: Project, input: unknown, by: string) => unknown) =>
    on(method, `/os/api/projects/:project/security${suffix}`, async (req, res, _url, [project]) => {
      const by = ownerOf(req);
      if (by === null) throw bad("Only the owner can use the Security Check here.", 403);
      const input = method === "POST" ? await body(req, 4_000) : undefined;
      // (switched off while this was on its way in)
      if (!features.on("securityCheck")) throw bad(features.FEATURE_OFF, 404);
      const p = collab.projectFor(project);
      collab.sameProject(p, input);
      res.setHeader("cache-control", "no-store");
      json(res, 200, act(p, input, by));
    });
  route("GET", "", (p) => overview(p));
  route("POST", "/run", run);
  route("POST", "/task", makeTask);
  route("POST", "/report", saveReport);
}
