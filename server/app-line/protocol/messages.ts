import type { ForwardData, Forwarded, ForwardSource } from "../../../src/lib/outside-material.ts";
// The line, v0: everything the phone app and the OS home end say to each other
// once a sealed session is open. Pairing, routes and sealing are in docs/PROTOCOL.md.
//
// Rules for changing this file:
// - It is the contract. The lead owns it. Other lanes propose changes in their report.
// - Every string a person will read arrives already in plain words from the OS
//   (no codes, no raw statuses). Machine fields are for logic only and never shown.
// - Times are ISO 8601 with offset. Ids are opaque strings.

export const PROTOCOL = 0;

// ---------- envelope ----------

export type Req<M extends keyof Methods = keyof Methods> = { t: "req"; id: string; m: M; p: Methods[M]["p"] };
export type Res<M extends keyof Methods = keyof Methods> =
  | { t: "res"; id: string; ok: true; r: Methods[M]["r"] }
  | { t: "res"; id: string; ok: false; error: LineError };
export type Ev<E extends keyof Events = keyof Events> = { t: "ev"; e: E; p: Events[E] };

/** `say` is the plain-words sentence the app may show as is. `kind` is for logic. `unconfirmed` is set by the line
 *  only when it forwarded the call and the OS never answered (it timed out, or the OS link dropped mid-call): the OS
 *  may have done it. It is never set on an answer the OS gave. */
export type LineError = {
  kind: "not-paired" | "removed" | "off" | "not-found" | "busy" | "too-big" | "update-app" | "update-os" | "failed";
  say: string;
  unconfirmed?: true;
};

// ---------- shared shapes ----------

/** What an online AI company is given. "names": the owner's words to spell right and the names in them. */
export type OnlineAiGets = "chats" | "files" | "recordings" | "calls" | "voices" | "names";
export type OnlineAiCompany = {
  id: string;            // "openai", "anthropic", "google", "xai", "nous", or "other" (then `name` tells them apart)
  name: string;          // "OpenAI"
  gets: OnlineAiGets[];
  privacy?: string;      // https address of that company's privacy page
  by?: string[];         // the agents that use it, by name
};
/** The app shows these to the owner and asks before it sends anything personal. `rev` changes with the list. */
export type OnlineAi = { rev: string; companies: OnlineAiCompany[] };

export type Agent = {
  id: string;            // Hermes profile id
  name: string;          // "Mira", "Juno", "Scout"
  role: string;          // "Runs the board"; plain words, may be empty
  main: boolean;         // the OS's main agent: the far-left tab
  avatar: FileRef | null;
  status: "working" | "ready" | "away";
  voice: string | null;  // voice id in use for read-aloud
  browsing: boolean;     // the agent is using its browser right now (the app shows a small browser button)
};

/** Where a conversation came from. `label` is what the app shows ("Discord", "One-shot", "Scheduled"). */
export type Source = { id: "app" | "os" | "discord" | "imessage" | "oneshot" | "scheduled" | "other"; label: string };

export type Talk = {
  id: string;              // session id
  agent: string;           // Agent.id
  title: string;
  lastLine: string;        // one line, already trimmed by the OS
  updated: string;
  source: Source;
  pinned: boolean;         // the "Main line" talk per agent
  canReply: boolean;       // false for doors the app can only read (for example a scheduled run)
  project: string | null;  // OS project name, if the talk belongs to one
  group: string | null;    // the owner's own channel group for this talk (like a Discord category), or none
  quiet: boolean;          // nothing new for 24 hours: off the main list until a message or a scheduled run lands
  unread: number;          // replies the owner has not seen yet; the same on every paired device
  live: boolean;           // an agent is working in this talk right now
  /** Present while `live`: what the agent is doing, for the talk's row, the Lock Screen card and the ongoing
   *  notification. `started` is when this turn began by the OS's clock; `seconds` is how long it had been going
   *  when this was sent. The phone counts on from `seconds` by its own clock (so nothing has to arrive for the time
   *  to move, and a phone clock that is ahead or behind doesn't matter); it never subtracts `started` from its own time. `steps` is how many it has finished. `now` is the step under way in plain words
   *  ("Searching the web": one short line, 60 characters at most), or null while it is thinking or writing. The host sends `talk.changed` when this
   *  changes, at most about once a second. */
  work?: { message: string; started: string; seconds: number; steps: number; now: string | null };
  /** Messages queued behind an active turn in this talk (feature `steer`), in send order, synced across devices. */
  queued?: { key: string; text: string; files: number; at: string }[];
  snoozedUntil: string | null; // the owner put it aside until then; it comes back to the top as unread at that time
};

export type FileRef = {
  ref: string;             // opaque; pass to files.open / files.get
  name: string;            // "Site walk notes"
  kind: "note" | "pdf" | "doc" | "sheet" | "slides" | "picture" | "video" | "audio" | "other";
  size: number;            // bytes
  where: string;           // "Harbor Street Bakery · Docs"; plain words, may be empty
  /** The real file name with its extension ("menu-draft-v2.pdf") and its type, for every file that has bytes
   *  behind it, so a phone can save it under a name its own viewers understand and hand it to the right app.
   *  `name` stays the plain-words title. Hosts must send both whenever they know them. */
  fileName?: string;
  mime?: string;
};

/** One whole turn. A reply is never split: `text` is the complete Markdown. */
export type Message = {
  id: string;
  from: "you" | "agent";
  agent: string | null;
  at: string;
  text: string;            // Markdown
  /** Recorded forward. text remains usable on its own: note, blank line, then the literal quote. */
  forward?: ForwardSource & { noteLength: number };
  steps: Steps | null;     // folded tool work for an agent reply
  files: FileRef[];
  state: "done" | "writing" | "stopped" | "failed";
  /** For the owner's own message: how far it got. "waiting" = still on the phone; "seen" = the agent has picked it up. */
  mark: "waiting" | "sent" | "seen" | null;
  /** One quiet plain-words line about this message from the system, never from the agent
   *  (for example "We couldn't confirm the first try, so this was sent again."). */
  note: string | null;
  /** The message this one answers, when the owner replied to a specific message (`snippet` = highlighted excerpt). */
  replyTo: { id: string; from: "you" | "agent"; line: string; snippet?: string } | null;
  /** A reply too long to travel in one message: `text` holds the start, `textFile` is the WHOLE text as a file.
   *  The app shows it as one message and fetches the rest when the owner opens it; it never splits a reply. */
  textFile?: FileRef;
  /** On the owner's own message: the `key` it was sent with, so a phone can match what it queued to what the OS kept. */
  key?: string;
};

/** "Mira did 6 steps · 41 s". The lines are plain-words summaries, never raw tool calls.
 *  On a reply still being written, `now` is the step under way in plain words, or null between steps.
 *  `open: true` = this reply opens into its breakdown (`talks.steps` answers for it), also while it is still being
 *  written (the steps so far). It is per reply: an old reply,
 *  a talk the OS serves itself, or an agent that can't report its steps has none. Absent or false: the line stays closed. */
export type Steps = { count: number; seconds: number; lines: string[]; now?: string | null; open?: boolean };

/** One thing an agent did on the way to a reply, in the order it happened (`talks.steps`). The first level is plain
 *  words only: no tool names, hashes, raw statuses or error text.
 *  "think" = its own thinking; "said" = something it said along the way; "did" = a step it took. */
export type Step = {
  id: string;
  kind: "think" | "said" | "did";
  line: string;            // "Searched the web", "Read a file"; for "think": "Thought it through". A failed step says so here.
  about: string | null;    // one plain line on what it was about ("permit fees in San Diego", "menu-draft-v2.pdf"); never raw input
  at: number | null;       // seconds after the turn began, when known
  seconds: number | null;  // how long it took, when known
  ok: boolean | null;      // false = this step didn't work; null = not known (show no mark)
  text: string | null;     // "think" and "said": the words, as Markdown (the start of them when long). Null for "did".
  /** One more tap in, for whoever wants it: what went in and what came back, as one text file fetched on demand
   *  (`files.open`). The host takes secrets out and caps its size before it leaves the OS. Absent when there is none. */
  detail?: FileRef;
};

/** Who an agent is, to read (`agents.card`). View only: nothing here can be changed from the phone.
 *  The host takes secrets out of every text before it leaves the OS. */
export type AgentCard = {
  agent: string;                              // Agent.id
  soul: string;                               // who it is and how it works, as Markdown (the start when long); may be empty
  soulFile?: FileRef;                         // the whole text, when `soul` is only the start
  skills: { name: string; says: string }[];   // plain name and one line on what it's for
  memory: string;                             // what it keeps in mind, as Markdown (the start when long); may be empty
  memoryFile?: FileRef;
  model: string | null;                       // the model it runs on, as a plain name ("Claude Opus 5.5"), when known
  updated: string;                            // when any of this last changed
  /** How this agent thinks, when the OS can show it and change it: the model it runs on and how hard it thinks.
   *  Absent = the app shows no model chip. `model` and `effort` are the words for the chip ("Sol", "High").
   *  `maker` is a short tag for the model's maker ("GPT", "Claude", "Gemini"). `on` marks the one in use.
   *  `scope` says in plain words what a change covers ("This talk", "Every new talk with Mira"). */
  brain?: {
    model: string;
    effort?: string;
    models: { id: string; name: string; maker: string; note?: string; on?: boolean }[];
    efforts?: { id: string; name: string; on?: boolean }[];
    scope: string;
    /** Who gets this talk as it is set now, when that is not one of the agent's usual companies (its model was picked
     *  for this talk). Only to an app whose `features` name "online-ai"; absent = `Boot.onlineAi` covers it. */
    ai?: OnlineAiCompany[];
  };
};

export type Theme = {
  studio?: unknown; // optional, data-only Baselyn skin. Older apps ignore it.
  mode: "dark" | "light" | "auto";             // what the OS is set to
  skin: null | {                               // null = the built-in Bruce Works look
    name: string;
    dark: Record<string, string>;              // token name -> value (see app theme tokens)
    light: Record<string, string>;
    fonts: { display: string; text: string; mono: string };
    radius: number;
    caps: boolean;                             // false = no ALL CAPS labels
  };
};

// ---------- today ----------

/** `allDay`: it takes whole days, so its times are only the midnights of the OS's own time zone. Optional: an OS from
 *  before 2026-12-28 does not say. */
export type TodayEvent = { id: string; start: string; end: string | null; title: string; where: string; allDay?: boolean };
export type QuestionChoice = {
  id: string;
  label: string;
  recommended?: boolean;
  note?: string;
};
export type QuestionItem = {
  id: string;
  prompt: string;
  detail?: string;
  choices: QuestionChoice[];
  multi?: boolean;
  free?: boolean;
};
export type Need =
  | { kind: "approval"; id: string; agent: string; at: string; title: string; detail: string; files: FileRef[];
      /** Send-it rule: `yes` stays off until every file here has been opened on this device. */
      mustOpen: string[]; yes: string; no: string;
      /** The exact thing that will run or be sent, word for word (a command, a message). Shown whole, in its own box. */
      exact?: string;
      /** Why the agent is asking, in a sentence or two. `detail` then holds only what is left to say. */
      why?: string;
      /** `false` = this one cannot be answered yes from a phone (it has files or links to look at first, or its text
       *  was cut short). The app shows `where` in place of the yes button and never sends "yes". Absent = true. */
      here?: boolean;
      /** Plain words for where to answer it instead ("Open Approvals on your OS to look at this one first."). */
      where?: string;
      /** Other answers besides yes and no ("Allow for this talk", "Always allow"), sent as `{ choice: id }`. */
      more?: { id: string; label: string }[];
      /** When the request stops waiting by itself. */
      expires?: string }
  | { kind: "question"; id: string; agent: string; at: string; title: string; choices: { id: string; label: string }[];
      /** The rest of the question, under the one-line `title`. */
      detail?: string;
      /** `true` = the owner may also type an answer of their own (`{ say }`). */
      free?: boolean;
      /** Structured single or multi-step questions (1..6) for T3-style interactive modals (feature `multiQuestion`). */
      questions?: QuestionItem[] }
  /** An agent asking the owner for a key or password (docs/SECRET-CARD.md). Sent only to an app whose boot `features`
   *  name "secret-card", while the owner sign-in is on. `name`: what it will be saved as. `where`: one plain line per step
   *  (filed, loaded). `read`: its own bold line when the agent can read the value ("Mira will be able to read this
   *  value."); `sealed`: when it can't ("Mira never sees what you type."). `replaces`: present when a key is set there
   *  now. `status`: where a save that didn't finish stands (show it above the field). `frozen`: it may already be in the
   *  password manager under `name`, so no new name is offered. Answered with `secrets.give`, never `needs.answer`. */
  | { kind: "secret"; id: string; agent: string; name: string; where: string[]; read?: string; sealed?: string; replaces?: string; status?: string; frozen?: true };

export type PushCategory = "needs" | "replies" | "reminders" | "recordings" | "crons" | "studio" | "family" | "system";
export type PushPrefs = {
  enabled: boolean;
  categories: Partial<Record<PushCategory, boolean>>;
  /** Quiet hours in 24h HH:MM local OS time; null = off. `allowNeeds` lets waiting-on-you asks break through. */
  quietHours?: { start: string; end: string; allowNeeds?: boolean } | null;
};
export type PushOpenTarget =
  | { kind: "need"; id: string }
  | { kind: "talk"; id: string; at?: string }
  | { kind: "rec"; id: string }
  | { kind: "today" }
  | { kind: "area"; id: string; path?: string };
export type SealedPushPayload = {
  v: 1;
  cat: PushCategory;
  title: string;
  subtitle?: string;
  body: string;
  threadId?: string;
  sound?: "needs" | "reply" | "default";
  interruption?: "time-sensitive" | "active" | "passive";
  badge?: number;
  open: PushOpenTarget;
  /** ONLY for simple 1-question asks with 1-2 short choices and NO files. NEVER for approvals. */
  quickChoices?: { id: string; label: string }[];
};
export type DontForget = { id: string; text: string; by: string | null; done: boolean };
export type Reminder = { id: string; at: string; text: string };
/** The fields after `project` are optional: an older OS leaves them out and the app does without (it cuts a
 *  title from the first sentence of `text` itself, and hides what it cannot do). */
export type JotItem = { id: string; kind: "note" | "task" | "remind" | "dont-forget"; text: string; when: string | null; done: boolean; project: string | null;
  /** The name of its project, to show (`project` is the project's id). */
  projectName?: string;
  /** When it was jotted. */
  created?: string;
  /** Who jotted it: an agent's name, or null for the owner. */
  by?: string | null;
  /** Kept at the top of its list. */
  pinned?: boolean;
  /** Pictures and files attached to it. */
  files?: FileRef[];
  /** One plain-words line when there is something to say about it ("Sent 9:02 AM", "Could not send", "Every weekday"). */
  state?: string | null;
  /** A don't-forget only: is it on today's list. */
  today?: boolean };

// ---------- recording ----------

export type Recording = {
  id: string;
  title: string;
  started: string;
  seconds: number;
  state: "recording" | "uploading" | "working" | "ready" | "failed";
  /** `computer-call` = a Zoom, FaceTime, Meet or Teams call captured on a computer; `app` names it in plain words. */
  /** `offset` = where the part starts in the audio; `gap` = time not recorded just before it, by the clock (see
   *  `rec.part`). Show a gap at the part's `offset`, as long as `gap.to - gap.from`. */
  parts: { kind: "in-person" | "phone-call" | "computer-call"; started: string; seconds: number; app: string | null;
    offset?: number; gap?: { from: number; to: number; why: "call" | "other-app" | "paused" | "unknown" } }[];
  marks: number[];                              // seconds of audio from the start (see `rec.part`)
  speakers: Speaker[];
  /** The notes the OS wrote for this recording, as Markdown: short headed sections with bullets, built from who
   *  said what, the marked moments and the person's own `thoughts`. Null until written, or while notes are off. */
  summary: string | null;
  /** Who wrote the notes, as a plain name ("Codex", "Claude", "Mira"). */
  notesBy?: string;
  todos: string[];
  /** The person's own rough notes for this recording, typed during or after it (`rec.thoughts`). The OS keeps
   *  every point in them and fills them out from what was said. */
  thoughts?: string;
  project: string | null;
  /** Present only while the OS has an automatic retry of this `failed` recording scheduled: when it will try again
   *  (ISO 8601 with offset). The OS retries a failed recording by itself about 4 times over 6 hours; once it has
   *  stopped trying, this is absent and only `rec.retry` (feature `recordingRetry`) starts it again. */
  retryAt?: string;
};
/** `kind: "phone"` = a voice that came through a phone or speaker. `guess` = a name the OS suggests (from the calendar). */
export type Speaker = { id: string; label: string; kind: "you" | "room" | "phone"; guess: string | null;
  /** false = the OS is guessing (for `kind: "you"`: the owner has not taught it their voice yet). The app then asks. */
  sure: boolean };
export type Segment = { t0: number; t1: number; speaker: string; text: string; marked: boolean };

export type Voice = { id: string; name: string; sounds: string; yours: boolean };

// ---------- requests ----------

export type Methods = {
  /** Must be the first request on every session. */
  boot: {
    /** `features`: what this app can show the OS (e.g. "secret-card"); an app that names none is sent nothing new. */
    p: { protocol: number; app: string; platform: "ios" | "android" | "mac"; features?: string[] };
    r: { protocol: number; os: { id: string; name: string; owner: string }; agents: Agent[]; theme: Theme;
         /** `secrets`: secret requests waiting (only for an app whose `features` name "secret-card"; not in `needs`). */
         has: Feature[]; today: { needs: number; secrets?: number }; route: "home" | "tailscale" | "away";
         /** Talking to agents keeps working while the OS itself restarts or is being worked on. */
         osState: "up" | "restarting" };
  };

  /** `quiet` omitted or false = the main list (talks with something new in the last 24 hours, plus pinned ones). */
  "talks.list": { p: { agent?: string; source?: Source["id"]; group?: string; quiet?: boolean; q?: string; cursor?: string }; r: { talks: Talk[]; next: string | null } };
  "talks.groups": { p: {}; r: { groups: { name: string; talks: number }[] } };
  /** Put a talk in a group (a new name makes the group), or `null` to take it out. Also renames a talk. */
  "talks.file": { p: { talk: string; group?: string | null; title?: string }; r: { talk: Talk } };
  /** A guess at what the owner will say next in this talk, in their own style, from a fast helper. `null` = no guess. */
  "suggest": { p: { talk: string }; r: { text: string | null } };
  /** Later phase: a live view of what an agent's browser is showing. */
  "browser.watch": { p: { agent: string }; r: { transfer: string } };
  /** `at` opens the talk around one message (a search hit) instead of at the end. */
  "talks.open": { p: { talk: string; before?: string; at?: string }; r: { talk: Talk; messages: Message[]; more: boolean } };

  /** One search over everything: every talk from every door, files, notes (when this OS has a knowledge base) and Jot.
   *  Must be fast and exact like a chat app's search: keyword and phrase matches, newest first within a kind. */
  "search": {
    p: { q: string; in?: Hit["kind"][]; agent?: string; source?: Source["id"]; since?: string; until?: string; cursor?: string };
    r: { hits: Hit[]; counts: Record<Hit["kind"], number>; next: string | null };
  };
  "talks.new": { p: { agent: string; title?: string }; r: { talk: Talk } };
  /** Keep going from a talk the app can only read (a scheduled run, a one-shot): starts an app talk that carries it on. */
  "talks.continue": { p: { talk: string }; r: { talk: Talk } };
  /** The reply streams as `talk.writing` events and ends with `talk.done`. `files` are transfer ids already uploaded. */
  /** `key` is made by the app, once per thing the person sent. Saying the same key again (a resend after a dropped
   *  connection or a restart on either side) must never produce a second message. */
  "talks.say": { p: { talk: string; text: string; files?: string[]; key: string; replyTo?: string;
    /** Optional excerpt highlighted from `replyTo` when asking about one part of a reply. */
    snippet?: string;
    /** When present, text (or textTransfer) holds only the material being forwarded. */
    forwarded?: Forwarded;
    /** How to handle a message sent while the agent is still working (feature `steer`). Default `"send"`: normal turn.
     *  `"queue"` holds it in order until the active turn ends. `"steer"` STOPS the active turn and runs this message
     *  next, ahead of anything queued, in one step on the far side (the app shows this choice as "Interrupt").
     *  `"guide"` (feature `guide`) hands the words to the agent inside the turn that is running, without stopping
     *  it (the app shows this choice as "Steer", and only where the feature is present). */
    mode?: "send" | "steer" | "queue" | "guide";
    /** With `"steer"` or `"guide"`: the id of the reply that was on screen, still being written, when the owner
     *  pressed. The far side acts only if that reply is still the one running. If it has ended by itself, nothing
     *  is stopped and the words wait their turn like `"queue"`. If the owner stopped it, a guide for it is not
     *  delivered and not turned into a new message: it comes back as not sent. Without `during` (an older app)
     *  nothing is stopped and nothing is steered: the words wait their turn like `"queue"`. */
    during?: string;
    /** A very long pasted prompt goes up as a resumable transfer (`upload.begin` with `for: "text"`) instead of in `text`
     *  (send `text: ""`). It is still ONE message: there is no length limit on what the owner can say. */
    textTransfer?: string }; r: { message: string } };
  /** Cancel a queued message before the agent picks it up (feature `steer`). */
  "talks.queue.cancel": { p: { talk: string; key: string }; r: {} };
  /** Promote a queued message to steer the active turn right now (feature `steer`). */
  "talks.queue.steer": { p: { talk: string; key: string; /** As `talks.say`'s `during`. */ during?: string }; r: {} };
  /** Start a focused side-talk anchored on one highlighted part of a reply (feature `fork`).
   *  When `text` is given (with `key`), sends that opening question right away. */
  "talks.fork": { p: { talk: string; message: string; snippet: string; text?: string; key?: string; title?: string }; r: { talk: Talk; message?: string } };
  /** The owner has seen this talk up to a message. Clears `unread` on every paired device. */
  "talks.read": { p: { talk: string; upTo: string }; r: {} };
  /** Mark a talk unread again so it stays on the list as something to come back to. */
  "talks.unread": { p: { talk: string }; r: {} };
  /** Put a talk aside until a time (`null` un-snoozes). It leaves the main list and returns unread at that time, or sooner if something lands. */
  "talks.snooze": { p: { talk: string; until: string | null }; r: {} };
  /** Settle a talk now instead of waiting 24 hours (it goes quiet at once), or bring a quiet one back. */
  "talks.settle": { p: { talk: string; settled: boolean }; r: {} };
  /** Every talk with something unread, read (feature `readAll`): one agent's, or with no `agent` every agent's this
   *  device can see. A talk marked unread is read too. Where the OS keeps the owner's read / unread record, the OS's
   *  Crew list sees the same. Talks already on screen get `talk.changed`; list again for the rest. The answer says how
   *  many talks were read and how many are `left` unread (the OS busy, a newer mark there, out of time): press again
   *  for those. Both are absent from a line before this answer. */
  "talks.readAll": { p: { agent?: string }; r: { read?: number; left?: number } };
  /** Stop the active reply. A reply ID lets the line ignore a Stop that arrives after that reply ends. */
  "talks.formatForward": { p: ForwardData; r: { input: string } };
  "talks.stop": { p: { talk: string; message?: string }; r: {} };
  "talks.files": { p: { talk: string }; r: { files: (FileRef & { at: string; from: string })[] } };
  /** What the agent did on the way to one reply (feature `steps`), in order. Works on a reply still being written
   *  (the steps so far). `whole: false` = some of it was not kept (an old reply, or more steps than the OS keeps):
   *  the app says so in one quiet line. */
  "talks.steps": { p: { talk: string; message: string }; r: { steps: Step[]; whole: boolean } };
  /** One agent's card (feature `agentCards`): press and hold the agent in Crew. `talk` = the talk the owner is in,
   *  so `brain` can speak for that talk. `set` changes the model or the effort (ids from `brain`) and answers with
   *  the card as it now stands; only where the card had a `brain`. */
  /** Who gets this talk's words as it is set right now, asked right before something is sent to it. Only on an OS whose
   *  `boot` carries `onlineAi`. An error means it isn't known: nothing is sent, and it is asked again. The line fills in
   *  the talk's own agent. */
  "agents.ai": { p: { talk: string; agent?: string }; r: { companies: OnlineAiCompany[] } };
  "agents.card": { p: { agent: string; talk?: string; set?: { model?: string; effort?: string } }; r: { card: AgentCard } };

  /** Start sending a file up (a chat attachment, a hands-free clip, a voice sample). The bytes follow as a resumable
   *  transfer; pass the transfer id to the method that uses it (`talks.say` files, `hear`, `rec.myVoice`). */
  /** `for: "finance"` (feature `financeImport`): a bank or card export for `finance.import`. CSV only, at most 20 MB
   *  each; one import takes at most 3. */
  /** `for: "inbox"` (feature `inbox`): a file for the owner's Inbox, the drop folder for agents, then `inbox.add`. */
  /** `for: "project"`: a file for one of the owner's projects, then that page's `upload` action (`PageAct.files`). */
  "upload.begin": { p: { name: string; mime: string; size: number; for: "talk" | "text" | "hear" | "voice" | "finance" | "inbox" | "project" }; r: { transfer: string } };

  /** A view the app can render: Markdown text, or a transfer id to pull the bytes (pictures, PDF pages, audio, video).
   *  `stream` (optional, newer homes only, `media` views only): added by the home, never by the OS. The same bytes
   *  can be played straight from the home over plain HTTP on the direct route (`DirectStream`); the home reads them
   *  from the OS a part at a time with a `range` frame on the OS's own socket. Without it the app pulls `transfer`. */
  "files.open": {
    p: { ref: string };
    r: { file: FileRef; view: { as: "markdown"; text: string } | { as: "pages"; pages: number; transfer: string }
         | { as: "media"; transfer: string; mime: string } | { as: "download"; transfer: string }; stream?: DirectStream };
  };

  /** `v: 2` = this app draws the pieces of a need (`why`, `exact`, `here`, a question's `detail`). Only then does
   *  a question's `title` come as its one line with the rest in `detail`; without it the title holds the whole
   *  question, as older builds expect. */
  "today.get": { p: { v?: number }; r: { events: TodayEvent[]; needs: Need[]; dontForget: DontForget[]; reminders: Reminder[] } };
  "needs.answer": { p: { id: string; answer: "yes" | "no" | { choice: string } | { say: string } | { answers: { id: string; choices?: string[]; say?: string }[] } }; r: {} };
  /** Hand a secret over (feature `secretCard`, offered only while the owner sign-in is on; the app must have booted with
   *  "secret-card"): a waiting request by its Need `id` (or the `id` a "retry" answer gave), or one the owner starts with
   *  a `token` the app made when its box opened (16 to 64 of A-Z a-z 0-9 _ -; the same token on a retry is the same
   *  request), `name`, `place` ("", "agent" with `env`, or "os:<id>"), `agent` for whose talk, `talk`, `tell`. `name` on a
   *  retry renames until the request may be filed (`frozen`); `replace` only right after a "taken" answer for that name;
   *  `warned` when the app showed the Need's `replaces` line. The value goes nowhere but here: never a draft, the outbox,
   *  the kept queue or any file. Answers: "saved"; "taken" (nothing changed; `replaceable` false = only a new name);
   *  "replaces" (a key was set there since: show `say`, then send again with `warned`); "retry" (something may have been
   *  done, never "nothing was sent": show `say`, and a retry goes with this `id`). Refusals come as errors, in words. A
   *  repeated give for a request already saved answers "saved" with the recorded words and runs nothing. */
  "skin.design": { p: { prompt:string }; r: { skin:unknown } };
  "messages.call": { p: { method:"GET"|"POST"|"PUT"|"DELETE"; path:string; body?:unknown }; r: { value:unknown } };
  "secrets.give": {
    p: { id: string; value: string; name?: string; replace?: boolean; warned?: boolean }
      | { token: string; name: string; place?: string; env?: string; agent?: string; talk?: string; tell?: boolean; value: string; warned?: boolean };
    r: { state: "saved" | "taken" | "replaces" | "retry"; say: string; id?: string; replaceable?: boolean };
  };
  "dontForget.tick": { p: { id: string; done: boolean }; r: {} };

  /** `done: true` = the finished tasks instead (newest first). `edits` = this OS takes the extra `jot.tick` fields.
   *  A long list comes in parts (an answer stays well under 500,000 bytes): `next` is set when more remain; ask
   *  again with it as `cursor` and add the items. */
  "jot.list": { p: { done?: boolean; cursor?: string;
    /** `v: 2` = this app follows `next`. Without it the OS answers one part only, as large as an answer may be
     *  (older builds never ask for more, so they must get as much as fits). */
    v?: number }; r: { items: JotItem[]; edits?: boolean; next?: string | null } };
  /** `key` is made by the app once per thing jotted: saying the same key again (a Save whose answer was lost) gives
   *  back the jot already made, never a second one. */
  "jot.add": { p: { kind: JotItem["kind"]; text: string; when?: string; project?: string; key?: string }; r: { item: JotItem; say: string } };
  /** Changes one jot. `done` ticks it (the only field an older OS knows). Where `jot.list` said `edits`: `text`
   *  rewrites it, `kind` moves it to another list, `when` sets or clears its time (an ISO time, or words like
   *  "tomorrow 9am"), `pinned` keeps it on top, `remove: true` deletes it for good. Send only what changes.
   *  `was` goes with `text`: the jot's words as the app had them when the owner opened it to rewrite. The OS saves
   *  the new words only if `was` is still what it holds. If the jot was rewritten somewhere else in the meantime the
   *  OS keeps its words and FAILS with a plain line (it never answers `{}` for a save it did not make), and the app
   *  keeps what the owner typed. A `text` with no `was` is saved as it always was. */
  "jot.tick": { p: { id: string; done?: boolean; text?: string; was?: string; kind?: JotItem["kind"]; when?: string | null; pinned?: boolean; remove?: true }; r: {} };

  /** Audio goes up as resumable binary chunks under `transfer` while recording; nothing waits for stop. */
  /** `format` says how the audio pieces are encoded, so the OS can join and read them without guessing.
   *  `key` is made once per recording by the recorder: the same device sending the same `key` again (a crash or a lost
   *  answer) gets the SAME recording and transfer back, never a second recording. Hosts must honor it when present.
   *  A recorder that sends all its audio through `rec.part` (a computer call's two tracks) finishes the transfer
   *  returned here empty. An empty or never-used `rec.begin` transfer means "no audio here", never an error. */
  "rec.begin": { p: { title?: string; started: string; device: string; key?: string;
    format: { codec: "aac-adts"; sampleRate: number; channels: 1 | 2; bitrate: number } }; r: { recording: string; transfer: string } };
  /** Marking the same moment twice (the same `at` on the same recording) is one mark: a resend never doubles it. */
  "rec.mark": { p: { recording: string; at: number }; r: {} };
  /** A computer call is captured as TWO tracks with the same `started`: `side: "you"` (the microphone) and
   *  `side: "them"` (the call's own sound). That makes "who said it" exact for You versus everyone else. */
  "rec.part": { p: { recording: string; kind: "in-person" | "phone-call" | "computer-call"; started: string; app?: string;
    side?: "you" | "them"; transfer?: string;
    /** A recording has ONE timeline: its own audio. A place in it is seconds of audio from the start, so time when
     *  nothing was recorded (a pause, a phone call) is not counted. `offset` is where this part starts on that
     *  timeline: 0 for the first part, and for a later part the length of all the audio before it. Both tracks of a
     *  computer call carry the same `offset`. `rec.mark.at`, `rec.end.seconds`, `rec.fix.t0`, `Recording.seconds`,
     *  `Recording.marks`, `Recording.parts[].seconds` and `Segment.t0`/`t1` are all on this timeline.
     *  `gap` = the stretch just before this part when nothing was recorded, and why, so the transcript can show
     *  "phone call, 14 min, not recorded" at this part's `offset`. `gap.from` and `gap.to` are the only clock values:
     *  seconds from the recording's `started` by the wall clock, so `to - from` is how long nothing was recorded.
     *  An app closed mid-recording is "unknown". */
    offset?: number; gap?: { from: number; to: number; why: "call" | "other-app" | "paused" | "unknown" };
    /** Hints from a computer recorder: was the microphone echo-cancelled, and were headphones in use (no speaker bleed). */
    aec?: boolean; headphones?: boolean }; r: { transfer: string } };
  "rec.end": { p: { recording: string; seconds: number }; r: {} };
  "rec.list": { p: { cursor?: string }; r: { recordings: Recording[]; next: string | null } };
  /** While a recording is still `recording`, `uploading` or `working`, `segments` holds the words so far (it may be
   *  empty, and later words may change earlier ones) and `audio` is null. `rec.changed` says when to ask again. */
  /** `summaryNote` = plain words to show where the notes would be when a ready recording has none (notes are
   *  switched off, or could not be written: offer `rec.rewrite`). Null when there is nothing to say. */
  "rec.get": { p: { recording: string }; r: { recording: Recording; segments: Segment[]; audio: string | null; summaryNote?: string | null } };
  /** Saves the person's own notes for a recording (the whole text each time, up to 20,000 characters), in any
   *  state, while it is still recording too. Does not rewrite the OS's notes by itself. */
  "rec.thoughts": { p: { recording: string; text: string }; r: {} };
  /** Writes the notes and to-dos again from the transcript as it now stands (after the person's own notes
   *  changed, a speaker was named or a line was fixed). The recording goes to `working`, then back to `ready`. */
  "rec.rewrite": { p: { recording: string }; r: {} };
  /** Opens a talk with an agent (the main one when none is named) about this recording: the agent is handed the
   *  notes and the full transcript with who said what, so the person can ask it anything. */
  "rec.discuss": { p: { recording: string; agent?: string }; r: { talk: Talk } };
  "rec.name": { p: { recording: string; speaker: string; name: string }; r: {} };
  /** Give a recording a title by hand. The title sticks: later notes never replace it. Offered when `boot.has`
   *  includes `recordingTitle`. */
  "rec.title": { p: { recording: string; title: string }; r: {} };
  /** Fix who said a line, or fold one voice into another when it split one person in two. Nobody trusts a transcript they cannot correct. */
  "rec.fix": { p: { recording: string; t0: number; speaker: string }; r: {} };
  "rec.merge": { p: { recording: string; from: string; into: string }; r: {} };
  /** Teach it your voice, once: a short clip of the owner talking. After this "You" is recognized, not guessed. */
  "rec.myVoice": { p: { transfer: string }; r: { say: string } };
  "rec.send": { p: { recording: string; to: "agent" | "jot" | "project"; project?: string }; r: { say: string } };
  /** Starts a `failed` recording over on the OS (feature `recordingRetry`): it goes back to `working` and `rec.changed`
   *  follows. With `redo: true` (feature `recordingRedo`), a `ready` recording can also be re-diarized, optionally
   *  forcing `source` ("home" or "xai") for that run. */
  "rec.retry": { p: { recording: string; redo?: boolean; source?: "home" | "xai" }; r: {} };

  /** Is a Finance PIN set on the OS (feature `financeImport`)? Then every `finance.import` carries it. */
  "finance.locked": { p: {}; r: { locked: boolean } };
  /** Reads 1 to 3 money files sent up with `upload.begin` `for: "finance"` (their transfer ids) into Finance.
   *  `commit: false` = a preview only: nothing is saved. `commit: true` with the same transfer ids imports them.
   *  `pin`: the Finance PIN, on every call while `finance.locked` says so. The OS counts wrong PINs (5 tries, then a
   *  15-minute wait) and says so in plain words. The PIN is never logged or kept by the line or the app. */
  "finance.import": { p: { files: string[]; pin?: string; commit: boolean }; r: { summary: FinanceImportSummary } };

  /** The owner's Inbox (feature `inbox`): the drop folder for agents, where the owner puts screen recordings and any
   *  other file for an agent to look at. An agent moves a file to Done once the thing it shows is fixed; the owner's
   *  own clean-up may empty Done after a while. `open`: newest first. `done`: the newest 50 done, newest first. `where`: the
   *  folder, in plain words. */
  "inbox.list": { p: {}; r: { open: InboxItem[]; done: InboxItem[]; where: string } };
  /** Puts 1 to 20 files sent up with `upload.begin` `for: "inbox"` (their transfer ids) in the Inbox. A name already
   *  there gets " (2)", " (3)"…: nothing is ever replaced. `note` (up to 2,000 characters): kept next to each file as
   *  "<name>.note.txt", for the agent to read. Asked again with the same files (the answer was lost), it answers the
   *  same files once more and adds nothing. `checkMissing` (newer phones): when some of these uploads are surely gone
   *  on the OS before any of them went in, nothing goes in and `missing` names them, for the phone to send just those
   *  again; it keeps every other one. Without it (older phones) that is "not-found" for a one-file add. A file that may
   *  already be in, with no receipt to say so, is never "not-found" or `missing`: the owner is asked to look first. */
  /** `receipts` (the film camera, docs/PAGE-FILM.md): also answer `filed`, one receipt for each file that is in. */
  "inbox.add": { p: { files: string[]; note?: string; checkMissing?: true; receipts?: true }; r: { added: InboxItem[]; missing?: string[]; filed?: Filed[] } };
  /** Moves an open file (and its note) into Done (`Done/<today>/`). */
  "inbox.done": { p: { id: string }; r: {} };
  /** Puts a done file (and its note) back in the Inbox. */
  "inbox.back": { p: { id: string }; r: {} };

  /** A live voice call with one agent (feature `liveCall`, for an app that boots with "live-call"). The OS makes the
   *  call with its own key and limits; the phone only sends and plays sound. `hold`: start in Hold to Talk (left out:
   *  as the OS is set). Everything after comes as `call.event`; the first is the state `connecting`, then `ready`. */
  /** `asks` (feature `callAsks`): this app shows the cards for harder questions (`CallDown` "ask") and can answer them.
   *  `talk`: the chat the call was started from, so what is asked on the call is kept there (left out: a new chat). */
  "call.start": { p: { agent: string; hold?: boolean; asks?: true; talk?: string }; r: { call: string } };
  /** What the phone has to say in the call, in order: `n` counts up from 0 and the OS runs them in that order. A
   *  phone that sends nothing for 12 seconds is taken as gone, so a muted one sends `beat`. */
  "call.send": { p: { call: string; n: number; up: CallUp[] }; r: {} };
  "call.end": { p: { call: string }; r: {} };
  "voices.list": { p: {}; r: { voices: Voice[]; picks?: { agent: string; voice: string | null }[] } };
  "voices.use": { p: { agent: string; voice: string }; r: {} };
  /** Returns a transfer id of audio to play. */
  // Private speech deliberately omits text. An older OS rejects this before reading the saved provider pick.
  // A guarded read also omits text. Earlier OS versions refuse it without calling any voice provider.
  "speak": { p: { text: string; agent: string; privateHeart?: never; replyText?: never }
    | { agent: string; privateHeart: string; text?: never; replyText?: never }
    | { agent: string; replyText: string; expectedVoice: string | null; privateHeart?: never; text?: never };
    r: { transfer: string; mime: string; fallback?: boolean; readBy?: "os" | "xai"; voice?: "af_heart"; encoding?: "base64"; bytes?: number } };
  /** Hands free: upload a short clip, get the words back. */
  "hear": { p: { transfer: string }; r: { text: string } };

  /** Every area this OS has switched on, from its own feature list. Never a fixed list in the app.
   *  `pages` = the version of the page format this OS speaks (see `PageDoc`); absent on an OS with no phone pages. */
  "os.areas": { p: {}; r: { areas: Area[]; pages?: number } };
  /** An area's own phone page, shown inside the app. Only for an area with `open: "page"` and `page: true`.
   *  The answer is a transfer to pull: its bytes are one `PageDoc` as UTF-8 JSON. `path` asks for a page inside
   *  the area (a row's `open.path`, a tab's `path`); none = the area's first page. `q` = what was typed in the
   *  page's search box. `cursor` = a page's `next`, for the rows after it. `act` presses one of the page's
   *  buttons: the OS does it and answers with the page as it now stands (with `say`, or `back`). `can` = the page
   *  pieces this app draws beyond the ones every app draws (`PageCan`); an app that sends none (build 6 and before)
   *  is never sent them. A scan is `act: { id: <the scan block's act>, text: <the code>, format? }` (docs/PAGE-SCAN.md). */
  "os.page": { p: { area: string; path?: string; q?: string; cursor?: string; act?: PageAct; can?: PageCan[] }; r: { transfer: string } | { url: string } };
  /** The tab bar is the owner's choice, saved with the OS so every paired phone agrees. */
  "tabs.get": { p: {}; r: { tabs: Tab[] } };
  "tabs.set": { p: { tabs: Tab[] }; r: {} };

  // ---- the business line (phase 3; shapes may still change). Only when `has` includes "desk". ----
  "desk.get": { p: {}; r: { number: string; takingCalls: boolean; missed: number; unread: number } };
  "desk.takeCalls": { p: { on: boolean }; r: {} };
  "desk.calls": { p: { cursor?: string }; r: { calls: DeskCall[]; next: string | null } };
  "desk.texts": { p: { cursor?: string }; r: { threads: DeskThread[]; next: string | null } };
  "desk.thread": { p: { thread: string; before?: string }; r: { thread: DeskThread; texts: DeskText[]; more: boolean } };
  "desk.text": { p: { thread: string; text: string }; r: { text: DeskText } };

  "devices.list": { p: {}; r: { devices: { id: string; name: string; platform: string; added: string; seen: string; here: boolean }[] } };
  "devices.remove": { p: { id: string }; r: {} };

  /** Register this device's push token and per-device AES-256-GCM sealing key (feature `push`). */
  "push.register": {
    p: { platform: "ios" | "android"; token: string; env?: "production" | "sandbox"; pushKey: string; keyTag: string; sealed: boolean };
    r: { registered: boolean; relayReady: boolean };
  };
  "push.unregister": { p: {}; r: {} };
  "push.prefs.get": { p: {}; r: { prefs: PushPrefs; relayReady: boolean } };
  "push.prefs.set": { p: { prefs: PushPrefs }; r: { prefs: PushPrefs } };
  "push.test": { p: {}; r: { sent: boolean; say: string } };

  /** Android only (feature `appUpdate`): is there a newer signed build of the app on the OS? The phone says what it
   *  has; the OS answers with a newer build or `null`. The APK comes down the line as `offer.transfer`, never from a
   *  web address. The phone refuses an offer that is not newer, is over 250 MB, or whose SHA-256 or signing
   *  certificate does not match (docs/ANDROID-UPDATES.md has the whole contract). */
  "app.update": { p: { platform: "android"; versionCode: number; versionName: string }; r: { offer: AppOffer | null } };
};

/** A newer Android build the OS offers (`app.update`). `sha256` = the APK's SHA-256, 64 lowercase hex characters;
 *  `size` = its exact length in bytes; `transfer` = the line transfer to pull it from (32 hex characters). */
/** Direct HTTP (the home's, newer homes only): a token for one file and one device, sent only in an
 *  `Authorization: Bearer` header, ending at `expiresAt` (ms since 1970). The bytes come from the OS through the
 *  socket's `range` frame (`{ id, device, range: { transfer, offset, length } }` → `{ id, device, data, total, last }`,
 *  at most 1 MiB a read), the same checked transfer `files.open` gave. The home's own copy of this file has the rest. */
export type DirectStream = { token: string; size: number; mime: string; expiresAt: number };
export type AppOffer = { versionCode: number; versionName: string; size: number; sha256: string; transfer: string;
  /** What changed, in a few plain words, shown before the download. */
  notes?: string };

/** `suggest` and `recordingSummaries` are listed only while the owner has switched them on in the OS (each sends
 *  words to the AI helper, which may be an online service). Without `suggest` the app hides the suggestion bar;
 *  without `recordingSummaries` a recording has a transcript and no notes, and the app says where to switch them on. */
/** `steps`: `talks.steps` answers for some replies; which ones is `Steps.open` on each reply. `agentCards`:
 *  `agents.card` answers. `steer`: mid-turn steer + queued messages (`mode`, `talks.queue.*`, `Talk.queued`).
 *  `fork`: side-talk from one highlighted part of a reply (`talks.fork`). `recordingTitle`: `rec.title` answers.
 *  `recordingRetry`: `rec.retry` answers and `Recording.retryAt` is sent. `financeImport`: `upload.begin` takes
 *  `for: "finance"` and `finance.locked` / `finance.import` answer. `readAll`: `talks.readAll` answers.
 *  `appUpdate`: `app.update` answers (an Android phone can check for and pull a newer build of the app).
 *  `secretCard`: `secrets.give` answers and secret Needs are sent to an app that boots with "secret-card".
 *  `inbox`: `upload.begin` takes `for: "inbox"` and `inbox.*` answer; `os.areas` and `tabs.get` name the "inbox" area
 *  (its own screen, `screen: "inbox"`) only for an app that boots with "inbox".
 *  Without a feature, the app hides the way in.
 *  A host or app must ignore a feature it doesn't know. */
export type Feature = "steps" | "agentCards" | "steer" | "guide" | "fork" | "crew" | "rooms" | "approvals" | "calendar" | "jot" | "recordings" | "recordingSummaries" | "voices" | "hear" | "files" | "allTalks" | "search" | "notes" | "groups" | "suggest" | "browser" | "desk" | "recordingTitle" | "recordingRetry" | "recordingRedo" | "financeImport" | "readAll" | "multiQuestion" | "push" | "appUpdate" | "secretCard" | "inbox" | "messages" | "messagesLive" | "messagesTextStatus" | "messagesAlbums" | "messagesUndo" | "forwardedShare" | "liveCall" | "callAsks";

/** One search result. `marks` are [start, end) character ranges of the matched words inside `snippet`. */
export type Hit =
  | { kind: "talk"; talk: Talk; message: string; at: string; from: "you" | "agent"; snippet: string; marks: [number, number][] }
  | { kind: "file"; file: FileRef; at: string; snippet: string; marks: [number, number][] }
  | { kind: "note"; title: string; where: string; at: string; snippet: string; marks: [number, number][]; file: FileRef }
  | { kind: "jot"; item: JotItem; snippet: string; marks: [number, number][] };

/** One area of the OS. `open: "screen"` = the app has its own screen for it (`screen` names it); `"page"` = show the OS's own phone page. */
export type Area = { id: string; name: string; note: string; alert: boolean; locked: boolean; open: "screen" | "page"; screen: string | null;
  /** The shelf it sits on in the OS tab, in the OS's own words ("Work", "Crew", "Content", "Files"). */
  group?: string;
  /** One short fact for its row instead of the note ("3 waiting", "1 job failed", "12 active"). */
  fact?: string;
  /** How many things in it need the owner (a red count). */
  count?: number;
  /** `true` = `os.page` answers for this area with a page the app draws. Absent or false = not on the phone yet. */
  page?: boolean;
  /** The icon the OS draws for this area: a lucide icon name, kebab-case ("notebook-pen"), or one of the OS's own
   *  drawings ("bw-calendar", "bw-projects"). Newer OSes only, and for logic only (never shown as words). An app that
   *  doesn't know the name, or gets none, picks its own icon; it never drops the area for it. */
  icon?: string };

// ---------- phone pages (an OS area drawn by the app from what the OS sends) ----------

/** One page of an area. The app draws every piece with its own parts, in the look of the connected OS, and
 *  skips any piece whose `kind` it does not know. Every word in it is shown as written: plain words only,
 *  no codes, hashes, raw statuses or raw errors. */
/** The OS's receipt for one file sent up and put where it belongs, for a phone that keeps its own copy until then:
 *  which upload, where it went, the clip it is a take of (when it is one), and its bytes as counted on the OS's disk. */
export type Filed = { transfer: string; where: "inbox" | "video"; clip?: string; size: number };
export type PageDoc = {
  v: 1;
  title: string;
  /** One small line under the title. */
  sub?: string;
  /** Views of this area across the top ("Open", "Done"). Picking one asks for its `path`. */
  tabs?: { label: string; path: string; on?: boolean; count?: number }[];
  /** A search box at the top; what is typed comes back as `q` on the same `path`. */
  search?: { hint: string };
  blocks: PageBlock[];
  /** One calm sentence shown when `blocks` is empty. */
  empty?: string;
  /** Up to two buttons kept at the bottom of the page. */
  actions?: PageAction[];
  /** One quiet line to show once, after an action ("Saved.", "Moved to Done."). */
  say?: string;
  /** After an action: leave this page for the one before it. */
  back?: boolean;
  /** After a press with `files`: a receipt for each take that is in its place (docs/PAGE-FILM.md §4). Sent only to an app
   *  that says `can: ["film"]`. */
  filed?: Filed[];
  /** Ask again every this many seconds while the page is open (a job list, a meter). At least 5. */
  every?: number;
  /** More rows exist: ask for the same `path` with this as `cursor` and add its blocks below. */
  next?: string | null;
  /** After a scan only, and only to an app whose `os.page` says `can: ["details"]`: a small form to show over the
   *  camera for what was just scanned (docs/PAGE-SCAN.md §9). Confirm sends its fields; Skip sends nothing. */
  form?: PageForm;
  /** Only for an area's own native screen, and only to an app whose `os.page` says `can: ["data"]`: the facts that
   *  screen draws, as plain JSON in a shape the area and the app agree on (it carries its own `v`). Its words keep
   *  their emoji and are never reworded (no "Untitled"); the OS's redaction still covers every string in it. An app
   *  that doesn't draw the area natively ignores it and draws the blocks. */
  data?: unknown;
};
/** A small form shown over the camera right after a scan (docs/PAGE-SCAN.md §9). Confirm presses
 *  `act: { id: act, row, fields: { <key>: <value as words>, … } }` on the same page's path; Skip closes it and sends
 *  nothing (what the OS did with the scan stays). At most 8 fields. */
export type PageForm = {
  act: string; row: string;
  /** What was scanned, in words ("Rolled oats, new. In the pantry."). */
  title: string;
  /** One quiet line under the title. */
  note?: string;
  fields: PageField[];
  /** The product's own picture, when the OS has one for what was scanned (Kitchen round four): drawn small at the top
   *  of the form. An app that doesn't know it leaves it out; no picture, nothing drawn. */
  picture?: FileRef;
  /** Only to an app whose `os.page` says `can: ["data"]`: what the area's own native screen draws of the thing scanned
   *  (Kitchen: its picture, how full it is, how long it's good), in the shape that screen's `data` has. */
  drawn?: unknown;
  /** The two buttons' words ("Confirm", "Skip"). */
  confirm: string; skip: string;
};
/** One field of a `PageForm`. Every value travels as words in `fields`. `show`: draw it only while the field named
 *  `key` holds `is` (a choice between ways of counting). `required`: Confirm stays off while it's empty. */
export type PageField = { key: string; label: string; show?: { key: string; is: string } } & (
  | { kind: "text"; value?: string; hint?: string; max: number; required?: boolean }
  /** A whole number with − and + (sent as digits). */
  | { kind: "count"; value: number; min: number; max: number }
  /** One of a few, drawn as big buttons (sent as the option's `value`). */
  | { kind: "choice"; options: { value: string; label: string }[]; value?: string; required?: boolean }
  /** A date as it's printed on the package, typed ("Dec 9", "12/9", "2026-12-09"); empty keeps the OS's guess, which
   *  `guess` says in words when there is one. */
  | { kind: "date"; value?: string; guess?: string; hint: string }
);
/** Where a tap goes: another page (in this area, or in `area`), a file, a talk, a web address (https only), or
 *  one waiting ask on the app's Today screen (`need` = that `Need`'s id: the app opens Today with that card in
 *  view; if the ask is no longer waiting the app opens Today and says so in one quiet line). */
export type PageLink = { path: string; area?: string } | { file: string } | { talk: string } | { url: string } | { need: string };
/** A button. Pressing it sends `os.page` with `act: { id, row?, text? }` for the page it is on. */
export type PageAction = {
  id: string;
  label: string;
  look?: "plain" | "yellow" | "red";
  /** Ask first, in these words ("Delete this note for good?"). */
  confirm?: string;
  /** Ask for words first (a new name, a note, a phone number); they travel as `text`. `value` = what the box starts
   *  with. `kind: "phone"` asks for the phone keypad. */
  ask?: { hint: string; value?: string; long?: boolean; kind?: "phone" };
  /** Ask for the owner's face or fingerprint first. */
  owner?: boolean;
  /** Pick one of a few first, from a sheet of icons with their labels (`value` = the one picked now, marked); the
   *  pick travels as `text`, exactly like `ask`'s words, with `row` set. Sent only to an app whose `os.page` says
   *  `can: ["choose"]`; for any other app the OS leaves the whole action out. */
  choose?: { options: { value: string; label: string; icon?: FileIcon }[]; value?: string };
  /** Pick pictures, videos or files from Photos, Files or the camera (first one of `choose`, when set); each goes up
   *  with `upload.begin` `for: "project"`, then the act is sent with `files` (the transfer ids) and `text` (the option's
   *  value). `max`: the most files in one go (20 when absent). Sent only to an app that says `can: ["upload"]`. */
  upload?: { choose?: { value: string; label: string }[]; max?: number };
  /** Open the app's own film camera (docs/PAGE-FILM.md). `say`: words to read, shown under the lens; or `steps`: what to
   *  do, one at a time; `seconds`: how long the clip should be. With `upload` on the same button, a take goes up and is
   *  sent exactly as `upload` says. `inbox: true` (no `upload`): it goes to the owner's Inbox by `inbox.add`, and the
   *  button itself is never sent. `clip` (with `upload`): the clip's id, as its receipt will name it (`Filed`). Sent only
   *  to an app that says `can: ["film"]`. */
  film?: { say?: string; steps?: string[]; seconds?: number; inbox?: true; clip?: string };
};
/** An icon the owner can pick for a file or folder (a row's `icon`, a `choose` option's `icon`). */
export type FileIcon = "doc" | "pdf" | "sheet" | "slides" | "picture" | "video" | "audio" | "web" | "code" | "zip" | "app" | "folder" | "star" | "flag" | "money" | "contract" | "idea" | "heart";
/** `on` = what a tick row should become (so two phones ticking the same row cannot undo each other).
 *  `format` = on a scan, the kind of barcode the camera library said it read, when it said (`text` is the code as
 *  read). An iPhone reads a UPC-A as an EAN-13 and its camera library drops the leading zero, so a UPC-A can come
 *  as 12 digits from either phone. */
/** `fields`: a form's Confirm only (`PageForm`, docs/PAGE-SCAN.md §9): each field's key and what it holds, as words. */
/** `files`: transfer ids, only for an `upload` action. */
export type PageAct = { id: string; row?: string; text?: string; on?: boolean; format?: ScanFormat; fields?: Record<string, string>; files?: string[] };
/** The kinds of shop barcode a phone's camera reads for a scan button. */
export type ScanFormat = "ean13" | "ean8" | "upca" | "upce";
export type PageBlock =
  /** `01 LABEL ———— count`, the same numbered heading every screen uses. */
  | { kind: "section"; label: string; count?: string; alert?: boolean }
  /** One line of a list. `lead` is what sits on its left; `value` on its right; `actions` open on press-and-hold.
   *  `check` draws a tick box that presses the action named in `act` for this row, with `on` = the new state.
   *  `lines` = how many lines the title and the sub may each take before they are cut (2 when absent). */
  | { kind: "row"; id?: string; title: string; sub?: string; lines?: number;
      lead?: { time: string } | { tag: string } | { face: string } | { picture: FileRef } | { check: boolean; act: string } | { dot: "alert" | "live" | "good" | "quiet" };
      value?: string; tone?: "alert" | "quiet"; open?: PageLink; actions?: PageAction[];
      /** Only to an app that says `can: ["icons"]`: the icon the owner picked for this file or folder, drawn in place
       *  of its picture or type badge. */
      icon?: FileIcon;
      /** Only to an app that says `can: ["slide"]`: the id of one of this row's `actions` to offer on a slide across
       *  the row (docs/PAGE-SCAN.md §10). Pressed exactly as from the press-and-hold menu, with its `confirm`. */
      slide?: string;
      /** Only to an app that says `can: ["songcheck"]`, on a Music song's row: what the OS's Shazam check says of a song
       *  that needs her. `state`: "look" (Needs a look) or "unknown" (Shazam didn't know it); `say`: the OS's own words
       *  for it; `why`: its reason in one line. A song that is fine, or that she marked right, has none. */
      check?: { state: "look" | "unknown"; say: string; why?: string };
      /** Only to an app that says `can: ["songcover"]`, on a Music song's row: a small picture of the song's cover (about
       *  160 px, made by the OS when the phone opens it; a song with none answers not-found). `v` changes when the song
       *  does, so the phone keeps it by the song and this, not by the ref (a ref is new after the OS restarts). */
      cover?: { file: FileRef; v: string } }
  /** A boxed piece with its own buttons (something to decide, a draft, an idea). */
  | { kind: "card"; id?: string; label?: string; title: string; body?: string; files?: FileRef[]; open?: PageLink;
      actions?: PageAction[]; tone?: "alert";
      /** Only to an app that says `can: ["cardpicture"]`: a wide (16:9) picture drawn beside the title, such as a
       *  video's thumbnail. Small; brought down by itself like a row's `lead.picture`. */
      picture?: FileRef }
  /** Two to four big numbers side by side. */
  | { kind: "stats"; items: { label: string; value: string; tone?: "alert" | "good" }[] }
  /** A bar: how much of something is used. `say` is the words beside it ("62% used · resets Friday"). */
  | { kind: "meter"; label: string; value: number; max: number; say: string; tone?: "alert" }
  | { kind: "text"; text: string; look?: "body" | "quiet" | "label" }
  | { kind: "markdown"; text: string }
  /** Label and value pairs (the facts of one thing). */
  | { kind: "fields"; items: { label: string; value: string }[] }
  | { kind: "file"; file: FileRef; sub?: string }
  /** A grid of pictures; a tap opens `file`. `thumb` = a small version to draw in the grid, when the OS has one. */
  | { kind: "pictures"; items: { file: FileRef; thumb?: FileRef; label?: string }[] }
  | { kind: "buttons"; actions: PageAction[] }
  /** A "scan a barcode" button (docs/PAGE-SCAN.md). Sent only to an app whose `os.page` says `can: ["scan"]`. The app
   *  opens its camera and sends each code it reads as `act: { id: act, text: <the code>, format? }` on this page's path; the
   *  answer's `say` is the one short line to show over the camera, and the camera stays open for the next one.
   *  `label` is the button's words, `hint` one line shown over the camera before the first code. */
  | { kind: "scan"; act: string; label: string; hint?: string }
  /** The stage strip (Plan, Design, Build, Review, Live); `say` is the one line under it. `act` is the id of one of
   *  the page's own `actions`, which moves the stage: a `choose` action with `owner: true`, opened when the strip is
   *  tapped. Sent only to an app that says `can: ["steps"]`. */
  | { kind: "steps"; items: { label: string; state: "done" | "now" | "next" }[]; say?: string; act?: string }
  /** The project's door tiles: Tasks, Checks, Shelf, Client portal, Log, Activity. Sent only to an app that says
   *  `can: ["doors"]`. */
  | { kind: "doors"; items: { id: string; label: string; count?: string; say?: string; tone?: "alert"; open: PageLink }[] }
  /** One line of a Build Check. The action with id `pass` and the one with id `fail` are big buttons (`fail` carries
   *  an `ask` for a short note); any other (`note`) is a small button. Pressing sends `act: { id, row: <check id> }`
   *  with the note as `text`. Sent only to an app that says `can: ["checkline"]`. */
  | { kind: "check"; id: string; title: string; do?: string; see?: string; must?: boolean; state: "left" | "pass" | "fail"; note?: string; actions: PageAction[] }
  /** A build card. `open`: the TestFlight link for iOS. `file`: the APK for Android, offered as "Send the file" and,
   *  on Android only, "Install" (handed to the system; the app never asks for REQUEST_INSTALL_PACKAGES). `share`: the
   *  "On the share link" switch, which sends `act: { id: share.act, row: <build id>, on: <new state> }`, the owner's
   *  check first when `owner`. Sent only to an app that says `can: ["buildcard"]`. */
  | { kind: "build"; id: string; platform: "ios" | "android"; version: string; sub?: string; say?: string; latest?: boolean; open?: PageLink; file?: FileRef; share?: { on: boolean; act: string; owner?: boolean } };
/** Page pieces an app may say it draws (`os.page`'s `can`). An app must leave out any it doesn't know; the OS never
 *  sends a piece the app didn't name. "scan": the scan block. "details": a form over the camera after a scan, and its
 *  Confirm (`PageDoc.form`, `PageAct.fields`). "slide": a row's `slide`. "choose": an action's `choose`. "icons": a row's
 *  `icon`. "docpics": a file row of a document the OS can draw a first page of may have `lead: { picture: <a FileRef
 *  of its first-page picture> }`. That ref is a separate one from the document's (the row's `open.file` still opens
 *  the document), but it carries the document's own name and kind, so the app can badge it. The app pulls it as it
 *  pulls a video's poster; if it fails to open or pull, or the OS has no picture, the app shows the type badge. */
/** "steps", "doors", "checkline", "buildcard": those blocks. "upload": an action's `upload`. An app that didn't name one
 *  gets the plain version: steps as a `text` line (the move-stage action stays a page action), doors as one `row` per
 *  door (`open`, `value` = count), a check as a `row` (Pass, Fail with ask and Note in its hold menu, `value` = its
 *  state), a build as a `card` (`open` or `files`, the switch as an action); an upload action is left out. */
/** "data": a page's `data` (an area's own native screen); an app that didn't name it is never sent it. */
/** "songcheck": a Music song row's `check`, and its song page's It's right and Find another buttons. "songcover": a Music
 *  song row's `cover`. "cardpicture": a card's `picture`. */
export type PageCan = "scan" | "details" | "slide" | "choose" | "icons" | "docpics" | "steps" | "doors" | "checkline" | "buildcard" | "upload" | "data" | "songcheck" | "songcover" | "cardpicture" | "film";

/** What a money import found (`finance.import`), the same shape for the preview and the import.
 *  `accounts`: accounts in the files, `accountsNew` of them not seen before. `txSeen`: transactions read;
 *  `txNew` new, `txUpdated` already there and changed, `txRenamed` matched to one already there under another name.
 *  `bills`: bills found. `unknown`: names of files the OS could not recognise. `unmatched`: rows it could not place.
 *  `renamedAccounts`: accounts matched to one already there under another name. `range`: `[earliest, latest]` dates
 *  (calendar dates as the OS wrote them), or empty when there were none. */
export type FinanceImportSummary = {
  accounts: number; accountsNew: number;
  txSeen: number; txNew: number; txUpdated: number; txRenamed: number;
  bills: number; unknown: string[]; unmatched: number;
  renamedAccounts: { from: string; to: string }[];
  range: string[];
};

/** One file in the owner's Inbox (`inbox.list`). `id`: where it sits in the Inbox folder ("<name>" while open,
 *  "Done/<YYYY-MM-DD>/<name>" once done); pass it to `inbox.done` / `inbox.back`. `file`: open it with `files.open`
 *  (null when the OS won't offer it to a phone). `at`: when it last changed. `note`: the words sent with it, if any.
 *  `done`: the day it was marked done (YYYY-MM-DD), or null while it is open. */
export type InboxItem = { id: string; name: string; size: number; at: string; file: FileRef | null; note: string | null; done: string | null };

/** A tab bar slot: the main agent, the record button, or any area by id. */
export type Tab = { kind: "agent" } | { kind: "record" } | { kind: "area"; area: string };

export type DeskCall = { id: string; at: string; who: string; number: string; way: "in" | "out"; seconds: number; missed: boolean;
  voicemail: { seconds: number; words: string; audio: string } | null };
export type DeskThread = { id: string; who: string; number: string; lastLine: string; updated: string; unread: number };
export type DeskText = { id: string; at: string; from: "them" | "you" | "agent"; text: string; files: FileRef[] };

// ---------- events (OS -> app) ----------

// ---------- live voice calls ----------

/** Sound is 24 kHz, 16-bit little-endian, one channel, in base64. `commit` ends a turn in Hold to Talk, `clear` drops
 *  it unsent, `interrupt` stops the agent talking. */
export type CallUp =
  | { type: "audio"; pcm16: string }
  | { type: "commit" | "clear" | "interrupt" | "beat" }
  | { type: "mode"; hold: boolean }
  /** The owner's own tap on something that needs their OK (an "ask" with `tap`). Never sent for a spoken yes. */
  | { type: "tap"; id: string; yes: boolean };
/** `flush`: drop the sound not played yet. `words`: `whole` replaces the line `id`, otherwise it is added to it.
 *  `ended` is always the last one; `say` is a plain sentence when it ended by itself. */
/** A harder question, looked into by the whole agent while the call goes on. The same `id` moves on in place.
 *  `needs`: something waits for the owner's OK, under an id of its own; `settled`: it no longer does.
 *  `text`: the answer, or for `needs` all of what would be done. `title`: that in one line. `tap`: it can be answered from
 *  the call. `job`: something the owner just approved. `saved`: the answer is in the chat the call came from, or another. */
export type CallAskEvent = { type: "ask"; id: string; question: string;
  state: "waiting" | "working" | "needs" | "settled" | "done" | "failed" | "late";
  text?: string; title?: string; tap?: true; job?: true; saved?: "here" | "chats" };
export type CallDown =
  | { type: "ready"; hold: boolean; minutesLeft: number; usdPerMinute: number }
  | { type: "state"; state: "connecting" | "listening" | "thinking" | "speaking" }
  | { type: "audio"; pcm16: string }
  | { type: "flush" }
  | { type: "words"; from: "you" | "agent"; id: string | null; text: string; whole: boolean }
  | { type: "looking"; id: string; label: string; state: "running" | "done" | "error"; summary?: string }
  | CallAskEvent
  | { type: "usage"; seconds: number; usd: number; minutesLeft: number }
  | { type: "note"; say: string }
  | { type: "ended"; say: string | null };

export type Events = {
  /** One thing that happened in a live call, only to the phone in it. */
  "call.event": { call: string; ev: CallDown };
  /** A private mailbox changed. A revision has meaning only on this OS process. */
  "messages.changed": { revision: number };
  /** The whole reply so far, not a delta: the app replaces the text. Never split a reply into several messages. */
  "talk.writing": { talk: string; message: Message };
  "talk.done": { talk: string; message: Message };
  "talk.new": { talk: Talk };
  /** Anything about a talk changed: its title (talks name themselves from the first message), group, unread, live, quiet, work. */
  "talk.changed": { talk: Talk };
  /** The owner's message moved along: sent, then seen by the agent. */
  "talk.mark": { talk: string; message: string; mark: "sent" | "seen" };
  "agents": { agents: Agent[] };
  /** The online AI companies this OS uses changed since boot (a model, a voice, a setting): the whole new list. Only to
   *  an app whose `features` name "online-ai". The app holds anything for a company its owner hasn't seen, and asks.
   *  Without a list: it changed and couldn't be read. What was known no longer counts, and the app asks `boot` again. */
  "ai.changed": { onlineAi?: OnlineAi };
  "today.changed": { needs: number; secrets?: number };
  /** `say` is one quiet plain-words line, for example "Your OS is restarting. Talks keep working." */
  "os.state": { state: "up" | "restarting"; say: string };
  "rec.changed": { recording: Recording };
  "removed": { say: string };
};
