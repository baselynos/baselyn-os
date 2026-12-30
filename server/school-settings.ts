// School's settings, kept apart from its database so the rest of the OS can ask "where is the School folder?" without
// opening anything (server/files.ts lists it as a workspace; server/school.ts is only loaded once School is used).
//   data/school.json          what Settings → School saved: the Canvas address, who it connected as, the folder picked,
//                             how often to sync and what to download, which notifications. Nothing secret.
//   data/school-secrets.json  the Canvas access token and the calendar feed link (the link is a credential too).
//                             Mode 600. Written here, read here, handed only to the Canvas client. Never returned by
//                             any route, never logged.
// Config `school` (docs/INSTALL.md): root (the folder the class folders live in; a server path), fileHosts (extra hosts
// Canvas may hand file downloads and uploads to), and the defaults for syncMinutes / maxFileMB / maxSyncMB.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config, DATA, expand } from "./config.ts";
import { NOTIFY_DEFAULTS, SYNC_DEFAULTS, type NotifyOptions, type SyncOptions } from "../src/lib/school.ts";

const raw = config.school ?? {};
export const CONFIG_ROOT = typeof raw.root === "string" && raw.root.trim() ? expand(raw.root.trim()) : "";
export const FILE_HOSTS = (Array.isArray(raw.fileHosts) ? raw.fileHosts : []).filter((h) => typeof h === "string" && /^(\*\.)?[a-z0-9.-]+(:\d+)?$/i.test(h)).map((h) => h.toLowerCase());
// Tests and sandboxes only: lets School talk to a FAKE Canvas on this machine (http://127.0.0.1:<port>). Never anything
// but loopback, and never without the variable.
export const FAKE = process.env.BWOS_SCHOOL_FAKE === "1";
export const TZ = config.jot.timezone; // the instance's clock: what "this week" and "due tomorrow" mean

const num = (v: unknown, lo: number, hi: number, d: number) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d; };
const SYNC_BASE: SyncOptions = { ...SYNC_DEFAULTS, minutes: num(raw.syncMinutes, 5, 1440, SYNC_DEFAULTS.minutes), maxFileMB: num(raw.maxFileMB, 1, 2000, SYNC_DEFAULTS.maxFileMB), maxSyncMB: num(raw.maxSyncMB, 1, 20000, SYNC_DEFAULTS.maxSyncMB) };

export type Saved = {
  canvas?: { baseUrl: string; user: string | null; userId: string | null; connectedAt: string } | null;
  feed?: { host: string; addedAt: string; items: number | null } | null;
  root?: { base: string; path: string; abs: string; label: string } | null;
  sync?: Partial<SyncOptions>; term?: { name?: string; start?: string }; notify?: Partial<NotifyOptions>;
  state?: { lastSyncAt?: string | null; lastOkAt?: string | null; lastError?: string | null; primed?: boolean };
};
const FILE = join(DATA, "school.json"), SECRETS = join(DATA, "school-secrets.json");

function readJson<T>(file: string, what: string): T | null {
  if (!existsSync(file)) return null;
  try { return JSON.parse(readFileSync(file, "utf8")) as T; }
  catch (e: any) { console.error(`school: ${what} couldn't be read (${e?.code ?? e?.name ?? "error"})`); return null; }
}
function writeJson(file: string, value: unknown) {
  mkdirSync(DATA, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, file);
  try { chmodSync(file, 0o600); } catch {}
}

let saved: Saved = readJson<Saved>(FILE, "data/school.json") ?? {};
export const get = (): Saved => saved;
export function set(patch: Partial<Saved>) { saved = { ...saved, ...patch }; writeJson(FILE, saved); return saved; }
export const setState = (patch: NonNullable<Saved["state"]>) => set({ state: { ...(saved.state ?? {}), ...patch } });

export const syncOptions = (): SyncOptions => {
  const s = saved.sync ?? {};
  return {
    minutes: num(s.minutes, 5, 1440, SYNC_BASE.minutes), attachments: typeof s.attachments === "boolean" ? s.attachments : SYNC_BASE.attachments,
    courseFiles: typeof s.courseFiles === "boolean" ? s.courseFiles : SYNC_BASE.courseFiles,
    maxFileMB: num(s.maxFileMB, 1, 2000, SYNC_BASE.maxFileMB), maxSyncMB: num(s.maxSyncMB, 1, 20000, SYNC_BASE.maxSyncMB),
  };
};
export const notifyOptions = (): NotifyOptions => {
  const n = saved.notify ?? {}, b = (k: "posted" | "tomorrow" | "soon" | "graded") => (typeof n[k] === "boolean" ? n[k]! : NOTIFY_DEFAULTS[k]);
  return { posted: b("posted"), tomorrow: b("tomorrow"), soon: b("soon"), graded: b("graded"), tomorrowAt: /^([01]\d|2[0-3]):[0-5]\d$/.test(n.tomorrowAt ?? "") ? n.tomorrowAt! : NOTIFY_DEFAULTS.tomorrowAt };
};
export const term = () => ({ name: (saved.term?.name ?? "").trim(), start: /^\d{4}-\d{2}-\d{2}$/.test(saved.term?.start ?? "") ? saved.term!.start! : "" });

// ── secrets ──
type Secrets = { token?: string; feedUrl?: string };
if (existsSync(SECRETS)) { try { chmodSync(SECRETS, 0o600); } catch {} }
let secrets: Secrets = readJson<Secrets>(SECRETS, "data/school-secrets.json") ?? {};
export const token = () => secrets.token ?? "";
export const feedUrl = () => secrets.feedUrl ?? "";
export function setSecrets(patch: Secrets) {
  secrets = { ...secrets, ...patch };
  for (const k of Object.keys(secrets) as (keyof Secrets)[]) if (!secrets[k]) delete secrets[k];
  writeJson(SECRETS, secrets);
}

// ── the School folder ──
// config school.root wins (the owner can't move it from Settings); otherwise the folder picked in Settings. It has to
// be there already: a folder that's missing (the NAS share isn't mounted) means School is offline, and nothing is made
// on the local disk to stand in for it.
const isDir = (p: string) => { try { return statSync(p).isDirectory(); } catch { return false; } };
export type Root = { abs: string; from: "config" | "picked"; label: string; online: boolean };
export function rootChoice(): Omit<Root, "online"> | null {
  if (CONFIG_ROOT) return { abs: CONFIG_ROOT, from: "config", label: CONFIG_ROOT };
  const r = saved.root;
  return r?.abs ? { abs: r.abs, from: "picked", label: r.label } : null;
}
export function root(): Root | null {
  const chosen = rootChoice();
  return chosen && { ...chosen, online: isDir(chosen.abs) };
}
export const OFFLINE = (r: Root | null) => !r ? "Pick a School folder in Settings → School first: that's where each class gets its folders."
  : `The School folder (${r.label}) isn't reachable — the share isn't mounted, or the folder was moved. Nothing was created; folders are made on the next sync once it's back.`;
