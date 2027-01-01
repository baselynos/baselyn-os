// The server half of the add-on contract (src/lib/addon.ts has the shared half, addons/server.ts the list). One Kit for
// every module that registers routes (server/index.ts hands it out), so an add-on's server code is shaped exactly like a
// core area's: register(kit) adds its routes and starts its loops (timers.every with `on: () => features.on(<its key>)`).
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Action } from "./agent-routes.ts";
import type { DateFeed, DateSource } from "./calendar.ts";
import type { PageDef } from "./app-line/pages/kit.ts";

export type Handler = (req: IncomingMessage, res: ServerResponse, url: URL, params: string[]) => unknown;
export type Kit = {
  /** A route: `/os/api/x/:id` (each :param is one path segment, handed over in order). First match wins. */
  on: (method: string, pattern: string, h: Handler) => void;
  json: (res: ServerResponse, code: number, body: unknown) => void;
  body: (req: IncomingMessage, max?: number) => Promise<any>;
  /** The agent a request's key belongs to (Authorization: Bearer), or null. */
  agentOf: (req: IncomingMessage) => string | null;
  sendFile: (req: IncomingMessage, res: ServerResponse, abs: string, cache?: string, sandbox?: boolean, headers?: Record<string, string>) => void;
};
export type ServerAddon = {
  id: string;
  /** Its routes and loops, registered after the core's. */
  register?: (kit: Kit) => void;
  /** Exact HTTP routes with their own service authentication. The handler must authenticate every request itself. */
  serviceRoutes?: (kit: Pick<Kit, "on" | "json" | "body">) => void;
  /** Search this add-on's notes for the owner's paired phone. Files still go through its linked-source check. */
  phoneNotes?: (query: string) => Promise<readonly { path: string; from: string; title: string; where: string; at: string; text: string }[]>;
  /** What its area offers agents (GET /os/api/agent/actions, the bwos CLI, the MCP tools): listed while its switch is on. */
  actions?: readonly Action[];
  /** Dated things it adds to the Calendar (server/calendar.ts), asked each time it's read: a list of them, … */
  calendar?: () => DateSource[];
  /** … or a calendar it reads for itself (another service's), with its own sources and its own word on what failed. */
  calendarFeed?: () => DateFeed[];
  /** A source of files that open like a file linked in a chat (server/linked.ts): its name in a file's location
   *  (`c/<from>/…`, a word), whether a path is one of its files, and what Office and the preview say about one. */
  linked?: readonly LinkedSource[];
  /** What's blocked for each agent (the crew roster shows it blocked, on it): ids and who they're assigned to. */
  blocked?: () => Promise<{ id: string; assignee: string }[]>;
  /** Phone pages this add-on supplies for the Bruce Works phone app (loaded lazily only when the phone line opens). */
  phonePages?: () => Promise<readonly PageDef[]> | readonly PageDef[];
  /** Private disk paths this add-on keeps (never exposed through Files, Preview, Linked or Zip). Registered at startup. */
  blockedPaths?: () => readonly string[];
  /** When the OS starts listening: anything it opens of its own beside it (a door for a webhook, on a port of its own). */
  afterListen?: () => void;
};
export type LinkedSource = {
  from: string; // a plain word: lowercase letters, digits, dashes
  has: (abs: string) => boolean;
  label: string; // where Office says it's from ("From Knowledge")
  why: string; // why it opens read-only
  notIn: string; // the refusal when a path isn't one of its files
};
export const defineServerAddon = (a: ServerAddon) => a;
