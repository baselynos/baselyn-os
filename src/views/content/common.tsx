// Shared pieces for the Content workspace views.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, FileAudio, FileText, Film, ImageIcon, ListFilter, Search, X } from "lucide-react";
import { api, contentThumbUrl, post, thumbUrl, type CAsset, type Project, type ProjectDetail } from "../../lib/api";
import { ask, last } from "../../lib/answers";
import { useData } from "../../lib/data";
import { LogoMark } from "../../components/Logo";
import { Button, copyText, EmptyLine, IconButton, Loading, Popover, Seg } from "../../components/ui";
import "./content.css";

// Stages grouped so a long pipeline reads at a glance.
export const LANES = [
  { id: "develop", label: "Develop", statuses: ["idea", "research", "script"] },
  { id: "produce", label: "Produce", statuses: ["ready-to-record", "media-ingest"] },
  { id: "post", label: "Post", statuses: ["rough-cut", "review", "ready-to-publish"] },
  { id: "published", label: "Published", statuses: ["published"] },
] as const;
export const laneOf = (status: string) => LANES.find((l) => (l.statuses as readonly string[]).includes(status))?.id ?? "develop";

export function useStatusLabel() {
  const { content } = useData();
  return useCallback((id: string) => content?.statuses.find((s) => s.id === id)?.label ?? id, [content]);
}

/** A button that opens a small box of controls (a Filter, a maker's Options): the shared Popover with its opener.
 *  `text` is what the button says, which is where the choice that's on shows. */
export function PopButton({ text, label, icon, kind, size, width = 360, align = "start", pressed, disabled, children }: {
  text: ReactNode; label: string; icon?: ReactNode; kind?: "default" | "ghost"; size?: "sm" | "md"; width?: number; align?: "start" | "end"; pressed?: boolean; disabled?: boolean; children: ReactNode;
}) {
  const [at, setAt] = useState<HTMLButtonElement | null>(null);
  return (
    <>
      <Button kind={kind} size={size} icon={icon} pressed={pressed} disabled={disabled} title={label} aria-label={typeof text === "string" ? `${label}: ${text}` : label} aria-haspopup="dialog" aria-expanded={!!at}
        onClick={(e) => { const b = e.currentTarget; setAt((x) => (x ? null : b)); }}>{text}</Button>
      {at && <Popover anchor={at} label={label} width="fit" align={align} onClose={() => setAt(null)}><div className="pop-form" style={{ width }}>{children}</div></Popover>}
    </>
  );
}
/** A menu button's words with the little arrow that says it opens a list. */
export const Drop = ({ children }: { children: ReactNode }) => <><span className="ellipsis">{children}</span><ChevronDown size={12} className="drop-chev" aria-hidden="true" /></>;
/** A list's filters behind one button that says how many are on (rule 7 of the page rules). */
export function FilterButton({ on, children, width }: { on: number; children: ReactNode; width?: number }) {
  return <PopButton text={on ? `Filter · ${on}` : "Filter"} label="Filter" icon={<ListFilter size={13} />} pressed={on > 0} width={width} align="end">{children}</PopButton>;
}

/** A video's own picture (the thumbnail he chose, else A, else B), or a quiet film tile. */
export function VideoThumb({ p }: { p: Project }) {
  const t = p.fields.thumbnails, id = (t?.chosen && t[t.chosen]) || t?.a || t?.b;
  const [bad, setBad] = useState(false);
  return <span className="vid-thumb" aria-hidden="true">{id && !bad ? <img src={contentThumbUrl(id, 240)} alt="" loading="lazy" onError={() => setBad(true)} /> : <Film size={16} />}</span>;
}

export const who = (actor: string) => (actor === "bruce" ? "You" : actor === "editor" ? "Editor" : actor === "system" ? "System" : actor.charAt(0).toUpperCase() + actor.slice(1));

// One project's full record, refreshed every 10 s while visible so agent changes show up without a reload.
export function useProject(id: string) {
  const [data, setData] = useState<ProjectDetail | null>(() => last<ProjectDetail>(`/os/api/content/${id}`));
  const [error, setError] = useState<string | null>(null);
  const tick = useRef(0);
  const load = useCallback(async () => {
    const n = ++tick.current;
    try { const d = await ask<ProjectDetail>(`/os/api/content/${id}`); if (n === tick.current) { setData(d); setError(null); } }
    catch (e: any) { if (n === tick.current) setError(e.message); }
  }, [id]);
  useEffect(() => {
    load();
    const t = setInterval(() => document.visibilityState === "visible" && load(), 10_000);
    // polling pauses while the tab is hidden; catch up the moment it is looked at again
    const back = () => document.visibilityState === "visible" && load();
    document.addEventListener("visibilitychange", back);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", back); };
  }, [load]);
  return { data, error, reload: load, setData };
}

export function KindIcon({ kind, size = 16 }: { kind: string; size?: number }) {
  if (kind === "video") return <Film size={size} />;
  if (kind === "image") return <ImageIcon size={size} />;
  if (kind === "audio") return <FileAudio size={size} />;
  return <FileText size={size} />;
}

export function AssetThumb({ a, w = 240, className = "" }: { a: CAsset; w?: number; className?: string }) {
  const [bad, setBad] = useState(false);
  if ((a.kind === "image" || a.kind === "video") && !a.missing && !bad) {
    return <img className={className} src={contentThumbUrl(a.id, w)} alt="" loading="lazy" onError={() => setBad(true)} />;
  }
  return <span className={`thumb-ph ${className}`}><LogoMark badge={<KindIcon kind={a.kind} size={12} />} /></span>;
}

// Pick files for a note or need: this project's own files, or anything in the Library (linked, never copied).
export function AssetPicker({ projectId, assets, chosen, onToggle, onClose }: {
  projectId: string; assets: CAsset[]; chosen: string[]; onToggle: (a: CAsset) => void; /** closes it, where it isn't in a dialog of its own */ onClose?: () => void;
}) {
  const [tab, setTab] = useState<"project" | "library">("project");
  const [q, setQ] = useState("");
  const [lib, setLib] = useState<{ path: string; name: string; type: string }[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    if (tab !== "library" || lib) return;
    api<any[]>("/os/api/library/list?folder=&recursive=1&limit=600").then((l) => setLib(l.map((x) => ({ path: x.path, name: x.name, type: x.type })))).catch(() => setLib([]));
  }, [tab]);
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const match = (s: string) => terms.every((t) => s.toLowerCase().includes(t));
  const shownProject = assets.filter((a) => match(`${a.name} ${a.rel} ${a.tags.join(" ")}`));
  const shownLib = useMemo(() => (lib ?? []).filter((x) => match(x.path)).slice(0, 120), [lib, q]);
  const pickLibrary = async (path: string) => {
    setBusy(path);
    try { onToggle(await post<CAsset>(`/os/api/content/${projectId}/assets/library`, { path })); } finally { setBusy(null); }
  };
  return (
    <div className="picker" onKeyDown={(e) => { if (e.key === "Escape") onClose?.(); }}>
      <div className="picker-head">
        <Seg label="Where from" value={tab} onChange={setTab} options={[{ id: "project", label: "This Project" }, { id: "library", label: "Library" }]} />
        <label className="search-field picker-q"><Search size={13} /><input className="input" type="search" aria-label="Filter files" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter…" /></label>
        {onClose && <IconButton label="Close" icon={<X size={14} />} onClick={onClose} />}
      </div>
      <div className="picker-grid">
        {tab === "project" && shownProject.map((a) => (
          <button key={a.id} type="button" aria-pressed={chosen.includes(a.id)} className={`pick ${chosen.includes(a.id) ? "on" : ""}`} onClick={() => onToggle(a)} title={a.rel}>
            <AssetThumb a={a} w={200} /><span className="ellipsis">{a.name}</span>
          </button>
        ))}
        {tab === "project" && !shownProject.length && <EmptyLine>No files on this project yet. Upload in Media, or pick from the Library.</EmptyLine>}
        {tab === "library" && !lib && <Loading label="Loading the Library…" />}
        {tab === "library" && shownLib.map((x) => {
          const on = assets.some((a) => a.rootId === "library" && a.rel === x.path && chosen.includes(a.id));
          return (
            <button key={x.path} type="button" aria-pressed={on} className={`pick ${on ? "on" : ""}`} disabled={busy === x.path} onClick={() => pickLibrary(x.path)} title={x.path}>
              {x.type === "image" ? <img src={thumbUrl(x.path, 200)} alt="" loading="lazy" /> : <span className="thumb-ph"><LogoMark badge={<KindIcon kind={x.type} size={12} />} /></span>}
              <span className="ellipsis">{x.name}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** What to say after a Copy button: `what` ("Link copied") when it did, else that it didn't (toast's own two arguments). */
export const copy = async (text: string, what: string): Promise<[string, boolean]> =>
  (await copyText(text)) ? [what, false] : ["Couldn't copy it. Select the text and copy it.", true];
