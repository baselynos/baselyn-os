// Share → Open in ChatGPT or Claude (server/project-ai.ts): the owner invites someone by name, sends them one message,
// and they open this one project in their own Claude or ChatGPT. Off unless the switch is on (projectAi).
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Copy, Plus } from "lucide-react";
import { Button, EmptyLine, FoldButton, IconButton, Sec, Seg } from "../components/ui";
import { useConfirm } from "../components/Dialog";
import { api, del, post } from "../lib/api";
import { ago } from "../lib/format";
import { AI_NAME_MAX, AI_PART_WORDS, AI_ROLE_WORDS, listWords, type AiInvite, type AiPart, type AiPerson, type ProjectAi } from "../lib/project-ai";
import type { BridgeRole } from "../lib/project-collab";
import type { Collab } from "./project-collab";

const dayWords = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
/** What each of someone's apps is up to, one line each: "Claude, used 5 min ago". */
const since = (iso: string) => (Date.now() - Date.parse(iso) < 60_000 ? "just now" : ago(iso));
const appLines = (person: AiPerson) => person.apps.map((a) => `${a.app}, ${a.lastUsedAt ? `used ${since(a.lastUsedAt)}` : `connected ${since(a.at)}`}`);
/** The parts in the owner's words (the shared list speaks to the guest). */
const partWords = (parts: AiPart[]) => listWords(parts.map((part) => (part === "showWaiting" ? "what’s waiting on them" : AI_PART_WORDS[part])));

export function OpenInAi({ collab }: { collab: Collab }) {
  const [data, setData] = useState<ProjectAi | null>(null), [failed, setFailed] = useState(false);
  const [asking, setAsking] = useState(false), [fresh, setFresh] = useState<AiInvite | null>(null);
  const [name, setName] = useState(""), [role, setRole] = useState<BridgeRole>("viewer");
  const path = collab.base + "/ai";
  const [reading, setReading] = useState(false), messageId = useId(), revision = useRef(0);
  const load = useCallback(async () => {
    const mine = ++revision.current;
    try { const next = await api<ProjectAi>(path); if (mine === revision.current) { setData(next); setFailed(false); } } catch { if (mine === revision.current) setFailed(true); }
  }, [path]);
  // read again with the window's own data (every 30 s, on coming back, and when what's ticked under On the page changes)
  useEffect(() => { void load(); }, [load, collab.data]);

  async function send(change: () => Promise<AiInvite>, message: string) {
    const made = await collab.save(change, message, (current) => current);
    if (!made) return;
    revision.current++;
    setData(made); setFresh(made); setReading(false); setAsking(false); setName(""); setRole("viewer");
  }
  const invite = () => send(() => post<AiInvite>(path, { name, role, projectRef: collab.ref }), "Couldn’t make the invite.");
  const again = (person: AiPerson) => send(() => post<AiInvite>(`${path}/${person.id}/code`, { projectRef: collab.ref }), "Couldn’t make a new code.");
  async function remove(person: AiPerson) {
    const next = await collab.save(() => del<ProjectAi>(`${path}/${person.id}`), "Couldn’t remove them.", (current) => current);
    if (!next) return;
    revision.current++;
    setData(next);
    if (fresh?.person.id === person.id) setFresh(null);
  }

  const canInvite = !!data?.address && !asking && !fresh;
  return <section className="pc-bridge pc-ai">
    <Sec level={3} label="Open in ChatGPT or Claude" help={`${data?.parts.length ? `Right now their AI reads ${partWords(data.parts)}. ` : ""}Quotes and invoices never go. They need nothing from you but the message: no app, no account here. Claude works on every plan. ChatGPT takes an address like this on Business, Enterprise and Edu plans, on the web.`}
      right={canInvite && <Button size="sm" icon={<Plus size={13} />} onClick={() => setAsking(true)}>Invite Someone</Button>} />
    <p className="pc-say">Someone you invite opens this one project in their own AI and asks it what’s next. It sees nothing else on your OS.</p>
    {!data ? failed
      ? <div className="pc-form-actions"><p className="pc-say">Couldn’t load who’s connected.</p><Button kind="ghost" size="sm" onClick={() => void load()}>Try Again</Button></div>
      : <EmptyLine>Loading…</EmptyLine> : <>
      {data.why && <p className="pc-ai-care" role="note">{data.why}</p>}
      {data.warning && <p className="pc-ai-care" role="note">{data.warning}</p>}
      {data.people.length > 0 && <ul className="pc-list pc-key-list">
        {data.people.map((person) => <PersonRow key={person.id} person={person} busy={collab.busy} canCode={!!data.address} code={() => void again(person)} remove={() => void remove(person)} />)}
      </ul>}
      {!data.people.length && !data.why && !asking && !fresh && <EmptyLine>Nobody’s invited yet.</EmptyLine>}
      {asking && <form className="pc-key-form pc-key-form-bridge" onSubmit={(e) => { e.preventDefault(); void invite(); }}>
        <label className="field"><span className="label">Their name</span>
          <input className="input" required autoFocus autoComplete="off" maxLength={AI_NAME_MAX} placeholder="e.g. Robin" value={name} onChange={(e) => setName(e.target.value)} /></label>
        <div className="field"><span className="label">Their AI</span>
          <Seg label="What their AI can do" value={role} onChange={setRole} options={[{ id: "viewer", label: AI_ROLE_WORDS.viewer }, { id: "collaborator", label: AI_ROLE_WORDS.collaborator }]} /></div>
        <p className="pc-say pc-ai-line">{data.parts.length ? "Reads what’s ticked under On the page, never quotes or invoices." : "Reads only the project brief: nothing is ticked under On the page."}{" "}
          {role === "viewer" ? "Changes nothing." : "Adds and updates tasks, comments and answers."}</p>
        <div className="pc-form-actions pc-form-end"><Button kind="ghost" size="sm" onClick={() => setAsking(false)}>Cancel</Button>
          <Button kind="primary" size="sm" type="submit" disabled={collab.busy || !name.trim()}>Make Invite</Button></div>
      </form>}
      {fresh && <div className="pc-ai-fresh" role="status">
        <strong>{fresh.person.name}’s invite is ready</strong>
        <p className="pc-say">Send them this message. It has the address, their code and each step. The code shows only once, works once, and is good until {dayWords(fresh.person.codeUntil!)}.</p>
        <dl className="pc-ai-facts">
          <dt>Address</dt><dd><code className="code" title={fresh.address!}>{fresh.address}</code><IconButton label="Copy the address" icon={<Copy size={13} />} onClick={() => void collab.copy(fresh.address!, "Address copied.")} /></dd>
          <dt>Code</dt><dd><code className="code">{fresh.code}</code><IconButton label="Copy the code" icon={<Copy size={13} />} onClick={() => void collab.copy(fresh.code, "Code copied.")} /></dd>
        </dl>
        <div className="pc-fold"><FoldButton open={reading} onToggle={setReading} label="Read the message" controls={messageId} />
          {reading && <p id={messageId} className="pc-note">{fresh.message}</p>}</div>
        <div className="pc-form-actions">
          <Button kind="primary" size="sm" icon={<Copy size={13} />} onClick={() => void collab.copy(fresh.message, "Message copied.")}>Copy Message</Button>
          <Button kind="ghost" size="sm" onClick={() => setFresh(null)}>Done</Button>
        </div>
      </div>}
    </>}
  </section>;
}

function PersonRow({ person, busy, canCode, code, remove }: { person: AiPerson; busy: boolean; canCode: boolean; code: () => void; remove: () => void }) {
  const confirm = useConfirm();
  const waiting = person.codeUntil ? `Invite waiting, good until ${dayWords(person.codeUntil)}` : person.apps.length ? "" : "Invite ended. Make a new code.";
  return <li className="pc-key-row">
    <div className="pc-key-head">
      <div className="list-row-main"><span className="list-row-title">{person.name}</span>
        <span className="list-row-meta">{[AI_ROLE_WORDS[person.role], ...appLines(person), waiting].filter(Boolean).join(" · ")}</span></div>
      <span className="pc-key-acts">
        {canCode && <Button kind="ghost" size="sm" disabled={busy} aria-label={`Make a new code for ${person.name}`} onClick={async () => {
          if (person.codeUntil && !await confirm({ title: `Make ${person.name} a new code?`, body: "The code you sent before stops working. Apps they already connected stay connected.", yes: "Make New Code" })) return;
          code();
        }}>New Code</Button>}
        <Button kind="ghost" size="sm" danger disabled={busy} aria-label={`Remove ${person.name}`} onClick={async () => {
          if (await confirm({ title: `Remove ${person.name}?`, body: "Their AI loses this project right away. What they added stays.", yes: "Remove", danger: true })) remove();
        }}>Remove</Button>
      </span>
    </div>
  </li>;
}
