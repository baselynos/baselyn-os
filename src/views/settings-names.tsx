import { useEffect, useState } from "react";
import { changeName, type Pronunciation } from "../lib/device/names";
import { keepNames, savedNames } from "../lib/device/saved-names";
import type { DeviceVoice } from "../lib/device/pack";
import { prime, speak, stopSpeaking, useSpeaking } from "../lib/speech";
import { toast, useStore } from "../lib/store";
import { stock } from "../lib/instance";
import { Button } from "../components/ui";

export function NameEditor({ device }: { device?: DeviceVoice }) {
  const { d } = useStore();
  const [rows, setRows] = useState(savedNames);
  const [name, setName] = useState("");
  const [say, setSay] = useState("");
  const [editing, setEditing] = useState<string>();
  const playing = useSpeaking().id === "name-preview";
  const next = changeName(rows, name, say, editing);
  useEffect(() => () => stopSpeaking("name-preview"), []);
  function edit(item?: Pronunciation) {
    if (playing) stopSpeaking();
    setName(item?.name ?? ""); setSay(item?.say ?? ""); setEditing(item?.name);
  }
  function save(names: Pronunciation[]) {
    try { keepNames(names); setRows(names); edit(); }
    catch { toast(d, "Couldn’t save names on this device.", true); }
  }
  return <details className="vp-names" onToggle={(e) => { if (!e.currentTarget.open) edit(); }}>
    <summary className="set-label">Name pronunciations{rows.length > 0 && <span className="fold-count">{rows.length}</span>}</summary>
    <div style={{ display: "grid", gap: 8, padding: 12 }}>
      <div className="set-hint">{device ? "Only the offline voice changes. Spelling stays the same." : "Save names here anytime. Choose an offline voice to hear them. Your list stays on this device."}</div>
      {rows.map((row) => <Button key={row.name} kind="ghost" onClick={() => edit(row)}>{row.name} → {row.say} · Edit</Button>)}
      <label className="field">Written name<input className="input" value={name} placeholder={stock("Mira", "Baselyn")} maxLength={48} onChange={(e) => setName(e.target.value)} /></label>
      <label className="field">Say it like<input className="input" value={say} placeholder={stock("Mee-rah", "Base-line")} maxLength={48} onChange={(e) => setSay(e.target.value)} /></label>
      {name && say && !next && <div className="set-hint">Use a unique name with letters, spaces, hyphens or apostrophes. Up to 32 names.</div>}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        {device && <Button disabled={!next && !playing} onClick={() => {
          if (playing) return stopSpeaking();
          prime();
          void speak("name-preview", `Hello, ${say.trim()}.`, { device }).catch(() => toast(d, "Couldn’t preview the name.", true));
        }}>{playing ? "Stop" : "Preview name"}</Button>}
        <Button kind="primary" disabled={!next} onClick={() => next && save(next)}>{editing ? "Update" : "Save"}</Button>
        {editing && <>
          <Button onClick={() => edit()}>Cancel edit</Button>
          <Button kind="ghost" onClick={() => save(rows.filter((r) => r.name !== editing))}>Remove pronunciation</Button>
        </>}
      </div>
    </div>
  </details>;
}
