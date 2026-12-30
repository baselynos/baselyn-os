// Family on the phone: the family calendar by day, today first, and the family agent's outing and date ideas. Read-only:
// accepting an idea puts a hold on the family's Google calendar and starts the agent planning it, and passing on one
// asks why, so both stay on the OS's own Family screen.
//   ""            today and the next 30 days          ideas         the ideas, what is coming up, the want-to-do list
//   idea/<id>     one idea, whole, with its plan       event/<id>    one event          soon/<id>   one coming-up note
import { addDays, dayOf, daysOf, looking, over, PASS_REASONS, planning, RATINGS, type CalEvent, type ComingUp, type Idea, type Month } from "../../../src/lib/family.ts";
import { AHEAD, familyMonth, lastFamilyMonth } from "../calendar-feed.ts";
import { card, count, cut, definePage, doc, fail, fields, lookup, pathTo, row, say, section, text, to, type PageBlock } from "./kit.ts";

const DAYS = AHEAD, GONE = "That page is no longer there. Go back and open it again.";
/** The month ahead as the OS's own Family screen reads it (on a family copy: the month that came over), with the two
 *  weeks behind it for the outings just done: the one read every phone and page shares (../calendar-feed.ts).
 *  `from` is today. */
async function read(signal: AbortSignal): Promise<{ from: string; month: Month }> {
  let found: { from: string; month: Month };
  try { found = await familyMonth(signal); }
  catch { signal.throwIfAborted(); return fail("failed", "The family calendar could not be read just now. Try again in a minute."); }
  return found;
}

const dayOfIdea = (idea: Idea, month: Month) => dayOf(idea.start, month.tz);
const isOpen = (idea: Idea, today: string, month: Month) => idea.status === "idea" && !idea.blocked?.length && dayOf(idea.end, month.tz) >= today;
const kind = (idea: Idea) => idea.kind === "date" ? "Date idea" : "Idea";
const atHome = (idea: Idea) => idea.where.trim().toLowerCase() === "home";
const times = (idea: Idea) => atHome(idea) ? `${say.clock(idea.start)} to ${say.clock(idea.end)}` : `Leave ${say.clock(idea.start)} · back ${say.clock(idea.end)}`;
const who = (answer: Idea["answer"]) => !answer || answer.role === "owner" ? "You" : answer.by.charAt(0).toUpperCase() + answer.by.slice(1);
function standing(idea: Idea) {
  if (idea.status === "passed") return "Passed on";
  if (idea.status === "idea") return idea.blocked?.length ? "No longer fits" : "";
  if (over(idea)) return "Done";
  return idea.status === "planned" ? "Planned" : planning(idea) ? "Being planned" : "Accepted";
}
const links = (items: { label: string; url: string }[]) => items.flatMap((link) => to.url(link.url) ? [row(cut(link.label, 60) || "A link", { sub: "Opens in your browser", open: to.url(link.url) })] : []);

// ---- the days ----

function eventRow(event: CalEvent, day: string, month: Month, now: number): PageBlock {
  const days = daysOf(event, month.tz), start = event.allDay ? 0 : Date.parse(event.start), end = event.allDay ? 0 : Date.parse(event.end);
  const until = event.allDay ? (days.length > 1 && days.at(-1) !== day ? `through ${say.day(days.at(-1)!)}` : "") : end > start ? `to ${say.clock(end)}` : "";
  const lead = { time: event.allDay ? "All day" : say.clock(start) }, past = !event.allDay && end < now ? { tone: "quiet" as const } : {};
  // a work meeting is only "busy" here, as on the OS's Family screen
  if (event.cal === "work") return row("Busy", { lead, sub: [until, "Work calendar"].filter(Boolean).join(" · "), ...past });
  const held = event.ours?.startsWith("idea:") ? month.ideas.find((idea) => idea.id === event.ours!.slice(5)) : undefined;
  if (held) return row(cut(held.title, 120), { lead, sub: [until, "Accepted outing", cut(held.where, 60)].filter(Boolean).join(" · "), ...past, open: to.path(pathTo("idea", held.id)) });
  return row(cut(event.title, 120), { lead, sub: [until, cut(event.location ?? "", 60), event.busy ? "" : "Free time"].filter(Boolean).join(" · "), ...past, open: to.path(pathTo("event", event.id)) });
}
const ideaRow = (idea: Idea): PageBlock => row(`${kind(idea)}: ${cut(idea.title, 100)}`, {
  lead: { time: say.clock(idea.start) }, sub: [`back ${say.clock(idea.end)}`, standing(idea), cut(idea.where, 60)].filter(Boolean).join(" · "), tone: "quiet", open: to.path(pathTo("idea", idea.id)),
});

const span = (from: string, until: string) => from === until ? say.day(from) : `${say.day(from)} to ${say.day(until)}`;
const soonRow = (note: ComingUp): PageBlock => row(cut(note.title, 120), { sub: [span(note.from, note.to), cut(note.where, 50), cut(note.price, 30)].filter(Boolean).join(" · "), open: to.path(pathTo("soon", note.id)) });
const tabs = (month: Month, today: string, ideas: boolean) => [{ label: "Calendar", path: "", on: !ideas },
  { label: "Ideas", path: "ideas", on: ideas, count: month.ideas.filter((idea) => isOpen(idea, today, month)).length }];
const trouble = (month: Month) => month.copy?.stale ? text("This is the month as it last came over. It is catching up.", "quiet")
  : month.errors.length ? text("One of your calendars could not be read just now, so something may be missing.", "quiet") : null;

async function days(signal: AbortSignal) {
  const { from, month } = await read(signal), now = Date.now();
  const blocks: (PageBlock | null)[] = [trouble(month)];
  const soon = month.comingUp.filter((note) => note.to >= from).sort((a, b) => a.from.localeCompare(b.from)).slice(0, 5);
  if (soon.length) blocks.push(section("Coming Up", soon.length), ...soon.map(soonRow));
  let any = soon.length > 0;
  for (let i = 0; i <= DAYS; i++) {
    const day = addDays(from, i);
    const events = month.events.filter((event) => daysOf(event, month.tz).includes(day)).map((event) => ({ at: event.allDay ? -1 : Date.parse(event.start), block: eventRow(event, day, month, now) }));
    const ideas = month.ideas.filter((idea) => idea.status === "idea" && dayOfIdea(idea, month) === day).map((idea) => ({ at: Date.parse(idea.start), block: ideaRow(idea) }));
    const lines = [...events, ...ideas].sort((a, b) => a.at - b.at).map((line) => line.block);
    any ||= lines.length > 0;
    if (lines.length) blocks.push(section(say.dayHeading(day), events.length || undefined), ...lines);
    else if (i === 0) blocks.push(section(say.dayHeading(day)), text("Nothing on today.", "quiet"));
  }
  return doc("Family", any ? blocks : [], { sub: `Today and the next ${DAYS} days`, tabs: tabs(month, from, false), empty: month.copy && !month.copy.at ? "The family month has not come over to this OS yet." : `Nothing on the family calendar for the next ${DAYS} days.`, every: 300 });
}

// ---- the ideas ----

async function ideas(signal: AbortSignal) {
  const { from, month } = await read(signal), now = Date.now();
  const soonest = (a: Idea, b: Idea) => a.start.localeCompare(b.start);
  const open = month.ideas.filter((idea) => isOpen(idea, from, month)).sort(soonest);
  const accepted = month.ideas.filter((idea) => (idea.status === "accepted" || idea.status === "planned") && !over(idea, now)).sort(soonest);
  const done = month.ideas.filter((idea) => over(idea, now) && dayOf(idea.end, month.tz) >= addDays(from, -14)).sort((a, b) => b.start.localeCompare(a.start));
  const other = month.ideas.filter((idea) => (idea.status === "passed" || (idea.status === "idea" && !!idea.blocked?.length)) && dayOf(idea.end, month.tz) >= from).sort(soonest);
  const line = (idea: Idea): PageBlock => row(cut(idea.title, 120), { sub: `${say.dayHeading(dayOfIdea(idea, month))} · ${times(idea)}`, value: standing(idea), ...(idea.status === "passed" || idea.blocked?.length ? { tone: "quiet" as const } : {}),
    open: to.path(pathTo("idea", idea.id)) });
  const soon = month.comingUp.filter((note) => note.to >= from).sort((a, b) => a.from.localeCompare(b.from)).slice(0, 20);
  return doc("Family", [
    trouble(month),
    ...(open.length ? [section("To Look At", open.length), ...open.slice(0, 30).map((idea) => card(cut(idea.title, 120), {
      label: `${kind(idea)} · ${say.dayHeading(dayOfIdea(idea, month))}`, open: to.path(pathTo("idea", idea.id)),
      body: [times(idea), cut(idea.where, 80), [idea.price, idea.total && `${idea.total} in all`].filter(Boolean).join(" · "), cut(idea.why[0] ?? "", 160)].filter(Boolean).join("\n"),
    }))] : []),
    ...(accepted.length ? [section("Accepted", accepted.length), ...accepted.slice(0, 30).map(line)] : []),
    ...(done.length ? [section("Just Done", done.length), ...done.slice(0, 10).map(line)] : []),
    ...(soon.length ? [section("Coming Up", soon.length), ...soon.map(soonRow)] : []),
    ...(month.wishes.length ? [section("Want to Do", month.wishes.length), ...month.wishes.slice(0, 30).map((wish) => row(cut(wish.title, 120), {
      sub: [wish.by ? `by ${say.day(wish.by)}` : "any time soon", cut(wish.where, 50), cut(wish.note, 120)].filter(Boolean).join(" · "), value: looking(wish, now) ? "Finding a time" : undefined }))] : []),
    ...(other.length ? [section("Not Going Ahead", other.length), ...other.slice(0, 30).map(line)] : []),
  ], { sub: count(open.length, "idea") + " to look at", tabs: tabs(month, from, true), empty: `No ideas from ${month.agent.name} right now.`, every: 300 });
}

async function oneIdea(id: string, signal: AbortSignal) {
  const { month } = await read(signal), idea = lookup(month.ideas.find((found) => found.id === id), "That idea is no longer there."), agent = month.agent.name;
  const clash = (idea.blocked ?? []).map((busy) => `${busy.cal === "work" ? "A work meeting" : cut(busy.title, 80)}, ${busy.allDay ? "all day" : `${say.clock(busy.start)} to ${say.clock(busy.end)}`}`);
  const reason = idea.answer?.reason ? `: ${PASS_REASONS[idea.answer.reason].toLowerCase()}` : "";
  const plan = idea.plan, turn = idea.agent;
  return doc(cut(idea.title, 120), [
    idea.status === "idea" && clash.length ? card("It no longer fits", { tone: "alert", body: `It now runs into:\n${clash.join("\n")}` }) : null,
    idea.status === "idea" && !clash.length ? text(`To accept it or pass on it, open Family on your OS. Accepting puts it on the family calendar and has ${agent} plan it.`, "quiet") : null,
    idea.status === "passed" ? text(`${who(idea.answer)} passed on this one${reason}.`, "quiet") : null,
    idea.status === "accepted" && !over(idea) ? text(planning(idea) ? `Accepted. ${agent} is planning it.` : turn?.error ? `Accepted. The planning did not finish: ask ${agent} again from Family on your OS.` : "Accepted. It is on the family calendar.", "quiet") : null,
    fields(
      { label: "Day", value: say.dayHeading(dayOfIdea(idea, month)) }, { label: atHome(idea) ? "When" : "Leave and back", value: atHome(idea) ? times(idea) : `${say.clock(idea.start)} · ${say.clock(idea.end)}` },
      { label: "Where", value: idea.where }, { label: "Price", value: idea.price }, { label: idea.kind === "date" ? "Total, the two of you" : "Total, all of you", value: idea.total },
      { label: "Drive", value: idea.drive }, { label: "Weather", value: idea.weather }, { label: "Accepted by", value: idea.status === "accepted" || idea.status === "planned" ? who(idea.answer) : "" },
    ),
    ...(idea.why.length ? [section("Why This One"), text(idea.why.map((why) => `• ${why}`).join("\n"))] : []),
    idea.note ? text(idea.note) : null,
    ...links(idea.links),
    ...(plan ? [section("The Plan"), plan.steps.length ? text(plan.steps.map((step, i) => `${i + 1}. ${step}`).join("\n")) : null, plan.note ? text(plan.note) : null, ...links(plan.links),
      ...(plan.checkout ? links([plan.checkout]).map((block) => block.kind === "row" ? { ...block, sub: "Paying is yours. Opens in your browser" } : block) : [])] : []),
    ...(idea.feedback ? [section("How It Went"), fields({ label: "You said", value: RATINGS[idea.feedback.rating] }, { label: "Note", value: idea.feedback.note })] : []),
    over(idea) && !idea.feedback ? text("How was it? Say so in Family on your OS.", "quiet") : null,
  ], { sub: [`${agent}'s ${idea.kind === "date" ? "date idea" : "idea"}`, standing(idea)].filter(Boolean).join(" · ") });
}

async function oneEvent(id: string, signal: AbortSignal) {
  const { month } = await read(signal), event = lookup(month.events.find((found) => found.id === id && found.cal === "family"), "That event is no longer on the calendar.");
  const days = daysOf(event, month.tz), start = Date.parse(event.start), end = Date.parse(event.end);
  const when = event.allDay ? (days.length > 1 ? `${say.day(days[0])} through ${say.day(days.at(-1)!)}, all day` : `${say.dayHeading(days[0])}, all day`)
    : `${say.when(start)} to ${dayOf(end, say.tz) === dayOf(start, say.tz) ? say.clock(end) : say.when(end)}`;
  return doc(cut(event.title, 120), [
    fields({ label: "When", value: when }, { label: "Where", value: event.location }, { label: "Repeats", value: event.recurring ? "Yes" : "" }, { label: "Counts as", value: event.busy ? "" : "Free time" }),
    ...(event.notes?.trim() ? [section("Notes"), text(event.notes.trim())] : []),
    event.link && to.url(event.link) ? row("Open it in Google Calendar", { sub: "Opens in your browser", open: to.url(event.link) }) : null,
  ], { sub: "Family calendar" });
}

async function oneSoon(id: string, signal: AbortSignal) {
  const { month } = await read(signal), note = lookup(month.comingUp.find((found) => found.id === id), "That note is no longer there.");
  return doc(cut(note.title, 120), [
    fields({ label: "When", value: span(note.from, note.to) }, { label: "Where", value: note.where }, { label: "Price", value: note.price }, { label: "About", value: note.tags.join(", ") }),
    note.note ? text(note.note) : null,
    ...links(note.links),
  ], { sub: "Coming up" });
}

export default definePage({
  area: "family",
  // The same ideas the tab counts, using a calendar read already made for Today or an area page.
  fact() {
    const found = lastFamilyMonth();
    return { fact: found ? count(found.month.ideas.filter((idea) => isOpen(idea, found.from, found.month)).length, "idea") : "Family calendar" };
  },
  page(ctx) {
    const [first, id, more] = ctx.parts;
    if (!first) return days(ctx.signal);
    if (first === "ideas" && !id) return ideas(ctx.signal);
    if (id && !more) {
      if (first === "idea") return oneIdea(id, ctx.signal);
      if (first === "event") return oneEvent(id, ctx.signal);
      if (first === "soon") return oneSoon(id, ctx.signal);
    }
    return fail("not-found", GONE);
  },
});
