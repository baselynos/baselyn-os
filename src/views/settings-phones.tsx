import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode-generator";
import { HelperPick } from "../components/HelperPick";
import { confirmBox } from "../components/Dialog";
import { Button, copyText, EmptyLine, Loading, Seg, Switch } from "../components/ui";
import { fmtWhen } from "../lib/when";
import { Row, RowGroup } from "./settings-row";
import { api, del, post } from "../lib/api";
import { toast, useStore } from "../lib/store";
import { PhoneRecordings } from "./settings-recordings";
import "./settings-phones.css";

type Phone = { id: string; name: string; platform: string; added: string };
type Device = Phone & { seen: string };
type Waiting = Omit<Phone, "added"> & { added?: string; check: string; expires: string };
type Preference = "summarizeRecordings" | "suggestReplies";
type TranscriptSource = "home" | "xai";
type LineStatus = { mode: "line" | "local" | "unconfigured"; connected: boolean; recordingHelper?: string | null;
  recordingTranscript?: TranscriptSource; xaiWhenHomeDown?: boolean } & Partial<Record<Preference, boolean>>;
type Pair = { image: string; text: string; expires: string; panel: string };
const endpoint = "/os/api/app-line";

// The pairing code as text: what the picture holds, and what the Mac recorder takes pasted in.
const pairText = (payload: unknown) => JSON.stringify(payload).replace(/[^\x00-\x7f]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
function pairImage(text: string) {
  const qr = QRCode(0, "M");
  qr.addData(text, "Byte");
  qr.make();
  return qr.createDataURL(5, 20);
}
const when = (date: string) => fmtWhen(date);
const platform = (value: string) => value === "ios" ? "iPhone or iPad" : value === "android" ? "Android" : value === "mac" ? "Mac" : "Phone";
const closeOffer = (id: string) => api(endpoint + "/pair/" + encodeURIComponent(id), { method: "DELETE", keepalive: true });

export function PhonesSettings() {
  const [recordings, showRecordings] = useState(false);
  return recordings ? <PhoneRecordings back={() => showRecordings(false)} /> : <PhoneConnections viewRecordings={() => showRecordings(true)} />;
}

function PhoneConnections({ viewRecordings }: { viewRecordings: () => void }) {
  const { s, d } = useStore();
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [waiting, setWaiting] = useState<Waiting[]>([]);
  const [pair, setPair] = useState<Pair | null>(null);
  const [ranOut, setRanOut] = useState(false);
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState("");
  const [status, setStatus] = useState<LineStatus | null>(null);
  const [reload, refresh] = useState(0);
  const openPanel = useRef<string | null>(null), mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    const close = () => {
      const panel = openPanel.current;
      openPanel.current = null;
      if (panel) void closeOffer(panel).catch(() => {});
    };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) { setPair(null); refresh((value) => value + 1); }
    };
    window.addEventListener("pagehide", close);
    window.addEventListener("pageshow", restore);
    return () => {
      mounted.current = false;
      window.removeEventListener("pagehide", close);
      window.removeEventListener("pageshow", restore);
      close();
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let reading = false;
    async function read() {
      if (reading) return;
      reading = true;
      try {
        const data = await api<LineStatus & { devices: Device[]; waiting: Waiting[] }>(endpoint + "/devices", { signal: controller.signal });
        if (!controller.signal.aborted) {
          const { mode, connected, summarizeRecordings, suggestReplies, recordingHelper, recordingTranscript, xaiWhenHomeDown } = data;
          setStatus({ mode, connected, summarizeRecordings, suggestReplies, recordingHelper, recordingTranscript, xaiWhenHomeDown });
          setDevices(data.devices); setWaiting(data.waiting); setProblem("");
          if (!data.connected) { openPanel.current = null; setPair(null); }
        }
      } catch { if (!controller.signal.aborted) setProblem("Couldn't load phones. Try again."); }
      finally { reading = false; }
    }
    void read();
    const timer = setInterval(read, pair ? 1500 : 5000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [reload, pair]);

  useEffect(() => {
    if (!pair) return;
    const timeout = setTimeout(() => {
      if (openPanel.current === pair.panel) openPanel.current = null;
      setPair(null);
      setRanOut(true);
      refresh((value) => value + 1);
    }, Math.max(0, Date.parse(pair.expires) - Date.now()));
    return () => clearTimeout(timeout);
  }, [pair]);

  async function add() {
    setWorking(true);
    setRanOut(false);
    try {
      const result = await post<{ pairing: unknown; expires: string; panel: string }>(endpoint + "/pair");
      if (!mounted.current) {
        await closeOffer(result.panel);
        return;
      }
      openPanel.current = result.panel;
      const text = pairText(result.pairing);
      setPair({ image: pairImage(text), text, expires: result.expires, panel: result.panel });
    } catch { toast(d, "Couldn't make a code. Wait a moment and try again.", true); refresh((value) => value + 1); }
    finally { if (mounted.current) setWorking(false); }
  }

  async function copyPair() {
    if (!pair) return;
    const ok = await copyText(pair.text);
    toast(d, ok ? "Code copied. Paste it into the recorder on your Mac." : "Couldn't copy the code. Try again.", !ok);
  }

  async function closePair() {
    const panel = openPanel.current;
    if (!panel) { setPair(null); return; }
    setWorking(true);
    try {
      await closeOffer(panel);
      openPanel.current = null;
      setPair(null);
      setWaiting([]);
      refresh((value) => value + 1);
    } catch { toast(d, "Couldn't close pairing. Try again.", true); }
    finally { setWorking(false); }
  }

  async function decide(phone: Waiting, action: "approve" | "refuse") {
    setWorking(true);
    try {
      await post(endpoint + "/waiting/" + encodeURIComponent(phone.id), { action, check: phone.check });
      openPanel.current = null;
      setPair(null);
      setWaiting([]);
      refresh((value) => value + 1);
      toast(d, action === "approve" ? "Phone connected." : "Phone refused.");
    } catch {
      toast(d, "Couldn't finish pairing. Check the number on the phone and try again.", true);
      refresh((value) => value + 1);
    } finally { setWorking(false); }
  }

  async function removePhone(device: Device) {
    if (!(await confirmBox({ title: "Remove this phone?", body: `${device.name} stops reaching your OS until it's paired again.`, yes: "Remove this phone", danger: true }))) return;
    await disconnect(device);
  }

  async function disconnect(device: Device) {
    setWorking(true);
    try {
      await del(endpoint + "/devices/" + encodeURIComponent(device.id));
      refresh((value) => value + 1);
      toast(d, "Phone removed.");
    } catch { toast(d, "Couldn't remove this phone. Try again.", true); refresh((value) => value + 1); }
    finally { setWorking(false); }
  }

  async function setPreference(key: Preference, enabled: boolean) {
    setWorking(true);
    try {
      await post(endpoint + (key === "summarizeRecordings" ? "/recording-summaries" : "/suggested-replies"), { enabled });
      setStatus((current) => current && { ...current, [key]: enabled });
      refresh((value) => value + 1);
    } catch { toast(d, "Couldn't save the setting. Try again.", true); }
    finally { setWorking(false); }
  }

  async function setNotesHelper(helper: string) {
    setWorking(true);
    try {
      await post(endpoint + "/recording-helper", { helper: helper || null });
      setStatus((current) => current && { ...current, recordingHelper: helper || null });
      refresh((value) => value + 1);
    } catch { toast(d, "Couldn't save who writes recording notes. Try again.", true); }
    finally { setWorking(false); }
  }

  async function setTranscriptSource(source: TranscriptSource) {
    setWorking(true);
    try {
      await post(endpoint + "/recording-transcript", { source });
      setStatus((current) => current && { ...current, recordingTranscript: source });
      refresh((value) => value + 1);
    } catch { toast(d, "Couldn't save who writes recording transcripts. Try again.", true); }
    finally { setWorking(false); }
  }

  async function setXaiFallback(enabled: boolean) {
    setWorking(true);
    try {
      await post(endpoint + "/recording-xai-fallback", { enabled });
      setStatus((current) => current && { ...current, xaiWhenHomeDown: enabled });
      refresh((value) => value + 1);
    } catch { toast(d, "Couldn't save the setting. Try again.", true); }
    finally { setWorking(false); }
  }

  const statusLine = status && (status.mode === "unconfigured" ? "The phone line isn't set up on this OS." : status.mode === "local" ? "Phones are managed by this OS." : status.connected ? "The phone line is running." : "The phone line isn't running. Phones can't connect right now.");
  const off = working || s.demo;
  const canAdd = !pair && !waiting.length && status?.mode !== "unconfigured";
  return <section aria-label="Phones" className="set-stack phones-settings">
    {!!waiting.length && <RowGroup title="Waiting for Approval">
      <p className="set-say">Approve only if this number matches the one on the phone in your hand.</p>
      {waiting.map((phone) => <Row key={phone.id} label={<span dir="auto">{phone.name}</span>}
        state={<>{platform(phone.platform)}{phone.added && ` · asked ${when(phone.added)}`}<output aria-label="Check code" className="phones-check">{phone.check}</output></>}>
        <Button kind="ghost" danger disabled={off} onClick={() => void decide(phone, "refuse")}>Refuse</Button>
        <Button kind="primary" disabled={off} onClick={() => void decide(phone, "approve")}>Approve</Button>
      </Row>)}
      {pair && <div className="set-block"><Button className="phones-close" kind="ghost" disabled={working} onClick={() => void closePair()}>Close pairing</Button></div>}
    </RowGroup>}
    <RowGroup title="Connected Phones" help="Connect the Baselyn app to chat with your agents from your phone."
      right={canAdd ? <Button size="sm" disabled={off || !status?.connected} onClick={() => void add()}>Add a phone</Button> : undefined}>
      {statusLine && status?.mode !== "local" && <p className={`set-say ${status?.mode === "line" && !status.connected ? "set-err" : ""}`} role="status">{statusLine}</p>}
      {ranOut && !pair && !waiting.length && <p className="set-say" role="status">That code ran out. Add a phone to make a new one.</p>}
      {pair && !waiting.length && <div className="set-block phones-pair">
        <img src={pair.image} width={224} height={224} alt="Pairing QR code" />
        <div>
          <p>Open the Baselyn app on a phone that’s on your home Wi-Fi or VPN, and scan this code. Then check that both screens show the same number.</p>
          <p className="muted">The code works for two minutes. No app yet? Get it at baselynos.app.</p>
          <p className="muted">Connecting the recorder on a Mac? Copy the code and paste it there.</p>
          <div className="phones-pair-actions">
            <Button disabled={working} onClick={() => void copyPair()}>Copy code for a Mac</Button>
            <Button kind="ghost" disabled={working} onClick={() => void closePair()}>Close pairing</Button>
          </div>
        </div>
      </div>}
      {problem && <div className="set-block"><div className="banner alert" role="alert"><span className="grow">{problem}</span><Button size="sm" onClick={() => refresh((value) => value + 1)}>Try again</Button></div></div>}
      {!problem && devices === null && <Loading label="Loading phones…" />}
      {!problem && devices !== null && status?.connected && devices.length === 0 && !pair && <EmptyLine>No phones connected.</EmptyLine>}
      {devices?.map((device) => <Row key={device.id} label={<span dir="auto">{device.name}</span>} state={`${platform(device.platform)} · last seen ${when(device.seen)}`} hint={`Added ${when(device.added)}`}>
        <Button kind="ghost" danger aria-label={`Remove ${device.name}, added ${when(device.added)}`} disabled={off} onClick={() => void removePhone(device)}>Remove</Button>
      </Row>)}
    </RowGroup>
    {/* (the recordings are their own page: they open even while the phones can't be read) */}
    <RowGroup title="Recordings and Replies" right={<Button size="sm" kind="ghost" onClick={viewRecordings}>View recordings</Button>}>
      {!status ? <EmptyLine>{problem ? "These settings couldn't be read just now." : "Loading…"}</EmptyLine> : <>
      <Row label="Recording summaries" state="Sends recording transcripts to your AI helper to write summaries and to-dos. The helper may be an online service.">
        <Switch label="Recording summaries" checked={status.summarizeRecordings === true} disabled={off} onChange={(on) => void setPreference("summarizeRecordings", on)} />
      </Row>
      {status.recordingTranscript && <Row label="Who writes the transcript" state="Home keeps the recording in the house. xAI sends the recording’s audio to xAI on your Grok sign-in and is usually faster.">
        <Seg label="Who writes the transcript" value={status.recordingTranscript} disabled={off} onChange={(v) => void setTranscriptSource(v)}
          options={[{ id: "home", label: "Home" }, { id: "xai", label: "xAI" }]} />
      </Row>}
      {status.recordingTranscript === "home" && status.xaiWhenHomeDown !== undefined && <Row label="If home can't listen, use xAI" state="The audio goes to xAI on your Grok sign-in only when home can't make the transcript.">
        <Switch label="If home can't listen, use xAI" checked={status.xaiWhenHomeDown} disabled={off} onChange={(on) => void setXaiFallback(on)} />
      </Row>}
      <Row label="Who writes the notes" state="Codex and Claude get only this recording and keep no chat. Your agents know your work and remember the chat.">
        <HelperPick via={status.recordingHelper ?? ""} onVia={(id) => void setNotesHelper(id)} automatic="Automatic" disabled={off} title="Who writes recording notes" />
      </Row>
      <Row label="Suggested replies" state="Sends the last few messages of a chat to your AI helper to suggest replies. The helper may be an online service.">
        <Switch label="Suggested replies" checked={status.suggestReplies === true} disabled={off} onChange={(on) => void setPreference("suggestReplies", on)} />
      </Row>
      </>}
    </RowGroup>
  </section>;
}
