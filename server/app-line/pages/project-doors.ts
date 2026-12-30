// The work inside a local project's phone page. Each mutation calls the same module as the web Projects view.
import { fstatSync } from "node:fs";
import { basename, join } from "node:path";
import * as checks from "../../checks.ts";
import * as builds from "../../project-builds.ts";
import * as collab from "../../project-collab.ts";
import * as shelf from "../../project-shelf.ts";
import * as notify from "../../notify.ts";
import * as projectNote from "../../project-note.ts";
import * as projectGive from "../../project-give.ts";
import * as projectSecurity from "../../project-security.ts";
import { giveLive, giveNames, giveWords, type GiveAgent, type TaskGive } from "../../../src/lib/task-gives.ts";
import type { ProjectTask } from "../../../src/lib/project-collab.ts";
import { idOf, roster } from "../talks.ts";
import { config } from "../../config.ts";
import { projectRef, type Project } from "../../projects.ts";
import { CHECK_NOTE_MAX, summarizeCheckRun, type CheckItem } from "../../../src/lib/checks.ts";
import { noCodes, paragraphs } from "../../../src/lib/last-words.ts";
import { NOTIFY_MODE_LABELS, PORTAL_STAGES, SIGNOFF_LABELS, STAGE_LABELS, TASK_LABELS, TASK_STATUSES, WAITING_LABELS, type ProjectPortal, type ProjectStage } from "../../../src/lib/project-collab.ts";
import { BUILDS_FOLDER, type BuildView } from "../../../src/lib/project-builds.ts";
import { PLACE_LABEL } from "../../../src/lib/project-shelf.ts";
import { SECURITY_SCOPE, STATUS_WORDS, byGroup, changeWords, fixBy, fixWords, gainWords, scoreWords } from "../../../src/lib/project-security.ts";
import { decideProjectFact, projectReadings, readingNow, retryProjectReading } from "../project-read.ts";
import { fileIdentity, fenceOf } from "../fence.ts";
import { projectFolderPath } from "../project-upload.ts";
import { projectTitle } from "../phone-words.ts";
import { buttons, cut, doc, fail, fields, grouped, lookup, pathTo, row, say, section, slice, stamped, text, to, words, type PageAct, type PageAction, type PageBlock, type PageCtx, type PageDef } from "./kit.ts";

const caption = (p: Project) => cut(projectTitle(p.name), 60);
const path = (p: Project, ...parts: string[]) => pathTo("p", p.id, ...parts);
const open = (p: Project, ...parts: string[]) => to.path(path(p, ...parts));
const noPage = () => fail("not-found", "That page is no longer there. Go back and open it again.");
const owner = () => config.instance.owner;
const sender = () => ({ by: owner(), author: collab.authorOf(undefined, { person: owner(), via: "owner" }) });
const ask = (p: Project, id: string, label: string, hint: string, ownerOnly = false): PageAction =>
  ({ id: stamped(id, projectRef(p.path)), label, ask: { hint }, ...(ownerOnly ? { owner: true } : {}) });
const input = (act: PageAct, max: number, hint: string) => {
  if (!act.text?.trim()) fail("failed", hint);
  return words(act.text, max, hint);
};
const taskCount = (all: ProjectTask[]) => all.filter(({ status }) => status !== "done").length;
const checkState = { "": "Left", pass: "Pass", fail: "Fail" };
const checkCounts = (run: ReturnType<typeof checks.get>) => {
  const { passed, total, failed, left } = summarizeCheckRun(run);
  return [`${passed} of ${total} passed`, failed ? `${failed} failed` : "", left ? `${left} left` : ""].filter(Boolean).join(" · ");
};
const runOf = (p: Project, id: string) => lookup(checks.scopedRuns(p).find((r) => r.id === id), "That build checklist is no longer here.");
function stageAction(p: Project, stage: ProjectStage | null): PageAction {
  return { id: stamped("move_stage", p.path, stage?.updatedAt ?? "", stage?.stage ?? "", stage?.line ?? ""), label: "Move the stage", owner: true,
    choose: { options: PORTAL_STAGES.map((value) => ({ value, label: STAGE_LABELS[value] })), value: stage?.stage } };
}

function progress(p: Project, stage: ProjectStage | null): PageBlock {
  const index = stage ? PORTAL_STAGES.indexOf(stage.stage) : -1;
  return { kind: "steps", say: stage?.line || undefined, act: stageAction(p, stage).id,
    items: PORTAL_STAGES.map((key, i) => ({ label: STAGE_LABELS[key], state: i < index ? "done" : i === index ? "now" : "next" })) };
}

/** A part of the running note as plain words for the project's page: no marks, no ask's number, and a file by its name
 *  alone, never its folders (they're written for agents; the full note keeps them). */
function excerpt(note: string, id: "Now" | "Next") {
  const lines = note.split(/\r?\n/);
  const at = lines.findIndex((line) => line.trim() === `## ${id}`);
  if (at < 0) return "";
  const end = lines.findIndex((line, i) => i > at && /^#{1,2}\s/.test(line));
  const part = lines.slice(at + 1, end < 0 ? undefined : end).join("\n").replace(/`(?:~|\.{0,2})?\/?(?:[^`\n/]+\/)+([^`\n/]+)\/?`/g, "`$1`");
  return cut(paragraphs(noCodes(part)).join(" "), 240);
}

async function leftOff(p: Project, ctx: PageCtx) {
  if (!ctx.on("files")) return null;
  const dir = await projectFolderPath(p, []);
  const fence = dir && await fenceOf(p.path, "projects");
  if (!fence || fence.real !== dir || !(await fence.file(join(p.path, projectNote.NOTE_NAME)))) return null;
  ctx.requireOnPull("files");
  const note = projectNote.readNote(p);
  return note.state === "ok" ? note : null;
}

const factId = (row: string, p: Project, ctx: PageCtx, text: string, source: string) =>
  stamped("fact_add", p.path, ctx.device, row, text, source);

function factOf(p: Project, row: string) {
  const [id, index] = row.split(":"), reading = projectReadings(p).find((item) => item.id === id);
  const fact = reading?.facts?.[Number(index)];
  return lookup(reading && fact && !fact.decided ? { fact, reading } : null, "That suggested fact is no longer waiting.");
}

function readIssues(p: Project) {
  return projectReadings(p).flatMap((reading) => {
    const source = cut(basename(reading.rel), 90);
    if (reading.state !== "done") {
      const working = readingNow(p, reading);
      return [{ at: reading.at, block: row(source, {
        id: reading.id, sub: working ? "Reading it now" : "The note is still waiting", tone: working ? "quiet" : "alert",
        actions: working ? undefined : [{ id: "reading_retry", label: "Try reading again", owner: true }],
      }) }];
    }
    return (reading.facts ?? []).flatMap((fact, at) => fact.decided ? [] : [{ at: reading.at, block: row(cut(fact.text, 200), {
      id: `${reading.id}:${at}`, sub: `Suggested fact · ${source}`, lines: 5,
      open: open(p, "fact", `${reading.id}:${at}`),
      actions: [{ id: "fact_skip", label: "Skip", owner: true }],
    }) }]);
  });
}

export async function projectTop(p: Project, ctx: PageCtx) {
  const portal = collab.portalOf(p), log = collab.ownerLog(p), runs = checks.scopedRuns(p).filter((run) => run.status === "open");
  const tasks = collab.ownerTasks(p), note = await leftOff(p, ctx);
  const pending = portal.waiting.filter((item) => !item.suggested && item.status !== "done").length;
  const issues = [
    ...runs.flatMap((run) => run.items.filter((item) => item.state !== "pass").map((item) => ({
      at: item.updatedAt ?? run.createdAt, title: item.title, status: checkState[item.state],
      open: open(p, "checks", run.id),
    }))),
    ...portal.signoffs.filter((item) => item.status === "changes" && !item.archivedAt).map((item) => ({
      at: item.decidedAt ?? item.createdAt, title: item.title, status: "Needs changes", open: open(p, "portal"),
    })),
    ...tasks.filter((t) => t.status !== "done").flatMap((t) => waitingPokes(t).map((poke) => ({
      at: poke.at, title: t.title, status: poke.words, open: open(p, "tasks"),
    }))),
    ...log.pings.filter((ping) => ping.via !== "owner").map((ping) => ({
      at: ping.createdAt, title: ping.message, status: `Ping from ${ping.by}`, open: open(p, "activity", "pings"),
    })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  const readingsOn = ctx.on("files") && !!await projectFolderPath(p, []);
  if (readingsOn) ctx.requireOnPull("files");
  const read = readingsOn ? readIssues(p) : [];
  const allIssues = [...issues.map((issue) => ({ at: issue.at, block: row(cut(issue.title, 110), {
    sub: `${cut(issue.status, 80)} · ${say.lately(issue.at)}`, tone: "alert", open: issue.open,
  }) })), ...read].sort((a, b) => b.at.localeCompare(a.at));
  // Make the older suggestions reachable even when many recent checks are waiting ahead of them.
  const visible = slice(allIssues, ctx.cursor, 12);
  const recent = visible.rows.map(({ block }) => block);
  const now = note ? excerpt(note.text, "Now") : "", next = note ? excerpt(note.text, "Next") : "";
  const n = taskCount(tasks);
  const blocks: (PageBlock | null)[] = [
    progress(p, portal.stage),
    section("Needs You", allIssues.length, allIssues.length > 0),
    ...(recent.length ? recent : [text("Nothing needs you right now.", "quiet")]),
    section("Where we left off"),
    now ? text(`Now · ${now}`) : null,
    next ? text(`Next · ${next}`) : null,
    note ? row("Read the full note", { open: open(p, "left-off") }) : text("No handoff note yet.", "quiet"),
    { kind: "doors", items: [
      { id: "tasks", label: "Tasks", count: String(n), open: open(p, "tasks") },
      { id: "checks", label: "Checks", count: String(runs.length), open: open(p, "checks") },
      { id: "shelf", label: "Shelf", count: String(shelf.postedOf(p).length), open: open(p, "shelf") },
      { id: "portal", label: "Client Portal", count: String(pending), open: open(p, "portal") },
      { id: "log", label: "Log", count: String(log.links.length + log.decisions.filter((d) => !d.archivedAt).length), open: open(p, "log") },
      { id: "activity", label: "Activity", count: String(log.activity.length), open: open(p, "activity") },
    ] },
    ctx.on("securityCheck") ? row("Security Check", { sub: securityWords(p), open: open(p, "security") }) : null,
  ];
  return { blocks: ctx.cursor ? recent : blocks, openTasks: n, actions: [stageAction(p, portal.stage)], next: visible.next, reading: ctx.on("files") && projectReadings(p).some((job) => readingNow(p, job)) };
}

type Shown = Pick<ProjectTask, "id" | "title" | "note" | "updatedAt">;
const giveId = (task: Shown, agents: GiveAgent[]) => stamped("task_give", task.id, task.updatedAt, task.title, task.note, ...agents.map((a) => a.id));
/** Give to Agent on a task's row: one agent asks first (a press starts it), several are a pick. The id carries the task as
 *  the page showed it, so a press on older words is refused as out of date. */
export function giveActions(task: Shown & Pick<ProjectTask, "status" | "given" | "hidden">, agents: GiveAgent[], held: string | null, ctx: PageCtx): PageAction[] {
  const given = task.given, id = giveId(task, agents);
  if (given?.state === "queued") return [{ id: `task_take_back~${given.id}`, label: "Take back" }];
  if (task.status === "done" || task.hidden || giveLive(given) || (given?.state === "done" && task.status === "claimed") || !agents.length) return [];
  if (agents.length > 1) return ctx.can("choose") ? [{ id, label: "Give to…", choose: { options: agents.map((a) => ({ value: a.id, label: cut(a.name, 40) })) } }] : [];
  const name = cut(agents[0].name, 40);
  return [{ id, label: `Give to ${name}`, confirm: `${held ? `${cut(held, 40)} has this one right now. ` : ""}Give it to ${name}? The work starts now.` }];
}
/** What a press on Give says: the agent (the one there is, or the one chosen), and the task as the button had it, checked
 *  once more against the task that's really handed over. */
export function givePress(act: PageAct) {
  const agents = projectGive.agents();
  return { agent: agents.length === 1 ? undefined : act.text, seen: (task: Shown) => giveId(task, agents) === act.id };
}
/** The give a Take back was drawn for. */
export const takeBackOf = (act: PageAct) => act.id.split("~")[1];
const waitingPokes = (task: ProjectTask) => (task.pokes ?? []).filter((poke) => !poke.seen);
const pokesId = (pokes: { id: string }[]) => stamped("poke_seen", ...pokes.map((poke) => poke.id));
/** The chat a given task is being done in, when this phone can open it. */
export const giveOpen = (given: TaskGive | undefined) =>
  given?.session && roster().some((agent) => agent.id === given.profile) ? to.talk(idOf(given.profile, given.session)) : undefined;

/** Whether a task's row says all of it: what an agent is given is what the owner could read when they pressed. A row shows
 *  two short lines; anything longer has a page of its own, with the buttons on it. */
export const fitsRow = (task: Pick<ProjectTask, "title" | "note">) => !task.note.trim() && task.title.length <= 60 && !task.title.includes("\n");
/** Every word of a task, and its buttons (pressed on the task's own page: `taskOf`). */
export function wholeTask({ title, note, given }: Pick<ProjectTask, "title" | "note" | "given">, actions: PageAction[], ...facts: Parameters<typeof fields>) {
  const chat = giveOpen(given);
  return [
    text(title), note.trim() ? text(note.trim()) : null, fields(...facts),
    given ? row(giveWords(given), { sub: chat ? "Open the chat" : undefined, open: chat, tone: given.state === "needs" ? "alert" : undefined }) : null,
    buttons(...actions),
  ];
}
/** The task a button is for: the one on its row, or the one whose own page it's on. */
export const taskOf = (ctx: PageCtx, act: PageAct) => act.row ?? (ctx.parts[2] === "tasks" ? ctx.parts[3] : undefined) ?? "";
/** What the owner can press on one of this OS's own tasks. */
function taskActions(t: ProjectTask, agents: GiveAgent[], ctx: PageCtx, give: boolean): PageAction[] {
  const pokes = t.status === "done" ? [] : waitingPokes(t);
  return [
    ...(give || t.given?.state === "queued" ? giveActions(t, agents, t.status === "claimed" ? t.assignee : null, ctx) : []),
    ...(pokes.length ? [{ id: pokesId(pokes), label: "Got it" }] : []),
    ...(t.status === "open" ? [{ id: "task_claim", label: "Claim" }] : []),
  ];
}
function taskPage(p: Project, id: string, ctx: PageCtx) {
  const t = lookup(collab.ownerTasks(p).find((task) => task.id === id), "That task is no longer here.");
  const pokes = t.status === "done" ? [] : waitingPokes(t);
  return doc("Project Task", [
    ...pokes.map((poke) => row(cut(poke.words, 90), { sub: cut(poke.message, 300) || undefined, lines: 8, lead: { dot: "alert" } })),
    ...wholeTask(t, taskActions(t, ctx.on("crew") ? projectGive.agents() : [], ctx, true),
      { label: "Status", value: TASK_LABELS[t.status] }, { label: "Who has it", value: t.assignee ? cut(t.assignee, 60) : "" }, { label: "Priority", value: t.priority === "high" ? "High" : "" }),
  ], { sub: caption(p) });
}

function tasksPage(p: Project, ctx: PageCtx) {
  const agents = ctx.on("crew") ? projectGive.agents() : [];
  const all = collab.ownerTasks(p).sort((a, b) => TASK_STATUSES.indexOf(a.status) - TASK_STATUSES.indexOf(b.status)
    || Number(b.priority === "high") - Number(a.priority === "high") || b.updatedAt.localeCompare(a.updatedAt));
  const { blocks, next } = grouped(all, ctx.cursor, (t) => ({ key: t.status, label: TASK_LABELS[t.status] }), (t) => {
    const pokes = t.status === "done" ? [] : waitingPokes(t), whole = fitsRow(t), actions = taskActions(t, agents, ctx, whole);
    return row(cut(t.title, 110), { id: t.id, lead: { check: t.status === "done", act: "task_tick" }, open: whole ? giveOpen(t.given) : open(p, "tasks", t.id),
      sub: [t.given ? giveWords(t.given) : "", ...pokes.map((poke) => cut([poke.words, poke.message].filter(Boolean).join(": "), 160)),
        t.priority === "high" ? "High priority" : "", t.assignee && !giveNames(t.given, t.assignee) ? cut(t.assignee, 60) : "", cut(t.note, 200)].filter(Boolean).join(" · "),
      tone: t.status === "done" ? "quiet" : t.given?.state === "needs" ? "alert" : undefined, actions: actions.length ? actions : undefined });
  });
  return doc("Project Tasks", blocks, { sub: caption(p), empty: "No project tasks yet.", next,
    actions: [ask(p, "task_add", "Add a task", "What needs doing?")] });
}

function checksPage(p: Project, ctx: PageCtx) {
  const all = checks.scopedRuns(p).sort((a, b) => Number(a.status === "archived") - Number(b.status === "archived"));
  const { blocks, next } = grouped(all, ctx.cursor, (r) => ({ key: r.status, label: r.status === "archived" ? "Archived" : "Open" }), (r) =>
    row(cut(r.title, 120), { sub: cut(r.build, 80), value: checkCounts(r), open: open(p, "checks", r.id) }));
  return doc("Build Checks", blocks, { sub: caption(p), empty: "No build checks yet.", next });
}

function checkRow(item: CheckItem, archived: boolean) {
  const actions: PageAction[] = archived ? [] : [
    { id: "pass", label: "Pass" }, { id: "fail", label: "Fail", ask: { hint: "What went wrong?" } },
    { id: "note", label: "Note", ask: { hint: "What should the team know?" } },
  ];
  return { kind: "check", id: item.id, title: cut(item.title, 120), state: item.state || "left",
    do: item.doText ? cut(item.doText, 500) : undefined, see: item.seeText ? cut(item.seeText, 500) : undefined,
    must: item.mustPass, note: item.note ? cut(item.note, 500) : undefined, actions } satisfies PageBlock;
}

function checkPage(p: Project, id: string, ctx: PageCtx) {
  const run = runOf(p, id);
  const { blocks, next } = grouped(run.items, ctx.cursor, (item) => ({ key: item.group, label: cut(item.group, 80) || "Checks" }),
    (item) => checkRow(item, run.status === "archived"), 30);
  return doc(cut(run.title, 100), [
    !ctx.cursor ? text(checkCounts(run)) : null,
    !ctx.cursor && run.summary ? text(cut(run.summary, 800)) : null,
    ...blocks,
  ], { sub: caption(p), next });
}

async function phoneBuilds(p: Project, ctx: PageCtx) {
  const dir = ctx.on("files") ? await projectFolderPath(p, [BUILDS_FOLDER]) : null;
  const view = await ctx.read((work) => builds.viewOf(p, false, work.step, !!dir));
  return { view, dir };
}

async function buildsPage(p: Project, ctx: PageCtx) {
  const { view, dir } = await phoneBuilds(p, ctx);
  const latest = new Set(["ios", "android"].map((platform) => view.builds.find((b) => b.platform === platform && !b.found)?.id));
  const group = (id: string, found: boolean) => found ? "New in Folder" : latest.has(id) ? "Latest" : "Older";
  const order = ["Latest", "Older", "New in Folder"];
  const sorted = view.builds.sort((a, b) => order.indexOf(group(a.id, a.found)) - order.indexOf(group(b.id, b.found)));
  const { rows, next } = slice(sorted, ctx.cursor, 30);
  const origin = dir && ctx.platform === "android" && ctx.can("buildcard") ? collab.phoneBuildOrigin(p) : null;
  const rendered = await Promise.all(rows.map(async (b) => {
    const file = b.file && b.download && ctx.on("files") ? await ctx.ref.file(join(p.path, BUILDS_FOLDER, b.file), "projects", caption(p)) : null;
    if (file) ctx.requireOnPull("files");
    if (b.found && !file) return null;
    const openFile = file && origin && b.platform === "android" ? ctx.ref.projectFileOpener?.(file) : null;
    const url = b.testflight ?? (openFile && origin ? await builds.phoneInstallUrl(origin, ctx.device, openFile, ctx.signal) : null);
    return { kind: "build", id: b.id, platform: b.platform, version: cut(b.label, 80), sub: say.day(b.date), say: cut(b.notes, 500) || undefined,
      latest: latest.has(b.id), open: url ? to.url(url) : undefined, file: file ?? undefined,
      share: b.found || (!b.shared && b.platform === "android" && !file) ? undefined : { on: b.shared, act: buildShareAction(p, b), owner: true } } satisfies PageBlock;
  }));
  let previous = "";
  const blocks = rendered.flatMap((b) => {
    if (!b) return [];
    const label = group(b.id, sorted.find((item) => item.id === b.id)!.found);
    if (label === previous) return [b];
    previous = label;
    return [section(label), b];
  });
  if (dir) ctx.requireOnPull("files");
  return doc("App Builds", blocks, { sub: caption(p), empty: "No app builds yet.", next });
}

const buildShareAction = (p: Project, b: BuildView) => stamped("build_share", p.path, b.id, builds.buildShareVersion(b));

function postedPage(p: Project, ctx: PageCtx) {
  const { rows, next } = slice(shelf.postedOf(p), ctx.cursor, 40);
  return doc("Posted", rows.map((entry) => row(cut(entry.what, 100), {
    sub: [PLACE_LABEL[entry.where], say.day(entry.date), cut(entry.note, 160)].filter(Boolean).join(" · "),
    open: entry.url ? to.url(entry.url) : undefined,
  })), { sub: caption(p), empty: "Nothing posted yet.", next });
}

function logPage(p: Project, ctx: PageCtx) {
  const { links, decisions } = collab.ownerLog(p);
  const { blocks, next } = grouped([
    ...links.map((link) => ({ label: "Pinned Links", item: row(cut(link.title, 100), { sub: cut(link.note, 160), open: to.url(link.url) }) })),
    ...decisions.filter((d) => !d.archivedAt).map((d) => ({ label: "Decisions", item: row(cut(d.title, 100), {
      sub: [say.lately(d.createdAt), cut(d.rationale, 160)].filter(Boolean).join(" · "),
    }) })),
  ], ctx.cursor, ({ label }) => ({ key: label, label }), ({ item }) => item);
  return doc("Project Log", blocks, { sub: caption(p), empty: "No pinned links or decisions yet.", next, actions: [
    ask(p, "log_link", "Pin a link", "Paste an https link"), ask(p, "log_decision", "Add a decision", "What did you decide?"),
  ] });
}

const FILTERS = [["", "All"], ["pings", "Pings"], ["major", "Major"]] as const;
function activityPage(p: Project, filter: string, ctx: PageCtx) {
  if (!FILTERS.some(([id]) => id === filter)) return noPage();
  const { activity, pings } = collab.ownerLog(p);
  const fromPing = pings.map((ping) => ({ title: ping.message, at: ping.createdAt, by: ping.by, url: ping.url }));
  const fromActivity = activity.filter((event) => !event.ping && event.kind !== "ping" && (filter !== "major" || event.kind === "major"))
    .map((event) => ({ title: event.text, at: event.at, by: "", url: null }));
  const all = (filter === "pings" ? fromPing : filter === "major" ? fromActivity : [...fromActivity, ...fromPing]).sort((a, b) => b.at.localeCompare(a.at));
  const { rows, next } = slice(all, ctx.cursor);
  return doc("Activity", [ctx.on("notifications") ? alertsRow(p) : null, ...rows.map((event) => row(cut(event.title, 140), {
    sub: [cut(event.by, 60), say.lately(event.at)].filter(Boolean).join(" · "), open: event.url ? to.url(event.url) : undefined,
  }))], { sub: caption(p), empty: "Nothing here yet.", next,
    tabs: FILTERS.map(([id, label]) => ({ label, path: id ? path(p, "activity", id) : path(p, "activity"), on: id === filter })),
    actions: [ask(p, "ping_all", "Ping everyone", "What should everyone know?", true)],
  });
}

const ALERTS = [["pings", "Pings & major"], ["all", "All"], ["off", "Off"], ["default", "Use OS setting"]] as const;
function alertsRow(p: Project) {
  const ref = projectRef(p.path), current = notify.projectChoice(ref), mode = notify.projectMode(ref);
  return row("Alerts", { id: ref, value: mode === "all" ? "All" : NOTIFY_MODE_LABELS[mode],
    actions: ALERTS.filter(([value]) => value !== current).map(([value, label]) => ({
      id: stamped("project_alerts", ref, value), label, owner: true,
    })) });
}

const shareParts = {
  showProgress: "Progress", showWaiting: "Waiting on you", showSignoffs: "Sign-offs", showLinks: "Pinned links",
  showTasks: "Tasks", showChecks: "Build checks", showFiles: "Shared files", showDecisions: "Decisions",
  showComments: "Comments", showNote: "Where we left off", showBilling: "Billing", showSecurity: "Security Check",
} as const;
const portalAct = (p: Project, row: { id: string; roundId: string; status: string; answer?: string; files?: string[] }, id: string, label: string, confirm?: string): PageAction =>
  ({ id: stamped(id, p.path, row.id, row.roundId, row.status, row.answer ?? "", JSON.stringify(row.files ?? [])), label, owner: true, ...(confirm && { confirm }) });

function portalPage(p: Project, portal: ProjectPortal, ctx: PageCtx) {
  const share = collab.ownerShare(p), link = collab.shareStateOf(p);
  const keys = collab.ownerKeys(p).filter((key) => !key.revokedAt && key.role === "collaborator").slice(0, 20);
  const signoffs = portal.signoffs.filter((item) => !item.archivedAt);
  return doc("Client Portal", [
    progress(p, portal.stage),
    section("Waiting on the Client", portal.waiting.length),
    ...portal.waiting.map((w) => row(cut(w.title, 100), { id: w.id, lines: 6,
      value: w.suggested ? "Suggested" : WAITING_LABELS[w.status],
      sub: [w.answer || w.detail, w.files.map((file) => file.split("/").at(-1)).join(", ")].filter(Boolean).map((line) => cut(line, 500)).join("\n"),
      actions: w.suggested ? [
        portalAct(p, w, "waiting_show", "Show to client", "Show this request on the client’s link?"),
        portalAct(p, w, "waiting_drop", "Drop suggestion", "Drop this suggestion?"),
      ] : [
        ...(w.status === "waiting" && keys.length ? [{
          ...portalAct(p, w, "waiting_nudge", "Nudge"), choose: { options: keys.map(({ id, label }) => ({ value: id, label: cut(label, 40) })) },
        }] : []),
        ...(w.status !== "done" ? [portalAct(p, w, "waiting_done", "Mark done")] : []),
        ...(w.status !== "waiting" ? [portalAct(p, w, "waiting_again", "Ask again", "Ask for this again on the client’s link?")] : []),
      ],
    })),
    section("Sign-offs", signoffs.length),
    ...signoffs.map((s) => row(cut(s.title, 100), { id: s.id, lines: 8, value: SIGNOFF_LABELS[s.status],
      sub: [s.decidedBy && cut(s.decidedBy, 70), cut(s.responseNote || s.note, 2000)].filter(Boolean).join("\n"),
      actions: [portalAct(p, s, "signoff_again", "Ask again", "Ask for this sign-off again?")],
    })),
    section("On the Share Link"),
    row("Web share link", { value: link.live ? "On" : "Off", sub: share?.expiresAt ? `Ends ${say.when(share.expiresAt)}` : undefined,
      open: open(p, "share") }),
    ...(share ? [
      row("Collaborator sign-in", { value: share.collaboratorEnabled && share.hasPin ? "On" : "Off" }),
      ...Object.entries(shareParts).filter(([key]) => key !== "showSecurity" || ctx.on("securityCheck")).map(([key, label]) => row(label, { value: share[key as keyof typeof shareParts] ? "On" : "Off" })),
    ] : []),
  ], { sub: caption(p), actions: [stageAction(p, portal.stage), ask(p, "waiting_add", "Add a request", "What do you need from the client?", true)] });
}

// The Security Check (server/project-security.ts): the owner's, as on the web. The report file is the web page's.
const securityWords = (p: Project) => {
  let now; try { now = projectSecurity.overview(p); } catch { return "Can’t be read right now"; }
  const { running, latest } = now;
  return running ? "Checking now" : latest ? `${latest.site} · ${scoreWords(latest)} · ${fixWords(latest)}` : "Not run yet";
};
const securityTask = (run: string): PageAction => ({ id: stamped("security_task", run), label: "Make a task", owner: true });
function securityPage(p: Project, ctx: PageCtx) {
  const { site, running, failed, latest, change, tasks } = projectSecurity.overview(p);
  const pick: PageAction = { id: "security_run", label: site ? "Check another website" : "Run Security Check", ask: { hint: latest ? "The other website. These results go." : "This project’s website, like harborbakery.com" }, owner: true };
  const parts = latest ? byGroup(latest.items).map(([part, items]) => [section(cut(part, 60)),
    ...items.map((item) => row(cut(item.label, 100), { value: STATUS_WORDS[item.status], tone: item.status === "fail" ? "alert" : undefined }))]) : [];
  return doc("Security Check", [
    running ? text(`Checking ${running.site}. It takes up to two minutes. Pull down to see how it’s going.`) : null,
    failed && !running ? text(failed.message) : null,
    latest ? row(`${scoreWords(latest)} · ${latest.band}`, { sub: [latest.site, `checked ${say.lately(latest.at)}`, changeWords(latest, change)].filter(Boolean).join(" · "), lines: 3 }) : null,
    change?.worse.length ? text(`Slipped since last time: ${change.worse.join(", ")}.`) : null,
    text(SECURITY_SCOPE, "quiet"),
    ...(latest ? [section("What to Fix", latest.fixes.length),
      ...(latest.fixes.length ? latest.fixes.map((fix) => row(cut(fix.title, 110), { id: fix.code, sub: `${fix.wrong} ${fix.do}\n${[fixBy(fix), gainWords(fix)].filter(Boolean).join(" · ")}`, lines: 10,
        value: tasks[fix.code] ? (tasks[fix.code].done ? "Done in Tasks" : "In Tasks") : undefined, actions: tasks[fix.code] ? undefined : [securityTask(latest.id)] })) : [text("Nothing to fix.", "quiet")])] : []),
    ...parts.flat(),
  ], { sub: caption(p), actions: running ? [] : [...(site ? [{ id: "security_again", label: latest ? "Check again" : "Run Security Check", owner: true } satisfies PageAction] : []), pick] });
}

export async function doorPage(p: Project, ctx: PageCtx) {
  const [, , door, part, ...rest] = ctx.parts;
  if (rest.length) return null;
  if (door === "tasks") return part ? taskPage(p, part, ctx) : tasksPage(p, ctx);
  if (door === "checks") return part ? checkPage(p, part, ctx) : checksPage(p, ctx);
  if (door === "shelf") {
    if (part === "builds") return buildsPage(p, ctx);
    if (part === "posted") return postedPage(p, ctx);
    if (!part) return doc("Shelf", [row("App builds", { open: open(p, "shelf", "builds") }), row("Posted", { open: open(p, "shelf", "posted") })], { sub: caption(p) });
  }
  if (door === "log" && !part) return logPage(p, ctx);
  if (door === "activity") return activityPage(p, part ?? "", ctx);
  if (door === "security" && !part) {
    if (!ctx.on("securityCheck")) fail("off", "Security Check is turned off on your OS.");
    return securityPage(p, ctx);
  }
  if (door === "portal" && !part) return portalPage(p, collab.portalOf(p), ctx);
  if (door === "left-off" && !part) {
    if (!ctx.on("files")) fail("off", "Files are turned off on your OS.");
    const note = await leftOff(p, ctx);
    return doc("Where we left off", note ? [text(note.text)] : [], { sub: caption(p), empty: "No handoff note yet." });
  }
  if (door === "fact" && part) {
    if (!ctx.on("files") || !await projectFolderPath(p, [])) fail("off", "Project files are turned off on your OS.");
    ctx.requireOnPull("files");
    const { fact, reading } = factOf(p, part);
    return doc("Suggested Fact", [text(fact.text), text(`Source · ${basename(reading.rel)}`, "quiet")], { sub: caption(p), actions: [
      { id: factId(part, p, ctx, fact.text, reading.rel), label: "Add to Facts", owner: true, confirm: "Add this fact to the project?" },
    ] });
  }
  return null;
}

function checkAction(p: Project, ctx: PageCtx, act: PageAct, state?: "pass" | "fail") {
  const run = runOf(p, ctx.parts[3] ?? "");
  if (run.status !== "open") return noPage();
  const item = lookup(run.items.find(({ id }) => id === act.row));
  const note = state === "pass" ? undefined : input(act, CHECK_NOTE_MAX, "Enter a short note.");
  checks.updateItem(run.id, item.id, { ...(state ? { state } : {}), ...(note !== undefined ? { note } : {}) });
  return { say: state === "pass" ? "Marked pass." : state === "fail" ? "Marked fail." : "Note saved." };
}

function waitingAction(p: Project, act: PageAct, guard: <T>(run: () => T) => T, action: "show" | "done" | "reopen") {
  const id = action === "show" ? "waiting_show" : action === "done" ? "waiting_done" : "waiting_again";
  const item = lookup(collab.portalOf(p).waiting.find((row) => row.id === act.row));
  if (portalAct(p, item, id, "").id !== act.id) return noPage();
  guard(() => collab.ownerWaiting(p, item.id, { action }, owner()));
  return { say: action === "show" ? "Request shown to the client." : action === "done" ? "Marked done." : "Request opened again." };
}

type Action = NonNullable<PageDef["actions"]>[string];
export function doorActions(project: (ctx: PageCtx) => Project, guard: <T>(run: () => T) => T): Record<string, Action> {
  const checked = (ctx: PageCtx) => {
    if (!ctx.on("securityCheck")) fail("off", "Security Check is turned off on your OS.");
    return project(ctx);
  };
  const running = { say: "Checking now. It takes up to two minutes." };
  return {
    security_run(ctx, act) {
      const p = checked(ctx), site = input(act, 300, "Type the website’s address.");
      guard(() => projectSecurity.run(p, { site }, owner()));
      return running;
    },
    security_again(ctx) {
      const p = checked(ctx);
      guard(() => projectSecurity.run(p, {}, owner()));
      return running;
    },
    security_task(ctx, act) {
      const p = checked(ctx), run = projectSecurity.overview(p).latest?.id ?? "";
      if (act.id !== securityTask(run).id) return noPage();
      guard(() => projectSecurity.makeTask(p, { run, fix: act.row }, owner()));
      return { say: "Added to Tasks." };
    },
    reading_retry(ctx, act) {
      retryProjectReading(project(ctx), act.row ?? "");
      return { say: "Reading it now." };
    },
    async fact_add(ctx, act) {
      const p = project(ctx), part = ctx.parts[3] ?? "", { fact, reading } = factOf(p, part);
      if (act.id !== factId(part, p, ctx, fact.text, reading.rel)) return noPage();
      await decideProjectFact(p, part, true, () => ctx.signal.throwIfAborted());
      return { say: "Added to Facts.", back: true };
    },
    async fact_skip(ctx, act) {
      await decideProjectFact(project(ctx), act.row ?? "", false, () => ctx.signal.throwIfAborted());
      return { say: "Suggestion skipped." };
    },
    move_stage(ctx, act) {
      const p = project(ctx), stage = collab.portalOf(p).stage;
      if (!PORTAL_STAGES.some((value) => value === act.text) || act.id !== stageAction(p, stage).id)
        fail("failed", "Pick one of the stages shown.");
      guard(() => collab.setStage(p, { stage: act.text, line: stage?.line }, owner()));
      return { say: "Project stage saved." };
    },
    waiting_add(ctx, act) {
      const title = input(act, 180, "Enter the request in a few words.");
      guard(() => collab.addWaiting(project(ctx), { title }, sender(), false));
      return { say: "Request added." };
    },
    waiting_show: (ctx, act) => waitingAction(project(ctx), act, guard, "show"),
    waiting_done: (ctx, act) => waitingAction(project(ctx), act, guard, "done"),
    waiting_again: (ctx, act) => waitingAction(project(ctx), act, guard, "reopen"),
    waiting_drop(ctx, act) {
      const p = project(ctx), w = lookup(collab.portalOf(p).waiting.find((item) => item.id === act.row && item.suggested));
      guard(() => collab.removeWaiting(p, w.id, owner()));
      return { say: "Suggestion dropped." };
    },
    waiting_nudge(ctx, act) {
      const p = project(ctx), w = lookup(collab.portalOf(p).waiting.find((item) => item.id === act.row && !item.suggested && item.status === "waiting"));
      const key = lookup(collab.ownerKeys(p).find((key) => !key.revokedAt && key.role === "collaborator" && key.id === act.text));
      guard(() => collab.addPing(p, { message: `Still waiting on: ${w.title}`, to: [key.id] }, sender()));
      return { say: "Nudge sent." };
    },
    signoff_again(ctx, act) {
      guard(() => collab.ownerSignoff(project(ctx), act.row ?? "", { action: "rerequest" }, owner()));
      return { say: "Sign-off requested again." };
    },
    project_alerts(ctx, act) {
      if (!ctx.on("notifications")) fail("off", "Notifications are turned off on your OS.");
      const ref = projectRef(project(ctx).path);
      const [value] = lookup(ALERTS.find(([value]) => stamped("project_alerts", ref, value) === act.id));
      guard(() => notify.setProjectMode(ref, value));
      return { say: "Project alerts saved." };
    },
    async build_share(ctx, act) {
      const p = project(ctx);
      const { view, dir } = await phoneBuilds(p, ctx);
      const entry = lookup(view.builds.find((b) => !b.found && b.id === act.row && buildShareAction(p, b) === act.id));
      const state = typeof act.on === "boolean" ? act.on : ctx.can("buildcard") ? fail("failed", "Choose whether to share the build.") : !entry.shared;
      ctx.signal.throwIfAborted();
      if (project(ctx).path !== p.path) return noPage();
      if (state && entry.platform === "android" && !dir) fail("off", "Turn on project files before sharing an Android build.");
      await builds.updateBuild(p, entry.id, { shared: state }, owner(), builds.buildShareVersion(entry), async (source) => {
        const folder = ctx.on("files") && await projectFolderPath(p, [BUILDS_FOLDER]);
        const fence = folder && await fenceOf(p.path, "projects"), seen = fence && await fence.file(source.real);
        const actual = fstatSync(source.fd, { bigint: true });
        if (!folder || !seen || source.real !== join(folder, entry.file ?? "") || seen.id !== fileIdentity(actual) || actual.nlink !== 1n)
          fail("failed", "That Android build's file isn't available to share.");
        ctx.signal.throwIfAborted();
      });
      return { say: state ? "Build sharing turned on." : "Build off the share link." };
    },
    task_add(ctx, act) {
      const p = project(ctx), title = input(act, 180, "Say what needs doing in a few words.");
      guard(() => collab.addTask(p, { title }, owner()));
      return { say: "Project task added." };
    },
    task_tick(ctx, act) {
      const p = project(ctx), task = lookup(collab.tasks(p).find((t) => t.id === act.row));
      if ((task.status === "done") !== act.on) guard(() => collab.updateTask(p, task.id, { status: act.on ? "done" : task.assignee ? "claimed" : "open" }, owner(), true));
      return { say: act.on ? "Marked done." : "Task reopened." };
    },
    task_claim(ctx, act) {
      const p = project(ctx), task = lookup(collab.tasks(p).find((t) => t.id === taskOf(ctx, act) && t.status === "open"));
      guard(() => collab.updateTask(p, task.id, { status: "claimed" }, owner(), true));
      return { say: "Task claimed." };
    },
    task_give(ctx, act) {
      if (!ctx.on("crew")) fail("off", "Crew is turned off on your OS.");
      const p = project(ctx), given = guard(() => projectGive.give(p, taskOf(ctx, act), givePress(act), owner()));
      return { say: given.state === "queued" ? `Up next for ${given.agent}.` : `Given to ${given.agent}.` };
    },
    async task_take_back(ctx, act) {
      await guard(() => projectGive.takeBack({ project: project(ctx) }, taskOf(ctx, act), takeBackOf(act)));
      return { say: "Taken back." };
    },
    poke_seen(ctx, act) {
      const p = project(ctx), task = lookup(collab.ownerTasks(p).find(({ id }) => id === taskOf(ctx, act))), pokes = waitingPokes(task);
      if (pokesId(pokes) !== act.id) fail("failed", "Someone else just asked for this one. Pull down to see who.");
      guard(() => collab.seePokes(p, task.id, pokes.map((poke) => poke.id)));
      return { say: "Marked as seen." };
    },
    pass: (ctx, act) => guard(() => checkAction(project(ctx), ctx, act, "pass")),
    fail: (ctx, act) => guard(() => checkAction(project(ctx), ctx, act, "fail")),
    note: (ctx, act) => guard(() => checkAction(project(ctx), ctx, act)),
    log_link(ctx, act) {
      const p = project(ctx), url = input(act, 2048, "Paste a link.");
      const target = to.url(url);
      if (!target || !("url" in target)) fail("failed", "Paste an https link without a password or key.");
      guard(() => collab.addLink(p, { title: new URL(target.url).hostname, url: target.url }, owner()));
      return { say: "Link pinned." };
    },
    log_decision(ctx, act) {
      const title = input(act, 180, "Enter the decision in a few words.");
      guard(() => collab.addDecision(project(ctx), { title }, owner()));
      return { say: "Decision added." };
    },
    ping_all(ctx, act) {
      const message = input(act, 300, "Enter a short update.");
      guard(() => collab.addPing(project(ctx), { message, to: "all" }, sender()));
      return { say: "Ping sent." };
    },
  };
}
