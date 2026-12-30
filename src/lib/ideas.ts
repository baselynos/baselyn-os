// Which list a saved idea belongs to: one rule for the computer, the phone and the server, so a video is never on two
// lists or on none. Nothing here changes an idea: an old video moves to Old because of its age, and it's all still there.

/** A video nobody got to in this many days leaves Watch Later for Old. */
export const OLD_DAYS = 30;
/** The tag that puts an idea on the Film tab. */
export const FILM_TAG = "film";
/** The tag a pick from the morning digest is saved with. */
export const DIGEST_TAG = "jade-digest";

export type Shelf = "watch" | "watched" | "old" | "film" | "script" | "shoot" | "saved";
export type TakeState = "queued" | "working" | "done" | "failed";
type Shelved = { tags: string[]; queue: boolean; createdAt: string; queuedAt?: string | null; watchedAt: string | null; skippedAt?: string | null };

const SCRIPT = new Set(["script", "readaloud", "read-aloud"]), SHOOT = new Set(["shoot card", "shoot-card"]);

/** film: a clip to film, with its own Record button on the phone · script: words to read out · shoot: a shoot card · watch: to watch · watched · old: skipped, or sat there too long ·
 *  saved: everything else. */
export function shelfOf(idea: Shelved, at = Date.now()): Shelf {
  const tags = idea.tags.map((tag) => tag.trim().toLowerCase());
  if (tags.includes(FILM_TAG)) return "film"; // (first: a clip to film is often tagged as a shoot card too)
  if (tags.some((tag) => SCRIPT.has(tag))) return "script";
  if (tags.some((tag) => SHOOT.has(tag))) return "shoot";
  if (!idea.queue) return "saved";
  if (idea.watchedAt) return "watched";
  if (idea.skippedAt) return "old";
  // the day it was put on the list, which is later than the day it was saved when someone put it back
  const since = Math.max(Date.parse(idea.createdAt) || 0, Date.parse(idea.queuedAt ?? "") || 0);
  return at - since > OLD_DAYS * 86_400_000 ? "old" : "watch";
}

/** What a clip is for in the video it belongs to; each is a folder of that video (server/content-files.ts DESTS). */
export const ROLLS = [{ id: "a-roll", label: "A-roll" }, { id: "b-roll", label: "B-roll" }, { id: "screen", label: "Screen recording" }] as const;
export type Roll = (typeof ROLLS)[number]["id"];
/** One take sent up for a clip: `id` is the upload it came from (so the same one is never counted twice), `name` and `size`
 *  the file it became; `asset`, `video` and `roll` where that is in a video's own folder (none = it went to the Inbox). */
export type Take = { id: string; name: string; at: string; mark?: string; asset?: string; video?: string; roll?: Roll };

type Clip = { title: string; createdAt: string; videoId: string | null };
const clipNo = (title: string) => Number(/^\S+\s+(\d+)\b/.exec(title)?.[1] ?? Infinity);
/** Clips in the order to film them: the ones for no video, then a video at a time; in each, "Clip 1", "Clip 2" …, then as
 *  they were saved. */
export const clipOrder = (a: Clip, b: Clip) => (a.videoId ?? "").localeCompare(b.videoId ?? "")
  || (clipNo(a.title) === clipNo(b.title) ? 0 : clipNo(a.title) - clipNo(b.title)) || a.createdAt.localeCompare(b.createdAt);

// A clip's note is plain words under these headings, each at the start of a line. Anything before the first one is `about`.
const HEADS = { say: "say", do: "do", phone: "phone", "before you roll": "before", length: "length", "goes in": "goesIn" } as const;
export type ClipParts = Partial<Record<(typeof HEADS)[keyof typeof HEADS] | "about", string>>;
export function clipParts(note: string): ClipParts {
  const parts: ClipParts = {};
  let at: keyof ClipParts = "about";
  for (const line of note.split(/\r?\n/)) {
    const head = /^\s*(say|do|phone|before you roll|length|goes in)\s*:\s*(.*)$/i.exec(line);
    if (head) at = HEADS[head[1].toLowerCase() as keyof typeof HEADS];
    parts[at] = [parts[at], head ? head[2] : line].filter((words) => words !== undefined).join("\n");
  }
  for (const key of Object.keys(parts) as (keyof ClipParts)[]) { parts[key] = parts[key]!.trim(); if (!parts[key]) delete parts[key]; }
  return parts;
}

// ---- what a phone's own camera is told about a clip (docs/PAGE-FILM.md) ----
export type ClipCue = { say?: string; steps?: string[]; seconds?: number };
const CUE = { say: 6000, steps: 20, step: 300, longest: 1800 };
const SILENT = /^\W*(?:nothing(?: to say| here)?|none|silent|silence|no (?:words|speaking|voice|lines?)|no talking(?: (?:here|needed|at all|in this one|on this one))?|(?:don'?t|do not) (?:talk|speak|say anything)|n\/a|-+)\W*$/i;
/** "No talking, just the oven sound": an instruction, with what there is instead after it. */
const NO_TALKING = /^[^\w"\u201c]*no talking\s*[,;:(\u2013\u2014-]/i;
/** The words to read out loud, or null when the clip has none ("Nothing. No talking."). Quote marks around the whole
 *  of it are left off, and what is in them is always said. Silence is only a whole instruction: every sentence of it says
 *  so. "Nothing beats fresh bread." and "There's no talking me out of this." are lines to read. */
export function sayWords(say: string | undefined): string | null {
  const words = (say ?? "").trim();
  if (!words) return null;
  const inside = /^["\u201c]([^"\u201c\u201d]+)["\u201d]$/.exec(words)?.[1].trim();
  if (inside) return inside.slice(0, CUE.say);
  const silent = words.split(/(?<=[.!?])\s+|\n+/).filter((part) => part.trim()).every((part) => SILENT.test(part) || (part.length <= 80 && NO_TALKING.test(part)));
  return silent ? null : words.slice(0, CUE.say);
}
/** The steps under "Do:", one each: a line that starts with a number or a dash is a new one, and a line under it that
 *  doesn't is the rest of it. With no numbers at all, every line is a step. */
export function doSteps(todo: string | undefined): string[] {
  const rows = (todo ?? "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean), mark = /^(?:\d{1,2}[.):]|[-*\u2022])\s+/;
  const marked = rows.some((line) => mark.test(line)), steps: string[] = [];
  for (const line of rows) {
    if (!marked || mark.test(line) || !steps.length) steps.push(line.replace(mark, ""));
    else steps[steps.length - 1] += ` ${line}`;
  }
  return steps.slice(0, CUE.steps).map((step) => step.length > CUE.step ? `${step.slice(0, CUE.step - 1).trimEnd()}\u2026` : step);
}
/** "Length:" in seconds ("20 seconds", "About 10 seconds each", "15-20 sec", "1 min 30", "1:30"); the longer of two, and
 *  null when it doesn't say. Half an hour at most. */
export function clipSeconds(length: string | undefined): number | null {
  const words = (length ?? "").toLowerCase(), clock = /\b(\d{1,2}):([0-5]\d)\b/.exec(words);
  let total = 0;
  if (clock) total = Number(clock[1]) * 60 + Number(clock[2]);
  else {
    const last = (unit: string) => Number(new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(?:${unit})\\b`).exec(words)?.[1] ?? 0);
    const minutes = last("m|mins?|minutes?"), seconds = last("s|secs?|seconds?") || (minutes ? Number(/(?:m|mins?|minutes?)\s+(?:and\s+)?(\d{1,2})\s*$/.exec(words)?.[1] ?? 0) : 0);
    total = minutes * 60 + seconds;
    if (/\bhalf a minute\b/.test(words)) total ||= 30;
    if (/\b(?:a|one) minute\b/.test(words)) total ||= 60;
  }
  return total > 0 ? Math.min(Math.round(total), CUE.longest) : null;
}
/** The words if there are any to say, or else the steps, one at a time; and how long the clip should be. */
export function clipCue(parts: ClipParts): ClipCue {
  const say = sayWords(parts.say), steps = say ? [] : doSteps(parts.do), seconds = clipSeconds(parts.length);
  return { ...(say ? { say } : {}), ...(steps.length ? { steps } : {}), ...(seconds ? { seconds } : {}) };
}
