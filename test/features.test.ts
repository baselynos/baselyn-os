// Feature switches (server/features.ts, the registry in src/lib/instance-defs.ts): config `features` is the install's
// defaults, Settings → Features saves the owner's choices over them (data/features.json), and a change takes hold at
// once: an area that's off answers 404 on every route, runs no background loop, and comes back the moment it's on again.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ADDON_LOOPS, AGENT_KEY, TOKEN, client, configure, coreOnly, fakeDist, sandbox, start, stop, type Box } from "./helpers.ts";
import { effective, FEATURE_KEYS, FEATURE_OFF, FEATURE_REGISTRY, featureOff, featureSettings, resolveFeatures, type FeatureKey } from "../src/lib/instance-defs.ts";
import { every, list, wake } from "../server/timers.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// one route per area that answers without touching anything outside the sandbox (the Vault one names a profile that
// doesn't exist: "unknown profile" when the Vault is on, the feature gate's 404 when it's off)
const ROUTE: Partial<Record<FeatureKey, string>> = {
  appLine: "/os/api/app-line/devices",
  projects: "/os/api/projects", projectRepoInvites: "/os/api/projects/no-such-project/repo-access", projectAi: "/os/api/projects/no-such-project/ai", securityCheck: "/os/api/projects/no-such-project/security", jot: "/os/api/jot/summary", finance: "/os/api/finance/overview", office: "/os/api/office/recent", crew: "/os/api/comms/profiles", rooms: "/os/api/rooms", channels: "/os/api/channels",
  crewSearch: "/os/api/crew/search/status", approvals: "/os/api/approvals", usage: "/os/api/usage/refresh", schedules: "/os/api/schedules",
  recap: "/os/api/recap", market: "/os/api/catalog", review: "/os/api/review", skills: "/os/api/skills",
  content: "/os/api/content", youtube: "/os/api/youtube/jobs", studio: "/os/api/studio", imageTools: "/os/api/studio/tools/status", motion: "/os/api/studio/motion",
  voice: "/os/api/tts", files: "/os/api/files/workspaces", web: "/os/api/services", vault: "/os/api/vault/nobody", terminal: "/os/api/pty", spotify: "/os/api/spotify",
  notifications: "/os/api/notify", school: "/os/api/school", signups: "/os/api/signups", family: "/os/api/family/month?from=2026-10-01&to=2026-11-01", kitchen: "/os/api/family/kitchen", gov: "/os/api/gov", leads: "/os/api/leads",
  knowledge: "/os/api/knowledge/search?q=", phone: "/os/api/leads/phone", calendar: "/os/api/calendar",
  messages: "/os/api/messages",
};
// the background loops each area owns in this sandbox (a child area's loops stop with its parent's switch too)
const LOOPS: Partial<Record<FeatureKey, string[]>> = {
  library: ["library-capture"], crewSearch: ["crew-search"], approvals: ["approvals"], schedules: ["notify-crons"],
  notifications: ["notify-crons", "notify-gateway"], crew: ["agent-files", "notify-gateway", "crew-search", "approvals", "notify-crons", "crew-live", "usage-ledger-plans", "year-recap", "secret-notes"], school: ["school-sync"],
  usage: ["usage-ledger-plans"], // the sandbox has an agents folder, so it has a usage ledger
  recap: ["year-recap"], review: ["overnight-review"],
  family: ["family-kitchen"], kitchen: ["family-kitchen"], // Kitchen lives inside Family
  messages: ["messages-carry"], // (its sweep runs while it's off too: a locked note runs out on time whatever the switch says)
};
// what runs with every switch at its default (School starts off, so its loop isn't one of them)
const ALL_LOOPS = ["agent-files", "approvals", "crew-live", "crew-search", "family-kitchen", "library-capture", "messages-sweep", "notify-crons", "notify-gateway", "overnight-review", "phone-uploads", "secret-notes", "signins", "usage-ledger-plans", "year-recap"]; // signins: Settings → Sign-ins, always on; phone-uploads: abandoned phone uploads, swept every hour with the Phones switch on or off; messages-sweep: locked notes run out on time with Messages on or off
const DEFAULTS = Object.fromEntries(FEATURE_REGISTRY.map((f) => [f.id, f.default]));
// only areas backed by unconfigured hardware/services are absent in this sandbox
const ABSENT_HERE: FeatureKey[] = ["desktopLine"];
const ON_HERE = { ...DEFAULTS };

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
const env = (b = box) => ({ BWOS_HERMES_HOME: join(b.dir, "hermes"), OPENROUTER_API_KEY: "" });
const gone = (r: { status: number; data: any }) => r.status === 404 && r.data?.error === FEATURE_OFF;
const loops = async () => ((await api.get("/os/api/health")).data.loops as string[]).filter((l) => !ADDON_LOOPS.has(l)).sort(); // an add-on's are its own tests'
const flip = async (change: Record<string, boolean>) => { const r = await api.put("/os/api/features", change); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };

before(async () => {
  box = await sandbox();
  mkdirSync(join(box.dir, "hermes"), { recursive: true });
  mkdirSync(join(box.dir, "agents"), { recursive: true });
  configure(box, (c) => {
    c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Mira" }] };
    c.crew = { complete: { url: "http://127.0.0.1:9", model: "stand-in" } }; // chat autocomplete: present; a closed port, so no model is ever asked
    c.agentFiles = { root: join(box.dir, "agents") };
    c.family = { calendar: "family@test.example", python: join(box.dir, "no-python-here"), kitchen: true }; // present (Kitchen too); the calendar itself is never reached
    c.studio = { ...c.studio, google: { bin: join(box.dir, "no-agy-here") } }; // Studio's Google engine: present; agy itself is never run
    c.kb = { command: join(box.dir, "no-kb-here") }; // Knowledge: present; kb itself is never run (an empty search asks it nothing)
    c.phone = { number: "(619) 555-0199" }; // the business line: present; no Twilio keys, so it never calls anyone
  });
  srv = await start(box, env());
  api = client(box);
});
after(async () => { if (srv) await stop(srv); });

test("the registry: defaults, the config's choices, the saved ones over them, locks, and areas that follow their parent", () => {
  assert.ok(FEATURE_REGISTRY.every((f) => f.id && f.label && f.description && f.group && typeof f.default === "boolean"));
  assert.equal(new Set(FEATURE_KEYS).size, FEATURE_KEYS.length, "ids are unique");
  assert.ok(FEATURE_REGISTRY.every((f) => !f.needs || FEATURE_KEYS.includes(f.needs)), "a parent is always a registered area");
  assert.deepEqual(resolveFeatures(), DEFAULTS, "nothing configured: every switch is at its default");
  assert.deepEqual(coreOnly(FEATURE_REGISTRY.filter((f) => !f.default).map((f) => f.id)), ["calendar", "projectRepoInvites", "projectAi", "securityCheck", "callDesk", "pages", "school", "messages", "chatComplete", "music", "appLine", "appLinks", "desktopLine"], "everything is on unless it says otherwise");
  assert.deepEqual(resolveFeatures({ nonsense: false, finance: "no" }), DEFAULTS, "unknown keys and non-booleans are ignored");
  assert.equal(resolveFeatures({ school: true }).school, true, "a config switches on what starts off");

  const cfg = { finance: false, content: false, schedules: false };
  const s = featureSettings(cfg, { finance: true, jot: false, bogus: false }, []);
  assert.deepEqual([s.finance, s.content, s.jot, s.crew], [true, false, false, true], "saved choices sit on top of the config's");
  const locked = featureSettings(cfg, { finance: true, jot: false }, ["finance", "jot"]);
  assert.deepEqual([locked.finance, locked.jot], [false, true], "a locked key stays what the config (or the registry) says");

  const e = effective(featureSettings({ crew: false, studio: false, content: false }));
  for (const k of ["rooms", "channels", "crewSearch", "approvals", "usage", "schedules", "motion", "voice", "imageTools", "googleImages", "youtube"] as const) assert.equal(e[k], false, `${k} goes off with its parent`);
  assert.equal(featureSettings({ crew: false }).rooms, true, "but its own switch is remembered");

  const on = resolveFeatures();
  assert.equal(featureOff("/os/api/finance/invoices/BW-1", { ...on, finance: false }), "finance");
  assert.equal(featureOff("/os/api/agent/invoices/next", { ...on, finance: false }), "finance");
  assert.equal(featureOff("/os/api/agent/content/ideas", { ...on, content: false }), "content");
  assert.equal(featureOff("/os/share/abc", { ...on, content: false }), "content");
  assert.equal(featureOff("/os/jot/share-target", { ...on, jot: false }), "jot");
  assert.equal(featureOff("/os/api/studio/motion/abc/file", { ...on, motion: false }), "motion");
  assert.equal(featureOff("/os/api/studio", { ...on, motion: false }), null);
  assert.equal(featureOff("/os/api/agent/voice", { ...on, voice: false }), "voice", "the crew's voice takes go with Voice");
  assert.equal(featureOff("/os/api/agent/voice", on), null);
  assert.equal(featureOff("/os/api/school/assignments/a1/submit", on), "school", "off until it's switched on");
  assert.equal(featureOff("/os/api/agent/school", on), "school");
  assert.equal(featureOff("/os/api/school", { ...on, school: true }), null);
  assert.equal(featureOff("/os/api/comms/default/sessions/s1/project", { ...on, projects: false }), "projects");
  // the automatic GitHub invite is its own switch, off until it's turned on; the rest of a project's routes aren't it
  for (const p of ["/os/api/projects/alpha/repo-access", "/os/api/projects/alpha/bridge-keys/k1/repo-invite", "/os/api/projects/alpha/repo-grants/g1/remove", "/os/api/projects/alpha/repo-grants/g1/check"]) {
    assert.equal(featureOff(p, on), "projectRepoInvites", p);
    assert.equal(featureOff(p, effective({ ...on, projectRepoInvites: true })), null, p);
    assert.ok(featureOff(p, effective({ ...on, projectRepoInvites: true, projects: false })), `${p} goes with Projects`);
  }
  // so is a project in someone's own ChatGPT or Claude
  for (const p of ["/os/api/projects/alpha/ai", "/os/api/projects/alpha/ai/k1", "/os/api/projects/alpha/ai/k1/code"]) {
    assert.equal(featureOff(p, on), "projectAi", p);
    assert.equal(featureOff(p, effective({ ...on, projectAi: true })), null, p);
  }
  for (const p of ["/os/api/projects/alpha/security", "/os/api/projects/alpha/security/run"]) {
    assert.equal(featureOff(p, on), "securityCheck", p);
    assert.equal(featureOff(p, effective({ ...on, securityCheck: true })), null, p);
  }
  for (const p of ["/os/api/projects/alpha/repo", "/os/api/projects/alpha/bridge-keys", "/os/api/projects/alpha/collab"]) assert.equal(featureOff(p, on), null, p);
  assert.equal(featureOff("/os/api/library/tree", { ...on, library: false }), null, "the Library's files stay reachable while Studio, Crew or Projects use them");
  assert.equal(featureOff("/os/api/library/tree", { ...on, library: false, studio: false, crew: false, projects: false, content: false }), "library");
  for (const p of ["/os/api/config", "/os/api/health", "/os/api/features", "/os/login", "/"]) assert.equal(featureOff(p, Object.fromEntries(FEATURE_KEYS.map((k) => [k, false])) as any), null, `${p} is never switched off`);
});

test("everything on by default: GET /os/api/features gives the registry, the settings and what's really on", async () => {
  const r = await api.get("/os/api/features");
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.registry.map((f: any) => f.id), FEATURE_KEYS);
  assert.deepEqual(r.data.features, ON_HERE);
  assert.deepEqual(r.data.settings, DEFAULTS, "the switches are at their defaults; a layout's own are absent here");
  assert.deepEqual(r.data.absent, ABSENT_HERE);
  assert.deepEqual(r.data.locked, ["desktopLine"]);
  assert.deepEqual(await loops(), ALL_LOOPS);
  assert.ok(!existsSync(join(box.dir, "data", "features.json")), "nothing is saved until something changes");
  assert.ok(!existsSync(join(box.dir, "finance.sqlite")), "Finance's database isn't opened until Finance is used");
});

test("every switch, live: its routes go 200 → 404 → 200 and its loops stop and start, with no restart", async () => {
  for (const f of FEATURE_REGISTRY) {
    if (ABSENT_HERE.includes(f.id)) { assert.equal((await api.put("/os/api/features", { [f.id]: true })).status, 409, `${f.id} can't be switched on here`); continue; }
    const path = ROUTE[f.id];
    if (!f.default) { // an area that starts off: the same walk the other way round (404 → 200 → 404)
      const parent = FEATURE_REGISTRY.find((p) => p.id === f.needs && !p.default); // one inside an area that starts off too: that one first
      if (parent) await flip({ [parent.id]: true });
      if (path) assert.ok(gone(await api.get(path)), `${f.id}: ${path} is 404 until it's switched on`);
      const on = await flip({ [f.id]: true });
      assert.deepEqual([on.features[f.id], on.settings[f.id]], [true, true]);
      if (path) assert.ok(!gone(await api.get(path)), `${f.id}: ${path} answers once it's on`);
      assert.deepEqual(await loops(), [...ALL_LOOPS, ...(LOOPS[f.id] ?? [])].sort(), `${f.id}: its loops start`);
      assert.equal((await api.get("/os/api/config")).data.features[f.id], true, "the UI's config says so too");
      const off = await flip({ [f.id]: false });
      assert.equal(off.features[f.id], false);
      if (path) assert.ok(gone(await api.get(path)), `${f.id}: ${path} is gone again`);
      assert.deepEqual(await loops(), ALL_LOOPS, `${f.id}: its loops stop`);
      if (parent) await flip({ [parent.id]: false });
      continue;
    }
    if (path) assert.ok(!gone(await api.get(path)), `${f.id}: ${path} answers while it's on`);
    const off = await flip({ [f.id]: false });
    assert.equal(off.features[f.id], false);
    assert.equal(off.settings[f.id], false);
    if (path) { const r = await api.get(path); assert.ok(gone(r), `${f.id}: ${path} is 404 "${FEATURE_OFF}" while it's off (got ${r.status} ${JSON.stringify(r.data).slice(0, 120)})`); }
    assert.deepEqual(await loops(), ALL_LOOPS.filter((l) => !(LOOPS[f.id] ?? []).includes(l)), `${f.id}: its loops stop, the others keep running`);
    assert.equal((await api.get("/os/api/config")).data.features[f.id], false, "the UI's config says so too");
    const on = await flip({ [f.id]: true });
    assert.equal(on.features[f.id], true);
    if (path) assert.ok(!gone(await api.get(path)), `${f.id}: ${path} is back`);
    assert.deepEqual(await loops(), ALL_LOOPS, `${f.id}: its loops run again`);
  }
  assert.deepEqual(JSON.parse(readFileSync(join(box.dir, "data", "features.json"), "utf8")), { appLinks: false }, "back at the defaults, nothing is kept but a word about the one that decides for itself (test/online.test.ts)");
  assert.ok(existsSync(join(box.dir, "finance.sqlite")), "and Finance opened its database the first time it was asked for");
});

test("an area that lives inside another goes with it, and comes back with it", async () => {
  const s = await flip({ crew: false });
  for (const k of ["rooms", "channels", "crewSearch", "approvals", "usage", "schedules"] as const) {
    assert.equal(s.features[k], false);
    assert.equal(s.settings[k], true, `${k}'s own switch is untouched`);
    assert.ok(gone(await api.get(ROUTE[k]!)), `${k} is off with Crew`);
  }
  assert.ok(gone(await api.get("/os/api/fleet")));
  const back = await flip({ crew: true });
  assert.deepEqual(back.features, ON_HERE);
  assert.ok(!gone(await api.get("/os/api/rooms")));

  // the Library's own view can go while its files stay for Studio and the rest
  await flip({ library: false });
  assert.equal((await api.get("/os/api/library/tree")).status, 200);
  await flip({ studio: false, crew: false, projects: false, content: false });
  assert.ok(gone(await api.get("/os/api/library/tree")));
  await flip({ library: true, studio: true, crew: true, projects: true, content: true });
  assert.equal((await api.get("/os/api/library/tree")).status, 200);
});

test("the switches are the owner's: agent keys are refused, junk is refused, nothing half-applies", async () => {
  const agent = { authorization: `Bearer ${AGENT_KEY}` };
  for (const method of ["GET", "PUT"]) {
    const bare = await fetch(`${box.base}/os/api/features`, { method, headers: { ...agent, "content-type": "application/json" }, body: method === "PUT" ? JSON.stringify({ finance: false }) : undefined });
    assert.equal(bare.status, 403, `${method} with an agent key`);
    const both = await fetch(`${box.base}/os/api/features`, { method, headers: { ...agent, cookie: `bwos=${TOKEN}`, "content-type": "application/json" }, body: method === "PUT" ? JSON.stringify({ finance: false }) : undefined });
    assert.equal(both.status, 403, `${method} with an agent key and the login cookie`);
  }
  assert.equal((await fetch(`${box.base}/os/api/agent/features`, { headers: agent })).status, 404, "there's no agent route for it");
  const cross = await fetch(`${box.base}/os/api/features`, { method: "PUT", headers: { cookie: `bwos=${TOKEN}`, origin: "https://evil.example", "content-type": "application/json" }, body: JSON.stringify({ finance: false }) });
  assert.equal(cross.status, 403, "another site can't flip a switch with the owner's cookie");

  assert.equal((await api.put("/os/api/features", { teleport: true })).status, 400);
  assert.equal((await api.put("/os/api/features", { finance: "off" })).status, 400);
  assert.equal((await api.put("/os/api/features", {})).status, 400);
  assert.equal((await api.put("/os/api/features", { jot: false, teleport: true })).status, 400);
  assert.deepEqual((await api.get("/os/api/features")).data.features, ON_HERE, "a refused change changes nothing");
});

test("config `features` are the install's defaults, saved choices sit on top and survive a restart, and featuresLocked can't be changed", async () => {
  const b = await sandbox();
  configure(b, (c) => {
    c.features = { finance: false, content: false, schedules: false, spotify: false };
    c.featuresLocked = ["spotify", "vault"];
    c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Alix" }] };
  });
  mkdirSync(join(b.dir, "hermes"), { recursive: true });
  const e = env(b);
  let s = await start(b, e);
  try {
    const a = client(b);
    let st = (await a.get("/os/api/features")).data;
    assert.deepEqual([st.features.finance, st.features.content, st.features.youtube, st.features.schedules, st.features.jot], [false, false, false, false, true]);
    assert.deepEqual(st.defaults.finance, false);
    assert.deepEqual(st.locked.sort(), ["desktopLine", "spotify", "vault"]);
    for (const k of ["finance", "content", "youtube", "schedules", "spotify"] as const) assert.ok(gone(await a.get(ROUTE[k]!)), `${k} is off from the start`);
    assert.ok(!((await a.get("/os/api/health")).data.loops as string[]).includes("notify-crons"), "the cron watcher never started");
    assert.ok(!existsSync(join(b.dir, "finance.sqlite")), "Finance's database was never opened");

    // a locked switch can't be moved, either way
    for (const change of [{ spotify: true }, { vault: false }]) {
      const r = await a.put("/os/api/features", change);
      assert.equal(r.status, 409);
      assert.match(r.data.error, /locked on this OS/);
    }
    assert.ok(gone(await a.get("/os/api/spotify")));
    assert.ok(!gone(await a.get("/os/api/vault/nobody")));

    // she turns Finance on and Jot off herself
    st = (await a.put("/os/api/features", { finance: true, jot: false })).data;
    assert.deepEqual([st.features.finance, st.features.jot], [true, false]);
    assert.equal((await a.get("/os/api/finance/overview")).status, 200);
    assert.deepEqual(JSON.parse(readFileSync(join(b.dir, "data", "features.json"), "utf8")), { jot: false, finance: true }, "only what differs from the install's defaults is kept");

    await stop(s);
    s = await start(b, e);
    st = (await a.get("/os/api/features")).data;
    assert.deepEqual([st.features.finance, st.features.jot, st.features.content, st.features.spotify], [true, false, false, false], "her choices are still there after a restart");
    assert.ok(gone(await a.get("/os/api/jot/summary")));
    // back to the install's default: the saved choice is dropped, not stored as "false"
    await a.put("/os/api/features", { finance: false, jot: true });
    assert.deepEqual(JSON.parse(readFileSync(join(b.dir, "data", "features.json"), "utf8")), {});
    assert.ok(existsSync(join(b.dir, "finance.sqlite")), "switching Finance off again deleted nothing");
  } finally { await stop(s); }
});

test("timers: a gated loop runs nothing while its area is off, isn't listed, and runs at once when it comes back on", async () => {
  let on = false, runs = 0;
  const pass = every("test-gated", "Gated loop", 40, () => { runs++; return "ran"; }, { first: 0, on: () => on });
  await sleep(140);
  assert.equal(runs, 0, "no pass while it's off, not the first one and not the ticks");
  assert.ok(!list().some((l) => l.id === "test-gated"), "and it isn't listed as running");
  await pass();
  assert.equal(runs, 0, "asking it directly runs nothing either");

  // "Right away" is checked with no time in between: wake() starts the pass before it returns. After a short wait, the
  // 40 ms interval may have ticked once as well on a busy machine (that's its schedule, not a second wake), so the count
  // is at least that one pass and at most one more.
  on = true;
  wake();
  assert.equal(runs, 1, "switched on: it runs right away, without waiting out its interval");
  await sleep(5);
  assert.ok(runs >= 1 && runs <= 2, `still that pass, and at most one interval tick (${runs} passes)`);
  await sleep(130);
  assert.ok(runs >= 3, `then on its interval (${runs} passes)`);
  assert.equal(list().find((l) => l.id === "test-gated")?.status, "ok");

  on = false;
  wake();
  const at = runs;
  await sleep(120);
  assert.equal(runs, at, "switched off: it stops");
  on = true; wake();
  assert.equal(runs, at + 1, "back on: it runs right away again");
  await sleep(5);
  assert.ok(runs >= at + 1 && runs <= at + 2, `and at most one interval tick after (${runs - at} passes)`);
  on = false;
});

test("another person's OS: what it has nothing behind (one agent, no song service) is off and not offered", async () => {
  const b = await sandbox();
  configure(b, (c) => {
    c.instance = { product: "Kira OS", owner: "Kira", pronoun: "she" };
    c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Alix" }] };
  });
  mkdirSync(join(b.dir, "hermes"), { recursive: true });
  // no Claude or Codex installed either: those count toward a room's two members (server/features.ts), so the stand-ins
  // helpers.ts gives every test would bring Rooms in
  const e = { ...env(b), BWOS_DIST: fakeDist(b), BWOS_CLAUDE_BIN: join(b.dir, "no-claude"), BWOS_CODEX_BIN: join(b.dir, "no-codex") };
  let s = await start(b, e);
  try {
    const a = client(b);
    let st = (await a.get("/os/api/features")).data;
    assert.deepEqual(coreOnly(st.absent.sort()), ["chatComplete", "desktopLine", "family", "googleImages", "kitchen", "rooms", "songs", "spaces", "video"]);
    assert.deepEqual([st.features.approvals, st.features.rooms, st.features.crewSearch, st.features.usage], [true, false, true, true]);
    assert.equal((await a.get(ROUTE.approvals!)).status, 200, "Approvals needs no plugin: what an agent stops to ask in a chat is answered there (server/chat-approvals.ts)");
    assert.ok(gone(await a.get(ROUTE.rooms!)), "rooms isn't on this OS");
    const r = await a.put("/os/api/features", { rooms: true });
    assert.equal(r.status, 409); assert.match(r.data.error, /isn't on this OS: group chats need two members or more/);
    const html = await (await fetch(b.base + "/", { headers: { cookie: `bwos=${TOKEN}` } })).text();
    assert.deepEqual(coreOnly(JSON.parse(html.match(/"absent":(\[[^\]]*\])/)![1])), ["rooms","songs","video","family","googleImages","kitchen","desktopLine","chatComplete","spaces"], "the page knows before any script runs");
    await stop(s);

    // a second agent, a song service and a bid board: Rooms, Songs and Government are offered
    configure(b, (c) => { c.hermes.profiles.push({ id: "bea", name: "Bea" }); c.studio = { ...(c.studio ?? {}), songsUrl: "http://127.0.0.1:9" }; });
    s = await start(b, e);
    st = (await a.get("/os/api/features")).data;
    assert.deepEqual(coreOnly(st.absent), ["video", "family", "googleImages", "kitchen", "desktopLine", "chatComplete", "spaces"], "areas without services or configuration stay hidden");
    assert.deepEqual([st.features.approvals, st.features.rooms, st.features.songs], [true, true, true]);
  } finally { await stop(s); }
});
