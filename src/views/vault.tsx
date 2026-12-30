import { useEffect, useRef, useState } from "react";
import { Copy, Eye, EyeOff, Trash2, Upload } from "lucide-react";
import { useStore, toast } from "../lib/store";
import { useData } from "../lib/data";
import { api } from "../lib/api";
import { Button, copyText, Empty, EmptyLine, Field, IconButton, Menu, PageHead, Sec } from "../components/ui";
import { SideTop } from "../components/SideSection";
import { confirmBox } from "../components/Dialog";
import { ago, bytes } from "../lib/format";
import { INSTANCE } from "../lib/instance";
import "./vault.css";

type VaultData = {
  envPath: string; filesDir: string;
  vars: { name: string; length: number; protected: boolean }[];
  files: { name: string; size: number; mtime: string; path: string }[];
};

const PROFILES = INSTANCE.profiles; // the Hermes profiles in this host's config
export const profileName = (id: string) => PROFILES.find((p) => p.id === id)?.name ?? id;

export async function saveSecret(profile: string, name: string, value: string) {
  return api(`/os/api/vault/${profile}/vars`, { method: "PUT", json: { name, value } });
}

export function VaultSide() {
  const { s, d } = useStore();
  if (s.demo) return <></>;
  return (
    <>
      <SideTop help="Values are write-only: never shown again, never sent to chat. Agents read new keys on their next message." />
      {PROFILES.map((p) => (
        <button key={p.id} className={`row ${s.commsProfile === p.id ? "selected" : ""}`} onClick={() => d({ type: "comms", profile: p.id })}>
          <span className="ellipsis">{p.name}</span>
        </button>
      ))}
    </>
  );
}

export function VaultMain() {
  const { s, d } = useStore();
  const { config } = useData();
  const profile = s.commsProfile;
  const [data, setData] = useState<VaultData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const [byHand, setByHand] = useState<string | null>(null); // the file whose path couldn't be copied: shown, to select
  const valueBox = useRef<HTMLInputElement>(null), pick = useRef<HTMLInputElement>(null);
  const load = () => api<VaultData>(`/os/api/vault/${profile}`).then((r) => { setData(r); setErr(null); }).catch((e) => setErr(e.message));
  useEffect(() => { setData(null); setByHand(null); load(); }, [profile]);

  if (s.demo) return <Empty title="Vault">Hidden in demo mode.</Empty>;
  if (config?.platform === "darwin") return <Empty title="Vault">{"The Vault writes to the agents' Hermes env, so it only works where Hermes runs — open the OS on that machine."}</Empty>;

  const save = async () => {
    setBusy(true);
    try {
      const r = await saveSecret(profile, name.trim(), value);
      toast(d, `${name.trim()} ${r.replaced ? "updated" : "saved"} for ${profileName(profile)}`);
      setName(""); setValue(""); setShow(false); load();
    } catch (e: any) { toast(d, e.message, true); }
    setBusy(false);
  };
  const remove = async (n: string) => {
    if (!(await confirmBox({ title: `Remove ${n}?`, body: `It comes out of ${profileName(profile)}'s environment.`, yes: "Remove", danger: true }))) return;
    try { await api(`/os/api/vault/${profile}/vars/${encodeURIComponent(n)}`, { method: "DELETE" }); load(); toast(d, `${n} removed`); } catch (e: any) { toast(d, e.message, true); }
  };
  const addFiles = async (files: FileList | File[]) => {
    const all = [...files];
    let kept = 0;
    for (const f of all) {
      try {
        const r = await fetch(`/os/api/vault/${profile}/files?name=${encodeURIComponent(f.name)}`, { method: "POST", body: f });
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? r.status);
        kept++;
      } catch (e: any) { toast(d, `${f.name}: ${e.message}`, true); }
    }
    load();
    if (kept === all.length) toast(d, `Stored ${kept} file${kept > 1 ? "s" : ""} for ${profileName(profile)}`); // (one that failed said why, and that stays on screen)
  };
  const removeFile = async (n: string) => {
    if (!(await confirmBox({ title: `Delete ${n}?`, body: `It comes out of ${profileName(profile)}'s secure files for good.`, yes: "Delete", danger: true }))) return;
    try { await api(`/os/api/vault/${profile}/files/${encodeURIComponent(n)}`, { method: "DELETE" }); load(); } catch (e: any) { toast(d, e.message, true); }
  };
  const copyPath = async (x: VaultData["files"][number]) => {
    if (await copyText(x.path)) { setByHand(null); toast(d, "Path copied"); }
    else { setByHand(x.name); toast(d, "The path couldn't be copied here. It's under the file now: select it and copy it.", true); }
  };

  return (
    <div className="page">
      <PageHead title="Vault" sub={`${profileName(profile)}'s keys and secure files`} help={<>
        When {profileName(profile)} asks for a key or a credentials file, put it here: it goes straight into their Hermes environment, never into chat.
        In a Crew chat, <span className="code">/secret NAME</span> opens the same box.{data && <> Keys are kept in <span className="code">{data.envPath}</span> and files in <span className="code">{data.filesDir}</span>, which only the agents' own account can open.</>}
      </>} />
      {err && <div className="banner alert vault-err" role="alert"><span className="grow">{err}</span><Button size="sm" onClick={() => void load()}>Try again</Button></div>}

      <Sec label="Keys" />
      <div className="panel">
        <form className="vault-form" onSubmit={(e) => { e.preventDefault(); if (name && value && !busy) void save(); }}>
          <Field label="Name"><input className="input code" placeholder="STRIPE_API_KEY" value={name} onChange={(e) => setName(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, "_"))} autoComplete="off" spellCheck={false} /></Field>
          <Field group label="Value">
            <span className="vault-value">
              <input ref={valueBox} aria-label="Value" className="input code" type={show ? "text" : "password"} value={value} onChange={(e) => setValue(e.target.value)} autoComplete="new-password" spellCheck={false} />
              <IconButton label={show ? "Hide the value" : "Show the value while typing"} pressed={show} onClick={() => setShow(!show)} icon={show ? <EyeOff size={14} /> : <Eye size={14} />} />
            </span>
          </Field>
          <Button type="submit" kind="primary" disabled={busy || !name || !value}>Save to {profileName(profile)}</Button>
          <p className="vault-note">Write-only: a value is never shown again and never sent to chat. Every change is backed up first, and the log keeps names only.</p>
        </form>
        <div>{(data?.vars ?? []).map((x) => (
          <div key={x.name} className="list-row">
            <div className="list-row-main"><span className="list-row-title code">{x.name}</span></div>
            {x.protected
              ? <span className="vault-mark" title="Set up on the server itself: change it there">Managed on the server</span>
              : <>
                <span className="vault-mark" title={`${x.length} characters, sealed`}>••••••••</span>
                <div className="row-acts">
                  <Button kind="ghost" size="sm" onClick={() => { setName(x.name); setValue(""); valueBox.current?.focus(); }}>Replace</Button>
                  <IconButton label={`Remove ${x.name}`} onClick={() => remove(x.name)} icon={<Trash2 size={14} />} />
                </div>
              </>}
          </div>
        ))}</div>
        {data && !data.vars.length && <EmptyLine>No keys yet.</EmptyLine>}
      </div>

      <Sec label="Secure Files" help="Service-account JSON, certificates and keys." right={<Button size="sm" onClick={() => pick.current?.click()}>Add files</Button>} />
      <div className={`panel vault-drop ${over ? "over" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files); }}>
        <div className="vault-drop-say"><Upload size={16} /> <span>Drop credential files here. Only the agents' own account can open them, and they're never shown in the browser.</span></div>
        <input ref={pick} type="file" multiple hidden onChange={(e) => { if (e.target.files?.length) void addFiles(e.target.files); e.target.value = ""; }} />
        {!!data?.files.length && <div className="vault-files">{data.files.map((x) => (
          <div key={x.name} className="list-row">
            <div className="list-row-main"><span className="list-row-title">{x.name}</span><span className="list-row-meta">{bytes(x.size)}</span>{byHand === x.name && <code className="code vault-path">{x.path}</code>}</div>
            <span className="vault-mark">Added {ago(x.mtime)}</span>
            <div className="row-acts"><Menu label={`More for ${x.name}`} size="sm" kind="ghost" align="end" items={[
              { label: "Copy its path for the agent", icon: <Copy size={14} />, onClick: () => void copyPath(x) }, "sep",
              { label: "Delete…", icon: <Trash2 size={14} />, danger: true, onClick: () => void removeFile(x.name) },
            ]} /></div>
          </div>
        ))}</div>}
      </div>
    </div>
  );
}
