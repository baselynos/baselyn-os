// Pages (AGENTS.md §6o): Notion-style pages and databases. The side panel is the page tree; each page opens in its own
// tab (like a document); the Pages view itself is the start page: recent pages, favorites and the trash.
import { useEffect, useMemo, useState } from "react";
import { useTouchInput, type MenuItem } from "../../components/ContextMenu";
import { ArrowDown, ArrowUp, Bot, ChevronRight, Copy, FilePlus2, FolderKanban, MoreHorizontal, Pencil, Plus, Star, Trash2, Undo2 } from "lucide-react";
import { has, INSTANCE } from "../../lib/instance";
import { ProjectDot, useProjects, useScope, type BwProject } from "../../lib/projects";
import { useStore, toast, type Tab } from "../../lib/store";
import type { PageNode } from "../../lib/pages-model";
import { BlockEditor } from "./editor";
import { DbViews, RowProps } from "./db";
import {
  bringMusic, bringSchool, cached, createPage, duplicatePage, emptyTrash, fetchPage, flush, importNotion, movePage, onConflict, onPagesError, purgePage, recent, restorePage, save, softly, trashList, trashPage, usePage, useTree,
} from "./data";
import { anchorOf, IconPicker, MenuPop, PromptPop, type Anchor, type Item } from "./menus";
import { PeekHost, TitleField } from "./peek";
import { Button, Empty, IconButton, LinkButton, Loading, Menu, PageHead, Sec } from "../../components/ui";
import { SideTop } from "../../components/SideSection";
import { useConfirm } from "../../components/Dialog";
import { MusicVideo } from "./music-video";
import "./pages.css";

type D = ReturnType<typeof useStore>["d"];
export const pageTab = (id: string, title = "Untitled"): Tab => ({ id: `page:${id}`, kind: "page", view: "pages", title: title || "Untitled", payload: { id } });
export async function openPage(d: D, id: string) {
  const pg = cached(id) ?? (await fetchPage(id).catch(() => null));
  if (!pg) { toast(d, "That page isn't there anymore", true); return; }
  d({ type: "open", tab: pageTab(id, pg.title) });
}
/** "Import from Notion": pick the zip Notion's export made, then open what came in. */
function useNotionImport(): MenuItem {
  const { d } = useStore();
  const [busy, setBusy] = useState(false);
  const pick = () => {
    const input = document.createElement("input");
    input.type = "file"; input.accept = ".zip,application/zip";
    input.onchange = async () => {
      const f = input.files?.[0]; if (!f) return;
      setBusy(true);
      try {
        const r = await importNotion(f);
        const skipped = r.skipped.images + r.skipped.other;
        toast(d, `Brought in ${r.pages} pages, ${r.databases} databases and ${r.rows} rows${skipped ? ` (${skipped} attachments left for later)` : ""}`);
        await openPage(d, r.root);
      } catch (e: any) { toast(d, e?.message ?? "That import didn't work", true); }
      finally { setBusy(false); }
    };
    input.click();
  };
  return { label: busy ? "Importing…" : "Import from Notion", note: "In Notion: Settings, Export, Markdown & CSV. Then pick that zip.", disabled: busy, onClick: pick };
}
/** A mention clicked in any open page opens what it points at. */
function useOpenEvents(d: D) {
  useEffect(() => {
    const on = (e: Event) => { const id = (e as CustomEvent).detail; if (typeof id === "string") void openPage(d, id); };
    window.addEventListener("pg:open", on);
    return () => window.removeEventListener("pg:open", on);
  }, [d]);
}

// ── the side panel: the page tree ────────────────────────
const OPEN_KEY = "bwos.pages.open";
const loadOpen = (): string[] => { try { return JSON.parse(localStorage.getItem(OPEN_KEY) ?? "[]"); } catch { return []; } };
// The project the OS is scoped to (not a demo sample): new top-level pages file into it, and its pages are listed first
const realScope = (p: BwProject | null) => (p && !p.demo && has("projects") ? p : null);
export function PagesSide() {
  const { s, d } = useStore();
  const tree = useTree();
  const scope = realScope(useScope());
  const [open, setOpen] = useState<string[]>(loadOpen);
  const [menu, setMenu] = useState<{ node: PageNode; at: Anchor } | null>(null);
  const [rename, setRename] = useState<{ node: PageNode; at: Anchor } | null>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<{ id: string; where: "before" | "inside" | "after" } | null>(null);
  const notion = useNotionImport();
  const touchIn = useTouchInput(); // a finger or the Pencil: a long press is the page's menu, not a drag
  useEffect(() => { try { localStorage.setItem(OPEN_KEY, JSON.stringify(open)); } catch { /* full or blocked */ } }, [open]);
  const activeId = s.tabs.find((t) => t.id === s.active)?.kind === "page" ? s.tabs.find((t) => t.id === s.active)?.payload?.id : null;
  const kids = useMemo(() => {
    const m = new Map<string | null, PageNode[]>();
    for (const p of tree?.pages ?? []) m.set(p.parent, [...(m.get(p.parent) ?? []), p]);
    for (const l of m.values()) l.sort((a, b) => a.sort - b.sort);
    return m;
  }, [tree]);
  const toggle = (id: string) => setOpen((o) => (o.includes(id) ? o.filter((x) => x !== id) : [...o, id]));
  useEffect(() => { onPagesError((m) => toast(d, m, true)); }, [d]);
  const newPage = (parent: string | null = null, kind: "page" | "db" = "page") => softly((async () => {
    const pg = await createPage({ parent, kind, title: "", ...(scope && !parent ? { project: scope.id } : {}) });
    if (parent && !open.includes(parent)) setOpen((o) => [...o, parent]);
    d({ type: "open", tab: pageTab(pg.id, pg.title) });
  })());
  const items = (n: PageNode): Item[] => [
    { id: "sub", label: "Add a page inside", icon: <FilePlus2 size={13} /> },
    { id: "rename", label: "Rename", icon: <Pencil size={13} /> },
    { id: "fav", label: n.fav ? "Remove from favorites" : "Add to favorites", icon: <Star size={13} /> },
    { id: "dup", label: "Duplicate", icon: <Copy size={13} /> },
    { id: "top", label: "Move to the top level", icon: <Undo2 size={13} />, ...(n.parent ? {} : { hint: "Already there" }) },
    // a finger or the Pencil can't drag it (the long press is this menu), so the menu moves it
    ...(touchIn ? [
      { id: "up", label: "Move up", icon: <ArrowUp size={13} />, ...(sibs(n)[0]?.id === n.id ? { hint: "Already first" } : {}) },
      { id: "down", label: "Move down", icon: <ArrowDown size={13} />, ...(sibs(n).at(-1)?.id === n.id ? { hint: "Already last" } : {}) },
    ] : []),
    { id: "del", label: "Move to trash", icon: <Trash2 size={13} />, danger: true },
  ];
  const sibs = (n: PageNode) => kids.get(n.parent ?? null) ?? [];
  const onMenu = (n: PageNode, it: Item) => softly((async () => {
    if (it.id === "sub") void newPage(n.id);
    if (it.id === "rename") setRename({ node: n, at: menu!.at });
    if (it.id === "fav") save(n.id, { fav: !n.fav }, 0);
    if (it.id === "dup") { const pg = await duplicatePage(n.id); d({ type: "open", tab: pageTab(pg.id, pg.title) }); }
    if (it.id === "top" && n.parent) await movePage(n.id, { parent: null });
    if (it.id === "up" || it.id === "down") {
      const l = sibs(n), i = l.findIndex((x) => x.id === n.id), next = l[it.id === "up" ? i - 1 : i + 1];
      if (i >= 0 && next) await movePage(n.id, it.id === "up" ? { before: next.id } : { after: next.id });
    }
    if (it.id === "del") { await trashPage(n.id); d({ type: "close", id: `page:${n.id}` }); toast(d, `“${n.title || "Untitled"}” is in the trash`); }
  })());
  const drop = async () => {
    const from = drag, to = over; setDrag(null); setOver(null);
    if (!from || !to || from === to.id) return;
    const target = tree?.pages.find((p) => p.id === to.id); if (!target) return;
    try {
      if (to.where === "inside") { await movePage(from, { parent: target.id }); setOpen((o) => (o.includes(target.id) ? o : [...o, target.id])); }
      else await movePage(from, { parent: target.parent, [to.where]: target.id });
    } catch (e: any) { toast(d, e?.message ?? "Couldn't move it", true); }
  };
  const row = (n: PageNode, depth: number): React.ReactNode => {
    const c = kids.get(n.id) ?? [];
    const isOpen = open.includes(n.id);
    return (
      <div key={n.id}>
        <div className={`row pg-tree-row ${activeId === n.id ? "selected" : ""} ${over?.id === n.id ? `drop-${over.where}` : ""}`} style={{ paddingLeft: 6 + depth * 14 }}
          draggable={!touchIn} onDragStart={(e) => { setDrag(n.id); e.dataTransfer.effectAllowed = "move"; }} onDragEnd={() => { setDrag(null); setOver(null); }}
          onDragOver={(e) => { if (!drag || drag === n.id) return; e.preventDefault(); const r = e.currentTarget.getBoundingClientRect(), y = e.clientY - r.top; setOver({ id: n.id, where: y < r.height * 0.28 ? "before" : y > r.height * 0.72 ? "after" : "inside" }); }}
          onDrop={(e) => { e.preventDefault(); void drop(); }}
          onClick={() => d({ type: "open", tab: pageTab(n.id, n.title) })} data-ctx="" onContextMenu={(e) => { e.preventDefault(); setMenu({ node: n, at: { x: e.clientX, y: e.clientY } }); }}>
          <button type="button" className={`pg-tw ${isOpen ? "open" : ""}`} style={{ visibility: c.length || n.kind === "db" ? "visible" : "hidden" }} onClick={(e) => { e.stopPropagation(); toggle(n.id); }} aria-label={isOpen ? "Collapse" : "Expand"}><ChevronRight size={12} /></button>
          <span className="pg-tree-ic">{n.icon || (n.kind === "db" ? "🗂️" : "📄")}</span>
          <span className="ellipsis">{n.title || "Untitled"}</span>
          {n.agents && <span className="pg-tree-shared" title="Shared with agents"><Bot size={11} /></span>}
          <span className="pg-tree-acts">
            <IconButton label={`More for ${n.title || "Untitled"}`} title="More" icon={<MoreHorizontal size={13} />} onClick={(e) => { e.stopPropagation(); setMenu({ node: n, at: anchorOf(e.currentTarget) }); }} />
            {n.kind === "page" && <IconButton label={`Add a page inside ${n.title || "Untitled"}`} title="Add a page inside" icon={<Plus size={13} />} onClick={(e) => { e.stopPropagation(); void newPage(n.id); }} />}
          </span>
        </div>
        {isOpen && c.map((k) => row(k, depth + 1))}
        {isOpen && !c.length && n.kind === "page" && <div className="pg-tree-none" style={{ paddingLeft: 34 + depth * 14 }}>No pages inside</div>}
      </div>
    );
  };
  const favs = (tree?.pages ?? []).filter((p) => p.fav);
  const inScope = scope ? (tree?.pages ?? []).filter((p) => p.project === scope.id) : [];
  return (
    <>
      {scope && <>
        <div className="side-section"><span className="label ellipsis"><ProjectDot color={scope.color} /> {scope.name}</span></div>
        {inScope.map((n) => (
          <button key={`p${n.id}`} type="button" className={`row ${activeId === n.id ? "selected" : ""}`} onClick={() => d({ type: "open", tab: pageTab(n.id, n.title) })}>
            <span className="pg-tree-ic">{n.icon || (n.kind === "db" ? "🗂️" : "📄")}</span><span className="ellipsis">{n.title || "Untitled"}</span>
          </button>
        ))}
        {!inScope.length && <div className="pg-tree-none">None yet. New pages go here while it's picked.</div>}
      </>}
      <SideTop>
        <Menu label="More" align="end" items={() => [{ label: "New database", onClick: () => void newPage(null, "db") }, notion]} />
        <IconButton label="New page" icon={<Plus size={14} />} onClick={() => void newPage(null)} />
      </SideTop>
      {scope && <div className="side-section"><span className="label">All Pages</span></div>}
      {!tree && <div className="pg-tree-none">Loading…</div>}
      {tree && !tree.pages.length && <button type="button" className="row" onClick={() => void newPage(null)}><Plus size={13} /><span>Your first page</span></button>}
      {favs.length > 0 && <>
        <div className="side-section"><span className="label">Favorites</span></div>
        {favs.map((n) => (
          <button key={`f${n.id}`} type="button" className={`row ${activeId === n.id ? "selected" : ""}`} onClick={() => d({ type: "open", tab: pageTab(n.id, n.title) })}>
            <span className="pg-tree-ic">{n.icon || (n.kind === "db" ? "🗂️" : "📄")}</span><span className="ellipsis">{n.title || "Untitled"}</span>
          </button>
        ))}
        {!scope && <div className="side-section"><span className="label">All Pages</span></div>}
      </>}
      <div className="pg-tree" onDragOver={(e) => drag && e.preventDefault()}>{(kids.get(null) ?? []).map((n) => row(n, 0))}</div>
      {!!tree?.trash && <button type="button" className="row" onClick={() => d({ type: "view", view: "pages" })}><Trash2 size={14} /><span>Trash</span><span className="count">{tree.trash}</span></button>}
      {menu && <MenuPop at={menu.at} items={items(menu.node)} onPick={(it) => onMenu(menu.node, it)} onClose={() => setMenu(null)} title={menu.node.title || "Untitled"} />}
      {rename && <PromptPop at={rename.at} label="Name" initial={rename.node.title} onClose={() => setRename(null)} onDone={(v) => save(rename.node.id, { title: v.trim() }, 0)} />}
    </>
  );
}

/** School and Music in Pages (server/pages-school.ts, pages-music.ts): the first pick makes the page and its databases;
 *  after that it opens it. */
function useBringIn(): MenuItem[] {
  const { d } = useStore();
  const tree = useTree();
  const [busy, setBusy] = useState("");
  const item = (name: string, source: string, note: string, go: () => Promise<{ id: string; title: string; said: string }>): MenuItem => {
    const was = tree?.pages.some((p) => p.synced && p.source === source && p.kind === "page");
    const run = async () => {
      setBusy(name);
      try { const pg = await go(); d({ type: "open", tab: pageTab(pg.id, pg.title) }); if (!was) toast(d, pg.said); }
      catch (e: any) { toast(d, e?.message ?? `Couldn't bring ${name} in`, true); }
      finally { setBusy(""); }
    };
    return { label: was ? `Open ${name}` : `Bring ${name} into Pages`, note: was ? undefined : note, disabled: busy === name, onClick: () => void run() };
  };
  return [
    ...(has("school") ? [item("School", "school", "Your classes and assignments, as databases you can add to.", async () => { const pg = await bringSchool(); return { id: pg.id, title: pg.title, said: "School is in Pages: it updates on its own" }; })] : []),
    ...(has("music") ? [item("Music", "music", "Every song on your Music lists, one row each.", async () => { const x = await bringMusic(); return { id: x.page.id, title: x.page.title, said: `Music is in Pages: ${x.rows} songs, and it updates on its own` }; })] : []),
  ];
}

// ── the Pages view itself: recent, favorites, the trash ──
export function PagesMain() {
  const { d } = useStore();
  useOpenEvents(d);
  const tree = useTree();
  const [rec, setRec] = useState<{ id: string; title: string; icon: string; kind: string; db: string | null }[]>([]);
  const [trash, setTrash] = useState<Awaited<ReturnType<typeof trashList>>["trash"] | null>(null);
  const reload = () => { recent().then((r) => setRec(r.recent)).catch(() => {}); trashList().then((t) => setTrash(t.trash)).catch(() => {}); };
  useEffect(reload, [tree?.pages.length, tree?.trash]);
  useEffect(() => { onPagesError((m) => toast(d, m, true)); }, [d]);
  const scope = realScope(useScope());
  const confirm = useConfirm();
  const notion = useNotionImport();
  const bring = useBringIn();
  const newPage = (kind: "page" | "db") => softly((async () => { const pg = await createPage({ kind, title: "", ...(scope ? { project: scope.id } : {}) }); d({ type: "open", tab: pageTab(pg.id, pg.title) }); })());
  return (
    <div className="page pg-home">
      <PageHead title="Pages" help={<>Pages and databases, linked together: notes, plans, a reading list, a class tracker. Type <b>/</b> on any line for blocks and databases, <b>@</b> to link a page.</>}
        actions={<>
          <Menu label="More" align="end" items={[{ label: "New database", onClick: () => void newPage("db") }, notion, ...(bring.length ? ["sep" as const, ...bring] : [])]} />
          <Button kind="primary" icon={<Plus size={14} />} onClick={() => void newPage("page")}>New page</Button>
        </>} />
      {tree && !tree.pages.length && <Empty title="No pages yet">Notes, plans, a reading list, a class tracker: start one with New page.</Empty>}
      {rec.length > 0 && <>
        <Sec label="Recently Edited" />
        <div className="pg-home-grid">{rec.filter((r) => !r.db).slice(0, 8).map((r) => (
          <button key={r.id} type="button" className="pg-home-card" onClick={() => void openPage(d, r.id)}><span className="pg-home-ic">{r.icon || (r.kind === "db" ? "🗂️" : "📄")}</span><b>{r.title || "Untitled"}</b></button>
        ))}</div>
      </>}
      {!!trash?.length && <>
        <Sec label="Trash" help="A page you delete waits here, with everything inside it, until you restore it or delete it for good."
          right={<Button kind="ghost" size="sm" onClick={async () => { if (await confirm({ title: "Empty the Trash?", body: `${trash.length === 1 ? "The page" : `All ${trash.length} pages`} in the trash, and everything inside, are deleted for good. This can't be undone.`, yes: "Empty the trash", danger: true })) { await softly(emptyTrash()); reload(); } }}>Empty the trash</Button>} />
        <div className="panel">{trash.map((t) => (
          <div key={t.id} className="list-row">
            <span className="pg-tree-ic">{t.icon || (t.kind === "db" ? "🗂️" : "📄")}</span>
            <span className="list-row-main"><span className="list-row-title">{t.title || "Untitled"}</span></span>
            <span className="list-row-meta">{new Date(t.trashedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</span>
            <div className="row-acts">
              <Button size="sm" onClick={async () => { try { await restorePage(t.id); reload(); toast(d, "Restored"); } catch (e: any) { toast(d, e?.message ?? "Couldn't restore it", true); } }}>Restore</Button>
              <Menu label="More" title={t.title || "Untitled"} align="end" items={[{ label: "Delete for good", danger: true, onClick: async () => { if (await confirm({ title: `Delete “${t.title || "Untitled"}” for Good?`, body: "The page and everything inside it are deleted. This can't be undone.", yes: "Delete for good", danger: true })) { await softly(purgePage(t.id)); reload(); } } }]} />
            </div>
          </div>
        ))}</div>
      </>}
      <PeekHost onOpen={(id) => void openPage(d, id)} />
    </div>
  );
}

// ── one page in its tab ──────────────────────────────────
export function PageTab({ id }: { id: string }) {
  const { d } = useStore();
  useOpenEvents(d);
  const { page, error } = usePage(id);
  const [reset, setReset] = useState(0);
  const [iconAt, setIconAt] = useState<Anchor | null>(null);
  const [viewId, setViewId] = useState<string | undefined>(undefined);
  useEffect(() => onConflict((pid) => { if (pid === id) { setReset((n) => n + 1); toast(d, "This page changed somewhere else: showing the latest"); } }), [id, d]);
  useEffect(() => () => { void flush(id); }, [id]);
  useEffect(() => { if (page) d({ type: "retitle", id: `page:${id}`, title: page.title || "Untitled" }); }, [page?.title]);
  const open = (to: string) => void openPage(d, to);
  if (error) return <div className="pg-page"><Empty title="This Page Isn't Here">It may have been moved to the trash. Look in Pages → Trash.</Empty></div>;
  if (!page) return <div className="pg-page"><Loading label="Opening the page…" /></div>;
  return (
    <div className={`pg-page ${page.kind === "db" ? "wide" : ""}`}>
      <div className="pg-head">
        <PageActs page={page} />
        <Crumbs id={page.db ?? page.parent} onOpen={open} extra={page.db && page.table ? { id: page.table.id, title: page.table.title, icon: page.table.icon } : null} />
        <button type="button" className="pg-icon" onClick={(e) => setIconAt(anchorOf(e.currentTarget))} title="Change the icon">{page.icon || (page.kind === "db" ? "🗂️" : "📄")}</button>
        <TitleField id={id} title={page.title} big locked={!!page.synced && !!page.db} />
        <PageMeta page={page} onOpen={open} />
      </div>
      {page.db && <RowProps row={page} onOpen={open} />}
      {page.db && <MusicVideo row={page} />}
      {page.kind === "db"
        ? <DbViews page={page} viewId={viewId} setViewId={setViewId} onOpen={open} />
        : <BlockEditor key={`${id}:${reset}`} pageId={id} blocks={page.body} onChange={(body) => save(id, { body })} onOpen={open} />}
      {page.backlinks.length > 0 && (
        <div className="pg-backlinks">
          <Sec label="Linked From" />
          <div className="pg-backlinks-l">{page.backlinks.map((b) => <button key={b.id} type="button" className="pg-pagelink" onClick={() => open(b.id)}><span className="pg-pagelink-ic">{b.icon || "📄"}</span>{b.title || "Untitled"}</button>)}</div>
        </div>
      )}
      {iconAt && <IconPicker at={iconAt} onClose={() => setIconAt(null)} onPick={(icon) => save(id, { icon }, 0)} />}
      <PeekHost onOpen={open} />
    </div>
  );
}
const cap = (s: string) => (s === "owner" ? INSTANCE.owner : s === "import" ? "the import" : s.charAt(0).toUpperCase() + s.slice(1));
type PageData = NonNullable<ReturnType<typeof usePage>["page"]>;
/** The page that shares this one with the agents, when it isn't shared itself (a page inside a shared one is shared already). */
function useSharedVia(page: PageData): PageNode | undefined {
  const tree = useTree();
  for (let at = page.parent ? tree?.pages.find((p) => p.id === page.parent) : undefined, n = 0; at && n < 40; n++) {
    if (at.agents) return at;
    const up = at.parent; at = up ? tree?.pages.find((p) => p.id === up) : undefined;
  }
  return undefined;
}
/** The star, and the page's ⋯: which project it belongs to (server/pages.ts project), and sharing it (and everything
 *  inside it) with the agents: they can read it and add to it, never change what's yours (AGENTS.md §6o). */
function PageActs({ page }: { page: PageData }) {
  const { projects, byId } = useProjects();
  const [at, setAt] = useState<Anchor | null>(null);
  const [el, setEl] = useState<HTMLElement | null>(null);
  const via = useSharedVia(page);
  const project = page.project ?? null;
  const cur = project ? byId(project) : null;
  const list = projects.filter((p) => !p.demo && (p.status !== "done" || p.id === project));
  const picks: Item[] = [
    ...list.map((p) => ({ id: p.id, label: p.name, icon: <ProjectDot color={p.color} />, ...(p.id === project ? { hint: "This one" } : {}) })),
    ...(project ? [{ id: "none", label: "Not in a project", icon: <Undo2 size={13} /> }] : []),
  ];
  const items: MenuItem[] = [
    ...(!page.db && has("projects") && picks.length ? [{ label: cur ? "Change its project" : "Add to a project", icon: <FolderKanban size={13} />, onClick: () => setAt(anchorOf(el)) } as MenuItem] : []),
    ...(!page.db && has("crew") && !(via && !page.agents) ? [{
      label: page.agents ? "Stop sharing with agents" : "Share with agents", icon: <Bot size={13} />,
      note: page.agents ? "They can read this page and everything inside it, and add to it. They can't change what you wrote." : "They can read this page and everything inside it, and add pages and rows here.",
      onClick: () => save(page.id, { agents: !page.agents }, 0),
    } as MenuItem] : []),
  ];
  return (
    <div className="pg-acts" ref={setEl}>
      <IconButton label={page.fav ? "Remove from favorites" : "Add to favorites"} pressed={!!page.fav} icon={<Star size={15} fill={page.fav ? "currentColor" : "none"} />} onClick={() => save(page.id, { fav: !page.fav }, 0)} />
      {items.length > 0 && <Menu label="More" align="end" items={items} />}
      {at && <MenuPop at={at} items={picks} title="Project" onClose={() => setAt(null)} onPick={(it) => { setAt(null); save(page.id, { project: it.id === "none" ? null : it.id }, 0); }} />}
    </div>
  );
}
/** Under the title: what's true of the page (its project, who can read it), then when it was last changed. Who made it
 *  and where its facts come from wait behind that. */
function PageMeta({ page, onOpen }: { page: PageData; onOpen: (id: string) => void }) {
  const { byId } = useProjects();
  const cur = page.project && !page.db ? byId(page.project) : null;
  const via = useSharedVia(page);
  const from = page.synced ? (page.source === "music" ? "Download status, Shazam, the YouTube video, MP3, ISRC and Spotify ID come from Music and update on their own." : "Names, dates, status and grades come from School and update on their own.") : "";
  const who = [page.madeBy && `Made by ${cap(page.madeBy)}.`, !page.synced && page.by !== "owner" && page.by !== page.madeBy && `Last edited by ${cap(page.by)}.`, from].filter(Boolean).join(" ");
  return (
    <div className="pg-meta">
      {cur && <span className="pg-meta-proj"><ProjectDot color={cur.color} /> {cur.name}</span>}
      {!page.db && has("crew") && (page.agents ? <span>Shared with agents</span> : via ? <span>Shared with agents through <LinkButton onClick={() => onOpen(via.id)}>{via.title || "Untitled"}</LinkButton></span> : null)}
      <span>{page.synced ? `From ${page.source === "music" ? "Music" : "School"}, edited` : "Edited"} {new Date(page.updatedAt).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}{who && <span className="help">{who}</span>}</span>
    </div>
  );
}
function Crumbs({ id, onOpen, extra }: { id: string | null; onOpen: (id: string) => void; extra: { id: string; title: string; icon: string } | null }) {
  const tree = useTree();
  const chain: { id: string; title: string; icon: string }[] = [];
  let at = extra ? tree?.pages.find((p) => p.id === extra.id) : id ? tree?.pages.find((p) => p.id === id) : undefined;
  if (extra && !at) chain.unshift(extra);
  for (let n = 0; at && n < 12; n++) { chain.unshift(at); at = at.parent ? tree?.pages.find((p) => p.id === at!.parent) : undefined; }
  if (!chain.length) return <div className="pg-crumbs" />;
  return <nav className="pg-crumbs" aria-label="Where this page is">{chain.map((c, i) => <span key={c.id}>{i > 0 && <span className="pg-sep">/</span>}<button type="button" onClick={() => onOpen(c.id)}>{c.icon} {c.title || "Untitled"}</button></span>)}</nav>;
}
