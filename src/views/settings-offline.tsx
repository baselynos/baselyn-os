import { useEffect, useRef, useState } from "react";
import { Check, Play, Square } from "lucide-react";
import { describe, downloadSize, filtered, filters, voices, voiceIds, type DeviceVoice, type Filter } from "../lib/device/pack";
import { playSample, prime, speak, stopSpeaking, useSpeaking } from "../lib/speech";
import { toast, useStore, type Prefs } from "../lib/store";
import { Button, IconButton, Seg } from "../components/ui";

export function OfflineVoices({ device, set, mode }: {
  device?: DeviceVoice;
  set: (change: Partial<Prefs>) => void;
  mode: Prefs["voiceMode"];
}) {
  const { d } = useStore();
  const [open, setOpen] = useState(false);
  const [group, setGroup] = useState<Filter>("Picks");
  const [saved, setSaved] = useState<DeviceVoice[]>([]);
  const [busy, setBusy] = useState<DeviceVoice>();
  const [progress, setProgress] = useState("");
  const visit = useRef(0);
  const speaking = useSpeaking();
  const rows = filtered(group, saved);

  function stopPreview() {
    for (const id of voiceIds) stopSpeaking("offline-sample:" + id);
    stopSpeaking("device-preview");
  }
  useEffect(() => () => { visit.current++; stopPreview(); }, []);
  useEffect(() => {
    if (!open) return;
    let live = true;
    void import("../lib/device/storage").then((storage) => storage.downloadedVoices()).then((ids) => {
      if (live) setSaved(ids);
    }).catch(() => { if (live) setProgress("Allow storage on this device to save voices."); });
    return () => { live = false; };
  }, [open, busy]);
  async function choose(id: DeviceVoice, repair = false) {
    if (busy) return;
    const start = ++visit.current;
    stopPreview();
    setBusy(id);
    setProgress("Preparing…");
    try {
      const { installVoice } = await import("../lib/device/client");
      await installVoice(id, setProgress);
      setProgress(repair ? "Voice checked and ready." : "");
      if (start !== visit.current || repair) return;
      stopSpeaking();
      set({ deviceVoice: id });
      setOpen(false);
    } catch { setProgress("Couldn’t prepare this voice. Check your connection and free space, then try again."); }
    finally { setBusy(undefined); }
  }
  return <>
    <div className="set-row">
      <div>
        <div className="set-label">Offline voices</div>
        {device ? <div className="set-hint">{voices[device]}</div> : <div className="set-hint help">Install one to read replies on this device, even without a connection.</div>}
        {progress && <div className="set-hint" role="status">{busy ? voices[busy] + " · " : ""}{progress}</div>}
      </div>
      <div className="set-ctl" >
        {device && <Button onClick={() => {
          if (speaking.id === "device-preview") return stopSpeaking();
          prime();
          void speak("device-preview", "Welcome home. Would you like to hear the highlights?", { device })
            .catch(() => toast(d, "Couldn’t read the sample. Check and repair the voice.", true));
        }}>{speaking.id === "device-preview" ? "Stop" : "Preview"}</Button>}
        <Button aria-expanded={open} onClick={() => {
          stopPreview(); visit.current++; setOpen(!open); if (!busy) setProgress("");
        }}>{open ? "Close voices" : device ? "Change voice" : "Browse voices"}</Button>
      </div>
    </div>
    {open && <div className="vp-group">
      <div style={{ padding: 12, display: "grid", justifyItems: "start", gap: 8 }}>
        <Seg label="Offline voices" value={group} onChange={(filter) => { stopPreview(); setGroup(filter); }} options={filters.map((filter) => ({ id: filter, label: filter }))} />
        <div className="set-hint">{rows.length ? "Samples are built in. Install sets one voice for your whole Crew on this device. The first install includes the speech engine." :
          "Installed voices appear here. Try a sample under Picks."}</div>
      </div>
      <div className="vp-list" role="list" aria-label="Offline voice samples">{rows.map((id) => {
        const playing = speaking.id === "offline-sample:" + id;
        const ready = saved.includes(id);
        const active = ready && device === id;
        const action = active ? "In use" : ready ? "Use" : "Install";
        return <div key={id} className={"vp-row" + (active ? " on" : "")} role="listitem"
          style={{ gridTemplateColumns: "auto minmax(0,1fr) auto", padding: "8px 12px" }}>
          <IconButton size="lg" label={(playing ? "Stop " : "Play ") + voices[id] + " sample"}
            onClick={() => playing ? stopSpeaking() : void playSample(id, true).catch(() => toast(d, "Couldn’t play this sample.", true))}
            icon={playing ? <Square size={13} fill="currentColor" /> : <Play size={16} />} />
          <div><b className="vp-name">{voices[id]}</b><div className="set-hint">{describe(id)}</div></div>
          <Button disabled={!!busy || active} aria-label={action + " " + voices[id]} onClick={() => void choose(id)}>
            {active && <Check size={14} />}{busy === id ? "Preparing…" : action}{!ready && !busy && <small> · {downloadSize(id, saved)}</small>}
          </Button>
        </div>;
      })}</div>
      {device && <div style={{ display: "grid", padding: 12, gap: 8, justifyItems: "start" }}>
        <Button disabled={!!busy} onClick={() => void choose(device, true)}>Check and repair voice</Button>
      </div>}
    </div>}
    {device && <div className="set-row">
      <div><div className="set-label">OS voices</div>
        <div className="set-hint">Switching back turns off automatic reading.</div></div>
      <Button disabled={!!busy} onClick={() => {
        visit.current++; stopSpeaking(); set({ deviceVoice: undefined, voiceMode: mode === "off" ? "off" : "button" }); setOpen(false);
      }}>Use OS voices</Button>
    </div>}
  </>;
}
