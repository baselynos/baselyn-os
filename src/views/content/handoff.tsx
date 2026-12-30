// Handing the video on: a clean teleprompter script, and a read-only link for the editor.
import { useMemo, useState } from "react";
import { Copy, Download, ExternalLink, Link2, MonitorPlay } from "lucide-react";
import { post, type ProjectDetail, type ShareRow } from "../../lib/api";
import { toast, useStore } from "../../lib/store";
import { ago } from "../../lib/format";
import { toPrompter, type PrompterMode } from "../../lib/script-text";
import { fmtBytes } from "../../lib/chunk-upload";
import { Button, EmptyLine, Field, Sec, Seg } from "../../components/ui";
import { confirmBox } from "../../components/Dialog";
import { AssetThumb, copy } from "./common";
import { Prompter } from "./prompter";

export function HandoffTab({ detail, changed, scriptText }: { detail: ProjectDetail; changed: () => void; scriptText: string }) {
  const { d } = useStore();
  const p = detail.project;
  const [mode, setMode] = useState<PrompterMode>("paragraphs");
  const prompter = useMemo(() => toPrompter(scriptText, mode), [scriptText, mode]);

  // editor link: default to everything attached to open notes or linked to needs
  const suggested = useMemo(() => new Set([
    ...detail.comments.filter((c) => c.status === "open").flatMap((c) => c.assets.map((a) => a.id)),
    ...detail.needs.filter((n) => n.status !== "dropped" && n.assetId).map((n) => n.assetId!),
  ]), [detail]);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(suggested));
  const [days, setDays] = useState(14);
  const [withNotes, setWithNotes] = useState(true);
  const [note, setNote] = useState("");
  const [fresh, setFresh] = useState<string | null>(null);
  const [rolling, setRolling] = useState(false);
  const total = detail.assets.filter((a) => picked.has(a.id)).reduce((t, a) => t + (a.size ?? 0), 0);

  const download = () => {
    const url = URL.createObjectURL(new Blob([prompter], { type: "text/plain;charset=utf-8" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: `${p.code} ${p.title} - prompter.txt`.replace(/[\\/:*?"<>|]/g, "") });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const create = async () => {
    try {
      const r = await post<{ share: ShareRow; path: string }>(`/os/api/content/${p.id}/shares`, { assetIds: [...picked], days, includeComments: withNotes, note });
      setFresh(location.origin + r.path);
      changed();
    } catch (e: any) { toast(d, e.message, true); }
  };
  const revoke = async (s: ShareRow) => {
    if (!await confirmBox({ title: "Turn this link off?", body: "Anyone using it will get “link turned off”.", yes: "Turn it off", danger: true })) return;
    try { await post(`/os/api/content/shares/${s.id}/revoke`); changed(); } catch (e: any) { toast(d, e.message, true); }
  };

  const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return (
    <div className="handoff">
      <Sec label="Teleprompter" help="The script as plain text, without its notes, links or formatting. Paste it into your prompter app, or open the one in here." right={
        <Seg label="Lines" value={mode} onChange={setMode} options={[{ id: "paragraphs", label: "Paragraphs" }, { id: "sentences", label: "Sentences" }]} />} />
      {prompter.trim() ? <>
        <pre className="prompter">{prompter}</pre>
        <div className="row-actions">
          <Button icon={<MonitorPlay size={13} />} onClick={() => setRolling(true)}>Open prompter</Button>
          <Button icon={<Copy size={13} />} onClick={() => void copy(prompter, "Prompter text copied").then((said) => toast(d, ...said))}>Copy</Button>
          <Button icon={<Download size={13} />} onClick={download}>Download</Button>
        </div>
      </> : <EmptyLine>No script yet.</EmptyLine>}
      {rolling && <Prompter text={prompter} onClose={() => setRolling(false)} />}

      <Sec label="Editor Link" help="It isn't on the public internet." />
      <p className="handoff-safe">Read-only, on your home network or Tailscale. It shows this video's script, {withNotes ? "its open notes, " : ""}and only the files ticked here. Nothing else.</p>
      {detail.assets.length ? <div className="panel share-files">
        {detail.assets.map((a) => (
          <label key={a.id} className="list-row">
            <input type="checkbox" checked={picked.has(a.id)} onChange={() => setPicked((s) => { const n = new Set(s); n.has(a.id) ? n.delete(a.id) : n.add(a.id); return n; })} />
            <span className="vid-thumb"><AssetThumb a={a} w={200} /></span>
            <span className="list-row-main"><span className="list-row-title">{a.name}</span><span className="list-row-meta">{fmtBytes(a.size)}{suggested.has(a.id) ? " · on a note" : ""}</span></span>
            {a.missing && <span className="need-state alert">Missing</span>}
          </label>
        ))}
      </div> : <EmptyLine>No files on this video yet. The link can still show the script.</EmptyLine>}
      <Field label="Note for the editor"><input className="input" placeholder="Cut to the beats in order, 8 to 10 minutes" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <div className="share-opts">
        <label className="pop-check"><input type="checkbox" checked={withNotes} onChange={(e) => setWithNotes(e.target.checked)} /> Include script notes</label>
        <label className="pop-check">Works for <select className="select" value={days} onChange={(e) => setDays(Number(e.target.value))}>{[1, 3, 7, 14, 30].map((n) => <option key={n} value={n}>{n} day{n > 1 ? "s" : ""}</option>)}</select></label>
        <Button kind="primary" icon={<Link2 size={13} />} onClick={create}>Create link · {picked.size} file{picked.size === 1 ? "" : "s"}{total ? ` · ${fmtBytes(total)}` : ""}</Button>
      </div>
      {fresh && (
        <div className="banner fresh-link">
          <span className="code">{fresh}</span>
          <Button size="sm" icon={<Copy size={12} />} onClick={() => void copy(fresh, "Link copied").then((said) => toast(d, ...said))}>Copy</Button>
          <a className="btn sm" href={fresh} target="_blank" rel="noreferrer"><ExternalLink size={12} /> Open</a>
          <span className="small">Shown once. If it's lost, make another.</span>
        </div>
      )}
      {detail.shares.length > 0 && <>
        <Sec label="Links Made" />
        <div className="panel">
          {detail.shares.map((s) => {
            const state = s.revokedAt ? "off" : Date.parse(s.expiresAt) < Date.now() ? "expired" : "live";
            return (
              <div key={s.id} className="list-row">
                <span className="list-row-main">
                  <span className="list-row-title">{s.note || `${s.assetIds.length} file${s.assetIds.length === 1 ? "" : "s"}${s.includeComments ? " and the notes" : ""}`}</span>
                  <span className="list-row-meta" title={`${s.assetIds.length} files${s.includeComments ? " and the script notes" : ""}. Made ${new Date(s.createdAt).toLocaleString()}.${s.lastAccessAt ? ` Last opened ${ago(s.lastAccessAt)}.` : ""}`}>Made {day(s.createdAt)} · {s.accessCount ? `opened ${s.accessCount === 1 ? "once" : `${s.accessCount} times`}` : "not opened yet"}</span>
                </span>
                {state === "live" && <span className="row-acts"><Button kind="ghost" size="sm" onClick={() => revoke(s)}>Turn off</Button></span>}
                <span className="need-state">{state === "live" ? `Until ${day(s.expiresAt)}` : state === "off" ? "Off" : "Expired"}</span>
              </div>
            );
          })}
        </div>
      </>}
    </div>
  );
}
