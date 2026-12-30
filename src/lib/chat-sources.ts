// Where a Crew conversation came from (Hermes' session source), shared by the server's marks (server/chat-marks.ts) and
// the Crew panel, so both sides classify a chat the same way.
// PEOPLE: where a person talks to an agent. Anything else (oneshot, cron, council, tool, kanban, claude-code, …) is an
// agent or the system talking, and is never unread. Hermes' own chat windows are people too: its Desktop app saves `desktop`, and its browser
// chat `hermes_browser` (its API server's _normalize_session_source turns "browser" into that name).
export const PEOPLE = ["api_server", "api", "bwapp", "discord", "imessage", "bluebubbles", "telegram", "slack", "whatsapp", "signal", "sms", "email", "cli", "tui",
  "desktop", "hermes_browser"];
/** A source a person talks through. An unknown source (null) isn't one. */
export const personal = (source: string | null | undefined) => !!source && PEOPLE.includes(source);

// Each source: its plain word (Crew search's chips, a chat's details) and, where "From <word>" or "Agent to agent: <word>"
// doesn't read right, what the Crew list's icon says on hover.
const SOURCE: Record<string, [word: string, says?: string]> = {
  api_server: ["OS", "Started in the OS"], api: ["OS", "Started in the OS"], bwapp: ["Phone app", "From the phone app"],
  discord: ["Discord"], bluebubbles: ["iMessage"], imessage: ["iMessage"], telegram: ["Telegram"], slack: ["Slack"], whatsapp: ["WhatsApp"],
  signal: ["Signal"], sms: ["Text", "From a text message"], email: ["Email", "From email"],
  cli: ["CLI", "From the terminal"], tui: ["CLI", "From the terminal"], desktop: ["Desktop", "From the desktop app"], hermes_browser: ["Browser", "From the browser chat"],
  room: ["Room", "Agent to agent: a crew room"], council: ["Council", "Agent to agent: the council"], "council-worker": ["Council", "Agent to agent: the council"],
  oneshot: ["One-shot", "Agent to agent: one-shot"], tool: ["Tool", "Agent to agent: a tool run"], kanban: ["Kanban", "Agent to agent: the task board"],
  "claude-code": ["Claude Code", "Agent to agent: Claude Code"], cron: ["Scheduled", "Agent to agent: a scheduled job"],
};
const known = (s: string) => (Object.hasOwn(SOURCE, s) ? SOURCE[s] : undefined);
/** A source in plain words. */
export const sourceLabel = (s: string) => known(s)?.[0] ?? s.replace(/[-_]/g, " ");
/** Where a chat lives, as a short sentence (the Crew list's icon says it on hover). No source is one started in the OS. */
export const sourceSays = (s: string | null | undefined) =>
  !s ? SOURCE.api_server[1]! : known(s)?.[1] ?? (personal(s) ? `From ${sourceLabel(s)}` : `Agent to agent: ${sourceLabel(s)}`);
