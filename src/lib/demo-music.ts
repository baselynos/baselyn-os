// Music in demo mode: one made-up list of made-up songs by made-up bands (the same pretend band as the demo's Spotify
// bar), some saved (verified with Shazam, or needing a look), one downloading, one waiting, one that didn't download.
// Nothing here is a real song, link or ISRC.
const T = (n: number, title: string, artist: string, album: string, state: string, extra: Record<string, unknown> = {}) => ({
  id: `demo-mu${n}`, url: `https://www.youtube.com/watch?v=demoSong${String(n).padStart(3, "0")}`, query: null, found: "link", videoId: `demoSong${String(n).padStart(3, "0")}`, videoTitle: `${artist} - ${title}`,
  title, artist, album, albumArtist: "", track: n, disc: null, year: "2026", genre: "Indie", state, stage: null, progress: null, error: null,
  file: state === "done" ? `Music/${artist}/${album}/${String(n).padStart(2, "0")} ${title}.mp3` : null, duration: 180 + n * 7, addedBy: "owner", ...extra,
});
const ck = (state: string, reason: string, heard: [string, string] | null, length: number, expected: number | null, exact = false) => ({
  state, reason, by: "shazam", at: "2026-10-03T18:00:00.000Z", exact, heard: heard ? { title: heard[1], artist: heard[0], isrc: null } : null, expected, length, trimmed: length,
});
const TRACKS = [
  T(1, "Signal Check", "The Placeholders", "Sample Season", "done", { check: ck("verified", "Shazam heard this exact recording", ["The Placeholders", "Signal Check"], 187, 187, true) }),
  T(2, "Lorem Lights", "The Placeholders", "Sample Season", "done", { check: ck("verified", "Shazam heard it, and the length is right", ["The Placeholders", "Lorem Lights"], 195, 194) }),
  T(3, "Dummy Data", "The Placeholders", "Sample Season", "done", { check: ck("look", "It's a live version: Shazam heard The Placeholders - Dummy Data (Live)", ["The Placeholders", "Dummy Data (Live)"], 251, 201) }),
  T(4, "Test Pattern", "The Placeholders", "Sample Season", "downloading", { stage: "Downloading", progress: 0.42 }),
  T(5, "Fill Text", "The Placeholders", "Sample Season", "waiting"),
  T(6, "Example Avenue", "Mock Turtle Club", "", "failed", { error: "that video is unavailable" }),
  { ...T(7, "Night Drive (Sample)", "Mock Turtle Club", "", "done"), found: "search", query: "Mock Turtle Club - Night Drive (Sample)", check: ck("unknown", "Shazam didn't know it (the length is right)", null, 229, 229) },
  T(8, "Placeholder Parade", "Mock Turtle Club", "", "done"),
];
export const DEMO_MUSIC_LIST = { id: "demo-mlist1", name: "Road trip mix", folder: "Music", running: true, checking: false, by: "owner", createdAt: "2026-10-01T18:00:00.000Z", updatedAt: "2026-10-03T18:00:00.000Z", tracks: TRACKS };
export const demoMusic = () => {
  const c = (s: string) => TRACKS.filter((t) => t.state === s).length;
  return {
    lists: [{ ...DEMO_MUSIC_LIST, tracks: undefined, total: TRACKS.length, counts: { waiting: c("waiting"), downloading: c("downloading"), done: c("done"), failed: c("failed") },
      checks: { verified: 2, look: 1, unknown: 1, moved: 0, unchecked: 1 } }],
    status: { ytdlp: true, ffmpeg: true, saveTo: "Music", bitrate: 256, maxMinutes: 20, gapSeconds: 8, busy: true, shazam: { ready: true, error: null, replacedFolder: "Replaced songs", gapSeconds: 18, pausedUntil: null } },
  };
};
