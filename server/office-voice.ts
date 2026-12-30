// Dictation in Documents (and the helper panel's chat box): a few seconds of speech at a time go to the OS's Whisper
// service (the one Talk it out and Jot use, `said()` in server/spoken.ts) and come back as text for the cursor. The
// owner's only, like the signatures: a request carrying an agent key is refused (server/index.ts). Nothing is kept:
// the audio is written to a temp file only because Whisper takes a file, and removed right after. With no Whisper set
// up on this OS (content.whisper.url empty), dictation isn't offered at all.
import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { config, DATA } from "./config.ts";
import { readRaw } from "./jot.ts";
import { said, sorry } from "./spoken.ts";
import { peakDb, SILENT_DB } from "./talk.ts";

const fail = (code: number, message: string) => Object.assign(new Error(message), { code });
// the same caps as a voice jot: a recording up to 60 MB, five minutes for Whisper to answer
export const VOICE_MAX = 60 * 1024 ** 2, VOICE_WAIT = 5 * 60_000;

/** Whether this OS has a Whisper service to dictate to. */
export const voiceOn = () => !!config.content.whisper.url;

/** One piece of dictation, as text. A silent piece is no text (not an error: dictation has pauses). */
export async function transcribe(req: IncomingMessage): Promise<{ text: string; silent?: boolean; duration: number | null }> {
  if (!voiceOn()) throw fail(503, "Dictation needs a Whisper service, and none is set up on this OS (content.whisper.url).");
  const buf = await readRaw(req, VOICE_MAX);
  if (buf.length < 200) throw fail(400, "that recording is empty");
  const ct = String(req.headers["content-type"] ?? "");
  const ext = /mp4|m4a|aac/.test(ct) ? "m4a" : /ogg/.test(ct) ? "ogg" : /wav/.test(ct) ? "wav" : /mpeg|mp3/.test(ct) ? "mp3" : "webm";
  const dir = join(DATA, "office");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `.voice-${randomBytes(8).toString("hex")}.${ext}`);
  writeFileSync(tmp, buf, { mode: 0o600 });
  try {
    const peak = await peakDb(tmp);
    if (peak !== null && peak < SILENT_DB) return { text: "", silent: true, duration: null };
    const d = await said(tmp, VOICE_WAIT, { lines: false }); // (the editor does the spoken commands)
    return { text: d.text, duration: d.duration ?? null };
  } catch (e: any) {
    throw typeof e?.code === "number" ? e : fail(502, sorry(e));
  } finally { rmSync(tmp, { force: true }); }
}
