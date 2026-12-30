import assert from "node:assert/strict";
import dns from "node:dns/promises";
import { mkdirSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { makeConnectCode, parseConnectCode } from "../src/lib/connected-projects.ts";
import { configure, sandbox, stop, TOKEN, useSandbox } from "./helpers.ts";
import { item, person, side, until, yesJoin } from "./messages-kit.ts";
import type { Choice } from "../src/lib/messages.ts";

const box = await sandbox();
after(() => rmSync(box.dir, { recursive: true, force: true }));
useSandbox(box);
process.env.BWOS_TOKEN = TOKEN;
const projects = join(box.dir, "work"), data = join(box.dir, "data");
const folder = join(box.library, "Music"), origin = "https://projects.example.test";
configure(box, (c) => {
  c.features = { messages: true, projects: true, music: true, library: true };
  c.projects = { roots: [{ path: projects, kind: "client" }], shareBaseUrl: origin };
});
for (const dir of [folder, join(projects, "Island"), join(data, "skins", "slate"), join(box.dir, "os-folder", "addons", "charts")])
  mkdirSync(dir, { recursive: true });
writeFileSync(join(data, "skins", "slate", "skin.json"), JSON.stringify({ name: "Slate", defaultTheme: "dark" }));
writeFileSync(join(folder, "song.mp3"), "sample audio");
writeFileSync(join(folder, "large.mp3"), "");
truncateSync(join(folder, "large.mp3"), 24 * 1024 ** 2 + 1);
symlinkSync(join(folder, "song.mp3"), join(folder, "alias.mp3"));
writeFileSync(join(data, "music.json"), JSON.stringify([{ id: "music", name: "Favorites", folder: "Music",
  tracks: ["song", "large", "alias", "waiting"].map((id) => ({
    id, title: id, artist: "Rae", file: "Music/" + id + ".mp3", state: id === "waiting" ? "waiting" : "done",
  })) }]));

const { choices, prepareChoice, joinProject, revokeProject } = await import("../server/message-choices.ts");
const features = await import("../server/features.ts");
const { ownerKeys, projectFor } = await import("../server/project-collab.ts");
const { listConnections } = await import("../server/connected-projects.ts");

test("choices come from installed items and saved songs, with no paths or credentials", async () => {
  const { items } = await choices();
  assert.ok(items.some((i) => i.kind === "skin" && i.title === "Slate"));
  assert.ok(items.some((i) => i.kind === "addon" && i.id === "charts"));
  assert.ok(items.some((i) => i.kind === "song" && i.title === "song"));
  assert.ok(!JSON.stringify(items).includes(box.dir));
  assert.ok(!items.some((i) => i.title === "waiting"));
  const { share } = await prepareChoice({ kind: "skin", id: "slate" }, "Sam");
  assert.equal(share.title, "Slate");
  assert.ok(!("id" in share));
  await assert.rejects(prepareChoice({ kind: "addon", id: "not-installed" }, "Sam"));
});

test("an official cached skin points to the exact catalog version without refreshing it", async (t) => {
  const { computeBundleSha256, DEFAULT_CATALOG_REPO } = await import("../server/catalog.ts");
  const files = [{ path: "skin.json", sha256: "a".repeat(64) }], commit = "b".repeat(40);
  const entry = { id: "sunset", name: "Sunset", path: "skins/sunset", files, official: true, commit, sha256: computeBundleSha256(files) };
  writeFileSync(join(data, "catalog-cache.json"), JSON.stringify({ source: DEFAULT_CATALOG_REPO + "@main",
    fetchedAt: new Date(0).toISOString(), doc: { version: 1, skins: [entry] } }));
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected network call"); });
  const { share } = await prepareChoice({ kind: "skin", id: "sunset" }, "Sam");
  assert.equal(share.url, "https://github.com/" + DEFAULT_CATALOG_REPO + "/tree/" + commit + "/skins/sunset");
  assert.equal(fetch.mock.callCount(), 0);
});

test("song bytes come from the approved Music folder with a hard limit and the Music switch on", async () => {
  const song = (id: string) => prepareChoice({ kind: "song", id: "music:" + id }, "Sam");
  const { share, bytes } = await song("song");
  assert.equal(share.mime, "audio/mpeg");
  assert.equal(bytes?.toString(), "sample audio");
  await assert.rejects(song("large"), { code: 413 });
  await assert.rejects(song("alias"));
  await assert.rejects(song("waiting"));
  features.set({ music: false });
  await assert.rejects(song("song"));
  assert.ok(!(await choices()).items.some((i) => i.kind === "song"));
});

test("a grant requires a public host, a real local project and a role, and stays revocable with Projects off", async (t) => {
  const item = (await choices()).items.find((i) => i.kind === "project")!;
  const p = projectFor(item.projectId!);
  assert.equal(ownerKeys(p).length, 0);
  const input = { ...item, role: "collaborator" };
  const mock = t.mock.method(dns, "lookup", async () => [{ address: "192.168.50.20", family: 4 }]);
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  await assert.rejects(prepareChoice(input, "Sam"));
  mock.mock.mockImplementation(async () => [{ address: "8.8.8.8", family: 4 }]);
  await assert.rejects(prepareChoice({ ...input, role: "owner" }, "Sam"));
  assert.equal(ownerKeys(p).length, 0);
  const { share, code, grant } = await prepareChoice(input, "Sam");
  assert.ok(code && grant);
  assert.equal(parseConnectCode(code)?.url, origin);
  assert.equal(ownerKeys(p)[0].role, "collaborator");
  assert.ok(!JSON.stringify(share).includes(code));
  features.set({ projects: false });
  await assert.rejects(prepareChoice(input, "Another"));
  revokeProject(grant);
  assert.ok(ownerKeys(p)[0].revokedAt);
  features.set({ projects: true });
});

test("the invitation matches the shown host, role and project, with consent still current at save", async (t) => {
  const key = "bwp_" + "a".repeat(32);
  const code = (url: string) => makeConnectCode({ url, projectName: "Island", ownerLabel: "Lee", key });
  const share = { kind: "project", title: "Island", detail: "", role: "viewer", origin, state: "offered" } as const;
  let role = "collaborator", title = "Island";
  const fetch = t.mock.method(globalThis, "fetch", async (target: URL, init: RequestInit) => {
    assert.equal(target.href, origin + "/os/api/bridge/v1/project");
    assert.equal(init.redirect, "manual");
    return Response.json({ name: title, access: { role } });
  });
  for (const url of ["http://projects.example.test", "https://localhost", "https://127.0.0.1", "https://[::1]", "https://192.168.50.10", origin + "/different"]) {
    await assert.rejects(joinProject(code(url), { ...share, origin: url }, () => true));
  }
  await assert.rejects(joinProject(code("https://another.example.test"), share, () => true));
  assert.equal(fetch.mock.callCount(), 0);
  await assert.rejects(joinProject(code(origin), share, () => true));
  role = "viewer";
  title = "Different";
  await assert.rejects(joinProject(code(origin), share, () => true));
  title = "Island";
  let checks = 0;
  await assert.rejects(joinProject(code(origin), share, () => ++checks === 1));
  assert.equal(listConnections().length, 0);
  const id = await joinProject(code(origin), share, () => true);
  assert.equal(listConnections()[0].id, id);
  assert.ok(!JSON.stringify(listConnections()).includes(key));
});

test("a plugin recommendation carries a name and public link only", async (t) => {
  const mock = t.mock.method(dns, "lookup", async () => [{ address: "8.8.8.8", family: 4 }]);
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  const plugin = (url: string) => prepareChoice({ kind: "plugin", id: "link", title: "Notes", url }, "Sam");
  const url = "https://plugins.example.test/notes";
  assert.deepEqual(await plugin(url), { share: { kind: "plugin", title: "Notes", detail: "plugins.example.test", url } });
  for (const bad of ["http://plugins.example.test/", "https://127.0.0.1", "https://someone@plugins.example.test/", url + "?foo=bar", url + "#account"]) {
    await assert.rejects(plugin(bad));
  }
  mock.mock.mockImplementation(async () => [{ address: "192.168.50.20", family: 4 }]);
  await assert.rejects(plugin(url));
});

test("two OSes send an invitation in Messages, join through the real project bridge and end access", async (t) => {
  // Only in these two throwaway processes: the public name is made up. Map just its
  // project bridge to the local test OS. Everything else uses the normal OS clients.
  const hook = join(box.dir, "bridge.mjs");
  writeFileSync(hook, `
    import dns from "node:dns/promises";
    import { syncBuiltinESMExports } from "node:module";
    const lookup = dns.lookup, request = globalThis.fetch;
    dns.lookup = (host, options) => host === "projects.example.test"
      ? Promise.resolve([{ address: "8.8.8.8", family: 4 }]) : lookup(host, options);
    syncBuiltinESMExports();
    globalThis.fetch = (target, init) => {
      if (!String(target).startsWith("https://projects.example.test/os/api/bridge/v1/")) return request(target, init);
      const u = new URL(target);
      return request(process.env.TEST_BRIDGE + u.pathname + u.search, { ...init, dispatcher: undefined });
    };
  `);
  const env = { NODE_OPTIONS: "--import=" + hook };
  const root = join(box.dir, "shared");
  mkdirSync(join(root, "Harbor"), { recursive: true });
  const song = Buffer.alloc(99_000, 10);
  const sender = await side("Lee", env, (c) => {
    c.features.music = c.features.library = true;
    const folder = join(c.library.root, "Music"), data = join(dirname(c.library.root), "data");
    mkdirSync(folder, { recursive: true });
    mkdirSync(data, { recursive: true, mode: 0o700 });
    writeFileSync(join(folder, "waves.mp3"), song);
    writeFileSync(join(data, "music.json"), JSON.stringify([{ id: "album", name: "Beach", folder: "Music",
      tracks: [{ id: "waves", title: "Waves", artist: "Rae", state: "done", file: "Music/waves.mp3" }] }]));
    c.projects = { roots: [{ path: root, kind: "client" }], shareBaseUrl: origin };
  });
  t.after(async () => { await stop(sender.srv); rmSync(sender.box.dir, { recursive: true, force: true }); });
  const receiver = await side("Sky", { ...env, TEST_BRIDGE: sender.box.base });
  t.after(async () => { await stop(receiver.srv); rmSync(receiver.box.dir, { recursive: true, force: true }); });
  const api = "/os/api/messages";
  const ok = ({ data, status }: { data: any; status: number }) => {
    assert.equal(status, 200, data.error);
    assert.ok(!/bwos-project:v1:|bwp_[a-f0-9]{32}/.test(JSON.stringify(data)));
    return data;
  };
  const invite = ok(await sender.api.post(api + "/invites", { url: sender.box.base }));
  const link = ok(await receiver.api.post(api + "/join", yesJoin(invite.code))).person.id;
  const path = api + "/people/" + link;
  ok(await sender.api.post(path + "/accept"));
  await until(() => person(receiver, link), (p) => p?.state === "active", "acceptance");
  for (const os of [sender, receiver]) ok(await os.api.post(path + "/check", { match: true }));
  const plugin = { kind: "plugin", id: "link", title: "Notebook", url: origin + "/notebook" };
  const recommended = ok(await sender.api.post(path + "/share", plugin));
  const card = await until(() => item(receiver, link, recommended.id), (i) => !!i?.share, "plugin recommendation");
  assert.equal(card.share.url, plugin.url);
  assert.equal(card.share.title, plugin.title);

  const items: Choice[] = ok(await sender.api.get(api + "/choices")).items;
  const track = items.find((i) => i.kind === "song" && i.title === "Waves");
  assert.ok(track);
  const sentSong = ok(await sender.api.post(path + "/share", { kind: "song", id: track.id }));
  await until(() => item(receiver, link, sentSong.id), (i) => i?.share?.size === song.length, "song delivery");
  const media = path + "/items/" + sentSong.id + "/media?offset=";
  const first = ok(await receiver.api.get(media + "0"));
  const second = ok(await receiver.api.get(media + first.offset));
  assert.ok(Buffer.concat([Buffer.from(first.data, "base64"), Buffer.from(second.data, "base64")]).equals(song));

  const project = items.find((i) => i.kind === "project" && i.title === "Harbor");
  assert.ok(project);
  const shares = "/os/api/connected-projects";
  const offer = ok(await sender.api.post(path + "/share", { kind: "project", id: project.id, role: "viewer" }));
  await until(() => item(receiver, link, offer.id), (i) => !!i?.share, "first invitation");
  const decision = path + "/items/" + offer.id + "/project";
  ok(await receiver.api.post(decision, { action: "decline" }));
  await until(() => item(sender, link, offer.id), (i) => i?.share?.state === "declined", "declined invitation");
  assert.equal((await receiver.api.post(decision, { action: "join" })).status, 409);
  assert.deepEqual(ok(await receiver.api.get(shares)).connections, []);
  // The same person's next invitation can only be made once the old grant is withdrawn.
  for (const role of ["viewer", "collaborator"]) {
    const { id } = ok(await sender.api.post(path + "/share", { kind: "project", id: project.id, role }));
    const incoming = await until(() => item(receiver, link, id), (i) => !!i?.share, "project invitation");
    assert.equal(incoming.share.role, role);
    assert.equal(incoming.share.origin, origin);
    for (const os of [sender, receiver]) ok(await os.api.get(path));
    const action = path + "/items/" + id + "/project";
    const joined = ok(await receiver.api.post(action, { action: "join" }));
    assert.ok(joined.connection);
    const connected = shares + "/" + joined.connection;
    const overview = ok(await receiver.api.get(connected + "/overview"));
    assert.equal(overview.remote.project.name, "Harbor");
    assert.equal(overview.remote.access.role, role);
    const added = await receiver.api.post(connected + "/tasks", { title: "Review the cover" });
    if (role === "viewer") assert.equal(added.status, 403);
    else ok(added);
    ok(await sender.api.post(action, { action: "revoke" }));
    assert.equal(ok(await receiver.api.get(connected + "/overview")).state, "revoked");
  }
});
