// Multi-AI Memory view (src/views/memory.tsx): browse, search, filter by AI, and manage Obsidian-compatible Markdown
// notes saved by any connected AI (Claude, Codex, Gemini, ChatGPT, Grok, Hermes) or the owner.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArrowLeft, Pin, Plus, Search } from "lucide-react";
import { api, post } from "../lib/api";
import { ago, cap } from "../lib/format";
import { ME, OWNER } from "../lib/instance";
import { toast, useStore } from "../lib/store";
import { isPhone } from "../lib/viewport";
import { Button, copyText as copyToClipboard, EmptyLine, Loading, Markdown, Menu, PageHead, Sec } from "../components/ui";
import { SideTop } from "../components/SideSection";
import type { MenuItem } from "../components/ContextMenu";
import { confirmBox } from "../components/Dialog";
import { MEMORY_KINDS, type MemoryAiBucket, type MemoryKind, type MemoryNote, type MemorySummary } from "../lib/ai-scopes";
import "./memory.css";

type FilterState = { q: string; ai: string; kind: string; archived: boolean };
let filter: FilterState = { q: "", ai: "all", kind: "all", archived: false };
let aiBuckets: MemoryAiBucket[] = [];
const subs = new Set<() => void>();
const notify = () => { for (const f of subs) f(); };
function setFilter(patch: Partial<FilterState>) { filter = { ...filter, ...patch }; notify(); }
function setBuckets(next: MemoryAiBucket[]) { aiBuckets = next; notify(); }
function useMemFilter() { return useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => filter); }
function useMemBuckets() { return useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => aiBuckets); }

const KIND_LABELS: Record<string, string> = { all: "Everything", fact: "Facts", decision: "Decisions", note: "Notes", handoff: "Handoffs" };
const KIND_ONE: Record<string, string> = { fact: "Fact", decision: "Decision", note: "Note", handoff: "Handoff" };
/** Who wrote it, as people write the name. */
const writer = (ai: string) => (ai === "owner" ? OWNER : ai === "chatgpt" ? "ChatGPT" : cap(ai));
/** "Dec 10", with the year when it isn't this one (a note's date is a day, not a moment). */
const day = (iso: string) => {
  const at = new Date(`${iso.slice(0, 10)}T12:00:00`);
  if (Number.isNaN(+at)) return iso;
  return at.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(at.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) });
};

export function MemorySide() {
  const f = useMemFilter();
  const buckets = useMemBuckets();
  const { d } = useStore();
  const pick = (x: Parameters<typeof setFilter>[0]) => { setFilter(x); if (isPhone()) d({ type: "side", open: false }); }; // the notes it leaves are under this panel there
  return (
    <>
      <SideTop help="What your AIs keep between chats. Any AI connected in Settings, AI Access can save notes here, and so can you." />
      <label className="search-field mem-find">
        <Search size={14} aria-hidden="true" />
        <input className="input" type="search" value={f.q} onChange={(e) => setFilter({ q: e.target.value })} placeholder="Search notes" aria-label="Search memory notes" />
      </label>
      {(["all", ...MEMORY_KINDS] as const).map((k) => (
        <button key={k} className={`row ${f.kind === k ? "selected" : ""}`} onClick={() => pick({ kind: k })}><span>{KIND_LABELS[k] ?? k}</span></button>
      ))}
      <button className={`row ${f.archived ? "selected" : ""}`} aria-pressed={f.archived} onClick={() => pick({ archived: !f.archived })}><span>Archived</span></button>

      {buckets.length > 0 && <>
        <div className="side-section"><span className="label">Written By</span></div>
        <button className={`row ${f.ai === "all" ? "selected" : ""}`} onClick={() => pick({ ai: "all" })}><span>Anyone</span><span className="count">{buckets.reduce((a, b) => a + b.count, 0)}</span></button>
        {buckets.map((b) => (
          <button key={b.ai} className={`row ${f.ai === b.ai ? "selected" : ""}`} onClick={() => pick({ ai: b.ai })}><span>{writer(b.ai)}</span><span className="count">{b.count}</span></button>
        ))}
      </>}
    </>
  );
}

type Draft = { id?: string; title: string; kind: MemoryKind; project: string; tags: string; body: string; ai: string };
const emptyDraft = (): Draft => ({ title: "", kind: "fact", project: "", tags: "", body: "", ai: "owner" });

export function MemoryMain() {
  const { s, d } = useStore();
  const f = useMemFilter();
  const [notes, setNotes] = useState<MemorySummary[]>([]);
  const [root, setRoot] = useState<string>("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<MemoryNote | null>(null);
  const [detailErr, setDetailErr] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [reading, setReading] = useState(false); // where there's room for one of the two: the note you picked, not the list
  const [err, setErr] = useState<string | null>(null);
  const listReq = useRef(0);
  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selectedId;
  const canEdit = ME.role === "owner";

  async function copyText(val: string, okMsg: string) {
    if (await copyToClipboard(val)) toast(d, okMsg);
    else toast(d, "That couldn't be copied here. Select it and copy it instead.", true);
  }

  const loadList = useCallback(async () => {
    const seq = ++listReq.current;
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (f.q.trim()) qs.set("q", f.q.trim());
      if (f.ai !== "all") qs.set("ai", f.ai);
      if (f.kind !== "all") qs.set("kind", f.kind);
      if (f.archived) qs.set("archived", "1");
      const r = await api<{ notes: MemorySummary[]; ais: MemoryAiBucket[]; root?: string }>(`/os/api/memory${qs.toString() ? `?${qs}` : ""}`);
      if (seq !== listReq.current) return;
      setNotes(r.notes);
      setBuckets(r.ais ?? []);
      setRoot(r.root ?? "");
      setErr(null);
      setSelectedId((prev) => (prev && r.notes.some((n) => n.id === prev) ? prev : r.notes[0]?.id ?? null));
    } catch (e: any) {
      if (seq !== listReq.current) return;
      setErr(e.message);
    } finally {
      if (seq === listReq.current) setLoading(false);
    }
  }, [f.q, f.ai, f.kind, f.archived, s.demo]);

  useEffect(() => {
    const t = setTimeout(() => void loadList(), f.q ? 180 : 0);
    return () => clearTimeout(t);
  }, [loadList, f.q]);

  useEffect(() => {
    setDetail(null);
    setDetailErr(null);
    if (!selectedId) return;
    let live = true;
    api<MemoryNote>(`/os/api/memory/${encodeURIComponent(selectedId)}`)
      .then((n) => { if (live) { setDetail(n); setDetailErr(null); } })
      .catch((e: any) => { if (live) { setDetail(null); setDetailErr(e?.message || "Could not load this memory note."); } });
    return () => { live = false; };
  }, [selectedId, s.demo]);

  async function saveDraft() {
    if (!draft) return;
    setSaving(true);
    try {
      const tags = draft.tags.split(",").map((x) => x.trim()).filter(Boolean);
      const payload = {
        title: draft.title.trim(),
        kind: draft.kind,
        project: draft.project.trim() || null,
        tags,
        body: draft.body,
        ai: draft.ai.trim() || "owner",
      };
      const saved = draft.id
        ? await api<MemoryNote>(`/os/api/memory/${encodeURIComponent(draft.id)}`, { method: "PATCH", json: payload })
        : await post<MemoryNote>("/os/api/memory", payload);
      setDraft(null);
      setSelectedId(saved.id);
      setDetail(saved);
      await loadList();
      toast(d, draft.id ? "Memory note updated." : "Memory note saved.");
    } catch (e: any) {
      toast(d, e.message, true);
    } finally {
      setSaving(false);
    }
  }

  async function togglePin(n: MemoryNote) {
    try {
      const updated = await api<MemoryNote>(`/os/api/memory/${encodeURIComponent(n.id)}`, { method: "PATCH", json: { pinned: !n.pinned } });
      if (selectedIdRef.current === n.id) setDetail(updated);
      await loadList();
    } catch (e: any) { toast(d, e.message, true); }
  }

  async function toggleArchive(n: MemoryNote) {
    try {
      const updated = await api<MemoryNote>(`/os/api/memory/${encodeURIComponent(n.id)}`, { method: "PATCH", json: { archived: !n.archived } });
      if (selectedIdRef.current === n.id) setDetail(updated);
      await loadList();
      toast(d, updated.archived ? "Archived memory note." : "Restored memory note.");
    } catch (e: any) { toast(d, e.message, true); }
  }

  async function deleteNote(n: MemoryNote) {
    if (!(await confirmBox({ title: `Delete ${n.title}?`, body: "It comes out of your memory folder for good.", yes: "Delete", danger: true }))) return;
    try {
      await api(`/os/api/memory/${encodeURIComponent(n.id)}`, { method: "DELETE" });
      setDetail(null);
      setSelectedId(null);
      setReading(false);
      await loadList();
      toast(d, "Memory note deleted.");
    } catch (e: any) { toast(d, e.message, true); }
  }

  const edit = (n: MemoryNote) => setDraft({ id: n.id, title: n.title, kind: n.kind, project: n.project ?? "", tags: n.tags.join(", "), body: n.body, ai: n.ai });
  const more = (n: MemoryNote): MenuItem[] => [
    ...(canEdit ? [{ label: n.pinned ? "Unpin" : "Pin to the top", onClick: () => void togglePin(n) }, { label: n.archived ? "Restore" : "Archive", onClick: () => void toggleArchive(n) }] as MenuItem[] : []),
    { label: "Copy the file's path", onClick: () => void copyText(root ? `${root.replace(/\/$/, "")}/${n.relPath}` : n.relPath, "Path copied.") },
    ...(canEdit ? ["sep", { label: "Delete", danger: true, onClick: () => void deleteNote(n) }] as MenuItem[] : []),
  ];
  const open = !!draft || reading;
  return (
    <div className="page mem-page">
      <PageHead title="Memory" help={<>What your AIs keep between chats: facts, decisions, notes and handoffs. {root && "Each one is a plain Markdown file in a folder you can open in Obsidian."}</>}
        actions={<>
          {canEdit && !draft && <Button kind="primary" onClick={() => setDraft(emptyDraft())} icon={<Plus size={14} />}>New note</Button>}
          {root && <Menu label="More" align="end" items={[{ label: "Copy the folder's path", onClick: () => void copyText(root, "Folder path copied.") }]} />}
        </>} />

      {err && <div className="banner alert mem-err" role="alert"><span className="grow">{err}</span><Button size="sm" onClick={() => void loadList()}>Try again</Button></div>}

      <div className={open ? "mem-layout open" : "mem-layout"}>
        <div className="panel mem-list">
          {loading && !notes.length && <Loading label="Opening memory…" />}
          {!loading && !err && !notes.length && (
            <EmptyLine>{f.q || f.kind !== "all" || f.ai !== "all" || f.archived ? "No notes match." : "No notes yet. Any AI connected in Settings, AI Access can save one here."}</EmptyLine>
          )}
          {notes.map((n) => (
            <button key={n.id} type="button" className={`list-row mem-row ${selectedId === n.id && !draft ? "on" : ""}`} aria-current={selectedId === n.id && !draft ? "true" : undefined} title={n.excerpt || undefined}
              onClick={() => { setDraft(null); setSelectedId(n.id); setReading(true); }}>
              <span className="list-row-main">
                <span className="list-row-title">{n.pinned && <Pin size={13} className="mem-pin" aria-label="Pinned" />}{n.title}</span>
                <span className="list-row-meta">{KIND_ONE[n.kind] ?? n.kind} · {writer(n.ai)}</span>
              </span>
              <span className="mem-date">{day(n.date)}</span>
            </button>
          ))}
        </div>

        {(draft || loading || notes.length > 0) && <div className="panel mem-detail">
          {!draft && <Button kind="ghost" size="sm" className="mem-back" icon={<ArrowLeft size={14} />} onClick={() => setReading(false)}>All notes</Button>}
          {draft ? (
            <div className="mem-editor">
              <Sec label={draft.id ? "Edit Note" : "New Note"} />
              <input className="input" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} placeholder="Title" aria-label="Title" />
              <div className="mem-editor-row">
                <select className="select" aria-label="Type" value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as MemoryKind })}>
                  {MEMORY_KINDS.map((k) => <option key={k} value={k}>{KIND_ONE[k] ?? k}</option>)}
                </select>
                <input className="input" aria-label="Project" value={draft.project} onChange={(e) => setDraft({ ...draft, project: e.target.value })} placeholder="Project (optional)" />
                <input className="input" aria-label="Tags" value={draft.tags} onChange={(e) => setDraft({ ...draft, tags: e.target.value })} placeholder="Tags, comma separated" />
              </div>
              <textarea className="textarea" aria-label="Note" value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} placeholder="Write it here. Markdown works." />
              <div className="mem-form-acts">
                <Button kind="ghost" disabled={saving} onClick={() => setDraft(null)}>Cancel</Button>
                <Button kind="primary" disabled={saving} onClick={() => void saveDraft()}>{saving ? "Saving…" : "Save note"}</Button>
              </div>
            </div>
          ) : detail && detail.id === selectedId ? (
            <>
              <Sec label={detail.title} help={detail.model ? `Written with ${detail.model}.` : undefined} right={<span className="mem-acts">{canEdit && <Button size="sm" onClick={() => edit(detail)}>Edit</Button>}<Menu label="More" title={detail.title} align="end" items={() => more(detail)} /></span>} />
              <p className="mem-meta">{[KIND_ONE[detail.kind] ?? detail.kind, writer(detail.ai), detail.project, `updated ${ago(detail.updatedAt)}`, detail.pinned && "pinned", detail.archived && "archived"].filter(Boolean).join(" · ")}</p>
              <div className="mem-body"><Markdown source={detail.body} /></div>
              {detail.tags.length > 0 && <p className="mem-meta">{detail.tags.map((t) => `#${t}`).join("  ")}</p>}
            </>
          ) : detailErr ? (
            <div className="banner alert" role="alert">{detailErr}</div>
          ) : selectedId ? (
            <Loading label="Opening the note…" />
          ) : (
            <EmptyLine>Pick a note to read it.</EmptyLine>
          )}
        </div>}
      </div>
    </div>
  );
}
