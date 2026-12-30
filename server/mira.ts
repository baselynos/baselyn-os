// Read-only adapter for the Mira VM. Nothing here writes to the VM or the vault.
//   agents          -> the Hermes profiles themselves: the API for up/down, each state.db for what it's doing
//                      (server/fleet-roster.ts). The old Mission Control isn't read any more (retired 2026-10-04).
//   ssh, cached     -> what an add-on that reads the VM uses too (addons/missions reads the Council ledger with them)
import { execFile } from "node:child_process";
import { config } from "./config.ts";
import { childEnv } from "./child-env.ts";

type Cached<T> = { at: number; value: T | null; error: string | null; pending: Promise<void> | null };

export function cached<T>(ttlMs: number, load: () => Promise<T>) {
  const c: Cached<T> = { at: 0, value: null, error: null, pending: null };
  // fresh: don't hand back the old value while the new one loads (that made Reload look dead) — wait for it
  const get = async (fresh = false) => {
    if (fresh && !c.pending) c.at = 0;
    if (Date.now() - c.at > ttlMs && !c.pending) {
      c.pending = load()
        .then((v) => { c.value = v; c.error = null; })
        .catch((e) => { c.error = String(e?.message ?? e); })
        .finally(() => { c.at = Date.now(); c.pending = null; });
    }
    if ((c.value === null || fresh) && c.pending) await c.pending;
    return { value: c.value, error: c.error, at: c.at };
  };
  return Object.assign(get, { bust: () => { c.at = 0; } }); // bust(): next call reloads
}

// Runs a read-only command on the VM: over ssh from the Mac, or directly when hosted on the VM (or when `local` says so:
// Schedules reads a fake Hermes home on this machine in tests).
/** `localExtra`: names the local /bin/sh -c branch alone needs beyond the plain allowlist (childEnv's `extra`), set by
 *  the call site with why; over ssh the other machine's own environment applies, so they aren't sent. */
export function ssh(cmd: string, timeoutMs = 15000, local = config.mira.exec === "local", localExtra?: Record<string, string | undefined>): Promise<string> {
  const [bin, args]: [string, string[]] = local
    ? ["/bin/sh", ["-c", cmd]]
    : ["ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=5", config.mira.ssh, cmd]];
  return new Promise((res, rej) => {
    execFile(
      bin,
      args,
      // the ssh agent's socket only where ssh really runs; the local shell gets the plain allowlist
      { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, env: local ? childEnv({ extra: localExtra }) : childEnv({ groups: ["ssh"] }) },
      (err, stdout, stderr) => (err ? rej(new Error(stderr.trim() || err.message)) : res(stdout)),
    );
  });
}


// ── Agents ──────────────────────────────────────────────
export type Agent = {
  id: string; name: string; role: string; status: string;
  currentTask: string | null; lastActive: string | null;
  gateway: string; activeSessions: number; blocked: string[];
  lastCompleted: { title: string; endedAt: string } | null;
  tasksCompleted: number; totalCost: number;
};

// Every profile in the config, minus the ones the fleet hides. Up = the Hermes API answers for it; working, waiting,
// blocked and the rest from its own state.db and what an add-on says is blocked for it (server/fleet-roster.ts). The "default" profile
// goes by the instance's agent id, the same ids the chats use. totalCost: its 7-day API-equivalent from AI spend.
async function roster(): Promise<Agent[]> {
  const [comms, fr, spend, { answered, settle }] = await Promise.all([import("./comms.ts"), import("./fleet-roster.ts"), import("./ai-spend.ts"), import("./chat-marks.ts")]);
  const live = new Map((await comms.profiles()).profiles.map((p) => [p.id, p.ok]));
  const { SERVER_ADDONS } = await import("../addons/server.ts"); // what an add-on says is blocked (loaded here: it imports this file)
  const blockedAll = (await Promise.all(SERVER_ADDONS.map((x) => x.blocked?.().catch(() => []) ?? []))).flat();
  const costs = spend.agentCosts();
  const shown = config.hermes.profiles.filter((p) => !config.fleet.hide.includes(p.id.toLowerCase()));
  // (the chats with the sessions: `answered` goes by them, and the Crew list, which reads them too, may never have been opened)
  await settle({ profiles: shown.map((p) => p.id) });
  return shown.map((p): Agent => {
    const id = p.id === "default" ? config.instance.agentId : p.id;
    const up = live.get(p.id) === true;
    const a = fr.activity(comms.stateDb(p.id), undefined, answered(p.id));
    const names = [p.id, id, p.name].map((x) => x.toLowerCase());
    const blocked = blockedAll.filter((t) => names.includes((t.assignee || "").toLowerCase())).map((t) => t.id).slice(0, 8);
    const st = fr.status(up, a, blocked);
    return {
      id, name: p.name, role: fr.roleOf(p.id), status: st, currentTask: fr.currentTask(st, a, blocked), lastActive: fr.iso(a.lastActivityAt),
      gateway: up ? "active" : "unknown", activeSessions: a.activeTotal, blocked,
      lastCompleted: a.lastCompleted ? { title: a.lastCompleted.title, endedAt: fr.iso(a.lastCompleted.at)! } : null,
      tasksCompleted: a.completed7d, totalCost: costs[p.id] ?? 0,
    };
  });
}

export const agents = cached<Agent[]>(15_000, roster);

export function shq(s: string) {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}
