// AI check (Winston AI): what a score means, and what it reads. Pure: no DOM, no React, so the editor's matching code
// (src/office/doc/aicheck-text.ts) and the tests import it too.
export type AiCheck = {
  score: number; sentences: { text: string; score: number }[]; chars: number; shaky: boolean;
  credits: { used: number | null; left: number | null }; readability: number | null; version: string | null; language: string | null;
  tricks: { zeroWidth: boolean; lookAlike: boolean };
};
export const AI_TEXT_MIN = 300, AI_TEXT_MAX = 150_000; // Winston's own limits
/** Kinds of file AI check reads from a folder (server/office-aicheck.ts FILE_KINDS). */
export const aiReadable = (name: string) => /\.(docx|md|markdown|txt)$/i.test(name);

/** A human score (0–100) → how it reads: under 50 as written by AI, 50–74 mixed, 75 up as a person's. */
export type Band = "ai" | "mixed" | "human";
export const band = (score: number): Band => (score < 50 ? "ai" : score < 75 ? "mixed" : "human");
export const VERDICT: Record<Band, string> = { ai: "Reads as written by AI.", mixed: "Mixed: parts read as written by AI.", human: "Reads as written by a person." };
