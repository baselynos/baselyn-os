// Approvals: what an agent is waiting on the owner to OK before it runs something risky (server/approvals.ts reads the
// owner-action-center plugin's store, and what any agent stops on in a chat, here or on the phone). One from the plugin
// pings Discord at once and texts at 5 minutes; answer wherever you see it first, the first answer counts. Command → Needs you shows the cards; Crew → Approvals adds whether
// approvals are on at all, and the history. Agents can't answer these, by design.
import { useEffect, useState, type ReactNode } from "react";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { useData } from "../lib/data";
import { useStore } from "../lib/store";
import { isPhone, usePhone } from "../lib/viewport";
import type { Approval, Ask } from "../lib/api";
import { Button, EmptyLine, Loading, Menu, PageHead, Portrait, Sec } from "../components/ui";
import { AskCards, askEnd } from "./asks";
import { SecretCards } from "./secret-card";
import { when } from "./crew-when";
import "./approvals.css";


/** Now on the server's clock (the deadlines are its), ticking every second while `on`. */
export function useServerNow(on = true) {
  const { approvalsSkew } = useData();
  const [now, set] = useState(Date.now());
  useEffect(() => {
    if (!on) return;
    set(Date.now());
    const t = setInterval(() => set(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now + approvalsSkew;
}

const mmss = (ms: number) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const took = (ms: number) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))}s` : `${Math.floor(ms / 60_000)}m ${String(Math.round((ms % 60_000) / 1000)).padStart(2, "0")}s`);
export function countdown(a: Approval, now: number) {
  const left = `expires in ${mmss(a.expires - now)}`;
  if (a.chat) return left;
  if (a.imessage === "sent") return `Texted you · ${left}`;
  if (a.imessage === "failed" || a.imessage === "skipped") return `Text didn't go out · ${left}`;
  if (a.imessageAt && now < a.imessageAt) return `iMessage in ${mmss(a.imessageAt - now)} · ${left}`;
  if (a.imessageAt) return `Texting you… · ${left}`;
  return `No text before it expires · ${left}`;
}
const WHERE: Record<string, string> = { discord: "on Discord", imessage: "by iMessage", os: "in the OS", other: "elsewhere" };
const OUTCOME: Record<Approval["outcome"], string> = { waiting: "Waiting", approved: "Approved", denied: "Denied", expired: "Expired", gone: "Agent left", closed: "Closed" };
/** A yes, in words: for the one step, or for longer when that was the button given in the chat itself. */
export const allowed = (a: Approval) => a.lasts === "chat" ? "Allowed for the whole chat" : "Allowed once";
export const ONLY_NO = "This step can't be shown in full here, so it can only be told no.";
const discordSay = (a: Approval) => a.discord === "sent" ? "On Discord too" : a.discord === "sending" ? "Asking on Discord…" : null;

export function ApprovalCard({ a, now }: { a: Approval; now: number }) {
  const { decideApproval, answered } = useData();
  const phone = usePhone();
  const said = answered[a.id];
  // (an answer to one from a chat that didn't reach the agent can be given again: it still waits)
  const again = !!said && !said.ok && !!a.chat && said.item.outcome === "waiting", done = again ? undefined : said;
  const [busy, setBusy] = useState<"once" | "deny" | null>(null);
  const [armed, setArmed] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => { if (!armed) return; const t = setTimeout(() => setArmed(false), 6000); return () => clearTimeout(t); }, [armed]);
  const answer = async (choice: "once" | "deny") => {
    // a phone gets one extra tap for Allow once (both buttons sit under the thumb); on a desktop the click is the answer
    if (choice === "once" && phone && !armed) return setArmed(true);
    setBusy(choice);
    try { await decideApproval(a, choice); } finally { setBusy(null); setArmed(false); }
  };
  const left = a.expires - now;
  // answered somewhere else first is still an answer; too late or refused is the one to flag
  const whole = !a.chat || !a.truncated; // (one from a chat that can't be shown in full can only be told no)
  const settled = done && (done.ok || done.item.outcome === "approved" || done.item.outcome === "denied");
  return (
    <article className={`ap-card ${done ? (settled ? "done" : "missed") : ""}`} aria-label={`${a.agent} needs your OK: ${a.title}`}>
      <div className="ap-head">
        <Portrait id={a.agentId} name={a.agent} size="sm" />
        <span className="ap-who">{a.agent} needs your OK</span>
        {/* a ping that failed is worth a word; one that went out is in Details */}
        {a.discord && !discordSay(a) && <span className="chip alert" title={a.discordNote ?? undefined}>Discord didn't go out</span>}
        {(a.imessage === "failed" || a.imessage === "skipped") && !done && <span className="chip alert">Text didn't go out</span>}
        {!done && <span className={`ap-clock mono ${left < 60_000 ? "soon" : ""}`} title={countdown(a, now)}>{mmss(Math.max(0, left))} left</span>}
      </div>
      <div className="ap-title">{a.title}</div>
      {(a.why || a.impact) && (
        <div className="ap-meta">
          {a.why && <span><b>Why</b> {a.why}</span>}
          {a.impact && <span><b>Impact</b> {a.impact}</span>}
        </div>
      )}
      {(a.command || a.preview) && <pre className="ap-cmd code">{a.command || a.preview}</pre>}
      {!whole && !done && <p className="ap-foot muted">{ONLY_NO}</p>}
      {open && <>
        <pre className="ap-details">{a.details || a.preview}</pre>
        <p className="ap-foot muted">{[discordSay(a), !done && countdown(a, now), !a.chat && `The same ask is ${a.id} in the ping and the text`].filter(Boolean).join(" · ")}</p>
      </>}
      <div className="ap-acts">
        {done ? (
          <span className={`ap-result ${settled ? "" : "missed"}`} role="status">{settled ? <ShieldCheck size={15} /> : <ShieldAlert size={15} />} {done.message}</span>
        ) : (
          <>
            {again && <span className="ap-result missed" role="status"><ShieldAlert size={15} /> {said.message}</span>}
            <Button kind="ghost" className="ap-more" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? "Hide details" : "Details"}</Button>
            {/* the same order as every approval (a Crew chat's too): Deny, then Allow once, the main one, at the right */}
            <Button className="ap-btn" disabled={!!busy} onClick={() => answer("deny")} title={`${a.agent} is told no and doesn't run it.`}>
              {busy === "deny" ? "Denying…" : "Deny"}
            </Button>
            {whole && <Button kind="primary" className={`ap-btn ${armed ? "armed" : ""}`} disabled={!!busy} onClick={() => answer("once")}
              title="Lets this one command run, one time. Nothing is remembered for next time.">
              {busy === "once" ? "Allowing…" : armed ? "Tap again to allow" : "Allow once"}
            </Button>}
          </>
        )}
      </div>
    </article>
  );
}

/** The waiting cards, most urgent first. One just answered here stays a few seconds to say how it went. */
export function ApprovalCards({ empty }: { empty?: ReactNode }) {
  const { pendingApprovals, answered } = useData();
  const recent = Object.values(answered).filter((x) => Date.now() - x.at < 8_000 && !pendingApprovals.some((p) => p.id === x.item.id));
  const now = useServerNow(pendingApprovals.length > 0 || recent.length > 0 || Object.keys(answered).length > 0);
  const shown = [...pendingApprovals.filter((a) => a.expires > now), ...recent.map((x) => x.item)].sort((a, b) => a.expires - b.expires);
  if (!shown.length) return <>{empty ?? null}</>;
  return <div className="ap-list">{shown.map((a) => <ApprovalCard key={a.id} a={a} now={now} />)}</div>;
}

/** What this chat's agent has stopped to ask in it, under its messages, wherever it was asked from: a chat on the phone
 *  opened here, or one opened again. `shown`: the ones a message on screen has its own card for. */
export function ChatApprovals({ profile, session, shown }: { profile: string; session: string | null; shown: string[] }) {
  const { pendingApprovals, answered } = useData();
  const mine = (a: Approval) => !!session && a.chat?.profile === profile && a.chat.session === session && !shown.includes(a.chat.request);
  const recent = Object.values(answered).filter((x) => mine(x.item) && Date.now() - x.at < 8_000 && !pendingApprovals.some((p) => p.id === x.item.id));
  const waiting = pendingApprovals.filter(mine), now = useServerNow(waiting.length > 0 || recent.length > 0);
  const cards = [...waiting.filter((a) => a.expires > now), ...recent.map((x) => x.item)].sort((a, b) => a.expires - b.expires);
  return <>{cards.map((a) => <ApprovalCard key={a.id} a={a} now={now} />)}</>;
}

/** What was answered, newest first: the approvals and the asks in one list. A row opens on what was asked and how it went. */
function Answered({ approvals, asks }: { approvals: Approval[]; asks: Ask[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const rows = [
    ...approvals.map((a) => ({
      id: a.id, at: a.created, title: a.title, by: a.agent, end: a.outcome === "approved" && a.lasts ? allowed(a) : OUTCOME[a.outcome],
      more: <>
        <pre className="ap-cmd code">{a.command || a.preview}</pre>
        <pre className="ap-details">{a.details || a.preview}</pre>
        <p className="ap-foot muted" title={a.id}>
          {[`Asked ${when(a.created)}`, a.answeredAt && `answered ${WHERE[a.where ?? "other"] ?? ""} ${when(a.answeredAt)}, after ${took(a.answeredAt - a.created)}`,
            a.pickedUp ? `${a.agent} picked it up ${when(a.pickedUp)}` : a.outcome === "approved" || a.outcome === "denied" ? `${a.agent} hadn't picked it up` : null,
            a.imessage === "sent" && "texted"].filter(Boolean).join(" · ")}
        </p>
      </>,
    })),
    ...asks.map((a) => { const e = askEnd(a); return {
      id: a.id, at: +new Date(a.created), title: a.title, by: [a.agent, a.task].filter(Boolean).join(" · "), end: e.word,
      more: <>
        {a.detail && <pre className="ap-details">{a.detail}</pre>}
        <p className="ap-said">{e.how}</p>
        <p className="ap-foot muted" title={a.id}>{[`Asked ${when(a.created)}`, a.answeredAt && `answered ${when(a.answeredAt)}`].filter(Boolean).join(" · ")}</p>
      </>,
    }; }),
  ].sort((a, b) => b.at - a.at);
  return (
    <div className="panel">
      {rows.map((r) => (
        <div key={r.id} className="ap-past">
          <button type="button" className="list-row" onClick={() => setOpen(open === r.id ? null : r.id)} aria-expanded={open === r.id}>
            <span className="list-row-main">
              <span className="list-row-title">{r.title}</span>
              <span className="list-row-meta">{r.by} · {when(r.at)}</span>
            </span>
            <span className="need-state">{r.end}</span>
          </button>
          {open === r.id && <div className="ap-past-more">{r.more}</div>}
        </div>
      ))}
    </div>
  );
}

export function ApprovalsMain() {
  const { s } = useStore();
  const { approvals, approvalsError, pendingApprovals, reloadApprovals, pendingAsks, pendingSecrets, asks } = useData();
  const st = approvals?.status;
  const history = approvals?.history ?? [], past = asks?.recent ?? [];
  const waiting = pendingSecrets.length + pendingAsks.length + pendingApprovals.length;
  return (
    <div className="page ap-page">
      <PageHead title="Approvals"
        help={<>When an agent wants to run something risky, it stops and asks you here and on your phone. Answer wherever you see it first; the first answer counts. Agents can't answer these.<br />
          An ask comes from a run that can't stop and wait (a scheduled sweep): the agent wants your go on a step, or an answer. A Go or an answer opens a chat with it, where the step runs and any approval shows up.
          {st?.on && <><br />{st.message}</>}</>}
        actions={<Menu label="More for Approvals" align="end" items={[{ label: "Check again now", disabled: s.demo, onClick: reloadApprovals }]} />} />
      {approvalsError && <div className="banner alert" role="alert">Couldn't load approvals: {approvalsError} <Button size="sm" disabled={s.demo} onClick={reloadApprovals}>Try again</Button></div>}
      {approvals?.error && <div className="banner alert" role="alert">{approvals.error}</div>}
      {st && !st.on && <div className="banner"><ShieldAlert size={15} /><span>{st.message}</span></div>}
      {!approvals && !approvalsError && <Loading label="Reading approvals…" />}

      <Sec label="Waiting on You" />
      <SecretCards />
      <ApprovalCards />
      <AskCards />
      {!waiting && approvals && !approvalsError && !approvals.error && <EmptyLine>Nothing is waiting.</EmptyLine>}

      {history.length + past.length > 0 && <>
        <Sec label="Answered Lately" />
        <Answered approvals={history} asks={past} />
      </>}
    </div>
  );
}
