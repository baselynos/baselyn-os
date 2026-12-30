// Settings → Connect an AI (server/connectors.ts): AIs on an OpenAI-style chat address (OpenAI, OpenRouter, a company's
// own gateway, or Ollama on the owner's own network) that can sit in a room as members. The key is typed here once and
// kept on the server: it's never sent back, only "a key is saved", and it belongs to the address it was typed for: a
// new address (another host) needs the key for it typed again, or "needs no key" ticked, before it can be saved (the
// server takes the old key off either way). Every save runs a test (one short question), and the card says how it went
// in plain words; a test that couldn't run says so, with Test connection to try again. Owner only; in demo mode the samples come from src/lib/demo-api.ts and nothing
// is saved.
import { useCallback, useEffect, useState } from "react";
import { Pencil, PlugZap, Trash2 } from "lucide-react";
import { api, post } from "../lib/api";
import { ago } from "../lib/format";
import { toast, useStore } from "../lib/store";
import { ABSENT } from "../lib/instance";
import { confirmBox, Dialog } from "../components/Dialog";
import { Button, EmptyLine, Field, Loading, Menu } from "../components/ui";
import { Row, RowGroup } from "./settings-row";
import { FormError } from "./form-error";

export type Connector = {
  id: string; name: string; baseUrl: string; model: string; allowLocal: boolean; hasKey: boolean; createdAt: string; updatedAt: string;
  lastTest?: { at: string; ok: boolean; message: string; ms?: number; model?: string };
};
type Draft = { id?: string; name: string; baseUrl: string; model: string; key: string; removeKey: boolean; keyless: boolean; allowLocal: boolean };
type Saved = Connector & { keyDropped?: boolean; stale?: boolean };

// starting points: the address and a model name to change; none of them is a recommendation
const PRESETS: { label: string; name: string; baseUrl: string; model: string; local?: boolean; keyHint: string }[] = [
  { label: "OpenAI", name: "GPT", baseUrl: "https://api.openai.com/v1", model: "", keyHint: "An API key from platform.openai.com (it starts sk-)." },
  { label: "OpenRouter", name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "openrouter/auto", keyHint: "A key from openrouter.ai/keys." },
  { label: "Ollama on this computer", name: "Ollama", baseUrl: "http://127.0.0.1:11434/v1", model: "llama3.3", local: true, keyHint: "Ollama needs no key; leave it empty." },
];
const blank = (): Draft => ({ name: "", baseUrl: "", model: "", key: "", removeKey: false, keyless: false, allowLocal: false });
const host = (u: string) => { try { return new URL(u).host; } catch { return u; } };
// the site an address is on, read the way the server reads it (no scheme = https://)
const originOf = (u: string) => { const t = u.trim(); try { return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`).origin; } catch { return null; } };
/** The saved key was typed for another site than the draft's address: it won't go there. */
const movedOff = (draft: Draft, cur?: Connector) => !!cur?.hasKey && !!draft.baseUrl.trim() && originOf(draft.baseUrl) !== originOf(cur.baseUrl);

export function ConnectorSettings() {
  const { s, d } = useStore();
  const [list, setList] = useState<Connector[] | null>(null);
  const [max, setMax] = useState(12);
  const [err, setErr] = useState<string | null>(null);
  const [draft, setDraftOnly] = useState<Draft | null>(null);
  const [formErr, setFormErr] = useState(""); // (in the dialog: a toast would sit behind it; any change to the form clears it)
  const setDraft = (next: Draft | null) => { setFormErr(""); setDraftOnly(next); };
  const [busy, setBusy] = useState<string | null>(null); // "save" | <id> being tested
  const [roomsNow, setRoomsNow] = useState(false); // the server would show Rooms now, but this page loaded without it

  const load = useCallback(async () => {
    try { const r = await api<{ connectors: Connector[]; max: number }>("/os/api/connectors"); setList(r.connectors); setMax(r.max); setErr(null); }
    catch (e: any) { setErr(e.message); }
  }, []);
  useEffect(() => { void load(); }, [load, s.demo]);
  // one connected AI can be what brings Rooms onto this OS; the page knows what was there when it loaded, so ask the server
  const checkRooms = async () => {
    if (!ABSENT.includes("rooms") || s.demo) return;
    try { const f = await api<{ absent: string[] }>("/os/api/features"); setRoomsNow(!f.absent.includes("rooms")); } catch {}
  };

  const save = async () => {
    if (!draft) return;
    if (draft.allowLocal && !list?.find((c) => c.id === draft.id)?.allowLocal
      && !(await confirmBox({ title: "Let this AI live on your own network?", body: "Only tick this for something you run yourself, like Ollama on this computer or another one at home. The OS will then call that address with what's said in the rooms it's in.", yes: "Allow" }))) return;
    setBusy("save");
    setFormErr("");
    try {
      const body: Record<string, unknown> = { name: draft.name, baseUrl: draft.baseUrl, model: draft.model, allowLocal: draft.allowLocal };
      if (draft.key.trim()) body.key = draft.key.trim();
      else if (draft.removeKey || draft.keyless) body.removeKey = true;
      const saved = draft.id
        ? await api<Saved>(`/os/api/connectors/${draft.id}`, { method: "PATCH", json: body })
        : await post<Saved>("/os/api/connectors", body);
      setDraft(null);
      await load();
      if (saved.keyDropped) toast(d, `The saved key was for ${saved.name}'s old address, so it was taken off.`);
      setBusy(saved.id);
      await runTest(saved, true);
      await checkRooms();
    } catch (e: any) { setFormErr(e.message); }
    finally { setBusy(null); }
  };
  /** One test, said in plain words whatever happens: a test that couldn't run at all, and one whose AI was changed
   *  while it ran (its answer isn't kept), both say to press Test connection again. */
  const runTest = async (c: Connector, afterSave = false) => {
    try {
      const t = await post<Saved>(`/os/api/connectors/${c.id}/test`, {});
      if (t.stale) toast(d, `${t.name} was changed while it was being tested. Press Test connection to test it again.`, true);
      else if (t.lastTest?.ok) toast(d, afterSave ? `${t.name} is connected.` : `${t.name} answered.`);
      else toast(d, afterSave ? `${t.name} is saved, but the test didn't get an answer. The reason is beside it.` : `${t.name} didn't answer. The reason is beside it.`, true);
    } catch (e: any) {
      toast(d, `${afterSave ? `${c.name} is saved, but the test couldn't run` : `The test of ${c.name} couldn't run`}: ${e.message} Press Test connection to try again.`, true);
    }
    await load();
  };
  const test = async (c: Connector) => {
    setBusy(c.id);
    try { await runTest(c); } finally { setBusy(null); }
  };
  const remove = async (c: Connector) => {
    if (!(await confirmBox({ title: `Remove ${c.name}?`, body: "Its saved key goes with it. Rooms it's in keep what it already said, and it stops answering there.", yes: "Remove", danger: true }))) return;
    try { await api(`/os/api/connectors/${c.id}`, { method: "DELETE" }); toast(d, `${c.name} is removed.`); await load(); }
    catch (e: any) { toast(d, e.message, true); }
  };

  if (err && !list) return <div className="banner alert" role="alert"><span className="grow">{err}</span><Button size="sm" onClick={() => void load()}>Try again</Button></div>;
  if (!list) return <Loading />;
  return (
    <div className="set-stack conn-set">
      {roomsNow && (
        <div className="banner" role="status">
          <span className="grow">Rooms are ready now that you have two members. Reload to see them under Crew.</span>
          <Button size="sm" onClick={() => location.reload()}>Reload</Button>
        </div>
      )}
      <RowGroup title="Connected AIs" help="Another AI can sit in your rooms beside your agents: any service with an OpenAI-style chat address (OpenAI, OpenRouter, a company gateway), or Ollama running on your own network. Its key is kept on this OS and never shown again."
        right={list.length < max && <Button size="sm" className="conn-add" onClick={() => setDraft(blank())}>Connect an AI</Button>}>
        <p className="set-say">A connected AI is sent what's said in the rooms you add it to, and never sees your files or your agents' memory.</p>
        {list.map((c) => {
          const bad = !!c.lastTest && !c.lastTest.ok;
          return (
            <Row key={c.id} className="conn-card" label={<><span className={bad ? "need-dot alert" : c.lastTest ? "need-dot" : "dot offline"} aria-hidden /> {c.name}</>}
              state={<>{[c.model, host(c.baseUrl), c.allowLocal ? "your network" : "", c.hasKey ? "key saved" : ""].filter(Boolean).join(" · ")}
                {bad && <span className="set-err conn-test"><br />{c.lastTest!.message} · {ago(c.lastTest!.at)}</span>}</>}>
              {busy === c.id ? <span className="set-mark" role="status">Testing…</span> : c.lastTest?.ok ? <span className="set-mark" title={c.lastTest.message}>Answered {ago(c.lastTest.at)}</span> : <Button className="conn-btn" disabled={!!busy} onClick={() => void test(c)}>Test connection</Button>}
              <Menu className="conn-more" label={`More for ${c.name}`} kind="ghost" align="end" disabled={!!busy} items={[
                { label: "Test connection", icon: <PlugZap size={14} />, onClick: () => void test(c) },
                { label: "Edit", icon: <Pencil size={14} />, onClick: () => setDraft({ id: c.id, name: c.name, baseUrl: c.baseUrl, model: c.model, key: "", removeKey: false, keyless: false, allowLocal: c.allowLocal }) }, "sep",
                { label: "Remove…", icon: <Trash2 size={14} />, danger: true, onClick: () => void remove(c) },
              ]} />
            </Row>
          );
        })}
        {!list.length && <EmptyLine>No AI connected yet.</EmptyLine>}
        {list.length >= max && <p className="set-say">{`That's ${max}, the most this OS keeps. Remove one to connect another.`}</p>}
      </RowGroup>
      {draft && <ConnectorForm draft={draft} set={setDraft} cur={list.find((c) => c.id === draft.id)} busy={busy === "save"} err={formErr} onSave={() => void save()} onCancel={() => setDraft(null)} />}
    </div>
  );
}

function ConnectorForm({ draft, set, cur, busy, err, onSave, onCancel }: { draft: Draft; set: (d: Draft) => void; cur?: Connector; busy: boolean; err: string; onSave: () => void; onCancel: () => void }) {
  const f = (k: keyof Draft) => (e: React.ChangeEvent<HTMLInputElement>) => set({ ...draft, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });
  const preset = PRESETS.find((p) => p.baseUrl === draft.baseUrl);
  const moved = movedOff(draft, cur);
  // a new site: the key for it, or "needs no key", before it can be saved
  const ready = draft.name.trim() && draft.baseUrl.trim() && draft.model.trim() && (!moved || draft.key.trim() || draft.keyless);
  const go = () => { if (ready && !busy) onSave(); };
  return (
    <Dialog title={cur ? `Edit ${cur.name}` : "Connect an AI"} busy={busy} onClose={onCancel} footer={<>
      <Button kind="ghost" className="conn-btn" disabled={busy} onClick={onCancel}>Cancel</Button>
      <Button kind="primary" className="conn-btn" disabled={!ready || busy} onClick={go}>{busy ? "Saving…" : cur ? "Save and test" : "Connect and test"}</Button>
    </>}>
      <form className="set-form conn-form" onSubmit={(e) => { e.preventDefault(); go(); }} aria-label={cur ? `Edit ${cur.name}` : "Connect an AI"}>
        {!cur && <div className="conn-presets" role="group" aria-label="Start from">
          {PRESETS.map((p) => <Button key={p.label} size="sm" className="conn-preset" pressed={preset === p}
            onClick={() => set({ ...draft, name: draft.name || p.name, baseUrl: p.baseUrl, model: p.model || draft.model, allowLocal: !!p.local })}>{p.label}</Button>)}
        </div>}
        <div className="set-form-2">
          <Field className="conn-field" label="Name"><input className="input" value={draft.name} onChange={f("name")} placeholder="What rooms call it" maxLength={40} /></Field>
          <Field className="conn-field" label="Model"><input className="input" value={draft.model} onChange={f("model")} placeholder="The model name the service uses" spellCheck={false} autoCapitalize="off" /></Field>
        </div>
        <Field className="conn-field" label="Address"><input className="input" value={draft.baseUrl} onChange={f("baseUrl")} placeholder="https://…/v1" spellCheck={false} autoCapitalize="off" inputMode="url" /></Field>
        <Field className="conn-field" label={moved ? "Key for the new address" : cur?.hasKey ? "Key (one is saved; type a new one to replace it)" : "Key (optional)"} hint={preset?.keyHint ?? "Sent only to this address, as a bearer key. It's never shown again."}>
          <input className="input" type="password" autoComplete="off" value={draft.key} onChange={f("key")} placeholder={moved ? "The key for the new address" : cur?.hasKey ? "Leave empty to keep the saved key" : "Paste the key"} spellCheck={false} />
        </Field>
        {moved && (
          <div className="banner conn-moved" role="status">
            The address is on a new site now, so the saved key won't be sent there. Type the key for {host(originOf(draft.baseUrl) ?? draft.baseUrl)}, or tick that it needs none.
          </div>
        )}
        {moved
          ? <label className="set-tick conn-check"><input type="checkbox" checked={draft.keyless} onChange={f("keyless")} disabled={!!draft.key.trim()} /> This AI needs no key</label>
          : cur?.hasKey && <label className="set-tick conn-check"><input type="checkbox" checked={draft.removeKey} onChange={f("removeKey")} disabled={!!draft.key.trim()} /> Take the saved key off</label>}
        <label className="set-tick conn-check"><input type="checkbox" checked={draft.allowLocal} onChange={f("allowLocal")} /> <span>It runs on my own network<small>Ollama at home: allows plain http:// and home addresses</small></span></label>
        <FormError>{err}</FormError>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
