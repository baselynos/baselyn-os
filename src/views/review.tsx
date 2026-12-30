// Command → Overnight review (server/review.ts): this morning's short list of what wants a look. Each row links to where
// the thing is, "Ask <agent>" opens a new Crew chat with a note in the box (the owner sends it, or doesn't), and "Put
// away" hides it for a week. Run now makes a fresh one. Read-only checks; nothing here changes anything by itself.
import { useState } from "react";
import { MessageSquareShare, RefreshCw, X } from "lucide-react";
import { post } from "../lib/api";
import { usePoll } from "../lib/data";
import { has, INSTANCE } from "../lib/instance";
import { toast, useStore } from "../lib/store";
import { Sec } from "../components/ui";
import { NeedRow } from "../components/NeedRow";
import { ago } from "../lib/format";

type Finding = { id: string; area: string; level: "fix" | "look"; title: string; detail: string; link: string | null; ask: { profile: string; text: string } | null };
export type ReviewState = { review: { day: string; at: string; findings: Finding[]; checked: { area: string; ok: boolean; note: string }[] } | null; away: number; at: string; timezone: string };

const AREA: Record<string, string> = { jobs: "jobs", signins: "sign-ins", asks: "asks", approvals: "approvals", skills: "skills", spend: "AI use", storage: "storage", updates: "updates", agent: "the agent" };
const clock = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
const agentName = (profile: string) => INSTANCE.profiles.find((p) => p.id === profile)?.name ?? profile;

export function OvernightReview({ num }: { num: string }) {
  const { s, d } = useStore();
  const { data, error, reload } = usePoll<ReviewState>("/os/api/review", 10 * 60_000, has("review"));
  const [busy, setBusy] = useState(false);
  if (!has("review")) return null;
  const r = data?.review ?? null;
  const runNow = async () => {
    setBusy(true);
    try { await post("/os/api/review/run", {}); await reload(); }
    catch (e: any) { toast(d, e.message, true); }
    finally { setBusy(false); }
  };
  const away = async (id: string) => {
    try { await post("/os/api/review/away", { id }); await reload(); }
    catch (e: any) { toast(d, e.message, true); }
  };
  const label = r?.findings.length ? `Overnight Review · ${r.findings.length}` : "Overnight Review";
  const made = r && <>Made {ago(r.at)}. Checked {r.checked.map((c) => (c.ok ? AREA[c.area] ?? c.area : `${AREA[c.area] ?? c.area} (couldn't: ${c.note})`)).join(", ")}.
    {data?.away ? ` ${data.away} put away.` : ""} Every morning at {clock(data?.at ?? "05:30")}.</>;
  const missed = r?.checked.filter((c) => !c.ok) ?? [];
  return (
    <>
      <Sec label={label} help={made} right={<button className="btn ghost sm" disabled={busy || s.demo} onClick={runNow} title="Check everything again now (read-only)"><RefreshCw size={12} className={busy ? "spin" : ""} /> Run now</button>} />
      <div className="needs">
        {error && !r && <NeedRow tone="alert" title="Couldn't load the review" meta={error} acts={<button className="btn ghost sm" onClick={() => reload()}>Try again</button>} />}
        {!error && !r && <NeedRow tone="calm" title="No review yet" meta={`The first one is made at ${clock(data?.at ?? "05:30")}.`} />}
        {r?.findings.map((f) => (
          <NeedRow key={f.id} tone={f.level === "fix" ? "alert" : "signal"} title={f.title} meta={f.detail} state={f.level === "fix" ? "Fix" : undefined} onClick={f.link ? () => d({ type: "link", url: f.link! }) : undefined}
            acts={<>
              {f.ask && has("crew") && <button className="btn ghost sm" title={`Opens a chat with ${agentName(f.ask.profile)} with a note in the box. Nothing is sent until you send it.`} onClick={() => d({ type: "crewDraft", profile: f.ask!.profile, text: f.ask!.text, send: false })}><MessageSquareShare size={12} /> Ask {agentName(f.ask.profile)}</button>}
              <button className="btn ghost sm icon" title="Put away for a week (it comes back sooner if it changes)" aria-label="Put away" disabled={s.demo} onClick={() => away(f.id)}><X size={12} /></button>
            </>} />
        ))}
        {missed.length > 0 && <NeedRow tone="alert" title={`Couldn't check ${missed.map((c) => AREA[c.area] ?? c.area).join(", ")}`} meta={missed.map((c) => c.note).join(" · ")} />}
        {r && !r.findings.length && !missed.length && <NeedRow tone="calm" title="All clear this morning" />}
      </div>
    </>
  );
}
