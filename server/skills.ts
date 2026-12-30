// What each agent's skills are and how much they're used (Crew → Skills, and the overnight review). Read-only, from
// Hermes' own files in the agent's home (its default home, or profiles/<id>): every skills/**/SKILL.md, the usage
// sidecar skills/.usage.json (Hermes' tools/skill_usage.py: use and view counts, last used, state, pinned), the list of
// skills Hermes ships (skills/.bundled_manifest) and its curator's state (skills/.curator_state: when it last reviewed
// the skills and what it did). The OS never writes there: archiving, pinning and pruning are Hermes' (`hermes curator`).
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { config, HERMES_HOME, profileName } from "./config.ts";
import { readProfileText } from "./profile-text.ts";

export type SkillState = "active" | "stale" | "archived";
export type Skill = {
  name: string; description: string; category: string;
  uses: number; views: number; lastUsedAt: string | null; createdAt: string | null;
  state: SkillState; pinned: boolean; bundled: boolean; // bundled: ships with Hermes (its curator never touches those)
};
export type Curator = { lastRunAt: string | null; summary: string | null; paused: boolean; runs: number };
export type AgentSkills = { profile: string; name: string; skills: Skill[]; curator: Curator | null; unused: number; total: number };

/** "Unused" means not used in this many days (and not pinned, and not one Hermes ships). */
export const UNUSED_DAYS = 30;
const DAY = 86_400_000;

/** An agent's Hermes home: the default profile's is Hermes' own, every other one's is profiles/<id>. */
export const homeOf = (profile: string) => (profile === "default" ? HERMES_HOME : join(HERMES_HOME, "profiles", profile));
const known = (profile: string) => config.hermes.profiles.some((p) => p.id === profile);

const json = (file: string): any => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } };
const iso = (v: unknown) => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

/** Every SKILL.md under the skills folder (4 levels at most; dot-folders, the archive among them, left out). */
function onDisk(root: string, card = false) {
  const out = new Map<string, { description: string; category: string }>();
  let updated = 0;
  const walk = (dir: string, depth: number) => {
    if (depth > 4) return;
    let entries;
    try {
      if (card) {
        const stat = lstatSync(dir);
        if (!stat.isDirectory()) return;
        updated = Math.max(updated, stat.mtimeMs);
      }
      entries = readdirSync(dir, { withFileTypes: true });
    } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (e.name === "SKILL.md" && e.isFile()) {
        let fm = "";
        try {
          const doc = readProfileText(full, 8 * 1024);
          if (!doc) continue;
          if (card) updated = Math.max(updated, doc.updated);
          fm = doc.text.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? "";
        } catch {}
        const get = (k: string) => fm.match(new RegExp(`^${k}:[ \\t]*["']?(.+?)["']?[ \\t]*$`, "m"))?.[1] ?? "";
        const name = get("name") || dir.split("/").pop()!;
        const block = fm.match(/^description:[ \t]*[>|][+-]?[ \t]*\r?\n((?:[ \t]+[^\r\n]*(?:\r?\n|$))+)/m)?.[1];
        const description = block ? block.replace(/\s+/g, " ").trim() : get("description");
        out.set(name, { description: card ? description : description.slice(0, 300), category: dir.slice(root.length + 1).split("/")[0] ?? "" });
      }
    }
  };
  walk(root, 0);
  return { skills: out, updated };
}

/** The on-disk skill descriptions used by Crew, without usage or curator records. */
export function profileSkills(profile: string) {
  return onDisk(join(homeOf(profile), "skills"), true);
}

/** One agent's skills, most used first, and its curator's last review. Null for a profile this OS doesn't list. */
export function forAgent(profile: string): AgentSkills | null {
  if (!known(profile)) return null;
  const root = join(homeOf(profile), "skills");
  const { skills: disk } = onDisk(root);
  const usage: Record<string, any> = json(join(root, ".usage.json")) ?? {};
  let bundled = new Set<string>();
  try { bundled = new Set(readFileSync(join(root, ".bundled_manifest"), "utf8").split("\n").map((l) => l.split(":")[0].trim()).filter(Boolean)); } catch {}
  const names = new Set([...disk.keys(), ...Object.keys(usage)]);
  const skills: Skill[] = [...names].map((name) => {
    const u = usage[name] ?? {}, d = disk.get(name);
    const state: SkillState = u.state === "archived" || (!d && u.archived_at) ? "archived" : u.state === "stale" ? "stale" : "active";
    return {
      name: name.slice(0, 120), description: d?.description ?? "", category: d?.category ?? "",
      uses: num(u.use_count), views: num(u.view_count), lastUsedAt: iso(u.last_used_at), createdAt: iso(u.created_at),
      state, pinned: u.pinned === true, bundled: bundled.has(name),
    };
  }).filter((s) => s.state === "archived" || disk.has(s.name)) // an entry for a skill that's gone and wasn't archived is Hermes' leftover
    .sort((a, b) => b.uses - a.uses || a.name.localeCompare(b.name));
  const c = json(join(root, ".curator_state"));
  const curator: Curator | null = c && typeof c === "object" ? { lastRunAt: iso(c.last_run_at), summary: typeof c.last_run_summary === "string" ? c.last_run_summary.slice(0, 300) : null, paused: c.paused === true, runs: num(c.run_count) } : null;
  const unused = skills.filter((s) => isUnused(s)).length;
  return { profile, name: profileName(profile), skills, curator, unused, total: skills.filter((s) => s.state !== "archived").length };
}

/** A skill worth a look: in use (not archived), not pinned, not one Hermes ships, and not used in UNUSED_DAYS (a skill
 *  made in that time isn't counted yet). */
export function isUnused(s: Skill, now = Date.now()) {
  if (s.state === "archived" || s.pinned || s.bundled) return false;
  const since = Date.parse(s.lastUsedAt ?? s.createdAt ?? "");
  return Number.isFinite(since) ? now - since > UNUSED_DAYS * DAY : !s.uses;
}

/** Every agent this OS lists, with the skills folder Hermes keeps for it. */
export const all = (): AgentSkills[] => config.hermes.profiles.map((p) => forAgent(p.id)).filter((a): a is AgentSkills => !!a && (a.skills.length > 0 || !!a.curator) && existsSync(join(homeOf(a.profile), "skills")));
