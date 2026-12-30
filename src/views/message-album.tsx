import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Download, Image, Music2, Paperclip, Video } from "lucide-react";
import { MediaViewer } from "../components/MediaViewer";
import { Button, IconButton } from "../components/ui";
import { readMessageFile, saveName } from "../lib/message-files";
import type { Attachment } from "../lib/messages";
import { nearScreen } from "../lib/step-picture-store";

const picture = (file: Attachment) => file.mime.startsWith("image/");
const position = (index: number, count: number) => `Picture ${index + 1} of ${count}`;

// Each mounted tile owns only its still. The viewer owns only the current original.
// A refreshed thread has new objects even when the attachment hasn't changed.
function usePicture(path: string, file: Attachment, preview: boolean, enabled = true) {
  const [attempt, retry] = useState(0);
  const [state, set] = useState<{ id: string; url?: string; progress?: string; failed?: boolean }>();
  const { id, name, mime, size } = file;
  useLayoutEffect(() => {
    if (!enabled) { set(undefined); return; }
    const controller = new AbortController();
    let url = "";
    set({ id });
    void readMessageFile(path, { id, name, mime, size, preview }, controller.signal,
      progress => set({ id, progress }), preview).then(blob => {
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(blob);
      set({ id, url });
    }, () => { if (!controller.signal.aborted) set({ id, failed: true }); });
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url); };
  }, [path, id, name, mime, size, preview, enabled, attempt]);
  return { ...(enabled && state?.id === id ? state : {}), retry: () => retry(n => n + 1),
    failedDecode: () => set(s => s?.id === id ? { ...s, failed: true } : s) };
}

function FileTile({ file, children }: { file: Attachment; children: ReactNode }) {
  const Icon = picture(file) ? Image : file.mime.startsWith("audio/") ? Music2 : file.mime.startsWith("video/") ? Video : Paperclip;
  return <div className="ms-actions">
    <span className="ms-tile-name"><Icon size={15} aria-hidden /><bdi>{file.name}</bdi></span>
    {children}
  </div>;
}

function PictureTile({ file, path, label, preview, near, warned, open }: {
  file: Attachment; path: string; label: string; preview: boolean; near: boolean; warned: boolean; open: () => void;
}) {
  const still = usePicture(path, file, true, preview && near);
  if (!preview || still.failed) return <FileTile file={file}>
    {!warned && <Button size="sm" onClick={open}>{file.mime === "image/gif" ? "View GIF" : "View photo"}<span className="sr-only"> · {label}</span></Button>}
  </FileTile>;
  if (!still.url) return <span className="ms-shot loading" role="img" aria-label={label} />;
  return <button type="button" className="ms-shot" title={file.name} aria-label={label} onClick={open}>
    <img src={still.url} alt="" draggable={false} onError={still.failedDecode} />
    {file.mime === "image/gif" && <span className="ms-gif">GIF</span>}
  </button>;
}

function Pictures({ files, path, index, go, close }: {
  files: Attachment[]; path: string; index: number; go: (n: number) => void; close: () => void;
}) {
  const file = files[index];
  const original = usePicture(path, file, false);
  const items = files.map((f, i) => ({
    name: f.name, src: i === index ? original.url ?? "" : "",
    kind: original.url && !original.failed ? "image" as const : "other" as const,
  }));
  return <MediaViewer modal items={items} index={index} onIndex={go} onClose={close} onImageError={original.failedDecode}>
    <div className="lb-count" role="status">{files.length > 1 ? position(index, files.length) : ""}</div>
    <bdi className="ms-filename">{file.name}</bdi>
    {files.length > 1 && <div className="ms-actions">
      <IconButton label="Previous picture" icon={<ChevronLeft size={16} />} disabled={index === 0} onClick={() => go(index - 1)} />
      <IconButton label="Next picture" icon={<ChevronRight size={16} />} disabled={index + 1 === files.length} onClick={() => go(index + 1)} />
    </div>}
    {original.failed ? <>
      <span role="alert">{original.url ? "This browser can’t show this picture. Save it to open in another app." : "Couldn't load this file."}</span>
      <Button onClick={original.retry}>Try again</Button>
    </> : !original.url && <span role="status">{original.progress || "Loading…"}</span>}
    {original.url && <a className="btn sm ms-save" href={original.url} download={saveName(file.name, file.mime)}><Download size={14} /> Save file</a>}
  </MediaViewer>;
}

export function Album({ files, path, note, previews, warned, player }: {
  files: Attachment[]; path: string; note?: string; previews: boolean; warned: boolean; player: (file: Attachment) => ReactNode;
}) {
  const row = useRef<HTMLElement>(null);
  const [near, setNear] = useState(false);
  const [index, go] = useState<number | null>(null);
  const pictures = files.filter(picture);
  useEffect(() => {
    if (row.current && typeof IntersectionObserver !== "undefined") return nearScreen(row.current, setNear);
  }, []);
  const others = files.filter(file => !picture(file));
  return <article className="ms-photos" ref={row}>
    {pictures.length > 0 && <div className="ms-grid" data-count={Math.min(pictures.length, 5)}>
      {pictures.map((file, i) => <PictureTile key={file.id} file={file} path={path} label={pictures.length > 1 ? position(i, pictures.length) : file.name}
        preview={previews && file.preview && typeof IntersectionObserver !== "undefined"} near={near} warned={warned} open={() => go(i)} />)}
    </div>}
    {others.length > 0 && <div className="msg-bubble ms-files">{others.map(file => <FileTile key={file.id} file={file}>{!warned && player(file)}</FileTile>)}</div>}
    {note && <div className="msg-bubble msg-text">{note}</div>}
    {!warned && index !== null && pictures[index] &&
      <Pictures files={pictures} path={path} index={index} go={go} close={() => go(null)} />}
  </article>;
}
