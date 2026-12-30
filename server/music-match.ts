// Music's matching rules (server/music.ts, server/music-check.ts), pure so they can be tested on their own:
//   rankCandidates  which of YouTube's search results to try for a song, best first (official audio, the right length,
//                   not live, a cover or a remix)
//   judge           what Shazam heard plus the song's length → Verified, Needs a look, or Shazam didn't know it
// Names are compared loosely (accents, "feat.", brackets and punctuation don't count, any script works); a version is
// only "wrong" when the word (live, remix, sped up…) is in what we got and not in the song on the list.

// seconds either way from the song's real length: on Kira's own downloads (2026-11-02) the record's uploads came within
// 5 s of Spotify's length, and music videos with an intro 16 s or more past it
const TOLERANCE = 6;

// what a bracket can hold without making it another recording: a feature, a release note, how the upload was made
const NOTE = /^\s*(feat|ft|featuring|with|prod|from|remaster|remastered|\d{4} remaster|radio edit|single version|album version|original( mix| version)?|bonus track|explicit|clean|official|lyrics?|lyric video|letra|audio|video|music video|video oficial|audio oficial|oficial|visuali[sz]er|hd|hq|4k|mv)\b/iu;
/** Lowercase letters and digits of any script, accents off; "(feat. …)", "[Official Video]" and other release notes in
 *  brackets, and everything from a bare "feat." on, dropped. Other brackets stay: "Song (Part 2)" isn't "Song (Part 1)". */
export function norm(s: string | null | undefined) {
  return String(s ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/\((.*?)\)|\[(.*?)\]/g, (_m, a, b) => (NOTE.test(a ?? b ?? "") ? " " : ` ${a ?? b} `))
    .replace(/\s(feat|ft|featuring|prod)\b\.?.*$/u, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}
const words = (s: string) => norm(s).split(" ").filter((w) => w.length > 1);

// words a release adds to a title that don't make it another song ("Song - Remastered 2011", "Song - Single Version")
const RELEASE_WORDS = new Set(["remaster", "remastered", "version", "edit", "radio", "single", "album", "original", "explicit", "clean",
  "mono", "stereo", "digital", "deluxe", "bonus", "track", "from", "the", "soundtrack", "motion", "picture", "official", "audio", "video", "music"]);
/** Same song title: equal once cleaned, or the same title with only release words around it ("Song - Remastered 2011"). */
export function sameTitle(a: string | null | undefined, b: string | null | undefined) {
  const x = norm(a), y = norm(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (short.length < 2) return false;
  const rest = long.startsWith(`${short} `) ? long.slice(short.length) : long.endsWith(` ${short}`) ? long.slice(0, -short.length) : null;
  return rest !== null && rest.trim().split(" ").every((w) => RELEASE_WORDS.has(w) || /^\d{2,4}$/.test(w));
}
/** The same artist: a name in one is in the other ("Daddy Yankee, Bad Bunny" vs "Bad Bunny & Daddy Yankee"). */
export function sameArtist(a: string | null | undefined, b: string | null | undefined) {
  const names = (s: string | null | undefined) => String(s ?? "").split(/\s*(?:,|&|\bx\b|\band\b|\by\b|\bfeat\.?|\bft\.?|\bwith\b|\/)\s*/iu).map(norm).filter(Boolean);
  const A = names(a), B = names(b);
  if (!A.length || !B.length) return false;
  const flatA = ` ${A.join(" ")} `, flatB = ` ${B.join(" ")} `;
  return A.some((n) => flatB.includes(` ${n} `)) || B.some((n) => flatA.includes(` ${n} `));
}

// Versions that aren't the song as released. Lyrics and "official video" aren't here: the sound is usually the record
// (the length check catches a video's intro or skit).
const VERSIONS: [RegExp, string][] = [
  [/\b(live|en vivo|en directo|ao vivo|concert|concierto|tour|unplugged|session|sessions)\b/iu, "a live version"],
  [/\b(acoustic|acustic[oa]|ac[uú]stic[oa])\b/iu, "an acoustic version"],
  [/\b(remix|rmx|mix|bootleg|flip|mashup|edit)\b/iu, "a remix"],
  [/\b(sped ?up|speed ?up|slowed|reverb|nightcore|8d|daycore|chopped|screwed|bass ?boosted)\b/iu, "a sped-up or slowed version"],
  [/\b(cover|tribute|karaoke|instrumental|a ?capp?ella|piano version|guitar version)\b/iu, "a cover or instrumental"],
  [/\b(reaction|reacts?|1 ?hour|10 ?hours?|loop|tutorial|lesson)\b/iu, "not the song itself"],
];
/** What makes `got` a different version from `want` ("a live version"), or null. */
export function versionOf(got: string | null | undefined, want: string | null | undefined) {
  for (const [re, what] of VERSIONS) if (re.test(String(got ?? "")) && !re.test(String(want ?? ""))) return what;
  return null;
}

export type Candidate = { id: string; duration: number | null; channel: string; title: string };
export type Ranked = Candidate & { score: number; why: string[] };

/** Each of YouTube's results for a song with its score and why (in YouTube's order; `version`: a live take, remix,
 *  cover or sped-up upload). rankCandidates keeps the ones Music would download; the Pages picker shows them all. */
export function scoreCandidates(cands: Candidate[], want: { title: string; artist: string; length: number | null }, skip: string[] = []): (Ranked & { version: boolean })[] {
  const out: (Ranked & { version: boolean })[] = [];
  for (const c of cands) {
    if (!/^[\w-]{11}$/.test(c.id) || skip.includes(c.id)) continue;
    let score = 0; const why: string[] = [];
    const topic = / - Topic$/i.test(c.channel);
    if (topic) { score += 4; why.push("official audio"); }
    if (sameArtist(c.channel.replace(/ - Topic$/i, "").replace(/VEVO$/i, ""), want.artist)) { score += 2; why.push("the artist's channel"); }
    if (sameTitle(c.title.replace(/^.*?\s[-–—]\s/u, ""), want.title) || sameTitle(c.title, want.title) || ` ${norm(c.title)} `.includes(` ${norm(want.title)} `)) score += 2;
    else { score -= 3; why.push("a different title"); }
    const v = versionOf(c.title, want.title);
    if (v) { score -= 6; why.push(v); }
    else if (versionOf(c.channel, want.title)) { score -= 2; why.push("a channel of covers or remixes"); }
    if (/\b(lyrics?|lyric video|letra|paroles|visualizer)\b/iu.test(c.title)) score -= 1;
    if (want.length && c.duration) {
      const off = Math.abs(c.duration - want.length);
      if (off <= TOLERANCE) { score += 3; why.push("the right length"); }
      else if (off > 15) { score -= 4; why.push(`${Math.round(off)} s off the song's length`); }
    }
    out.push({ ...c, score, why, version: !!v });
  }
  return out;
}
/** YouTube's results for a song, best first, dropping the ones that are clearly something else. */
export function rankCandidates(cands: Candidate[], want: { title: string; artist: string; length: number | null }, skip: string[] = []): Ranked[] {
  const out = scoreCandidates(cands, want, skip);
  // a live take, a remix or a cover only when YouTube has nothing else that could be the song (it'll need a look)
  const plain = out.filter((c) => !c.version && c.score > -3);
  return (plain.length ? plain : out.filter((c) => c.score > -3)).sort((a, b) => b.score - a.score).map(({ version: _v, ...c }) => c);
}

export type Heard = { title: string | null; artist: string | null; isrc: string | null; album?: string | null };
export type Verdict = {
  state: "verified" | "look" | "unknown";
  reason: string;
  heard: Heard | null;
  /** the song's real length (Deezer), the file's, and the file's without silence at either end, in seconds */
  expected: number | null; length: number | null; trimmed: number | null;
  exact: boolean; // Shazam's ISRC is the one on the list
};

/** Shazam's answer (null: it didn't know it) and the lengths → the verdict. */
export function judge(want: { title: string; artist: string; isrc?: string | null }, heard: Heard | null, len: { expected: number | null; length: number | null; trimmed: number | null }): Verdict {
  const base = { heard, expected: len.expected, length: len.length, trimmed: len.trimmed, exact: false };
  const lengthOff = len.expected && len.length
    ? Math.min(Math.abs(len.length - len.expected), len.trimmed ? Math.abs(len.trimmed - len.expected) : Infinity) : null;
  const longer = len.expected && len.length && len.length > len.expected ? "longer" : "shorter";
  const offText = lengthOff !== null ? `${Math.round(lengthOff)} s ${longer} than the song` : "";
  if (!heard?.title) {
    return { ...base, state: "unknown", reason: lengthOff !== null && lengthOff <= TOLERANCE ? "Shazam didn't know it (the length is right)" : `Shazam didn't know it${offText ? `, and it's ${offText}` : ""}` };
  }
  const exact = !!want.isrc && !!heard.isrc && want.isrc.toUpperCase() === heard.isrc.toUpperCase();
  const song = exact || (sameTitle(heard.title, want.title) && sameArtist(heard.artist, want.artist));
  const says = `${heard.artist ?? "?"} - ${heard.title}`;
  if (!song) {
    // "Sauti" heard for "Sauti - Jawora Remix": the same song in another version (Shazam often names the original)
    const h = norm(heard.title), w = norm(want.title);
    const kin = !!h && !!w && (w.startsWith(`${h} `) || h.startsWith(`${w} `)) && sameArtist(heard.artist, want.artist);
    const fits = lengthOff !== null && lengthOff <= TOLERANCE;
    const other = kin ? versionOf(heard.title, want.title) : null;
    return { ...base, exact, state: "look", reason: other ? `It's ${other}: Shazam heard ${says}` : kin ? `Shazam heard ${says}, not "${want.title}"${fits ? " (but the length is right, so it may be the one)" : ""}` : `Shazam heard a different song: ${says}` };
  }
  const v = exact ? null : versionOf(heard.title, want.title);
  if (v) return { ...base, exact, state: "look", reason: `It's ${v}: Shazam heard ${says}` };
  if (lengthOff !== null && lengthOff > TOLERANCE) return { ...base, exact, state: "look", reason: `Right song, but ${offText} (a video intro, a live take or a different cut)` };
  return { ...base, exact, state: "verified", reason: lengthOff === null ? "Shazam heard it (its length couldn't be checked)" : exact ? "Shazam heard this exact recording" : "Shazam heard it, and the length is right" };
}

/** ffmpeg silencedetect output → seconds of silence at the start and at the end of a sound `total` seconds long. */
export function silenceEnds(log: string, total: number) {
  const starts = [...log.matchAll(/silence_start:\s*(-?[\d.]+)/g)].map((m) => Number(m[1]));
  const ends = [...log.matchAll(/silence_end:\s*([\d.]+)/g)].map((m) => Number(m[1]));
  let head = 0, tail = 0;
  if (starts.length && starts[0] <= 0.05) head = ends[0] ?? total;
  const last = starts[starts.length - 1];
  // a silence that starts and never ends runs to the end of the file
  if (starts.length && (ends.length < starts.length || (ends[ends.length - 1] ?? 0) >= total - 0.05) && last > head) tail = total - last;
  return { head: Math.max(0, head), tail: Math.max(0, tail) };
}

/** yt-dlp's tab-separated search lines ("%(id)s\t%(duration)s\t%(channel)s\t%(title)s") → candidates. */
export function parseSearch(out: string): Candidate[] {
  return out.split("\n").map((l) => l.split("\t")).filter((p) => p.length >= 4 && /^[\w-]{11}$/.test(p[0].trim()))
    .map(([id, d, ch, ...t]) => ({ id: id.trim(), duration: Number.isFinite(Number(d)) && d !== "" ? Number(d) : null, channel: ch === "NA" ? "" : ch, title: t.join("\t") }));
}
