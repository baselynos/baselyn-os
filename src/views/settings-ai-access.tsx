// Settings -> AI access (server/ai-access.ts, server/mcp-http.ts, server/mcp-oauth.ts):
// Manage scoped AI connections for ChatGPT, Grok, Claude, and custom MCP workflows — works even when Crew/Hermes is
// turned off. Each connection gets only the exact areas you pick (e.g. Finance only, Projects & Memory, never Family
// unless you turn it on).
import { useCallback, useEffect, useState } from "react";
import { BookOpen, Copy, Pause, Pencil, Play, RefreshCw, Trash2 } from "lucide-react";
import { Dialog, useConfirm } from "../components/Dialog";
import { api, post } from "../lib/api";
import { ago } from "../lib/format";
import { toast, useStore } from "../lib/store";
import { Button, copyText as copyToClipboard, EmptyLine, Field, FoldButton, Loading, Markdown, Menu, Seg } from "../components/ui";
import { Row, RowGroup } from "./settings-row";
import { FormError } from "./form-error";
import { AI_ACCESS_PRESETS, AI_SCOPES, type AiAccessListPayload, type AiAccessMode, type AiConnection, type AiScope } from "../lib/ai-scopes";
import "./settings-ai-access.css";

type Draft = { id?: string; name: string; scopes: AiScope[]; mode: AiAccessMode };
const blankDraft = (): Draft => ({ name: "", scopes: ["memory", "projects"], mode: "read" });

export function AiAccessSettings() {
  const { s, d } = useStore();
  const [data, setData] = useState<AiAccessListPayload | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [revealed, setRevealed] = useState<{ name: string; key: string } | null>(null);
  const [guide, setGuide] = useState<string | null>(null);
  const [busy, setBusy] = useState(false), [how, setHow] = useState(false);
  const [formErr, setFormErr] = useState(""); // (in the dialog: a toast would sit behind it)
  const confirm = useConfirm();

  async function copyText(val: string, okMsg: string) {
    if (await copyToClipboard(val)) toast(d, okMsg);
    else toast(d, "That couldn't be copied here. Select it and copy it instead.", true);
  }

  const load = useCallback(async () => {
    try {
      setData(await api<AiAccessListPayload>("/os/api/ai-access"));
      setErr(null);
    } catch (e: any) {
      setErr(e.message);
    }
  }, []);

  useEffect(() => { void load(); }, [load, s.demo]);

  function openDraft(next: Draft | null) { setFormErr(""); setDraft(next); }

  function toggleScope(scope: AiScope) {
    if (!draft) return;
    setFormErr("");
    const has = draft.scopes.includes(scope);
    setDraft({ ...draft, scopes: has ? draft.scopes.filter((x) => x !== scope) : [...draft.scopes, scope] });
  }

  async function saveDraft() {
    if (!draft) return;
    if (!draft.name.trim()) return setFormErr("Give this AI connection a name.");
    if (!draft.scopes.length) return setFormErr("Pick at least one area.");
    setBusy(true);
    setFormErr("");
    try {
      if (draft.id) {
        await api(`/os/api/ai-access/${encodeURIComponent(draft.id)}`, { method: "PATCH", json: { name: draft.name.trim(), scopes: draft.scopes, mode: draft.mode } });
        toast(d, `Updated ${draft.name.trim()}.`);
      } else {
        const created = await post<{ connection: AiConnection; key: string | null }>("/os/api/ai-access", { name: draft.name.trim(), scopes: draft.scopes, mode: draft.mode });
        if (created.key) setRevealed({ name: created.connection.name, key: created.key });
        toast(d, `${created.connection.name} is ready.`);
      }
      openDraft(null);
      await load();
    } catch (e: any) {
      setFormErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function toggleEnabled(c: AiConnection) {
    try {
      await api(`/os/api/ai-access/${encodeURIComponent(c.id)}`, { method: "PATCH", json: { enabled: !c.enabled } });
      await load();
      toast(d, c.enabled ? `${c.name} is paused.` : `${c.name} is active again.`);
    } catch (e: any) { toast(d, e.message, true); }
  }

  async function rotate(c: AiConnection) {
    if (!(await confirm({ title: `Make a new key for ${c.name}?`, body: "Its old key stops working at once.", yes: "Make a new key" }))) return;
    try {
      const r = await post<{ connection: AiConnection; key: string }>(`/os/api/ai-access/${encodeURIComponent(c.id)}/rotate`, {});
      setRevealed({ name: r.connection.name, key: r.key });
      await load();
      toast(d, `New key created for ${c.name}.`);
    } catch (e: any) { toast(d, e.message, true); }
  }

  async function remove(c: AiConnection) {
    if (!(await confirm({ title: `Remove ${c.name}?`, body: "Its key and any ChatGPT or Claude sign-ins that use it stop working at once.", yes: "Remove", danger: true }))) return;
    try {
      await api(`/os/api/ai-access/${encodeURIComponent(c.id)}`, { method: "DELETE" });
      await load();
      toast(d, `${c.name} was removed.`);
    } catch (e: any) { toast(d, e.message, true); }
  }

  async function openGuide() {
    if (guide !== null) { setGuide(null); return; }
    try {
      const r = await api<{ markdown: string }>("/os/api/ai-access/guide");
      setGuide(r.markdown);
    } catch (e: any) { toast(d, e.message, true); }
  }

  if (err && !data) return <div className="banner alert" role="alert"><span className="grow">{err}</span><Button size="sm" onClick={() => void load()}>Try again</Button></div>;
  if (!data) return <Loading />;

  const scopes = data.scopes ?? AI_SCOPES;
  const presets = data.presets ?? AI_ACCESS_PRESETS;
  const scopeLabel = (id: AiScope) => scopes.find((x) => x.id === id)?.label ?? id;

  return (
    <div className="set-stack">
      {revealed && (
        <RowGroup title={`One-Time Key for ${revealed.name}`} right={<Button size="sm" kind="ghost" onClick={() => setRevealed(null)}>Dismiss</Button>}>
          <div className="set-block">
            <div className="set-hint">Copy this key now. For security, it will not be shown again.</div>
            <div className="set-copy"><code className="code">{revealed.key}</code><Button kind="primary" onClick={() => void copyText(revealed.key, "Access key copied.")} icon={<Copy size={14} />}>Copy</Button></div>
          </div>
        </RowGroup>
      )}

      <RowGroup title="Connections" help="Connect ChatGPT, Grok, Claude or any MCP client directly to this OS, even without Hermes or Crew."
        right={<Button size="sm" disabled={data.connections.length >= data.max} onClick={() => openDraft(blankDraft())}>Add AI connection</Button>}>
        <p className="set-say">Each connection sees only the areas you pick for it, and never Family unless you turn it on.</p>
        {data.connections.length === 0 && <EmptyLine>No AI connections yet. Add one to give an AI only the areas you pick (Finance only, or Projects and Memory).</EmptyLine>}
        {data.connections.map((c) => (
          <Row key={c.id} className={c.enabled ? undefined : "is-off"} label={c.name}
            state={<>{c.scopes.map((sc, i) => <span key={sc} className={sc === "family" ? "set-err" : undefined}>{i ? ", " : ""}{scopeLabel(sc)}</span>)} · {c.mode === "read" ? "read only" : "read and add"} · {c.lastUsedAt ? `last used ${ago(c.lastUsedAt)}` : "never used yet"}</>}
            hint={`Made ${ago(c.createdAt)}.${c.oauthClients > 0 ? ` ${c.oauthClients} signed-in app${c.oauthClients > 1 ? "s use" : " uses"} it.` : ""}`}>
            {!c.enabled && <span className="set-mark alert">Paused</span>}
            <Menu label={`More for ${c.name}`} kind="ghost" align="end" disabled={s.demo} items={[
              { label: "Change what it can see", icon: <Pencil size={14} />, onClick: () => openDraft({ id: c.id, name: c.name, scopes: [...c.scopes], mode: c.mode }) },
              { label: "Make a new key…", note: "Its old key stops working at once", icon: <RefreshCw size={14} />, onClick: () => void rotate(c) },
              { label: c.enabled ? "Pause" : "Resume", icon: c.enabled ? <Pause size={14} /> : <Play size={14} />, onClick: () => void toggleEnabled(c) }, "sep",
              { label: "Remove…", icon: <Trash2 size={14} />, danger: true, onClick: () => void remove(c) },
            ]} />
          </Row>
        ))}
      </RowGroup>

      <RowGroup title="How to Connect">
        <Row label="Remote MCP address" hint={data.publicMcpUrl ? "ChatGPT, Grok and Claude can connect over HTTPS using only this scoped address." : undefined}
          state={<><span className="code aia-url">{data.mcpUrl}</span>{!data.publicMcpUrl && <><br />This address only works on your own network. For cloud apps like ChatGPT or Grok, set mcp.publicUrl with the bridge guide.</>}</>}>
          <Button onClick={() => void copyText(data.mcpUrl, "MCP address copied.")} icon={<Copy size={14} />}>Copy</Button>
          <Menu label="More for the address" kind="ghost" align="end" items={[{ label: "Public HTTPS bridge guide", icon: <BookOpen size={14} />, onClick: () => void openGuide() }]} />
        </Row>
        <div className="set-block">
          <FoldButton quiet open={how} onToggle={() => setHow(!how)} label="Steps for Grok, ChatGPT and Claude" />
          {how && <div className="aia-how">
            <p><b>Grok or Grok Bot.</b> Open <code>grok.com/connectors</code> (or <em>Connect apps → Add a custom connector</em>), choose <b>Remote HTTPS</b>, paste the Remote MCP address, and add the Bearer key you made here.</p>
            <p><b>ChatGPT.</b> Add a custom MCP connector with the Remote MCP address. ChatGPT opens your OS's approval screen so you can pick the exact areas to allow.</p>
            <p><b>Claude.ai, web and mobile.</b> Go to <em>Settings → Connectors → Add custom connector</em>, paste the Remote MCP address, and approve the areas on your OS's consent screen.</p>
          </div>}
        </div>
      </RowGroup>

      {guide !== null && <Dialog title="Public HTTPS Bridge Guide" size="wide" onClose={() => setGuide(null)}><Markdown source={guide} /></Dialog>}

      {draft && (
        <Dialog title={draft.id ? `Change ${draft.name}` : "New AI Connection"} busy={busy} onClose={() => openDraft(null)} footer={<>
          <Button kind="ghost" disabled={busy} onClick={() => openDraft(null)}>Cancel</Button>
          <Button kind="primary" disabled={busy} onClick={() => void saveDraft()}>{busy ? "Saving…" : draft.id ? "Save changes" : "Create connection"}</Button>
        </>}>
          <div className="set-form">
            {!draft.id && <Menu text="Start from" label="Start from a preset" items={presets.map((p) => ({ label: p.label, note: p.hint, onClick: () => openDraft({ ...draft, name: draft.name || p.label.split(" (")[0], scopes: [...p.scopes], mode: p.mode }) }))} />}
            <Field label="Name">
              <input className="input" data-autofocus value={draft.name} onChange={(e) => openDraft({ ...draft, name: e.target.value })} maxLength={60} placeholder="Grok, ChatGPT Work…" />
            </Field>
            <Field group label="What it can do" hint={draft.mode === "read" ? "Can look things up, can't change anything." : "Can save notes, tasks or drafts in the checked areas. Never deletes."}>
              <Seg label="What it can do" value={draft.mode} onChange={(mode) => setDraft({ ...draft, mode })}
                options={[{ id: "read", label: "Read only" }, { id: "write", label: "Read & add" }]} />
            </Field>
            <Field group label="What it can see">
              <div className="set-form-2">
                {scopes.map((sc) => (
                  <label key={sc.id} className="set-tick">
                    <input type="checkbox" checked={draft.scopes.includes(sc.id)} onChange={() => toggleScope(sc.id)} />
                    <span>{sc.label}{sc.sensitive && <span className="set-err"> · private</span>}<small>{sc.description}</small></span>
                  </label>
                ))}
              </div>
            </Field>
            <FormError>{formErr}</FormError>
          </div>
        </Dialog>
      )}
    </div>
  );
}
