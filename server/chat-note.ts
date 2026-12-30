// The chat note. The agent was never told that the OS's chat window draws Markdown, pictures, live pages, choices and drafts,
// so it wrote as if for Discord. A short block in front of the owner's message says so, with the same mechanism as a
// project chat's brief (server/projects.ts): its own head and end lines, built from this OS's names (never from chat
// text; the wording itself is server/chat-blocks.ts NOTES), hidden again wherever a message is read (stripBlocks there,
// given knownNotes() from here).
//   • When: a turn sent from the OS's Crew chat (POST …/sessions/:id/stream) to a chat that hasn't had this version of
//     the note. That's a new chat's first message, and once on the next message of a chat already running (a long chat
//     would never see a first-message-only note). A new NOTE_VERSION (the wording changed) sends it to each chat once
//     more. After Hermes compresses a chat (a run.completed for another session id, as server/crew-runtime.ts sees it)
//     the summary may have lost it, so it goes once more.
//   • Recorded only once Hermes has finished the turn that carried it (run.completed); two sends at once carry it once,
//     for at most ten minutes (server/chat-once.ts, shared with a project's "where we left off" note).
//   • Not: the phone line, rooms, steer messages, anything an agent or another view sends some other way.
//   • The record (data/chat-notes.json, profile/session → version, mode 600, the newest 2000) is the app's own; it says
//     only which chats have had which version. Anything in it that isn't that shape counts as no record.
import { config } from "./config.ts";
import { noteText, noteTexts, type Names } from "./chat-blocks.ts";
import { onceLedger, type TurnOpts } from "./chat-once.ts";

/** Bump when the note's words change (and add the new wording to NOTES in server/chat-blocks.ts): every chat gets the
 *  new one once. */
const NOTE_VERSION = 3;

const names = (): Names => {
  const { product, owner, pronoun } = config.instance;
  return { product, owner, pronoun: pronoun === "she" || pronoun === "they" ? pronoun : "he" };
};
/** The note, in this OS's names and the owner's pronoun. */
const note = () => noteText(NOTE_VERSION, names());
/** Every version of the note this OS writes: what comes off a message wherever it's read (server/chat-blocks.ts). */
export const knownNotes = () => noteTexts(names());

// the record and the one-carrier hold: server/chat-once.ts
const ledger = onceLedger("chat-notes.json");

/** One turn sent from the OS's Crew chat. `input` puts the note in front when this chat hasn't had this version (and no
 *  other send in flight is carrying it, or the one that is has held it past the time limit); `onRun` sees the run's
 *  events; `done` once the turn's stream is over. `root`: the compression chain's first id (a continuation is the same
 *  chat). `clock` and `holdMs` are for the tests. */
export const turn = (profile: string, sid: string, opts: TurnOpts = {}) =>
  ledger.turn(profile, sid, () => ({ v: NOTE_VERSION, block: note() }), opts);
