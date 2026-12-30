import type { ProjectSource } from "../../server/project-source.ts";
import type { Author } from "./project-collab.ts";
export type CheckState = "" | "pass" | "fail";
export type CheckItem = {
  id: string; group: string; title: string; doText?: string; seeText?: string; mustPass?: boolean; optional?: boolean;
  state: CheckState; note: string; updatedAt: string | null; updatedBy: string | null;
};
export type CheckRun = {
  id: string; project: string; title: string; build: string; summary: string; notes: string[];
  status: "open" | "archived"; createdBy: string; createdAt: string; updatedBy: string; updatedAt: string; items: CheckItem[];
  /** Who first sent it and who last revised it, with the AI they reported (src/lib/project-collab.ts Author). Absent on
   *  a checklist from before this was recorded. */
  author?: Author; changed?: Author; priorSource?: ProjectSource;
};

export const CHECK_NOTE_MAX = 2_000;

export function summarizeCheckRun(run: CheckRun) {
  const counts = { total: run.items.length, passed: 0, failed: 0, left: 0, mustPassTotal: 0, mustPassLeft: 0 };
  for (const item of run.items) {
    if (item.state === "pass") counts.passed++;
    else if (item.state === "fail") counts.failed++;
    else counts.left++;
    if (item.mustPass) {
      counts.mustPassTotal++;
      if (item.state !== "pass") counts.mustPassLeft++;
    }
  }
  return counts;
}

export type CheckStatus = CheckRun["status"] | "all";
export type CheckList = {
  counts: { total: number; open: number; archived: number };
  runs: (CheckRun & { counts: ReturnType<typeof summarizeCheckRun> })[];
};

export function formatCheckSummary(run: CheckRun) {
  const { total, passed, failed, left, mustPassLeft, mustPassTotal } = summarizeCheckRun(run);
  const lines = [run.title];
  if (run.build && run.build !== run.title) lines.push(run.build);
  lines.push(`${passed}/${total} passed · ${failed} failed · ${left} left`);
  if (mustPassTotal) lines.push(`${mustPassLeft}/${mustPassTotal} must-pass checks still need a pass`);
  if (run.summary) lines.push("", "What changed", run.summary);
  if (run.notes.length) lines.push("", "Notes", ...run.notes.map((note) => `- ${note}`));
  const states = [["pass", "Pass", passed], ["fail", "Fail", failed], ["", "Left", left]] as const;
  for (const [state, label, count] of states) {
    lines.push("", `${label} (${count})`);
    for (const item of run.items.filter((item) => item.state === state)) {
      const tag = item.mustPass ? " (Must pass)" : item.optional ? " (Optional)" : "";
      lines.push(`- ${item.group} — ${item.title}${tag}`);
      if (item.note) lines.push(`  ${item.note.replaceAll("\n", "\n  ")}`);
    }
  }
  return lines.join("\n");
}
