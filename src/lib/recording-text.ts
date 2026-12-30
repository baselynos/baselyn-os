import type { Recording, Segment } from "../../server/app-line/protocol/messages.ts";

export function audioTime(seconds: number) {
  const n = Math.max(0, Math.floor(seconds));
  return [Math.floor(n / 3600) || undefined, Math.floor(n / 60) % 60, n % 60]
    .filter((part) => part !== undefined).map((part, i) => String(part).padStart(i ? 2 : 1, "0")).join(":");
}

type Part = Recording["parts"][number];
const kind = { "in-person": "In person", "phone-call": "Phone call", "computer-call": "Computer call" };
export const partLabel = (part: Part) => part.app ? `${kind[part.kind]} (${part.app})` : kind[part.kind];
export function gapLabel(gap: NonNullable<Part["gap"]>) {
  const reason = { call: "Phone call", "other-app": "Another app", paused: "Paused", unknown: "Recording interrupted" }[gap.why];
  const seconds = Math.round(gap.to - gap.from), minutes = Math.floor(seconds / 60), rest = seconds % 60;
  const length = [minutes ? `${minutes} min` : "", rest || !minutes ? `${rest} sec` : ""].filter(Boolean).join(" ");
  return `${reason}, ${length}, not recorded`;
}

type TranscriptRow = { at: number; mark: boolean } & ({ speaker: string; text: string } | { gap: string } | { marker: true });
export function transcriptRows(recording: Recording, segments: Segment[]): TranscriptRow[] {
  const names = new Map(recording.speakers.map((speaker, i) => [speaker.id, speaker.label || (speaker.kind === "you" ? "You" : `Speaker ${i + 1}`)]));
  const gaps = recording.parts.flatMap(({ offset, gap }): TranscriptRow[] => gap && offset !== undefined
    ? [{ at: offset, gap: gapLabel(gap), mark: false }] : []);
  const markers = recording.marks.filter((at) => !segments.some((s) => at >= s.t0 && at < s.t1))
    .map((at) => ({ at, marker: true as const, mark: true }));
  return [...gaps, ...markers, ...segments.map((s) => ({ at: s.t0, speaker: names.get(s.speaker) ?? "Speaker", text: s.text, mark: s.marked }))]
    .sort((a, b) => a.at - b.at);
}

/** How long the recordings page waits before looking at a recording again, or null when there's nothing to wait for.
 *  On its way: every 2 s (5 s while the transcript is made, which can take minutes). Failed with the OS's own try
 *  planned: a second after `retryAt` (2 s at the soonest), every 30 s until then, and every 10 s once it's due, so a
 *  recording the OS has since finished doesn't keep saying it failed. */
export function nextLook(recording: Pick<Recording, "state" | "retryAt">, now: number): number | null {
  if (recording.state === "recording" || recording.state === "uploading") return 2_000;
  if (recording.state === "working") return 5_000;
  if (recording.state !== "failed" || !recording.retryAt) return null;
  const due = Date.parse(recording.retryAt) - now;
  if (Number.isNaN(due)) return 30_000;
  if (due <= 0) return 10_000;
  return Math.min(30_000, Math.max(2_000, due + 1_000));
}

/** A look at a recording's page that failed (a restart, a dropped connection). With a page already shown (`last`, the
 *  recording as last seen): keep it and look again when it would have, quietly. With nothing shown yet, or nothing to
 *  wait for: null, and the page says it couldn't load. */
export function lookAfterError(last: Pick<Recording, "state" | "retryAt"> | null, now: number): number | null {
  return last ? nextLook(last, now) : null;
}
