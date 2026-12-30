// Which OS the `bwos` tool talks to (scripts/bwos-lib.mjs baseUrl): said outright, saved on this computer, or this
// machine's own. Each case is a process of its own with a home of its own.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const LIB = pathToFileURL(join(import.meta.dirname, "..", "scripts", "bwos-lib.mjs")).href;

test("the tool's address: BWOS_URL, then the saved one, then this machine", (t) => {
  const home = mkdtempSync(join(tmpdir(), "bwos-address-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const at = (env: Record<string, string> = {}) => execFileSync(process.execPath, ["--input-type=module", "-e", `import { baseUrl } from ${JSON.stringify(LIB)}; process.stdout.write(baseUrl())`],
    { env: { PATH: process.env.PATH, HOME: home, ...env }, encoding: "utf8" });
  const here = "http://127.0.0.1:4100", saved = "https://os.example.com";
  assert.equal(at(), here);
  mkdirSync(join(home, ".config", "bwos"), { recursive: true });
  const save = (text: string) => writeFileSync(join(home, ".config", "bwos", "url"), text);
  save(saved + "/\n");
  assert.equal(at(), saved);
  assert.equal(at({ BWOS_URL: "http://10.0.0.2:4100/" }), "http://10.0.0.2:4100");
  assert.equal(at({ BWOS_KEYCHAIN: "another-os-agent" }), here, "another OS's key never goes to the saved address");
  for (const bad of ["", "not an address", "file:///etc/passwd", "https://me:secret@os.example.com"]) { save(bad); assert.equal(at(), here, bad); }
  // On the machine the OS runs on, it is always that machine's own.
  save(saved);
  mkdirSync(join(home, ".config", "bruce-works-os"));
  writeFileSync(join(home, ".config", "bruce-works-os", "env"), "BWOS_AGENT_KEYS=scout:0123\n");
  assert.equal(at(), here);
});
