// Music's pure half (server/music.ts does the work): a CSV of songs into rows, a YouTube link out of a cell, and
// "Artist - Song (Official Video)" into its parts. No Node APIs beyond the parsers, so the tests call it directly.
import * as P from "./youtube-parse.ts";
import { parseCsv } from "../src/lib/notion-md.ts";

type Rec = Record<string, any>;
/** A link to one YouTube video in a cell (a bare link, or one inside other words), or null. */
export function linkOf(v: unknown): { url: string; id: string } | null {
  const s = String(v ?? "").trim();
  if (!/youtu\.?be|youtube\.com/i.test(s)) return null;
  const u = P.parseVideoUrl(s.match(/https?:\/\/\S+/)?.[0] ?? s);
  return "error" in u ? null : { url: u.url, id: u.id };
}

// ── CSV ──────────────────────────────────────────────────
// Headers are matched loosely ("Song", "Track Name", "YouTube link", "Track #"…); with none it's guessed per row: a
// YouTube link anywhere, then the first text as the song and the second as the artist.
const HEADS: [string, RegExp][] = [
  ["url", /^(url|link|youtube( link| url)?|yt( link)?|video( link| url)?|source)$/],
  ["albumArtist", /^album ?artist$/],
  ["title", /^(title|song|song (title|name)|track ?name|name)$/],
  ["artist", /^(artist|artists|artist ?names?|singer|band|performer|by)$/],
  ["album", /^(album|record|album ?name)$/],
  ["track", /^(track|track ?(no|number|num|#)|#|no|number)$/],
  ["disc", /^(disc|disc ?(no|number|#)|cd)$/],
  ["year", /^(year|date|release( year| date)?)$/],
  ["genre", /^(genre|style)$/],
  // a Spotify export's codes: kept so the Shazam check can name the exact recording (server/music-check.ts)
  ["isrc", /^isrc$/],
  ["spotifyId", /^(spotify ?(id|track id|uri)|track ?(id|uri))$/],
  ["spotifyLink", /^spotify ?(link|url)$/],
];
export function rowsFromCsv(csv: string): Rec[] {
  const rows = parseCsv(String(csv ?? "")).map((r) => r.map((c) => c.trim())).filter((r) => r.some(Boolean));
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.toLowerCase().replace(/[^a-z0-9# ]/g, "").replace(/\s+/g, " ").trim());
  const cols = head.map((h) => HEADS.find(([, re]) => re.test(h))?.[0] ?? null);
  if (cols.filter(Boolean).length >= 1 && !rows[0].some((c) => linkOf(c))) {
    return rows.slice(1).map((r) => {
      const o: Rec = {};
      cols.forEach((k, i) => { if (k && r[i] && !(k in o)) o[k] = r[i]; });
      if (!o.url) { const l = r.find((c) => linkOf(c)); if (l) o.url = l; }
      return o;
    });
  }
  return rows.map((r) => {
    const l = r.find((c) => linkOf(c)), rest = r.filter((c) => c && c !== l);
    return { url: l, title: rest[0] ?? "", artist: rest[1] ?? "" };
  });
}

/** "Artist - Song (Official Video)" → { artist, title }; just the song when there's no dash. */
export function splitTitle(raw: string) {
  const clean = raw.replace(/\s*[([](official( music| lyric)? video|official audio|audio|lyrics?|lyric video|visuali[sz]er|hd|hq|4k|explicit|clean|remastered( \d{4})?)[)\]]/gi, "").replace(/\s*\|.*$/, "").trim();
  const m = clean.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  return m ? { artist: m[1].trim(), title: m[2].trim() } : { artist: "", title: clean };
}


/** A Spotify track id from an id, a spotify:track: URI or an open.spotify.com link, or null. */
export function spotifyIdOf(v: unknown): string | null {
  const s = String(v ?? "").trim();
  const m = s.match(/(?:spotify:track:|open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/)([A-Za-z0-9]{22})/) ?? s.match(/^([A-Za-z0-9]{22})$/);
  return m ? m[1] : null;
}
/** Artist and title as one key that ignores case, accents and punctuation (but not words in brackets: "Song (Live)" isn't "Song"). */
export function looseKey(artist: string, title: string) {
  const k = (x: string) => x.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return `${k(artist)}|${k(title)}`;
}
