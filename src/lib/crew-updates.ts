// Crew → Updates: what the agents posted (their channels' posts, together and newest first). This file is the plain part:
// what to call a post, its first words, and a day's repeats folded into one row. The posts are the channels' own
// (server/channels.ts `updates`): nothing here changes or drops one.
import { firstLine, type ChannelPost } from "./channels.ts";
import { noCodes } from "./last-words.ts";

export type Update = ChannelPost & { channel: string; source: string; /** posted since the owner last looked */ fresh: boolean };
export type Updates = { posts: Update[]; /** where the older ones go on, or null when these are the last */ next: string | null; sources: { id: string; name: string }[];
  /** the first page: what the owner hasn't seen that says it needs them, however old */ needs: Update[];
  /** the first page: the newest place in each channel that has something unread (Mark All Read reaches that far) */ tops: Record<string, number> };

const plain = (s: string, max = 240) => firstLine(noCodes(s), max).replace(/^(?:\p{Extended_Pictographic}|\u200d|\ufe0f|\s)+/u, "").trim();
/** A date at the end of a title says what the row's own time already does ("Bid Watch · 2026-12-29"). */
const DATED = /\s*[·•|,–—-]\s*(\d{4}-\d{2}-\d{2}|(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\w*,?\s+)?(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\w*\.?\s+\d{1,2}(?:,?\s+\d{4})?)\s*$/i;
/** A machine's own time in brackets ("(2026-12-29 08:16 PM UTC-08:00)"): the row has the time. */
const STAMP = /\s*[([]\d{4}-\d{2}-\d{2}[T ,]+\d{1,2}:\d{2}[^)\]]{0,30}[)\]]/g;
const lines = (body: string) => body.split(/\r?\n/).map((raw) => ({ raw: raw.trim(), words: plain(raw) })).filter((l) => l.words);
const heading = (raw: string) => /^#{1,6}\s/.test(raw) || /^\W*\*\*[^*]+\*\*:?$/.test(raw);

export function headline(p: Pick<ChannelPost, "title" | "body">): string {
  const said = p.title?.trim() ? plain(p.title) : lines(p.body)[0]?.words ?? "";
  return said.replace(DATED, "") || said || "An update";
}
/** The first words under the headline: its headings and the line the headline came from left out. */
export function gist(p: Pick<ChannelPost, "title" | "body">, max = 220): string {
  const all = lines(p.body), rest = p.title?.trim() ? all : all.slice(1), told = rest.filter((l) => !heading(l.raw)), use = told.length ? told : rest;
  let out = "";
  for (const l of use) { if (out.length >= max / 2) break; out += `${out ? (/[.!?:]$/.test(out) ? " " : ". ") : ""}${l.words}`; }
  out = out.replace(STAMP, "");
  return out.length > max ? `${out.slice(0, max - 1).replace(/\s+\S*$/, "")}…` : out;
}

/** The post's words without a first heading that only says the headline again (the row says it already). */
export function bodyOf(p: Pick<ChannelPost, "title" | "body">): string {
  const all = p.body.split(/\r?\n/), at = all.findIndex((l) => l.trim());
  if (at < 0 || !heading(all[at].trim())) return p.body;
  const said = plain(all[at]);
  return said.replace(DATED, "") === headline(p) || said === headline(p) ? all.slice(at + 1).join("\n").trimStart() || p.body : p.body;
}

export type UpdateRow = { post: Update; /** the same words from the same agent earlier that day, newest first */ earlier: Update[] };
export type UpdateDay = { day: string; rows: UpdateRow[] };
const dayOf = (at: string | number, tz?: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(at));
/** What a row says (its headline and first words), its amounts left out: a check that finds the same thing an hour later
 *  with a fan at 3,318 instead of 2,862 says the same. None is never the same as some ("0 failed", "3 failed"), and two
 *  that read differently are never one. */
const said = (p: Pick<ChannelPost, "title" | "body">) => `${headline(p)}\n${gist(p)}`.toLowerCase()
  .replace(/\d{1,2}:\d{2}(?::\d{2})?\s*(?:[ap]m\b)?/g, "").replace(/\d[\d,]*(?:\.\d+)?/g, (n) => (Number(n.replace(/,/g, "")) ? "#" : "0"));
/** One list folded: the same words from the same agent in the same place is one row, and every post in it can be read
 *  (one that waits for the owner never goes under one that doesn't). */
export function fold(posts: readonly Update[]): UpdateRow[] {
  const rows: UpdateRow[] = [], by = new Map<string, UpdateRow>();
  for (const post of posts) {
    const key = `${post.by}|${post.channel}|${said(post)}`, had = by.get(key);
    if (had && !post.needsYou === !had.post.needsYou) had.earlier.push(post);
    else { const row = { post, earlier: [] }; by.set(key, row); rows.push(row); }
  }
  return rows;
}
/** Day by day, newest first. A check that says the same thing six times a day is one row. */
export function byDay(posts: readonly Update[], tz?: string): UpdateDay[] {
  const days: { day: string; posts: Update[] }[] = [];
  for (const post of posts) {
    const day = dayOf(post.at, tz);
    if (days.at(-1)?.day !== day) days.push({ day, posts: [] });
    days.at(-1)!.posts.push(post);
  }
  return days.map((x) => ({ day: x.day, rows: fold(x.posts) }));
}
/** "Today", "Yesterday", "Mon, Dec 28" */
export function dayName(at: string, now = Date.now(), tz?: string): string {
  const back = Math.round((Date.parse(dayOf(now, tz)) - Date.parse(dayOf(at, tz))) / 86_400_000);
  return back <= 0 ? "Today" : back === 1 ? "Yesterday" : new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric" }).format(new Date(at));
}
/** What was on the page of what's unread: the posts' places, by channel. */
export function placesOf(posts: readonly Update[]): Record<string, number[]> {
  const at: Record<string, Set<number>> = {};
  for (const p of posts) if (p.fresh) (at[p.channel] ??= new Set()).add(p.seq);
  return Object.fromEntries(Object.entries(at).map(([id, seqs]) => [id, [...seqs]]));
}
/** What an answer brought that waits for the owner: its own list (20 at most), and any more that are on the page. */
export const waitingOn = (r: Pick<Updates, "posts" | "needs">): Update[] => [...r.needs, ...r.posts.filter((p) => p.fresh && p.needsYou && !r.needs.some((n) => n.id === p.id))];
