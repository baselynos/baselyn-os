import { config } from "../config.ts";
import { said } from "../spoken.ts";
import { whisper, WhisperBusy } from "../talk.ts";
import { fail } from "./shared.ts";

export const phoneWhisper = config.appLine.whisperAllowed(config.content.whisper.url);

/** Whisper's busy answer comes back as the line's own busy, never as a failure. */
export async function transcribeAudio(path: string, timeout?: number, signal?: AbortSignal, mode?: "recording") {
  return listen((url) => whisper(path, timeout, signal, url, mode));
}
/** Voice typing: a few seconds of speech, or up to 15 minutes of it, as words someone would have typed. */
export const typeSpoken = (path: string, timeout: number, signal: AbortSignal, names?: string[]) =>
  listen((privateUrl) => said(path, timeout, { signal, privateUrl, names }));

async function listen<T>(ask: (url: string) => Promise<T>): Promise<T> {
  if (!phoneWhisper) fail("off", "Speech-to-text isn't set up for phones on your OS.");
  try { return await ask(phoneWhisper); }
  catch (error) {
    if (error instanceof WhisperBusy) fail("busy", "Whisper is finishing another recording.");
    throw error;
  }
}
