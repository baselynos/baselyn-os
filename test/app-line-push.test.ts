import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { configure, sandbox, useSandbox } from "./helpers.ts";

const box = await sandbox();
const dir = join(box.dir, "sockets");
mkdirSync(dir, { mode: 0o700 });
const path = join(dir, "os.sock");
configure(box, (c) => {
  c.appLine = { osSocket: path, adminSocket: join(dir, "admin.sock") };
  c.features = { appLine: true };
});
useSandbox(box);
const key = "47".repeat(32);
process.env.BWOS_APP_LINE_LOCAL_KEY = key;

const N = await import("../server/notify.ts");
const { buildAddonPushMap, pushForNotification } = await import("../server/app-line/push.ts");

test("add-on categories cannot shadow core categories or another add-on, including bell-only categories", () => {
  const bell = { label: "Test", urgency: "normal", push: "on", hint: "" } as const;
  const app = { category: "needs", area: "sample" } as const;
  assert.throws(() => buildAddonPushMap([{ id: "first", notify: { crew: bell } }]), /first.*crew.*core/);
  assert.throws(() => buildAddonPushMap([
    { id: "first", notify: { calls: bell } },
    { id: "second", notify: { calls: { ...bell, app } } },
  ]), /first.*second.*calls/);
  assert.deepEqual([...buildAddonPushMap([{ id: "first", notify: { calls: { ...bell, app }, other: bell } }])], [["calls", app]]);
});

test("phone open paths are opaque relative paths and core notices ignore them", () => {
  const appPath = "texts/CONV-12345678";
  assert.equal(N.safeAppPath(appPath), appPath);
  for (const path of ["", "/texts", "texts/../contacts", "texts/..", "texts?key=1", "texts#part", "texts/a b",
    "texts/a\n", "texts/a\x00", "texts/%2F", "texts\\foo", "x".repeat(161)]) {
    assert.equal(N.safeAppPath(path), undefined, JSON.stringify(path));
  }
  assert.deepEqual(pushForNotification({ category: "system", title: "Sample", body: "", appPath }, null)?.open, { kind: "today" });
});

test("a retryable phone push waits for a matching relay acceptance and never stores a second bell notice", { timeout: 15_000 }, async (t) => {
  const { listenForLine, OS_RESOURCE } = await import("../server/app-line/transport.ts");
  const { attach } = await import("../server/app-line/socket.ts");
  const { connectLocal } = await import("../server/app-line/local.ts");
  const stop = await listenForLine(attach);
  assert.ok(stop);
  t.after(stop);
  const input = { category: "system", title: "Sample", key: "confirm", appPush: false } as const;
  const bell = N.notify(input);
  assert.ok(bell);
  assert.equal(await N.deliverAppPush(input), false, "a disconnected relay has accepted nothing");

  const legacy = await connectLocal(path, OS_RESOURCE, "os", key);
  t.after(() => legacy.terminate());
  const legacyFrame = once(legacy, "message");
  assert.equal(await N.deliverAppPush({ ...input, pushId: "delivery-1" }), true, "older relays confirm on write");
  assert.equal(JSON.parse(String((await legacyFrame)[0])).id, undefined);
  const closed = once(legacy, "close");
  legacy.close();
  await closed;

  const ws = await connectLocal(path, OS_RESOURCE, "os", key, { pushAck: true });
  t.after(() => ws.terminate());
  async function attempt() {
    const message = once(ws, "message");
    const result = N.deliverAppPush({ ...input, pushId: "delivery-1" });
    const frame = JSON.parse(String((await message)[0]));
    assert.equal(frame.t, "push.notify");
    assert.equal(frame.note.title, input.title);
    assert.equal(frame.id, "delivery-1");
    return { frame, result };
  }
  const refused = await attempt();
  // Neither an unrelated id nor a negative acknowledgement confirms this attempt.
  ws.send(JSON.stringify({ t: "push.result", id: "unrelated", ok: true }));
  ws.send(JSON.stringify({ t: "push.result", id: refused.frame.id, ok: false }));
  assert.equal(await refused.result, false);
  const accepted = await attempt();
  assert.equal(refused.frame.id, accepted.frame.id);
  ws.send(JSON.stringify({ t: "push.result", id: accepted.frame.id, ok: true }));
  assert.equal(await accepted.result, true);
  const interrupted = await attempt();
  ws.close();
  assert.equal(await interrupted.result, false);
  assert.deepEqual(N.list().items.map(({ id }) => id), [bell.id]);
});

test("the add-on can limit where a push opens and a keyed retry collapses the same alert", () => {
  const bell = { label: "Test", urgency: "normal", push: "on", hint: "" } as const;
  const app = { category: "replies", area: "sample", pathPattern: /^thread\/[A-Z0-9]{8}$/g } as const;
  const apps = buildAddonPushMap([{ id: "sample", notify: { updates: { ...bell, app } } }]);
  const note = { category: "updates" as "system", title: "Sample", body: "", appPath: "thread/ABCD1234" };
  const push = pushForNotification(note, "key", apps);
  assert.deepEqual(push?.open, { kind: "area", id: "sample", path: note.appPath });
  assert.equal(push?.collapseId, "key");
  assert.deepEqual(pushForNotification(note, "key", apps), push);
  assert.deepEqual(pushForNotification({ ...note, appPath: "thread/AlexSmith" }, null, apps)?.open, { kind: "area", id: "sample" });
});
