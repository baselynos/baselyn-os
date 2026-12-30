// Ideas: an inbox for everything worth coming back to. Paste one link or fifty (⌘V anywhere here); each becomes a
// card with its preview. Videos land in Watch Later with their length at 1× and 2×, and "Rank my queue" sorts
// them into must-watch / worth it / skim at 2× / skip with a reason each. A video is watched, skipped, or watched for
// you (server/watch-for-me.ts); one left for a month moves to Old. src/lib/ideas.ts says which list each idea is on.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Archive, Check, Clapperboard, Clock, ExternalLink, Eye, FolderInput, FolderPlus, Loader2, MoreHorizontal, NotebookPen, Plus, RotateCcw, Search, SkipForward, Sparkles } from "lucide-react";
import { HelperPick, useModel, useThinkers } from "../../components/HelperPick";
import { api, patch, post, projectTab, type Idea, type Priority } from "../../lib/api";
import { ask, last } from "../../lib/answers";
import { OLD_DAYS, shelfOf, type Shelf } from "../../lib/ideas";
import { toast, useStore } from "../../lib/store";
import { useData } from "../../lib/data";
import { ago } from "../../lib/format";
import { openMenuFrom, type MenuItem } from "../../components/ContextMenu";
import { LinkCard, Thumb, fmtMinutes, hostOf, metaLine } from "./linkcard";
import { NewProjectDialog } from "./new-project";
import { FilterButton, PopButton, who } from "./common";
import { FilmClips } from "./film";
import { useDownloadCount, useDownloads, YouTubeDownloads } from "./youtube";
import { stock } from "../../lib/instance";
import { Button, EmptyLine, Field, IconButton, Loading, PageHead, Sec, Tabs } from "../../components/ui";
import "./content.css";

const PRI: Record<Priority, { label: string; order: number }> = {
  must: { label: "Must watch", order: 0 }, worth: { label: "Worth it", order: 1 }, skim: { label: "Skim", order: 2 }, skip: { label: "Skip", order: 3 },
};
const SPEED: Record<string, number> = { "1x": 1, "1.5x": 1.5, "2x": 2 };
const keep = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch {} };
const load = (k: string, d = "") => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };

const underway = (i: Idea) => i.takeawayState === "queued" || i.takeawayState === "working";
type Tab = "watch" | "film" | "script" | "shoot" | "saved" | "downloads";

export function useIdeas() {
  const [ideas, setIdeas] = useState<Idea[] | null>(() => last<Idea[]>("/os/api/content/ideas"));
  const reload = useCallback(() => ask<Idea[]>("/os/api/content/ideas").then(setIdeas).catch(() => setIdeas([])), []);
  useEffect(() => { reload(); }, [reload]);
  // previews arrive in the background: re-check while any are on their way
  // (and, less often, while one is being watched for you)
  const waiting = ideas?.some((i) => i.url && !i.preview) ?? false, watching = ideas?.some(underway) ?? false;
  useEffect(() => {
    if (!waiting && !watching) return;
    const t = setTimeout(reload, waiting ? 2500 : 8000);
    return () => clearTimeout(t);
  }, [waiting, watching, ideas, reload]);
  return { ideas, reload, setIdeas };
}

export function IdeasView() {
  const { d } = useStore();
  const [tab, setTab] = useState<Tab>(() => (load("bwos.ideas.tab", "watch") as any));
  const { projects } = useData();
  const { ideas, reload, setIdeas } = useIdeas();
  const [q, setQ] = useState("");
  const [site, setSite] = useState("all");
  const downloading = useDownloadCount();
  const [paste, setPaste] = useState("");
  const [link, setLink] = useState(""); // pasted in Downloads: kept while another tab is open
  const [busy, setBusy] = useState(false);
  const [promoting, setPromoting] = useState<Idea | null>(null);
  useEffect(() => keep("bwos.ideas.tab", tab), [tab]);

  const save = async (text: string) => {
    if (!text.trim()) return;
    setBusy(true);
    try {
      const r = await post<{ added: Idea[]; skipped: string[] }>("/os/api/content/ideas/paste", { text });
      const vids = r.added.filter((i) => i.queue).length;
      toast(d, r.added.length ? `Saved ${r.added.length}${vids ? `, ${vids} to Watch Later` : ""}${r.skipped.length ? ` · ${r.skipped.length} already saved` : ""}` : `Already saved (${r.skipped.length})`);
      setPaste("");
      reload();
    } catch (e: any) { toast(d, e.message, true); } finally { setBusy(false); }
  };

  // ⌘V anywhere on this page (outside a text box) saves whatever links were copied
  useEffect(() => {
    const on = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement;
      if (t?.closest?.("input, textarea, [contenteditable]")) return;
      if ([...(e.clipboardData?.items ?? [])].some((i) => i.type.startsWith("image/"))) {
        toast(d, "Screenshots go on a Board. Opening Boards");
        d({ type: "contentMode", mode: "boards" });
        return;
      }
      const text = e.clipboardData?.getData("text") ?? "";
      if (!text.trim()) return;
      e.preventDefault();
      save(text);
    };
    document.addEventListener("paste", on);
    return () => document.removeEventListener("paste", on);
  }, []);

  const upd = async (i: Idea, body: any, msg?: string) => {
    setIdeas((xs) => xs?.map((x) => (x.id === i.id ? { ...x, ...optimistic(body) } : x)) ?? null);
    try { await patch(`/os/api/content/ideas/${i.id}`, body); if (msg) toast(d, msg); reload(); } catch (e: any) { toast(d, e.message, true); reload(); }
  };
  const match = (i: Idea) => {
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return true;
    const hay = [i.title, i.note, i.url, i.tags.join(" "), i.preview?.title, i.preview?.description, i.preview?.site, i.preview?.author, i.reason].filter(Boolean).join(" ").toLowerCase();
    return terms.every((t) => hay.includes(t));
  };
  const list = (ideas ?? []).filter(match);
  const count = (ideas ?? []).reduce((m, i) => ({ ...m, [shelfOf(i)]: (m[shelfOf(i)] ?? 0) + 1 }), {} as Partial<Record<Shelf, number>>);
  // Film, Scripts and Shoot Cards show once there are any
  const at: Tab = (tab === "film" || tab === "script" || tab === "shoot") && ideas && !count[tab] ? "watch" : tab;
  const shown = list.filter((i) => at === "watch" ? ["watch", "watched", "old"].includes(shelfOf(i)) : shelfOf(i) === at);
  const watchFor = async (i: Idea) => {
    try { await post(`/os/api/content/ideas/${i.id}/watch`, {}); toast(d, "On it. You'll get a note when it's ready."); } catch (e: any) { toast(d, e.message, true); }
    reload();
  };
  return (
    <div className="page ideas">
      {/* personal capture (tasks, reminders, the phones' clipboard) has its own view; this is for content sources */}
      <PageHead title="Ideas & Sources"
        help="Links, videos and notes worth coming back to. Paste one link or a whole pile anywhere on this page. Videos go to Watch Later."
        actions={<Button kind="ghost" icon={<NotebookPen size={13} />} title="Tasks, reminders and the phones' clipboard (⌘⇧J)" onClick={() => d({ type: "jotMode", mode: "all" })}>Jot</Button>} />
      {at !== "downloads" && <div className="paste-box">
        <textarea data-draft="" className="textarea" rows={1} aria-label="Paste links or jot a note" placeholder="Paste links, or write a note" value={paste} onChange={(e) => setPaste(e.target.value)}
          onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") save(paste); }} />
        <Button kind="primary" disabled={busy || !paste.trim()} icon={busy ? <Loader2 size={13} className="spin" /> : <Plus size={13} />} onClick={() => save(paste)}>Save</Button>
      </div>}
      <Tabs label="Ideas lists" value={at} onChange={(t) => { setTab(t); setSite("all"); }} items={[
        { id: "watch" as Tab, label: "Watch Later", count: count.watch ?? 0, countLabel: `${count.watch ?? 0} to watch` },
        ...(count.film ? [{ id: "film" as Tab, label: "Film" }] : []),
        ...(count.script ? [{ id: "script" as Tab, label: "Scripts" }] : []),
        ...(count.shoot ? [{ id: "shoot" as Tab, label: "Shoot Cards" }] : []),
        { id: "saved" as Tab, label: "Saved" },
        { id: "downloads" as Tab, label: "Downloads", count: downloading, countLabel: `${downloading} downloading`, countNew: true },
      ]} />
      {at !== "downloads" && !!ideas?.length && <div className="find-bar">
        <label className="search-field"><Search size={13} /><input className="input" type="search" aria-label="Search ideas" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" /></label>
        {at === "watch" ? <RankButton all={ideas} reload={reload} /> : at === "saved" && <SiteFilter items={shown} site={site} onSite={setSite} />}
      </div>}
      {at === "downloads" ? <YouTubeDownloads url={link} setUrl={setLink} /> : !ideas ? <Loading label="Loading ideas…" />
        : at === "watch" ? <WatchLater items={shown} upd={upd} watchFor={watchFor} onPromote={setPromoting} />
        : at === "film" ? <FilmClips items={shown.filter((i) => i.url !== "__archived__")} videos={projects} onArchive={(i) => upd(i, { archived: true }, "Archived")} />
        : <Saved key={at} items={shown} site={at === "saved" ? site : "all"} upd={upd} onPromote={setPromoting} />}
      {promoting && <NewProjectDialog fromIdea={promoting} onClose={() => { setPromoting(null); reload(); }} />}
    </div>
  );
}

const optimistic = (b: any): Partial<Idea> => ({
  ...(typeof b.watched === "boolean" ? { watchedAt: b.watched ? new Date().toISOString() : null } : {}),
  ...(b.queue === true ? { queue: true, watchedAt: null, skippedAt: null, queuedAt: new Date().toISOString() } : b.queue === false ? { queue: false } : {}),
  ...(b.skipped === true ? { skippedAt: new Date().toISOString() } : {}),
  ...(b.watched === false ? { queuedAt: new Date().toISOString() } : {}),
  ...("priority" in b ? { priority: b.priority } : {}), ...("speed" in b ? { speed: b.speed } : {}),
  ...(typeof b.archived === "boolean" && b.archived ? { queue: false, url: "__archived__" } : {}),
});

function sortQueue(a: Idea, b: Idea) {
  const pa = a.priority ? PRI[a.priority].order : 1.5, pb = b.priority ? PRI[b.priority].order : 1.5;
  if (pa !== pb) return pa - pb;
  if (a.rankN != null && b.rankN != null) return a.rankN - b.rankN;
  return b.createdAt.localeCompare(a.createdAt);
}

// Who ranks the queue, on what, behind one button: it reads every video in it and gives each a rank and a reason.
function RankButton({ all, reload }: { all: Idea[]; reload: () => void }) {
  const { d } = useStore();
  const thinkers = useThinkers() ?? []; // the shared list every picker follows (HelperPick)
  const [via, setVia] = useState(() => load("bwos.rank.via", "codex"));
  const [model, setModel] = useModel(via);
  const [focus, setFocus] = useState(() => load("bwos.rank.focus", stock("Shipping Bruce Works videos; building AI systems for regular people and small businesses", "")));
  const [projects, setProjects] = useState(() => load("bwos.rank.projects", "1") === "1");
  const [ranking, setRanking] = useState(false);
  useEffect(() => keep("bwos.rank.via", via), [via]);
  useEffect(() => keep("bwos.rank.focus", focus), [focus]);
  useEffect(() => keep("bwos.rank.projects", projects ? "1" : "0"), [projects]);
  const lastRank = all.filter((i) => i.rankedAt && i.rankedBy && i.rankedBy !== "bruce").sort((a, b) => (b.rankedAt ?? "").localeCompare(a.rankedAt ?? ""))[0];
  const rank = async () => {
    setRanking(true);
    try {
      const r = await post<{ ranked: number; by: string }>("/os/api/content/ideas/rank", { via, model, focus, projects });
      toast(d, `Ranked ${r.ranked} videos (${r.by})`);
      reload();
    } catch (e: any) { toast(d, e.message, true); } finally { setRanking(false); }
  };
  const any = all.some((i) => shelfOf(i) === "watch");
  return (
    <PopButton text={ranking ? "Ranking…" : "Rank"} label="Rank the queue" align="end" disabled={ranking || !any} icon={ranking ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />}>
      <Field label="What you're focused on" hint="It also sees each video's title, channel, length and description."><textarea className="textarea" rows={3} value={focus} onChange={(e) => setFocus(e.target.value)} placeholder="What are you working on right now?" /></Field>
      <label className="pop-check"><input type="checkbox" checked={projects} onChange={(e) => setProjects(e.target.checked)} /> Send my video titles too</label>
      <Field label="Who ranks it"><HelperPick via={via} onVia={setVia} model={model} onModel={setModel} helpers={thinkers.length ? thinkers : undefined} title="Who ranks it" /></Field>
      <Button kind="primary" disabled={ranking || !any} icon={<Sparkles size={13} />} onClick={rank}>Rank my queue</Button>
      {lastRank && <div className="field-hint">Last ranked {ago(lastRank.rankedAt!)} by {who(lastRank.rankedBy!)}.</div>}
    </PopButton>
  );
}

const nameOf = (i: Idea) => (i.preview?.title && i.preview.title !== i.url ? i.preview.title : i.title);
function WatchLater({ items, upd, watchFor, onPromote }: { items: Idea[]; upd: (i: Idea, b: any, m?: string) => void; watchFor: (i: Idea) => void; onPromote: (i: Idea) => void }) {
  const dl = useDownloads();
  // what someone already watched for you comes first: it only takes a read
  const told = (i: Idea) => Boolean(i.takeaway && !underway(i));
  const open = items.filter((i) => shelfOf(i) === "watch" && i.url !== "__archived__").sort((a, b) => Number(told(b)) - Number(told(a)) || sortQueue(a, b));
  const watched = items.filter((i) => shelfOf(i) === "watched").sort((a, b) => (b.watchedAt ?? "").localeCompare(a.watchedAt ?? ""));
  const old = items.filter((i) => shelfOf(i) === "old").sort((a, b) => (b.skippedAt ?? b.createdAt).localeCompare(a.skippedAt ?? a.createdAt));
  const known = open.filter((i) => i.preview?.durationSec && i.priority !== "skip");
  const at1 = known.reduce((t, i) => t + (i.preview!.durationSec ?? 0), 0);
  const atSpeed = known.reduce((t, i) => t + (i.preview!.durationSec ?? 0) / (SPEED[i.speed ?? "1x"] ?? 1), 0);
  const speedOf = (i: Idea) => i.speed ?? "1x";
  const menu = (i: Idea): MenuItem[] => {
    const get = dl.item(i.url);
    return [
      ...(["must", "worth", "skim", "skip"] as const).map((p): MenuItem => ({ label: PRI[p].label, on: i.priority === p, onClick: () => upd(i, { priority: i.priority === p ? null : p }) })), "sep",
      ...(["1x", "1.5x", "2x"] as const).map((v): MenuItem => ({ label: `Watch at ${v.replace("x", "×")}`, on: speedOf(i) === v, hint: i.preview?.durationSec ? fmtMinutes(i.preview.durationSec / SPEED[v]) : undefined, onClick: () => upd(i, { speed: v }) })), "sep",
      ...(get ? [get] : []),
      { label: "Make a video from this", icon: <Clapperboard size={13} />, onClick: () => onPromote(i) },
      { label: "Skip it, move to Old", icon: <SkipForward size={13} />, onClick: () => upd(i, { skipped: true }, "Skipped. It's in Old if you want it back.") },
      { label: "Move to Saved", icon: <FolderInput size={13} />, onClick: () => upd(i, { queue: false }) },
      { label: "Archive", icon: <Archive size={13} />, onClick: () => upd(i, { archived: true }, "Archived") },
    ];
  };
  const time = (i: Idea) => (i.preview?.durationSec ? `${fmtMinutes(i.preview.durationSec / (SPEED[speedOf(i)] ?? 1))}${speedOf(i) !== "1x" ? ` at ${speedOf(i).replace("x", "×")}` : ""}` : "");
  return (
    <>
      {at1 > 0 && <p className="wl-total" title={`${fmtMinutes(at1)} at 1×${known.length < open.length ? `, ${open.length - known.length} without a known length` : ""}`}>{fmtMinutes(atSpeed)} to watch at your speeds</p>}
      <div className="panel">
        {open.map((i) => (
          <div key={i.id} className={`list-row wl-row ${i.priority === "skip" ? "skipped" : ""}`}>
            <a href={i.url} target="_blank" rel="noreferrer noopener" tabIndex={-1} aria-hidden="true" onClick={() => upd(i, { opened: true })}><Thumb p={i.preview} url={i.url} /></a>
            <span className="list-row-main">
              <span className="list-row-title"><a href={i.url} target="_blank" rel="noreferrer noopener" title={[i.preview?.site && i.preview.kind !== "youtube" ? i.preview.site : "", metaLine(i.preview), i.openedAt && `opened ${ago(i.openedAt)}`].filter(Boolean).join(" · ") || undefined} onClick={() => upd(i, { opened: true })}>{nameOf(i)}</a></span>
              <span className="list-row-meta">{i.reason || [i.preview?.author || i.preview?.site || hostOf(i.url), time(i)].filter(Boolean).join(" · ")}</span>
              {told(i) && <IdeaNote text={i.takeaway!} />}
              {underway(i) && <span className="list-row-meta">{i.takeawayState === "working" ? "Being watched for you now" : "Waiting to be watched for you"}</span>}
              {i.takeawayState === "failed" && <span className="list-row-meta alert-text">{i.takeawayError}</span>}
            </span>
            {i.priority && <span className={`need-state ${i.priority === "must" ? "must" : ""}`}>{PRI[i.priority].label}</span>}
            {dl.moving(i.url) && <Loader2 size={13} className="spin" aria-label="Downloading" />}
            <span className="row-acts">
              {i.canWatch && !told(i) && !underway(i) && <IconButton label="Watch it for me" title="Watch it for me: reads what's said in it and leaves you a few lines" icon={<Eye size={14} />} onClick={() => watchFor(i)} />}
              <IconButton label="Mark watched" icon={<Check size={14} />} onClick={() => upd(i, { watched: true }, "Marked watched")} />
              <IconButton label="More" aria-haspopup="menu" icon={<MoreHorizontal size={14} />} onClick={(e) => openMenuFrom(e.currentTarget, menu(i), nameOf(i), "end")} />
            </span>
          </div>
        ))}
        {!open.length && <EmptyLine>Nothing to watch. Paste a video link, or save one from the digest.</EmptyLine>}
      </div>
      <Away label="Watched" items={watched} when={(i) => `Watched ${ago(i.watchedAt!)}`} back={(i) => upd(i, { queue: true }, "Back on your list")} />
      <Away label="Old" help={`Skipped, or on the list over ${OLD_DAYS} days. Nothing is deleted.`} items={old} when={(i) => i.skippedAt ? `Skipped ${ago(i.skippedAt)}` : `Saved ${ago(i.createdAt)}`} back={(i) => upd(i, { queue: true }, "Back on your list")} />
    </>
  );
}

/** Watched and Old: folded away under the list, each with a way back. */
function Away({ label, help, items, when, back }: { label: string; help?: string; items: Idea[]; when: (i: Idea) => string; back: (i: Idea) => void }) {
  const [open, setOpen] = useState(false);
  if (!items.length) return null;
  return (
    <>
      <Sec label={`${label} · ${items.length}`} help={help} open={open} onToggle={setOpen} />
      {open && <div className="panel">{items.map((i) => (
        <div key={i.id} className="list-row wl-row">
          <Thumb p={i.preview} url={i.url} />
          <span className="list-row-main"><span className="list-row-title"><a href={i.url} target="_blank" rel="noreferrer noopener">{nameOf(i)}</a></span><span className="list-row-meta">{when(i)}</span></span>
          <span className="row-acts"><IconButton label="Put back" icon={<RotateCcw size={13} />} onClick={() => back(i)} /></span>
        </div>
      ))}</div>}
    </>
  );
}

const SITES: Record<string, string> = { youtube: "YouTube", reddit: "Reddit", x: "X", github: "GitHub", web: "Web", notes: "Notes" };
const kindOf = (i: Idea) => (!i.url ? "notes" : i.preview?.kind === "youtube" ? "youtube" : i.preview?.kind === "reddit" ? "reddit" : i.preview?.kind === "x" ? "x" : /github\.com/.test(i.url) ? "github" : "web");
function SiteFilter({ items, site, onSite }: { items: Idea[]; site: string; onSite: (s: string) => void }) {
  const counts = useMemo(() => items.reduce((m, i) => ({ ...m, [kindOf(i)]: (m[kindOf(i)] ?? 0) + 1 }), {} as Record<string, number>), [items]);
  return (
    <FilterButton on={site === "all" ? 0 : 1}>
      <Field label="From"><select className="select" value={site} onChange={(e) => onSite(e.target.value)}>
        <option value="all">Anywhere</option>{Object.keys(SITES).filter((k) => counts[k] || k === site).map((k) => <option key={k} value={k}>{SITES[k]} ({counts[k] ?? 0})</option>)}
      </select></Field>
    </FilterButton>
  );
}

function Saved({ items, site, upd, onPromote }: { items: Idea[]; site: string; upd: (i: Idea, b: any, m?: string) => void; onPromote: (i: Idea) => void }) {
  const { d } = useStore();
  const { projects } = useData();
  const dl = useDownloads();
  const shown = items.filter((i) => i.url !== "__archived__" && (site === "all" || kindOf(i) === site)).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.createdAt.localeCompare(a.createdAt));
  const menu = (i: Idea, el: HTMLElement): MenuItem[] => {
    const get = i.url ? dl.item(i.url) : null, own = projects.find((p) => p.id === i.projectId), going = projects.filter((p) => p.status !== "published");
    return [
      ...(i.url ? [{ label: "Watch later", icon: <Clock size={13} />, onClick: () => upd(i, { queue: true }, "Moved to Watch Later") }] : []),
      ...(get ? [get] : []),
      { label: "Make a video from this", icon: <Clapperboard size={13} />, onClick: () => onPromote(i) },
      ...(own ? [{ label: own.title, note: "It's a source for this video", icon: <ExternalLink size={13} />, onClick: () => d({ type: "open", tab: projectTab(own) }) }]
        : i.url && !i.projectId && going.length ? [{ label: "Add to a video…", icon: <FolderPlus size={13} />, onClick: () => { setTimeout(() => openMenuFrom(el, going.map((p) => ({ label: p.title, onClick: () => upd(i, { projectId: p.id }, "Added to the video's sources") })), "Add to a Video", "end")); } }] : []),
      "sep",
      { label: "Archive", icon: <Archive size={13} />, hint: `saved ${ago(i.createdAt)}`, onClick: () => upd(i, { archived: true }, "Archived") },
    ];
  };
  const more = (i: Idea) => <IconButton label="More" aria-haspopup="menu" icon={<MoreHorizontal size={14} />} onClick={(e) => openMenuFrom(e.currentTarget, menu(i, e.currentTarget), i.source === "digest" ? "From the digest" : i.createdBy !== "bruce" ? `From ${who(i.createdBy)}` : undefined, "end")} />;
  return (
    <>
      <div className="card-grid">
        {shown.map((i) => i.url ? (
          <LinkCard key={i.id} url={i.url} preview={i.preview} pending={i.previewPending} fallbackTitle={i.title} acts={more(i)}>
            {i.note && i.note !== i.title && <IdeaNote text={i.note} />}
          </LinkCard>
        ) : (
          <div key={i.id} className="lc-card row-hover note-card">
            <IdeaNote text={i.note || i.title} big />
            <div className="lc-body"><span className="list-row-main list-row-meta">Note · {ago(i.createdAt)}</span><span className="row-acts">{more(i)}</span></div>
          </div>
        ))}
      </div>
      {!shown.length && <EmptyLine>{site === "all" ? "Nothing saved yet." : "Nothing saved from there."}</EmptyLine>}
    </>
  );
}

// A saved note shows its first few lines. When there's more, the bottom fades out and a click (or Enter) opens the
// whole note in the card; another click closes it. Selecting words to copy doesn't open or close it.
export function IdeaNote({ text, big }: { text: string; big?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [more, setMore] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || open) return;
    const check = () => setMore(el.scrollHeight > el.clientHeight + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text, open]);
  const flip = () => setOpen((o) => !o);
  const cls = `lc-note${big ? " big" : ""}${more ? " more" : ""}${open ? " open" : ""}`;
  if (!more) return <div ref={ref} className={cls}>{text}</div>;
  return (
    <div ref={ref} className={cls} role="button" tabIndex={0} aria-expanded={open} title={open ? "Show less" : "Show the whole note"}
      onClick={() => { if (!window.getSelection()?.toString()) flip(); }}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); flip(); } }}>
      {text}
    </div>
  );
}
