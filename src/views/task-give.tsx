// Give to Agent and Poke on a project task (src/lib/task-gives.ts), for your own project's tasks
// (project-collab.tsx) and a connected project's (connected-projects.tsx). Both are drawn by project-tasks.tsx.
import type { ReactNode } from "react";
import { Bot, Hand, MessageSquare, Undo2 } from "lucide-react";
import { Button, Menu } from "../components/ui";
import { useConfirm } from "../components/Dialog";
import { useStore } from "../lib/store";
import { ago } from "../lib/format";
import { giveChat, giveLive, giveNames, giveWords, type GiveAgent, type OwnPoke, type TaskGive, type TaskPoke } from "../lib/task-gives";
import type { ProjectTask } from "../lib/project-collab";
import type { TaskMark } from "./project-tasks";

const TONE: Partial<Record<TaskGive["state"], TaskMark["tone"]>> = { needs: "signal", done: "ok", failed: "alert" };
/** Where the agent has got to: the mark on the task's row. */
export const giveMark = (given: TaskGive | undefined, assignee: string | null): TaskMark | undefined =>
  given && { words: giveWords(given), tone: TONE[given.state], busy: given.state === "working", named: giveNames(given, assignee) };

/** The task as this screen shows it, sent with a press: one that has changed since is refused instead of handed over. */
export const seenTask = ({ updatedAt, title, note }: Pick<ProjectTask, "updatedAt" | "title" | "note">) => ({ updatedAt, title, note });

/** The first buttons of an opened task: give it to one of this OS's agents, open the chat it's being done in, take it back while it
 *  waits in line. `held`: who has the task already, when it isn't one of ours (asked about first). `extra`: another
 *  button for the same row (Poke). */
export function GiveTask({ task, agents, held, busy, give, takeBack, extra }: {
  task: Pick<ProjectTask, "title" | "status" | "given" | "hidden">; agents: GiveAgent[]; held?: string | null; busy: boolean;
  give: (agent: GiveAgent) => unknown; takeBack: (given: TaskGive) => unknown; extra?: ReactNode;
}) {
  const { d } = useStore(), confirm = useConfirm();
  const given = task.given, live = giveLive(given), chat = given ? giveChat(given) : null;
  // an answer is waiting in the chat: carrying on there comes first, until the task is reopened
  const offer = task.status !== "done" && !task.hidden && !live && !(given?.state === "done" && task.status === "claimed") && agents.length > 0;
  async function ask(agent: GiveAgent) {
    if (held && !await confirm({ title: `Give it to ${agent.name}?`, body: `${held} has “${task.title}” right now.`, yes: `Give to ${agent.name}` })) return;
    void give(agent);
  }
  if (!offer && !chat && given?.state !== "queued" && !extra) return null;
  return <div className="pc-give">
    {offer && (agents.length === 1
      ? <Button size="sm" icon={<Bot size={13} />} disabled={busy} onClick={() => void ask(agents[0])}>Give to {agents[0].name}</Button>
      : <Menu label="Give to an agent" text="Give to…" icon={<Bot size={13} />} size="sm" disabled={busy}
        items={agents.map((agent) => ({ label: agent.name, onClick: () => void ask(agent) }))} />)}
    {chat && <Button size="sm" icon={<MessageSquare size={13} />} onClick={() => d({ type: "link", url: chat })}>Open Chat</Button>}
    {given?.state === "queued" && <Button size="sm" icon={<Undo2 size={13} />} disabled={busy} onClick={() => void takeBack(given)}>Take Back</Button>}
    {extra}
  </div>;
}

/** Your own project: who would like a go on this task. Nothing runs because of one. */
export function Pokes({ pokes, busy, gotIt }: { pokes?: TaskPoke[]; busy: boolean; gotIt: (ids: string[]) => unknown }) {
  const waiting = (pokes ?? []).filter((poke) => !poke.seen);
  if (!waiting.length) return null;
  return <div className="pc-pokes">
    <ul>{waiting.map((poke) => <li key={poke.id}>
      <Hand size={13} aria-hidden="true" /><span><strong>{poke.words}</strong> <span className="muted">· {ago(poke.at)}</span>{poke.message && <span className="pc-poke-words">{poke.message}</span>}</span>
    </li>)}</ul>
    <Button size="sm" disabled={busy} onClick={() => void gotIt(waiting.map((poke) => poke.id))}>Got It</Button>
  </div>;
}

/** Someone else's project: whether its owner has seen the poke you sent. */
export const pokeMark = (owner: string, poked?: OwnPoke) => (poked ? poked.seen ? `${owner} saw your poke` : `Poked ${owner} ${ago(poked.at)}` : "");
/** Someone else's project: tell its owner you'd like to do this task. One they haven't seen yet isn't sent twice. */
export function PokeButton({ owner, poked, busy, poke }: { owner: string; poked?: OwnPoke; busy: boolean; poke: () => unknown }) {
  if (poked && !poked.seen) return null;
  return <Button size="sm" icon={<Hand size={13} />} disabled={busy} title={`Tell ${owner} you’d like to do this. Nothing starts by itself.`}
    onClick={() => void poke()}>{poked ? "Poke Again" : `Poke ${owner}`}</Button>;
}
