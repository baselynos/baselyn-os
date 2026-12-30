// Settings → Crew and AI → Voice (lib/speech.ts, server/speech.ts): Crew replies read aloud by the voice service
// on the network. Voice mode itself (off / button / read replies aloud) is this browser's, so the phone in the car can
// talk while the desk stays quiet. Which voice and how fast is the person's own, kept on the server, so every device of
// theirs reads in it. The voices are the service's shortlist (featured.json there; every voice when it has none), grouped
// by engine in its order (else fastest first); each row has its name, a one-line summary, a play
// button for its sample and a stats button for its numbers (wake-up, first sound, speed, graphics memory, license, ready
// or asleep). Where this OS has the owner's xAI sign-in, xAI's voices are a group of their own under the home ones, with
// one line above it saying the words go to xAI. Off: nothing below the switch, and nothing new anywhere else.
import { Seg } from "../components/ui";
import { Fragment, useEffect, useMemo, useState } from "react";
import { BarChart3, Check, Loader2, Play, Square } from "lucide-react";
import { api, put } from "../lib/api";
import { NameEditor } from "./settings-names";
import { voiceFor, voices } from "../lib/device/pack";
import { OfflineVoices } from "./settings-offline";
import { INSTANCE } from "../lib/instance";
import { playSample, speechInfo, stopSpeaking, useSpeaking } from "../lib/speech";
import { Row } from "./settings-row";
import { statLines, summary, voiceGroups, VOICE_SPEEDS, XAI, XAI_NOTE, type SpeechStatus, type VoiceRow } from "../lib/speech-text";
import { toast, useStore, type Prefs } from "../lib/store";

const PERSON: Record<string, string> = { female: "woman", male: "man", child: "child" };
/** "American woman", "British man", "character" */
const who = (v: VoiceRow) => (v.accent === "Character" ? "character" : [v.accent, PERSON[v.gender] ?? v.gender].filter(Boolean).join(" "));

export function VoiceModeRows({ p, set }: { p: Prefs; set: (prefs: Partial<Prefs>) => void }) {
  const { d, s } = useStore();
  const device = !s.demo && p.deviceVoice ? voiceFor(INSTANCE.agentId, p.deviceVoice) : undefined;
  const [st, setSt] = useState<SpeechStatus | null>(null);
  const [stats, setStats] = useState<string | null>(null); // the voice whose numbers are open
  const speaking = useSpeaking();
  useEffect(() => {
    if (device) return;
    let live = true;
    api<SpeechStatus>("/os/api/speech").then((r) => live && setSt(r), (e) => live && setSt({ on: false, ok: false, voices: [], engines: [], voice: "", error: e.message, pick: null, defaultVoice: "" }));
    return () => { live = false; };
  }, [device]);
  const groups = useMemo(() => voiceGroups(st?.voices ?? [], st?.featured ?? [], st?.voice ?? ""), [st]);
  const none = !device && st !== null && !st.on;
  const current = st?.voices.find((v) => v.id === st.voice);
  const external = current?.engine === XAI || st?.voice.startsWith("xai_");
  const source = device ? "Offline · This device" : !st ? "Checking your OS…" : none ? "No voice connected"
    : external ? "External · xAI" : "Online · Your OS";
  const name = device ? voices[device] : !st || none ? "" : current?.name ?? "OS default";
  const sourceHint = device ? "Replies are read here, even without a connection." : !st ? "" : none ? "Choose an offline voice to read replies here."
    : external ? "Your OS sends the words to xAI to read aloud. Your OS can read them if xAI is unavailable."
    : "Your OS reads the words aloud. This device needs a connection to your OS.";
  const speed = st?.pick?.speed ?? 1;
  const hint = device ? "Choose Button to tap the speaker on a reply, or Automatic to hear new replies in the open chat." : st === null ? "Replies read aloud by the voice service on your network." : none
    ? "No voice service is set up on this OS. Choose an offline voice above to listen."
    : `Button adds a speaker to replies. Automatic plays new replies as they arrive. This setting stays on this device.`;

  async function pick(v: VoiceRow, newSpeed = speed) {
    if (!st) return;
    try {
      const r = await put<{ pick: { voice: string; speed: number } }>("/os/api/speech/pick", { voice: v.id, speed: newSpeed });
      setSt({ ...st, pick: r.pick, voice: r.pick.voice });
      speechInfo(true);
      if (v.id !== st.voice) {
        toast(d, v.engine === XAI ? `${v.name} picked. Replies go to xAI to be read; if xAI doesn't answer, the home voice reads instead.`
          : v.status === "no-room" ? `${v.name} picked. The graphics card has no room for it right now, so Heart reads until there is.`
          : v.status === "asleep" && v.engine !== "kokoro" && (v.stats.wake_s ?? 0) >= 3 ? `${v.name} picked. The first reply wakes it up (about ${Math.round(v.stats.wake_s!)} s).`
          : `${v.name} picked`);
      }
    } catch (e: any) { toast(d, e.message, true); }
  }
  const play = (v: VoiceRow) => {
    if (speaking.id === `sample:${v.id}`) return stopSpeaking();
    playSample(v.id).catch((e) => toast(d, `Couldn't play ${v.name}: ${e.message}`, true));
  };

  return (
    <>
      {!s.demo && <div className="set-row" role="status" aria-label="Voice source">
        <div>
          <div className="set-label">Reads with</div>
          <div className={external ? "set-hint" : "set-hint help"}>{sourceHint}</div>
        </div>
        <div className="set-ctl dim">{source}{name && " · " + name}</div>
      </div>}
      {!s.demo && <OfflineVoices device={device} set={set} mode={p.voiceMode} />}
      <Row label="Voice mode" hint={hint} state={!none && st && !st.ok && !device ? `Right now: ${st.error ?? "the voice service isn't answering"}` : undefined}>
        <Seg value={none ? "off" : p.voiceMode} disabled={none} onChange={(voiceMode) => { if (voiceMode === "off") stopSpeaking(); set({ voiceMode }); }}
          options={[{ id: "off", label: "Off" }, { id: "button", label: "Button" }, { id: "auto", label: "Automatic" }]} />
      </Row>
      {p.voiceMode !== "off" && !none && (
        <Row label="How much to read" hint="The main point is the opening, a short list, and anything you’re asked. Code, web pages and tables are named, never read out.">
          <Seg value={p.readAmount} onChange={(readAmount) => { stopSpeaking(); set({ readAmount }); }}
            options={[{ id: "main", label: "Main Point" }, { id: "all", label: "Everything" }]} />
        </Row>
      )}
      {!s.demo && <NameEditor device={device} />}
      {p.voiceMode !== "off" && !device && !none && st && <>
        <Row label="Voice" state="Shared by devices using your OS." hint="Play a sample or check the voice details.">
          <span className="vp-current">{current ? <><b>{current.name}</b> <span className="dim">· {current.engineLabel}</span></> : st.voice || "…"}</span>
        </Row>
        <Row label="Speed" state={current && !current.speedOk ? "Kokoro voices only: this one reads at its own pace." : undefined} hint="How fast replies are read.">
          <Seg value={String(speed)} disabled={!current?.speedOk} onChange={(v) => current && pick(current, Number(v))}
            options={VOICE_SPEEDS.map((x) => ({ id: String(x), label: `${x}×` }))} />
        </Row>
        <div className="vp" role="list" aria-label="Voices">
          {groups.map((g, gi) => (
            <Fragment key={g.engine}>
              {g.engine === XAI && <div className="set-hint">{XAI_NOTE}</div>}
              <details className="vp-group" open={gi === 0 || g.voices.some((v) => v.id === st.voice)}>
                <summary><span className="vp-engine">{g.label}</span><span className="vp-line">{g.line}</span><span className="vp-count">{g.voices.length}</span></summary>
                <div className="vp-list">
                  {g.voices.map((v) => {
                    const on = v.id === st.voice, playing = speaking.id === `sample:${v.id}`, open = stats === v.id;
                    return (
                      <Fragment key={v.id}>
                        <div className={`vp-row ${on ? "on" : ""}`} role="listitem">
                          <button className="vp-pick" aria-pressed={on} title={v.note || `Read replies in ${v.name}`} onClick={() => pick(v)}>
                            <span className="vp-tick">{on && <Check size={12} />}</span>
                            <span className="vp-name">{v.name}</span>
                            <span className="vp-who">{who(v)}</span>
                          </button>
                          <span className={`vp-sum ${v.status}`}>{summary(v)}</span>
                          <button className="icon-btn" aria-label={`${playing ? "Stop" : "Play"} ${v.name}'s sample`} title={v.sample ? (playing ? "Stop" : "Play a sample") : "No sample yet"}
                            disabled={!v.sample} onClick={() => play(v)}>
                            {playing ? (speaking.state === "loading" ? <Loader2 size={13} className="spin" /> : <Square size={11} fill="currentColor" />) : <Play size={13} />}
                          </button>
                          <button className={`icon-btn ${open ? "on" : ""}`} aria-label={`${v.name}'s stats`} aria-expanded={open} title="Stats" onClick={() => setStats(open ? null : v.id)}>
                            <BarChart3 size={13} />
                          </button>
                        </div>
                        {open && (
                          <dl className="vp-stats" aria-label={`${v.name}'s stats`}>
                            {statLines(v).map((l) => <Fragment key={l.label}><dt>{l.label}</dt><dd>{l.value}</dd></Fragment>)}
                            {v.note && <><dt>About</dt><dd>{v.note}</dd></>}
                          </dl>
                        )}
                      </Fragment>
                    );
                  })}
                </div>
              </details>
            </Fragment>
          ))}
        </div>
      </>}
    </>
  );
}
