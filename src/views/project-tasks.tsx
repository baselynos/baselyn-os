// A project's tasks, on the owner's own project (project-collab.tsx) and on a connected one (connected-projects.tsx):
// a field to add one, then the open ones, then the finished ones folded away. A row is a tick, the words and one quiet
// mark (who has it, or High); pressing the words opens the rest: the note, who added it, assign, edit and delete. An
// edit goes on until Save or Cancel, whatever happens to its row: it's kept here by the task's id, so folding the row or
// the finished ones, or the task moving between the two lists (here or by someone else), loses no words.
import { useId, useState, type ReactNode } from "react";
import { Circle, CircleCheck, CircleDot, Plus } from "lucide-react";
import { Button, EmptyLine, FoldButton, IconButton, LinkButton, Sec, StatusDot } from "../components/ui";
import { openMenu, type MenuItem } from "../components/ContextMenu";
import { TASK_LABELS, type PingRecipient, type ProjectTask, type TaskStatus } from "../lib/project-collab";
import { AddedBy } from "./added-by";
import { useDrawn } from "./project-folds";
import { NotifyPick } from "./project-pings";
import "./project-tasks.css";

export type ListedTask = Pick<ProjectTask, "id" | "title" | "note" | "status" | "assignee" | "priority" | "author" | "changed"> & {
  createdBy?: string; createdAt?: string; updatedBy?: string; updatedAt?: string;
};
/** A row's one mark when it isn't just who has the task. `busy`: something is under way. `named`: the
 *  words name who has the task, so the opened task's facts don't say it again. */
export type TaskMark = { words: string; named?: boolean; tone?: "signal" | "ok" | "alert"; busy?: boolean };
/** What a page puts on its own tasks (Give to Agent and pokes, task-give.tsx): the row's mark, a word more in the opened
 *  task's facts, something waiting under the row whether or not it's open, and buttons before Edit. */
export type TaskExtras = { mark?: TaskMark; fact?: string; under?: ReactNode; actions?: ReactNode };
export type TaskFields = { status?: TaskStatus; note?: string; assignee?: string | null };
type NewTask = { title: string; high: boolean; tell: string };
/** An unfinished edit. `from`: the task as the edit began, so Save sends only what the person changed. */
type Edit = { note: string; assignee: string; from: { note: string; assignee: string } };

const NEXT: Record<TaskStatus, TaskStatus> = { open: "claimed", claimed: "done", done: "open" };
const ACTION: Record<TaskStatus, string> = { open: "Claim", claimed: "Mark done", done: "Reopen" };
const ICON = { open: Circle, claimed: CircleDot, done: CircleCheck };
const SHOWN = 6; // open tasks before "Show all"

/** `add`, `update` and `remove` are what the person may do (a view-only key has none). `assign`: the note form also names
 *  who has the task. `recipients`: who a new task can be told to (none: no Notify pick). */
export function ProjectTasks<T extends ListedTask>({ tasks, busy, add, update, remove, assign, recipients, owner, extras }: {
  tasks: T[]; extras?: (task: T) => TaskExtras; busy: boolean; owner: boolean; assign?: boolean; recipients?: PingRecipient[];
  add?: (task: NewTask) => Promise<unknown>; update?: (task: ListedTask, fields: TaskFields) => Promise<unknown>; remove?: (task: ListedTask) => void;
}) {
  const [title, setTitle] = useState(""), [high, setHigh] = useState(false), [tell, setTell] = useState("");
  const [all, setAll] = useState(false), [showDone, setShowDone] = useState(false);
  const [edits, setEdits] = useState<Record<string, Edit | undefined>>({});
  const doneId = useId(), doneDrawn = useDrawn(showDone);
  const open = tasks.filter((t) => t.status !== "done").sort((a, b) => Number(b.priority === "high") - Number(a.priority === "high"));
  const done = tasks.filter((t) => t.status === "done");
  const shown = all || open.length <= SHOWN + 1 ? open : open.slice(0, SHOWN); // (never "Show all" for one more row)
  const row = (task: T) => <TaskRow key={task.id} task={task} extras={extras?.(task)} busy={busy} update={update} remove={remove} assign={assign}
    edit={edits[task.id]} change={(next) => setEdits((kept) => ({ ...kept, [task.id]: next(kept[task.id]) }))} />;
  async function submit() {
    if (!await add?.({ title, high, tell })) return;
    // (the next one typed while this one was being added stays)
    setTitle((now) => (now === title ? "" : now)); setHigh((now) => (now === high ? false : now)); setTell((now) => (now === tell ? "" : now));
  }
  return <section className="pc-tasks" aria-label="Project Tasks">
    <Sec label={`To Do${open.length ? ` · ${open.length}` : ""}`} help="Press the circle to claim a task, again when it’s done. Press its words for its note, who has it and who added it." />
    <div className="panel">
      {add && <form className="pc-task-form" onSubmit={(e) => { e.preventDefault(); if (title.trim()) void submit(); }}>
        <div className="pc-task-add">
          <Plus size={16} aria-hidden="true" />
          <input className="pc-task-new" aria-label="New task" placeholder="Add a task" value={title} maxLength={180} onChange={(e) => setTitle(e.target.value)} />
          {title.trim() && <Button size="sm" type="submit" aria-label="Add task" disabled={busy}>Add</Button>}
        </div>
        {title.trim() && <div className="pc-task-how">
          <label className="pc-check"><input type="checkbox" checked={high} onChange={(e) => setHigh(e.target.checked)} /> High priority</label>
          {recipients && <NotifyPick recipients={recipients} owner={owner} value={tell} onChange={setTell} />}
        </div>}
      </form>}
      {shown.length > 0 && <ul className="pc-task-list">{shown.map(row)}</ul>}
      {shown.length < open.length && <div className="list-row"><LinkButton onClick={() => setAll(true)}>Show all {open.length}</LinkButton></div>}
      {!open.length && <EmptyLine>{done.length ? "Everything is done." : "Nothing to do yet."}</EmptyLine>}
      {done.length > 0 && <div className="list-row pc-task-done"><FoldButton open={showDone} onToggle={setShowDone} controls={doneId} label="Done" count={done.length} /></div>}
      {done.length > 0 && doneDrawn && <ul id={doneId} className="pc-task-list" hidden={!showDone}>{done.map(row)}</ul>}
    </div>
  </section>;
}

function TaskRow({ task, extras, busy, update, remove, assign, edit, change }: {
  task: ListedTask; extras?: TaskExtras; busy: boolean; assign?: boolean; edit: Edit | undefined; change: (next: (now: Edit | undefined) => Edit | undefined) => void; update?: (task: ListedTask, fields: TaskFields) => Promise<unknown>; remove?: (task: ListedTask) => void;
}) {
  const editing = !!edit;
  const [open, setOpen] = useState(editing); // (moved to the other list half-way through an edit: open there, its words in sight)
  const id = useId(), drawn = useDrawn(open);
  const high = task.priority === "high" && task.status !== "done";
  const Icon = ICON[task.status];
  const editWords = assign ? (task.assignee || task.note ? "Edit note or assignee" : "Assign or add note") : task.note ? "Edit note" : "Add a note";
  const startEdit = () => {
    const from = { note: task.note, assignee: task.assignee ?? "" };
    setOpen(true);
    change((now) => now ?? { ...from, from }); // (one left half-way goes on as it was left)
  };
  const type = (words: Partial<Edit>) => change((now) => now && { ...now, ...words });
  async function save({ note, assignee, from }: Edit) {
    const fields: TaskFields = { ...(note !== from.note && { note }), ...(assign && assignee.trim() !== from.assignee && { assignee: assignee.trim() || null }) };
    if (Object.keys(fields).length && !await update?.(task, fields)) return;
    // words typed while it was being saved keep the edit open, to be saved next
    change((now) => (!now || (now.note === note && now.assignee === assignee) ? undefined : { ...now, from: { note, assignee: assignee.trim() } }));
  }
  const step = () => void update?.(task, { status: NEXT[task.status] });
  const mark: TaskMark = extras?.mark ?? { words: task.assignee || (task.status === "claimed" ? TASK_LABELS.claimed : extras?.fact || (high ? "High" : "")) };
  const facts = [TASK_LABELS[task.status], !mark.named && task.assignee, task.priority === "high" && "High priority", extras?.fact !== mark.words && extras?.fact].filter(Boolean).join(" · ");
  const menu: MenuItem[] = [
    { label: open ? "Close" : "Open", onClick: () => setOpen(!open) },
    ...(update ? [{ label: ACTION[task.status], onClick: step, disabled: busy }, { label: editWords, onClick: startEdit, disabled: busy }] : []),
    ...(remove ? ["sep" as const, { label: "Delete", danger: true, onClick: () => remove(task), disabled: busy }] : []),
  ];
  return <li className={`pc-task${high ? " high" : ""}${open ? " open" : ""}`} data-ctx="" onContextMenu={(e) => { if (!open || !editing) openMenu(e, menu, task.title); }}>
    {update
      ? <IconButton className="pc-task-status" disabled={busy} title={ACTION[task.status]} icon={<Icon size={18} />}
        label={`${task.title}, ${TASK_LABELS[task.status]}. ${ACTION[task.status]}`} onClick={step} />
      : <span className="pc-task-status" aria-hidden="true"><Icon size={18} /></span>}
    <button type="button" className="pc-task-open" aria-expanded={open} aria-controls={drawn ? id : undefined} onClick={() => setOpen(!open)}>
      <span className="pc-task-title">{task.title}{high && mark.words !== "High" && <span className="sr-only">, high priority</span>}</span>
      {mark.words && <span className={`pc-task-mark${mark.tone ? ` ${mark.tone}` : ""}${extras?.mark || extras?.fact === mark.words ? " long" : " ellipsis"}`}>{mark.busy && <StatusDot status="working" />}{mark.words}</span>}
    </button>
    {extras?.under}
    {drawn && <div className="pc-task-more" id={id} hidden={!open}>
      <p className="pc-meta">{facts}</p>
      {edit && update ? <form className="pc-task-edit" onSubmit={(e) => { e.preventDefault(); void save(edit); }}>
        {assign && <label className="field"><span className="label">Assignee</span><input className="input" value={edit.assignee} maxLength={100} onChange={(e) => type({ assignee: e.target.value })} /></label>}
        <label className="field"><span className="label">Note</span><textarea data-draft="" className="textarea" rows={2} value={edit.note} maxLength={2000} onChange={(e) => type({ note: e.target.value })} /></label>
        <div className="pc-form-actions pc-form-end"><Button kind="ghost" size="sm" disabled={busy} onClick={() => change(() => undefined)}>Cancel</Button><Button size="sm" type="submit" disabled={busy}>Save</Button></div>
      </form> : <>
        {task.note && <p className="pc-note">{task.note}</p>}
        <AddedBy author={task.author} fallback={task.createdBy ?? ""} at={task.createdAt}
          changed={task.changed || (task.updatedBy && task.updatedBy !== task.createdBy) ? { author: task.changed, by: task.updatedBy, at: task.updatedAt } : undefined} />
        {(update || remove || extras?.actions) && <div className="pc-form-actions">
          {extras?.actions}
          {update && <Button size="sm" className="pc-edit-task" onClick={startEdit}>{editWords}</Button>}
          {remove && <Button kind="ghost" size="sm" danger disabled={busy} aria-label={`Delete ${task.title}`} onClick={() => remove(task)}>Delete</Button>}
        </div>}
      </>}
    </div>}
  </li>;
}
