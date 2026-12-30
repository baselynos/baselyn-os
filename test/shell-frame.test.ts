// The pages Node serves whole (the shell and the sign-in page) can only be framed by the OS itself, the same rule the
// front door (deploy/vm/Caddyfile, X-Frame-Options SAMEORIGIN) already sends: an OS reached straight on its own port
// (127.0.0.1, a test, a host with no proxy in front) can't be put inside someone else's page. The OS still frames its
// own pages (an invoice, a PDF), which 'self' allows. Messages' fix list, D2.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { fakeDist, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import type { ChildProcess } from "node:child_process";

let box: Box, srv: ChildProcess;
before(async () => { box = await sandbox(); srv = await start(box, { BWOS_DIST: fakeDist(box) }); });
after(async () => { if (srv) await stop(srv); });

const framing = (r: Response) => [r.headers.get("content-security-policy"), r.headers.get("x-frame-options")];

test("the shell and the sign-in page are framed only by the OS itself", async () => {
  for (const path of ["/", "/?view=messages", "/no/such/page"]) {
    const r = await fetch(box.base + path, { headers: { cookie: `bwos=${TOKEN}` } });
    assert.equal(r.status, 200, path);
    assert.match(await r.text(), /<html/i, path);
    assert.deepEqual(framing(r), ["frame-ancestors 'self'", "SAMEORIGIN"], path);
  }
  const login = await fetch(box.base + "/os/login");
  assert.equal(login.status, 200);
  assert.deepEqual(framing(login), ["frame-ancestors 'self'", "SAMEORIGIN"], "the sign-in page");
});
