// One message to a Crew agent, its reply read to the end here whether or not a browser is open (Hermes drops a run whose
// stream is let go). Channels (server/channels.ts) and Give to Agent (server/project-give.ts) send theirs this way.
import * as comms from "./comms.ts";
import * as chatNote from "./chat-note.ts";
import * as crewRuntime from "./crew-runtime.ts";
import * as features from "./features.ts";
import * as projects from "./projects.ts";
import * as projectNote from "./project-note.ts";

export type TurnEnd = { state: "done" | "stopped" | "failed"; said: string };
/** `blocks`: a chat filed in a project carries what Crew's own send carries (server/index.ts, the stream route): the
 *  project's brief, where the project was left off and the chat note, in that order, each once. Without it (and for any
 *  chat that isn't a project's) the agent gets `words` exactly as they are, nothing in front.
 *  `ready`: asked right before the words go; false = nothing is sent (stopped).
 *  `onEvent`: each event of the run, as it comes. `quiet`: true = no "replied" notice from the chat itself.
 *  Never throws: what happened is the answer. */
export async function agentTurn(profile: string, sid: string, words: string, { blocks, ready, onEvent, quiet }: {
  blocks: boolean; ready?: () => boolean; onEvent?: (event: string) => void; quiet?: () => boolean;
}): Promise<TurnEnd> {
  let state: TurnEnd["state"] = "failed", said = "";
  const ended = comms.runStarted(profile, sid);
  try {
    const pj = blocks ? projects.turn(profile, sid) : null, root = pj ? comms.chatRoot(profile, sid) : sid;
    const pn = pj && features.on("projects") ? projectNote.turn(profile, sid, { root }) : null, cn = pj ? chatNote.turn(profile, sid, { root }) : null;
    try {
      const noted = cn ? cn.input(words) : words, left = pn ? pn.input(noted) : noted;
      let extra: Record<string, unknown> = {};
      try { extra = await crewRuntime.extras(profile, sid); } catch {}
      if (ready && !ready()) return { state: "stopped", said };
      const r = await comms.openChatStream(profile, sid, pj ? pj.input(left) : left, extra);
      let end = "";
      await comms.readChatStream(profile, sid, r, (event, data) => {
        if (event.startsWith("run.")) crewRuntime.observe(profile, sid, event, data);
        pj?.onRun(event); pn?.onRun(event, data); cn?.onRun(event, data);
        if (event === "assistant.delta" && typeof data?.delta === "string") { if (said.length < 40_000) said += data.delta; }
        else if (event === "assistant.commentary" && data?.already_streamed && typeof data.text === "string") {
          const aside = data.text.trim(), soFar = said.trimEnd();
          if (aside && soFar.endsWith(aside)) said = soFar.slice(0, -aside.length).trimEnd();
        } else if (event === "assistant.completed" && typeof data?.content === "string") said = data.content;
        else if (event === "run.completed" || event === "run.failed" || event === "run.cancelled") end = event;
        onEvent?.(event);
      }, undefined, { quiet });
      state = end === "run.completed" ? "done" : end === "run.cancelled" ? "stopped" : "failed";
    } finally { pn?.done(); cn?.done(); }
    pj?.done();
  } catch { state = "failed"; } finally { ended(); }
  return { state, said };
}
