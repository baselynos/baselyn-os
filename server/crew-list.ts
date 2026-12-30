// Every agent's chats in one list, newest first, each with its last words (the Crew page on a computer, src/views/crew/).
// A chat's own row says what it's about without opening it, and whether the agent ended on a question for the owner:
// those wait under Needs You beside the approvals, until they're answered, marked done, or a week old.
//   the chats    as Hermes lists them for each agent (server/comms.ts sessions), all agents at once. One that doesn't
//                answer is named in `away`, and the others still come.
//   the words    the newest message a person would read (never a tool call, a rewound row or a compression copy), cleaned
//                the way Crew's search cleans them (the OS's own blocks off, secret-shaped values out), and only its first
//                plain line. Read by the thread that reads the agents' databases (server/hermes-mirror.ts); no database,
//                or one that's busy, means no words, never no chat.
// Asked only by the owner's page: the route is Crew's own (server/index.ts).
import { existsSync } from "node:fs";
import { config } from "./config.ts";
import * as chatMarks from "./chat-marks.ts";
import * as comms from "./comms.ts";
import { cleanHermes } from "./crew-search.ts";
import { forwardReader } from "./forward-history.ts";
import { rowsOf } from "./hermes-mirror.ts";
import { COLUMNS, shapeFrom } from "./hermes-view.ts";
import { redact } from "./redact.ts";
import { personal } from "../src/lib/chat-sources.ts";
import { sentTo } from "./sent-blocks.ts";
import { storedContent, storedWords } from "./chat-blocks.ts";
import type { ChatList, ListedChat } from "../src/lib/crew-sections.ts";
import { lastWords, noCodes } from "../src/lib/last-words.ts";
import { forwardWords, mayHoldForward } from "../src/lib/forward-proof.ts";

const ASK_FOR_S = 7 * 86_400, EACH = 40, TEXT = 64_000;
type Words = Pick<ListedChat, "line" | "mine" | "asks">;
const NONE: Words = { line: null };
// what each chat's newest words came to, kept while nothing was added to it: a list asked for on every new message then
// reads one chat again, not every agent's forty
const kept = new Map<string, { sig: string; at: number; words: Words }>();
const shapes = new Map<string, { shown: string; at: number }>();

async function shownOf(file: string) {
  const had = shapes.get(file);
  if (had && Date.now() - had.at < 600_000) return had.shown; // (Hermes adds a column only when it's updated)
  const shown = shapeFrom((await rowsOf(file, COLUMNS, [])).map((r) => String(r.name))).shown;
  shapes.set(file, { shown, at: Date.now() });
  return shown;
}

async function wordsOf(profile: string, chats: { id: string; parts: string[]; root: string; sig: string }[]) {
  const file = comms.stateDb(profile), out = new Map<string, { words: Words; at: number }>();
  const ask: typeof chats = [];
  for (const c of chats) { const had = kept.get(`${profile}:${c.id}`); if (had?.sig === c.sig) out.set(c.id, had); else ask.push(c); }
  if (!ask.length || !existsSync(file)) return out;
  try {
    const shown = await shownOf(file), chatOf = new Map(ask.flatMap((c) => c.parts.map((p) => [p, c] as const)));
    // each session's newest message somebody would read, by its own index; then the newest of a chat's sessions
    const rows = await rowsOf(file, `select id, session_id as sid, role, timestamp as ts, length(cast(content as blob)) as size, substr(cast(content as blob), 1, ${TEXT}) as content from messages where id in (
        select max(m.id) from messages m where m.session_id in (select value from json_each(?)) and m.role in ('user', 'assistant') and coalesce(m.content, '') <> ''
          and (m.role = 'user' or coalesce(m.tool_calls, '') in ('', '[]', 'null')) and ${shown} group by m.session_id) order by id`, [JSON.stringify([...chatOf.keys()])]);
    const newest = new Map(rows.map((r) => [chatOf.get(r.sid)!.id, r]));
    for (const c of ask) {
      const r = newest.get(c.id), words = r ? read(profile, c.root, r) : NONE, at = typeof r?.ts === "number" ? r.ts : 0;
      kept.delete(`${profile}:${c.id}`);
      kept.set(`${profile}:${c.id}`, { sig: c.sig, at, words });
      out.set(c.id, { words, at });
    }
    while (kept.size > 1000) kept.delete(kept.keys().next().value!);
  } catch {} // (busy just now: the list comes without them, and the next look asks again)
  return out;
}

function read(profile: string, root: string, r: Record<string, any>): Words {
  const raw = storedContent(r.content) ?? "";
  if (r.role === "user") {
    const words = storedWords(raw), shared = forwardReader(profile, root)?.(words, r.id);
    if (!shared && mayHoldForward(words)) return NONE; // (a person's own words the OS can't vouch for stay in their chat)
    const text = shared ? forwardWords(shared) : cleanHermes("user", raw, { sent: sentTo(profile, root) })?.text;
    const line = text ? lastWords(redact(text)).line : null;
    return line ? { line, mine: true } : NONE;
  }
  const text = cleanHermes("assistant", raw)?.text;
  if (!text) return NONE;
  const { line, asks } = lastWords(redact(text));
  return { line, ...(asks && r.size <= TEXT ? { asks: true as const } : {}) };
}

/** Every agent's chats, newest first. */
export async function everyChat(now = Date.now()): Promise<ChatList> {
  const away: string[] = [];
  const [, ...lists] = await Promise.all([chatMarks.settle(), ...config.hermes.profiles.map(async ({ id: profile }) => {
    try { return { profile, rows: await comms.sessions(profile, EACH) }; } catch { away.push(profile); return { profile, rows: [] as any[] }; }
  })]);
  const all = await Promise.all(lists.map(async ({ profile, rows }) => {
    const about = chatMarks.chatReader(profile);
    // (a room's chat with one of its members is read in the room, which has a row of its own)
    const chats = rows.map((s) => ({ s, ...about(s.id) })).filter(({ s, person }) => !(s.source === "api_server" && String(s.title ?? "").startsWith("Group: ")) && !(person === false && personal(s.source)));
    const words = await wordsOf(profile, chats.map((c) => ({ id: c.s.id, parts: c.parts, root: c.root, sig: `${c.s.lastActivity}|${c.s.messages}|${c.parts.length}` })));
    return chats.map(({ s, person }): ListedChat => {
      const w = words.get(s.id), { asks, ...line } = w?.words ?? NONE;
      return { profile, id: s.id, title: s.title && noCodes(redact(String(s.title))), source: s.source, lastActivity: seconds(s.lastActivity), ...line,
        ...(asks && person !== false && now / 1000 - w!.at < ASK_FOR_S ? { asks } : {}), ...(person === false ? { own: true as const } : {}) };
    });
  }));
  return { chats: all.flat().sort((a, b) => (b.lastActivity ?? 0) - (a.lastActivity ?? 0)), away };
}
// Hermes says a time in seconds or as a date, by its version
const seconds = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" ? Date.parse(v) / 1000 || null : null);
