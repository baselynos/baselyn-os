import { createHash } from "node:crypto";
import * as asks from "../asks.ts";
import { CORE_CATEGORIES, safeAppPath, type Category, type Note } from "../notify.ts";
import { ADDON_DEFS } from "../../addons/defs.ts";
import type { AddonDef } from "../../src/lib/addon.ts";
import { redact } from "../redact.ts";
import { needId, reviewElsewhere } from "./today.ts";
import type { PushCategory, SealedPushPayload } from "./protocol/messages.ts";

export type PushNote = Pick<SealedPushPayload, "title" | "subtitle" | "body" | "open" | "quickChoices"> & {
  category: PushCategory;
  priority: "high" | "normal";
  collapseId?: string;
};

// The line already sends its own Crew reply pushes. A live phone takes only its own eight categories, so Projects rides
// as "replies" (on by default there, normal priority, held by the phone's quiet hours): what reaches here already passed
// the project's own Off / Pings & major / All updates on the OS (server/project-collab.ts), so that switch is the phone's too.
// Messages uses the replies setting. Its notices already say only who and what
// kind (server/messages.ts noticeAfter), and the push says where to read it, one lock-screen line per person.
const categories: Partial<Record<Category, PushCategory>> = {
  approvals: "needs", reminders: "reminders", crons: "crons", studio: "studio", family: "family", system: "system", projects: "replies", messages: "replies",
};
/** A project's routine updates (All updates) replace each other on the lock screen, one line per project; a ping or a
 *  major drop stands on its own, so a later routine one never hides it. */
const projectCollapse = (key: string | null) => {
  const m = /^(project|connected):routine:([^:]+)/.exec(key ?? "");
  return m ? { collapseId: `${m[1]}:${m[2]}:updates` } : {};
};

function quickChoices(ask: asks.Ask) {
  if (ask.kind !== "question" || ask.questions.length > 1 || ask.choices.length < 1 || ask.choices.length > 2) return;
  const question = ask.questions[0];
  // Quick actions use the same IDs as the legacy Today choices. Only offer them when both cards show the same choices.
  if (question && (question.choices.length !== ask.choices.length
    || question.choices.some((choice, i) => choice.label !== ask.choices[i]))) return;
  const text = [ask.title, ask.detail, ...asks.questionWords(ask.questions), ...ask.choices].filter(Boolean).join("\n");
  if (reviewElsewhere(text) || redact(text) !== text) return;
  if (ask.choices.some((label) => label.length > 24 || label.toLowerCase() === asks.NOT_NOW)) return;
  return ask.choices.map((label, i) => ({ id: String(i), label }));
}

// An add-on's own categories go to the phone as the kind its addon.ts names (`app`), a tap opening its area.
type App = NonNullable<NonNullable<AddonDef["notify"]>[string]["app"]>;
export function buildAddonPushMap(defs: readonly Pick<AddonDef, "id" | "notify">[]) {
  const app = new Map<string, App>();
  const seen = new Map<string, string>();
  for (const addon of defs) {
    for (const [id, category] of Object.entries(addon.notify ?? {})) {
      if (Object.hasOwn(CORE_CATEGORIES, id)) throw new Error(`Add-on "${addon.id}" notification category "${id}" collides with a core category.`);
      const other = seen.get(id);
      if (other !== undefined) throw new Error(`Add-ons "${other}" and "${addon.id}" both define notification category "${id}".`);
      seen.set(id, addon.id);
      if (category.app) app.set(id, category.app);
    }
  }
  return app;
}
const addonApp = buildAddonPushMap(ADDON_DEFS);

export function pushForNotification(note: Readonly<Pick<Note, "category" | "title" | "body" | "appPath">>, key: string | null, apps: ReadonlyMap<string, App> = addonApp): PushNote | undefined {
  const app = apps.get(note.category);
  const category = Object.hasOwn(categories, note.category) ? categories[note.category] : app?.category;
  if (!category) return;
  const path = app ? safeAppPath(note.appPath) : undefined;
  const openPath = path && (!app?.pathPattern || path.search(app.pathPattern) !== -1) ? path : undefined;
  const push: PushNote = {
    category, title: note.title, body: note.body, priority: category === "needs" || category === "reminders" ? "high" : "normal",
    open: app ? { kind: "area", id: app.area, ...(openPath && { path: openPath }) } : { kind: "today" },
  };
  if (key?.startsWith("ask:")) {
    const ask = asks.find(key.slice(4));
    if (!ask || ask.status !== "waiting") return;
    const choices = quickChoices(ask);
    return { ...push, open: { kind: "need", id: needId("ask", ask.id) }, ...(choices ? { quickChoices: choices } : {}) };
  }
  if (key?.startsWith("approval:")) return { ...push, open: { kind: "need", id: key } };
  if (note.category === "messages") {
    const person = /^messages:([^:]+):/.exec(key ?? "")?.[1];
    return { ...push, body: "Open Messages to read it.", open: {kind:"area", id:"messages", ...(person ? {path:person}:{})}, ...(person ? { collapseId: `messages:${person}` } : {}) };
  }
  if (note.category === "projects") return { ...push, body: note.body || note.title, open: { kind: "area", id: "projects" }, ...projectCollapse(key) };
  if (app && key) {
    push.collapseId = Buffer.byteLength(key) <= 64 ? key : createHash("sha256").update(key).digest("hex");
  }
  return push;
}
