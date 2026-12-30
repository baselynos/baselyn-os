// The demo OS for app store reviewers fills with made-up work (deploy/review-desk/fill.mjs): projects, notes and
// reminders, and a chat with somebody new whose first picture is covered. Never an OS that already holds something.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { createRelay } from "../server/message-relay.ts";
// @ts-expect-error plain JavaScript, run beside the OS
import { localOs } from "../deploy/review-desk/desk.mjs";
// @ts-expect-error plain JavaScript, run beside the OS
import { CHAT, JOTS, PROJECTS, chat, fill } from "../deploy/review-desk/fill.mjs";
import { stop, TOKEN } from "./helpers.ts";
import { side } from "./messages-kit.ts";

test("a new demo OS gets projects, notes, reminders and a chat; one with work in it is left alone", async (t) => {
  const mailbox = createRelay(":memory:");
  await new Promise<void>((ready) => mailbox.listen(0, "127.0.0.1", ready));
  const env = { BWOS_MESSAGES_RELAY: `http://127.0.0.1:${(mailbox.address() as AddressInfo).port}`, NODE_ENV: "test" };
  const shape = (c: any) => {
    const root = join(c.library.root, "..", "demo-projects");
    mkdirSync(root, { recursive: true });
    c.projects = { ...c.projects, roots: [{ path: root, kind: "mine" }] };
    c.features = { ...c.features, projects: true, jot: true };
  };
  const [a, b] = [await side("Alex", env, shape), await side("Rory", env)];
  t.after(async () => { await stop(a.srv); await stop(b.srv); await new Promise((done) => mailbox.close(done)); mailbox.closeAllConnections?.(); });
  const [os, friend] = [localOs(a.box.base, TOKEN), localOs(b.box.base, TOKEN)];
  await assert.rejects(localOs(a.box.base)("GET", "/os/api/projects"), (e: any) => e.code === 401 || e.code === 403, "no sign-in, no answer");

  const made: string[] = await fill(os);
  assert.equal(made.length, PROJECTS.length);
  const { projects } = await os("GET", "/os/api/projects");
  assert.deepEqual(projects.map((p: any) => p.name).sort(), PROJECTS.map((p: any) => p.name).sort());
  const left = await os("GET", `/os/api/projects/${made[0]}/note`);
  assert.match(JSON.stringify(left), /Nadia is reading it/);
  const { items } = await os("GET", "/os/api/jot");
  assert.equal(items.length, JOTS.length);
  assert.ok(items.filter((i: any) => i.kind === "remind").every((i: any) => Date.parse(i.dueAt) > Date.now() + 86_000_000), "no reminder is late on the first day");
  await assert.rejects(fill(os), /already has projects or notes/);

  const id = await chat(os, friend);
  const talk = await os("GET", `/os/api/messages/people/${id}`);
  assert.deepEqual(talk.items.slice(0, CHAT.length).map((i: any) => i.text), CHAT);
  assert.equal(talk.items.at(-1).covered, "picture", "the first picture from somebody new is covered");
});
