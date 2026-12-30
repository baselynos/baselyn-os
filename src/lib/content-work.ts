// What counts as work in a video or an Instagram post besides its files: the words and plans in its own fields. The
// server won't delete one that has any (server/content.ts, server/instagram.ts), and its page offers Archive instead.
const filled = (v: unknown): boolean =>
  typeof v === "string" ? !!v.trim() : Array.isArray(v) ? v.some(filled) : !!v && typeof v === "object" ? Object.values(v).some(filled) : false;

/** Anything on a video's Details: its brief, sources, titles, description, tags, dates, next step, blocker… */
export const videoHasWords = (p: { nextAction: string; blocker: string; waitingOn: string; fields: object }) =>
  [p.nextAction, p.blocker, p.waitingOn, p.fields].some(filled);

/** A post's caption, its growth details (not who set them) or the link of the one that went up. */
export const postHasWords = (p: { caption: string; postedUrl: string | null; details?: { by?: object } }) =>
  filled(p.caption) || filled(p.postedUrl) || filled({ ...p.details, by: null });
