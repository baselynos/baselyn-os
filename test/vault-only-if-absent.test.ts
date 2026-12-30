// The Vault's "only if absent" write (server/vault.ts setVar's ifAbsent; fix pass 2, C3): the secret card asks for it
// when the owner wasn't warned that a key is there, so a key that turned up since the card was read is never written
// over. A name already set: VarThere, nothing written, no backup made; a name that isn't: written as usual. quote() and
// the rest of how a value is written are as before. Made-up values in a throwaway OS folder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { configure, sandbox, sandboxEnv } from "./helpers.ts";

const REPO = resolve(import.meta.dirname, "..");

test("setVar with ifAbsent: a name already set is refused and the file is left as it was; a new name is written", async () => {
  const box = await sandbox();
  try {
    configure(box, (c) => { c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Ada" }] }; });
    const env = join(box.dir, "home", ".hermes", ".env");
    mkdirSync(dirname(env), { recursive: true });
    const first = "# made up\nMADE_UP_THERE=made-up-first\n";
    writeFileSync(env, first, { mode: 0o600 });
    const script = join(box.dir, "run.mjs");
    writeFileSync(script, `const v = await import(${JSON.stringify(join(REPO, "server", "vault.ts"))});
const out = [];
try { v.setVar("default", "MADE_UP_THERE", "made-up-second", { ifAbsent: true }); out.push("wrote"); } catch (e) { out.push(e instanceof v.VarThere ? "there" : "other"); }
out.push(String(${JSON.stringify(env)} && (await import("node:fs")).readdirSync(${JSON.stringify(dirname(env))}).filter((f) => f.startsWith(".env.bak-bwos-")).length));
v.setVar("default", "MADE_UP_NEW", "made-up-new", { ifAbsent: true });
out.push("added");
v.setVar("default", "MADE_UP_THERE", "made-up-third");
out.push("replaced");
console.log(JSON.stringify(out));
`);
    const r = spawnSync(process.execPath, [script], {
      encoding: "utf8", env: { ...sandboxEnv(box), BWOS_CONFIG: join(box.dir, "config.json"), BWOS_DATA: join(box.dir, "data"), NODE_ENV: "test" },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout.trim().split("\n").at(-1)!), ["there", "0", "added", "replaced"], "refused, and no backup for a write that didn't happen");
    const text = readFileSync(env, "utf8");
    assert.match(text, /^MADE_UP_THERE=made-up-third$/m, "without ifAbsent it replaces as before");
    assert.match(text, /^MADE_UP_NEW=made-up-new$/m);
    assert.ok(text.startsWith("# made up\n"));
    assert.ok(readdirSync(dirname(env)).some((f) => f.startsWith(".env.bak-bwos-")));
  } finally { rmSync(box.dir, { recursive: true, force: true }); }
});
