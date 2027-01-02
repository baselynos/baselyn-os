// What an artifact is: a page an agent made (a small game, a 3D world, a demo, a wireframe) that opens full screen and
// stays on a shelf. No DOM, no Node: the server, the OS's screen, the phone page and the tests share it.

import { PARTS_MAX, type Kept, type Sent } from "./saver.ts";

/** What it is, in the owner's words. The order is the one they're listed in. */
export const KINDS = { game: "Game", world: "3D World", demo: "Demo", wireframe: "Wireframe", page: "Page" } as const;
export type Kind = keyof typeof KINDS;
export const kindOf = (v: unknown): Kind | null => (typeof v === "string" && Object.hasOwn(KINDS, v) ? (v as Kind) : null);

export const ID = /^a-[0-9a-f]{8}$/;
/** The biggest page kept, in bytes: the most the phone app draws. */
export const HTML_MAX = 2_000_000;
/** How much a page may save about itself (its localStorage as JSON), in characters: one message from the phone. */
export const SAVED_MAX = 19_000;
/** How many versions of one artifact are kept, the newest ones. */
export const VERSIONS = 10;

export type Version = { n: number; at: string; by: string; size: number; /** it has a picture of its own */ picture: boolean };
export type Item = {
  id: string; title: string; /** one line: what it's for */ about: string; kind: Kind;
  /** the OS project it belongs to, by its id and its name then */ project: { id: string; name: string } | null;
  by: string; madeAt: string; updatedAt: string;
  /** the version that opens */ version: number; versions: Version[];
  pinned: boolean; away: boolean;
  /** when a page last saved something about itself, else null */ savedAt: string | null;
  /** how often it was saved or started over: a screen that knows fewer is behind */ saves: number; /** how often it was started over */ starts: number;
};
export type Saved = Record<string, string>;

/** What a page saved, or null when it isn't that: words by name, all of it no longer than SAVED_MAX. */
export function cleanSaved(v: unknown): Saved | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const all = Object.entries(v);
  if (all.length > 500 || all.some(([, x]) => typeof x !== "string")) return null;
  const out: Saved = Object.fromEntries(all) as Saved;
  return JSON.stringify(out).length <= SAVED_MAX ? out : null;
}

/** What a screen sent: the parts of it the store may not have yet, in their order (saver.ts). Null when it isn't that. */
export function cleanSent(v: unknown): Sent | null {
  const rec = (x: unknown) => (x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : {});
  const count = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0;
  const { screen, parts } = rec(v);
  if (typeof screen !== "string" || !/^[\w-]{6,40}$/.test(screen) || !Array.isArray(parts) || !parts.length || parts.length > PARTS_MAX) return null;
  const out: Sent["parts"] = [];
  for (const { n, start, set: words, gone } of parts.map(rec)) {
    const set = cleanSaved(words);
    if (!set || !count(start) || !count(n) || n <= (out.at(-1)?.n ?? 0) || !Array.isArray(gone) || gone.length > 500 || !gone.every((k) => typeof k === "string")) return null;
    out.push({ n, start, set, gone });
  }
  return { screen, parts: out };
}
/** What the store kept for one, read back. */
export function cleanKept(v: unknown): Kept {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  return { saved: cleanSaved(o.saved) ?? {}, heard: Array.isArray(o.heard) ? o.heard.filter((h): h is Kept["heard"][number] => Array.isArray(h) && typeof h[0] === "string" && Number.isSafeInteger(h[1]) && Number.isSafeInteger(h[2])) : [] };
}

export const current = (a: Pick<Item, "version" | "versions">): Version => a.versions.find((v) => v.n === a.version) ?? a.versions[0];
/** The shelf's order: pinned first, then the newest. */
export const inOrder = <T extends Pick<Item, "pinned" | "updatedAt">>(all: readonly T[]): T[] =>
  [...all].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt));
export const linkTo = (id: string) => `/?artifact=${id}`;
