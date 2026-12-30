// New video project: title, and where its folder comes from (new, existing, or none yet). Also turns an idea into a project.
import { useEffect, useState } from "react";
import { FolderPlus } from "lucide-react";
import { post, projectTab, type Idea, type Project } from "../../lib/api";
import { toast, useStore } from "../../lib/store";
import { useData } from "../../lib/data";
import { Dialog } from "../../components/Dialog";
import { Button, Field } from "../../components/ui";
import { FormError } from "../form-error";
import { FolderList } from "./folder-list";

export function NewProjectDialog({ onClose, fromIdea }: { onClose: () => void; fromIdea?: Idea }) {
  const { d } = useStore();
  const { content, reloadProjects } = useData();
  const roots = content?.roots ?? [], reading = !content; // the places aren't read yet: nothing is made, and nothing says there are none
  const [title, setTitle] = useState(fromIdea?.title ?? "");
  const [mode, setMode] = useState<"create" | "link" | "none">(roots.length ? "create" : "none");
  const [rootId, setRootId] = useState(roots[0]?.id ?? "");
  useEffect(() => { if (!rootId && roots[0]) { setRootId(roots[0].id); setMode("create"); } }, [roots.length]); // (opened before the places were read)
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(""); // said in the window: a toast is drawn under it
  const words = (s: string) => new Set(s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 2));
  const want = words(title);
  const score = (name: string) => [...want].filter((w) => words(name).has(w)).length;
  const submit = async () => {
    setBusy(true); setErr("");
    try {
      const body: any = { title: title.trim() || "Untitled", folder: mode === "none" ? undefined : mode === "create" ? { mode, rootId } : { mode, rootId, folder } };
      const p = fromIdea ? await post<Project>(`/os/api/content/ideas/${fromIdea.id}/promote`, { title: title.trim(), folder: body.folder }) : await post<Project>("/os/api/content", body);
      if (p.folderError) toast(d, `Project created, but the folder wasn't: ${p.folderError}`, true);
      reloadProjects();
      d({ type: "open", tab: projectTab(p) });
      onClose();
    } catch (e: any) { setErr(e.message); setBusy(false); }
  };
  const way = (id: typeof mode, name: string, what: string) => (
    <label className="list-row flush"><input type="radio" name="np-way" disabled={id !== "none" && !roots.length} checked={mode === id} onChange={() => setMode(id)} />
      <span className="list-row-main"><span className="list-row-title">{name}</span><span className="list-row-meta">{what}</span></span></label>
  );
  return (
    <Dialog title={fromIdea ? "Make It a Video Project" : "New Video Project"} onClose={onClose} busy={busy} keepOnOutside={!!title.trim() && title !== (fromIdea?.title ?? "")}
      footer={<>
        <Button kind="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button kind="primary" disabled={busy || reading || (mode === "link" && !folder)} onClick={submit} icon={<FolderPlus size={13} />}>Create project</Button>
      </>}>
      <Field label="Working title"><input className="input" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === "Enter" && mode !== "link" && !reading && submit()} /></Field>
      <div className="field">
        <span className="label" id="np-folder">Its folder</span>
        {roots.length > 1 && mode !== "none" && <select className="select" aria-label="Where" value={rootId} onChange={(e) => { setRootId(e.target.value); setFolder(""); }}>{roots.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>}
        <div className="pick-one" role="radiogroup" aria-labelledby="np-folder">
          {way("create", "Create a new folder", "Named after the video, with places for the script, clips and thumbnail.")}
          {way("link", "Use an existing folder", "Nothing in it is moved or renamed.")}
          {way("none", "No folder yet", "Just an idea for now. Add one when it's real.")}
        </div>
      </div>
      {mode === "link" && <FolderList rootId={rootId} picked={folder} onPick={setFolder} score={score} likely={1} />}
      {!reading && !roots.length && <div className="banner alert"><span>No place for video folders is set up yet. See Content → Storage.</span></div>}
      <FormError>{err}</FormError>
    </Dialog>
  );
}

