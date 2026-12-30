// Made-up channels for the Channels phone page: Alex's crew (Juno and Tomas) in two sections listed out of their order,
// one channel that needs Alex, a link post with a secure and a plain web address, a filed chat with a reply Alex hasn't
// read (in a fake Hermes database), a chat Hermes no longer has, a reply the OS never heard the end of, a long channel of
// recaps already read, an empty channel, an archived channel and an archived section. Nothing here is real.
import "../clock-on.ts"; // (first: its made-up times are on the test clock, test/clock.ts)
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Demo } from "./demo.ts";
import { fakeHermes, now } from "../fake-hermes-state.ts";

const NOW = Date.now(), MIN = 60_000, H = 60 * MIN;
const at = (ago: number) => new Date(NOW - ago).toISOString();
let n = 0;
const pid = () => `p${(++n).toString(16).padStart(12, "0")}`;

export const IDS = {
  inbox: "ch-0000000a", links: "ch-0000000b", general: "ch-0000000c", recaps: "ch-0000000d", millbrook: "ch-0000000e", flyers: "ch-0000000f", ideas: "ch-00000010",
} as const;
const INBOX = "sec-0000000a", COMMAND = "sec-0000000b", OLD = "sec-0000000e";

const channel = (id: string, sectionId: string, slug: string, description: string, order: number, more: object = {}) => ({
  id, sectionId, slug, name: slug, description, defaultAgent: null, project: null, autoReply: false, archived: false, order, createdAt: at(30 * 24 * H), ...more,
});
type Post = Record<string, unknown> & { seq: number; at: string };
const note = (seq: number, ago: number, body: string, more: object = {}): Post => ({ id: pid(), at: at(ago), kind: "post", seq, by: "owner", byName: "Alex", body, links: [], ...more });
const said = (seq: number, ago: number, by: "default" | "tomas", body: string, more: object = {}): Post =>
  ({ id: pid(), at: at(ago), kind: "post", seq, by, byName: by === "default" ? "Juno" : "Tomas", body, links: [], ...more });
const book = (posts: Post[], read: number, links: object[] = []) =>
  ({ v: 2, next: (posts.at(-1)?.seq ?? 0) + 1, read, readAt: read ? posts.find((p) => p.seq === read)?.at ?? null : null, activity: posts.at(-1)?.at ?? null, archives: [], links, posts });

export const demo: Demo = {
  config(cfg) {
    // This fixture's Hermes database feeds Channels. Keep the background Usage collector out of it.
    cfg.features = { ...cfg.features, usage: false };
    cfg.hermes = { api: "", profiles: [{ id: "default", name: "Juno" }, { id: "tomas", name: "Tomas" }] };
  },
  seed(box) {
    // a chat Juno answered that Alex hasn't read, filed into #inbox
    const home = join(box.dir, "hermes"), h = fakeHermes(home);
    h.session("flyer-chat", "api_server", "Flyer follow-up");
    h.say("flyer-chat", "user", "Can you check the flyer proof?", now() - 3600);
    h.say("flyer-chat", "assistant", "The proof looks right. One typo on the back.", now() - 3500);
    h.db.close(); // (the OS reads it from here on; a test that holds it busy needs nobody else to have it open)
    const dir = join(box.dir, "data", "channels");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    // (the Crew list counts Juno's answers after its first message as unread: server/chat-filing.ts' starting point)
    writeFileSync(join(box.dir, "data", "chat-filing.json"), JSON.stringify({ "~start": { default: 1 } }));
    const put = (name: string, data: unknown) => writeFileSync(join(dir, name), JSON.stringify(data), { mode: 0o600 });
    put("channels.json", {
      v: 2,
      // (listed out of order: the page goes by each one's order)
      sections: [{ id: COMMAND, name: "Command Center", order: 1 }, { id: INBOX, name: "Inbox and Capture", order: 0 }, { id: OLD, name: "Millbrook job", order: 2, archived: true }],
      channels: [
        channel(IDS.general, COMMAND, "general", "Day-to-day talk with your agent.", 0, { defaultAgent: "default", autoReply: true }),
        channel(IDS.recaps, COMMAND, "recaps", "What the crew finished: morning briefs, end-of-day recaps.", 1),
        channel(IDS.links, INBOX, "links", "Links worth keeping, with a line on why.", 1, { defaultAgent: "tomas" }),
        channel(IDS.inbox, INBOX, "inbox", "Anything to sort later. Drop it here.", 0),
        channel(IDS.ideas, INBOX, "ideas", "Ideas for the shop.", 2),
        channel(IDS.flyers, INBOX, "flyers", "Flyer drafts for the spring sale.", 3, { archived: true }),
        channel(IDS.millbrook, OLD, "millbrook", "The Millbrook job.", 0),
      ],
    });
    put(`${IDS.inbox}.json`, book([
      note(1, 26 * H, "Call Nadia about the Friday order"),
      { id: pid(), at: at(2 * H), kind: "filed", seq: 2, by: "owner", byName: "Alex", title: "Flyer follow-up", body: "", links: [], threadRef: { profile: "default", session: "flyer-chat" } },
    ], 2, [{ profile: "default", session: "flyer-chat", n: 1, filed: 2 }]));
    put(`${IDS.links}.json`, book([
      said(1, 90 * MIN, "tomas", "Millbrook Mills put their prices up. **Rye** is the big one.", { title: "Flour supplier price list",
        links: [{ label: "Price list", url: "https://millbrook.example/prices" }, { label: "", url: "http://lantern.example/menu" },
          // saved before Channels was as strict (an OAuth code=, a line break written as %0D%0A), and one the phone can't open
          { label: "Order form", url: "https://millbrook.example/order?code=ab12" }, { label: "", url: "https://millbrook.example/notes%0D%0AFriday" },
          { label: "Mill camera", url: "https://[::1]:8443/menu" }] }),
    ], 0));
    put(`${IDS.general}.json`, book([
      note(1, 5 * H, "Van is booked for the market on Saturday."),
      said(2, 3 * H, "default", "# Morning brief\n\nThree orders came in overnight.\n\n- Nadia: two dozen rolls\n- Priya: a sheet cake"),
      said(3, 40 * MIN, "default", "Harbor Street Bakery needs the van on Thursday or Friday. Which one?", { title: "Pick a delivery slot", needsYou: true }),
      { id: pid(), at: at(20 * MIN), kind: "thread", seq: 4, by: "owner", byName: "Alex", body: "Juno, which day is quieter at the market?", links: [], to: "default",
        threadRef: { profile: "default", session: "market-chat" }, answer: { state: "working", text: "", at: at(20 * MIN) } },
    ], 1, [{ profile: "default", session: "market-chat", n: 1 }]));
    put(`${IDS.recaps}.json`, book(Array.from({ length: 25 }, (_, i) =>
      said(i + 1, (26 - i) * H, "default", `Recap number ${i + 1}: the ovens were cleaned and the till was counted.`, { title: `End of day recap ${i + 1}` })), 25));
    put(`${IDS.flyers}.json`, book([note(1, 50 * H, "Spring sale flyer, second draft.")], 1));
    put(`${IDS.millbrook}.json`, book([said(1, 70 * H, "tomas", "The Millbrook invoices are filed.")], 0));
  },
  env: (box) => ({ BWOS_HERMES_HOME: join(box.dir, "hermes"), TZ: "UTC" }),
};
