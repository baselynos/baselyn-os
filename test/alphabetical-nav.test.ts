import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { alphabeticalNav, homeFirstAlphabeticalNav } from "../src/lib/navigation.ts";

test("label sort: case/accent/natural numbers, stable equal labels, Command first; no mutation", () => {
  const input = Object.freeze([
    { id: "command", label: "Command" },
    { id: "agents", label: "Crew" },
    { id: "calendar", label: "Calendar" },
    { id: "b", label: "École 10" },
    { id: "a", label: "ecole 2" },
    { id: "tie", label: "ECOLE 2", hidden: true },
  ]);
  assert.deepEqual(alphabeticalNav(input).map((r) => r.id), ["calendar", "command", "agents", "a", "tie", "b"]);
  assert.equal(input[0].id, "command");
  assert.equal(alphabeticalNav(input)[3], input[4]);
  assert.deepEqual(homeFirstAlphabeticalNav(input).map((r) => r.id), ["command", "calendar", "agents", "a", "tie", "b"]);
  const noHome = input.filter((r) => r.id !== "command");
  assert.deepEqual(homeFirstAlphabeticalNav(noHome), alphabeticalNav(noHome));
});

test("server config validates optional instance.navSort", () => {
  const dir = mkdtempSync(join(tmpdir(), "nav-config-"));
  try {
    for (const [value, want] of [[undefined, undefined], ["custom", "custom"], ["alphabetical", "alphabetical"], ["invalid", undefined]] as const) {
      const path = join(dir, "config.json");
      writeFileSync(path, JSON.stringify({ host: "127.0.0.1", port: 4100, instance: value === undefined ? {} : { navSort: value }, library: { root: dir } }));
      const r = spawnSync(process.execPath, ["--input-type=module", "-e", "const {config}=await import('./server/config.ts');console.log(JSON.stringify(config.instance.navSort ?? null))"], {
        cwd: join(import.meta.dirname, ".."),
        env: { ...process.env, BWOS_CONFIG: path },
        encoding: "utf8",
      });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(JSON.parse(r.stdout), want ?? null);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
