// The recap's plain words: numbers, days and hours as people say them, and the title an owner earns.
import type { Recap, RecapKind, RecapTitle } from "./types.ts";

const SMALL = ["none", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
export const spell = (n: number) => SMALL[n] ?? String(n);
/** "3 days", with a space that doesn't break: a number never ends a line without its word. */
export const many = (n: number, one: string, more = `${one}s`) => `${Math.round(n).toLocaleString("en-US")}\u00a0${n === 1 ? one : more}`;
export const hourName = (h: number) => `${h % 12 || 12} ${h < 12 ? "AM" : "PM"}`;
export const clockName = (minute: number) => `${Math.floor(minute / 60) % 12 || 12}:${String(minute % 60).padStart(2, "0")} ${minute < 720 ? "AM" : "PM"}`;
const day = (iso: string) => new Date(`${iso}T12:00:00Z`);
export const dayName = (iso: string, long = false) => new Intl.DateTimeFormat("en-US", { month: long ? "long" : "short", day: "numeric", timeZone: "UTC" }).format(day(iso));
export const addDays = (iso: string, n: number) => new Date(day(iso).getTime() + n * 86_400_000).toISOString().slice(0, 10);
const weekend = (iso: string) => [0, 6].includes(day(iso).getUTCDay());
export const percent = (v: number) => (v > 0 && v < 0.01 ? "under 1%" : `${Math.round(v * 100)}%`);
/** 489371 → "489K", 5904 → "5,904": short enough for a card. */
export const brief = (n: number) => n >= 1e6 ? `${Number((n / 1e6).toFixed(1))}M` : n >= 1e5 ? `${Math.round(n / 1e3)}K` : Math.round(n).toLocaleString("en-US");
export const stretch = (minutes: number) => {
  const h = Math.floor(minutes / 60), m = Math.round(minutes % 60);
  return [h ? many(h, "hour") : "", m || !h ? many(m, "minute") : ""].filter(Boolean).join(" and ");
};
export const listed = (names: string[]) => names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

export const KIND: Record<RecapKind, { lead: string; tag: string; said: (n: number) => string }> = {
  commands: { lead: "Running commands", tag: "Commands run", said: (n) => many(n, "command") + " run" },
  read: { lead: "Reading files", tag: "Files read", said: (n) => many(n, "file") + " read" },
  find: { lead: "Digging through files", tag: "File searches", said: (n) => many(n, "file search", "file searches") },
  web: { lead: "Searching the web", tag: "Web searches", said: (n) => many(n, "web search", "web searches") },
  pages: { lead: "Reading web pages", tag: "Web pages", said: (n) => many(n, "web page") + " worked through" },
  wrote: { lead: "Writing files", tag: "Files written", said: (n) => many(n, "file change") },
  skills: { lead: "Checking the playbook", tag: "Skills opened", said: (n) => many(n, "skill") + " opened" },
  pictures: { lead: "Making pictures", tag: "Pictures made", said: (n) => many(n, "picture") + " made" },
  memory: { lead: "Remembering things", tag: "Memory", said: (n) => many(n, "thing") + " remembered" },
  other: { lead: "A bit of everything", tag: "Everything else", said: (n) => many(n, "other step") },
};
const TOOLS: [RegExp, RecapKind][] = [
  [/^(terminal|process|process_manage|execute_code|code_execution|bash|shell)$/, "commands"], [/^read_file$/, "read"], [/^(search_files|grep|glob)$/, "find"],
  [/^web_search$|_search_web$/, "web"], [/^(web_extract|web_fetch|browser_)/, "pages"], [/^(write_file|patch|edit_file)$/, "wrote"], [/^skill/, "skills"],
  [/image_gen|generate_image|images?_make|video_gen/, "pictures"], [/^(memory|honcho_|session_search)/, "memory"],
];
export const kindOf = (tool: string): RecapKind => TOOLS.find(([re]) => re.test(tool))?.[1] ?? "other";

/** The title at the end. Each habit has a mark to reach; the one furthest past its own wins. A crew of four or more is
 *  a Foreman unless a habit is well past (a quarter over), and with too little to go by it's the plain one. */
export function titleOf(r: Omit<Recap, "title">): RecapTitle {
  const crew = r.agents.length, days = r.days.filter(Boolean).length, one = r.agents[0]?.name ?? "your agent";
  const plain: RecapTitle = crew > 1 ? { id: "foreman", name: "Foreman", line: `Runs a crew of ${spell(crew)}.` }
    : { id: "solo", name: "Solo Operator", line: `You and ${one}, ${many(days, "day")} on the job.` };
  if (r.messages < 20) return plain;
  const of = (from: number, to: number) => r.hours.slice(from, to).reduce((a, b) => a + b, 0) / r.messages;
  const weekends = r.days.reduce((sum, n, i) => sum + (n && weekend(addDays(r.from, i)) ? n : 0), 0) / r.messages;
  const habits: (RecapTitle & { past: number })[] = [
    { id: "night", name: "Night Shift", line: "Gets it done after midnight.", past: of(0, 5) / 0.2 },
    { id: "first", name: "First on Site", line: "Up and moving before everyone else.", past: of(5, 8) / 0.25 },
    { id: "weekend", name: "Weekend Shift", line: "Builds when everyone else clocks out.", past: r.days.length >= 14 ? weekends / 0.38 : 0 },
    { id: "dispatcher", name: "Dispatcher", line: "Short calls, fast handoffs.", past: r.lengths.median ? 8 / r.lengths.median : 0 },
    { id: "writer", name: "Spec Writer", line: "Lays out the whole job in one note.", past: r.lengths.median / 40 },
    { id: "super", name: "Site Super", line: "Sets the plan and lets it run.", past: Math.max(r.asked / r.messages / 60, r.jobs / r.messages / 4) },
  ];
  const best = habits.sort((a, b) => b.past - a.past)[0];
  if (best.past < (crew >= 4 ? 1.25 : 1)) return plain;
  const { past: _past, ...title } = best;
  return title;
}
