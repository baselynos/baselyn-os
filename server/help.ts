// Help (src/views/help.tsx): the how-to videos tutorials/make.ts makes, read from a folder in the Library (config
// help.lessons, default "How-to videos"; AGENTS.md §6z). Each lesson is one folder with its lesson.json and the files it
// lists (the wide and phone MP4s, their poster pictures and WebVTT captions). A new folder shows up on the next read,
// with no code change. Read-only: the OS never writes there, and it serves only the files a lesson.json lists.
// An OS with no videos of its own shows the standard ones from baselynos.app instead (server/help-pack.ts).
import { appendFileSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { config, DATA } from "./config.ts";
import * as pack from "./help-pack.ts";

export type LessonFormat = "wide" | "phone";
export type LessonVideo = { mp4: string; poster: string | null; vtt: string | null; seconds: number | null };
export type HelpLesson = {
  id: string; number: number; question: string; title: string; series: string; area: string; next: string;
  link: string | null; // where the lesson starts in the OS ("/?leads=desk"): Training's Take me there
  steps: string[]; help: string[]; made: string;
  video: Partial<Record<LessonFormat, LessonVideo>>; // Library-relative paths, played through /os/api/help/file
};
/** empty: this OS has no how-to videos of its own (what couldn't be read isn't empty: nobody knows). */
export type HelpLessons = { folder: string; lessons: HelpLesson[]; note: string | null; empty?: boolean };

const err = (code: number, message: string) => Object.assign(new Error(message), { code });
const DEFAULT_FOLDER = "How-to videos";
/** The lessons folder inside the Library: a plain relative path (no "..", no project or source prefix). */
export function lessonsFolder(raw: unknown = config.help?.lessons): string {
  const v = typeof raw === "string" ? raw.trim().replace(/^\/+|\/+$/g, "") : "";
  if (!v) return DEFAULT_FOLDER;
  if (v.length > 200 || /(^|\/)\.\.?(\/|$)|^[~@]|\\|\0/.test(v)) return DEFAULT_FOLDER;
  return v;
}

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const ID = /^[a-z0-9][a-z0-9-]{0,79}$/;
// a file name the lesson lists: a plain name in its own folder, of a kind the Help page plays or shows
const FILE = /^[^/\\\0]{1,160}\.(mp4|jpg|jpeg|png|webp|vtt)$/i;

/** A lesson's link, kept only when it's a place inside the OS: "/?leads=desk"; "/" (the front page) is Command. */
function osLink(v: unknown): string | null {
  const s = str(v, 140);
  if (s === "/") return "/?view=command";
  return /^\/\?[a-z]+=[\w:=&,-]{0,120}$/.test(s) ? s : null;
}

/** What a lesson.json says → a lesson, or null when it isn't one. `pick` turns "wide.mp4" into the path that file is served
 *  at, or null when it can't be. */
export function parseLesson(m: any, pick: (key: string) => string | null): HelpLesson | null {
  const id = str(m?.id, 80), question = str(m?.question, 140);
  if (!ID.test(id) || !question) return null;
  const seconds = (f: LessonFormat) => (typeof m.seconds?.[f] === "number" && m.seconds[f] > 0 ? Math.round(m.seconds[f] * 10) / 10 : null);
  const video: HelpLesson["video"] = {};
  for (const f of ["wide", "phone"] as const) {
    const mp4 = pick(`${f}.mp4`);
    if (mp4) video[f] = { mp4, poster: pick(`${f}.jpg`), vtt: pick(`${f}.vtt`), seconds: seconds(f) };
  }
  if (!video.wide && !video.phone) return null;
  return {
    id, question, number: Number.isInteger(m.number) && m.number > 0 && m.number < 1000 ? m.number : 0, title: str(m.title, 80),
    link: osLink(m.link),
    series: str(m.series, 80), area: str(m.area, 60), next: str(m.next, 140), made: str(m.made, 40),
    steps: (Array.isArray(m.steps) ? m.steps : []).map((s: unknown) => str(s, 140)).filter(Boolean).slice(0, 20),
    help: (Array.isArray(m.help) ? m.help : []).map((s: unknown) => str(s, 60)).filter((s: string) => ID.test(s)).slice(0, 10),
    video,
  };
}

/** One lesson folder → a lesson, or null when its lesson.json is missing, too big or not a lesson. */
export function readLesson(dir: string, rel: string): HelpLesson | null {
  const file = join(dir, "lesson.json");
  try {
    if (!existsSync(file) || statSync(file).size > 64_000) return null;
    const m = JSON.parse(readFileSync(file, "utf8"));
    return parseLesson(m, (key) => {
      const name = str(m.files?.[key]?.name, 160);
      return FILE.test(name) && name === name.replace(/^.*[\\/]/, "") && existsSync(join(dir, name)) ? `${rel}/${name}` : null;
    });
  } catch { return null; }
}

const inOrder = (a: HelpLesson, b: HelpLesson) => a.series.localeCompare(b.series) || a.number - b.number || a.question.localeCompare(b.question);
/** Every lesson in the folder, by series and number. A missing folder is no lessons yet, said once in `note`. */
export function readLessons(root: string, folder: string): HelpLessons {
  const base = resolve(root, folder);
  if (base !== root && !base.startsWith(root + sep)) return { folder, lessons: [], note: "The lessons folder is outside the Library." };
  let names: string[] = [];
  try { statSync(base); } // existsSync also says no to a folder this server isn't let into, and that one isn't empty
  catch (e: any) { if (e?.code === "ENOENT") return { folder, lessons: [], note: `No how-to videos yet. They go in Library → ${folder}.`, empty: true }; }
  try { names = readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name); }
  catch (e: any) { return { folder, lessons: [], note: `The lessons folder couldn't be read: ${e?.code ?? e?.message ?? e}` }; }
  const seen = new Set<string>();
  const lessons = names.sort().slice(0, 300).map((n) => readLesson(join(base, n), `${folder}/${n}`))
    .filter((l): l is HelpLesson => !!l && !seen.has(l.id) && (seen.add(l.id), true))
    .sort(inOrder);
  return { folder, lessons, note: null, empty: !names.length }; // a lesson that can't be read right now is still its own
}

// the NAS is slow to list over SMB and every Help page asks: one read every 30 s is plenty for videos that come once a day
let cache: { at: number; value: HelpLessons } | null = null;
export function lessons(now = Date.now()): HelpLessons {
  if (cache && now - cache.at < 30_000) return cache.value;
  const value = readLessons(config.library.root, lessonsFolder());
  cache = { at: now, value };
  return value;
}
export const forget = () => { cache = null; };

/** What Help and Training show: this OS's own videos, and the standard ones where they're wanted (help-pack.ts). An answer
 *  with a video of this OS's own keeps that one. */
export async function shown(now = Date.now()): Promise<Omit<HelpLessons, "empty"> & { standard?: true }> {
  const own = lessons(now), { folder, note } = own;
  if (!pack.wanted(own, existsSync(config.library.root))) return { folder, lessons: own.lessons, note };
  const standard = await pack.lessons(parseLesson, now);
  if (!standard) return { folder, lessons: own.lessons, note: own.lessons.length ? note : "The how-to videos couldn't be reached. They come from baselynos.app. Look again in a few minutes." };
  const has = new Set(own.lessons.flatMap((l) => [l.id, ...l.help]));
  return { folder, lessons: [...own.lessons, ...standard.filter((l) => !has.has(l.id) && !l.help.some((h) => has.has(h))).sort(inOrder)], note: null, standard: true };
}

/** A file a lesson lists (GET /os/api/help/file?path=), as an absolute path. Anything else is 404. */
export function lessonFile(path: string): string {
  const p = String(path ?? "");
  const listed = lessons().lessons.some((l) => Object.values(l.video).some((v) => v && [v.mp4, v.poster, v.vtt].includes(p)));
  if (!listed) throw err(404, "not a how-to video file");
  const root = config.library.root, abs = resolve(root, p);
  if (!abs.startsWith(root + sep) || !existsSync(abs)) throw err(404, "not a how-to video file");
  return abs;
}

/** Any how-to video file Help shows, this OS's own or a standard one (fetched on its first use), as an absolute path. */
export async function videoFile(path: string): Promise<string> {
  const p = String(path ?? "");
  if (!p.startsWith(pack.PREFIX)) return lessonFile(p);
  if (!pack.wanted(lessons(), existsSync(config.library.root))) throw err(404, "not a how-to video file");
  await pack.lessons(parseLesson); // a page left open over a restart asks for its video before anyone has read the list
  return pack.file(p);
}

// The players' report-back (src/views/help.tsx Video → POST /os/api/help/report) and the how-to video files on their
// way out (GET /os/api/help/file), one JSON line each in data/help-video-report.jsonl, so a video that won't play on one
// phone says why: the player's own error, whether the phone asked for the file, signed in or not, and how much went.
// Help and Training failed in his iPhone home-screen app while the Library and a Safari tab played.
// Summaries only (a file's name, a range, a status, a browser's error words), never a cookie; past 256 KB the older half goes.
const REPORT = join(DATA, "help-video-report.jsonl");
const REPORT_MAX = 256 * 1024;
export function report(entry: Record<string, unknown>) {
  try {
    if (existsSync(REPORT) && statSync(REPORT).size > REPORT_MAX) {
      const lines = readFileSync(REPORT, "utf8").trim().split("\n");
      writeFileSync(REPORT, lines.slice(-Math.floor(lines.length / 2)).join("\n") + "\n");
    }
    appendFileSync(REPORT, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
  } catch {}
}
/** What a player said, as the report keeps it: only these fields, each short. */
export function playerSaid(b: any, ua: unknown) {
  const n = (x: unknown) => (x === null || x === undefined || x === "" || !Number.isFinite(Number(x)) ? null : Number(x));
  return {
    kind: "player", lesson: str(b?.lesson, 80), file: str(b?.file, 120), event: str(b?.event, 20), code: n(b?.code),
    message: str(b?.message, 300), network: n(b?.network), ready: n(b?.ready), standalone: b?.standalone === true,
    videos: n(b?.videos), ua: str(ua, 200),
  };
}
/** A how-to video file's name from a /os/api/help/file path, for the report (never the folders above it). */
export const fileName = (path: unknown) => str(String(path ?? "").split("/").pop(), 120);
