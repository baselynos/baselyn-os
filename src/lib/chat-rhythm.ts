// The rhythm of a chat with a person, the same rules the phone app keeps (its src/ui/chattimes.ts): the time is said once,
// centred, when there was a silence or a new day; what one side writes in a row reads as one block; only the newest thing
// you sent says how far it got. Pure functions (test/chat-rhythm.test.ts).
import type { ItemView } from "./messages";

/** Minutes of silence before the time is said again. */
export const TIME_BREAK_MS = 15 * 60_000;

/** Whether the time is said above something written at `at`, after something written at `prev`. */
export function needsTimeBreak(prev: number | undefined, at: number): boolean {
  if (prev === undefined) return true;
  return new Date(prev).toDateString() !== new Date(at).toDateString() || at - prev >= TIME_BREAK_MS;
}

/** "Today 1:55 PM", "Yesterday 4:10 PM", "Sunday 4:10 PM", "Tue, Nov 21 at 4:10 PM": the day, then the time. */
export function timeBreak(at: number, h12: boolean, now = Date.now()): { day: string; time: string } {
  const d = new Date(at), today = new Date(now), yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: h12 });
  const day = d.toDateString() === today.toDateString() ? "Today" : d.toDateString() === yesterday.toDateString() ? "Yesterday"
    : at < now && now - at < 6 * 86_400_000 ? d.toLocaleDateString("en-US", { weekday: "long" })
    : d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", ...(d.getFullYear() !== today.getFullYear() ? { year: "numeric" } : {}) });
  return { day, time };
}

/** The newest message of the owner's: the only one that carries "Delivered" or "Read". */
export const newestSent = (items: readonly ItemView[]): string | null => items.findLast((i) => i.dir === "out" && !i.removed)?.id ?? null;

/** One to three emoji and nothing else: shown big, with no bubble round them. */
export const onlyEmoji = (text: string): boolean => /^(?:\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier}|\u200D\p{Extended_Pictographic})*\s*){1,3}$/u.test(text.trim());
