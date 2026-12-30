// What this video still needs: real tasks, each with an owner, a status and (when it exists) the actual file.
import { useState } from "react";
import { ArrowUpRight, ListChecks, MoreHorizontal, Paperclip, Plus, X } from "lucide-react";
import { patch, post, type Need, type ProjectDetail } from "../../lib/api";
import { toast, useStore } from "../../lib/store";
import { useData } from "../../lib/data";
import { excerpt } from "../../lib/script-text";
import { openMenuFrom, type MenuItem } from "../../components/ContextMenu";
import { AssetPicker, AssetThumb, PopButton, who } from "./common";
import { Button, EmptyLine, Field, IconButton, Sec } from "../../components/ui";
import { Dialog } from "../../components/Dialog";

const USUAL = ["a-roll", "b-roll", "screen", "captions", "thumbnail", "music"];

export function NeedsTab({ detail, changed, goToNote }: { detail: ProjectDetail; changed: () => void; goToNote: (commentId: string) => void }) {
  const { d } = useStore();
  const { content } = useData();
  const kinds = content?.needKinds ?? [];
  const owners = content?.owners ?? ["bruce"];
  const pid = detail.project.id;
  const [kind, setKind] = useState("b-roll");
  const [label, setLabel] = useState("");
  const [owner, setOwner] = useState("bruce");
  const [showDone, setShowDone] = useState(false);
  const [picking, setPicking] = useState<Need | null>(null);

  const add = async (body: any) => { try { await post(`/os/api/content/${pid}/needs`, body); changed(); } catch (e: any) { toast(d, e.message, true); } };
  const upd = async (n: Need, body: any) => { try { await patch(`/os/api/content/${pid}/needs/${n.id}`, body); changed(); } catch (e: any) { toast(d, e.message, true); } };
  const open = detail.needs.filter((n) => n.status === "todo" || n.status === "doing");
  const closed = detail.needs.filter((n) => n.status === "done" || n.status === "dropped");
  const missingUsual = USUAL.filter((k) => !detail.needs.some((n) => n.kind === k));
  const kindLabel = (k: string) => kinds.find((x) => x.id === k)?.label ?? k;
  const submit = () => { add({ kind, label, owner }); setLabel(""); };

  const noteOf = (n: Need) => (n.commentId ? detail.comments.find((c) => c.id === n.commentId) : undefined);
  // its kind and its owner are each a second menu off the same button
  const more = (n: Need, el: HTMLElement): MenuItem[] => {
    const note = noteOf(n), then = (items: MenuItem[], title: string) => () => { setTimeout(() => openMenuFrom(el, items, title, "end")); };
    return [
      { label: n.asset ? "Change the file…" : "Link a file…", icon: <Paperclip size={13} />, onClick: () => setPicking(n) },
      ...(n.asset ? [{ label: "Take the file off", icon: <X size={13} />, onClick: () => { upd(n, { assetId: null }); } }] : []),
      ...(note ? [{ label: "Show its note in the script", icon: <ArrowUpRight size={13} />, onClick: () => goToNote(note.id) }] : []),
      "sep",
      { label: "Change what kind it is…", hint: kindLabel(n.kind), onClick: then(kinds.map((k) => ({ label: k.label, on: k.id === n.kind, onClick: () => { upd(n, { kind: k.id }); } })), "Kind") },
      { label: "Give it to someone…", hint: who(n.owner), onClick: then(owners.map((o) => ({ label: who(o), on: o === n.owner, onClick: () => { upd(n, { owner: o }); } })), "Who does it") },
    ];
  };

  const row = (n: Need) => {
    const note = noteOf(n);
    return (
      <div key={n.id} className={`list-row need-row ${n.status}`}>
        <span className="list-row-main">
          <input className="input bare" defaultValue={n.label} onBlur={(e) => e.target.value !== n.label && upd(n, { label: e.target.value })} aria-label="What's needed" />
          <span className="list-row-meta" title={note ? `From the note on “${excerpt(note.quote, 80)}”` : undefined}>{[kindLabel(n.kind), who(n.owner), n.suggestedBy && `suggested by ${who(n.suggestedBy)}`].filter(Boolean).join(" · ")}</span>
        </span>
        {n.asset && <span className="vid-thumb" title={n.asset.name}><AssetThumb a={n.asset} w={200} /></span>}
        <select className="select" value={n.status} onChange={(e) => upd(n, { status: e.target.value })} aria-label="Status">
          <option value="todo">To do</option><option value="doing">Doing</option><option value="done">Done</option><option value="dropped">Dropped</option>
        </select>
        <span className="row-acts"><IconButton label="More" aria-haspopup="menu" icon={<MoreHorizontal size={14} />} onClick={(e) => openMenuFrom(e.currentTarget, more(n, e.currentTarget), n.label || kindLabel(n.kind), "end")} /></span>
      </div>
    );
  };

  return (
    <div className="needs-tab">
      <div className="find-bar">
        <input className="input" aria-label="What's needed" placeholder="Close-up of the server rack, 5 seconds" value={label} onChange={(e) => setLabel(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") submit(); }} />
        <PopButton text={`${kindLabel(kind)} · ${who(owner)}`} label="Kind and who does it">
          <Field label="Kind"><select className="select" value={kind} onChange={(e) => setKind(e.target.value)}>{kinds.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}</select></Field>
          <Field label="Who does it"><select className="select" value={owner} onChange={(e) => setOwner(e.target.value)}>{owners.map((o) => <option key={o} value={o}>{who(o)}</option>)}</select></Field>
        </PopButton>
        <Button kind="primary" icon={<Plus size={13} />} onClick={submit}>Add</Button>
      </div>
      {open.length ? <div className="panel">{open.map(row)}</div>
        : <EmptyLine>Nothing open. Add what this video still needs, or press “Make a need” on a note in the script.</EmptyLine>}
      {missingUsual.length > 0 && (
        <Button kind="ghost" className="usual" icon={<ListChecks size={13} />} onClick={async () => { for (const k of missingUsual) await post(`/os/api/content/${pid}/needs`, { kind: k, label: kindLabel(k) }).catch(() => {}); changed(); }}>
          Add the usual: {missingUsual.map(kindLabel).join(", ")}</Button>
      )}
      {closed.length > 0 && <section>
        <Sec label={`Done or Dropped · ${closed.length}`} open={showDone} onToggle={setShowDone} />
        {showDone && <div className="panel">{closed.map(row)}</div>}
      </section>}
      {picking && <Dialog title="Link a File" onClose={() => setPicking(null)}>
        <AssetPicker projectId={pid} assets={detail.assets} chosen={picking.assetId ? [picking.assetId] : []} onToggle={(a) => { upd(picking, { assetId: a.id }); setPicking(null); }} />
      </Dialog>}
    </div>
  );
}
