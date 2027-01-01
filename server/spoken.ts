// Voice typing: a few seconds of speech, as words someone would have typed. The phone's mic, a Jot voice note and
// dictation in Documents all come through here.
//
// Whisper is asked twice about the same clip. Asked plainly it keeps every word, but often as one lowercase run, with
// names it has never seen written as other words. Given a line to follow and the names to expect, it writes sentences and
// spells the names, but now and then it skips most of a clip (2026-12-29: 24 words of 98). So the plain answer says
// WHAT was said, the other only HOW it is written, and `merge` puts them together: a word is never lost to the second.
import { stat } from "node:fs/promises";
import { merge, neat } from "../src/lib/spoken-words.ts";
import { saidWords } from "./call-ear.ts";
import { config } from "./config.ts";
import { AGENT, BRAND, OWNER, SHORT_NAME } from "./instance.ts";
import { spokenNames } from "./spoken-names.ts";
import { peakDb, whisper, WhisperBusy } from "./talk.ts";

/** How long the second answer is waited for, and a tenth of the clip's length more. */
const NEATER_MS = 4_000;
/** A clip over this is a long one: about a minute, as the phone records. */
const LONG_BYTES = 1_000_000;
/** Whisper follows only the end of a long line: this much always fits. */
const MOST_NAMES = 400;

/** The names this OS knows: the owner, the business, the product, the crew, and the owner's own list (Settings → Voice),
 *  the newest first: a hint holds only so many. */
export const ownNames = () => [OWNER, SHORT_NAME, BRAND, AGENT, ...config.hermes.profiles.map((p) => p.name), ...spokenNames().reverse()];

/** Nobody says anything this quietly (the loudest point of the clip). */
const QUIET_DB = -35;

/** Why voice typing failed, for the screen. The log gets no word of Whisper's: some of what was said may be in it. */
export function sorry(e: any): string {
  if (e instanceof WhisperBusy) return e.message;
  console.warn("voice typing:", e?.status ? `Whisper answered ${e.status}` : e?.message ?? "failed");
  return "Couldn’t turn that into words right now. Try again.";
}

const STYLE = "Okay, so here's what I'm thinking.";
/** Less of the clip than this in the second answer, and it is not to be trusted with the rest. */
const ENOUGH = 0.7;

/** One line in the owner's way of talking, with the names in it: Whisper goes on in the same style. */
export function hintOf(names: string[]): string {
  const all: string[] = [];
  let size = 0;
  for (const raw of names) {
    const name = raw.replace(/[^\p{L}\p{N} .'’&-]+/gu, " ").replace(/\s+/g, " ").trim();
    if (!name || name.length > 60 || all.some((n) => n.toLowerCase() === name.toLowerCase())) continue;
    if ((size += name.length + 2) > MOST_NAMES) break;
    all.push(name);
  }
  return `${STYLE}${all.length ? ` Names I use: ${all.join(", ")}.` : ""}`;
}

/** What was said in a clip, all of it within `timeoutMs`. "" when nobody spoke. `names`: more words to expect, beside this OS's own. `lines`: false
 *  leaves "new line" and "new paragraph" as they were said. */
export async function said(abs: string, timeoutMs: number, { signal, privateUrl, names = [], lines }: { signal?: AbortSignal; privateUrl?: string; names?: string[]; lines?: boolean } = {}) {
  const began = Date.now(), long = (await stat(abs)).size > LONG_BYTES, mode = long ? "saidLong" : "said";
  const heard = await whisper(abs, timeoutMs, signal, privateUrl, mode);
  const took = Date.now() - began;
  if (!heard.text) return heard;
  // A Whisper that can't skip silence writes "Thank you." for a quiet room.
  if (heard.bare && !saidWords(heard.text, 0) && (await peakDb(abs) ?? 0) < QUIET_DB) return { ...heard, text: "" };
  const as = { lines, language: heard.language };
  // The words are safe by now: how they are written gets a few seconds more, and is done without if it doesn't come. A
  // hint that made it skip words rarely does so twice: the shorter one is tried after it.
  const until = Math.min(began + timeoutMs, Date.now() + NEATER_MS + Math.round((heard.duration ?? 0) * 100)), expected = [...ownNames(), ...names];
  for (const hint of [hintOf(expected), STYLE]) {
    const left = until - Date.now();
    // (A long clip takes as long the second time: one that can't be done in time isn't started, Whisper does one at a time.)
    const other = left < (long ? Math.max(200, took) : 200) ? "" : await whisper(abs, left, signal, privateUrl, mode, hint).then((d) => d.text, (e) => {
      if (e?.name !== "TimeoutError" && e?.name !== "AbortError") console.warn("voice typing: the second pass failed:", e?.name ?? "error");
      return "";
    });
    signal?.throwIfAborted();
    if (!other) break;
    const { text, share } = merge(heard.text, other, expected);
    if (share >= ENOUGH) return { ...heard, text: neat(text, as) };
  }
  return { ...heard, text: neat(heard.text, as) };
}
