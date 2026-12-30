// One name for everything the OS makes, and for an upload when the owner asks for it: the NAS's own filing rule
// (the owner/AGENTS.md), YYYY-MM-DD_<what>__<who>.<ext>, e.g. 2026-10-17_pumpkin-patch-flyer-1024x1536__studio.png.
// The day is the owner's (jot.timezone), not the server's clock zone. Agents name what they save the same way.
// Pure: the server, the browser and the tests share it.
import { partsIn } from "./when.ts";

const z2 = (n: number) => String(n).padStart(2, "0");
/** The owner's calendar day, YYYY-MM-DD. */
export const fileDay = (t: number | Date = Date.now(), tz = "America/Los_Angeles") => { const p = partsIn(new Date(t), tz); return `${p.y}-${z2(p.m)}-${z2(p.d)}`; };
/** Words → lowercase-with-dashes, accents dropped, at most `max` characters. */
export const fileSlug = (s: string, max = 60) =>
  s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, max).replace(/-+$/, "");
/** The standard name. `what` is slugged here (an already-slugged one passes through); `who` is the maker: studio,
 *  motion, voice, songs, video, an agent, or the owner for an upload. */
export function standardName(what: string, who: string, ext: string, day = fileDay()) {
  const e = ext.replace(/^\.+/, "").toLowerCase();
  return `${day}_${fileSlug(what) || "file"}__${fileSlug(who, 24) || "os"}${e ? `.${e}` : ""}`;
}
/** Already in the standard form (so an upload that is isn't renamed twice). */
export const isStandardName = (name: string) => /^\d{4}-\d{2}-\d{2}_[a-z0-9-]+__[a-z0-9-]+(\.[a-z0-9]+)?$/.test(name);
