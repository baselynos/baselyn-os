// Demo mode — Crew: made-up conversations with the five bots (by their own names), their skills and model menus,
// rooms, and a small search over all of it that behaves like Crew → Search. Nothing here came from Hermes.
// Served by lib/demo-api.ts; checked by test/demo-guard.test.ts.
import { countHits, matcher, parseTerms, snippet } from "./crew-find.ts";
import { DEMO_PROJECT_CONVOS } from "./demo-projects.ts";
import { chatMarkdown } from "./chat-markdown.ts";
import { Agent, INSTANCE, OWNER, STOCK } from "./instance.ts";
import { personal } from "./chat-sources.ts";
import type { ChatList, ListedChat } from "./crew-sections.ts";
import { lastWords } from "./last-words.ts";

const secsAgo = (mins: number) => Math.round((Date.now() - mins * 60_000) / 1000);
const isoAgo = (mins: number) => new Date(Date.now() - mins * 60_000).toISOString();
// on anyone else's OS: as many as it has, by their names (the same as the roster in lib/demo.ts)
export const DEMO_PROFILES = STOCK ? [
  { id: "default", name: "Mira", ok: true }, { id: "apollo", name: "Apollo", ok: true }, { id: "jade", name: "Jade", ok: true },
  { id: "otto", name: "Otto", ok: true }, { id: "vulcan", name: "Vulcan", ok: true },
] : (INSTANCE.profiles.length ? INSTANCE.profiles.slice(0, 5) : [{ id: "default", name: Agent }]).map((p) => ({ id: p.id, name: p.name, ok: true }));
const nameOf = (p: string) => DEMO_PROFILES.find((x) => x.id === p)?.name ?? p;

type Tool = { name: string; state: "done" | "failed"; args?: unknown; preview?: string | null; output?: string | null };
type Msg = { role: "user" | "assistant"; content: string; tools?: Tool[]; model?: string };
type Convo = { id: string; title: string; source: string; mins: number; msgs: Msg[] };
const u = (content: string): Msg => ({ role: "user", content });
const a = (content: string, tools?: Tool[]): Msg => ({ role: "assistant", content, tools, model: "demo-large" });

const CONVOS: Record<string, Convo[]> = STOCK ? {
  default: [
    { id: "demo-mira-1", title: "OP-02 run-of-show", source: "api_server", mins: 14, msgs: [
      u("Can you turn the OP-02 script into a run-of-show with timings? Keep it under ten minutes."),
      a("Here's a run-of-show for **OP-02 — Five Agents, One Small Business**, at about 9:20 total:\n\n| # | Segment | Time | On screen |\n|---|---|---|---|\n| 1 | Cold open — the crew at 7 a.m. | 0:40 | Command view timelapse |\n| 2 | Who's on the crew | 2:30 | Crew roster, one card each |\n| 3 | Nobody grades their own homework | 1:50 | Thesis slide, then a tasking with its checker |\n| 4 | What it costs | 2:20 | AI Usage (demo mode) |\n| 5 | Close — start with one job | 1:00 | Steps slide |\n\nI tasked Apollo with the thesis slide and set Jade to verify the cost numbers against the usage screen.",
        [{ name: "read_file", state: "done", args: { path: "01-script/script.md" }, preview: "# OP-02 — Five Agents, One Small Business …" }, { name: "council_task", state: "done", args: { assignee: "apollo", verifier: "jade" }, preview: "TASK-DEMO-08 created" }]),
      u("Perfect. Move the cost segment before the rule?"),
      a("Done — the cost now comes right after the crew intro, so the rule lands as the payoff. New total is the same, 9:20."),
    ] },
    { id: "demo-mira-2", title: "Weekly council digest", source: "council", mins: 42, msgs: [
      u("What happened on the board this week?"),
      a("**This week on the board**\n\n- 7 taskings opened, 5 closed, 1 blocked (Vulcan's runner needs a repo token).\n- OP-01 is ready to publish once you pick a thumbnail.\n- Otto verified the NAS backups on Tuesday; the restore drill is scheduled for Saturday.\n\nOne thing needs you: the Pocket Class landing copy is waiting on your OK."),
    ] },
    { id: "demo-mira-3", title: "Print shop flyer follow-up", source: "discord", mins: 3 * 60, msgs: [
      u("Did the print shop confirm the proofs?"),
      a("Not yet. I set a reminder for tomorrow at 10 and drafted a short follow-up for you to send."),
    ] },
    { id: "demo-mira-4", title: "Pocket Class landing copy", source: "email", mins: 26 * 60, msgs: [
      u("Draft the landing page copy for the Pocket Class."),
      a("**Headline:** Your first AI coworker, in one evening.\n\n**Sub:** A short class that ends with one real job handed off — not a pile of prompts.\n\n**Three bullets:**\n1. Pick the job you hate.\n2. Write the brief like it's a new hire.\n3. Name who checks the work."),
    ] },
  ],
  apollo: [
    { id: "demo-apollo-1", title: "OP-01 thumbnail A/B", source: "api_server", mins: 50, msgs: [
      u("Show me the two OP-01 thumbnail options."),
      a("Two directions, both on the night ground with one signal-yellow element:\n\n- **A — the crew line-up:** five bots shoulder to shoulder, the headline block on the right.\n- **B — the org chart:** a flat chart with one yellow box that says YOU.\n\nB reads better at small sizes; A is warmer. I'd test B first.", [{ name: "image_generate", state: "done", args: { preset: "thumbnail", count: 2 }, preview: "2 images saved to Inbox/Apollo" }]),
    ] },
    { id: "demo-apollo-2", title: "Brand kit export pass", source: "discord", mins: 3 * 24 * 60, msgs: [u("Export the brand kit for the website."), a("Exported logos, colors and type specimens. Everything is in the Library under Brand.")] },
  ],
  jade: [
    { id: "demo-jade-1", title: "This morning's picks", source: "bwapp", mins: 26, msgs: [
      u("Anything worth my time today?"),
      a("Five picks, most useful first:\n\n1. **Agents need checkers, not bigger models** — the doer/checker split, with numbers. Good for OP-02.\n2. **Most small shops use AI for one job** — a hook for OP-04.\n3. **The quietest home server build** — the power section of OP-03.\n\nI saved all three to Ideas with where they came from."),
    ] },
    { id: "demo-jade-2", title: "Frontier lab scan", source: "cli", mins: 2 * 24 * 60, msgs: [u("Weekly lab scan, short version."), a("Three launches, one worth testing. Details are in the digest; nothing changes the plan for this month.")] },
  ],
  otto: [
    { id: "demo-otto-1", title: "Backup verification", source: "oneshot", mins: 9, msgs: [
      u("Did last night's backups check out?"),
      a("Yes — all three jobs finished and I restored one sample file from each to confirm. Next full restore drill is Saturday at 9.", [{ name: "terminal", state: "done", args: { command: "verify-backups --sample 3" }, output: "3 of 3 restored OK" }]),
    ] },
    { id: "demo-otto-2", title: "Home network check", source: "imessage", mins: 5 * 24 * 60, msgs: [u("Anything odd on the network this week?"), a("Nothing new. One device reconnected a lot on Wednesday — it was the 3D printer's Wi-Fi. It's fine now.")] },
  ],
  vulcan: [
    { id: "demo-vulcan-1", title: "Self-hosted runner token", source: "api_server", mins: 95, msgs: [
      u("Where are we on the CI runner?"),
      a("Blocked on one thing: the runner needs a repo token. Add it with **/secret RUNNER_TOKEN** here and I'll finish the setup — I won't need to see the value."),
    ] },
  ],
} : (() => {
  const p0 = DEMO_PROFILES[0], p1 = DEMO_PROFILES[1], p2 = DEMO_PROFILES[2];
  const out: Record<string, Convo[]> = {
    [p0.id]: [
      { id: "demo-chat-1", title: "Weekly plan", source: "api_server", mins: 14, msgs: [
        u("Can you turn this week's notes into a short plan?"),
        a("Here's a plan for the week:\n\n1. Finish the landing page copy and check the links.\n2. Review the backup drill checklist.\n3. Confirm the print shop proofs.", [{ name: "read_file", state: "done", args: { path: "notes/week.md" }, preview: "# Weekly notes …" }]),
        u("Looks good. Put the print shop follow-up first."),
        a("Done. The print shop follow-up is at the top of the list."),
      ] },
      { id: "demo-chat-2", title: "Weekly summary", source: "council", mins: 42, msgs: [
        u("What wrapped up this week?"),
        a("**This week**\n\n- Backups verified on Tuesday; the restore drill is scheduled for Saturday.\n- The landing copy is ready for your OK."),
      ] },
      { id: "demo-chat-3", title: "Print shop flyer follow-up", source: "discord", mins: 3 * 60, msgs: [
        u("Did the print shop confirm the proofs?"),
        a("Not yet. I set a reminder for tomorrow at 10 and drafted a short follow-up for you to send."),
      ] },
      { id: "demo-chat-4", title: "Pocket Class landing copy", source: "email", mins: 26 * 60, msgs: [
        u("Draft the landing page copy for the Pocket Class."),
        a("**Headline:** Your first AI coworker, in one evening.\n\n**Sub:** A short class that ends with one real job handed off, not a pile of prompts.\n\n**Three bullets:**\n1. Pick the job you hate.\n2. Write the brief like it's a new hire.\n3. Name who checks the work."),
      ] },
    ],
  };
  if (p1) out[p1.id] = [
    { id: "demo-p1-1", title: "Thumbnail options", source: "api_server", mins: 50, msgs: [
      u("Show me the two thumbnail options."),
      a("Two directions on a clean dark ground:\n\n- **A:** bold headline block on the right.\n- **B:** a clean diagram with one highlighted box.\n\nB reads better at small sizes; A is warmer.", [{ name: "image_generate", state: "done", args: { preset: "thumbnail", count: 2 }, preview: `2 images saved to Inbox/${p1.name}` }]),
    ] },
    { id: "demo-p1-2", title: "Brand kit export pass", source: "discord", mins: 3 * 24 * 60, msgs: [u("Export the brand kit for the website."), a("Exported logos, colors and type specimens. Everything is in the Library under Brand.")] },
  ];
  if (p2) out[p2.id] = [
    { id: "demo-p2-1", title: "This morning's picks", source: "bwapp", mins: 26, msgs: [
      u("Anything worth my time today?"),
      a("Three picks, most useful first:\n\n1. **Agents need checkers, not bigger models** — the doer/checker split, with numbers.\n2. **Most small shops use AI for one job**.\n3. **The quietest home server build**.\n\nI saved all three to Ideas with where they came from."),
    ] },
  ];
  return out;
})();

// the Projects demo chats (lib/demo-projects.ts) are conversations too
for (const c of DEMO_PROJECT_CONVOS) (CONVOS[c.profile] ??= []).push({ id: c.id, title: c.title, source: "api_server", mins: c.mins, msgs: [u(c.asked), a(c.answered)] });
for (const list of Object.values(CONVOS)) list.sort((x, y) => x.mins - y.mins);

export const demoSessions = (profile: string) =>
  (CONVOS[profile] ?? []).map((c) => ({ id: c.id, title: c.title, source: c.source, lastActivity: secsAgo(c.mins), messages: c.msgs.length }));
/** Every sample chat in one list, as the Crew page asks for them (server/crew-list.ts). */
export const demoChatList = (): ChatList => ({ away: [], chats: DEMO_PROFILES.flatMap((p) => (CONVOS[p.id] ?? []).map((c): ListedChat => {
  const end = c.msgs.at(-1), { line, asks } = lastWords(end?.content ?? ""), own = !personal(c.source);
  return { profile: p.id, id: c.id, title: c.title, source: c.source, lastActivity: secsAgo(c.mins), line, ...(end?.role === "user" ? { mine: true as const } : asks && !own ? { asks: true as const } : {}), ...(own ? { own: true as const } : {}) };
})).sort((a, b) => (b.lastActivity ?? 0) - (a.lastActivity ?? 0)) });
export const demoMessages = (profile: string, session: string) => CONVOS[profile]?.find((c) => c.id === session)?.msgs ?? null;
// Export (server/projects.ts chatExport): the same Markdown, made from the sample
export function demoChatMarkdown(profile: string, session: string) {
  const c = CONVOS[profile]?.find((x) => x.id === session);
  if (!c) return null;
  const agent = nameOf(profile), owner = INSTANCE.owner, day = isoAgo(c.mins).slice(0, 10);
  const markdown = chatMarkdown({
    title: c.title, meta: [["Agent", agent], ["Exported", "today (demo mode)"], ["Session", c.id]],
    intro: `A conversation between ${owner} and ${agent}, exported from ${INSTANCE.product}. Sample data: demo mode.`,
    turns: c.msgs, who: (role) => (role === "user" ? owner : agent), stamp: () => "",
  });
  return { name: `${day} ${agent} — ${c.title}.md`, markdown, turns: c.msgs.length };
}
export const demoSkills = (profile: string) => [
  { name: "field-manual-slides", description: "Build a Field Manual deck from a script" },
  { name: "youtube-script-review", description: "Read a script and suggest cuts, cautions and a tighter hook" },
  { name: "library-filing", description: "Name and file an asset the way the Library expects" },
  { name: "council-tasking", description: "Open a tasking with a doer, a checker and a due date" },
  ...(STOCK && profile === "otto" ? [{ name: "backup-verify", description: "Restore a sample from each backup job" }] : []),
  ...(STOCK && profile === "apollo" ? [{ name: "thumbnail-variants", description: "Two thumbnail directions in the brand palette" }] : []),
];

// ── model / reasoning / context (made up) ──
const EFF = ["low", "medium", "high", "xhigh"];
export const demoCatalog = () => ({
  providers: [
    { id: "demo-openai", name: "OpenAI (demo)", models: [
      { id: "gpt-demo", provider: "demo-openai", efforts: EFF, window: 272_000, compressAt: 217_600 },
      { id: "gpt-demo-900k", provider: "demo-openai", efforts: EFF, window: 900_000, compressAt: 256_000 },
      { id: "gpt-demo-mini", provider: "demo-openai", efforts: ["low", "medium", "high"], window: 272_000, compressAt: 217_600 },
    ] },
    { id: "demo-anthropic", name: "Anthropic (demo)", models: [{ id: "claude-demo", provider: "demo-anthropic", efforts: ["none", "low", "medium", "high"], window: 200_000, compressAt: 160_000 }] },
  ],
  default: { model: "gpt-demo", provider: "demo-openai", effort: "medium", efforts: EFF, window: 272_000, compressAt: 217_600 },
});
export const demoRuntime = (session: string) => ({
  model: "", provider: "", effort: "", pinned: null,
  last: { prompt: 20_000 + ((session.length * 7919) % 60_000), calls: 2, model: "gpt-demo", provider: "demo-openai", at: Date.now() - 5 * 60_000 },
});

// ── rooms ──
// members: the agents above, Claude and Codex "on this computer" (each on a made-up model), and two made-up connected AIs
// (Settings → Connect an AI: the same two as demoConnectors below)
type RoomMsg = { id: string; at: string; from: string; text: string; kind: "message" | "pass" | "system"; name?: string; via?: "agent" | "helper" | "connector"; model?: string; ms?: number; delib?: string; role?: "take" | "plan" | "ask" };
const rm = (id: string, mins: number, from: string, text: string, kind: RoomMsg["kind"] = "message", more: Partial<RoomMsg> = {}): RoomMsg => ({ id, at: isoAgo(mins), from, text, kind, ...more });
const EFFORTS = [{ id: "low", name: "Low" }, { id: "medium", name: "Medium" }, { id: "high", name: "High" }];
const DEMO_HELPERS = [
  { id: "claude", name: "Claude", kind: "helper" as const, note: "Claude Code · sees only what's sent", defaultModel: "claude-demo",
    models: [{ id: "claude-demo", name: "Claude (demo)", note: "", efforts: EFFORTS }, { id: "claude-demo-fast", name: "Claude fast (demo)", note: "" }] },
  { id: "codex", name: "Codex", kind: "helper" as const, note: "ChatGPT plan · sees only what's sent", defaultModel: "gpt-demo",
    models: [{ id: "gpt-demo", name: "GPT (demo)", note: "", efforts: EFFORTS }, { id: "gpt-demo-mini", name: "GPT mini (demo)", note: "" }] },
];
const DEMO_LINKED = [
  { id: "connector:research", name: "Research AI", kind: "connector" as const, note: "Connected AI · sees only the room", model: "research-demo-large", local: false },
  { id: "connector:homelab", name: "Home model", kind: "connector" as const, note: "Connected AI · sees only the room", model: "open-demo-8b", local: true },
];
const memberName = (m: string) => DEMO_HELPERS.find((x) => x.id === m)?.name ?? DEMO_LINKED.find((x) => x.id === m)?.name ?? nameOf(m);
const memberInfo = (m: string, models: Record<string, string> = {}) => {
  const h = DEMO_HELPERS.find((x) => x.id === m), c = DEMO_LINKED.find((x) => x.id === m);
  if (h) return { kind: "helper", name: h.name, model: models[m] ?? h.defaultModel };
  if (c) return { kind: "connector", name: c.name, model: c.model, local: c.local };
  return { kind: "agent", name: nameOf(m), model: null };
};
// a room brought in from the first agent's Northwind chat (lib/demo-projects.ts), deliberated: two takes, then the plan
const LEAD = DEMO_PROFILES[0].id;
const DELIB_ROOM = {
  id: "demo-room3", name: "Spring menu launch + Claude, Research AI", members: [LEAD, "claude", "connector:research"], lead: LEAD, mins: 6, needsYou: true,
  mode: "deliberate" as const, models: { claude: "claude-demo@high" },
  origin: { profile: LEAD, session: `demo-northwind-${LEAD}`, title: "Spring menu launch plan", project: "demo-northwind", path: "/demo/nas/Clients/Northwind Coffee", turns: 2 },
  messages: [
    rm("d0", 14, "system", `Brought in from ${INSTANCE.owner}'s chat with ${nameOf(LEAD)} "Spring menu launch plan": 2 messages handed to everyone here, with Northwind Coffee's running note. Each member reads it before their first turn.`, "system"),
    rm("d1", 13, "bruce", "Before we lock the two-week plan: is the Tuesday email the right anchor, or should the in-store sign lead?", "message", { role: "ask", delib: "dm1" }),
    rm("d2", 13, "system", `Deliberating: Claude, Research AI give a take, then ${nameOf(LEAD)} writes the plan.`, "system", { delib: "dm1" }),
    rm("d3", 11, "claude", "Lead with the sign. Regulars see it before they open any email, and the chalkboard style already matches the label mockups.\n\n- Put the sign up the Friday before, so the first weekend does the talking.\n- Keep the email for people who don't come in weekly; send it the Tuesday after.\n- Risk: if the new blend runs short, the sign promises something the shelf can't keep. Hold back 20% of the first roast.", "message", { name: "Claude", via: "helper", model: "Claude (demo) · high", ms: 41_000, role: "take", delib: "dm1" }),
    rm("d4", 9, "connector:research", "For a small café, launch traffic mostly walks in rather than clicks through, so the sign should lead. The email does best as a reminder in week two with one photo and the hours. Posts on Monday, Wednesday and Friday are fine; skip a fourth.", "message", { name: "Research AI", via: "connector", model: "research-demo-large", ms: 18_000, role: "take", delib: "dm1" }),
    rm("d5", 6, LEAD, "**Plan: the sign leads, the email reminds.**\n\n1. **Fri, week 0:** the in-store sign goes up (chalkboard style, map-line label).\n2. **Mon / Wed / Fri, week 1:** the three posts, each with the sign in frame.\n3. **Tue, week 2:** the email, one photo and the hours, to people who haven't visited in a month.\n4. **Hold 20% of the first roast** so the shelf never runs empty in week one.\n\n**Your call:** OK the order above, or keep the email first.", "message", { name: nameOf(LEAD), via: "agent", ms: 52_000, role: "plan", delib: "dm1" }),
  ],
};
const ROOMS = STOCK ? [
  { id: "demo-room1", name: "OP-02 launch", members: ["default", "apollo", "jade"], lead: "default", mins: 20, needsYou: true, messages: [
    rm("m1", 60, "bruce", "OP-02 goes out next week. What do we still need?"),
    rm("m2", 58, "default", "Three things: the thesis slide, the thumbnail pick, and the cost segment checked against the usage screen. @Apollo has the slide; @Jade can check the numbers."),
    rm("m3", 50, "apollo", "Thesis slide is done — statement layout, HOMEWORK in yellow. Thumbnail options are in the Library."),
    rm("m4", 44, "jade", "Numbers check out against the demo usage screen. One note: say “about” rather than an exact figure."),
    rm("m5", 20, "default", "@Bruce we need your thumbnail pick (A or B) and we're ready to schedule."),
  ] },
  { id: "demo-room2", name: "Home lab weekend", members: ["otto", "vulcan"], lead: null, mins: 3 * 24 * 60, needsYou: false, messages: [
    rm("m1", 3 * 24 * 60 + 30, "bruce", "Plan for Saturday: restore drill, then the runner."),
    rm("m2", 3 * 24 * 60 + 25, "otto", "I'll run the restore drill at 9 and post the results here."),
    rm("m3", 3 * 24 * 60 + 20, "vulcan", "Runner after that — I still need the token."),
    rm("m4", 3 * 24 * 60, "otto", "", "pass"),
  ] },
] : (() => {
  const p0 = DEMO_PROFILES[0], p1 = DEMO_PROFILES[1];
  const r1Members = p1 ? [p0.id, p1.id] : [p0.id, "claude"];
  const helper = p1 ? p1.id : "claude";
  return [
    { id: "demo-room1", name: "Launch checklist", members: r1Members, lead: p0.id, mins: 20, needsYou: true, messages: [
      rm("m1", 60, "bruce", "Launch is next week. What do we still need?"),
      rm("m2", 58, p0.id, `Two things: the final thumbnail pick and a quick check on the numbers. @${memberName(helper)} has the draft ready.`),
      rm("m3", 50, helper, "Draft options are in the Library and the numbers match the demo screen."),
      rm("m5", 20, p0.id, `@${OWNER} we need your thumbnail pick (A or B) and we're ready to schedule.`),
    ] },
    { id: "demo-room2", name: "Weekend maintenance", members: r1Members, lead: null, mins: 3 * 24 * 60, needsYou: false, messages: [
      rm("m1", 3 * 24 * 60 + 30, "bruce", "Plan for Saturday: backup restore drill, then updates."),
      rm("m2", 3 * 24 * 60 + 25, p0.id, "I'll run the restore drill at 9 and post the results here."),
      rm("m3", 3 * 24 * 60 + 20, helper, "Ready to verify right after."),
      rm("m4", 3 * 24 * 60, p0.id, "", "pass"),
    ] },
  ];
})();
type DemoRoom = (typeof ROOMS)[number] & { mode?: "chat" | "deliberate"; models?: Record<string, string>; origin?: typeof DELIB_ROOM.origin };
const ALL_ROOMS: DemoRoom[] = [DELIB_ROOM, ...ROOMS];
const summary = (r: DemoRoom) => {
  const last = [...r.messages].reverse().find((m) => m.kind === "message");
  const origin = r.origin ? { ...r.origin, agent: nameOf(r.origin.profile) } : null;
  return { id: r.id, name: r.name, members: r.members, lead: r.lead, updatedAt: isoAgo(r.mins), running: false, needsYou: r.needsYou, mode: r.mode ?? "chat", origin, last: last ? { from: nameOf(last.from), text: last.text, at: last.at } : null };
};
export const demoRooms = () => ({
  rooms: ALL_ROOMS.map(summary),
  roster: [...DEMO_PROFILES.map((p) => ({ id: p.id, name: p.name, kind: "agent", note: "Hermes agent · uses its own memory" })), ...DEMO_HELPERS, ...DEMO_LINKED],
});
export function demoRoom(id: string) {
  const r = ALL_ROOMS.find((x) => x.id === id);
  return r ? {
    ...summary(r), messages: r.messages, speaking: null, speakingSince: null, queue: [], models: r.models ?? {},
    memberNames: Object.fromEntries(r.members.map((m) => [m, memberName(m)])), memberInfo: Object.fromEntries(r.members.map((m) => [m, memberInfo(m, r.models)])),
  } : null;
}
/** Settings → Connect an AI's samples: made-up services on `.example` addresses, never a key. */
export const demoConnectors = () => ({
  max: 12,
  connectors: [
    { id: "research", name: "Research AI", baseUrl: "https://ai.research.example/v1", model: "research-demo-large", allowLocal: false, hasKey: true, createdAt: isoAgo(9 * 24 * 60), updatedAt: isoAgo(2 * 24 * 60),
      lastTest: { at: isoAgo(2 * 24 * 60), ok: true, message: "Connected. research-demo-large answered in 1.4\u00a0s.", ms: 1400, model: "research-demo-large" } },
    { id: "homelab", name: "Home model", baseUrl: "http://models.home.example/v1", model: "open-demo-8b", allowLocal: true, hasKey: false, createdAt: isoAgo(4 * 24 * 60), updatedAt: isoAgo(4 * 24 * 60),
      lastTest: { at: isoAgo(3 * 60), ok: false, message: "Home model didn't answer in time. Check that it's running, then test again." } },
  ],
});

// ── Crew → Search over all of the above ──
type Doc = { id: number; role: string; who: string; at: string; text: string };
type IndexConvo = { key: string; kind: "hermes" | "room"; profile: string | null; agent: string | null; sid: string; title: string; source: string; startedAt: string; lastAt: string; archived: boolean; docs: Doc[] };
function index(): IndexConvo[] {
  let n = 0;
  const out: IndexConvo[] = [];
  for (const [p, list] of Object.entries(CONVOS)) for (const c of list) out.push({
    key: `h:${p}:${c.id}`, kind: "hermes", profile: p, agent: nameOf(p), sid: c.id, title: c.title, source: c.source, startedAt: isoAgo(c.mins + 30), lastAt: isoAgo(c.mins), archived: false,
    docs: c.msgs.map((m, i) => ({ id: ++n, role: m.role, who: m.role === "user" ? OWNER : nameOf(p), at: isoAgo(c.mins + (c.msgs.length - i)), text: m.content })),
  });
  for (const r of ALL_ROOMS) out.push({
    key: `r:${r.id}`, kind: "room", profile: null, agent: null, sid: r.id, title: r.name, source: "room", startedAt: r.messages[0].at, lastAt: isoAgo(r.mins), archived: false,
    docs: r.messages.filter((m) => m.kind === "message").map((m) => ({ id: ++n, role: m.from === "bruce" ? "user" : "assistant", who: m.from === "bruce" ? OWNER : memberName(m.from), at: m.at, text: m.text })),
  });
  return out.sort((x, y) => y.lastAt.localeCompare(x.lastAt));
}
const meta = ({ docs: _d, ...c }: IndexConvo) => c;
const indexInfo = (all: IndexConvo[]) => ({
  messages: all.reduce((s, c) => s + c.docs.length, 0), conversations: all.length, syncedAt: isoAgo(1), building: false, errors: [] as string[],
  scopes: DEMO_PROFILES.map((p) => ({ id: p.id, name: p.name })),
});
export function demoSearch(q: string, scope: string, offset: number, limit: number) {
  const all = index(), terms = parseTerms(q), re = matcher(terms);
  const out = { q, terms, total: { sessions: 0, messages: 0 }, offset, limit, sessions: [] as any[], index: indexInfo(all) };
  if (!terms.length) return out;
  const hitsIn = (d: Doc) => terms.every((t) => d.text.toLowerCase().includes(t.toLowerCase()));
  const groups = all.filter((c) => !scope || (scope === "rooms" ? c.kind === "room" : c.profile === scope)).map((c) => ({ c, docs: c.docs.filter(hitsIn) })).filter((g) => g.docs.length);
  out.total = { sessions: groups.length, messages: groups.reduce((s, g) => s + g.docs.length, 0) };
  out.sessions = groups.slice(offset, offset + limit).map(({ c, docs }) => ({
    ...meta(c), messages: docs.length, hits: docs.reduce((s, d) => s + countHits(d.text, re), 0),
    snippets: docs.slice(0, 3).map((d) => ({ id: d.id, role: d.role, who: d.who, at: d.at, parts: snippet(d.text, re) })),
  }));
  return out;
}
export function demoConversation(key: string, q: string) {
  const c = index().find((x) => x.key === key);
  if (!c) return null;
  const terms = parseTerms(q);
  const hit = (d: Doc) => terms.length > 0 && terms.every((t) => d.text.toLowerCase().includes(t.toLowerCase()));
  const items = c.docs.map((d) => ({ id: d.id, mid: String(d.id), role: d.role, who: d.who, at: d.at, text: d.text, cut: false, hit: hit(d) }));
  const hits = items.filter((i) => i.hit).length;
  return { convo: meta(c), terms, total: items.length, hits, shownHits: hits, items };
}
export const demoSearchStatus = () => ({ ...indexInfo(index()), took: 40 });
