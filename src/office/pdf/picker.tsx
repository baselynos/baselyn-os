// Picking files for the PDF editor (combine, insert pages, merge): from the folder the open file is in (Files or the
// Library, with its subfolders), from anywhere in the Library (newest first, filtered by name), or from this device.
// What comes back are names and a way to fetch the bytes; nothing is fetched until the files are chosen.
// Demo mode: only this device (Files and the Library are hidden there).
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, FileText, Folder, HardDrive, Image as ImageIcon, Library as LibraryIcon } from "lucide-react";
import { api, assetUrl, thumbUrl, type Asset } from "../../lib/api";
import { isDemo } from "../../lib/demo-mode";
import { extOf, parseLoc, fileLoc, libLoc, type Loc } from "../../lib/office";
import { Button, EmptyLine, Loading, Tabs } from "../../components/ui";
import { Dialog } from "../../components/Dialog";

export type Picked = { name: string; kind: "pdf" | "image"; get: () => Promise<Blob> };
const PICS = /^(png|jpe?g|gif|webp|heic|avif)$/;
const kindOf = (name: string): Picked["kind"] | null => (extOf(name) === "pdf" ? "pdf" : PICS.test(extOf(name)) ? "image" : null);
const grab = async (url: string) => { const r = await fetch(url); if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? `Couldn't read it (${r.status})`); return r.blob(); };
const officeFile = (loc: Loc) => grab(`/os/api/office/file?loc=${encodeURIComponent(loc)}`);

type Row = { key: string; name: string; dir?: boolean; kind?: Picked["kind"]; thumb?: string; get?: () => Promise<Blob>; open?: () => void; sub?: string };
type Tab = "here" | "library" | "device";

/** `pictures`: pictures can be picked as well as PDFs. `many`: more than one. */
export function PickFiles({ folder, pictures, many, title, onPick, onClose }: { folder: Loc | null; pictures: boolean; many: boolean; title: string; onPick: (files: Picked[]) => void; onClose: () => void }) {
  const demo = isDemo(), where = folder ? parseLoc(folder) : null, nearby = !demo && !!where && where.src !== "linked";
  const [tab, setTab] = useState<Tab>(nearby ? "here" : demo ? "device" : "library");
  const [path, setPath] = useState(where && where.src !== "linked" ? where.path : ""), [rows, setRows] = useState<Row[] | null>(null), [err, setErr] = useState("");
  const [q, setQ] = useState(""), [chosen, setChosen] = useState<Map<string, Picked>>(new Map());
  const input = useRef<HTMLInputElement>(null);
  const wanted = (name: string) => { const k = kindOf(name); return k === "pdf" || (pictures && k === "image") ? k : null; };

  useEffect(() => {
    if (tab === "device") return;
    let live = true;
    setRows(null); setErr("");
    (async (): Promise<Row[]> => {
      if (tab === "here" && where?.src === "files") {
        const list = await api<{ name: string; dir: boolean; path: string }[]>(`/os/api/files/list?ws=${encodeURIComponent(where.ws)}&path=${encodeURIComponent(path)}`);
        return list.flatMap((e): Row[] => {
          if (e.dir) return [{ key: `d:${e.path}`, name: e.name, dir: true, open: () => setPath(e.path) }];
          const k = wanted(e.name);
          if (!k) return [];
          return [{ key: `f:${e.path}`, name: e.name, kind: k, get: () => (k === "pdf" ? officeFile(fileLoc(where.ws, e.path)) : grab(`/os/api/files/raw?ws=${encodeURIComponent(where.ws)}&path=${encodeURIComponent(e.path)}`)) }];
        });
      }
      const recursive = tab === "library", base = tab === "here" ? path : "";
      const types = pictures ? ["doc", "image"] : ["doc"];
      const all = (await Promise.all(types.map((t) => api<Asset[]>(`/os/api/library/list?folder=${encodeURIComponent(base)}&type=${t}${recursive ? "&recursive=1&limit=400" : ""}`)))).flat();
      return all.filter((a) => wanted(a.name)).sort((a, b) => b.mtime.localeCompare(a.mtime)).map((a) => {
        const k = wanted(a.name)!;
        return { key: `l:${a.path}`, name: a.name, kind: k, sub: recursive ? a.path.slice(0, -a.name.length - 1) || "Library" : undefined, thumb: k === "image" ? thumbUrl(a.path, 120) : undefined, get: () => (k === "pdf" ? officeFile(libLoc(a.path)) : grab(assetUrl(a.path))) };
      });
    })().then((r) => { if (live) setRows(r); }, (e) => { if (live) { setRows([]); setErr(e?.message ?? String(e)); } });
    return () => { live = false; };
  }, [tab, path]);

  const shown = useMemo(() => (rows ?? []).filter((r) => r.dir || !q || r.name.toLowerCase().includes(q.toLowerCase())), [rows, q]);
  const toggle = (r: Row) => {
    if (!r.get || !r.kind) return;
    const next = new Map(many ? chosen : []);
    if (next.has(r.key)) next.delete(r.key); else next.set(r.key, { name: r.name, kind: r.kind, get: r.get });
    setChosen(next);
    if (!many && next.size) { onPick([...next.values()]); onClose(); }
  };
  const fromDevice = (list: FileList | null) => {
    const files = Array.from(list ?? []).filter((f) => wanted(f.name) || (pictures && f.type.startsWith("image/")) || f.type === "application/pdf");
    if (!files.length) return;
    onPick(files.map((f) => ({ name: f.name, kind: f.type === "application/pdf" || extOf(f.name) === "pdf" ? "pdf" : "image", get: async () => f })));
    onClose();
  };
  const top = where && where.src !== "linked" ? where.path : "";
  const up = tab === "here" && where?.src === "files" && path && path !== "" ? path.split("/").slice(0, -1).join("/") : null;
  const accept = pictures ? "application/pdf,.pdf,image/*" : "application/pdf,.pdf";

  return (
    <Dialog title={title} icon={<FileText size={14} aria-hidden />} onClose={onClose} size="wide" bodyClassName="pdf-pick-body"
      footer={many && tab !== "device" ? <><span className="dim grow">{chosen.size ? `${chosen.size} picked, in the order you picked them` : "Pick one or more"}</span><Button kind="ghost" onClick={onClose}>Cancel</Button><Button kind="primary" disabled={!chosen.size} onClick={() => { onPick([...chosen.values()]); onClose(); }}>Add {chosen.size || ""}</Button></> : undefined}>
        <Tabs label="Where from" className="pdf-pick-tabs" value={tab} onChange={(t) => { setTab(t); if (t === "here") setPath(top); }}
          items={[...(nearby ? [{ id: "here" as const, label: <><Folder size={12} aria-hidden /> This Folder</> }] : []), ...(!demo ? [{ id: "library" as const, label: <><LibraryIcon size={12} aria-hidden /> Library</> }] : []), { id: "device" as const, label: <><HardDrive size={12} aria-hidden /> This Device</> }]} />
          {tab === "device" ? (
            <div className="pdf-pick-device">
              <p className="dim pdf-note">{demo ? "Demo mode: files from Files and the Library are hidden, so pick them from this device." : "Pick files from this computer or phone. They're read here; nothing is uploaded until you save."}</p>
              <button className="btn primary" onClick={() => input.current?.click()}>Choose {many ? "files" : "a file"}…</button>
              <input ref={input} type="file" hidden multiple={many} accept={accept} onChange={(e) => { fromDevice(e.target.files); e.target.value = ""; }} />
            </div>
          ) : (
            <>
              <div className="pdf-row pdf-pick-bar">
                {tab === "here" && <span className="mono dim ellipsis grow" title={path || "/"}>{path || "/"}</span>}
                {up !== null && <button className="btn sm" onClick={() => setPath(up)}><ArrowUp size={12} /> Up</button>}
                <input className="input sm grow" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter by name" aria-label="Filter by name" />
              </div>
              {err && <div className="banner alert">{err}</div>}
              {!rows && <Loading />}
              {rows && !shown.length && !err && <EmptyLine>{q ? "Nothing matches." : pictures ? "No PDFs or pictures here." : "No PDFs here."}</EmptyLine>}
              <div className="pdf-pick-list" role="list">
                {shown.map((r) => (
                  <button key={r.key} role="listitem" className={`pdf-pick-row${chosen.has(r.key) ? " on" : ""}`} onClick={() => (r.dir ? r.open?.() : toggle(r))} aria-pressed={r.dir ? undefined : chosen.has(r.key)}>
                    {r.dir ? <Folder size={14} /> : r.thumb ? <img src={r.thumb} alt="" loading="lazy" /> : r.kind === "image" ? <ImageIcon size={14} /> : <FileText size={14} />}
                    <span className="ellipsis grow">{r.name}{r.sub && <span className="dim"> · {r.sub}</span>}</span>
                    {!r.dir && many && <input type="checkbox" checked={chosen.has(r.key)} readOnly tabIndex={-1} aria-hidden />}
                  </button>
                ))}
              </div>
            </>
          )}
    </Dialog>
  );
}
