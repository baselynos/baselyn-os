// The steps of a Crew reply in plain words, the way T3 Code and the phone app show them. Pure, so it's tested (test/chat-steps.test.ts); the
// drawing is src/views/chat-steps.tsx.
//
// Nothing on the level a person reads names a tool, shows JSON or a raw error: each step is a sentence ("Ran a command",
// "Looked at an image"), with one line on what it was about. What went in and what came back are one more click.
// The words are the phone's (bw-app hermes-plugin/bwapp/step_text.py LABELS, PREFIX_LABELS, OTHER, SHOWN) and its
// time words (bw-app app/src/ui/time.ts minutes, store/livework.ts ranFor, ui/stepsview.ts foldedLine).
import { credentialName, redact } from "../../server/redact.ts";
import { picturesShape, unwrapBridge } from "./step-pictures.ts";

export type StepState = "running" | "done" | "failed";
/** A tool call as a Crew chat keeps it (src/views/comms.tsx Tool): `seconds` how long it took when known, `at` when this
 *  page saw it start (ms), for one still running. */
export type StepTool = {
  name: string; state: StepState; args?: unknown; preview?: string | null; output?: string | null; seconds?: number; at?: number;
  /** The stream's call id (when it gives one), and the name it came under when that was Hermes' tool bridge (`tool_call`):
   *  the step is named for the call inside it, and its finish still comes under the bridge's name. `seq`: which step of the
   *  turn it is by the order the steps started (0 first), the key the OS's own pictures event names it by. */
  id?: string; via?: string; seq?: number;
  /** Its pictures as the server read them (server/comms.ts from the history, or server/step-pictures.ts liveSteps while the
   *  turn streams: only ever from Hermes' saved rows, never from the stream's words; src/lib/step-pictures.ts), and the
   *  chat they're asked for from when that's another id (a compressed chat's continuation). */
  pics?: { files: string[]; links: string[]; made?: string[]; shots?: string[] }; chat?: string;
};

// ── Words for each tool: done, under way, didn't work ──
type Words = readonly [done: string, going: string, failed: string];
const LABELS: Record<string, Words> = {
  browser_navigate: ["Opened a web page", "Opening a web page", "Couldn't open a web page"],
  delegate_task: ["Worked with another agent", "Working with another agent", "Couldn't reach another agent"],
  execute_code: ["Ran a calculation", "Running a calculation", "Couldn't run a calculation"],
  file_read: ["Read a file", "Reading a file", "Couldn't read a file"],
  read_file: ["Read a file", "Reading a file", "Couldn't read a file"],
  search_files: ["Looked through files", "Looking through files", "Couldn't look through files"],
  terminal: ["Ran a command", "Running a command", "Couldn't run a command"],
  web_extract: ["Read a web page", "Reading a web page", "Couldn't read a web page"],
  web_search: ["Searched the web", "Searching the web", "Couldn't search the web"],
  write_file: ["Wrote a file", "Writing a file", "Couldn't write a file"],
  honcho_search: ["Searched memory", "Searching memory", "Couldn't search memory"],
  honcho_reasoning: ["Checked earlier talks", "Checking earlier talks", "Couldn't check earlier talks"],
  honcho_profile: ["Checked a saved profile", "Checking a saved profile", "Couldn't check the saved profile"],
  honcho_context: ["Checked past context", "Checking past context", "Couldn't check past context"],
  honcho_dialectic: ["Checked earlier talks", "Checking earlier talks", "Couldn't check earlier talks"],
  memory: ["Updated memory", "Updating memory", "Couldn't update memory"],
  memory_search: ["Searched memory", "Searching memory", "Couldn't search memory"],
  session_search: ["Checked past talks", "Checking past talks", "Couldn't check past talks"],
  skill_view: ["Checked a skill", "Checking a skill", "Couldn't check the skill"],
  skills_list: ["Checked available skills", "Checking available skills", "Couldn't check available skills"],
  skill_manage: ["Updated a skill", "Updating a skill", "Couldn't update the skill"],
  cronjob: ["Worked on scheduled jobs", "Working on scheduled jobs", "Couldn't finish the scheduled job step"],
  schedule_cronjob: ["Set up a scheduled job", "Setting up a scheduled job", "Couldn't set up the scheduled job"],
  list_cronjobs: ["Checked scheduled jobs", "Checking scheduled jobs", "Couldn't check scheduled jobs"],
  remove_cronjob: ["Removed a scheduled job", "Removing a scheduled job", "Couldn't remove the scheduled job"],
  todo: ["Updated tasks", "Updating tasks", "Couldn't update tasks"],
  browser_snapshot: ["Looked at a web page", "Looking at a web page", "Couldn't see the web page"],
  browser_click: ["Clicked on a web page", "Clicking on a web page", "Couldn't click on the web page"],
  browser_type: ["Typed on a web page", "Typing on a web page", "Couldn't type on the web page"],
  browser_scroll: ["Scrolled a web page", "Scrolling a web page", "Couldn't scroll the web page"],
  browser_back: ["Went back a page", "Going back a page", "Couldn't go back a page"],
  browser_press: ["Pressed a key in the browser", "Pressing a key in the browser", "Couldn't press the key"],
  browser_close: ["Closed the browser", "Closing the browser", "Couldn't close the browser"],
  browser_get_images: ["Found images on a web page", "Looking for images on a web page", "Couldn't find page images"],
  browser_vision: ["Looked at a web page", "Looking at a web page", "Couldn't see the web page"],
  browser_console: ["Checked for problems on a web page", "Checking for problems on a web page", "Couldn't check the web page"],
  camofox_navigate: ["Opened a web page", "Opening a web page", "Couldn't open the web page"],
  camofox_snapshot: ["Looked at a web page", "Looking at a web page", "Couldn't see the web page"],
  camofox_click: ["Clicked on a web page", "Clicking on a web page", "Couldn't click on the web page"],
  camofox_type: ["Typed on a web page", "Typing on a web page", "Couldn't type on the web page"],
  imessage_text_bruce: ["Sent a message", "Sending a message", "Couldn't send the message"],
  imessage_continue_in_thread: ["Replied to a talk", "Replying to a talk", "Couldn't send the reply"],
  send_message: ["Sent a message", "Sending a message", "Couldn't send the message"],
  clarify: ["Asked a question", "Asking a question", "Couldn't ask the question"],
  ha_get_state: ["Checked the house", "Checking the house", "Couldn't check the house"],
  ha_call_service: ["Used a home control", "Using a home control", "Couldn't use the home control"],
  ha_list_entities: ["Checked the home controls", "Checking the home controls", "Couldn't check the home controls"],
  spotify_play: ["Played music on Spotify", "Playing music on Spotify", "Couldn't play music on Spotify"],
  spotify_pause: ["Paused Spotify", "Pausing Spotify", "Couldn't pause Spotify"],
  spotify_search: ["Searched Spotify", "Searching Spotify", "Couldn't search Spotify"],
  vision_analyze: ["Looked at an image", "Looking at an image", "Couldn't look at the image"],
  image_generate: ["Made an image", "Making an image", "Couldn't make the image"],
  text_to_speech: ["Spoke aloud", "Speaking aloud", "Couldn't speak aloud"],
  video_generate: ["Made a video", "Making a video", "Couldn't make the video"],
  patch: ["Edited a file", "Editing a file", "Couldn't edit the file"],
  process: ["Checked a running task", "Checking a running task", "Couldn't check the running task"],
  ask_owner: ["Asked the owner", "Asking the owner", "Couldn't reach the owner"],
  owner_action_center: ["Checked what needs a decision", "Checking what needs a decision", "Couldn't check what needs a decision"],
};
const OTHER: Words = ["Worked on the request", "Working on the request", "Couldn't finish a step"];
const BROWSER: Words = ["Used the browser", "Using the browser", "Couldn't use the browser"];
const HOUSE: Words = ["Used the home controls", "Using the home controls", "Couldn't use the home controls"];
const PREFIX_LABELS: Record<string, Words> = {
  honcho_: ["Checked memory", "Checking memory", "Couldn't check memory"],
  browser_: BROWSER,
  camofox_: BROWSER,
  ha_: HOUSE,
  homeassistant_: HOUSE,
  spotify_: ["Used Spotify", "Using Spotify", "Couldn't use Spotify"],
  imessage_: ["Used Messages", "Using Messages", "Couldn't use Messages"],
};
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
function wordsFor(name: string): Words {
  if (own(LABELS, name)) return LABELS[name];
  const cut = name.indexOf("_");
  const prefix = cut > 0 && cut < name.length - 1 ? name.slice(0, cut + 1) : "";
  return prefix && own(PREFIX_LABELS, prefix) ? PREFIX_LABELS[prefix] : OTHER;
}
/** A step in plain words: "Ran a command"; under way "Running a command"; didn't work "Couldn't run a command". An
 *  unknown tool is "Worked on the request". */
export function stepTitle(t: Pick<StepTool, "name" | "state">): string {
  const w = wordsFor(String(t.name ?? ""));
  return t.state === "running" ? w[1] : t.state === "failed" ? w[2] : w[0];
}

// ── Kinds: the icon a step gets, and how a run of steps is counted ──
export type Kind = "command" | "code" | "read" | "find" | "edit" | "write" | "search" | "page" | "browser" | "image" | "made"
  | "memory" | "skill" | "message" | "agent" | "other";
const KIND: Record<string, Kind> = {
  terminal: "command", process: "command", execute_code: "code",
  read_file: "read", file_read: "read", search_files: "find", patch: "edit", write_file: "write",
  web_search: "search", web_extract: "page", browser_navigate: "page", camofox_navigate: "page",
  vision_analyze: "image", image_generate: "made", video_generate: "made",
  memory: "memory", memory_search: "memory", session_search: "memory",
  skill_view: "skill", skills_list: "skill", skill_manage: "skill",
  send_message: "message", delegate_task: "agent",
};
export function stepKind(name: string): Kind {
  const n = String(name ?? "");
  if (own(KIND, n)) return KIND[n];
  if (/^(browser|camofox)_/.test(n)) return "browser";
  if (/^honcho_/.test(n)) return "memory";
  if (/^imessage_/.test(n)) return "message";
  return "other";
}
// How many of a kind, in the words of a summary ("ran 15 commands", "read 1 file", "searched the web 3 times")
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const times = (n: number, what: string) => (n === 1 ? what : `${what} ${n} times`);
const COUNT: Record<Exclude<Kind, "other">, (n: number) => string> = {
  command: (n) => `ran ${plural(n, "command")}`,
  code: (n) => `ran ${plural(n, "calculation")}`,
  read: (n) => `read ${plural(n, "file")}`,
  find: (n) => times(n, "looked through files"),
  edit: (n) => `edited ${plural(n, "file")}`,
  write: (n) => `wrote ${plural(n, "file")}`,
  search: (n) => times(n, "searched the web"),
  page: (n) => `read ${plural(n, "web page")}`,
  browser: (n) => times(n, "used the browser"),
  image: (n) => `looked at ${plural(n, "image")}`,
  made: (n) => `made ${n === 1 ? "a picture or video" : `${n} pictures or videos`}`,
  memory: (n) => times(n, "checked memory"),
  skill: (n) => `checked ${plural(n, "skill")}`,
  message: (n) => `sent ${plural(n, "message")}`,
  agent: (n) => (n === 1 ? "handed work to another agent" : `handed ${n} tasks to other agents`),
};
const list = (parts: string[]) => (parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`);
const upper = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
/** One line for a run of steps: "Ran 15 commands and read 1 file". The biggest kinds are named (all of them when there
 *  are three or fewer; else the two biggest) and the rest are "and 4 other steps". One that didn't work is said quietly
 *  after a dot: "· 1 didn't work". */
export function runSummary(tools: Pick<StepTool, "name" | "state">[]): string {
  const counts = new Map<Kind, number>();
  for (const t of tools) { const k = stepKind(t.name); counts.set(k, (counts.get(k) ?? 0) + 1); }
  const other = counts.get("other") ?? 0;
  counts.delete("other");
  const named = [...counts].sort((a, b) => b[1] - a[1]); // (a stable sort: a tie keeps the order the kinds first came in)
  const groups = named.length + (other ? 1 : 0);
  const shown = groups <= 3 ? named : named.slice(0, 2);
  const rest = tools.length - shown.reduce((n, [, c]) => n + c, 0);
  const parts = shown.map(([k, n]) => COUNT[k as Exclude<Kind, "other">](n));
  if (rest) parts.push(shown.length ? plural(rest, "other step") : plural(rest, "step"));
  const failed = tools.filter((t) => t.state === "failed").length;
  const line = upper(list(parts));
  return failed ? `${line} · ${failed} didn't work` : line;
}
/** The kind a summary row's icon shows: the biggest one in the run. */
export function runKind(tools: Pick<StepTool, "name">[]): Kind {
  const counts = new Map<Kind, number>();
  for (const t of tools) { const k = stepKind(t.name); counts.set(k, (counts.get(k) ?? 0) + 1); }
  let best: Kind = "other", most = 0;
  for (const [k, n] of counts) if (n > most) { best = k; most = n; }
  return best;
}

// ── What a step was about, in one line ──
// The argument that says what a step was about (step_text.py SHOWN), and for files their name, for web pages the address.
const SHOWN: Record<string, string> = {
  terminal: "command", execute_code: "code", skill_view: "name", skill_manage: "name", session_search: "query", memory_search: "query",
  honcho_search: "query", search_files: "pattern", delegate_task: "goal", process: "action", vision_analyze: "question", memory: "content",
  cronjob: "name", schedule_cronjob: "name", remove_cronjob: "job_id", send_message: "message", imessage_text_bruce: "message",
  imessage_continue_in_thread: "message", ha_call_service: "entity_id", ha_get_state: "entity_id", web_search: "query", spotify_search: "query",
};
const FILE_ARGS = ["path", "file_path"];
// The shell's boilerplate is passed over for the first line that says something (step_text.py SHELL_BOILERPLATE)
const SHELL_BOILERPLATE = /^\s*(?:#!|set(?:\s+[-+][a-zA-Z]+(?:\s+pipefail)?)+(?:\s+-o\s+\S+)*\s*$|export\s+PATH=)/;
const CODE_BOILERPLATE = /^\s*(?:#!|from\s+\S+\s+import\b|import\s+\S+|# -\*- coding:)/;
// Secret-shaped words never show on the row or in what went in, even to the owner. The app's own redaction
// (server/redact.ts: keys, tokens, JWTs, Bearer and Basic in any case, an Authorization header, a user:password after -u,
// a sign-in in an address, a webhook's secret path, NAME=value) goes over every argument whole, before anything is cut;
// on top of it, what a command line or a link carries that it lets by (it's tuned for search, not for a line on screen):
// any value given to a name that says key, token, secret or password (a whole part of the name: --max-tokens and
// --keyboard aren't), a value after such a flag, and a link's query and fragment.
// any value given to a credential's name, read in one pass: another name goes on to what follows its = (a link's
// ?token=…), never back over it, so one long unbroken token costs one read
const NAME_EQ = /(?<![\w.-])(-{0,2}[A-Za-z][\w.-]*)(\s*=\s*)/g;
function anyNamed(text: string): string {
  let out = "", from = 0;
  NAME_EQ.lastIndex = 0;
  for (let m = NAME_EQ.exec(text); m; m = NAME_EQ.exec(text)) {
    if (!credentialName(m[1])) continue;
    let j = NAME_EQ.lastIndex;
    const q = text[j] === '"' || text[j] === "'" ? text[j] : "";
    if (q) { const end = text.indexOf(q, j + 1); j = end < 0 ? text.length : end + 1; }
    else while (j < text.length && !/[\s&]/.test(text[j])) j++;
    out += `${text.slice(from, NAME_EQ.lastIndex)}[redacted]`;
    from = NAME_EQ.lastIndex = j;
  }
  return from ? out + text.slice(from) : text;
}
const CRED_FLAG = /(?<![\w.-])(--?(?:[A-Za-z0-9]+-)*(?:pass|password|passwd|passphrase|pwd|token|secret|api-?key|apikey|key|bearer)\s+)("[^"]*"?|'[^']*'?|(?!-)\S+)/gi;
const EXTRA: ([RegExp, string] | ((t: string) => string))[] = [
  anyNamed,
  [CRED_FLAG, "$1[redacted]"],
  [/(sshpass\s+-p\s*)("[^"]*"?|'[^']*'?|\S+)/g, "$1[redacted]"],
  [/(\b[a-z][a-z0-9+.-]{1,15}:\/\/[^\s?#'"<>]+)[?#][^\s'"<>]*/gi, "$1"],
];
export const scrub = (s: string) => EXTRA.reduce((v, r) => (typeof r === "function" ? r(v) : v.replace(r[0], r[1])), redact(s));
/** Every string in a step's arguments through the redaction, whole, before a line is cut from one or it's shown; a value
 *  whose own name says it's a credential (api_key, Authorization, cookie) goes whole. */
function redactArgs(v: unknown, depth = 0): unknown {
  if (typeof v === "string") return scrub(v);
  if (depth > 3 || !v || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map((x) => redactArgs(x, depth + 1));
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) =>
    [k, typeof x === "string" && x && (credentialName(k) || /^(?:authorization|proxy-authorization|cookie|set-cookie|auth)$/i.test(k)) ? "[redacted]" : redactArgs(x, depth + 1)]));
}
/** What went in, as a person would read it: a command as `$ command`, anything else as its JSON; redacted as the line is. */
export function stepInput(t: Pick<StepTool, "args">): string {
  const a = t.args;
  if (a === null || a === undefined || a === "") return "";
  if (typeof a === "string") return scrub(a);
  if (typeof a === "object" && !Array.isArray(a) && !Object.keys(a as object).length) return "";
  const r = redactArgs(a) as any;
  if (r && typeof r === "object" && !Array.isArray(r) && typeof r.command === "string" && Object.keys(r).length <= 3) return `$ ${r.command}`;
  try { return JSON.stringify(r, null, 2); } catch { return ""; }
}

const line1 = (s: string, skip?: RegExp) => {
  const lines = s.split("\n").filter((l) => l.trim());
  return (skip ? lines.find((l) => !skip.test(l)) : undefined) ?? lines[0] ?? "";
};
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : "");
const baseName = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() ?? "";
const address = (u: string) => {
  try { const x = new URL(u); return x.protocol === "http:" || x.protocol === "https:" ? `${x.host}${x.pathname === "/" ? "" : x.pathname}` : ""; } catch { return ""; }
};
/** One line on what a step was about: the command, the search words, the file's name, the skill's name, the page's
 *  address. "" when its arguments don't say. Cut by the screen, not here, apart from a hard cap. */
export function stepAbout(t: Pick<StepTool, "name" | "args">): string {
  const name = String(t.name ?? ""), a = t.args && typeof t.args === "object" && !Array.isArray(t.args) ? redactArgs(t.args) as Record<string, unknown> : null;
  if (!a) return "";
  let v = "";
  if (name === "delegate_task") {
    const tasks = a.tasks;
    v = Array.isArray(tasks) && tasks[0] && typeof tasks[0] === "object" ? str((tasks[0] as any).goal) : str(a.goal);
    if (v && Array.isArray(tasks) && tasks.length > 1) v += ` (and ${tasks.length - 1} more)`;
  } else if (name === "web_extract" || name === "browser_navigate" || name === "camofox_navigate") {
    const urls = Array.isArray(a.urls) ? a.urls.filter((x): x is string => typeof x === "string") : [];
    v = address(str(a.url) || urls[0] || "");
    if (v && urls.length > 1) v += ` (and ${urls.length - 1} more)`;
  } else if (name === "todo" && Array.isArray(a.todos) && a.todos.length) {
    const first = a.todos[0];
    v = str(typeof first === "object" && first ? (first as any).content : first);
    if (v && a.todos.length > 1) v += ` (and ${a.todos.length - 1} more)`;
  } else if (own(SHOWN, name)) {
    v = str(a[SHOWN[name]]);
    if (name === "skill_view" && v && str(a.file_path)) v += ` · ${baseName(str(a.file_path))}`;
  }
  if (!v) { const p = FILE_ARGS.map((k) => str(a[k])).find(Boolean); if (p) v = baseName(p); }
  if (!v) v = str(a.query) || str(a.name) || str(a.url && address(str(a.url)));
  const first = line1(v, name === "terminal" ? SHELL_BOILERPLATE : name === "execute_code" ? CODE_BOILERPLATE : undefined);
  return scrub(first.replace(/\s+/g, " ").trim()).slice(0, 240);
}
/** A command's line is in the mono face. */
export const aboutIsCode = (name: string) => name === "terminal" || name === "execute_code" || name === "process";

/** What came back from a step, for its detail: only its result. A step's start preview is what went in, never this
 *  (Hermes can finish a call with no result preview; the history's copy fills it in). */
export const resultText = (t: Pick<StepTool, "output">) => backText(t.output);

/** What came back, tidied for the step's detail. Hermes hands most results back as a JSON object; a command's is
 *  `{"output", "exit_code", "error"}`. That reads as its output, then "Exit code N" when it isn't 0, then the error.
 *  Any other JSON is laid out with indents; anything that isn't JSON comes back as it was. */
export function backText(raw: string | null | undefined): string {
  const s = (raw ?? "").trim();
  if (!s) return "";
  if (!/^[[{]/.test(s)) return raw as string;
  let v: unknown;
  try { v = JSON.parse(s); } catch { return raw as string; }
  if (v && typeof v === "object" && !Array.isArray(v) && typeof (v as any).output === "string") {
    const o = v as Record<string, unknown>;
    const parts = [String(o.output).replace(/\s+$/, "")];
    if (Number.isInteger(o.exit_code) && o.exit_code !== 0) parts.push(`Exit code ${o.exit_code}`);
    if (typeof o.error === "string" && o.error.trim()) parts.push(o.error.trim());
    const rest = Object.keys(o).filter((k) => !["output", "exit_code", "error"].includes(k) && o[k] !== null && o[k] !== "");
    if (rest.length) parts.push(JSON.stringify(Object.fromEntries(rest.map((k) => [k, o[k]])), null, 2));
    return parts.filter(Boolean).join("\n\n");
  }
  return JSON.stringify(v, null, 2);
}

// ── Times ──
/** A time that is over: "6 s", "2 min" (the phone's `minutes`). */
export function minutes(seconds: number): string {
  return seconds < 60 ? `${Math.max(1, Math.round(seconds))} s` : `${Math.round(seconds / 60)} min`;
}
/** A time still running: "12 s", "1 min 46 s", "1 h 2 min" (the phone's `ranFor`). */
export function ranFor(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${s % 60} s`;
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}
const known = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;
/** The head line over a reply's steps. While it's written: "Working for 1 min 46 s · 3 steps"; finished: "Worked for
 *  21 s · 2 steps". A part that isn't known is left out ("2 steps" for an old chat with no times). */
export function headLine(writing: boolean, count: number, seconds?: number | null): string {
  const n = Math.max(0, Math.round(count));
  const steps = n ? plural(n, "step") : "";
  const time = known(seconds) && (writing || seconds > 0) ? (writing ? ranFor(seconds) : minutes(seconds)) : "";
  if (!time) return writing ? ["Working", steps].filter(Boolean).join(" · ") : steps;
  return [`${writing ? "Working" : "Worked"} for ${time}`, steps].filter(Boolean).join(" · ");
}
/** How long a step took, for its row: "10 s"; "" when not known. A step under way counts on from when it started. */
export function stepTime(t: Pick<StepTool, "state" | "seconds" | "at">, now = Date.now()): string {
  if (t.state === "running") return known(t.at) && now >= t.at ? ranFor((now - t.at) / 1000) : "";
  return known(t.seconds) ? minutes(t.seconds) : "";
}

// ── The order things happened in ──
export type StepItem =
  | { type: "note"; key: string; text: string }
  | { type: "run"; key: string; from: number; tools: StepTool[] };
/** What the agent said on the way and the runs of back-to-back tool calls, in the order they happened (`order`: "n" a
 *  note, "t" a tool call). Chats saved before the order was kept: the notes, then the tools. */
export function stepItems(m: { notes?: string[]; tools?: StepTool[]; order?: ("n" | "t")[] }): StepItem[] {
  const tools = m.tools ?? [], notes = m.notes ?? [];
  const order = m.order?.length ? [...m.order] : [...notes.map(() => "n" as const), ...tools.map(() => "t" as const)];
  for (let n = order.filter((x) => x === "n").length; n < notes.length; n++) order.push("n");
  for (let t = order.filter((x) => x === "t").length; t < tools.length; t++) order.push("t");
  const out: StepItem[] = [];
  let ni = 0, ti = 0, k = 0;
  while (k < order.length) {
    if (order[k] === "n") { const text = notes[ni++]; if (text) out.push({ type: "note", key: `n${ni - 1}`, text }); k++; continue; }
    const from = ti;
    while (k < order.length && order[k] === "t") { ti++; k++; }
    const run = tools.slice(from, ti);
    if (run.length) out.push({ type: "run", key: `t${from}`, from, tools: run });
  }
  return out;
}
/** A run of this many or more is one summary row that opens; a shorter one is a row per step. */
export const RUN_FOLD = 4;
export const folds = (run: { tools: unknown[] }) => run.tools.length >= RUN_FOLD;

/** A reply still being written: the run it's in now, the steps since the last thing the agent said, while nothing of the
 *  answer is written yet. The same one through the pauses between two steps, so its line never folds and opens again at
 *  each of them. Null when words came last. */
export function runNow(items: readonly StepItem[], answering: boolean): string | null {
  const last = items.at(-1);
  return !answering && last?.type === "run" ? last.key : null;
}
/** The step that run's one line is about: the newest still under way, else (in a pause) the newest. */
export const stepNow = (tools: readonly StepTool[]): StepTool => tools.findLast((t) => t.state === "running") ?? tools[tools.length - 1];

/** Whether a reply's steps are drawn. `override`: what a click on this reply said (finished replies only); `pref`: the
 *  owner's choice for live replies in this browser. A finished reply is folded to its line until clicked; a live one
 *  follows the choice (shown until he says otherwise). */
export function stepsShown(live: boolean, pref: "shown" | "hidden" | undefined, override: boolean | undefined): boolean {
  if (live) return pref !== "hidden";
  return override === true;
}

// ── The owner's own message: his words, and the files he handed over ──
export type OwnerFile = { path: string; name: string; type: "image" | "file"; size: string };
const SIZE = String.raw`\d+(?:\.\d+)? (?:B|KB|MB|GB)`;
// the kind is the upload's own (src/views/comms.tsx: the Library's image, video, audio, doc or file); any plain word reads,
// and only a picture is drawn as one, everything else as a file's card
const FILE_LINE = new RegExp(String.raw`^- (\/[^\n]*?) \(([a-z]{1,12}), (${SIZE})\)$`);
const IMAGE_AT = /^\[Image attached at: (\/[^\n\]]+)\]$/;
const IMAGE_NOTE = /^\[[^\[\]\n]{1,40}\]$/; // the short line Hermes may add under a picture: "[screenshot]"
/** His message as the OS sent it (src/views/comms.tsx withFiles): his words, then, only when it ends in exactly the
 *  block the OS writes (`[Files from <owner> — saved on this machine]` and one `- <path> (<type>, <size>)` line a file),
 *  those files. Hermes' own lines for a picture (`[Image attached at: …]`, maybe one short `[screenshot]` line under each)
 *  come off only right after that block. Anything else, a look-alike he typed among it, is his words as they are. */
export function splitOwnerMessage(text: string, owner: string): { words: string; files: OwnerFile[] } {
  const plain = { words: text, files: [] as OwnerFile[] };
  const head = `[Files from ${owner} — saved on this machine]`;
  const at = text.lastIndexOf(`\n\n${head}\n`);
  if (at < 0) return plain;
  const words = text.slice(0, at);
  if (!words.trim()) return plain;
  const lines = text.slice(at + head.length + 3).replace(/\s+$/, "").split("\n");
  const files: OwnerFile[] = [];
  let i = 0;
  for (; i < lines.length; i++) {
    const m = FILE_LINE.exec(lines[i]);
    if (!m) break;
    files.push({ path: m[1], name: baseName(m[1]) || m[1], type: m[2] === "image" ? "image" : "file", size: m[3] });
  }
  if (!files.length) return plain;
  if (i < lines.length) {
    // Hermes' picture lines: after one blank line, `[Image attached at: …]` lines, each maybe with one short line under
    // it, blank lines between them allowed; nothing else, and nothing after
    if (lines[i] !== "" || i + 1 >= lines.length) return plain;
    let pics = 0;
    for (i += 1; i < lines.length; i++) {
      if (IMAGE_AT.test(lines[i])) { pics++; if (i + 1 < lines.length && IMAGE_NOTE.test(lines[i + 1]) && !IMAGE_AT.test(lines[i + 1])) i++; continue; }
      if (lines[i] === "" && pics && i + 1 < lines.length) continue;
      return plain;
    }
    if (!pics) return plain;
  }
  return { words, files };
}

/** The files this page itself sent, until the history says which the OS took in: by the chat they went to (its agent and
 *  session; a chat not made yet has none until its first message makes it) and the message's words, so the same words in
 *  another chat never borrow them. */
export function sentFilesBook() {
  const book = new Map<string, OwnerFile[]>();
  const key = (profile: string, sid: string | null | undefined, text: string) => `${profile}\n${sid ?? ""}\n${text}`;
  return {
    add(profile: string, sid: string | null | undefined, text: string, files: OwnerFile[]) { book.set(key(profile, sid, text), files); },
    /** a new chat's first message, once the chat exists */
    made(profile: string, sid: string, text: string) {
      const k = key(profile, null, text), f = book.get(k);
      if (f) { book.delete(k); book.set(key(profile, sid, text), f); }
    },
    get(profile: string, sid: string | null | undefined, text: string) { return sid ? book.get(key(profile, sid, text)) : undefined; },
  };
}

/** A message without the lines Hermes ends a saved message with for each picture it was sent (`[Image attached at: <an
 *  absolute path>]`, each maybe with one short line under it such as `[screenshot]`, blank lines between), after one blank
 *  line. Only that exact shape comes off; any other text is left as it is. */
export function withoutPictureLines(text: string): string {
  const lines = text.replace(/\s+$/, "").split("\n");
  for (let k = 2; k < lines.length; k++) {
    if (lines[k - 1] !== "" || !IMAGE_AT.test(lines[k])) continue;
    let i = k, ok = true;
    for (; i < lines.length; i++) {
      if (IMAGE_AT.test(lines[i])) { if (i + 1 < lines.length && IMAGE_NOTE.test(lines[i + 1]) && !IMAGE_AT.test(lines[i + 1])) i++; continue; }
      if (lines[i] === "" && i + 1 < lines.length) continue;
      ok = false; break;
    }
    if (ok) return lines.slice(0, k - 1).join("\n");
  }
  return text;
}

/** His message as it's drawn: split into his words and file tiles only when the block's files are exactly the ones the
 *  OS says it took in (`verified`: the history's `files`, which the server gives only for files in the agent's upload
 *  folder of a chat started in the OS, or this page's own upload records for a message it just sent). Anything else,
 *  a block he typed or one that came in from somewhere else, is his whole text, as it is. */
export function ownerMessage(text: string, owner: string, verified: readonly { path: string }[] | null | undefined): { words: string; files: OwnerFile[] } {
  const split = splitOwnerMessage(text, owner);
  const same = !!verified?.length && split.files.length === verified.length && split.files.every((f, i) => f.path === verified[i].path);
  return same ? split : { words: text, files: [] };
}

/** A call id by the server's own grammar (server/step-pictures.ts): letters, digits, `_ . : -`, 1 to 128 characters. */
const CALL_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
/** A step as the live stream starts it (`tool.started`), the `seq`th to start this turn: a call through Hermes' tool bridge
 *  is named for the call inside it, as the history names it (server/comms.ts), and keeps the bridge's name to finish
 *  under. A call id is kept only when it's one by the server's grammar. */
export function startedStep(p: { tool_name?: unknown; tool_call_id?: unknown; args?: unknown; preview?: unknown }, at: number, seq: number): StepTool {
  const raw = typeof p?.tool_name === "string" ? p.tool_name : "";
  const id = typeof p?.tool_call_id === "string" && CALL_ID.test(p.tool_call_id) ? p.tool_call_id : undefined;
  const u = unwrapBridge({ name: raw, args: p?.args });
  return { name: u.name, state: "running", args: u.args, preview: typeof p?.preview === "string" ? p.preview : null, at,
    ...(id ? { id } : {}), ...(u.name !== raw ? { via: raw } : {}), seq };
}

/** One picture of a reply: its path, what the step did with it, and the chat it's asked for from when that's not the
 *  reply's own. */
export type TurnPicture = { path: string; kind: "made" | "shot" | "look"; chat?: string };
/** The pictures of some steps, once each, from the server's own reading of them only (`pics`, checked for shape; never
 *  read again here from what the step said): the ones a step made first (a made picture wins over an earlier look at the
 *  same path), then the rest in step order. */
export function turnPictures(ts: readonly Pick<StepTool, "pics" | "chat">[]): TurnPicture[] {
  const made: TurnPicture[] = [], rest: TurnPicture[] = [];
  const all = ts.map((t) => ({ p: picturesShape(t.pics), chat: typeof t.chat === "string" && t.chat ? t.chat : undefined }));
  const madeOnes = new Set<string>();
  for (const { p, chat } of all) for (const path of p?.made ?? []) if (!madeOnes.has(path)) { madeOnes.add(path); made.push({ path, kind: "made", ...(chat ? { chat } : {}) }); }
  const seen = new Set(madeOnes);
  for (const { p, chat } of all) {
    for (const path of p?.files ?? []) {
      if (seen.has(path)) continue;
      seen.add(path);
      rest.push({ path, kind: p!.shots?.includes(path) ? "shot" : "look", ...(chat ? { chat } : {}) });
    }
  }
  return [...made, ...rest];
}

/** Which step a finish from the live stream belongs to: the call with its id when the stream gives one; otherwise the
 *  oldest call of that name still running (two of the same tool run side by side finish in the order they started, as
 *  far as anyone can tell without an id). -1 when none is. */
export function finishing(tools: readonly (Pick<StepTool, "name" | "state"> & { id?: string; via?: string })[], name: unknown, id?: unknown): number {
  if (typeof id === "string" && id) {
    const k = tools.findIndex((t) => t.id === id && t.state === "running");
    if (k >= 0) return k;
  }
  // (a bridged call finishes under the bridge's name or the call's own)
  return tools.findIndex((t) => (t.name === name || (!!t.via && t.via === name)) && t.state === "running" && !(typeof id === "string" && id && t.id && t.id !== id));
}

/** The step an agent stops on, as the chat's own card shows it: covered the same way as on every other screen. */
export const shownStep = (command: unknown) => typeof command === "string" ? redact(command) : undefined;

/** The buttons of an "Allow once?" card in a chat, in the order every approval has them: Deny first, Allow once (the main
 *  one) last. Hermes also offers a yes for good; the OS never does (server/comms.ts approve refuses it). A step nobody
 *  can read (`blank`) is only ever told no. */
export function cardChoices(offered: string[], blank: boolean) {
  const order = ["deny", "session", "once"], at = (choice: string) => { const i = order.indexOf(choice); return i < 0 ? 1.5 : i; };
  return blank ? ["deny"] : offered.filter((choice) => choice !== "always").sort((a, b) => at(a) - at(b));
}
