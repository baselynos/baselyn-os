// Pages, the UI's side of the server (server/pages.ts): the page tree, pages and databases by id, and saving. Edits to a
// page's body and title are batched (a short pause, or leaving the page, sends them) and name the rev they started from,
// so an edit made somewhere else is never silently overwritten: a 409 brings the page as it is now, and the open
// editor shows that instead (with a note). Database rows and their values save at once and show at once.
// Demo mode (AGENTS.md §6k): the samples come from src/lib/demo-pages.ts, and typing, row values, new rows, reordering,
// a database's properties and views, and making, moving, duplicating or trashing pages change the screen only (nothing
// is sent). Importing, School and the trash's own buttons are refused like every other write.
import { useEffect, useState, useSyncExternalStore } from "react";
import { api, del, patch, post } from "../../lib/api";
import { demoNet, onDemoChange } from "../../lib/demo-mode";
import { cleanSchema, newId, newSchema, type Block, type Page, type PageNode, type Row, type Schema, type Values } from "../../lib/pages-model";

type Sub = () => void;
const listeners = new Map<string, Set<Sub>>();
const on = (key: string, f: Sub) => { const s = listeners.get(key) ?? new Set(); s.add(f); listeners.set(key, s); return () => { s.delete(f); }; };
const emit = (key: string) => listeners.get(key)?.forEach((f) => f());

// ── the tree ─────────────────────────────────────────────
let tree: { pages: PageNode[]; trash: number } | null = null;
let treeLoading: Promise<void> | null = null;
export function loadTree() {
  treeLoading ??= api<{ pages: PageNode[]; trash: number }>("/os/api/pages").then((t) => { tree = t; emit("tree"); }).finally(() => { treeLoading = null; });
  return treeLoading;
}
export function useTree() {
  const t = useSyncExternalStore((f) => on("tree", f), () => tree);
  useEffect(() => { if (!tree) void loadTree(); }, []);
  return t;
}
const patchNode = (id: string, change: Partial<PageNode>) => {
  if (!tree) return;
  tree = { ...tree, pages: tree.pages.map((p) => (p.id === id ? { ...p, ...change } : p)) };
  emit("tree");
};

// ── pages ────────────────────────────────────────────────
const cache = new Map<string, Page>();
const errors = new Map<string, string>();
const inflight = new Map<string, Promise<Page>>();
export function fetchPage(id: string, force = false): Promise<Page> {
  if (!force && inflight.has(id)) return inflight.get(id)!;
  const p = api<Page>(`/os/api/pages/${id}`).then((pg) => { put(pg); errors.delete(id); return pg; })
    .catch((e) => { errors.set(id, e?.message ?? String(e)); emit(`page:${id}`); throw e; })
    .finally(() => inflight.delete(id));
  inflight.set(id, p);
  return p;
}
/** Put a page in the cache (and keep the tree and its database's rows in step with it). */
export function put(pg: Page) {
  cache.set(pg.id, pg);
  emit(`page:${pg.id}`);
  if (!pg.db) patchNode(pg.id, { title: pg.title, icon: pg.icon, fav: pg.fav });
  else {
    const d = cache.get(pg.db);
    if (d?.rows) { cache.set(d.id, { ...d, rows: d.rows.map((r) => (r.id === pg.id ? { ...r, title: pg.title, icon: pg.icon, values: pg.values, updatedAt: pg.updatedAt } : r)) }); emit(`page:${d.id}`); }
  }
}
export function usePage(id: string | null): { page: Page | null; error: string | null } {
  const page = useSyncExternalStore((f) => (id ? on(`page:${id}`, f) : () => {}), () => (id ? cache.get(id) ?? null : null));
  useEffect(() => { if (id && !cache.has(id)) fetchPage(id).catch(() => {}); }, [id]);
  return { page, error: id ? errors.get(id) ?? null : null };
}
export const cached = (id: string) => cache.get(id) ?? null;
// one mode's pages never show in the other
onDemoChange(() => { tree = null; cache.clear(); errors.clear(); inflight.clear(); for (const p of pending.values()) if (p.timer) clearTimeout(p.timer); pending.clear(); emit("tree"); });

// ── saving a page's own fields (title, icon, cover, body…) ───────────────────────────────────
type Pending = { patch: Record<string, unknown>; timer: number | null; sending: Promise<void> | null };
const pending = new Map<string, Pending>();
const conflicts = new Set<(id: string, current: Page) => void>();
export const onConflict = (f: (id: string, current: Page) => void) => { conflicts.add(f); return () => { conflicts.delete(f); }; };
/** Queue fields of a page to save; they go after `ms` of quiet (or on flush). */
export function save(id: string, fields: Record<string, unknown>, ms = 600) {
  const p = pending.get(id) ?? { patch: {}, timer: null, sending: null };
  Object.assign(p.patch, fields);
  if (p.timer) clearTimeout(p.timer);
  p.timer = window.setTimeout(() => { void flush(id); }, ms);
  pending.set(id, p);
  // the cache always holds the latest local body (quietly: the open editor already shows it), so a page reopened before
  // the save lands shows what was typed; the tree and title bar show a new title at once
  const pg = cache.get(id);
  if (pg && "body" in fields) cache.set(id, { ...pg, body: fields.body as Block[] });
  if (pg && ("title" in fields || "icon" in fields || "fav" in fields || "cover" in fields || "project" in fields)) {
    const shown = { ...fields, ...("project" in fields ? { project: (fields.project as string | null) ?? undefined } : {}) };
    cache.set(id, { ...pg, ...shown } as Page); emit(`page:${id}`); if (!pg.db) patchNode(id, shown as Partial<PageNode>);
  }
}
export async function flush(id: string): Promise<void> {
  const p = pending.get(id);
  if (!p) return;
  if (p.timer) { clearTimeout(p.timer); p.timer = null; }
  if (p.sending) { await p.sending; return flush(id); }
  if (!Object.keys(p.patch).length) { pending.delete(id); return; }
  if (demoNet()) { pending.delete(id); return; } // demo mode: what was typed stays on screen (it's in the cache), nothing is sent
  const body = p.patch; p.patch = {};
  const rev = cache.get(id)?.rev;
  p.sending = (async () => {
    try {
      const next = await patch<Page>(`/os/api/pages/${id}`, rev ? { ...body, rev } : body);
      // keep what's been typed since (it may have moved on): only the server's bookkeeping comes back
      const local = cache.get(id);
      put(local ? { ...next, body: local.body, title: "title" in p.patch ? local.title : next.title } : next);
    } catch (e: any) {
      if (e?.status === 409 && e?.data?.current) { const cur = e.data.current as Page; put(cur); conflicts.forEach((f) => f(id, cur)); }
      else { Object.assign(p.patch, { ...body, ...p.patch }); throw e; }
    } finally { p.sending = null; if (!Object.keys(p.patch).length && !p.timer) pending.delete(id); }
  })();
  return p.sending;
}
export const flushAll = () => Promise.all([...pending.keys()].map((id) => flush(id).catch(() => {})));
if (typeof window !== "undefined") {
  // leaving the OS (closing the tab, reloading) sends what's still waiting
  window.addEventListener("pagehide", () => {
    if (demoNet()) return;
    for (const [id, p] of pending) {
      if (!Object.keys(p.patch).length) continue;
      const rev = cache.get(id)?.rev;
      void fetch(`/os/api/pages/${id}`, { method: "PATCH", keepalive: true, headers: { "content-type": "application/json" }, body: JSON.stringify(rev ? { ...p.patch, rev } : p.patch) });
    }
  });
}
export const isSaving = (id: string) => pending.has(id);

// What a save that failed says, for the Pages view to show (index.tsx sets it to a toast). A refusal in demo mode reads
// as a plain note there, not an error.
let sink: (message: string) => void = () => {};
export const onPagesError = (f: (message: string) => void) => { sink = f; };
/** Run an action from a button: if it fails, say so instead of leaving the rejection unhandled. */
export const softly = <T,>(p: Promise<T>): Promise<T | undefined> => p.catch((e) => { sink(e?.message ?? String(e)); return undefined; });

// ── creating, moving, deleting ───────────────────────────
export async function createPage(input: { parent?: string | null; kind?: "page" | "db"; title?: string; icon?: string; after?: string; body?: Block[]; schema?: Schema; project?: string | null }) {
  if (demoNet()) return demoCreate(input);
  const pg = await post<Page>("/os/api/pages", input);
  cache.set(pg.id, pg);
  await loadTree();
  return pg;
}
export async function movePage(id: string, to: { parent?: string | null; after?: string; before?: string }) {
  if (demoNet()) return demoMove(id, to);
  await post(`/os/api/pages/${id}/move`, to);
  await loadTree();
}
export async function trashPage(id: string) {
  if (demoNet()) return demoTrash(id);
  await flush(id).catch(() => {});
  const pg = cache.get(id);
  await del(`/os/api/pages/${id}`);
  cache.delete(id);
  if (pg?.db) await refreshDb(pg.db);
  await loadTree();
}
export async function duplicatePage(id: string) {
  if (demoNet()) return demoDuplicate(id);
  await flush(id).catch(() => {});
  const pg = await post<Page>(`/os/api/pages/${id}/duplicate`);
  cache.set(pg.id, pg);
  if (pg.db) await refreshDb(pg.db);
  await loadTree();
  return pg;
}
/** Notion's export zip (Markdown & CSV) → pages here (server/pages-import.ts). */
export async function importNotion(file: File) {
  const r = await fetch("/os/api/pages/import", { method: "POST", headers: { "content-type": "application/zip" }, body: file });
  const data = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
  if (!r.ok) throw new Error(data?.error ?? `HTTP ${r.status}`);
  if (data.page) cache.set(data.page.id, data.page);
  await loadTree();
  return data as { root: string; pages: number; databases: number; rows: number; skipped: { images: number; other: number } };
}
/** School in Pages: make (or find) the School page with its Classes and Assignments databases. */
export async function bringSchool() {
  const pg = await post<Page>("/os/api/pages/school", {});
  cache.set(pg.id, pg);
  await loadTree();
  return pg;
}
/** Music in Pages: make (or find) the Music page with its Songs database. */
export async function bringMusic() {
  const r = await post<{ page: Page; seeded: number; rows: number; added: number }>("/os/api/pages/music", {});
  cache.set(r.page.id, r.page);
  await loadTree();
  return r;
}
export const trashList = () => api<{ trash: (PageNode & { db: string | null; trashedAt: string })[] }>("/os/api/pages/trash");
export async function restorePage(id: string) { const pg = await post<Page>(`/os/api/pages/${id}/restore`); put(pg); if (pg.db) await refreshDb(pg.db); await loadTree(); return pg; }
export async function purgePage(id: string) { await del(`/os/api/pages/${id}/forever`); await loadTree(); }
export async function emptyTrash() { await del("/os/api/pages/trash"); await loadTree(); }
export const search = (q: string) => api<{ results: { id: string; title: string; icon: string; kind: string; db: string | null; snippet: string }[] }>(`/os/api/pages/search?q=${encodeURIComponent(q)}`);
export const recent = () => api<{ recent: { id: string; title: string; icon: string; kind: string; db: string | null }[] }>("/os/api/pages/recent");

// ── databases ────────────────────────────────────────────
export const refreshDb = (id: string) => fetchPage(id, true).catch(() => null);
export const useDb = (id: string | null) => usePage(id);
/** A database's properties and views. */
export async function saveSchema(dbId: string, schema: Schema & { props: (Schema["props"][number] & { twin?: boolean })[] }) {
  if (demoNet()) { const d = cache.get(dbId)!; const pg = { ...d, schema: cleanSchema(schema) }; put(pg); return pg; }
  const pg = await patch<Page>(`/os/api/pages/${dbId}`, { schema });
  put(pg);
  // a relation with a twin changed the other database too
  for (const p of pg.schema?.props ?? []) if ((p.type === "relation" && p.to && cache.has(p.to))) void refreshDb(p.to);
  return pg;
}
export async function addRow(dbId: string, input: { title?: string; values?: Values; after?: string; before?: string } = {}) {
  const row = demoNet() ? demoRow(dbId, input) : await post<Row & { rev: number }>(`/os/api/pages/${dbId}/rows`, input);
  const d = cache.get(dbId);
  if (d?.rows) { cache.set(dbId, { ...d, rows: [...d.rows, row].sort((a, b) => a.sort - b.sort) }); emit(`page:${dbId}`); }
  return row;
}
/** Set a row's title or values. Shown at once; if the server says no, the database is read again. */
export async function setRow(dbId: string, rowId: string, change: { title?: string; icon?: string; values?: Values }) {
  const d = cache.get(dbId);
  if (d?.rows) {
    cache.set(dbId, { ...d, rows: d.rows.map((r) => (r.id === rowId ? { ...r, ...(change.title !== undefined ? { title: change.title } : {}), ...(change.icon !== undefined ? { icon: change.icon } : {}), values: change.values ? strip({ ...r.values, ...change.values }) : r.values } : r)) });
    emit(`page:${dbId}`);
  }
  if (demoNet()) { const open = cache.get(rowId); if (open) put({ ...open, ...change, values: change.values ? strip({ ...open.values, ...change.values }) : open.values } as Page); return; }
  try {
    // a Music Songs row: `music` says whether what she changed went into its MP3s too (server/pages-music.ts ownerUpdate)
    const { music, ...pg } = await patch<Page & { music?: { message: string | null } }>(`/os/api/pages/${rowId}`, change);
    const open = cache.get(rowId);
    put(open ? { ...pg, body: open.body } : pg);
    if (music?.message) sink(music.message); // saved here, not in the MP3: said, never shown as if it went through
  } catch (e: any) { await refreshDb(dbId); sink(e?.message ?? String(e)); } // shown, and the database as it really is
}
const strip = (v: Values) => Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null && x !== "" && !(Array.isArray(x) && !x.length))) as Values;
export async function moveRow(dbId: string, rowId: string, to: { after?: string; before?: string }) {
  const r = demoNet() ? demoSort(dbId, rowId, to) : await post<{ sort: number }>(`/os/api/pages/${rowId}/move`, to);
  const d = cache.get(dbId);
  if (d?.rows) { cache.set(dbId, { ...d, rows: d.rows.map((x) => (x.id === rowId ? { ...x, sort: r.sort } : x)).sort((a, b) => a.sort - b.sort) }); emit(`page:${dbId}`); }
}
export async function trashRow(dbId: string, rowId: string) {
  if (!demoNet()) await del(`/os/api/pages/${rowId}`);
  cache.delete(rowId);
  const d = cache.get(dbId);
  if (d?.rows) { cache.set(dbId, { ...d, rows: d.rows.filter((r) => r.id !== rowId) }); emit(`page:${dbId}`); }
}

// demo mode: pages made, moved, copied and trashed on screen only (the tree here is the only copy)
const stamp = () => new Date().toISOString();
const nodeOf = (pg: Page): PageNode => ({ id: pg.id, parent: pg.parent, kind: pg.kind, title: pg.title, icon: pg.icon, fav: pg.fav, sort: pg.sort, updatedAt: pg.updatedAt, ...(pg.project ? { project: pg.project } : {}) });
const lastSortIn = (parent: string | null) => Math.max(0, ...(tree?.pages ?? []).filter((p) => p.parent === parent).map((p) => p.sort));
function demoCreate(input: { parent?: string | null; kind?: "page" | "db"; title?: string; icon?: string; body?: Block[]; schema?: Schema; project?: string | null }): Page {
  const t = stamp(), kind = input.kind ?? "page", parent = input.parent ?? null;
  const pg: Page = { id: newId(), parent, kind, title: input.title ?? "", icon: input.icon ?? "", fav: false, sort: lastSortIn(parent) + 1, updatedAt: t, db: null, values: {},
    body: input.body ?? [], cover: null, rev: 1, by: "owner", createdAt: t, backlinks: [], ...(input.project ? { project: input.project } : {}), ...(kind === "db" ? { schema: input.schema ? cleanSchema(input.schema) : newSchema(), rows: [] } : {}) };
  cache.set(pg.id, pg);
  if (tree) { tree = { ...tree, pages: [...tree.pages, nodeOf(pg)] }; emit("tree"); }
  return pg;
}
function demoMove(id: string, to: { parent?: string | null; after?: string; before?: string }) {
  if (!tree) return;
  const me = tree.pages.find((p) => p.id === id);
  if (!me) return;
  const parent = "parent" in to ? to.parent ?? null : me.parent;
  // never into itself or anything inside it
  for (let at: string | null = parent; at; at = tree.pages.find((p) => p.id === at)?.parent ?? null) if (at === id) throw new Error("A page can't go inside itself.");
  const sibs = tree.pages.filter((p) => p.parent === parent && p.id !== id).sort((a, b) => a.sort - b.sort);
  const i = sibs.findIndex((p) => p.id === (to.before ?? to.after));
  const at = i < 0 ? sibs.length : to.before ? i : i + 1;
  const lo = sibs[at - 1]?.sort ?? (sibs[0]?.sort ?? 1) - 1, hi = sibs[at]?.sort ?? lo + 2;
  patchNode(id, { parent, sort: (lo + hi) / 2 });
  const pg = cache.get(id);
  if (pg) cache.set(id, { ...pg, parent });
}
function demoTrash(id: string) {
  const pg = cache.get(id);
  if (pg?.db) { const d = cache.get(pg.db); if (d?.rows) { cache.set(d.id, { ...d, rows: d.rows.filter((r) => r.id !== id) }); emit(`page:${d.id}`); } }
  if (tree) {
    const gone = new Set([id]);
    for (let grew = true; grew;) { grew = false; for (const p of tree.pages) if (p.parent && gone.has(p.parent) && !gone.has(p.id)) { gone.add(p.id); grew = true; } }
    tree = { ...tree, pages: tree.pages.filter((p) => !gone.has(p.id)) };
    for (const g of gone) cache.delete(g);
    emit("tree");
  }
  cache.delete(id);
}
function demoDuplicate(id: string): Page {
  const src = cache.get(id);
  if (!src) throw new Error("Open it once first, then duplicate it.");
  if (src.db) {
    const row = demoRow(src.db, { title: `${src.title} (copy)`, values: src.values });
    const pg = { ...cache.get(row.id)!, body: structuredClone(src.body) };
    cache.set(pg.id, pg);
    const d = cache.get(src.db);
    if (d?.rows) { cache.set(d.id, { ...d, rows: [...d.rows, row] }); emit(`page:${d.id}`); }
    return pg;
  }
  const pg = demoCreate({ parent: src.parent, kind: src.kind, title: `${src.title} (copy)`, icon: src.icon, body: structuredClone(src.body), schema: src.schema });
  if (src.rows) cache.set(pg.id, { ...cache.get(pg.id)!, rows: src.rows.map((r) => ({ ...r, id: newId() })) });
  return cache.get(pg.id)!;
}
// demo mode: a new row and a new place for a row, on screen only
function demoRow(dbId: string, input: { title?: string; values?: Values }): Row & { rev: number } {
  const d = cache.get(dbId)!, t = new Date().toISOString();
  const row = { id: newId(), title: input.title ?? "", icon: "", values: strip(input.values ?? {}), sort: Math.max(0, ...(d.rows ?? []).map((r) => r.sort)) + 1, createdAt: t, updatedAt: t, by: "owner", rev: 1 };
  const schema = d.schema!;
  cache.set(row.id, { ...row, parent: null, kind: "page", fav: false, db: dbId, body: [], cover: null, backlinks: [], table: { id: d.id, title: d.title, icon: d.icon, schema },
    linked: { ...(d.linked ?? {}), [d.id]: { title: d.title, icon: d.icon, schema, rows: [...(d.rows ?? []), row] } } });
  return row;
}
function demoSort(dbId: string, rowId: string, to: { after?: string; before?: string }) {
  const rows = (cache.get(dbId)?.rows ?? []).filter((r) => r.id !== rowId);
  const i = rows.findIndex((r) => r.id === (to.before ?? to.after));
  const at = i < 0 ? rows.length : to.before ? i : i + 1;
  const lo = rows[at - 1]?.sort ?? (rows[0]?.sort ?? 1) - 1, hi = rows[at]?.sort ?? lo + 2;
  return { sort: (lo + hi) / 2 };
}

/** Debounced value for search boxes. */
export function useDebounced<T>(v: T, ms = 200) {
  const [x, setX] = useState(v);
  useEffect(() => { const t = setTimeout(() => setX(v), ms); return () => clearTimeout(t); }, [v, ms]);
  return x;
}
