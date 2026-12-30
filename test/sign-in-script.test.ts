// deploy/vm/sign-in.sh: gives a person their own sign-in in the env file's BWOS_USERS, or takes it away, without the code
// ever being printed, and without touching anything else in the file (the owner's BWOS_TOKEN above all).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dirname, "..", "deploy", "vm", "sign-in.sh");
const CODE = "abcd1-23456-7890a-bcdef-01234-56789";
const run = (env: string, args: string[], input = "") => spawnSync("bash", [SCRIPT, ...args], { input, encoding: "utf8", env: { ...process.env, BWOS_ENV: env } });

test("add, refuse, remove: only the BWOS_USERS line changes, the code is never printed, the file stays 600", () => {
  const dir = mkdtempSync(join(tmpdir(), "bwos-signin-")), env = join(dir, "env");
  const before = "BWOS_TOKEN=owner-secret-xxxxxxxxxxxxxxxxxxxxxxxx\nHERMES_KEY_OTTO=abc\n";
  writeFileSync(env, before, { mode: 0o600 });

  const add = run(env, ["add", "kira", "family"], CODE);
  assert.equal(add.status, 0, add.stderr);
  assert.ok(!(add.stdout + add.stderr).includes(CODE), "the code is never printed");
  assert.equal(readFileSync(env, "utf8"), `${before}BWOS_USERS=kira:family:${CODE}\n`);
  assert.equal(statSync(env).mode & 0o777, 0o600);
  assert.ok(readdirSync(dir).some((f) => f.startsWith("env.bak-")), "the file before the change is kept");

  for (const [args, input, why] of [
    [["add", "kira", "viewer"], CODE + "x", "a second sign-in for the same name"],
    [["add", "robin", "caller"], "short", "a short code"],
    [["add", "robin", "caller"], "has,comma-xxxxxxxxxxxxxxxxxxxxxxxxx", "a comma in the code"],
    [["add", "robin", "admin"], CODE, "an unknown role"],
    [["add", "Robin", "caller"], CODE, "a name that isn't lowercase"],
    [["remove", "nobody"], "", "a name with no sign-in"],
  ] as [string[], string, string][]) {
    const r = run(env, args, input);
    assert.notEqual(r.status, 0, why);
    assert.match(r.stderr, /nothing changed|usage/, why);
  }
  assert.equal(readFileSync(env, "utf8"), `${before}BWOS_USERS=kira:family:${CODE}\n`, "nothing changed by the refusals");

  // a quoted line gets the new entry inside its quotes
  writeFileSync(env, `${before}BWOS_USERS="bruce:owner:${"z".repeat(28)}"\n`, { mode: 0o600 });
  assert.equal(run(env, ["add", "kira", "family"], CODE).status, 0);
  assert.equal(readFileSync(env, "utf8"), `${before}BWOS_USERS="bruce:owner:${"z".repeat(28)},kira:family:${CODE}"\n`);
  assert.equal(run(env, ["remove", "kira"]).status, 0);
  assert.equal(readFileSync(env, "utf8"), `${before}BWOS_USERS="bruce:owner:${"z".repeat(28)}"\n`);
  assert.equal(run(env, ["remove", "bruce"]).status, 0);
  assert.equal(readFileSync(env, "utf8"), before, "the last one out takes the line with it");
});
