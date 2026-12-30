import { join } from "node:path";
import { config, DATA } from "../config.ts";
import { readJson, writePrivate } from "./shared.ts";

const path = join(DATA, "app-line", "recording-settings.json");
type TranscriptSource = "home" | "xai";
type Choices = { summaries?: boolean; suggestions?: boolean; helper?: string | null; transcriptSource?: TranscriptSource;
  xaiWhenHomeDown?: boolean };
let choices: Choices | undefined;

const optional = (value: unknown, ok: (value: unknown) => boolean) => value === undefined || ok(value);
const bool = (value: unknown) => typeof value === "boolean";
const KNOWN = ["summaries", "suggestions", "helper", "transcriptSource", "xaiWhenHomeDown"] as const;
/** The settings' shape, with at least one setting this OS knows: an object with none (`{}`, `{"schema":2}`) is a file
 *  it doesn't understand, never "nothing set" (build 10 review, 2026-12-02). */
function valid(value: unknown): value is Choices {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  if (!KNOWN.some((key) => v[key] !== undefined)) return false;
  return optional(v.summaries, bool) && optional(v.suggestions, bool) && optional(v.xaiWhenHomeDown, bool)
    && optional(v.helper, (h) => h === null || typeof h === "string") && optional(v.transcriptSource, (t) => t === "home" || t === "xai");
}

/** A file that can't be read, isn't the settings' shape or holds none of the settings fails closed: no notes, and nothing
 *  goes to xAI (Home is the source and the fallback is off) until the owner sets them again. Only a file that isn't there
 *  keeps the defaults; one with some of the settings keeps the defaults for the rest. */
function settings() {
  if (choices === undefined) {
    const missing = Symbol("missing");
    let read: unknown;
    try { read = readJson<unknown>(path, missing); }
    catch { read = undefined; }
    if (read === missing) choices = {};
    else if (valid(read)) choices = read;
    else {
      console.warn("[app-line] The recording settings can't be read. Recordings stay at home and notes are off until they're set again.");
      choices = { summaries: false, transcriptSource: "home", xaiWhenHomeDown: false };
    }
  }
  return choices;
}

export const summariesEnabled = () => (settings().summaries ?? config.appLine.summarizeRecordings) === true;
export const suggestionsEnabled = () => settings().suggestions === true;
export const recordingHelper = () => settings().helper ?? null;
export const transcriptSource = (): TranscriptSource => (settings().transcriptSource ?? config.appLine.recordingTranscript) === "xai" ? "xai" : "home";
/** "If home can't listen, use xAI". On
 *  unless the owner turns it off; it only ever applies on an OS with the Grok sign-in and with Home as the source. */
export const xaiWhenHomeDown = () => settings().xaiWhenHomeDown !== false;

function set<K extends keyof Choices>(key: K, value: Choices[K]) {
  const next = { ...settings(), [key]: value };
  writePrivate(path, next);
  choices = next;
}
export const setSummaries = (enabled: boolean) => set("summaries", enabled);
export const setSuggestions = (enabled: boolean) => set("suggestions", enabled);
export const setRecordingHelper = (helper: string | null) => set("helper", helper);
export const setTranscriptSource = (source: TranscriptSource) => set("transcriptSource", source);
export const setXaiWhenHomeDown = (enabled: boolean) => set("xaiWhenHomeDown", enabled);
