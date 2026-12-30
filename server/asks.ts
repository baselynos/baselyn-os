// Asks: what an agent needs from the owner that Hermes can't hold open for him. A cron sweep or a one-shot run can't wait
// on an approval (Hermes refuses the command there), so the agent posts an ask instead: "go on
// this step?" (kind go) or a question it can't settle itself (kind question). Each one shows in Command → Needs you
// (and Crew → Approvals where that's on) and pings the owner's phone (category approvals). It belongs to Crew, so it's on
// wherever agents are, approvals plugin or not. He answers in the OS (Go, Not now, a choice or a
// typed answer) or wherever else the agent asked, usually Discord. A Go or an answer is handed to the agent as a new
// Crew chat, so the step runs live and any approval it hits shows up in that chat; Not now is only recorded, and the
// agent reads it with asks.list. The agent closes an ask the owner answered somewhere else.
// Agents add, read and close their own; they can't answer one, and they never see another agent's.
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { config, DATA } from "./config.ts";
import { redact } from "./redact.ts";
import { notify, settled } from "./notify.ts";
import { ContentError } from "./content-files.ts";
import { OWNER, STOCK } from "./instance.ts";
import * as features from "./features.ts";
import { holdsSecretLine, SECRET_NOT_CHAT } from "../src/lib/secret-line.ts";
import type { Action, Param } from "./agent-routes.ts";
import type { QuestionItem } from "./app-line/protocol/messages.ts";

type Kit = {
  on: (method: string, pattern: string, h: (req: IncomingMessage, res: ServerResponse, url: URL, params: string[]) => unknown) => void;
  json: (res: ServerResponse, code: number, body: unknown) => void;
  body: (req: IncomingMessage, max?: number) => Promise<any>;
  agentOf: (req: IncomingMessage) => string | null;
};

export const KINDS = ["go", "question"] as const;
export type Kind = (typeof KINDS)[number];
export type Status = "waiting" | "answered" | "closed";
const ID = /^ASK-[0-9A-F]{8}$/;
const TASK = /^[A-Za-z0-9][\w.:#-]{0,59}$/; // TASK-20261018-01, BM-34, a job id…
/** A question from a live call carries one of these (server/call-asks.ts), so a step it leads to is known to be that call's.
 *  It is only read here, never kept or shown. */
export const CALL_TASK = /^CALL-[A-Z2-9]{10}$/;
const DISCORD = /^https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/channels\/\d+\/\d+(?:\/\d+)?$/;
export const OPEN_MAX = 20; // waiting asks per agent: past this, the agent is told to close some first
export const NOT_NOW = "not now";

const bad = (msg: string, code = 400, extra?: Record<string, unknown>) => new ContentError(code, msg, extra);
const oneLine = (v: unknown, max: number) => redact(String(v ?? "").replace(/\s+/g, " ").trim()).slice(0, max);
const block = (v: unknown, max: number) => redact(String(v ?? "").replace(/\r\n?/g, "\n").trim()).slice(0, max);
const iso = (ms = Date.now()) => new Date(ms).toISOString();

// ── storage ──────────────────────────────────────────────
mkdirSync(DATA, { recursive: true });
const FILE = join(DATA, "asks.sqlite");
if (!existsSync(FILE)) writeFileSync(FILE, "", { mode: 0o600 }); else chmodSync(FILE, 0o600);
const db = new DatabaseSync(FILE);
db.exec("pragma journal_mode = wal; pragma busy_timeout = 5000;");
db.exec(`
  create table if not exists asks (
    id text primary key, agent text not null, profile text, kind text not null, title text not null, detail text not null default '',
    task text, choices text not null default '[]', questions text not null default '[]', discord text, created_at text not null,
    status text not null default 'waiting', answer text, answered_at text, note text, closed_at text);
  create index if not exists asks_agent on asks(agent, status);
  create index if not exists asks_status on asks(status, created_at);
`);
if (!db.prepare("pragma table_info(asks)").all().some((column) => column.name === "questions")) {
  db.exec("alter table asks add column questions text not null default '[]'");
}

type Row = Record<string, unknown>;
// the agent's Hermes profile (mira → default): who an answer goes to as a Crew chat. An agent with none (claude) reads it.
export const profileOf = (agent: string) =>
  config.hermes.profiles.find((p) => p.id === agent || p.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") === agent)?.id ?? null;
const nameOf = (agent: string, profile: string | null) =>
  config.hermes.profiles.find((p) => p.id === profile)?.name ?? agent.charAt(0).toUpperCase() + agent.slice(1);

function shape(r: Row) {
  const agent = r.agent as string, profile = (r.profile as string | null) ?? null;
  return {
    id: r.id as string, agent: nameOf(agent, profile), agentId: agent, profile, kind: r.kind as Kind, title: r.title as string,
    detail: r.detail as string, task: (r.task as string | null) ?? null, choices: JSON.parse(String(r.choices || "[]")) as string[],
    questions: JSON.parse(String(r.questions)) as QuestionItem[],
    discord: (r.discord as string | null) ?? null, created: r.created_at as string, status: r.status as Status,
    answer: (r.answer as string | null) ?? null, answeredAt: (r.answered_at as string | null) ?? null,
    note: (r.note as string | null) ?? null, closedAt: (r.closed_at as string | null) ?? null,
  };
}
export type Ask = ReturnType<typeof shape>;
const row = (id: string) => db.prepare("select * from asks where id = ?").get(id) as Row | undefined;

const listeners = new Set<(ask: Ask, call?: string) => void>();
/** `call`: the live call's own mark, on the ask filed for it. */
export function onAskChanged(fn: (ask: Ask, call?: string) => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
function changed(ask: Ask, call?: string) {
  if (ask.status !== "waiting") settled(`ask:${ask.id}`);
  for (const fn of listeners) {
    try { fn(ask, call); } catch { console.error("[asks] A change listener failed."); }
  }
}

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
function checkedText(value: unknown, name: string, max?: number, multiline = false) {
  if (typeof value !== "string" || value.includes("\0")) throw bad(`${name} must be text`);
  const text = (multiline ? value.replace(/\r\n?/g, "\n") : value.replace(/\s+/g, " ")).trim();
  if (max !== undefined && text.length > max) throw bad(`${name} can be up to ${max} characters`);
  return redact(text).slice(0, max).trimEnd();
}

function questionItems(value: unknown): QuestionItem[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 6) throw bad("include 1 to 6 questions");
  const ids = new Set<string>();
  return value.map((input: unknown, i) => {
    if (!object(input)) throw bad("each question needs a prompt");
    const id = input.id === undefined ? `q${i + 1}` : checkedText(input.id, "A question name", 40);
    if (!id || !/^[A-Za-z0-9._-]+$/.test(id) || ids.has(id)) throw bad("give each question a different short name");
    ids.add(id);
    const prompt = checkedText(input.prompt, "A question", 200);
    if (!prompt) throw bad("each question needs a prompt");
    const detail = input.detail === undefined ? undefined : checkedText(input.detail, "Question details", 600, true) || undefined;
    const offered = input.choices === undefined ? [] : input.choices;
    if (!Array.isArray(offered) || offered.length > 6) throw bad("include up to 6 choices per question");
    const choices = offered.map((choice: unknown) => {
      const c = object(choice) ? choice : { label: choice };
      const label = checkedText(c.label, "A choice", 80);
      if (!label) throw bad("each choice needs a label");
      if (c.recommended !== undefined && typeof c.recommended !== "boolean") throw bad("recommended must be true or false");
      const note = c.note === undefined ? undefined : checkedText(c.note, "A choice note", 160) || undefined;
      return { label, recommended: c.recommended, note };
    });
    const labels = new Set(choices.map((c) => c.label));
    if (labels.size !== choices.length) throw bad("give each choice in a question a different label");
    const { multi, free = true } = input;
    if (multi !== undefined && typeof multi !== "boolean") throw bad("multi must be true or false");
    if (typeof free !== "boolean") throw bad("free must be true or false");
    return { id, prompt, detail, multi, free, choices: choices.map((choice, index) => {
      // An answer can name a choice by either its ID or label. Keep those two sets unambiguous, even for numeric labels.
      let choiceId = String(index);
      while (labels.has(choiceId)) choiceId = "_" + choiceId;
      return { id: choiceId, ...choice };
    }) };
  });
}

export const questionWords = (questions: QuestionItem[]) =>
  questions.flatMap((q) => [q.prompt, q.detail ?? "", ...q.choices.flatMap((c) => [c.label, c.note ?? ""])]).filter(Boolean);

// ── agents: add, list their own, close their own ─────────
export function add(input: any, agent: string): Ask & { duplicate: boolean } {
  const b = input ?? {};
  const kind = (b.kind ?? "go") as Kind;
  if (!KINDS.includes(kind)) throw bad(`kind is go (a step waiting on ${OWNER}'s go) or question`);
  const named = b.task === undefined || b.task === null || b.task === "" ? null : String(b.task).trim();
  const call = named !== null && CALL_TASK.test(named) ? named : undefined, task = call ? null : named;
  // One from a live call may be approved right there: what is shown must be all of it, so nothing is cut off quietly.
  if (call && (oneLine(b.title, Infinity).length > 120 || block(b.detail, Infinity).length > 2000))
    throw bad("the title can be up to 120 characters and the detail up to 2,000: say all of the step in that, or split it");
  const title = oneLine(b.title, 120);
  if (!title) throw bad(`say what you need in one line: title (it's what ${OWNER}'s phone shows)`);
  const detail = block(b.detail, 2000);
  if (task !== null && !TASK.test(task)) throw bad("task is an id like TASK-20261018-01");
  const discord = b.discord === undefined || b.discord === null || b.discord === "" ? null : String(b.discord).trim();
  if (discord !== null && !DISCORD.test(discord)) throw bad("discord is the link to your message there (https://discord.com/channels/…)");
  const raw = b.choices === undefined ? [] : Array.isArray(b.choices) ? b.choices : typeof b.choices === "string" ? b.choices.split(",") : null;
  if (raw === null) throw bad("choices is a list of short answers");
  if (kind === "go" && b.questions !== undefined) throw bad("use kind question to include questions");
  const questions = b.questions === undefined ? [] : questionItems(b.questions);
  const choices = b.choices === undefined && questions.length
    ? questions[0].choices.slice(0, 4).map((c) => c.label)
    : [...new Set<string>(raw.map((c: unknown) => oneLine(c, 60)).filter(Boolean))];
  if (choices.length > 4) throw bad("at most 4 choices");
  if (kind === "go" && choices.length) throw bad(`a go ask is answered Go or Not now; use kind question for choices`);
  // the same ask again while it waits (a sweep every 30 minutes) is the same ask: no second ping
  const dup = db.prepare("select * from asks where agent = ? and status = 'waiting' and title = ? and coalesce(task, '') = ?").get(agent, title, task ?? "") as Row | undefined;
  if (dup && (!call || (dup.kind === kind && dup.detail === detail))) {
    if (call) changed(shape(dup), call); // word for word the step this call led to
    return { ...shape(dup), duplicate: true };
  }
  const open = Number((db.prepare("select count(*) n from asks where agent = ? and status = 'waiting'").get(agent) as Row).n);
  if (open >= OPEN_MAX) throw bad(`you have ${open} asks waiting on ${OWNER}; close the ones that are settled (asks.close) before adding more`, 429);
  const id = `ASK-${randomBytes(4).toString("hex").toUpperCase()}`;
  const profile = profileOf(agent);
  db.prepare("insert into asks (id, agent, profile, kind, title, detail, task, choices, questions, discord, created_at) values (?,?,?,?,?,?,?,?,?,?,?)")
    .run(id, agent, profile, kind, title, detail, task, JSON.stringify(choices), JSON.stringify(questions), discord, iso());
  const a = shape(row(id)!);
  changed(a, call);
  // the phone gets who and the one line, never the detail (summaries only, notify.ts). It opens Crew → Approvals where
  // that's on (it lists asks first, whatever project the title bar is scoped to), else Command → Needs you.
  notify({
    category: "approvals", urgency: "high", key: `ask:${id}`, url: features.on("approvals") ? "/?crew=approvals" : "/?view=command",
    title: kind === "go" ? `${a.agent} needs your go` : `${a.agent} has a question`, body: task ? `${task}: ${title}` : title,
  });
  return { ...a, duplicate: false };
}

export function mine(agent: string, status?: string | null) {
  if (status && status !== "all" && !["waiting", "answered", "closed"].includes(status)) throw bad("status is waiting, answered, closed or all");
  const rows = status && status !== "all"
    ? db.prepare("select * from asks where agent = ? and status = ? order by created_at desc limit 100").all(agent, status)
    : db.prepare("select * from asks where agent = ? and (status != 'closed' or closed_at >= ?) order by created_at desc limit 100").all(agent, iso(Date.now() - 7 * 86_400_000));
  return (rows as Row[]).map(shape);
}

/** The agent's own ask is settled somewhere else (the owner said go on Discord, it's no longer needed). One he already
 *  answered here stays answered: the result says so, so the agent learns the answer it may have missed. */
export function close(id: string, input: any, agent: string) {
  const r = row(id);
  if (!r || r.agent !== agent) throw bad(`no ask ${id} of yours`, 404);
  const a = shape(r);
  if (a.status !== "waiting") return { ask: a, changed: false, message: a.status === "answered" ? `${OWNER} already answered it in the OS: ${a.answer}` : "It was already closed." };
  const note = oneLine(input?.note, 200) || "closed by the agent";
  const done = db.prepare("update asks set status = 'closed', note = ?, closed_at = ? where id = ? and status = 'waiting'").run(note, iso(), id);
  const now = shape(row(id)!);
  if (!Number(done.changes)) return { ask: now, changed: false, message: now.status === "answered" ? `${OWNER} already answered it in the OS: ${now.answer}` : "It was already closed." };
  changed(now);
  return { ask: now, changed: true, message: "Closed." };
}

// ── the owner: the list, and answering ───────────────────────
export function list() {
  const waiting = (db.prepare("select * from asks where status = 'waiting' order by created_at").all() as Row[]).map(shape);
  const recent = (db.prepare("select * from asks where status != 'waiting' order by coalesce(answered_at, closed_at) desc limit 30").all() as Row[]).map(shape);
  return { waiting, recent, now: Date.now() };
}

/** What the agent is told in its new Crew chat. Built here from the stored ask, never from the browser, except the
 *  owner's own typed answer. */
export function handoff(a: Ask): string {
  const what = `${a.task ? `${a.task}: ` : ""}${a.title}`;
  if (a.kind === "go" && a.answer === "go") {
    return `${OWNER} answered your ask ${a.id} in the OS: go.\nThe ask: ${what}\nRun exactly that step now, in this chat, and nothing else. If it needs approval, ${OWNER} taps Allow Once here. When it's done, say in one line how it went${a.discord ? ", and post the same line where you asked on Discord" : ""}.`;
  }
  return `${OWNER} answered your ask ${a.id} in the OS.\nThe ask: ${what}\nHis answer: ${a.answer}\nCarry on with that${a.discord ? ", and say on Discord that it's answered" : ""}.`;
}

/** What the agent is told when the owner taps Approve on a live call's card: only what the card showed. */
export const handoffOnCall = (a: Ask) =>
  `${OWNER} tapped Approve on your ask ${a.id}, on a live call.\nThe ask: ${a.title}\n${a.detail}\n\nRun exactly that step now, in this chat, and nothing else. If it needs approval, ${OWNER} taps Allow Once here. When it's done, say in one line how it went.`;

// ── one answer, sent once ────────────────────────────────
// The phone's Asks hand an answer to the agent before it is recorded (a send that fails can be tried again). While that is
// under way nothing else may answer the same ask.
const sending = new Map<string, Promise<void>>();
const tried = new Set<string>();
/** The one key an answer goes under, from wherever it is given: the line takes a key once. */
export const sendKey = (id: string) => "ask-" + id;
export const sentBefore = (id: string) => sending.has(id) || tried.has(id);
/** Sends the owner's answer, then records it. A second go at the same one waits for the first. */
export function sendThenAnswer(id: string, input: any, send: () => Promise<void>): Promise<void> {
  const going = sending.get(id);
  if (going) return going;
  const run = (async () => {
    try {
      await send();
      if (row(id)?.status !== "answered") record(id, input);
      tried.delete(id);
    } catch (error) { tried.add(id); throw error; }
    finally { sending.delete(id); }
  })();
  sending.set(id, run);
  return run;
}

export function find(id: string) {
  if (!ID.test(id)) return null;
  const found = row(id);
  return found ? shape(found) : null;
}

export function answerText(a: Ask, answer: unknown) {
  // the owner's own words go to the agent as a chat (handoff): a /secret line in them never does, typed or per question,
  // and is refused before the answer is kept (the phone's answers come through here too)
  const said = typeof answer === "string" ? answer : object(answer) && Array.isArray(answer.answers)
    ? (answer.answers as unknown[]).map((x) => (object(x) && typeof x.say === "string" ? x.say : "")).join("\n") : "";
  if (holdsSecretLine(said)) throw bad(SECRET_NOT_CHAT);
  if (object(answer) && "answers" in answer && a.kind === "question" && a.questions.length) return structuredAnswer(a.questions, answer.answers);
  if (typeof answer !== "string") throw bad("choose an answer or write your own");
  const raw = answer.trim(), choice = raw.toLowerCase();
  if (choice === "go" && a.kind === "go") return "go";
  if (choice === NOT_NOW) return NOT_NOW;
  if (a.kind === "go") throw bad("a go ask is answered go or not now");
  const text = block(raw, 1000);
  if (!text) throw bad("say your answer");
  return text;
}

function structuredAnswer(questions: QuestionItem[], value: unknown) {
  if (!Array.isArray(value) || !value.length || value.length > questions.length) throw bad("answer at least one of the questions shown");
  const answers = new Map<string, string>();
  for (const item of value as unknown[]) {
    if (!object(item)) throw bad("answer one of the questions shown");
    const { id, choices = [], say } = item;
    const question = questions.find((q) => q.id === id);
    if (!question || answers.has(question.id)) throw bad("answer each question shown only once");
    if (!Array.isArray(choices) || choices.length > question.choices.length) throw bad("choose from the answers shown");
    if (!question.multi && choices.length > 1) throw bad("pick one choice for this question");
    const selected = new Set<string>();
    for (const choice of choices as unknown[]) {
      const match = question.choices.find((c) => c.id === choice || c.label === choice);
      if (!match || selected.has(match.id)) throw bad("choose distinct answers from the ones shown");
      selected.add(match.id);
    }
    const text = say === undefined ? "" : checkedText(say, "Your answer", 1000, true);
    if (text && question.free === false) throw bad("choose from the answers shown for this question");
    const labels = question.choices.filter((c) => selected.has(c.id)).map((c) => c.label).join(", ");
    const summary = [labels, text].filter(Boolean).join(" / ");
    if (!summary) throw bad("choose an answer or write your own");
    answers.set(question.id, summary);
  }
  // Keep the summary and the phone's retry check stable regardless of the order answers arrived in.
  return redact(questions.flatMap(({ id, prompt }, i) => {
    const summary = answers.get(id);
    return summary ? [`${i + 1}. ${prompt}${/[?:!]$/.test(prompt) ? "" : ":"} ${summary.replace(/\n/g, "\n   ")}`] : [];
  }).join("\n"));
}

export function answer(id: string, input: any) {
  if (sending.has(id)) throw bad("That answer is already on its way.", 409);
  return record(id, input);
}
function record(id: string, input: any) {
  if (!ID.test(id)) throw bad("no such ask", 404);
  const r = row(id);
  if (!r) throw bad("no such ask", 404);
  const a = shape(r);
  if (a.status !== "waiting") {
    const why = a.status === "answered" ? `Already answered: ${a.answer}.` : `${a.agent} closed it${a.note ? `: ${a.note}` : ""}.`;
    throw bad(why, 409, { ask: a });
  }
  const text = answerText(a, input?.answer);
  const done = db.prepare("update asks set status = 'answered', answer = ?, answered_at = ? where id = ? and status = 'waiting'").run(text, iso(), id);
  if (!Number(done.changes)) throw bad("It changed while you were answering. Look again.", 409, { ask: shape(row(id)!) });
  const now = shape(row(id)!);
  changed(now);
  // Not now is only recorded (the agent reads it with asks.list); anything else is handed to the agent in a new chat
  const send = text !== NOT_NOW && now.profile ? { profile: now.profile, text: handoff(now) } : null;
  return { ask: now, send, message: text === NOT_NOW ? `Told ${now.agent} not now.` : send ? `Sending it to ${now.agent}…` : `Saved. ${now.agent} reads it from the OS.` };
}

// ── the catalog (agent-routes.ts lists these) and the routes ─
const P = (type: Param["type"], desc: string, more: Partial<Param> = {}): Param => ({ type, desc, ...more });
export const ACTIONS: Action[] = [
  { name: "asks.add", method: "POST", path: "/os/api/agent/asks", summary: `Ask ${OWNER} for something you can't settle yourself: a go on a step that needs approval (kind go), or a question (kind question). It shows in the OS and pings ${OWNER}'s phone.${STOCK ? " Post the same ask on Discord too, and add its link." : ""} Asking again while it waits returns the same ask.`, params: {
    kind: P("string", `go (a step waiting on ${OWNER}'s go: the default) | question`),
    title: P("string", "one line: what you need (the phone shows this), e.g. \"Restart whisper-stt.service to load word timestamps\"", { required: true }),
    detail: P("string", "for a go: the exact command, what it changes, how you'd roll it back; for a question: your best guess and why. No secrets."),
    task: P("string", "the Council task id, e.g. TASK-20261018-01"),
    choices: P("array", "a question's answers to tap, up to 4 short ones, e.g. [\"Use Agent Operations\", \"No, wait\"]"),
    questions: P("array", "for kind question: 1 to 6 questions, each with prompt, optional id and detail, up to 6 choices, multi (choose several), and free (type an answer, on by default). Choices are labels or objects with label, recommended, and note, e.g. [{\"prompt\":\"Which colors?\",\"multi\":true,\"choices\":[{\"label\":\"Blue\",\"recommended\":true,\"note\":\"Matches the trim\"},\"Green\"]}]."),
    discord: P("string", "the link to the same ask on Discord, if you posted it there too (https://discord.com/channels/…)"),
  } },
  { name: "asks.list", method: "GET", path: "/os/api/agent/asks", summary: `Your asks and how ${OWNER} answered (go, not now, a choice or a typed answer). Check it each sweep for asks you're still waiting on.`, params: {
    status: P("string", "waiting | answered | closed | all (default: open ones and the last week's)", { in: "query" }),
  } },
  { name: "asks.close", method: "POST", path: "/os/api/agent/asks/:id/close", summary: `Close your ask once it's settled somewhere else (${OWNER} answered in another chat, or it's no longer needed). One that's already answered in the OS stays answered, and the reply gives you the answer.`, params: {
    id: P("string", "the ask's id (ASK-…)", { required: true, in: "path" }),
    note: P("string", "one line: how it was settled, e.g. \"the owner said go on Discord\""),
  } },
];

export function register({ on, json, body, agentOf }: Kit) {
  const who = (req: IncomingMessage) => agentOf(req)!;
  on("POST", "/os/api/agent/asks", async (req, res) => json(res, 200, add(await body(req, 50_000), who(req))));
  on("GET", "/os/api/agent/asks", (req, res, u) => json(res, 200, { asks: mine(who(req), u.searchParams.get("status")) }));
  on("POST", "/os/api/agent/asks/:id/close", async (req, res, _u, [id]) => json(res, 200, close(decodeURIComponent(id), await body(req, 10_000), who(req))));

  // The owner's: not an /os/api/agent/* route, and a request carrying an Authorization header (an agent key) is refused
  const NO_AGENTS = { error: `Agents can't see or answer asks here. Only ${OWNER} can.` };
  on("GET", "/os/api/asks", (req, res) => (req.headers.authorization ? json(res, 403, NO_AGENTS) : json(res, 200, list())));
  on("POST", "/os/api/asks/:id/answer", async (req, res, _u, [id]) =>
    req.headers.authorization ? json(res, 403, NO_AGENTS) : json(res, 200, answer(decodeURIComponent(id), await body(req, 20_000))));
}
