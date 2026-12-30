import { useEffect, useState } from "react";
import { EyeOff } from "lucide-react";
import { Dialog } from "../components/Dialog";
import { Button, Field, Loading, Switch } from "../components/ui";
import { api, post } from "../lib/api";
import type { ItemView } from "../lib/messages";
import { reloadMessages, said } from "../lib/messages-data";
import { toast, useStore } from "../lib/store";

const root = "/os/api/messages";
type Profile = { identity: string; handle?: string; name: string };
type Target = Profile | { id: string; name: string; handle?: string };
const reasons = [
  ["spam", "Spam"], ["harassment", "Harassment"], ["sexual", "Sexual content"], ["violence", "Violence"],
  ["child-safety", "Child safety"], ["impersonation", "Impersonation"], ["other", "Other"],
];

export function Covered({ item, id, after }: { item: ItemView; id: string; after: () => void }) {
  const [busy, setBusy] = useState(false);
  const { d } = useStore();
  async function show() {
    setBusy(true);
    try {
      await post(root + "/people/" + id + "/items/" + item.id + "/uncover");
      after();
    } catch (e) { toast(d, said(e, "Couldn’t show this message."), true); }
    finally { setBusy(false); }
  }
  return <div className="msg-item them" data-message-row={item.id}>
    <div className="msg-bubble msg-covered"><EyeOff size={16} aria-hidden />
      <span>{item.covered === "picture" ? "Pictures from this person" : "Offensive words"}</span>
      <Button kind="ghost" size="lg" disabled={busy} onClick={() => void show()}>Show</Button>
    </div>
  </div>;
}

export function SafetyDialog({ action, target, items, onClose, after }: {
  action: "block" | "report"; target: Target; items?: ItemView[]; onClose: () => void; after: () => void;
}) {
  const { d } = useStore();
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [block, setBlock] = useState(true);
  const [selected, select] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reference, setReference] = useState("");
  const reporting = action === "report";
  const texts = items?.filter(i => i.dir === "in" && i.kind === "text" && !i.removed && i.text).reverse() ?? [];
  const name = target.handle ? "@" + target.handle : target.name;
  const send = async () => {
    setBusy(true); setError("");
    try {
      const path = "id" in target ? "/people/" + target.id : "/network";
      const profile = "identity" in target ? { identity: target.identity, name: target.name, handle: target.handle } : {};
      const r = await post(root + path + "/" + action, {
        ...profile, ...(reporting && { reason, note, block, ...(items && { messages: selected }) }),
      });
      if (reporting) setReference(r.ref);
      else { toast(d, "You blocked " + name + "."); after(); onClose(); }
    } catch (e) { setError(said(e, "Couldn’t finish. Try again.")); }
    finally { setBusy(false); }
  };
  if (reference) {
    const done = () => { after(); onClose(); };
    return <Dialog title="Report Sent" onClose={done} footer={<Button size="lg" kind="primary" onClick={done}>Done</Button>}>
      <p className="msg-p">Your reference is <b>{reference}</b>. Include it if you write to us about this report.{block && " You also blocked " + name + "."}</p>
    </Dialog>;
  }
  return <Dialog title={(reporting ? "Report " : "Block ") + name} busy={busy} onClose={onClose}
    unsaved={!!note || !!selected.length} className="msg-safety"
    footer={leave => <>
      <Button size="lg" kind="ghost" onClick={leave} disabled={busy}>Cancel</Button>
      <Button size="lg" kind={reporting ? "primary" : "danger"} disabled={busy || (reporting && !reason)} onClick={() => void send()}>
        {reporting ? "Send report" : "Block"}
      </Button>
    </>}>
    <div className="msg-stack">
      {reporting ? <>
        <Field label="Reason">
          <select className="select" value={reason} disabled={busy} onChange={e => setReason(e.target.value)}>
            <option value="">Choose a reason</option>
            {reasons.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </Field>
        {!!texts.length && <Field group label="Include Messages (Optional)" hint="Choose up to 10 texts. Only the first 2,000 characters of each will be sent.">
          <div className="msg-evidence">{texts.map(i => {
            const checked = selected.includes(i.id);
            return <label className="list-row flush" key={i.id}>
              <input type="checkbox" checked={checked} disabled={busy || (!checked && selected.length >= 10)}
                onChange={() => select(checked ? selected.filter(id => id !== i.id) : [...selected, i.id])} />
              <span className="list-row-main">
                <span className="list-row-title">{i.covered ? "Covered message" : i.text!.slice(0, 2000)}</span>
                <span className="list-row-meta">{new Date(i.at).toLocaleString()}</span>
              </span>
            </label>;
          })}</div>
        </Field>}
        <Field label="Note (Optional)">
          <textarea rows={3} className="textarea" maxLength={1000} value={note} disabled={busy}
            onChange={e => setNote(e.target.value)} placeholder="What happened?" />
        </Field>
        <label className="msg-preference">Block them too <Switch label="Block them too" checked={block} onChange={setBlock} disabled={busy} /></label>
        <p className="msg-p">Your report goes to the people who run Baselyn Messages. It includes both account IDs, any usernames, the reason, the report time{note ? ", your note" : ""}{selected.length ? ` and the words and times of ${selected.length === 1 ? "the text" : "the " + selected.length + " texts"} you chose` : " and no messages"}. We won’t tell {name}.</p>
      </> : <p className="msg-p">This ends your connection and clears waiting messages. You keep your chat. They won’t be able to find you or send requests. We won’t tell them you blocked them.</p>}
      {error && <span className="msg-field-bad" role="alert">{error}</span>}
    </div>
  </Dialog>;
}

export function BlockedPeople({ onClose }: { onClose: () => void }) {
  const [people, setPeople] = useState<Profile[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const c = new AbortController();
    void api<{ people: Profile[] }>(root + "/network/blocked", { signal: c.signal }).then(r => setPeople(r.people),
      e => { if (!c.signal.aborted) setError(said(e, "Couldn’t load blocked people.")); });
    return () => c.abort();
  }, []);
  async function allow(identity: string) {
    setBusy(true); setError("");
    try {
      await post(root + "/network/unblock", { identity });
      setPeople(list => list?.filter(p => p.identity !== identity));
      reloadMessages(0);
    } catch (e) { setError(said(e, "Couldn’t unblock this person.")); }
    finally { setBusy(false); }
  }
  return <Dialog title="Blocked People" busy={busy} onClose={onClose}>
    {!people && !error && <Loading label="Loading blocked people…" />}
    {people && <p className="msg-p">{people.length ? "Unblocking lets someone ask to connect again. Your old connection stays closed." : "You haven’t blocked anyone."}</p>}
    {people?.map(p => <div className="list-row flush" key={p.identity}>
      <span className="list-row-main"><span className="list-row-title">{p.name}</span>
        {p.handle && <span className="list-row-meta">@{p.handle}</span>}</span>
      <Button size="lg" disabled={busy} onClick={() => void allow(p.identity)}>Unblock</Button>
    </div>)}
    {error && <p role="alert" className="msg-field-bad">{error}</p>}
  </Dialog>;
}

export function DeleteAccount({ handle, onClose, after }: { handle: string; onClose: () => void; after: () => void }) {
  const { d } = useStore();
  const [confirm, type] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function erase() {
    setBusy(true);
    try {
      const result = await post(root + "/network/delete", { confirm });
      toast(d, result.deletePending ? "Messages stopped. Your OS will finish deleting the account when the mailbox is back." : "Your Messages account was deleted.");
      reloadMessages(0); after();
    } catch (e) { setError(said(e, "Couldn’t delete the account.")); }
    finally { setBusy(false); }
  }
  return <Dialog title="Delete My Messages Account" busy={busy} onClose={onClose} footer={<>
    <Button size="lg" kind="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
    <Button size="lg" kind="danger" disabled={busy || confirm !== handle} onClick={() => void erase()}>Delete account</Button>
  </>}>
    <div className="msg-stack">
      <p className="msg-p">This deletes your Messages account, username, profile, connections and waiting messages. Nobody can use your username for 90 days.</p>
      <p className="msg-p">You keep your copy of your chats. Other people keep what they already received. Unopened locked notes on your OS will be cleared.</p>
      <Field label={`Type ${handle} to confirm`}>
        <input className="input" autoCapitalize="none" autoComplete="off" spellCheck={false} disabled={busy} value={confirm} onChange={e => type(e.target.value)} />
      </Field>
      {error && <span className="msg-field-bad" role="alert">{error}</span>}
    </div>
  </Dialog>;
}
