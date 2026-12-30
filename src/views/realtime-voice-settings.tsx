// Settings → Crew and AI → Voice → the Live Voice card.
// Bring-Your-Own-Key (BYOK) configuration for xAI Grok Voice Realtime and OpenAI Realtime with transparent pricing and daily/monthly caps.
import { useEffect, useState } from "react";
import { ShieldAlert, Trash2 } from "lucide-react";
import "./realtime-voice.css";
import { Button, IconButton, PasswordInput, Seg, Switch } from "../components/ui";
import { Row, RowGroup } from "./settings-row";
import { api, patch } from "../lib/api";
import { plainError } from "../lib/plain-error";
import { ME } from "../lib/instance";
import { toast, useStore } from "../lib/store";
import {
  OPENAI_REALTIME_MODELS,
  OPENAI_REALTIME_VOICES,
  REALTIME_LIMITS,
  XAI_REALTIME_VOICES,
  pricingFor,
  type KeySource,
  type OpenaiRealtimeModel,
  type RealtimeProvider,
  type RealtimeVoiceStatus,
} from "../lib/realtime-voice";

function fmtUsd(n: number): string {
  return `$${n.toFixed(2)}`;
}

export function RealtimeVoiceSettings() {
  const { s, d } = useStore();
  const [st, setSt] = useState<RealtimeVoiceStatus | null>(null);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState(false);
  const [keyDraft, setKeyDraft] = useState("");
  const [dailyDraft, setDailyDraft] = useState(String(REALTIME_LIMITS.dailyMinutesDefault));
  const [monthlyDraft, setMonthlyDraft] = useState(String(REALTIME_LIMITS.monthlyCapDefault));

  const isOwner = ME.role === "owner";

  useEffect(() => {
    if (!isOwner) return;
    let live = true;
    api<RealtimeVoiceStatus>("/os/api/voice/realtime/config")
      .then((res) => {
        if (!live) return;
        setLoadError("");
        setSt(res);
        setDailyDraft(String(res.dailyLimitMinutes));
        setMonthlyDraft(String(res.monthlyCapUsd));
      })
      .catch(e => { if (live) setLoadError(plainError(e, "Couldn’t load Live Voice settings. Try again.")); });
    return () => { live = false; };
  }, [isOwner, s.demo]);

  if (!isOwner) return null;

  // Each limit is saved on its own: a number typed but not saved yet stays in its box, whatever else is saved meanwhile.
  async function save(body: Record<string, unknown>, okMsg?: string): Promise<boolean> {
    if (s.demo) {
      toast(d, "Demo mode — Live Voice settings are read-only.", true);
      return false;
    }
    setBusy(true);
    try {
      const next = await patch<RealtimeVoiceStatus>("/os/api/voice/realtime/config", body);
      setSt(next);
      setDailyDraft((v) => "dailyLimitMinutes" in body || Number(v) === st?.dailyLimitMinutes ? String(next.dailyLimitMinutes) : v);
      setMonthlyDraft((v) => "monthlyCapUsd" in body || Number(v) === st?.monthlyCapUsd ? String(next.monthlyCapUsd) : v);
      window.dispatchEvent(new Event("bwos:realtime-voice-changed"));
      if (okMsg) toast(d, okMsg);
      return true;
    } catch (e) {
      toast(d, plainError(e, "Couldn't save Live Voice settings right now."), true);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function saveKey() {
    const trimmed = keyDraft.trim();
    if (!trimmed || !st) return;
    const field = st.provider === "xai" ? "xaiApiKey" : "openaiApiKey";
    const label = st.provider === "xai" ? "xAI" : "OpenAI";
    if (await save({ [field]: trimmed }, `${label} key saved privately on this OS.`)) setKeyDraft("");
  }

  async function clearKey() {
    if (!st) return;
    const field = st.provider === "xai" ? "clearXaiKey" : "clearOpenaiKey";
    const label = st.provider === "xai" ? "xAI" : "OpenAI";
    await save({ [field]: true }, `Cleared saved ${label} key.`);
  }


  const xaiReady = st?.xaiKeySource === "settings", openaiReady = st?.openaiKeySource === "settings";
  const activeProvider: RealtimeProvider = st?.provider ?? "openai";
  const activeKeySource: KeySource = activeProvider === "xai" ? (st?.xaiKeySource ?? "none") : (st?.openaiKeySource ?? "none");
  const activePricing = st ? pricingFor(st.provider, st.openaiModel) : null;

  const keyName = activeProvider === "xai" ? "xAI" : "OpenAI";
  const other = activeProvider === "xai" ? openaiReady : xaiReady;

  return (
    <>
      <RowGroup title="Live Voice" help="Talk with any crew agent out loud. It uses its own key, and that provider bills your account.">
        <Row label="Live calls" state={loadError || (s.demo ? "Read-only in Demo Mode" : !st ? "Checking…" : st.enabled ? (st.activeKeyReady ? "On" : "Add a key to start calling") : "Off")}>
          <Switch label="Live Voice" checked={!!st?.enabled} disabled={busy || !st || s.demo}
            onChange={enabled => void save({ enabled }, enabled ? "Live Voice turned on." : "Live Voice turned off.")} />
        </Row>

        {st && !s.demo && <>
          <Row label="Provider" hint={`Your provider bills this account. Check your available credits.${other ? "" : ` ${activeProvider === "xai" ? "OpenAI" : "xAI"} needs its own key.`}`}>
            <select className="select" value={activeProvider} disabled={busy} aria-label="Voice provider"
              onChange={(e) => { const provider = e.target.value as RealtimeProvider; setKeyDraft(""); void save({ provider }, `Live Voice uses ${provider === "xai" ? "xAI Grok Voice" : "OpenAI Realtime"} now.`); }}>
              <option value="openai">OpenAI, {RATE.openai}</option>
              <option value="xai">xAI, {RATE.xai}</option>
            </select>
          </Row>
          <Row label={`${keyName} key`} state={activeKeySource === "settings" ? "Saved" : "Needed to make calls"}
            hint={activeKeySource === "settings" ? "Kept privately on this OS, for Live Voice only. Replace it here, or clear it to stop new calls." : "Kept privately on this OS, for Live Voice only. It won’t use your other saved keys."}>
            <div className="rtv-key-row" onKeyDown={(e) => { if (e.key === "Enter" && !busy && keyDraft.trim() && (e.target as HTMLElement).tagName === "INPUT") void saveKey(); }}>
              <PasswordInput value={keyDraft} label={`${keyName} key`} placeholder={activeKeySource === "settings" ? "Replace the key" : "Enter a key"} disabled={busy} onChange={setKeyDraft} />
              {keyDraft.trim() ? <Button kind="primary" disabled={busy} onClick={() => void saveKey()}>Save key</Button>
                : activeKeySource === "settings" && <IconButton label="Clear saved key" disabled={busy} onClick={() => void clearKey()} icon={<Trash2 size={15} />} />}
            </div>
          </Row>
          {activeProvider === "openai" && <Row label="Model" hint="Mini costs less. Flagship is the higher quality option.">
            <select className="select" value={st.openaiModel} disabled={busy} aria-label="OpenAI Realtime model" onChange={(e) => void save({ openaiModel: e.target.value as OpenaiRealtimeModel })}>
              {OPENAI_REALTIME_MODELS.map((m) => <option key={m.id} value={m.id}>{m.label.replace(/^Realtime /, "")}, {plainRate(pricingFor("openai", m.id).displayRate)}</option>)}
            </select>
          </Row>}
          <Row label="Talk mode" hint="Hold to Talk sends audio only while you hold the talk button.">
            <Seg label="Talk mode" value={st.pushToTalk ? "hold" : "handsFree"} disabled={busy} options={[{ id: "handsFree", label: "Hands Free" }, { id: "hold", label: "Hold to Talk" }]}
              onChange={mode => void save({ pushToTalk: mode === "hold" })} />
          </Row>
          <Row label="Allow interruptions" hint="Speak while your agent is answering to cut in.">
            <Switch label="Allow interruptions" checked={st.bargeIn} disabled={busy} onChange={bargeIn => void save({ bargeIn })} />
          </Row>
        </>}
      </RowGroup>

      {st && !s.demo && st.agents.length > 0 && <RowGroup title="Call Voices">
        {st.agents.map(agent => {
          const field = activeProvider === "xai" ? "xaiVoice" : "openaiVoice";
          const voices = activeProvider === "xai" ? XAI_REALTIME_VOICES : OPENAI_REALTIME_VOICES;
          return (
            <Row key={agent.id} label={agent.name}>
              <select className="select" value={agent[field]} disabled={busy} aria-label={`${agent.name}’s voice`} onChange={(e) => void save({ agentId: agent.id, [field]: e.target.value })}>
                {voices.map(v => <option key={v.id} value={v.id}>{v.name} — {v.note}</option>)}
              </select>
            </Row>
          );
        })}
      </RowGroup>}

      {st && !s.demo && <RowGroup title="Limits">
        {activePricing && <p className="set-say">All agents share these limits. We estimate {fmtUsd(activePricing.budgetPerMinUsd)} a minute, silence included, and calls stop at the estimate. Your bill may differ.</p>}
        <Row label="Daily limit" state={`${st.usage.todayMinutes.toFixed(1)} of ${st.dailyLimitMinutes} min today · about ${fmtUsd(st.usage.todayUsd)}`}>
          <Limit id="rtv-daily-limit" label={`Daily limit in minutes, ${REALTIME_LIMITS.dailyMinutesMin} to ${REALTIME_LIMITS.dailyMinutesMax}`} unit="min" value={dailyDraft} saved={st.dailyLimitMinutes} busy={busy}
            min={REALTIME_LIMITS.dailyMinutesMin} max={REALTIME_LIMITS.dailyMinutesMax} onChange={setDailyDraft} onSave={() => void save({ dailyLimitMinutes: Number(dailyDraft) }, "Daily limit saved.")} />
        </Row>
        <Row label="Monthly budget" state={`About ${fmtUsd(st.usage.monthUsd)} of ${fmtUsd(st.monthlyCapUsd)} · ${st.usage.monthSessions} call${st.usage.monthSessions === 1 ? "" : "s"}`}>
          <Limit id="rtv-monthly-cap" label={`Estimated monthly budget in dollars, ${REALTIME_LIMITS.monthlyCapMin} to ${REALTIME_LIMITS.monthlyCapMax}`} unit="$" value={monthlyDraft} saved={st.monthlyCapUsd} busy={busy}
            min={REALTIME_LIMITS.monthlyCapMin} max={REALTIME_LIMITS.monthlyCapMax} onChange={setMonthlyDraft} onSave={() => void save({ monthlyCapUsd: Number(monthlyDraft) }, "Monthly budget saved.")} />
        </Row>
        {st.usage.blockedReason && <div className="banner alert" role="alert"><ShieldAlert size={14} />
          <span className="grow">{st.usage.blockedReason}. Raise your limit above or wait for the next period to start a new call.</span>
        </div>}
      </RowGroup>}
    </>
  );
}

/** "~$0.05–$0.18/min" in words. */
const plainRate = (r: string) => r.replace("~", "about ").replace("/min", " a minute");
/** Beside each provider, before it's picked: picking one saves at once. */
const RATE: Record<RealtimeProvider, string> = { openai: "about $0.05–$0.50 a minute", xai: plainRate(pricingFor("xai", OPENAI_REALTIME_MODELS[0].id).displayRate) };

/** A number and its unit; Save shows once it's different from what's kept. */
function Limit({ id, label, unit, value, saved, busy, min, max, onChange, onSave }: {
  id: string; label: string; unit: "min" | "$"; value: string; saved: number; busy: boolean; min: number; max: number; onChange: (v: string) => void; onSave: () => void;
}) {
  return (
    <div className="rtv-limit">
      {unit === "$" && <span className="dim">$</span>}
      <input id={id} type="number" className="input" aria-label={label} min={min} max={max} step={1} value={value} disabled={busy} onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && Number(value) !== saved) onSave(); }} />
      {unit === "min" && <span className="dim">min</span>}
      {Number(value) !== saved && <Button size="sm" kind="primary" disabled={busy} onClick={onSave}>Save</Button>}
    </div>
  );
}
