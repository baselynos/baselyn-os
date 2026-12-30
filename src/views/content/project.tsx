// One video: its name, its status and what's next, then its seven tabs. The rest of its plan is on Details.
import { useEffect, useState } from "react";
import { Archive, ArchiveRestore, Copy, FolderPlus, Link2, Trash2, Unlink } from "lucide-react";
import { del, post, put, projectTab, type Note, type Project, type ProjectDetail } from "../../lib/api";
import { toast, useStore } from "../../lib/store";
import { useData } from "../../lib/data";
import { ago } from "../../lib/format";
import { videoHasWords } from "../../lib/content-work";
import { Button, Empty, Loading, Menu, PageHead, Tabs } from "../../components/ui";
import { Dialog, useConfirm } from "../../components/Dialog";
import { FormError } from "../form-error";
import { copy, useProject } from "./common";
import { useProjectEdit } from "./project-edit";
import { FolderList } from "./folder-list";
import { ScriptEditor } from "./script-editor";
import { NeedsTab } from "./needs";
import { MediaTab } from "./media";
import { DetailsTab } from "./details";
import { HandoffTab } from "./handoff";
import { TalkTab } from "./talk";
import { SlidesTab } from "./slides";
import "./content.css";

type TabId = "script" | "talk" | "slides" | "needs" | "media" | "details" | "handoff";

export function ProjectTab({ id }: { id: string }) {
  const { d } = useStore();
  const { reloadProjects } = useData();
  const { data, error, reload, setData } = useProject(id);
  const [tab, setTab] = useState<TabId>(() => (sessionStorage.getItem(`bwos.ptab.${id}`) as TabId) || "script");
  const [focusNote, setFocusNote] = useState<string | null>(null);
  useEffect(() => { try { sessionStorage.setItem(`bwos.ptab.${id}`, tab); } catch {} }, [tab]);

  if (!data) return error ? <div className="page"><Empty title="Project not found">{error}</Empty></div> : <div className="page"><Loading label="Opening the project…" /></div>;
  const p = data.project;
  const onComments = (comments: Note[]) => setData((cur) => (cur ? { ...cur, comments } : cur));
  const afterChange = (next?: Partial<ProjectDetail>) => { if (next) setData((cur) => (cur ? { ...cur, ...next } : cur)); reload(); reloadProjects(); };
  const makeNeed = async (c: Note) => {
    const a = c.assets[0];
    const kind = a?.kind === "image" ? "screenshot" : /screen/i.test(c.body) ? "screen" : /a-roll|talking head|camera/i.test(c.body) ? "a-roll" : /slide/i.test(c.body) ? "slides" : "b-roll";
    try {
      await post(`/os/api/content/${p.id}/needs`, { kind, label: c.body.slice(0, 200) || `For “${c.quote.slice(0, 60)}”`, commentId: c.id, assetId: a?.id });
      toast(d, "Added to Needs");
      reload(); reloadProjects();
    } catch (e: any) { toast(d, e.message, true); }
  };
  const open = data.comments.filter((c) => c.status === "open").length;
  const needsOpen = data.needs.filter((n) => n.status === "todo" || n.status === "doing").length;

  return (
    <div className="page project">
      <Header key={p.id} p={p} detail={data} onSaved={(np) => { setData((cur) => (cur ? { ...cur, project: np } : cur)); reloadProjects(); d({ type: "open", tab: projectTab(np) }); }} reload={() => { reload(); reloadProjects(); }} toDetails={() => setTab("details")} />
      <Tabs label="Project tools" value={tab} onChange={setTab} items={[
        { id: "script", label: "Script", count: open, countLabel: `${open} open notes` }, { id: "talk", label: "Talk It Out" }, { id: "slides", label: "Slides" },
        { id: "needs", label: "Needs", count: needsOpen, countLabel: `${needsOpen} still needed` }, { id: "media", label: "Media" },
        { id: "details", label: "Details" }, { id: "handoff", label: "Handoff" },
      ]} />
      {tab === "script" && (
        data.script ? (
          <ScriptEditor detail={data} onComments={onComments} reload={reload} focusId={focusNote} onFocused={() => setFocusNote(null)} onMakeNeed={makeNeed} />
        ) : (
          <div className="banner">{data.scriptError ?? "The script is kept in this video's folder. Create or link one above to start writing."}</div>
        )
      )}
      {tab === "talk" && <TalkTab detail={data} changed={afterChange} />}
      {tab === "slides" && <SlidesTab detail={data} />}
      {tab === "needs" && <NeedsTab detail={data} changed={afterChange} goToNote={(cid) => { setFocusNote(cid); setTab("script"); }} />}
      {tab === "media" && <MediaTab detail={data} changed={afterChange} />}
      {tab === "details" && <DetailsTab detail={data} changed={afterChange} />}
      {tab === "handoff" && <HandoffTab detail={data} changed={afterChange} scriptText={data.script?.text ?? ""} />}
    </div>
  );
}

function Header({ p, detail, onSaved, reload, toDetails }: { p: Project; detail: ProjectDetail; onSaved: (p: Project) => void; reload: () => void; toDetails: () => void }) {
  const { d } = useStore();
  const { content, reloadProjects } = useData();
  const confirm = useConfirm();
  const { draft, saved, saver, set, flush, hold } = useProjectEdit(p, onSaved);
  const [url, setUrl] = useState("");
  // Empty (a stray "New video project"): delete it, freeing its code. Anything with a folder, words or work in it: archive.
  const empty = detail.deletable && !videoHasWords(draft);
  const remove = async () => {
    const what = `“${draft.title}”`;
    if (empty) {
      if (!await confirm({ title: `Delete ${what}?`, body: `It's empty — no folder, notes, files or recordings — so nothing is lost, and ${p.code} goes to your next video.`, yes: "Delete", danger: true })) return;
      hold(); if (saved.saving && !await flush()) return;
    } else {
      if (!await confirm({ title: `Archive ${what}?`, body: "It leaves your lists; its folder and files aren't touched. Restore it any time from YouTube → Archived.", yes: "Archive" })) return;
      if (!await flush()) return;
    }
    try {
      if (empty) await del(`/os/api/content/${p.id}`); else await put(`/os/api/content/${p.id}`, { archived: true });
      saver.clear();
      toast(d, empty ? "Deleted" : "Archived. Restore it from YouTube → Archived.");
      reloadProjects();
      d({ type: "close", id: projectTab(p).id });
    } catch (e: any) { toast(d, e.message, true); reload(); } // (refused: something was added meanwhile, so the menu says Archive)
  };
  const restore = async () => {
    try { onSaved(await put<Project>(`/os/api/content/${p.id}`, { archived: false })); toast(d, "Restored"); } catch (e: any) { toast(d, e.message, true); }
  };
  const folder = async (body: any, msg: string, fail = (words: string) => toast(d, words, true)) => {
    try { await post(`/os/api/content/${p.id}/folder`, body); toast(d, msg); reload(); return true; } catch (e: any) { fail(e.message); return false; }
  };
  const unlink = async () => { if (await confirm({ title: `Unlink “${detail.folder!.folder}” from “${draft.title}”?`, body: "Nothing on disk is moved or deleted.", yes: "Unlink" })) await folder({ mode: "unlink" }, "Folder unlinked. Nothing on disk changed."); };
  const publish = async () => {
    try { onSaved(await put<Project>(`/os/api/content/${p.id}`, { fields: { publishedUrl: url } })); } catch (err: any) { toast(d, err.message, true); }
  };
  const f = detail.folder;
  const next = [draft.nextAction && `Next: ${draft.nextAction}`, draft.waitingOn && `waiting on ${draft.waitingOn}`, draft.fields.shipDate && `ships ${new Date(`${draft.fields.shipDate}T12:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}`].filter(Boolean).join(" · ");
  return (
    <div className="p-head">
      <PageHead
        title={<textarea className="p-name" rows={1} value={draft.title} aria-label="Title" onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }} onChange={(e) => set("title", e.target.value.replace(/\n+/g, " "))} />}
        actions={<>
          <select className="select" aria-label="Status" value={draft.status} onChange={(e) => set("status", e.target.value, true)}>
            {(content?.statuses ?? []).map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
          <Menu label="More" align="end" items={[
            ...(f?.abs ? [{ label: "Copy the folder's path", hint: f.folder, icon: <Copy size={13} />, onClick: () => void copy(f.abs!, "Path copied").then((said) => toast(d, ...said)) }] : []),
            ...(f ? [{ label: "Unlink the folder", icon: <Unlink size={13} />, onClick: unlink }, "sep" as const] : []),
            p.archivedAt ? { label: "Restore", icon: <ArchiveRestore size={13} />, onClick: restore }
              : empty ? { label: "Delete this empty video", icon: <Trash2 size={13} />, danger: true, onClick: remove }
                : { label: "Archive", icon: <Archive size={13} />, onClick: remove },
          ]} />
        </>} />
      <button type="button" className="p-next" onClick={toDetails} title="Change it on Details">
        {draft.blocker && <span className="alert-text">Blocked: {draft.blocker}</span>}
        {(next || !draft.blocker) && <span>{next || "Add the next step"}</span>}
      </button>
      {p.archivedAt && (
        <div className="banner"><Archive size={14} /><span>Archived {ago(p.archivedAt)}. It's out of your lists.</span>
          <Button size="sm" onClick={restore} icon={<ArchiveRestore size={12} />}>Restore</Button></div>
      )}
      {(saved.saving || saved.error || Object.keys(saved.pending).length > 0) && (
        <div className="banner" role={saved.error ? "alert" : "status"}>
          {saved.saving ? "Saving…" : saved.error ? `Changes not saved: ${saved.error}` : "Unsaved changes kept in this tab."}
          {!saved.saving && <Button size="sm" onClick={flush}>Try again</Button>}
        </div>
      )}
      {draft.status === "published" && !draft.fields.publishedUrl && (
        <div className="banner">
          <span>Published. Paste its YouTube link:</span>
          <input className="input p-url" aria-label="YouTube link" placeholder="https://youtu.be/…" value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") publish(); }} />
          <Button size="sm" disabled={!url.trim()} onClick={publish}>Save</Button>
        </div>
      )}
      {f && !f.mounted && <div className="banner alert"><span>The storage is offline, so this video's files can't be opened right now.</span></div>}
      {f && f.mounted && !f.exists && <div className="banner alert"><span title={f.abs ?? ""}>This video's folder is missing: “{f.folder}”.</span></div>}
      {!f && <NoFolder p={p} act={folder} />}
    </div>
  );
}

// A video with no folder yet: make one, or point at one that's already there
function NoFolder({ p, act }: { p: Project; act: (body: any, msg: string, fail?: (words: string) => void) => Promise<boolean> }) {
  const { content } = useData();
  const roots = content?.roots ?? [];
  const [linking, setLinking] = useState(false);
  const [err, setErr] = useState(""); // said in the window: a toast is drawn under it
  const [rootId, setRootId] = useState(roots[0]?.id ?? "");
  useEffect(() => { if (!rootId && roots[0]) setRootId(roots[0].id); }, [roots.length]);
  if (!roots.length) return <div className="banner alert"><span>No place for video folders is set up yet. See Content → Storage.</span></div>;
  const where = roots.length > 1 && <select className="select" aria-label="Where" value={rootId} onChange={(e) => setRootId(e.target.value)}>{roots.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>;
  return (
    <div className="banner">
      <span>No folder yet. The script and files are kept in one.</span>
      <span className="banner-acts">
        {where}
        <Button size="sm" onClick={() => { setErr(""); setLinking(true); }} icon={<Link2 size={12} />}>Link an existing folder</Button>
        <Button kind="primary" size="sm" title={`Named after the video: ${p.title}`} onClick={() => act({ mode: "create", rootId }, "Folder created")} icon={<FolderPlus size={12} />}>Create a folder</Button>
      </span>
      {linking && <Dialog title="Link a Folder" onClose={() => setLinking(false)}>
        {where}
        <p className="field-hint">Nothing in it is moved or renamed.</p>
        <FormError>{err}</FormError>
        <FolderList rootId={rootId} projectId={p.id} onPick={async (name) => { setErr(""); if (await act({ mode: "link", rootId, folder: name }, `Linked “${name}”`, setErr)) setLinking(false); }} />
      </Dialog>}
    </div>
  );
}
