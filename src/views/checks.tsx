import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { ChevronDown, Pencil } from "lucide-react";
import { Button, copyText, EmptyLine, FoldButton, IconButton, LinkButton, Menu, Sec, Seg } from "../components/ui";
import { api, patch } from "../lib/api";
import { CHECK_NOTE_MAX, formatCheckSummary, summarizeCheckRun, type CheckItem, type CheckList, type CheckRun, type CheckState, type CheckStatus } from "../lib/checks";
import { has } from "../lib/instance";
import { projectPage, useProjects, type BwProject } from "../lib/projects";
import { toast, useStore } from "../lib/store";
import { NeedRow } from "../components/NeedRow";
import { AddedBy } from "./added-by";
import "./checks.css";

const URL_ROOT = "/os/api/checks";

export function useCheckRuns(project: string | undefined, status: CheckStatus, enabled: boolean) {
  const [data, setData] = useState<CheckList | null>(null);
  const [error, setError] = useState(false);
  const request = useRef<AbortController | null>(null);
  const load = useCallback(async () => {
    if (!enabled) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const query = new URLSearchParams({ status });
    if (project) query.set("project", project);
    try {
      const next = await api<CheckList>(`${URL_ROOT}?${query}`, { signal: controller.signal });
      if (!controller.signal.aborted) { setData(next); setError(false); }
    } catch {
      if (!controller.signal.aborted) setError(true);
    }
  }, [project, status, enabled]);

  useEffect(() => {
    if (!enabled) return;
    void load();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, 30_000);
    window.addEventListener("focus", load);
    window.addEventListener("bwos:checks", load);
    return () => {
      request.current?.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", load);
      window.removeEventListener("bwos:checks", load);
    };
  }, [load, enabled]);

  // The project tab loads all runs, so the save response can update the checklist and the badge together.
  const saved = (run: CheckRun) => {
    request.current?.abort();
    setData((current) => {
      if (!current) return current;
      const runs = current.runs.map((r) => r.id === run.id ? { ...run, counts: summarizeCheckRun(run) } : r);
      const open = runs.filter((r) => r.status === "open").length;
      return { runs, counts: { total: runs.length, open, archived: runs.length - open } };
    });
    window.dispatchEvent(new Event("bwos:checks"));
  };

  return { data: enabled ? data : null, error: enabled && error, load, saved };
}

// (the build's own spaces don't break: "Build" never ends a line with its number alone on the next)
export const runLabel = (run: CheckRun) => run.build && run.build !== run.title ? `${run.title} · ${run.build.replace(/ /g, "\u00a0")}` : run.title;

export function OpenBuildChecks({ project }: { project?: BwProject }) {
  const { s, d } = useStore();
  const { projects } = useProjects();
  const { data } = useCheckRuns(project?.id, "open", has("projects") && !s.demo);
  const visible = new Map(projects.filter((p) => !has("spaces") || p.space === s.space).map((p) => [p.id, p]));
  const rows = (data?.runs ?? []).flatMap((run) => {
    const p = visible.get(run.project);
    return p ? [{ run, p }] : [];
  });
  if (!rows.length) return null;

  return <section aria-label="Open build checks">
    <Sec label="Build Checks" />
    <div className="needs">
      {rows.map(({ run, p }) => <NeedRow key={run.id} tone={run.counts.failed > 0 ? "alert" : "signal"} title={runLabel(run)} meta={project ? undefined : p.name}
        state={run.counts.failed > 0 ? `${run.counts.failed} failed` : `${run.counts.passed} of ${run.counts.total}`} onClick={() => d({ type: "open", tab: projectPage(p, run.id) })} />)}
    </div>
  </section>;
}

type Counts = ReturnType<typeof summarizeCheckRun>;
function progressStyle({ passed, failed, total }: Counts): CSSProperties {
  return { "--passed": passed / (total || 1), "--failed": failed / (total || 1) } as CSSProperties;
}

type Change = Partial<Pick<CheckItem, "state" | "note">>;
type SaveItem = (item: CheckItem, change: Change) => Promise<boolean>;

function NoteForm({ item, busy, save, close, focus }: { item: CheckItem; busy: boolean; save: SaveItem; close: () => void; focus: boolean }) {
  const [draft, setDraft] = useState(item.note);
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (focus) input.current?.focus(); }, [focus]);
  return <form className="check-note" onSubmit={async (e) => {
    e.preventDefault();
    if (draft === item.note || await save(item, { note: draft })) close();
  }}>
    <textarea data-draft="" className="textarea" disabled={busy} ref={input} aria-label={`Note for ${item.title}`} placeholder="Add a note…" value={draft} maxLength={CHECK_NOTE_MAX} rows={2} onChange={(e) => setDraft(e.target.value)} />
    <Button kind="ghost" size="sm" disabled={busy} onClick={close}>Cancel</Button>
    <Button size="sm" type="submit" disabled={busy}>Save note</Button>
  </form>;
}

const RESULTS = [["pass", "Pass"], ["fail", "Fail"]] as const;


function ItemRow({ item, busy, save, noteOpen, toggleNote }: { item: CheckItem; busy: boolean; save: SaveItem; noteOpen: boolean; toggleNote: (open: boolean) => void }) {
  const [details, setDetails] = useState(false);
  const [focusNote, setFocusNote] = useState(false);
  const hasDetails = !!(item.doText || item.seeText);
  const title = <span className="check-title-text"><span className="check-name">{item.title}</span>{item.mustPass || item.optional ? <span className="check-tag">{item.mustPass ? "Must pass" : "Optional"}</span> : null}</span>;
  const mark = (result: CheckState) => {
    const state = item.state === result ? "" : result;
    if (state === "fail" && !noteOpen) { setFocusNote(false); toggleNote(true); }
    void save(item, { state });
  };
  return <li className="check-row">
    <div className="check-line">
      {hasDetails
        ? <button className="check-title" aria-expanded={details} onClick={() => setDetails(!details)}>{title}<ChevronDown size={13} className="check-chev" aria-hidden="true" /></button>
        : <div className="check-title">{title}</div>}
      <div className="check-actions">
        {RESULTS.map(([state, label]) => <button key={state} className={`check-tick ${state}`} aria-label={`${label}: ${item.title}`} aria-pressed={item.state === state} disabled={busy} onClick={() => mark(state)}>{label}</button>)}
        <IconButton className="check-pencil" disabled={busy} label={`${item.note ? "Edit" : "Add"} note for ${item.title}`} aria-expanded={noteOpen} onClick={() => { setFocusNote(!noteOpen); toggleNote(!noteOpen); }}
          icon={<Pencil size={15} aria-hidden="true" />} />
      </div>
    </div>
    {details && <dl className="check-details">
      {item.doText && <><dt>Do</dt><dd>{item.doText}</dd></>}
      {item.seeText && <><dt>See</dt><dd>{item.seeText}</dd></>}
    </dl>}
    {item.note && !noteOpen && <p className="check-said">{item.note}</p>}
    {noteOpen && <NoteForm item={item} busy={busy} save={save} close={() => toggleNote(false)} focus={focusNote} />}
  </li>;
}

const FILTERS = [["all", "All"], ["left", "Left"], ["failed", "Failed"]] as const;
type Filter = typeof FILTERS[number][0];

export function ChecksTab({ runs, initialRun, demo }: { runs: ReturnType<typeof useCheckRuns>; initialRun?: string; demo?: boolean }) {
  const { d } = useStore();
  const [selected, setSelected] = useState(initialRun);
  const [filter, setFilter] = useState<Filter>("all");
  const [noteFor, setNoteFor] = useState<string | null>(null);
  const [optimistic, setOptimistic] = useState<CheckRun | null>(null);
  const [context, setContext] = useState(false);
  const pending = useRef(false);
  const builds = (runs.data?.runs ?? []).slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const run = optimistic ?? builds.find((r) => r.id === selected) ?? builds.find((r) => r.status === "open") ?? builds[0];

  if (!run) {
    if (runs.error) return <div className="banner alert" role="alert">Couldn’t load build checks. <LinkButton onClick={() => void runs.load()}>Try again</LinkButton></div>;
    if (!demo && !runs.data) return <p className="muted" role="status">Loading build checks…</p>;
    return <EmptyLine>No build checks yet. When a new build is ready, your checklist shows up here.</EmptyLine>;
  }

  const counts = summarizeCheckRun(run);
  const path = `${URL_ROOT}/${run.id}`;
  const busy = !!optimistic;
  const save = async (next: CheckRun, url: string, change: unknown, error: string) => {
    if (pending.current) return false;
    pending.current = true;
    setSelected(run.id);
    setOptimistic(next);
    try {
      runs.saved(await patch<CheckRun>(url, change));
      return true;
    } catch {
      toast(d, error, true);
      return false;
    } finally {
      pending.current = false;
      setOptimistic(null);
    }
  };
  const saveItem: SaveItem = (item, change) => save(
    { ...run, items: run.items.map((i) => i.id === item.id ? { ...i, ...change } : i) },
    `${path}/items/${item.id}`, change, "Couldn’t save this check. Try again.",
  );
  const toggleStatus = () => {
    const status = run.status === "open" ? "archived" : "open";
    void save({ ...run, status }, path, { status }, "Couldn’t change this checklist. Try again.");
  };
  const groups = new Map<string, CheckItem[]>();
  for (const item of run.items) {
    if (item.id !== noteFor && filter === "left" && item.state) continue;
    if (item.id !== noteFor && filter === "failed" && item.state !== "fail") continue;
    const group = groups.get(item.group);
    if (group) group.push(item);
    else groups.set(item.group, [item]);
  }

  const about = run.summary && run.notes.length ? "What changed and notes" : run.summary ? "What changed" : run.notes.length ? "Notes" : "About this checklist";
  // (one group on its own needs no heading: the checklist's name says it)
  const named = groups.size > 1 || (groups.size === 1 && new Set(run.items.map((i) => i.group)).size > 1);
  return <div className="build-checks">
    <div className="checks-heading">
      {builds.length > 1
        ? <select className="select" aria-label="Build checklist" value={run.id} disabled={busy} onChange={(e) => { setSelected(e.target.value); setFilter("all"); setNoteFor(null); setContext(false); }}>
          {builds.map((r) => <option key={r.id} value={r.id}>{runLabel(r)}{r.status === "archived" ? " · Archived" : ""}</option>)}
        </select>
        : <Sec label={runLabel(run)} right={run.status === "archived" && <span className="chip quiet">Archived</span>} />}
      <Menu label="More for this checklist" align="end" items={[
        { label: "Copy summary", onClick: async () => {
          const ok = await copyText(formatCheckSummary(run));
          toast(d, ok ? "Copied." : "Couldn’t copy. Try again.", !ok);
        } },
        { label: run.status === "open" ? "Archive" : "Reopen", disabled: busy, onClick: toggleStatus },
      ]} />
    </div>
    <div className="checks-context" key={run.id}>
      <FoldButton quiet open={context} onToggle={setContext} label={about} />
      {context && <div>
        {run.summary && <p>{run.summary}</p>}
        {run.notes.length > 0 && <ul>{run.notes.map((note, i) => <li key={i}>{note}</li>)}</ul>}
        <AddedBy author={run.author} fallback={run.createdBy} at={run.createdAt}
          changed={run.changed && run.changed.at !== run.author?.at ? { author: run.changed } : undefined} />
      </div>}
    </div>
    <div className="checks-tools">
      <div className="checks-controls">
        <Seg className="checks-filters" label="Show checks" value={filter} onChange={setFilter}
          options={FILTERS.map(([value, label]) => ({ id: value, label: `${label}${value === "left" ? ` ${counts.left}` : value === "failed" ? ` ${counts.failed}` : ""}` }))} />
        <span className="checks-count" role="status">{counts.passed} of {counts.total} passed{counts.failed > 0 && <span className="alert-text"> · {counts.failed} failed</span>}</span>
      </div>
      <div className="checks-progress" style={progressStyle(counts)} aria-hidden="true" />
    </div>
    {!groups.size && <EmptyLine>{filter === "failed" ? "No failed checks." : "No checks left."}</EmptyLine>}
    {Array.from(groups, ([group, items]) => <section className="checks-group" key={`${run.id}:${group}`}>
      {group && named && <Sec level={3} label={group} />}
      <ul className="panel">{items.map((item) => <ItemRow key={item.id} item={item} busy={busy} save={saveItem} noteOpen={noteFor === item.id} toggleNote={(open) => { setSelected(run.id); setNoteFor(open ? item.id : null); }} />)}</ul>
    </section>)}
  </div>;
}
