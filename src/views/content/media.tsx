// Footage and files for one video: drop them in, watch them arrive, see exactly where they landed.
import { useEffect, useRef, useState } from "react";
import { Copy, FolderInput, Plus, RotateCw, Trash2, Upload, X } from "lucide-react";
import { api, contentFileUrl, del, post, type ProjectDetail } from "../../lib/api";
import { toast, useStore } from "../../lib/store";
import { useData } from "../../lib/data";
import { ago } from "../../lib/format";
import { hasFiles } from "../../lib/upload";
import { cancel, dismiss, enqueue, fmtBytes, guessDest, retry, useUploads, type UploadJob } from "../../lib/chunk-upload";
import { AssetThumb, copy, PopButton } from "./common";
import { LogoMark } from "../../components/Logo";
import { Button, EmptyLine, Field, FoldButton, IconButton, Loading, Sec } from "../../components/ui";
import { MediaViewer, type MediaItem } from "../../components/MediaViewer";
import { confirmBox } from "../../components/Dialog";

type Entry = { rel: string; name: string; dir: boolean; size: number; mtime: string; type: string };

export function MediaTab({ detail, changed }: { detail: ProjectDetail; changed: () => void }) {
  const { d } = useStore();
  const { content } = useData();
  const dests = content?.dests ?? [];
  const pid = detail.project.id;
  const folder = detail.folder;
  const [dest, setDest] = useState("auto");
  const [over, setOver] = useState(false);
  const [videoAs, setVideoAs] = useState("video");
  const jobs = useUploads(pid);
  const input = useRef<HTMLInputElement>(null);
  const doneKeys = useRef(new Set<string>());

  // refresh the page's lists as uploads finish
  useEffect(() => {
    const fresh = jobs.filter((j) => j.state === "done" && !doneKeys.current.has(j.key));
    if (fresh.length) { fresh.forEach((j) => doneKeys.current.add(j.key)); changed(); }
  }, [jobs]);

  const destFor = (f: File) => (dest === "auto" ? guessDest(f.name, videoAs) : dest);
  const add = (files: FileList | File[]) => { if (files.length) enqueue(pid, files, destFor); };
  const destDir = (id: string) => dests.find((x) => x.id === id)?.dir ?? "";
  const stalled = detail.uploads.filter((u) => u.state === "open" || u.state === "failed").filter((u) => !jobs.some((j) => j.uploadId === u.id && j.state !== "failed"));
  const usable = folder?.exists;

  const destLabel = (id: string) => dests.find((x) => x.id === id)?.label ?? id;
  return (
    <div className="media">
      {!usable ? (
        <EmptyLine>{!folder ? "Files go straight into this video's folder. Create or link one above first." : folder.mounted ? "Uploads are paused until this video's folder is linked again (the ⋯ above)." : "Uploads are paused until the storage is back."}</EmptyLine>
      ) : (
        <div className={`dropzone ${over ? "over" : ""}`}
          onDragOver={(e) => { if (hasFiles(e)) { e.preventDefault(); e.stopPropagation(); setOver(true); } }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { if (!hasFiles(e)) return; e.preventDefault(); e.stopPropagation(); setOver(false); add(e.dataTransfer.files); }}>
          <Upload size={18} />
          <span className="grow">Drop clips, sound, pictures or project files here</span>
          <PopButton text={dest === "auto" ? "Sorted by type" : `Into ${destLabel(dest)}`} label="Where they go">
            <Field label="Put them in"><select className="select" value={dest} onChange={(e) => setDest(e.target.value)}>
              <option value="auto">The right place for each type</option>
              {dests.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
            </select></Field>
            {dest === "auto" && <Field label="Videos are"><select className="select" value={videoAs} onChange={(e) => setVideoAs(e.target.value)}>
              {["video", "a-roll", "b-roll", "screen", "rough-cut"].map((id) => <option key={id} value={id}>{destLabel(id)}</option>)}
            </select></Field>}
            <p className="field-hint" title={`${folder!.abs}/${dest === "auto" ? "" : destDir(dest)}`}>In this video's own folder, “{folder!.folder}”.</p>
          </PopButton>
          <Button kind="primary" icon={<Plus size={13} />} onClick={() => input.current?.click()}>Choose files</Button>
          <input ref={input} type="file" multiple hidden onChange={(e) => { if (e.target.files) add(e.target.files); e.target.value = ""; }} />
        </div>
      )}

      {(jobs.length > 0 || stalled.length > 0) && (
        <div className="panel">
          {jobs.map((j) => <UploadRow key={j.key} j={j} dests={dests} />)}
          {stalled.map((u) => (
            <div key={u.id} className="list-row">
              <span className="list-row-main">
                <span className="list-row-title">{u.name}</span>
                <span className="list-row-meta">{u.state === "failed" ? u.error : `Drop the same file again and it picks up where it stopped, at ${Math.floor((u.received / u.size) * 100)}%`} · started {ago(u.createdAt ?? "")}</span>
              </span>
              <span className="need-state alert">{u.state === "failed" ? "Failed" : "Interrupted"}</span>
              <span className="row-acts"><IconButton label="Discard the part that arrived" icon={<Trash2 size={13} />} onClick={async () => { if (!await confirmBox({ title: "Discard this partial upload?", body: "The part that arrived is thrown away. The file on your computer isn't touched.", yes: "Discard", danger: true })) return; await del(`/os/api/content/uploads/${u.id}`).catch((e) => toast(d, e.message, true)); changed(); }} /></span>
            </div>
          ))}
        </div>
      )}

      {usable && <FolderBrowser detail={detail} changed={changed} />}
    </div>
  );
}

function UploadRow({ j, dests }: { j: UploadJob; dests: { id: string; label: string }[] }) {
  const { d } = useStore();
  const pct = j.size ? Math.min(100, (j.sent / j.size) * 100) : 0;
  const eta = j.bytesPerSec > 0 && j.state === "uploading" ? Math.round((j.size - j.sent) / j.bytesPerSec) : null;
  const going = j.state !== "done" && j.state !== "failed" && j.state !== "cancelled";
  const where = dests.find((x) => x.id === j.dest)?.label ?? j.dest;
  const line = j.state === "done" && j.result ? (j.result.deduped ? `Already in this video, so no copy was made · ${where}` : `Saved and checked · ${where} · ${fmtBytes(j.size)}`)
    : j.state === "failed" ? j.error
      : j.state === "cancelled" ? "Cancelled"
        : j.state === "verifying" ? "Checking what was saved…"
          : j.state === "queued" ? `Waiting · ${where} · ${fmtBytes(j.size)}`
            : `${fmtBytes(j.sent)} of ${fmtBytes(j.size)} · ${where}${eta !== null ? ` · about ${eta > 90 ? `${Math.round(eta / 60)} min` : `${eta} s`} left` : ""}`;
  return (
    <div className="list-row up-row">
      <span className="list-row-main">
        <span className="list-row-title">{j.name}</span>
        {going && <span className="meter signal"><i style={{ width: `${pct}%` }} /></span>}
        <span className="list-row-meta" title={j.result?.abs ?? undefined}>{line}{j.resumed && going ? " · picked up where it stopped" : ""}{going && j.error ? <span className="alert-text"> · {j.error}</span> : null}</span>
        {j.duplicate && going && <span className="list-row-meta">{j.duplicate.sameSize ? "A file with this name and size is already there. Checking if it's the same one." : "That name is taken, so it will be saved as a copy."}</span>}
      </span>
      {j.state === "failed" && <span className="need-state alert">Failed</span>}
      <span className="row-acts">
        {j.state === "done" && j.result?.abs && <IconButton label="Copy where it is" icon={<Copy size={13} />} onClick={() => void copy(j.result!.abs ?? "", "Path copied").then((said) => toast(d, ...said))} />}
        {j.state === "failed" && <IconButton label="Try again" icon={<RotateCw size={13} />} onClick={() => retry(j.key)} />}
        {(j.state === "uploading" || j.state === "queued") && <Button kind="ghost" size="sm" onClick={() => cancel(j.key)}>Cancel</Button>}
        {(j.state === "done" || j.state === "failed" || j.state === "cancelled") && <IconButton label="Clear" onClick={() => dismiss(j.key)} icon={<X size={13} />} />}
      </span>
    </div>
  );
}

// The project folder as it really is on disk, with which files are tracked assets.
function FolderBrowser({ detail, changed }: { detail: ProjectDetail; changed: () => void }) {
  const { d } = useStore();
  const pid = detail.project.id;
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set(["05-video-clips", "05-video-clips/raw"]));
  // a picture, a clip or a sound opens in the OS's viewer; anything else opens as a file
  const [viewing, setViewing] = useState<ProjectDetail["assets"][number] | null>(null);
  const viewable = (a: ProjectDetail["assets"][number]) => !a.missing && (a.kind === "image" || a.kind === "video" || a.kind === "audio");
  const load = () => api<Entry[]>(`/os/api/content/${pid}/files`).then(setEntries).catch((e) => toast(d, e.message, true));
  useEffect(() => { load(); }, [pid, detail.assets.length]);
  if (!entries) return <Loading label="Reading the folder…" />;
  const folderRel = detail.project.folder!;
  const byRel = new Map(detail.assets.filter((a) => a.rootId === detail.project.rootId).map((a) => [a.rel.slice(folderRel.length + 1), a]));
  const kids = (parent: string) => entries.filter((e) => (parent ? e.rel.startsWith(parent + "/") && !e.rel.slice(parent.length + 1).includes("/") : !e.rel.includes("/")));
  const count = (dir: string) => entries.filter((e) => !e.dir && e.rel.startsWith(dir + "/")).length;
  const tree = (parent: string, depth: number): React.ReactNode => kids(parent).map((e) => {
    if (e.dir) {
      const isOpen = open.has(e.rel);
      return (
        <div key={e.rel}>
          <FoldButton depth={depth} open={isOpen} label={e.name} count={count(e.rel) || undefined}
            onToggle={() => setOpen((s) => { const n = new Set(s); n.has(e.rel) ? n.delete(e.rel) : n.add(e.rel); return n; })} />
          {isOpen && tree(e.rel, depth + 1)}
        </div>
      );
    }
    const a = byRel.get(e.rel);
    return (
      <div key={e.rel} className="list-row dense" style={{ ["--depth" as string]: depth + 1 }}>
        {a ? <AssetThumb a={a} w={80} className="fb-thumb" /> : <span className="fb-thumb thumb-ph"><LogoMark /></span>}
        {a && viewable(a) ? <button type="button" className="ellipsis fb-open" onClick={() => setViewing(a)}>{e.name}</button>
          : a ? <a href={contentFileUrl(a.id)} target="_blank" rel="noreferrer" className="ellipsis fb-open">{e.name}</a> : <span className="ellipsis fb-open dim">{e.name}</span>}
        {!a && <span className="row-acts"><IconButton label="Use this file on the video (it stays where it is)" icon={<FolderInput size={13} />} onClick={async () => {
          try { await post(`/os/api/content/${pid}/assets/register`, { rel: e.rel }); changed(); } catch (err: any) { toast(d, err.message, true); }
        }} /></span>}
        <span className="list-row-meta num">{fmtBytes(e.size)}</span>
      </div>
    );
  });
  const files = entries.filter((e) => !e.dir).length;
  return (
    <section>
      <Sec label={files ? `Files · ${files}` : "Files"} help="The video's folder as it is on the storage. A greyed one isn't used on the video yet." right={<IconButton label="Read the folder again" icon={<RotateCw size={13} />} onClick={load} />} />
      {entries.length ? <div className="panel fb">{tree("", 0)}</div> : <EmptyLine>The folder is empty.</EmptyLine>}
      {viewing && <MediaViewer items={[{ kind: viewing.kind as MediaItem["kind"], src: contentFileUrl(viewing.id), name: viewing.name }]} index={0} onIndex={() => {}} onClose={() => setViewing(null)} />}
    </section>
  );
}
