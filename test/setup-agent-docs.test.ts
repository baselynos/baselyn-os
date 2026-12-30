import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const ROOT = resolve(import.meta.dirname, "..");

test("setup.mjs writes consistent AGENTS.md, bwos-guide skills, and Claude/Codex pointers including phonePages", () => {
  const home = mkdtempSync(join(tmpdir(), "bwos-setup-docs-"));
  try {
    const core = join(home, "joel-os-core");
    mkdirSync(join(core, "scripts"), { recursive: true });
    mkdirSync(join(home, ".hermes"), { recursive: true });
    const sheetPath = join(home, "sheet.json");
    writeFileSync(sheetPath, JSON.stringify({
      name: "joel-os",
      product: "Joel OS",
      owner: "Joel",
      pronoun: "he",
      timezone: "America/Los_Angeles",
      port: 4100,
      agent: { name: "JoelBot", hermesApi: "http://127.0.0.1:8642" },
    }));

    execFileSync(process.execPath, [
      join(ROOT, "deploy/template/setup.mjs"),
      "--sheet", sheetPath,
      "--core", core,
    ], {
      env: { ...process.env, HOME: home },
      stdio: "pipe",
    });

    const agentsMd = readFileSync(join(home, ".config/joel-os/AGENTS.md"), "utf8");
    assert.match(agentsMd, /bwos_capabilities/);
    assert.match(agentsMd, /addons\/<id>\//);
    assert.match(agentsMd, /phonePlaces/);
    assert.match(agentsMd, /phonePages/);
    assert.match(agentsMd, /server\/app-line\/pages\/README\.md/);
    assert.match(agentsMd, /blockedPaths/);
    assert.match(agentsMd, /childEnv/);

    const hermesSkill = readFileSync(join(home, ".hermes/skills/bwos-guide/SKILL.md"), "utf8");
    const claudeSkill = readFileSync(join(home, ".claude/skills/bwos-guide/SKILL.md"), "utf8");
    assert.equal(hermesSkill, claudeSkill);
    assert.match(hermesSkill, /name: bwos-guide/);
    assert.match(hermesSkill, /Joel OS/);
    assert.match(hermesSkill, /phonePages/);
    assert.match(hermesSkill, /bwos_capabilities/);

    const claudeMd = readFileSync(join(home, ".claude/CLAUDE.md"), "utf8");
    const codexMd = readFileSync(join(home, ".codex/AGENTS.md"), "utf8");
    assert.match(claudeMd, /@~\/\.config\/joel-os\/AGENTS\.md/);
    assert.match(codexMd, /~\/\.config\/joel-os\/AGENTS\.md/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
