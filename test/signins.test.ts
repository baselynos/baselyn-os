// Settings → Sign-ins (server/signins.ts): which accounts are signed in, from the CLIs' own status and from what real
// runs said — Codex can report "Logged in" while its token is dead — plus Test, the needs-you notification, and
// never a token in the answer. Claude Code and Codex are one fake CLI here (fixtures/fake-signin-cli.mjs).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, client, sandbox, start, stop, type Box } from "./helpers.ts";

const FAKE = resolve(import.meta.dirname, "fixtures/fake-signin-cli.mjs");
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, dir = "";
const set = (f: string, v: string) => writeFileSync(join(dir, f), v);
const item = async (id: string, fresh = true) => ((await api.get(`/os/api/signins${fresh ? "?fresh=1" : ""}`)).data.items as any[]).find((x) => x.id === id);
const system = async () => ((await api.get("/os/api/notify?limit=200")).data.items as any[]).filter((n) => n.category === "system");
// two days ago, always: a fixed date (it was 2026-10-04) went past the 30-day "may have lapsed" line on 2026-11-03
const RENEWED = new Date(Date.now() - 2 * 86_400_000).toISOString();

before(async () => {
  box = await sandbox();
  dir = join(box.dir, "fake"); mkdirSync(dir);
  const home = join(box.dir, "codex-home"); mkdirSync(home);
  writeFileSync(join(home, "auth.json"), JSON.stringify({ auth_mode: "chatgpt", last_refresh: RENEWED, tokens: { access_token: "SECRET-ACCESS-TOKEN", refresh_token: "SECRET-REFRESH-TOKEN" } }));
  srv = await start(box, { BWOS_CLAUDE_BIN: FAKE, BWOS_CODEX_BIN: FAKE, FAKE_SIGNIN_DIR: dir, CODEX_HOME: home, XAI_API_KEY: "" });
  api = client(box);
});
after(async () => {
  try { if (srv) await stop(srv); } finally { if (box) rmSync(box.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test("Claude Code and Codex signed in: which account, when Codex last renewed, and never a token", async () => {
  const r = await api.get("/os/api/signins?fresh=1");
  assert.equal(r.status, 200);
  const claude = r.data.items.find((x: any) => x.id === "claude"), codex = r.data.items.find((x: any) => x.id === "codex");
  assert.equal(claude.state, "ok");
  assert.equal(claude.account, "bruce@example.com · Claude Max");
  assert.equal(codex.state, "ok");
  assert.equal(codex.account, "ChatGPT plan");
  assert.equal(codex.since, RENEWED);
  assert.deepEqual(codex.fix, { kind: "terminal", launch: "codex-login", command: "codex login --device-auth", label: "Sign in" });
  assert.equal(r.data.items.find((x: any) => x.id === "xai").state, "off", "no key here → not set up, not a problem");
  assert.ok(!r.data.items.some((x: any) => x.id === "agy"), "no studio.google here → no Google row (other people's OS look the same)");
  assert.ok(!r.data.items.some((x: any) => x.id === "xai-oauth"), "no studio.video.xai here → no xAI (Grok) row");
  assert.doesNotMatch(JSON.stringify(r.data), /SECRET-/);
});

test("agents can't see the sign-ins", async () => {
  const r = await fetch(`${box.base}/os/api/signins`, { headers: { authorization: `Bearer ${AGENT_KEY}` } });
  assert.equal(r.status, 403);
});

test("Claude Code signed out: shown as signed out with its sign-in command, and one notification however often it's checked", async () => {
  set("claude.state", "out");
  const c = await item("claude");
  assert.equal(c.state, "down");
  assert.equal(c.fix.command, "claude auth login");
  await item("claude");
  const notes = (await system()).filter((n) => n.title === "Claude Code is signed out");
  assert.equal(notes.length, 1);
  assert.equal(notes[0].url, "/?view=settings&section=signins");
  set("claude.state", "in");
  assert.equal((await item("claude")).state, "ok");
});

test("Codex says it's logged in but a real run can't renew: signed out until a run works again", async () => {
  set("codex.run", "Your access token could not be refreshed. Please log out and sign in again.");
  let t = await api.post("/os/api/signins/codex/test");
  assert.equal(t.status, 200);
  assert.equal(t.data.ok, false);
  assert.match(t.data.message, /could not be refreshed/);
  assert.equal(t.data.item.state, "down");
  assert.match(t.data.item.detail, /couldn't renew/);
  // the notice says what's wrong and what to do in plain words, never the CLI's own error text (the owner: no codes or raw
  // errors on his screens); the Sign-ins page keeps that detail
  const out = (await system()).filter((n) => n.title === "Codex is signed out");
  assert.equal(out.length, 1);
  assert.equal(out[0].body, "A Codex run just failed signing in. Sign in again in Settings → Sign-ins.");
  assert.doesNotMatch(out[0].body, /could not be refreshed|log out/i);
  assert.equal((await item("codex", false)).state, "down", "the list says so too, without waiting for the next check");

  set("codex.run", "ok");
  t = await api.post("/os/api/signins/codex/test");
  assert.equal(t.data.ok, true);
  assert.equal(t.data.item.state, "ok");
  assert.ok(t.data.item.lastOkAt);
});

test("a failure that isn't about signing in leaves the sign-in alone", async () => {
  set("codex.run", "The model is overloaded. Try again later.");
  const t = await api.post("/os/api/signins/codex/test");
  assert.equal(t.data.ok, false);
  assert.equal(t.data.item.state, "ok");
  set("codex.run", "ok");
});

test("Claude Test runs one tiny request and records it; an unknown id is refused", async () => {
  const t = await api.post("/os/api/signins/claude/test");
  assert.equal(t.data.ok, true, t.data.message);
  assert.equal(t.data.item.state, "ok");
  assert.equal((await api.post("/os/api/signins/nope/test")).status, 400);
});
