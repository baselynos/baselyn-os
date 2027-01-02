import { OWNER } from "../lib/instance";
// Messages (engine: server/messages.ts, docs/MESSAGES.md): sealed chat with another person on their own OS. The side
// panel lists the people you're linked with (and your invites); the main area is one person's thread, Add a person, or,
// on a phone with nobody picked, the list itself. The owner's alone: no agent, family, viewer or caller sign-in sees it.
//
// What the screen never does: keep a locked note's value anywhere but this component's memory (no draft, no storage, no
// browser autofill or password saving), fetch anything about a link before the owner asks (Show preview), or show a
// server refusal it didn't write (a 500 is a plain line, src/lib/messages-data.ts `said`).
import { StudioButton } from "../studio/Studio";
import { received } from "../studio/skin";
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Globe, Images, Sticker, Image as Photo, Music2, ArrowUp, Mic, Paperclip, Search, Check, ChevronLeft, CircleHelp, Copy, Eye, EyeOff, Hourglass, Lock, MoreHorizontal, Plus, RotateCcw, ShieldAlert, ShieldCheck, Trash2, UserPlus, KeyRound, WifiOff, X, CirclePlay } from "lucide-react";
import { useStore, toast } from "../lib/store";
import { api, ApiError, del, post, put } from "../lib/api";
import { ask, last, open, refused } from "../lib/answers";
import { personUrl } from "../lib/chat-ahead";
import { has, INSTANCE } from "../lib/instance";
import { usePhone, isPhone } from "../lib/viewport";
import { SideSection } from "../components/SideSection";
import { Button, copyText, Empty, EmptyLine, Field, IconButton, Menu, PageHead, Sec, Seg, Tabs } from "../components/ui";
import { needsTimeBreak, newestSent, onlyEmoji, timeBreak } from "../lib/chat-rhythm";
import { confirmBox } from "../components/Dialog";
import { openMenuFrom, type MenuItem } from "../components/ContextMenu";
import { draftKey, useDraft } from "../lib/drafts";
import { REMOVED_TAIL, removedLine, TRY_AGAIN, undoStatus } from "../lib/message-undo";
import { CHECK_AGAIN, DONT_SEND, SEND_ORIGINAL, START_FRESH } from "../lib/message-send";
import { findKey } from "../lib/secret-shape";
import { KeyGuard, useKeyStop } from "../components/KeyGuard";
import { useBrowserMessagesRead } from "../lib/messages-read-browser";
import { useBrowserMessageText } from "../lib/messages-send-browser";
import { useData, useFeatureRev } from "../lib/data";
import { messagesOff, reloadMessages, removalHistory, said, standing, threadSummary, useMessages } from "../lib/messages-data";
import { mailboxPreview, mailboxRows, mailboxTabs, type MailboxTab, DEFAULT_CHOICES, SECRET_CHOICES, LIMITS, LOCKED_EXPIRY, NEEDS_HTTPS, type ItemView, type LockedExpiry, type Overview, type PersonView, type Thread } from "../lib/messages";
import { MessageMenu, useMessageMenu, useUndo } from "./message-undo";
import { AgentAction, forAgent, QuickMedia } from "./message-actions";
import { ReactButton, ReactionBadge, useReactions } from "./message-reactions";
import { ProjectCover, ShareComposer, SharedItem } from "./message-shares";
import { Avatar, MessagePrivacy, FindPerson, useMessagePresence } from "./message-network";
import { Covered, SafetyDialog } from "./message-safety";
import "./messages.css";

type D = ReturnType<typeof useStore>["d"];
const fail = (d: D, e: unknown, fallback: string) => toast(d, said(e, fallback), true);
const enc = encodeURIComponent;
const base = (id: string) => `/os/api/messages/people/${enc(id)}`;

/** A time as people say it: "3:42 PM" today, "Mon 3:42 PM" this week, "Dec 2, 3:42 PM" before. */
function when(at: number, h12: boolean, now = Date.now()) {
  const d = new Date(at), today = new Date(now);
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: h12 });
  if (d.toDateString() === today.toDateString()) return time;
  if (now - at < 6 * 86_400_000 && at < now) return `${d.toLocaleDateString("en-US", { weekday: "short" })} ${time}`;
  return `${d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(d.getFullYear() !== today.getFullYear() ? { year: "numeric" } : {}) })}, ${time}`;
}
/** The whole date and time, for a tooltip, on the owner's clock (12 or 24 hours) like every time on this screen. */
const fullWhen = (at: number, h12: boolean) =>
  new Date(at).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", hour12: h12 });
const nameOf = (p: PersonView) => p.name || "Someone";
const live = (p: PersonView) => p.state === "active" || p.state === "asked" || p.state === "waiting";

// ── side panel ───────────────────────────────────────────
export function MessagesSide() {
  const { s, d } = useStore();
  const { data, error } = useMessages();
  useFeatureRev();
  const open = (id: string) => { d({ type: "messagesPerson", id }); if (isPhone()) d({ type: "side", open: false }); };
  if (messagesOff()) return <></>;
  return (
    <>
      <PeopleList data={data} error={error} here={s.messagesPerson} open={open} />
      {data && <InvitesSection data={data} d={d} h12={s.prefs.clock === "12h"} />}
      {data && !data.network && <div className="side-section msg-me">
        <span className="label dim">You appear as</span>
        <div className="msg-me-name ellipsis">{data.me.name}</div>
      </div>}
    </>
  );
}

function PeopleList({ data, error, here, open }: { data: Overview | null; error: string | null; here: string | null; open: (id: string) => void }) {
  const [filter, setFilter] = useState("");
  const [tab, setTab] = useState<MailboxTab>("Recent");
  if (error && !data) return <EmptyLine>{error}</EmptyLine>;
  if (!data) return <EmptyLine>Loading…</EmptyLine>;
  const rows = mailboxRows(data.people, tab, filter);
  const counts = { Recent: 0, Unread: mailboxRows(data.people, "Unread", "").length, Requests: mailboxRows(data.people, "Requests", "").length };
  const empty = filter.trim() ? "No matching chats" : tab === "Requests" ? "No requests yet"
    : tab === "Unread" ? "You’re all caught up." : counts.Requests ? "Open Requests to review your connections." : "Your chats will appear here.";
  return <div className="msg-recents">
    {data.network?.deletePending && <p role="status" className="msg-p">Messages stopped. Your OS will finish deleting the account when the mailbox is back.</p>}
    {data.network?.hidePending && <p role="alert" className="msg-p">Your profile may still appear in search. Open Message Privacy to retry.</p>}
    <div className="msg-find">
      <label className="search-field msg-filter"><Search size={14} aria-hidden /><input className="input" type="search" value={filter} autoComplete="off" placeholder="Search" aria-label="Search chats" onChange={(e) => setFilter(e.target.value)} /></label>
      <IconButton disabled={data.network?.deletePending} label="Add a person" icon={<UserPlus size={16} />} onClick={() => open("new")} />
    </div>
    <Tabs className="msg-tabs" label="Filter chats" value={tab} onChange={setTab}
      items={mailboxTabs.map((name) => ({ id: name, label: name, count: counts[name], countNew: true }))} />
    {rows.map((p) => <PersonRow key={p.id} p={p} here={here === p.id} open={() => open(p.id)} />)}
    {!rows.length && <EmptyLine>{empty}</EmptyLine>}
    {data.network && <MessagePrivacy row network={data.network} name={data.me.name} />}
  </div>;
}

function PersonRow({ p, here, open }: { p: PersonView; here: boolean; open: () => void }) {
  const { s } = useStore();
  const line = standing(p);
  const preview = mailboxPreview(p);
  const Mark = preview?.icon === "lock" ? Lock : preview?.icon === "photo" ? Photo : preview?.icon === "mic" ? Mic : preview?.icon === "music" ? Music2 : preview?.icon ? Paperclip : null;
  const sharedSkin=received(preview?.text);
  const subtitle = sharedSkin?'Skin · '+sharedSkin.name:preview?.text || line || "No messages yet";
  const ago = p.lastAt ? Math.max(0, Date.now() - p.lastAt) : 0;
  const stamp = ago < 60_000 ? "now" : ago < 3600_000 ? Math.floor(ago / 60_000) + "m" : ago < 86400_000 ? Math.floor(ago / 3600_000) + "h" : ago < 604800_000 ? Math.floor(ago / 86400_000) + "d" : Math.floor(ago / 604800_000) + "w";
  const quiet = !live(p);
  return (
    <button data-warm={`person:${p.id}`} className={`row msg-row ${here ? "selected" : ""} ${p.unread ? "unread" : ""} ${quiet ? "quiet" : ""}`} onClick={open} aria-current={here || undefined} title={nameOf(p) + (p.online ? " · Online" : "")}>
      <Avatar p={p} />
      <span className="msg-row-text">
        <span className="msg-row-top">
          <span className="ellipsis msg-row-name">{nameOf(p)}</span>
          {p.online && <span className="msg-online-text">Online</span>}
          {p.checked && <ShieldCheck size={12} className="msg-checked-mark" aria-label="Check words compared" />}
          {p.lastAt && <time className="msg-stamp" title={fullWhen(p.lastAt, s.prefs.clock === "12h")}>{stamp}</time>}
        </span>
        <span className={`msg-row-line ${p.mismatch || p.unconfirmed || p.state === "keyChanged" ? "alert" : ""}`}>
          {preview?.cover && <span className="msg-mini-cover"><ProjectCover title={preview.cover} /></span>}
          {Mark && <Mark size={15} aria-hidden />}
          <span className="ellipsis">{subtitle}</span>
          {p.state === "asked" ? <span className="count msg-badge">New</span>
            : p.unread > 0 ? <span className="count msg-unread" aria-label={`${p.unread} unread`}>{p.unread > 99 ? "99+" : p.unread}</span>
            : (p.unconfirmed || p.away) && p.state === "active" ? <WifiOff size={13} className="msg-away-mark" aria-label={p.unconfirmed ? "Can't confirm this link right now" : "Can't reach their OS right now"} /> : null}
        </span>
      </span>
    </button>
  );
}

function InvitesSection({ data, d, h12 }: { data: Overview; d: D; h12: boolean }) {
  const now = Date.now();
  const open = data.invites.filter((i) => !i.used && i.expiresAt > now);
  if (!open.length) return null;
  const cancel = async (id: string) => {
    try { await del(`/os/api/messages/invites/${enc(id)}`); reloadMessages(0); toast(d, "Invite cancelled. It can't be used now."); }
    catch (e) { fail(d, e, "Couldn't cancel that invite. Try again in a moment."); }
  };
  return (
    <SideSection id="messages.invites" label="Invites Not Used Yet">
      {open.map((i) => (
        <div key={i.id} className="row sub msg-invite" title={`Made ${fullWhen(i.createdAt, h12)}`}>
          <Hourglass size={12} aria-hidden />
          <span className="ellipsis">Runs out {when(i.expiresAt, h12)}</span>
          <IconButton label="Cancel this invite" icon={<X size={12} />} onClick={() => void cancel(i.id)} />
        </div>
      ))}
    </SideSection>
  );
}

// ── main area ────────────────────────────────────────────
export function MessagesMain() {
  const { s, d } = useStore();
  const phone = usePhone();
  const { data, error } = useMessages();
  useFeatureRev();
  useMessagePresence(s.view === "messages" && !s.bottomMax && !s.demo && !!data?.network && data.network.mode !== "local" && !messagesOff());
  // switched off (here or from elsewhere): no thread, no opened value, nothing of it stays mounted
  if (messagesOff()) return <></>;
  if (data?.network?.deletePending && s.messagesPerson === "new") return <Intro />;
  if (s.messagesPerson === "new") return <div className="flush-scroll"><AddPerson /></div>;
  if (s.messagesPerson) return <ThreadView id={s.messagesPerson} key={s.messagesPerson} />;
  // nobody picked: on a phone the list itself (tap in, Back comes out); on a computer, where to start
  // (an invite not used yet shows under them, so it can be cancelled without opening the side panel)
  const h12 = s.prefs.clock === "12h";
  if (phone && data && !data.people.length) return <div className="flush-scroll"><Intro /><InvitesSection data={data} d={d} h12={h12} /></div>;
  if (phone || (data?.people.length && !s.sideOpen)) return (
    <div className="flush-scroll msg-phone-list">
      <div className="msg-phone-head">
        <span className="display tool-title">Messages</span>
      </div>
      <PeopleList data={data} error={error} here={null} open={(id) => d({ type: "messagesPerson", id })} />
      {data && <InvitesSection data={data} d={d} h12={h12} />}
    </div>
  );
  return <div className="flush-scroll"><Intro /></div>;
}

function Intro() {
  const { d } = useStore();
  const { data } = useMessages();
  const none = !!data && !data.people.length;
  if (data?.network?.deletePending) return <Empty title="Messages Stopped">Your OS will finish deleting your account when the mailbox is back. You can still read your chats.</Empty>;
  return (
    <div className="page msg-page msg-intro">
      <Empty title={none ? "No one yet" : "Pick a chat"} action={<Button kind={none ? "primary" : "default"} onClick={() => d({ type: "messagesPerson", id: "new" })}>Add a person</Button>}>
        {none ? "Chat with someone who has their own OS. Only their OS can open what you send. Agents see only what you share with them." : undefined}
      </Empty>
      {data?.network && none && <MessagePrivacy network={data.network} name={data.me.name} />}
    </div>
  );
}

// ── Add a person ─────────────────────────────────────────
/** A box as tall as what's in it (an invite is long; no line of it is cut off or hidden behind a scroll). */
function useGrow(value: string) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => { el.style.height = "auto"; el.style.height = `${el.scrollHeight + 2}px`; };
    fit();
    // (again when the room's width changes, a phone turned: its height alone changing is this box growing)
    let w = el.clientWidth;
    const again = () => { if (el.clientWidth !== w) { w = el.clientWidth; requestAnimationFrame(fit); } };
    addEventListener("resize", again);
    return () => removeEventListener("resize", again);
  }, [value]);
  return ref;
}
function AddPerson() {
  const { s, d } = useStore();
  const phone = usePhone(), h12 = s.prefs.clock === "12h";
  const { data } = useMessages();
  const [address, setAddress] = useState("");
  const [otherAddress, setOtherAddress] = useState(false);
  const [made, setMade] = useState<{ code: string; expiresAt: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState("");
  const [joinErr, setJoinErr] = useState<string | null>(null);
  const [makeErr, setMakeErr] = useState<string | null>(null);
  // the question about an invite on the owner's own network: the very invite it was asked for and the address it named
  const [local, setLocal] = useState<{ host: string; code: string } | null>(null);
  const asked = useRef(0); // each ask, and each change to the box, makes an answer to an earlier one out of date

  const give = !data?.address || otherAddress;
  const make = async () => {
    setBusy(true); setMakeErr(null);
    try {
      const r = await post<{ code: string; invite: { expiresAt: number } }>("/os/api/messages/invites", give && address.trim() ? { url: address.trim() } : {});
      setMade({ code: r.code, expiresAt: r.invite.expiresAt });
      reloadMessages(0);
    } catch (e) { setMakeErr(said(e, "Couldn't make an invite. Try again in a moment.")); } finally { setBusy(false); }
  };
  const copy = async (text: string) => {
    const ok = await copyText(text);
    toast(d, ok ? "Copied." : "Couldn't copy it. Select the text and copy it yourself.", !ok);
  };
  // Continue sends the invite the question was about, with the address it named: never whatever is in the box now
  const join = async (yes: { host: string; code: string } | null = null) => {
    const sent = yes?.code ?? code.trim(), n = ++asked.current;
    setBusy(true); setJoinErr(null);
    try {
      const r = await post<{ person: PersonView }>("/os/api/messages/join", { code: sent, ...(yes ? { local: yes.host } : {}) });
      reloadMessages(0); // (linked whatever came since: the list shows them)
      if (n !== asked.current) return;
      setCode(""); setLocal(null);
      d({ type: "messagesPerson", id: r.person.id });
    } catch (e: any) {
      if (n !== asked.current) return; // an answer for an earlier paste
      if (e?.data?.confirm === "local" && typeof e.data.host === "string") setLocal({ host: e.data.host, code: sent });
      else setJoinErr(said(e, "Couldn't use that invite. Try again in a moment."));
    } finally { if (n === asked.current) setBusy(false); }
  };
  const letGo = () => { asked.current++; setLocal(null); setBusy(false); };
  const pasted = code.trim();
  const madeBox = useGrow(made?.code ?? ""), pasteBox = useGrow(code);
  return (
    <div className="page msg-page">
      <PageHead title="Add a Person"
        back={phone && <Button kind="ghost" size="sm" className="msg-page-back" icon={<ChevronLeft size={15} />} onClick={() => d({ type: "messagesPerson", id: null })}>Back</Button>} />
      {data && <FindPerson data={data} />}

      <section className="msg-add">
        <Sec label="Make an Invite" />
        <p className="msg-p">Send it to someone with their own OS. They paste it there, then you compare check words, so you both know nobody is in between.</p>
        {!made && <>
          {data?.address && !otherAddress
            ? <p className="msg-p quiet">Their OS will reach yours at {data.address.replace(/^https?:\/\//, "")}. <button type="button" className="link-btn" onClick={() => setOtherAddress(true)}>Use another address</button></p>
            : <Field label="Where your OS answers" className="msg-wide-field"
                hint={data && !data.address ? "Your OS doesn't have an address set that another OS can reach. Type the address yours answers on (ask whoever set up your OS if you're not sure). A public address must start with https://." : "A public address must start with https://."}>
                <input className="input msg-wide" value={address} placeholder="https://os.example.com" inputMode="url" autoComplete="off" spellCheck={false} onChange={(e) => setAddress(e.target.value)} />
              </Field>}
          {makeErr && <div className="banner alert msg-banner" role="alert">{makeErr}</div>}
          <Button kind={pasted ? "default" : "primary"} disabled={busy || (give && !address.trim())} onClick={() => void make()}>Make an invite</Button>
        </>}
        {made && <>
          <textarea ref={madeBox} className="textarea mono msg-code" readOnly value={made.code} rows={3} aria-label="Your invite" onFocus={(e) => e.currentTarget.select()} />
          <div className="msg-actions">
            <Button kind={pasted ? "default" : "primary"} onClick={() => void copy(made.code)}>Copy</Button>
            <Button kind="ghost" onClick={() => setMade(null)}>Make another</Button>
          </div>
          <p className="msg-p">It works once, and only for 24 hours (until {when(made.expiresAt, h12)}). A text or an email is fine. Then compare check words on a call or in person.</p>
        </>}
      </section>

      <section className="msg-add">
        <Sec label="I Have an Invite" />
        {/* locked while it's being tried or the question about it is out: what's answered is about what's in the box */}
        <textarea ref={pasteBox} className="textarea mono msg-code" value={code} rows={3} aria-label="Paste an invite" placeholder="Paste the whole invite here" autoComplete="off" spellCheck={false}
          readOnly={busy || !!local} onChange={(e) => { asked.current++; setCode(e.target.value); setJoinErr(null); setLocal(null); }} />
        {joinErr && <div className="banner alert msg-banner" role="alert">{joinErr}</div>}
        {local && <div className="banner msg-banner msg-confirm" role="alert" ref={(e) => { if (e && isPhone()) e.scrollIntoView({ block: "nearest" }); }}>
          <ShieldAlert size={15} aria-hidden />
          <span>This invite points at an address on your own network: <b className="mono">{local.host}</b>. Only continue if you expect that.</span>
          <span className="msg-confirm-acts">
            <Button size="sm" kind="ghost" onClick={letGo}>Cancel</Button>
            <Button size="sm" kind="primary" disabled={busy} onClick={() => void join(local)}>Continue</Button>
          </span>
        </div>}
        {!local && <Button kind={pasted ? "primary" : "default"} disabled={busy || !pasted} onClick={() => void join()}>Use this invite</Button>}
      </section>
    </div>
  );
}

// ── one person's thread ──────────────────────────────────
type Pane = null | "nickname" | "check" | "remove";
type Mode = "text" | "locked" | "ask" | "want" | "share" | "voice" | "gif";
/** What a locked note's form opens with: a key caught on its way out as text, or the request it answers. Memory only. */
type Seed = { secret?: string; label?: string; for?: string };

/** The page is what the owner is looking at: its tab in front and its window with the focus (said again whenever either
 *  changes). */
function useLooking() {
  const now = () => document.visibilityState === "visible" && document.hasFocus();
  const [on, set] = useState(now);
  useEffect(() => {
    const f = () => set(now());
    addEventListener("focus", f); addEventListener("blur", f); document.addEventListener("visibilitychange", f);
    return () => { removeEventListener("focus", f); removeEventListener("blur", f); document.removeEventListener("visibilitychange", f); };
  }, []);
  return on;
}
function usePicturePreviews() {
  const connection = (navigator as Navigator & { connection?: EventTarget & { saveData?: boolean } }).connection;
  const [allowed, set] = useState(false);
  useEffect(() => {
    const update = () => set(!connection?.saveData && document.visibilityState === "visible");
    document.addEventListener("visibilitychange", update);
    connection?.addEventListener("change", update);
    update();
    return () => {
      document.removeEventListener("visibilitychange", update);
      connection?.removeEventListener("change", update);
    };
  }, [connection]);
  return allowed;
}

function ThreadView({ id }: { id: string }) {
  const { s, d } = useStore();
  const phone = usePhone();
  const { data } = useMessages();
  const [t, setT] = useState<Thread | null>(null);
  const [remembered, setRemembered] = useState(false); // it's the last read's, shown while this one is on its way
  const [err, setErr] = useState<string | null>(null);
  const [pane, setPane] = useState<Pane>(null);
  const [safety, setSafety] = useState<"block" | "report">();
  const [shared, setShared] = useState(false);
  const [held, setHeld] = useState<string | null>(null); // the message whose time and actions a held finger brought up
  const [mode, pickMode] = useState<Mode>("text");
  const [seed, setSeed] = useState<Seed | null>(null);
  const setMode = useCallback((m: Mode, with_?: Seed) => { setSeed(with_ ?? null); pickMode(m); }, []);
  const seedTaken = useCallback(() => setSeed((was) => (was?.secret ? { ...was, secret: undefined } : was)), []); // (the form has the key: no copy stays here)
  const newRows = useRef(new Set<string>());
  const scroller = useRef<HTMLDivElement>(null);
  const asked = useRef(0), onPage = useRef<Thread | null>(null), stick = useRef(true);
  // A page older than what this tab has seen is read again at once, twice at most. An OS brought back from an
  // older copy stays behind until the live line reconnects and starts the count over.
  const behind = useRef(0);
  const h12 = s.prefs.clock === "12h";

  const history = removalHistory(id);
  const show = useCallback((next: Thread) => {
    const items = next.items.map(row => history.apply(row));
    for (const row of items) {
      if (row.removed) newRows.current.delete(row.id);
      else if (row.dir === "in" && row.seq > next.read && !row.mine?.readAt) newRows.current.add(row.id);
    }
    onPage.current = { ...next, items };
    setT(onPage.current);
  }, [history]);
  // how far back the owner has asked to see (Show earlier): the place (seq) of the first message wanted on the page
  const floor = useRef<number | undefined>(undefined), loading = useRef(0);
  const displayed = useRef(history.generation);
  const observe = useCallback((page: Thread) => {
    const change = history.observe(page.person.undoRevision ?? 0, page.undoIds);
    if (change === "changed" || change === "reset") {
      // A gap or reconnect requires fresh copies of *all* loaded pages. Keep
      // their place while rebuilding. Ordinary changes drop the earlier pages.
      if (displayed.current === history.generation) floor.current = undefined;
      threadSummary(page.person);
      const now = onPage.current;
      if (now && now.items.some(row => !row.removed && history.has(row.id)))
        show({ ...now, previews: {} });
    }
    return change;
  }, [history, show]);
  const load = useCallback(async (first?: boolean): Promise<void> => {
    const n = ++asked.current;
    loading.current = n; // superseded reads no longer block a mailbox refresh
    let generation = history.generation;
    try {
      const r = await (first === true ? open : ask)<Thread>(personUrl(id));
      if (n !== asked.current) return;
      if (generation !== history.generation) return void load();
      const change = observe(r);
      if (change === "stale") return behind.current++ < 2 ? void load() : undefined;
      generation = history.generation; // this page can itself report a gap
      // the earlier pages the owner had shown are read again too, by place, down to the first one wanted: nothing that
      // came meanwhile is missing between them and the newest page, and every state on them (read, opened…) is fresh
      const want = floor.current, items = [...r.items];
      let more = r.more, previews = r.previews;
      while (want !== undefined && more && items.length && items[0].seq > want) {
        const e = await api<Thread>(`${base(id)}?before=${items[0].seq}&limit=200`);
        if (n !== asked.current) return;
        // A removal between pages makes even the newest page obsolete.
        if (generation !== history.generation) return void load();
        const moved = observe(e);
        if (moved === "stale" && behind.current++ >= 2) return;
        if (moved !== "same") return void load();
        if (!e.items.length) { more = false; break; }
        items.unshift(...e.items); previews = { ...e.previews, ...previews }; more = e.more;
      }
      const kept = want === undefined ? items : items.filter((i) => i.seq >= want);
      const merge = change === "same" && displayed.current === history.generation;
      displayed.current = history.generation;
      behind.current = 0;
      show({ ...r, items: kept, more: more || kept.length < items.length, previews: merge ? { ...onPage.current?.previews, ...previews } : previews });
      setErr(null); setRemembered(false);
    } catch (e) {
      if (n !== asked.current) return;
      if (generation !== history.generation) return void load();
      // gone on the OS (forgotten elsewhere), or not ours to read any more: nothing of it stays on the screen
      if (refused(e)) {
        // A chat forgotten before the stream opened has no live event to
        // clear the old mailbox preview. Refresh it on confirmed loss only.
        if (onPage.current) reloadMessages(0);
        onPage.current = null;
        setT(null);
      }
      setErr(said(e, "This chat can't be opened right now."));
    } finally { if (loading.current === n) loading.current = 0; }
  }, [id, observe, show]);
  const summary = data?.people.find(x => x.id === id);
  const mailboxRevision = summary?.undoRevision ?? 0;
  useLayoutEffect(() => {
    // The chat as it was last read here shows at once, unless something was taken back since. Nothing in it counts as
    // read until the page's own read is in.
    const had = last<Thread>(personUrl(id));
    if (had && (had.person.undoRevision ?? 0) >= Math.max(history.revision, mailboxRevision)) { show(had); setRemembered(true); }
    void load(true);
    return () => { asked.current++; onPage.current = null; };
  }, [load]);
  // The mailbox has no IDs. Join a read already on its way. Its answer is
  // checked against the mailbox revision before it can replace the page.
  useLayoutEffect(() => {
    if (mailboxRevision > history.revision && !loading.current) void load();
  }, [mailboxRevision, history, load]);
  useEffect(() => {
    const moved = (e: Event) => { const who = (e as CustomEvent).detail?.person; if (who === id || who === null || who === undefined) void load(); };
    const back = (event: Event) => {
      // A completed first page can predate the stream. Catch up without
      // interrupting startup. Only a reconnect supersedes an active read.
      if ((event as CustomEvent).detail?.reconnect !== false || !loading.current) void load();
    };
    const seen = () => { if (document.visibilityState === "visible") void load(); };
    addEventListener("messages-live", moved); addEventListener("notify-hello", back); document.addEventListener("visibilitychange", seen);
    return () => { removeEventListener("messages-live", moved); removeEventListener("notify-hello", back); document.removeEventListener("visibilitychange", seen); };
  }, [id, load]);

  const looking = useLooking();
  const pictures = usePicturePreviews();
  const unobscured = !safety && !shared && looking && !(phone && s.sideOpen) && !s.bottomMax && !pane && mode === "text";
  const refreshedRead = useCallback(() => { void load(); reloadMessages(0); }, [load]);
  useBrowserMessagesRead(scroller, t, unobscured && !remembered && !s.demo, base(id) + "/read", refreshedRead);

  // keep to the end while the owner is there; a scroll up stays put
  const count = t?.items.length ?? 0, lastId = t?.items.at(-1)?.id ?? "";
  const top = useRef(0);
  const toEnd = useCallback(() => { const el = scroller.current; if (el && stick.current) { el.scrollTop = el.scrollHeight; top.current = el.scrollTop; } }, []);
  useEffect(toEnd, [toEnd, count, lastId, pane, mode]);
  // Only a move up is the owner leaving the end. A scroll to the end is told a frame late, when a banner may already
  // have taken room: away from the end then, though nobody scrolled.
  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 80) stick.current = true;
    else if (el.scrollTop < top.current) stick.current = false;
    top.current = el.scrollTop;
  };
  // the room changing (a banner coming or going, a preview shown, the composer growing) keeps the end in view if it was
  const shown = !!t;
  useEffect(() => {
    const el = scroller.current, log = el?.firstElementChild;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(toEnd);
    ro.observe(el);
    if (log) ro.observe(log);
    return () => ro.disconnect();
  }, [shown, id, toEnd]);

  const back = () => d({ type: "messagesPerson", id: null });
  if (err && !t) return (
    <div className="page msg-page">
      <div className="banner alert msg-banner">{err}</div>
      <Button onClick={back}>Back to Messages</Button>
    </div>
  );
  if (!t) return <div className="page dim">Opening…</div>;
  // A warning on either response wins while the other refresh is in flight.
  const p = t.person.mismatch || t.person.unconfirmed || t.person.state === "keyChanged" ? t.person : summary ?? t.person;
  const previews = pictures && s.view === "messages" && !s.demo && !(phone && s.sideOpen) && !s.bottomMax && !pane &&
    summary?.state === "active" && t.person.state === "active";
  const who = nameOf(p);

  const loadEarlier = async () => {
    const first = t.items[0];
    if (!first) return;
    // a reload on its way now is overtaken by this ask: it's asked again once this page is on screen
    const n = ++asked.current, overtook = loading.current > 0, revision = history.revision, generation = history.generation;
    try {
      const r = await api<Thread>(`${base(id)}?before=${first.seq}`);
      if (!onPage.current) return;
      if (revision !== history.revision || generation !== history.generation) {
        if (n === asked.current) void load();
        return;
      }
      if (n === asked.current && observe(r) !== "same") { void load(); return; }
      if (r.items.length) floor.current = Math.min(floor.current ?? Infinity, r.items[0].seq);
      stick.current = false;
      const now = onPage.current;
      // something else moved the page meanwhile: the whole stretch is read again, down to this page's first message
      if (n !== asked.current || !now || now.items[0]?.seq !== first.seq) return void load();
      show({ ...now, items: [...r.items, ...now.items], more: r.more, previews: { ...r.previews, ...now.previews } });
      if (overtook) void load();
    } catch (e) {
      if (n !== asked.current) return;
      if (generation !== history.generation || overtook) void load();
      if (generation === history.generation) fail(d, e, "Couldn't load earlier messages. Try again in a moment.");
    }
  };
  const after = () => { reloadMessages(0); void load(); };
  const accepted = (row: ItemView) => {
    ++asked.current;
    history.apply(row);
    const now = onPage.current;
    if (now) {
      show({ ...now, items: now.items.map(it => it.id === row.id ? row : it), previews: {} });
      void load();
    }
    reloadMessages(0);
  };
  const toggleReceipts = async () => {
    const on = !data?.settings.receipts;
    try { await put("/os/api/messages/settings", { receipts: on }); reloadMessages(0); toast(d, on ? "They can see when you've read and opened things." : "They won't see when you've read or opened things."); }
    catch (e) { fail(d, e, "Couldn't change that. Try again in a moment."); }
  };
  const canReport = data?.network?.safety === 1 && !!data.network.handle;
  const canBlock = !!data && !data.network?.deletePending && (canReport || !p.handle);
  const menu = (e: React.MouseEvent<HTMLButtonElement>) => {
    const items: MenuItem[] = [
      ...(p.state === "active" ? [{ label: p.nickname ? "Edit nickname" : "Add nickname", onClick: () => setPane("nickname") }] : []),
      { label: "Check words", onClick: () => setPane("check") },
      { label: "Let them see when I've read and opened things", on: !!data?.settings.receipts, note: "This goes for everyone you message.", onClick: () => void toggleReceipts() },
      "sep",
      ...(canBlock ? [{ label: "Block", onClick: () => setSafety("block") }] : []),
      ...(canReport ? [{ label: "Report", onClick: () => setSafety("report") }] : []),
      { label: live(p) ? "Remove this person…" : "Delete this chat…", danger: true, onClick: () => setPane("remove") },
    ];
    openMenuFrom(e.currentTarget, items, who);
  };

  const visibleItems = shared ? t.items.filter((it) => !it.removed && (it.kind === "share" || !!it.links?.length)) : t.items;
  let lined = false, before: ItemView | undefined;
  const newest = newestSent(visibleItems);
  // a gap line sits right after the message it names (places in a thread go one by one), or at the end; one whose
  // message is on an earlier page shows with that page
  const gapsLeft = shared ? [] : [...t.gaps].sort((a, b) => a.after - b.after);
  const firstSeq = t.items[0]?.seq ?? 1;
  while (gapsLeft.length && t.more && gapsLeft[0].after < firstSeq - 1) gapsLeft.shift();
  return (
    <div className="msg-view" style={{ position: "relative" }}>
      <header className="msg-top">
        {phone && <IconButton className="msg-back" label="Back to the list" icon={<ChevronLeft size={18} />} onClick={back} />}
        <Avatar p={p} big />
        <div className="msg-head">
          <div className="msg-name-row">
            <div role="heading" aria-level={1} className="ellipsis msg-name">{who}</div>
            {p.checked && <span className="msg-checked" title={p.checkedAt ? `Check words compared ${fullWhen(p.checkedAt, h12)}` : "Check words compared"}><ShieldCheck size={14} aria-label="Checked" /></span>}
            <p className="help">{[p.nickname && p.profileName, p.handle ? "@" + p.handle : "Name they set", p.state === "active" && !p.online && p.lastSeen && `last online ${when(p.lastSeen, h12)}`].filter(Boolean).join(" · ")}</p>
          </div>
          <div className="msg-sub">
            {!p.checked && live(p) && p.state !== "asked" ? <button type="button" className="msg-unverified" onClick={() => setPane(pane === "check" ? null : "check")}>Not checked yet</button>
              : p.state === "active" && p.online ? <span>Online</span> : null}
          </div>
        </div>
        <div className="msg-tools">
          {!pane && (shared || p.state === "active" || visibleItems.length > 0) && <IconButton size="lg" className="msg-shared" label="Shared with this person" title={shared ? "Show the chat" : "Photos, links and files"} pressed={shared} icon={<Images size={18} />} onClick={() => { stick.current = true; setShared(!shared); }} />}
          <IconButton size="lg" label={`More for ${who}`} title="More" icon={<MoreHorizontal size={18} />} onClick={menu} />
        </div>
      </header>
      <StateBanner p={p} h12={h12} d={d} onCheck={() => setPane("check")} after={after}
        onBlock={canBlock ? () => setSafety("block") : undefined} onReport={canReport ? () => setSafety("report") : undefined} />
      {safety && <SafetyDialog action={safety} target={p} items={t.items} onClose={() => setSafety(undefined)} after={after} />}
      {pane === "nickname" && <Nickname key={p.id} p={p} close={() => setPane(null)} after={after} />}
      {pane === "check" && <CheckWords p={p} onClose={() => setPane(null)} after={after} />}
      {pane === "remove" && <RemovePerson p={p} onClose={() => setPane(null)} />}
      <div className="msg-scroll" ref={scroller} onScroll={onScroll} hidden={!!pane}>
        <div className="msg-log" data-media-scope>
          {t.more && <Button kind="ghost" size="sm" className="msg-earlier" onClick={() => void loadEarlier()}>Show earlier messages</Button>}
          {shared && <Button size="sm" className="msg-earlier" onClick={() => setShared(false)}>Shared with {who} · Show all messages</Button>}
          {shared && !visibleItems.length && <Empty title={t.more ? "No items on this page" : "No shared items yet"}>Links, projects and media shared with {who} appear here.</Empty>}
          {!shared && !t.items.length && <Empty title={p.state === "active" ? "Nothing here yet" : `No messages with ${who}`}>{p.state === "active" ? `Write below. Your OS seals each message so only ${who}’s OS can open it.` : null}</Empty>}
          {visibleItems.map((it, index) => {
            const fresh = newRows.current.has(it.id);
            const line = fresh && !lined;
            if (line) lined = true;
            const said = needsTimeBreak(before?.at, it.at), after_ = visibleItems[index + 1];
            const joins = !said && !line && !!before && before.dir === it.dir && !before.removed;
            const goesOn = !!after_ && after_.dir === it.dir && !after_.removed && !needsTimeBreak(it.at, after_.at);
            before = it;
            const gaps: Thread["gaps"] = [];
            while (gapsLeft.length && gapsLeft[0].after < it.seq) gaps.push(gapsLeft.shift()!);
            return (
              <Fragment key={it.id}>
                {gaps.map((g) => <GapLine key={`gap-${g.who}-${g.at}`} g={g} who={who} h12={h12} />)}
                {line && <div className="msg-newline" role="separator"><span>New</span></div>}
                {said && <TimeBreak at={it.at} h12={h12} />}
                {it.removed ? <RemovedLine it={it} who={!p.nickname && who.trim().toLowerCase() === "you" ? "Someone" : who} /> :
                  <Item joins={joins} goesOn={goesOn} newest={it.id === newest} held={held === it.id} hold={setHeld} onGive={(ask) => setMode("locked", { label: ask.ask!.title.slice(0, LIMITS.label), for: ask.id })} answers={t.items} generation={displayed.current} accepted={accepted} previews={previews} it={it} p={p} t={t} id={id} h12={h12} d={d} after={after} setPreviews={(previews) => {
                    const now = onPage.current;
                    if (now && !history.has(it.id) && now.person.undoRevision === t.person.undoRevision &&
                        now.items.some(row => row.id === it.id)) show({ ...now, previews: { ...now.previews, ...previews } });
                  }} />}
              </Fragment>
            );
          })}
          {gapsLeft.map((g) => <GapLine key={`gap-${g.who}-${g.at}`} g={g} who={who} h12={h12} />)}
        </div>
      </div>
      {!shared && !pane && p.state === "active" && <Composer refresh={after} key={id} p={p} id={id} mode={mode} seed={seed} seedTaken={seedTaken} setMode={setMode} onCheck={() => setPane("check")} sent={(item) => {
        const page = onPage.current;
        if (item && page && !history.has(item.id) && !page.items.some(row => row.id === item.id) && item.seq === (page.items.at(-1)?.seq ?? 0) + 1)
          show({ ...page, items: [...page.items, item] });
        stick.current = true;
        after();
      }} />}
    </div>
  );
}

function RemovedLine({ it, who }: { it: ItemView; who: string }) {
  const status = it.dir === "out" && undoStatus(it.undo);
  return <div className={`msg-item ${it.dir === "out" ? "me" : "them"}`} role="note">
    <p className="msg-hint">{it.dir === "in" ? <><bdi>{who}</bdi>{REMOVED_TAIL}</> : removedLine()}
      {status && <><br /><span className={it.undo?.state === "failed" ? "msg-field-bad" : undefined}>{status}</span></>}
    </p>
  </div>;
}

function GapLine({ g, who, h12 }: { g: Thread["gaps"][number]; who: string; h12: boolean }) {
  return (
    <div className="msg-gap" role="note">
      <Hourglass size={12} aria-hidden />
      <span>{g.who === "mine" ? "Some earlier messages are missing because your OS went back to an older backup." : `${who}'s OS went back to an older backup, so some earlier messages may be missing on their side.`}
        {" "}<span className="dim">Noticed {when(g.at, h12)}.</span></span>
    </div>
  );
}

// Where the link stands, said once above the thread (nothing when all is well)
function StateBanner({ p, h12, d, onCheck, after, onBlock, onReport }: { onBlock?: () => void; onReport?: () => void; p: PersonView; h12: boolean; d: D; onCheck: () => void; after: () => void }) {
  const who = nameOf(p);
  const [busy, setBusy] = useState(false);
  const act = async (path: string, body: unknown, ok: string) => {
    setBusy(true);
    try { await post(`${base(p.id)}/${path}`, body); toast(d, ok); after(); }
    catch (e) { fail(d, e, "That didn't work. Try again in a moment."); } finally { setBusy(false); }
  };
  if (p.state === "asked") return (
    <div className="banner msg-banner msg-ask-in" role="status">
      <UserPlus size={15} aria-hidden />
      <span><b>{who}</b> wants to connect. {p.checked ? "" : "If you can, compare check words with them first."}</span>
      <span className="grow" />
      {onBlock && <Button size="lg" kind="ghost" disabled={busy} onClick={onBlock}>Block</Button>}
      {onReport && <Button size="lg" kind="ghost" disabled={busy} onClick={onReport}>Report</Button>}
      {!p.checked && <Button size="sm" icon={<ShieldCheck size={13} />} onClick={onCheck}>Check words</Button>}
      <Button size="sm" kind="ghost" disabled={busy} onClick={() => void act("refuse", {}, `You said no to ${who}.`)}>Not now</Button>
      <Button size="sm" kind="primary" disabled={busy} onClick={() => void act("accept", {}, `You and ${who} are linked.`)}>Accept</Button>
    </div>
  );
  if (p.state === "waiting") return <div className="banner msg-banner" role="status"><Hourglass size={15} aria-hidden /> Waiting for {who} to accept. Once they do, you can write here.</div>;
  if (p.state === "keyChanged") return <div className="banner alert msg-banner" role="status"><ShieldAlert size={15} aria-hidden /> This link stopped: their key changed. If {who} set up their OS again, ask them for a new invite and compare check words.</div>;
  if (p.state === "removed") return <div className="banner msg-banner" role="status">Removed. Nothing more goes or comes between you.</div>;
  if (p.state === "ended") return <div className="banner msg-banner" role="status">{who} removed you, or their OS no longer knows this link. Nothing more goes or comes.</div>;
  if (p.state === "refused") return <div className="banner msg-banner" role="status">{p.role === "host" ? `You said no to ${who}. The link wasn't made.` : `${who} said no. The link wasn't made.`}</div>;
  if (p.mismatch) return (
    <div className="banner alert msg-banner" role="alert">
      <ShieldAlert size={15} aria-hidden />
      <span>Their OS answered signed with a different key, calling itself <b>{p.mismatch.name}</b>. That can mean someone else is answering for {who}. Until you know why, don't send anything private.</span>
      <span className="grow" />
      <Button size="sm" kind="ghost" danger disabled={busy} onClick={async () => { if (await confirmBox({ title: `Stop this link with ${who}?`, body: "Nothing more goes or comes. To chat again, ask them for a new invite.", yes: "Stop this link", danger: true })) void act("key-changed", { confirm: true }, "The link is stopped."); }}>Stop this link</Button>
    </div>
  );
  if (p.unconfirmed) return <div className="banner msg-banner" role="status"><WifiOff size={15} aria-hidden /> Can't confirm this link right now (since {when(p.unconfirmed, h12)}). {who}'s OS answered that it doesn't know it. Nothing here was taken away; your OS keeps asking.</div>;
  if (p.away) return <div className="banner msg-banner" role="status"><WifiOff size={15} aria-hidden /> Can't reach their OS right now (since {when(p.away, h12)}). What you send waits here and goes when it's back.</div>;
  return null;
}

/** The day and time, said once in the middle after a silence. */
function TimeBreak({ at, h12 }: { at: number; h12: boolean }) {
  const t = timeBreak(at, h12);
  return <div className="msg-time" title={fullWhen(at, h12)}><b>{t.day}</b> {t.time}</div>;
}

// ── one message ──────────────────────────────────────────
type ItemProps = { joins: boolean; goesOn: boolean; newest: boolean; held: boolean; hold: (id: string | null) => void; onGive: (ask: ItemView) => void; answers: ItemView[]; generation: number; accepted: (row: ItemView) => void; previews: boolean; it: ItemView; p: PersonView; t: Thread; id: string; h12: boolean; d: D; after: () => void; setPreviews: (p: Record<string, unknown>) => void };
function Item(props: ItemProps) {
  const { it, p, h12 } = props;
  const mine = it.dir === "out";
  const undo = useUndo(it, p, props.accepted);
  const menu = useMessageMenu(it, undo), agent = it.kind !== "locked" && forAgent(it);
  const reactions = useReactions(it, p, props.after);
  const receipt = useId();
  const failed = it.out?.state === "failed";
  const warned = !!(p.mismatch || p.unconfirmed || p.state === "keyChanged");
  const press = useHold(() => props.hold(it.id), () => props.hold(null));
  // On screen by itself: how far the newest one got, one still on its way, and where a locked note stands. Every other
  // time waits for a pointer or a held finger.
  // (an older one's step is beside its time, in the same place)
  if (it.covered) return <Covered item={it} id={props.id} after={props.after} />;
  const under = props.newest || it.out?.state === "queued";
  const status = mine ? it.kind === "locked" ? <LockedOutLine it={it} p={p} h12={h12} /> : under && <OutLine it={it} p={p} h12={h12} />
    : it.kind === "locked" && it.mine?.openedAt ? <span className="msg-out">You opened it</span> : null;
  return (
    <div className={`msg-item ${mine ? "me" : "them"} ${failed ? "failed" : ""} ${props.joins ? "joins" : ""} ${props.goesOn ? "goes-on" : ""}`} data-kind={it.kind} data-message-row={it.id} data-held={props.held || undefined}>
      <div className="msg-main" {...press}>
        <div className="msg-body">
          <div className="msg-content">
            {it.kind === "share" && <SharedItem key={props.generation} previews={props.previews} it={it} p={p} after={props.after} />}
            {it.kind === "text" && <TextBody {...props} />}
            {it.kind === "locked" && (mine ? <LockedOut {...props} /> : <LockedIn {...props} />)}
            {it.kind === "ask" && <AskBody {...props} />}
            {it.kind === "answer" && it.answer && <div className="msg-bubble msg-answer">
              <span className="msg-kind"><Check size={12} aria-hidden /> {mine ? "You answered" : `${nameOf(p)} answered`}</span>
              <span className="msg-quote">“{it.answer.title}”</span>
              <b>{it.answer.choice}</b>{it.answer.line && <span className="msg-line">{it.answer.line}</span>}
            </div>}
          </div>
          <ReactionBadge r={reactions} who={nameOf(p)} mine={mine} />
        </div>
        <div className="msg-acts">
          {/* the keyboard reaches its time and how far it got through its buttons; with none, through a stop of its own */}
          <span className="msg-acts-when" id={receipt} {...(!menu && !agent && !reactions.offered && { tabIndex: 0, role: "group", "aria-labelledby": receipt })}>
            {mine && it.kind !== "locked" && !under && <OutLine it={it} p={p} h12={h12} />}
            <time title={fullWhen(it.at, h12)}>{new Date(it.at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: h12 })}</time>
          </span>
          <ReactButton r={reactions} mine={mine} />
          {agent && <AgentAction key={String(warned)} warned={warned} it={it} id={props.id} sender={mine ? OWNER : p.name} />}
          {menu && <MessageMenu row={it} undo={undo} />}
        </div>
      </div>
      {status && <div className="msg-meta">{status}</div>}
      {undo.problem && <RowProblem words={undo.problem} label={undo.retry ? TRY_AGAIN : CHECK_AGAIN} action={undo.check} busy={undo.busy} />}
      {failed && it.kind !== "locked" && <Undelivered {...props} />}
    </div>
  );
}

// What a held finger is for already: its own press, its own menu, its own slider. A picture is the exception: it's a
// button, and it's all there is of its message, so a hold on it is the message's.
const HOLD_NOT = ".msg-acts, a, button:not(.ms-shot), input, textarea, select, summary, label, audio, video";
/** A finger held on a message brings up its time and its actions; the next press anywhere else puts them away. Letting
 *  go of a hold isn't a press: the click that follows it does nothing. */
function useHold(on: () => void, off: () => void) {
  const timer = useRef(0), from = useRef<{ x: number; y: number } | null>(null);
  const put = useRef<(() => void) | null>(null); // takes away what an open hold listens for
  const stop = () => { clearTimeout(timer.current); from.current = null; };
  const close = useRef(off);
  close.current = off;
  useEffect(() => () => { stop(); if (put.current) { put.current(); close.current(); } }, []);
  return {
    onPointerDown: (e: React.PointerEvent) => {
      if (e.pointerType === "mouse" || (e.target as Element).closest(HOLD_NOT)) return;
      const row = e.currentTarget;
      stop(); from.current = { x: e.clientX, y: e.clientY };
      timer.current = window.setTimeout(() => {
        from.current = null; put.current?.(); on();
        const away = (x: PointerEvent) => { if (x.target instanceof Node && row.contains(x.target)) return; if (x.target instanceof Element && x.target.closest(".popover, .popover-scrim")) return; put.current?.(); if (!(x.target instanceof Element && x.target.closest(".ctx-menu, .dlg"))) close.current(); };
        // the finger is still down: the click its release makes is this hold's, not a press on what was under it. That
        // one click only: a tap right after it is a press like any other (a browser that makes no click for a hold has
        // the next touch, or a moment, end the wait)
        const swallow = (x: Event) => { if (x.target instanceof Element && row.contains(x.target) && !x.target.closest(".msg-acts")) { x.preventDefault(); x.stopPropagation(); quiet(); } };
        let last = 0;
        const quiet = () => { clearTimeout(last); removeEventListener("click", swallow, true); removeEventListener("pointerdown", quiet, true); };
        const up = () => { removeEventListener("pointerup", up, true); removeEventListener("pointercancel", up, true); addEventListener("pointerdown", quiet, true); last = window.setTimeout(quiet, 350); };
        addEventListener("click", swallow, true); addEventListener("pointerup", up, true); addEventListener("pointercancel", up, true);
        addEventListener("pointerdown", away, true);
        put.current = () => { removeEventListener("pointerdown", away, true); removeEventListener("pointerup", up, true); removeEventListener("pointercancel", up, true); quiet(); put.current = null; };
      }, 380);
    },
    onPointerMove: (e: React.PointerEvent) => { if (from.current && Math.hypot(e.clientX - from.current.x, e.clientY - from.current.y) > 10) stop(); },
    onPointerUp: stop, onPointerCancel: stop,
  };
}

/** How far a message of the owner's got: the furthest step their OS has said. */
function OutLine({ it, p, h12 }: { it: ItemView; p: PersonView; h12: boolean }) {
  const o = it.out;
  if (!o || o.state === "failed") return null;
  if (o.state === "queued") return <span className="msg-out">{o.waiting ? "Waiting for their OS to come back" : "Sending…"}</span>;
  const step = o.watchedAt ? `Watched ${when(o.watchedAt, h12)}` : o.openedAt ? `Opened ${when(o.openedAt, h12)}` : o.readAt ? "Read" : o.state === "delivered" || o.deliveredAt ? "Delivered" : "Sent";
  return <span className="msg-out" title={!p.theirReceipts && (o.state === "delivered" || o.deliveredAt) ? `${nameOf(p)} doesn't share when they've read things.` : undefined}>{step}</span>;
}

function Undelivered({ it, id, d, after }: ItemProps) {
  const [busy, setBusy] = useState(false);
  const again = async () => {
    setBusy(true);
    try { await post(`${base(id)}/items/${enc(it.id)}/again`, {}); after(); }
    catch (e) { fail(d, e, "Couldn't send it again. Try again in a moment."); } finally { setBusy(false); }
  };
  return <RowProblem words={it.out?.why || "Couldn't be delivered."} label={TRY_AGAIN} action={() => void again()} busy={busy} />;
}

function RowProblem({ words, label, action, busy }: { words: string; label: string; action?: () => void; busy?: boolean }) {
  return <div className="msg-failed" role="status">
    <span>{words}</span>
    {action && <Button size="sm" disabled={busy} icon={<RotateCcw size={12} />} onClick={action}>{label}</Button>}
  </div>;
}

// A text: its words (web addresses as links), then a card per address, a YouTube one too: built from the address
// alone, with a preview only once the owner asks for one
const URLS = /\bhttps?:\/\/[^\s<>"'`]+/gi;
function linkified(text: string, onOpen: () => void) {
  const out: (string | React.JSX.Element)[] = [];
  let at = 0, k = 0;
  for (const m of text.matchAll(URLS)) {
    const raw = m[0], url = raw.replace(/[),.;:!?\]]+$/, ""), start = m.index!;
    out.push(text.slice(at, start));
    out.push(<a key={k++} href={url} target="_blank" rel="noreferrer noopener" onClick={onOpen}>{url}</a>);
    at = start + url.length;
  }
  out.push(text.slice(at));
  return out;
}
function TextBody({ generation, it, p, t, id, d, after, setPreviews }: ItemProps) {
  const mine = it.dir === "out";
  const opened = async (what: "opened" | "watched") => {
    if (mine || (what === "opened" ? it.mine?.openedAt : it.mine?.watchedAt)) return;
    try { await post(`${base(id)}/seen`, { msg: it.id, what }); after(); }
    catch (e) { if (what === "watched") fail(d, e, "Couldn't mark it watched. Try again in a moment."); }
  };
  return <>
    <div className={`msg-bubble msg-text ${onlyEmoji(it.text ?? "") ? "msg-emoji" : ""}`}>{received(it.text) ? <StudioButton text={it.text}/> : linkified(it.text ?? "", () => void opened("opened"))}</div>
    {(it.links ?? []).map((l) => <LinkCard key={generation + ":" + l.url} url={l.url} preview={t.previews[l.url] as Preview | undefined} msg={it.id} id={id} d={d} onOpen={() => void opened("opened")} setPreviews={setPreviews}
      video={l.youtube ? { mine, watched: !!it.mine?.watchedAt, theirs: nameOf(p), onWatched: () => void opened("watched") } : undefined} />)}
  </>;
}

type Preview = { url: string; site?: string; title?: string; description?: string; image?: string | null; error?: string | null };
const hostOf = (url: string) => { try { return new URL(url).host.replace(/^www\./, ""); } catch { return url; } };
// A YouTube address is the same card with the video's own parts (Watch on YouTube, and Watched for one sent to you)
type VideoParts = { mine: boolean; watched: boolean; theirs: string; onWatched: () => void };
function LinkCard({ url, preview, msg, id, d, onOpen, setPreviews, video }: { url: string; preview?: Preview; msg: string; id: string; d: D; onOpen: () => void; setPreviews: (p: Record<string, unknown>) => void; video?: VideoParts }) {
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => request.current?.abort(), []);
  const ask = async () => {
    setBusy(true);
    const ac = request.current = new AbortController();
    try {
      const r = await api<{ preview: Preview }>(`${base(id)}/items/${enc(msg)}/preview`, { method: "POST", json: { url }, signal: ac.signal });
      if (!ac.signal.aborted) setPreviews({ [url]: r.preview });
    } catch (e) {
      if (ac.signal.aborted) return;
      if (e instanceof ApiError && e.status === 409) {
        window.dispatchEvent(new CustomEvent("messages-live", { detail: { person: id } }));
      } else fail(d, e, "Couldn't get a preview. Try again in a moment.");
    } finally { setBusy(false); }
  };
  const img = preview?.image && /^data:image\/(png|jpe?g|webp|gif);base64,/.test(preview.image) ? preview.image : null;
  const site = video ? "YouTube" : hostOf(url);
  const watch = video && !video.mine && (video.watched ? <span className="msg-card-done"><Check size={12} aria-hidden /> Watched</span>
    : <Button size="sm" kind="ghost" title={`Tell ${video.theirs} you watched it`} onClick={video.onWatched}>Mark watched</Button>);
  if (!preview || preview.error) return (
    <div className={`msg-card slim ${video ? "msg-video" : ""}`}>
      <a href={url} target="_blank" rel="noreferrer noopener" onClick={onOpen}>{video ? <CirclePlay size={16} aria-hidden /> : <Globe size={16} aria-hidden />}<span className="ellipsis">{preview?.error || (video ? "Watch on YouTube" : site)}</span></a>
      {!preview && <Button kind="ghost" size="sm" disabled={busy} title="Your OS fetches this page now, from the internet" onClick={() => void ask()}>Show preview</Button>}
      {watch}
    </div>
  );
  return (
    <div className={`msg-card ${video ? "msg-video" : ""}`}>
      <a href={url} target="_blank" rel="noreferrer noopener" onClick={onOpen}>
        {img && <img className="msg-card-img" src={img} alt="" />}
        <span className="msg-card-text">
          {preview.title && <b className="msg-card-title">{preview.title}</b>}
          {preview.description && !img && <span className="msg-card-desc">{preview.description}</span>}
          <span className="msg-card-site">{video ? site : preview.site || site}</span>
        </span>
      </a>
      {watch}
    </div>
  );
}

// ── locked notes ─────────────────────────────────────────
function LockedOut({ it, h12 }: ItemProps) {
  const l = it.locked!, o = it.out;
  return <>
    <div className="msg-bubble msg-locked">
      <span className="msg-kind"><Lock size={12} aria-hidden /> Locked note · {l.label}</span>
      <span className="msg-locked-sub">Opens {l.opens === 1 ? "once" : "3 times"} · runs out {when(l.expiresAt, h12)}</span>
    </div>
    {o?.state === "failed" && <div className="msg-failed" role="status"><span>{o.why || "Couldn't be delivered."} A locked note's value was never kept here, so it can't be sent again: send a new one.</span></div>}
  </>;
}
/** Where a locked note of the owner's stands, said in the quiet line under it (as far as any sent message goes). */
function LockedOutLine({ it, p, h12 }: { it: ItemView; p: PersonView; h12: boolean }) {
  const l = it.locked!, o = it.out;
  const opened = o?.openedAt ?? l.openedAt[0];
  const status = o?.state === "failed" ? null
    : o?.state === "queued" ? (o.waiting ? "Waiting for their OS to come back" : "Sending…")
    : opened ? `Opened ${when(opened, h12)}`
    : l.state === "expired" || l.expiresAt <= Date.now() ? "Ran out before it was opened"
    : o?.state === "delivered" || o?.deliveredAt ? (p.theirReceipts ? "Delivered, not opened yet" : "Delivered") : "Sent";
  return status ? <span className="msg-out">{status}</span> : null;
}

type Opened = { label: string; username: string; secret: string; url: string; note: string; opensLeft: number };
function LockedIn({ it, p, id, h12, d, after }: ItemProps) {
  const l = it.locked!;
  const [confirming, setConfirming] = useState(false);
  const [value, setValue] = useState<Opened | null>(null); // the opened value: this component's memory only, gone when it goes
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [vault, setVault] = useState(false);
  const { secrets } = useData();
  const [filing, setFiling] = useState(false);
  const [rest, setRest] = useState<{ username: string; url: string; note: string } | null>(null); // what came with a filed secret: this page's memory only
  const canFile = !!secrets?.filer && !l.filed;
  const usable = (l.state === "sealed" || l.state === "opened") && l.opensLeft > 0 && l.expiresAt > Date.now() && p.state === "active";
  // an opened value stays on screen only while its reason does: the link on, the note not run out or wiped, Messages on
  // (a thread forgotten elsewhere, or Messages switched off, takes this whole card away)
  const reason = p.state === "active" && l.state !== "gone" && l.state !== "expired" && !messagesOff();
  const why = useRef({ reason, expiresAt: l.expiresAt });
  why.current = { reason, expiresAt: l.expiresAt };
  const alive = useRef(true), asked = useRef(0);
  const forget = () => { asked.current++; setValue(null); setShown(false); setVault(false); };
  useEffect(() => () => { alive.current = false; asked.current++; setValue(null); }, []);
  useEffect(() => {
    if (!value) return;
    if (!reason || l.expiresAt <= Date.now()) return forget();
    const tm = setTimeout(forget, Math.min(l.expiresAt - Date.now(), 2 ** 31 - 1));
    return () => clearTimeout(tm);
  }, [value, reason, l.expiresAt]);
  const open = async () => {
    const n = ++asked.current;
    setBusy(true); setConfirming(false);
    try {
      const r = await post<{ value: Omit<Opened, "opensLeft">; opensLeft: number }>(`${base(id)}/locked/${enc(it.id)}/open`, {});
      // an answer that comes after its reason went (the link stopped, it ran out, the card went, another ask) is dropped
      if (alive.current && n === asked.current && why.current.reason && why.current.expiresAt > Date.now()) { setValue({ ...r.value, opensLeft: r.opensLeft }); setShown(false); }
      reloadMessages(0);
    } catch (e) { if (alive.current) { fail(d, e, "Couldn't open it. Try again in a moment."); after(); } } finally { if (alive.current) setBusy(false); }
  };
  const copy = async (text: string, what: string) => {
    const ok = await copyText(text);
    toast(d, ok ? `${what} copied.` : "Couldn't copy it. Select it and copy it yourself.", !ok);
  };
  const close = () => { setValue(null); setShown(false); after(); };
  const gone = l.state === "cleared" ? "Opened and cleared" : l.state === "expired" || (!usable && l.expiresAt <= Date.now()) ? "Expired" : l.state === "gone" ? "Wiped: the link stopped before it was opened" : null;
  return (
    <div className="msg-bubble msg-locked in">
      <span className="msg-kind"><Lock size={12} aria-hidden /> {l.for ? `${nameOf(p)} sent what you asked for` : `Locked note from ${nameOf(p)}`}</span>
      <b className="msg-locked-label">{l.label}</b>
      {value ? <div className="msg-opened">
        {/* each field: its label with its buttons, then the value (beside them on a wide screen, under them on a narrow one) */}
        {value.username && <div className="msg-field"><span className="label">User name</span><span className="mono msg-val">{value.username}</span>
          <span className="msg-field-acts"><Button kind="ghost" size="sm" onClick={() => void copy(value.username, "User name")}><Copy size={12} /> Copy</Button></span></div>}
        <div className="msg-field">
          <span className="label">Secret</span>
          <span className={`mono msg-val ${shown ? "" : "hidden"}`} aria-label={shown ? undefined : "Hidden"}>{shown ? value.secret : "•".repeat(Math.min(16, Math.max(8, value.secret.length)))}</span>
          <span className="msg-field-acts">
            <Button kind="ghost" size="sm" onClick={() => setShown((v) => !v)}>{shown ? <><EyeOff size={12} /> Hide</> : <><Eye size={12} /> Show</>}</Button>
            <Button kind="ghost" size="sm" onClick={() => void copy(value.secret, "Secret")}><Copy size={12} /> Copy</Button>
          </span>
        </div>
        {value.url && /^https?:\/\//i.test(value.url) && <div className="msg-field"><span className="label">Website</span><a className="msg-val" href={value.url} target="_blank" rel="noreferrer noopener">{value.url}</a></div>}
        {value.note && <div className="msg-field msg-field-note"><span className="label">Note</span><span className="msg-val">{value.note}</span></div>}
        <p className="msg-hint">{value.opensLeft > 0 ? `${value.opensLeft} open${value.opensLeft === 1 ? "" : "s"} left after this.` : "Last open. Closing clears this note."}</p>
        <div className="msg-actions">
          {value.opensLeft > 0 && has("vault") && INSTANCE.profiles.length > 0 && !vault && <Button size="sm" onClick={() => setVault(true)}><KeyRound size={12} /> Save to Vault</Button>}
          <Button kind="primary" size="sm" onClick={close}>{value.opensLeft > 0 ? "Done" : "Done and clear"}</Button>
        </div>
        {vault && <ToVault id={id} msg={it.id} d={d} onDone={(left) => { setVault(false); setValue((v) => (v ? { ...v, opensLeft: left ?? v.opensLeft } : v)); after(); }} onCancel={() => setVault(false)} />}
      </div>
      : gone ? <span className="msg-locked-sub">{gone}{l.openedAt.length ? ` · ${when(l.openedAt.at(-1)!, h12)}` : ""}</span>
      : usable ? <>
        <span className="msg-locked-sub">{l.opens === 1 ? "Opens once, then it clears" : l.opensLeft === 1 ? "1 open left, then it clears" : `${l.opensLeft} opens left`} · runs out {when(l.expiresAt, h12)}</span>
        {!confirming && !vault && !filing && (plainHttp() ? <NeedsHttps /> : <div className="msg-actions">
          <Button kind="primary" size="sm" disabled={busy} onClick={() => setConfirming(true)}><Lock size={12} /> {l.opens === 1 ? "Open once" : l.opensLeft === 1 ? "Open (last open)" : `Open (${l.opensLeft} left)`}</Button>
          {canFile && <Button size="sm" disabled={busy} onClick={() => setFiling(true)}><KeyRound size={12} /> Save to password manager</Button>}
          {has("vault") && INSTANCE.profiles.length > 0 && <Button kind="ghost" size="sm" disabled={busy} onClick={() => setVault(true)}><KeyRound size={12} /> Save to Vault</Button>}
        </div>)}
        {confirming && <div className="msg-confirm-row">
          <span>{l.opensLeft === 1 ? "This is the last open. Closing it clears the note." : `This uses 1 of your ${l.opensLeft} opens.`} Open now?</span>
          <span className="msg-confirm-acts">
            <Button kind="primary" size="sm" disabled={busy} onClick={() => void open()}>Open now</Button>
            <Button kind="ghost" size="sm" onClick={() => setConfirming(false)}>Not yet</Button>
          </span>
        </div>}
        {vault && <ToVault id={id} msg={it.id} d={d} onDone={() => { setVault(false); after(); }} onCancel={() => setVault(false)} />}
        {filing && <ToManager id={id} msg={it.id} label={l.label} d={d} onDone={(r) => { setFiling(false); setRest(r.username || r.url || r.note ? r : null); after(); }} onCancel={() => setFiling(false)} />}
      </> : <span className="msg-locked-sub">Can't be opened now.</span>}
      {l.filed && <span className="msg-locked-sub">Saved in the password manager as {l.filed.name}</span>}
      {rest && <div className="msg-opened">
        {rest.username && <div className="msg-field"><span className="label">User name</span><span className="mono msg-val">{rest.username}</span>
          <span className="msg-field-acts"><Button kind="ghost" size="sm" onClick={() => void copy(rest.username, "User name")}><Copy size={12} /> Copy</Button></span></div>}
        {rest.url && /^https?:\/\//i.test(rest.url) && <div className="msg-field"><span className="label">Website</span><a className="msg-val" href={rest.url} target="_blank" rel="noreferrer noopener">{rest.url}</a></div>}
        {rest.note && <div className="msg-field msg-field-note"><span className="label">Note</span><span className="msg-val">{rest.note}</span></div>}
        <p className="msg-hint">Only the secret itself was saved. Copy these if you need them: they go when you leave this chat.</p>
        <div className="msg-actions"><Button size="sm" onClick={() => setRest(null)}>Done</Button></div>
      </div>}
      {!!l.saved?.length && <span className="msg-locked-sub">{l.saved.map((x) => `Saved to ${INSTANCE.profiles.find((a) => a.id === x.profile)?.name ?? x.profile}'s Vault as ${x.name}`).join(" · ")}</span>}
    </div>
  );
}

/** Straight into the password manager, through the secret card's own save: never shown or copied on the way. */
function ToManager({ id, msg, label, d, onDone, onCancel }: { id: string; msg: string; label: string; d: D; onDone: (rest: { username: string; url: string; note: string }) => void; onCancel: () => void }) {
  const [name, setName] = useState(label.replace(/"/g, "'").slice(0, 80));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ text: string; replaceable: boolean } | null>(null);
  const save = async (replace = false) => {
    setBusy(true); setProblem(null);
    try {
      const r = await post<{ say: string; rest: { username: string; url: string; note: string } }>(`${base(id)}/locked/${enc(msg)}/file`, { name: name.trim(), ...(replace ? { replace: true } : {}) });
      toast(d, r.say);
      onDone(r.rest);
    } catch (e) {
      const data = e instanceof ApiError ? e.data : null;
      setProblem({ text: said(e, "Couldn't save it. Try again in a moment."), replaceable: data?.taken === true && data.replaceable !== false });
    } finally { setBusy(false); }
  };
  return (
    <div className="msg-vault">
      <p className="msg-hint">Goes straight into your password manager without showing it. This uses one of the note's opens.</p>
      <div className="msg-vault-row">
        <input className="input" value={name} aria-label="Save it as" autoComplete="off" onChange={(e) => { setName(e.target.value); setProblem(null); }} />
        <Button kind="primary" size="sm" disabled={busy || name.trim().length < 3 || name.trim().length > 80} onClick={() => void save()}>{busy ? "Saving…" : "Save"}</Button>
        {problem?.replaceable && <Button kind="danger" size="sm" disabled={busy} onClick={() => void save(true)}>Replace it</Button>}
        <Button kind="ghost" size="sm" disabled={busy} onClick={onCancel}>Cancel</Button>
      </div>
      <FieldNote text={problem?.text} />
    </div>
  );
}

function ToVault({ id, msg, d, onDone, onCancel }: { id: string; msg: string; d: D; onDone: (opensLeft: number | null) => void; onCancel: () => void }) {
  const [profile, setProfile] = useState(INSTANCE.profiles[0]?.id ?? "");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const ok = /^[A-Z][A-Z0-9_]{1,63}$/.test(name);
  const save = async () => {
    setBusy(true);
    try {
      const r = await post<{ ok: true; opensLeft: number | null }>(`${base(id)}/locked/${enc(msg)}/vault`, { profile, name });
      toast(d, `Saved to the Vault as ${name}.`);
      onDone(r.opensLeft);
    } catch (e) { fail(d, e, "Couldn't save it to the Vault. Try again in a moment."); } finally { setBusy(false); }
  };
  return (
    <div className="msg-vault">
      <p className="msg-hint">The Vault keeps the secret for one of your agents, for good. This uses one of the note's opens.</p>
      <div className="msg-vault-row">
        {INSTANCE.profiles.length > 1 && <select className="select" value={profile} aria-label="Which agent" onChange={(e) => setProfile(e.target.value)}>
          {INSTANCE.profiles.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>}
        <input className="input code" value={name} placeholder="GITHUB_TOKEN" aria-label="Name it" autoComplete="off" spellCheck={false} maxLength={64} onChange={(e) => setName(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, "_"))} />
        <Button kind="primary" size="sm" disabled={busy || !ok || !profile} onClick={() => void save()}>Save</Button>
        <Button kind="ghost" size="sm" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}

// ── asks ─────────────────────────────────────────────────
function AskBody(props: ItemProps) {
  const { it, p, id, d, after, onGive, answers } = props;
  const a = it.ask!, mine = it.dir === "out";
  const given = a.want ? answers.filter((x) => x.locked?.for === it.id) : [];
  // a note for it that couldn't be delivered was never kept, so it can only be given again
  const lost = !mine && given.length > 0 && given.every((x) => x.out?.state === "failed");
  const [line, setLine] = useState("");
  const [busy, setBusy] = useState(false);
  const lineOver = overBy(line, LIMITS.answerLine);
  const keyStop = useKeyStop(d);
  const answer = async (choice: string) => {
    if (lineOver || keyStop(line, choice)) return;
    setBusy(true);
    try { await post(`${base(id)}/asks/${enc(it.id)}/answer`, { choice, ...(line.trim() ? { line: line.trim() } : {}) }); after(); }
    catch (e) { fail(d, e, "Couldn't send your answer. Try again in a moment."); } finally { setBusy(false); }
  };
  if (a.want) return (
    <div className="msg-bubble msg-ask">
      <span className="msg-kind"><KeyRound size={12} aria-hidden /> {mine ? "You asked for a key or password" : `${nameOf(p)} is asking for a key or password`}</span>
      <b className="msg-ask-title">{a.title}</b>
      {a.detail && <span className="msg-ask-detail">{a.detail}</span>}
      {a.answer && !lost ? <span className="msg-ask-who"><Check size={13} aria-hidden /> {a.answer.choice === SECRET_CHOICES[0]
          ? mine ? given.length ? `${nameOf(p)} sent it in a locked note` : `${nameOf(p)} says a locked note is coming` : "You sent it in a locked note"
          : mine ? `${nameOf(p)} said not now` : "You said not now"}{a.answer.line && `: ${a.answer.line}`}</span>
        : mine ? <span className="msg-hint">Waiting. It comes back in a locked note.</span>
        : p.state === "active" ? <>
          <span className="msg-hint">{lost ? "Your locked note couldn't be delivered, and it was never kept here. Send it again." : `Only ${nameOf(p)}'s OS can open what you send. Make sure you know why they need it.`}</span>
          <div className="msg-ask-choices">
            <Button size="sm" kind="primary" disabled={busy} onClick={() => onGive(it)}><Lock size={12} /> Send it privately</Button>
            {!lost && <Button size="sm" kind="ghost" disabled={busy} onClick={() => void answer(SECRET_CHOICES[1])}>Not now</Button>}
          </div>
        </> : <span className="msg-hint">Not answered.</span>}
    </div>
  );
  return (
    <div className="msg-bubble msg-ask">
      <span className="msg-kind"><CircleHelp size={12} aria-hidden /> {mine ? "You asked for an OK" : `${nameOf(p)} is asking for an OK`}</span>
      <b className="msg-ask-title">{a.title}</b>
      {a.detail && <span className="msg-ask-detail">{a.detail}</span>}
      {a.answer ? <div className="msg-ask-answer"><span className="msg-ask-who"><Check size={13} aria-hidden /> {mine ? `${nameOf(p)} answered:` : "You answered:"}</span><b>{a.answer.choice}</b>{a.answer.line && <span className="msg-line">{a.answer.line}</span>}</div>
        : mine ? <div className="msg-ask-choices">{a.choices.map((c) => <span key={c} className="chip quiet">{c}</span>)}<span className="msg-hint">Waiting for an answer</span></div>
        : p.state === "active" ? <>
          <input className="input msg-ask-line" value={line} placeholder="Add a note (optional)" aria-label="Add a note to your answer (optional)" aria-invalid={lineOver ? true : undefined} onChange={(e) => setLine(e.target.value)} />
          <FieldNote text={lineOver} />
          <div className="msg-ask-choices">{a.choices.map((c) => <Button key={c} size="sm" disabled={busy || !!lineOver} onClick={() => void answer(c)}>{c}</Button>)}</div>
        </> : <span className="msg-hint">Not answered.</span>}
    </div>
  );
}

// ── the composer: a message, a locked note, or an ask ────
type ComposerProps = { refresh: () => void; p: PersonView; id: string; mode: Mode; seed: Seed | null; seedTaken: () => void; setMode: (m: Mode, seed?: Seed) => void; onCheck: () => void; sent: (item?: ItemView) => void };
function Composer(props: ComposerProps) {
  const { mode, setMode } = props;
  const box = useRef<HTMLDivElement>(null);
  // a toast (a note sent, something copied) never sits over the composer or the newest message's line: while a thread
  // is open, toasts show just under its header (styles: :root[data-msg-composer] .toast)
  useEffect(() => {
    const el = box.current, root = document.documentElement;
    const view = el?.closest(".msg-view"), top = view?.querySelector(".msg-top");
    if (!el || !view || !top) return;
    const place = () => {
      root.style.setProperty("--msg-toast-top", `${Math.round(Math.max(0, top.getBoundingClientRect().bottom)) + 8}px`);
      (view as HTMLElement).style.setProperty("--msg-box-h", `${Math.ceil(el.getBoundingClientRect().height)}px`);
    };
    place();
    root.dataset.msgComposer = "";
    // (the header's height, and where the view sits: a notice band above the page moves it down)
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    ro?.observe(top); ro?.observe(view); ro?.observe(el);
    addEventListener("resize", place);
    return () => { ro?.disconnect(); removeEventListener("resize", place); delete root.dataset.msgComposer; root.style.removeProperty("--msg-toast-top"); (view as HTMLElement).style.removeProperty("--msg-box-h"); };
  }, []);
  return (
    <div className="composer msg-composer" ref={box}>
      {(mode === "voice" || mode === "gif") && <QuickMedia p={props.p} mode={mode} close={() => setMode("text")} sent={() => { setMode("text"); props.sent(); }} />}
      {mode === "share" && <ShareComposer p={props.p} refresh={props.refresh} close={() => setMode("text")} sent={item => { setMode("text"); props.sent(item); }} />}
      {mode === "text" && <TextComposer {...props} />}
      {mode === "locked" && <LockedComposer key={props.seed?.for ?? ""} {...props} close={() => setMode("text")} />}
      {mode === "ask" && <AskComposer {...props} close={() => setMode("text")} />}
      {mode === "want" && <WantComposer {...props} close={() => setMode("text")} />}
    </div>
  );
}

function TextComposer({ p, id, setMode, sent }: ComposerProps) {
  const { text, setText, busy, pending, notice, retryable, unsupported, send, check, retry, setAside, reset } = useBrowserMessageText(id, base(id), sent);
  const grow = useGrow(text);
  const over = overBy(text, LIMITS.text);
  const confirmed = !p.unconfirmed && !p.mismatch;
  const blocked = busy || pending !== null || !confirmed || !text.trim() || !!over;
  const [held, setHeld] = useState<{ what: string; value: string | null; text: string } | null>(null);
  const go = () => {
    const found = findKey(text);
    if (found && held?.text !== text) return setHeld({ ...found, text });
    if (!found) { setHeld(null); send(); }
  };
  // (over plain http the locked note can't be sent, and says so: the words stay here as well)
  const lock = () => { const secret = held?.value ?? text; if (!plainHttp()) setText(held?.value ? text.replace(held.value, "").trim() : ""); setMode("locked", { secret }); };
  return (
    <>{held && held.text === text && <KeyGuard what={held.what} onSend={() => { setHeld(null); if (!blocked) send(); }} onCancel={() => { setHeld(null); grow.current?.focus(); }}>
      <Button size="sm" kind="primary" onClick={lock}>Send as a locked note</Button>
    </KeyGuard>}
    {(p.unconfirmed || (confirmed && p.away)) && <div className="msg-goes">{p.unconfirmed ? "Your OS is still trying to confirm this connection." : "Waits here until their OS is back."}</div>}
    <div className="composer-box msg-box">
      {(notice || over || (pending && !busy) || pending === undefined) && <div className="msg-form-body">
        <FieldNote text={notice || over} />
        {pending && !busy && <>
          {pending.draft !== text && <div className="msg-kept" role="group" aria-label="The message that hasn't gone" tabIndex={0}>{pending.draft}</div>}
          <div className="msg-ask-choices">
            {!unsupported && <Button size="sm" kind="ghost" onClick={check}>{CHECK_AGAIN}</Button>}
            {retryable && confirmed && <Button size="sm" kind="ghost" onClick={retry}>{SEND_ORIGINAL}</Button>}
            <Button size="sm" kind="ghost" onClick={setAside}>{DONT_SEND}</Button>
          </div>
        </>}
        {pending === undefined && <Button size="sm" kind="ghost" onClick={reset}>{START_FRESH}</Button>}
      </div>}
      <div className="msg-box-row">
        <Menu className="msg-plus" label="Add to this chat" title="Add" icon={<Plus size={20} />} size="lg" prefer="above" items={[
          { label: "Photo or File", icon: <Photo size={16} />, onClick: () => setMode("share") },
          { label: "Stickers", icon: <Sticker size={16} />, onClick: () => setMode("gif") },
          { label: "Voice Note", icon: <Mic size={16} />, onClick: () => setMode("voice") },
          "sep",
          { label: "Locked Note", icon: <Lock size={16} />, note: "A password or key that opens once, then is wiped", onClick: () => setMode("locked") },
          { label: "Ask for a Key", icon: <KeyRound size={16} />, note: "It comes back in a locked note", onClick: () => setMode("want") },
          { label: "Ask for an OK", icon: <CircleHelp size={16} />, note: "They answer with a button", onClick: () => setMode("ask") },
        ]} />
        <textarea ref={grow} data-draft={draftKey("messages", id)} rows={1} value={text} aria-label={`Message ${nameOf(p)}`} placeholder="Message" aria-invalid={over ? true : undefined}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!blocked) go(); } }} />
        {text.trim() || busy ? <IconButton className="msg-send" size="lg" round label="Send" disabled={blocked} onClick={go} icon={<ArrowUp size={18} strokeWidth={2.4} />} />
          : <IconButton className="ma-voice" size="lg" round label="Voice note" icon={<Mic size={18} />} onClick={() => setMode("voice")} />}
      </div>
    </div></>
  );
}

// Nothing typed or pasted into a form here is cut or changed to fit: no native length limits (they cut a paste without a
// word), and a paste a box would change (a one-line box turns line breaks into spaces, a text area turns every line break
// into a plain one) isn't put in. What's wrong is said next to the field, and Send stays off until it's put right.
function overBy(v: string, max: number): string | null {
  return v.length > max ? `${(v.length - max).toLocaleString("en-US")} character${v.length - max === 1 ? "" : "s"} too long. It can be up to ${max.toLocaleString("en-US")}.` : null;
}
/** A user name or a secret: what keeps it from going exactly as it is, or null. */
function exactProblem(v: string, max: number, oneLine: boolean): string | null {
  if (overBy(v, max)) return overBy(v, max);
  if (v.includes("\u0000")) return "It has a character that can't be sent.";
  if (typeof v.isWellFormed === "function" && !v.isWellFormed()) return "It has a broken character. Paste it again.";
  if (oneLine && /[\r\n\u2028\u2029]/.test(v)) return "A user name is one line.";
  return null;
}
function FieldNote({ text }: { text: string | null | undefined }) {
  return text ? <span className="msg-hint msg-field-bad" role="alert">{text}</span> : null;
}

// The secret is typed into a box no browser treats as a password field (so nothing offers to save or fill it), hidden
// with the browser's own text masking where it has it. Its value lives in this component's state alone.
/** Over plain http on the home network (window.isSecureContext false: not https, not this machine) a locked note's secret
 *  would cross the network readable, so the OS refuses it (server/secure-page.ts) and the screen says so first. */
const plainHttp = () => typeof window !== "undefined" && window.isSecureContext === false;
function NeedsHttps() {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api<{ httpsUrl?: unknown }>("/os/api/config").then((c) => { if (live && typeof c?.httpsUrl === "string" && /^https:\/\//.test(c.httpsUrl)) setUrl(c.httpsUrl); }, () => {});
    return () => { live = false; };
  }, []);
  return (
    <div className="banner msg-banner msg-https" role="note">
      <Lock size={15} aria-hidden />
      <span>{NEEDS_HTTPS} On this address the secret would cross your network where others could read it.</span>
      {url && <><span className="grow" /><a className="btn sm" href={url}>Open {url.replace(/^https:\/\//, "").replace(/\/$/, "")}</a></>}
    </div>
  );
}
const MASKS = typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("-webkit-text-security", "disc");
type Lockd = { label: string; username: string; secret: string; url: string; note: string; opens: 1 | 3; expires: LockedExpiry };
const EMPTY_LOCKED: Lockd = { label: "", username: "", secret: "", url: "", note: "", opens: 1, expires: "24h" };
function LockedComposer({ p, id, seed, seedTaken, onCheck, sent, close }: ComposerProps & { close: () => void }) {
  const { d } = useStore();
  const [f, setF] = useState<Lockd>({ ...EMPTY_LOCKED, ...(seed?.label && { label: seed.label }), ...(seed?.secret && { secret: seed.secret }) });
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const keyStop = useKeyStop(d);
  const [err, setErr] = useState<string | null>(null);
  // a paste that wasn't put in because the box would have changed it, said until that field changes
  const [refused, setRefused] = useState<{ secret?: string; username?: string }>({});
  const set = (x: Partial<Lockd>) => {
    setF((v) => ({ ...v, ...x })); setErr(null);
    setRefused((r) => ({ ...r, ...("secret" in x && { secret: undefined }), ...("username" in x && { username: undefined }) }));
  };
  useEffect(() => { if (seed?.secret) seedTaken(); }, [seed?.secret, seedTaken]);
  useEffect(() => () => setF(EMPTY_LOCKED), []); // (and nothing of it is kept once the composer goes)
  const unchecked = !p.checked;
  const notes = {
    label: overBy(f.label, LIMITS.label), url: overBy(f.url, LIMITS.url), note: overBy(f.note, LIMITS.note),
    username: refused.username ?? exactProblem(f.username, LIMITS.username, true),
    secret: refused.secret ?? (f.secret ? exactProblem(f.secret, LIMITS.secret, false) : null),
  };
  const blocked = Object.values(notes).some(Boolean);
  // what the paste holds, before the box changes it: refused when the box couldn't keep it exactly
  const guard = (key: "secret" | "username", why: (raw: string) => string | null) => (e: React.ClipboardEvent) => {
    const bad = why(e.clipboardData.getData("text/plain"));
    if (bad) { e.preventDefault(); setRefused((r) => ({ ...r, [key]: bad })); }
  };
  const send = async () => {
    if (busy || !f.label.trim() || !f.secret || blocked) return;
    if (keyStop(f.label)) return; // (what it's for is shown in the chat; only the rest is sealed)
    setBusy(true); setErr(null);
    try {
      await post(`${base(id)}/locked`, {
        label: f.label.trim(), secret: f.secret, ...(f.username ? { username: f.username } : {}), ...(f.url.trim() ? { url: f.url.trim() } : {}), ...(f.note.trim() ? { note: f.note.trim() } : {}),
        opens: f.opens, expires: f.expires, ...(unchecked ? { anyway: true } : {}), ...(seed?.for ? { for: seed.for } : {}),
      });
      setF(EMPTY_LOCKED); setShown(false);
      toast(d, `Locked note sent to ${nameOf(p)}.`);
      close(); sent();
    } catch (e) { setErr(said(e, "That didn't go. Try again in a moment.")); } finally { setBusy(false); }
  };
  const quiet = { autoComplete: "off", spellCheck: false, autoCapitalize: "off", autoCorrect: "off", "data-lpignore": "true", "data-1p-ignore": "", "data-bwignore": "", "data-form-type": "other" } as const;
  const head = <div className="msg-form-head"><Lock size={13} aria-hidden /> <b>Locked note</b> <span className="dim">{seed?.for ? `what ${nameOf(p)} asked for` : "for a password, a key or a code"}</span><span className="grow" />
    <IconButton label="Close the locked note" title="Close" icon={<X size={14} />} onClick={() => { setF(EMPTY_LOCKED); close(); }} /></div>;
  // over plain http nothing is offered to type a secret into: it couldn't be sent from here
  if (plainHttp()) return <div className="composer-box msg-form" role="group" aria-label="Locked note">{head}<div className="msg-form-body"><NeedsHttps /></div></div>;
  return (
    <div className="composer-box msg-form" role="group" aria-label="Locked note">
      {head}
      <div className="msg-form-body">
        {unchecked && <div className="banner msg-banner msg-nudge" role="note">
          <ShieldAlert size={15} aria-hidden />
          <span>You haven't compared check words with {nameOf(p)} yet. Compare them first, so you know this goes to them and nobody else.</span>
          <span className="grow" />
          <Button size="sm" onClick={onCheck}>Compare now</Button>
        </div>}
        <div className="msg-form-grid">
          <label className="field"><span className="label">What it's for</span>
            <input className="input" value={f.label} placeholder="e.g. The shop's Wi-Fi" {...quiet} aria-invalid={notes.label ? true : undefined} onChange={(e) => set({ label: e.target.value })} />
            <FieldNote text={notes.label} /></label>
          <label className="field"><span className="label">User name (optional)</span>
            <input className="input msg-username" value={f.username} {...quiet} aria-invalid={notes.username ? true : undefined} onChange={(e) => set({ username: e.target.value })}
              onPaste={guard("username", (raw) => (/[\r\n]/.test(raw) ? "A user name is one line, and what you pasted has more than one, so it wasn't pasted." : null))} />
            <FieldNote text={notes.username} /></label>
          <Field group label="Secret" className="wide">
            <span className="msg-secret-row">
              <textarea className={`textarea mono msg-secret ${MASKS && !shown ? "masked" : ""}`} rows={1} value={f.secret} {...quiet} aria-label="The secret" aria-invalid={notes.secret ? true : undefined} onChange={(e) => set({ secret: e.target.value })}
                onPaste={guard("secret", (raw) => (raw.includes("\r") ? "What you pasted has line breaks this box can't keep exactly, so it wasn't pasted." : null))} />
              {MASKS && <Button kind="ghost" size="sm" onClick={() => setShown((v) => !v)}>{shown ? <><EyeOff size={12} /> Hide</> : <><Eye size={12} /> Show</>}</Button>}
            </span>
            {!MASKS && <span className="msg-hint">This browser can't hide it while you type.</span>}
            <FieldNote text={notes.secret} />
          </Field>
          <label className="field"><span className="label">Website (optional)</span>
            <input className="input" value={f.url} placeholder="https://" inputMode="url" {...quiet} aria-invalid={notes.url ? true : undefined} onChange={(e) => set({ url: e.target.value })} />
            <FieldNote text={notes.url} /></label>
          <label className="field"><span className="label">Note (optional)</span>
            <input className="input" value={f.note} {...quiet} aria-invalid={notes.note ? true : undefined} onChange={(e) => set({ note: e.target.value })} />
            <FieldNote text={notes.note} /></label>
        </div>
        <div className="msg-form-opts">
          <span className="msg-opt"><span className="label">Opens</span>
            <Seg label="How many times it opens" value={String(f.opens) as "1" | "3"} onChange={(v) => set({ opens: v === "1" ? 1 : 3 })} options={[{ id: "1", label: "Once" }, { id: "3", label: "3 times" }]} /></span>
          <span className="msg-opt"><span className="label">Lasts</span>
            <Seg label="How long it lasts" value={f.expires} onChange={(k) => set({ expires: k })} options={(Object.keys(LOCKED_EXPIRY) as LockedExpiry[]).map((k) => ({ id: k, label: k === "1h" ? "1 hour" : k === "24h" ? "24 hours" : "7 days" }))} /></span>
        </div>
        {err && <div className="banner alert msg-banner" role="alert">{err}</div>}
      </div>
      <div className="composer-bar">
        <span className="msg-goes">Sealed for {nameOf(p)}'s OS. Wiped there after its last open, or when it runs out. Never kept here.</span>
        <span className="grow" />
        <Button kind="primary" disabled={busy || !f.label.trim() || !f.secret || blocked} onClick={() => void send()}>{unchecked ? "Send anyway" : "Send"} <ArrowUp size={13} /></Button>
      </div>
    </div>
  );
}

/** Ask for a key or password: they get a private form, and it comes back in a locked note. */
function WantComposer({ p, id, sent, close }: ComposerProps & { close: () => void }) {
  const { d } = useStore();
  const [title, setTitle] = useState("");
  const [detail, setDetail] = useState("");
  const [busy, setBusy] = useState(false);
  const keyStop = useKeyStop(d);
  const over = { title: overBy(title, LIMITS.label), detail: overBy(detail, LIMITS.askDetail) };
  const ok = !!title.trim() && !over.title && !over.detail;
  const send = async () => {
    if (!ok || busy) return;
    if (keyStop(`${title}\n${detail}`)) return;
    setBusy(true);
    try {
      await post(`${base(id)}/ask`, { want: "secret", title: title.trim(), ...(detail.trim() ? { detail: detail.trim() } : {}) });
      close(); sent();
    } catch (e) { fail(d, e, "That didn't go. Try again in a moment."); } finally { setBusy(false); }
  };
  return (
    <div className="composer-box msg-form" role="group" aria-label="Ask for a key or password">
      <div className="msg-form-head"><KeyRound size={13} aria-hidden /> <b>Ask for a key or password</b> <span className="dim">it comes back in a locked note</span><span className="grow" />
        <IconButton label="Close the request" title="Close" icon={<X size={14} />} onClick={close} /></div>
      <div className="msg-form-body">
        <div className="msg-form-grid">
          <label className="field wide"><span className="label">What you need</span>
            <input className="input" value={title} placeholder="e.g. Square API key" aria-invalid={over.title ? true : undefined} onChange={(e) => setTitle(e.target.value)} />
            <FieldNote text={over.title} /></label>
          <label className="field wide"><span className="label">Why, and where to find it (optional)</span>
            <textarea className="textarea" rows={2} value={detail} aria-invalid={over.detail ? true : undefined} onChange={(e) => setDetail(e.target.value)} />
            <FieldNote text={over.detail} /></label>
        </div>
      </div>
      <div className="composer-bar">
        <span className="msg-goes">{nameOf(p)} types it into a private form. It never sits in the chat.</span>
        <span className="grow" />
        <Button kind="primary" disabled={!ok || busy} onClick={() => void send()}>Ask {nameOf(p)} <ArrowUp size={13} /></Button>
      </div>
    </div>
  );
}

function AskComposer({ p, id, sent, close }: ComposerProps & { close: () => void }) {
  const { d } = useStore();
  const [title, setTitle] = useState("");
  const [detail, setDetail] = useState("");
  const [choices, setChoices] = useState<string[]>([...DEFAULT_CHOICES]);
  const [busy, setBusy] = useState(false);
  const clean = choices.map((c) => c.trim());
  const keyStop = useKeyStop(d);
  const over = { title: overBy(title, LIMITS.askTitle), detail: overBy(detail, LIMITS.askDetail), choices: choices.map((c) => overBy(c, LIMITS.choice)) };
  const ok = !!title.trim() && clean.every(Boolean) && new Set(clean).size === clean.length && clean.length >= 2 && !over.title && !over.detail && !over.choices.some(Boolean);
  const send = async () => {
    if (!ok || busy) return;
    if (keyStop([title, detail, ...clean].join("\n"))) return;
    setBusy(true);
    try {
      await post(`${base(id)}/ask`, { title: title.trim(), ...(detail.trim() ? { detail: detail.trim() } : {}), choices: clean });
      close(); sent();
    } catch (e) { fail(d, e, "That didn't go. Try again in a moment."); } finally { setBusy(false); }
  };
  return (
    <div className="composer-box msg-form" role="group" aria-label="Ask for an OK">
      <div className="msg-form-head"><CircleHelp size={13} aria-hidden /> <b>Ask for an OK</b> <span className="dim">they answer with a button</span><span className="grow" />
        <IconButton label="Close the question" title="Close" icon={<X size={14} />} onClick={close} /></div>
      <div className="msg-form-body">
        <div className="msg-form-grid">
          <label className="field wide"><span className="label">The question</span>
            <input className="input" value={title} placeholder="e.g. OK to order the new sign?" aria-invalid={over.title ? true : undefined} onChange={(e) => setTitle(e.target.value)} />
            <FieldNote text={over.title} /></label>
          <label className="field wide"><span className="label">More about it (optional)</span>
            <textarea className="textarea" rows={2} value={detail} aria-invalid={over.detail ? true : undefined} onChange={(e) => setDetail(e.target.value)} />
            <FieldNote text={over.detail} /></label>
        </div>
        <div className="msg-choices">
          <span className="label">Their buttons</span>
          {choices.map((c, i) => (
            <span key={i} className="msg-choice">
              <input className="input" value={c} aria-label={`Button ${i + 1}`} aria-invalid={over.choices[i] ? true : undefined} onChange={(e) => setChoices((v) => v.map((x, j) => (j === i ? e.target.value : x)))} />
              {choices.length > 2 && <IconButton label={`Take button ${i + 1} off`} title="Take this button off" icon={<X size={12} />} onClick={() => setChoices((v) => v.filter((_, j) => j !== i))} />}
            </span>
          ))}
          {choices.length < LIMITS.choices && <Button kind="ghost" size="sm" icon={<Plus size={12} />} onClick={() => setChoices((v) => [...v, ""])}>Add a button</Button>}
          <FieldNote text={over.choices.find(Boolean)} />
        </div>
      </div>
      <div className="composer-bar">
        <span className="grow" />
        <Button kind="primary" disabled={!ok || busy} onClick={() => void send()}>Ask {nameOf(p)} <ArrowUp size={13} /></Button>
      </div>
    </div>
  );
}

// ── check words ──────────────────────────────────────────
function Nickname({ p, close, after }: { p: PersonView; close: () => void; after: () => void }) {
  const { d } = useStore();
  const [value, set] = useState(p.nickname || "");
  const [busy, saving] = useState(false);
  const save = async () => {
    saving(true);
    try {
      await put(`${base(p.id)}/nickname`, { nickname: value });
      after(); close();
    } catch (e) { fail(d, e, "Couldn’t save this nickname."); }
    finally { saving(false); }
  };
  return <div className="msg-pane">
    <form className="msg-pane-in msg-stack" onSubmit={e => { e.preventDefault(); if (!busy) void save(); }}>
      <label className="field">Nickname for {p.profileName || p.name}
        <input className="input" autoComplete="off" value={value} maxLength={60} disabled={busy}
          placeholder={p.profileName} onChange={e => set(e.target.value)} />
      </label>
      <span>Only you see this. Clear it to use their profile name.</span>
      <div className="msg-actions"><Button type="submit" size="sm" disabled={busy}>Save nickname</Button>
        <Button kind="ghost" size="sm" onClick={close}>Cancel</Button></div>
    </form>
  </div>;
}

function CheckWords({ p, onClose, after }: { p: PersonView; onClose: () => void; after: () => void }) {
  const { d } = useStore();
  const [w, setW] = useState<{ words: string[]; checked: boolean; checkedAt: number | null } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [nope, setNope] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api<{ words: string[]; checked: boolean; checkedAt: number | null }>(`${base(p.id)}/check`).then(setW, (e) => setErr(said(e, "The check words can't be shown right now."))); }, [p.id]);
  const match = async () => {
    setBusy(true);
    try { await post(`${base(p.id)}/check`, { match: true }); toast(d, `Checked. You and ${nameOf(p)} see the same words.`); after(); onClose(); }
    catch (e) { fail(d, e, "Couldn't save that. Try again in a moment."); } finally { setBusy(false); }
  };
  const rows = w ? [w.words.slice(0, 4), w.words.slice(4, 8), w.words.slice(8, 12)] : [];
  return (
    <div className="msg-pane" role="region" aria-label="Check words">
      <div className="msg-pane-in">
        <Sec label={`Check words with ${nameOf(p)}`} />
        <p className="msg-p">Read these twelve words to {nameOf(p)} on a call or in person, not in a text. Their screen shows the same twelve, in the same order, only if nobody is in between your two OSes.</p>
        {err && <div className="banner alert msg-banner">{err}</div>}
        {w && <ol className="msg-words" aria-label="The twelve check words">
          {rows.map((r, i) => <li key={i} className="msg-words-row"><ol start={i * 4 + 1}>{r.map((x, j) => <li key={j}><span className="msg-word-n">{i * 4 + j + 1}</span><span className="msg-word">{x}</span></li>)}</ol></li>)}
        </ol>}
        {w?.checked && <p className="msg-p ok"><ShieldCheck size={13} aria-hidden /> You compared these{w.checkedAt ? ` on ${new Date(w.checkedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}` : ""}.</p>}
        {nope && <div className="banner alert msg-banner" role="alert">If any word is different, someone may be in between. Don't send anything private. Remove {nameOf(p)} and make a new invite, then compare again.</div>}
        <div className="msg-actions msg-pane-acts">
          <Button kind="ghost" onClick={onClose}>Close</Button>
          {w && !w.checked && <Button onClick={() => setNope(true)}>They don't match</Button>}
          {w && !w.checked && live(p) && <Button kind="primary" disabled={busy} icon={<Check size={13} />} onClick={() => void match()}>They match</Button>}
        </div>
      </div>
    </div>
  );
}

// ── remove ───────────────────────────────────────────────
function RemovePerson({ p, onClose }: { p: PersonView; onClose: () => void }) {
  const { d } = useStore();
  const [forget, setForget] = useState(!live(p));
  const [busy, setBusy] = useState(false);
  const who = nameOf(p);
  const go = async () => {
    setBusy(true);
    try {
      await del(`${base(p.id)}${forget ? "?forget=1" : ""}`);
      reloadMessages(0);
      toast(d, live(p) ? `${who} is removed.` : "Deleted.");
      if (forget) d({ type: "messagesPerson", id: null }); else onClose();
    } catch (e) { fail(d, e, "Couldn't do that. Try again in a moment."); } finally { setBusy(false); }
  };
  return (
    <div className="msg-pane" role="region" aria-label={live(p) ? `Remove ${who}` : "Delete this chat"}>
      <div className="msg-pane-in">
        <Sec label={live(p) ? `Remove ${who}?` : "Delete this chat?"} />
        {live(p) ? <ul className="msg-list">
          <li><b>On your OS:</b> no more messages will go through. Messages still waiting to go are dropped, and locked notes from {who} you haven't opened are wiped.</li>
          <li><b>On their OS:</b> their OS is told, and {who} gets a notice that you removed them. Locked notes you sent that they haven't opened are wiped. Messages they already have stay on their OS.</li>
          <li>To chat again later, one of you makes a new invite.</li>
        </ul> : <p className="msg-p">The link with {who} has stopped already. This takes them and your messages off this OS. Nothing changes on their side.</p>}
        {live(p) && <label className="msg-check"><input type="checkbox" checked={forget} onChange={(e) => setForget(e.target.checked)} /> Also delete our messages from this OS</label>}
        <div className="msg-actions msg-pane-acts">
          <Button kind="ghost" onClick={onClose}>Cancel</Button>
          <Button kind="danger" disabled={busy} icon={<Trash2 size={13} />} onClick={() => void go()}>{live(p) ? "Remove" : "Delete"}</Button>
        </div>
      </div>
    </div>
  );
}
