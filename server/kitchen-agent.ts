// Family → Kitchen, the household agent's look (AGENTS.md §6t, docs/FAMILY-KITCHEN.md
// "What the agent can see"). One route, GET /os/api/agent/family/kitchen, the catalog's `family.kitchen`
// (`bwos family kitchen`, MCP `bwos_family_kitchen`), on both kinds of OS:
// - The owner's OS: server/kitchen.ts look(), the kitchen worked out in memory from the file, never saved.
// - A family copy: server/kitchen-copy.ts look(), what came over with her changes still on their way, as her screen
//   shows it, never saved.
// Why it's read-only by construction (an earlier agent-run meal planner kept overwriting the family's choices): this
// file has a GET and nothing else; it imports no writer (no act(), scan(), importFile(), step(), save(), carry(), tick(),
// the lookup); and the shape it answers in (src/lib/kitchen-agent.ts forAgent) carries nothing a change needs (no ids,
// versions, tokens). Every other Kitchen route still refuses an agent key (403, kitchen.ts and kitchen-copy.ts `mine`).
// Who: only the household's own agent by its own env key (family.kitchenAllowed: config family.noteAgent), the one
// the catalog offers it to. Kitchen or Family switched off: 404 before this runs (server/features.ts), as for a person;
// a copy with no kitchen yet: the 409 her screen gets.
import type { IncomingMessage, ServerResponse } from "node:http";
import { config } from "./config.ts";
import { envAgent, kitchenAllowed } from "./family.ts";
import { OWNER } from "./instance.ts";
import { look as lookHere } from "./kitchen.ts";
import { look as lookCopy } from "./kitchen-copy.ts";
import { publicError } from "./kitchen-errors.ts";
import { forAgent } from "../src/lib/kitchen-agent.ts";

type Handler = (req: IncomingMessage, res: ServerResponse, url: URL, params: string[]) => unknown;
type Kit = { on: (method: string, pattern: string, h: Handler) => void; json: (res: ServerResponse, code: number, body: unknown) => void };

export const PATH = "/os/api/agent/family/kitchen";
const NOT_YOURS = { error: "Kitchen is the family's own. Only this household's own agent may look at it, and nobody changes it through an agent." };

/** The request carries one of this OS's own env agent keys (never a connected computer's: that's never looked up, so
 *  nothing is written for a refused call). server/index.ts trusted() asks this for PATH, every method, first. */
export const keyed = (req: IncomingMessage) => envAgent(req) !== null;

export function register({ on, json }: Kit) {
  on("GET", PATH, (req, res) => {
    if (!kitchenAllowed(envAgent(req))) return json(res, 403, NOT_YOURS);
    try {
      // (the owner's look uses only the calendar already read: it never starts the helper or reaches Google)
      const { view: v, calendarUnread } = config.family.replica ? { view: lookCopy(), calendarUnread: false } : lookHere();
      json(res, 200, forAgent(v, v.copy?.owner || OWNER, Date.now(), { calendarUnread, listAsks: config.family.listAsks }));
    } catch (e) {
      if (res.headersSent) return;
      const p = publicError(e);
      json(res, p.code, { error: p.error, kitchen: true });
    }
  });
}
