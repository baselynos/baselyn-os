// A place to stream on a share link (server/share-limits.ts streamSlot): taken only while the visitor is still there, and
// let go exactly once, whichever way the answer ends. A visitor who left before a place was taken never holds one (an
// answer that has closed never says so again: a place taken for it would be held for good, and after enough of them every
// share link would answer "busy").
import assert from "node:assert/strict";
import { request, createServer, type ServerResponse } from "node:http";
import { rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { sandbox, useSandbox } from "./helpers.ts";

const box = await sandbox();
useSandbox(box);
const { streamSlot, streamsInUse } = await import("../server/share-limits.ts");
after(() => rmSync(box.dir, { recursive: true, force: true }));

/** One request to a throwaway server whose handler runs `h` (resolved with what the handler saw). */
async function once<T>(h: (res: ServerResponse, gone: Promise<void>) => Promise<T>, leave: boolean): Promise<T> {
  let result!: Promise<T>;
  const server = createServer((req, res) => {
    const gone = new Promise<void>((done) => req.once("close", () => done()));
    result = h(res, gone);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((done) => {
    const req = request({ port, host: "127.0.0.1", path: "/" }, (res) => { res.resume(); res.on("end", () => done()); });
    req.on("error", () => done());
    req.end();
    if (leave) setTimeout(() => { req.destroy(); done(); }, 50);
  });
  // (the handler has the request by now: wait for what it decided)
  for (let i = 0; i < 200 && !result; i++) await new Promise((go) => setTimeout(go, 5));
  const out = await result;
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
  return out;
}

test("a visitor who already left gets no place, and nothing is held", async () => {
  const before = streamsInUse();
  const took = await once(async (res, gone) => {
    await gone; // the visitor went away first
    await new Promise((go) => setTimeout(go, 20));
    return streamSlot(res);
  }, true);
  assert.equal(took, false);
  assert.equal(streamsInUse(), before);
});

test("a place taken is let go once when the answer finishes, and once when the visitor leaves mid-answer", async () => {
  const before = streamsInUse();
  const finished = await once(async (res) => {
    const took = streamSlot(res);
    const held = streamsInUse();
    res.end("done");
    await new Promise((go) => setTimeout(go, 30));
    return { took, held };
  }, false);
  assert.deepEqual(finished, { took: true, held: before + 1 });
  assert.equal(streamsInUse(), before);
  const left = await once(async (res, gone) => {
    const took = streamSlot(res);
    res.write("part");
    await gone;
    await new Promise((go) => setTimeout(go, 30));
    res.destroy(); // close, after the visitor is gone: let go already, never twice
    await new Promise((go) => setTimeout(go, 10));
    return took;
  }, true);
  assert.equal(left, true);
  assert.equal(streamsInUse(), before, "let go exactly once");
});
