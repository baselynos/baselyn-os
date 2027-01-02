import { useEffect, useRef, useState } from "react";
import { Search, Shield } from "lucide-react";
import { ApiError, post, put } from "../lib/api";
import type { Network, Overview, PersonView } from "../lib/messages";
import { messagesOff, reloadMessages, said, savedPrivacy, useMessages } from "../lib/messages-data";
import { toast, useStore } from "../lib/store";

import { MessageAudience } from "./message-audience";
import { JoinCodes } from "./message-join-codes";
import { BlockedPeople, DeleteAccount, SafetyDialog } from "./message-safety";
import { Button, Field, Loading, Menu, Sec, Switch } from "../components/ui";
import { Dialog } from "../components/Dialog";

export function useMessagePresence(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const pulse = () => {
      if (!messagesOff() && document.visibilityState === "visible") {
        void post("/os/api/messages/pulse").then(() => reloadMessages(), () => reloadMessages());
      }
    };
    pulse();
    const timer = setInterval(pulse, 25_000);
    document.addEventListener("visibilitychange", pulse);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", pulse); };
  }, [enabled]);
}

export function Avatar({ p, big }: { p: Pick<PersonView, "name" | "handle" | "photo" | "online"> & Partial<Pick<PersonView, "state">>; big?: boolean }) {
  const initials = p.name.trim().split(/\s+/).slice(0, 2).map((n) => Array.from(n)[0]).join("").toUpperCase() || "?";
  const hue = [...(p.handle || p.name)].reduce((n, c) => (n * 17 + c.charCodeAt(0)) % 360, 43);
  return <span className={`msg-avatar ${big ? "big" : ""}`} style={{ background: `linear-gradient(145deg,hsl(${hue} 55% 48%),hsl(${hue + 26} 65% 28%))`, color: "#fff" /* (initials on the avatar's own art) */ }} aria-hidden>
    {p.photo ? <img alt="" src={p.photo} /> : initials}{p.online && p.state === "active" && <i />}
  </span>;
}
async function croppedPhoto(file: File): Promise<string> {
  if (!/^image\/(png|jpeg|webp|avif)$/.test(file.type) || file.size > 24 * 1024 * 1024) throw new Error();
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 128;
    const draw = canvas.getContext("2d");
    if (!draw) throw new Error();
    const w = img.naturalWidth, h = img.naturalHeight, edge = Math.min(w, h);
    draw.drawImage(img, (w - edge) / 2, (h - edge) / 2, edge, edge, 0, 0, 128, 128);
    return canvas.toDataURL("image/jpeg", 0.78);
  } finally { URL.revokeObjectURL(url); }
}

/** Who can find the owner and what they see: a row in the list (`row`) or a button, opening the settings over the page. */
export function MessagePrivacy({ network, name, row }: { network: Network; name: string; row?: boolean }) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState(false); // (kept here: a save rebuilds the form from what was saved)
  const { handle, mode, presence, lastSeen } = network;
  if (network.deletePending) return null;
  const words = "Message Privacy", show = () => { setSaved(false); setOpen(true); };
  return <>
    {row ? <button type="button" className="row msg-privacy-row" onClick={show}><Shield size={14} aria-hidden /> <span className="ellipsis">{words}</span></button>
      : <Button kind="ghost" size="sm" className="msg-privacy-row" onClick={show}>{words}</Button>}
    {open && <PrivacyForm key={JSON.stringify([handle, mode, presence, lastSeen, network.displayName, network.offlineSearch, network.hidePending])} network={network} name={name} saved={saved} setSaved={setSaved} onClose={() => setOpen(false)} />}
  </>;
}
function PrivacyForm({ network, name, saved, setSaved, onClose }: { network: Network; name: string; saved: boolean; setSaved: (on: boolean) => void; onClose: () => void }) {
  const messages = useMessages(), { data } = messages;
  const [form, set] = useState({ ...network, displayName: network.displayName || name });
  // A refresh may bring a new picture from the phone. Omit the field unless this form actually edited it.
  const [picture, preview] = useState<string | null>();
  const photo = picture === undefined ? form.photo : picture ?? undefined;
  useEffect(() => set(old => ({ ...old, photo: network.photo })), [network.photo]);
  const picker = useRef<HTMLInputElement>(null);
  const changePhoto = async (file: File) => {
    setBusy(true); setError("");
    try {
      const photo = await croppedPhoto(file);
      preview(photo);
    } catch {
      setError("Choose a JPEG, PNG, WebP or AVIF photo up to 24 MB.");
    } finally { setBusy(false); }
  };
  const [panel, setPanel] = useState<"blocked" | "delete" | "codes">();
  const [cover, setCover] = useState(!!network.coverOffensive);
  useEffect(() => setCover(!!network.coverOffensive), [network.coverOffensive]);
  const [receipts, setReceipts] = useState(!!data?.settings.receipts);
  useEffect(() => setReceipts(!!data?.settings.receipts), [data?.settings.receipts]);
  const [busy, setBusy] = useState(false);
  // A save is followed by a fresh overview, and the form is rebuilt from it when the saved values differ from the ones it
  // opened with. Anything changed in that gap would be thrown away without a word, so the form stays locked until the
  // overview that was on screen at the save has been replaced.
  const latest = useRef(messages);
  latest.current = messages;
  const [settling, setSettling] = useState<typeof messages>();
  useEffect(() => { if (settling && settling !== messages) setSettling(undefined); }, [messages, settling]);
  const locked = busy || !!settling;
  const [error, setError] = useState("");
  // a line that's invite only: its code is asked for once the line says so, and what it says stands at the box
  const [joinCode, setJoinCode] = useState(network.needsCode ? "" : undefined);
  const [codeError, setCodeError] = useState("");
  const local = form.mode === "local";
  const { handle, mode, presence, lastSeen } = form;
  const changed = form.displayName !== name || form.offlineSearch !== network.offlineSearch || picture !== undefined || mode !== network.mode || handle !== network.handle || presence !== network.presence || lastSeen !== network.lastSeen;
  const save = async () => {
    const saysLinks = !local && !!network.appLinks; // (the words are in this form, so this save is the owner's yes to them)
    setBusy(true); setError(""); setCodeError(""); setSaved(false);
    try {
      const changedCover = network.safety && cover !== !!network.coverOffensive;
      if (receipts !== data?.settings.receipts || changedCover) {
        await put("/os/api/messages/settings", { receipts, ...(changedCover && { coverOffensive: cover }) });
        savedPrivacy({ receipts });
      }
      if (network.hidePending || changed || (saysLinks && !network.appLinks!.said)) {
        const kept = await put<Network>("/os/api/messages/network", { handle: local ? network.handle : handle, previousHandle: network.handle, displayName: form.displayName, offlineSearch: form.offlineSearch, mode, presence: !local && presence, lastSeen: !local && lastSeen,
          ...(saysLinks && { appLinks: network.appLinks!.for }),
          ...(picture !== undefined && { photo: picture }), ...(joinCode?.trim() && { joinCode }) });
        savedPrivacy({ network: kept });
        setJoinCode(undefined);
        if (kept.hidePending) return; // (what's still to do is said in the form, from this answer)
        if (picture !== undefined) {
          set(old => ({ ...old, photo: kept.photo }));
          preview(undefined);
        }
      }
      setSaved(true);
    } catch (e) {
      if (e instanceof ApiError && e.data?.joinCode) { setJoinCode((typed) => typed ?? ""); setCodeError(e.message); }
      else setError(said(e, "Couldn't save your privacy settings."));
    }
    finally { setSettling(latest.current); reloadMessages(0); setBusy(false); }
  };
  const fits = /^[a-z][a-z0-9_]{2,23}$/.test(form.handle);
  return <Dialog title="Message Privacy" className="msg-privacy" onClose={onClose} busy={busy}
    footer={<>
      {saved && !changed && cover === !!network.coverOffensive && receipts === data?.settings.receipts && <span className="msg-saved" role="status">Saved.</span>}
      <Button kind="primary" disabled={locked || !form.displayName.trim() || (!local && !fits)} onClick={() => void save()}>Save privacy settings</Button>
    </>}>
    <div className="msg-stack">
      <MessageAudience value={form.mode} appLinks={network.appLinks} account={!!network.handle} name={form.displayName.trim() || name} handle={form.handle} photo={photo} disabled={locked}
        avatar={<Avatar p={{ name: form.displayName || name, photo, handle: form.handle }} big />}
        onChange={mode => set({ ...form, mode, offlineSearch: mode === "public" })}
        editor={network.photos && <>
          <input hidden ref={picker} type="file" aria-label="Profile picture" accept="image/jpeg,image/png,image/webp,image/avif"
            onChange={event => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void changePhoto(file);
            }} />
          <div className="msg-photo-actions">
            <Button kind="ghost" size="sm" disabled={locked} onClick={() => picker.current?.click()}>{photo ? "Change photo" : "Add photo"}</Button>
            {photo && <Button kind="ghost" size="sm" danger disabled={locked} onClick={() => preview(null)}>Remove</Button>}
          </div>
        </>}>
        <Field label="Display name">
          <input className="input" autoComplete="off" disabled={locked} value={form.displayName} maxLength={60}
            onChange={e => set({ ...form, displayName: e.target.value })} />
        </Field>
        {form.mode === "public" && !form.offlineSearch && <Button size="sm" onClick={() => set({ ...form, offlineSearch: true })}>Stay searchable while offline</Button>}
        {!local && <Field label="Username" hint={!fits ? "Start with a letter. Use 3–24 letters, numbers or underscores."
          : form.handle !== network.handle ? "Your chats stay with you. Your old username stays reserved for you." : undefined}>
          <input className="input" autoCapitalize="none" spellCheck={false} autoComplete="off" disabled={locked} value={form.handle} maxLength={24}
            onChange={e => set({ ...form, handle: e.target.value.trim().toLowerCase().replace(/^@/, "") })} />
        </Field>}
        {!local && joinCode !== undefined && <Field label="Join code" hint="The person who runs this line gives you one. It works once." error={codeError}>
          <input className="input" autoCapitalize="characters" spellCheck={false} autoComplete="off" autoFocus disabled={locked} value={joinCode} maxLength={60} placeholder="XXXX-XXXX-XXXX-XXXX"
            onChange={e => setJoinCode(e.target.value)} />
        </Field>}
      </MessageAudience>
      <div className="msg-prefs">
        {!local && <>
          <label className="msg-preference">Show when I’m online <Switch label="Show when I’m online" disabled={locked} checked={form.presence} onChange={(on) => set({ ...form, presence: on })} /></label>
          <label className="msg-preference">Show when I was last online <Switch label="Show when I was last online" disabled={locked} checked={form.lastSeen} onChange={(on) => set({ ...form, lastSeen: on })} /></label>
        </>}
        <label className="msg-preference">Share read receipts with my contacts <Switch label="Share read receipts with my contacts" disabled={locked} checked={receipts} onChange={setReceipts} /></label>
        {network.safety && <label className="msg-preference">Cover Offensive Messages <Switch label="Cover Offensive Messages" disabled={locked} checked={cover} onChange={setCover} /></label>}
      </div>
      <div className="msg-safety-links">
        {network.lineHost && !local && <Button kind="ghost" size="lg" disabled={locked} onClick={() => setPanel("codes")}>Join Codes</Button>}
        <Button kind="ghost" size="lg" disabled={locked} onClick={() => setPanel("blocked")}>Blocked People</Button>
        {network.safety && network.handle && <Button kind="ghost" size="lg" disabled={locked} onClick={() => setPanel("delete")}>Delete My Messages Account</Button>}
      </div>
      {network.abuseContact && <p className="msg-p">For help with abuse, write to <a href={"mailto:" + network.abuseContact}>{network.abuseContact}</a>.</p>}
      {panel === "codes" && <JoinCodes onClose={() => setPanel(undefined)} />}
      {panel === "blocked" && <BlockedPeople onClose={() => setPanel(undefined)} />}
      {panel === "delete" && <DeleteAccount handle={network.handle} onClose={() => setPanel(undefined)} after={onClose} />}
      {network.hidePending && <span className="msg-field-bad" role="alert">Your profile may still be visible. Save again when connected to hide it.</span>}
      {error && <span className="msg-field-bad" role="alert">{error}</span>}
    </div>
  </Dialog>;
}

type Match = { contactId?: string; photo?: string; name: string; handle: string; identity: string };
export function FindPerson({ data }: { data: Overview }) {
  const { d } = useStore();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [results, setResults] = useState<Match[] | null>(null);
  const [safety, setSafety] = useState<{ action: "block" | "report"; target: Match }>();
  const network = data.network;
  if (!network) return null;
  const search = async () => {
    setBusy(true); setError(""); setResults(null);
    try { setResults((await post<{ people: Match[] }>("/os/api/messages/search", { query })).people); }
    catch (e) { setError(said(e, "Can’t search profiles right now.")); }
    finally { setBusy(false); }
  };
  const request = async ({ handle, identity }: Match) => {
    setBusy(true); setError("");
    try {
      const { id } = await post<{ id: string }>("/os/api/messages/connect", { handle, identity });
      reloadMessages(0); d({ type: "messagesPerson", id });
    } catch (e) { setError(said(e, "Couldn't send the request.")); }
    finally { setBusy(false); }
  };
  return <section className="msg-add">
    <Sec label="Find People" right={<MessagePrivacy network={network} name={data.me.name} />} />
    {network.mode !== "local" ? <>
      {!network.connected && <Loading label="Reconnecting to the directory…" />}
      <form className="msg-search" onSubmit={(e) => { e.preventDefault(); if (!busy && query.trim().replace(/^@/, "").length >= 2) void search(); }}>
        <label className="search-field"><Search size={14} aria-hidden />
          <input className="input" type="search" aria-label="Find by name or username" placeholder="Name or @username" maxLength={60} autoCapitalize="none" spellCheck={false} autoComplete="off" value={query} disabled={busy} onChange={(e) => { setQuery(e.target.value); setResults(null); setError(""); }} />
        </label>
        <Button type="submit" disabled={busy || query.trim().replace(/^@/, "").length < 2}>Search</Button>
      </form>
      {results?.length === 0 && <p className="msg-p">No public profiles found.</p>}
      {!!results?.length && <div className="panel msg-matches">{results.map((m) => <div className="list-row msg-match" key={m.identity}>
        <Avatar p={m} /><span className="list-row-main"><span className="list-row-title">{m.name}</span><span className="list-row-meta">@{m.handle}</span></span>
        {network.safety && <Menu size="lg" label={"More for " + m.name} items={[
          { label: "Block", onClick: () => setSafety({ action: "block", target: m }) },
          { label: "Report", onClick: () => setSafety({ action: "report", target: m }) },
        ]} />}
        {m.contactId ? <Button size="sm" onClick={() => d({ type: "messagesPerson", id: m.contactId! })}>Open chat</Button> :
          <Button size="sm" disabled={busy} onClick={() => void request(m)}>Send request</Button>}
      </div>)}</div>}
      {safety && <SafetyDialog {...safety} onClose={() => setSafety(undefined)} after={() => { setResults(null); reloadMessages(0); }} />}
      {error && <span className="msg-field-bad" role="alert">{error}</span>}
    </> : <p className="msg-p">Turn on online Messages in Message Privacy to look people up by name.</p>}
  </section>;
}
