// Agents folder on the NAS: <root>/<Agent>/ for each Hermes profile (the owner/65 - AI Agents on the VM).
//   Skills/   hourly mirror of the profile's skills/. The VM copy stays canonical: Hermes loads skills from local
//             disk, so an agent never depends on the NAS being up. Edit skills on the VM, never here.
//   Memory/   hourly mirror of SOUL.md + memories/.
//   Outputs/  deliverables. Agents save reports, drafts and docs here directly; the profile's artifacts/ and
//             outputs/ folders on the VM are copied in too (added and updated, never deleted).
// Mirrors skip secrets, dependencies and git internals. Each pass first asks rsync what it would delete: more than
// DELETE_LIMIT at once (a skills/ emptied or shrunk by a bad restore, or files someone put straight into the NAS copy)
// and the pass deletes nothing, copies what's new, and warns every hour until someone looks. (rsync's own
// --max-delete isn't enough on its own: it deletes up to its limit and then stops, so hourly passes still empty the
// NAS copy, a slice at a time.)
import { execFile } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { config } from "./config.ts";
import { every } from "./timers.ts";
import * as features from "./features.ts";
import { childEnv } from "./child-env.ts";

const EXCLUDE = [
  "node_modules/", ".git/", "__pycache__/", ".venv/", "venv/", "*.pyc", "*.lock", ".DS_Store",
  ".env", ".env.*", "*.pem", "*.key", "*.p12", "id_rsa*", "id_ed25519*", "client_secret*", "credentials*.json", "token.json", "secure-files/",
].map((x) => `--exclude=${x}`);
// -rt, not -a: the NAS is CIFS (no owners/modes); --modify-window absorbs its coarse timestamps
const COPY = ["-rt", "--copy-links", "--modify-window=2", ...EXCLUDE];
const MIRROR = [...COPY, "--delete", "--max-delete=50"]; // the backstop, should the plan and the pass ever disagree
const PLAN = [...COPY, "--delete", "--dry-run", "--itemize-changes"];
export const DELETE_LIMIT = 20;
/** What a --dry-run --itemize-changes pass says it would delete (rsync prints "*deleting   path"). */
export const plannedDeletes = (out: string) => out.split("\n").filter((l) => l.startsWith("*deleting ")).map((l) => l.slice(10).trim()).filter(Boolean);

const home = (id: string) => (id === "default" ? join(homedir(), ".hermes") : join(homedir(), ".hermes", "profiles", id));

// rsync exit codes 23/24 (a file vanished or couldn't be read mid-run) and 25 (--max-delete hit) are logged, not fatal
/** rsync reaches this path over ssh: `[user@]host:path` (an IPv6 host in brackets). Not the rsync daemon forms
 *  (`host::module`, `rsync://host/module`, which never run ssh), and not a local path (`/abs/a:b`, `./a:b`). */
export const sshPath = (p: string) => !/^rsync:\/\//i.test(p) && /^(?:[^@/:\s]+@)?(?:\[[0-9A-Za-z:.%]+\]|[^@/:[\]\s]+):(?!:)/.test(p);
/** rsync's environment: the ssh agent's socket only when a path is reached over ssh, never for a mounted folder like
 *  the NAS agents folder or an rsync daemon. */
export const rsyncEnv = (args: string[]) => childEnv({ groups: args.some((a) => !a.startsWith("-") && sshPath(a)) ? ["ssh"] : [] });
function run(args: string[]) {
  return new Promise<{ out: string; warn: string | null }>((res, rej) =>
    execFile("rsync", args, { timeout: 30 * 60_000, maxBuffer: 64 << 20, env: rsyncEnv(args) }, (e, out, err) => {
      const why = (err || e?.message || "").trim().split("\n").slice(-2).join(" ");
      if (!e) res({ out, warn: null });
      else if ([23, 24, 25].includes(Number(e.code))) res({ out, warn: `rsync ${e.code}: ${why}` });
      else rej(new Error(why));
    }),
  );
}
const rsync = async (args: string[]) => (await run(args)).warn;
/** A mirror pass, or a copy-only one (and why) when it would delete more than DELETE_LIMIT files from the NAS. */
async function mirror(src: string[], dest: string): Promise<string | null> {
  const gone = plannedDeletes((await run([...PLAN, ...src, dest])).out);
  if (gone.length <= DELETE_LIMIT) return rsync([...MIRROR, ...src, dest]);
  const w = await rsync([...COPY, ...src, dest]);
  return `${gone.length} files in the NAS copy aren't on this machine any more, so none were deleted (more than ${DELETE_LIMIT} at once): ${gone.slice(0, 4).join(", ")}${gone.length > 4 ? "…" : ""}. If they should go, delete them on the NAS; if they belong here, put them back on this machine.${w ? ` (${w})` : ""}`;
}

let running = false;
export async function sync(): Promise<{ note: string; warn?: boolean }> {
  const root = config.agentFiles.root;
  if (!root) return { note: "no agents folder configured", warn: true };
  if (running) return { note: "the last pass is still running" };
  if (!existsSync(root)) {
    if (!existsSync(dirname(root))) return { note: "skipped: the NAS isn't mounted", warn: true }; // never recreate it on local disk
    mkdirSync(root);
  }
  running = true;
  const t0 = Date.now(), warnings: string[] = [];
  try {
    for (const p of config.hermes.profiles) {
      const h = home(p.id);
      if (!existsSync(h)) continue;
      const dir = join(root, p.name);
      for (const sub of ["Outputs", "Skills", "Memory"]) mkdirSync(join(dir, sub), { recursive: true });
      const jobs: [string[], string, string[]][] = [
        [[`${h}/skills/`], "Skills", MIRROR],
        [[`${h}/SOUL.md`, `${h}/memories/`], "Memory", MIRROR],
        [[`${h}/artifacts/`, `${h}/outputs/`], "Outputs", COPY],
      ];
      for (const [from, to, mode] of jobs) {
        const src = from.filter((f) => existsSync(f));
        if (!src.length) continue;
        const w = mode === MIRROR ? await mirror(src, `${join(dir, to)}/`) : await rsync([...mode, ...src, `${join(dir, to)}/`]);
        if (w) warnings.push(`${p.name}/${to}: ${w}`);
      }
    }
    const took = Math.round((Date.now() - t0) / 1000);
    console.log(`agent files: synced ${config.hermes.profiles.length} agents to NAS in ${took}s`);
    for (const w of warnings) console.warn(`agent files: ${w}`);
    return { note: `${config.hermes.profiles.length} agents synced in ${took}s${warnings.length ? ` · ${warnings.length} warning${warnings.length === 1 ? "" : "s"}` : ""}`, warn: warnings.length > 0 };
  } finally {
    running = false; // an rsync failure propagates: server/timers.ts logs it and Crew → Schedules shows it
  }
}

if (config.agentFiles.root) {
  every("agent-files", "Agent files → NAS", config.agentFiles.everyMinutes * 60_000, sync,
    { first: 15_000, what: "Mirrors each agent's skills/ and memories/ to the NAS agents folder and copies their outputs in", on: () => features.on("crew") }); // first pass after startup settles
}
