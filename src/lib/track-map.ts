// Stable or Nightly, worked out for the owner's screen: the badge beside the OS's name (shell/TrackBadge.tsx) and the
// map in Settings → Updates (views/track-map.tsx). Two facts that are easy to mix up are kept apart: the track you
// FOLLOW (the switch) and the version you're ON (it only changes when an update runs). Import-free, so it's tested alone.
export type TrackId = "stable" | "nightly";
/** One track beside this OS: the day its newest version was made, and how many of its updates this OS doesn't have. */
export type TrackPlace = { id: TrackId; date: string | null; waiting: number };
export type TrackFacts = { mode: string; track: TrackId; tracks?: TrackPlace[]; nightlyAhead?: number; currentDate?: string | null };

export const trackName = (id: TrackId) => (id === "nightly" ? "Nightly" : "Stable");
const updates = (n: number) => `${n} ${n === 1 ? "update" : "updates"}`;

function places(f: TrackFacts) {
  const stable = f.tracks?.find((t) => t.id === "stable"), nightly = f.tracks?.find((t) => t.id === "nightly");
  if (f.mode !== "pull" || !stable || !nightly) return null;
  return { stable, nightly, ahead: Math.max(0, f.nightlyAhead ?? 0) };
}

/** What's true right now, in one or two short sentences: what you follow and whether you have it, then the other track. */
export function trackWords(f: TrackFacts): string {
  const p = places(f);
  if (!p) return f.mode === "pull" ? `You follow ${trackName(f.track)}.` : "";
  const mine = p[f.track];
  const other = f.track === "stable"
    ? p.ahead > 0 ? `Nightly is ${updates(p.ahead)} ahead of it.` : "Nightly has nothing newer right now."
    : p.ahead > 0 ? `Stable is ${updates(p.ahead)} behind it.` : "Stable has the same updates right now.";
  if (mine.waiting > 0) return `You follow ${trackName(f.track)}, and ${updates(mine.waiting)} ${mine.waiting === 1 ? "is" : "are"} ready for you. ${other}`;
  if (f.track === "stable" && p.nightly.waiting < p.ahead) return "You follow Stable, and your OS is already newer than it. It stays as it is until Stable catches up.";
  return `You’re on the newest ${trackName(f.track)}. ${other}`;
}

/** A stop on the map: who is at it. `at` is how far along the line it sits, 0 to 100. */
export type TrackStop = { at: number; you: boolean; stable: boolean; nightly: boolean };
export type TrackPicture = { stops: TrackStop[]; youLane: TrackId; youAt: number; stableAt: number; nightlyAt: number };

/** Where the pins go: oldest at the left, newest at the right, one stop per different version (never to scale: three
 *  updates and three hundred look the same, the words say how many). Null when there aren't two tracks to compare. */
export function trackPicture(f: TrackFacts): TrackPicture | null {
  const p = places(f);
  if (!p) return null;
  // everything is measured one way: how many updates short of the newest Nightly
  const you = p.nightly.waiting, stable = p.ahead, nightly = 0;
  // on Stable and still waiting for some of it: behind Stable, whatever a branch of your own does to the count
  const youKey = p.stable.waiting > 0 && you <= stable ? stable + 0.5 : you;
  const keys = [...new Set([youKey, stable, nightly])].sort((a, b) => b - a);
  const COLS = [20, 52, 84].slice(3 - keys.length);
  const at = (k: number) => COLS[keys.indexOf(k)];
  return {
    stops: keys.map((k) => ({ at: at(k), you: k === youKey, stable: k === stable, nightly: k === nightly })),
    // you're drawn on the line you follow, unless your version is one Stable hasn't reached yet
    youLane: f.track === "nightly" || youKey < stable ? "nightly" : "stable",
    youAt: at(youKey), stableAt: at(stable), nightlyAt: at(nightly),
  };
}
