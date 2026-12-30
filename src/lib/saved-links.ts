// Crew → Saved: the links somebody kept (Content's ideas), as a wall of pictures. This file is the plain part of it: which
// ideas are links to look at, which app each came from, and what to call it. Nothing here changes an idea.
import type { Idea } from "./api.ts";
import { shelfOf } from "./ideas.ts";

const APPS = [
  ["Instagram", /(^|\.)(instagram\.com|instagr\.am)$/], ["X", /(^|\.)(x\.com|twitter\.com)$/], ["TikTok", /(^|\.)tiktok\.com$/],
  ["YouTube", /(^|\.)(youtube\.com|youtu\.be)$/], ["Threads", /(^|\.)threads\.(com|net)$/], ["Facebook", /(^|\.)(facebook\.com|fb\.watch)$/],
  ["Pinterest", /(^|\.)(pinterest\.com|pin\.it)$/], ["Reddit", /(^|\.)reddit\.com$/],
] as const;
export type SavedApp = (typeof APPS)[number][0] | "Other";
const hostOf = (url: string) => { try { return new URL(url).hostname.toLowerCase(); } catch { return ""; } };
export const appOf = (url: string): SavedApp => { const host = hostOf(url); return APPS.find(([, re]) => re.test(host))?.[0] ?? "Other"; };

/** The links to show, newest first. Words to read out and clips to film have pages of their own, and a link to this OS
 *  (`here`, its host) is no inspiration. */
export const savedLinks = (ideas: readonly Idea[], here = ""): Idea[] => ideas
  .filter((i) => /^https?:/i.test(i.url) && hostOf(i.url) !== here && !["film", "script"].includes(shelfOf(i)))
  .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

/** The apps there's something from, in a fixed order, Other last. */
export const appsIn = (items: readonly Idea[]): SavedApp[] => {
  const got = new Set(items.map((i) => appOf(i.url)));
  return [...APPS.map(([name]) => name), "Other" as const].filter((name) => got.has(name));
};

// Instagram, Threads and TikTok put who and what in one title: `Ana on Instagram: "The first line. The rest…"`
const POST = /^(.{1,80}?)\s+on\s+(?:Instagram|Threads|TikTok|X)\s*:\s*["“]?([\s\S]+?)["”]?$/;
const PROFILE = /^(.{1,80}?)\s*(?:\(@[\w.]+\))?\s*(?:on\s+(?:Instagram|Threads|TikTok|X)|[•·]\s*Instagram photos and videos)$/;
const short = (line: string) => (line.length <= 110 ? line : `${line.slice(0, 108).replace(/\s+\S*$/, "")}…`);
const line = (words: string) => words.trim().split(/\n/)[0].replace(/\s+/g, " ").trim();
/** A caption's first sentence: the rest of it is hashtags and "comment for the link". */
const opening = (caption: string) => { const l = line(caption); return short(/^(.{12,}?[.!?])(?=\s|$)/.exec(l)?.[1] ?? l); };
const own = (i: Idea) => (i.title && i.title !== i.url ? i.title : "");

/** What to call it. An agent that saved it named it on purpose; a pasted one has only what the app calls it. */
export function savedName(i: Idea): string {
  const page = i.preview && !i.preview.error && i.preview.title !== i.url ? i.preview.title : "", name = (i.createdBy !== "bruce" && own(i)) || page || own(i);
  const caption = POST.exec(name)?.[2];
  return (caption ? opening(caption) : short(line(name))) || hostOf(i.url).replace(/^www\./, "") || i.url;
}
/** Who made it, as far as the app says. */
export function savedBy(i: Idea): string {
  if (i.preview?.author) return i.preview.author;
  const page = i.preview?.title ?? "", handle = /\blikes?,.*?\s-\s([\w.]{2,40}) on\b/.exec(i.preview?.description ?? "")?.[1];
  return handle ?? POST.exec(page)?.[1] ?? PROFILE.exec(page)?.[1] ?? "";
}
/** "Instagram · speedy_devv · 13K likes" */
export function savedLine(i: Idea): string {
  const app = appOf(i.url), likes = /^([\d.,]+[KM]?) likes?\b/.exec(i.preview?.description ?? "")?.[1];
  return [app === "Other" ? hostOf(i.url).replace(/^www\./, "") : app, savedBy(i), likes && `${likes} likes`].filter(Boolean).join(" · ");
}

/** The links in what was pasted. One without its https:// (instagram.com/reel/…) still counts. */
export function linksIn(text: string): string[] {
  const found = text.match(/https?:\/\/[^\s<>"'`]+|(?:^|(?<=\s))(?:[\w-]+\.)+[a-z]{2,}\/[^\s<>"'`]+/gi) ?? [];
  return [...new Set(found.map((u) => (/^https?:/i.test(u) ? u : `https://${u}`)))];
}
