// Pages: databases. A database shows through one of its views (table, board, calendar, gallery, list); each view keeps
// its own filters, sorts, grouping and visible properties in the database's schema, so every place it's shown (its own
// page, an inline block on another page) agrees. Rows open in the side peek (peek.tsx) or as a page of their own.
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTouchInput } from "../../components/ContextMenu";
import { ArrowDown, ArrowDownAZ, ArrowUp, ArrowUpAZ, Check, ChevronDown, ChevronLeft, ChevronRight, Copy, Eye, EyeOff, Filter as FilterIcon, Maximize2, MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import {
  computeRow, FILTER_OPS, filterValues, GROUPABLE, groupRows, newId, PROP_LABEL, rowFinished, titleProp, VIEW_LABEL, viewRows,
  type Computed, type Filter, type FilterOp, type Linked, type Page, type Prop, type PropType, type Row, type Schema, type Value, type View, type ViewType,
} from "../../lib/pages-model";
import { addRow, moveRow, saveSchema, setRow, softly, trashRow, useDb, useTree } from "./data";
import { CellEdit, CellView, PROP_ICON } from "./cells";
import { anchorOf, MenuPop, Popover, PromptPop, type Anchor, type Item } from "./menus";
import { openPeek } from "./peek-store";
import { Button, IconButton, Menu } from "../../components/ui";
import { useConfirm } from "../../components/Dialog";

const VIEW_ICON: Record<ViewType, string> = { table: "▦", board: "▥", calendar: "📅", gallery: "▣", list: "☰" };
const EDITABLE_TYPES: PropType[] = ["text", "number", "select", "multi", "status", "date", "checkbox", "url", "email", "relation"];
const ADDABLE: PropType[] = ["text", "number", "select", "multi", "status", "date", "checkbox", "url", "email", "relation", "rollup", "created", "updated"];

/** Everything a view needs about its database: properties, rows, the rows its relations reach, computed values. */
function useModel(page: Page | null) {
  return useMemo(() => {
    if (!page?.schema || !page.rows) return null;
    const schema = page.schema, rows = page.rows, linked: Record<string, Linked> = { ...(page.linked ?? {}), [page.id]: { title: page.title, icon: page.icon, schema, rows } };
    const ctx = { rowsOf: (d: string) => linked[d]?.rows ?? [], propsOf: (d: string) => linked[d]?.schema.props ?? [] };
    const comp = new Map<string, Computed>();
    const computed = (r: Row) => { let c = comp.get(r.id); if (!c) { c = computeRow(r, schema.props, ctx); comp.set(r.id, c); } return c; };
    return { schema, rows, linked, computed };
  }, [page]);
}

/** A database inline on a page (the "dbview" block). */
export function DbBlock({ dbId, viewId, filter, onOpen, onView }: { dbId: string; viewId?: string; filter?: Filter[]; onOpen: (id: string) => void; onView: (v: string) => void }) {
  const { page, error } = useDb(dbId);
  if (error) return <div className="pg-db-missing">This database isn't here anymore (it may be in the trash).</div>;
  if (!page) return <div className="pg-db-loading">Loading the database…</div>;
  return (
    <div className="pg-db inline">
      <button type="button" className="pg-db-title" onClick={() => onOpen(dbId)}><span>{page.icon || "🗂️"}</span>{page.title || "Untitled database"}<Maximize2 size={12} /></button>
      <DbViews page={page} viewId={viewId} setViewId={onView} extra={filter} onOpen={onOpen} />
    </div>
  );
}

/** A database's views, with the toolbar. */
export function DbViews({ page, viewId, setViewId, extra = [], onOpen }: { page: Page; viewId?: string; setViewId: (id: string) => void; extra?: Filter[]; onOpen: (id: string) => void }) {
  const m = useModel(page);
  const [menu, setMenu] = useState<{ kind: string; at: Anchor; data?: any } | null>(null);
  const [q, setQ] = useState("");
  const [moreEl, setMoreEl] = useState<HTMLElement | null>(null); // (the ⋯, for the editors opened from it)
  const folds = useFolds(page.id, viewId ?? page.schema?.views[0]?.id ?? "");
  if (!m) return null;
  const { schema } = m;
  const view = schema.views.find((v) => v.id === viewId) ?? schema.views[0];
  const save = (next: Schema) => saveSchema(page.id, next);
  const saveView = (v: View) => save({ ...schema, views: schema.views.map((x) => (x.id === v.id ? v : x)) });
  const search: Filter[] = q.trim() ? [{ prop: titleProp(schema.props).id, op: "contains", value: q.trim() }] : [];
  const rows = viewRows(m.rows, schema.props, view, [...extra, ...search], m.computed);
  const newRow = async (values = {}) => { const r = await addRow(page.id, { values: { ...defaultsFrom(view, schema.props), ...values } }); openPeek(page.id, r.id); };
  const addView = (type: ViewType) => {
    const v: View = { id: newId(), name: VIEW_LABEL[type], type };
    if (type === "board") v.group = schema.props.find((p) => p.type === "status" || p.type === "select")?.id;
    if (type === "calendar") v.date = schema.props.find((p) => p.type === "date")?.id;
    void softly(save({ ...schema, views: [...schema.views, v] })).then(() => setViewId(v.id));
  };
  const viewMenu = (v: View): Item[] => [
    { id: "rename", label: "Rename", icon: <Pencil size={13} /> },
    ...(["table", "board", "calendar", "gallery", "list"] as ViewType[]).filter((t) => t !== v.type).map((t) => ({ id: `type:${t}`, label: `Show as ${VIEW_LABEL[t].toLowerCase()}`, icon: VIEW_ICON[t], group: "Layout" })),
    { id: "dup", label: "Duplicate view", icon: <Copy size={13} /> },
    ...(schema.views.length > 1 ? [{ id: "del", label: "Delete view", icon: <Trash2 size={13} />, danger: true }] : []),
  ];
  const onViewMenu = (v: View, it: Item) => {
    if (it.id === "rename") setMenu({ kind: "rename-view", at: menu!.at, data: v });
    else if (it.id.startsWith("type:")) { const t = it.id.slice(5) as ViewType; const nv: View = { ...v, type: t }; if (t === "board" && !nv.group) nv.group = schema.props.find((p) => p.type === "status" || p.type === "select")?.id; if (t === "calendar" && !nv.date) nv.date = schema.props.find((p) => p.type === "date")?.id; void saveView(nv); }
    else if (it.id === "dup") { const nv = { ...structuredClone(v), id: newId(), name: `${v.name} copy` }; void softly(save({ ...schema, views: [...schema.views, nv] })).then(() => setViewId(nv.id)); }
    else if (it.id === "del") { void softly(save({ ...schema, views: schema.views.filter((x) => x.id !== v.id) })); setViewId(schema.views.find((x) => x.id !== v.id)!.id); }
  };
  const tool = (kind: string, at: Element | null) => setMenu({ kind, at: anchorOf(at) }); // (its editor opens under the button, or under the ⋯ it was picked from)
  const nFilters = (view.filter?.length ?? 0), nSorts = view.sort?.length ?? 0;
  const sectionProp = SECTIONED.includes(view.type) ? schema.props.find((p) => p.id === view.sections && GROUPABLE.includes(p.type)) : undefined;
  const sections = sectionProp ? groupRows(rows, sectionProp).filter((g) => g.rows.length) : null;
  const sec: Sections | null = sections && sectionProp ? { prop: sectionProp, groups: sections, folds } : null;
  return (
    <div className="pg-dbv">
      <div className="pg-db-bar">
        <div className="pg-views" role="tablist">
          {schema.views.map((v) => (
            <button key={v.id} type="button" role="tab" aria-selected={v.id === view.id} className={`pg-view-tab ${v.id === view.id ? "on" : ""}`}
              onClick={(e) => (v.id === view.id ? setMenu({ kind: "view", at: anchorOf(e.currentTarget), data: v }) : setViewId(v.id))}
              data-ctx="" onContextMenu={(e) => { e.preventDefault(); setMenu({ kind: "view", at: anchorOf(e.currentTarget), data: v }); }}>
              <span aria-hidden="true">{VIEW_ICON[v.type]}</span>{v.name}
            </button>
          ))}
          <IconButton label="Add a view" icon={<Plus size={13} />} onClick={(e) => setMenu({ kind: "add-view", at: anchorOf(e.currentTarget) })} />
        </div>
        <div className="pg-db-tools">
          <input className="input pg-db-search" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search this database" />
          <Button kind="ghost" size="sm" pressed={!!nFilters} onClick={(e) => tool("filter", e.currentTarget)}>Filter{nFilters ? ` ${nFilters}` : ""}</Button>
          {nSorts > 0 && <Button kind="ghost" size="sm" pressed onClick={(e) => tool("sort", e.currentTarget)}>Sort {nSorts}</Button>}
          {sectionProp && <Button kind="ghost" size="sm" pressed onClick={(e) => tool("sections", e.currentTarget)}>{`Group: ${sectionProp.name}`}</Button>}
          <span className="pg-db-more" ref={setMoreEl}><Menu label="View options" size="sm" align="end" items={[
            ...(nSorts ? [] : [{ label: "Sort", onClick: () => tool("sort", moreEl) }]),
            ...(view.type === "board" ? [{ label: "Group", onClick: () => tool("group", moreEl) }] : []),
            ...(SECTIONED.includes(view.type) && !sectionProp ? [{ label: "Group", onClick: () => tool("sections", moreEl) }] : []),
            ...(view.type === "calendar" ? [{ label: "Date", onClick: () => tool("date", moreEl) }] : [{ label: "Properties", onClick: () => tool("props", moreEl) }]),
          ]} /></span>
          <Button size="sm" icon={<Plus size={12} />} onClick={() => newRow()}>New</Button>
        </div>
      </div>
      {(view.filter?.length ?? 0) > 0 && (
        <div className="pg-chips">
          {view.filter!.map((f, i) => { const p = schema.props.find((x) => x.id === f.prop); return p ? (
            <button key={i} type="button" className={`pg-chip ${menu?.kind === "chip" && menu.data === i ? "on" : ""}`} onClick={(e) => setMenu({ kind: "chip", at: anchorOf(e.currentTarget), data: i })}>
              <span aria-hidden="true">{PROP_ICON[p.type]}</span><span className="pg-chip-t">{filterWords(f, p)}</span><ChevronDown size={12} />
            </button>
          ) : null; })}
          <button type="button" className="pg-chip add" onClick={(e) => setMenu({ kind: "add-filter", at: anchorOf(e.currentTarget) })}><Plus size={12} /> Filter</button>
        </div>
      )}
      {view.type === "table" && <TableView db={page} m={m} view={view} rows={rows} sec={sec} onOpen={onOpen} saveView={saveView} save={save} newRow={newRow} />}
      {view.type === "board" && <BoardView db={page} m={m} view={view} rows={rows} saveView={saveView} save={save} newRow={newRow} />}
      {view.type === "calendar" && <CalendarView db={page} m={m} view={view} rows={rows} saveView={saveView} newRow={newRow} />}
      {view.type === "gallery" && <GalleryView db={page} m={m} view={view} rows={rows} sec={sec} newRow={newRow} />}
      {view.type === "list" && <ListView db={page} m={m} view={view} rows={rows} sec={sec} newRow={newRow} />}
      {menu?.kind === "view" && <MenuPop at={menu.at} items={viewMenu(menu.data)} onPick={(it) => onViewMenu(menu.data, it)} onClose={() => setMenu((x) => (x?.kind === "view" ? null : x))} />}
      {menu?.kind === "rename-view" && <PromptPop at={menu.at} label="View name" initial={menu.data.name} onClose={() => setMenu(null)} onDone={(name) => name.trim() && saveView({ ...menu.data, name: name.trim() })} />}
      {menu?.kind === "add-view" && <MenuPop at={menu.at} title="Add a view" items={(["table", "board", "calendar", "gallery", "list"] as ViewType[]).map((t) => ({ id: t, label: VIEW_LABEL[t], icon: VIEW_ICON[t] }))} onPick={(it) => addView(it.id as ViewType)} onClose={() => setMenu(null)} />}
      {menu?.kind === "filter" && <FilterPop at={menu.at} props={schema.props} view={view} onSave={saveView} onClose={() => setMenu(null)} />}
      {menu?.kind === "chip" && view.filter?.[menu.data] && <Popover at={menu.at} onClose={() => setMenu((x) => (x?.kind === "chip" ? null : x))} width={300}>
        <FilterOne f={view.filter[menu.data]} props={schema.props} onChange={(f) => saveView({ ...view, filter: view.filter!.map((x, j) => (j === menu.data ? f : x)) })}
          onRemove={() => { saveView({ ...view, filter: view.filter!.filter((_, j) => j !== menu.data) }); setMenu(null); }} />
      </Popover>}
      {menu?.kind === "add-filter" && <MenuPop at={menu.at} title="Filter by" items={schema.props.map((p) => ({ id: p.id, label: p.name, icon: PROP_ICON[p.type] }))}
        onPick={(it) => { const p = schema.props.find((x) => x.id === it.id)!; const at = menu.at, i = view.filter?.length ?? 0; saveView({ ...view, filter: [...(view.filter ?? []), newFilter(p)] }); setTimeout(() => setMenu({ kind: "chip", at, data: i })); }}
        onClose={() => setMenu((x) => (x?.kind === "add-filter" ? null : x))} />}
      {menu?.kind === "sort" && <SortPop at={menu.at} props={schema.props} view={view} onSave={saveView} onClose={() => setMenu(null)} />}
      {menu?.kind === "props" && <PropsPop at={menu.at} props={schema.props} view={view} onSave={saveView} onClose={() => setMenu(null)} />}
      {menu?.kind === "group" && <MenuPop at={menu.at} title="Group by" items={schema.props.filter((p) => p.type === "select" || p.type === "status" || p.type === "multi").map((p) => ({ id: p.id, label: p.name, icon: PROP_ICON[p.type], hint: p.id === view.group ? "Now" : undefined }))} onPick={(it) => saveView({ ...view, group: it.id })} onClose={() => setMenu(null)} />}
      {menu?.kind === "sections" && <SectionsPop at={menu.at} props={schema.props} view={view} sec={sec} onSave={saveView} onClose={() => setMenu(null)} />}
      {menu?.kind === "date" && <MenuPop at={menu.at} title="Lay rows out by" items={schema.props.filter((p) => p.type === "date" || p.type === "created" || p.type === "updated").map((p) => ({ id: p.id, label: p.name, icon: PROP_ICON[p.type], hint: p.id === view.date ? "Now" : undefined }))} onPick={(it) => saveView({ ...view, date: it.id })} onClose={() => setMenu(null)} />}
    </div>
  );
}
/** A new row made from a filtered view starts with the values that keep it in that view. */
function defaultsFrom(view: View, props: Prop[]): Record<string, Value> {
  const out: Record<string, Value> = {};
  for (const f of view.filter ?? []) {
    const p = props.find((x) => x.id === f.prop); if (!p) continue;
    const want = f.op === "is" && p.options ? filterValues(f) : [];
    if (want.length === 1 && (p.type === "select" || p.type === "status")) out[p.id] = want[0];
    if (want.length === 1 && p.type === "multi") out[p.id] = [want[0]];
    if (f.op === "checked") out[p.id] = true;
    if (f.op === "is" && p.type === "relation" && typeof f.value === "string") out[p.id] = [f.value];
  }
  return out;
}
const visibleProps = (props: Prop[], view: View) => props.filter((p) => p.type !== "title" && !(view.hidden ?? []).includes(p.id));
const cardProps = (props: Prop[], view: View) => (view.show ? props.filter((p) => view.show!.includes(p.id)) : props.filter((p) => p.type !== "title" && p.type !== "created" && p.type !== "updated").slice(0, 3));

// Like Notion, a view draws its first rows and a "Load more" for the rest (the Songs database has 3,854 rows, about
// 46,000 cells drawn at once in a table): 100 at a time; search, filters and sorting still cover every row
const ROWS_AT_ONCE = 100;
function useMore(rows: Row[], key: string) {
  const [limit, setLimit] = useState(ROWS_AT_ONCE);
  useEffect(() => setLimit(ROWS_AT_ONCE), [key]);
  const left = rows.length - limit;
  const more = left > 0 ? <button type="button" className="pg-more" onClick={() => setLimit((n) => n + ROWS_AT_ONCE)}>Load {Math.min(ROWS_AT_ONCE, left)} more <span className="pg-count">{left} not shown</span></button> : null;
  return { shown: left > 0 ? rows.slice(0, limit) : rows, more };
}

// ── groups: a table, list or gallery split by a property's choices, each group folding shut ─────────────
const SECTIONED: ViewType[] = ["table", "list", "gallery"];
type Group = ReturnType<typeof groupRows>[number];
type Folds = { has: (key: string) => boolean; toggle: (key: string) => void; setAll: (keys: string[]) => void };
type Sections = { prop: Prop; groups: Group[]; folds: Folds };
const FOLD_KEY = "bwos.pages.folds";
const NONE = "-"; // the group of rows with nothing picked
const readFolds = (): Record<string, string[]> => { try { const v = JSON.parse(localStorage.getItem(FOLD_KEY) ?? "{}"); return v && typeof v === "object" ? v : {}; } catch { return {}; } };
/** Which groups are folded shut, per view, on this device (a fold isn't worth sending the whole database back for). */
function useFolds(dbId: string, viewId: string): Folds {
  const id = `${dbId}:${viewId}`;
  const [shut, setShut] = useState<string[]>(() => readFolds()[id] ?? []);
  useEffect(() => setShut(readFolds()[id] ?? []), [id]);
  const keep = (next: string[]) => {
    setShut(next);
    try { const all = readFolds(); if (next.length) all[id] = next; else delete all[id]; localStorage.setItem(FOLD_KEY, JSON.stringify(all)); } catch { /* full or blocked: the fold lasts until the page closes */ }
  };
  return { has: (k) => shut.includes(k || NONE), toggle: (k) => { const x = k || NONE; keep(shut.includes(x) ? shut.filter((s) => s !== x) : [...shut, x]); }, setAll: (keys) => keep(keys.map((k) => k || NONE)) };
}
/** A new row made in a group starts in that group. */
const groupValues = (p: Prop, key: string): Record<string, Value> => (key ? { [p.id]: p.type === "multi" ? [key] : key } : {});
/** A group's heading: tap it to fold or open the group. */
function GroupHead({ g, folds, onNew }: { g: Group; folds: Folds; onNew: () => void }) {
  const shut = folds.has(g.key);
  return (
    <div className="pg-grp-h">
      <button type="button" className="pg-grp-t" aria-expanded={!shut} onClick={() => folds.toggle(g.key)}>
        {shut ? <ChevronRight size={14} /> : <ChevronDown size={14} />}<span className={`pg-tag c-${g.color}`}>{g.name}</span><span className="pg-count">{g.rows.length}</span>
      </button>
      <button type="button" className="icon-btn" title={`New in ${g.name}`} aria-label={`New in ${g.name}`} onClick={onNew}><Plus size={13} /></button>
    </div>
  );
}
/** A group's rows, the first of them with a "Load more" (a group of the Songs database can hold thousands). */
const GROUP_ROWS_AT_ONCE = 50;
function GroupRows({ rows, children }: { rows: Row[]; children: (shown: Row[], more: ReactNode) => ReactNode }) {
  const [limit, setLimit] = useState(GROUP_ROWS_AT_ONCE);
  const left = rows.length - limit;
  const more = left > 0 ? <button type="button" className="pg-more" onClick={() => setLimit((n) => n + GROUP_ROWS_AT_ONCE)}>Load {Math.min(GROUP_ROWS_AT_ONCE, left)} more <span className="pg-count">{left} not shown</span></button> : null;
  return <>{children(left > 0 ? rows.slice(0, limit) : rows, more)}</>;
}
function SectionsPop({ at, props, view, sec, onSave, onClose }: { at: Anchor; props: Prop[]; view: View; sec: Sections | null; onSave: (v: View) => void; onClose: () => void }) {
  const options = props.filter((p) => GROUPABLE.includes(p.type));
  const pick = (id?: string) => { const { sections: _old, ...rest } = view; onSave(id ? { ...rest, sections: id } : rest); };
  return (
    <Popover at={at} onClose={onClose} width={260}>
      <div className="pg-pop-h">Group by</div>
      <div className="pg-list">
        {!options.length && <p className="dim small pg-pop-note">Add a Select, Status or Multi-select property first, a Category for one. Rows group by what's picked in it.</p>}
        {options.map((p) => (
          <button key={p.id} type="button" className={`pg-list-i ${p.id === sec?.prop.id ? "on" : ""}`} aria-pressed={p.id === sec?.prop.id} onClick={() => pick(p.id)}>
            <span className="pg-list-ic" aria-hidden="true">{PROP_ICON[p.type]}</span><span className="pg-list-t"><b>{p.name}</b><small>{p.id === sec?.prop.id ? "Grouped by this" : PROP_LABEL[p.type]}</small></span>
          </button>
        ))}
        {sec && <button type="button" className="pg-list-i" onClick={() => { pick(); onClose(); }}><span className="pg-list-ic" aria-hidden="true">✕</span><span className="pg-list-t"><b>No grouping</b></span></button>}
      </div>
      {sec && <div className="pg-pop-foot">
        <button type="button" className="btn ghost sm" onClick={() => sec.folds.setAll(sec.groups.map((g) => g.key))}>Fold all</button>
        <button type="button" className="btn ghost sm" onClick={() => sec.folds.setAll([])}>Open all</button>
      </div>}
    </Popover>
  );
}
type ViewProps = { db: Page; m: NonNullable<ReturnType<typeof useModel>>; view: View; rows: Row[]; sec?: Sections | null; newRow: (values?: Record<string, Value>) => void };

// ── table ────────────────────────────────────────────────
function TableView({ db, m, view, rows, sec, onOpen, saveView, save, newRow }: ViewProps & { onOpen: (id: string) => void; saveView: (v: View) => void; save: (s: Schema) => void }) {
  const props = [titleProp(m.schema.props), ...visibleProps(m.schema.props, view)];
  const [edit, setEdit] = useState<{ row: Row; prop: Prop; at: Anchor } | null>(null);
  const [colMenu, setColMenu] = useState<{ prop: Prop; at: Anchor } | null>(null);
  const confirm = useConfirm();
  const [addCol, setAddCol] = useState<Anchor | null>(null);
  const [rename, setRename] = useState<{ prop: Prop; at: Anchor } | null>(null);
  const [titleEdit, setTitleEdit] = useState<string | null>(null);
  const [rowMenu, setRowMenu] = useState<{ row: Row; at: Anchor } | null>(null);
  const touchIn = useTouchInput(); // a finger or the Pencil: a long press on a row's name is its menu, not a drag
  const drag = useRef<string | null>(null);
  const page = useMore(rows, `${db.id}:${view.id}`);
  const setProp = (p: Prop) => save({ ...m.schema, props: m.schema.props.map((x) => (x.id === p.id ? p : x)) });
  const colItems = (p: Prop): Item[] => [
    { id: "rename", label: "Rename", icon: <Pencil size={13} /> },
    { id: "asc", label: "Sort ascending", icon: <ArrowDownAZ size={13} /> }, { id: "desc", label: "Sort descending", icon: <ArrowUpAZ size={13} /> },
    { id: "filter", label: "Filter by this", icon: <FilterIcon size={13} /> },
    ...(p.type !== "title" ? [
      { id: "hide", label: "Hide in this view", icon: <EyeOff size={13} /> },
      ...(EDITABLE_TYPES.includes(p.type) && !p.locked ? (["text", "number", "select", "multi", "status", "date", "checkbox", "url", "email"] as PropType[]).filter((t) => t !== p.type).map((t) => ({ id: `type:${t}`, label: PROP_LABEL[t], icon: PROP_ICON[t], group: "Change type" })) : []),
      ...(!p.locked ? [{ id: "del", label: "Delete property", icon: <Trash2 size={13} />, danger: true }] : []),
    ] : []),
  ];
  const onCol = (p: Prop, it: Item) => {
    if (it.id === "rename") setRename({ prop: p, at: colMenu!.at });
    else if (it.id === "asc" || it.id === "desc") saveView({ ...view, sort: [{ prop: p.id, dir: it.id }] });
    else if (it.id === "filter") saveView({ ...view, filter: [...(view.filter ?? []), newFilter(p)] });
    else if (it.id === "hide") saveView({ ...view, hidden: [...(view.hidden ?? []), p.id] });
    else if (it.id.startsWith("type:")) { const t = it.id.slice(5) as PropType; setProp({ ...p, type: t, options: t === "select" || t === "multi" || t === "status" ? p.options ?? [] : undefined }); }
    else if (it.id === "del") void confirm({ title: `Delete the “${p.name}” Property?`, body: "Its values in every row go with it, and any view that sorts, filters or groups by it stops doing so.", yes: "Delete property", danger: true }).then((yes) => yes && save({ ...m.schema, props: m.schema.props.filter((x) => x.id !== p.id && !(x.type === "rollup" && x.rel === p.id)), views: m.schema.views.map((v) => ({ ...v, ...(v.sections === p.id ? { sections: undefined } : {}), hidden: v.hidden?.filter((h) => h !== p.id), filter: v.filter?.filter((f) => f.prop !== p.id), sort: v.sort?.filter((s) => s.prop !== p.id) })) }));
  };
  const cellClick = (row: Row, p: Prop, el: HTMLElement) => {
    if (p.locked || p.type === "backrel" || p.type === "rollup" || p.type === "created" || p.type === "updated") return;
    if (p.type === "checkbox") { void setRow(db.id, row.id, { values: { [p.id]: !row.values[p.id] } }); return; }
    setEdit({ row, prop: p, at: anchorOf(el) });
  };
  const tr = (r: Row, key = r.id) => (
            <tr key={key} draggable={!view.sort?.length && !touchIn} onDragStart={() => { drag.current = r.id; }} onDragOver={(e) => drag.current && e.preventDefault()}
              onDrop={() => { const from = drag.current; drag.current = null; if (from && from !== r.id) void softly(moveRow(db.id, from, { before: r.id })); }}>
              {props.map((p) => p.type === "title" ? (
                <td key={p.id} className="pg-td-title" data-ctx="" onContextMenu={(e) => { e.preventDefault(); setRowMenu({ row: r, at: { x: e.clientX, y: e.clientY } }); }}>
                  {titleEdit === r.id
                    ? <input className="input pg-title-in" autoFocus defaultValue={r.title} onBlur={(e) => { setTitleEdit(null); if (e.target.value !== r.title) void setRow(db.id, r.id, { title: e.target.value }); }} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setTitleEdit(null); }} />
                    : <span className="pg-td-t"><span className="pg-row-ic">{r.icon || "📄"}</span><span className="pg-row-name" onClick={() => (r.synced ? openPeek(db.id, r.id) : setTitleEdit(r.id))}>{r.title || <span className="dim">Untitled</span>}</span>
                        <button type="button" className="pg-open" onClick={() => openPeek(db.id, r.id)}>Open</button></span>}
                </td>
              ) : (
                <td key={p.id} className={`pg-td t-${p.type} ${p.locked ? "locked" : ""}`} onClick={(e) => cellClick(r, p, e.currentTarget)}>
                  <CellView prop={p} value={r.values[p.id]} computed={m.computed(r)} linked={m.linked} finished={rowFinished(m.schema.props, r.values)} onOpen={(id) => onOpen(id)} />
                </td>
              ))}
              <td />
            </tr>
  );
  return (
    <div className="pg-table-wrap">
      <table className="pg-table">
        <thead>
          <tr>
            {props.map((p) => (
              <th key={p.id} style={{ width: view.widths?.[p.id] }} onClick={(e) => setColMenu({ prop: p, at: anchorOf(e.currentTarget) })}>
                <span className="pg-th"><span className="pg-th-ic" aria-hidden="true">{PROP_ICON[p.type]}</span>{p.name}{p.locked && <span className="pg-lock" title="Synced: edited where it comes from">🔒</span>}</span>
              </th>
            ))}
            <th className="pg-th-add"><IconButton label="Add a property" icon={<Plus size={13} />} onClick={(e) => { e.stopPropagation(); setAddCol(anchorOf(e.currentTarget)); }} /></th>
          </tr>
        </thead>
        <tbody>
          {!sec && page.shown.map((r) => tr(r))}
          {sec?.groups.map((g) => (
            <Fragment key={g.key || "none"}>
              <tr className="pg-grp"><td colSpan={props.length + 1}><GroupHead g={g} folds={sec.folds} onNew={() => newRow(groupValues(sec.prop, g.key))} /></td></tr>
              {!sec.folds.has(g.key) && <GroupRows rows={g.rows}>{(shown, more) => <>{shown.map((r) => tr(r, `${g.key}:${r.id}`))}{more && <tr className="pg-grp-more"><td colSpan={props.length + 1}>{more}</td></tr>}</>}</GroupRows>}
            </Fragment>
          ))}
        </tbody>
        <tfoot><tr><td colSpan={props.length + 1}>{!sec && page.more}<button type="button" className="pg-add-row" onClick={() => newRow()}><Plus size={12} /> New</button><span className="pg-count">{rows.length} {rows.length === 1 ? "row" : "rows"}</span></td></tr></tfoot>
      </table>
      {edit && <CellEdit prop={edit.prop} value={edit.row.values[edit.prop.id]} linked={m.linked} at={edit.at}
        onSet={(v) => void setRow(db.id, edit.row.id, { values: { [edit.prop.id]: v } })} onSchema={setProp} onDone={() => setEdit(null)}
        onAddLinked={async (d, title) => addRow(d, { title })} />}
      {colMenu && <MenuPop at={colMenu.at} items={colItems(colMenu.prop)} onPick={(it) => onCol(colMenu.prop, it)} onClose={() => setColMenu((x) => (x?.prop.id === colMenu.prop.id ? null : x))} title={colMenu.prop.name} />}
      {rename && <PromptPop at={rename.at} label="Property name" initial={rename.prop.name} onClose={() => setRename(null)} onDone={(name) => name.trim() && setProp({ ...rename.prop, name: name.trim() })} />}
      {addCol && <AddProp at={addCol} db={db} schema={m.schema} onClose={() => setAddCol(null)} />}
      {rowMenu && <MenuPop at={rowMenu.at} items={[{ id: "open", label: "Open", icon: <Maximize2 size={13} /> }, { id: "page", label: "Open as a page", icon: "📄" },
        // a finger or the Pencil can't drag the row (the long press is this menu), so the menu moves it, as dragging would
        ...(touchIn && !view.sort?.length ? [
          { id: "up", label: "Move up", icon: <ArrowUp size={13} />, ...(rows[0]?.id === rowMenu.row.id ? { hint: "Already first" } : {}) },
          { id: "down", label: "Move down", icon: <ArrowDown size={13} />, ...(rows.at(-1)?.id === rowMenu.row.id ? { hint: "Already last" } : {}) },
        ] : []),
        { id: "del", label: "Delete", icon: <Trash2 size={13} />, danger: true }]}
        onPick={(it) => {
          if (it.id === "open") openPeek(db.id, rowMenu.row.id); if (it.id === "page") onOpen(rowMenu.row.id); if (it.id === "del") void softly(trashRow(db.id, rowMenu.row.id));
          if (it.id === "up" || it.id === "down") {
            const i = rows.findIndex((x) => x.id === rowMenu.row.id), next = rows[it.id === "up" ? i - 1 : i + 1];
            if (i >= 0 && next) void softly(moveRow(db.id, rowMenu.row.id, it.id === "up" ? { before: next.id } : { after: next.id }));
          }
        }} onClose={() => setRowMenu(null)} />}
    </div>
  );
}

/** Add a property: a name and a type, and for a relation which database (and whether it shows there too); for a
 *  rollup, which relation and what to count. */
function AddProp({ at, db, schema, onClose }: { at: Anchor; db: Page; schema: Schema; onClose: () => void }) {
  const tree = useTree();
  const [type, setType] = useState<PropType>("text");
  const [name, setName] = useState("");
  const [to, setTo] = useState("");
  const [twin, setTwin] = useState(true);
  const [rel, setRel] = useState("");
  const [fn, setFn] = useState<NonNullable<Prop["fn"]>>("count");
  const [of, setOf] = useState("");
  const [where, setWhere] = useState("");
  const dbs = (tree?.pages ?? []).filter((p) => p.kind === "db");
  const rels = schema.props.filter((p) => p.type === "relation" || p.type === "backrel");
  const relProp = rels.find((p) => p.id === rel);
  const targetDb = relProp?.type === "relation" ? relProp.to : relProp?.from;
  const { page: target } = useDb(type === "rollup" && targetDb ? targetDb : null);
  const ofProp = target?.schema?.props.find((p) => p.id === of);
  const ok = (type !== "relation" || !!to) && (type !== "rollup" || !!rel);
  const add = () => {
    if (!ok) return;
    const p: Prop & { twin?: boolean } = { id: newId(), name: name.trim() || (type === "relation" ? dbs.find((d) => d.id === to)?.title || "Related" : PROP_LABEL[type]), type };
    if (type === "select" || type === "multi") p.options = [];
    if (type === "relation") { p.to = to; p.twin = twin && to !== db.id; }
    if (type === "rollup") { p.rel = rel; p.fn = fn; if (of) p.of = of; if (where) p.where = where; }
    void softly(saveSchema(db.id, { ...schema, props: [...schema.props, p] }));
    onClose();
  };
  return (
    <Popover at={at} onClose={onClose} width={300}>
      <form className="pg-addprop" onSubmit={(e) => { e.preventDefault(); add(); }}>
        <label className="label">Name</label>
        <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={PROP_LABEL[type]} />
        <label className="label">Type</label>
        <div className="pg-type-grid">{ADDABLE.map((t) => <button key={t} type="button" className={`pg-type ${t === type ? "on" : ""}`} onClick={() => setType(t)}><span aria-hidden="true">{PROP_ICON[t]}</span>{PROP_LABEL[t]}</button>)}</div>
        {type === "relation" && <>
          <label className="label">Links to</label>
          <select className="select" value={to} onChange={(e) => setTo(e.target.value)}><option value="">Pick a database…</option>{dbs.map((d) => <option key={d.id} value={d.id}>{d.icon} {d.title || "Untitled"}{d.id === db.id ? " (this one)" : ""}</option>)}</select>
          {to && to !== db.id && <label className="pg-check-line"><input type="checkbox" checked={twin} onChange={(e) => setTwin(e.target.checked)} /> Show it on {dbs.find((d) => d.id === to)?.title || "that database"} too</label>}
        </>}
        {type === "rollup" && <>
          {!rels.length && <p className="dim small">Add a relation first: a rollup counts or adds up what a relation links to.</p>}
          {rels.length > 0 && <>
            <label className="label">Over</label>
            <select className="select" value={rel} onChange={(e) => { setRel(e.target.value); setOf(""); }}><option value="">Pick a relation…</option>{rels.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>
            <label className="label">Show</label>
            <select className="select" value={fn} onChange={(e) => setFn(e.target.value as any)}>
              <option value="count">How many</option><option value="percent-where">Percent that are…</option><option value="count-where">How many are…</option>
              <option value="sum">Sum of…</option><option value="avg">Average of…</option><option value="min">Smallest…</option><option value="max">Largest…</option>
            </select>
            {fn !== "count" && target?.schema && <>
              <select className="select" value={of} onChange={(e) => setOf(e.target.value)}><option value="">Which property…</option>{target.schema.props.filter((p) => (fn === "percent-where" || fn === "count-where") ? ["checkbox", "status", "select"].includes(p.type) : p.type === "number").map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
              {(fn === "percent-where" || fn === "count-where") && ofProp?.options && <select className="select" value={where} onChange={(e) => setWhere(e.target.value)}><option value="">Which value…</option>{ofProp.options.map((o) => <option key={o.id} value={o.name}>{o.name}</option>)}</select>}
            </>}
          </>}
        </>}
        <div className="pg-prompt-b"><button type="button" className="btn ghost sm" onClick={onClose}>Cancel</button><button className="btn primary sm" disabled={!ok}>Add</button></div>
      </form>
    </Popover>
  );
}

// ── board ────────────────────────────────────────────────
function BoardView({ db, m, view, rows, saveView, save, newRow }: ViewProps & { saveView: (v: View) => void; save: (s: Schema) => Promise<unknown> }) {
  const group = m.schema.props.find((p) => p.id === view.group);
  const drag = useRef<{ row: string; from: string } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  if (!group) {
    const options = m.schema.props.filter((p) => p.type === "select" || p.type === "status" || p.type === "multi");
    return (
      <div className="pg-db-empty">
        <p>A board groups rows into columns by a select or status property.</p>
        {options.length
          ? <div className="pg-db-empty-b">{options.map((p) => <button key={p.id} type="button" className="btn sm" onClick={() => saveView({ ...view, group: p.id })}>Group by {p.name}</button>)}</div>
          : <button type="button" className="btn primary sm" onClick={() => { const st: Prop = { id: newId(), name: "Status", type: "status" }; void softly(save({ ...m.schema, props: [...m.schema.props, st], views: m.schema.views.map((v) => (v.id === view.id ? { ...v, group: st.id } : v)) })); }}>Add a Status property</button>}
      </div>
    );
  }
  const cols = groupRows(rows, group);
  const drop = (key: string, before?: string) => {
    const d = drag.current; drag.current = null; setOver(null);
    if (!d) return;
    const row = m.rows.find((r) => r.id === d.row); if (!row) return;
    if (d.from !== key) {
      let v: Value;
      if (group.type === "multi") { const cur = ((row.values[group.id] as string[]) ?? []).filter((x) => x !== d.from); v = key ? [...new Set([...cur, key])] : cur; }
      else v = key || null;
      void setRow(db.id, row.id, { values: { [group.id]: v } });
    }
    if (before && before !== row.id && !view.sort?.length) void softly(moveRow(db.id, row.id, { before }));
  };
  const shownProps = cardProps(m.schema.props, view).filter((p) => p.id !== group.id);
  return (
    <div className="pg-board">
      {cols.filter((c) => c.key || c.rows.length).map((c) => (
        <div key={c.key || "none"} className={`pg-col ${over === c.key ? "drop" : ""}`} onDragOver={(e) => { e.preventDefault(); setOver(c.key); }} onDragLeave={() => setOver(null)} onDrop={() => drop(c.key)}>
          <div className="pg-col-h"><span className={`pg-tag c-${c.color}`}>{c.name}</span><span className="pg-count">{c.rows.length}</span></div>
          {c.rows.map((r) => (
            <button key={r.id} type="button" className="pg-card" draggable onDragStart={() => { drag.current = { row: r.id, from: c.key }; }} onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => { e.stopPropagation(); drop(c.key, r.id); }} onClick={() => openPeek(db.id, r.id)}>
              <b>{r.icon && <span className="pg-row-ic">{r.icon}</span>}{r.title || "Untitled"}</b>
              {shownProps.length > 0 && <span className="pg-card-props">{shownProps.map((p) => <CellView key={p.id} prop={p} value={r.values[p.id]} computed={m.computed(r)} linked={m.linked} finished={rowFinished(m.schema.props, r.values)} />)}</span>}
            </button>
          ))}
          <button type="button" className="pg-add-row" onClick={() => newRow(c.key ? { [group.id]: group.type === "multi" ? [c.key] : c.key } : {})}><Plus size={12} /> New</button>
        </div>
      ))}
    </div>
  );
}

// ── calendar ─────────────────────────────────────────────
function CalendarView({ db, m, view, rows, saveView, newRow }: ViewProps & { saveView: (v: View) => void }) {
  const dateProp = m.schema.props.find((p) => p.id === view.date);
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const drag = useRef<string | null>(null);
  if (!dateProp) {
    const options = m.schema.props.filter((p) => p.type === "date");
    return <div className="pg-db-empty"><p>A calendar lays rows out by a date property.</p>
      {options.length ? <div className="pg-db-empty-b">{options.map((p) => <button key={p.id} type="button" className="btn sm" onClick={() => saveView({ ...view, date: p.id })}>Use {p.name}</button>)}</div> : <p className="dim">Add a Date property first.</p>}</div>;
  }
  const valueOf = (r: Row) => { const v = dateProp.type === "date" ? r.values[dateProp.id] : m.computed(r)[dateProp.id]; return typeof v === "string" ? v.slice(0, 10) : ""; };
  const start = new Date(month); start.setDate(1 - ((month.getDay() + 6) % 7)); // weeks start Monday
  const days = Array.from({ length: 42 }, (_, i) => { const d = new Date(start); d.setDate(start.getDate() + i); return d; });
  const key = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const todayKey = key(new Date());
  const byDay = new Map<string, Row[]>();
  for (const r of rows) { const k = valueOf(r); if (k) byDay.set(k, [...(byDay.get(k) ?? []), r]); }
  const undated = rows.filter((r) => !valueOf(r)).length;
  const move = (k: string) => { const id = drag.current; drag.current = null; if (!id || dateProp.type !== "date") return; const r = m.rows.find((x) => x.id === id); const old = r?.values[dateProp.id]; void setRow(db.id, id, { values: { [dateProp.id]: typeof old === "string" && old.length > 10 ? `${k}${old.slice(10)}` : k } }); };
  return (
    <div className="pg-cal">
      <div className="pg-cal-h">
        <b>{month.toLocaleDateString(undefined, { month: "long", year: "numeric" })}</b>
        <span className="grow" />
        {undated > 0 && <span className="dim small">{undated} without a date</span>}
        <button type="button" className="btn ghost sm" onClick={() => { const d = new Date(); setMonth(new Date(d.getFullYear(), d.getMonth(), 1)); }}>Today</button>
        <button type="button" className="icon-btn" aria-label="Previous month" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}><ChevronLeft size={14} /></button>
        <button type="button" className="icon-btn" aria-label="Next month" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}><ChevronRight size={14} /></button>
      </div>
      <div className="pg-cal-grid">
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <div key={d} className="pg-dow">{d}</div>)}
        {days.map((d) => {
          const k = key(d), items = byDay.get(k) ?? [];
          return (
            <div key={k} className={`pg-day ${d.getMonth() !== month.getMonth() ? "out" : ""} ${k === todayKey ? "today" : ""}`} onDragOver={(e) => e.preventDefault()} onDrop={() => move(k)}>
              <span className="pg-day-n">{d.getDate()}</span>
              {dateProp.type === "date" && <button type="button" className="pg-day-add" aria-label={`New on ${k}`} onClick={() => newRow({ [dateProp.id]: k })}><Plus size={11} /></button>}
              {items.slice(0, 4).map((r) => <button key={r.id} type="button" className="pg-ev" draggable={dateProp.type === "date"} onDragStart={() => { drag.current = r.id; }} onClick={() => openPeek(db.id, r.id)}>{r.icon} {r.title || "Untitled"}</button>)}
              {items.length > 4 && <span className="pg-more">+{items.length - 4} more</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── gallery and list ─────────────────────────────────────
function GalleryView({ db, m, view, rows, sec, newRow }: ViewProps) {
  const shown = cardProps(m.schema.props, view).filter((p) => p.id !== sec?.prop.id);
  const page = useMore(rows, `${db.id}:${view.id}`);
  const card = (r: Row) => (
    <button key={r.id} type="button" className="pg-gcard" onClick={() => openPeek(db.id, r.id)}>
      <span className="pg-gcard-art">{r.icon || "📄"}</span>
      <span className="pg-gcard-b"><b>{r.title || "Untitled"}</b>{shown.map((p) => <CellView key={p.id} prop={p} value={r.values[p.id]} computed={m.computed(r)} linked={m.linked} finished={rowFinished(m.schema.props, r.values)} />)}</span>
    </button>
  );
  if (sec) return (
    <div className="pg-groups">
      {sec.groups.map((g) => (
        <section key={g.key || "none"} className="pg-group">
          <GroupHead g={g} folds={sec.folds} onNew={() => newRow(groupValues(sec.prop, g.key))} />
          {!sec.folds.has(g.key) && <GroupRows rows={g.rows}>{(some, more) => <div className="pg-gallery">{some.map(card)}{more}</div>}</GroupRows>}
        </section>
      ))}
      {!sec.groups.length && <button type="button" className="pg-add-row" onClick={() => newRow()}><Plus size={12} /> New</button>}
    </div>
  );
  return (
    <div className="pg-gallery">
      {page.shown.map(card)}
      {page.more}
      <button type="button" className="pg-gcard add" onClick={() => newRow()}><Plus size={16} /> New</button>
    </div>
  );
}
function ListView({ db, m, view, rows, sec, newRow }: ViewProps) {
  const shown = cardProps(m.schema.props, view).filter((p) => p.id !== sec?.prop.id);
  const page = useMore(rows, `${db.id}:${view.id}`);
  const line = (r: Row) => (
    <button key={r.id} type="button" className="pg-li" onClick={() => openPeek(db.id, r.id)}>
      <span className="pg-row-ic">{r.icon || "📄"}</span><b>{r.title || "Untitled"}</b><span className="grow" />
      {shown.map((p) => <CellView key={p.id} prop={p} value={r.values[p.id]} computed={m.computed(r)} linked={m.linked} finished={rowFinished(m.schema.props, r.values)} />)}
    </button>
  );
  if (sec) return (
    <div className="pg-groups">
      {sec.groups.map((g) => (
        <section key={g.key || "none"} className="pg-group">
          <GroupHead g={g} folds={sec.folds} onNew={() => newRow(groupValues(sec.prop, g.key))} />
          {!sec.folds.has(g.key) && <GroupRows rows={g.rows}>{(some, more) => <div className="pg-listv">{some.map(line)}{more}</div>}</GroupRows>}
        </section>
      ))}
      <button type="button" className="pg-add-row" onClick={() => newRow()}><Plus size={12} /> New</button>
    </div>
  );
  return (
    <div className="pg-listv">
      {page.shown.map(line)}
      {page.more}
      <button type="button" className="pg-add-row" onClick={() => newRow()}><Plus size={12} /> New</button>
    </div>
  );
}

// ── filter, sort, visible properties ─────────────────────
const OPS_FOR: Record<string, FilterOp[]> = {
  title: ["contains", "not-contains", "is", "is-not", "empty", "not-empty"], text: ["contains", "not-contains", "is", "is-not", "empty", "not-empty"],
  number: ["is", "gt", "lt", "empty", "not-empty"], select: ["is", "is-not", "empty", "not-empty"], status: ["is", "is-not", "empty", "not-empty"],
  multi: ["is", "is-not", "empty", "not-empty"], date: ["on-or-after", "on-or-before", "before", "after", "within-days", "empty", "not-empty"],
  checkbox: ["checked", "unchecked"], url: ["contains", "empty", "not-empty"], email: ["contains", "empty", "not-empty"], relation: ["is", "empty", "not-empty"],
  backrel: ["empty", "not-empty"], rollup: ["gt", "lt", "is"], created: ["on-or-after", "on-or-before", "within-days"], updated: ["on-or-after", "on-or-before", "within-days"],
};
const OP_LABEL: Record<FilterOp, string> = {
  is: "is", "is-not": "is not", contains: "contains", "not-contains": "doesn't contain", empty: "is empty", "not-empty": "isn't empty", before: "is before", after: "is after",
  "on-or-before": "is on or before", "on-or-after": "is on or after", "within-days": "is within the next … days", checked: "is checked", unchecked: "isn't checked", gt: "is more than", lt: "is less than",
};
const NO_VALUE: FilterOp[] = ["empty", "not-empty", "checked", "unchecked"];
const newFilter = (p: Prop): Filter => ({ prop: p.id, op: (OPS_FOR[p.type] ?? ["contains"])[0] });
/** Is this filter's value a tick list of the property's choices? */
const ticks = (f: Filter, p: Prop) => !!p.options && (f.op === "is" || f.op === "is-not");
/** A filter in a few words, for its chip: "Shazam: Verified, Needs a look", "Song # contains M". */
function filterWords(f: Filter, p: Prop): string {
  if (ticks(f, p)) { const n = filterValues(f).map((id) => p.options!.find((o) => o.id === id)?.name).filter(Boolean); return `${p.name}: ${n.length ? `${f.op === "is-not" ? "not " : ""}${n.join(", ")}` : "Any"}`; }
  if (NO_VALUE.includes(f.op)) return `${p.name}: ${OP_LABEL[f.op]}`;
  const v = f.value === undefined || f.value === "" ? "…" : String(f.value);
  return `${p.name} ${f.op === "within-days" ? `is within the next ${v} days` : `${OP_LABEL[f.op]} ${v}`}`;
}
const withOp = (f: Filter, op: FilterOp, p: Prop): Filter => (ticks({ ...f, op }, p) ? { prop: f.prop, op, values: filterValues(f) } : NO_VALUE.includes(op) ? { prop: f.prop, op } : { prop: f.prop, op, value: f.value });
/** What a filter compares against: a tick list of the property's choices, or a box to type in. */
function FilterValue({ f, p, onChange }: { f: Filter; p: Prop; onChange: (f: Filter) => void }) {
  if (NO_VALUE.includes(f.op)) return null;
  if (ticks(f, p)) {
    const on = filterValues(f);
    return (
      <div className="pg-ticks" role="group" aria-label={`${p.name} choices`}>
        {!p.options!.length && <p className="dim small">This property has no choices yet.</p>}
        {p.options!.map((o) => { const hit = on.includes(o.id); return (
          <button key={o.id} type="button" className="pg-tick" role="checkbox" aria-checked={hit} onClick={() => onChange({ prop: f.prop, op: f.op, values: hit ? on.filter((x) => x !== o.id) : [...on, o.id] })}>
            <span className={`pg-tick-box ${hit ? "on" : ""}`}>{hit && <Check size={11} />}</span><span className={`pg-tag c-${o.color}`}>{o.name}</span>
          </button>
        ); })}
      </div>
    );
  }
  return <input className="input" type={p.type === "date" || p.type === "created" || p.type === "updated" ? (f.op === "within-days" ? "number" : "date") : p.type === "number" || p.type === "rollup" ? "number" : "text"} value={String(f.value ?? "")}
    placeholder="Type a value" onChange={(e) => onChange({ prop: f.prop, op: f.op, value: e.target.type === "number" ? Number(e.target.value) : e.target.value })} />;
}
/** One filter, opened from its chip. */
function FilterOne({ f, props, onChange, onRemove }: { f: Filter; props: Prop[]; onChange: (f: Filter) => void; onRemove: () => void }) {
  const p = props.find((x) => x.id === f.prop); if (!p) return null;
  return (
    <div className="pg-one">
      <div className="pg-one-h"><b>{p.name}</b>
        <select className="select" aria-label="How it compares" value={f.op} onChange={(e) => onChange(withOp(f, e.target.value as FilterOp, p))}>{(OPS_FOR[p.type] ?? ["contains"]).map((o) => <option key={o} value={o}>{OP_LABEL[o]}</option>)}</select>
      </div>
      <FilterValue f={f} p={p} onChange={onChange} />
      <div className="pg-pop-foot"><button type="button" className="btn ghost sm" onClick={onRemove}><Trash2 size={12} /> Remove</button></div>
    </div>
  );
}
function FilterPop({ at, props, view, onSave, onClose }: { at: Anchor; props: Prop[]; view: View; onSave: (v: View) => void; onClose: () => void }) {
  const [list, setList] = useState<Filter[]>(view.filter ?? []);
  const set = (next: Filter[]) => { setList(next); onSave({ ...view, filter: next }); };
  const put = (i: number, f: Filter) => set(list.map((x, j) => (j === i ? f : x)));
  return (
    <Popover at={at} onClose={onClose} width={440}>
      <div className="pg-pop-h">Filters</div>
      <div className="pg-rules">
        {!list.length && <p className="dim small">No filters: every row shows.</p>}
        {list.map((f, i) => {
          const p = props.find((x) => x.id === f.prop); if (!p) return null;
          const wide = ticks(f, p);
          return (
            <div key={i} className={`pg-rule ${wide ? "wide" : ""}`}>
              <select className="select" aria-label="Property" value={f.prop} onChange={(e) => put(i, newFilter(props.find((x) => x.id === e.target.value)!))}>{props.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
              <select className="select" aria-label="How it compares" value={f.op} onChange={(e) => put(i, withOp(f, e.target.value as FilterOp, p))}>{(OPS_FOR[p.type] ?? ["contains"]).map((o) => <option key={o} value={o}>{OP_LABEL[o]}</option>)}</select>
              {!wide && (NO_VALUE.includes(f.op) ? <span /> : <FilterValue f={f} p={p} onChange={(x) => put(i, x)} />)}
              <button type="button" className="icon-btn" aria-label="Remove this filter" onClick={() => set(list.filter((_, j) => j !== i))}><Trash2 size={13} /></button>
              {wide && <FilterValue f={f} p={p} onChange={(x) => put(i, x)} />}
            </div>
          );
        })}
      </div>
      <div className="pg-pop-foot"><button type="button" className="btn ghost sm" onClick={() => set([...list, newFilter(props[0])])}><Plus size={12} /> Add a filter</button></div>
    </Popover>
  );
}
function SortPop({ at, props, view, onSave, onClose }: { at: Anchor; props: Prop[]; view: View; onSave: (v: View) => void; onClose: () => void }) {
  const [list, setList] = useState(view.sort ?? []);
  const set = (next: NonNullable<View["sort"]>) => { setList(next); onSave({ ...view, sort: next }); };
  return (
    <Popover at={at} onClose={onClose} width={360}>
      <div className="pg-pop-h">Sort</div>
      <div className="pg-rules">
        {!list.length && <p className="dim small">Rows keep the order you put them in (drag them in a table or board).</p>}
        {list.map((s, i) => (
          <div key={i} className="pg-rule">
            <select className="select" value={s.prop} onChange={(e) => set(list.map((x, j) => (j === i ? { ...x, prop: e.target.value } : x)))}>{props.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
            <select className="select" value={s.dir} onChange={(e) => set(list.map((x, j) => (j === i ? { ...x, dir: e.target.value as "asc" | "desc" } : x)))}><option value="asc">Ascending</option><option value="desc">Descending</option></select>
            <button type="button" className="icon-btn" aria-label="Remove this sort" onClick={() => set(list.filter((_, j) => j !== i))}><Trash2 size={13} /></button>
          </div>
        ))}
      </div>
      <div className="pg-pop-foot"><button type="button" className="btn ghost sm" onClick={() => set([...list, { prop: props[0].id, dir: "asc" }])}><Plus size={12} /> Add a sort</button></div>
    </Popover>
  );
}
function PropsPop({ at, props, view, onSave, onClose }: { at: Anchor; props: Prop[]; view: View; onSave: (v: View) => void; onClose: () => void }) {
  const isCard = view.type !== "table";
  const shownNow = (p: Prop) => (isCard ? cardProps(props, view).some((x) => x.id === p.id) : !(view.hidden ?? []).includes(p.id));
  const toggle = (p: Prop) => {
    if (isCard) { const cur = cardProps(props, view).map((x) => x.id); onSave({ ...view, show: cur.includes(p.id) ? cur.filter((x) => x !== p.id) : [...cur, p.id] }); }
    else { const h = view.hidden ?? []; onSave({ ...view, hidden: h.includes(p.id) ? h.filter((x) => x !== p.id) : [...h, p.id] }); }
  };
  return (
    <Popover at={at} onClose={onClose} width={260}>
      <div className="pg-pop-h">{isCard ? "On the cards" : "In this table"}</div>
      <div className="pg-list">{props.filter((p) => p.type !== "title").map((p) => (
        <button key={p.id} type="button" className="pg-list-i" onClick={() => toggle(p)}>
          <span className="pg-list-ic">{shownNow(p) ? <Eye size={13} /> : <EyeOff size={13} className="dim" />}</span><span className="pg-list-t"><b>{p.name}</b><small>{PROP_LABEL[p.type]}</small></span>
        </button>
      ))}</div>
    </Popover>
  );
}

/** A row's properties as a form (the side peek and the row's own page). */
export function RowProps({ row, onOpen }: { row: Page; onOpen: (id: string) => void }) {
  const { page: db } = useDb(row.db);
  const m = useModel(db);
  const [edit, setEdit] = useState<{ prop: Prop; at: Anchor } | null>(null);
  const [addAt, setAddAt] = useState<Anchor | null>(null);
  if (!db || !m) return null;
  const r = m.rows.find((x) => x.id === row.id) ?? { id: row.id, title: row.title, icon: row.icon, values: row.values, sort: 0, createdAt: row.createdAt, updatedAt: row.updatedAt, by: row.by };
  const props = m.schema.props.filter((p) => p.type !== "title");
  const setProp = (p: Prop) => saveSchema(db.id, { ...m.schema, props: m.schema.props.map((x) => (x.id === p.id ? p : x)) });
  return (
    <div className="pg-props">
      {props.map((p) => (
        <div key={p.id} className="pg-prop">
          <span className="pg-prop-k"><span aria-hidden="true">{PROP_ICON[p.type]}</span>{p.name}{p.locked && <span className="pg-lock" title="Synced: edited where it comes from">🔒</span>}</span>
          <span className={`pg-prop-v ${p.locked || ["backrel", "rollup", "created", "updated"].includes(p.type) ? "" : "edit"}`} onClick={(e) => {
            if (p.locked || ["backrel", "rollup", "created", "updated"].includes(p.type)) return;
            if (p.type === "checkbox") { void setRow(db.id, r.id, { values: { [p.id]: !r.values[p.id] } }); return; }
            setEdit({ prop: p, at: anchorOf(e.currentTarget) });
          }}><CellView prop={p} value={r.values[p.id]} computed={m.computed(r)} linked={m.linked} finished={rowFinished(m.schema.props, r.values)} onOpen={onOpen} wrap />{r.values[p.id] === undefined && !["backrel", "rollup", "created", "updated", "checkbox"].includes(p.type) && <span className="pg-empty-v">Empty</span>}</span>
        </div>
      ))}
      <button type="button" className="pg-add-prop" onClick={(e) => setAddAt(anchorOf(e.currentTarget))}><Plus size={12} /> Add a property</button>
      {edit && <CellEdit prop={edit.prop} value={r.values[edit.prop.id]} linked={m.linked} at={edit.at} onSet={(v) => void setRow(db.id, r.id, { values: { [edit.prop.id]: v } })} onSchema={setProp} onDone={() => setEdit(null)} onAddLinked={async (d, title) => addRow(d, { title })} />}
      {addAt && <AddProp at={addAt} db={db} schema={m.schema} onClose={() => setAddAt(null)} />}
      <span hidden><MoreHorizontal /></span>
    </div>
  );
}
