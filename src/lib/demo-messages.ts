// Demo mode's Messages (src/views/messages.tsx): two made-up people, Robin and Sam, with made-up threads. Nothing here is
// real: *.example addresses, a made-up key, made-up check words. Every write (send, open a locked note, accept…) is
// refused by demo mode itself (lib/demo-api.ts), so the samples never change.
import { INSTANCE } from "./instance.ts";
import { SECRET_CHOICES, type ItemView, type Overview, type PersonView, type Thread } from "./messages.ts";

const mins = (n: number) => Date.now() - n * 60_000;
export const DEMO_ROBIN = "demo-robin-0000001", DEMO_SAM = "demo-sam-000000001";
export const DEMO_PEOPLE_IDS = [DEMO_ROBIN, DEMO_SAM];

const person = (p: Partial<PersonView> & Pick<PersonView, "id" | "name">): PersonView => ({
  state: "active", role: "caller", checked: false, checkedAt: null, unread: 0, lastAt: null, last: null, theirReceipts: true, waiting: 0,
  host: null, away: null, unconfirmed: null, mismatch: null, reacts: true, ...p,
});

function robin(): { person: PersonView; items: ItemView[] } {
  const items: ItemView[] = [
    { seq: 1, id: "demo-r-msg-000001", dir: "out", at: mins(26 * 60), kind: "text", text: "Hi Robin! This is the OS I told you about. Messages here go straight from mine to yours.", out: { state: "delivered", deliveredAt: mins(26 * 60), readAt: mins(25 * 60) } },
    { seq: 2, id: "demo-r-msg-000002", dir: "in", at: mins(25 * 60), kind: "text", text: "Got it. Here's the walkthrough I mentioned: https://videos.example/watch?v=demo1 and the slides are at https://slides.example/kitchen-remodel", links: [{ url: "https://videos.example/watch?v=demo1", youtube: null }, { url: "https://slides.example/kitchen-remodel", youtube: null }], mine: { openedAt: mins(24 * 60) } },
    { seq: 3, id: "demo-r-msg-000003", dir: "in", at: mins(24 * 60), kind: "text", text: "And this one is short, worth two minutes: https://www.youtube.com/watch?v=aaaaaaaaaaa", links: [{ url: "https://www.youtube.com/watch?v=aaaaaaaaaaa", youtube: "aaaaaaaaaaa" }], mine: { watchedAt: mins(23 * 60) } },
    { seq: 4, id: "demo-r-msg-000004", dir: "out", at: mins(23 * 60), kind: "text", text: "Watched it. The cabinet trick at the end is clever.", reactions: { theirs: "😂" }, out: { state: "delivered", deliveredAt: mins(23 * 60), readAt: mins(22 * 60) } },
    { seq: 5, id: "demo-r-msg-000005", dir: "in", at: mins(95), kind: "locked", locked: { label: "The shop's Wi-Fi", opens: 1, opensLeft: 1, expiresAt: mins(-22 * 60), state: "sealed", openedAt: [] } },
    { seq: 6, id: "demo-r-msg-000006", dir: "in", at: mins(90), kind: "ask", ask: { title: "OK to order the oak shelves?", detail: "Two at 36 inches. Delivery Thursday.", choices: ["Approve", "Not yet"], answer: null } },
    { seq: 7, id: "demo-r-msg-000009", dir: "in", at: mins(30), kind: "ask", ask: { title: "The shop's online store login", detail: "To add your new shelves to the catalog this week.", choices: [...SECRET_CHOICES], want: "secret", answer: null } },
    { seq: 8, id: "demo-r-msg-000007", dir: "in", at: mins(12), kind: "text", text: "No rush on the shelves. Let me know when you've looked.", reactions: { mine: "👍" } },
    { seq: 9, id: "demo-r-msg-000008", dir: "in", at: mins(4), kind: "share", share: { kind: "project", title: "Sunset Kitchen", detail: "Kitchen remodel", origin: "https://os.robin.example", role: "collaborator", state: "offered", note: "I added the plans and the oak samples. Want to work on this together?" } },
  ];
  return { person: person({ id: DEMO_ROBIN, handle: "robinbuilds", online: true, name: "Robin", checked: true, checkedAt: mins(26 * 60 + 5), unread: 1, lastAt: items.at(-1)!.at, last: "Sunset Kitchen", preview: { dir: "in", kind: "share", share: "project" }, host: "https://os.robin.example" }), items };
}

function sam(): { person: PersonView; items: ItemView[] } {
  const items: ItemView[] = [
    { seq: 1, id: "demo-s-msg-000001", dir: "in", at: mins(3 * 24 * 60), kind: "text", text: "Linked! Thanks for the invite." },
    { seq: 2, id: "demo-s-msg-000002", dir: "out", at: mins(3 * 24 * 60 - 5), kind: "locked", locked: { label: "Studio door code", opens: 3, opensLeft: 2, expiresAt: mins(-4 * 24 * 60), state: "opened", openedAt: [mins(3 * 24 * 60 - 20)] }, out: { state: "delivered", deliveredAt: mins(3 * 24 * 60 - 5), openedAt: mins(3 * 24 * 60 - 20) } },
    { seq: 3, id: "demo-s-msg-000003", dir: "out", at: mins(2 * 24 * 60), kind: "ask", ask: { title: "Can you take the Saturday pickup?", detail: "", choices: ["Yes", "No", "Maybe"], answer: { choice: "Yes", line: "I'll be there by 10.", at: mins(2 * 24 * 60 - 30) } }, out: { state: "delivered", deliveredAt: mins(2 * 24 * 60) } },
    { seq: 4, id: "demo-s-msg-000006", dir: "out", at: mins(30 * 60), kind: "ask", ask: { title: "Website password", detail: "So I can put the new photos up.", choices: [...SECRET_CHOICES], want: "secret", answer: { choice: SECRET_CHOICES[0], line: "", at: mins(29 * 60) } }, out: { state: "delivered", deliveredAt: mins(30 * 60) } },
    { seq: 5, id: "demo-s-msg-000007", dir: "in", at: mins(29 * 60), kind: "locked", locked: { label: "Website password", opens: 3, opensLeft: 2, expiresAt: mins(-4 * 24 * 60), state: "opened", openedAt: [mins(28 * 60)], for: "demo-s-msg-000006", filed: { name: "Sam's website password", at: mins(28 * 60) } } },
    { seq: 6, id: "demo-s-msg-000004", dir: "out", at: mins(40), kind: "text", text: "See you Saturday then.", out: { state: "failed", why: "Couldn't be delivered. Their OS was away too long." } },
    { seq: 7, id: "demo-s-msg-000005", dir: "out", at: mins(20), kind: "text", text: "I'll bring the ladder too.", out: { state: "queued", waiting: true } },
  ];
  return { person: person({ id: DEMO_SAM, handle: "samstudio", lastSeen: mins(38), name: "Sam", role: "host", lastAt: items.at(-1)!.at, last: "I'll bring the ladder too.", waiting: 1, away: mins(35) }), items };
}

export function demoMessagesOverview(): Overview {
  return {
    network: { mode: "private", connected: true, presence: true, lastSeen: false, handle: "homestudio" },
    me: { name: INSTANCE.owner || "You", fingerprint: "d3m0f1ngerpr1nt0000000000000000000000000000000000" },
    address: "https://os.home.example",
    settings: { receipts: true },
    people: [robin().person, sam().person],
    invites: [{ id: "demo-invite-1", url: "https://os.home.example", createdAt: mins(60), expiresAt: mins(-23 * 60), used: false }],
    dropped: 0,
  };
}
export function demoMessagesThread(id: string): Thread | null {
  const t = id === DEMO_ROBIN ? robin() : id === DEMO_SAM ? sam() : null;
  if (!t) return null;
  return { person: t.person, items: t.items, more: false, read: id === DEMO_ROBIN ? 7 : 6, gaps: id === DEMO_SAM ? [{ at: mins(3 * 24 * 60 - 1), after: 1, who: "mine" as const }] : [], previews: id === DEMO_ROBIN ? {
    "https://slides.example/kitchen-remodel": { url: "https://slides.example/kitchen-remodel", kind: "web", site: "slides.example", title: "Kitchen remodel: the plan", description: "Twelve slides: layout, cabinets, the budget and the order of work.", image: null, error: null },
  } : {} };
}
export function demoCheckWords(id: string) {
  if (!DEMO_PEOPLE_IDS.includes(id)) return null;
  return { words: ["anchor", "meadow", "copper", "lantern", "river", "orchard", "velvet", "harbor", "pepper", "summit", "willow", "ember"], checked: id === DEMO_ROBIN, checkedAt: id === DEMO_ROBIN ? mins(26 * 60 + 5) : null };
}
