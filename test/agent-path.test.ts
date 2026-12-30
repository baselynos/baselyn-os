// The agent key opens /os/api/agent/* and nothing else, however the path is written: a path with dot segments, encoded
// dots or backslashes (which the router would clean up into an owner route) is refused before anything else runs.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, configure, sandbox, start, stop, type Box } from "./helpers.ts";

let box: Box, srv: ChildProcess;
before(async () => { box = await sandbox(); configure(box, (c) => { c.features = { music: true }; }); srv = await start(box); });
after(async () => { await stop(srv); });

/** A request sent exactly as written (fetch would clean the path up first). */
const raw = (method: string, path: string, headers: Record<string, string> = {}) => new Promise<number>((done, fail) => {
  const u = new URL(box.base);
  const r = request({ host: u.hostname, port: u.port, method, path, headers: { host: u.host, ...headers } }, (res) => { res.resume(); done(res.statusCode ?? 0); });
  r.on("error", fail); r.end();
});

test("an agent key can't reach an owner route through a path the router would clean up", async () => {
  const key = { authorization: `Bearer ${AGENT_KEY}` };
  assert.equal(await raw("GET", "/os/api/agent/music", key), 200, "its own route still works");
  for (const p of ["/os/api/agent/../music", "/os/api/agent/%2e%2e/music", "/os/api/agent/%2E%2E/music", "/os/api/agent/..%2fmusic", "/os/api/agent/.\\..\\music", "/os/api/agent/./../features"]) {
    const s = await raw("GET", p, key);
    assert.ok(s === 400 || s === 403 || s === 404, `${p} answered ${s}`);
  }
});
