// Music's album details (server/music.ts applies them): for each saved song, the album it's on as Spotify has it (the
// album the owner sees in Spotify: its name, its artist, the track and disc number, the year, the artist's genre, the
// cover), so her player (Kira's iPod Classic on Rockbox, 2026-11-03) lists every album whole, in order, with its art.
//   Spotify by the song's Spotify id: exact. One track a call and its first artist's genre (once per artist): Spotify
//   took the batch lookups away from apps in development mode in February 2026. Without a market, nothing is relinked.
//   Deezer, for a song with no Spotify id: by artist and title, the album on her list preferred; marked to check
//   (Deezer's album for an ISRC was a single or a compilation for a third of her songs, 2026-11-03).
// Nothing is written here: the details wait on the song until she applies them.
import * as spotify from "./spotify.ts";
import { deezer } from "./music-check.ts";
import { sameArtist, sameTitle, versionOf } from "./music-match.ts";

export type Details = {
  title: string; artist: string; album: string; albumArtist: string; track: number | null; trackOf: number | null; disc: number | null;
  year: string; genre: string; cover: string | null; source: "spotify" | "deezer"; sure: boolean; at: string;
};
type Want = { id: string; title: string; artist: string; album: string; isrc: string | null; spotifyId: string | null };
type Rec = Record<string, any>;

// "latin hip hop" → "Latin Hip Hop"
const titleCase = (s: string) => s.replace(/\b\p{L}/gu, (c) => c.toUpperCase());
const yearOf = (d: unknown) => String(d ?? "").match(/^(\d{4})/)?.[1] ?? "";
const biggest = (imgs: Rec[] | undefined) => (imgs ?? []).slice().sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0]?.url ?? null;

const genreOf = new Map<string, string>(); // Spotify artist id → genre (while the server runs)

/** Details for one song by its Spotify id (null: Spotify has no such track). Throws SlowDown when Spotify says wait. */
async function fromSpotify(s: Want): Promise<Details | null> {
  const t = await spotify.trackById(s.spotifyId!);
  if (!t?.album) return null;
  const artistId = t.artists?.[0]?.id;
  if (artistId && !genreOf.has(artistId)) { const a = await spotify.artistById(artistId); genreOf.set(artistId, titleCase(String(a?.genres?.[0] ?? ""))); }
  return {
    title: String(t.name ?? s.title), artist: (t.artists ?? []).map((a: Rec) => a.name).filter(Boolean).join(", ") || s.artist,
    album: String(t.album.name ?? ""), albumArtist: (t.album.artists ?? []).map((a: Rec) => a.name).filter(Boolean).join(", "),
    track: Number(t.track_number) || null, trackOf: Number(t.album.total_tracks) || null, disc: Number(t.disc_number) || null,
    year: yearOf(t.album.release_date), genre: genreOf.get(artistId) ?? "", cover: biggest(t.album.images),
    // Spotify answering with another track (relinked to another release) is marked to check
    source: "spotify", sure: t.id === s.spotifyId, at: new Date().toISOString(),
  };
}

/** Details from Deezer for one song with no Spotify id: its search, the album on her list preferred. */
async function fromDeezer(s: Want): Promise<Details | null> {
  if (!s.title || !s.artist) return null;
  // a plain search, the results held to the same title and artist (Deezer's artist:"…" track:"…" form answered nothing
  // on 2026-11-03)
  const found = ((await deezer(`/search?limit=25&q=${encodeURIComponent(`${s.artist} ${s.title}`)}`, { strict: true }))?.data ?? []) as Rec[];
  const fits = found.filter((x) => sameTitle(x.title, s.title) && sameArtist(x.artist?.name, s.artist) && !versionOf(x.title, s.title));
  const hit = (s.album ? fits.find((x) => sameTitle(x.album?.title, s.album)) : null) ?? fits[0];
  if (!hit?.id) return null;
  const t = await deezer(`/track/${hit.id}`, { strict: true });
  const a = t?.album?.id ? await deezer(`/album/${t.album.id}`, { strict: true }) : null;
  if (!t || !a) return null;
  return {
    title: String(t.title ?? s.title), artist: (t.contributors ?? []).map((c: Rec) => c.name).filter(Boolean).join(", ") || String(t.artist?.name ?? s.artist),
    album: String(a.title ?? ""), albumArtist: String(a.artist?.name ?? ""), track: Number(t.track_position) || null, trackOf: Number(a.nb_tracks) || null,
    disc: Number(t.disk_number) || null, year: yearOf(a.release_date), genre: String(a.genres?.data?.[0]?.name ?? ""), cover: a.cover_xl ?? a.cover_big ?? null,
    source: "deezer", sure: false, at: new Date().toISOString(),
  };
}

/** Details for one song: Spotify by its Spotify id when Spotify is reachable, else Deezer. null: nobody has it.
 *  Throws (SlowDown, or a lookup that couldn't be made) when it should be tried again later. */
export async function lookupOne(s: Want): Promise<Details | null> {
  if (s.spotifyId && /^[A-Za-z0-9]{22}$/.test(s.spotifyId) && spotify.catalogReady()) {
    // a 400 is about this id (Deezer is asked instead); signing in, slowing down or Spotify being down throws
    const d = await fromSpotify(s).catch((e) => { if (e instanceof spotify.SpotifyError && e.code === 400) return null; throw e; });
    if (d) return d;
  }
  return fromDeezer(s);
}
export { SlowDown } from "./spotify.ts";
export const spotifyReady = () => spotify.catalogReady();
