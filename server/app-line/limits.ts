// Every hard number the phone line holds itself to, in one place. Over a limit the phone gets one plain line at
// once (never a wait that does not end), and the oldest of a thing that is only kept (a transfer, a file reference, a
// list's place) is dropped to make room.

/** The whole JSON answer on the line, including the response and device envelopes, stays within this limit. */
export const BYTES = { answer: 500_000, jotPart: 400_000, inlineText: 300_000, today: 400_000 } as const;
export const answerBytes = (device: string, id: string, r: unknown) =>
  Buffer.byteLength(JSON.stringify({ device, res: { t: "res", id, ok: true, r } }));

/** A slow read made for a phone (a walk of folders, a list read a file at a time): how many may run at once, and
 *  how much one may take before it is stopped. `entries` is how many names one read may look at (which also bounds
 *  what it keeps in memory: one small record a name), `depth` how many folders down, `sidecarBytes` the most read
 *  from one small file beside a picture, and `noteBytes` the most of those small files in one walk. */
export const READS = { atOnce: 4, perDevice: 2, ms: 20_000, entries: 30_000, depth: 6, sidecarBytes: 64 * 1024, noteBytes: 8 * 1024 * 1024 } as const;

/** What one paired phone may have going. Requests are counted over a sliding minute. */
export const DEVICE = { pagesPerMinute: 120, transfers: 96, refs: 1024, cursors: 4, cursorMs: 10 * 60_000, jotDeletesPerHour: 20 } as const;

/** Things kept for the whole phone line, whoever asked. */
export const KEPT = { transfers: 512, refs: 4096, jotKeys: 2000, jotKeyMs: 24 * 3_600_000, deletedJots: 500, deletedJotMs: 30 * 86_400_000 } as const;

/** The shared calendar read (calendar-feed.ts): how fresh, how long a failure is left alone, how long one may take. */
export const CALENDAR = { freshMs: 60_000, coolMs: 60_000, ms: 30_000, events: 2000, soonMs: 3500 } as const;
