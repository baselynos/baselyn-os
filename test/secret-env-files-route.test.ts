// The OS's env file where BWOS_ENV puts it, not beside the config (fix pass 2, G2): Files refuses it and everything the
// secret card's write leaves beside it (its kept copies, its lock), however it's asked for (read, raw, a listing's
// download), while an ordinary file in the same folder opens. Made-up values in a throwaway OS.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";

const VALUE = "ZQXcustom-env-made-up-value";
let box: Box, srv: ChildProcess;
before(async () => {
  box = await sandbox();
  const work = join(box.dir, "work"), keys = join(work, "keys");
  mkdirSync(keys, { recursive: true });
  writeFileSync(join(keys, "service.env"), `XAI_API_KEY='${VALUE}'\n`, { mode: 0o600 });
  writeFileSync(join(keys, "service.env.bak-bwos-1765000000000"), `XAI_API_KEY='${VALUE}-old'\n`, { mode: 0o600 });
  writeFileSync(join(keys, ".service.env.lock"), "", { mode: 0o600 });
  writeFileSync(join(keys, ".service.env.tmp-bwos-made-up"), `XAI_API_KEY='${VALUE}-tmp'\n`, { mode: 0o600 });
  writeFileSync(join(keys, "notes.txt"), "an ordinary file\n");
  configure(box, (c) => { c.workspaces = [{ name: "Work", path: work }]; });
  srv = await start(box, { BWOS_ENV: join(keys, "service.env") });
});
after(async () => { if (srv) await stop(srv); });

test("Files refuses the env file BWOS_ENV names, its kept copies, its lock and a temp file beside it", async () => {
  const get = async (path: string) => { const r = await fetch(box.base + path, { headers: { cookie: `bwos=${TOKEN}` } }); return { status: r.status, text: await r.text() }; };
  for (const route of ["read", "raw"]) assert.equal((await get(`/os/api/files/${route}?ws=0&path=keys/notes.txt`)).status, 200, `${route}: an ordinary file opens`);
  for (const name of ["service.env", "service.env.bak-bwos-1765000000000", ".service.env.lock", ".service.env.tmp-bwos-made-up"]) {
    for (const route of ["read", "raw"]) {
      const r = await get(`/os/api/files/${route}?ws=0&path=${encodeURIComponent(`keys/${name}`)}`);
      assert.equal(r.status, 403, `${route} ${name}: ${r.text.slice(0, 120)}`);
      assert.ok(!r.text.includes(VALUE), `${route} ${name}`);
    }
  }
});
