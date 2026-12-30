// Help (src/views/help.tsx): the how-to videos tutorials/make.ts makes, read from a folder in the Library (config
// help.lessons, default "How-to videos"; AGENTS.md §6z). Each lesson is one folder with its lesson.json and the files it
// lists (the wide and phone MP4s, their poster pictures and WebVTT captions). A new folder shows up on the next read,
// with no code change. Read-only: the OS never writes there, and it serves only the files a lesson.json lists.
import { appendFileSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { config, DATA } from "./config.ts";

export type LessonFormat = "wide" | "phone";
export type LessonVideo = { mp4: string; poster: string | null; vtt: string | null; seconds: number | null };
export type HelpLesson = {
  id: string; number: number; question: string; title: string; series: string; area: string; next: string;
  link: string | null; // where the lesson starts in the OS ("/?leads=desk"): Training's Take me there
  steps: string[]; help: string[]; made: string;
  video: Partial<Record<LessonFormat, LessonVideo>>; // Library-relative paths, played through /os/api/help/file
};
export type HelpLessons = { folder: string; lessons: HelpLesson[]; note: string | null };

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

/** One lesson folder → a lesson, or null when its lesson.json is missing, too big or not a lesson. */
export function readLesson(dir: string, rel: string): HelpLesson | null {
  const file = join(dir, "lesson.json");
  try {
    if (!existsSync(file) || statSync(file).size > 64_000) return null;
    const m = JSON.parse(readFileSync(file, "utf8"));
    const id = str(m?.id, 80), question = str(m?.question, 140);
    if (!ID.test(id) || !question) return null;
    const files = m.files && typeof m.files === "object" ? m.files : {};
    const pick = (key: string) => {
      const name = str(files[key]?.name, 160);
      return FILE.test(name) && name === name.replace(/^.*[\\/]/, "") && existsSync(join(dir, name)) ? `${rel}/${name}` : null;
    };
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
  } catch { return null; }
}

/** Every lesson in the folder, by series and number. A missing folder is no lessons yet, said once in `note`. */
export function readLessons(root: string, folder: string): HelpLessons {
  const base = resolve(root, folder);
  if (base !== root && !base.startsWith(root + sep)) return { folder, lessons: [], note: "The lessons folder is outside the Library." };
  if (!existsSync(base)) return { folder, lessons: [], note: `No how-to videos yet. They go in Library → ${folder}.` };
  let names: string[] = [];
  try { names = readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name); }
  catch (e: any) { return { folder, lessons: [], note: `The lessons folder couldn't be read: ${e?.code ?? e?.message ?? e}` }; }
  const seen = new Set<string>();
  const lessons = names.sort().slice(0, 300).map((n) => readLesson(join(base, n), `${folder}/${n}`))
    .filter((l): l is HelpLesson => !!l && !seen.has(l.id) && (seen.add(l.id), true))
    .sort((a, b) => a.series.localeCompare(b.series) || a.number - b.number || a.question.localeCompare(b.question));
  return { folder, lessons, note: null };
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

/** A file a lesson lists (GET /os/api/help/file?path=), as an absolute path. Anything else is 404. */
export function lessonFile(path: string): string {
  const p = String(path ?? "");
  const listed = lessons().lessons.some((l) => Object.values(l.video).some((v) => v && [v.mp4, v.poster, v.vtt].includes(p)));
  if (!listed) throw err(404, "not a how-to video file");
  const root = config.library.root, abs = resolve(root, p);
  if (!abs.startsWith(root + sep) || !existsSync(abs)) throw err(404, "not a how-to video file");
  return abs;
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
