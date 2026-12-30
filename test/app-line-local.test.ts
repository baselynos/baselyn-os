import assert from "node:assert/strict";
import { once } from "node:events";
import { chmodSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { WebSocket, WebSocketServer } from "ws";
import { acceptLocal, connectLocal, listenLocal, localProof, privateSocketPath } from "../server/app-line/local.ts";

const key = "41".repeat(32);
const resource = "/internal/os/v1";

test("a socket path inside proc is rejected before touching the filesystem", () => {
  assert.throws(() => privateSocketPath("/proc/phone-line/os.sock"), /Invalid local socket path/);
});

async function fixture(t: TestContext, onUpgrade: (ws: WebSocket, authorization: string | undefined) => void, name = "admin.sock") {
  const dir = mkdtempSync(join(tmpdir(), "bwos-auth-"));
  const path = join(dir, "private", name);
  const server = createServer();
  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => wss.handleUpgrade(req, socket, head, (ws) => onUpgrade(ws, req.headers.authorization)));
  t.after(() => {
    for (const ws of wss.clients) ws.terminate();
    wss.close();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await listenLocal(server, path);
  return path;
}

for (const [channel, url] of [["admin", resource], ["os", "/os/api/app-line/local"]] as const) {
  test(`a fake ${channel} listener gets only a fresh nonce`, { timeout: 15_000 }, async (t) => {
    const messages: unknown[] = [];
    let authorization: string | undefined;
    const path = await fixture(t, (ws, header) => {
      authorization = header;
      ws.on("message", (raw) => {
        messages.push(JSON.parse(raw.toString()));
        ws.send(JSON.stringify({ t: "challenge", nonce: "42".repeat(32), proof: "00".repeat(32) }));
      });
    }, `${channel}.sock`);
    const checkout = process.env.BWOS_TEST_LINE_SOURCE;
    const connect = channel === "os" && checkout ? (await import(join(checkout, "home/src/local.ts"))).connectLocal : connectLocal;
    await assert.rejects(connect(path, url, channel, key));
    assert.equal(authorization, undefined);
    assert.equal(messages.length, 1);
    assert.deepEqual(Object.keys(messages[0] as object).sort(), ["nonce", "t", "v"]);
    assert.match((messages[0] as { nonce: string }).nonce, /^[a-f0-9]{64}$/);
    assert.equal(statSync(dirname(path)).mode & 0o777, 0o700);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    chmodSync(path, 0o666);
    await assert.rejects(connect(path, url, channel, key), /must be private/);
    chmodSync(path, 0o600);
    chmodSync(dirname(path), 0o755);
    await assert.rejects(connect(path, url, channel, key), /directory must be private/);
  });
}

test("listener blocks a prior connection's proof and proofs for another channel", { timeout: 15_000 }, async (t) => {
  let accepted = 0;
  const path = await fixture(t, (ws) => { void acceptLocal(ws, "admin", key).then(() => accepted++, () => {}); });
  const client = "43".repeat(32);
  async function challenge() {
    const ws = new WebSocket("ws://localhost" + resource, { createConnection: () => createConnection(path) });
    await once(ws, "open");
    const next = once(ws, "message");
    ws.send(JSON.stringify({ t: "hello", v: 1, nonce: client }));
    const [raw] = await next;
    const salt = JSON.parse(raw.toString());
    assert.equal(salt.proof, localProof(key, "admin", "listener", client, salt.nonce));
    return { ws, nonce: salt.nonce as string };
  }
  const first = await challenge();
  const proof = localProof(key, "admin", "connector", client, first.nonce);
  const ready = once(first.ws, "message");
  first.ws.send(JSON.stringify({ t: "authenticate", proof }));
  assert.deepEqual(JSON.parse(String((await ready)[0])), { t: "ready" });
  const firstClosed = once(first.ws, "close");
  first.ws.close();
  await firstClosed;

  const replay = await challenge();
  assert.notEqual(first.nonce, replay.nonce);
  const replayClosed = once(replay.ws, "close");
  replay.ws.send(JSON.stringify({ t: "authenticate", proof }));
  await replayClosed;
  await assert.rejects(connectLocal(path, resource, "os", key));
  assert.equal(accepted, 1);
});
