// App builds on the project shelf: a project's Android builds (.apk files in its Builds/ folder) and iPhone builds (a TestFlight link), shown
// newest first per platform on Shelf → Builds and, for the ones the owner shares, on the share page's App Builds card.
// Shared by the server (server/project-builds.ts) and the page (src/views/project-builds.tsx). Pure: no DOM, no Node.

export const BUILD_PLATFORMS = ["android", "ios"] as const;
export type BuildPlatform = (typeof BUILD_PLATFORMS)[number];
export const PLATFORM_LABEL: Record<BuildPlatform, string> = { android: "Android", ios: "iPhone" };

/** The project folder builds live in: Android files straight inside it (no subfolders). */
export const BUILDS_FOLDER = "Builds";
export const BUILD_LABEL_MAX = 80;
export const BUILD_NOTES_MAX = 2_000;
/** How many builds a project's list keeps (each a line of text; the files themselves are the project's). */
export const BUILDS_MAX = 500;
/** The biggest Android file the OS takes in an upload. */
export const APK_UPLOAD_MAX = 1024 * 1024 * 1024;

export type BuildAuthor = { person: string; via: string; agent: string | null; app: string | null; model: string | null; effort: string | null; at: string };

/** A build someone logged. Android: `file` is its name in Builds/ and `sha256` the file's fingerprint when it was logged.
 *  iPhone: `testflight` is the TestFlight link testers open. `shared`: on the share link (off until the owner says so). */
export type BuildEntry = {
  id: string;
  platform: BuildPlatform;
  label: string;
  notes: string;
  /** The day of the build, YYYY-MM-DD in the owner's time zone. */
  date: string;
  file: string | null;
  sha256: string | null;
  size: number | null;
  testflight: string | null;
  shared: boolean;
  by: string;
  createdAt: string;
  updatedAt?: string;
  author?: BuildAuthor;
};

/** How an Android build's file stands now (`too-big`: over the 1 GB the OS reads). */
export type BuildFileState = "ok" | "changed" | "missing" | "not-apk" | "too-big" | "working";
/** A build as the owner's page shows it: a logged one, or an .apk found in Builds/ that nobody logged yet (`found`). */
export type BuildView = BuildEntry & {
  found: boolean;
  /** For Android: what the file is now (its fingerprint when the OS has worked it out, its size and time). */
  now: { state: BuildFileState; sha256: string | null; size: number | null; mtime: string | null } | null;
  /** Where Download APK goes in the OS (behind the owner's sign-in), or null. */
  download: string | null;
  /** What Copy link copies and the QR code opens: the share page's App Builds (a shared Android build on a live link),
   *  the OS's own download (any other Android build: signed-in only), or the TestFlight link. */
  link: { url: string; kind: "share" | "os" | "testflight" } | null;
  /** Whether it's on the share page right now (shared, the link live, and for Android its private copy held). */
  onLink: boolean;
  /** Android: whether the OS holds the private copy the share link hands out (made when it's shared). Null for iPhone
   *  builds and for files nobody logged. */
  sharedCopy: boolean | null;
};
export type BuildsLink = {
  /** The project's share link, when it's turned on and not past its end: the share page's address. */
  url: string | null;
  /** Visitors can sign in with a collaborator PIN (needed to download an Android build). */
  pin: boolean;
  /** Why the share page has no address to hand out right now (every web address for sharing failed its last check): then
   *  no share link or QR code is made for a build. */
  blocked?: string | null;
};
/** `uploadSupported`: whether this OS takes an upload into Builds/ (Linux only; elsewhere the file goes in by hand). */
export type BuildsAnswer = { builds: BuildView[]; link: BuildsLink; folder: { exists: boolean }; uploadSupported: boolean };

/** A build as the share page shows it (only shared ones, only while they hold up). */
export type SharedBuild = {
  id: string;
  platform: BuildPlatform;
  label: string;
  notes: string;
  date: string;
  size: number | null;
  sha256: string | null;
  testflight: string | null;
  file: string | null;
};

// ── Checking what's sent ──────────────────────────────────
/** A TestFlight link testers can open: https, on testflight.apple.com itself, the public "join" link (/join/<code>), with
 *  no sign-in, port, query or fragment. Anything else is null. Written back as the URL parser writes it. */
export function testflightUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  // (a bare "?" or "#" is read by the URL parser as an empty query or fragment: refused before it's parsed)
  if (!text || text.length > 300 || /[\x00-\x20\x7f\\?#]/.test(text)) return null;
  const url = URL.parse(text);
  if (!url || url.protocol !== "https:" || url.hostname !== "testflight.apple.com" || url.port || url.username || url.password || url.search || url.hash) return null;
  if (!/^\/join\/[A-Za-z0-9]{4,64}\/?$/.test(url.pathname)) return null;
  return url.href;
}
/** An Android file's name as Builds/ may hold it: a plain name ending .apk (no folders, no dot-files). "Builds/x.apk"
 *  is read as "x.apk". Null otherwise. */
export function apkName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let name = value.trim().replace(/\\/g, "/");
  if (name.startsWith(BUILDS_FOLDER + "/")) name = name.slice(BUILDS_FOLDER.length + 1);
  if (!name || name.length > 180 || name.includes("/") || name.startsWith(".") || /[\x00-\x1f\x7f]/.test(name)) return null;
  return /\.apk$/i.test(name) ? name : null;
}

// ── Newest first, and older ones under the newest ─────────
/** Newest first: the build's day, then when it was logged (or the file's time, for one found in Builds/). */
export function newestFirst<T extends Pick<BuildEntry, "date" | "createdAt">>(rows: T[]): T[] {
  return [...rows].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
}
/** Each platform's builds: the newest logged one (Latest) and the older logged ones, newest first, and (Android) the
 *  .apk files found in Builds/ that nobody logged yet, newest first with the ones that aren't working app files last.
 *  A file nobody logged never takes Latest: the OS and the share page agree on which build is the latest. */
export function byPlatform<T extends Pick<BuildEntry, "platform" | "date" | "createdAt"> & { found?: boolean; now?: { state: BuildFileState } | null }>(rows: T[]) {
  return BUILD_PLATFORMS.map((platform) => {
    const list = newestFirst(rows.filter((r) => r.platform === platform && !r.found));
    const unusable = (r: T) => r.now?.state === "not-apk" || r.now?.state === "too-big";
    const found = newestFirst(rows.filter((r) => r.platform === platform && r.found));
    return { platform, latest: list[0] ?? null, older: list.slice(1), found: [...found.filter((r) => !unusable(r)), ...found.filter(unusable)] };
  });
}

/** A file name as a label people read ("app-release-1.2.apk" → "app release 1.2"). */
export function labelFromFile(name: string) {
  return name.replace(/\.apk$/i, "").replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim() || name;
}
/** A file's size as people read it: "980 KB", "1.2 MB", "12 MB", "1.1 GB" (no ".0" on a whole number). */
export function buildSize(n: number) {
  const one = (x: number) => x.toFixed(x < 10 ? 1 : 0).replace(/\.0$/, "");
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 ** 3) return `${one(n / 1024 ** 2)} MB`;
  return `${one(n / 1024 ** 3)} GB`;
}
/** Each platform's glyph, drawn the same in the OS and on the share page (a phone with a download arrow for Android, a
 *  phone with a notch and a tick for iPhone): an outline rectangle and one path, on a 32×32 box. */
export const BUILD_GLYPH: Record<BuildPlatform, { rect: { x: number; y: number; width: number; height: number; rx: number }; d: string }> = {
  android: { rect: { x: 9, y: 3, width: 14, height: 26, rx: 2.5 }, d: "M14 26h4M16 9v8M12.5 14l3.5 3.5 3.5-3.5" },
  ios: { rect: { x: 9, y: 3, width: 14, height: 26, rx: 2.5 }, d: "M13.5 5.5h5M14 26h4M12 14.5l2.7 2.7 5.3-5.3" },
};
/** A fingerprint as people compare it by eye: groups of four, the first and last 16 characters. */
export const shortPrint = (sha: string) => `${sha.slice(0, 16).replace(/(.{4})(?=.)/g, "$1 ")} … ${sha.slice(-16).replace(/(.{4})(?=.)/g, "$1 ")}`;

/** The plain line under an Android or iPhone build on the share page. */
export const INSTALL_HINT: Record<BuildPlatform, string> = {
  android: "On Android, allow installing from your browser when asked.",
  ios: "Opens in Apple’s TestFlight app.",
};
