// One polling layer for everything that comes from the server. Demo mode swaps in fake Mira data.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { api, ApiError, motionOver, post, type Signin, type Agent, type Approval, type ApprovalsData, type Ask, type AskAnswer, type AskAnswerInput, type AsksData, type SecretCardData, type SecretsData, type Cached, type ContentMeta, type Job, type JotSummary, type MotionState, type Project, type Session } from "./api";
import { demoAgents, demoApprovals, demoAsks } from "./demo";
import { ask, last, open, refused } from "./answers";
import { useStore } from "./store";
import { featureRev, has, subscribeFeatures, VIEW_ONLY } from "./instance";

/** Changes whenever a feature switch does: put it in the deps of a memo or effect that asks has(). */
export const useFeatureRev = () => useSyncExternalStore(subscribeFeatures, featureRev);

/** Asked now and every so often. A screen opened again starts from its last answer (lib/answers.ts). */
export function usePoll<T>(path: string, everyMs: number, enabled = true) {
  const [data, setData] = useState<T | null>(() => (enabled ? last<T>(path) : null));
  const [error, setError] = useState<string | null>(null);
  const tick = useRef(0);
  const load = useCallback(async (first = false) => {
    const n = ++tick.current;
    try {
      const v = await (first === true ? open<T>(path) : ask<T>(path));
      if (n === tick.current) { setData(v); setError(null); }
    } catch (e: any) {
      if (n === tick.current) { if (refused(e) && e.status !== 404) setData(null); setError(e.message); }
    }
  }, [path]);
  useEffect(() => {
    if (!enabled) return;
    load(true);
    const t = setInterval(() => document.visibilityState === "visible" && load(), everyMs);
    return () => clearInterval(t);
  }, [load, everyMs, enabled]);
  return { data: enabled ? data : null, error: enabled ? error : null, reload: load }; // switched off: nothing, not the last answer
}

type Range = { low: number; high: number; tokens: number; complete: boolean };
export type SpendSummary = { available: boolean; error?: string; generatedAt: string; hermes: Range; claudeCode: Range & { available: boolean }; codexCli: Range & { available: boolean };
  devices?: { id: string; label: string; low: number; high: number; tokens: number }[]; // the MacBook's Claude Code + Codex (server/usage-devices.ts)
  total: { low: number; high: number }; quota: { weekly?: { usedPercent: number | null; resetAt: number | null } | null; plan?: string; error?: string | null } | null };

type Data = {
  config: any;
  agents: Agent[]; agentsError: string | null; agentsAt: number;
  spend: SpendSummary | null; // AI spend · 7 days (server/ai-spend.ts summary): null until collected, or on an OS without it
  projects: Project[]; content: ContentMeta | null; reloadProjects: () => void;
  jobs: Job[]; studio: any; reloadStudio: () => void;
  motion: MotionState | null; reloadMotion: () => void;
  sessions: Session[]; reloadSessions: () => void;
  libraryRev: number; bumpLibrary: () => void;
  // Jot: open reminders (Command's "needs you", the calendar, the sidebar badge) and the counts
  jot: JotSummary | null; reloadJot: () => void; overdue: JotSummary["reminders"];
  // Approvals (views/approvals.tsx): what an agent is waiting on the owner to OK. skew = server clock − this browser's, for
  // the countdowns; answered = what this browser just answered, kept a few seconds so the card can say how it went.
  approvals: ApprovalsData | null; approvalsError: string | null; pendingApprovals: Approval[]; approvalsSkew: number; reloadApprovals: () => void;
  // Settings → Sign-ins: the ones that are signed out (Command's "needs you"), and a reload for after a Test or a sign-in
  signinIssues: Signin[]; reloadSignins: () => void;
  decideApproval: (a: Approval, choice: "once" | "deny") => Promise<Answered>; answered: Record<string, Answered>;
  // Asks (server/asks.ts): an agent's "go?" or question. answerAsk saves the answer; the card hands a Go or an answer to
  // the agent as a new Crew chat (r.send). asked = what this browser just answered, kept a few seconds like answered.
  asks: AsksData | null; asksError: string | null; pendingAsks: Ask[]; reloadAsks: () => void;
  answerAsk: (a: Ask, answer: AskAnswerInput) => Promise<AskAnswered>; asked: Record<string, AskAnswered>;
  // The secret card (server/secret-asks.ts): agents' requests for a key, waiting on the owner (never a value), the
  // places a value can go and whether a password manager is connected
  secrets: SecretsData | null; pendingSecrets: SecretCardData[]; reloadSecrets: () => void;
};
export type Answered = { ok: boolean; message: string; item: Approval; at: number };
export type AskAnswered = { ok: boolean; message: string; item: Ask; send: AskAnswer["send"]; at: number };

const Ctx = createContext<Data | null>(null);

export function DataProvider({ children }: { children: ReactNode }) {
  const { s } = useStore();
  const rev = useFeatureRev();
  const config = usePoll<any>("/os/api/config", 600_000);
  // an area that's switched off (lib/instance.ts) is never asked for: no polling, in demo mode either
  const fleet = usePoll<Cached<Agent[]>>("/os/api/fleet", 15_000, !s.demo && has("crew"));
  const spend = usePoll<SpendSummary | null>("/os/api/spend", 300_000, has("usage"));
  const content = usePoll<ContentMeta>("/os/api/content", 20_000, has("content"));
  const [fast, setFast] = useState(false);
  const studio = usePoll<{ jobs: Job[] }>("/os/api/studio", fast ? 2_000 : 20_000, has("studio"));
  const [motionFast, setMotionFast] = useState(false);
  const motion = usePoll<MotionState>("/os/api/studio/motion", motionFast ? 2_000 : 20_000, has("motion"));
  const sessions = usePoll<Session[]>("/os/api/pty", 10_000, has("terminal"));
  const signins = usePoll<{ items: Signin[]; checkedAt: string }>("/os/api/signins", 60_000, !s.demo && !VIEW_ONLY);
  const jot = usePoll<JotSummary>("/os/api/jot/summary", 20_000, !s.demo && has("jot")); // demo mode is for recording: jots stay off screen
  // approvals: every 4 s while one is waiting or Crew → Approvals is open (a request lives 10 min at most), else 20 s
  const [approvalsFast, setApprovalsFast] = useState(false);
  const approvals = usePoll<ApprovalsData>("/os/api/approvals", approvalsFast ? 4_000 : 20_000, !s.demo && has("approvals"));
  // (an agent that stops in a chat to ask, or is answered there: the Crew list's own signal, so it's here at once)
  useEffect(() => {
    if (s.demo || !has("approvals")) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const soon = () => { clearTimeout(t); t = setTimeout(() => void approvals.reload(), 300); };
    addEventListener("crew-chats-live", soon);
    return () => { clearTimeout(t); removeEventListener("crew-chats-live", soon); };
  }, [s.demo, approvals.reload]);
  const [skew, setSkew] = useState(0);
  useEffect(() => { if (approvals.data) setSkew(approvals.data.now - Date.now()); }, [approvals.data]);
  const demoAp = useMemo(() => (s.demo && has("approvals") ? demoApprovals() : null), [s.demo, rev]);
  const [answered, setAnswered] = useState<Record<string, Answered>>({});
  // demo answers never reach the server; they join the sample history instead
  const apData = useMemo(() => (s.demo && demoAp ? { ...demoAp, history: [...Object.values(answered).filter((x) => x.ok).map((x) => x.item), ...demoAp.history] } : approvals.data),
    [s.demo, demoAp, answered, approvals.data]);
  const waiting = (apData?.pending ?? []).filter((a) => !answered[a.id] || !answered[a.id].ok);
  useEffect(() => setApprovalsFast(waiting.length > 0 || (s.view === "agents" && s.crewMode === "approvals")), [waiting.length, s.view, s.crewMode]);
  const decideApproval = useCallback(async (a: Approval, choice: "once" | "deny"): Promise<Answered> => {
    let out: Answered;
    if (s.demo) out = { ok: true, message: choice === "once" ? "Approved in the OS" : "Denied in the OS", item: { ...a, outcome: choice === "once" ? "approved" : "denied", where: "os", answeredAt: Date.now() }, at: Date.now() };
    else {
      try {
        const r = await post<{ message: string; item: Approval }>(`/os/api/approvals/${a.id}/decide`, { choice });
        out = { ok: true, message: r.message, item: r.item, at: Date.now() };
      } catch (e: any) {
        out = { ok: false, message: e.message, item: e instanceof ApiError && e.data?.item ? e.data.item : a, at: Date.now() };
      }
      approvals.reload();
    }
    setAnswered((m) => ({ ...Object.fromEntries(Object.entries(m).filter(([, v]) => Date.now() - v.at < 60_000)), [a.id]: out }));
    return out;
  }, [s.demo, approvals.reload]);
  // asks: every 5 s while one waits (the owner may be answering it on Discord meanwhile), else 20 s; they belong to Crew
  const [asksFast, setAsksFast] = useState(false);
  const asksPoll = usePoll<AsksData>("/os/api/asks", asksFast ? 5_000 : 20_000, !s.demo && has("crew"));
  // (demo mode has no sample: the card never shows there)
  const [secretsFast, setSecretsFast] = useState(false);
  const secretsPoll = usePoll<SecretsData>("/os/api/secrets/asks", secretsFast ? 5_000 : 20_000, !s.demo && has("crew"));
  const secretsWaiting = s.demo ? [] : secretsPoll.data?.waiting ?? [];
  useEffect(() => setSecretsFast(secretsWaiting.length > 0), [secretsWaiting.length]);
  // the OS says when a card is asked for, saved or set aside (and the stream coming back may have missed one)
  const reloadSecrets = secretsPoll.reload;
  useEffect(() => {
    if (s.demo) return;
    const again = () => reloadSecrets();
    addEventListener("secrets-live", again);
    addEventListener("notify-hello", again);
    return () => { removeEventListener("secrets-live", again); removeEventListener("notify-hello", again); };
  }, [s.demo, reloadSecrets]);
  const demoAsk = useMemo(() => (s.demo && has("crew") ? demoAsks() : null), [s.demo, rev]);
  const [asked, setAsked] = useState<Record<string, AskAnswered>>({});
  const asksData = s.demo ? demoAsk : asksPoll.data;
  const asksWaiting = (asksData?.waiting ?? []).filter((a) => !asked[a.id] || !asked[a.id].ok);
  useEffect(() => setAsksFast(asksWaiting.length > 0), [asksWaiting.length]);
  const answerAsk = useCallback(async (a: Ask, answer: AskAnswerInput): Promise<AskAnswered> => {
    let out: AskAnswered;
    // demo answers never reach the server or an agent (Crew sending is off in demo mode)
    if (s.demo) out = { ok: true, message: answer === "not now" ? `Told ${a.agent} not now.` : "Saved (demo mode: nothing was sent).", item: { ...a, status: "answered", answer: typeof answer === "string" ? answer : "Saved answers", answeredAt: new Date().toISOString() }, send: null, at: Date.now() };
    else {
      try {
        const r = await post<AskAnswer>(`/os/api/asks/${a.id}/answer`, { answer });
        out = { ok: true, message: r.message, item: r.ask, send: r.send, at: Date.now() };
      } catch (e: any) {
        out = { ok: false, message: e.message, item: e instanceof ApiError && e.data?.ask ? e.data.ask : a, send: null, at: Date.now() };
      }
      asksPoll.reload();
    }
    setAsked((m) => ({ ...Object.fromEntries(Object.entries(m).filter(([, v]) => Date.now() - v.at < 60_000)), [a.id]: out }));
    return out;
  }, [s.demo, asksPoll.reload]);
  // a reminder that comes due while the page sits open turns into "needs you" without waiting for the next poll
  const [clock, setClock] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setClock(Date.now()), 30_000); return () => clearInterval(t); }, []);
  const [libraryRev, setRev] = useState(0);

  const jobs = studio.data?.jobs ?? [];
  const busy = jobs.some((j) => j.status === "running" || j.status === "queued");
  // each image lands in the Library as its own run finishes (a 4-image job runs 4 side by side), so refresh per image
  const madeCount = jobs.reduce((n, j) => n + j.outputs.length, 0);
  useEffect(() => setFast(busy), [busy]);
  useEffect(() => setRev((r) => r + 1), [madeCount]);
  // Motion: poll fast while anything is queued, working or installing; a finished version lands in the Library
  const motionBusy = !!motion.data && (motion.data.jobs.some((j) => j.runs.some((r) => !motionOver(r))) || motion.data.remotion.state === "installing");
  const motionDone = motion.data?.jobs.reduce((n, j) => n + j.runs.filter((r) => r.status === "done").length, 0) ?? 0;
  useEffect(() => setMotionFast(motionBusy), [motionBusy]);
  useEffect(() => setRev((r) => r + 1), [motionDone]);

  const value = useMemo<Data>(() => {
    return {
      config: config.data,
      agents: !has("crew") ? [] : s.demo ? demoAgents : fleet.data?.value ?? [],
      agentsError: s.demo ? null : fleet.error ?? fleet.data?.error ?? null,
      agentsAt: fleet.data?.at ?? 0,
      spend: spend.data ?? null,
      projects: content.data?.projects ?? [], content: content.data, reloadProjects: content.reload,
      jobs, studio: studio.data, reloadStudio: studio.reload,
      motion: motion.data, reloadMotion: motion.reload,
      sessions: sessions.data ?? [], reloadSessions: sessions.reload,
      libraryRev, bumpLibrary: () => setRev((r) => r + 1),
      jot: s.demo ? null : jot.data, reloadJot: jot.reload, overdue: s.demo ? [] : (jot.data?.reminders ?? []).filter((r) => Date.parse(r.dueAt) <= clock),
      approvals: apData, approvalsError: s.demo ? null : approvals.error, approvalsSkew: s.demo ? 0 : skew, reloadApprovals: approvals.reload,
      pendingApprovals: waiting.filter((a) => a.expires > Date.now() + (s.demo ? 0 : skew)),
      decideApproval, answered,
      asks: asksData, asksError: s.demo ? null : asksPoll.error, pendingAsks: asksWaiting, reloadAsks: asksPoll.reload, answerAsk, asked,
      secrets: s.demo ? null : secretsPoll.data, pendingSecrets: secretsWaiting, reloadSecrets: secretsPoll.reload,
      signinIssues: s.demo ? [] : (signins.data?.items ?? []).filter((x) => x.state === "down"), reloadSignins: signins.reload,
    };
  }, [rev, s.demo, config.data, fleet.data, fleet.error, spend.data, content.data, studio.data, motion.data, sessions.data, libraryRev, jot.data, clock, apData, approvals.error, skew, answered, decideApproval, asksData, asksPoll.error, asked, answerAsk, secretsPoll.data, secretsPoll.reload, signins.data, signins.reload]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useData() {
  const c = useContext(Ctx);
  if (!c) throw new Error("DataProvider missing");
  return c;
}
