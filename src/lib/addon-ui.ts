// The screen half of the add-on contract (src/lib/addon.ts has the shared half, addons/ui.ts the list): what an add-on
// shows. The UI only; the server and the Node tests never import it.
import type { LucideIcon } from "lucide-react";
import type { JSX, ReactNode } from "react";
import type { Tab } from "./store";

/** Something waiting on the owner: Command's Needs you (its chip and the side panel's dot), Crew's badge and the status
 *  bar's count. */
export type Need = { key: string; title: string; meta: string; chip: string; chipClass: string; dot: "waiting" | "blocked"; open: () => void };
/** A command palette entry (src/shell/Palette.tsx); `searchOnly`: listed only once something's typed. */
export type PaletteItem = { group: string; label: string; hint?: string; icon: LucideIcon; run: () => void; words?: string; searchOnly?: boolean };
type Dispatch = (a: any) => void;

/** A screen, a panel or a tab. Best a piece of the program of its own, so the page doesn't carry it until it's wanted:
 *  `piece(() => import("./view.tsx").then((m) => m.Main))` (src/lib/pieces.tsx). The OS fetches it as the pointer gets to
 *  its button and quietly after the first screen, shows its panel meanwhile, and says so when it can't be loaded. A
 *  component imported the ordinary way works too, and so does React's own lazy(). What's needed on every screen stays an
 *  ordinary import: icons, hooks (`use…`), words, `pick`, and `Provider`. */
export type Shown<P = object> = (p: P) => ReactNode;

/** What an add-on's box on a planned Instagram post (Content → Instagram, one post's tab) is handed: the post as the
 *  page has it, and `reload`, which reads the post again from the server (call it when the post changed on the
 *  server's side, e.g. it went up and has its link now, or the server's copy is newer than the page's). */
export type IgPostSlot = {
  post: { id: string; code: string; rootId: string; title: string; format: "carousel" | "image" | "reel"; status: string; caption: string; postedUrl: string | null; coverMs?: number | null; updatedAt: string;
    panels: { kind: string; file?: string }[] };
  /** Bumps whenever the page saved a change to the post: a box that shows what would go reads it again then. */
  saved: number;
  /** The page has edits on screen the server doesn't have yet (the caption, the panels, the cover frame or picture, the
   *  growth details, the format, the status: from the first visible change until its save lands): a box acts on nothing
   *  until they're saved. */
  unsaved: boolean;
  /** A save on the page didn't land (it stays unsaved until a change is made again and saved). */
  failed?: boolean;
  /** The version of the post the page shows (its `updatedAt` as the server last gave it). */
  version: string;
  reload: () => void;
  /** The box has this post on its way up (or up): the page then keeps its video where it is. */
  onBusy?: (busy: boolean) => void;
  /** The box has this post on its way up right now: the page's caption, cover picker, panels and growth details are
   *  read-only meanwhile, with one plain line saying so. */
  onLive?: (live: boolean) => void;
  /** Bumps when the page drops its loaded copy of the video and loads it again (the preview adds it to the video's
   *  address); `newVideo` asks for that, e.g. when the file under the same name is another file now. */
  videoRev?: number;
  newVideo?: () => void;
};

/** A date on the title bar's calendar (src/shell/Calendar.tsx). */
export type CalItem = { day: string; kind: string; label: string; sub?: string; late?: boolean; color?: string; time?: string; at?: number; open: () => void };

export type AddonUi = {
  id: string;
  /** Each view's side panel, main area and sidebar icon, by the ids its AddonClient lists. */
  views?: Record<string, { Main: Shown; Side: Shown; Icon: LucideIcon; flush?: boolean }>;
  /** Each tab kind it opens: what the tab shows and its icon. */
  tabs?: Record<string, { Body: Shown<{ tab: Tab }>; Icon?: LucideIcon }>;
  /** Its notification categories' icon and the one-word label the bell shows (addons/defs.ts `notify`). */
  notify?: Record<string, { Icon: LucideIcon; label: string }>;
  /** A screen that replaces the whole OS for some sign-ins (a caller's own screen): `pick` names whose screen it is
   *  for this sign-in and address, or null; `preview` is the owner looking at someone's. */
  screen?: { pick: (me: { name: string; role: string }, params: URLSearchParams) => string | null; Screen: Shown<{ person: string; preview: boolean }> };
  /** Dates on the title bar's calendar: a hook (called on every render, in a fixed order) that gives its items while
   *  `on()`, the word a timed item shows, its legend entry, and how the clock's tooltip names them. */
  calendar?: { on: () => boolean; useItems: (on: boolean) => CalItem[]; kind: string; kindLabel: string; legend: string; hint?: string };
  /** Wraps the shell (under the core's data): the place an add-on keeps what it polls, for the parts below to read. */
  Provider?: (p: { children: ReactNode }) => JSX.Element;
  /** What waits on the owner (a hook: called on every render, in a fixed order), the link to all of it from Command's
   *  Needs you, Command's words when there's none, and what's wrong with what it polls (a hook too: Command's "link
   *  degraded" banner). */
  needs?: { use: () => Need[]; all?: { label: string; on: () => boolean; open: (d: Dispatch) => void }; clear?: () => string | null; useError?: () => string | null };
  /** Command: its own numbers under Needs you. */
  CommandStats?: Shown;
  /** The status bar: its own item (after the crew's). */
  Status?: Shown;
  /** The title bar, beside the bell (not on a phone): something that's running right now, like a clock; null when nothing is. */
  Live?: Shown;
  /** The title bar menu of a view (by its id): entries it adds. */
  menu?: Record<string, (d: Dispatch) => { label: string; onClick: () => void }[]>;
  /** Crew: a side panel section, and the main area of each Crew page it brings (AddonClient `crewModes`). */
  crew?: { Side?: Shown; panels?: Record<string, Shown>;
    /** On a computer, a page of its own on Crew's bar, after the core's tabs: the page (one of `crewModes`), its name, a 16px
     *  icon and how many things there want a look (a hook). A page without one is a tab under Agents, by its id. */
    tabs?: { id: string; label: string; icon: ReactNode; useCount?: () => { count: number; label: string } }[] };
  /** An agent's page: what it adds about that agent. */
  AgentSection?: Shown<{ id: string }>;
  /** A chat's header: the button to the agent's page, in place of the core's Details (`open` opens the page). */
  AgentButton?: Shown<{ id: string; open: () => void }>;
  /** The command palette: its entries (a hook), the word the placeholder names them by and how the title bar's search
   *  names them (none while it's off). */
  palette?: { use: () => PaletteItem[]; word?: () => string | null; search?: () => string | null };
  /** Each Finance tab's panel, by the ids its AddonClient `financeTabs` lists. */
  financeTabs?: Record<string, Shown>;
  /** Each School tab's panel, by the ids its AddonClient `schoolTabs` lists. */
  schoolTabs?: Record<string, Shown>;
  /** Each Family tab's page, by the ids its AddonClient `familyTabs` lists: the whole of it, its PageHead included.
   *  `tabs` is Family's own switch (Month, Kitchen, …), for under that header. */
  familyTabs?: Record<string, Shown<{ tabs: ReactNode }>>;
  /** Extra action controls shown below an assistant message in Crew chat (rendered inside RichText). */
  commsMessageActions?: Shown<{ text: string; from?: string }>;
  /** A box beside a planned Instagram post's preview (Content → Instagram, the post's tab), above its caption. It shows
   *  only where it wants to (it returns null otherwise: its switch off, demo mode, another account). */
  IgPostBox?: Shown<IgPostSlot>;
};
export const defineUi = (u: AddonUi) => u;
