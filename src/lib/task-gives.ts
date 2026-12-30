// Give to Agent and Poke (server/project-give.ts, server/project-collab.ts pokes): the words and shapes both the OS's
// screens and its server use.
//   • Give: the owner hands one project task to an agent on this OS. It runs on this OS, on this owner's own plan.
//   • Poke: someone on a shared project tells its owner they'd like to do a task (or have it done). It is a heads-up:
//     nothing ever runs because of one.
export const GIVE_STATES = ["queued", "working", "needs", "done", "stopped", "failed"] as const;
export type GiveState = typeof GIVE_STATES[number];
/** The owner's own view of a task they gave to an agent. Never sent to a project key, a share page or another OS. */
export type TaskGive = {
  id: string; profile: string; agent: string; state: GiveState; at: string; endedAt: string | null;
  /** The Crew chat the work is in, once it has started. */
  session: string | null;
  /** The OS restarted while this was under way. */
  restarted?: true;
};
/** An agent a task can be given to on this OS. */
export type GiveAgent = { id: string; name: string };

export const giveLive = (give: Pick<TaskGive, "state"> | null | undefined) => !!give && (give.state === "queued" || give.state === "working" || give.state === "needs");
export function giveWords(give: Pick<TaskGive, "state" | "agent" | "restarted">) {
  switch (give.state) {
    case "queued": return `Up next for ${give.agent}`;
    case "working": return `${give.agent} is working on it`;
    case "needs": return `${give.agent} needs your OK`;
    case "done": return `${give.agent} answered`;
    case "stopped": return give.restarted ? `${give.agent} stopped when the OS restarted` : `${give.agent} stopped`;
    case "failed": return `${give.agent} couldn’t finish`;
  }
}
/** The give's own words already name who has the task, so their name isn't said twice beside it. */
export const giveNames = (give: Pick<TaskGive, "agent"> | null | undefined, assignee: string | null) =>
  !!give && !!assignee && give.agent.toLowerCase() === assignee.toLowerCase();
/** Where the chat with the work in it opens. */
export const giveChat = (give: Pick<TaskGive, "profile" | "session">) =>
  give.session ? `/?crew=chat&profile=${encodeURIComponent(give.profile)}&session=${encodeURIComponent(give.session)}` : null;

/** A poke as the project's owner sees it. */
export type TaskPoke = { id: string; words: string; message: string; at: string; seen: boolean };
/** A poke as the one who sent it sees it. */
export type OwnPoke = { at: string; seen: boolean };
export const POKE_MESSAGE_MAX = 300;
export const POKE_WORDS = "wants to do this";
