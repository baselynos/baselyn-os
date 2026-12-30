// Settings → Web addresses for sharing (server/share-addresses.ts). The public https names this OS shares projects on:
// "projects.example.com" for Bruce Works work, "projects.harborlight.example" for Harbor Light. Each one is an edge server in front
// of this OS that lets through share links and the project bridge and nothing else. Add one: type the name and a label,
// follow the steps for how it's set up, then Check it: this OS calls itself through the name, and saves it only when it
// comes back and nothing but sharing gets through. Owner only; in demo mode the sample comes from src/lib/demo-api.ts and
// nothing is checked or saved.
import { useCallback, useEffect, useState } from "react";
import { RefreshCw, Trash2 } from "lucide-react";
import { api, post } from "../lib/api";
import { ago } from "../lib/format";
import { toast, useStore } from "../lib/store";
import { has } from "../lib/instance";
import { Button, EmptyLine, Field, FoldButton, Loading, Markdown, Menu } from "../components/ui";
import { Row, RowGroup } from "./settings-row";
import { FormError } from "./form-error";
import { readShareName, STATE_WORDS, SHARE_LABEL_MAX, usableState, removeWords, type AddressState, type ShareAddress, type ShareAddressList, type ShareCheckResult } from "../lib/share-addresses";
import "./settings-share-addresses.css";
import { confirmBox, Dialog } from "../components/Dialog";

type Draft = { name: string; label: string };
const dot = (state: AddressState) => (state === "working" ? "need-dot" : state === "unchecked" ? "dot offline" : "need-dot alert");

export function ShareAddressSettings() {
  const { s, d } = useStore();
  const [data, setData] = useState<ShareAddressList | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<string | null>(null); // the name being checked
  const [result, setResult] = useState<ShareCheckResult | null>(null); // the last check of a new name
  const [addErr, setAddErr] = useState(""); // a check that couldn't run at all

  const load = useCallback(async () => {
    try { setData(await api<ShareAddressList>("/os/api/share-addresses")); setErr(null); }
    catch (e: any) { setErr(e.message); }
  }, []);
  useEffect(() => { void load(); }, [load, s.demo]);

  async function check(name: string, label: string, adding: boolean) {
    setBusy(name);
    if (adding) { setResult(null); setAddErr(""); }
    try {
      const r = await post<ShareCheckResult>("/os/api/share-addresses/check", { name, label });
      setData(r);
      if (adding) {
        setResult(r);
        if (r.state === "working") { setDraft(null); toast(d, r.message); }
      } else toast(d, r.state === "working" ? `${name}: working.` : `${name}: ${r.message}`, r.state !== "working");
    } catch (e: any) { if (adding) setAddErr(e.message); else toast(d, e.message, true); } // (in the dialog: a toast would sit behind it)
    finally { setBusy(null); }
  }
  async function remove(a: ShareAddress) {
    if (!(await confirmBox({ title: `Remove ${a.host}?`, body: removeWords(a, data?.addresses ?? []).replace(/^Remove [^?]+\?\s*/, ""), yes: "Remove", danger: true }))) return;
    try { setData(await api<ShareAddressList>(`/os/api/share-addresses/${encodeURIComponent(a.host)}`, { method: "DELETE" })); toast(d, `${a.host} is off the list.`); }
    catch (e: any) { toast(d, e.message, true); }
  }

  if (err && !data) return <div className="banner alert" role="alert"><span className="grow">{err}</span><Button size="sm" onClick={() => void load()}>Try again</Button></div>;
  if (!data) return <Loading />;
  const full = data.addresses.length >= data.max;
  return (
    <div className="set-stack sa-set">
      <RowGroup title="Addresses" help="The web addresses people open your share links on, and other OSes connect to. Each one is an edge server in front of this OS. Each project picks one in its Share window."
        right={!full && <Button size="sm" onClick={() => { setDraft({ name: "", label: "" }); setResult(null); setAddErr(""); }}>Add an address</Button>}>
        <p className="set-say">An address lets through share links and the project bridge, and nothing else. Your sign-in and the rest of the OS stay on your own network.</p>
        {data.addresses.map((a) => (
          <Row key={a.host} className="sa-card" label={<><span className={dot(a.status.state)} aria-hidden /> {a.label}</>}
            state={<><span className="sa-host">{a.host}</span> · <span className={a.status.state === "working" || a.status.state === "unchecked" ? undefined : "set-err"}>{STATE_WORDS[a.status.state]}</span>{a.status.at && ` · ${ago(a.status.at)}`}
              {a.status.why && <><br />{a.status.why}</>}
              {has("projectAi") && a.status.ai !== undefined && usableState(a.status.state) && <><br />{a.status.ai ? "ChatGPT and Claude can open a shared project here." : "ChatGPT and Claude can’t open a shared project here yet. Whoever runs its server has to let them through; the steps are in the setup guide."}</>}
              {!usableState(a.status.state) && <><br />New links and connect codes don’t use it until it passes a check. Links already sent keep working.</>}
              {!a.onlySharing && <><br />This is also one of the OS’s own names, so the OS answers everything on it, sign-in included. The edge server is the only guard: it must pass only share links and the project bridge.</>}</>}
            hint={a.setup ? "Set up with the OS." : undefined}>
            {busy === a.host ? <span className="set-mark" role="status">Checking…</span> : a.default && <span className="set-mark">Default</span>}
            <Menu label={`More for ${a.host}`} kind="ghost" align="end" disabled={!!busy} items={[
              { label: "Check again", icon: <RefreshCw size={14} />, onClick: () => void check(a.host, "", false) },
              ...(!a.setup ? ["sep" as const, { label: "Remove…", icon: <Trash2 size={14} />, danger: true, onClick: () => void remove(a) }] : []),
            ]} />
          </Row>
        ))}
        {!data.addresses.length && <EmptyLine>No web address for sharing yet. Share links and connect codes use the address you have this OS open on, which only works on your own network.</EmptyLine>}
        {full && <p className="set-say">{`That's ${data.max}, the most this OS keeps. Remove one to add another.`}</p>}
      </RowGroup>
      {draft && <AddForm draft={draft} set={(next) => { setAddErr(""); setDraft(next); }} data={data} busy={!!busy} result={result} err={addErr}
        onCheck={() => { const name = readShareName(draft.name); if (name) void check(name, draft.label, true); }}
        onCancel={() => { setDraft(null); setResult(null); }} />}
    </div>
  );
}

function AddForm({ draft, set, data, busy, result, err, onCheck, onCancel }: {
  draft: Draft; set: (d: Draft) => void; data: ShareAddressList; busy: boolean; result: ShareCheckResult | null; err: string; onCheck: () => void; onCancel: () => void;
}) {
  const name = readShareName(draft.name);
  const typed = draft.name.trim().length > 0;
  const failed = result && result.state !== "working" && result.host === name ? result : null;
  return (
    <Dialog title="Add an Address" size="wide" busy={busy} onClose={onCancel} footer={<>
      <Button kind="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>
      <Button kind="primary" disabled={!name || busy} onClick={() => { if (name && !busy) onCheck(); }}>{busy ? "Checking… this can take half a minute" : "Check it"}</Button>
    </>}>
      <form className="set-form sa-form" aria-label="Add an address" onSubmit={(e) => { e.preventDefault(); if (name && !busy) onCheck(); }}>
        <div className="set-form-2">
          <Field label="Address" error={typed && !name ? "Type just the name, like projects.example.com: no https://, no slashes, no port, no IP address." : undefined}>
            <input className="input" data-autofocus value={draft.name} onChange={(e) => set({ ...draft, name: e.target.value })} placeholder="projects.example.com"
              spellCheck={false} autoCapitalize="off" autoCorrect="off" inputMode="url" maxLength={253} />
          </Field>
          <Field label="Label" hint="What the Share window calls it.">
            <input className="input" value={draft.label} onChange={(e) => set({ ...draft, label: e.target.value })} placeholder="Harbor Light" maxLength={SHARE_LABEL_MAX} />
          </Field>
        </div>
        {name && <Steps name={name} data={data} />}
        {failed && <div className="banner alert sa-failed" role="status"><span><strong>{STATE_WORDS[failed.state]}.</strong> {failed.message} Nothing was saved.
          {!!failed.checked?.length && <> What did work: {failed.checked.join(" ")}</>}</span></div>}
        <FormError>{err}</FormError>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

/** The two ways an address is set up, with this name filled in. */
function Steps({ name, data }: { name: string; data: ShareAddressList }) {
  const [guide, setGuide] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [guideErr, setGuideErr] = useState("");
  const edge = data.edge;
  async function showGuide() {
    setOpen(!open);
    if (guide || open) return;
    setGuideErr("");
    try { setGuide((await api<{ markdown: string }>("/os/api/share-addresses/guide")).markdown); }
    catch (e: any) { setGuideErr(e.message); }
  }
  return (
    <div className="sa-steps">
      <div className="sa-step">
        <div className="set-label">Point it at an edge server someone runs for you</div>
        {edge ? <>
          <p className="set-hint">Where your domain is registered, add this DNS record:</p>
          <table className="sa-record">
            <thead><tr><th>Name</th><th>Type</th><th>Points to</th></tr></thead>
            <tbody><tr><td className="code">{name}</td><td className="code">{edge.record}</td><td className="code">{edge.target}</td></tr></tbody>
          </table>
          <p className="set-hint">Then ask {edge.name ? `whoever runs ${edge.name}` : "whoever runs that edge server"} to add {name} on their side. DNS can take a few minutes to an hour.</p>
        </> : <p className="set-hint">Ask whoever runs the edge server what to point {name} at. Add that DNS record where your domain is registered, and they add {name} on their side.</p>}
      </div>
      <div className="sa-step">
        <div className="set-label">Or run your own edge server</div>
        <p className="set-hint">Put the bridge-only Caddy on a small server you run, with {name} in its settings, and point {name} at that server. It passes share links and the project bridge to this OS and turns everything else away.</p>
        <FoldButton quiet open={open} onToggle={() => void showGuide()} label="Setup guide" />
        {open && <div className="sa-guide">{guide ? <Markdown source={guide} /> : guideErr ? <span className="set-err" role="alert">{guideErr}</span> : <span className="muted">Loading…</span>}</div>}
      </div>
      <p className="set-hint">When it’s set up, press Check it. This OS calls itself through {name}, and saves it only when it comes back and nothing but sharing gets through.</p>
      <p className="set-hint">This check runs from this OS. If the name answers differently from outside, test a share link from your phone on cell data.</p>
    </div>
  );
}

