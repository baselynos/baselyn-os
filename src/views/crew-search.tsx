import { ForwardQuote } from "./forward-quote";
import type { ForwardView } from "../lib/forward-view.ts";
// Crew → Search: find a word across every crew conversation (index: server/crew-search.ts), grouped by conversation,
// newest first. Open one to read it with every match highlighted and step through them like find-in-page.
// Keys: Enter / Shift+Enter = next / previous match, running on into the next / previous conversation;
// Alt+↓ / Alt+↑ = next / previous conversation; Esc = back to the list, then clear; / = back to the search box.
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, ListFilter, Search, Users, X } from "lucide-react";
import { useStore, toast } from "../lib/store";
import { api, post } from "../lib/api";
import { ago } from "../lib/format";
import { usePhone } from "../lib/viewport";
import { parseTerms, type Part } from "../lib/crew-find";
import { Button, Empty, IconButton, Loading, Menu, Portrait, ToolHead } from "../components/ui";
import { useFind } from "../components/FindBar";
import { agentId, RichText } from "./comms";
import { CREW_NAMES, has } from "../lib/instance";
import { sourceLabel } from "../lib/chat-sources";
import { when } from "./crew-when";
import "./rooms.css";
import "./crew-search.css";

type Convo = {
  key: string; kind: "hermes" | "room"; profile: string | null; agent: string | null; sid: string; title: string | null; source: string;
  startedAt: string | null; lastAt: string | null; archived: boolean;
};
type Hit = Convo & { messages: number; hits: number; snippets: { id: number; role: string; who: string; at: string | null; parts: Part[] }[] };
type Index = { messages: number; conversations: number; syncedAt: string | null; building: boolean; errors: string[]; scopes: { id: string; name: string }[] };
type Results = { q: string; terms: string[]; total: { sessions: number; messages: number }; offset: number; sessions: Hit[]; index: Index };
type Msg = { forwarded?: ForwardView; id: number; role: string; who: string; at: string | null; text: string; cut: boolean; hit: boolean };
type Gap = { gap: number; after: number | null; before: number | null };
type Item = Msg | Gap;
type Transcript = { convo: Convo; terms: string[]; total: number; hits: number; shownHits: number; items: Item[] };

const isGap = (i: Item): i is Gap => "gap" in i;
const plural = (n: number, w: string) => `${n.toLocaleString()} ${w}${n === 1 ? "" : w.endsWith("h") ? "es" : "s"}`;
const PAGE = 30;

const Face = ({ c }: { c: Convo }) =>
  c.kind === "room" ? <span className="cs-room-face"><Users size={12} /></span> : <Portrait id={agentId(c.profile ?? "default")} name={c.agent ?? "?"} size="sm" />;

function useResults(q: string, scope: string) {
  const [res, setRes] = useState<Results | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const seq = useRef(0);
  const load = async (offset = 0) => {
    const n = ++seq.current;
    setBusy(true);
    try {
      const r = await api<Results>(`/os/api/crew/search?q=${encodeURIComponent(q)}&scope=${encodeURIComponent(scope)}&offset=${offset}&limit=${PAGE}`);
      if (n !== seq.current) return;
      setRes((prev) => (offset && prev ? { ...r, sessions: [...prev.sessions, ...r.sessions] } : r));
      setErr(null);
    } catch (e: any) { if (n === seq.current) setErr(e.message); }
    finally { if (n === seq.current) setBusy(false); }
  };
  useEffect(() => { const t = setTimeout(() => load(0), q.trim() ? 180 : 0); return () => clearTimeout(t); }, [q, scope]);
  return { res, busy, err, load };
}

function useTranscript(key: string | null, q: string) {
  const [t, setT] = useState<Transcript | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setErr(null);
    if (!key) { setT(null); return; }
    let live = true;
    const tm = setTimeout(() => api<Transcript>(`/os/api/crew/search/convo?key=${encodeURIComponent(key)}&q=${encodeURIComponent(q)}`)
      .then((r) => { if (live) { setT(r); setErr(null); } })
      .catch((e) => { if (live) setErr(e.message); }), 120);
    return () => { live = false; clearTimeout(tm); };
  }, [key, q]);
  // a folded stretch of a long conversation, opened in place
  const expand = async (g: Gap) => {
    const qs = new URLSearchParams({ key: key!, q });
    if (g.after !== null) qs.set("after", String(g.after));
    if (g.before !== null) qs.set("before", String(g.before));
    try {
      const r = await api<Transcript>(`/os/api/crew/search/convo?${qs}`);
      setT((cur) => cur && { ...cur, items: cur.items.flatMap((i) => (i === g ? r.items : [i])) });
    } catch (e: any) { setErr(e.message); }
  };
  return { t: t && t.convo.key === key ? t : null, err, expand };
}

export function CrewSearchMain() {
  const { s, d } = useStore();
  const { q, scope, open, focus } = s.crewSearch;
  const phone = usePhone();
  const { res, busy, err, load } = useResults(q, scope);
  const { t, err: readErr, expand } = useTranscript(open, q);
  const input = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null), scroller = useRef<HTMLDivElement>(null), resultsEl = useRef<HTMLDivElement>(null);
  const find = useFind(root, scroller, t ? q : "", open, t, focus);
  const list = res?.sessions ?? [];
  const idx = list.findIndex((x) => x.key === open);
  const hasQ = parseTerms(q).length > 0;

  const openAt = (key: string, f: number | "last" | null = null) => d({ type: "crewSearch", open: key, focus: f });
  const stepConvo = (dir: 1 | -1, f: "last" | null = null) => { const n = list[idx + dir]; if (n) openAt(n.key, f); };
  const next = () => { if (!open) { if (list[0]) openAt(list[0].key); return; } if (!find.next()) stepConvo(1); };
  const prev = () => { if (open && !find.prev()) stepConvo(-1, "last"); };
  const close = () => d({ type: "crewSearch", open: null, focus: null });

  // the open conversation's card stays in view in the list while stepping
  useEffect(() => { resultsEl.current?.querySelector(".cs-res.on")?.scrollIntoView({ block: "nearest" }); }, [open]);
  // Enter / Shift+Enter keep working after a click in the conversation; / returns to the box
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest?.("input, textarea, select, button, a, [role=button], [contenteditable], .term")) return;
      if (e.key === "/") { e.preventDefault(); input.current?.focus(); }
      else if (e.key === "Enter" && open) { e.preventDefault(); e.shiftKey ? prev() : next(); }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  });

  const reindex = async () => {
    try { const r = await post<any>("/os/api/crew/search/reindex"); toast(d, `Read ${plural(r.sessions + r.rooms, "chat")} again`); load(0); }
    catch (e: any) { toast(d, e.message, true); }
  };
  const c = t?.convo;
  const whose = [{ id: "", name: "Everyone" }, ...(res?.index.scopes ?? []), { id: "rooms", name: "Rooms" }];
  const from1 = (x: Convo) => [x.kind === "room" ? "Room" : `${x.agent} · ${sourceLabel(x.source)}`, x.archived && "archived"].filter(Boolean).join(" · ");
  const none = !!res && res.q === q && !list.length && !busy;
  const blank = !open && (!hasQ || none); // nothing to list and nothing open: one line in the middle, not two empty halves
  // the conversation its files are opened from (server/linked.ts)
  const from = !c ? undefined : c.kind === "room" ? `room:${c.sid}` : `crew:${c.profile ?? "default"}:${c.sid}`;
  const openInChat = () => {
    d({ type: "crewFind", find: { q, target: `comms:${c!.profile}:${c!.sid}` } });
    d({ type: "comms", profile: c!.profile!, session: c!.sid });
    d({ type: "crew", mode: "chat" });
  };
  const openRoom = () => { d({ type: "crewFind", find: { q, target: `room:${c!.sid}` } }); d({ type: "crewRoom", id: c!.sid }); };

  return (
    <div className={`studio crew-search ${open ? "reading" : ""} ${blank ? "blank" : ""}`}>
      <ToolHead className="cs-top" title="Search">
        <label className="search-field cs-q">
          <Search size={14} aria-hidden />
          <input ref={input} className="input" type="search" value={q} autoFocus={!phone} spellCheck={false} enterKeyHint="search" aria-label="Search crew messages"
            placeholder="Search every crew chat" title="Enter goes to the next match, Shift+Enter back"
            onChange={(e) => d(e.target.value ? { type: "crewSearch", q: e.target.value } : { type: "crewSearch", q: "", open: null, focus: null })}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); e.shiftKey ? prev() : next(); }
              else if (e.altKey && e.key === "ArrowDown") { e.preventDefault(); open ? stepConvo(1) : list[0] && openAt(list[0].key); }
              else if (e.altKey && e.key === "ArrowUp") { e.preventDefault(); stepConvo(-1); }
              else if (e.key === "Escape") { if (open) close(); else if (q) d({ type: "crewSearch", q: "" }); }
            }} />
        </label>
        {busy && <span className="dot working" role="status" aria-label="Searching" />}
        <Menu label="Whose chats" icon={<ListFilter size={14} />} align="end" pressed={!!scope} text={scope ? whose.find((x) => x.id === scope)?.name ?? "Filter" : "Filter"}
          items={whose.map((x) => ({ label: x.name, on: x.id === scope, onClick: () => d({ type: "crewSearch", scope: x.id }) }))} />
        <Menu label="More for Search" align="end" items={[{ label: res?.index.building ? "Reading new messages…" : "Read new messages now", disabled: !!res?.index.building,
          hint: res?.index.syncedAt ? `read ${ago(res.index.syncedAt)}` : undefined, onClick: reindex }]} />
      </ToolHead>
      {err && <div className="banner alert cs-err" role="alert">{err}</div>}
      {!!res?.index.errors.length && <div className="banner alert cs-err" role="alert" title={res.index.errors.join("\n")}>Some chats couldn't be read, so they may be missing here.</div>}

      {blank ? (
        none && hasQ
          ? <Empty title="No matches" action={scope ? <Button onClick={() => d({ type: "crewSearch", scope: "" })}>Search everyone</Button> : undefined}>No chat says “{q}”{scope ? " here" : ""}.</Empty>
          : <Empty title="Find an old chat">Type a word you remember. It looks through every chat with {CREW_NAMES}{has("rooms") ? " and every room" : ""}, wherever it happened.</Empty>
      ) : <div className="cs-grid">
        <div className="cs-results" ref={resultsEl}>
          {!res && busy && <Loading label="Searching…" />}
          {hasQ && <>
            {list.map((h) => (
              <div key={h.key} role="button" tabIndex={0} className={`cs-res ${open === h.key ? "on" : ""}`} title={`${plural(h.hits, "match")} in ${plural(h.messages, "message")}`}
                onClick={() => openAt(h.key)} onKeyDown={(e) => { if (e.key === "Enter" && e.target === e.currentTarget) { e.preventDefault(); openAt(h.key); } }}>
                <Face c={h} />
                <div className="cs-res-main">
                  <div className="cs-res-head"><span className="cs-res-title ellipsis">{h.title || "Untitled"}</span><span className="cs-date num">{when(h.lastAt)}</span></div>
                  <div className="cs-res-meta ellipsis">{from1(h)}</div>
                  {h.snippets.map((sn) => (
                    <button key={sn.id} className="cs-snip" title="Open at this message" onClick={(e) => { e.stopPropagation(); openAt(h.key, sn.id); }}>
                      <span className="cs-snip-who">{sn.who}: </span>
                      {sn.parts.map(([text, m], i) => (m ? <mark key={i}>{text}</mark> : <span key={i}>{text}</span>))}
                    </button>
                  ))}
                </div>
              </div>
            ))}
            {res && list.length < res.total.sessions && (
              <Button kind="ghost" size="sm" className="cs-load" disabled={busy} onClick={() => load(list.length)}>Show more chats</Button>
            )}
          </>}
        </div>

        <div className="cs-read">
          {!open ? <p className="cs-pick">Pick a chat to read it here.</p> : (
            <>
              <div className="cs-read-head">
                {phone && <IconButton label="Results" icon={<ArrowLeft size={16} />} onClick={close} />}
                {c && !phone && <Face c={c} />}
                <div className="cs-read-name">
                  <div className="cs-read-title ellipsis" role="heading" aria-level={2}>{c?.title || (c ? "Untitled" : "Opening…")}</div>
                  {c && <div className="cs-read-sub ellipsis">{[from1(c), when(c.lastAt ?? c.startedAt)].filter(Boolean).join(" · ")}</div>}
                </div>
                {c?.kind === "hermes" && c.source === "api_server" && !c.archived && <Button onClick={openInChat} title="Go on with it, with the same words marked">Open in chat</Button>}
                {c?.kind === "room" && !c.archived && <Button onClick={openRoom}>Open room</Button>}
                {!phone && <IconButton label="Close" title="Close (Esc)" icon={<X size={14} />} onClick={close} />}
              </div>
              <div className="cs-find">
                <span className="cs-count num">{find.count ? `Match ${find.at + 1} of ${find.count}` : t && hasQ ? "No match shown" : ""}</span>
                <IconButton label="Previous match" title="Previous match (Shift+Enter)" icon={<ChevronUp size={15} />} disabled={!find.count && idx <= 0} onClick={prev} />
                <IconButton label="Next match" title="Next match (Enter)" icon={<ChevronDown size={15} />} disabled={!find.count && idx >= list.length - 1} onClick={next} />
                {t && t.shownHits < t.hits && <span className="cs-count">{plural(t.hits - t.shownHits, "more match")} folded below</span>}
                <span className="grow" />
                {idx >= 0 && res && <span className="cs-count num">Chat {idx + 1} of {res.total.sessions}</span>}
                <IconButton label="Previous chat" title="Previous chat (Alt+↑)" icon={<ChevronLeft size={15} />} disabled={idx <= 0} onClick={() => stepConvo(-1)} />
                <IconButton label="Next chat" title="Next chat (Alt+↓)" icon={<ChevronRight size={15} />} disabled={idx < 0 || idx >= list.length - 1} onClick={() => stepConvo(1)} />
              </div>
              <div className="cs-log" ref={scroller}>
                {readErr && <div className="banner alert">{readErr}</div>}
                <div className="room-log" ref={root}>
                  {!t && !readErr && <Loading label="Opening…" />}
                  {t?.items.map((i, n) => isGap(i) ? (
                    <Button key={`g${n}`} kind="ghost" size="sm" className="cs-gap" onClick={() => expand(i)}>Show {plural(i.gap, "message")} between</Button>
                  ) : (
                    <div key={i.id} data-doc={i.id} className={`room-msg cs-msg ${i.role === "user" ? "me" : ""} ${i.hit ? "hit" : ""}`}>
                      <div className="room-msg-head" data-nofind>
                        <span className="room-who">{i.who}</span>
                        <span className="room-when">{when(i.at)}</span>
                      </div>
                      <div className="room-body">
                        {i.role === "user" ? <div className="cs-user">{i.forwarded ? <>{i.forwarded.note}<ForwardQuote view={i.forwarded} sentAt={i.at ? Date.parse(i.at) : undefined} /></> : i.text}</div> : <RichText text={i.text} from={from} />}
                        {i.cut && <div className="cs-cut" data-nofind>The rest of this message isn't kept here.</div>}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      </div>}
    </div>
  );
}
