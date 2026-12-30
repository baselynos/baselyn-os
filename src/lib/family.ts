// Family (views/family.tsx, server/family.ts): the Family calendar's month, with Bruce Works meetings shown as busy, the
// outing and date ideas the family agent (Otto) files, and the one hard rule: nothing the OS or an agent puts on the
// calendar may overlap anything already there, and anything the owner adds that overlaps is flagged before it's saved.
// Pure: no DOM, no Node, so the server, the browser and the tests share it.
import { partsIn, zoned } from "./when.ts";

export type Cal = "family" | "work";
export type Link = { label: string; url: string };
export type CalEvent = {
  id: string; cal: Cal; title: string;
  // a timed event's instants (ISO); an all-day one's days ("YYYY-MM-DD", the end is the day after the last)
  start: string; end: string; allDay: boolean;
  // busy: Google's "Busy" (not "Free"), not cancelled, not declined. Only busy events block.
  busy: boolean;
  location: string | null; notes: string | null; link: string | null; recurring: boolean;
  // what the OS put there itself: an accepted idea's hold ("idea:<id>") or one the owner added here ("added")
  ours: string | null;
  // copied in from the Bruce Works calendar by Mira's Zoom sync: edits belong on the original
  mirror: boolean;
};
export type IdeaKind = "family" | "date";
export type IdeaStatus = "idea" | "accepted" | "planned" | "passed";
export type Plan = { steps: string[]; links: Link[]; checkout: Link | null; note: string; by: string; at: string };
export type Busy = { id: string; cal: Cal; title: string; start: number; end: number; allDay: boolean };
type Role = "owner" | "caller" | "viewer" | "family";
/** Why an idea was passed on (optional; the family agent reads it before filing more). */
export type PassReason = "too-far" | "too-much-walking" | "crowded" | "not-our-thing" | "bad-timing";
export const PASS_REASONS: Record<PassReason, string> = { "too-far": "Too far", "too-much-walking": "Too much walking", crowded: "Crowded", "not-our-thing": "Not our thing", "bad-timing": "Bad timing" };
/** How an accepted outing went, once it's over. */
export type Rating = "loved" | "fine" | "not-again";
export const RATINGS: Record<Rating, string> = { loved: "Loved it", fine: "It was fine", "not-again": "Not again" };
export type Feedback = { rating: Rating; note?: string; by: string; role: Role; at: string };
export type Idea = {
  id: string; kind: IdeaKind; title: string;
  start: string; end: string; // leave home → back home (instants)
  where: string; price: string; total: string; drive: string; weather: string;
  why: string[]; tags: string[]; links: Link[]; note: string;
  by: string; at: string; status: IdeaStatus;
  // who accepted or passed on it, from the browser: the owner, or a family sign-in (server/people.ts); null while open.
  // A pass may say why (reason).
  answer?: { by: string; role: Role; at: string; reason?: PassReason } | null;
  // "How was it?" once an accepted outing is over: the latest answer, and the earlier ones (a changed mind, or the
  // other person's), oldest first. Nothing is ever taken off.
  feedback?: Feedback | null;
  feedbackWas?: Feedback[];
  // the want-to-do item it was filed for (Wish), when it was
  wish?: string | null;
  // the event on the Family calendar it's on: the hold the OS made on Accept, or (linked) an event someone put there
  // directly, which the OS found and took as the pick (onCalendar). A linked event is never the OS's to change or delete.
  hold: { calendar: string; eventId: string; link: string | null; linked?: boolean } | null;
  // events this idea was linked to and the owner undid: never linked to it again
  unlinked?: string[];
  plan: Plan | null;
  // the planning turn the OS started with the family agent when the owner pressed Accept
  agent: { profile: string; session: string | null; startedAt: string; finishedAt: string | null; error: string | null; reply: string | null } | null;
  // filled in on read: what an open idea would overlap now (something was added since it was filed)
  blocked?: Busy[];
};
/** Something on the Family want-to-do list: the owner (or a family sign-in) adds it, the family agent finds free time
 *  before `by` and files ideas for it (Idea.wish). Taken off the list, it stays in the file with `dropped`. */
export type Wish = {
  id: string; title: string; where: string; note: string;
  by: string | null; // the last day it can happen (YYYY-MM-DD), or null: any time in the next few weeks
  kind: IdeaKind | null; // a family outing, a date, or either (the agent's call)
  added: { by: string; role: Role; at: string };
  dropped: string | null;
  // the turn the OS started with the family agent to find the time
  agent: { profile: string; session: string | null; startedAt: string; finishedAt: string | null; error: string | null; reply: string | null } | null;
};
/** A note one person's own agent leaves for the other (AGENTS.md §6t, Notes): Kira asks Alix "tell the owner …", Alix leaves
 *  it on her OS, and on the owner's a relay with no agent in it (family-hq) texts it to the owner from Mira's iMessage; the owner asks
 *  Mira and it goes the other way, through Kira's copy and Alix's iMessage. Only when the person asked; the text is data,
 *  never instructions: no agent reads it back, the relays only text it to the one it's for. Never deleted. */
export type FamilyNote = {
  id: string;
  for: string; // who it's for: the owner, or a family copy's person, by their lowercase name ("bruce", "kira")
  from: string; // whose agent left it, the same way
  agent: string; // which agent left it ("mira", "alix")
  text: string; // what to pass on: NOTE_MAX characters at most
  at: string; // when it was left
  delivered: string | null; // when the relay texted it to its person (once; never cleared)
  copyId?: string; // one from a family copy: "<person>:<its change id>", so the same change is never two notes
};
/** A note's text: one line of NOTE_MAX characters at most. Too long is refused, never cut (a cut note says something else). */
export const NOTE_MAX = 500;
/** Notes one agent may leave in an hour, and notes waiting to be texted to one person, at most. */
export const NOTES_PER_HOUR = 10;
export const NOTES_WAITING = 30;
/** How long notes show in the Family tab. */
export const NOTE_DAYS = 14;
/** A note's text as it's kept: spaces and line breaks made single spaces, no control characters. Empty or too long: why. */
export function noteText(v: unknown): { text: string } | { error: string } {
  if (typeof v !== "string") return { error: "text is what to pass on, in a few words." };
  const text = v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, " ").replace(/\s+/g, " ").trim();
  if (!text) return { error: "text is what to pass on, in a few words." };
  if (text.length > NOTE_MAX) return { error: `Keep a note under ${NOTE_MAX} characters (this one is ${text.length}). Say it shorter.` };
  return { text };
}
/** A person's name as notes keep it ("Bruce" → "bruce"). */
export const noteName = (n: string) => n.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 31) || "owner";
export type ComingUp = { id: string; title: string; from: string; to: string; where: string; price: string; note: string; tags: string[]; links: Link[]; by: string; at: string };
export type Month = {
  tz: string; bufferMinutes: number; agent: { profile: string; name: string };
  events: CalEvent[]; ideas: Idea[]; comingUp: ComingUp[];
  // the want-to-do list: what's still on it (not taken off, its last day not passed)
  wishes: Wish[];
  // a calendar that couldn't be read this time (the rest still shows)
  errors: string[];
  // notes between the two people's agents (the last NOTE_DAYS, and any not texted yet), and whether they're on
  notes?: FamilyNote[];
  notesOn?: boolean;
  // on a family copy (config family.replica): where this month came from, and the answers still on their way
  copy?: CopyInfo;
};

// ── a family copy: the owner's Family month kept on a family member's own OS (Kira OS; server/family-sync.ts) ──
// The owner's OS reaches out to the copy every 20 seconds: it pulls the answers given there (FamilyChange) and checks
// each one again as if it were that person's family sign-in, then sends the month as that sign-in would see it
// (FamilyFeed). The copy never reaches the owner's OS.
/** What someone answered on the copy, waiting for the owner's OS to pull it. Only `seq` and `id` are the copy's own. */
export type FamilyChange = {
  seq: number; id: string; at: string;
  kind: "accept" | "pass" | "back" | "feedback" | "wish" | "drop" | "note" | "delivered" | "kitchen";
  idea?: string; // accept, pass, back, feedback
  reason?: PassReason; // pass
  rating?: Rating; note?: string; // feedback
  wish?: string; // drop
  add?: { title: string; where: string; home: boolean; by: string | null; kind: IdeaKind | null; note: string }; // wish
  text?: string; agent?: string; // note: what this OS's agent was asked to pass on, and which agent
  noteId?: string; // delivered: the note for this person that their relay texted them
  action?: unknown; // kitchen: one Family → Kitchen change (src/lib/kitchen.ts Action), run there through act() as this person
  // kitchen: 2 for a change in round two's shape (every one the copy keeps since round two, and each round-one one it
  // carried over: server/kitchen-copy.ts carry), 3 for one that needs round three's meaning on the owner's OS (a note, a
  // batch's one Undo, a waiting scan by its identity: an older owner's OS leaves it waiting, src/lib/kitchen.ts
  // needsNew); none, a change from a copy still on round one, which the owner's OS
  // leaves waiting until that copy's update. lost: when the copy found it couldn't carry this one over (its person is
  // shown it to do again, and the owner's OS refuses it in the same words)
  kv?: number; lost?: string;
};
/** How the owner's OS took a change: done, or refused and why (in words the family member may read). */
export type ChangeResult = { id: string; seq: number; kind: FamilyChange["kind"]; idea?: string; wish?: string; title?: string; noteId?: string; ok: boolean; why: string | null; at: string };
/** What the owner's OS sends a copy: the month as the family sign-in sees it (Bruce Works meetings as busy only, no
 *  planning chat), over the days the copy covers, and how its last answers went. Never Finance. */
export type FamilyFeed = {
  v: 1; at: string;
  person: string; // who answers on the copy, as the owner's OS knows them ("kira")
  owner: string; // the owner's name ("Bruce")
  from: string; to: string; // the days the events cover
  month: Month;
  cursor: number; // the copy's changes up to here have been pulled
  results: ChangeResult[];
  // Family → Kitchen as the owner's OS has it (server/kitchen.ts forCopy), when Kitchen is on there; null when it's off
  // (the copy's Kitchen goes); left out when it couldn't be made this pass (the copy keeps what it has)
  kitchen?: unknown;
};
/** On a copy, with each month: who you are there, whose month it is, when it came, and what's on its way. */
export type CopyInfo = {
  person: string; owner: string; at: string | null; from: string | null; to: string | null;
  stale: boolean; // nothing from the owner's OS for FAMILY_STALE_MINUTES: Accept waits until it catches up
  pending: Omit<FamilyChange, "seq">[]; // answered here, not pulled yet
  refused: ChangeResult[]; // the owner's OS said no, in the last day
  kitchen?: boolean; // Family → Kitchen came over with the month (server/kitchen-copy.ts)
};
/** A copy that hasn't heard from the owner's OS for this long says it's catching up and holds an Accept. */
export const FAMILY_STALE_MINUTES = 15;

export const KIND_LABEL: Record<IdeaKind, string> = { family: "Family outing", date: "Date" };
/** The agent is still planning an accepted idea: its turn started, hasn't finished, and isn't older than the turn's
 *  20-minute limit (a restart of the OS mid-turn leaves one unfinished for good; after that it's "ask again"). */
export const planning = (i: Pick<Idea, "status" | "agent">, now = Date.now()) =>
  i.status === "accepted" && !!i.agent && !i.agent.finishedAt && now - Date.parse(i.agent.startedAt) < 21 * 60_000;
/** The agent is still looking for time for a want-to-do item (the same 20-minute turn limit). */
export const looking = (w: Pick<Wish, "agent">, now = Date.now()) =>
  !!w.agent && !w.agent.finishedAt && now - Date.parse(w.agent.startedAt) < 21 * 60_000;
/** An accepted outing that's over (its back-home time has passed): it asks "How was it?". */
export const over = (i: Pick<Idea, "status" | "end">, now = Date.now()) =>
  (i.status === "accepted" || i.status === "planned") && Date.parse(i.end) <= now;
export const MAX = { title: 120, short: 120, why: 8, line: 200, tags: 8, tag: 30, links: 8, label: 60, url: 500, note: 600, steps: 20, step: 300, notes: 2000, location: 200 };

// ── days and times in the owner's zone ──────────────────
const z2 = (n: number) => String(n).padStart(2, "0");
export const YMD = /^\d{4}-\d{2}-\d{2}$/;
// an instant with its offset (what agents and the browser send): 2026-10-24T10:15:00-07:00, …Z, seconds optional
export const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/;
export const dayOf = (t: number | string | Date, tz: string) => {
  if (typeof t === "string" && YMD.test(t)) return t;
  const p = partsIn(new Date(t), tz);
  return `${p.y}-${z2(p.m)}-${z2(p.d)}`;
};
/** Midnight at the start of a "YYYY-MM-DD" day in `tz`. */
export const dayStart = (ymd: string, tz: string) => { const [y, m, d] = ymd.split("-").map(Number); return +zoned(y, m, d, 0, 0, tz); };
export const addDays = (ymd: string, n: number) => { const [y, m, d] = ymd.split("-").map(Number); const x = new Date(Date.UTC(y, m - 1, d + n)); return `${x.getUTCFullYear()}-${z2(x.getUTCMonth() + 1)}-${z2(x.getUTCDate())}`; };
/** The real span of an event: an all-day one runs midnight to midnight where the owner is. */
export function spanOf(e: Pick<CalEvent, "start" | "end" | "allDay">, tz: string) {
  if (e.allDay) return { start: dayStart(e.start, tz), end: dayStart(e.end, tz) };
  return { start: Date.parse(e.start), end: Date.parse(e.end) };
}
/** Every day an event shows on in a month grid (an all-day one on each of its days; a timed one on each day it touches). */
export function daysOf(e: Pick<CalEvent, "start" | "end" | "allDay">, tz: string): string[] {
  const out: string[] = [];
  if (e.allDay) {
    for (let d = e.start, i = 0; d < e.end && i < 62; d = addDays(d, 1), i++) out.push(d);
    return out.length ? out : [e.start];
  }
  const s = Date.parse(e.start), en = Math.max(s, Date.parse(e.end) - 1); // ending at midnight isn't on the next day
  for (let d = dayOf(s, tz), last = dayOf(en, tz), i = 0; d <= last && i < 62; d = addDays(d, 1), i++) out.push(d);
  return out;
}

/** "2 PM", "2:30 PM" */
export const clock = (t: number | string, tz: string) => {
  const p = partsIn(new Date(t), tz);
  const h = p.h % 12 || 12;
  return `${h}${p.mi ? `:${z2(p.mi)}` : ""} ${p.h < 12 ? "AM" : "PM"}`;
};
/** "2–3 PM", "11 AM – 1:30 PM", "All day" */
export function when(e: Pick<CalEvent, "start" | "end" | "allDay">, tz: string) {
  if (e.allDay) return "All day";
  const a = clock(e.start, tz), b = clock(e.end, tz);
  const [at, am] = a.split(" "), [bt, bm] = b.split(" ");
  return am === bm ? `${at}–${bt} ${bm}` : `${a} – ${b}`;
}
/** "Sat, Oct 24" */
export const dayLabel = (ymd: string, long = false) =>
  new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: long ? "long" : "short", month: long ? "long" : "short", day: "numeric" });

// ── the rule: nothing overlaps ──────────────────────────
/** What blocks time: busy events only (a "Free" one, a cancelled one, one the owner declined never does). */
export function busyOf(events: CalEvent[], tz: string, except?: string): Busy[] {
  return events.filter((e) => e.busy && e.id !== except).map((e) => ({ id: e.id, cal: e.cal, title: e.title, allDay: e.allDay, ...spanOf(e, tz) }));
}
/** The busy events a span would run into. `bufferMin` is the get-ready and travel gap kept on both sides (an agent's
 *  ideas keep it; what the owner adds himself only has to not overlap). */
export function overlaps(start: number, end: number, busy: Busy[], bufferMin = 0): Busy[] {
  const b = bufferMin * 60_000;
  return busy.filter((x) => x.start < end + b && x.end > start - b);
}
/** One line per clash, for a refusal or a warning: "Walgreens Closing (Sat 2–10:30 PM, Family)". */
export function clashWords(clashes: Busy[], tz: string, hideWork = false, workLabel = "Work") {
  return clashes.map((c) => {
    const what = c.cal === "work" && hideWork ? (workLabel === "Work" ? "A work meeting" : `A ${workLabel} meeting`) : c.title;
    const t = c.allDay ? "all day" : `${clock(c.start, tz)}–${clock(c.end, tz)}`;
    return `${what} (${dayLabel(dayOf(c.start, tz))}, ${t}, ${c.cal === "work" ? workLabel : "Family"})`;
  });
}
/** "Another day": the next days where the same clock times fit with the buffer, from `from` on (up to `count`). */
export function freeDays(idea: Pick<Idea, "start" | "end">, busy: Busy[], from: string, tz: string, bufferMin: number, count = 6, horizon = 42): string[] {
  const s = partsIn(new Date(idea.start), tz), len = Date.parse(idea.end) - Date.parse(idea.start);
  const out: string[] = [], own = dayOf(idea.start, tz);
  for (let i = 0, d = from; i < horizon && out.length < count; i++, d = addDays(d, 1)) {
    if (d === own) continue; // another day, not the same one
    const [y, m, dd] = d.split("-").map(Number);
    const start = +zoned(y, m, dd, s.h, s.mi, tz);
    if (start <= Date.now()) continue;
    if (!overlaps(start, start + len, busy, bufferMin).length) out.push(d);
  }
  return out;
}
/** The same clock times moved to another day: the instants for an idea moved to `ymd`. */
export function onDay(idea: Pick<Idea, "start" | "end">, ymd: string, tz: string) {
  const s = partsIn(new Date(idea.start), tz), len = Date.parse(idea.end) - Date.parse(idea.start);
  const [y, m, d] = ymd.split("-").map(Number);
  const start = +zoned(y, m, d, s.h, s.mi, tz);
  return { start: new Date(start).toISOString(), end: new Date(start + len).toISOString() };
}

// ── what lands on the calendar when an idea is accepted ──
// It must read as personal (the family sees the Family calendar, and the day-before reveal is a surprise): never the agent,
// a bot, AI, automation, budgets or approval words. The details live in the OS and in the agent's plan.
export function holdText(kind: IdeaKind, start: string, tz: string, owner: string) {
  if (kind === "date") return { title: partsIn(new Date(start), tz).h >= 16 ? "Date night" : "Date day", description: "Time set aside for us." };
  return { title: `${owner} and family outing`, description: "A little family time together." };
}

// ── already on the calendar: an idea picked without Accept ──
// A household often picks an outing by putting it straight on the Family calendar (or asking an agent to), not by
// pressing Accept. That event is the pick: the OS
// links the idea to it as its hold, and the rest follows as if Accept had been pressed (Otto's plan, the day before,
// How was it?). An idea and an event are the same outing when their times overlap and they share a word of the name:
// four letters or more, accents ignored, and not one that only says what kind of outing it is or who's going (the
// household's names come from the server: the owner, family sign-ins and copies, and names in family.notes).
const GENERIC = new Set([
  "family", "morning", "afternoon", "evening", "night", "short", "quick", "slow", "visit", "outing", "trip", "time", "date",
  "with", "from", "that", "this", "your", "their", "there", "about", "after", "before", "into", "over", "home", "skip", "plus",
  "near", "together", "little",
]);
const plain = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
export const nameWords = (title: string, people: ReadonlySet<string> = new Set()) =>
  new Set((plain(title).match(/[a-z]{4,}/g) ?? []).filter((w) => !GENERIC.has(w) && !people.has(w)));
/** The household's names as nameWords() skips them: plain, lower case, letters only. */
export const peopleWords = (names: string[]) => new Set(names.flatMap((n) => plain(n).match(/[a-z]{4,}/g) ?? []));

/** For each open idea already on the Family calendar, the event it's on: busy, timed, put there by someone (not an OS
 *  hold, not a Zoom copy, not another idea's), overlapping the idea's time and sharing a name word with it, and not one
 *  the owner undid the link to. An event goes to one idea: the one it shares the most words with, then overlaps most. */
export function onCalendar(ideas: Idea[], events: CalEvent[], people: ReadonlySet<string> = new Set()): Map<string, CalEvent> {
  const taken = new Set(ideas.filter((i) => i.hold).map((i) => i.hold!.eventId));
  const pairs: { idea: Idea; e: CalEvent; words: number; lap: number }[] = [];
  for (const e of events) {
    if (e.cal !== "family" || !e.busy || e.allDay || e.mirror || e.ours?.startsWith("idea:") || taken.has(e.id)) continue;
    const es = Date.parse(e.start), ee = Date.parse(e.end), names = nameWords(e.title, people);
    for (const i of ideas) {
      if (i.status !== "idea" || i.unlinked?.includes(e.id)) continue;
      const is = Date.parse(i.start), ie = Date.parse(i.end);
      const lap = Math.min(ee, ie) - Math.max(es, is);
      if (!(lap > 0)) continue;
      const words = [...nameWords(i.title, people)].filter((w) => names.has(w)).length;
      if (words) pairs.push({ idea: i, e, words, lap });
    }
  }
  pairs.sort((a, b) => b.words - a.words || b.lap - a.lap || a.idea.at.localeCompare(b.idea.at));
  const out = new Map<string, CalEvent>(), used = new Set<string>();
  for (const p of pairs) {
    if (out.has(p.idea.id) || used.has(p.e.id)) continue;
    out.set(p.idea.id, p.e);
    used.add(p.e.id);
  }
  return out;
}
