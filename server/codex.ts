// One answer from Codex on the owner's ChatGPT plan (no API key), for text jobs like Talk it out.
// Runs in an empty scratch folder with a read-only sandbox, so the only thing it sees is the prompt we send:
// no vault, no Honcho, no agent memory. The prompt goes in on stdin (a long transcript won't fit in argv).
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codexArgs } from "./model-args.ts";
import { observe } from "./signin-watch.ts";
import { childEnv } from "./child-env.ts";

export const CODEX_BIN = process.env.BWOS_CODEX_BIN ?? "codex";

// isolated: for text that came from someone else (an agent's request): Codex's shell, apps, plugins, hooks, image tools
// and web search are switched off and its own config and rules ignored (Motion's set, server/motion.ts), so with the
// read-only sandbox it has no way to read or reach anything: the prompt is all it has, and an answer is all it can give.
export const CODEX_TOOLS_OFF = ["shell_tool", "unified_exec", "apps", "plugins", "multi_agent", "image_generation", "goals", "view_image", "hooks"];
const ISOLATED = ["--ephemeral", "--ignore-user-config", "--ignore-rules", ...CODEX_TOOLS_OFF.flatMap((f) => ["--disable", f]), "-c", 'web_search="disabled"', "-c", "project_doc_max_bytes=0"];

// opts.model is a pickModel() choice ("<model>" or "<model>@<effort>"); its effort wins over opts.effort, the job's default.
export function codexAnswer(prompt: string, opts: { effort?: "low" | "medium" | "high"; timeoutMs?: number; model?: string; isolated?: boolean; signal?: AbortSignal; image?: string } = {}): Promise<{ text: string; model: string }> {
  const cwd = mkdtempSync(join(tmpdir(), "bwos-codex-"));
  return new Promise((done, fail) => {
    const args = ["exec", "--skip-git-repo-check", "--json", ...(opts.isolated ? ISOLATED : []), "-s", "read-only", ...codexArgs(opts.model ?? "", opts.effort ?? "medium"), "-C", cwd, ...(opts.image ? ["--image", opts.image, "--"] : []), "-"];
    const child = spawn(CODEX_BIN, args, { stdio: ["pipe", "pipe", "pipe"], cwd, signal: opts.signal, env: childEnv({ groups: ["network"] }) }); // codex signs in from CODEX_HOME / ~/.codex
    const kill = setTimeout(() => child.kill("SIGTERM"), opts.timeoutMs ?? 300_000);
    let buf = "", answer = "", err = "", model = "codex";
    child.stdout.on("data", (d) => {
      buf += d;
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        try {
          const e = JSON.parse(line);
          if (e.item?.type === "agent_message") answer = String(e.item.text ?? "");
          if (e.type === "turn.failed") err = e.error?.message ?? "codex turn failed";
          if (e.type === "error") err = e.message ?? "codex error";
          if (typeof e.model === "string") model = e.model;
        } catch {}
      }
    });
    const end = () => { clearTimeout(kill); rmSync(cwd, { recursive: true, force: true }); };
    child.on("error", (e) => { end(); fail(new Error(`could not start codex: ${e.message}`)); });
    child.on("close", (code) => {
      end();
      if (opts.signal?.aborted) return;
      if (answer.trim()) { observe("codex", true); return done({ text: answer, model }); }
      observe("codex", false, err);
      fail(new Error(err || (code === null ? "Codex took too long" : `codex exited ${code}`)));
    });
    child.stdin.end(prompt);
  });
}

// Models wrap JSON in fences or add a sentence; take the outermost object.
export function parseJsonAnswer(text: string): any {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try { return JSON.parse(t); } catch {}
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1));
  throw new Error("the model didn't return JSON");
}
