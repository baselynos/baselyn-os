import { config } from "../config.ts";
import * as features from "../features.ts";
import * as family from "../family.ts";
import * as asks from "../asks.ts";
import * as approvals from "../approvals.ts";
import * as jot from "../jot.ts";
import { ContentError } from "../content-files.ts";
import { addDays, dayOf, dayStart } from "../../src/lib/family.ts";
import { familyMonth } from "./calendar-feed.ts";
import { BYTES } from "./limits.ts";
import { redact } from "../redact.ts";
import { fail, flag, lookup, requireOn, words } from "./shared.ts";
import { filedBy, jotAdd, jotEdit, jotList } from "./jots.ts";
import type { DontForget, Methods, Need, TodayEvent } from "./protocol/messages.ts";

export const calendarOn = () => features.on("family") && !!family.configured();
export const approvalsOn = () => features.on("approvals") && approvals.status().state === "on";
/** The one switch for every waiting yes, the plugin's and a chat's: Approvals (which goes off with Crew). Off, none of it
 *  is on the phone, in a notice or on the OS's own Approvals; only the buttons in the chat itself are left. */
export const approvalsHere = () => features.on("approvals");
export const needId = (source: "approval" | "ask", id: string) => `${source}:${id}`;

/** What waits for a yes on something to run: the approvals plugin's requests while the agent asks through it, and
 *  whatever an agent stopped on in a chat of the owner's, plugin or not. */
export function approvalRows() {
  const plugin = approvalsOn();
  return approvalsHere() ? approvals.list().pending.filter((a) => plugin || approvals.fromChat(a)) : [];
}
const waiting = () => features.on("crew") ? asks.list().waiting : [];
export const needsCount = () => approvalRows().length + waiting().length;

async function calendar(signal?: AbortSignal): Promise<TodayEvent[]> {
  if (!calendarOn()) return [];
  // (only a look, and the one read every phone and page shares: calendar-feed.ts. No idea is taken as accepted from here)
  const { from, month } = await familyMonth(signal, { useLast: true });
  const midnight = dayStart(from, month.tz), tomorrow = dayStart(addDays(from, 1), month.tz);
  return month.events.flatMap((e) => {
    const start = e.allDay ? dayStart(e.start, month.tz) : Date.parse(e.start);
    const end = e.allDay ? dayStart(e.end, month.tz) : Date.parse(e.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start >= tomorrow || end <= midnight) return [];
    return [{ id: e.id, start: new Date(start).toISOString(), end: new Date(end).toISOString(), title: redact(e.title), where: redact(e.location ?? ""), allDay: e.allDay }];
  }).sort((a, b) => a.start.localeCompare(b.start));
}

// Approval records have redacted command previews with no structured file list. The same owner may decline
// here. An affirmative phone answer is allowed whenever Today showed the current complete text: a link, a named file or a covered value is shown in that
// text as the OS shows it, and no longer sends the owner to the OS. Only a text the phone cannot show whole (a missing
// or truncated preview, a request too heavy for one answer) still belongs in the full OS approval UI.
// The newer card fields (`exact`, `why`, `here`, `where`, `expires`) only say the same thing in pieces. `exact` is
// sent under the very rule that lets a yes through, and only when the command is certainly all of it (below); without
// it the card falls back to `detail`, the whole text an older phone build has always shown. `more` is never sent:
// the OS's own Approvals screen offers Approve once and Deny, and `approvals.decide` takes only those.
// A web-service call written the usual way ("PATCH /zones/…/dns_records/…") is a route, not a file on a machine: its
// leading slash is not read as a path. The rest of the route is still read, so a link or a named file in it counts.
const ROUTE = /^([ \t]*(?:GET|POST|PUT|PATCH|DELETE)[ \t]+)\/(?=[A-Za-z0-9_])/gm;
export const reviewElsewhere = (given: string, text = given.replace(ROUTE, "$1")) => /https?:\/\/|(?:^|\s)(?:~?\/|\.\.?\/)|MEDIA:|\.(pdf|docx?|xlsx?|pptx?|zip|md|png|jpe?g)\b|\[redacted[^\]]*\]|\*{3,}/im.test(text);
const CUT_SHORT = "This request was cut short on its way to your phone. Open Approvals on your OS to read all of it.";
const ONLY_NO = "This step can't be shown in full, on your OS either, so it can only be declined.";
const APPROVALS_FIRST = "Open Approvals on your OS to look at this one first.";
const GO_COVERED = "A step is waiting for your go";
const HEAVY = 60_000; // (bytes: a need heavier than this is looked at on the OS)
const goWords = (a: asks.Ask) => [a.title, [a.detail, a.task].filter(Boolean).join("\n\n")].filter(Boolean).join("\n\n");
/** An ask's one line as a phone is shown it, on any screen: a go whose words had something covered says only that a
 *  step waits (Today's rule, below). */
export const askLine = (a: asks.Ask) => a.kind === "go" && redact(goWords(a)) !== goWords(a) ? GO_COVERED : a.title;
// The command one text gives, when that text also shows where it ends: the plugin's indented block, closed by the end
// of the text or by a line that starts at the margin. `null` = it names a command that may not be all of it: the older
// one-line "Technical command:" (more lines may follow), a block that stops at an empty line (the command may go on
// under it), an empty block, or two blocks. `undefined` = it names none.
const BLOCK = /^Exact command \(secrets redacted\):\s*$/;
function commandIn(text: string) {
  const lines = text.split("\n"), heads = lines.flatMap((line, i) => BLOCK.test(line) ? [i] : []);
  if (/^Technical command:/m.test(text) || heads.length > 1) return null;
  if (!heads.length) return undefined;
  let end = heads[0] + 1;
  while (end < lines.length && lines[end].startsWith("    ")) end++;
  const closed = end > heads[0] + 1 && (end === lines.length || /^\S/.test(lines[end]));
  return closed ? lines.slice(heads[0] + 1, end).map((line) => line.slice(4)).join("\n") : null;
}
// `exact` needs every text that names a command to give the same whole one. In any other case there is no `exact`.
function exactCommand(a: approvals.Item) {
  const named = [a.details, a.preview].map(commandIn).filter((command) => command !== undefined);
  return named.length > 0 && named.every((command) => command === a.command) ? a.command : null;
}
const approvalStamp = (a: approvals.Item) => JSON.stringify([a.id, a.preview, a.details, a.command]);
const askStamp = (a: asks.Ask) => JSON.stringify([a.id, a.title, a.detail, a.task]);
const questionIntact = (a: asks.Ask) => {
  const joined = [a.title, a.detail].filter(Boolean).join("\n\n");
  const parts = asks.questionWords(a.questions);
  const full = [joined, ...parts, ...a.choices].filter(Boolean).join("\n");
  return redact(joined) === joined && redact(full) === full && parts.every((text) => redact(text) === text)
    && a.choices.every((label) => redact(label) === label);
};
type Seen = Map<string, string>;

function approvalProfile(agent: string) {
  const configured = config.approvals.profile;
  const exact = agent === "mira" && configured === "default"
    ? config.hermes.profiles.find((profile) => profile.id === configured)?.id
    : asks.profileOf(agent);
  return exact ?? config.hermes.profiles.find((profile) => profile.id === configured)?.id ?? config.instance.agentProfile;
}

// The line names a new talk from its opening words. Start with the question itself and keep the retry key on
// the wire, out of the message. An ask has no originating talk in its stored record.
function phoneHandoff(ask: asks.Ask, answer: string, structured = false) {
  const who = config.instance.owner;
  const next = ask.kind === "go"
    ? `Run exactly that step now, in this talk, and nothing else. If it needs approval, ${who} can allow it here. When it is done, say how it went${ask.discord ? " and post the same line where you asked on Discord" : ""}.`
    : `Carry on with that${ask.discord ? ", and say on Discord that it is answered" : ""}.`;
  return [ask.title, `${who} answered:${structured ? "\n" : " "}${ask.kind === "go" ? "Go" : answer}`, ask.kind === "go" ? ask.detail : "", next].filter(Boolean).join("\n");
}

export const today = {
  async get(p: Methods["today.get"]["p"], seen: Seen, signal: AbortSignal): Promise<Methods["today.get"]["r"]> {
    const pieces = typeof p.v === "number" && p.v >= 2; // this app draws a question's one line and the rest apart
    const events = await calendar(signal).catch(() => []);
    signal.throwIfAborted();
    // `stamps`: what a yes may be said to (a request this answer shows whole). They are only kept for the needs that
    // really go out in this answer (below): a yes can never be for a request that was cut from it.
    const needs: Need[] = [], stamps = new Map<string, string>();
    for (const a of approvalRows()) {
      const description = [a.preview, a.details].filter(Boolean).join("\n\n");
      const canReview = !!a.command && !a.truncated;
      const id = needId("approval", a.id);
      if (canReview) stamps.set(id, approvalStamp(a));
      const exact = canReview ? exactCommand(a) : null;
      const why = [a.why, a.impact && "Impact: " + a.impact].filter(Boolean).join("\n");
      needs.push({ kind: "approval", id, agent: a.chat?.profile ?? approvalProfile(a.agentId), at: new Date(a.created).toISOString(),
        // (an app that reads `here` and `where` is told once; the old words are for a build that reads neither)
        title: a.title, detail: canReview ? redact(description) : pieces ? "" : "Open Approvals in your OS to review this request before you allow it.",
        files: [], mustOpen: [], yes: canReview ? "Allow once" : "Review in your OS", no: "Decline",
        expires: new Date(a.expires).toISOString(),
        ...(canReview ? { here: true } : { here: false, where: approvals.fromChat(a) ? ONLY_NO : a.truncated ? CUT_SHORT : APPROVALS_FIRST }),
        ...(exact ? { exact } : {}),
        ...(why && (exact || (!canReview && !a.truncated && !reviewElsewhere(why))) ? { why } : {}) });
    }
    for (const a of waiting()) {
      const id = needId("ask", a.id), agent = a.profile ?? a.agentId;
      if (a.kind === "go") {
        // Covered as one text, as a question is: a value under its label ("Passcode:" in the one line, the digits in
        // the rest) is only caught when the two are read together. Nothing covered: the one line and the rest go
        // apart, as always. Something covered: the pieces can no longer be told apart for certain, so the one line
        // says only that a step waits and the rest is the whole covered text, one line and all.
        const rest = [a.detail, a.task].filter(Boolean).join("\n\n"), joined = goWords(a), covered = redact(joined) !== joined;
        // (a go with nothing under its one line has nothing to read before a yes: that one is looked at on the OS)
        const canReview = !!a.detail;
        if (canReview) stamps.set(id, askStamp(a));
        needs.push({ kind: "approval", id, agent, at: a.created, title: askLine(a), detail: canReview ? (covered ? redact(joined) : rest) : pieces ? "" : "Open Needs you in your OS to review this request.",
          files: [], mustOpen: [], yes: canReview ? "Go" : "Review in your OS", no: "Not now",
          ...(canReview ? { here: true } : { here: false, where: "Open Needs you on your OS to look at this one first." }) });
      } else {
        // The whole question is covered as one text, so a value under its label ("Passcode:", then the digits on the
        // next line) is caught. Only an app that draws the pieces gets the one line and the rest apart, and only when
        // covering changed nothing, so the two pieces are certainly the same words. The owner may always type an answer.
        const joined = [a.title, a.detail].filter(Boolean).join("\n\n"), whole = redact(joined);
        const apart = pieces && !!a.detail && whole === joined;
        const intact = questionIntact(a);
        // A label may be the value that redaction caught under a prompt or detail. Keep it out of the fallback too.
        const choices = !intact ? [] : a.choices.map((label, i) => ({ id: String(i), label: redact(label) }));
        needs.push({ kind: "question", id, agent, at: a.created, title: apart ? a.title : whole,
          choices, ...(apart ? { detail: a.detail } : {}), free: true,
          ...(pieces && intact && a.questions.length ? { questions: a.questions } : {}) });
      }
    }
    // One answer on the line has a size (limits.ts). Rows are taken while they fit: what needs the owner first, then
    // the day's events, then the lists. A need too heavy to send whole is sent as one to look at on the OS.
    let left = BYTES.today;
    const weigh = (row: unknown) => Buffer.byteLength(JSON.stringify(row)) + 1;
    const fit = <T>(rows: T[], most: number) => { const sent: T[] = []; for (const row of rows.slice(0, most)) { const size = weigh(row); if (size > left) break; left -= size; sent.push(row); } return sent; };
    const slim = (need: Need): Need => need.kind !== "approval" || weigh(need) <= HEAVY ? need : { kind: "approval", id: need.id, agent: need.agent, at: need.at, title: need.title.slice(0, 300),
      detail: pieces ? "" : "Open your OS to review this request.", files: [], mustOpen: [], yes: "Review in your OS", no: need.no, here: false, where: "This one is too long for the phone. Open your OS to look at it." };
    const sent = fit(needs.map(slim), 60);
    seen.clear();
    for (const need of sent) if (need.kind === "approval" && need.here === true && stamps.has(need.id)) seen.set(need.id, stamps.get(need.id)!);
    const day = fit(events, 200);
    if (!features.on("jot")) return { events: day, needs: sent, dontForget: [], reminders: [] };
    const dontForget = fit(jot.list({ kind: "dont-forget" }).items.flatMap((r): DontForget[] => r.daily?.on
      ? [{ id: r.id, text: redact(r.text), by: filedBy(r), done: r.daily.doneToday }] : []), 500);
    const zone = config.jot.timezone, date = dayOf(Date.now(), zone);
    const from = new Date(dayStart(date, zone)).toISOString(), until = new Date(dayStart(addDays(date, 1), zone)).toISOString();
    const reminders = fit(jot.summary().reminders.flatMap((r) => r.dueAt >= from && r.dueAt < until
      ? [{ id: r.id, at: r.dueAt, text: redact(r.text) }] : []), 500);
    return { events: day, needs: sent, dontForget, reminders };
  },
  async answer(p: Methods["needs.answer"]["p"], seen: Seen, handoff: (profile: string, text: string, key: string) => Promise<void>, signal: AbortSignal) {
    if (typeof p.id !== "string") fail("not-found", "That request is no longer waiting.");
    if (p.id.startsWith("approval:")) {
      requireOn(approvalsHere());
      const a = lookup(approvalRows().find((row) => row.id === p.id.slice(9)), "That request is no longer waiting.");
      if (p.answer === "yes" && seen.get(p.id) !== approvalStamp(a)) fail("failed", "Review this request in Approvals in your OS before you allow it.");
      if (p.answer !== "yes" && p.answer !== "no") fail("failed", "Choose Allow once or Decline.");
      try { await approvals.decide(a.id, p.answer === "yes" ? "once" : "deny", signal); }
      catch (error) {
        // (a chat's answer says in plain words why it couldn't count)
        const { code, message } = error as { code?: unknown; message: string };
        if (approvals.fromChat(a) && (code === 404 || code === 409)) fail("not-found", message);
        if (approvals.fromChat(a) && code === 502) fail("busy", message);
        throw error;
      }
    } else {
      requireOn(features.on("crew"));
      const a = lookup(p.id.startsWith("ask:") ? asks.find(p.id.slice(4)) : null, "That question is no longer waiting.");
      if (a.status === "closed") fail("not-found", "That question is no longer waiting.");
      let input: unknown;
      if (a.kind === "go") {
        if (a.status === "waiting" && p.answer === "yes" && seen.get(p.id) !== askStamp(a)) fail("failed", "Review this request in your OS before you choose Go.");
        if (p.answer !== "yes" && p.answer !== "no") fail("failed", "Choose Go or Not now.");
        input = p.answer === "yes" ? "go" : asks.NOT_NOW;
      } else if (p.answer && typeof p.answer === "object" && "answers" in p.answer) {
        if (!questionIntact(a)) fail("failed", "Write your own answer to this question.");
        input = p.answer;
      } else if (p.answer && typeof p.answer === "object" && "choice" in p.answer && typeof p.answer.choice === "string" && /^(0|[1-9]\d*)$/.test(p.answer.choice)) {
        if (!questionIntact(a)) fail("failed", "Write your own answer to this question.");
        input = lookup(a.choices[Number(p.answer.choice)], "Choose one of the answers shown.");
      } else if (p.answer && typeof p.answer === "object" && "say" in p.answer) {
        input = words(p.answer.say, 1000, "Enter an answer under 1,000 characters.");
      } else if (p.answer === "no") input = asks.NOT_NOW;
      else fail("failed", "Choose an answer or write your own.");
      let answer: string;
      try { answer = asks.answerText(a, input); }
      catch (error) {
        if (error instanceof ContentError && error.code === 400) fail("failed", error.message);
        throw error;
      }
      if (a.status === "answered") {
        if (a.answer !== answer) fail("failed", "That question already has a different answer.");
        return {};
      }
      const key = asks.sendKey(a.id);
      const message = phoneHandoff(a, answer, typeof input !== "string");
      if (config.appLine.configured && answer !== asks.NOT_NOW && a.profile) {
        const profile = a.profile;
        await asks.sendThenAnswer(a.id, { answer: input }, () => handoff(profile, message, key));
        if (asks.find(a.id)?.answer !== answer) fail("failed", "That question already has a different answer.");
      } else {
        const result = asks.answer(a.id, { answer: input });
        if (result.send) await handoff(result.send.profile, message, key);
      }
    }
    seen.delete(p.id);
    return {};
  },
  jotList, jotAdd,
  /** `dontForget.tick` ticks one of today's don't-forgets and nothing else; `jot.tick` may change the whole jot. */
  tick(p: Methods["jot.tick"]["p"], device: string, daily = false) {
    if (!daily) return jotEdit(p, device);
    requireOn(features.on("jot"));
    const row = jot.get(p.id);
    if (row.kind !== "dont-forget") fail("failed", "This item can't be checked off.");
    jot.update(row.id, { done: flag(p.done) });
    return {};
  },
};
