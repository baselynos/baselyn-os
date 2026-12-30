// Pings on a project (yours or a connected one): the Ping dialog, the Alerts choice and the "Also notify" pick on add forms.
// Shared by project-collab.tsx (the owner's own project) and connected-projects.tsx (a project on another person's OS).
import { useState, type ReactNode } from "react";
import { ExternalLink, Megaphone } from "lucide-react";
import { ago } from "../lib/format";
import {
  NOTIFY_MODE_LABELS, PING_MESSAGE_MAX, typedName,
  type PingRecipient, type ProjectNotifyMode, type ProjectPing,
} from "../lib/project-collab";
import type { MenuItem } from "../components/ContextMenu";
import { Modal } from "./project-collab";
import { Button, EmptyLine, Sec, Seg } from "../components/ui";

export type PingBody = { message: string; url?: string; to: "all" | "owner" | string[] };

/** The people someone may ping: never themselves (the owner on their own project, a connected OS's own key). */
const others = (recipients: PingRecipient[], owner: boolean) =>
  recipients.filter((r) => !r.self && !(owner && r.kind === "owner"));

/** "Notify" on an add form: routine (the default: nobody is pinged, and the change raises what each person's alert
 *  settings say), stay silent (nothing anywhere, All updates included), or a ping to everyone, the owner or one person.
 *  Its value goes in `notify`. */
export function NotifyPick({ recipients, owner, value, onChange }: {
  recipients: PingRecipient[]; owner: boolean; value: string; onChange: (value: string) => void;
}) {
  const people = others(recipients, owner).filter((r) => r.kind === "key");
  const ownerRow = owner ? null : recipients.find((r) => r.kind === "owner");
  return <label className="field pc-notify-pick"><span className="label">Notify</span>
    <select className="select" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Routine (follows alert settings)</option>
      <option value="quiet">Stay silent</option>
      {(people.length > 0 || ownerRow) && <option value="all">Everyone on the project</option>}
      {ownerRow && <option value="owner">{ownerRow.label} (owner)</option>}
      {people.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
    </select>
  </label>;
}
/** What a form sends for its NotifyPick (nothing for routine), and on your own project the lasting name of the project
 *  the page showed (`projectRef`: the server refuses the change when that folder isn't the one at this id any more). */
export const notifyField = (value: string, projectRef?: string) => ({ ...(value && { notify: value }), ...(projectRef && { projectRef }) });

const MODE_ORDER: ProjectNotifyMode[] = ["pings", "all", "off"];
/** This project's alerts on this OS (which updates reach the bell and phone): as Settings → Notifications says, or its
 *  own choice. A row in the project's ⋯ menu says which; pressed, it lists them. */
export const alertsWord = (value: ProjectNotifyMode | "default") => value === "default" ? "Default" : NOTIFY_MODE_LABELS[value];
export const alertItems = (value: ProjectNotifyMode | "default", pick: (mode: ProjectNotifyMode | "default") => void): MenuItem[] =>
  (["default", ...MODE_ORDER] as const).map((m) => ({ label: alertsWord(m), on: value === m, ...(m === "default" && { note: "As Settings says" }), onClick: () => { if (m !== value) pick(m); } }));

type Target = "all" | "owner" | "some";
/** Ping / Share an update: a short message to everyone, the owner, or some people, and the pings so far. `canSend`
 *  false (a view-only key, or an OS that takes no pings yet): the pings only, with `note` saying why. */
export function PingDialog({ pings, recipients, owner, ownerName, busy, send, close, canSend = true, note }: {
  pings: ProjectPing[]; recipients: PingRecipient[]; owner: boolean; ownerName: string; busy: boolean;
  send: (body: PingBody) => Promise<unknown>; close: () => void; canSend?: boolean; note?: ReactNode;
}) {
  const people = others(recipients, owner);
  const [target, setTarget] = useState<Target>(owner ? "all" : "owner");
  const [picked, setPicked] = useState<string[]>([]);
  const [message, setMessage] = useState(""), [url, setUrl] = useState("");
  const ready = message.trim() && (target !== "some" || picked.length > 0);
  async function submit() {
    const to = target === "some" ? picked : target;
    const sent = await send({ message: message.trim(), ...(url.trim() && { url: url.trim() }), to });
    if (sent !== undefined) { setMessage(""); setUrl(""); setPicked([]); }
  }
  const choices: { id: Target; label: string }[] = [{ id: "all", label: "Everyone" }, ...(owner ? [] : [{ id: "owner" as Target, label: `${ownerName} only` }]), ...(people.length ? [{ id: "some" as Target, label: "Some people" }] : [])];
  return <Modal label="Ping" icon={<Megaphone size={15} />} close={close} busy={busy}>
    {!canSend && note && <EmptyLine>{note}</EmptyLine>}
    {canSend && <form className="pc-log-form pc-ping-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <label className="field"><span className="label">Update</span>
        <textarea data-draft="" className="textarea" rows={3} required maxLength={PING_MESSAGE_MAX} placeholder="Finished the reminder email, take a look" value={message} onChange={(e) => setMessage(e.target.value)} /></label>
      <fieldset className="pc-ping-to">
        <legend className="label">Tell</legend>
        <Seg className="pc-filters" label="Tell" value={target} onChange={setTarget} options={choices} />
        {target === "some" && <div className="pc-ping-people">{people.map((r) => <label key={r.id} className="pc-check">
          <input type="checkbox" checked={picked.includes(r.id)} onChange={(e) => setPicked((now) => e.target.checked ? [...now, r.id] : now.filter((id) => id !== r.id))} />
          {r.label}{r.kind === "owner" && <span className="dim"> (owner)</span>}
        </label>)}</div>}
      </fieldset>
      <label className="field"><span className="label">Link <span className="dim">(optional)</span></span>
        <input className="input" type="url" maxLength={2048} placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} /></label>
      <div className="pc-form-actions pc-form-end"><span className="field-hint">It reaches their bell and phone right away.</span>
        <Button kind="primary" size="sm" type="submit" disabled={busy || !ready}>Send update</Button></div>
    </form>}
    {pings.length > 0 ? <section><Sec level={3} label="Recent Pings" />
      <ul className="pc-list">{pings.slice(0, 30).map((p) => <li key={p.id} className="list-row flush pc-feed-row">
        <div className="list-row-main">
          <p className="pc-note">{p.message}</p>
          <p className="pc-meta">{p.self ? "You" : p.via === "link" ? typedName(p.by) : p.by} to {p.toLabel} · {ago(p.createdAt)}</p>
          {p.url && <a className="pc-link-title" href={p.url} target="_blank" rel="noopener noreferrer">Open link <ExternalLink size={12} /></a>}
        </div>
      </li>)}</ul></section> : !canSend && <EmptyLine>No pings yet.</EmptyLine>}
  </Modal>;
}
