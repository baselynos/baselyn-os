import { forwardView, forwardWords, type ForwardView } from "../lib/forward-view.ts";
import { ForwardQuote } from "./forward-quote";
import { forwardInput, visibleText, type ForwardSource, type ForwardData } from "../lib/outside-material.ts";
import { savedNames } from "../lib/device/saved-names";
import { voiceFor } from "../lib/device/pack";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { usePhone } from "../lib/viewport";
import "./comms.css";
import { readComposerMode, canSubmitMode, COMPOSER_MODE_KEY, COMPOSER_MODES } from "../lib/composer-modes";
import { ArrowUp, ChevronRight, ChevronUp, Copy, CornerDownRight, FileArchive, FileText, KeyRound, Loader2, MoreHorizontal, Paperclip, Plus, ShieldAlert, Square, Volume2, X } from "lucide-react";
import { askedOnCall } from "../lib/call-note";
import { sourceLabel } from "../lib/chat-sources";
import { closeMenu, openMenu, openMenuAt, openMenuFrom, useMenuOpen, type MenuItem } from "../components/ContextMenu";
import { uploadFile, uploadTo, isImage, hasFiles, type Uploaded } from "../lib/upload";
import { bytes } from "../lib/format";
import { useStore, toast } from "../lib/store";
import { draftKey, readDraft, rememberForward, rememberWithForward, settleDraft, useDraft, withoutSentFiles, writeDraft } from "../lib/drafts";
import { findKey, keyIn } from "../lib/secret-shape";
import { KeyGuard } from "../components/KeyGuard";
import { holdsPrivateReplyLine, holdsSecretLine, ON_THE_BOX, SECRET_NOT_CHAT, secretLineCommand, SEND_WORDS } from "../lib/secret-line";
import { useData } from "../lib/data";
import { api, ApiError, mediaUrl, post, put, thumbUrl } from "../lib/api";
import { plainError } from "../lib/plain-error";
import { allowed, ChatApprovals, ONLY_NO } from "./approvals";
import { boxSaved, SecretBox, SecretCards, SecretReceipt } from "./secret-card";
import { CrewRuntimePick, NO_CHOICE, EFFORT_LABEL, contextLines, effective, useCrewCatalog, useCrewSession, type CrewChoice } from "../components/CrewRuntime";
import { Button, Empty, IconButton, LinkButton, Markdown, Menu, Portrait, ToolHead, copyLater, copyText } from "../components/ui";
import { openDoc } from "../components/DocDrawer";
import { confirmBox } from "../components/Dialog";
import { officeOn } from "../lib/office";
import { locateOffice, openOffice } from "../office/open";
import { OpenedFind } from "../components/FindBar";
import { ComposerExpandToggle, JumpToLatest, useChatFloat, useComposerGrow } from "../components/ChatFloat";
import { useGhostText } from "../components/GhostText";
import { insertFileRefs, removeFileRef, type TextSelection } from "../lib/composer-refs";
import { elapsed } from "../lib/format";
import { isChat, ProjectDot, projectPage, useProjects } from "../lib/projects";
import { LeftOffOpener } from "./left-off";
import { plainStep, readable } from "../lib/plain-step";
import { AGENT, Agent, agentId, has, INSTANCE, OWNER, PRODUCT, stock } from "../lib/instance";
import { BringIn } from "./bring-in";
import { RealtimeVoiceButton } from "./realtime-voice-call";
import { prime, speak, stopSpeaking, useSpeaking } from "../lib/speech";
import { ADDON_UIS } from "../../addons/ui";
import { ChatRow, arrange, useSeenOnScreen } from "./crew-chats";
import { ask, last, open, refused } from "../lib/answers";
import { chatUrl, sessionsUrl, unreadAhead, PROFILES } from "../lib/chat-ahead";
import type { MessageCopy } from "../lib/messages-forward-browser";
import { useChatMarks } from "../lib/chat-marks";
import { Choices, LivePages, ReplyText, type ChoiceState } from "./chat-extras";
import { bindSaved, livePages, mediaLines, mergeSaved, newestReply, splitChoices } from "../lib/chat-extras";
import { ChatSteps, OwnerMessage, underWay } from "./chat-steps";
import { cardChoices, finishing, sentFilesBook, shownStep, startedStep, type OwnerFile, type StepTool } from "../lib/chat-steps";
import { LIVE_PICTURES, livePictures } from "../lib/step-pictures";
import { onViewClick, viewable } from "./chat-media";
// voice mode's mic: Documents' dictation button (Whisper), loaded only once voice mode is on
const MicButton = lazy(() => import("../office/doc/dictate").then((m) => ({ default: m.MicButton })));

export { agentId };
type ForwardDraft = { attachment: string | null; copy?: MessageCopy } & (
  { source: ForwardSource; text: string } | { source?: undefined; text?: undefined }
);
type AttachmentDraft = Uploaded & { id: string; uploading?: boolean; error?: string; file?: File };
const rememberAttachments = (files: AttachmentDraft[]) => files.map(({ file, ...f }) => f.uploading
  ? { ...f, uploading: false, error: "Upload interrupted — attach this file again." } : f);
// Mira is "she" on the owner's OS; anyone else's agent is "they"
const HER_DEFAULT = stock("her default", "their default");

type Profile = { id: string; name: string; ok: boolean; error?: string; code?: string; checkedAt?: string; httpStatus?: number };
type Sess = { id: string; title: string | null; source: string | null; lastActivity: number | string | null; messages: number | null };
// `seconds`: how long it took, when known (the history's row times, or this page's clock); `at`: when this page saw it start (ms)
// `id`: the call's own id, when the stream gives one (otherwise a finish goes to the oldest call of that name still
// running); `via`: the bridge's name for a call through Hermes' tool bridge; `pics`, `chat`: its pictures
// (src/lib/chat-steps.ts StepTool)
type Tool = StepTool;
type Approval = { runId: string; requestId?: string; command?: string; description?: string; choices: string[]; resolved?: string };
type Msg = {
  role: "user" | "assistant" | "system"; content: string; tools?: Tool[]; notes?: string[]; approvals?: Approval[];
  order?: ("n" | "t")[]; // the order her notes ("n") and tool calls ("t") happened in, so they read like Discord
  pending?: boolean; failed?: boolean; thinking?: boolean; steer?: "sent" | "queued" | "interrupt"; qid?: string; model?: string;
  forwarded?: ForwardView; // recorded from a structured forward by the OS, never inferred from the words
  own?: boolean; // an owner's message this page sent (a row of its own, not one read from the history)
  brief?: boolean; // a project chat's first message: the OS put the project brief in front of it (server/projects.ts)
  note?: boolean; // the OS put the chat note in front of it: what this window can show (server/chat-note.ts)
  // the OS's own note telling the agent a secret was saved or set aside (server/chat-blocks.ts secretBlock): drawn as a
  // quiet receipt row, never as the owner's words
  secret?: { say: string; id: string | null; kind: "saved" | "set aside" };
  // the Hermes message ids it was drawn from (server/comms.ts messageTurns); none yet on one this page just streamed
  mid?: number | string; mids?: (number | string)[];
  turn?: string; // a reply this page streamed: which of its runs wrote it (Live.turn), so a late Steer finds its place
  ts?: number | null; // when Hermes saved it (epoch seconds; server/comms.ts messageTurns)
  seconds?: number; // a finished reply: how long it took, from the owner's message to its last step (src/views/chat-steps.tsx)
  files?: OwnerFile[]; // an owner's message: the files the OS took in for it (server/chat-files.ts), drawn as tiles
};
// The owner's messages this page sent with files, by their exact text: the files it uploaded itself, so a message just
// sent draws its tiles before the history says so (the history's `files` say the same once it's read)
const sentFiles = sentFilesBook();
type ChatExport = { name: string; markdown: string; turns: number };
type Mode = "steer" | "interrupt" | "queue";
/** A send stopped because its words look like a key: whose, the key itself, and everything on screen that it was made of. */
type KeyHeld = { what: string; value: string | null; forward?: boolean; key: string; input: string; files: AttachmentDraft[]; mode: Mode; forwarded: ForwardDraft | null;
  go: (now: { send: (raw?: string, force?: boolean, imgs?: string[], to?: undefined, choice?: undefined, composer?: boolean) => Promise<void>; dispatch: (how: Mode, raw: string) => Promise<unknown> }) => unknown };
const MODE_LABEL: Record<Mode, string> = { steer: "Steer", interrupt: "Interrupt & send", queue: "Queue" };
const MODE_PICK: Record<Mode, string> = { steer: "Steer", interrupt: "Interrupt", queue: "Queue" }; // the names in the list
const MODE_HINT: Record<Mode, string> = {
  steer: stock("adds to the task she's on right now", "adds to the task they're on right now"),
  interrupt: stock("stops her and sends this as a new turn", "stops them and sends this as a new turn"),
  queue: stock("sends when she finishes", "sends when they finish"),
};

const when = (v: number | string | null) => (v === null ? null : typeof v === "number" ? new Date(v * 1000).toISOString() : v);
// Only sessions started here can be continued here — a Discord thread runs in the gateway already.
const writable = (s: Sess | undefined) => !s || !s.source || s.source === "api_server" || s.source === "api";

export function useProfiles() {
  const [data, setData] = useState<{ enabled: boolean; profiles: Profile[]; error?: string } | null>(() => last(PROFILES));
  useEffect(() => {
    open<{ enabled: boolean; profiles: Profile[] }>(PROFILES).then(setData).catch(() => setData({ enabled: false, profiles: [] }));
  }, []);
  return data;
}

function useSessions(profile: string, rev: number) {
  const [list, setList] = useState<Sess[]>(() => last<Sess[]>(sessionsUrl(profile)) ?? []);
  const of = useRef({ profile, rev });
  useEffect(() => {
    let live = true;
    const same = of.current.profile === profile && of.current.rev === rev; // (its first look; after that, something moved)
    if (of.current.profile !== profile) setList(last<Sess[]>(sessionsUrl(profile)) ?? []); // never one agent's chats under another
    const first = same || of.current.profile !== profile;
    of.current = { profile, rev };
    (first ? open : ask)<Sess[]>(sessionsUrl(profile)).then((r) => live && setList(r)).catch(() => live && setList([]));
    return () => { live = false; };
  }, [profile, rev]);
  return list;
}

let sessionsRev = 0;
const bump = () => { sessionsRev++; window.dispatchEvent(new Event("comms-sessions")); };
/** An agent's chat list in the Crew panel reads its chats again (a chat renamed in a project's list shows there too). */
export const sessionsChanged = bump;
function useRev() {
  const [rev, setRev] = useState(sessionsRev);
  useEffect(() => { const f = () => setRev(sessionsRev); window.addEventListener("comms-sessions", f); return () => window.removeEventListener("comms-sessions", f); }, []);
  return rev;
}

// Conversations with the selected agent, listed under them in the Crew side panel.
// The most recent few show by default; "Show N more" reveals the rest. The open conversation always shows.
const SHOW = 5;
export function CommsSessions() {
  const { s, d } = useStore();
  const rev = useRev();
  const sessions = useSessions(s.commsProfile, rev);
  const { chats, byId, reload: reloadProjects } = useProjects();
  const projectOf = (id: string) => byId(chats.find((c) => c.profile === s.commsProfile && c.session === id)?.project);
  const [all, setAll] = useState(false);
  useEffect(() => { // a new conversation or new activity with this agent (server/crew-live.ts), or back to this tab: the list catches up
    if (s.demo) return;
    const moved = (e: Event) => { if ((e as CustomEvent).detail?.profile === s.commsProfile) bump(); };
    const back = () => { if (document.visibilityState === "visible") bump(); };
    addEventListener("crew-sessions-live", moved);
    document.addEventListener("visibilitychange", back);
    return () => { removeEventListener("crew-sessions-live", moved); document.removeEventListener("visibilitychange", back); };
  }, [s.commsProfile, s.demo]);
  const agent = useData().agents.find((a) => a.id === agentId(s.commsProfile))?.name ?? AGENT;
  // (with the agent's own page open over Crew, the chat comes out from under it)
  const openHere = (session: string | null) => { d({ type: "comms", session }); d({ type: "crew", mode: "chat" }); };
  const states = useChatMarks().chats[s.commsProfile];
  const { shown, hidden, total } = arrange(sessions, (x) => states?.[x.id] ?? {}, (x) => x.id === s.commsSession, all, SHOW);
  // the newest unread ones are read quietly once the list is up (the last thing asked: what's being opened goes first)
  const unread = s.demo ? "" : sessions.filter((x) => (states?.[x.id]?.mark === "new" || states?.[x.id]?.mark === "needs") && x.id !== s.commsSession).map((x) => x.id).slice(0, 3).join("\n");
  useEffect(() => { if (unread) return unreadAhead(unread.split("\n").map((session) => ({ profile: s.commsProfile, session }))); }, [unread, s.commsProfile]);
  return (
    <>
      <button className={`row sub ${!s.commsSession ? "selected" : ""}`} onClick={() => openHere(null)} title="New chat (/new)">
        <Plus size={12} /> <span>New chat</span>
      </button>
      {shown.map((x) => (
        <ChatRow key={x.id} sub chat={{ profile: s.commsProfile, session: x.id, title: x.title, source: x.source }} agent={agent} selected={s.commsSession === x.id}
          onOpen={() => openHere(x.id)} onChanged={() => { bump(); if (projectOf(x.id)) reloadProjects(); }}
          extra={projectOf(x.id) && <span title={`In ${projectOf(x.id)!.name}`} style={{ flex: "none", display: "inline-flex" }}><ProjectDot color={projectOf(x.id)!.color} size={7} /></span>} />
      ))}
      {hidden > 0 && <button className="row sub more" onClick={() => setAll(true)}>Show {hidden} more</button>}
      {all && total > SHOW && <button className="row sub more" onClick={() => setAll(false)}>Show fewer</button>}
    </>
  );
}

// ── MEDIA:/abs/path lines in replies → inline media (served by /os/api/media, media types under safe roots only) ──
// A MEDIA line is usually alone on its line and its path may contain spaces (NAS folders like "65 - AI Agents"),
// so take the whole line; inline MEDIA:/path mentions (no spaces) are picked up too.
// `from` is the chat they're in ("crew:<profile>:<session>", "room:<id>"): a file outside the agent folders opens from
// that chat (server/linked.ts) unless it's blocked, and anything without a viewer (a zip) is a card to open and download.
// The lines themselves are found by mediaLines (src/lib/chat-extras.ts), only outside fenced blocks.
const MEDIA_EXT = /\.(png|jpe?g|webp|gif|avif|mp4|webm|mov|mp3|wav|m4a|pdf)$/i;
function splitMedia(text: string) {
  const { clean, found: all } = mediaLines(text);
  // Word, Excel, PowerPoint, PDF and deck files open in Office when it's on (OfficeCards); off, a PDF stays a link as before
  const office = officeOn() ? all.filter((p) => OFFICE_DOC.test(p)) : [];
  const paths = all.filter((p) => MEDIA_EXT.test(p) && !office.includes(p));
  const docs = all.filter((p) => !paths.includes(p) && !office.includes(p)); // text, and everything without a viewer here (a zip)
  return { clean, paths, docs, office };
}
const OFFICE_DOC = /\.(docx|xlsx|pptx|pdf|bwdeck)$/i;

// An Office file an agent linked: "Open in Office" when it's inside the Library, a project or a Files workspace (the
// server says where), or anywhere else from the chat that linked it (read-only). Without a chat to ask, it's what it was
// before: a PDF is a link, the rest a card with the path to copy; refused from a chat (blocked), it opens in the preview,
// which says why.
function OfficeCards({ paths, from }: { paths: string[]; from?: string }) {
  const { d } = useStore();
  const [at, setAt] = useState<Record<string, { loc: string; name: string } | null>>({});
  const key = `${from ?? ""}\n${paths.join("\n")}`;
  useEffect(() => {
    let live = true;
    for (const p of paths) locateOffice(p, from).then((r) => { if (live) setAt((m) => ({ ...m, [p]: r })); });
    return () => { live = false; };
  }, [key]);
  if (!paths.length) return null;
  return (
    <div className="doc-cards">
      {paths.map((p) => {
        const parts = p.split("/"), name = parts.pop()!, found = at[p];
        if (found === null && !from && /\.pdf$/i.test(p)) return <a key={p} className="chip" href={mediaUrl(p)} target="_blank" rel="noreferrer"><FileText size={11} /> {name}</a>;
        return (
          <button key={p} className={`doc-card ${found || from ? "" : "off"}`} title={p} onClick={async () => {
            if (found) openOffice(d, found.loc, found.name);
            else if (found === null && from) openDoc(p, from);
            else if (found === null) toast(d, (await copyText(p)) ? "Path copied. The OS can't open it from where it is." : "Couldn't copy the path");
          }}>
            <FileText size={15} />
            <span className="doc-card-text"><b className="ellipsis">{name}</b><small className="ellipsis">{parts.slice(-2).join("/")}</small></span>
            <span className="doc-card-open">{found ? "Open in Office" : found === null ? (from ? "Open" : "Copy path") : "…"}</span>
          </button>
        );
      })}
    </div>
  );
}

// Documents (and zips, and anything else) an agent linked: click to preview on the side (DocDrawer), download from there,
// then open/edit in Files.
function DocCards({ paths, from }: { paths: string[]; from?: string }) {
  if (!paths.length) return null;
  return (
    <div className="doc-cards">
      {paths.map((p) => {
        const parts = p.split("/");
        const Icon = /\.(zip|tar|tgz|gz|7z|rar)$/i.test(p) ? FileArchive : FileText;
        return (
          <button key={p} className="doc-card" onClick={() => openDoc(p, from)} title={p}>
            <Icon size={15} />
            <span className="doc-card-text"><b className="ellipsis">{parts.pop()}</b><small className="ellipsis">{parts.slice(-2).join("/")}</small></span>
            <span className="doc-card-open">Open</span>
          </button>
        );
      })}
    </div>
  );
}

// An agent's message: markdown (with copy buttons on code), inline media, and linked documents. In a Crew chat's reply
// (`crew`, src/views/chat-extras.tsx) also: linked web pages live, ```draft cards, and CHOICE: buttons at the end.
// Line ends are made "\n" first; fenced blocks are found before anything else is read, so a CHOICE: or MEDIA: line
// inside one is its text (src/lib/chat-extras.ts). `saved`: the reply is in the chat's history (it has its id).
export function RichText({ text: raw, from, crew }: { text: string; from?: string; crew?: { streaming: boolean; saved: boolean; choice: ChoiceState } }) {
  const text = raw.replace(/\r\n?/g, "\n");
  const extras = !!crew && !!from;
  const { body, choices } = extras ? splitChoices(text, crew.streaming) : { body: text, choices: [] };
  const { clean, paths, docs, office } = splitMedia(body);
  const pages = extras ? livePages(docs, body, crew.streaming) : [];
  const cards = extras ? docs.filter((p) => !/\.html?$/i.test(p)) : docs; // (a page still being written shows when its line is done)
  return <>{clean && (extras ? <ReplyText source={clean} streaming={crew.streaming} /> : <Markdown source={clean} />)}<MediaGallery paths={paths} from={from} />
    {pages.length > 0 && <LivePages paths={pages} from={from!} settled={!crew!.streaming && crew!.saved} />}<DocCards paths={cards} from={from} /><OfficeCards paths={office} from={from} />
    {choices.length > 0 && <Choices choices={choices} {...crew!.choice} />}
    {ADDON_UIS.map((u, i) => u.commsMessageActions ? <u.commsMessageActions key={u.id ?? i} text={text} from={from} /> : null)}</>;
}
function MediaGallery({ paths, from }: { paths: string[]; from?: string }) {
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const url = (p: string) => mediaUrl(p, from);
  const shown = paths.filter((p) => !hidden.has(p));
  if (!shown.length) return null;
  const hide = (p: string) => setHidden((h) => new Set(h).add(p));
  return (
    <div className="doc-cards">{/* (its rows of PDF links as a finger needs them, styles.css) */}
      {/* a picture opens in the OS's viewer (src/views/chat-media.tsx), with every other picture and video of this chat
          a swipe or an arrow away; a video plays where it is */}
      {shown.map((p) => /\.(mp4|webm|mov)$/i.test(p) ? <video key={p} className="crew-media crew-video" src={url(p)} controls {...viewable(url(p), p.split("/").pop() ?? "Video", "video")} onError={() => hide(p)} />
        : /\.(mp3|wav|m4a)$/i.test(p) ? <audio key={p} src={url(p)} controls onError={() => hide(p)} />
        : /\.pdf$/i.test(p) ? <a key={p} className="chip" href={url(p)} target="_blank" rel="noreferrer"><FileText size={11} /> {p.split("/").pop()}</a>
        : <a key={p} className="crew-pic" href={url(p)} title={p} aria-label={`Open ${p.split("/").pop()}`} {...viewable(url(p), p.split("/").pop() ?? "Picture")} onClick={onViewClick}><img className="crew-media" src={url(p)} alt="" onError={() => hide(p)} /></a>)}
    </div>
  );
}

// ── Slash commands (handled by the OS; Discord-only Hermes commands stay on Discord) ──
const COMMANDS = [
  { cmd: "/new", hint: "start a new chat" },
  { cmd: "/stop", hint: "stop the current run (and drop queued messages)" },
  { cmd: "/steer", hint: `add to what ${stock("she's", "they're")} doing right now — /steer also check the NAS copy` },
  { cmd: "/interrupt", hint: `stop ${stock("her", "them")} and send this instead — /interrupt skip that, do X` },
  { cmd: "/queue", hint: `send after ${stock("she finishes", "they finish")} — /queue then draft the email` },
  { cmd: "/agent", hint: stock("switch agent — /agent apollo", "switch agent — /agent <name>") },
  { cmd: "/secret", hint: "hand over a key securely: this agent's settings, one of the OS's services, or the password manager — /secret STRIPE_API_KEY (never shown in chat)" },
  { cmd: "/title", hint: "rename this chat — /title Invoice follow-ups" },
  { cmd: "/fork", hint: "branch this chat into a copy" },
  { cmd: "/skills", hint: "list this agent's skills" },
  { cmd: "/model", hint: "which model answers in this chat — /model gpt-5.5, /model default (or the menu under the box)" },
  { cmd: "/reasoning", hint: `how hard ${stock("she thinks", "they think")} in this chat — /reasoning high, /reasoning off, /reasoning default` },
  { cmd: "/context", hint: "how full this chat's context is, and when Hermes compresses it" },
  { cmd: "/clear", hint: "clear the screen (history stays in Hermes)" },
  { cmd: "/help", hint: "show commands" },
];

// Turns this page started that are still running ("profile:session" → when). send() keeps going after the chat view
// unmounts (switching views), so a chat opened again knows its reply is still coming and follows along.
const inFlight = new Map<string, number>();
const flightKey = (p: string, sid: string) => `${p}:${sid}`;
const flightChanged = () => window.dispatchEvent(new Event("crew-inflight"));
const newQid = () => Math.random().toString(36).slice(2, 9); // a queued message's own id (Queued)
// Chats this page started ("profile:session"): known to be the OS's own, so the owner can write to them (a tapped
// CHOICE: needs that known, not guessed from a chat list that hasn't loaded or doesn't reach that far back).
const startedHere = new Set<string>();
// same history? Text alone isn't enough: mid-reply her answer is still empty while notes, tool calls and their output land
// …and a reply streamed here (no id yet) isn't the same as Hermes' saved copy of it (its id is what the screen reports read)
// …and the times (a finished reply's, each step's) and whether a step didn't work, which the history brings for the steps it shows
const shape = (m: Msg) => `${m.role}|${m.notes?.length ?? 0}|${m.tools?.length ?? 0}|${m.tools?.filter((t) => t.output).length ?? 0}|${m.pending ? 1 : 0}|${m.note ? 1 : 0}|${m.mid ?? ""}|${m.seconds ?? ""}|${m.tools?.map((t) => `${t.state[0]}${t.seconds ?? ""}`).join(",") ?? ""}`;
const sameMsgs = (a: Msg[], b: Msg[]) => a.length === b.length && a.every((x, i) => x.content === b[i].content && shape(x) === shape(b[i]));
// A reply this page is streaming, kept by its chat: its run and when it started. While it runs, its chat's transcript
// lives here (`msgs`) and is the truth for that chat: every change to the chat (her words, tool steps, approvals, a Steer,
// a late confirmation) is made to it, whether the chat is showing or not, and the screen draws that chat from it whenever
// it's the one open. Open another chat, type /new, clear the screen of something else: nothing touches it (the OS reads
// Hermes to the end either way, server/comms.ts), so opening the chat again shows it as if the owner never left, with Stop,
// Steer and Queue reaching its run. When the run ends the transcript goes to the screen if its chat is showing, and to
// the message queued behind it (it carries on writing into the same transcript). `turn`: this run's own mark on the reply
// it writes.
type Live = { profile: string; sid: string; ctrl: AbortController; id: string | null; started: number; turn: string; msgs: Msg[] };
// What the owner queued in a chat, or sent to interrupt its run (`interrupt`, at the front): kept by the chat, not by a run,
// so it lives through the moment one reply ends and the next message goes (and through a run whose live view dropped,
// waited out first). Each keeps its own id: the message that goes next and a Cancel both name it, so a Cancel any time
// before it's sent wins. Drawn at the end of its chat from here, never from a transcript: a history read can't hide it.
type Queued = { qid: string; text: string; images: string[]; interrupt?: boolean };

type CommsWorkspaceProps = { draft?: { text: string; nonce: number }; onUseReply?: (text: string) => void; isolatedWorkspace?: boolean; /** filled in with the way to change who an open new chat goes to */ pick?: React.RefObject<((profile: string) => void) | null>; /** on the Crew page (src/views/crew/): a new chat is the box in the middle, with whose it is to pick */ desk?: boolean };
export function CommsMain(props: CommsWorkspaceProps = {}) {
  return <CommsContent {...props} />;
}
function CommsContent({ draft, onUseReply, isolatedWorkspace, desk, pick }: CommsWorkspaceProps) {
  const { s, d } = useStore();
  const sendModes = has("sendModes"); // Settings → Features → Send modes
  const { agents, config, bumpLibrary, approvals: held } = useData();
  const prof = useProfiles();
  const rev = useRev();
  const sessions = useSessions(s.commsProfile, rev);
  // What the screen shows for a chat with no reply streaming here (with one, it draws that reply's transcript, Live.msgs).
  // Kept in a ref as well, changed at once, so a change is never made to a stale copy. `plainOf`: whose history it is,
  // once that history is in (a flightKey; null while the screen is empty or still loading).
  const [plain, setPlain] = useState<Msg[]>([]);
  const plainRef = useRef<Msg[]>([]);
  const plainOf = useRef<string | null>(null);
  const setMsgs = (next: Msg[] | ((list: Msg[]) => Msg[])) => { plainRef.current = typeof next === "function" ? next(plainRef.current) : next; setPlain(plainRef.current); };
  const [menuSel, setMenuSel] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const findRoot = useRef<HTMLDivElement>(null); // what Search's find bar looks through
  const fresh = useRef<string | null>(null); // session we just created — its history is already on screen
  const lives = useRef(new Map<string, Live>()); // by flightKey
  const queues = useRef(new Map<string, Queued[]>()); // by flightKey: each chat's queue (Queued)
  const left = useRef(new Map<string, Msg[]>()); // by flightKey: the transcript a chat's last run here left (its queued message writes on in it)
  const settling = useRef(new Set<string>()); // chats whose run's live view dropped: their queue waits until that run has ended
  // Each chat's count of changes this page made to it (a run started or ended, a reply's words, a steer, a line from the
  // OS). A history read notes it when it's asked; one that lands after the chat has changed since is older than what
  // the chat has shown, so it's merged in (src/lib/chat-extras.ts mergeSaved), never laid over it.
  const gens = useRef(new Map<string, number>());
  const genOf = (k: string) => gens.current.get(k) ?? 0;
  const moved = (k: string) => gens.current.set(k, genOf(k) + 1);
  const queueOf = (k: string) => queues.current.get(k) ?? [];
  const setQueue = (k: string, list: Queued[]) => { if (list.length) queues.current.set(k, list); else queues.current.delete(k); liveChanged(); };
  useEffect(() => {
    if (!sendModes) return;
    const warnBeforeReload = (event: BeforeUnloadEvent) => {
      if (![...queues.current.values()].some((q) => q.length)) return;
      event.preventDefault(); event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeReload);
    return () => window.removeEventListener("beforeunload", warnBeforeReload);
  }, [sendModes]);
  const [, setLiveRev] = useState(0);
  const liveChanged = () => setLiveRev((n) => n + 1);
  const liveOf = (p: string, sid: string | null) => (sid ? lives.current.get(flightKey(p, sid)) ?? null : null);
  const painting = (p: string, sid: string) => !!liveOf(p, sid); // that chat's reply is streaming here: its transcript is the truth
  // The chat drawn on screen (as of the last render), and whether the view is there at all: a reply that ends after Crew
  // was left, or while another chat is open, is never read aloud.
  const viewKey = useRef("");
  viewKey.current = s.commsSession ? flightKey(s.commsProfile, s.commsSession) : "";
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // A change to one chat's transcript, made wherever that chat is: into its streaming reply's transcript when there is
  // one (drawn again if it's showing), otherwise onto the screen if it's the chat showing, otherwise nowhere (it isn't
  // held anywhere: opening it reads its history). Everything that changes a chat after waiting on something (a Steer, an
  // approval, a history read) names the chat it started in, never "whatever is showing now".
  const edit = (p: string, sid: string | null, fn: (list: Msg[]) => Msg[]) => {
    if (sid) moved(flightKey(p, sid));
    const l = liveOf(p, sid);
    if (l) { l.msgs = fn(l.msgs); liveChanged(); return; }
    if (profileRef.current === p && sessionRef.current === sid) setMsgs(fn);
  };
  const [dragging, setDragging] = useState(false);
  // /secret's box (src/views/secret-card.tsx SecretBox): open with the name typed after /secret, or none; the box keeps
  // the rest (where it goes, the value) itself, and goes through the same hand-over as the secret card
  const [secret, setSecret] = useState<{ name: string; profile: string; talk: string | null; value?: string } | null>(null);
  // what was about to go looks like a key: nothing is sent until a press on the bar over the box (keyStop below)
  const [keyHeld, setKeyHeld] = useState<KeyHeld | null>(null);
  const keyOk = useRef(false);
  const shown = useRef(true); // (still on this page: a box save that lands after the owner left says so in a pop-up, J5)
  useEffect(() => () => { shown.current = false; }, []);
  const fileInput = useRef<HTMLInputElement>(null);
  const [mode, setModeState] = useState<Mode>(() => { if (sendModes) return readComposerMode(); try { return (localStorage.getItem(COMPOSER_MODE_KEY) as Mode) || "steer"; } catch { return "steer"; } });
  const setMode = (m: Mode) => { setModeState(m); try { localStorage.setItem(COMPOSER_MODE_KEY, m); } catch {} };
  const sessionRef = useRef<string | null>(s.commsSession); // current chat even inside stale closures (queued sends, a stream)
  const profileRef = useRef(s.commsProfile);
  useEffect(() => { sessionRef.current = s.commsSession; profileRef.current = s.commsProfile; }, [s.commsSession, s.commsProfile]);
  // Voice mode (Settings → Crew and AI → Voice; lib/speech.ts): off, nothing here changes. On, each finished reply gets Read aloud and
  // the message box a mic; "auto" also reads a reply this page streamed into the chat on screen as soon as it's done.
  const device = !s.demo && s.prefs.deviceVoice ? voiceFor(agentId(s.commsProfile), s.prefs.deviceVoice) : undefined;
  const voice = s.prefs.voiceMode === "off" || (!device && !config?.speech) ? null : { mode: s.prefs.voiceMode, amount: s.prefs.readAmount, device }; // (no service on this OS: none of it)
  const voiceRef = useRef(voice);
  voiceRef.current = voice;
  const speaking = useSpeaking();
  const sayId = (i: number) => `crew:${s.commsProfile}:${s.commsSession}:${i}`;
  const autoId = `crew:${s.commsProfile}:${s.commsSession}:auto`; // the reply read aloud by itself is the last one
  // in the person's own voice (Settings → Crew and AI → Voice); a voice waking up, or one Heart stands in for, is said in a toast
  const say = (id: string, text: string, literal = false) => { if (voiceRef.current) speak(id, text, { literal, amount: voiceRef.current.amount, device: voiceRef.current.device, names: voiceRef.current.device ? savedNames() : undefined, notice: (m) => toast(d, m) }).catch((e) => toast(d, `Couldn't read it aloud: ${e.message}`, true)); };
  useEffect(() => () => stopSpeaking(), [s.commsProfile, s.commsSession, device]); // another chat, or leaving Crew: the reading stops
  useEffect(() => { if (s.prefs.voiceMode === "off") stopSpeaking(); }, [s.prefs.voiceMode]);
  const here = liveOf(s.commsProfile, s.commsSession); // the reply this page is streaming in the chat on screen, if any
  const onScreenKey = s.commsSession ? flightKey(s.commsProfile, s.commsSession) : "";
  const transcript = here ? here.msgs : plain;
  // and what's queued in it, drawn at the end (each with its Cancel)
  const waiting = onScreenKey ? queueOf(onScreenKey) : [];
  const msgs: Msg[] = waiting.length ? [...transcript, ...waiting.map((q): Msg => ({ role: "user", content: q.text, steer: q.interrupt ? "interrupt" : "queued", qid: q.qid }))] : transcript;
  const started = here?.started ?? null;
  const [, tick] = useState(0);
  useEffect(() => { if (!here) return; const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, [here]);
  const profile = prof?.profiles.find((p) => p.id === s.commsProfile);
  const current = sessions.find((x) => x.id === s.commsSession);
  const agent = agents.find((a) => a.id === agentId(s.commsProfile));
  // Following along whenever this page isn't the one streaming the reply: one sent before switching views, a turn
  // started on Discord / the phone / another tab, a stream that dropped, or a last message still unanswered.
  const [following, setFollowing] = useState(false);
  const [flightRev, setFlightRev] = useState(0);
  useEffect(() => { const f = () => setFlightRev((n) => n + 1); addEventListener("crew-inflight", f); return () => removeEventListener("crew-inflight", f); }, []);
  const since = s.commsSession ? inFlight.get(flightKey(s.commsProfile, s.commsSession)) ?? null : null;
  const lastIsUser = transcript.length > 0 && transcript[transcript.length - 1].role === "user";
  const lastAsst = msgs.map((m) => m.role).lastIndexOf("assistant");
  // the server marks a reply Hermes is still working on (its newest saved step is a tool call, not the answer)
  const lastPending = !here && transcript.length > 0 && transcript[transcript.length - 1].role === "assistant" && !!transcript[transcript.length - 1].pending;
  const behind = !!s.commsSession && !here && !s.demo && (since !== null || following || agent?.status === "working" || lastIsUser || lastPending);
  // the "still working on this — following along" line. While it shows, a reply read from history that's still being
  // written doesn't draw a working line of its own: one line for the turn, never two
  const followLine = !here && !!s.commsSession && (since !== null || following || (agent?.status === "working" && lastIsUser));
  // the secret requests whose OS receipt is already in this chat's history (the card's own quiet row goes then)
  const receipts = useMemo(() => new Set(msgs.flatMap((m) => (m.secret?.id ? [m.secret.id] : []))), [msgs]);
  // every read of a chat's history, opening it included, is numbered as it goes out, and one never lands on what a later
  // one has shown
  const pulls = useRef(0), landed = useRef(0);
  const lands = (n: number) => n > landed.current && !!(landed.current = n);
  /** The chat on screen couldn't be read. Not theirs to read any more, or gone: what's on screen of it goes too. */
  const unread = (n: number, e: any) => {
    if (n <= landed.current) return;
    if (refused(e)) { lands(n); setMsgs([]); setChat(undefined); }
    setHistoryError(e.message || "History unavailable");
  };
  const catchUp = (p: string, sid: string) => {
    const n = ++pulls.current, asked = genOf(flightKey(p, sid));
    return ask<Msg[]>(chatUrl(p, sid)).then((m) => {
      if (painting(p, sid) || sessionRef.current !== sid || profileRef.current !== p || !lands(n)) return;
      setChat(`crew:${p}:${sid}`); setLoading(false); setHistoryError(""); // (the open's own read may still be on its way)
      // the chat changed here since this was asked (a run of this page's ended meanwhile): merged, never laid over it.
      // Otherwise it's the chat as it is; history doesn't say which model answered: a reply this page streamed keeps the
      // one it was told. (What's queued isn't in the transcript: it stays drawn at the end whatever this says.)
      if (genOf(flightKey(p, sid)) !== asked) setMsgs((cur) => mergeSaved(cur, m));
      else setMsgs((cur) => {
        const next = m.map((x, i) => (x.model || !cur[i]?.model || cur[i].role !== x.role ? x : { ...x, model: cur[i].model }));
        return sameMsgs(cur, next) ? cur : next;
      });
      plainOf.current = flightKey(p, sid);
      const last = m[m.length - 1];
      if (last?.role === "assistant" && !last.pending && !inFlight.has(flightKey(p, sid))) setFollowing(false);
    }).catch((e) => { if (profileRef.current === p && sessionRef.current === sid && !painting(p, sid)) unread(n, e); });
  };
  // After a turn this page sent has ended: the history read once more, only to give the rows it drew for that turn their
  // ids (src/lib/chat-extras.ts bindSaved): the transcript on screen is never replaced here, so queued messages and their
  // Cancel, a steer, or a failure or Stop line all stay. Nothing matched: everything stays as it is (a reply without its
  // id keeps its CHOICE: buttons quiet until the next ordinary history read).
  const bindLatest = (p: string, sid: string) => ask<Msg[]>(chatUrl(p, sid)).then((m) => {
    edit(p, sid, (cur) => bindSaved(cur, m)); // (into the reply queued behind it, if that has started meanwhile)
  }).catch(() => {});
  useEffect(() => {
    if (!behind) return;
    const sid = s.commsSession!, p = s.commsProfile, t0 = Date.now();
    const pull = () => { if (document.visibilityState === "visible" && !painting(p, sid)) catchUp(p, sid); };
    if (chat === `crew:${p}:${sid}`) pull(); // (one that's only opening now is being read already: asked twice, a slow line carries it twice)
    const t = setInterval(() => (Date.now() - t0 > 30 * 60_000 ? clearInterval(t) : pull()), 4000);
    return () => clearInterval(t);
  }, [behind, s.commsSession, s.commsProfile, flightRev]);
  useEffect(() => { // Hermes saved a new step of this chat (server/crew-live.ts): show it now, wherever the turn started
    const saved = (e: Event) => {
      const x = (e as CustomEvent).detail, sid = sessionRef.current;
      if (sid && x?.profile === s.commsProfile && x?.session === sid && document.visibilityState === "visible" && !painting(s.commsProfile, sid) && !s.demo) catchUp(s.commsProfile, sid);
    };
    addEventListener("crew-live", saved);
    return () => removeEventListener("crew-live", saved);
  }, [s.commsProfile, s.demo]);
  useEffect(() => { // back to this tab or app: whatever happened meanwhile shows without a refresh
    const back = () => { const sid = sessionRef.current; if (document.visibilityState === "visible" && sid && !painting(s.commsProfile, sid) && !s.demo) catchUp(s.commsProfile, sid); };
    document.addEventListener("visibilitychange", back);
    addEventListener("focus", back);
    return () => { document.removeEventListener("visibilitychange", back); removeEventListener("focus", back); };
  }, [s.commsProfile, s.demo]);
  useEffect(() => { if (since === null) return; const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, [since]);
  // Model / reasoning for this chat (server/crew-runtime.ts). A new conversation holds the pick until Hermes has a session.
  const cat = useCrewCatalog(s.commsProfile);
  const [rtRev, setRtRev] = useState(0);
  const [rt, setRt] = useCrewSession(s.commsProfile, s.commsSession, rtRev);
  const [pendingRt, setPendingRt] = useState<CrewChoice>(NO_CHOICE);
  useEffect(() => setPendingRt(NO_CHOICE), [s.commsProfile]);
  const choice: CrewChoice = s.commsSession ? (rt ?? NO_CHOICE) : pendingRt;
  const runtimeUrl = (p: string, sid: string) => `/os/api/comms/${p}/sessions/${encodeURIComponent(sid)}/runtime`;
  // Projects: the chat's project (the OS remembers it, server/projects.ts), or the one a new conversation starts in —
  // "New chat in <project>", else the project the OS is scoped to (✕ makes it an ordinary chat)
  const { chats: pchats, byId, scope, projects: allProjects, reload: reloadProjects } = useProjects();
  const chatProject = s.commsSession ? byId(pchats.find((c) => isChat(c, s.commsProfile, s.commsSession))?.project) : null;
  const forwardKey = draftKey("crew-forward", s.commsProfile, s.commsSession);
  const [forwarded, setForwarded] = useDraft<ForwardDraft | null>(forwardKey, null, rememberForward);
  const missingForward = !!forwarded && !forwarded.source;
  const starting = useRef(new Set<string>());
  const [noProject, setNoProject] = useState(false);
  useEffect(() => setNoProject(false), [s.commsSession, s.crewNewProject, scope?.id]);
  // An embedded writing workspace must not silently file an essay into the shell's active project.
  const startIn = !isolatedWorkspace && !s.commsSession && !noProject && !forwarded && !s.crewDraft?.fromMessages ? byId(s.crewNewProject) ?? scope : null;
  const composerKey = draftKey("crew", s.commsProfile, s.commsSession, s.commsSession ? null : startIn?.id ?? null);
  // (a /secret line is never written to the tab's saved draft: a value pasted after the name would sit there)
  const [input, setInput] = useDraft<string>(`${composerKey}:text`, "", (v) => (holdsSecretLine(v) || keyIn(v) ? undefined : rememberWithForward(forwardKey, v)));
  const workspaceDraft = useRef<number | null>(null);
  useEffect(() => {
    if (!draft || workspaceDraft.current === draft.nonce) return;
    workspaceDraft.current = draft.nonce;
    if (!input.trim()) setInput(draft.text);
    else void confirmBox({ title: "Replace the unsent text?", body: "The selected saved revision takes the place of what's in this essay chat's box. Nothing is sent.", yes: "Replace" })
      .then((ok) => { if (ok) setInput(draft.text); });
  }, [draft?.nonce]);
  const [files, setFiles] = useDraft<AttachmentDraft[]>(`${composerKey}:files`, [], (v) => rememberWithForward(forwardKey, rememberAttachments(v)));
  const attachmentsPending = files.some((f) => f.uploading || f.error);
  const assignProject = async (id: string) => {
    if (!s.commsSession) return;
    try {
      await put(`/os/api/comms/${s.commsProfile}/sessions/${encodeURIComponent(s.commsSession)}/project`, { project: id || null });
      reloadProjects();
      const p = byId(id);
      toast(d, p ? `In ${p.name}: the next message carries its brief, and the chat is saved to its Chats/ folder` : "Not in a project any more");
    } catch (e: any) { toast(d, e.message, true); }
  };

  // the conversation the messages on screen came from, which is what their files are opened from (server/linked.ts). Not
  // simply the selected one: just after a switch nothing is showing until the new chat's messages arrive. A new chat has
  // none until it gets its session.
  const [chat, setChat] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  // What the box has to say beside Send, when there is something: still reading the chat, a reply this page isn't
  // following yet (only Queue goes out then, canSubmitMode), and messages held on this page.
  const sendNote = !sendModes ? "" : loading ? "Reconnecting to this chat…" : [
    behind && !here && mode !== "queue" ? `Catching up with ${profile?.name ?? Agent}'s reply: only Queue sends until it's live.` : "",
    waiting.length ? `${waiting.length} queued on this page. Keep it open until sent.` : "",
  ].filter(Boolean).join(" ");
  const [historyError, setHistoryError] = useState("");
  const [historyRetry, retryHistory] = useState(0);
  // read: only what this screen drew, once the chat's own messages are on it (server/chat-marks.ts). A reply that
  // streamed here gets its saved id the way a finished turn does (bindLatest): the transcript on screen is never replaced
  useSeenOnScreen(s.commsProfile, s.commsSession, s.demo, msgs, chat === `crew:${s.commsProfile}:${s.commsSession}` && !loading && !historyError,
    () => { const sid = sessionRef.current; if (sid && !painting(s.commsProfile, sid)) void bindLatest(s.commsProfile, sid); });
  useEffect(() => {
    setLoading(false);
    setHistoryError("");
    setFollowing(false); // the chat on screen's own: its history and the in-flight list say whether to follow this one
    if (!s.commsSession) { setMsgs([]); plainOf.current = null; setChat(undefined); return; }
    const p = s.commsProfile, sid = s.commsSession, of = `crew:${p}:${sid}`;
    if (fresh.current === sid) { fresh.current = null; setChat(of); return; }
    // never one chat's messages under another's title: the screen empties at once and fills when this chat's arrive, from
    // the last time they were read or as they were asked for ahead of the press (lib/chat-ahead.ts). Those only show:
    // until this open's own read is in it's still loading, so nothing counts as read and nothing is written into them.
    const had = painting(p, sid) ? null : last<Msg[]>(chatUrl(p, sid));
    setMsgs(had ?? []);
    plainOf.current = null;
    // a chat whose reply this page is streaming: its own transcript (kept up to date all along) is what shows
    if (painting(p, sid)) { setChat(of); return; }
    setChat(had ? of : undefined);
    setLoading(true);
    let live = true;
    const fk = flightKey(p, sid), asked = genOf(fk), n = ++pulls.current;
    open<Msg[]>(chatUrl(p, sid))
      .then((m) => {
        if (!live) return;
        // a reply started while this was on its way (a message queued behind one that had just ended, or one sent while
        // the chat loaded), or one that has finished since: its rows stay as they are, and the history fills in what's
        // missing around them by id. Only a chat nothing has happened to since gets the history as it is.
        const l = liveOf(p, sid);
        if (!l && !lands(n)) return;
        if (l) { l.msgs = mergeSaved(l.msgs, m); liveChanged(); }
        else if (genOf(fk) !== asked) { setMsgs((cur) => mergeSaved(cur, m)); plainOf.current = fk; }
        else { setMsgs((cur) => (sameMsgs(cur, m) ? cur : m)); plainOf.current = fk; }
        setChat(of); setHistoryError("");
      })
      .catch((e) => { if (live && !painting(p, sid)) unread(n, e); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [s.commsProfile, s.commsSession, historyRetry]);
  // The box floats over the end of the thread (components/ChatFloat.tsx): the end is followed only while the reader is
  // at it; scrolled up, Jump to the latest shows instead. Opening a chat, and anything sent from it, goes to the end.
  const floatBox = useRef<HTMLDivElement>(null);
  // What changed is told by identity: the transcript (a new array on every real edit, a streamed word included, and the
  // same one when a history read finds nothing new) and the chat's queue (its own list, replaced on every change)
  const queued = onScreenKey ? queues.current.get(onScreenKey) : undefined;
  const shownVersion = useMemo(() => [transcript, queued, followLine], [transcript, queued, followLine]);
  const float = useChatFloat(scroller, floatBox, onScreenKey, shownVersion, !(prof && !prof.enabled));

  // Her notes and tool calls in the order they happened, T3 Code's way (src/views/chat-steps.tsx): a line saying how long
  // she worked and how many steps, her words on the way always, the steps between them when shown. A reply still being
  // written counts on from when it started: this page's own clock for one it's streaming, else when it was sent from
  // here, else the owner's message it answers.
  const stepsPref = s.prefs.crewSteps;
  const setStepsPref = (p: "shown" | "hidden") => d({ type: "prefs", prefs: { crewSteps: p } });
  const replyStart = (m: Msg, i: number): number | null => {
    if (!m.pending) return null;
    if (here && m.turn === here.turn) return here.started;
    if (since !== null && i === lastAsst) return since;
    const asked = msgs.slice(0, i).reverse().find((x) => x.role === "user");
    return typeof asked?.ts === "number" && asked.ts > 0 ? asked.ts * 1000 : null;
  };
  const steps = (m: Msg, i: number) => (
    <ChatSteps key={`${chat ?? ""}:${m.turn ?? m.mids?.[0] ?? m.mid ?? i}`} m={m} startedAt={replyStart(m, i)} pref={stepsPref} setPref={setStepsPref}
      note={(text) => <RichText text={text} from={chat} />} from={chat} />
  );
  // The reply's working line under it says nothing the steps already say (the step under way, Thinking, Working), and the
  // running time is said once: on the steps' line when the reply has steps. The steps say it through the pauses between
  // two of them as well, so no line comes and goes under them.
  const listSays = (m: Msg) => !!m.pending && !!m.tools?.length && !m.content && !m.approvals?.some((a) => !a.resolved) && s.prefs.crewSteps !== "hidden";
  const lastMsg = msgs[lastAsst];
  const headTimed = !!lastMsg?.pending && !!lastMsg.tools?.length;
  // A reply's extras (src/views/chat-extras.tsx). Its CHOICE: buttons are live only on the chat's newest message
  // (src/lib/chat-extras.ts newestReply: nothing saved after it, and nothing this page drew after it but an answer that
  // never got a reply), once it's finished and saved (it has its id: one this page just streamed gets it from the
  // history read that follows), while the agent isn't working, in a chat known to be the owner's to write to (its
  // session is in hand with the OS's own source, or this page started it), outside demo mode, with nothing in the box's
  // way (an upload, history that didn't load). A tap sends exactly that text through send(), as typing it and pressing
  // Send does, bound to that reply (server/index.ts refuses it if the chat has moved on or a send to it is still going).
  // While it's on its way it's "sending": quiet, that answer marked. It counts as picked only when the owner's message
  // with that text is really saved after the reply (it has its id); a send that failed, was refused or stopped, or a run
  // that failed before Hermes saved the message, leaves no such message, and the buttons come back. Refused because the
  // chat is busy: they stay quiet, nothing marked, until no send to the chat is going (the page asks the server), then
  // come back if the reply is still the newest. The box keeps what's typed in it. On older replies they're a list, the
  // answer the owner's next saved message said marked.
  const [tappedChoice, setTappedChoice] = useState<{ at: string; text: string; profile: string; sid: string; waiting?: boolean } | null>(null);
  useEffect(() => { // refused as busy: ask until no send to the chat is going, read the chat, and give the buttons back
    const t = tappedChoice;
    if (!t?.waiting) return;
    let live = true, timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      if (!live) return;
      if (sessionRef.current !== t.sid || profileRef.current !== t.profile) return setTappedChoice((x) => (x === t ? null : x));
      try {
        const r = await api<{ running: boolean }>(`/os/api/comms/${t.profile}/sessions/${encodeURIComponent(t.sid)}/running`);
        if (live && !r.running) { await catchUp(t.profile, t.sid); if (live) setTappedChoice((x) => (x === t ? null : x)); return; }
      } catch {}
      if (live) timer = setTimeout(check, 1500);
    };
    timer = setTimeout(check, 1000);
    return () => { live = false; clearTimeout(timer); };
  }, [tappedChoice]);
  const knownWritable = !!s.commsSession && (startedHere.has(flightKey(s.commsProfile, s.commsSession))
    || (!!current && (current.source === "api_server" || current.source === "api")));
  const reply = (m: Msg, i: number) => {
    const mid = m.mid === undefined || m.mid === null || m.mid === "" ? null : String(m.mid);
    const at = `${s.commsProfile}:${s.commsSession}:${mid}`;
    const mine = !!mid && tappedChoice?.at === at;
    // the owner's next message after it that's really saved (has its id): the answer picked
    const next = msgs.slice(i + 1).find((x) => x.role === "user" && x.mid !== undefined && x.mid !== null && x.mid !== "")?.content.trim() ?? null;
    const live = !!mid && newestReply(msgs, i) && !m.pending && !m.failed && !here && !behind && !loading && knownWritable && !s.demo
      && !attachmentsPending && !historyError && !mine;
    return {
      streaming: !!m.pending,
      saved: !!mid,
      choice: { live, picked: mine ? (tappedChoice!.waiting ? null : tappedChoice!.text) : next,
        onPick: async (text: string) => {
          if (!mid || !s.commsSession) return;
          const tap = { at, text, profile: s.commsProfile, sid: s.commsSession };
          setTappedChoice(tap);
          let heard = false;
          await send(text, false, [], undefined, { reply: mid, done: (o) => {
            heard = true;
            if (o === "busy") setTappedChoice((t) => (t === tap ? { ...tap, waiting: true } : t));
            else setTappedChoice((t) => (t === tap ? null : t)); // what the chat now says decides: picked, or back
          } });
          if (!heard) setTappedChoice((t) => (t === tap ? null : t)); // it never went (the box was busy): back
        } },
    };
  };
  // a line from the OS in a chat: the one showing, or (after waiting on something) the one it was asked in
  const system = (content: string, p = profileRef.current, sid = sessionRef.current) => edit(p, sid, (m) => [...m, { role: "system", content }]);
  // a row just before the reply a run is writing (where a Steer goes), or at the end when that reply isn't there
  const beforeTurn = (turn: string, row: Msg) => (m: Msg[]) => {
    const i = m.findIndex((x) => x.turn === turn);
    return i < 0 ? [...m, row] : [...m.slice(0, i), row, ...m.slice(i)];
  };

  const menu = useMemo(() => {
    if (!input.startsWith("/") || input.includes("\n")) return [];
    const word = input.split(" ")[0].toLowerCase();
    return input.includes(" ") ? [] : COMMANDS.filter((c) => c.cmd.startsWith(word));
  }, [input]);
  useEffect(() => setMenuSel(0), [menu.length]);

  // Files the owner hands over land in the agent's inbox (Library/Inbox/<Agent>/From the owner) on this machine — the same place
  // photos he sends it in Discord are captured to. The message carries their paths.
  async function uploadAttachments(batch: AttachmentDraft[], copy?: MessageCopy) {
    const signal = copy?.signal;
    // setFiles belongs to this composer key, even if another chat is selected while a file is uploading.
    const folder = `Inbox/${profile?.name ?? AGENT}/From ${OWNER}`;
    for (const entry of batch) {
      if (!entry.file) continue;
      setFiles((xs) => xs.map((f) => f.id === entry.id ? { ...f, uploading: true, error: undefined } : f));
      try {
        if (copy && !await copy.check()) return;
        const done = await uploadFile(folder, entry.file, { chatAgent: profile?.id, signal });
        if (signal?.aborted) return;
        setFiles((xs) => xs.map((f) => f.id === entry.id ? { ...done, id: entry.id } : f));
        bumpLibrary();
      } catch (e: any) {
        if (signal?.aborted) return;
        setFiles((xs) => xs.map((f) => f.id === entry.id ? { ...f, uploading: false, error: e.message || "Upload failed" } : f));
        toast(d, e.message || "Upload failed", true);
      }
    }
  }
  async function attach(list: FileList | File[]) {
    if (s.demo) return toast(d, "Demo mode — files aren't handed over");
    const batch = [...list].map((file) => ({ id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, file, name: file.name, path: "", abs: "", type: isImage(file.name) ? "image" : "file", size: file.size, uploading: true }));
    if (!batch.length) return;
    setFiles((xs) => [...xs, ...batch]);
    insertNamesAtCursor(batch.map((f) => f.name));
    await uploadAttachments(batch);
  }
  function forwardData(note: string): ForwardData | undefined {
    if (!forwarded?.source) return;
    const original = files.find((f) => f.id === forwarded.attachment);
    return { forwarded: { ...forwarded.source, note }, text: forwarded.text, files: original ? [{ name: original.name, path: original.abs }] : [] };
  }
  function withFiles(text: string) {
    const ready = files.filter((f) => !f.uploading && !f.error && f.abs);
    const ownFiles = ready.filter((f) => f.id !== forwarded?.attachment);
    const lines = ownFiles.map((f) => `- ${f.abs} (${f.type}, ${bytes(f.size)})`).join("\n");
    const body = lines ? `${text || "Here are the files."}\n\n[Files from ${OWNER} — saved on this machine]\n${lines}` : text;
    return { text: body, images: ready.filter((f) => f.type === "image").map((f) => f.abs), ready };
  }
  function acceptFiles(profile: string, sid: string, text: string, ready: AttachmentDraft[]) {
    if (!ready.length) return;
    sentFiles.add(profile, sid, text, ready.map((f) => ({ path: f.abs, name: f.name, type: f.type === "image" ? "image" : "file", size: bytes(f.size) })));
    setFiles((xs) => withoutSentFiles(xs, ready));
  }
  function cancelForward() {
    forwarded?.copy?.stop();
    setNoProject(true);
    if (forwarded?.attachment) setFiles((xs) => xs.filter((f) => f.id !== forwarded.attachment));
    setForwarded(null);
  }

  // A pick applies from the next message. The server checks it against what Hermes offers this profile.
  async function pickRuntime(patch: Partial<CrewChoice>) {
    const next = { ...choice, ...patch };
    const e = effective(cat, next);
    if (patch.model !== undefined && next.effort && !e.efforts.includes(next.effort)) next.effort = "";
    if (!s.commsSession) return setPendingRt(next);
    const p = s.commsProfile, sid = s.commsSession;
    try {
      const saved = await put<any>(runtimeUrl(p, sid), next);
      // the menu under the box is the open chat's: it shows this pick only if that's still the chat it was made for
      // (another chat's own is read when it opens)
      if (profileRef.current === p && sessionRef.current === sid) setRt(saved);
      const who = profile?.name ?? stock("She", Agent);
      if (patch.model !== undefined) system(`${who} answers on **${e.model || HER_DEFAULT}**${e.isDefault ? ` (${HER_DEFAULT})` : ""} from your next message. This chat stays on it until you change it.`, p, sid);
      else toast(d, `Reasoning: ${next.effort ? EFFORT_LABEL[next.effort] ?? next.effort : HER_DEFAULT} from the next message.`);
    } catch (err: any) { toast(d, err.message, true); }
  }

  async function runCommand(line: string): Promise<void> {
    const [cmd, ...rest] = line.trim().split(/\s+/);
    const arg = rest.join(" ");
    const asked = { p: s.commsProfile, sid: s.commsSession }; // where a line that comes after a wait goes
    setInput("");
    switch (cmd.toLowerCase()) {
      case "/new": d({ type: "comms", session: null }); setMsgs([]); return;
      case "/stop": return stop(true);
      case "/secret": return openSecret(line);
      case SEND_WORDS[0]: case SEND_WORDS[1]: case SEND_WORDS[2]: case SEND_WORDS[3]:
        if (!arg) return system(`Usage: \`${cmd} your message\``);
        return dispatch(cmd === "/steer" ? "steer" : cmd === "/queue" ? "queue" : "interrupt", arg);
      case "/clear": { // the screen only; a reply still being written keeps its row, so what comes next of it has somewhere to go
        const l = liveOf(profileRef.current, sessionRef.current);
        edit(profileRef.current, sessionRef.current, (m) => (l ? m.filter((x) => x.turn === l.turn) : []));
        return;
      }
      case "/help": return system(COMMANDS.map((c) => `\`${c.cmd}\` — ${c.hint}`).join("  \n") + "  \n\n`/model`, `/reasoning` and `/context` set this chat through Hermes' API — they never reach the agent as text. Hermes' other slash commands (/restart, /voice, /compress…) run on Discord.");
      case "/model": {
        const who = profile?.name ?? stock("She", Agent);
        if (!cat?.providers.length) return system(`Couldn't load ${who}'s models from Hermes${cat?.error ? ` (${cat.error})` : ""}.`);
        const e = effective(cat, choice);
        if (!arg) return system(`${who} answers on \`${e.model || HER_DEFAULT}\`${e.isDefault ? ` (${HER_DEFAULT})` : " in this chat"}. Pick another in the menu under the box, or \`/model <name>\` · \`/model default\`.\n\n`
          + cat.providers.map((p) => `**${p.name}** — ${p.models.map((m) => `\`${m.id}\``).join(", ")}`).join("\n\n"));
        if (arg.toLowerCase() === "default") return pickRuntime({ model: "", provider: "" });
        const hits = cat.providers.flatMap((p) => p.models).filter((m) => m.id.toLowerCase() === arg.toLowerCase());
        const m = hits.find((h) => h.provider === cat.default.provider) ?? hits[0];
        if (!m) return system(`${who} can't use \`${arg}\`. Type \`/model\` for the list.`);
        return pickRuntime({ model: m.id, provider: m.provider });
      }
      case "/reasoning": {
        const e = effective(cat, choice);
        const level = arg.toLowerCase() === "off" ? "none" : arg.toLowerCase();
        const list = e.efforts.map((x) => `\`${x === "none" ? "off" : x}\``).join(", ");
        if (!arg) return system(`Reasoning in this chat: **${choice.effort ? EFFORT_LABEL[choice.effort] ?? choice.effort : `default (${cat?.default.effort ? EFFORT_LABEL[cat.default.effort] ?? cat.default.effort : "the profile's"})`}**. ${e.efforts.length ? `Levels for ${e.model}: ${list}, or \`default\`.` : `${e.model || "This model"} doesn't take a level.`}`);
        if (level === "default") return pickRuntime({ effort: "" });
        if (!e.efforts.includes(level)) return system(e.efforts.length ? `\`${arg}\` isn't a level for ${e.model}. Try ${list}.` : `${e.model || "This model"} doesn't take a reasoning level.`);
        return pickRuntime({ effort: level });
      }
      case "/context": return system(contextLines(cat, choice, rt?.last ?? null, profile?.name ?? AGENT).join("  \n"));
      case "/agent": {
        const p = prof?.profiles.find((x) => x.name.toLowerCase() === arg.toLowerCase() || x.id === arg.toLowerCase());
        if (!p) return system(`No agent "${arg}". Try: ${prof?.profiles.map((x) => x.name.toLowerCase()).join(", ")}`);
        d({ type: "comms", profile: p.id, session: null }); setMsgs([]); return;
      }
      case "/title":
        if (!s.commsSession || !arg) return system("Usage: `/title New name` inside a chat.");
        try { await api(`/os/api/comms/${asked.p}/sessions/${encodeURIComponent(s.commsSession)}`, { method: "PATCH", json: { title: arg } }); bump(); system(`Renamed to **${arg}**.`, asked.p, asked.sid); }
        catch (e: any) { system(`Rename failed: ${e.message}`, asked.p, asked.sid); }
        return;
      case "/fork":
        if (!asked.sid) return system("Open a chat first.");
        try {
          const f = await post<any>(`/os/api/comms/${asked.p}/sessions/${encodeURIComponent(asked.sid)}/fork`, {});
          // Hermes copies the model name but not the pin's provider or reasoning; carry this chat's pick over whole
          if (f.id && (choice.model || choice.effort)) await put(runtimeUrl(asked.p, f.id), choice).catch((e: any) => toast(d, `The copy is on ${HER_DEFAULT} model: ${e.message}`, true));
          // the copy is the agent's it was forked from, whichever agent is open by now
          bump(); d({ type: "comms", profile: asked.p, session: f.id });
        }
        catch (e: any) { system(`Fork failed: ${e.message}`, asked.p, asked.sid); }
        return;
      case "/skills":
        try {
          const list = await api<any[]>(`/os/api/comms/${s.commsProfile}/skills`);
          system(`**${profile?.name ?? "Agent"} has ${list.length} skills**\n\n` + list.slice(0, 80).map((k) => `- \`${k.name}\`${k.description ? ` — ${k.description.slice(0, 90)}` : ""}`).join("\n"), asked.p, asked.sid);
        } catch (e: any) { system(`Couldn't list skills: ${e.message}`, asked.p, asked.sid); }
        return;
      default:
        // not ours — send it through as text (the agent can still interpret it)
        return send(line, true);
    }
  }

  // A /secret line anywhere in what's going out (behind /queue or any slash word, on a later line) never goes out as
  // chat, whichever way it's sent (Send, Enter, Steer, Queue, Interrupt, the "Just this one" rows, /steer and the like):
  // the private box opens for the name on that line, and nothing after the name is kept. `fromBox`: the words came from
  // the box, which empties (a tapped CHOICE: leaves the box as it is).
  function openSecret(text: string, fromBox = true) {
    if (fromBox) setInput("");
    const c = secretLineCommand(text) ?? { name: "", extra: false };
    if (c.extra) system(ON_THE_BOX);
    setSecret({ name: c.name, profile: s.commsProfile, talk: s.commsSession ?? null });
  }

  /** True when the words look like they hold a key and "Send anyway" wasn't pressed for them: the bar shows, nothing goes. */
  function keyStop(text: string, go: KeyHeld["go"], forwarding = ""): boolean {
    const mine = keyOk.current ? null : findKey(text), theirs = keyOk.current || mine ? null : findKey(forwarding);
    const found = mine ?? (theirs && { what: theirs.what, value: null, forward: true }); // (what's forwarded can't be edited here)
    if (found) setKeyHeld({ ...found, key: composerKey, input, files, mode, forwarded, go });
    return !!found;
  }
  // The press covers exactly what was on screen when it stopped: the words, the files, where and how it goes. Any of it
  // changed since, and the bar goes; `go` is handed this render's own functions, never the ones from back then.
  const keyNow = keyHeld && keyHeld.key === composerKey && keyHeld.input === input && keyHeld.files === files && keyHeld.mode === mode && keyHeld.forwarded === forwarded ? keyHeld : null;
  // (send and dispatch read keyOk before they wait for anything, so it covers this one press and nothing after it)
  function sendAnyway() {
    const held = keyNow;
    setKeyHeld(null);
    if (!held) return;
    keyOk.current = true;
    try { void held.go({ send, dispatch }); } finally { keyOk.current = false; }
  }
  function keyToBox() {
    const value = keyNow?.value;
    setKeyHeld(null);
    if (!value) return;
    setInput((v) => v.replace(value, "").trim()); // (the other words stay in the box)
    setSecret({ name: "", profile: s.commsProfile, talk: s.commsSession ?? null, value });
  }

  // While she's working, every message goes out one of three explicit ways — never silently queued.
  async function dispatch(how: Mode, raw: string) {
    if (starting.current.has(composerKey)) return;
    if (forwarded) return send();
    if (holdsSecretLine(raw)) return openSecret(raw);
    if (keyStop(raw, (now) => now.dispatch(how, raw))) return;
    ghost.drop(); // chat autocomplete: the box is being sent (Steer, Queue, Interrupt)
    if (attachmentsPending || historyError) return toast(d, historyError ? "Load this chat again (Try again) before sending." : "Wait for uploads, or retry/remove failed attachments before sending.", true);
    const me = liveOf(profileRef.current, sessionRef.current); // only this chat's own reply
    if (sendModes && !canSubmitMode(how, !!me, behind, loading)) {
      if (raw) setInput(raw);
      return toast(d, "This chat is reconnecting. Your message is kept; choose Queue or wait for the live controls.", true);
    }
    if (!me) return send(raw, true, [], undefined, undefined, true);
    const accept = (text: string, ready: AttachmentDraft[]) => {
      acceptFiles(me.profile, me.sid, text, ready);
      setInput((value) => value === input ? "" : value);
    };
    float.toEnd();
    const { text, images, ready } = withFiles(raw);
    if (how === "steer") {
      try {
        if (!me.id) throw new Error("run not ready");
        await post(`/os/api/comms/${me.profile}/runs/${me.id}/steer`, { input: text });
        accept(text, ready);
        // into the chat and run it was steered into, wherever the owner is by the time Hermes says yes
        edit(me.profile, me.sid, beforeTurn(me.turn, { role: "user", content: text, steer: "sent" }));
      } catch {
        setInput((value) => value || raw);
        toast(d, `${profile?.name ?? stock("She", Agent)} isn't taking input right now — choose Interrupt or Queue.`, true);
      }
      return;
    }
    const fk = flightKey(me.profile, me.sid), q = queueOf(fk), qid = newQid();
    accept(text, ready);
    if (how === "queue") return setQueue(fk, [...q, { qid, text, images }]);
    // sent as soon as the current run actually ends (run.cancelled), not before: first in the queue, after any before it
    const at = q.findIndex((x) => !x.interrupt);
    setQueue(fk, at < 0 ? [...q, { qid, text, images, interrupt: true }] : [...q.slice(0, at), { qid, text, images, interrupt: true }, ...q.slice(at)]);
    await stop(false, false);
  }

  // Cancel on a queued message: out of its chat's queue by its id, whenever it's pressed before the message is sent
  const unqueue = (qid: string) => {
    const fk = flightKey(profileRef.current, sessionRef.current ?? "");
    setQueue(fk, queueOf(fk).filter((q) => q.qid !== qid));
  };
  // The next message in a chat's queue goes, `delay` ms after its run ended: whichever it is then (one cancelled meanwhile
  // is simply not there), into the chat's transcript as it is then: the screen's, if the chat is the one showing and its
  // screen is its own (it may have gained ids or lines), otherwise the one its last run left. Not while a reply is still
  // being written there (that one's end sends it) or a dropped one is being waited out.
  const advance = (p: string, sid: string, delay: number) => setTimeout(() => {
    const fk = flightKey(p, sid);
    if (liveOf(p, sid) || settling.current.has(fk)) return;
    const [next, ...rest] = queueOf(fk);
    if (!next) return;
    setQueue(fk, rest);
    const shown = plainOf.current === fk && profileRef.current === p && sessionRef.current === sid;
    void send(next.text, true, next.images, { profile: p, sid, msgs: shown ? plainRef.current : left.current.get(fk) ?? [] });
  }, delay);
  // A run whose live view dropped (or that ended without saying so) may still be going: its chat's queue waits until the
  // server says no send to the chat is going (server/comms.ts running). Then the chat is read once more, so the next
  // message writes on in the chat as Hermes saved it (the reply this page only saw part of, whole), and goes. Given up
  // once the queue is empty (cancelled, /stop) or after six hours.
  const settle = (p: string, sid: string) => {
    const fk = flightKey(p, sid), t0 = Date.now();
    if (settling.current.has(fk)) return;
    settling.current.add(fk);
    const check = async () => {
      if (!queueOf(fk).length || Date.now() - t0 > 6 * 3600_000) { settling.current.delete(fk); return; }
      try {
        const r = await api<{ running: boolean }>(`/os/api/comms/${p}/sessions/${encodeURIComponent(sid)}/running`);
        if (!r.running) {
          const asked = genOf(fk), n = ++pulls.current;
          const m = await api<Msg[]>(`/os/api/comms/${p}/sessions/${encodeURIComponent(sid)}/messages`).catch(() => null);
          if (m) {
            const fresh = genOf(fk) === asked;
            left.current.set(fk, fresh ? m : mergeSaved(left.current.get(fk) ?? [], m));
            if (plainOf.current === fk && profileRef.current === p && sessionRef.current === sid && !painting(p, sid) && lands(n)) setMsgs((cur) => (fresh ? m : mergeSaved(cur, m)));
          }
          settling.current.delete(fk);
          advance(p, sid, 0);
          return;
        }
      } catch {}
      setTimeout(check, 1500);
    };
    setTimeout(check, 1000);
  };

  // A message handed over from another view (a decision on a tasking): send it in this new conversation,
  // or just fill the box. Runs once per hand-off, after the profile list has loaded.
  const draftDone = useRef<number | null>(null);
  useEffect(() => {
    const dr = s.crewDraft;
    if (!dr || !prof || dr.nonce === draftDone.current || dr.profile !== s.commsProfile || s.commsSession) return;
    draftDone.current = dr.nonce;
    d({ type: "crewDraftDone" });
    if (dr.fromMessages) {
      // A reviewed copy only. Keep it out of the active project and never merge into an existing draft.
      setNoProject(true);
      if ((!missingForward && (input.trim() || files.length || forwarded)) || !profile || s.demo) {
        toast(d, "Your draft is unchanged. Clear the new chat or choose another agent before sharing.", true);
        return;
      }
      const file = dr.fromMessages.file;
      const attachment = file ? `messages-${dr.nonce}` : null;
      const oldAttachment = missingForward ? forwarded?.attachment : null;
      const draft: ForwardDraft = { text: dr.text, source: dr.fromMessages.source, attachment };
      draft.copy = dr.fromMessages.watch?.(words => {
        if (readDraft<ForwardDraft | null>(forwardKey, null) !== draft) return;
        if (attachment) setFiles(xs => xs.filter(f => f.id !== attachment));
        setForwarded(null);
        toast(d, words);
      });
      setForwarded(draft);
      if (oldAttachment) setFiles((xs) => xs.filter((f) => f.id !== oldAttachment));
      if (file && attachment) {
        const entry: AttachmentDraft = { id: attachment, file, name: visibleText(file.name), path: "", abs: "", type: isImage(file.name) ? "image" : "file", size: file.size, uploading: true };
        setFiles((xs) => [...xs, entry]);
        void uploadAttachments([entry], draft.copy);
      } else void draft.copy?.check("background");
    } else if (!forwarded) {
      if (dr.send) send(dr.text);
      else setInput((x) => (x.trim() && x.trim() !== dr.text.trim() ? `${x.trimEnd()}\n\n${dr.text}` : dr.text)); // (what was being typed stays)
    }
  }, [s.crewDraft?.nonce, s.commsProfile, s.commsSession, prof]);

  // `to`: a message queued behind a reply, sent to that reply's chat when it ends (whichever chat is showing by then),
  // with the rest of its queue, and that chat's transcript to go on writing into
  // `choice`: a tapped CHOICE: answer, bound to the reply it answers (`reply`, its message id); `done` hears once it's
  // over: "busy" when the server turned it down because a send to the chat is still going, otherwise "over" (sent and
  // ended, failed, refused, stopped), after the history read that follows has landed.
  async function send(raw?: string, force = false, imgs: string[] = [], to?: { profile: string; sid: string; msgs: Msg[] },
    choice?: { reply: string; done: (outcome: "busy" | "over") => void }, composer = raw === undefined): Promise<void> {
    if (!to && missingForward) return toast(d, "Pick the message again before sending this draft.", true);
    if (!to && starting.current.has(composerKey)) return;
    if (!to) ghost.drop(); // chat autocomplete: nothing on its way or showing outlives the box being sent (a new chat being made too)
    if (!to && (attachmentsPending || historyError)) return toast(d, historyError ? "Load this chat again (Try again) before sending." : "Wait for uploads, or retry/remove failed attachments before sending.", true);
    let text = (raw ?? input).trim();
    let images = imgs;
    let ready: AttachmentDraft[] = [];
    const sentForward = composer ? forwarded : null;
    if (!text && !(composer && (forwarded || files.some((f) => !f.uploading)))) return;
    if (holdsSecretLine(text)) { // (never chat, forced or not: see openSecret)
      // a message waiting in a queue from before this check (a tab's saved queue): dropped, never sent
      if (to) return system(SECRET_NOT_CHAT, to.profile, to.sid);
      choice?.done("over");
      return openSecret(text, !choice && raw === undefined);
    }
    if (!to && !choice && keyStop(text, (now) => now.send(raw, force, imgs, undefined, undefined, composer), sentForward?.text)) return; // (one from the queue was asked about when it was queued)
    if (!forwarded && !force && text.startsWith("/") && (COMMANDS.some((c) => c.cmd === text.split(/\s+/)[0].toLowerCase()) || text.split(/\s+/)[0].toLowerCase() === "/now")) return runCommand(text);
    if (s.demo) return toast(d, "Demo mode — messages aren't sent to the crew");
    if (sendModes && !to && !force && !canSubmitMode(mode, !!liveOf(profileRef.current, sessionRef.current), behind, loading)) return toast(d, "This chat is reconnecting. Your message is kept; choose Queue or wait for the live controls.", true);
    if (voiceRef.current?.mode === "auto") prime(); // still inside the tap: lets the reply be read aloud when it lands (iPhone)
    if (!to) float.toEnd(); // the reader's own message (a tapped choice too): to the end, to see it go
    const pf = to?.profile ?? profileRef.current;
    let sid = to?.sid ?? sessionRef.current;
    const busy = liveOf(pf, sid);
    if (busy && to) { const k = flightKey(pf, sid!); setQueue(k, [{ qid: newQid(), text, images }, ...queueOf(k)]); return; } // (advance never lets this happen)
    if (busy) {
      if (sentForward) return toast(d, "Open a new chat to send this forward.", true);
      return dispatch(mode, text);
    }
    const data = sentForward ? forwardData(text) : undefined;
    const view = data && forwardView(data);
    if (composer) ({ text, images, ready } = withFiles(data ? forwardInput(text, data.text, data.forwarded, data.files) : text));
    const uploads = data && ready.map(f => f.chatRef);
    if (uploads?.some(ref => !ref) || sentForward?.attachment && !ready.some(f => f.id === sentForward.attachment)) return toast(d, "Choose the files to share again.", true);
    const forwardRequest = data && { forwarded: data.forwarded, text: data.text, uploads,
      attachment: ready.find(f => f.id === sentForward?.attachment)?.chatRef };
    const accept = (sid: string) => {
      acceptFiles(pf, sid, text, ready);
      sentForward?.copy?.stop();
      if (sentForward) settleDraft(forwardKey, sentForward, null, rememberForward);
      if (composer) setInput((value) => value === input ? "" : value);
    };
    // the chat still has messages waiting to go (its reply has only just ended, or a dropped one is being waited out):
    // this one goes after them, in order
    if (!to && sid && (queueOf(flightKey(pf, sid)).length || settling.current.has(flightKey(pf, sid)))) {
      if (sentForward) return toast(d, "Open a new chat to send this forward.", true);
      if (choice) return toast(d, "That answer didn't go: messages are still waiting to send in this chat.", true);
      const k = flightKey(pf, sid);
      setQueue(k, [...queueOf(k), { qid: newQid(), text, images }]);
      accept(sid);
      return;
    }
    // (a message handed over from another view, e.g. a tasking decision, is never quietly made a project chat)
    const inProject = !sid && startIn && !startIn.demo && !s.crewDraft ? startIn : null;
    const projectTurn = !!inProject || pchats.some((c) => isChat(c, pf, sid));
    const newChat = !sid;
    const guardDraft = !to && (newChat || composer);
    if (guardDraft) starting.current.add(composerKey);
    if (sentForward?.copy && !await sentForward.copy.check()) {
      starting.current.delete(composerKey);
      return;
    }
    try {
      if (!sid) {
        // a project chat: the server makes the Hermes session and remembers it as this project's
        const created = inProject ? await post<any>(`/os/api/projects/${inProject.id}/chats`, { profile: pf })
          : await post<any>(`/os/api/comms/${pf}/sessions`, {});
        sid = created.id;
        if (!sid) throw new Error("Hermes did not return a session id");
        if (pendingRt.model || pendingRt.effort) { // the pick made before there was a session: pinned before the first turn
          try { const pinned = await put<any>(runtimeUrl(pf, sid), pendingRt); if (profileRef.current === pf) setRt(pinned); setPendingRt(NO_CHOICE); }
          catch (e: any) { throw new Error(`Not sent — ${e.message}`); }
        }
      }
    } catch (e: any) {
      if (guardDraft) starting.current.delete(composerKey);
      // a message handed over from another view (an ask's Go, a tasking decision) isn't lost: it waits in the box to resend
      if (raw !== undefined && raw.trim()) setInput((value) => value || raw);
      return toast(d, e.message, true);
    }
    // A new session can take time. Check again before releasing its first turn,
    // including a withdrawal whose live event has not reached this tab yet.
    if (newChat && sentForward?.copy && (sentForward.copy.signal.aborted || !await sentForward.copy.check())) {
      starting.current.delete(composerKey);
      return;
    }
    const fk = flightKey(pf, sid!);
    // the chat's transcript to write into: the one handed on by the reply before it, else the screen's when this is
    // the chat showing (a chat still loading starts empty: its history fills in when it lands), else nothing yet
    const shown = profileRef.current === pf && sessionRef.current === sid;
    const me: Live = { profile: pf, sid: sid!, ctrl: new AbortController(), id: null, started: Date.now(),
      turn: `${fk}:${Date.now()}:${Math.random().toString(36).slice(2, 7)}`, msgs: to ? to.msgs : shown ? plainRef.current : [] };
    lives.current.set(fk, me);
    moved(fk);
    if (shown) setFollowing(false); // (a run this page was following has ended: its queue waited for that)
    liveChanged();
    // every change the reply makes goes into its chat's transcript; drawn again only when that chat is the one showing
    const paint = (fn: (list: Msg[]) => Msg[]) => { me.msgs = fn(me.msgs); moved(fk); if (viewKey.current === fk) liveChanged(); };
    const replyRow = (): Msg => ({ role: "assistant", content: "", tools: [], notes: [], order: [], approvals: [], pending: true, turn: me.turn });
    // `make`: what the stream says next is the reply's, so with its row gone from the screen (/clear) it gets a new one
    const patchAssistant = (fn: (m: Msg) => Msg, make = false) => paint((list) => {
      const i = list.findIndex((m) => m.turn === me.turn);
      return i < 0 ? (make ? [...list, fn(replyRow())] : list) : list.map((m, j) => (j === i ? fn(m) : m));
    });
    const patchLive = (fn: (m: Msg) => Msg) => patchAssistant(fn, true);
    // which step of this turn started when (0 first): the OS's own pictures event names a step by it
    let starts = 0;
    paint((m) => [...m, { role: "user", content: view ? forwardWords(view) : text, brief: !!inProject, own: true,
      ...(view && { forwarded: view, ts: Date.now() / 1000,
        files: ready.filter(f => f.id !== sentForward?.attachment).map(f => ({
          path: f.abs, name: f.name, type: f.type === "image" ? "image" as const : "file" as const, size: bytes(f.size),
        })) }) }, replyRow()]);
    const ctrl = me.ctrl;
    inFlight.set(fk, Date.now());
    flightChanged();
    // Hermes sends a keepalive every 10 s, so 45 s of nothing means this page lost the stream (a phone that slept, a
    // network change). Nothing at all in the first 12 s means something on the way is holding it back until the reply is
    // over (a compressing proxy did). Either way let go and follow along instead: the OS keeps reading to the end, so the
    // run isn't interrupted.
    let gotEnd = false, stalled = false, opened = false, gotByte = false, lastByte = Date.now();
    let speechText = "", speechCompleted = false;
    let reply = "", runFailed = false; // the answer's words as they end up on screen (voice mode reads them aloud)
    let refused = "", busyChat = false; // a CHOICE: answer the server wouldn't send: why, in its words, and whether it was busy
    const dog = setInterval(() => { if (Date.now() - lastByte > (gotByte ? 45_000 : 12_000)) { stalled = true; ctrl.abort(); } }, 2000);
    try {
      const r = await fetch(`/os/api/comms/${pf}/sessions/${encodeURIComponent(sid!)}/stream`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ input: text, images, ...(forwardRequest && { forwardData: forwardRequest }), ...(choice ? { choiceFor: choice.reply } : {}) }), signal: ctrl.signal,
      });
      if (!r.ok || !r.body) {
        let why = "", j409 = false;
        try { const j = await r.json(); why = typeof j?.error === "string" ? j.error : j?.error?.message ?? ""; j409 = j?.busy === true; } catch {}
        if (choice && r.status === 409) { refused = why || "That answer wasn't sent: the chat has moved on since that reply."; busyChat = !!j409; }
        throw new Error(why || `Hermes ${r.status}`);
      }
      opened = true;
      accept(sid!);
      if (guardDraft) starting.current.delete(composerKey);
      if (newChat) {
        startedHere.add(fk);
        if (mounted.current && profileRef.current === pf && !sessionRef.current) {
          fresh.current = sid;
          sessionRef.current = sid;
          d({ type: "comms", session: sid });
        }
      }
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = "", event = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        lastByte = Date.now();
        gotByte = true;
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).replace(/\r$/, "");
          buf = buf.slice(nl + 1);
          if (line.startsWith("event:")) { event = line.slice(6).trim(); continue; }
          if (!line.startsWith("data:")) { if (!line) event = ""; continue; }
          let p: any;
          try { p = JSON.parse(line.slice(5)); } catch { continue; }
          const name = event || p.event || p.type || "";
          if (name === "run.completed" || name === "run.failed" || name === "run.cancelled") gotEnd = true;
          if (name === "run.completed") speechCompleted = true;
          if (p.run_id && !me.id) { me.id = p.run_id; liveChanged(); }
          if (name === "assistant.delta") reply += p.delta ?? "";
          else if (name === "assistant.completed") reply = p.content || reply;
          else if (name === "run.failed" || name === "run.cancelled") runFailed = true;
          else if (name === "assistant.commentary" && p.already_streamed) {
            const said = String(p.text ?? "").trim();
            if (said && reply.trimEnd().endsWith(said)) reply = reply.trimEnd().slice(0, -said.length).trimEnd();
          }
          if (name === "assistant.delta") { speechText += String(p.delta ?? ""); patchLive((m) => ({ ...m, thinking: false, content: m.content + (p.delta ?? "") })); }
          else if (name === "tool.progress") patchLive((m) => ({ ...m, thinking: true }));
          else if (name === "assistant.commentary") patchLive((m) => {
            // what she says on the way. If it was already streamed as text, it's the tail of the text so far: lift it out
            // of the answer into its place between the tool calls (left alone if it can't be found there)
            const text = String(p.text ?? "").trim();
            if (!text) return m;
            const tail = m.content.trimEnd();
            if (p.already_streamed && !tail.endsWith(text)) return m;
            return { ...m, content: p.already_streamed ? tail.slice(0, -text.length).trimEnd() : m.content, notes: [...(m.notes ?? []), text], order: [...(m.order ?? []), "n"] };
          });
          else if (name === "tool.started") { const seq = starts++; patchLive((m) => ({ ...m, thinking: false, tools: [...(m.tools ?? []), startedStep(p, Date.now(), seq)], order: [...(m.order ?? []), "t"] })); }
          else if (name === "tool.completed" || name === "tool.failed") {
            patchLive((m) => {
              const tools = [...(m.tools ?? [])];
              const i = finishing(tools, p.tool_name, p.tool_call_id);
              const took = i >= 0 && typeof tools[i].at === "number" ? (Date.now() - tools[i].at!) / 1000 : null; // (stamped when it started)
              if (i >= 0) tools[i] = { ...tools[i], state: name === "tool.failed" ? "failed" : "done", output: p.preview ?? tools[i].output, args: tools[i].args ?? p.args, ...(took !== null && took >= 0 ? { seconds: took } : {}) };
              return { ...m, tools };
            });
          }
          else if (name === LIVE_PICTURES) {
            // a step's pictures, from the rows Hermes saved for this turn (server/step-pictures.ts liveSteps), by the order
            // the steps started: never by the stream's own words or a tool's name
            const got = livePictures(p);
            if (got) patchAssistant((m) => ({ ...m, tools: (m.tools ?? []).map((t) => (t.seq === got.step ? { ...t, pics: got.pics, ...(got.chat ? { chat: got.chat } : {}) } : t)) }));
          }
          else if (name === "approval.request") patchLive((m) => ({ ...m, approvals: [...(m.approvals ?? []), {
            runId: p.run_id ?? me.id, requestId: p.request_id, command: shownStep(p.command), description: p.description ?? p.reason ?? p.title, choices: p.choices ?? ["once", "deny"],
          }] }));
          else if (name === "assistant.completed") { speechText = typeof p.content === "string" && p.content ? p.content : speechText; patchLive((m) => ({ ...m, content: p.content || m.content, model: p.runtime?.model || m.model })); }
          else if (name === "run.failed" || name === "run.cancelled") patchLive((m) => ({ ...m, failed: true, content: m.content || (name === "run.cancelled" ? "Stopped." : p.error?.message ?? p.error ?? "Run failed.") }));
        }
      }
    } catch (e: any) {
      if (guardDraft && !opened) {
        starting.current.delete(composerKey);
        if (raw !== undefined && !choice) setInput((value) => value || raw);
        toast(d, stalled ? "Couldn’t confirm the send. Your draft is still here." : e.message, true);
      }
      // A CHOICE: answer that never reached Hermes (refused, or the send failed before the stream opened): its message and
      // empty reply come back off, so the reply it answers is the newest again with nothing marked. One that stalled
      // may have gone, so it's followed along like any other.
      const nothingWent = (!!choice || composer) && !opened && !stalled;
      if (nothingWent) paint((m) => { // the answer and its empty reply come off
        const i = m.findIndex((x) => x.turn === me.turn);
        if (i < 0) return m;
        let u = i - 1;
        while (u >= 0 && !(m[u].role === "user" && !m[u].steer)) u--;
        return m.filter((_, j) => j !== i && j !== u);
      });
      else if (e.name !== "AbortError") patchAssistant((m) => ({ ...m, failed: true, content: m.content || e.message }));
      else if (!stalled) patchAssistant((m) => ({ ...m, failed: true, content: m.content || "Stopped." })); // the owner's Stop
      if (choice && nothingWent && !refused) toast(d, "That answer didn't go. Tap it again, or type it.", true);
    }
    clearInterval(dog);
    inFlight.delete(fk);
    flightChanged();
    // the stream ended without the run's end (dropped, or stalled): the reply is still coming, so follow along for it —
    // also when it stalled before a single event (no run id yet), which used to leave the reply looking finished
    const dropped = !gotEnd && (stalled || (opened && !ctrl.signal.aborted));
    // (how long the reply took, by this page's clock, once its run has said it ended; the history brings the server's)
    const took = gotEnd ? (Date.now() - me.started) / 1000 : null;
    patchAssistant((m) => ({ ...m, pending: false, thinking: false, tools: m.tools?.map((t) => (t.state === "running" ? { ...t, state: "done" } : t)),
      ...(took !== null && took >= 0 ? { seconds: took } : {}),
      ...(dropped ? { failed: false, notes: [...(m.notes ?? []), "The live view dropped — following along until the reply lands."], order: [...(m.order ?? []), "n"] } : {}) }));
    // the run is over: its transcript goes to the screen if its chat is the one drawn (and to the message queued behind
    // it, below). Read aloud only then too: never once Crew has been left or another chat is open, and never twice
    // (Robin's read-aloud first; voice mode's own only when that didn't read it).
    const drawn = mounted.current && viewKey.current === fk;
    if (lives.current.get(fk) === me) lives.current.delete(fk);
    if (queueOf(fk).length) left.current.set(fk, me.msgs); else left.current.delete(fk); // (what the next queued message writes on in)
    moved(fk);
    if (drawn) { setMsgs(me.msgs); plainOf.current = fk; }
    liveChanged();
    if (dropped && profileRef.current === me.profile && sessionRef.current === me.sid) setFollowing(true);
    // voice mode "Read replies aloud": the answer is read as soon as it's done, if its chat is still the one on screen
    if (gotEnd && !runFailed && reply.trim() && voiceRef.current?.mode === "auto" && drawn)
      say(`crew:${me.profile}:${me.sid}:auto`, reply);
    bump();
    // The history read again. A refused answer: the chat as it is now. A turn that ended: only ids for the rows this page
    // drew (bindLatest; the reply's CHOICE: buttons and live pages wait for its id, src/views/chat-extras.tsx), never
    // the transcript replaced.
    if (refused) toast(d, refused, true);
    const onScreen = profileRef.current === me.profile && sessionRef.current === me.sid;
    const stopped = opened && !gotEnd && !stalled && ctrl.signal.aborted;
    const reread = !onScreen ? Promise.resolve() : refused ? catchUp(me.profile, me.sid) : gotEnd || stopped ? bindLatest(me.profile, me.sid) : Promise.resolve();
    const told = choice ? reread.finally(() => choice.done(busyChat ? "busy" : "over")) : null;
    if (inProject) reloadProjects();
    if (projectTurn) setTimeout(reloadProjects, 1500); // the transcript lands in the project's Chats/ just after
    setRtRev((x) => x + 1); // the context meter reads this turn's usage
    // what's queued in the chat goes next: once the run has said it ended (or never started: refused, or failed before
    // the stream opened). One that may still be going (its live view dropped, or it ended without saying so) is waited out.
    const head = queueOf(fk)[0];
    if (head) {
      if (gotEnd || (!opened && !stalled)) advance(me.profile, me.sid, head.interrupt ? 600 : 300);
      else settle(me.profile, me.sid);
    }
    await told; // a tapped answer's caller hears how it went before this returns
  }

  // abortStream=false lets Hermes finish the run cleanly (it emits run.cancelled) so the next turn can't overlap it.
  async function stop(clearQueue = true, abortStream = true) {
    if (clearQueue && sessionRef.current) setQueue(flightKey(profileRef.current, sessionRef.current), []); // (also between one reply and the next)
    const me = liveOf(profileRef.current, sessionRef.current); // this chat's reply only
    if (!me) return;
    const id = me.id;
    if (id) await post(`/os/api/comms/${me.profile}/runs/${id}/stop`, {}).catch(() => {});
    if (abortStream || !id) me.ctrl.abort();
    else setTimeout(() => { if (lives.current.get(flightKey(me.profile, me.sid)) === me) me.ctrl.abort(); }, 8000);
  }

  // Export: the whole chat as Markdown (server/projects.ts chatExport, the project save's format), to paste into another
  // AI, download, or keep in the Library. Read from Hermes when the menu opens, so it's everything, not just what's on
  // screen (after /clear too), and it's there by the time a menu item is tapped: Safari only copies inside the tap.
  // The one place the way a message goes out while the agent works is picked: the list the arrow beside Send opens
  // (with a row of the three under the box and the other two as buttons beside Send).
  // The list's top part says what Enter does from now on (remembered). With a message typed while the agent works, a
  // second part sends just that one another way and leaves the pick alone: what the two buttons beside Send did.
  const modesTitle = `While ${profile?.name ?? Agent} is working`;
  const modesOpen = useMenuOpen(modesTitle);
  const box = useRef<HTMLTextAreaElement>(null);
  const selRef = useRef<TextSelection | null>(null);
  const grow = useComposerGrow(box, input);
  const phone = usePhone();
  // Chat autocomplete (Settings → Features → Chat autocomplete, off until the owner turns it on): grey words after the
  // box's text suggest how it ends, Tab takes them (components/GhostText.tsx). Never in a box that can't send.
  const ghost = useGhostText({ on: has("chatComplete") && writable(current), text: input, setText: setInput, box, chat: composerKey, hold: menu.length > 0 });
  const rememberSel = () => {
    const el = box.current;
    if (el) selRef.current = { start: el.selectionStart ?? el.value.length, end: el.selectionEnd ?? el.value.length };
  };
  const insertNamesAtCursor = (names: string[]) => {
    if (!names.length) return;
    const el = box.current;
    const sel = el && document.activeElement === el
      ? { start: el.selectionStart ?? el.value.length, end: el.selectionEnd ?? el.value.length }
      : selRef.current;
    let nextCursor = 0;
    setInput((cur) => {
      const res = insertFileRefs(cur, sel, names);
      nextCursor = res.cursor;
      selRef.current = { start: res.cursor, end: res.cursor };
      return res.text;
    });
    requestAnimationFrame(() => {
      const target = box.current;
      if (!target) return;
      target.setSelectionRange(nextCursor, nextCursor);
    });
  };
  // after a pick the next key is the message's: Enter sends it, it doesn't reopen the list. A pick made with a finger
  // (whatever opened the list) gets no keyboard popped up.
  const toBox = () => { const by = document.documentElement.dataset.input; if (by !== "touch" && by !== "pen") box.current?.focus(); };
  const modesShown = sendModes || !!here;
  // The list is about one moment: the reply going on (or none) when it was opened. That reply ending, or the next one
  // starting, closes it, so a row can't act on a turn it wasn't offered for.
  const modesFor = useRef<Live | null>(null);
  useEffect(() => { if (modesOpen && (!modesShown || modesFor.current !== (here ?? null))) closeMenu(); }, [modesOpen, modesShown, here]);
  // what a "just this one" row sends is the box as it is when the row is picked (dictation can add words while the list is open)
  const nowRef = useRef({ input, dispatch });
  nowRef.current = { input, dispatch };
  function openModes(e: React.MouseEvent<HTMLButtonElement>) {
    if (modesOpen) return closeMenu(); // the arrow shuts its own list
    const draft = input.trim(), run = here ?? null;
    modesFor.current = run;
    const modes = sendModes ? COMPOSER_MODES : (["steer", "interrupt", "queue"] as Mode[]);
    const picks: MenuItem[] = modes.map((m) => ({ label: MODE_PICK[m], note: MODE_HINT[m][0].toUpperCase() + MODE_HINT[m].slice(1), on: mode === m, onClick: () => { setMode(m); toBox(); } }));
    const once: MenuItem[] = here && draft ? ["sep", ...modes.filter((m) => m !== mode).map((m) => ({ label: `Just this one: ${MODE_PICK[m]}`, onClick: () => {
      const now = nowRef.current, text = now.input.trim();
      if (liveOf(profileRef.current, sessionRef.current) !== run) return toast(d, `${profile?.name ?? Agent} finished before that went out. Your message is still in the box.`, true);
      if (text) now.dispatch(m, text);
      toBox();
    } }))] : [];
    // above the arrow first (the composer sits at the bottom of the window), right edges in line
    openMenuFrom(e.currentTarget, [...picks, ...once], modesTitle, "end", "above");
  }
  const exported = useRef<{ sid: string; md: Promise<ChatExport> } | null>(null);
  // The chat's own menu (the header's ⋯). The chat is read as Markdown when it opens: Safari only copies inside the tap.
  const moreAt = useRef<HTMLSpanElement>(null);
  const [bringing, setBringing] = useState(false);
  function chatMenu(): MenuItem[] | null {
    const sid = s.commsSession, name = profile?.name ?? AGENT;
    const out: MenuItem[] = [];
    if (agent) out.push({ label: `About ${name}`, onClick: () => d({ type: "open", tab: { id: `agent:${agent.id}`, kind: "agent", view: "agents", title: agent.name, payload: { id: agent.id } } }) });
    if (!sid && desk && has("rooms")) out.push({ label: "New Room", hint: "several at once", onClick: () => d({ type: "crewRoom", id: "new" }) });
    if (!sid) return out.length ? out : null;
    if (writable(current) && !s.demo && allProjects.length > 0) out.push({ label: chatProject ? "Move to another project…" : "Put it in a project…", onClick: pickProject });
    if (has("rooms")) out.push({ label: "Bring someone in…", onClick: () => setBringing(true) });
    const md = api<ChatExport>(`/os/api/comms/${s.commsProfile}/sessions/${encodeURIComponent(sid)}/markdown`);
    md.catch(() => {}); // a failure is shown when an item is picked
    exported.current = { sid, md };
    if (out.length) out.push("sep");
    out.push({ label: "Copy as Markdown", hint: "the whole chat", onClick: () => exportAs("copy") }, { label: "Download the chat", onClick: () => exportAs("download") });
    if (has("library")) out.push({ label: "Save the chat to Library", onClick: () => exportAs("library") });
    return out;
  }
  // which project this chat belongs to: a list of its own, from the same button
  function pickProject() {
    const btn = moreAt.current?.querySelector("button");
    if (!btn) return;
    openMenuFrom(btn, [
      { label: "No project", on: !chatProject, onClick: () => assignProject("") },
      ...allProjects.filter((p) => p.status !== "done" || p.id === chatProject?.id).map((p) => ({ label: p.name, on: p.id === chatProject?.id, onClick: () => assignProject(p.id) })),
    ], "Project", "end");
  }
  async function exportAs(how: "copy" | "download" | "library") {
    const x = exported.current;
    if (!x) return;
    try {
      if (how === "copy") {
        const ok = await copyLater(x.md.then((r) => r.markdown));
        return toast(d, ok ? `Copied the whole chat (${(await x.md).turns} messages)` : "Couldn't copy it. Download it instead.", !ok);
      }
      const { name, markdown } = await x.md;
      const file = new File([markdown], name, { type: "text/markdown" });
      if (how === "download") {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(file);
        a.download = name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
        return;
      }
      const [up] = await uploadTo("Chats", [file]);
      toast(d, `Saved to Library: ${up.path}`);
    } catch (e: any) { toast(d, `Export failed: ${e.message}`, true); }
  }

  // marked answered in the chat it was asked in, wherever the owner is by the time Hermes says yes (found by the request,
  // not by where it sat on screen)
  async function answer(a: Approval, choice: string) {
    const p = s.commsProfile, sid = s.commsSession;
    const same = (x: Approval) => x === a || (!!a.requestId && x.requestId === a.requestId && x.runId === a.runId);
    try {
      await post(`/os/api/comms/${p}/runs/${a.runId}/approval`, { choice, request_id: a.requestId });
      edit(p, sid, (list) => list.map((m) => (m.approvals?.some(same) ? { ...m, approvals: m.approvals.map((x) => (same(x) ? { ...x, resolved: choice } : x)) } : m)));
    } catch (e: any) { toast(d, e.status === 409 ? e.message : "Your answer didn't go through. Try again.", true); } // (409: the OS says why, in plain words)
  }
  // how one ended, when it was answered on another screen or ran out (Approvals has it: server/chat-approvals.ts)
  const endedElsewhere = (a: Approval) => a.requestId ? held?.history.find((x) => x.chat?.request === a.requestId && x.chat?.profile === s.commsProfile) : undefined;

  if (prof && !prof.enabled) return <Empty title="Crew Chat Is Off">{`The Hermes API isn't configured on this host.${stock(" It runs on the Mira VM.", "")}`}</Empty>;
  const readOnly = !writable(current);
  const CHOICE_LABEL: Record<string, string> = { once: "Allow once", session: "Allow for this chat", deny: "Deny" };
  const ENDED: Record<string, string> = { denied: "Told no", expired: "Time ran out, so it was told no" };
  const howItEnded = (x: NonNullable<ReturnType<typeof endedElsewhere>>) => x.outcome === "approved" ? allowed(x) : ENDED[x.outcome] ?? "Not waiting any more";
  // the agents a reply can go to (Send to agent): every one with a working key on this OS
  const sendTo = (prof?.profiles ?? []).filter((p) => p.ok);
  const menuBelow = (el: HTMLElement, items: MenuItem[], title: string) => openMenuFrom(el, items, title);
  // Send to agent: a new chat with the agent picked, the reply in its box; nothing goes until it's sent there
  const sendItems = (text: string): MenuItem[] => sendTo.map((p) => ({ label: p.name, onClick: () => {
    d({ type: "crewDraft", profile: p.id, text: `From a chat with ${profile?.name ?? AGENT}:\n\n${text}`, send: false });
  } }));
  const sendToAgent = (el: HTMLElement, text: string) => menuBelow(el, sendItems(text), "Send to agent");
  const quote = (text: string) => { const t = text.trim(); const cut = t.length > 600 ? `${t.slice(0, 600).trimEnd()}…` : t; return cut.split("\n").map((l) => `> ${l}`).join("\n"); };
  // Select text: the reply's words marked, to trim and copy. (Held with a finger it's a menu, so its words can't be
  // selected then, components/ContextMenu.tsx data-ctx: that's off until the selection goes.)
  const selectReply = (reply: Element | null) => {
    const body = reply?.querySelector(".crew-reply-body"), sel = getSelection();
    if (!reply || !body || !sel) return;
    reply.removeAttribute("data-ctx");
    const range = document.createRange();
    range.selectNodeContents(body);
    sel.removeAllRanges();
    sel.addRange(range);
    const over = () => { if (!getSelection()?.isCollapsed) return; reply.setAttribute("data-ctx", ""); document.removeEventListener("selectionchange", over); };
    document.addEventListener("selectionchange", over);
  };
  const copyReply = (text: string) => void copyText(text).then((ok) => toast(d, ok ? "Copied" : "Couldn't copy it", !ok));
  const readReply = (id: string, text: string, on: boolean) => { if (on) return stopSpeaking(); prime(); say(id, text); };
  const replyMenu = (reply: Element | null, text: string): MenuItem[] => [
    // Reply: this reply quoted at the top of the box, the cursor after it
    ...(readOnly ? [] : [{ label: "Reply", onClick: () => { setInput((cur) => `${quote(text)}\n\n${cur}`); toBox(); } }]),
    { label: "Select text", onClick: () => selectReply(reply) },
    // Ask about this: a new chat with this agent, the reply quoted in its box
    { label: "Ask about this", onClick: () => d({ type: "crewDraft", profile: s.commsProfile, text: `${quote(text)}\n\n`, send: false }) },
  ];
  const replyMore = (el: HTMLElement, text: string) => menuBelow(el, replyMenu(el.closest(".crew-reply"), text), "This reply");
  // a finger (or the Pencil) held on a reply: everything the row under it has for a mouse, in one menu. What has its own
  // press (a link, a picture, a button) keeps it, and a mouse's right-click stays the browser's.
  const replyHold = (e: React.MouseEvent, text: string, id: string, on: boolean) => {
    if (!["touch", "pen"].includes(document.documentElement.dataset.input ?? "") || (e.target as Element).closest("a, button, summary, img, video, audio")) return;
    const x = e.clientX, y = e.clientY;
    openMenu(e, [
      { label: "Copy", onClick: () => copyReply(text) },
      ...(voice ? [{ label: on ? "Stop reading" : "Read aloud", onClick: () => readReply(id, text, on) }] : []),
      ...(sendTo.length > 0 ? [{ label: "Send to agent…", onClick: () => openMenuAt(x, y, sendItems(text), "Send to agent") }] : []),
      ...replyMenu(e.currentTarget, text),
    ]);
  };

  // the Crew page's new chat (desk): the question and this same box in the middle, until the first message goes (crew.css)
  const newHere = desk && !s.commsSession && !msgs.length && !loading && !historyError;
  const pickAgent = (to: string) => {
    if (to === s.commsProfile) return;
    // what's typed goes along with the pick, unless that agent's new chat has words of its own already
    const there = `${draftKey("crew", to, null, startIn?.id ?? null)}:text`;
    if (input.trim() && !readDraft<string>(there, "").trim()) { writeDraft(there, input, holdsSecretLine(input) || keyIn(input) ? false : undefined); setInput(""); }
    d({ type: "comms", profile: to, session: null, project: s.crewNewProject }); // (only who it goes to changes: its project stays)
  };
  if (pick) pick.current = pickAgent;

  return (
    <div className={`studio chat-float-host ${newHere ? "crew-fresh" : ""}`} style={{ position: "relative" }}
      onDragOver={(e) => { if (hasFiles(e) && !readOnly) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDragging(false); }}
      onDrop={(e) => { if (!hasFiles(e)) return; e.preventDefault(); setDragging(false); if (!readOnly) attach(e.dataTransfer.files); }}>
      {dragging && <div className="drop-overlay"><div className="display tool-title">Drop to hand files to {profile?.name ?? AGENT}</div></div>}
      {/* the header: the chat's name, who it's with and what they're on (or the project it's in), a call, and one menu */}
      <ToolHead className="chat-top" lead={<Portrait id={agentId(s.commsProfile)} name={profile?.name ?? AGENT} size="sm" working={agent?.status === "working"} />}
        title={current?.title || (s.commsSession ? "Chat" : "New Chat")}
        sub={<>
          <span className="ellipsis" title={agent?.currentTask ?? undefined}>{[profile?.name ?? AGENT, readOnly && current?.source ? `on ${sourceLabel(current.source)}` : null, agent?.currentTask ? `working on ${agent.currentTask}` : null].filter(Boolean).join(" · ")}</span>
          {/* the project's name opens where it left off (its pop-up ends with the way to the project page) */}
          {chatProject && s.commsSession && <LeftOffOpener p={chatProject} chat={{ profile: s.commsProfile, session: s.commsSession }} />}
        </>}>
        <RealtimeVoiceButton key={s.commsProfile} agentId={s.commsProfile} />
        {(agent || s.commsSession) && <span ref={moreAt}><Menu label="More for this chat" align="end" items={chatMenu} /></span>}
      </ToolHead>
      {bringing && s.commsSession && <BringIn profile={s.commsProfile} session={s.commsSession} title={current?.title || null} agentName={profile?.name ?? AGENT} close={() => setBringing(false)} />}
      {has("school") && /^[0-9a-f-]{36}$/.test(new URLSearchParams(location.search).get("essayChat") ?? "") && <div className="banner" style={{ flexWrap: "wrap" }}><span>Essay chat handoff — review the prompt before sending. Replies are not saved as essay revisions automatically.</span><a className="btn" href="/?school=essays">Return to Essays</a></div>}
      <OpenedFind target={`comms:${s.commsProfile}:${s.commsSession}`} root={findRoot} scroller={scroller} version={msgs} />
      <div className="studio-grid" ref={scroller}>
        <div ref={findRoot} className="crew-thread" data-media-scope>
          {msgs.map((m, i) => (
            <div key={i} className={`crew-turn crew-turn-${m.role}`} role="group" aria-label={m.role === "user" ? OWNER : m.role === "assistant" ? profile?.name ?? "Agent" : undefined}
              title={[m.brief && "Sent with a short project brief in front (the project, its folder, where to save)", m.note && `Sent with a short note telling ${profile?.name ?? "the agent"} what this chat can show`].filter(Boolean).join("\n") || undefined}>
              {m.role === "system" ? (
                <div className="crew-aside"><Markdown source={m.content} /></div>
              ) : m.role === "user" && m.secret ? (
                <SecretReceipt agent={profile?.name ?? AGENT} kind={m.secret.kind} say={m.secret.say} />
              ) : (
                <>
                  {/* a line over a message only when there's something to say about how it went out */}
                  {m.role === "user" && (m.steer || askedOnCall(m.content) !== null) && <div className="crew-turn-head" data-nofind>
                    {m.steer && <CornerDownRight size={12} aria-hidden />}
                    {askedOnCall(m.content) !== null && <span>asked on a call</span>}
                    {m.steer === "sent" && <span>{`steered into ${stock("her", "the")} current task`}</span>}
                    {m.steer === "queued" && <span>{`queued, sends when ${stock("she finishes", "they finish")}`}</span>}
                    {m.steer === "interrupt" && <span>{`interrupting, sends once ${stock("she stops", "they stop")}`}</span>}
                    {m.steer === "queued" && m.qid && <Button kind="ghost" size="sm" className="crew-unqueue" onClick={() => unqueue(m.qid!)}>Cancel</Button>}
                  </div>}
                  {steps(m, i)}
                  {/* the same card as Crew → Approvals (src/views/approvals.tsx): Deny at the left, Allow once (the main
                      one) at the right, the stronger allows between */}
                  {m.approvals?.map((a, j) => {
                    const end = a.resolved ? `Answered: ${CHOICE_LABEL[a.resolved] ?? a.resolved}` : endedElsewhere(a) ? howItEnded(endedElsewhere(a)!) : null;
                    const step = plainStep(a.description ?? "");
                    const blank = !readable(a.command); // (nothing to read: only ever told no, as everywhere else)
                    return (
                    <article key={j} className={`ap-card crew-ap ${end ? "done" : ""}`} aria-label={`${profile?.name ?? "Agent"} needs your OK: ${step.title}`}>
                      <div className="ap-head"><ShieldAlert size={14} className="signal-text" /><span className="ap-who">{end ?? `${profile?.name ?? "Agent"} needs your OK`}</span></div>
                      <div className="ap-title">{step.title}</div>
                      {step.why && <div className="ap-meta"><span>{step.why}</span></div>}
                      {!blank && <pre className="ap-cmd code">{a.command}</pre>}
                      {!end && blank && <p className="ap-foot muted">{ONLY_NO}</p>}
                      {!end && (
                        <div className="ap-acts">
                          {cardChoices(a.choices, blank).map((c) => <Button key={c} kind={c === "once" ? "primary" : "default"} className="ap-btn" onClick={() => answer(a, c)}>{CHOICE_LABEL[c] ?? c}</Button>)}
                        </div>
                      )}
                    </article>
                  ); })}
                  {m.role === "assistant"
                    ? <div className="crew-reply" style={{ opacity: m.failed ? 0.8 : 1 }} {...(!m.pending && !m.failed && m.content.trim() !== "" ? { "data-ctx": "", onContextMenu: (e: React.MouseEvent) => replyHold(e, m.content, sayId(i), speaking.id === sayId(i) || (speaking.id === autoId && i === lastAsst)) } : {})}>
                        {m.content ? <div className="crew-reply-body"><RichText text={m.content} from={chat} crew={reply(m, i)} /></div> : null}
                        {onUseReply && m.content.trim() && !m.pending && !m.failed && <button className="btn sm essay-use-reply" onClick={() => onUseReply(m.content)}>Review reply in draft editor</button>}
                        {m.pending && !followLine && !listSays(m) && (
                          <div className={`crew-working ${m.content ? "after" : ""}`}>
                            <span className="dot working" />
                            {m.approvals?.some((a) => !a.resolved && !endedElsewhere(a)) ? "Waiting for your OK" : m.thinking ? "Thinking" : underWay(m) ?? (m.content ? "Writing" : "Working")}
                            {/* (with steps, the running time is on the steps' own line above, never twice) */}
                            {started && !m.tools?.length ? ` · ${elapsed(started)}` : ""}
                          </div>
                        )}
                        {/* under a finished reply when it's pointed at or tabbed to: Copy · Read aloud (with a voice) ·
                            Send to agent, then More (Reply, Select text, Ask about this) and the model that answered. With
                            a finger the same list is a hold on the reply (replyHold). */}
                        {!m.pending && !m.failed && m.content.trim() !== "" && (() => {
                          const id = sayId(i), on = speaking.id === id || (speaking.id === autoId && i === lastAsst);
                          return (
                            <div className={`crew-acts ${on ? "on" : ""}`} data-nofind>
                              <IconButton label="Copy" title="Copy this reply" icon={<Copy size={14} />} onClick={() => copyReply(m.content)} />
                              {voice && <span className="crew-say">
                                <IconButton label={on ? "Stop reading" : "Read aloud"} pressed={on}
                                  icon={on ? (speaking.state === "loading" ? <Loader2 size={14} className="spin" /> : <Square size={12} fill="currentColor" />) : <Volume2 size={14} />}
                                  onClick={() => readReply(id, m.content, on)} />
                              </span>}
                              {sendTo.length > 0 && <Button kind="ghost" size="sm" aria-haspopup="menu" title="Hand this reply to an agent in a new chat (nothing is sent until you send it)"
                                onClick={(e) => sendToAgent(e.currentTarget, m.content)}>Send to agent</Button>}
                              <IconButton label="More" icon={<MoreHorizontal size={14} />} aria-haspopup="menu" onClick={(e) => replyMore(e.currentTarget, m.content)} />
                              {m.model && <span className="crew-model" title="The model that answered">{m.model}</span>}
                            </div>
                          );
                        })()}
                      </div>
                    : <>
                      <OwnerMessage text={askedOnCall(m.content) ?? m.content} owner={OWNER} forwarded={m.forwarded} at={m.ts}
                        files={m.files ?? (m.forwarded ? undefined : sentFiles.get(s.commsProfile, s.commsSession, m.content))} from={chat} dim={m.steer === "queued"} />
                      {m.forwarded && typeof m.forwarded === "object" && <div className={`crew-acts kept ${speaking.id === sayId(i) ? "on" : ""}`} data-nofind>
                        <IconButton label="Copy" icon={<Copy size={14} />} onClick={() => copyReply(m.content)} />
                        {voice && !holdsPrivateReplyLine(m.content) && <IconButton label={speaking.id === sayId(i) ? "Stop reading" : "Read aloud"} icon={speaking.id === sayId(i) ? <Square size={12} fill="currentColor" /> : <Volume2 size={14} />} onClick={() => {
                          if (holdsPrivateReplyLine(m.content)) return;
                          if (speaking.id === sayId(i)) return stopSpeaking();
                          prime(); say(sayId(i), m.content, true);
                        }} />}
                        {!readOnly && has("jot") && !s.demo && !holdsPrivateReplyLine(m.content) && <Menu label="More" items={[{ label: "Save to Jot", onClick: () => {
                          if (holdsPrivateReplyLine(m.content)) return;
                          void post("/os/api/jot", { kind: "note", text: m.content }).then(() => toast(d, "Saved to Jot"), () => toast(d, "Couldn't save to Jot. Try again.", true));
                        } }]} />}
                      </div>}
                    </>}
                </>
              )}
            </div>
          ))}
          {/* the secret card: this agent's requests for a key, raised in this chat or anywhere, above the working line; once
              saved, the OS tells the agent itself and its receipt is in the history (a request's quiet row here goes then) */}
          {has("crew") && <SecretCards profile={s.commsProfile} session={s.commsSession} shown={receipts} />}
          {has("approvals") && <ChatApprovals profile={s.commsProfile} session={s.commsSession} shown={msgs.flatMap((m) => m.approvals?.flatMap((a) => a.requestId ?? []) ?? [])} />}
          {followLine && (
            <div className="crew-following">
              <span className="dot working" />
              {profile?.name ?? Agent} is still working on this{since !== null && !headTimed ? ` · ${elapsed(since)}` : ""}
            </div>
          )}

          {!msgs.length && loading && <div className="crew-following">Loading this chat…</div>}
          {historyError && <div className="banner alert" role="alert">Couldn't load this chat: {historyError}
            <Button size="sm" onClick={() => retryHistory((n) => n + 1)}>Try again</Button>
          </div>}
          {!msgs.length && !loading && !historyError && (startIn ? (
            <Empty title={`New chat in ${startIn.name}`} action={<Button onClick={() => setNoProject(true)}>Make it an ordinary chat</Button>}>
              {profile?.name ?? AGENT} starts with a short brief on the project, and the chat is saved in its Chats folder.
            </Empty>
          ) : desk ? <p className="crew-need" role="heading" aria-level={2}>What do you need?</p> : (
            <Empty title={`Chat with ${profile?.name ?? AGENT}`}>Type / for commands.</Empty>
          ))}
        </div>
      </div>
      <div className="composer crew-composer chat-float" ref={floatBox}>
        {menu.length > 0 && (
          <div className="palette crew-slash" style={{ position: "absolute", bottom: "100%", width: 460, maxHeight: 300, marginBottom: 8 }}>
            <div className="palette-list">
              {menu.map((c, i) => (
                <button key={c.cmd} className={`palette-item ${i === menuSel ? "on" : ""}`} onMouseEnter={() => setMenuSel(i)}
                  onMouseDown={(e) => { e.preventDefault(); setInput(c.cmd + " "); }}>
                  <ChevronRight size={12} /><span className="mono">{c.cmd}</span><span className="hint">{c.hint}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        {readOnly ? (
          <div className="banner"><span className="grow">This chat is on {sourceLabel(current?.source ?? "")}. Reply there, or start a new one here.</span>
            <Button size="sm" onClick={() => d({ type: "comms", session: null })}>New chat</Button></div>
        ) : (
          <>{keyNow && <KeyGuard what={keyNow.what} hint={keyNow.value ? undefined : keyNow.forward ? "It's in the message you're forwarding." : "Add it as a file in the Vault instead."} onSend={sendAnyway} onCancel={() => { setKeyHeld(null); box.current?.focus(); }}>
            {keyNow.value && <Button size="sm" kind="primary" onClick={keyToBox}>Save it privately</Button>}
          </KeyGuard>}
          <div className="composer-box" data-expand={grow.dataExpand} data-busy={here || behind ? "" : undefined}>
            <ComposerExpandToggle mode={grow.mode} tall={grow.tall} onToggle={grow.toggle} />
            {files.length > 0 && (
              <div className="refs" style={{ paddingTop: 12, paddingRight: 36, flexWrap: "wrap" }}>
                {files.map((f, i) => (
                  <div key={f.id} className="chip composer-file" title={f.abs || f.name}>
                    {f.type === "image" && f.path ? <img src={thumbUrl(f.path, 60)} alt="" style={{ width: 18, height: 18, objectFit: "cover" }} /> : <FileText size={12} />}
                    <span className="ellipsis composer-file-name" role="button" tabIndex={0} title={`Insert [${f.name}] into message`}
                      onClick={() => { insertNamesAtCursor([f.name]); toBox(); }}
                      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); insertNamesAtCursor([f.name]); toBox(); } }}
                      style={{ maxWidth: 180, cursor: "pointer" }}>{f.name}</span>
                    <span className="dim" style={{ overflowWrap: "anywhere" }} role={f.error ? "alert" : undefined}>{f.uploading ? "uploading…" : f.error || bytes(f.size)}</span>
                    {f.error && f.file && <button type="button" className="link-btn" onClick={() => uploadAttachments([f], forwarded?.attachment === f.id ? forwarded.copy : undefined)} title={`Try ${f.name} again`}>Try again</button>}
                    {!f.uploading && forwarded?.attachment !== f.id && <IconButton className="composer-file-x" label={`Remove ${f.name}`} icon={<X size={11} />} onClick={() => { setFiles((x) => x.filter((_, j) => j !== i)); setInput((cur) => removeFileRef(cur, f.name)); }} />}
                  </div>
                ))}
              </div>
            )}
            {forwarded && <div className="refs">
              <div className="grow">{missingForward
                ? <><div>Pick the message again to send it with your note.</div>
                    <LinkButton onClick={() => d({ type: "view", view: "messages" })}>Open Messages</LinkButton></>
                : <ForwardQuote view={forwardView(forwardData("")!)} />}</div>
              <IconButton label="Remove forwarded material" icon={<X size={14} />} onClick={cancelForward} />
            </div>}
            <textarea ref={box} data-draft={`${composerKey}:text`} value={input} onChange={(e) => { ghost.typed(); setInput(e.target.value); rememberSel(); }} rows={2}
              onSelect={() => { rememberSel(); ghost.caret(); }} onClick={() => { rememberSel(); ghost.caret(); }} onKeyUp={() => { rememberSel(); ghost.caret(); }}
              onBlur={() => { rememberSel(); ghost.blur(); }}
              onCompositionStart={() => ghost.compose(true)} onCompositionUpdate={() => ghost.compose(true)} onCompositionEnd={() => ghost.compose(false)}
              onPaste={(e) => { ghost.paste(); if (e.clipboardData.files.length) { e.preventDefault(); attach(e.clipboardData.files); } }}
              placeholder={forwarded ? "Add a note (optional)" : here && phone ? `${profile?.name ?? Agent} is working…` : here ? `${profile?.name ?? stock("She", Agent)} is working. Enter will ${MODE_LABEL[mode].toLowerCase()} (${MODE_HINT[mode]})` : `Message ${profile?.name ?? AGENT}${newHere ? ", or paste a link" : ""}`}
              onKeyDown={(e) => {
                if (ghost.onKeyDown(e)) return; // Tab or → takes the grey words, Esc drops them
                if (ghost.isComposing() || e.nativeEvent.isComposing || e.keyCode === 229) return; // an input method's own keys: Enter there picks a word, it never sends
                if (menu.length) {
                  if (e.key === "ArrowDown") { e.preventDefault(); setMenuSel((x) => Math.min(x + 1, menu.length - 1)); return; }
                  if (e.key === "ArrowUp") { e.preventDefault(); setMenuSel((x) => Math.max(x - 1, 0)); return; }
                  if (e.key === "Tab" || (e.key === "Enter" && input.trim() !== menu[menuSel].cmd)) { e.preventDefault(); setInput(menu[menuSel].cmd + " "); return; }
                  if (e.key === "Escape") { setInput(""); return; }
                }
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); }
              }} />
            {ghost.layer}
            <div className="composer-bar">
              {newHere && sendTo.length > 1 && <Menu className="crew-to" caret kind="ghost" size="sm" label="Who this goes to" text={profile?.name ?? AGENT} icon={<Portrait id={agentId(s.commsProfile)} name={profile?.name ?? AGENT} size="sm" />}
                items={() => [...sendTo.map((p) => ({ label: p.name, on: p.id === s.commsProfile, onClick: () => pickAgent(p.id) })), ...(has("rooms") ? ["sep" as const, { label: "Several at Once…", hint: "New Room", onClick: () => d({ type: "crewRoom", id: "new" }) }] : [])]} />}
              {!here && <>
                <CrewRuntimePick cat={cat} choice={choice} last={rt?.last ?? null} name={profile?.name ?? AGENT} onChange={pickRuntime}
                  onInfo={() => system(contextLines(cat, choice, rt?.last ?? null, profile?.name ?? AGENT).join("  \n"))} />
              </>}
              {/* (the mic and the paperclip stay with the controls at the left) */}
              {voice && config?.speech && <Suspense fallback={null}><MicButton where="crew" onError={(m) => toast(d, m, true)}
                onText={(t) => setInput((x) => (x.trim() ? `${x.trimEnd()} ${t}` : t))} /></Suspense>}
              <IconButton label="Attach files" title="Attach files (or drop or paste them in)" icon={<Paperclip size={14} />} onClick={() => fileInput.current?.click()} />
              <input ref={fileInput} type="file" multiple hidden onChange={(e) => { if (e.target.files) attach(e.target.files); e.target.value = ""; }} />
              <span className={sendNote ? "muted composer-status" : "grow"} role={sendModes ? "status" : undefined}>{sendNote}</span>
              <span className="composer-actions">{/* Stop and Send stay together at the right, on a phone's second row too */}
              {here && <Button onClick={() => stop(true)} title="Stop and drop queued messages" icon={<Square size={12} />}><span className="stop-word">Stop</span></Button>}
              <span className={`send-split ${sendModes ? "atlas-composer-modes" : ""}`}>
              {sendModes ? <button className="btn primary" disabled={missingForward || attachmentsPending || !!historyError || (!forwarded && !input.trim() && !files.some((f) => !f.uploading)) || !canSubmitMode(mode, !!here, behind, loading)} onClick={() => (here || behind ? dispatch(mode, input.trim()) : send())} title={here || behind ? MODE_HINT[mode] : undefined}>
                <span className="send-word">{here || behind ? MODE_LABEL[mode] : "Send"}</span> <ArrowUp size={13} />
              </button> : <button className="btn primary" disabled={missingForward || attachmentsPending || !!historyError || (!forwarded && !input.trim() && !files.some((f) => !f.uploading))} onClick={() => (here ? dispatch(mode, input.trim()) : send())} title={here ? MODE_HINT[mode] : undefined}>
                <span className="send-word">{here ? MODE_LABEL[mode] : "Send"}</span> <ArrowUp size={13} />
              </button>}
              {modesShown && <button type="button" className="btn" aria-haspopup="menu" aria-expanded={modesOpen} onClick={openModes}
                aria-label={`How a message goes out while ${profile?.name ?? Agent} is working. Now: ${MODE_PICK[mode]}`}
                title={`${MODE_PICK[mode]}: ${MODE_HINT[mode]}. Change how a message goes out while ${stock("she's", "they're")} working (remembered)`}><ChevronUp size={13} /></button>}
              </span>
              </span>
            </div>
          </div></>
        )}
      </div>
      <JumpToLatest float={float} hidden={menu.length > 0 || modesOpen} />
      {secret && <SecretBox profile={secret.profile} agent={prof?.profiles.find((x) => x.id === secret.profile)?.name ?? AGENT} talk={secret.talk} initialName={secret.name} initialValue={secret.value}
        onClose={() => setSecret(null)} onSaved={(r, told) => {
          const at = secret;
          setSecret(null);
          // the quiet row in that chat at once: "Mira told name only" until the OS's own receipt comes into its history,
          // or "Mira not told"; a pop-up only when the owner has left the chat by the time it lands (J5)
          boxSaved({ id: r.id, profile: at.profile, talk: at.talk, agent: prof?.profiles.find((x) => x.id === at.profile)?.name ?? AGENT, say: r.say, told });
          if (!shown.current || profileRef.current !== at.profile || (sessionRef.current ?? null) !== at.talk) toast(d, r.say);
        }} />}
    </div>
  );
}
