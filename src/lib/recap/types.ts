// The year recap (docs/RECAP.md): what one year with the crew came to, as numbers. The OS counts them
// (server/recap.ts), and the same scenes (scenes.ts) draw them in the browser, in the phone's app and in the picture
// and the video that get shared. Never a piece of a message, a file, a project or a place: only counts, days, the
// agents' names, and which of a fixed list of everyday words the owner leans on (habits.ts).
import type { Habit, Laugh } from "./habits.ts";

export type RecapKind = "commands" | "read" | "find" | "web" | "pages" | "wrote" | "skills" | "pictures" | "memory" | "other";
type RecapAgent = { id: string; name: string; /** its part of the crew's work, 0–1 */ share: number; messages: number; steps: number };
export type RecapTitle = { id: "foreman" | "solo" | "night" | "first" | "weekend" | "dispatcher" | "writer" | "super"; name: string; line: string };
export type Recap = {
  v: 1; year: number;
  /** The days counted: the first and the last with anything on them (YYYY-MM-DD). */
  from: string; to: string;
  messages: number;
  /** The owner's messages by hour of the day (24), and on each day from `from` to `to`. */
  hours: number[]; days: number[];
  /** Minutes after midnight of the latest message sent before 5 AM (null: never). */
  late: number | null;
  streak: { days: number; from: string; to: string };
  /** The longest quiet spell between two messages: whole days with none, and how many came the day it ended. */
  gap: { days: number; back: number };
  best: { day: string; messages: number; steps: number };
  steps: number; /** … done for something the owner asked, not a schedule */ asked: number;
  jobs: number;
  kinds: { kind: RecapKind; n: number }[];
  /** The longest an agent stayed on one thing it was asked, and the most steps one took. */
  work: { minutes: number; steps: number };
  /** The owner's messages by words: how many had one, the middle one, the longest, and nine from short to long. */
  lengths: { one: number; median: number; longest: number; mix: number[] };
  said: { please: number; thanks: number; laugh: number; sorry: number; praise: number };
  /** How they laugh, the most first, and the words that are most theirs (up to three). */
  laughs: { how: Laugh; n: number }[]; habits: { word: Habit; n: number }[];
  replyWords: number;
  agents: RecapAgent[];
  /** What the AI would cost at list prices and what the plans cost, in dollars (null where the OS keeps no count). */
  money: { used: number; paid: number } | null;
  title: RecapTitle;
};
/** What a phone or the OS's own screen is told: a recap, or why there's none yet. */
export type RecapAnswer = { recap: Recap | null; /** counting: 0–1 */ counting: number | null; years: number[]; note?: string };
