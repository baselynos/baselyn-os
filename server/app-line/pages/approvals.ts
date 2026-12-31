// Approvals on the phone: what is waiting on the owner, and what was answered lately and how it went. Read-only:
// each waiting row opens its own card in Today, where the owner can answer.
// A request is shown by its one line, who asked, when, and how it went. What it wanted to run, why, what the agent
// wrote with it and what the owner answered are never on these pages, waiting or settled: the one place a phone is
// shown a command is Today's card for a request that is waiting, under Today's own rule (../today.ts).
//   ""           what waits, then what was answered lately
//   ok/<id>      one request to run something (from the approvals store)
//   ask/<id>     one ask from the crew (a go on a step, or a question)
import * as approvals from "../../approvals.ts";
import * as asks from "../../asks.ts";
import { config } from "../../config.ts";
import { approvalRows, askLine, needId } from "../today.ts";
import { count, cut, definePage, doc, fail, fields, finder, lookup, pathTo, row, say, section, slice, text, to, type PageBlock, type PageCtx } from "./kit.ts";

type Request = approvals.Item;
type Ask = asks.Ask;
/** One line of either list: a request to run something, or an ask. */
type Line = { path: string; need?: string; title: string; who: string; face: string | null; asked: number; settled: number | null; ends: number | null; went: string; where: string };

const answerRow = (need: string) => row("Answer in Today", { open: to.need(need) });
// how a request ended, in a word or two (never the store's own status)
const WENT: Record<approvals.Outcome, string> = { waiting: "Waiting", approved: "Allowed", denied: "Declined", expired: "Ran out", gone: "Not needed", closed: "Closed" };
// (a yes given in the chat itself can be for longer than the one step: this page says so)
const went = (item: Request) => item.lasts === "chat" ? "Allowed for the chat" : WENT[item.outcome];
const WHERE: Record<string, string> = { discord: "on Discord", imessage: "by text", os: "on your OS", other: "somewhere else" };
const ms = (at: string | null) => { const found = at ? Date.parse(at) : NaN; return Number.isFinite(found) ? found : null; };

// the agent's own face: the store names the first agent its own way, so it is matched back to a profile of this OS
function faceOf(agentId: string) {
  const known = (id: string | null | undefined) => config.hermes.profiles.find((profile) => profile.id === id)?.id ?? null;
  return known(agentId) ?? known(asks.profileOf(agentId)) ?? known(config.approvals.profile);
}
const requestTitle = (item: Request) => item.outcome === "waiting" || item.chat ? item.title : approvals.historyTitle(item);
const ofRequest = (item: Request): Line => ({
  path: pathTo("ok", item.id), title: requestTitle(item), who: item.agent, face: item.chat?.profile ?? faceOf(item.agentId), asked: item.created, settled: item.outcome === "waiting" ? null : item.answeredAt ?? item.created,
  need: item.outcome === "waiting" ? needId("approval", item.id) : undefined,
  ends: item.outcome === "waiting" ? item.expires : null, went: went(item), where: item.where && (item.outcome === "approved" || item.outcome === "denied") ? WHERE[item.where] : "",
});
const askWent = (ask: Ask) => ask.status === "waiting" ? "Waiting" : ask.status === "closed" ? "Closed" : ask.kind === "go" && ask.answer === "go" ? "Go" : ask.answer === asks.NOT_NOW ? "Not now" : "Answered";
const ofAsk = (ask: Ask): Line => ({
  path: pathTo("ask", ask.id), title: askLine(ask), who: ask.agent, face: ask.profile ?? asks.profileOf(ask.agentId), asked: ms(ask.created) ?? 0,
  need: ask.status === "waiting" ? needId("ask", ask.id) : undefined,
  settled: ask.status === "waiting" ? null : ms(ask.answeredAt) ?? ms(ask.closedAt) ?? ms(ask.created), ends: null, went: askWent(ask), where: "",
});

/** Both lists, as the OS's own Approvals screen has them. (Asks belong to Crew, and Approvals is only on while Crew is.) */
function read() {
  const store = approvals.list(), crew = asks.list();
  // (only what Today offers waits here: the plugin's while the agent asks through this OS, and what is asked in a chat)
  const pending = approvalRows();
  return {
    state: store.status.state, agent: store.status.agent, unread: !!store.error,
    waiting: [...pending.map(ofRequest), ...crew.waiting.map(ofAsk)].sort((a, b) => (a.ends ?? Infinity) - (b.ends ?? Infinity) || a.asked - b.asked),
    answered: [...store.history.map(ofRequest), ...crew.recent.map(ofAsk)].sort((a, b) => (b.settled ?? 0) - (a.settled ?? 0)),
  };
}

const lineRow = (line: Line): PageBlock => row(cut(line.title, 140), {
  id: line.path, lines: 2, open: line.need ? to.need(line.need) : to.path(line.path), ...(line.face ? { lead: { face: line.face } } : {}),
  ...(line.settled === null
    ? { sub: [line.who, `asked ${say.ago(line.asked)}`, line.ends ? `runs out ${say.clock(line.ends)}` : ""].filter(Boolean).join(" · ") }
    : { sub: [line.who, say.when(line.settled), line.where].filter(Boolean).join(" · "), value: line.went, ...(line.went === "Ran out" || line.went === "Not needed" || line.went === "Closed" ? { tone: "quiet" as const } : {}) }),
});

// why nothing would show here, when the agent does not ask through this OS
const stateNote = (state: string, agent: string) => state === "off" ? `Approvals are off for ${agent}, so ${agent} never stops to ask you first. Any other agent that stops to ask shows up here.`
  : state === "elsewhere" ? `What an agent stops to ask in a chat shows up here. One ${agent} asks on Discord or in a terminal is answered there.`
  : state === "unknown" ? `It is not clear whether approvals are on for ${agent}. Look at Approvals on your OS.` : "";

function list(ctx: PageCtx) {
  const all = read(), find = ctx.q, has = finder(find);
  const matches = (line: Line) => has(line.title, line.who, line.went);
  const waiting = all.waiting.filter(matches), answered = all.answered.filter(matches);
  const { rows, next } = slice(answered, ctx.cursor);
  if (ctx.cursor) return doc("Approvals", rows.map(lineRow), { next });
  const note = stateNote(all.state, all.agent);
  return doc("Approvals", [
    all.unread ? text("The requests could not be read just now.", "quiet") : null,
    note && !find ? text(note, "quiet") : null,
    ...(waiting.length ? [section("Waiting on You", waiting.length, true), ...waiting.map(lineRow)]
      : answered.length && !find ? [section("Waiting on You", 0), text("Nothing is waiting.", "quiet")] : []),
    ...(rows.length ? [section("Answered Lately", answered.length), ...rows.map(lineRow)] : []),
  ], { sub: all.waiting.length ? count(all.waiting.length, "waiting", "waiting") : "Nothing waiting", search: { hint: "Find a request" }, next, every: 30,
    empty: find ? "No request matches that." : "Nothing is waiting, and nothing has been asked yet." });
}

function request(id: string) {
  const { pending, history } = approvals.list();
  const item = lookup([...pending, ...history].find((found) => found.id === id), "That request is no longer kept.");
  const waiting = item.outcome === "waiting";
  const sent = [item.discord === "sent" ? "Discord" : "", item.imessage === "sent" ? "a text to you" : ""].filter(Boolean).join(" and ");
  const after = item.outcome === "expired" ? `Nobody answered in time, so ${item.agent} was told no.`
    : item.outcome === "gone" ? `${item.agent} stopped waiting for this one, so there is nothing to answer.`
    : item.outcome === "closed" ? (item.where ? `It was answered, but ${item.agent} had already moved on.` : `${item.agent} closed this request without an answer.`) : "";
  return doc(cut(requestTitle(item), 90), [
    fields(
      { label: "Who asks", value: item.agent },
      { label: "Asked", value: say.when(item.created) },
      { label: "Runs out", value: waiting ? say.when(item.expires) : null },
      { label: "How it went", value: waiting ? null : went(item) },
      { label: "Answered", value: item.answeredAt ? [say.when(item.answeredAt), item.where ? WHERE[item.where] : ""].filter(Boolean).join(" · ") : null },
      { label: `${cut(item.agent, 30)} picked it up`, value: item.pickedUp ? say.when(item.pickedUp) : null },
      { label: "Also sent to", value: sent },
    ),
    after ? text(after, "quiet") : null,
    waiting && approvalRows().some((row) => row.id === item.id) ? answerRow(needId("approval", item.id)) : text("What it wanted to run is in Approvals on your OS.", "quiet"),
  ], { sub: waiting ? `${item.agent} asks · runs out ${say.clock(item.expires)}` : `${item.agent} · ${went(item)}`, ...(waiting ? { every: 15 } : {}) });
}

function ask(id: string) {
  const item = lookup(asks.find(id), "That ask is no longer kept.");
  const waiting = item.status === "waiting", settled = ms(item.answeredAt) ?? ms(item.closedAt);
  return doc(cut(askLine(item), 90), [
    fields(
      { label: "Who asks", value: item.agent },
      { label: "What it is", value: item.kind === "go" ? "It wants your go on a step" : "A question" },
      { label: "Asked", value: say.when(item.created) },
      { label: "How it went", value: waiting ? null : askWent(item) },
      { label: item.status === "closed" ? "Closed" : "Answered", value: waiting ? null : say.when(settled) },
    ),
    item.discord && to.url(item.discord) ? row("Where it asked on Discord", { open: to.url(item.discord) }) : null,
    waiting ? answerRow(needId("ask", item.id)) : text("What it asked and what you answered are in Approvals on your OS.", "quiet"),
  ], { sub: waiting ? `${item.agent} asks` : `${item.agent} · ${askWent(item)}`, ...(waiting ? { every: 15 } : {}) });
}

export default definePage({
  area: "approvals",
  fact() {
    const waiting = read().waiting.length;
    return waiting ? { fact: `${waiting} waiting`, count: waiting, alert: true } : { fact: "Nothing waiting" };
  },
  page(ctx) {
    const [kind, id, extra] = ctx.parts;
    if (!kind) return list(ctx);
    if (kind === "ok" && id && !extra) return request(id);
    if (kind === "ask" && id && !extra) return ask(id);
    return fail("not-found", "That page is no longer there. Go back and open it again.");
  },
});
