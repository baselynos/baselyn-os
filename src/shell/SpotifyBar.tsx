// Spotify in the title bar: what's playing, play/pause/skip, volume, which device, and search-to-play. It controls
// Spotify wherever it's already playing (phone, Mac, speakers) — the OS doesn't play audio itself. server/spotify.ts
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Copy, Laptop, ListMusic, Loader2, Music2, Pause, Play, Search, SkipBack, SkipForward, Smartphone, Speaker, Volume2, X } from "lucide-react";
import { api, post, put } from "../lib/api";
import { toast, useStore } from "../lib/store";
import { Button, copyText, IconButton, Popover } from "../components/ui";
import { useConfirm } from "../components/Dialog";
import { PRODUCT, stock } from "../lib/instance";

type Status = { configured: boolean; connected: boolean; user: { name: string; product: string } | null; redirectUri: string; redirectOk: boolean };
type Now = { idle: true } | {
  idle: false; isPlaying: boolean; progressMs: number; shuffle: boolean; repeat: string;
  device: { id: string; name: string; type: string; volume: number | null; canVolume: boolean } | null;
  item: { uri: string; name: string; artists: string; album: string; image: string | null; durationMs: number; url: string | null } | null;
};
type Device = { id: string; name: string; type: string; active: boolean; volume: number | null; restricted: boolean };
type Hit = { uri: string; name: string; sub: string; image: string | null };
const DevIcon = ({ type }: { type: string }) => (/smartphone|tablet/i.test(type) ? <Smartphone size={13} /> : /computer/i.test(type) ? <Laptop size={13} /> : <Speaker size={13} />);

export function SpotifyBar() {
  const { d } = useStore();
  const [st, setSt] = useState<Status | null>(null);
  const [now, setNow] = useState<Now | null>(null);
  const [pop, setPop] = useState<null | "setup" | "devices" | "search" | "volume" | "sheet">(null);
  const [err, setErr] = useState<string | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const confirm = useConfirm();
  const status = () => api<Status>("/os/api/spotify").then(setSt).catch(() => {});
  // one missed poll (a blip on Spotify's side, a sleeping laptop) keeps the last state; two in a row show the reason
  const fails = useRef(0);
  const refresh = () => api<Now>("/os/api/spotify/now").then((n) => { fails.current = 0; setNow(n); setErr(null); }).catch((e) => { if (++fails.current >= 2) setErr(e.message); });

  useEffect(() => {
    status();
    // back from Spotify's sign-in page
    const q = new URLSearchParams(location.search), sp = q.get("spotify");
    if (sp) {
      toast(d, sp === "connected" ? "Spotify connected" : sp === "cancelled" ? "Spotify sign-in cancelled" : `Spotify: ${sp}`, sp !== "connected" && sp !== "cancelled");
      q.delete("spotify");
      history.replaceState(null, "", `${location.pathname}${q.toString() ? `?${q}` : ""}${location.hash}`);
    }
  }, []);
  useEffect(() => {
    if (!st?.connected) return;
    refresh();
    const t = setInterval(() => document.visibilityState === "visible" && refresh(), 5000);
    return () => clearInterval(t);
  }, [st?.connected]);
  // each pop-up is the shared Popover (Escape and a press outside close it; a sheet on a phone), hung from the bar's
  // right end, so the one that opens from the sheet's own buttons lands in the same place
  const box = (label: string, width: number, cls: string, body: ReactNode) => {
    const r = host.current?.getBoundingClientRect();
    if (!r) return null;
    return (
      <Popover anchor={{ x: r.right, y: r.bottom }} onClose={() => setPop(null)} label={label} width={width} align="end" focus
        keep={(t) => !!host.current?.contains(t as Node)} className={`spotify ${cls}`}>{body}</Popover>
    );
  };

  const act = async (body: any) => {
    try { await post("/os/api/spotify/control", body); setTimeout(refresh, 350); }
    catch (e: any) { toast(d, e.message, true); }
  };

  if (!st) return null;
  if (!st.connected) return (
    <div className="sp" ref={host}>
      <button className="sp-connect" onClick={() => setPop(pop === "setup" ? null : "setup")} title="Connect Spotify to control your music from here"><Music2 size={13} /> <span>Spotify</span></button>
      {pop === "setup" && box("Connect Spotify", 460, "sp-setup", <Setup st={st} onSaved={status} onClose={() => setPop(null)} />)}
    </div>
  );

  const n = now && !now.idle ? now : null;
  const item = n?.item;
  const playing = !!n?.isPlaying;
  return (
    <div className="sp" ref={host} data-track={item ? "" : undefined /* a song is on: the title bar makes room for its name (styles.css) */}>
      <button className="sp-now" onClick={() => setPop(pop === "sheet" ? null : "sheet")} title={item ? `${item.name} — ${item.artists}${n?.device ? ` · on ${n.device.name}` : ""}` : err ?? "Nothing playing"}>
        {item?.image ? <img src={item.image} alt="" /> : <Music2 size={14} />}
        <span className="sp-title ellipsis">{item ? <><b>{item.name}</b> <span className="dim">· {item.artists}</span></> : <span className="dim">{err ? "Spotify: can't reach it" : "Nothing playing"}</span>}</span>
      </button>
      <div className="sp-ctrl">
        <IconButton label="Previous" onClick={() => act({ action: "previous" })} disabled={!n} icon={<SkipBack size={14} />} />
        <IconButton className="sp-play" label={playing ? "Pause" : "Play"} title={playing ? "Pause" : n ? "Play" : "Play — pick where"} onClick={() => n ? act({ action: playing ? "pause" : "play" }) : setPop("devices")} icon={playing ? <Pause size={15} /> : <Play size={15} />} />
        <IconButton label="Next" onClick={() => act({ action: "next" })} disabled={!n} icon={<SkipForward size={14} />} />
        <IconButton className="sp-extra" label="Volume" aria-expanded={pop === "volume"} onClick={() => setPop(pop === "volume" ? null : "volume")} disabled={!n?.device?.canVolume} icon={<Volume2 size={14} />} />
        <IconButton className="sp-extra" label="Device" title={`Device${n?.device ? ` — ${n.device.name}` : ""}`} aria-expanded={pop === "devices"} onClick={() => setPop(pop === "devices" ? null : "devices")} icon={n?.device ? <DevIcon type={n.device.type} /> : <Speaker size={14} />} />
        <IconButton className="sp-extra" label="Search and play" aria-expanded={pop === "search"} onClick={() => setPop(pop === "search" ? null : "search")} icon={<Search size={14} />} />
      </div>
      {pop === "volume" && n?.device && box("Volume", 260, "sp-vol", <Volume value={n.device.volume ?? 50} onChange={(v) => act({ action: "volume", value: v })} />)}
      {pop === "devices" && box("Play on", 250, "sp-list", <Devices current={n?.device?.id ?? null} onPick={(id) => { act({ action: "transfer", deviceId: id, play: playing || !n }); setPop(null); }} />)}
      {pop === "search" && box("Search Spotify", 380, "sp-search", <SearchPop onPlay={(uri) => { act({ action: "play", uri, deviceId: n?.device?.id }); setPop(null); }} onQueue={(uri) => act({ action: "queue", uri })} />)}
      {pop === "sheet" && box("What's playing", 340, "sp-sheet", <>
          {item ? (
            <div className="sp-sheet-now">
              {item.image && <img src={item.image} alt="" />}
              <div><b>{item.name}</b><div className="dim small">{item.artists}{item.album ? ` · ${item.album}` : ""}</div>{n?.device && <div className="dim small"><DevIcon type={n.device.type} /> {n.device.name}</div>}</div>
            </div>
          ) : <div className="dim small">{err ?? "Nothing playing — pick a device or search for something."}</div>}
          <div className="sp-sheet-row">
            <Button size="sm" onClick={() => setPop("devices")} icon={<Speaker size={12} />}>Devices</Button>
            <Button size="sm" onClick={() => setPop("search")} icon={<Search size={12} />}>Search</Button>
            {n?.device?.canVolume && <Button size="sm" onClick={() => setPop("volume")} icon={<Volume2 size={12} />}>Volume</Button>}
            {item?.url && <a className="btn sm ghost" href={item.url} target="_blank" rel="noreferrer noopener">Open in Spotify</a>}
          </div>
          <div className="dim small">{st.user ? `Signed in as ${st.user.name}${st.user.product && st.user.product !== "premium" ? " — controlling playback needs Premium" : ""}. ` : ""}
            <Button kind="ghost" size="sm" danger onClick={async () => { setPop(null); if (await confirm({ title: "Disconnect Spotify?", body: "The title bar stops showing and controlling what's playing. Connect again any time.", yes: "Disconnect", danger: true })) { try { await post("/os/api/spotify/disconnect"); } catch (e: any) { toast(d, e.message, true); } status(); } }}>Disconnect</Button></div>
      </>)}
    </div>
  );
}

function Volume({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const [v, setV] = useState(value);
  const t = useRef<ReturnType<typeof setTimeout>>(undefined);
  return (
    <>
      <Volume2 size={13} />
      <input type="range" min={0} max={100} value={v} onChange={(e) => { const x = Number(e.target.value); setV(x); clearTimeout(t.current); t.current = setTimeout(() => onChange(x), 250); }} />
      <span className="mono small">{v}</span>
    </>
  );
}

function Devices({ current, onPick }: { current: string | null; onPick: (id: string) => void }) {
  const [list, setList] = useState<Device[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api<Device[]>("/os/api/spotify/devices").then(setList).catch((e) => setErr(e.message)); }, []);
  return (
    <>
      <div className="label dim">Play on</div>
      {!list && !err && <div className="dim small"><Loader2 size={12} className="spin" /> Looking…</div>}
      {err && <div className="alert-text small">{err}</div>}
      {list?.map((x) => (
        <button key={x.id} className={`row ${x.id === current ? "selected" : ""}`} disabled={x.restricted} onClick={() => onPick(x.id)}>
          <DevIcon type={x.type} /><span className="ellipsis">{x.name}</span>{x.id === current && <Check size={12} />}
        </button>
      ))}
      {list && !list.length && <div className="dim small">No devices — open Spotify on your phone or Mac and it shows up here.</div>}
    </>
  );
}

function SearchPop({ onPlay, onQueue }: { onPlay: (uri: string) => void; onQueue: (uri: string) => void }) {
  const [q, setQ] = useState("");
  const [res, setRes] = useState<{ tracks: Hit[]; playlists: Hit[]; albums: Hit[] } | null>(null);
  const [mine, setMine] = useState<Hit[]>([]);
  useEffect(() => { api<Hit[]>("/os/api/spotify/playlists").then(setMine).catch(() => {}); }, []);
  useEffect(() => {
    if (!q.trim()) { setRes(null); return; }
    const t = setTimeout(() => api<any>(`/os/api/spotify/search?q=${encodeURIComponent(q)}`).then(setRes).catch(() => {}), 300);
    return () => clearTimeout(t);
  }, [q]);
  const row = (h: Hit, track = false) => (
    <div key={h.uri} className="sp-hit">
      <button className="sp-hit-main" onClick={() => onPlay(h.uri)} title="Play">
        {h.image ? <img src={h.image} alt="" /> : <ListMusic size={16} />}
        <span className="ellipsis"><b>{h.name}</b><span className="dim small"> · {h.sub}</span></span>
      </button>
      {track && <IconButton label="Add to queue" onClick={() => onQueue(h.uri)} icon={<ListMusic size={13} />} />}
    </div>
  );
  return (
    <>
      <label className="search-field"><Search size={13} aria-hidden /><input className="input" type="search" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Songs, albums, playlists…" aria-label="Search Spotify" /></label>
      <div className="sp-results">
        {res ? <>
          {res.tracks.length > 0 && <div className="label dim">Songs</div>}{res.tracks.map((h) => row(h, true))}
          {res.albums.length > 0 && <div className="label dim">Albums</div>}{res.albums.map((h) => row(h))}
          {res.playlists.length > 0 && <div className="label dim">Playlists</div>}{res.playlists.map((h) => row(h))}
          {!res.tracks.length && !res.albums.length && !res.playlists.length && <div className="dim small">Nothing found.</div>}
        </> : <>
          {mine.length > 0 && <div className="label dim">Your playlists</div>}
          {mine.map((h) => row(h))}
        </>}
      </div>
    </>
  );
}

function Setup({ st, onSaved, onClose }: { st: Status; onSaved: () => void; onClose: () => void }) {
  const { d } = useStore();
  const [id, setId] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try { await put("/os/api/spotify/config", { clientId: id }); await onSaved(); toast(d, "Client ID saved — now Connect"); } catch (e: any) { toast(d, e.message, true); } finally { setBusy(false); }
  };
  return (
    <>
      <div className="sp-setup-head"><b>Connect Spotify</b><IconButton label="Close" onClick={onClose} icon={<X size={13} />} /></div>
      {!st.redirectOk && <div className="banner alert small"><span>Spotify only accepts HTTPS. Open the OS at its https:// address and connect from there.</span></div>}
      <ol className="small">
        <li>Open <a href="https://developer.spotify.com/dashboard" target="_blank" rel="noreferrer noopener">developer.spotify.com/dashboard</a> → <b>Create app</b>{` (any name, e.g. "${PRODUCT}").`}</li>
        <li>Redirect URI — paste exactly:
          <div className="sp-copy"><code className="mono">{st.redirectUri}</code><IconButton label="Copy" onClick={async () => toast(d, (await copyText(st.redirectUri)) ? "Copied" : "Couldn't copy")} icon={<Copy size={12} />} /></div>
          Tick <b>Web API</b>, agree, <b>Save</b>.</li>
        <li>In the app's <b>Settings</b>, copy the <b>Client ID</b> and paste it here:
          <div className="sp-copy"><input className="input mono" value={id} placeholder={st.configured ? "saved — paste a new one to replace it" : "32-character Client ID"} onChange={(e) => setId(e.target.value.trim())} />
            <Button size="sm" disabled={busy || !id} onClick={save}>Save</Button></div></li>
        <li><a className={`btn sm primary ${!st.configured || !st.redirectOk ? "disabled" : ""}`} href={st.configured && st.redirectOk ? "/os/spotify/login" : undefined} onClick={(e) => { if (!st.configured || !st.redirectOk) e.preventDefault(); }}>Connect</a> — Spotify asks you to allow it, then sends you back here.</li>
      </ol>
      <div className="dim small">{`No secret is needed (PKCE). Sign-in tokens stay on ${stock("the Mira VM", "this server")}. Play/pause/skip need Spotify Premium.`}</div>
    </>
  );
}
