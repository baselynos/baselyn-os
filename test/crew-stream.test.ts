// Crew chat streaming when the browser goes away mid-reply (a refresh, a closed tab, a phone switching apps): the OS keeps
// reading Hermes' stream to the end, so Hermes never sees an abandoned stream (it interrupts the run when it does), and the
// end-of-turn hooks still run — here, the "Mira replied" notification.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, hermes: Server;
const H = { finished: 0, cutOff: 0 };

before(async () => {
  hermes = createServer((req, res) => {
    if (req.url?.includes("/sessions/hist/messages")) { // a turn that talked on the way, as Hermes saves it
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ messages: [
        { role: "user", content: "reply to Apple" },
        { role: "assistant", content: "You were right, your Gmail is signed in. Replying in the thread.", tool_calls: [{ id: "c1", function: { name: "browser", arguments: "{}" } }, { id: "c2", function: { name: "browser", arguments: "{}" } }] },
        { role: "tool", tool_call_id: "c1", content: "ok" }, { role: "tool", tool_call_id: "c2", content: "ok" },
        { role: "assistant", content: "Sent. Now saving the skill.", tool_calls: [{ id: "c3", function: { name: "skill_manage", arguments: "{}" } }] },
        { role: "tool", tool_call_id: "c3", content: "saved" },
        { role: "assistant", content: "Done: replied to Bhuvan as founder of Bruce Works LLC." },
      ] }));
    }
    if (!req.url?.endsWith("/chat/stream")) { res.writeHead(200, { "content-type": "application/json" }); return res.end(req.url?.includes("/messages") ? "[]" : "{}"); }
    req.resume();
    res.writeHead(200, { "content-type": "text/event-stream" });
    // a session id starting "ap" is a turn that stops on an approval, the way Hermes' session stream emits one
    const stops = /\/sessions\/ap[^/]*\/chat\/stream$/.test(req.url ?? "");
    const frames = [["run.started", { run_id: "run_1" }], ...Array.from({ length: 6 }, (_, i) => ["assistant.delta", { delta: `w${i} ` }]),
      ...(stops ? [["approval.request", { run_id: "run_1", request_id: "req-7", command: "systemctl --user restart whisper-stt.service", description: "stop/restart system service", choices: ["once", "deny"] }]] : []),
      ["run.completed", { usage: { input_tokens: 10 } }], ["done", {}]];
    let i = 0, over = false;
    res.on("close", () => { if (!over) H.cutOff++; }); // the OS let go before the end: Hermes would interrupt the run here
    const tick = () => {
      if (i >= frames.length) { over = true; H.finished++; return res.end(); }
      const [e, d] = frames[i++];
      res.write(`event: ${e}\ndata: ${JSON.stringify(d)}\n\n`);
      setTimeout(tick, 120);
    };
    tick();
  });
  await new Promise<void>((r) => hermes.listen(0, "127.0.0.1", () => r()));
  box = await sandbox();
  const cfg = JSON.parse(readFileSync(join(box.dir, "config.json"), "utf8"));
  cfg.hermes = { api: `http://127.0.0.1:${(hermes.address() as any).port}`, profiles: [{ id: "default", name: "Mira" }] };
  writeFileSync(join(box.dir, "config.json"), JSON.stringify(cfg));
  srv = await start(box, { HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24) });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); hermes?.close(); });

test("the browser leaving mid-reply doesn't cut Hermes off: the OS reads to the end and the end-of-turn hooks run", async () => {
  const ctrl = new AbortController();
  const r = await fetch(`${box.base}/os/api/comms/default/sessions/s1/stream`, {
    method: "POST", headers: { cookie: `bwos=${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ input: "check the disks" }), signal: ctrl.signal,
  });
  const reader = r.body!.getReader();
  let seen = "";
  while (!/run\.started/.test(seen)) seen += new TextDecoder().decode((await reader.read()).value);
  ctrl.abort(); // the tab refreshed
  for (let i = 0; i < 40 && !H.finished && !H.cutOff; i++) await new Promise((res) => setTimeout(res, 100));
  assert.equal(H.cutOff, 0, "Hermes never sees the stream abandoned (it would interrupt Mira's run)");
  assert.equal(H.finished, 1, "the whole reply was read");
  let got: any[] = [];
  for (let i = 0; i < 20 && !got.length; i++) {
    got = (await api.get("/os/api/notify")).data.items.filter((n: any) => n.category === "crew");
    if (!got.length) await new Promise((res) => setTimeout(res, 100));
  }
  assert.equal(got[0]?.title, "Mira replied", "run.completed still reached the OS after the browser left");
});

test("the stream opens with a short comment on its own, so a compressing proxy (Caddy 2.6 on Helios) passes it through live", async () => {
  const r = await fetch(`${box.base}/os/api/comms/default/sessions/s2/stream`, {
    method: "POST", headers: { cookie: `bwos=${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ input: "x".repeat(900) }),
  });
  const reader = r.body!.getReader();
  const dec = new TextDecoder();
  assert.equal(dec.decode((await reader.read()).value), ": open\n\n", "the first bytes are the comment alone, well under Caddy's 512-byte threshold");
  let rest = "";
  for (;;) { const { value, done } = await reader.read(); if (done) break; rest += dec.decode(value); }
  assert.match(rest, /^event: run\.started/, "Hermes' events follow, untouched");
  assert.match(rest, /event: run\.completed/);
});

test("history keeps what she said between tool calls in order with the tools, like Discord", async () => {
  const m = (await api.get("/os/api/comms/default/sessions/hist/messages")).data;
  const a = m.find((x: any) => x.role === "assistant");
  assert.deepEqual(a.order, ["n", "t", "t", "n", "t"]);
  assert.deepEqual(a.notes, ["You were right, your Gmail is signed in. Replying in the thread.", "Sent. Now saving the skill."]);
  assert.equal(a.tools.length, 3);
  assert.equal(a.content, "Done: replied to Bhuvan as founder of Bruce Works LLC.");
});

// A turn that stops on an approval (the chat shows Allow / Deny) while nobody's looking at that chat: an Approvals ping
// with who and the kind of command, never the command, linking to the chat. Looking at it: no ping.
const streamTurn = async (sid: string) => {
  const r = await fetch(`${box.base}/os/api/comms/default/sessions/${sid}/stream`, { method: "POST", headers: { cookie: `bwos=${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ input: "load the new whisper" }) });
  const text = await r.text();
  assert.match(text, /event: approval\.request/, "the browser still gets the approval event, untouched");
};
const approvalNotes = async (sid: string) => (await api.get("/os/api/notify?limit=200")).data.items.filter((n: any) => n.category === "approvals" && n.url?.includes(`session=${sid}`));

test("a turn that stops on an approval while nobody's looking pings Approvals: who and what kind, never the command", async () => {
  await streamTurn("ap1");
  let got: any[] = [];
  for (let i = 0; i < 20 && !got.length; i++) { got = await approvalNotes("ap1"); if (!got.length) await new Promise((res) => setTimeout(res, 100)); }
  assert.equal(got.length, 1);
  assert.equal(got[0].title, "Mira wants your OK");
  assert.equal(got[0].body, "Stop or restart a service", "in plain words, never the reason Hermes writes for itself");
  assert.equal(got[0].urgency, "high", "kept on screen and through quiet hours, like any approval");
  assert.equal(got[0].url, "/?crew=chat&profile=default&session=ap1");
  assert.ok(!JSON.stringify(got[0]).includes("systemctl"), "the command itself never goes into a notification");
});

test("looking at that chat (a focused tab showing it): the buttons are on screen, so no ping", async () => {
  const ctrl = new AbortController();
  const tab = "looktab01";
  const live = await fetch(`${box.base}/os/api/notify/stream?tab=${tab}`, { headers: { cookie: `bwos=${TOKEN}` }, signal: ctrl.signal });
  assert.equal(live.status, 200);
  try {
    assert.equal((await api.post("/os/api/notify/presence", { tab, focused: true, where: "comms:default:ap2" })).data.ok, true);
    await streamTurn("ap2");
    await new Promise((res) => setTimeout(res, 400));
    assert.deepEqual(await approvalNotes("ap2"), []);
  } finally { ctrl.abort(); }
});
