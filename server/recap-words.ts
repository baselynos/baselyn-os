// What the year recap reads in one stored message (server/recap-worker.ts): was it typed by a person, who, and a few
// harmless facts about it. Nothing here keeps what was said: it answers with numbers, yes or no, and which of the listed
// everyday words (src/lib/recap/habits.ts) were in it.
import { BRIEF_END, LEFT_END, NOTE_END, storedWords } from "./chat-blocks.ts";
import type { Habit, Laugh } from "../src/lib/recap/habits.ts";
import { NO_OWNER_WORDS, OUTSIDE_HEADER, OWNER_WORDS } from "../src/lib/outside-material.ts";

/** Where a person talks to an agent. A run nobody typed (a schedule, a hand-off, a script's one-shot) is in none of these. */
export const TALK_SOURCES = new Set(["discord", "telegram", "slack", "whatsapp", "signal", "matrix", "sms", "email", "teams", "mattermost",
  "bluebubbles", "imessage", "bwapp", "cli", "tui", "local", "api_server", "web", "desktop"]);

// The OS's own notes in front of a message (server/chat-blocks.ts). Here they come off by their first and last lines
// alone, whatever they say: an old one, or one from before the OS was renamed, mustn't count as the owner's words. One
// with no last line is all that's left of the message.
const NOTES = [["[Project brief — from ", BRIEF_END], ["[Where we left off — from ", LEFT_END], ["[About this chat — from ", NOTE_END]] as const;
function afterNote(t: string): string | null {
  const note = NOTES.find(([head]) => t.startsWith(head));
  if (!note) return null;
  const end = `\n${note[1]}`;
  for (let i = t.indexOf(end); i >= 0; i = t.indexOf(end, i + 1)) { const to = i + end.length; if (to === t.length || t[to] === "\n") return t.slice(to).trimStart(); }
  return "";
}
/** Something forwarded: the owner's own line over it, and never the material. */
const overForwarded = (t: string) => (t.startsWith(NO_OWNER_WORDS) ? "" : t.startsWith(`${OWNER_WORDS}\n`) && t.includes(`\n\n${OUTSIDE_HEADER}`) ? t.slice(OWNER_WORDS.length, t.indexOf(`\n\n${OUTSIDE_HEADER}`)).trim() : null);
/** The files the OS lists under a message. */
const FILES = /(?:^|\n\n)\[Files from [^\]\n]{1,80} — saved on this machine\]\n[\s\S]*$/;

// what Hermes and the OS put in a chat as if the owner had said it: nobody typed any of it
const AUTOMATIC = /^\[\s*(?:CONTEXT COMPACTION|ASYNC DELEGATION|IMPORTANT:|SYSTEM\b|Your active task list|STILL IN PROGRESS|Background process|Cron delivery|Continuing toward your|Sent to |Group room "|Catch-up for this room|[^\][\n]{0,60} — from (?!you))/i;
// (and one with no bracket: Hermes telling an agent to wrap up, "please" and all)
const WRAP_UP = /^You've reached the maximum number of tool[- ]calling/;
// what this OS sends an agent itself: an answer given in the app (server/asks.ts), or a recording's data
const ANSWERED = /^[^\n]{1,80} answered your ask ASK-/;
// (Hermes cuts a very long one off, so it can't be read to its end)
const data = (t: string) => { if (!t.startsWith('{"')) return false; if (t.length > 60_000) return true; try { JSON.parse(t); return true; } catch { return false; } };
// what is put around something the owner did type: it comes off, and the words stay
// (its names of files, ids and commands are not a person's name)
const AROUND = /^\[\s*(?:Triggering message|Replying to|Context around|voice message|The user|\/|\d+\]|[^\][\n]{1,120}\.\w{2,5}\]|Recent channel messages|OUT-OF-BAND USER MESSAGE|New day,|The user sent|If you need a closer look|Image:|Image attached|Document:|Files from|IMG_|#)/i;
/** Hermes making room in a long chat: what it puts at the top of the session that carries it on. */
export const madeRoom = (raw: string) => /^\s*\[\s*(?:CONTEXT COMPACTION|Your active task list)/i.test(raw);

/** A bracket at the very start, to its own closing one (a picture's description can hold brackets of its own). */
function bracket(t: string): number {
  let deep = 0;
  for (let i = 0; i < t.length && i < 60_000; i++) {
    if (t[i] === "[") deep++;
    else if (t[i] === "]" && !--deep) return i + 1;
  }
  return -1;
}
// a message sent while the agent was busy: Hermes says where it came from first, then the words
const ORIGIN = /^Gateway message origin \(JSON data[^\n]*\n(\{[^\n]*\})\n(?:Do not guess[^\n]*\n)?/, LATE_END = /\n?\[\/OUT-OF-BAND USER MESSAGE\][\s\S]*$/;
// older lines from the chat, put above a message (what was replied to, what was said lately) with their writers' names on
// them. None of it is this message: that starts after the mark
const QUOTED = /^\[(?:Context around the replied-to message|Recent channel messages|Messages prefixed with \[unverified\])/, NEW = "\n[New message]\n";
export type Typed = { text: string; who: string; /** the account it was sent from, when it says */ by?: string };
/** The words somebody typed and the name in front of them, or null when nobody did. Hermes puts a name there only where
 *  several people write (`shared`); anywhere else a bracket is the owner's own. */
export function typed(raw: string, shared = true): Typed | null {
  const whole = storedWords(raw).replace(/\r\n?/g, "\n").trimStart();
  let t = whole.replace(FILES, "").replace(LATE_END, ""), who = "", by = "", any = t !== whole;
  for (let i = 0; i < 60; i++) { // (each picture sent has one)
    const from = ORIGIN.exec(t);
    if (from) {
      try { const o = JSON.parse(from[1]) as { user_id?: unknown; from_bot?: unknown }; if (o.from_bot) return null; if (typeof o.user_id === "string") by = o.user_id; } catch { /* then it doesn't say */ }
      t = t.slice(from[0].length).trimStart(); any = true;
      continue;
    }
    if (!t.startsWith("[")) break;
    const rest = afterNote(t);
    if (rest !== null) { t = rest; any = true; continue; }
    if (AUTOMATIC.test(t)) return null;
    const mark = QUOTED.test(t) ? t.indexOf(NEW) : -1;
    if (mark >= 0) { t = t.slice(mark + NEW.length).trimStart(); any = true; continue; }
    if (AROUND.test(t)) {
      const end = bracket(t);
      if (end < 0) return null; // cut off half-way: nothing of the owner's to find
      t = t.slice(end).trimStart(); any = true;
      continue;
    }
    if (who || !shared) break;
    // a name, whatever is in it ("Sam | Ops", "[Crew] Sam"). One that can't be read is still somebody's, and not the owner's
    const end = bracket(t), name = end < 0 ? "" : t.slice(1, end - 1).trim();
    who = name.length > 80 || name.includes("\n") ? "?" : name || "?";
    if (end > 0) t = t.slice(end).trimStart();
    any = true;
    if (end < 0) break;
  }
  if (WRAP_UP.test(t) || ANSWERED.test(t) || data(t)) return null;
  const note = overForwarded(t);
  if (note !== null) { t = note; any = true; }
  t = t.replace(/\(The user sent a message with no text content\)/g, "").trim();
  return t || any ? { text: t, who, ...(by ? { by } : {}) } : null;
}

// (as people type them: "lmaooo", "bruhhh", "sooo")
const LAUGH: Record<Laugh, RegExp> = {
  lol: /\blo+l+(?:z|s)?\b/i, lmao: /\blmf?ao+\b/i, haha: /\b(?:a|ba|bwa|mwa|mua)?(?:h+a+){2,}h*\b/i, hehe: /\b(?:h+e+){2,}h*\b/i,
  jaja: /\b(?:j+a+){2,}j*\b/i, rofl: /\brofl\b/i, "😂": /😂|🤣/,
};
const HABIT: Record<Habit, RegExp> = {
  bro: /\bbro+\b/i, bruh: /\bbru+h+\b/i, dude: /\bdu+de+\b/i, yo: /^yo+\b/i, "y'all": /\by['’]?all\b/i, idk: /\bidk\b/i, tbh: /\btbh\b/i, ngl: /\bngl\b/i, fr: /\bfr\b/i,
  lowkey: /\blow ?key\b/i, hella: /\bhella\b/i, sheesh: /\bshee+sh\b/i, omg: /\bomg+\b/i, ugh: /\bugh+\b/i, hmm: /\bhm+\b/i, sooo: /\bso{2,}\b/i,
  honestly: /\bhonestly\b/i, literally: /\bliterally\b/i, basically: /\bbasically\b/i, actually: /\bactually\b/i, definitely: /\bdefin(?:i|a)te?ly\b/i, crazy: /\bcra+zy\b/i,
  vibe: /\bvib(?:e|es|ing|ey)\b/i, dope: /\bdope\b/i, cool: /\bcoo+l\b/i, nice: /\bni+ce+\b/i, bet: /^bet\b/i, gotcha: /\bgotcha\b/i,
  yeah: /\b(?:ye+a+h*|ya+h?|yup|yep)\b/i, ok: /\b(?:ok+|oka+y+)\b/i, btw: /\bbtw\b/i, anyway: /\banyways?\b/i, wait: /^wa+it\b/i, "real quick": /\b(?:real quick|quick question)\b/i,
  asap: /\basap\b/i, kinda: /\bkinda\b/i, maybe: /\bmaybe\b/i, gonna: /\bgonna\b/i, just: /\bjust\b/i,
};
const found = <K extends string>(list: Record<K, RegExp>, text: string) => (Object.keys(list) as K[]).filter((k) => list[k].test(text));
const LONG = 1500; // a longer one is mostly pasted: what it says isn't the owner talking
export const laughs = (text: string): Laugh[] => (text.length > LONG ? [] : found(LAUGH, text));
export const habits = (text: string): Habit[] => (text.length > LONG ? [] : found(HABIT, text));

/** Things people say to their agents, counted once per message. */
const SAYINGS = {
  please: /\b(?:please|pls|plz)\b/i,
  thanks: /\b(?:thanks|thank you|thank u|thx|ty)\b/i,
  sorry: /\b(?:sorry|my bad|oops)\b/i,
  wait: /^(?:wait|hold on|hang on|hold up)\b/i,
  praise: /\b(?:love it|love this|perfect|beautiful|awesome|amazing|nailed it|great job|good job|nice work)\b/i,
  go: /\b(?:send it|do it|go ahead|ship it|let'?s go)\b/i,
  also: /\b(?:one more thing|oh and|and also)\b/i,
  nevermind: /\b(?:never ?mind|nvm)\b/i,
  why: /\bwhy\b/i,
  morning: /\b(?:good morning|gm|morning)\b/i,
  night: /\b(?:good ?night|gn|heading to bed|going to bed)\b/i,
};
export type Saying = keyof typeof SAYINGS | "laugh";
export const sayings = (text: string): Saying[] => (text.length > LONG ? [] : [...found(SAYINGS, text), ...(laughs(text).length ? ["laugh" as const] : [])]);
export const words = (text: string) => { let n = 0; for (const _ of text.matchAll(/\S+/g)) n++; return n; };
