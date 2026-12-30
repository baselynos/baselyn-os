// Messages, what the screen needs from the server (server/messages.ts, src/views/messages.tsx): where an invite points
// when the owner doesn't say (the overview's `address`), and whether the other person's OS can be reached right now (a
// person's `away`: since when it couldn't be, or null). Two throwaway OSes on loopback, Robin's (the host) and Sam's
// (the caller); each is stopped and started again to see the other notice. All names are made up.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { yesTo } from "./messages-kit.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(get: () => Promise<T> | T, ok: (v: T) => boolean, what: string, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  let v = await get();
  while (!ok(v)) {
    if (Date.now() > end) assert.fail(`waited ${ms / 1000} s for ${what}; last: ${JSON.stringify(v).slice(0, 400)}`);
    await sleep(100);
    v = await get();
  }
  return v;
}

type Side = { box: Box; srv: ChildProcess | null; api: ReturnType<typeof client>; env: NodeJS.ProcessEnv };
// AWAY: how long a caller's calls fail before it says so; QUIET: how long a host goes without a knock before it says so
const ENV = { BWOS_PREVIEWS: "off", BWOS_MESSAGES_RETRY_MS: "300", BWOS_MESSAGES_AWAY_MS: "1200", BWOS_MESSAGES_QUIET_MS: "2500" };
async function side(name: string, share?: string): Promise<Side> {
  const box = await sandbox();
  configure(box, (c) => {
    c.instance = { product: `${name} OS`, owner: name, brand: name, short: "OS", pronoun: "they" };
    c.features = { messages: true };
    c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Ada" }] };
    c.workspaces = [{ name: "OS data", path: join(box.dir, "data") }];
    if (share) c.projects = { ...(c.projects ?? {}), shareBaseUrl: share };
  });
  return { box, srv: await start(box, ENV), api: client(box), env: ENV };
}
const overview = async (s: Side) => (await s.api.get("/os/api/messages")).data;
const person = async (s: Side, id: string) => ((await overview(s)).people as any[]).find((p) => p.id === id);

let robin: Side, sam: Side, link = "";
before(async () => { [robin, sam] = await Promise.all([side("Robin", "https://robin.example"), side("Sam")]); });
after(async () => { await Promise.all([robin?.srv && stop(robin.srv), sam?.srv && stop(sam.srv)]); });

test("the overview says where an invite points when none is given: the OS's public share address, or none", async () => {
  assert.equal((await overview(robin)).address, "https://robin.example");
  assert.equal((await overview(sam)).address, null);
  // with none given, Robin's invite points there; Sam's can't be made without one (the screen asks for it)
  const made = await robin.api.post("/os/api/messages/invites", {});
  assert.equal(made.status, 200, JSON.stringify(made.data));
  assert.equal(made.data.invite.url, "https://robin.example");
  assert.equal((await robin.api.del(`/os/api/messages/invites/${made.data.invite.id}`)).status, 200);
  const none = await sam.api.post("/os/api/messages/invites", {});
  assert.equal(none.status, 400);
  assert.match(none.data.error, /where your OS answers/i);
});

test("away: each side notices when the other OS can't be reached, and lets it go once it's back", async () => {
  const inv = await robin.api.post("/os/api/messages/invites", { url: robin.box.base });
  assert.equal(inv.status, 200, JSON.stringify(inv.data));
  const joined = await sam.api.post("/os/api/messages/join", { code: inv.data.code, local: yesTo(inv.data.code) });
  assert.equal(joined.status, 200, JSON.stringify(joined.data));
  link = joined.data.person.id;
  assert.equal(joined.data.person.away, null, "a new link isn't away");
  assert.equal((await robin.api.post(`/os/api/messages/people/${link}/accept`)).status, 200);
  await until(() => person(sam, link), (p) => p?.state === "active", "Sam's side to hear the yes");
  assert.equal((await person(robin, link)).away, null);
  assert.equal((await person(sam, link)).away, null);

  // Sam's OS goes away: Robin (the host) hears no knock, and after a while says so
  await stop(sam.srv!); sam.srv = null;
  const quiet = await until(() => person(robin, link), (p) => typeof p?.away === "number", "Robin's side to notice Sam's OS is gone", 15_000);
  assert.ok(quiet.away <= Date.now() && quiet.away > Date.now() - 60_000, "a time, not long ago");
  assert.equal(quiet.state, "active", "the link itself still stands");
  sam.srv = await start(sam.box, sam.env);
  await until(() => person(robin, link), (p) => p?.away === null, "Robin's side to hear Sam's OS again");
  assert.equal((await person(sam, link)).away, null);

  // Robin's OS goes away: Sam's calls fail, and after a while Sam's side says so; a text still waits to go
  await stop(robin.srv!); robin.srv = null;
  const text = await sam.api.post(`/os/api/messages/people/${link}/text`, { text: "Are you there?" });
  assert.equal(text.status, 200, JSON.stringify(text.data));
  const away = await until(() => person(sam, link), (p) => typeof p?.away === "number", "Sam's side to notice Robin's OS is gone", 15_000);
  assert.ok(away.away <= Date.now());
  assert.equal(away.waiting, 1, "the text waits for Robin's OS");
  robin.srv = await start(robin.box, robin.env);
  await until(() => person(sam, link), (p) => p?.away === null && p.waiting === 0, "Sam's side to reach Robin's OS again and hand the text over", 30_000);
  await until(() => person(robin, link), (p) => p?.away === null && p.last === "Are you there?", "Robin's side to have it");
});

/** When this OS's live stream (what an open screen listens to) carried a `messages` event for this link. */
function listen(s: Side, id: string, tab: string) {
  const ac = new AbortController(), heard: number[] = [];
  const done = (async () => {
    const r = await fetch(`${s.box.base}/os/api/notify/stream?tab=${tab}`, { headers: { cookie: `bwos=${TOKEN}` }, signal: ac.signal }).catch(() => null);
    if (!r?.ok || !r.body) return;
    const dec = new TextDecoder();
    let buf = "";
    try {
      for await (const chunk of r.body as any) {
        buf += dec.decode(chunk, { stream: true });
        for (let i = buf.indexOf("\n\n"); i >= 0; i = buf.indexOf("\n\n")) {
          const ev = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (ev.startsWith("event: messages\n") && ev.includes(JSON.stringify(id))) heard.push(Date.now());
        }
      }
    } catch { /* stopped */ }
  })();
  return { heard, stop: async () => { ac.abort(); await done; } };
}

test("an open screen is told when the other OS goes away, not only when it comes back", async () => {
  // Robin's OS goes away: Sam's side (the caller) tells its screen once its calls have failed long enough
  const s = listen(sam, link, "away-sam");
  await sleep(300);
  await stop(robin.srv!); robin.srv = null;
  const away = await until(() => person(sam, link), (p) => typeof p?.away === "number", "Sam's side to notice Robin's OS is gone", 15_000);
  await until(() => s.heard.filter((t) => t >= away.away + 1200).length, (n) => n > 0, "Sam's screen to be told Robin's OS is gone", 15_000);
  await s.stop();
  robin.srv = await start(robin.box, robin.env);
  await until(() => person(sam, link), (p) => p?.away === null, "Sam's side to reach Robin's OS again", 30_000);

  // Sam's OS goes away: Robin's side (the host) tells its screen once no knock has come long enough
  const r = listen(robin, link, "away-robin");
  await sleep(300);
  await stop(sam.srv!); sam.srv = null;
  const quiet = await until(() => person(robin, link), (p) => typeof p?.away === "number", "Robin's side to notice Sam's OS is gone", 15_000);
  await until(() => r.heard.filter((t) => t >= quiet.away + 2500).length, (n) => n > 0, "Robin's screen to be told Sam's OS is gone", 15_000);
  await r.stop();
  sam.srv = await start(sam.box, sam.env);
  await until(() => person(robin, link), (p) => p?.away === null, "Robin's side to hear Sam's OS again");
});

test("away is only for a link that's on: one that stopped says how it stopped instead", async () => {
  assert.equal((await robin.api.del(`/os/api/messages/people/${link}`)).status, 200);
  await until(() => person(sam, link), (p) => p?.state === "ended", "Sam's side to hear the removal");
  await stop(robin.srv!); robin.srv = null;
  await sleep(2500);
  assert.equal((await person(sam, link)).away, null, "an ended link isn't away");
  robin.srv = await start(robin.box, robin.env);
  await sleep(3000);
  assert.equal((await person(robin, link)).away, null, "nor a removed one");
});
