// The project shelf on a project's page (server/project-shelf.ts, src/lib/project-shelf.ts): Latest on the Overview, and
// the Shelf tab with Posted (what went out, add-only, mirrored to Posted.md), Made (the project's Assets with a note on
// any of them) and Skills. Files are only opened, never renamed, moved or deleted. Every file has Copy link: a link that
// opens it formatted in the OS, behind the OS's own sign-in (not a share link).
import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { BookOpen, ExternalLink, FileText, Film, Globe, Image as ImageIcon, Link2, Music, Plus, Sparkles, X } from "lucide-react";
import { toast, useStore } from "../lib/store";
import { api, del, post, thumbUrl } from "../lib/api";
import { ask, last } from "../lib/answers";
import { ago, bytes } from "../lib/format";
import { has } from "../lib/instance";
import { Button, copyText, EmptyLine, IconButton, Loading, Menu, Sec, Seg } from "../components/ui";
import { openMenu, type MenuItem } from "../components/ContextMenu";
import { useConfirm } from "../components/Dialog";
import type { BwProject } from "../lib/projects";
import {
  PLACE_LABEL, POSTED_PLACES, fileLink, workspaceLink, type LatestFile, type MadeItem, type PostedEntry, type PostedPlace, type RepoCheckout, type SkillEntry,
} from "../lib/project-shelf";
import { openFile } from "./files";
import { BuildsPart } from "./project-builds";
import "./project-shelf.css";

type D = (a: any) => void;
const ws = (p: BwProject) => `p:${p.id}`;
/** Files open (and their links work) only where the Files area is on: a project's file opens in a file tab. */
const canOpen = () => has("files");

/** The link that opens a project's file formatted in the OS, for anyone signed in to it; none where files don't open. */
export function shelfLink(p: BwProject, path: string) {
  return p.ref && !p.demo && canOpen() ? fileLink(location.origin, { id: p.id, ref: p.ref }, path) : null;
}
export async function copyShelfLink(d: D, link: string) {
  const ok = await copyText(link);
  toast(d, ok ? "Copied." : "Couldn’t copy. Try again.", !ok);
}

/** Copy link: opens the file formatted in the OS for someone signed in. */
export function CopyLink({ p, path }: { p: BwProject; path: string }) {
  const link = shelfLink(p, path);
  return link ? <CopyUrl link={link} name={path.split("/").pop() ?? path} /> : null;
}
function CopyUrl({ link, name }: { link: string; name: string }) {
  const { d } = useStore();
  if (!canOpen()) return null;
  return <IconButton className="shelf-link" icon={<Link2 size={14} />} onClick={(e: MouseEvent) => { e.stopPropagation(); void copyShelfLink(d, link); }} label={`Copy link to ${name}`} title="Copy link: opens this file for anyone signed in here" />;
}
/** A file's menu: its ⋯ and its right-click. */
function useFileMenu(p: BwProject) {
  const { d } = useStore();
  return (path: string, more: MenuItem[] = []): MenuItem[] => {
    const link = shelfLink(p, path);
    return [...(canOpen() ? [{ label: "Open", onClick: () => open(d, p, path) }] : []), ...(link ? [{ label: "Copy link", hint: "for people signed in here", onClick: () => void copyShelfLink(d, link) }] : []), ...more];
  };
}

function useShelf<T>(p: BwProject, what: string, rev = 0) {
  const url = `/os/api/projects/${p.id}/${what}`;
  const [data, setData] = useState<T | null>(() => last<T>(url));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (p.demo) return;
    let on = true;
    ask<T>(url).then((x) => { if (on) { setData(x); setError(null); } }, (e) => { if (on) setError(e.message); });
    return () => { on = false; };
  }, [p.id, p.ref, what, rev, p.demo]);
  return { data, error };
}

const KIND_ICON = (name: string, type?: string) => {
  const t = type ?? (/\.(png|jpe?g|webp|gif|avif|heic|svg)$/i.test(name) ? "image" : /\.(mp4|mov|webm|m4v|mkv)$/i.test(name) ? "video" : /\.(mp3|wav|m4a|aac|flac|ogg|oga|weba)$/i.test(name) ? "audio" : /\.html?$/i.test(name) ? "web" : "doc");
  return t === "image" ? ImageIcon : t === "video" ? Film : t === "audio" ? Music : t === "web" ? Globe : FileText;
};
/** The Library's small picture of a file under Assets, when it's the kind that has one. */
const thumbOf = (p: BwProject, path: string, w: number) => path.startsWith("Assets/") && /\.(png|jpe?g|webp|gif|avif|heic|mp4|mov|webm|m4v)$/i.test(path) ? thumbUrl(`~${p.id}/${path.slice("Assets/".length)}`, w) : null;
function Thumb({ p, path, name, type }: { p: BwProject; path: string; name: string; type?: string }) {
  const [broken, setBroken] = useState(false);
  const Icon = KIND_ICON(name, type), pic = broken ? null : thumbOf(p, path, 120);
  return <span className="shelf-thumb" aria-hidden="true">{pic ? <img src={pic} alt="" loading="lazy" onError={() => setBroken(true)} /> : <Icon size={16} />}</span>;
}

const open = (d: D, p: BwProject, path: string) => { if (canOpen()) openFile(d, ws(p), path); };

// ── Latest (the Overview) ─────────────────────────────────
const copiesWords = (n?: number) => (n ? ` · ${n} older ${n === 1 ? "copy" : "copies"}` : "");
/** The newest files: pictures and video as tiles, everything else as rows. Nothing while the project has none. */
export function LatestStrip({ p, more }: { p: BwProject; more: ReactNode }) {
  const { d } = useStore();
  const { data, error } = useShelf<{ files: LatestFile[] }>(p, "latest?n=12");
  const menu = useFileMenu(p);
  const files = data?.files ?? [];
  const tiles = files.filter((f) => thumbOf(p, f.path, 1)).slice(0, 6), rows = files.filter((f) => !thumbOf(p, f.path, 1)).slice(0, tiles.length ? 3 : 5);
  if (p.demo || (data && !files.length && !error)) return null;
  return (
    <section className="shelf-latest" aria-label="Latest files">
      <Sec label="Latest" right={more} />
      {error ? <div className="banner alert">{error}</div> : !data ? <Loading label="Loading the newest files…" /> : <>
        {tiles.length > 0 && <div className="shelf-tiles">{tiles.map((f) => <Tile key={f.path} p={p} f={f} menu={menu(f.path)} />)}</div>}
        {rows.length > 0 && <div className="panel shelf-list">
          {rows.map((f) => (
            <div key={f.path} className="list-row shelf-row" data-ctx="" onContextMenu={(e) => openMenu(e, menu(f.path), f.name)}>
              <button type="button" className="shelf-main" onClick={() => open(d, p, f.path)} disabled={!canOpen()}>
                <Thumb p={p} path={f.path} name={f.name} />
                <span className="list-row-main"><span className="list-row-title shelf-name ellipsis">{f.name}</span><span className="list-row-meta ellipsis">{f.area}{copiesWords(f.copies)}</span></span>
              </button>
              <span className="list-row-meta">{ago(f.mtime)}</span>
              <div className="row-acts"><CopyLink p={p} path={f.path} /></div>
            </div>
          ))}
        </div>}
      </>}
    </section>
  );
}
function Tile({ p, f, menu }: { p: BwProject; f: LatestFile; menu: MenuItem[] }) {
  const { d } = useStore();
  const [broken, setBroken] = useState(false);
  const Icon = KIND_ICON(f.name);
  return <button type="button" className="tile shelf-tile" aria-label={f.name} title={`${f.name} · ${ago(f.mtime)}${copiesWords(f.copies)}`} disabled={!canOpen()}
    onClick={() => open(d, p, f.path)} data-ctx="" onContextMenu={(e) => openMenu(e, menu, f.name)}>
    {broken ? <span className="shelf-tile-file"><Icon size={22} aria-hidden="true" /><span className="ellipsis">{f.name}</span></span>
      : <img src={thumbOf(p, f.path, 320)!} alt="" loading="lazy" onError={() => setBroken(true)} />}
  </button>;
}

// ── The Shelf tab ─────────────────────────────────────────
type Part = "posted" | "made" | "skills" | "builds";
/** The row over each part: which part it is, and that part's own buttons at its right. */
export type ShelfBar = (actions?: ReactNode) => ReactNode;
export function ShelfTab({ p }: { p: BwProject }) {
  const [part, setPart] = useState<Part>("posted");
  if (p.demo) return <EmptyLine>Sample project: nothing stored.</EmptyLine>;
  const bar: ShelfBar = (actions) => (
    <div className="pj-toolbar shelf-bar">
      <Seg className="shelf-seg" label="Shelf" value={part} onChange={setPart}
        options={[{ id: "posted", label: "Posted" }, { id: "made", label: "Made" }, { id: "builds", label: "Builds" }, { id: "skills", label: "Skills" }]} />
      {actions && <span className="shelf-bar-acts">{actions}</span>}
    </div>
  );
  return (
    <div className="shelf">
      {part === "posted" && <PostedPart p={p} bar={bar} />}
      {part === "made" && <MadePart p={p} bar={bar} />}
      {part === "builds" && <BuildsPart p={p} bar={bar} />}
      {part === "skills" && <SkillsPart p={p} bar={bar} />}
    </div>
  );
}

// ── Posted ────────────────────────────────────────────────
type PostedFile = { state: "written" | "stale" | "not-ours" | "offline" | "none" | "failed"; path: string };
/** How Posted.md in the project's folder stands, said only when it isn't simply kept up to date. */
const FILE_WORDS: Partial<Record<PostedFile["state"], string>> = {
  stale: "Posted.md in the project folder is behind this list. It's written again with the next entry.",
  "not-ours": "There's already a Posted.md in the project folder that the OS didn't write, so the OS leaves it alone. This list is still saved here.",
  offline: "The project folder isn't reachable right now, so Posted.md waits. This list is still saved here.",
  failed: "Posted.md couldn't be written just now. This list is still saved here, and the file is written again with the next entry.",
};
/** "2026-12-04" as people read it, never shifted by a time zone. */
const dayWords = (date: string) => {
  const at = new Date(`${date}T12:00:00Z`);
  return Number.isNaN(at.getTime()) ? date : at.toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", ...(date.slice(0, 4) === String(new Date().getFullYear()) ? {} : { year: "numeric" as const }) });
};
function PostedPart({ p, bar }: { p: BwProject; bar: ShelfBar }) {
  const { d } = useStore();
  const [rev, setRev] = useState(0);
  const { data, error } = useShelf<{ posted: PostedEntry[]; file: PostedFile }>(p, "posted", rev);
  const [adding, setAdding] = useState(false);
  const menu = useFileMenu(p);
  const entries = data?.posted ?? [];
  return (
    <>
      {bar(!adding && <>
        <Button size="sm" icon={<Plus size={13} />} onClick={() => setAdding(true)}>Log a post</Button>
        {data?.file.state === "written" && shelfLink(p, "Posted.md") && <Menu label="More" align="end" items={[
          { label: "Open Posted.md", hint: "kept from this list", onClick: () => open(d, p, "Posted.md") },
          { label: "Copy link to Posted.md", onClick: () => void copyShelfLink(d, shelfLink(p, "Posted.md")!) }]} />}
      </>)}
      {data && FILE_WORDS[data.file.state] && <div className="banner shelf-banner">{FILE_WORDS[data.file.state]}</div>}
      {adding && <PostedForm p={p} onDone={(saved) => { setAdding(false); if (saved) setRev((r) => r + 1); }} d={d} />}
      {error && <div className="banner alert shelf-banner">{error}</div>}
      {!data && !error ? <Loading />
        : !entries.length ? !adding && <div className="panel"><EmptyLine>Nothing logged yet. Log what goes out, so nothing gets made or sent twice.</EmptyLine></div>
        : (
          <ol className="panel shelf-list shelf-posted">
            {entries.map((e) => (
              <li key={e.id} className="list-row shelf-entry">
                <div className="list-row-main">
                  <span className="list-row-title shelf-what">{e.url ? <a href={e.url} target="_blank" rel="noreferrer noopener">{e.what} <ExternalLink size={12} aria-hidden="true" /></a> : e.what}</span>
                  <span className="list-row-meta">{PLACE_LABEL[e.where]} · {e.auto ? "Logged by the OS" : `By ${e.by}`}</span>
                  {e.note && <span className="shelf-entry-note">{e.note}</span>}
                  {e.files.length > 0 && <span className="shelf-files">
                    {e.files.map((f) => <button key={f} type="button" className="linkish shelf-file" onClick={() => open(d, p, f)} disabled={!canOpen()} title={`Open ${f.split("/").pop()}`}
                      data-ctx="" onContextMenu={(ev) => openMenu(ev, menu(f), f.split("/").pop() ?? f)}>{f.split("/").pop()}</button>)}
                  </span>}
                </div>
                <span className="list-row-meta">{dayWords(e.date)}</span>
              </li>
            ))}
          </ol>
        )}
    </>
  );
}

function PostedForm({ p, d, onDone }: { p: BwProject; d: D; onDone: (saved: boolean) => void }) {
  const [what, setWhat] = useState("");
  const [where, setWhere] = useState<PostedPlace>("instagram");
  const [url, setUrl] = useState("");
  const [date, setDate] = useState(() => new Date().toLocaleDateString("en-CA"));
  const [files, setFiles] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [ref] = useState(p.ref); // the folder this form was opened on: another that takes the id meanwhile gets nothing
  const recent = useShelf<{ files: LatestFile[] }>(p, "latest?n=200&copies=all").data?.files ?? [];
  const save = async () => {
    setBusy(true);
    try {
      const r = await post<{ duplicate: boolean }>(`/os/api/projects/${p.id}/posted`, { what, where, url: url.trim() || undefined, date, files, note, projectRef: ref });
      toast(d, r.duplicate ? "That was already logged a moment ago" : "Logged in Posted");
      onDone(true);
    } catch (e: any) { toast(d, e.message, true); }
    setBusy(false);
  };
  return (
    <form className="panel panel-body shelf-form" onSubmit={(e) => { e.preventDefault(); if (what.trim()) save(); }}>
      <label className="field"><span className="label">What went out</span><input className="input" value={what} maxLength={180} onChange={(e) => setWhat(e.target.value)} placeholder="Launch teaser reel" autoFocus /></label>
      <label className="field"><span className="label">Where</span>
        <select className="select" value={where} onChange={(e) => setWhere(e.target.value as PostedPlace)}>{POSTED_PLACES.map((x) => <option key={x} value={x}>{PLACE_LABEL[x]}</option>)}</select>
      </label>
      <label className="field"><span className="label">Link (optional)</span><input className="input" value={url} inputMode="url" onChange={(e) => setUrl(e.target.value)} placeholder="https://…" /></label>
      <label className="field"><span className="label">Date</span><input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
      <div className="field shelf-form-wide"><span className="label">Files it was made from (optional)</span>
        {files.length > 0 && <div className="shelf-picked">{files.map((f) => <span key={f} className="chip">{f.split("/").pop()}<button type="button" className="shelf-chip-x" aria-label={`Take ${f} off`} onClick={() => setFiles(files.filter((x) => x !== f))}><X size={11} /></button></span>)}</div>}
        <select className="select" value="" onChange={(e) => { const v = e.target.value; if (v && !files.includes(v)) setFiles([...files, v]); }} disabled={!recent.length}>
          <option value="">{recent.length ? "Add a file…" : "No files in the project yet"}</option>
          {recent.filter((f) => !files.includes(f.path)).map((f) => <option key={f.path} value={f.path}>{f.path.replaceAll("/", " / ")}</option>)}
        </select>
      </div>
      <label className="field shelf-form-wide"><span className="label">Note (optional)</span><input className="input" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} /></label>
      <div className="shelf-form-wide shelf-actions">
        <span className="shelf-say">Entries can't be taken off later.</span>
        <Button kind="ghost" size="sm" onClick={() => onDone(false)} disabled={busy}>Cancel</Button>
        <Button kind="primary" size="sm" type="submit" disabled={busy || !what.trim()}>Log it</Button>
      </div>
    </form>
  );
}

// ── Made ──────────────────────────────────────────────────
function MadePart({ p, bar }: { p: BwProject; bar: ShelfBar }) {
  const { d } = useStore();
  const [rev, setRev] = useState(0);
  const { data, error } = useShelf<{ made: MadeItem[] }>(p, "made", rev);
  const posted = useShelf<{ posted: PostedEntry[] }>(p, "posted", rev).data?.posted ?? [];
  const [editing, setEditing] = useState<string | null>(null);
  const menu = useFileMenu(p);
  const items = data?.made ?? [];
  return (
    <>
      {bar()}
      {error && <div className="banner alert shelf-banner">{error}</div>}
      {!data && !error ? <Loading />
        : !items.length ? <div className="panel"><EmptyLine>Nothing made yet. What Studio, the crew or an upload saves into this project shows here.</EmptyLine></div>
        : (
          <div className="panel shelf-list">
            {items.map((m) => {
              const tied = m.note?.posted ? posted.find((e) => e.id === m.note!.posted) : null;
              const said = [m.note?.text, tied && `Posted: ${tied.what} (${PLACE_LABEL[tied.where]}, ${dayWords(tied.date)})`].filter(Boolean).join(" · ");
              const items = menu(m.path, ["sep", { label: m.note ? "Change note" : "Add note", onClick: () => setEditing(m.path) }]);
              return (
                <div key={m.path} className="shelf-made">
                  <div className="list-row shelf-row" data-ctx="" onContextMenu={(e) => openMenu(e, items, m.name)}>
                    <button type="button" className="shelf-main" onClick={() => open(d, p, m.path)} disabled={!canOpen()}>
                      <Thumb p={p} path={m.path} name={m.name} type={m.type} />
                      <span className="list-row-main"><span className="list-row-title shelf-name ellipsis">{m.name}</span>
                        <span className="list-row-meta shelf-meta">{said || (m.maker ? `${m.maker}${m.tool ? ` (${m.tool})` : ""}` : bytes(m.size))}</span></span>
                    </button>
                    <span className="list-row-meta">{ago(m.mtime)}</span>
                    <div className="row-acts"><CopyLink p={p} path={m.path} /><Menu label={`More for ${m.name}`} items={items} title={m.name} align="end" /></div>
                  </div>
                  {editing === m.path && <MadeNoteForm p={p} item={m} posted={posted} onDone={(saved) => { setEditing(null); if (saved) setRev((r) => r + 1); }} />}
                </div>
              );
            })}
          </div>
        )}
    </>
  );
}

function MadeNoteForm({ p, item, posted, onDone }: { p: BwProject; item: MadeItem; posted: PostedEntry[]; onDone: (saved: boolean) => void }) {
  const { d } = useStore();
  const [text, setText] = useState(item.note?.text ?? "");
  const [tie, setTie] = useState(item.note?.posted ?? "");
  const [busy, setBusy] = useState(false);
  const [ref] = useState(p.ref);
  const save = async () => {
    setBusy(true);
    try { await post(`/os/api/projects/${p.id}/made/note`, { path: item.path, note: text, posted: tie || null, projectRef: ref }); onDone(true); }
    catch (e: any) { toast(d, e.message, true); }
    setBusy(false);
  };
  return (
    <form className="shelf-note-form" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <input className="input" value={text} maxLength={300} onChange={(e) => setText(e.target.value)} placeholder="Used in the launch reel" aria-label={`Note on ${item.name}`} autoFocus />
      {posted.length > 0 && (
        <select className="select" value={tie} onChange={(e) => setTie(e.target.value)} aria-label="Tie it to a Posted entry">
          <option value="">Not tied to a post</option>
          {posted.map((e) => <option key={e.id} value={e.id}>{dayWords(e.date)} · {e.what} ({PLACE_LABEL[e.where]})</option>)}
        </select>
      )}
      <div className="shelf-actions">
        <Button kind="ghost" size="sm" disabled={busy} onClick={() => onDone(false)}>Cancel</Button>
        <Button kind="primary" size="sm" type="submit" disabled={busy}>Save note</Button>
      </div>
    </form>
  );
}

// ── Skills ────────────────────────────────────────────────
function SkillsPart({ p, bar }: { p: BwProject; bar: ShelfBar }) {
  const { d } = useStore();
  const [rev, setRev] = useState(0);
  const { data, error } = useShelf<{ skills: SkillEntry[]; repo: string | null; checkouts: RepoCheckout[] }>(p, "skills", rev);
  const [adding, setAdding] = useState(false);
  const confirm = useConfirm();
  const remove = async (s: SkillEntry) => {
    if (!(await confirm({ title: `Take “${s.name}” off the skills list?`, body: "It comes off this project’s list, so agents working on the project stop seeing it there. The skill itself isn’t touched.", yes: "Take off", danger: true }))) return;
    try { await del(`/os/api/projects/${p.id}/skills/${s.id}`); setRev((r) => r + 1); } catch (e: any) { toast(d, e.message, true); }
  };
  const openIn = (c: RepoCheckout, path: string) => { if (!canOpen()) return; openFile(d, "project" in c.open ? ws(p) : c.open.ws, path); };
  const linkIn = (c: RepoCheckout, path: string) => ("project" in c.open ? fileLink(location.origin, { id: p.id, ref: p.ref ?? "" }, path) : workspaceLink(location.origin, c.open.ws, path));
  return (
    <>
      {bar(!adding && <Button size="sm" icon={<Plus size={13} />} onClick={() => setAdding(true)}>Add a skill</Button>)}
      {adding && <SkillForm p={p} onDone={(saved) => { setAdding(false); if (saved) setRev((r) => r + 1); }} />}
      {error && <div className="banner alert shelf-banner">{error}</div>}
      {!data && !error ? <Loading /> : data && (
        <>
          {data.skills.length ? (
            <ul className="panel shelf-list">
              {data.skills.map((s) => {
                const items: MenuItem[] = [{ label: "Copy where it lives", hint: s.where, onClick: () => void copyShelfLink(d, s.where) }, "sep", { label: "Take off", danger: true, onClick: () => void remove(s) }];
                return <li key={s.id} className="list-row shelf-entry" data-ctx="" onContextMenu={(e) => openMenu(e, items, s.name)}>
                  <span className="shelf-thumb" aria-hidden="true"><Sparkles size={15} /></span>
                  <div className="list-row-main"><span className="list-row-title shelf-skill">{s.name}</span><span className="list-row-meta">{s.when}</span></div>
                  <div className="row-acts"><Menu label={`More for ${s.name}`} items={items} title={s.name} align="end" /></div>
                </li>;
              })}
            </ul>
          ) : !adding && <div className="panel"><EmptyLine>No skills listed yet. List the ones agents should use here, and when to reach for each.</EmptyLine></div>}
          {data.checkouts.map((c) => (
            <section key={`${JSON.stringify(c.open)}:${c.root}`} className="shelf-checkout">
              <Sec label="From the Repo" help={c.where} />
              {c.skills.length || c.guides.length || c.contributing ? (
                <ul className="panel shelf-list">
                  {c.contributing && <RepoFile name="How to make a change" meta="Read this before changing anything" icon={<BookOpen size={15} />} onOpen={() => openIn(c, c.contributing!)} link={linkIn(c, c.contributing)} file="CONTRIBUTING.md" className="shelf-contributing" />}
                  {c.guides.map((g) => <RepoFile key={g} name={g.split("/").pop() ?? g} meta="Guide" icon={<FileText size={15} />} onOpen={() => openIn(c, g)} link={linkIn(c, g)} file={g.split("/").pop() ?? g} />)}
                  {c.skills.map((s) => <RepoFile key={s.path} name={s.name} meta={s.when} icon={<Sparkles size={15} />} onOpen={() => openIn(c, s.path)} />)}
                </ul>
              ) : <div className="muted shelf-empty">This checkout has no .claude/skills or AGENTS.md.</div>}
            </section>
          ))}
          {data.repo && !data.checkouts.length && <div className="muted shelf-empty">No checkout of {data.repo} was found in this project’s folder or the Files workspaces, so its skills can’t be listed here. Git keeps those with the code.</div>}
        </>
      )}
    </>
  );
}

function RepoFile({ name, meta, icon, onOpen, link, file, className }: { name: string; meta?: string; icon: ReactNode; onOpen: () => void; link?: string; file?: string; className?: string }) {
  return <li className={`list-row shelf-row${className ? ` ${className}` : ""}`}>
    <button type="button" className="shelf-main" onClick={onOpen} disabled={!canOpen()}>
      <span className="shelf-thumb" aria-hidden="true">{icon}</span>
      <span className="list-row-main"><span className="list-row-title shelf-name">{name}</span>{meta && <span className="list-row-meta">{meta}</span>}</span>
    </button>
    {link && <div className="row-acts"><CopyUrl link={link} name={file ?? name} /></div>}
  </li>;
}

function SkillForm({ p, onDone }: { p: BwProject; onDone: (saved: boolean) => void }) {
  const { d } = useStore();
  const [name, setName] = useState(""), [where, setWhere] = useState(""), [when, setWhen] = useState("");
  const [busy, setBusy] = useState(false);
  const [ref] = useState(p.ref);
  const save = async () => {
    setBusy(true);
    try { await post(`/os/api/projects/${p.id}/skills`, { name, where, when, projectRef: ref }); onDone(true); } catch (e: any) { toast(d, e.message, true); }
    setBusy(false);
  };
  return (
    <form className="panel panel-body shelf-form" onSubmit={(e) => { e.preventDefault(); if (name.trim() && where.trim() && when.trim()) save(); }}>
      <label className="field"><span className="label">Skill</span><input className="input" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="help-training-videos" autoFocus /></label>
      <label className="field"><span className="label">Where it lives</span><input className="input" value={where} maxLength={300} onChange={(e) => setWhere(e.target.value)} placeholder="~/.claude/skills/help-training-videos" /></label>
      <label className="field shelf-form-wide"><span className="label">When to use it</span><input className="input" value={when} maxLength={200} onChange={(e) => setWhen(e.target.value)} placeholder="Making the app's how-to videos" /></label>
      <div className="shelf-form-wide shelf-actions">
        <Button kind="ghost" size="sm" onClick={() => onDone(false)} disabled={busy}>Cancel</Button>
        <Button kind="primary" size="sm" type="submit" disabled={busy || !name.trim() || !where.trim() || !when.trim()}>Add it</Button>
      </div>
    </form>
  );
}

