// The Vault (server/vault.ts): a value that replaces one already there is written exactly as given, even when it holds
// the characters a replacement string treats as special ($&, $`, $'). Found by the Messages review (round 1, D3): Save
// to Vault from a locked note goes through the same setVar. One throwaway OS; every value is made up.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, type Box } from "./helpers.ts";

let box: Box, srv: ChildProcess;
before(async () => {
  box = await sandbox();
  configure(box, (c) => { c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Ada" }] }; });
  srv = await start(box);
});
after(async () => { if (srv) await stop(srv); });

test("replacing a variable keeps $&, $` and $' exactly as typed", async () => {
  const api = client(box), env = () => readFileSync(join(box.dir, "home", ".hermes", ".env"), "utf8");
  assert.equal((await api.put("/os/api/vault/default/vars", { name: "SHOP_TOKEN", value: "first" })).status, 200);
  assert.equal((await api.put("/os/api/vault/default/vars", { name: "OTHER_ONE", value: "stays" })).status, 200);
  for (const value of ["p$&q", "before$`after", "end$'tail", "all$&$`$'three"]) {
    const r = await api.put("/os/api/vault/default/vars", { name: "SHOP_TOKEN", value });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const line = env().split("\n").find((l) => l.startsWith("SHOP_TOKEN="));
    // (how the Vault writes a value with symbols: in single quotes, with only \\ and \' escaped, the way python-dotenv
    // gives it back exactly; test/vault-dotenv.test.ts reads it back with python-dotenv itself)
    const quoted = `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
    assert.equal(line, `SHOP_TOKEN=${quoted}`, value);
    assert.ok(env().includes("OTHER_ONE=stays"), "the rest of the file is as it was");
    assert.equal(env().split("\n").filter((l) => l.startsWith("SHOP_TOKEN=")).length, 1);
  }
});
