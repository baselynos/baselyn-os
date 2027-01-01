// Whose OS it is (config `instance`): with nothing set it is Baselyn OS; with names set they reach
// the UI's config, the shell the server writes (index.html, safely), the login page and the web manifest.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ADDON_FEATURES, BRUCE_INSTANCE, TOKEN, client, configure, fakeDist, sandbox, start, stop } from "./helpers.ts";
import { DEFAULT_INSTANCE, FEATURE_KEYS, FEATURE_REGISTRY } from "../src/lib/instance-defs.ts";

const REPO = resolve(import.meta.dirname, "..");
const servers: ChildProcess[] = [];
after(async () => { for (const s of servers) await stop(s); });
const cookie = { cookie: `bwos=${TOKEN}` };
const payloadOf = (html: string) => {
  const m = html.match(/<script>window\.__BWOS_INSTANCE__=(\{.*?\});(.*?)<\/script>/s);
  assert.ok(m, "the shell carries the instance payload");
  return JSON.parse(m[1]);
};

test("Bruce's own OS (his instance block, stock): Baselyn OS, everything on, no skin — the shell, the login page and the manifest are the built-in ones", async () => {
  const box = await sandbox(); // the sandbox is the owner's own OS (test/helpers.ts BRUCE_INSTANCE)
  configure(box, (c) => { c.hermes = { api: "", profiles: [{ id: "default", name: "Mira" }] }; });
  const srv = await start(box, { BWOS_DIST: fakeDist(box) });
  servers.push(srv);
  const api = client(box);

  const cfg = (await api.get("/os/api/config")).data;
  assert.deepEqual(cfg.instance, { product: "Bruce Works OS", owner: "Bruce", brand: "Bruce Works", short: "OS", agent: "Mira", agentProfile: "default", agentId: "mira", profiles: [{ id: "default", name: "Mira" }], pronoun: "he", nav: [], stock: true }, "his names, from his config");
  assert.equal(cfg.skin, null);
  assert.deepEqual(Object.keys(cfg.features).sort(), [...FEATURE_KEYS].sort());
  const defaults = { ...Object.fromEntries(FEATURE_REGISTRY.filter((f) => !ADDON_FEATURES.has(f.id)).map((f) => [f.id, f.default])), family: false, kitchen: false, googleImages: false }; // no Family calendar (so no Kitchen either), no studio.google, no kb: none of them is here
  assert.deepEqual(Object.fromEntries(Object.entries(cfg.features).filter(([k]) => !ADDON_FEATURES.has(k))), defaults, "every feature is at its default: on, except the ones that start off (Calendar, Pages, School, Class signups, Music, Secure Intake), Family, with no Family calendar, and Google images, with no studio.google");
  assert.deepEqual(FEATURE_REGISTRY.filter((f) => !f.default && !ADDON_FEATURES.has(f.id)).map((f) => f.id), ["calendar", "projectRepoInvites", "projectAi", "securityCheck", "callDesk", "pages", "school", "messages", "chatComplete", "music", "appLine", "appLinks", "desktopLine"]); // messages: off until its owner switches it on
  // Crew → Channels is the standard OS's (every install's), on from the start, and lives inside Crew
  const channels = FEATURE_REGISTRY.find((f) => f.id === "channels");
  assert.deepEqual([channels?.default, channels?.group, channels?.needs, ADDON_FEATURES.has("channels"), cfg.features.channels], [true, "Crew", "crew", false, true]);

  const html = await (await fetch(`${box.base}/`, { headers: cookie })).text();
  assert.match(html, /<title>Baselyn OS<\/title>/);
  assert.match(html, /name="apple-mobile-web-app-title" content="Baselyn"/);
  assert.match(html, /name="theme-color" content="#101215"/);
  assert.match(html, /href="\/icons\/favicon\.svg"/);
  assert.ok(!html.includes("/os/skin/"), "no skin link, no skin art");
  assert.ok(!/id="bwos-skin/.test(html));
  const p = payloadOf(html);
  assert.deepEqual([p.instance.product, p.instance.owner, p.instance.brand, p.instance.short, p.instance.agent], ["Bruce Works OS", "Bruce", "Bruce Works", "OS", "Mira"]);
  assert.equal(p.skin, null);
  assert.deepEqual(Object.fromEntries(Object.entries(p.features).filter(([k]) => !ADDON_FEATURES.has(k))), defaults);
  // with the payload taken out, the shell is the file on disk, byte for byte
  assert.equal(html.replace(/<script>window\.__BWOS_INSTANCE__=.*?<\/script>/s, ""), readFileSync(resolve(box.dir, "dist/index.html"), "utf8"));

  // the manifest is the repo's own file, untouched; the login page is the Field Manual one
  const man = await fetch(`${box.base}/manifest.webmanifest`);
  assert.equal(await man.text(), readFileSync(resolve(REPO, "public/manifest.webmanifest"), "utf8"));

  // the Home Screen icon, however an iPhone asks for it, before anyone logs in: the tag's own address, the site-root
  // names iOS also tries, and a HEAD check first (iOS 27 beta added "B" icons when these went to the login page)
  const touch = readFileSync(resolve(REPO, "public/icons/apple-touch-icon.png"));
  for (const path of ["/icons/apple-touch-icon.png", "/apple-touch-icon.png", "/apple-touch-icon-precomposed.png", "/apple-touch-icon-180x180.png"]) {
    const r = await fetch(box.base + path, { redirect: "manual" });
    assert.equal(r.status, 200, path);
    assert.equal(r.headers.get("content-type"), "image/png", path);
    assert.ok(Buffer.from(await r.arrayBuffer()).equals(touch), `${path} is the app icon`);
  }
  for (const path of ["/icons/apple-touch-icon.png", "/apple-touch-icon.png", "/icons/icon-192.png", "/manifest.webmanifest"]) {
    const r = await fetch(box.base + path, { method: "HEAD", redirect: "manual" });
    assert.equal(r.status, 200, `HEAD ${path}`);
    assert.ok(Number(r.headers.get("content-length")) > 0, `HEAD ${path} says how big it is`);
  }
  assert.equal((await fetch(`${box.base}/apple-touch-icon.html`, { redirect: "manual" })).status, 303, "only the icon names are public, nothing that merely starts with them");
  const login = await (await fetch(`${box.base}/os/login`)).text();
  assert.match(login, /<title>Baselyn OS<\/title>/);
  assert.match(login, /<h1>Baselyn OS<\/h1>/);
  assert.match(login, /src="\/icons\/icon-192\.png"/);
  assert.match(login, /background:var\(--bg-1,#15181c\)/);
  assert.ok(!login.includes("/os/skin/"));
});

test("nothing configured (no instance block): a plain OS, nobody's: no Bruce names, no Bruce sites, no Bruce folders", async () => {
  const box = await sandbox();
  configure(box, (c) => { delete c.instance; delete c.sites; delete c.finance.invoicePrefix; delete c.finance.quotePrefix; });
  const srv = await start(box, { BWOS_DIST: fakeDist(box) });
  servers.push(srv);
  const api = client(box);
  const cfg = (await api.get("/os/api/config")).data;
  assert.deepEqual(cfg.instance, { ...DEFAULT_INSTANCE, profiles: [] });
  assert.equal(cfg.instance.stock, false);
  const html = await (await fetch(`${box.base}/`, { headers: cookie })).text();
  assert.match(html, /<title>Baselyn OS<\/title>/);
  assert.doesNotMatch(payloadOf(html).instance.product + payloadOf(html).instance.owner + payloadOf(html).instance.agent, /Bruce|Mira/);
  assert.deepEqual((await api.get("/os/api/services")).data.groups, [], "no sites file: an empty directory");
  assert.deepEqual((await api.get("/os/api/projects")).data.projects, [], "no projects roots: no projects (never Bruce's NAS)");
  assert.deepEqual((await api.get("/os/api/vps-traffic")).data, { on: false }, "no VPS panel unless the config names one (never Bruce's VPS)");
});

test("instance names reach the UI config, the shell, the login page and the manifest", async () => {
  const box = await sandbox();
  configure(box, (c) => {
    c.instance = { product: "Kira OS", owner: "Kira", pronoun: "she", nav: ["command", "school", "jot", "school", "../etc", 7] };
    c.hermes = { api: "", profiles: [{ id: "default", name: "Alix" }] };
    delete c.mira; // no Mission Control, no ssh: the defaults a new host gets
  });
  const srv = await start(box, { BWOS_DIST: fakeDist(box) });
  servers.push(srv);
  const api = client(box);

  const cfg = (await api.get("/os/api/config")).data;
  assert.deepEqual(cfg.instance, { product: "Kira OS", owner: "Kira", brand: "Kira", short: "OS", agent: "Alix", agentProfile: "default", agentId: "alix", profiles: [{ id: "default", name: "Alix" }], pronoun: "she", nav: ["command", "school", "jot"], stock: false });

  const html = await (await fetch(`${box.base}/`, { headers: cookie })).text();
  assert.match(html, /<title>Kira OS<\/title>/);
  assert.match(html, /name="apple-mobile-web-app-title" content="Kira OS"/);
  assert.equal(payloadOf(html).instance.owner, "Kira");
  assert.ok(!html.includes("Bruce"), "nothing of Bruce's is left in the shell");

  const login = await (await fetch(`${box.base}/os/login`)).text();
  assert.match(login, /<title>Kira OS<\/title>/);
  assert.match(login, /<h1>Kira OS<\/h1>/);
  assert.ok(!/bruce/i.test(login));
  const bad = await fetch(`${box.base}/os/login`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "token=nope" });
  assert.equal(bad.status, 401);
  assert.match(await bad.text(), /Wrong token/);

  const man = await (await fetch(`${box.base}/manifest.webmanifest`)).json();
  assert.equal(man.name, "Kira OS");
  assert.equal(man.short_name, "Kira OS");
  assert.equal(man.share_target.action, "/os/jot/share-target", "the share target is kept");
  assert.ok(!/bruce/i.test(JSON.stringify(man)));

  // what the owner does in Finance is written down under their own name (2026-12-30: every OS said "reserved by bruce")
  const inv = (await api.post("/os/api/finance/invoices", { client_name: "Harbor Street Bakery", amount: "640" })).data;
  assert.match(inv.notes, /^Number reserved by Kira \d{4}-/);
  assert.match((await api.put(`/os/api/finance/invoices/${inv.id}`, { status: "paid", notes_append: "Paid by check" })).data.notes, /\d Kira: Paid by check$/);

  // no Mission Control on this host: the roster is the Hermes profiles (the API is off here, so the one agent is offline)
  const fleet = (await api.get("/os/api/fleet")).data;
  assert.equal(fleet.error, null);
  assert.deepEqual(fleet.value.map((a: any) => [a.id, a.name, a.status, a.role]), [["alix", "Alix", "offline", "Hermes agent"]], "a roster of one, by the name and id the chats use");
  // Studio's Field Manual presets are the owner's brand: another OS starts with none of them
  assert.deepEqual((await api.get("/os/api/studio")).data.presets, [{ id: "none", label: "No preset" }]);
});

test("the template config in deploy/template boots as it is: a new host's names, no Bruce paths, an empty sites directory", async () => {
  const box = await sandbox();
  const tpl = JSON.parse(readFileSync(resolve(REPO, "deploy/template/config.example.json"), "utf8"));
  assert.ok(!/bruce|mira|truenas|192\.168/i.test(JSON.stringify(tpl)), "nothing of Bruce's host is in the template");
  // only what has to differ on this machine: where it listens, and folders inside the sandbox
  writeFileSync(resolve(box.dir, "config.json"), JSON.stringify({ ...tpl, host: "127.0.0.1", port: box.port, allowedHosts: [], terminals: false,
    workspaces: [], library: { ...tpl.library, root: resolve(box.dir, "library") }, projects: { roots: [{ path: resolve(box.dir, "projects"), kind: "mine" }] } }));
  const srv = await start(box);
  servers.push(srv);
  const api = client(box);
  const cfg = (await api.get("/os/api/config")).data;
  assert.deepEqual([cfg.instance.product, cfg.instance.owner, cfg.instance.brand, cfg.instance.agent, cfg.instance.pronoun], ["Baselyn OS", "Me", "Baselyn", "your agent", "they"]);
  // the template's own switches (Missions isn't one: it's the owner's add-on, not in the standard OS)
  assert.deepEqual([cfg.features.finance, cfg.features.content, cfg.features.schedules, cfg.features.school], [true, true, true, false], "the template's own defaults");
  assert.deepEqual((await api.get("/os/api/services")).data.groups, [], "Bruce's sites directory isn't anyone else's");
  assert.deepEqual((await api.get("/os/api/projects")).data.projects, []);
  assert.deepEqual((await api.get("/os/api/fleet")).data, { value: [], error: null, at: (await api.get("/os/api/fleet")).data.at });
  assert.equal((await api.get("/os/api/usage")).status, 200);
});

test("the payload can't break out of its <script>: names are escaped in the JSON and in the HTML", async () => {
  const box = await sandbox();
  const evil = `</script><script>alert(1)</script><!--`;
  configure(box, (c) => { c.instance = { product: evil.slice(0, 40), owner: `"><img src=x onerror=alert(2)>`, brand: "A & B C" }; });
  const srv = await start(box, { BWOS_DIST: fakeDist(box) });
  servers.push(srv);

  const html = await (await fetch(`${box.base}/`, { headers: cookie })).text();
  assert.equal(html.match(/<script>/g)!.length, 1, "exactly the one inline script the server wrote");
  assert.ok(!html.includes("<script>alert(1)"));
  assert.ok(!html.includes("<img src=x"));
  assert.ok(!html.includes(" "), "no raw line separator inside the script");
  const p = payloadOf(html);
  assert.equal(p.instance.product, evil.slice(0, 40), "and the value survives the escaping intact");
  assert.equal(p.instance.owner, `"><img src=x onerror=alert(2)>`);
  assert.equal(p.instance.brand, "A & B C");
  assert.match(html, /<title>&lt;\/script&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;&lt;!--<\/title>/);

  const login = await (await fetch(`${box.base}/os/login`)).text();
  assert.ok(!login.includes("<script>alert(1)"));
  const man = await (await fetch(`${box.base}/manifest.webmanifest`)).json();
  assert.equal(man.name, evil.slice(0, 40));

  // "$&", "$1", "$'" and "$`" mean something to String.replace: in a name they're just text
  const b2 = await sandbox();
  const tricky = "Cash $& Carry $1 $' $` $$ OS";
  configure(b2, (c) => { c.instance = { product: tricky, owner: "$&", brand: "$'" }; });
  const s2 = await start(b2, { BWOS_DIST: fakeDist(b2) });
  servers.push(s2);
  const h2 = await (await fetch(`${b2.base}/`, { headers: cookie })).text();
  assert.equal(payloadOf(h2).instance.product, tricky);
  assert.ok(h2.includes(`<title>Cash $&amp; Carry $1 $&#39; $\` $$ OS</title>`), "the title is the name, escaped, with every $ intact");
  assert.equal(h2.match(/<\/head>/g)!.length, 1);
  assert.equal(h2.match(/<title>/g)!.length, 1);
  assert.equal(h2.replace(/<script>window\.__BWOS_INSTANCE__=.*?<\/script>/s, "").replace(/<title>.*?<\/title>/s, "").replace(/(apple-mobile-web-app-title" content=")[^"]*/, "$1"),
    readFileSync(resolve(b2.dir, "dist/index.html"), "utf8").replace(/<title>.*?<\/title>/s, "").replace(/(apple-mobile-web-app-title" content=")[^"]*/, "$1"), "and nothing else in the shell moved");
});

test("what the OS tells agents and writes to files uses this instance's names and pronoun; Bruce's wording is untouched on his own", async () => {
  const run = (instance: object | null, code: string) => {
    const dir = mkdtempSync(join(tmpdir(), "bwos-named-"));
    writeFileSync(join(dir, "config.json"), JSON.stringify({ host: "127.0.0.1", port: 1, library: { root: join(dir, "library") }, ...(instance ? { instance } : {}) }));
    return execFileSync(process.execPath, ["--input-type=module", "-e", code], { cwd: REPO, encoding: "utf8", env: { ...process.env, BWOS_CONFIG: join(dir, "config.json"), BWOS_DATA: join(dir, "data") } }).trim();
  };
  const code = `const { named } = await import("./server/instance.ts"); console.log(named("Turn Bruce's idea into a prompt for Bruce Works Studio. Keep his intent; he decides. BRUCE WORKS // HIS OWN WORDS. Tell him himself."));`;
  assert.equal(run(BRUCE_INSTANCE, code), "Turn Bruce's idea into a prompt for Bruce Works Studio. Keep his intent; he decides. BRUCE WORKS // HIS OWN WORDS. Tell him himself.", "his own OS: his wording, word for word");
  // no instance block at all is a plain OS, nobody's (plan Phase E): never the owner's wording
  assert.equal(run(null, code), "Turn Owner's idea into a prompt for Baselyn Studio. Keep their intent; they decide. BASELYN // THEIR OWN WORDS. Tell them themself.");
  assert.equal(run({ product: "Kira OS", owner: "Kira", pronoun: "she" }, code), "Turn Kira's idea into a prompt for Kira Studio. Keep her intent; she decides. KIRA // HER OWN WORDS. Tell her herself.");
  assert.equal(run({ product: "Pat $& Co OS", owner: "Pat" }, code), "Turn Pat's idea into a prompt for Pat $& Co Studio. Keep their intent; they decide. PAT $& CO // THEIR OWN WORDS. Tell them themself.");
  const verbs = `const { named } = await import("./server/instance.ts"); console.log(named("he has it; he is sure; he always says so; he presses Post; he gave; what he wants"));`;
  assert.equal(run({ product: "Pat OS", owner: "Pat" }, verbs), "they have it; they are sure; they always says so; they press Post; they gave; what they want");
});
