// The Security Check on a project (server/project-security.ts): how well the project's own website and email are locked,
// scored 0 to 100, read from what any visitor's browser or mail server already sees. The words the project page, the
// phone, the share page and someone's ChatGPT or Claude all use.
export const SECURITY_STATUSES = ["pass", "warn", "fail", "unknown"] as const;
export type SecurityStatus = typeof SECURITY_STATUSES[number];
/** One thing that was looked at. `fact` is what was found, in the checker's own words (never text from the site). */
export type SecurityItem = { code: string; label: string; group: string; status: SecurityStatus; fact: string };
/** What to do about one that didn't pass. `tech` is the line for whoever runs the site; `gain` the points it's worth. */
export type SecurityFix = { code: string; title: string; wrong: string; do: string; who: string; effort: string; tech: string; gain: number };
export type SecurityRun = { id: string; at: string; site: string; score: number | null; band: string; items: SecurityItem[]; fixes: SecurityFix[] };

/** How the newest check stands against the one before it, on the same site: the labels of what got better and worse. */
export type SecurityChange = { since: string; score: number | null; better: string[]; worse: string[] };
/** What the owner's page gets. */
export type ProjectSecurity = {
  /** The one website this project's checks look at. */
  site: string | null;
  /** The check going on right now. */
  running: { site: string; since: string } | null;
  /** Why the last try gave no result. */
  failed: { at: string; message: string } | null;
  latest: SecurityRun | null;
  change: SecurityChange | null;
  /** The task made from a fix, by the fix's code: only while that task is still on the project. */
  tasks: Record<string, { id: string; done: boolean }>;
  /** The newest check's report, once it's saved in the project's Docs. */
  report: { path: string } | null;
  /** The project's Docs folder is on the share link: anyone with the link can open a report saved there. */
  docsOnLink: boolean;
  /** A report was saved there, from this check or one before it. */
  saved: boolean;
  /** Files are on here, so a report can be saved and opened. */
  reports: boolean;
};
/** What someone the project is shared with gets: the newest check, nothing about who runs it or how. */
export type SharedSecurity = Pick<SecurityRun, "at" | "site" | "score" | "band" | "items" | "fixes"> & { change: SecurityChange | null };

/** "84 of 100", or why there's no score. */
export const scoreWords = (run: Pick<SecurityRun, "score">) => (run.score === null ? "Couldn’t be scored" : `${run.score} of 100`);
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
/** "3 to fix", "Nothing to fix". */
export const fixWords = (run: Pick<SecurityRun, "fixes">) => (run.fixes.length ? `${run.fixes.length} to fix` : "Nothing to fix");
/** "Up 8 since the last check", or nothing when there's none to compare with. */
export function changeWords(run: Pick<SecurityRun, "score">, change: SecurityChange | null) {
  if (!change || change.score === null || run.score === null) return "";
  const by = run.score - change.score;
  return by === 0 ? "Same as last time" : `${by > 0 ? "Up" : "Down"} ${Math.abs(by)} since last time`;
}
/** Who does it and what it takes: "Usually your web host · a few minutes". */
export const fixBy = (fix: Pick<SecurityFix, "who" | "effort">) => `Usually ${fix.who} · ${fix.effort.replace(/^minutes/, "a few minutes").replace(/^an hour/, "about an hour").replace(/^a project$/, "a bigger job")}`;
export const gainWords = (fix: Pick<SecurityFix, "gain">) => (fix.gain > 0 ? `+${count(fix.gain, "point")}` : "");
export const STATUS_WORDS: Record<SecurityStatus, string> = { pass: "Good", warn: "Worth a look", fail: "To fix", unknown: "Couldn’t be checked" };
/** What the check is, and what it isn't. */
export const SECURITY_SCOPE = "It reads what any visitor’s browser or mail server already sees. It doesn’t log in, guess passwords or try to break in.";
/** The items by the part they belong to, in the order they were checked. */
export function byGroup(items: SecurityItem[]): [string, SecurityItem[]][] {
  const groups = new Map<string, SecurityItem[]>();
  for (const item of items) groups.set(item.group, [...groups.get(item.group) ?? [], item]);
  return [...groups];
}
