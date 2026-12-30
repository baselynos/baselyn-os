// A right-side preview for documents agents link (MEDIA:/abs/notes.md) and anything else that wants one:
// openDoc(absPath). One host at the app root. Markdown renders; other text shows as-is.
// openDoc(absPath, chat): a file opened from the chat that linked it ("crew:<profile>:<session>" / "room:<id>") shows
// in the file preview (src/preview), whatever it is and wherever it is, unless the OS blocks it (server/linked.ts).
import { useEffect, useState } from "react";
import { FileText, X } from "lucide-react";
import { useStore, toast } from "../lib/store";
import { useData } from "../lib/data";
import { api, docRawUrl } from "../lib/api";
import { bytes } from "../lib/format";
import { Button, copyText, IconButton, Loading, Markdown, Menu } from "./ui";
import { DemoHidden } from "./DemoHidden";
import { has } from "../lib/instance";
import { FilePreview } from "../preview/lazy";

type Doc = { abs: string; name: string; size: number; mtime: string; kind: "markdown" | "text" | "too-big"; content: string | null };

type Open = { path: string; from?: string; workspace?: `p:${string}` } | null;
let show: ((o: Open) => void) | null = null;
export const openDoc = (path: string, from = "") => show?.({ path, from });
/** Use the existing project workspace address, not an absolute path or a chat lease. */
export const openProjectHtml = (workspace: `p:${string}`, path: string) => show?.({ path, workspace });

// Which Files workspace a path lives in: prefer a writable one (so it opens editable), else the deepest match.
export function locateInFiles(abs: string, workspaces: { index: number; path: string; writable?: boolean }[]) {
  const hits = workspaces.filter((w) => abs === w.path || abs.startsWith(w.path.replace(/\/$/, "") + "/"));
  const ws = hits.find((w) => w.writable) ?? hits.sort((a, b) => b.path.length - a.path.length)[0];
  return ws ? { ws: ws.index, path: abs.slice(ws.path.replace(/\/$/, "").length + 1) } : null;
}

export function DocDrawerHost() {
  const { s, d } = useStore();
  const { config } = useData();
  const [open, setOpen] = useState<Open>(null);
  const path = open?.path ?? null, from = open?.from ?? "", workspace = open?.workspace;
  const close = () => setOpen(null);
  const [doc, setDoc] = useState<Doc | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [source, setSource] = useState(false);
  useEffect(() => { show = setOpen; return () => { show = null; }; }, []);
  // a page shows rendered, and a file from a chat in whatever viewer it needs (src/preview), not as text
  const viewer = !!path && (/\.html?$/i.test(path) || !!from || !!workspace);
  const projectPreview = !s.demo && has("files") && has("projects");
  useEffect(() => { if (workspace && !projectPreview) setOpen(null); }, [workspace, projectPreview]);
  useEffect(() => {
    if (!path || s.demo || viewer) return;
    setDoc(null); setErr(null); setSource(false);
    api<Doc>(`/os/api/doc?path=${encodeURIComponent(path)}`).then(setDoc).catch((e) => setErr(e.message));
  }, [path, from]);
  useEffect(() => {
    if (!path) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [path]);
  if (!path || (workspace && !projectPreview)) return null;
  if (s.demo) return (
    <aside className="doc-drawer" role="dialog" aria-label="Document">
      <div className="doc-head"><FileText size={15} /><div className="grow" /><IconButton label="Close" title="Close (Esc)" icon={<X size={14} />} onClick={() => close()} /></div>
      <DemoHidden what="Document" why="it's a real file an agent linked" />
    </aside>
  );
  if (viewer) return (
    <aside className={`doc-drawer${workspace ? " pv-project-drawer" : ""}`} role="dialog" aria-label={path.split("/").pop()}>
      <FilePreview source={workspace ? { kind: "files", ws: workspace, path } : { kind: "doc", abs: path, ...(from ? { from } : {}) }} keys={false} onClose={close} />
    </aside>
  );
  const where = locateInFiles(doc?.abs ?? path, config?.workspaces ?? []);
  const name = path.split("/").pop();
  return (
    <aside className="doc-drawer" role="dialog" aria-label={name}>
      <div className="doc-head">
        <div className="doc-name ellipsis" title={doc ? `${name}, ${bytes(doc.size)}` : name}>{name}</div>
        {where && has("files") && <Button size="sm" title="See it in its folder, or change it there" onClick={() => {
          d({ type: "open", tab: { id: `file:${where.ws}:${where.path}`, kind: "file", view: "files", title: name!, payload: { ws: where.ws, path: where.path } } });
          close();
        }}>Open in Files</Button>}
        <Menu label="More" align="end" items={[
          { label: "Download", onClick: () => { const a = document.createElement("a"); a.href = docRawUrl(path); a.download = name ?? ""; document.body.appendChild(a); a.click(); a.remove(); } },
          ...(doc?.kind === "markdown" ? [{ label: source ? "Show it as a page" : "Show the plain text", onClick: () => setSource(!source) }] : []),
          { label: "Copy where it is", onClick: () => { void copyText(path).then((ok) => toast(d, ok ? "Copied." : "Couldn’t copy. Try again.", !ok)); } },
        ]} />
        <IconButton label="Close" title="Close (Esc)" icon={<X size={14} />} onClick={() => close()} />
      </div>
      <div className="doc-body">
        {err && <div className="banner alert">{err}</div>}
        {!doc && !err && <Loading label="Opening…" />}
        {doc?.kind === "too-big" && <div className="dim">This file is {bytes(doc.size)}, too big to show here. Download it from the ⋯ menu.</div>}
        {doc?.content != null && (doc.kind === "markdown" && !source
          ? <Markdown source={doc.content} outside />
          : <pre className="doc-pre">{doc.content}</pre>)}
      </div>
    </aside>
  );
}
