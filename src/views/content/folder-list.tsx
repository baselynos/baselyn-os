// The video folders in one place on the storage, to pick the one that's this video's. A folder another video uses can't be picked.
import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { EmptyLine, Loading } from "../../components/ui";
import { FormError } from "../form-error";

export type VideoFolder = { name: string; linkedTo: string | null; hasScript: boolean; score: number };
/** `score` ranks them (the likeliest first, `likely` and up are marked); leave it out to use the server's own. */
export function FolderList({ rootId, projectId, picked, onPick, score, likely = 0.5 }: {
  rootId: string; projectId?: string; picked?: string; onPick: (name: string) => void; score?: (name: string) => number; likely?: number;
}) {
  const [folders, setFolders] = useState<VideoFolder[] | null>(null);
  const [err, setErr] = useState(""); // (it's only ever in a window, and a toast is drawn under one)
  useEffect(() => {
    if (!rootId) return;
    let here = true; // another place picked before this one answered: its folders aren't that one's
    setFolders(null); setErr("");
    api<{ folders: VideoFolder[] }>(`/os/api/content/roots/${rootId}/folders${projectId ? `?project=${projectId}` : ""}`).then((r) => { if (here) setFolders(r.folders); }).catch((e) => { if (here) setErr(e.message); });
    return () => { here = false; };
  }, [rootId, projectId]);
  if (err) return <FormError>{err}</FormError>;
  if (!folders) return <Loading label="Reading the folders…" />;
  if (!folders.length) return <EmptyLine>No video folders here.</EmptyLine>;
  if (folders.every((f) => f.linkedTo)) return <EmptyLine>Every folder here already belongs to a video.</EmptyLine>;
  const ranked = folders.map((f) => ({ ...f, score: score ? score(f.name) : f.score })).sort((a, b) => Number(!!a.linkedTo) - Number(!!b.linkedTo) || b.score - a.score);
  return (
    <div className="panel folder-list" role="listbox" aria-label="Folders">
      {ranked.map((f) => (
        <button key={f.name} type="button" role="option" aria-selected={picked === f.name} className="list-row" disabled={!!f.linkedTo} onClick={() => onPick(f.name)}>
          <span className="list-row-main"><span className="list-row-title">{f.name}</span>{f.hasScript && <span className="list-row-meta">Has a script</span>}</span>
          {f.linkedTo ? <span className="need-state">In use</span> : f.score >= likely && <span className="need-state">Likely match</span>}
        </button>
      ))}
    </div>
  );
}
