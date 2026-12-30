// Open in ChatGPT or Claude (server/project-ai.ts): someone the owner invites opens one shared project in their own
// ChatGPT or Claude, with nothing to install. Shared by the server and the browser: the shapes, and the words.
import type { BridgeRole, SHARE_SECTIONS } from "./project-collab.ts";

/** The parts of a project someone's AI can be shown: the Share window's "On the page" picks, and never billing. */
export type AiPart = Exclude<typeof SHARE_SECTIONS[number], "showBilling">;

/** What a person may do there, in the words the Share window uses. */
export const AI_ROLE_WORDS: Record<BridgeRole, string> = { viewer: "Can Look", collaborator: "Can Add" };
export const AI_NAME_MAX = 60;
/** An invite code: 12 characters nobody mixes up (no 0, O, 1, I, L or U), good for one connection inside a week. */
export const AI_CODE_LETTERS = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
export const AI_CODE_LENGTH = 12;
export const AI_CODE_DAYS = 7;
/** A code as people type it (any case, dashes or spaces or not); null when it can't be one. */
export function readAiCode(input: unknown): string | null {
  const text = typeof input === "string" && input.length <= 60 ? input.toUpperCase().replace(/[\s\-–—]/g, "") : "";
  return text.length === AI_CODE_LENGTH && [...text].every((c) => AI_CODE_LETTERS.includes(c)) ? text : null;
}
export const showAiCode = (code: string) => code.match(/.{1,4}/g)!.join("-");

/** One app someone connected: which one, since when, and when it last opened the project. */
export type AiApp = { app: string; at: string; lastUsedAt: string | null };
export type AiPerson = { id: string; name: string; role: BridgeRole; createdAt: string; apps: AiApp[]; codeUntil: string | null };
/** GET /os/api/projects/:project/ai. `address`: what they paste into their app; null with `why` in plain words when
 *  there is none yet. `warning`: the address is there, but its last check didn't let AI apps through. */
export type ProjectAi = { people: AiPerson[]; address: string | null; why: string | null; warning: string | null; parts: AiPart[] };
/** A new invite, or a new code: shown once. */
export type AiInvite = ProjectAi & { person: AiPerson; code: string; message: string };

/** What each part is called to the person whose AI reads it. */
export const AI_PART_WORDS: Record<AiPart, string> = {
  showLinks: "links", showTasks: "tasks", showChecks: "test checklists", showFiles: "shared files", showDecisions: "decisions",
  showComments: "comments", showNote: "where the work stands", showProgress: "progress", showWaiting: "what’s waiting on you", showSignoffs: "sign-offs", showSecurity: "the Security Check",
};
export const listWords = (words: string[]) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);

/** The message the owner sends: everything the other person needs, in the order they need it. */
export function aiInviteMessage(o: { name: string; project: string; owner: string; role: BridgeRole; address: string; code: string }): string {
  const first = o.name.trim().split(/\s+/)[0];
  return `Hi ${first}, you can open ${o.project} in your own Claude or ChatGPT.

Address: ${o.address}
Code: ${o.code}

In Claude (any plan):
1. On a computer, open claude.ai/customize/connectors
2. Press + Add, then Add custom connector
3. Paste the address and press Continue, then Add
4. Press Connect and type the code

In ChatGPT (Business, Enterprise or Edu, on the web):
1. Open chatgpt.com/plugins
2. Press the plus button, then Add custom MCP server
3. Name it ${o.project}, paste the address and create it
4. Connect it and type the code

Then ask it something like “What’s next on ${o.project}?”

The code works once, for ${AI_CODE_DAYS} days. It opens this project only.${o.role === "viewer" ? " It can read, not change anything." : ""}
${o.owner}`;
}
