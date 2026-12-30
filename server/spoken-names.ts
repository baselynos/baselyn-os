// The names this OS should spell right when it hears them: people, places, products. The owner keeps one list, in Settings →
// Voice, and voice typing (spoken.ts) and calls (realtime-voice.ts) read it each time, so a change counts from the next
// thing said. Until it's first changed, the list is the config's (content.whisper.names).
import { join } from "node:path";
import { config, DATA } from "./config.ts";
import { readJson, writePrivate } from "./private-json.ts";
import { MOST_SPELLED, SPELLED_LENGTH, spelled, splitNames, typedTooLong } from "../src/lib/spelled-names.ts";

const file = () => join(DATA, "spoken-names.json");
const bad = (say: string) => Object.assign(new Error(say), { status: 400, plain: true });

const configs = () => spelled(config.content.whisper.names).slice(0, MOST_SPELLED);
const key = (name: string) => name.toLowerCase();

/** The list as it stands, oldest first. One that can't be read, or only in part, is an error, never another list in its
 *  place: whoever shows it or changes it would write that one over the owner's. */
export function readSpokenNames(): string[] {
  try {
    const saved = readJson<{ names?: unknown } | undefined>(file(), undefined);
    if (saved === undefined) return configs();
    const names = Array.isArray(saved?.names) ? spelled(saved.names) : null;
    if (names && names.length === (saved!.names as unknown[]).length && names.length <= MOST_SPELLED) return names;
  } catch { /* said below, the same */ }
  throw Object.assign(new Error("Couldn’t open your names list right now. Try again."), { status: 503, plain: true });
}

/** The list, for hearing: one that can't be read never stops that, the config's names stand in. */
export function spokenNames(): string[] {
  try { return readSpokenNames(); } catch {
    console.warn("voice typing: the names list can't be read");
    return configs();
  }
}

/** The whole list, put in place of the one there is. `since`: the list this one was made from; what another screen
 *  changed after that stays, and only what differs from it is added or taken off. */
export function setSpokenNames(names: unknown, since?: readonly string[]): string[] {
  if (!Array.isArray(names) || names.some((n) => typeof n !== "string")) throw bad("Send the names as a list.");
  if (names.some((n: string) => n.trim().length > SPELLED_LENGTH)) throw bad(`Keep each name to ${SPELLED_LENGTH} characters or fewer.`);
  const now = readSpokenNames();
  let list = spelled(names);
  if (since) {
    const had = new Set(since.map(key)), has = new Set(list.map(key));
    list = spelled([...now.filter((n) => has.has(key(n)) || !had.has(key(n))), ...list.filter((n) => !had.has(key(n)))]);
  }
  if (list.length > MOST_SPELLED) throw bad(`Keep up to ${MOST_SPELLED} names. Take one off first.`);
  writePrivate(file(), { names: list });
  return list;
}

/** Some added (as typed: "Dana, Marisol" is two) or some taken off, on the list as it is now: two screens open at once
 *  never undo each other. */
export function changeSpokenNames(change: { add?: unknown; remove?: unknown }): string[] {
  const { add, remove } = change ?? {};
  if (typeof add !== "string" && typeof remove !== "string") throw bad("Say which name to add or take off.");
  if (typeof add === "string" && typedTooLong(add)) throw bad(`Keep each name to ${SPELLED_LENGTH} characters or fewer.`);
  const gone = typeof remove === "string" ? key(remove.trim()) : null;
  const more = typeof add === "string" ? splitNames(add) : [];
  if (typeof add === "string" && !more.length) throw bad("Type a name first.");
  return setSpokenNames([...readSpokenNames().filter((n) => key(n) !== gone), ...more]);
}
