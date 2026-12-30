// Studio's side panel Recent (server/studio.ts recent()): the newest files Studio made, in any mode, picked out before
// the count is cut, so newer agent files can't push them off; a motion graphic shows as its video, and an Image tools
// result saved through the Library upload carries the Studio tag.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");
const put = (rel: string, meta: Record<string, unknown> | null, minsAgo: number) => {
  const abs = join(box.library, rel);
  mkdirSync(join(abs, ".."), { recursive: true });
  writeFileSync(abs, PNG);
  if (meta) writeFileSync(`${abs}.json`, JSON.stringify(meta));
  const t = new Date(Date.now() - minsAgo * 60_000);
  utimesSync(abs, t, t);
};

before(async () => {
  box = await sandbox();
  put("Inbox/Studio/Images/poster.png", { prompt: "a flat poster", agent: "studio" }, 120);
  put("Inbox/Studio/Motion/intro.mp4", { prompt: "a lower third", agent: "studio", engine: "remotion" }, 100);
  put("Inbox/Studio/Motion/intro.jpg", { prompt: "a lower third (poster frame)", agent: "studio", engine: "remotion" }, 100);
  for (let i = 0; i < 70; i++) put(`Inbox/Mira/2026-10-11_robot-${i}__mira.png`, { prompt: `robot ${i}`, agent: "mira" }, 60 - i * 0.5);
  // a project's own Studio output, in its Assets (not scoped, Recent still has it)
  const clients = join(box.dir, "clients");
  mkdirSync(join(clients, "acme", "Assets", "Images"), { recursive: true });
  writeFileSync(join(clients, "acme", "Assets", "Images", "menu.png"), PNG);
  writeFileSync(join(clients, "acme", "Assets", "Images", "menu.png.json"), JSON.stringify({ prompt: "a menu board", agent: "studio" }));
  const t = new Date(Date.now() - 110 * 60_000); utimesSync(join(clients, "acme", "Assets", "Images", "menu.png"), t, t);
  // a song an agent asked for, filed in the project (it carries the agent's name, and still counts)
  mkdirSync(join(clients, "acme", "Assets", "Audio"), { recursive: true });
  writeFileSync(join(clients, "acme", "Assets", "Audio", "jingle take 1.mp3"), PNG);
  writeFileSync(join(clients, "acme", "Assets", "Audio", "jingle take 1.mp3.json"), JSON.stringify({ prompt: "a 15 s jingle", agent: "mira", preset: "song" }));
  const t2 = new Date(Date.now() - 105 * 60_000); utimesSync(join(clients, "acme", "Assets", "Audio", "jingle take 1.mp3"), t2, t2);
  configure(box, (c) => { c.projects = { roots: [{ path: clients, kind: "client" }] }; });
  srv = await start(box);
  api = client(box);
});
after(async () => { if (srv) await stop(srv); });

test("Recent: Studio's files, newest first, however many newer agent files there are; a motion graphic as its video", async () => {
  const r = await api.get("/os/api/studio/recent?folder=&limit=9");
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.map((a: any) => a.path), ["Inbox/Studio/Motion/intro.mp4", "~acme/Audio/jingle take 1.mp3", "~acme/Images/menu.png", "Inbox/Studio/Images/poster.png"]);
  const scoped = await api.get(`/os/api/studio/recent?folder=${encodeURIComponent("~acme")}&limit=9`);
  assert.deepEqual(scoped.data.map((a: any) => a.path), ["~acme/Audio/jingle take 1.mp3", "~acme/Images/menu.png"], "scoped to the project: only its files");
});

test("an Image tools result saved to the Library is tagged as Studio's and shows in Recent", async () => {
  const up = await fetch(`${box.base}/os/api/library/upload?folder=Inbox%2FStudio&name=logo-1280x720.png&studio=resize`, { method: "POST", body: PNG, headers: { cookie: `bwos=${TOKEN}` } });
  assert.equal(up.status, 200);
  const r = await api.get("/os/api/studio/recent?folder=&limit=9");
  const saved = r.data.find((a: any) => a.path === "Inbox/Studio/logo-1280x720.png");
  assert.ok(saved, JSON.stringify(r.data.map((a: any) => a.path)));
  assert.equal(saved.meta.agent, "studio");
  assert.equal(saved.meta.preset, "tool:resize");
  const other = await fetch(`${box.base}/os/api/library/upload?folder=Inbox%2FBruce&name=plain.png&studio=rm%20-rf`, { method: "POST", body: PNG, headers: { cookie: `bwos=${TOKEN}` } });
  assert.equal(other.status, 200);
  const r2 = await api.get("/os/api/studio/recent?folder=&limit=9");
  assert.ok(!r2.data.some((a: any) => a.path === "Inbox/Bruce/plain.png"), "an unknown tool name tags nothing");
});

test("the count is capped", async () => {
  assert.equal((await api.get("/os/api/studio/recent?folder=&limit=1")).data.length, 1);
});
