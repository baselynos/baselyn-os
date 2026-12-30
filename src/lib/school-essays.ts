// Private drafts, not Canvas records. Shared wire types and truthful status labels.
export const ESSAYS_API = "/os/api/school/essays";
export const ESSAY_TEXT_MAX = 500_000;
export type EssayRevision = { id: string; at: string; title: string; instructions: string; text: string; sha256: string; parent: string | null; originalId: string | null };
export type EssayOriginal = { id: string; name: string; size: number; sha256: string; at: string; ext: string };
export type EssayCheck = {
  score: number; sentences: { text: string; score: number }[]; chars: number; shaky: boolean;
  credits: { used: number | null; left: number | null }; readability: number | null; version: string | null; language: string | null;
  tricks: { zeroWidth: boolean; lookAlike: boolean };
};
export type EssayScan = {
  requestId: string; essayId: string; revisionId: string; revisionSha256: string; inputSha256: string; at: string;
  state: "pending" | "complete" | "inconclusive"; finishedAt: string | null; result: EssayCheck | null; error: string | null;
};
export type EssayDetail = { id: string; revisions: EssayRevision[]; originals: EssayOriginal[]; scans: EssayScan[] };
export type EssayRow = { id: string; title: string; at: string; revisionId: string; revisionCount: number; scan: EssayScan | null };
export type EssayStatus = { on: boolean; credits: number | null; at: string | null; inflight: boolean };
export function essayScanLabel(scan: EssayScan | null | undefined): string {
  return scan?.state === "complete" && typeof scan.result?.score === "number" ? `${scan.result.score}% Human`
    : scan?.state === "pending" ? "Checking — untested" : scan?.state === "inconclusive" ? "Inconclusive — untested" : "Untested";
}
export const essayWords = (text: string) => text.trim().split(/\s+/u).filter(Boolean).length;
export function essayChatPrompt(revision: EssayRevision): string {
  return `Help me discuss or draft this essay in my genuine voice. First review the instructions and ask for missing sources, my own ideas, or a voice sample where needed. Preserve the rubric, citations, facts and meaningful terminology; do not invent sources or experiences. Follow my course's assistance rules. Do not optimize for an AI detector, promise a score, scan anything, or submit schoolwork. Offer a draft or specific suggestions for me to review. I will review your reply in School → Essays and explicitly save any accepted revision; this chat does not save essay revisions automatically.\n\nTitle: ${revision.title}\nSaved revision: ${revision.id}\nSHA-256: ${revision.sha256}\n\nInstructions / rubric / voice notes:\n${revision.instructions || "Not supplied — ask me."}\n\nMy saved draft:\n${revision.text || "No draft yet — ask for my ideas."}`;
}
