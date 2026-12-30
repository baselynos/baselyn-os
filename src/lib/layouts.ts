// Layout templates: how the OS lays out its own screens for the owner. The standard layout is the master every OS starts
// on. No React and no DOM here: the server reads it too (server/layout.ts).

export type Layout = {
  id: string;
  label: string;
  description: string;
  /** The first view's name in the bar (it's Command in the code everywhere). */
  homeLabel: string;
  /** A light/dark button in the title bar, and the same in the bar's More menu. */
  themeButton: boolean;
  /** Views that fold the side panel away while they're open (it comes back as it was on the others). */
  focusViews: string[];
  /** Words at the right of the status bar. */
  statusMark: string | null;
  /** Views put right after Files in the bar when they aren't there yet (a saved order and hidden ones win). */
  navAfterFiles: string[];
  /** The feature switches this template brings (lib/instance-defs.ts): absent without it, on with it by default. */
  features: string[];
};

export const LAYOUTS: readonly Layout[] = [
  {
    id: "standard", label: "Standard",
    description: "The master layout every OS starts on: Command with its greeting, the dashboard and bot icons, the side panel where you leave it.",
    homeLabel: "Command", themeButton: false, focusViews: [], statusMark: null, navAfterFiles: [], features: [],
  },
];

export const DEFAULT_LAYOUT = "standard";
export const isLayoutId = (v: unknown): v is string => typeof v === "string" && LAYOUTS.some((l) => l.id === v);
/** The template with this id, or the standard one for anything else. */
export const layoutOf = (id: unknown): Layout => LAYOUTS.find((l) => l.id === id) ?? LAYOUTS[0];
