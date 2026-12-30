// Which model each helper can run, and how hard it thinks. Codex: whatever `codex debug models` lists for the owner's
// ChatGPT plan right now (refreshed hourly, so new models show up by themselves), each with the effort levels it
// supports, and the default model from ~/.codex/config.toml. Claude: the versions Claude Code knows (newest first in
// each family) with its --effort levels; the old family names (opus, sonnet…) still work as aliases. Hermes agents
// keep the model their profile is set to — that's the agent, not a per-request choice. A pick travels as
// "<model>@<effort>" (server/model-args.ts).
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CODEX_BIN } from "./codex.ts";
import { splitModel } from "./model-args.ts";
import { childEnv } from "./child-env.ts";

export type EffortOpt = { id: string; name: string; note: string };
export type ModelOpt = { id: string; name: string; note: string; aliases?: string[]; efforts?: EffortOpt[]; defaultEffort?: string | null };

const EFFORT_NAMES: Record<string, string> = { minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max", ultra: "Ultra" };
const CLAUDE_EFFORTS: EffortOpt[] = [
  { id: "low", name: "Low", note: "quickest answers" },
  { id: "medium", name: "Medium", note: "balanced" },
  { id: "high", name: "High", note: "thinks harder" },
  { id: "xhigh", name: "Extra high", note: "longer and more careful" },
  { id: "max", name: "Max", note: "as hard as it can, slowest" },
];
// Claude Code 2.1.281's model names (2026-10-04). When a new version ships, add it at the top of its family and move
// the family alias onto it.
export const CLAUDE_MODELS: ModelOpt[] = [
  { id: "claude-fable-5-1", name: "Fable 5.1", note: "the most capable Claude", aliases: ["fable"], efforts: CLAUDE_EFFORTS },
  { id: "claude-fable-5", name: "Fable 5", note: "the previous Fable", efforts: CLAUDE_EFFORTS },
  { id: "claude-opus-5-5", name: "Opus 5.5", note: "deep work, careful writing", aliases: ["opus"], efforts: CLAUDE_EFFORTS },
  { id: "claude-opus-5", name: "Opus 5", note: "the previous Opus", efforts: CLAUDE_EFFORTS },
  { id: "claude-opus-4-8", name: "Opus 4.8", note: "older Opus", efforts: CLAUDE_EFFORTS },
  { id: "claude-sonnet-5", name: "Sonnet 5", note: "fast and strong — a good default", aliases: ["sonnet"], efforts: CLAUDE_EFFORTS },
  { id: "claude-sonnet-4-6", name: "Sonnet 4.6", note: "the previous Sonnet", efforts: CLAUDE_EFFORTS },
  { id: "claude-haiku-4-5", name: "Haiku 4.5", note: "quickest, lightest", aliases: ["haiku"] },
];

let codex: { at: number; models: ModelOpt[] } = { at: 0, models: [] };
let loading: Promise<void> | null = null;
function refresh() {
  if (loading) return loading;
  loading = new Promise<void>((done) => {
    let out = "", child;
    // (a file by that name that can't be run at all throws here, and must not take the OS down with it)
    try { child = spawn(CODEX_BIN, ["debug", "models"], { stdio: ["ignore", "pipe", "ignore"], env: childEnv({ groups: ["network"] }) }); }
    catch { loading = null; codex.at = Date.now(); return done(); }
    const run = child, kill = setTimeout(() => run.kill("SIGTERM"), 20_000);
    run.stdout.on("data", (d) => { out += d; if (out.length > 5_000_000) run.kill("SIGTERM"); });
    const end = () => { clearTimeout(kill); loading = null; done(); };
    child.on("error", end);
    child.on("close", () => {
      try {
        const list = (JSON.parse(out).models ?? []) as any[];
        const models = list.filter((m) => m.visibility === "list" && typeof m.slug === "string")
          .sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99))
          .map((m) => {
            const efforts: EffortOpt[] = (Array.isArray(m.supported_reasoning_levels) ? m.supported_reasoning_levels : [])
              .map((e: any) => (typeof e === "string" ? { effort: e } : e))
              .filter((e: any) => typeof e?.effort === "string" && /^[a-z]{2,12}$/.test(e.effort))
              .map((e: any) => ({ id: e.effort, name: EFFORT_NAMES[e.effort] ?? e.effort, note: String(e.description ?? "").replace(/\.$/, "").slice(0, 80) }));
            const def = typeof m.default_reasoning_level === "string" && efforts.some((e) => e.id === m.default_reasoning_level) ? m.default_reasoning_level : null;
            return { id: m.slug, name: String(m.display_name ?? m.slug), note: String(m.description ?? "").replace(/\.$/, "").slice(0, 80), ...(efforts.length ? { efforts, defaultEffort: def } : {}) };
          });
        if (models.length) codex = { at: Date.now(), models };
      } catch {}
      end();
    });
  });
  return loading;
}
refresh();

/** Codex's default when no -m is given (config.toml `model = "…"`), so the menu can say which one "Default" is. */
function codexDefault() {
  const p = join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "config.toml");
  if (!existsSync(p)) return null;
  const m = readFileSync(p, "utf8").match(/^\s*model\s*=\s*"([^"]+)"/m);
  return m ? m[1] : null;
}

export function modelsFor(via: string): { models: ModelOpt[]; default: string | null } {
  if (via === "codex") {
    if (Date.now() - codex.at > 3600_000) refresh();
    return { models: codex.models, default: codexDefault() };
  }
  if (via === "claude") return { models: CLAUDE_MODELS, default: null };
  return { models: [], default: null };
}

/** A choice this helper really offers — "<model>" or "<model>@<effort>" — or "" for its default. Old family names map
 *  to their model; an effort the model doesn't have is dropped. Never pass arbitrary text to a CLI flag. */
export function pickModel(via: string, model: unknown) {
  const { id, effort } = splitModel(typeof model === "string" ? model : "");
  const m = id ? modelsFor(via).models.find((x) => x.id === id || x.aliases?.includes(id)) : undefined;
  if (!m) return "";
  return effort && m.efforts?.some((e) => e.id === effort) ? `${m.id}@${effort}` : m.id;
}
