// Add-ons (addons/<id>/): an area that isn't part of the standard OS lives in a folder of its own and
// plugs in through four lists, so a branch that carries it only ADDS files and a
// line per list, and main's updates merge into it cleanly. Main keeps the lists empty. This file is the contract: what
// an add-on can hand each part of the OS. Pure types and helpers: no DOM, no React, no Node, so the server, the UI and
// the tests all read it.
//   addons/defs.ts    AddonDef     switches, the routes behind each, why one is absent (server, UI, tests)
//   addons/client.ts  AddonClient  sidebar entries, tab kinds, Help topics, demo samples (UI and tests, no React)
//   addons/ui.ts      AddonUi      its screens (React; the UI only)
//   addons/server.ts  ServerAddon  its routes, loops, agent actions, calendar sources (the server only)
// Anything an add-on places (a switch, a view, a Help topic) can name the core entry it goes `after`, so moving an area
// out of the core into an add-on keeps the order people see.
import type { FeatureGroup } from "./instance-defs.ts";
import type { SpaceId } from "./spaces.ts";

/** A switch an add-on brings (Settings → Features), placed after the core switch it names. */
export type AddonFeature<F extends string = string> = {
  id: F; label: string; description: string; group: FeatureGroup; default: boolean;
  needs?: string; // the area it lives inside: off whenever that one is
  after?: string; // the switch it's listed after (else at the end)
  says?: string; // one short line that stays on its row, for one that sends something out, can cost money or lets someone in
  agents?: string; // one or two sentences every agent reads when it connects, while this is on: when to use it, and what not to do instead
};
/** What the server asks an add-on when it starts: is this the owner's own OS (no `instance` block), and the config. */
export type AbsentCtx = { stock: boolean; config: Record<string, any>; exists: (path: string) => boolean; expand: (path: string) => string };
export type AddonDef<F extends string = string> = {
  id: string;
  features?: readonly AddonFeature<F>[];
  /** Which switch a request path belongs to (checked after the core's, first match wins). */
  routes?: readonly (readonly [RegExp, F])[];
  /** Why a switch isn't on this host at all, in Settings' words. */
  absentWhy?: Partial<Record<F, string>>;
  /** The switches with nothing behind them on this host (the server asks once, at start). */
  absent?: (ctx: AbsentCtx) => F[];
  /** Notification categories it raises (server/notify.ts), each offered while its switch is on, placed after the core one
   *  it names in Settings → Notifications. `app`: the phone app's own kind of notification it goes to the paired phones
   *  as (the app takes only its own eight: server/app-line/push.ts), and the area a tap on it opens; without it, it stays
   *  on the OS's own bell and web push. */
  notify?: Record<string, { label: string; urgency: "low" | "normal" | "high"; push: "on" | "off" | "failures"; hint: string; feature?: F; after?: string;
    app?: { category: "needs" | "replies" | "reminders" | "recordings" | "crons" | "studio" | "family" | "system"; area: string; pathPattern?: RegExp } }>;
  /** Reads a view-only sign-in may make in its area (server/people.ts VIEWER_READS). */
  viewerReads?: readonly RegExp[];
  /** The ids of the background loops it starts (timers.every), so the core's tests can tell them from the core's own. */
  loops?: readonly string[];
  /** The routes a limited sign-in may use in its area, by role ("caller": server/people.ts). Deny by default. */
  roles?: Record<string, readonly (readonly [string, RegExp])[]>;
};

/** A view an add-on brings: its sidebar entry and where it goes. */
export type AddonView<V extends string = string> = {
  id: V; label: string; place: "top" | "bottom";
  feature?: string; // the switch it needs
  after?: string; // the view it's listed after in the sidebar (else at the end of its group)
  spaces?: readonly { space: SpaceId; after?: string }[]; // the spaces it shows in by default (none named: every space)
  group?: import("./nav-groups").NavGroupId; // the sidebar button it shares (lib/nav-groups.ts); none: a button of its own
  groupAt?: number; // its place among the group's add-on tabs, lowest first (none: after the ones that say)
  viewer?: boolean; // built to be read by a view-only sign-in (lib/store.tsx VIEWER_VIEWS)
};
export type DemoHandler = (m: string[], q: URLSearchParams) => unknown;
/** A made-up how-to video in demo mode's Help (lib/demo-help.ts `demoLesson` makes one). */
export type DemoLesson = { id: string; number: number; question: string; next: string } & Record<string, unknown>;

export type AddonClient<V extends string = string> = {
  id: string;
  views?: readonly AddonView<V>[];
  /** Kinds of tab it opens, and the switch each needs. */
  tabKinds?: readonly { kind: string; feature?: string }[];
  help?: {
    // Help answers, shaped as lib/help.ts HelpTopic (checked by test/help.test.ts like the core's), each placed after the
    // core answer it names. Loosely typed here so an add-on's own view and switch ids can sit in them.
    topics?: readonly ({ id: string; after?: string } & Record<string, unknown>)[];
    /** Help's areas it brings ("Calls and leads"), after the core area each names. */
    areas?: readonly { id: string; label: string; after?: string }[];
    lessonAreas?: Record<string, string[] | null>;
  };
  /** Links the OS follows into its views (`/?<key>=<what>`): the view it opens, the switch it needs, and how long the
   *  part after `=` may be. The view reads it as `s.addonFocus[key]` ({ id, nonce }). `phone`: its phone page shows the
   *  same thing, at this path with the part after `=` on the end ("play/"), so a phone is offered the app
   *  (lib/app-link.ts). */
  links?: readonly { key: string; view: string; feature: string; max: number; crewMode?: string; phone?: string }[];
  /** Crew pages it brings (Crew's side panel and main area show them; its AddonUi `crew.panels` draws each): the switch
   *  each needs, and whether "/?crew=<id>" opens it. */
  crewModes?: readonly { id: string; feature: string; link?: boolean }[];
  /** Feature switches this add-on exposes as places on the Bruce Works phone app even when they have no top-level
   *  sidebar view of their own (e.g. a line screen that lives inside another view in the browser). */
  phonePlaces?: readonly string[];
  /** The icon each of its phone places shows on the phone's OS tab, by place id: the lucide name (kebab-case) of the
   *  icon its ui.tsx draws for that view (`{ knowledge: "file-search" }`). test/app-line-area-icons.test.ts checks
   *  each against the ui.tsx. A place left out sends no icon and the app picks one. */
  icons?: Readonly<Record<string, string>>;
  /** Finance tabs it brings, after the core tab each names: `stockOnly` shows only on the owner's own OS (no `instance`
   *  block), `ownerOnly` never to a family sign-in. Its panel is in its AddonUi `financeTabs`. */
  financeTabs?: readonly { id: string; label: string; after?: string; stockOnly?: boolean; ownerOnly?: boolean }[];
  /** School sub-views it brings (shown in School's sidebar and top nav bar). Its panel is in its AddonUi `schoolTabs`. */
  schoolTabs?: readonly { id: string; label: string; ownerOnly?: boolean; section?: string }[];
  /** Family tabs it brings, after Month and Kitchen (Family's switch at the top of the page and its side panel), each
   *  while its own `feature` is on, and never to a family sign-in (server/people.ts lists what one may read). The phone
   *  shows its place with Family and Kitchen. Opened by "?family=<id>". Its panel is in its AddonUi `familyTabs`. */
  familyTabs?: readonly { id: string; label: string; feature: string }[];
  /** Demo mode: its sample routes (`/os/api/x/:id` patterns, as lib/demo-api.ts's own) and one path per sample, and its
   *  made-up how-to videos for Help (lib/demo-help.ts `demoLesson` makes one; listed by their numbers among the core's). */
  demo?: { routes?: readonly (readonly [string, DemoHandler])[]; sampleGets?: readonly string[]; helpLessons?: readonly DemoLesson[] };
};

/** Declarative add-on manifest stored in `addons/<id>/addon.json` (used by scripts/sync-addons.mjs and the Catalog). */
export type AddonManifest = {
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string;
  category?: string;
  verified?: boolean;
  permissions?: string[];
  entry?: { defs?: string; client?: string; ui?: string; server?: string };
  installedBy?: "catalog" | "manual";
  source?: { repo?: string; ref?: string; path?: string };
};

/** Put each extra after the entry it names (or at the end), keeping the extras' own order. An extra whose anchor is
 *  another add-on's entry waits until that one is placed; one whose anchor never turns up goes at the end. */
export function placeAfter<T>(core: readonly T[], extras: readonly (T & { after?: string })[], idOf: (t: T) => string): T[] {
  const out: T[] = [...core];
  const placed = new Map<T, string | undefined>();
  let waiting = [...extras];
  for (let progress = true; waiting.length && progress; ) {
    progress = false;
    const next: typeof waiting = [];
    for (const e of waiting) {
      const at = e.after ? out.findIndex((t) => idOf(t) === e.after) : -1;
      if (e.after && at < 0) { next.push(e); continue; }
      // after the named entry and any extras already placed after it
      let i = at < 0 ? out.length : at + 1;
      while (at >= 0 && i < out.length && placed.has(out[i]) && placed.get(out[i]) === e.after) i++;
      out.splice(i, 0, e);
      placed.set(e, e.after);
      progress = true;
    }
    waiting = next;
  }
  out.push(...waiting); // anchors that never turned up
  return out;
}

/** placeAfter, into the list itself (so the list keeps its own declaration and everyone holding it sees the extras). */
export function placeInto<T extends object>(list: T[], extras: readonly (T & { after?: string })[], idOf: (t: T) => string): T[] {
  if (!extras.length) return list;
  const extra = new Set<T>(extras);
  const placed = placeAfter<T>(list, extras, idOf).map((x) => { if (!extra.has(x)) return x; const { after: _after, ...rest } = x as T & { after?: string }; return rest as T; });
  list.splice(0, list.length, ...placed);
  return list;
}

// Identity helpers that keep an add-on's ids as literal types (so FeatureKey and ViewId stay exact).
export const defineAddon = <const F extends string>(d: AddonDef<F>) => d;
export const defineClient = <const V extends string>(c: AddonClient<V>) => c;
