// The Market's words and pictures: the catalog's own "shop" part, read leniently. It adds
// to what the page shows: a line, a few plain words, which pictures go with what, and what's picked for the front. Nothing
// here can grant an install. A bad price keeps the entry off the shelf. A picture that isn't right is
// left out, never an error: a catalog with no shop at all is the same Market with drawn covers.
// A picture is fetched at the shop's pinned commit, has to match its SHA-256 and be a real WebP, and is then kept in the
// OS's data folder under that SHA-256, so each one is asked for once. The page only ever gets it from this OS.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type ShopKind = "skin" | "addon" | "setup";
type Picture = { path: string; sha256: string; label: string; tall: boolean };
type Item<P = Picture> = {
  line: string; about: string; can: string[]; icon: string; pictures: P[];
  cover?: { big?: P; small?: P }; wide?: P; price: number;
  /** the day it went on the shelf ("" = the catalog doesn't say) */
  added: string;
};
/** What the catalog says, kept to what this file understands. */
export type Shop = { commit: string; items: Record<string, Item>; picks: string[]; send: string };
/** What the page gets: no path, pin or checksum, and a picture's address on this OS. */
export type ShopView = {
  items: Record<string, Item<{ src: string; label: string; tall: boolean }>>;
  picks: string[];
  /** where a person sends in something they made, on the maker's own website ("" = this catalog doesn't take any) */
  send: string;
};

const KEY = /^(skin|addon|setup):([a-z][a-z0-9-]{0,39})$/;
const PATH = /^pictures\/[a-z0-9-]{1,60}\/[a-z0-9-]{1,60}\.webp$/;
const MAX_PICTURES = 6, MAX_ITEMS = 600, MAX_PICKS = 8;
export const MAX_PICTURE_BYTES = 400_000;
const KEEP_FILES = 400, KEEP_BYTES = 60_000_000;

const object = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
/** One line of a person's words: no line breaks or hidden letters, and no longer than it has room for. */
const words = (v: unknown, most: number) => (typeof v === "string" ? [...v.replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, " ").trim()].slice(0, most).join("") : "");

export const NO_SHOP: Shop = { commit: "", items: {}, picks: [], send: "" };

/** An old list with no prices is free. Never turn a bad price into a free download. */
export function shopPrice(raw: unknown, key: string): number | null {
  const price = object(object(object(raw)?.items)?.[key])?.price;
  return price === undefined ? 0 : typeof price === "number" && Number.isInteger(price) && price >= 0 && price <= 50_000 ? price : null;
}

/** `has` says whether the catalog really lists that thing: words about something that isn't there are dropped. */
export function parseShop(raw: unknown, has: (kind: ShopKind, id: string) => boolean): Shop {
  const o = object(raw);
  if (!o) return NO_SHOP;
  const commit = typeof o.commit === "string" && /^[0-9a-f]{40}$/.test(o.commit) ? o.commit : "";
  const known = (key: unknown): key is string => { const m = typeof key === "string" ? KEY.exec(key) : null; return !!m && shopPrice(o, m[0]) !== null && has(m[1] as ShopKind, m[2]); };
  const items: Shop["items"] = {};
  const read = (p: unknown): Picture | undefined => {
    const q = object(p);
    if (!commit || !q || typeof q.path !== "string" || !PATH.test(q.path) || typeof q.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(q.sha256)) return;
    return { path: q.path, sha256: q.sha256, label: words(q.label, 40), tall: q.tall === true };
  };
  let count = 0;
  for (const [key, value] of Object.entries(object(o.items) ?? {})) {
    const v = object(value);
    if (!v || !known(key)) continue;
    if (++count > MAX_ITEMS) break;
    const cover = object(v.cover), big = read(cover?.big), small = read(cover?.small);
    const pictures = (Array.isArray(v.pictures) ? v.pictures : []).slice(0, MAX_PICTURES).flatMap((p) => read(p) ?? []);
    items[key] = {
      price: shopPrice(o, key)!, added: typeof v.added === "string" && /^\d{4}-\d\d-\d\d$/.test(v.added) ? v.added : "", cover: big || small ? { big, small } : undefined, wide: read(v.wide),
      line: words(v.line, 160), about: words(v.about, 400), icon: typeof v.icon === "string" && /^[a-z]{1,20}$/.test(v.icon) ? v.icon : "",
      can: (Array.isArray(v.can) ? v.can : []).map((c) => words(c, 120)).filter(Boolean).slice(0, 8), pictures,
    };
  }
  let send = "";
  try { const u = new URL(String(o.send ?? "")); if (u.protocol === "https:" && u.hostname === "baselynos.app" && !u.username && !u.port) send = u.href; } catch {}
  return { commit, items, picks: [...new Set((Array.isArray(o.picks) ? o.picks : []).filter(known))].slice(0, MAX_PICKS), send };
}

export function shopView(shop: Shop): ShopView {
  return {
    picks: shop.picks, send: shop.send,
    items: Object.fromEntries(Object.entries(shop.items).map(([key, { pictures, cover, wide, ...rest }]) => {
      const [kind, id] = key.split(":");
      // (the address changes with the picture, so a browser can keep one for good)
      const view = (p: Picture, n: string | number) => ({ src: `/os/api/catalog/picture/${kind}/${id}/${n}?v=${p.sha256.slice(0, 12)}`, label: p.label, tall: p.tall });
      return [key, { ...rest, pictures: pictures.map(view), wide: wide && view(wide, "wide"),
        cover: cover && { big: cover.big && view(cover.big, "big"), small: cover.small && view(cover.small, "small") } }];
    })),
  };
}

const isWebp = (b: Buffer) => b.length > 16 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP";
const matches = (b: Buffer, sha256: string) => b.length <= MAX_PICTURE_BYTES && isWebp(b) && createHash("sha256").update(b).digest("hex") === sha256;
const coming = new Map<string, Promise<Buffer>>();

/** Out with the ones nobody has looked at for the longest, once there are too many. */
function makeRoom(dir: string): void {
  const all = readdirSync(dir).filter((f) => /^[0-9a-f]{64}\.webp$/.test(f)).map((f) => { const s = statSync(join(dir, f)); return { f, at: s.mtimeMs, size: s.size }; }).sort((a, b) => b.at - a.at);
  let bytes = 0;
  all.forEach((x, i) => { bytes += x.size; if (i >= KEEP_FILES || bytes > KEEP_BYTES) rmSync(join(dir, x.f), { force: true }); });
}

/** One picture, from `dir` or else through `get` (its path and the commit it's pinned to). Null: there's no such picture.
 *  Throws when it can't be had or isn't the one the catalog names. */
export async function picture(shop: Shop, kind: string, id: string, n: string, dir: string, get: (path: string, max: number, commit: string) => Promise<Buffer>): Promise<Buffer | null> {
  const item = Object.hasOwn(shop.items, `${kind}:${id}`) ? shop.items[`${kind}:${id}`] : null;
  const p = n === "wide" ? item?.wide : n === "big" || n === "small" ? item?.cover?.[n] : /^\d$/.test(n) ? item?.pictures[Number(n)] : undefined;
  if (!p) return null;
  const file = join(dir, `${p.sha256}.webp`);
  try {
    const kept = readFileSync(file);
    if (matches(kept, p.sha256)) { const now = new Date(); try { utimesSync(file, now, now); } catch {} return kept; }
  } catch {}
  const already = coming.get(p.sha256);
  if (already) return already;
  const work = (async () => {
    const bytes = await get(p.path, MAX_PICTURE_BYTES, shop.commit);
    if (!matches(bytes, p.sha256)) throw new Error("The picture isn't the one the catalog names.");
    try { // (a full disk only means it's asked for again next time)
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
      const part = `${file}.${randomBytes(6).toString("hex")}.part`;
      writeFileSync(part, bytes, { mode: 0o600 });
      renameSync(part, file);
      makeRoom(dir);
    } catch {}
    return bytes;
  })();
  coming.set(p.sha256, work);
  try { return await work; } finally { coming.delete(p.sha256); }
}
