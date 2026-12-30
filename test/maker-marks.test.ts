import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { drawnSize, frameOf, makerOf, MAKERS, markOf, seenSize, SMALLEST_MARK, type MakerId } from "../src/lib/maker-marks.ts";

test("makerOf identifies known makers without guessing, including Nous Portal, :US tags, Codex luna/terra/900k, and Claude Fable", () => {
  const sure: [string, string, MakerId][] = [
    ["openai-codex", "gpt-6.2-sol", "openai"],
    ["openai-codex", "gpt-5.6-luna-900k", "openai"],
    ["openai-codex", "gpt-6-luna", "openai"],
    ["openai-codex", "gpt-6.1-terra", "openai"],
    ["openai-codex", "gpt-6-astra-900k", "openai"],
    ["anthropic", "claude-fable-5-2", "anthropic"],
    ["anthropic", "claude-opus-5-5", "anthropic"],
    ["gemini", "gemini-4-neon", "google"],
    ["openrouter", "anthropic/claude-fable-5-2", "anthropic"],
    ["openrouter", "openai/gpt-6.2-sol", "openai"],
    ["openrouter", "google/gemini-3-pro", "google"],
    ["nous", "openai/gpt-6.2-sol", "openai"],
    ["nous", "openai/gpt-6.2-astra-pro", "openai"],
    ["nous", "openai/gpt-6.1-terra", "openai"],
    ["nous", "openai/gpt-6-luna-pro", "openai"],
    ["nous", "anthropic/claude-fable-5-2", "anthropic"],
    ["nous", "anthropic/claude-opus-5-5", "anthropic"],
    ["nous", "anthropic/claude-sonnet-5-5", "anthropic"],
    ["nous", "anthropic/claude-haiku-5-5", "anthropic"],
    ["nous", "deepseek/deepseek-v4.1-flash:US", "deepseek"],
    ["nous", "z-ai/glm-5.3:US", "zai"],
    ["nous", "moonshotai/kimi-k3.1-pro", "moonshot"],
    ["nous", "x-ai/grok-4.7", "xai"],
    ["bedrock", "us.anthropic.claude-fable-5-2-v1:0", "anthropic"],
  ];
  for (const [provider, model, want] of sure) {
    assert.equal(makerOf(provider, model), want, `${provider}|${model}`);
  }

  const neutral: [string, string][] = [
    ["", "gpt-6.2-sol"],
    ["local", "gpt-6.2-sol"],
    ["custom", "claude-fable-5-2"],
    ["nous", "stepfun/step-5-preview"],
    ["nous", "minimax/minimax-m3.1-flash"],
    ["nous", "upstage/solar-mini-4-5:free"],
    ["nous", "openai/claude-sonnet-5-5"],
    ["nous", "OpenAI/gpt-6.2-sol"],
    ["nous", "gpt-6.2-sol"],
    ["openrouter", "deepseek/deepseek-r1-distill-llama-70b"],
    ["openai-api", "ft:gpt-4o-mini-2024-07-18:acme::abc123"],
    ["OPENAI-API", "GPT-4O"],
  ];
  for (const [provider, model] of neutral) {
    assert.equal(makerOf(provider, model), null, `${provider}|${model}`);
  }
});

test("clear space and readable floor hold for chip (13, 5) and list row (16, 12)", () => {
  const ids = Object.keys(MAKERS) as MakerId[];
  for (const id of ids) {
    const s = MAKERS[id].shape;
    if (!s) continue;
    const [, , w, h] = frameOf(s).split(" ").map(Number);
    assert.equal(w, h, `${id}: square frame`);
    for (const [slot, room] of [[13, 5], [16, 12]] as const) {
      const drawn = drawnSize(s, slot, room);
      if (drawn === null) continue;
      const [sw, sh] = seenSize(s, drawn);
      assert.ok(Math.min(sw, sh) >= SMALLEST_MARK, `${id} in (${slot},${room})`);
      assert.ok((slot - sw) / 2 + room >= s.clear * Math.max(sw, sh) - 1e-9, `${id} clear space`);
    }
  }
  assert.ok(markOf("openai") && drawnSize(markOf("openai")!, 13, 5)! >= 11);
  assert.ok(markOf("anthropic") && drawnSize(markOf("anthropic")!, 16, 12)! >= 13);
  assert.ok(markOf("google") && drawnSize(markOf("google")!, 16, 12)! >= 12);
  assert.equal(markOf("meta"), null);
  assert.equal(markOf("xai"), null);
});

test("MakerMark is only imported and mounted in CrewRuntime.tsx, never in talks, chat lists, or avatars", () => {
  const root = join(import.meta.dirname, "..", "src");
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? walk(p) : /\.tsx?$/.test(e.name) ? [p] : [];
  });
  const files = walk(root);
  const importers = files.filter((p) => !p.endsWith("/MakerMark.tsx") && /\bMakerMark\b/.test(readFileSync(p, "utf8")));
  assert.deepEqual(importers.map((p) => p.slice(root.length + 1)), ["components/CrewRuntime.tsx"]);
});
