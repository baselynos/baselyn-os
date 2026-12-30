// Who gets the live channel (/os/api/notify/stream), now that it carries Crew's live updates too: the owner with
// Notifications or Crew on; anyone else only with Notifications on. With Notifications off it carries nothing of
// notifications (no count in hello), only Crew's events; with both off there's no channel, and one already open is let go.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { join } from "node:path";
import { TOKEN, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { fakeHermes, now } from "./fake-hermes-state.ts";

const VIEWER = "viewer-" + "v".repeat(40);
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, h: ReturnType<typeof fakeHermes>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async <T,>(fn: () => T, ok: (v: T) => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  for (;;) { const v = fn(); if (ok(v)) return v; if (Date.now() > end) throw new Error(`timed out; last: ${JSON.stringify(v)}`); await sleep(50); }
};
/** Open the channel as one sign-in: its status, the events so far, and whether the server has ended it. */
async function channel(tab: string, cookie: string) {
  const ctrl = new AbortController();
  const r = await fetch(`${box.base}/os/api/notify/stream?tab=${tab}`, { headers: { cookie: `bwos=${cookie}` }, signal: ctrl.signal });
  const out = { status: r.status, events: [] as { event: string; data: any }[], ended: false, close: () => ctrl.abort() };
  if (r.ok && r.body) (async () => {
    const dec = new TextDecoder();
    let buf = "";
    try {
      for await (const c of r.body as any) {
        buf += dec.decode(c, { stream: true });
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const ev = block.match(/^event: (.*)$/m)?.[1], data = block.match(/^data: (.*)$/m)?.[1];
          if (ev && data) out.events.push({ event: ev, data: JSON.parse(data) });
        }
      }
      out.ended = true;
    } catch {}
  })();
  else await r.body?.cancel();
  return out;
}
const switches = (f: Record<string, boolean>) => api.put("/os/api/features", f);

before(async () => {
  box = await sandbox();
  const home = join(box.dir, "hermes");
  h = fakeHermes(home);
  h.session("walk", "discord"); h.say("walk", "user", "notes?", now() - 600); h.say("walk", "assistant", "Here.", now() - 590);
  const url = await h.listen();
  configure(box, (cfg) => { cfg.hermes = { api: url, profiles: [{ id: "default", name: "Mira" }] }; });
  srv = await start(box, { BWOS_HERMES_HOME: home, HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24), BWOS_USERS: `reader:viewer:${VIEWER}` });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); h?.close(); });

test("Notifications on: the owner and a view-only sign-in both have the channel, with the bell's count", async () => {
  const own = await channel("scope-owner-1", TOKEN), view = await channel("scope-view-1", VIEWER);
  assert.deepEqual([own.status, view.status], [200, 200]);
  await until(() => own.events.length + view.events.length, (n) => n >= 2);
  assert.equal(typeof own.events[0].data.unread, "number");
  assert.equal(typeof view.events[0].data.unread, "number");
  own.close(); view.close();
});

test("Notifications off, Crew on: the owner's channel carries Crew alone; a view-only sign-in has none", async () => {
  assert.equal((await switches({ notifications: false })).status, 200);
  try {
    const view = await channel("scope-view-2", VIEWER);
    assert.equal(view.status, 404, "view-only: no channel");
    const own = await channel("scope-owner-2", TOKEN);
    assert.equal(own.status, 200);
    await until(() => own.events.length, (n) => n >= 1);
    assert.deepEqual(Object.keys(own.events[0].data), ["tab"], "hello says nothing of notifications");
    // Crew's own events still come: the Crew list hears a mark change
    assert.equal((await api.post("/os/api/notify/presence", { tab: "scope-owner-2", focused: true, where: "agents" })).status, 200);
    assert.equal((await api.post("/os/api/comms/default/sessions/walk/mark", { pinned: true })).status, 200);
    await until(() => own.events.some((e) => e.event === "crew-chats"), Boolean);
    assert.deepEqual(own.events.filter((e) => e.event !== "crew-chats" && e.event !== "hello"), [], "no note, no sync");

    // Crew switched off as well: that channel is let go, and no new one opens
    assert.equal((await switches({ crew: false })).status, 200);
    await until(() => own.ended, Boolean);
    assert.equal((await channel("scope-owner-3", TOKEN)).status, 404, "both off: no channel");
  } finally { await switches({ notifications: true, crew: true }); }
});

test("Notifications on, Crew off: the channel is the bell's, as it always was", async () => {
  assert.equal((await switches({ crew: false })).status, 200);
  try {
    const own = await channel("scope-owner-4", TOKEN), view = await channel("scope-view-4", VIEWER);
    assert.deepEqual([own.status, view.status], [200, 200]);
    await until(() => own.events.length, (n) => n >= 1);
    assert.equal(typeof own.events[0].data.unread, "number");
    own.close(); view.close();
  } finally { await switches({ crew: true }); }
});

test("Notifications on: a view-only sign-in's channel never carries Crew's list events, whatever it says it's looking at", async () => {
  const own = await channel("scope-owner-5", TOKEN), view = await channel("scope-view-5", VIEWER);
  assert.deepEqual([own.status, view.status], [200, 200]);
  await until(() => own.events.length + view.events.length, (n) => n >= 2);
  const said = await fetch(`${box.base}/os/api/notify/presence`, { method: "POST", headers: { cookie: `bwos=${VIEWER}`, "content-type": "application/json" }, body: JSON.stringify({ tab: "scope-view-5", focused: true, where: "agents" }) });
  await said.body?.cancel();
  assert.equal((await api.post("/os/api/notify/presence", { tab: "scope-owner-5", focused: true, where: "agents" })).status, 200);
  assert.equal((await api.post("/os/api/comms/default/sessions/walk/mark", { pinned: false })).status, 200);
  await until(() => own.events.some((e) => e.event === "crew-chats"), Boolean);
  await sleep(300);
  assert.deepEqual(view.events.filter((e) => e.event === "crew-chats"), [], `view-only heard Crew (its presence call answered ${said.status})`);
  own.close(); view.close();
});
