// Every agent's chats in one list (server/crew-list.ts, GET /os/api/comms/all): newest first, each with its last words,
// which ones end on a question for the owner, and an agent that doesn't answer named without taking the others with it.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { AGENT_KEY, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { call, fakeHermes, now } from "./fake-hermes-state.ts";

const FAMILY = "family-token-" + "f".repeat(24);
let box: Box, router: Server, srv: ChildProcess, api: ReturnType<typeof client>, h: ReturnType<typeof fakeHermes>;
type Row = { profile: string; id: string; title: string | null; line: string | null; mine?: true; asks?: true; own?: true; lastActivity: number };
const list = async () => (await api.get("/os/api/comms/all")).data as { chats: Row[]; away: string[] };
const row = async (id: string) => (await list()).chats.find((c) => c.id === id)!;

before(async () => {
  box = await sandbox();
  const home = join(box.dir, "hermes");
  h = fakeHermes(home);
  h.session("asked", "api_server", "Menu boards"); h.say("asked", "user", "Order the menu boards", now() - 500);
  h.say("asked", "assistant", "## Two sizes\n\n**24 x 36** is what the last one used.\n\nWant me to order the 24 x 36?", now() - 490);
  h.session("told", "discord", "Backups"); h.say("told", "user", "did the backups run", now() - 900); h.say("told", "assistant", "All nine ran at 2 AM, and every copy opened.", now() - 890);
  h.session("mine", "api_server"); h.say("mine", "assistant", "Hi.", now() - 300); h.say("mine", "user", "Look at the *Friday* numbers", now() - 200);
  h.session("old", "api_server", "Old question"); h.say("old", "user", "hello", now() - 9 * 86_400); h.say("old", "assistant", "Which one do you want?", now() - 9 * 86_400);
  h.session("room", "api_server", "Group: Site walk (r1)"); h.say("room", "user", "round table", now() - 100); h.say("room", "assistant", "Shall we vote?", now() - 90);
  mkdirSync(join(box.dir, "data", "rooms"), { recursive: true }); // (a member's own chat is known by the room's record)
  const at = new Date().toISOString();
  writeFileSync(join(box.dir, "data", "rooms", "site-walk.json"), JSON.stringify({ id: "site-walk", name: "Site walk", members: ["default"], lead: null, createdAt: at, updatedAt: at,
    messages: [], sessions: { default: "member" }, seen: {}, needsYou: false, running: false, speaking: null, speakingSince: null, queue: [] }));
  h.session("member", "api_server"); h.say("member", "assistant", "Shall we vote on it?", now() - 85);
  h.session("council", "oneshot"); h.say("council", "user", "read this", now() - 60); h.say("council", "assistant", "Want me to look again?", now() - 50);
  h.session("tools", "api_server"); h.say("tools", "assistant", "Here is the plan for the site walk on Thursday.", now() - 700); h.say("tools", "assistant", "checking the file", now() - 650, call("c1"));
  h.session("key", "api_server", "Use sk-ant-api03-" + "b".repeat(90)); h.say("key", "user", "the key is sk-ant-api03-" + "a".repeat(90), now() - 80);
  // a second agent, whose Hermes hangs up on whoever asks
  router = createServer((req, res) => (/^\/p\/gone\//.test(req.url ?? "") ? void req.socket.destroy() : h.handle(req, res, req.url ?? "")));
  const url = await new Promise<string>((r) => router.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(router.address() as any).port}`)));
  configure(box, (cfg) => { cfg.hermes = { api: url, profiles: [{ id: "default", name: "Mira" }, { id: "gone", name: "Otto" }] }; });
  srv = await start(box, { BWOS_USERS: `sam:family:${FAMILY}`, BWOS_AGENT_KEYS: `mira:${AGENT_KEY}`, BWOS_HERMES_HOME: home, HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24), HERMES_KEY_GONE: "hermes-gone-" + "g".repeat(24) });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); router?.closeAllConnections(); router?.close(); h?.close(); });

test("every chat comes newest first with its last words in plain text", async () => {
  const { chats } = await list();
  assert.deepEqual(chats.map((c) => c.lastActivity), [...chats.map((c) => c.lastActivity)].sort((a, b) => b - a));
  assert.equal((await row("told")).line, "All nine ran at 2 AM, and every copy opened.");
  assert.deepEqual([(await row("mine")).line, (await row("mine")).mine], ["Look at the Friday numbers", true], "the owner's own words say they're the owner's");
  assert.equal((await row("tools")).line, "Here is the plan for the site walk on Thursday.", "a tool step isn't something a person reads");
});

test("a reply that ends on a question asks the owner; an old one, a room's, the agents' own and a plain answer don't", async () => {
  assert.deepEqual([(await row("asked")).line, (await row("asked")).asks], ["Want me to order the 24 x 36?", true]);
  assert.equal((await row("told")).asks, undefined);
  assert.equal((await row("old")).asks, undefined, "a week on, nobody is waiting");
  assert.equal(await row("room"), undefined, "read in the room itself, which has its own row");
  assert.equal(await row("member"), undefined, "named or not");
  assert.deepEqual([(await row("council")).asks, (await row("council")).own], [undefined, true], "agents asking each other");
  h.say("asked", "user", "Yes, order it", now());
  assert.deepEqual([(await row("asked")).asks, (await row("asked")).line], [undefined, "Yes, order it"], "answered, it stops asking");
});

test("a secret in the last message or in a chat's name never reaches the list", async () => {
  assert.doesNotMatch(JSON.stringify(await list()), /sk-ant-api03-[ab]/);
  assert.match((await row("key")).title ?? "", /^Use /, "the chat is there, without it");
});

test("an agent that doesn't answer is named and the others still come", async () => {
  const { chats, away } = await list();
  assert.ok(chats.length >= 6);
  assert.deepEqual(away, ["gone"]);
});

test("only the owner's sign-in reads it", async () => {
  const bare = await fetch(`${box.base}/os/api/comms/all`);
  assert.equal(bare.status, 403, "nobody signed in");
  const as = async (headers: Record<string, string>) => (await fetch(`${box.base}/os/api/comms/all`, { headers })).status;
  assert.equal(await as({ cookie: `bwos=${FAMILY}` }), 403, "a family sign-in");
  assert.equal(await as({ authorization: `Bearer ${AGENT_KEY}` }), 403, "an agent's key");
});
