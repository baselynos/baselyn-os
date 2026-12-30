// Demo mode's Family month (GET /os/api/family/month): a made-up family's calendar around today, a couple of made-up
// work calls shown as busy, two of the agent's ideas (one planned) and a coming-up note. Nothing real: no names,
// places or links from the owner's calendars. Pure, so test/demo-guard.test.ts can scan it.
import { addDays, dayOf, type CalEvent, type Idea, type Month } from "./family.ts";
import { Agent, INSTANCE, STOCK } from "./instance.ts";
import { zoned } from "./when.ts";

const TZ = "America/Los_Angeles";
const at = (ymd: string, h: number, mi = 0) => { const [y, m, d] = ymd.split("-").map(Number); return zoned(y, m, d, h, mi, TZ).toISOString(); };
const ev = (id: string, cal: CalEvent["cal"], title: string, day: string, h: number, len: number, more: Partial<CalEvent> = {}): CalEvent => ({
  id, cal, title, start: at(day, h), end: new Date(Date.parse(at(day, h)) + len * 3_600_000).toISOString(), allDay: false, busy: true,
  location: null, notes: null, link: null, recurring: false, ours: null, mirror: false, ...more,
});

export function demoFamily(from: string, to: string): Month {
  const today = dayOf(Date.now(), TZ);
  const dow = new Date(`${today}T12:00:00Z`).getUTCDay();
  const sat = addDays(today, ((6 - dow + 7) % 7) || 7), sun = addDays(sat, 1), nextSat = addDays(sat, 7);
  const events: CalEvent[] = [
    ev("demo-e1", "family", "Swim lesson", addDays(today, 1), 16, 1, { recurring: true }),
    ev("demo-e2", "family", "Pediatrician check-up", addDays(today, 3), 9, 1, { location: "Demo Family Clinic" }),
    ev("demo-e3", "work", "Client call", addDays(today, 2), 14, 1),
    ev("demo-e4", "work", "Weekly team check-in", addDays(today, 7), 14, 0.5, { recurring: true }),
    ev("demo-e5", "family", "Grandparents visit", addDays(today, 5), 0, 0, { allDay: true, start: addDays(today, 5), end: addDays(today, 7) }),
    ev("demo-e6", "family", "Swim lesson", addDays(today, 8), 16, 1, { recurring: true }),
    ev("demo-e7", "family", "Family outing", sun, 10, 3.5, { ours: "idea:demo00idea2" }),
    ev("demo-e8", "family", "Movie night at home", addDays(today, 10), 19, 2),
  ];
  const agentProfile = STOCK ? "otto" : INSTANCE.agentProfile, agentName = STOCK ? "Otto" : Agent;
  const idea = (id: string, more: Partial<Idea>): Idea => ({
    id, kind: "family", title: "", start: "", end: "", where: "", price: "", total: "", drive: "", weather: "", why: [], tags: [], links: [], note: "",
    by: agentProfile, at: new Date().toISOString(), status: "idea", hold: null, plan: null, agent: null, ...more,
  });
  const ideas: Idea[] = [
    idea("demo00idea1", {
      title: "Pumpkin patch morning", start: at(sat, 9, 15), end: at(sat, 13), where: "Sample Farm, north county", price: "Free entry", total: "About $35 with pumpkins and snacks",
      drive: "35 min each way", weather: "72° · sunny", why: ["Flat, short walking", "Shade and restrooms by the parking lot", "Back in time for a nap"], tags: ["free", "toddler", "seasonal"],
      links: [{ label: "Hours and parking", url: "https://farm.example/visit" }],
    }),
    idea("demo00idea2", {
      title: "Science museum + lunch in the park", start: at(sun, 10), end: at(sun, 13, 30), where: "Demo Science Center", price: "$20 adult · kids under 3 free", total: "$40 tickets + lunch",
      drive: "20 min each way", weather: "70° · clear", status: "planned", hold: { calendar: "demo", eventId: "demo-e7", link: null },
      plan: { steps: ["Leave by 10:00 AM", "Park in the free lot by the fountain", "Kid zone first, while it's quiet", "Picnic lunch on the lawn, then home by 1:30 PM"], links: [{ label: "Museum map", url: "https://museum.example/map" }], checkout: { label: "Pay for 2 tickets", url: "https://museum.example/tickets" }, note: "Tickets are held at checkout until Friday.", by: agentProfile, at: new Date().toISOString() },
      agent: { profile: agentProfile, session: null, startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), error: null, reply: null },
    }),
    idea("demo00idea3", {
      kind: "date", title: "Sunset picnic at the bay", start: at(nextSat, 17), end: at(nextSat, 19, 30), where: "Demo Bay Park", price: "Free", total: "About $25 for takeout",
      drive: "15 min each way", weather: "66° · light breeze", why: ["Pick up dinner on the way", "Benches close to parking, no long walk"], tags: ["free", "date"],
    }),
  ];
  return {
    tz: TZ, bufferMinutes: 60, agent: { profile: agentProfile, name: agentName },
    events: events.filter((e) => e.start < (e.allDay ? to : at(to, 0)) && (e.allDay ? e.end > from : e.end > at(from, 0))),
    ideas, errors: [],
    wishes: [],
    comingUp: [{ id: "demo00come1", title: "Free museum day", from: addDays(today, 12), to: addDays(today, 12), where: "Demo City Museums", price: "Free", note: "First Tuesday: most museums in the park are free.", tags: ["free"], links: [], by: agentProfile, at: new Date().toISOString() }],
  };
}
