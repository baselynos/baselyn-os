import { forwardInput, readForwarded } from "../../src/lib/outside-material.ts";
import { PRODUCT as appProduct } from "../instance.ts";
import { EventEmitter } from "node:events";
import { readFileSync, statSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { config, DATA } from "../config.ts";
import * as approvals from "../approvals.ts";
import * as chatApprovals from "../chat-approvals.ts";
import { onAskChanged } from "../asks.ts";
import * as secretAsks from "../secret-asks.ts";
import * as people from "../people.ts";
import { ContentError } from "../content-files.ts";
import { onNotify } from "../notify.ts";
import * as features from "../features.ts";
import * as online from "../online.ts";
import * as chatMarks from "../chat-marks.ts";
import * as financeLock from "../finance-lock.ts";
import * as speech from "../speech.ts";
import * as liveVoice from "../realtime-voice.ts";
import { makeLiveCalls } from "./live-call.ts";
import { phoneWhisper, typeSpoken } from "./whisper.ts";
import { suggestionsEnabled, summariesEnabled } from "./recording-settings.ts";
import { holdsPrivateReplyLine, holdsSecretLine } from "../../src/lib/secret-line.ts";
import { speakable } from "../../src/lib/speech-text.ts";
import { redact } from "../redact.ts";
import { makeDevices } from "./devices.ts";
import { lineDirectory, lineMissing, type PhoneDirectory } from "./directory.ts";
import { localDevelopment } from "./transport.ts";
import { agents, theme, voicePerson } from "./appearance.ts";
import { talkBrain, talkRuns } from "./brain.ts";
import { agentCard, modelOf } from "./cards.ts";
import { makeAppUpdates } from "./app-update.ts";
import { CHUNK, makeFiles } from "./files.ts";
import { audioFormat, makeRecordings } from "./recordings.ts";
import { journal, uploads } from "./upload-store.ts";
import { enrollVoice } from "./transcript.ts";
import { fileUpload } from "./filing.ts";
import { sayAsOwner } from "./owner-send.ts";
import { makeSearch, notesOn, searchOn } from "./search.ts";
import { answerBytes, BYTES } from "./limits.ts";
import { errorOf, fail, LineFailure, lookup, readJson, requireOn, words, writePrivate } from "./shared.ts";
import { onFilmPage } from "./project-upload-offer.ts";
import { defaultTalkFlags, idOf, makeTalks, roster } from "./talks.ts";
import { approvalsHere, calendarOn, needsCount, today } from "./today.ts";
import { pushForNotification, type PushNote } from "./push.ts";
import { jotFiles, jotCount } from "./jots.ts";
import { makeInbox } from "./inbox.ts";
import type { LinePages } from "./pages/kit.ts";
import { PROTOCOL, type Ev, type Methods, type OnlineAi, type Req, type Res, type Tab } from "./protocol/messages.ts";

import { messageChanges } from "../message-changes.ts";

const dir = join(DATA, "app-line"), tabsFile = join(dir, "tabs.json");

export const removedNotice = "This phone was disconnected. Scan a new code to connect again.";
export const events = new EventEmitter();
const emit = (ev: Ev, device?: string) => events.emit("event", ev, device);
/** An event worked out for each connected phone's own session (what its app said it can show at boot). */
const emitEach = (make: (session: Session) => Ev | undefined) => events.emit("event", make);
const emitPush = (note: PushNote) => {
  if (features.on("appLine")) events.emit("push", note);
};
onNotify((note, key, confirm, pushId) => {
  if (!features.on("appLine")) return false;
  const push = pushForNotification(note, key);
  if (!push) return false;
  if (!confirm) { emitPush(push); return; }
  if (!events.listenerCount("push")) return false;
  // transport.ts permits one authenticated relay socket. Delivery to it is independent of the bell.
  return new Promise<boolean>((done) => events.emit("push", push, done, pushId || key || undefined));
});
export const homeDevices = makeDevices(dir);
const files = makeFiles(({ talk, owner, upload }) => {
  if (!journal.attached(talk, owner, upload)) fail("not-found", "That file isn't attached to this talk.");
  return uploads.file(owner, upload, "talk");
}, (area) => loadedPages?.isOn(area) ?? false);
const inbox = makeInbox(files, uploads, join(dir, "inbox-placed.json"));
export function exportFile(ref: string, signal: AbortSignal) {
  requireOn(features.on("appLine"), "Phone connections are turned off on your OS.");
  return files.export(ref, signal);
}

const directory: PhoneDirectory = config.appLine.configured ? lineDirectory() : {
  snapshot: () => localDevelopment ? { devices: homeDevices.list(), waiting: homeDevices.waiting(), mode: "local", connected: true }
    : { devices: homeDevices.list(), waiting: [], mode: "unconfigured", connected: false },
  approve: homeDevices.approve,
  refuse: homeDevices.refuse,
  close: homeDevices.close,
  issue: () => localDevelopment ? homeDevices.issue(appProduct, config.appLine.routes, config.appLine.relay) : fail("off", lineMissing),
  list: (here) => homeDevices.list(here),
  remove: (id) => {
    homeDevices.remove(id);
    events.emit("removed", id, { t: "ev", e: "removed", p: { say: removedNotice } } satisfies Ev<"removed">);
  },
};
export const phones: PhoneDirectory = {
  ...directory,
  remove: async (id) => { await directory.remove(id); online.phoneGone(id); },
  // A phone removed while this OS was away from the line: the next list of what's paired tells.
  async snapshot() {
    const known = online.knownPhones(), snap = await directory.snapshot();
    if (snap.connected) for (const id of known) if (!snap.devices.some((d) => d.id === id)) online.phoneGone(id);
    return snap;
  },
};

function ownerId() {
  const path = join(dir, "owner-id.json");
  const prior = readJson<{ osId: string } | null>(path, null);
  if (prior) return prior.osId;
  const saved = readJson<{ osId: string } | null>(join(dir, "identity.key"), null);
  if (saved) return saved.osId; // Keep voice enrollment when an installation switches to the line.
  if (!config.appLine.configured) return homeDevices.identity().osId;
  const osId = randomUUID();
  writePrivate(path, { osId });
  return osId;
}
const talks = makeTalks(dir, files, uploads, journal, emit);
const recordings = makeRecordings(dir, files, emit, async () => ownerId(), undefined, (id) => emitPush({
  category: "recordings", title: "Recording ready", body: "Open your recording.", priority: "normal", open: { kind: "rec", id },
}));
const search = makeSearch(talks, files);
// Android app updates: only what is in <OS data>/phone-app/android/, checked, as a transfer for the asking phone only.
const appUpdates = makeAppUpdates(DATA);
// The page kit and every area's phone page are loaded the first time a phone asks for one, never at start-up: every
// request comes through `handle`, which refuses while the phone line is switched off, so on an OS with the line off
// none of that code is ever loaded or run (and it is loaded then, if the line is switched on later).
let loadedPages: LinePages | null = null, loadingPages: Promise<LinePages> | null = null;
const pages = () => loadingPages ??= Promise.all([import("./pages/kit.ts"), import("./pages/index.ts"), import("../../addons/server.ts")])
  .then(async ([kit, all, addons]) => {
    const extra = (await Promise.all(addons.SERVER_ADDONS.map((addon) => addon.phonePages?.() ?? []))).flat();
    return loadedPages = kit.makePages([...all.PAGES, ...extra], files, (place) => place.id === "crew" && roster().length <= 1 ? "Talks" : place.label, (id) => {
      if (id === "jot") return { fact: kit.count(jotCount(), "jot") };
      if (id === "crew") return { fact: kit.count(roster().length, "agent") };
      if (id === "rooms") return { fact: kit.count(talks.roomCount(), "room") };
      return null;
    }, inbox);
  })
  .catch((error) => { loadingPages = null; throw error; });
export const resumeRecordings = recordings.resume;
export const browserRecordings = { list: recordings.browserList, get: recordings.browserGet, audio: recordings.browserAudio, retry: recordings.browserRetry };

export type Session = {
  // Set by socket.ts from the authenticated envelope. Request bodies never select the actor.
  readonly device: string;
  route: Methods["boot"]["r"]["route"];
  signal: AbortSignal;
  booted: boolean;
  platform?: Methods["boot"]["p"]["platform"];
  seen: Map<string, string>;
  /** What the app said it can show at boot (e.g. "secret-card"); one Set per phone's session, kept across its requests. */
  features: Set<string>;
  /** The online AI list this phone was last told (`OnlineAi.rev`), for an app that asked for it. */
  aiRev?: string;
};
export function sessionFor(device: string, route: Session["route"], signal: AbortSignal): Session {
  // A phone's session ending (the line cancels it or hangs up): an app update offer or part still being worked out
  // for that phone isn't handed over (app-update.ts).
  signal.addEventListener("abort", () => appUpdates.ended(device), { once: true });
  return { device, route, signal, booted: false, seen: new Map(), features: new Set() };
}
type Boot = Omit<Methods["boot"]["r"], "osState"> & { libraryUploadKeyed?: true; onlineAi?: OnlineAi };
type InternalResponse = Res<Exclude<keyof Methods, "boot">> | { t: "res"; id: string; ok: true; r: Boot };

// The common gate for protocol methods, chunks, cursors, downloads and Library filing.
function canUse(session: Session, booted = true) {
  session.signal.throwIfAborted();
  requireOn(features.on("appLine"), "Phone connections are turned off on your OS.");
  if (!config.appLine.configured && !homeDevices.has(session.device)) {
    if (homeDevices.waiting().some((item) => item.id === session.device)) fail("not-paired", "Wait for the owner to approve this phone.");
    fail("removed", removedNotice);
  }
  if (booted && !session.booted) fail("not-paired", "Connect to your OS first.");
}

const hasMessages = (s?:Session) => !!s?.features.has("messages") && features.on("messages") && people.authOn();
const hasMessagesLive = (s?: Session) => hasMessages(s) && !!s?.features.has("messages-live");

// A live voice call from the phone: the web button's own rules (Crew on, the owner's sign-in on, Live Voice on with a key).
const canLiveCall = (s?: Session) => !!s?.features.has("live-call") && features.on("crew") && people.authOn() && liveVoice.canCall();
const liveCalls = makeLiveCalls(
  { precheck: agent => liveVoice.precheckUpgrade(agent), settled: liveVoice.settled, attach: (client, agent, call) => liveVoice.attachClient(client, agent, { ...call, phone: true }) },
  (device, p) => emit({ t: "ev", e: "call.event", p }, device),
);

messageChanges.on("changed", (revision: number) => {
  const messageEvent = (session: Session) => {
    if (!hasMessagesLive(session)) return;
    try { canUse(session); } catch { return; }
    return { t: "ev", e: "messages.changed", p: { revision } } satisfies Ev<"messages.changed">;
  };
  for (const listener of events.rawListeners("event")) {
    try { listener.call(events, messageEvent); }
    catch { console.error("[app line] A Messages change could not be sent."); }
  }
});

function available(session?:Session): Boot["has"] {
  const has: Boot["has"] = ["recordings", "recordingTitle", "recordingRetry", "recordingRedo", "multiQuestion", "push", "appUpdate", "forwardedShare"];
  if (features.on("finance")) has.push("financeImport");
  if (summariesEnabled()) has.push("recordingSummaries");
  if (features.on("crew")) {
    has.push("crew", "groups");
    if (people.authOn()) has.push("secretCard"); // (the web routes' rule: secrets only with the owner sign-in on)
    if (roster().length) has.push("agentCards");
    if (suggestionsEnabled()) has.push("suggest");
  }
  if (features.on("rooms")) has.push("rooms");
  if (features.on("crewSearch")) has.push("allTalks");
  if (approvalsHere()) has.push("approvals");
  if (calendarOn()) has.push("calendar");
  if (features.on("jot")) has.push("jot");
  if (features.on("files")) has.push("files");
  if (speech.speechOn() && features.on("crew")) has.push("voices");
  if (phoneWhisper) has.push("hear");
  if (searchOn()) has.push("search");
  if (notesOn()) has.push("notes");
  if (hasMessages(session)) has.push("messages");
  if (hasMessages(session) && session?.features.has("messages-albums")) has.push("messagesAlbums");
  if (hasMessages(session) && session?.features.has("messages-undo")) has.push("messagesUndo");
  if (hasMessagesLive(session)) has.push("messagesLive");
  if (hasMessages(session) && session?.features.has("messages-text-status")) has.push("messagesTextStatus");
  if (inbox.on()) has.push("inbox");
  if (canLiveCall(session)) has.push("liveCall", "callAsks");
  return has;
}

let aiWatch: NodeJS.Timeout | undefined;
/** The online AI companies this OS is set to use, for one phone's session (online-ai.ts). */
async function aiFor(session: Session): Promise<OnlineAi> {
  const { onlineAi } = await import("./online-ai.ts");
  // (with Crew off too: a phone on its own line reaches the agents through Hermes, whatever this OS shows)
  const who = roster().map(({ id, name }) => ({ id, name: redact(name),
    voice: speech.speechOn() && features.on("crew") ? speech.pickOf(voicePerson(id))?.voice ?? (config.speech.voice || null) : null }));
  return onlineAi(who, features.on("files"), canLiveCall(session) ? liveVoice.getStatus().provider : undefined, config.instance.owner);
}
/** Tells each phone that was told a list once it is another one. */
async function tellAi() {
  const told: Session[] = [];
  emitEach((s) => { if (s.aiRev !== undefined) told.push(s); return undefined; });
  for (const session of told) {
    const list = await aiFor(session).catch(() => null);
    if (!list || session.aiRev === undefined || list.rev === session.aiRev || session.signal.aborted) continue;
    session.aiRev = list.rev;
    emit({ t: "ev", e: "ai.changed", p: { onlineAi: list } }, session.device);
  }
}

async function boot(p: Methods["boot"]["p"], session: Session): Promise<Boot> {
  if (typeof p.protocol !== "number" || !Number.isInteger(p.protocol)) fail("failed", "Reconnect to your OS and try again.");
  if (p.protocol < PROTOCOL) fail("update-app", "Update the app to connect.");
  if (p.protocol > PROTOCOL) fail("update-os", "Update your OS to connect.");
  if (p.platform !== "ios" && p.platform !== "android" && p.platform !== "mac") fail("failed", "Open the Baselyn app to connect.");
  const osId = config.appLine.configured ? ownerId() : homeDevices.identity().osId;
  recordings.resume();
  const os = { id: osId, name: appProduct, owner: config.instance.owner };
  session.features.clear();
  if (Array.isArray(p.features)) for (const f of p.features.slice(0, 64)) if (typeof f === "string" && f.length <= 40) session.features.add(f);
  const counts = { needs: needsCount(), ...(secretCard(session) ? { secrets: secretAsks.waitingCards().length } : {}) };
  const result = { protocol: PROTOCOL, os, agents: agents(files, session.device), theme: { ...theme(), studio: (await import("../skin-studio.ts")).phoneDefault() }, has: available(session), today: counts, route: session.route };
  // A phone that boots is starting over: an app update it was offered before is not pulled any more.
  appUpdates.startOver(session.device);
  // Nor does a call go on to an app that may not be able to show it: the call was its last session's.
  liveCalls.left(session.device);
  session.platform = p.platform;
  session.booted = true;
  // (the line boots for a phone that's away, to file what it sent before: that says nothing of what its app can do)
  if (p.app !== "line") online.phoneSays(session.device, p.platform, session.features);
  session.aiRev = undefined;
  const onlineAi = session.features.has("online-ai") ? await aiFor(session) : undefined;
  if (onlineAi) {
    session.aiRev = onlineAi.rev;
    // Its models, voices and settings can change with the phone on the line: it hears within seconds, before it has
    // anything new to send, and asks its owner about a company they haven't seen.
    aiWatch ??= setInterval(() => void tellAi(), 5_000).unref();
  }
  return { ...result, ...(onlineAi && { onlineAi }), libraryUploadKeyed: config.appLine.configured ? true : undefined };
}

// The Inbox is a slot only for an app that can show it (it said "inbox" at boot); an older app on the same OS never gets it.
async function tabs(s?: Session) {
  const all = new Set(["today", "os", ...(await pages()).ids(), ...(hasMessages(s)?["messages"]:[]), ...(inbox.on() && s?.features.has("inbox") ? ["inbox"] : [])]);
  const base: Tab[] = [{ kind: "agent" }, { kind: "area", area: "crew" }, { kind: "record" }, { kind: "area", area: "today" }, { kind: "area", area: "os" }];
  return readJson<Tab[]>(tabsFile, base).filter((slot) => slot.kind !== "area" || all.has(slot.area));
}
async function saveTabs(input: unknown) {
  const all = new Set(["today", "os", ...(await pages()).ids(), ...(features.on("messages")?["messages"]:[]), ...(inbox.on() ? ["inbox"] : [])]);
  if (!Array.isArray(input) || !input.length || input.length > 5 || input.some((tab) =>
    !tab || (tab.kind !== "record" && tab.kind !== "agent" && (tab.kind !== "area" || !all.has(tab.area))))) fail("failed", "Choose up to five tabs from the areas on your OS.");
  const clean = input.map((tab): Tab => tab.kind === "area" ? { kind: "area", area: tab.area } : { kind: tab.kind });
  writePrivate(tabsFile, clean);
  return {};
}

// ---- Finance from the phone: the money exports, behind the same PIN as the Finance tab ----
// Only the owner's phones are here: a phone is paired only by the owner's own Approve in Settings → Phones (no agent key,
// family or team sign-in can), and the socket takes only the line's private key. There is no other kind of device.
const FINANCE_MAX_BYTES = 20 * 1024 * 1024, FINANCE_FILES = 3;
const FINANCE_MIMES = new Set(["text/csv", "text/plain", "application/vnd.ms-excel", "application/octet-stream", "application/csv",
  "text/comma-separated-values"]);
const financeOff = "Finance is turned off on your OS.";
let importing = false; // one money import at a time: a doubled Import tap never runs twice side by side
function financeUpload(p: Methods["upload.begin"]["p"]) {
  requireOn(features.on("finance"), financeOff);
  if (typeof p.name !== "string" || !/\.csv$/i.test(p.name.trim())) fail("failed", "Choose a CSV file. The money exports end in .csv.");
  const mime = typeof p.mime === "string" ? p.mime.split(";")[0].trim().toLowerCase() : "";
  if (!FINANCE_MIMES.has(mime)) fail("failed", "Choose a CSV file. The money exports end in .csv.");
  if (!Number.isSafeInteger(p.size) || p.size > FINANCE_MAX_BYTES) fail("too-big", "Each money file can be up to 20 MB.");
}
function financePin(pin: unknown) {
  if (!financeLock.isSet()) return;
  try {
    // A lock file that can't be read is locked, PIN or not: "Finance's lock can't be read on your OS. Check it on the OS."
    financeLock.readable();
    if (pin === undefined || pin === "") fail("failed", "Enter your Finance PIN.");
    financeLock.check(pin);
  } catch (error) {
    // The lock's own words: "That's not it. 4 tries left." or "Too many wrong tries. Wait 15 minutes." Never the PIN.
    if (error instanceof financeLock.LockError) fail(error.status === 429 ? "busy" : "failed", error.message);
    throw error;
  }
}
async function financeImport(p: Methods["finance.import"]["p"], session: Session): Promise<Methods["finance.import"]["r"]> {
  requireOn(features.on("finance"), financeOff);
  financePin(p.pin);
  if (typeof p.commit !== "boolean") fail("failed", "Choose whether to import or just look first.");
  const ids = p.files;
  if (!Array.isArray(ids) || !ids.length || ids.length > FINANCE_FILES || ids.some((id) => typeof id !== "string") || new Set(ids).size !== ids.length)
    fail("failed", "Choose one to three money files.");
  if (importing) fail("busy", "Another money import is running. Try again in a moment.");
  importing = true;
  try {
    const finance = await import("../finance.ts");
    const cleanUp = () => {
      for (const id of ids) {
        try { uploads.discard(session.device, id, "finance"); }
        catch (error) { if (!(error instanceof LineFailure)) console.warn("[app-line] Could not remove an imported money file."); }
      }
    };
    // A commit this phone already made with these files (it lost the answer): that import's own summary, once.
    const receipt = p.commit ? createHash("sha256").update(JSON.stringify([session.device, [...ids].sort()])).digest("hex") : undefined;
    const done = receipt ? finance.importReceipt(receipt) : null;
    if (done) { cleanUp(); return { summary: done }; }
    // Files are read the way the Finance tab's browser reads them: UTF-8, a leading byte-order mark dropped. Bytes
    // that aren't UTF-8 (a Windows export: "Café" as one byte) are turned away rather than read in as "Caf�".
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const files = ids.map((id) => {
      const file = uploads.file(session.device, id, "finance");
      if (statSync(file.abs).size > FINANCE_MAX_BYTES) fail("too-big", "Each money file can be up to 20 MB.");
      let text: string;
      try { text = decoder.decode(readFileSync(file.abs)); }
      catch (error) {
        if (!(error instanceof TypeError)) throw error;
        fail("failed", `“${file.name}” isn't UTF-8 text. Export the file again as UTF-8 and try again.`);
      }
      return { name: file.name, text };
    });
    session.signal.throwIfAborted();
    let summary: Methods["finance.import"]["r"]["summary"];
    try { summary = finance.importCsv(files, p.commit, receipt); }
    catch (error) {
      if (error instanceof LineFailure) throw error;
      if (error instanceof finance.ImportProblem) fail("failed", error.message);
      console.error("[app-line] A money import from a phone didn't finish.");
      fail("failed", "The import didn't finish. Nothing was changed. Try again, or import on your OS.");
    }
    if (p.commit) cleanUp();
    return { summary };
  } finally { importing = false; }
}

const agent = (profile: string) => lookup(roster().find((item) => item.id === profile), "That agent isn't on this OS.");
export async function sendOwnerMessage(input: Parameters<typeof sayAsOwner>[0], signal?: AbortSignal) {
  requireOn(features.on("appLine"), "Phone connections are turned off on your OS.");
  talks.check();
  agent(input?.agent);
  return sayAsOwner(input, signal);
}

async function handoff(profile: string, text: string, key: string, signal: AbortSignal) {
  talks.check();
  signal.throwIfAborted();
  if (config.appLine.configured) { await sendOwnerMessage({ agent: profile, text, key }, signal); return; }
  const talk = await talks.create(profile);
  await talks.reply(talk, text);
}

async function discuss(p: Methods["rec.discuss"]["p"], session: Session): Promise<Methods["rec.discuss"]["r"]> {
  talks.check();
  const profile = p.agent === undefined ? lookup(roster()[0], "There isn't an agent on this OS yet.") : agent(p.agent);
  const { title, text, file } = recordings.discussion(session.device, p.recording);
  const key = "rec-discuss-" + createHash("sha256").update(JSON.stringify([session.device, p.recording, profile.id, file])).digest("hex");
  session.signal.throwIfAborted();
  if (config.appLine.configured) {
    const ref = key + ".md";
    const receipt = await sayAsOwner({ agent: profile.id, text, key, files: [ref] }, session.signal,
      { ref, prepare: (signal) => files.exportRecording(file, signal) });
    const updated = new Date().toISOString();
    // The line's owner-send receipt supplies the ID. The line owns the conversation and its live state.
    return { talk: { id: receipt.talk, agent: profile.id, title: "New talk", updated, lastLine: text,
      ...defaultTalkFlags(updated), source: { id: "os", label: "OS" }, pinned: false, canReply: true, project: null } };
  }
  requireOn(features.on("files"));
  const data = Buffer.from(file);
  const { transfer } = uploads.begin(session.device, { for: "talk", name: "Recording notes and transcript.md", mime: "text/markdown", size: data.length });
  for (let at = 0, seq = 0; at < data.length; at += CHUNK, seq++) uploads.chunk(session.device, transfer, seq, data.subarray(at, at + CHUNK));
  uploads.finish(session.device, transfer);
  const talk = await talks.create(profile.id, title);
  session.signal.throwIfAborted();
  await talks.say(session.device, { talk: talk.id, text, key: randomUUID(), files: [transfer] });
  return { talk };
}

type Payload<M extends keyof Methods> = Methods[M]["p"];
type Result<M extends keyof Methods> = M extends "boot" ? Boot : Methods[M]["r"];
type Handlers = { [M in keyof Methods]: (p: Payload<M>, session: Session, requestId: string) => Result<M> | Promise<Result<M>> };

const noDesk = () => fail("off", "The business line isn't available on this OS.");
const linePush = () => fail("off", "Manage phone notifications through the phone line.");
const voiceGate = () => requireOn(speech.speechOn() && features.on("crew"), "Voice playback isn't set up on your OS.");
let readingAloud = 0;
// Today's counts, per phone: secret cards are counted only for an app that said at boot it can show one.
const readToday = () => {
  const needs = needsCount(), secrets = features.on("crew") && people.authOn() ? secretAsks.waitingCards().length : null;
  emitEach((s) => ({ t: "ev", e: "today.changed", p: { needs, ...(secrets !== null && secretCard(s) ? { secrets } : {}) } }));
};
approvals.onNewPending((a) => { if (!approvals.fromChat(a) && features.on("appLine") && features.on("approvals")) readToday(); });
chatApprovals.onChange(() => { if (features.on("appLine") && features.on("crew")) readToday(); }); // asked in a chat, answered, or over
onAskChanged(() => { if (features.on("appLine") && features.on("crew")) readToday(); });
secretAsks.onSecretsChanged(() => { if (features.on("appLine") && features.on("crew")) readToday(); });
// The secret card (server/secret-asks.ts, docs/SECRET-CARD.md): only for an app that said at boot it can show one, and
// only while the owner sign-in is on (the web routes refuse a value without it, and so does this).
const secretCard = (s: Session) => features.on("crew") && people.authOn() && s.features.has("secret-card");
async function giveSecret(p: Methods["secrets.give"]["p"], s: Session): Promise<Methods["secrets.give"]["r"]> {
  requireOn(features.on("crew"), "Crew is turned off on your OS.");
  if (!people.authOn()) fail("off", secretAsks.SIGN_IN_FIRST);
  if (!secretCard(s)) fail("update-app", "Update the app to hand over a secret.");
  const input: Record<string, unknown> = p && typeof p === "object" ? { ...p } : {};
  if (typeof input.id === "string") { input.id = input.id.replace(/^secret:/, ""); delete input.token; }
  // an owner-started one names the phone's talk ("h:<agent>:<chat>"): the note goes to that chat, and only when the talk
  // is that agent's own chat (a room or another agent's talk is no chat to send it to)
  else if (typeof input.talk === "string") {
    const own = typeof input.agent === "string" ? idOf(input.agent, "") : null;
    input.talk = own && input.talk.startsWith(own) && input.talk.length > own.length ? input.talk.slice(own.length) : undefined;
  }
  try {
    // (the note to the agent goes from the OS itself, into the chat the request came from: nothing to hand off here)
    const done = await secretAsks.give(input);
    return { state: "saved", say: done.say, id: `secret:${done.id}` };
  } catch (error) {
    // the same checks and words as the web card; nothing of the value is in any of them. (Ids as the Need has them.)
    if (!(error instanceof ContentError)) throw error;
    const id = typeof error.extra?.id === "string" ? `secret:${error.extra.id}` : undefined;
    if (error.extra?.taken) return { state: "taken", say: error.message, ...(id ? { id } : {}), replaceable: error.extra.replaceable !== false };
    if (typeof error.extra?.replaces === "string") return { state: "replaces", say: error.message, ...(id ? { id } : {}) };
    // something may have been done (filed, or a hook that couldn't say): never "nothing was sent"; retry with this id
    if (id) return { state: "retry", say: error.message, id };
    fail(error.code === 404 ? "not-found" : "failed", error.message);
  }
}
const handlers: Handlers = {
  boot,
  "agents.card": async (p, s) => {
    requireOn(features.on("crew"), "Crew is turned off on your OS.");
    const who = agent(p.agent);
    const card = agentCard(who, files, s.device);
    const brain = await talkBrain(card.brain, who, (id) => modelOf(id)?.name ?? null, p, s.device, s.signal);
    const picked = s.aiRev !== undefined && p.talk ? brain?.models.find((m) => m.on)?.id : undefined;
    const ai = picked ? (await import("./online-ai.ts")).talkAi({ id: who.id, name: redact(who.name) }, picked, features.on("files"), config.instance.owner) : undefined;
    return { card: { ...card, brain: brain && ai ? { ...brain, ai } : brain } };
  },
  // Asked right before something is sent to a talk: who gets it as it is set now. Never a guess: when the line can't say
  // what the talk runs on, this fails, and the phone waits and asks again.
  "agents.ai": async (p, s) => {
    if (typeof p.talk !== "string" || !p.talk || p.talk.length > 512) fail("failed", "Open that conversation and try again.");
    // (a room's agents run as they are set up, and the list the phone has names them all)
    if (p.talk.startsWith("room:")) return { companies: [] };
    const who = agent(p.agent ?? "");
    const runs = await talkRuns({ agent: who.id, talk: p.talk, device: s.device }, s.signal);
    return { companies: (await import("./online-ai.ts")).chatAi({ id: who.id, name: redact(who.name) },
      runs.model ? { provider: runs.provider!, model: runs.model } : null, features.on("files"), config.instance.owner) };
  },
  "talks.steps": () => fail("off", "Step-by-step details aren't available for this conversation."),
  // Queued messages, steering and side-talks belong to the phone line; this OS does not offer them (not in `has`).
  "talks.queue.cancel": () => fail("off", "Queued messages aren't available on this OS."),
  "talks.queue.steer": () => fail("off", "Queued messages aren't available on this OS."),
  "talks.fork": () => fail("off", "Side talks aren't available on this OS."),
  "talks.list": (p) => { talks.check(); return talks.list(p); },
  "talks.groups": () => { talks.check(); return talks.groups(); },
  "talks.file": (p) => { talks.check(); return talks.file(p); },
  "talks.read": (p) => { talks.check(); return talks.read(p); },
  "talks.readAll": () => fail("off", "Mark all as read through the phone line."),
  "talks.unread": (p) => { talks.check(); return talks.unread(p); },
  "talks.snooze": (p) => { talks.check(); return talks.snooze(p); },
  "talks.settle": (p) => { talks.check(); return talks.settle(p); },
  "talks.continue": (p) => { talks.check(); return talks.continue(p); },
  suggest: (p, s) => features.on("crew") ? talks.suggest(p, s.signal) : { text: null },
  "browser.watch": () => fail("off", "The agent's browser isn't available on this phone."),
  "talks.open": (p, s) => { talks.check(); return talks.open(p, s.device); },
  "talks.new": async (p) => { talks.check(); return { talk: await talks.create(p.agent, p.title) }; },
  "talks.say": (p, s) => { talks.check(); return talks.say(s.device, p); },
  // Pure formatting for the paired phone line, which owns its talk journal and file handles.
  "talks.formatForward": (p) => {
    const source = readForwarded(p?.forwarded);
    if (!source || typeof p.text !== "string" || !Array.isArray(p.files) || p.files.length > 5
      || p.files.some((file) => !file || typeof file.name !== "string"))
      fail("failed", "Open the share and try sending it again.");
    return { input: forwardInput(source.note ?? "", p.text, source, p.files.map(({ name }) => ({ name }))) };
  },
  "talks.stop": async (p) => { talks.check(); await talks.stop(p.talk); return {}; },
  "talks.files": async (p, s) => { talks.check(); requireOn(features.on("files")); return { files: await talks.files(p.talk, s.device) }; },
  "upload.begin": (p, s) => {
    if (config.appLine.configured && (p.for === "talk" || p.for === "text")) fail("off", "Send this file through the phone line.");
    if (p.for === "talk") requireOn(features.on("files") && features.on("crew"));
    if (p.for === "text") talks.check();
    if (p.for === "hear") requireOn(phoneWhisper, "Voice typing isn't set up on your OS.");
    if (p.for === "voice") requireOn(config.appLine.transcript, "Voice recognition isn't set up on your OS.");
    if (p.for === "finance") financeUpload(p);
    if (p.for === "project") requireOn(features.on("files") && (features.on("projects") && process.platform === "linux" || features.on("content") && onFilmPage(s.device)), "Project uploads aren't available on this OS.");
    if (p.for === "inbox") requireOn(inbox.on(), "The Inbox isn't set up on your OS.");
    return uploads.begin(s.device, p);
  },
  "files.open": (p, s) => files.open(p.ref, s.device, s.signal),
  search: (p, s) => search(p, s.device, s.signal),
  "today.get": async (p, s) => {
    const got = await today.get(p, s.seen, s.signal);
    return secretCard(s) ? { ...got, needs: [...got.needs, ...secretAsks.needs()] } : got;
  },
  "skin.design": async (p,s) => {
    canUse(s);
    const {designSkin} = await import("../skin-studio.ts");
    try { return {skin:await designSkin(p.prompt)}; }
    catch { return fail("failed","Your OS couldn't suggest a skin."); }
  },
  "messages.call": async(p,s)=>{
    requireOn(hasMessages(s),"Turn on Messages in your OS first.");
    if (/\/undo(?:\?|$)/.test(p.path)) requireOn(s.features.has("messages-undo"));
    if (/\/album(?:\?|$)/.test(p.path)) requireOn(s.features.has("messages-albums"));
    const {phoneMessages}=await import("../messages.ts");
    canUse(s);
    requireOn(hasMessages(s));
    try { return await phoneMessages(p,s.signal,s.device,s.features.has("messages-cover")); }
    catch (e) {
      if (e instanceof ContentError) fail(e.code === 404 && p.path.endsWith("/text-result") ? "not-found" : "failed", e.message);
      throw e;
    }
  },
  "secrets.give": giveSecret,
  "needs.answer": async (p, s) => {
    const result = await today.answer(p, s.seen, (profile, text, key) => handoff(profile, text, key, s.signal), s.signal);
    if (p.id.startsWith("approval:")) readToday(); // ask mutations already announce themselves
    return result;
  },
  "dontForget.tick": (p, s) => { const result = today.tick(p, s.device, true); readToday(); return result; },
  "jot.list": (p, s, id) => today.jotList(p, s.device, id, jotFiles(files, s.device)),
  "jot.add": (p, s) => { const result = today.jotAdd(p, s.device); readToday(); return result; },
  "jot.tick": (p, s) => { const result = today.tick(p, s.device); readToday(); return result; },
  // The Inbox is listed for an app that can show it (it said "inbox" at boot): an older app would open it as a page.
  // Its icon comes from the pages' one table, here inside the gated load (inbox.ts loads with the line, the pages don't).
  "os.areas": async (_, s) => {
    const line = await pages(), got = await line.areas();
    if(hasMessages(s)) {
      const {overview}=await import("../messages.ts");
      if(hasMessages(s)){
        const count=overview().people.reduce((n,l)=>n+l.unread+Number(l.state==="asked"),0);
        got.areas.push({id:"messages",name:"Messages",open:"screen",screen:"messages",group:"Work",
          note:"Private conversations and shared projects",alert:count>0,count,locked:false,
          ...(count?{fact:count+" waiting"}:{})});
      }
    }
    if (!inbox.on() || !s.features.has("inbox")) return got;
    const icon = line.icon("inbox");
    return { ...got, areas: [...got.areas, { ...inbox.area(), ...(icon ? { icon } : {}) }] };
  },
  "os.page": async (p, s) => (await pages()).open(p, s.device, s.signal, s.platform),
  "tabs.get": async (_, s) => ({ tabs: await tabs(s) }),
  "tabs.set": (p) => saveTabs(p.tabs),
  "rec.begin": ({ device, ...p }, s) => {
    if (device !== s.device) fail("not-paired", "Start the recording again on this phone.");
    return recordings.begin(s.device, p);
  },
  "rec.mark": (p, s) => recordings.mark(s.device, p),
  "rec.part": (p, s) => recordings.part(s.device, p),
  "rec.end": (p, s) => recordings.end(s.device, p),
  "rec.list": (p, s) => recordings.list(s.device, p),
  "rec.get": (p, s) => recordings.get(s.device, p.recording),
  "rec.thoughts": (p, s) => recordings.thoughts(s.device, p),
  "rec.rewrite": (p, s) => recordings.rewrite(s.device, p.recording),
  "rec.discuss": discuss,
  "rec.name": (p, s) => recordings.name(s.device, p),
  "rec.title": (p, s) => recordings.title(s.device, p),
  "rec.fix": (p, s) => recordings.fix(s.device, p),
  "rec.merge": (p, s) => recordings.merge(s.device, p),
  "rec.retry": (p, s) => recordings.retry(s.device, p.recording, { redo: p.redo === true, source: p.source }),
  "finance.locked": () => { requireOn(features.on("finance"), financeOff); return { locked: financeLock.isSet() }; },
  "finance.import": financeImport,
  "inbox.list": (_, s) => { requireOn(inbox.on(), "The Inbox isn't set up on your OS."); return inbox.list(s.device); },
  "inbox.add": (p, s) => { requireOn(inbox.on(), "The Inbox isn't set up on your OS."); return inbox.add(p, s.device); },
  "inbox.done": (p) => { requireOn(inbox.on(), "The Inbox isn't set up on your OS."); return inbox.done(p); },
  "inbox.back": (p) => { requireOn(inbox.on(), "The Inbox isn't set up on your OS."); return inbox.back(p); },
  "rec.myVoice": async (p, s) => {
    requireOn(config.appLine.transcript, "Voice recognition isn't set up on your OS.");
    const file = uploads.file(s.device, p.transfer, "voice");
    audioFormat(file.abs);
    const result = await enrollVoice(file.abs, ownerId(), s.signal);
    s.signal.throwIfAborted();
    try { uploads.discard(s.device, p.transfer, "voice"); }
    catch { console.warn("[app-line] Could not remove a used voice sample."); }
    return result;
  },
  "rec.send": (p, s) => {
    return recordings.send(s.device, p, (text) => {
      const profile = lookup(roster()[0], "There isn't an agent on this OS yet.").id;
      const key = "rec-" + createHash("sha256").update(JSON.stringify([p.recording, profile, text])).digest("hex");
      return handoff(profile, text, key, s.signal);
    });
  },
  "voices.list": async (_, s) => {
    voiceGate();
    const status = await speech.status(voicePerson(roster()[0]?.id ?? ""), s.signal);
    const picks = roster().map(({ id }) => ({ agent: id, voice: speech.pickOf(voicePerson(id))?.voice ?? (config.speech.voice || null) }));
    return { picks, voices: status.voices.map((voice) => ({ id: voice.id, name: redact(voice.name), sounds: voice.engine === "xai" ? "xAI" : redact([voice.accent, voice.gender].filter(Boolean).join(", ")), yours: voice.id === status.voice })) };
  },
  "voices.use": async (p, s) => { voiceGate(); await speech.setPick(voicePerson(agent(p.agent).id), { voice: p.voice }, s.signal); await tellAi(); return {}; },
  speak: async (p, s) => {
    voiceGate();
    const profile = agent(p.agent);
    const who = voicePerson(profile.id);
    const local = Object.hasOwn(p, "privateHeart");
    if (local && (Object.hasOwn(p, "text") || profile.id !== roster()[0]?.id ||
        !["default", "mira"].includes(profile.id) || profile.name.trim().toLowerCase() !== "mira")) {
      fail("failed", config.instance.stock ? "Open your private Mira chat." : "Private Heart playback isn't available for this chat.");
    }
    const guarded = Object.hasOwn(p, "replyText");
    if (guarded && (local || Object.hasOwn(p, "text"))) fail("failed", "Choose one reply.");
    const part = words(local ? p.privateHeart : guarded ? p.replyText : p.text, local ? 1800 : guarded ? 600 : 20_000, "Use a shorter reply to read aloud.");
    const text = words(speakable(part) || part, speech.MAX_CHARS, "Read this reply in smaller pieces.");
    if ([part, text].some(t => holdsSecretLine(t) || holdsPrivateReplyLine(t))) fail("failed", "This reply can’t be read aloud.");
    if (readingAloud >= 4) fail("busy", "Wait for another clip to finish reading aloud.");
    readingAloud++;
    try {
      if (local) {
        const audio = await speech.privateHeart(text, s.signal);
        s.signal.throwIfAborted();
        // The app's bounded readText transfer goes over the paired line in memory, never to the media cache.
        const payload = Buffer.from(audio.toString("base64"), "ascii");
        const transfer = files.download(s.device, () => payload, payload.length, Date.now() + 30_000,
          () => speech.speechOn() && features.on("crew"));
        // The download table evicts lazily. Let go of the audio even on an idle, disconnected line.
        setTimeout(() => payload.fill(0), 30_000).unref();
        return { transfer, mime: "audio/mpeg", voice: "af_heart" as const, encoding: "base64" as const, bytes: audio.length };
      }
      // A different phone may have changed this agent's voice since boot. A stale
      // choice must not silently switch where words go, even halfway through a reply.
      const saved = speech.pickOf(who)?.voice ?? (config.speech.voice || null);
      if (guarded && (!("expectedVoice" in p) || p.expectedVoice !== saved)) {
        fail("failed", "The saved voice changed. Check the voice in Settings.");
      }
      const deadline = AbortSignal.any([s.signal, AbortSignal.timeout(60_000)]);
      const { audio, voice, fallback } = await speech.speak(who, { text }, deadline, 4 * 1024 * 1024);
      deadline.throwIfAborted();
      const transfer = files.download(s.device, () => audio, audio.length, Date.now() + 60_000,
        () => speech.speechOn() && features.on("crew"));
      setTimeout(() => audio.fill(0), 60_000).unref();
      // Report the path that produced this clip, including a home fallback from xAI.
      const readBy = voice.startsWith("xai_") ? "xai" as const : "os" as const;
      return { transfer, mime: "audio/mpeg", ...(guarded && { readBy }), fallback: !!fallback || (!!saved && !!voice && voice !== saved) };
    } finally { readingAloud--; }
  },
  hear: async (p, s) => {
    requireOn(phoneWhisper, "Voice typing isn't set up on your OS.");
    const file = uploads.file(s.device, p.transfer, "hear");
    // Only a completed dictation belonging to this phone reaches this point.
    // A retry uploads a fresh copy. Do not retain this one if recognition fails.
    try {
      audioFormat(file.abs);
      // (The phone's line waits 65 s for the answer, and cleaning the words up takes up to 6.)
      const { text } = await typeSpoken(file.abs, 58_000, s.signal);
      s.signal.throwIfAborted();
      return { text: redact(text) };
    } finally {
      try { uploads.discard(s.device, p.transfer, "hear"); }
      catch { console.warn("[app-line] Could not remove a used voice clip."); }
    }
  },
  "call.start": (p, s) => {
    requireOn(canLiveCall(s), "Turn on Live Voice in your OS settings first.");
    return liveCalls.start(s.device, p, s.signal, () => canLiveCall(s));
  },
  "call.send": (p, s) => liveCalls.send(s.device, p),
  "call.end": (p, s) => liveCalls.end(s.device, p),
  "devices.list": async (_, s) => ({ devices: await phones.list(s.device) }),
  "devices.remove": async (p) => { await phones.remove(p.id); return {}; },
  "desk.get": noDesk, "desk.takeCalls": noDesk, "desk.calls": noDesk,
  "desk.texts": noDesk, "desk.thread": noDesk, "desk.text": noDesk,
  "push.register": linePush, "push.unregister": linePush, "push.prefs.get": linePush, "push.prefs.set": linePush, "push.test": linePush,
  "app.update": (p, s) => appUpdates.offer(p, s),
};

// The calls that answer from the agents' chats, their unread counts or their chains (talks.ts, search.ts). The pages ask
// for theirs themselves.
const CHATS = new Set<string>(["talks.list", "talks.groups", "talks.file", "talks.read", "talks.unread", "talks.snooze", "talks.settle", "talks.continue",
  "talks.open", "talks.new", "talks.say", "talks.stop", "talks.files", "suggest", "search"]);
export async function handle(session: Session, req: Req): Promise<InternalResponse> {
  const id = typeof req?.id === "string" ? req.id.slice(0, 180) : "";
  try {
    if (req?.t !== "req" || !id || id !== req.id || !req.p || typeof req.p !== "object" || Array.isArray(req.p))
      fail("failed", "Reconnect and try that again.");
    canUse(session, req.m !== "boot");
    if (!Object.hasOwn(handlers, req.m)) fail("off", "This isn't available on your OS.");
    // Formatting returns words only. Conversation reads and sends remain on the configured phone line.
    if (config.appLine.configured && req.m.startsWith("talks.") && req.m !== "talks.formatForward") {
      const p = req.p as { source?: string; roomsOnly?: boolean; talk?: string };
      const list = req.m === "talks.list" && p.source === "os" && p.roomsOnly === true;
      const room = (req.m === "talks.open" || req.m === "talks.files") && typeof p.talk === "string" && p.talk.startsWith("room:");
      if (!list && !room) fail("off", "Open this conversation on the phone line.");
    }
    if (config.appLine.configured && req.m.startsWith("devices.")) fail("off", "Manage connected phones in Settings.");
    if (!config.appLine.configured) homeDevices.touch(session.device);
    // The transport has already authenticated the caller. Validate method-specific values in the handler.
    const dispatch = handlers[req.m] as (p: Req["p"], session: Session, requestId: string) => Promise<InternalResponseSuccess> | InternalResponseSuccess;
    if (features.on("crew") && CHATS.has(req.m)) await chatMarks.settle(); // (as they are now, or as last read: chat-marks.ts)
    const result = await dispatch(req.p, session, id);
    if (req.m !== "devices.remove") canUse(session, false);
    // Every answer is weighed here, as it will be sent, before it leaves: the line service refuses one over 500,000
    // bytes, and the phone would only see that something went wrong. (Each call keeps its own answer inside this by
    // sending less; this is the one place that makes sure.)
    if (answerBytes(session.device, id, result) > BYTES.answer) fail("too-big", "That is too much to send at once. Open it on your OS.");
    return { t: "res", id, ok: true, r: result };
  } catch (error) {
    return { t: "res", id, ok: false, error: errorOf(error) };
  }
}
type InternalResponseSuccess = Extract<InternalResponse, { ok: true }>["r"];

// Only Messages can mint a slot. Never resolve these as a recording or a normal upload.
async function albumSpool(s: Session, transfer: string, action: "chunk" | "offset" | "finish", seq?: number, bytes?: Buffer) {
  const { albumTransfer } = await import("../messages.ts");
  canUse(s);
  requireOn(hasMessages(s) && s.features.has("messages-albums"));
  try {
    return albumTransfer("phone:" + s.device, transfer, action, seq, bytes);
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    if (code === 507 || code === "EDQUOT" || code === "ENOSPC")
      fail("too-big", "There isn’t enough room in Messages.");
    throw error;
  }
}
export async function pushChunk(session: Session, transfer: string, seq: number, bytes: Buffer) {
  canUse(session);
  if (uploads.owns(transfer)) return uploads.chunk(session.device, transfer, seq, bytes);
  if (transfer.startsWith("a41b10b5")) return (await albumSpool(session, transfer, "chunk", seq, bytes)).next;
  return recordings.chunk(session.device, transfer, seq, bytes);
}
export async function uploadOffset(session: Session, transfer: string) {
  canUse(session);
  if (uploads.owns(transfer)) return uploads.offset(session.device, transfer);
  if (transfer.startsWith("a41b10b5")) return (await albumSpool(session, transfer, "offset"));
  return recordings.offset(session.device, transfer);
}
export async function finishUpload(session: Session, transfer: string) {
  canUse(session);
  if (uploads.owns(transfer)) return uploads.finish(session.device, transfer);
  if (transfer.startsWith("a41b10b5")) return (await albumSpool(session, transfer, "finish"));
  return recordings.finish(session.device, transfer);
}
export async function pullChunk(session: Session, transfer: string, seq: number, size: number): Promise<{ bytes: Buffer; last: boolean; end?: true }> {
  canUse(session);
  // An update's APK always comes in 64 KiB parts and ends with `end` (the app's docs/ANDROID-UPDATES.md), whatever
  // the socket asks.
  if (appUpdates.owns(transfer)) return appUpdates.chunk(session, transfer, seq);
  return files.chunk(session.device, transfer, seq, size, session.signal);
}
/** `length` bytes of a transfer from `offset`, for a player that seeks (the phone's direct route to a video): the
 *  same transfer, checks and descriptor as `pullChunk`, at any place in the file. An app update is never read this
 *  way: it comes in its own parts, whole. */
export async function pullRange(session: Session, transfer: string, offset: number, length: number): Promise<{ bytes: Buffer; total: number; last: boolean }> {
  canUse(session);
  if (typeof transfer !== "string" || appUpdates.owns(transfer)) fail("not-found", "Open this file again to play it.");
  return files.range(session.device, transfer, offset, length, session.signal);
}

export function fileReceivedUpload(session: Session, p: Parameters<typeof fileUpload>[1]) {
  canUse(session);
  return fileUpload(session.device, p, session.signal);
}
