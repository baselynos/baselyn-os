// Site previews (server/project-sites.ts): what the project's Web tab and the share page are told about a project's
// built sites, and the screen sizes the preview offers. Shared by the server and the UI; no imports.

/** Where a site's test run stands: never opened, open to the share link's people, open but the share link is off right
 *  now, past its end, or stopped by the owner. */
export type SiteState = "off" | "live" | "paused" | "ended" | "stopped";
export type SiteInfo = {
  /** The site's folder in the project's Web/ (its name on screen). */
  folder: string;
  /** When its index.html last changed. */
  updated: string;
  /** Whether the site lets itself be shown inside another page (its own headers decide). False: a full tab or a window. */
  frames: boolean;
  state: SiteState;
  /** When the test run ends (or ended); null when there's none. */
  until: string | null;
};
export type ProjectSites = {
  sites: SiteInfo[];
  /** Site previews are set up for the address the OS is open on. */
  ready: boolean;
  /** The project's share link is on (and not past its end). */
  shareOn: boolean;
  /** Site previews are set up for the address the project is shared on. */
  shareReady: boolean;
  hoursMax: number;
};
/** The longest a test run can be asked to stay open: 90 days. */
export const HOURS_MAX = 24 * 90;
/** How long a test run can be opened for, as the owner picks it. */
export const RUN_CHOICES: { hours: number; label: string }[] = [
  { hours: 1, label: "1 hour" }, { hours: 24, label: "1 day" }, { hours: 72, label: "3 days" }, { hours: 168, label: "7 days" }, { hours: 720, label: "30 days" },
];

/** A site open for testing, as the share page lists it. */
export type SharedSite = { id: string; name: string; until: string };

/** The screen sizes a preview shows a site at (CSS pixels; a phone and a tablet held upright, a laptop screen). */
export const DEVICES = [
  { id: "phone", label: "Phone", width: 390, height: 844 },
  { id: "tablet", label: "Tablet", width: 820, height: 1180 },
  { id: "desktop", label: "Desktop", width: 1440, height: 900 },
] as const;
export type DeviceId = (typeof DEVICES)[number]["id"];

/** A site folder's name as a title people read: underscores and dashes as spaces and the first letter a capital
 *  ("nourishnet-green" is "Nourishnet green"), a dash inside a date or a number kept ("2026-12-10"), and a first word
 *  written with a dot left as its maker wrote it ("strait.wavs"). */
export function siteTitle(folder: string) {
  const t = folder.replace(/_+/g, " ").replace(/(?<!\d)-+|-+(?!\d)/g, " ").replace(/\s+/g, " ").trim();
  if (!t) return folder;
  if (/\.\w/.test(t.split(" ")[0])) return t;
  const first = [...t][0];
  return first.toUpperCase() + t.slice(first.length);
}
