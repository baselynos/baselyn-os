// What goes through baselynos.app, and the one yes that covers it (server/online.ts, docs/ONLINE.md): App Links comes on by itself when the owner
// is online for Messages and a paired phone's app opens the links, goes off with Local, and the owner's own choice wins.
// The yes is the owner's only from a screen that said so, and only for the mailbox it was given for.
// The agents are told the same as the OS does. Made-up names and addresses throughout.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocketServer } from "ws";
import { acceptLocal, connectLocal, listenLocal } from "../server/app-line/local.ts";
import { createRelay } from "../server/message-relay.ts";
import { AGENT_KEY, client, configure, sandbox, start, stop } from "./helpers.ts";
import { listen, side, until, type Side } from "./messages-kit.ts";
import { phone } from "./phone-pages/demo.ts";
import { CARRIER } from "../src/lib/app-link.ts";

const NAME = "https://messages.baselynos.app"; // what the mailbox is called; the real one is never asked
const NET = "/os/api/messages/network";
/** A save from a screen that said App Links comes too. `old`: one from a screen before it did. */
const old = (mode: "local" | "private" | "public") => ({ handle: "riley", mode, presence: false, lastSeen: false });
const on = (mode: "local" | "private" | "public") => ({ ...old(mode), ...(mode !== "local" && { appLinks: NAME }) });
let relay: ReturnType<typeof createRelay>, origin = "";
before(async () => { relay = createRelay(join(mkdtempSync(join(tmpdir(), "online-relay-")), "mail.db")); origin = "http://127.0.0.1:" + (await listen(relay)); });
after(() => { relay.closeAllConnections(); relay.close(); });

const phones = (s: Side, ids: string[]) => {
  mkdirSync(join(s.data, "app-line"), { recursive: true, mode: 0o700 });
  writeFileSync(join(s.data, "app-line", "link-phones.json"), JSON.stringify(ids), { mode: 0o600 });
};
const os = (env: NodeJS.ProcessEnv = {}, shape?: (c: any) => void) => side("Riley", { BWOS_MESSAGES_RELAY: origin, BWOS_MESSAGES_RELAY_NAME: NAME, BWOS_MESSAGES_POLL_MS: "200", ...env }, (c) => {
  c.features = { messages: true, appLine: true };
  c.projects = { roots: [{ path: join(c.workspaces[0].path, "..", "Projects"), kind: "mine" }] };
  shape?.(c);
});
const agent = async (s: Side, path: string) => (await fetch(s.box.base + "/os/api/agent" + path, { headers: { authorization: `Bearer ${AGENT_KEY}` } })).json();
const part = async (s: Side, id: string) => (await agent(s, "/health")).online.parts.find((p: any) => p.id === id);
const features = async (s: Side) => (await s.api.get("/os/api/features")).data;
/** The OS again on the same data, as after a restart. */
async function again(s: Side) { await stop(s.srv); s.srv = await start(s.box, s.env); }

test("App Links comes on with going online for Messages, goes off with Local, and the owner's own choice wins", async (t) => {
  const s = await os();
  t.after(() => stop(s.srv));
  mkdirSync(join(s.box.dir, "Projects", "Harbor", "Docs"), { recursive: true });
  writeFileSync(join(s.box.dir, "Projects", "Harbor", "Docs", "plan.md"), "# Plan\n");
  const link = async () => (await agent(s, "/projects/harbor/files/latest?n=1")).files[0].link as string;
  const carried = async () => (await link()).startsWith(CARRIER + "#");

  // Local, nothing said: a plain link, and the owner is told what going online brings before choosing
  assert.equal(await carried(), false);
  let f = await features(s);
  assert.deepEqual([f.settings.appLinks, f.byItself], [false, ["appLinks"]]);
  assert.deepEqual((await s.api.get("/os/api/messages")).data.network.appLinks, { for: NAME, said: false });
  assert.equal((await agent(s, "/health")).online.messages, "local");
  assert.match((await part(s, "links")).why, /isn't online for Messages/);

  // online, but no phone that opens the links: they'd land on a web page, so the plain link stays
  const first = await s.api.put(NET, on("private"));
  assert.deepEqual([first.status, first.data.appLinks], [200, { for: NAME, said: true }]);
  assert.equal(await carried(), false);
  assert.match((await part(s, "links")).why, /No paired phone/);

  // a phone that does: on by itself, and still on after a restart with nobody touching anything
  phones(s, ["phone-1"]);
  await again(s);
  await until(carried, (yes) => yes, "App Links to come on after the restart");
  f = await features(s);
  assert.deepEqual([f.features.appLinks, f.settings.appLinks, f.byItself], [true, true, ["appLinks"]]);
  const choices = join(s.data, "features.json");
  assert.ok(!existsSync(choices) || !("appLinks" in JSON.parse(readFileSync(choices, "utf8"))), "the OS never writes a choice the owner didn't make");
  const now = (await agent(s, "/health")).online;
  assert.deepEqual([now.messages, now.answering], ["online", true]);
  assert.match(now.say, /online chats go through baselynos\.app, sealed so it can't read them\. A chat that began with a direct invite goes straight to the other person's OS\. Links I send you start at baselynos\.app/);
  assert.match((await part(s, "links")).why, /by itself/);
  assert.ok(!/riley/i.test(JSON.stringify(now)) && !JSON.stringify(now).includes("127.0.0.1"), "no username and no address in what agents are told");

  // back to Local: off with it, at once. Online again: on again
  assert.equal((await s.api.put(NET, on("local"))).status, 200);
  assert.equal(await carried(), false);
  assert.equal((await s.api.put(NET, on("public"))).status, 200);
  assert.equal(await carried(), true);

  // the owner says off: it stays off, though off is where the switch starts, through a restart and another yes to Messages
  assert.equal((await s.api.put("/os/api/features", { appLinks: false })).status, 200);
  assert.equal(JSON.parse(readFileSync(choices, "utf8")).appLinks, false);
  assert.equal(await carried(), false);
  await again(s);
  assert.equal((await s.api.put(NET, on("private"))).status, 200);
  assert.equal(await carried(), false);
  f = await features(s);
  assert.deepEqual(f.byItself, []);
  assert.equal((await s.api.get("/os/api/messages")).data.network.appLinks, undefined, "going online no longer promises it");
  assert.match((await part(s, "links")).why, /switched it off/);

  // the owner says on: it stays on, though they go Local, and the words don't claim Messages uses the site
  assert.equal((await s.api.put("/os/api/features", { appLinks: true })).status, 200);
  assert.equal((await s.api.put(NET, on("local"))).status, 200);
  assert.equal(await carried(), true);
  const alone = (await agent(s, "/health")).online;
  assert.equal(alone.messages, "local");
  assert.match(alone.say, /^Chats with other owners don't go through baselynos\.app right now\. Links I send you start at/);
  assert.match((await part(s, "links")).why, /owner switched it on/);
  assert.match((await part(s, "messages")).why, /An account made before stays in the mailbox/);
});

test("an owner who was online before keeps their links as they were, until a screen that says it comes too is saved", async (t) => {
  const s = await os();
  t.after(() => stop(s.srv));
  phones(s, ["phone-1"]);
  // (data/features.json from before: on and then off again was kept as nothing at all, so nobody can tell it from untouched)
  assert.equal((await s.api.put(NET, { ...old("public"), handle: "rileyfive" })).status, 200);
  await again(s);
  const net = async () => (await s.api.get("/os/api/messages")).data.network;
  const stand = async () => (await agent(s, "/health")).online;
  await until(async () => (await stand()).messages, (is) => is === "online", "Messages to say where the owner stands");
  assert.equal((await features(s)).features.appLinks, false, "an update turns nothing on");
  assert.match((await part(s, "links")).why, /before App Links came with it/);
  assert.deepEqual((await net()).appLinks, { for: NAME, said: false });
  // an older phone app saves something else: still not a yes
  assert.equal((await s.api.put(NET, { ...old("private"), handle: "rileyfive", previousHandle: "rileyfive" })).status, 200);
  assert.equal((await features(s)).features.appLinks, false);
  // the screen with the words is saved
  assert.equal((await s.api.put(NET, { ...on("private"), handle: "rileyfive", previousHandle: "rileyfive" })).status, 200);
  assert.equal((await features(s)).features.appLinks, true);
  assert.deepEqual((await net()).appLinks, { for: NAME, said: true });
  // and a later save from the older app doesn't take it back
  assert.equal((await s.api.put(NET, { ...old("public"), handle: "rileyfive", previousHandle: "rileyfive" })).status, 200);
  assert.equal((await features(s)).features.appLinks, true);
  assert.ok(!("siteYes" in await net()), "what was said, and for which mailbox, stays in the OS");

  // the same OS set up for another mailbox, then another of the site's own: a yes isn't carried over
  for (const name of ["https://mail.example.test", "https://second.baselynos.app"]) {
    await stop(s.srv); s.srv = await start(s.box, { ...s.env, BWOS_MESSAGES_RELAY_NAME: name });
    await until(async () => (await stand()).messages, (is) => is === (name.includes("example") ? "elsewhere" : "online"), "Messages to say where the owner stands");
    assert.equal((await features(s)).features.appLinks, false, name);
  }
  // a settings screen left open from before the change says the old mailbox's name: saving a name there isn't a yes to this one
  const late = await s.api.put(NET, { ...on("private"), handle: "rileyfive", previousHandle: "rileyfive", displayName: "Riley B." });
  assert.deepEqual([late.status, late.data.appLinks], [200, { for: "https://second.baselynos.app", said: false }]);
  assert.equal((await features(s)).features.appLinks, false);
  assert.equal((await s.api.put(NET, { ...on("private"), handle: "rileyfive", previousHandle: "rileyfive", appLinks: true })).status, 200);
  assert.equal((await features(s)).features.appLinks, false, "a bare yes names no mailbox");
});

test("the mailbox can't be reached: App Links stays as it was, and agents are told it isn't answering", async (t) => {
  const own = createRelay(join(mkdtempSync(join(tmpdir(), "online-relay-")), "mail.db")), at = "http://127.0.0.1:" + (await listen(own));
  const s = await os({ BWOS_MESSAGES_RELAY: at });
  t.after(() => stop(s.srv));
  phones(s, ["phone-1"]);
  await again(s);
  assert.equal((await s.api.put(NET, { ...on("private"), handle: "rileysix" })).status, 200);
  own.closeAllConnections(); own.close();
  await again(s);
  const stand = async () => (await agent(s, "/health")).online;
  await until(async () => (await stand()).messages, (is) => is === "online", "Messages to say where the owner stands");
  const now = await stand();
  assert.equal(now.answering, false);
  assert.match(now.say, /isn't answering right now/);
  assert.equal((await features(s)).features.appLinks, true);
  // a save that fails changes nothing; going Local works without it, and takes App Links off
  assert.equal((await s.api.put(NET, { ...on("public"), handle: "rileysix", previousHandle: "rileysix" })).status, 503);
  assert.equal((await features(s)).features.appLinks, true);
  assert.equal((await s.api.put(NET, { ...on("local"), handle: "rileysix" })).status, 200);
  assert.equal((await features(s)).features.appLinks, false);
});

test("the phone itself says whether its app opens the links: a new app, an old one, a Mac, and a phone that's removed", async () => {
  const p = await phone({
    config: (c) => { c.features = { messages: true, appLine: true }; },
    env: () => ({ BWOS_MESSAGES_RELAY: origin, BWOS_MESSAGES_RELAY_NAME: NAME, BWOS_MESSAGES_POLL_MS: "200" }),
  });
  try {
    const linksOn = async () => (await p.owner.get("/os/api/features")).data.features.appLinks as boolean;
    const hello = (who: Pick<typeof p, "call">, platform: "ios" | "android" | "mac", features?: string[], app = "test") => who.call("boot", { protocol: 0, platform, app, ...(features && { features }) });
    const NEW = ["secret-card", "computer-chat"], OLD = ["secret-card"];
    assert.equal((await p.owner.put(NET, { ...on("private"), handle: "alexphone" })).status, 200);
    assert.equal(await linksOn(), false, "the phone it was paired with says nothing of links");
    await hello(p, "ios", NEW);
    assert.equal(await linksOn(), true);
    await hello(p, "ios", undefined, "line"); // (the line, filing what the phone sent before: not the phone's own hello)
    assert.equal(await linksOn(), true);
    await hello(p, "ios", OLD); // (an older app put back on the same phone)
    assert.equal(await linksOn(), false);
    const mac = await p.another("A Mac", "mac");
    await hello(mac, "mac", NEW);
    assert.equal(await linksOn(), false, "a link tapped on a computer goes to the OS in its browser");
    const second = await p.another("Android phone", "android");
    await hello(second, "android", NEW);
    assert.equal(await linksOn(), true);
    assert.equal((await p.owner.del(`/os/api/app-line/devices/${second.device}`)).status, 200);
    assert.equal(await linksOn(), false, "the only phone that opened them is gone");
  } finally { await p.stop(); }
});

test("switching Messages off takes App Links with it, and deleting the account does too", async (t) => {
  const s = await os();
  t.after(() => stop(s.srv));
  phones(s, ["phone-1"]);
  await again(s);
  const linksOn = async () => (await features(s)).features.appLinks as boolean;
  assert.equal((await s.api.put(NET, { ...on("private"), handle: "rileytwo" })).status, 200);
  assert.equal(await linksOn(), true);
  assert.equal((await s.api.put("/os/api/features", { messages: false })).status, 200);
  assert.equal(await linksOn(), false);
  assert.equal((await s.api.put("/os/api/features", { messages: true })).status, 200);
  await until(linksOn, (yes) => yes, "App Links to come back with Messages");
  assert.equal((await s.api.post("/os/api/messages/network/delete", { confirm: "rileytwo" })).status, 200);
  assert.equal(await linksOn(), false);
});

test("another mailbox is not a yes to this site, and the config can settle it", async (t) => {
  const other = await os({ BWOS_MESSAGES_RELAY_NAME: "https://mail.example.test" });
  t.after(() => stop(other.srv));
  phones(other, ["phone-1"]);
  await again(other);
  assert.equal((await other.api.put(NET, { ...on("private"), handle: "rileythree" })).status, 200);
  assert.equal((await features(other)).features.appLinks, false);
  assert.match((await part(other, "messages")).why, /another mailbox/);
  assert.match((await part(other, "links")).why, /another mailbox/);
  assert.equal((await other.api.get("/os/api/messages")).data.network.appLinks, undefined);

  const held = await os({}, (c) => { c.features.appLinks = false; });
  t.after(() => stop(held.srv));
  phones(held, ["phone-1"]);
  await again(held);
  assert.equal((await held.api.put(NET, { ...on("private"), handle: "rileyfour" })).status, 200);
  const f = await features(held);
  assert.deepEqual([f.features.appLinks, f.byItself], [false, []]);
  assert.match((await part(held, "links")).why, /config keeps it off/);

  const set = await os({}, (c) => { c.features.appLinks = true; c.help = { standard: true, standardUrl: "https://baselynos.app/help-videos/1/" }; });
  t.after(() => stop(set.srv));
  assert.match((await part(set, "links")).why, /config has it on/, "not the owner's doing");
  const videos = await part(set, "howto");
  assert.equal(videos.on, true);
  assert.match(videos.why, /beside this OS's own/);
});

test("no mailbox, and a profile that isn't one: Local, never stuck and never on", async (t) => {
  const s = await os();
  t.after(() => stop(s.srv));
  phones(s, ["phone-1"]);
  await again(s);
  assert.equal((await s.api.put(NET, { ...on("private"), handle: "rileyeight" })).status, 200);
  const file = join(s.data, "messages", "links.json"), links = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(links.siteYes, NAME);
  // the address is gone and only its public name is left
  await stop(s.srv); s.srv = await start(s.box, { ...s.env, BWOS_MESSAGES_RELAY: undefined });
  const now = (await agent(s, "/health")).online;
  assert.deepEqual([now.messages, now.answering], ["local", null]);
  assert.equal((await features(s)).features.appLinks, false);
  // a stored profile with no mode in it
  await stop(s.srv);
  writeFileSync(file, JSON.stringify({ ...links, network: {} }), { mode: 0o600 });
  s.srv = await start(s.box, s.env);
  await until(async () => (await agent(s, "/health")).online.messages, (is) => is !== "unknown", "Messages to say where the owner stands");
  assert.equal((await agent(s, "/health")).online.messages, "local");
  assert.equal((await features(s)).features.appLinks, false);
});

test("first-run setup: the choice is kept where Messages is locked on, with its yes", async (t) => {
  const s = await os({}, (c) => { c.featuresLocked = ["messages"]; c.onboarding = { auto: true }; });
  t.after(() => stop(s.srv));
  phones(s, ["phone-1"]);
  await again(s);
  const st = (await s.api.get("/os/api/onboarding")).data;
  assert.deepEqual([st.pending, st.canMessage, st.appLinks], [true, true, NAME]);
  const done = await s.api.post("/os/api/onboarding/complete", { role: "personal", messaging: { mode: "private", handle: "rileynine", appLinks: st.appLinks } });
  assert.equal(done.status, 200);
  assert.equal((await s.api.get("/os/api/messages")).data.network.mode, "private");
  assert.equal((await features(s)).features.appLinks, true);
});

test("a phone removed on the phone itself, or while this OS was away from the line, is forgotten here too", async (t) => {
  const box = await sandbox(), LINE = "47".repeat(32), ADMIN = "48".repeat(32);
  const os = join(box.dir, "line", "os.sock"), admin = join(box.dir, "line", "admin.sock");
  mkdirSync(join(box.dir, "line"), { mode: 0o700 });
  configure(box, (c) => { c.instance = { product: "Riley OS", owner: "Riley" }; c.features = { messages: true, appLine: true }; c.appLine = { osSocket: os, adminSocket: admin }; });
  // a stand-in for the line's own list of what's paired
  let paired = ["phone-a", "phone-b"];
  const line = createServer(), wss = new WebSocketServer({ noServer: true });
  line.on("upgrade", (req, socket, head) => wss.handleUpgrade(req, socket, head, (ws) => void acceptLocal(ws, "admin", ADMIN).then(() => ws.on("message", (raw) => {
    const { id } = JSON.parse(raw.toString());
    ws.send(JSON.stringify({ id, ok: true, r: { devices: paired.map((d) => ({ id: d, name: d, platform: "ios", added: "2027-01-01T00:00:00Z", seen: null })), waiting: [] } }));
  }), () => {})));
  await listenLocal(line, admin);
  const env = { BWOS_APP_LINE_LOCAL_KEY: LINE, BWAPP_ADMIN_KEY: ADMIN, BWOS_APP_LINE_DEV: "0", BWOS_MESSAGES_RELAY: origin, BWOS_MESSAGES_RELAY_NAME: NAME, BWOS_MESSAGES_POLL_MS: "200" };
  let srv = await start(box, env);
  const dial = () => connectLocal(os, "/os/api/app-line/local", "os", LINE);
  let ws = await dial();
  t.after(async () => { ws.terminate(); await stop(srv); for (const c of wss.clients) c.terminate(); wss.close(); line.close(); });
  const api = client(box), linksOn = async () => (await api.get("/os/api/features")).data.features.appLinks as boolean;
  const boot = (device: string) => new Promise<void>((done) => {
    const hear = (raw: Buffer) => { if (JSON.parse(raw.toString()).res?.id === device) { ws.off("message", hear); done(); } };
    ws.on("message", hear);
    ws.send(JSON.stringify({ id: device, device, route: "home", req: { t: "req", id: device, m: "boot", p: { protocol: 0, platform: "ios", app: "test", features: ["computer-chat"] } } }));
  });
  assert.equal((await api.put(NET, { ...on("private"), handle: "rileyseven" })).status, 200);
  await boot("phone-a"); await boot("phone-b");
  assert.equal(await linksOn(), true);
  // removed in the app: the line cancels it, with no word to the OS's own list
  paired = ["phone-b"];
  ws.send(JSON.stringify({ t: "cancel", device: "phone-a" }));
  await until(async () => JSON.parse(readFileSync(join(box.dir, "data", "app-line", "link-phones.json"), "utf8")), (ids) => ids.length === 1, "the removed phone to be forgotten");
  assert.equal(await linksOn(), true, "the other phone still opens them");
  // removed while nobody told this OS: the next look at the paired phones does
  paired = [];
  assert.equal((await api.get("/os/api/app-line/devices")).data.connected, true);
  assert.equal(await linksOn(), false);
  // or it happened while this OS was off: the line connecting again is enough, with nobody opening Settings
  paired = ["phone-b"];
  await boot("phone-b");
  assert.equal(await linksOn(), true);
  ws.terminate(); await stop(srv);
  paired = [];
  srv = await start(box, env);
  ws = await dial();
  await until(async () => JSON.parse(readFileSync(join(box.dir, "data", "app-line", "link-phones.json"), "utf8")), (ids) => !ids.length, "the phone removed in between to be forgotten");
  assert.equal(await linksOn(), false);
});

test("a view-only sign-in isn't told why App Links is on", async (t) => {
  const s = await os({ BWOS_USERS: `sam:viewer:${"ab".repeat(24)}` });
  t.after(() => stop(s.srv));
  const look = async (token: string) => (await fetch(s.box.base + "/os/api/features", { headers: { cookie: `bwos=${token}` } })).json();
  const seen = await look("ab".repeat(24));
  assert.equal(seen.features.messages, true, "they may still see what's on");
  assert.equal("byItself" in seen, false);
  assert.deepEqual((await features(s)).byItself, ["appLinks"]);
});

test("agents can find it: in the summary they start with, the map of areas and the guides", async (t) => {
  const s = await os();
  t.after(() => stop(s.srv));
  const map = await agent(s, "/capabilities"), area = (id: string) => map.areas.find((a: any) => a.id === id);
  assert.match(area("appLinks").connect, /never type an OS address by hand/);
  assert.match(area("messages").connect, /agents have no inbox here/);
  const doc = await agent(s, "/docs/online");
  assert.match(doc.content, /What Goes Through baselynos\.app/);
  const said = (await agent(s, "/health")).online;
  assert.deepEqual(said.parts.map((p: any) => p.id), ["messages", "links", "howto"]);
  for (const p of said.parts) for (const k of ["why", "siteSees", "siteNeverSees", "ownerChanges"]) assert.ok(p[k], `${p.id}: ${k}`);
});
