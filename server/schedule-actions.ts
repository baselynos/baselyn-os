// Crew → Schedules, the owner's buttons (after T3 Code's scheduled runs): a new scheduled job for an
// agent, and Pause, Resume, Run now and Change Time on one. Hermes owns its jobs: every change is Hermes' own command
// (`hermes cron create | edit | pause | resume | run`), run as that agent (its Hermes home), never a write to jobs.json. Schedules itself stays
// read-only (server/schedules.ts) and shows the result on its next read. Agents have no route here: they schedule their
// own work with their own cron tool.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { config } from "./config.ts";
import { parseCron, validZone } from "./cron.ts";
import { homeOf } from "./skills.ts";
import * as schedules from "./schedules.ts";
import { redact } from "./redact.ts";
import { childEnv } from "./child-env.ts";

export class ScheduleError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

/** Hermes' CLI: BWOS_HERMES_CLI (tests), else the one Jot's reminders use, else ~/.local/bin/hermes, else on PATH. */
const BIN = process.env.BWOS_HERMES_CLI || config.jot.remind.hermes || (existsSync(join(homedir(), ".local", "bin", "hermes")) ? join(homedir(), ".local", "bin", "hermes") : "hermes");
const known = (store: string) => store === "default" || config.hermes.profiles.some((p) => p.id === store);

function hermes(store: string, args: string[]): Promise<string> {
  if (!known(store)) throw new ScheduleError(404, "no such agent on this OS");
  // only what Hermes needs: its home (which agent), the paths and the language; it reads its own .env for the rest
  const env = childEnv({ bare: true, extra: { HOME: homedir(), LANG: process.env.LANG ?? "C.UTF-8", HERMES_HOME: homeOf(store), TZ: process.env.TZ } });
  return new Promise((resolve, reject) => {
    execFile(BIN, args, { env, timeout: 60_000, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      const said = redact(`${stdout}\n${stderr}`).replace(/\s+\n/g, "\n").trim().slice(-800);
      if (err) reject(new ScheduleError(502, (err as any).code === "ENOENT" ? "Hermes' command isn't on this machine" : `Hermes said: ${said || err.message}`));
      else resolve(said);
    });
  });
}

/** "30m", "2h", "every 2h", "every 1d", or a 5-field cron line ("0 9 * * 1-5"). Written one way: only a cron line has
 *  five parts, only one that repeats starts with "every". */
export function checkSchedule(v: unknown): string {
  const s = String(v ?? "").trim().replace(/\s+/g, " "), span = /^(every )?(\d{1,4}) ?([mhd])$/i.exec(s);
  if (span && Number(span[2]) > 0) return `${span[1] ? "every " : ""}${Number(span[2])}${span[3].toLowerCase()}`;
  if (/^[0-9*/,\-]+( [0-9*/,\-]+){4}$/.test(s)) { try { parseCron(s); return s; } catch {} }
  throw new ScheduleError(400, "when: \"30m\", \"every 2h\", \"every 1d\", or a cron line like \"0 9 * * 1-5\"");
}

const isCron = (when: string) => when.split(" ").length === 5;
/** Whose clock a cron line is read on: the page's, or the owner's when nothing is said. One that isn't a zone is refused:
 *  read on another clock, the job would run at the wrong hour and nobody would know. */
function zoneIn(v: unknown): string {
  if (v === undefined || v === null || v === "") return config.jot.timezone;
  if (typeof v === "string" && /^[A-Za-z_]+(\/[A-Za-z0-9_+\-]+){0,2}$/.test(v) && validZone(v)) return v;
  throw new ScheduleError(400, "timezone: a zone's name, like \"America/Los_Angeles\"");
}
/** A cron line goes with its clock; "every 2h" and "in 30m" need none. */
const zoned = (when: string, tz: unknown) => (isCron(when) ? ["--timezone", zoneIn(tz)] : []);
const DELIVER = ["local", "discord"] as const;

/** A new scheduled job for an agent: what it does, when, and where its answer goes (Schedules always shows its runs). */
export async function create(input: any) {
  const profile = String(input?.profile ?? "");
  if (!config.hermes.profiles.some((p) => p.id === profile)) throw new ScheduleError(400, "profile: one of this OS's agents");
  const name = String(input?.name ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  if (!name || name.length > 80) throw new ScheduleError(400, "name: 1 to 80 characters");
  const prompt = String(input?.prompt ?? "").replace(/\r\n/g, "\n").trim();
  if (!prompt || prompt.length > 4000) throw new ScheduleError(400, "what: 1 to 4,000 characters, the whole task in your words");
  const when = checkSchedule(input?.schedule);
  const deliver = DELIVER.includes(input?.deliver) ? (input.deliver as (typeof DELIVER)[number]) : "local";
  const said = await hermes(profile, ["cron", "create", "--name", name, "--deliver", deliver, ...zoned(when, input?.timezone), when, prompt]);
  await schedules.list({ fresh: true }).catch(() => null);
  return { ok: true, said };
}

/** One Hermes job, by the id Schedules gives it ("<agent's home>.<job id>"). */
async function jobAt(itemId: string) {
  const m = /^([a-z0-9_-]{1,40})\.([A-Za-z0-9_-]{4,64})$/.exec(itemId);
  if (!m) throw new ScheduleError(400, "not a Hermes job id");
  const [, store, job] = m;
  const { items } = await schedules.list({ fresh: true });
  const it = items.find((i) => i.source === "hermes" && i.id === itemId);
  if (!it) throw new ScheduleError(404, "no such job in Schedules");
  return { store, job, it };
}

/** Change when a job runs (Change Time): Hermes' own `cron edit --schedule`. What it does and where it answers stay. */
export async function retime(itemId: string, input: any) {
  const when = checkSchedule(input?.schedule), { store, job, it } = await jobAt(itemId);
  if (it.state === "done") throw new ScheduleError(409, "that job has finished, so it has no time to change");
  if (!when.startsWith("every ") && !isCron(when)) throw new ScheduleError(400, "a time that repeats: \"every 2h\", or a cron line like \"0 9 * * 1-5\"");
  const said = await hermes(store, ["cron", "edit", "--schedule", when, ...zoned(when, input?.timezone), job]);
  await schedules.list({ fresh: true }).catch(() => null);
  return { ok: true, said };
}

/** Pause, resume or run now. */
export async function act(itemId: string, action: string) {
  if (!["pause", "resume", "run"].includes(action)) throw new ScheduleError(404, "no such action");
  const { store, job, it } = await jobAt(itemId);
  if (action === "pause" && it.state === "paused") throw new ScheduleError(409, "it's already paused");
  if (action === "resume" && it.state !== "paused") throw new ScheduleError(409, "it isn't paused");
  const said = await hermes(store, ["cron", action, job]);
  await schedules.list({ fresh: true }).catch(() => null);
  return { ok: true, said };
}
