// The cards in a live call for its harder questions (server/call-asks.ts): one being looked up, what came back, and
// anything that waits for the owner's tap. The call goes on beside them.
import { useEffect, useState } from "react";
import { Check, ChevronDown, ChevronUp, Clock, Hand, Loader2, ShieldAlert } from "lucide-react";
import { Button, Markdown } from "../components/ui";
import type { ServerToClientEvent } from "../lib/realtime-voice";

type AskEvent = Extract<ServerToClientEvent, { type: "ask" }>;
export type CallAsk = AskEvent & { since: number; took?: number; tapped?: boolean };

/** The cards after one more event: a question's card moves on in place, a settled one goes. */
export function nextAsks(prev: CallAsk[], ev: AskEvent, now = Date.now()): CallAsk[] {
  if (ev.state === "settled") return prev.filter((a) => a.id !== ev.id);
  const old = prev.find((a) => a.id === ev.id);
  const since = !old || ev.state === "working" ? now : old.since;
  const next: CallAsk = { ...ev, since, ...(old && ev.state !== "working" && ev.state !== "waiting" ? { took: Math.round((now - old.since) / 1000) } : {}) };
  // an answer already back makes room for the newer ones: the last two are kept (all of them are in the chat)
  const rest = prev.filter((a) => a.id !== ev.id), back = rest.filter((a) => a.took !== undefined);
  return [...rest.filter((a) => a.took === undefined || back.indexOf(a) >= back.length - 1), next];
}

const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;

type Shown = { a: CallAsk; ended: boolean; onTap: (id: string, yes: boolean) => void; open: boolean; onOpen: (open: boolean) => void; compact: boolean };

function Card({ a, ended, onTap, open, onOpen, compact }: Shown) {
  const [, tick] = useState(0);
  const working = a.state === "working";
  useEffect(() => {
    if (!working || ended) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [working, ended]);
  const needs = a.state === "needs";
  const name = needs ? "Needs your tap" : a.state === "waiting" ? "Up next" : working ? (a.job ? "On it" : "Looking it up")
    : a.state === "done" ? (a.job ? "Done" : "Found it") : a.state === "late" ? "Still working" : "Didn’t finish";
  const Icon = needs ? Hand : a.state === "waiting" ? Clock : working ? Loader2 : a.state === "done" ? Check : a.state === "late" ? Clock : ShieldAlert;
  const note = needs ? (a.tap ? "Nothing has happened yet. Also in Approvals." : a.title ? "Nothing has happened yet. Open it in Approvals." : "Nothing has happened yet. Answer it in the chat.")
    : a.state === "late" || (ended && (working || a.state === "waiting")) ? "The answer will be in Crew."
      : a.state === "failed" ? (a.chat ? "What it got to is in Crew." : "It didn’t reach the chat. Try asking again.")
        : a.state === "done" ? "Saved in Crew" : "";
  const time = working && !ended ? clock(Math.max(0, Math.floor((Date.now() - a.since) / 1000))) : a.state === "done" && a.took ? clock(a.took) : null;
  const reads = a.state === "done" && !!a.text;
  return (
    <article className={`rtv-ask ${a.state} ${compact ? "compact" : ""}`} aria-label={`${name}: ${a.title ?? a.question}`}>
      <div className="rtv-ask-head">
        <Icon size={13} className={working && !ended ? "spin" : undefined} aria-hidden="true" />
        <span className="rtv-ask-name">{name}</span>
        {!compact && time && <span className="rtv-ask-time">{time}</span>}
      </div>
      <div className="rtv-ask-what" title={compact ? a.title ?? a.question : undefined}>{a.title ?? a.question}</div>
      {compact && time && !reads && <span className="rtv-ask-time">{time}</span>}
      {/* a step is shown whole before it can be approved */}
      {needs && a.text && <div className="rtv-ask-step">{a.text}</div>}
      {open && a.text && <div className="rtv-ask-text"><Markdown source={a.text} outside /></div>}
      {(compact ? reads : note || reads) && (
        <div className="rtv-ask-foot">
          {!compact && <span className="rtv-ask-note">{note}</span>}
          {reads && (
            <Button type="button" size={compact ? "sm" : undefined} onClick={() => onOpen(!open)} aria-expanded={open}>
              {open ? <ChevronUp size={12} /> : <ChevronDown size={12} />} {open ? "Close" : compact ? "Read" : "Read it all"}
            </Button>
          )}
        </div>
      )}
      {needs && a.tap && !ended && (
        <div className="rtv-ask-acts">
          <Button type="button" disabled={a.tapped} onClick={() => onTap(a.id, false)}>Not now</Button>
          <Button type="button" kind="primary" disabled={a.tapped} onClick={() => onTap(a.id, true)}>Approve</Button>
        </div>
      )}
    </article>
  );
}

export function CallAskCards({ asks, ended, onTap }: { asks: CallAsk[]; ended: boolean; onTap: (id: string, yes: boolean) => void }) {
  const [openId, setOpenId] = useState<string | null>(null);
  if (!asks.length) return null;
  // what waits for a tap first, then what is under way, then what came back
  const rank = (a: CallAsk) => (a.state === "needs" ? 0 : a.took === undefined ? 1 : 2);
  // A question that led to the step waiting for a tap has no card of its own meanwhile: it is one thing, and it waits.
  const steps = new Set(asks.filter((a) => a.state === "needs").map((a) => a.question));
  const sorted = asks.filter((a) => a.state !== "working" || !steps.has(a.question)).sort((a, b) => rank(a) - rank(b));
  // One being read has the room to itself, until it is closed or something needs a tap.
  const reading = sorted[0].state === "needs" ? undefined : sorted.find((a) => a.id === openId && a.text);
  const shown = reading ? [reading] : sorted;
  return (
    <div className={`rtv-asks ${reading ? "reading" : ""}`}>
      {shown.map((a, i) => <Card key={a.id} a={a} ended={ended} onTap={onTap} open={a === reading} onOpen={(open) => setOpenId(open ? a.id : null)}
        compact={i > 0 && a.state !== "needs" && (shown.length > 2 || shown[0].state === "needs")} />)}
    </div>
  );
}
