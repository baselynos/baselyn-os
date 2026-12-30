// Asks: an agent's "go on this step?" or question that Hermes couldn't hold open as an approval (a cron sweep, a one-shot
// run). Server: server/asks.ts. Shown in Command → Needs you, and Crew → Approvals where that's on. A Go or an answer is
// handed to the agent as a new Crew chat (crewDraft, sent right away), so the step runs live there and any approval it
// hits shows its Allow / Deny buttons in that chat. Not now is only recorded; the agent reads it. Agents can't answer.
import { useEffect, useState, type ReactNode } from "react";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { useData } from "../lib/data";
import { toast, useStore } from "../lib/store";
import { holdsSecretLine, SECRET_NOT_CHAT } from "../lib/secret-line";
import { useKeyStop } from "../components/KeyGuard";
import { isPhone, usePhone } from "../lib/viewport";
import { has } from "../lib/instance";
import type { Ask, AskAnswerInput } from "../lib/api";
import { Button, Portrait } from "../components/ui";
import { ago } from "../lib/format";
import { when } from "./crew-when";
import "./approvals.css";

const NOT_NOW = "not now";

/** Asks are listed first in Crew → Approvals where that's on (it doesn't change with the project picked in the title
 *  bar, the way Command does), else in Command → Needs you. On a phone the side panel closes so the cards show. */
const LONG = 280; // a detail longer than this opens on request

type Draft = { choices: string[]; say: string };
function AskQuestions({ questions, busy, answer }: {
  questions: NonNullable<Ask["questions"]>; busy: AskAnswerInput | null; answer: (value: AskAnswerInput) => Promise<void>;
}) {
  const [drafts, setDrafts] = useState(() => new Map<string, Draft>());
  const update = (id: string, draft: Partial<Draft>) => setDrafts((current) =>
    new Map(current).set(id, { choices: [], say: "", ...current.get(id), ...draft }));
  const answers = questions.flatMap(({ id }) => {
    const draft = drafts.get(id);
    return draft && (draft.choices.length || draft.say.trim()) ? [{ id, choices: draft.choices, say: draft.say.trim() }] : [];
  });
  return (
    <form className="ask-questions" onSubmit={(e) => { e.preventDefault(); if (!busy && answers.length) void answer({ answers }); }}>
      {questions.map((q) => {
        const selected = drafts.get(q.id)?.choices ?? [];
        return (
          <fieldset key={q.id} disabled={!!busy}>
            <legend>{q.prompt}</legend>
            {q.detail && <p className="ask-question-detail">{q.detail}</p>}
            {q.choices.map((c) => (
              <label key={c.id} className="ask-option">
                <input
                  type={q.multi ? "checkbox" : "radio"} name={q.id} value={c.id} checked={selected.includes(c.id)}
                  onChange={(e) => update(q.id, {
                    choices: !q.multi ? [c.id] : e.target.checked ? [...selected, c.id] : selected.filter((id) => id !== c.id),
                  })}
                />
                <span>
                  {c.label} {c.recommended && <span className="chip quiet">Recommended</span>}
                  {c.note && <span className="ask-option-note">{c.note}</span>}
                </span>
              </label>
            ))}
            {q.free !== false && <input className="input" value={drafts.get(q.id)?.say ?? ""} onChange={(e) => update(q.id, { say: e.target.value })}
              placeholder={q.choices.length ? "Or say it your way" : "Your answer"} maxLength={1000} aria-label={`Your answer to ${q.prompt}`} />}
          </fieldset>
        );
      })}
      <div className="ap-acts">
        <Button kind="ghost" className="ap-btn" disabled={!!busy} onClick={() => answer(NOT_NOW)}>{busy === NOT_NOW ? "Saving…" : "Not now"}</Button>
        <Button kind="primary" className="ap-btn" type="submit" disabled={!!busy || !answers.length}>{busy && typeof busy === "object" ? "Sending…" : "Send answers"}</Button>
      </div>
    </form>
  );
}

export function AskCard({ a }: { a: Ask }) {
  const { d } = useStore();
  const { answerAsk, asked } = useData();
  const phone = usePhone();
  const done = asked[a.id];
  const [busy, setBusy] = useState<AskAnswerInput | null>(null);
  const [armed, setArmed] = useState(false);
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  useEffect(() => { if (!armed) return; const t = setTimeout(() => setArmed(false), 6000); return () => clearTimeout(t); }, [armed]);
  const keyStop = useKeyStop(d);
  const answer = async (value: AskAnswerInput) => {
    // the owner's own words go to the agent as a chat: a /secret line in them never does (src/lib/secret-line.ts)
    const typed = typeof value === "string" ? value : (value.answers as { say?: unknown }[]).map((x) => (typeof x?.say === "string" ? x.say : "")).join("\n");
    if (holdsSecretLine(typed)) return toast(d, SECRET_NOT_CHAT, true);
    if (keyStop(typed)) return;
    // a phone gets one extra tap for Go (both buttons sit under the thumb), like Approve on an approval
    if (a.kind === "go" && value === "go" && phone && !armed) return setArmed(true);
    setBusy(value);
    try {
      const r = await answerAsk(a, value);
      // the agent gets it as a new Crew chat, sent right away; the run (and any Allow button) shows there
      if (r.ok && r.send) d({ type: "crewDraft", profile: r.send.profile, text: r.send.text, send: true });
    } finally { setBusy(null); setArmed(false); }
  };
  const settled = done && (done.ok || done.item.status !== "waiting");
  const questions = a.questions?.length ? a.questions : null;
  const verb = a.kind === "go" ? "needs your go" : "has a question";
  const long = a.detail.length > LONG;
  return (
    <article className={`ap-card ask-card ${done ? (settled ? "done" : "missed") : ""}`} aria-label={`${a.agent} ${verb}: ${a.title}`}>
      <div className="ap-head">
        <Portrait id={a.agentId} name={a.agent} size="sm" />
        <span className="ap-who">{a.agent} {verb}</span>
        <span className="ap-clock mono" title={`Asked ${when(a.created)}`}>{ago(a.created)}{a.discord && <> · <a href={a.discord} target="_blank" rel="noreferrer" title="The same ask on Discord">Discord</a></>}</span>
      </div>
      <div className="ap-title">{a.title}</div>
      {a.detail && (long && !open
        ? <Button kind="ghost" size="sm" className="ap-more" onClick={() => setOpen(true)}>Show the details</Button>
        : <pre className="ap-details">{a.detail}</pre>)}
      {/* what it's for, and what a yes or an answer sets going: known before it's pressed */}
      {!settled && <p className="ask-starts">{a.task && <>For {a.task}. </>}{!a.profile ? `${a.agent} reads your answer from the OS.`
        : a.kind === "go" ? `Go starts a new chat where ${a.agent} runs this step.` : `Answering starts a new chat with ${a.agent}.`}</p>}
      <div className="ap-acts">
        {done && !settled && questions && <span className="ap-result missed" role="status"><ShieldAlert size={15} /> {done.message}</span>}
        {done && (settled || !questions) ? (
          <span className={`ap-result ${settled ? "" : "missed"}`} role="status">{settled ? <ShieldCheck size={15} /> : <ShieldAlert size={15} />} {done.message}</span>
        ) : a.kind === "go" ? (
          <>
            {/* as an approval: the no at the left, the go (the main one) at the right */}
            <Button className="ap-btn" disabled={!!busy} onClick={() => answer(NOT_NOW)} title={`${a.agent} is told not now and doesn't run it.`}>
              {busy === NOT_NOW ? "Saving…" : "Not now"}
            </Button>
            <Button kind="primary" className={`ap-btn ${armed ? "armed" : ""}`} disabled={!!busy} onClick={() => answer("go")}
              title={`${a.agent} runs this step in a new Crew chat. If it needs approval, you allow it there.`}>
              {busy === "go" ? "Sending…" : armed ? "Tap again: go" : "Go"}
            </Button>
          </>
        ) : questions ? (
          <AskQuestions questions={questions} busy={busy} answer={answer} />
        ) : (
          <>
            <Button kind="ghost" className="ap-btn" disabled={!!busy} onClick={() => answer(NOT_NOW)}>{busy === NOT_NOW ? "Saving…" : "Not now"}</Button>
            {a.choices.map((c) => (
              <Button key={c} className="ap-btn" disabled={!!busy} onClick={() => answer(c)}>{busy === c ? "Sending…" : c}</Button>
            ))}
            <form className="ask-say" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void answer(text.trim()); }}>
              <input className="input" value={text} onChange={(e) => setText(e.target.value)} placeholder={a.choices.length ? "Or say it yourself" : "Your answer"} maxLength={1000} aria-label={`Your answer to ${a.agent}`} />
              <Button kind="primary" className="ap-btn" disabled={!!busy || !text.trim()} type="submit">{busy && busy === text.trim() ? "Sending…" : "Send"}</Button>
            </form>
          </>
        )}
      </div>
    </article>
  );
}

/** The waiting asks, oldest first. One just answered here stays a few seconds to say how it went. */
export function AskCards({ empty }: { empty?: ReactNode }) {
  const { pendingAsks, asked } = useData();
  const [, tick] = useState(0);
  const recent = Object.values(asked).filter((x) => Date.now() - x.at < 8_000 && !pendingAsks.some((p) => p.id === x.item.id));
  useEffect(() => { if (!recent.length) return; const t = setTimeout(() => tick((n) => n + 1), 8_000); return () => clearTimeout(t); }, [recent.length]);
  const shown = [...pendingAsks, ...recent.map((x) => x.item)];
  if (!shown.length) return <>{empty ?? null}</>;
  return <div className="ap-list">{shown.map((a) => <AskCard key={a.id} a={a} />)}</div>;
}

/** How an answered or closed ask ended: a word for its row, and the whole of it (Crew → Approvals, Answered Lately). */
export const askEnd = (a: Ask): { word: string; how: string } =>
  a.status !== "answered" ? { word: "Closed", how: `Closed by ${a.agent}${a.note ? `: ${a.note}` : ""}` }
  : a.kind === "go" && a.answer === "go" ? { word: "Go", how: "Go, in the OS" }
  : a.answer === NOT_NOW ? { word: "Not now", how: "Not now, in the OS" }
  : { word: "Answered", how: `Answered in the OS: ${a.answer?.includes("\n") ? "\n" : ""}${a.answer}` };
