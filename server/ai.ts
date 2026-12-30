// "Who should think about this?" — one way to ask Codex, a Hermes agent (Mira, Apollo…) or Claude Code for a
// single answer. The owner picks per request, and every result records who answered.
//   codex   Codex CLI on the ChatGPT plan, in an empty scratch folder (sees only the prompt)
//   claude  Claude Code CLI on the owner's subscription, headless, tools off, in one empty folder (data/claude-helper). Its
//           session is saved like any Claude Code session, so its usage lands in ~/.claude where Mira's 8 AM report and
//           AI spend count it (Claude Code deletes old sessions itself, after 30 days by default).
//   <hermes profile id>  that agent through the Hermes API server — it brings its own memory and personality
import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { config, DATA, hermesKey } from "./config.ts";
import * as comms from "./comms.ts";
import { codexAnswer, CODEX_BIN } from "./codex.ts";
import { modelsFor, pickModel, type ModelOpt } from "./models.ts";
import { claudeArgs, modelLabel } from "./model-args.ts";
import { observe, usable } from "./signin-watch.ts";
import { childEnv } from "./child-env.ts";

const has = (p: string) => { try { return existsSync(p); } catch { return false; } };
export const CLAUDE_BIN = process.env.BWOS_CLAUDE_BIN ?? (has(join(homedir(), ".local/bin/claude")) ? join(homedir(), ".local/bin/claude") : "claude");

export const onPath = (bin: string) => (bin.includes("/") ? has(bin) : (process.env.PATH ?? "").split(":").some((d) => d && has(join(d, bin))));

// Only the helpers that work on this machine: Codex and Claude when they're installed and not signed out (the last
// Sign-ins check and the last runs, server/signin-watch.ts), and each Hermes agent this OS has a key for. Every helper
// picker in the OS starts from this list, so a CLI nobody signed in to never shows; with neither signed in, the agents
// are the whole list, and with none of them either, the pickers say how to sign one in.
export function thinkers() {
  const out: { id: string; name: string; note: string; models?: ModelOpt[]; defaultModel?: string | null }[] = [];
  if ((process.env.BWOS_CODEX_BIN || onPath(CODEX_BIN)) && usable("codex")) out.push({ id: "codex", name: "Codex", note: "ChatGPT plan · sees only what's sent", ...withModels("codex") });
  if ((process.env.BWOS_CLAUDE_BIN || onPath(CLAUDE_BIN)) && usable("claude")) out.push({ id: "claude", name: "Claude", note: "Claude Code · sees only what's sent", ...withModels("claude") });
  for (const p of config.hermes.profiles) {
    if (!config.hermes.api || !hermesKey(p.id) || config.fleet.hide.includes(p.id.toLowerCase())) continue;
    out.push({ id: p.id, name: p.name, note: "Hermes agent · uses its own memory" });
  }
  return out;
}
export const NO_HELPER = "no helper is signed in on this OS: sign in Codex or Claude (Settings → Sign-ins), or give an agent a key";

/** The CLIs installed on this machine (Codex, Claude), signed in or not: what Rooms counts to decide whether it has
 *  members enough (server/features.ts). Installed, not "signed in right now", so a sign-in hiccup never takes Rooms off
 *  the screen mid-conversation; a room member that's signed out says so when its turn comes (server/rooms.ts). */
export const installedHelpers = (): ("codex" | "claude")[] => (["codex", "claude"] as const).filter((cli) => onPath(cli === "codex" ? CODEX_BIN : CLAUDE_BIN));

/** Who answers a request: the helper it named, if it works here and `can` lets it do this job; the first one that
 *  can when it named none. Otherwise an error that says who can: 400 for a name that isn't a helper or can't do this
 *  job, 409 when the one named isn't signed in right now (it was, when the page loaded) or nobody can. */
export function helperFor(via: unknown, can: (id: string) => boolean = () => true, none = NO_HELPER): string {
  const all = thinkers(), list = all.filter((t) => can(t.id));
  const id = typeof via === "string" ? via.trim() : "";
  if (id && list.some((t) => t.id === id)) return id;
  const fail = (code: number, msg: string) => Object.assign(new Error(msg), { code });
  const pick = list.length ? ` — pick ${list.map((t) => t.name).join(" or ")}` : "";
  const cli = ({ codex: "Codex", claude: "Claude" } as Record<string, string>)[id], name = cli ?? config.hermes.profiles.find((p) => p.id === id)?.name;
  if (id && !name) throw fail(400, `unknown helper "${id.slice(0, 40)}"${pick}`);
  if (!list.length) throw fail(409, none);
  if (id && all.some((t) => t.id === id)) throw fail(400, `${name} can't do this${pick}`);
  if (id) throw fail(409, `${name} ${cli ? "isn't signed in on this OS right now" : "has no key on this OS"}${pick}`);
  return list[0].id;
}

/** Codex and Claude, the ones that can be asked right now. Looks at what's known and starts nothing. */
export const readyCLIs = (): ("codex" | "claude")[] => installedHelpers().filter((cli) => usable(cli));

const withModels = (via: string) => { const m = modelsFor(via); return { models: m.models, defaultModel: m.default }; };

/** `ephemeral`: nothing of the run is kept by the CLI (Codex isolated and --ephemeral, Claude --no-session-persistence
 *  with none of the owner's settings, hooks or CLAUDE.md files read),
 *  for text that shouldn't land in a saved session (a document in the Documents helper panel). A crew agent keeps its
 *  conversations whatever this says: that's what it is. */
export async function ask(via: string, system: string, prompt: string, opts: { timeoutMs?: number; model?: unknown; ephemeral?: boolean; signal?: AbortSignal } = {}): Promise<{ text: string; via: string; model: string }> {
  const timeoutMs = opts.timeoutMs ?? 300_000;
  const model = pickModel(via, opts.model); // "" = the helper's own default; may carry "@<effort>"
  if (via === "codex") {
    const r = await codexAnswer(`${system}\n\n${prompt}`, { effort: "medium", timeoutMs, model, isolated: !!opts.ephemeral, signal: opts.signal });
    return { text: r.text, via, model: model ? modelLabel(model) : r.model };
  }
  if (via === "claude") { const r = await viaClaude(system, prompt, timeoutMs, model, !!opts.ephemeral, opts.signal); return { ...r, model: model ? modelLabel(model, r.model) : r.model, via }; }
  if (!thinkers().some((t) => t.id === via)) throw new Error(`unknown helper "${via}"`);
  const key = comms.guard(via);
  const deadline = AbortSignal.timeout(timeoutMs);
  const r = await fetch(`${comms.base(via)}/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ stream: false, messages: [{ role: "system", content: system }, { role: "user", content: prompt }] }),
    signal: opts.signal ? AbortSignal.any([opts.signal, deadline]) : deadline,
  });
  const data: any = await r.json().catch(() => null);
  if (!r.ok) throw new Error(data?.error?.message ?? data?.error ?? `Hermes ${r.status}`);
  const c = data?.choices?.[0]?.message?.content;
  const text = typeof c === "string" ? c : Array.isArray(c) ? c.map((x: any) => x.text ?? "").join("") : "";
  if (!text.trim()) throw new Error(`${via} returned nothing`);
  return { text, via, model: data?.model ?? via };
}

function viaClaude(system: string, prompt: string, timeoutMs: number, model = "", ephemeral = false, signal?: AbortSignal): Promise<{ text: string; model: string }> {
  // one fixed, empty folder: its saved sessions group under one Claude Code project instead of one per call
  const cwd = join(DATA, "claude-helper");
  mkdirSync(cwd, { recursive: true });
  return new Promise((done, fail) => {
    // ephemeral (a room's turn, a document): the same fence Motion's writer runs in (server/motion.ts): none of the
    // owner's settings, hooks, slash commands or CLAUDE.md / AGENTS.md files are read, so what it's handed is all it has
    const bare = ephemeral ? ["--no-session-persistence", "--setting-sources", "", "--disable-slash-commands",
      "--settings", JSON.stringify({ claudeMdExcludes: ["**/CLAUDE.md", "**/CLAUDE.local.md", "**/AGENTS.md"] })] : [];
    // ephemeral also turns off Claude Code's auto-memory: with it on, the CLI reads the owner's saved memory folder into
    // the run and may write to it, so a room's or a document's words would reach his memory (and his memory the room)
    const env = childEnv({ groups: ["network"], extra: ephemeral ? { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" } : {} });
    const child = spawn(CLAUDE_BIN, ["-p", "--output-format", "json", "--tools", "", "--strict-mcp-config", ...bare, ...claudeArgs(model), "--append-system-prompt", system], { cwd, signal, stdio: ["pipe", "pipe", "pipe"], env }); // claude signs in from its own files under HOME
    const kill = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
    let out = "", err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const end = () => clearTimeout(kill);
    child.on("error", (e) => { end(); fail(new Error(`could not start claude: ${e.message}`)); });
    child.on("close", (code) => {
      end();
      if (signal?.aborted) return;
      try {
        const j = JSON.parse(out);
        if (j.is_error || !j.result) { observe("claude", false, String(j.result ?? j.subtype ?? "")); return fail(new Error(j.result || j.subtype || "Claude returned no answer")); }
        observe("claude", true);
        done({ text: String(j.result), model: Object.keys(j.modelUsage ?? {})[0] ?? "claude" });
      } catch { observe("claude", false, `${err}\n${out}`); fail(new Error(err.trim().split("\n").pop() || (code === null ? "Claude took too long" : `claude exited ${code}`))); }
    });
    child.stdin.end(prompt);
  });
}

export { CODEX_BIN };
