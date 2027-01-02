// Artifacts against the real server: made and updated by an agent alone, opened, saved in, pinned, put away and deleted by
// the owner alone, what may not be made, the closed page it leaves in, the versions kept, the private folder and the doors
// to it, and a shelf that can't be read.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_KEY, TOKEN, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import type { Item } from "../src/artifacts/model.ts";

const B = "/os/api/artifacts", A = "/os/api/agent/artifacts", KEY = { authorization: `Bearer ${AGENT_KEY}` };
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
const ok = (r: { status: number; data: any }, status = 200) => { assert.equal(r.status, status, JSON.stringify(r.data)); return r.data; };
const agent = (method: string, path: string, body?: unknown) => api.raw(method, A + path, body, KEY);
const PAGE = "<!doctype html><title>Hi</title><p>Hello</p>";
const make = async (more: object = {}) => ok(await agent("POST", "", { title: "Hello", kind: "demo", html: PAGE, ...more })).artifact as { id: string; link: string };
const items = async () => ok(await api.get(B)).items as (Item & { maker: string })[];
const one = async (id: string) => (await items()).find((a) => a.id === id)!;
const dir = () => join(box.dir, "data", "artifacts"), files = () => readdirSync(dir()).sort();
let sends = 0;
/** What a screen sends: what changed, by its number, from which start. */
const change = (set: unknown, more: object = {}, screen = "test-screen") => ({ screen, parts: [{ start: 0, set, gone: [], n: ++sends, ...more }] });
const page = (path: string, headers: Record<string, string> = { cookie: `bwos=${TOKEN}` }) => fetch(box.base + B + path, { headers });

before(async () => {
  box = await sandbox();
  // no Chrome to look with (shot.test.ts has one); Files laid over the data folder
  configure(box, (c: any) => { c.browser = { ...c.browser, chrome: join(box.dir, "none") }; c.workspaces = [{ name: "OS data", path: join(box.dir, "data") }]; c.features = { ...c.features, artifacts: true }; c.allowedHosts = [...(c.allowedHosts ?? []), "os.example.com"]; });
  srv = await start(box); api = client(box);
});
after(async () => { if (srv) await stop(srv); if (box) rmSync(box.dir, { recursive: true, force: true }); });

test("an agent makes one and gets its link; nothing goes in that shouldn't", async () => {
  assert.deepEqual(await items(), []);
  const how = ok(await agent("GET", ""));
  assert.deepEqual(how.artifacts, []); assert.match(how.how.join(" "), /localStorage works/);
  for (const [bad, why] of [[{ html: undefined }, /whole page/], [{ html: "just words" }, /whole page/], [{ title: " " }, /title is missing/], [{ title: "x".repeat(61) }, /60 characters/], [{ kind: "virus" }, /one of: game/], [{ about: 7 }, /plain words/], [{ project: "no-such" }, /no project by that name/]] as const) {
    const no = await agent("POST", "", Object.assign({ title: "Hello", html: PAGE }, bad));
    assert.ok(no.status >= 400 && no.status < 500, JSON.stringify(bad)); assert.match(no.data.error, why);
  }
  const big = await agent("POST", "", { title: "Big", html: `<p>${"x".repeat(2_000_001)}</p>` });
  assert.equal(big.status, 413); assert.match(big.data.error, /2 MB at most/);
  assert.equal(existsSync(dir()), false, "a refused one leaves nothing behind");
  const got = ok(await agent("POST", "", { title: "Memory  Game\n", about: "Cats", kind: "game", html: PAGE }));
  assert.match(got.link, new RegExp(`/\\?artifact=${got.artifact.id}$`));
  assert.equal(got.looked, false); assert.match(got.note, /try it yourself/);
  const [a] = await items();
  assert.deepEqual([a.title, a.about, a.kind, a.version, a.pinned, a.away, a.savedAt], ["Memory Game", "Cats", "game", 1, false, false, null]);
  assert.ok(a.maker);
  assert.deepEqual(files(), [`${a.id}.1.html`, "index.json"]);
  for (const f of files()) assert.equal(statSync(join(dir(), f)).mode & 0o777, 0o600);
  assert.equal(statSync(dir()).mode & 0o777, 0o700);
});

test("every agent hears about the shelf when it connects, and only while it's on", async () => {
  const brief = async () => ok(await api.raw("GET", "/os/api/agent/actions", undefined, KEY)).brief as string, turn = (on: boolean) => api.put("/os/api/features", { artifacts: on });
  assert.match(await brief(), /artifacts\.make, never as a loose HTML file/); assert.match(await brief(), /artifacts\.update with the same id/);
  const overview = async () => ok(await api.raw("GET", "/os/api/agent/docs/overview", undefined, KEY)).content as string;
  assert.match(await overview(), /artifacts\.make, never as a loose HTML file/, "and in the page the brief tells it to start with");
  assert.equal((await turn(false)).status, 200); assert.doesNotMatch(await brief(), /artifacts\./); assert.doesNotMatch(await overview(), /artifacts\.make, never/);
  assert.equal((await turn(true)).status, 200); assert.match(await brief(), /artifacts\.make/);
});

test("its page leaves closed: a sandbox and a policy of its own, whoever asks for it", async () => {
  const { id } = await make({ html: `${PAGE}<script>/* "quoted" & marked */</script>` });
  const r = await page(`/${id}/page`), csp = r.headers.get("content-security-policy")!, text = await r.text();
  assert.equal(r.status, 200);
  assert.match(csp, /sandbox allow-scripts allow-forms allow-pointer-lock$/); assert.doesNotMatch(csp, /allow-same-origin|allow-popups|allow-top|allow-modals|allow-downloads/);
  for (const rule of ["default-src 'none'", "form-action 'none'", "frame-ancestors 'self'", "connect-src data: blob:;"]) assert.ok(csp.includes(rule), rule);
  assert.equal(r.headers.get("cache-control"), "no-store"); assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  assert.ok(text.startsWith("<!doctype html><html><head><meta http-equiv=\"Content-Security-Policy\""), "the policy is the first thing in it");
  assert.ok(text.includes("/* &quot;quoted&quot; &amp; marked */"), "the agent's own page is the words of one attribute");
  assert.equal((await page(`/${id}/page`, {})).status, 403, "nobody signed in");
  assert.equal((await page(`/${id}/page?v=9`)).status, 404); assert.equal((await page("/a-ffffffff/page")).status, 404); assert.equal((await page("/..%2Findex/page")).status, 404);
  assert.equal((await page(`/${id}/picture`)).status, 404);
});

test("only the owner's screen opens, saves, pins, hides and deletes", async () => {
  const { id } = await make();
  for (const [m, p] of [["GET", ""], ["GET", `/${id}/page`], ["PATCH", `/${id}`], ["POST", `/${id}/save`], ["POST", `/${id}/clear`], ["DELETE", `/${id}`]] as const)
    assert.equal((await api.raw(m, B + p, m === "GET" ? undefined : {}, KEY)).status, 403, `${m} ${p}`);
  assert.ok((await agent("DELETE", `/${id}`)).status >= 400, "no agent route deletes");
  assert.equal((await one(id)).id, id);
});

test("what's done in it is kept, comes back in the page, and the agent can read it", async () => {
  const { id } = await make();
  assert.deepEqual(ok(await api.post(`${B}/${id}/save`, change({ pick: "\"one\"", note: "</script><b>" }))), { saves: 1, was: 0, start: 0 });
  const text = await (await page(`/${id}/page`)).text();
  assert.ok(text.includes("\\u003c/script>\\u003cb>"), "a saved word can't end the script it comes back in");
  assert.deepEqual(ok(await agent("GET", `/${id}`)).saved, { pick: "\"one\"", note: "</script><b>" });
  assert.equal(ok(await agent("GET", `/${id}`)).html, undefined); assert.equal(ok(await agent("GET", `/${id}?html=true`)).html, PAGE);
  for (const bad of [change(null), change([]), change({ a: 1 }), change({ a: "x".repeat(19_000) }), change({ a: "x".repeat(18_980) }), change({}, { gone: "a" }), change({}, { gone: [1] }), change({}, { start: -1 }), change({}, { n: 1.5 }), change({}, { n: 0 }), change({}, {}, "../x"), {}, { saved: { a: "1" } }, { screen: "test-screen", parts: [] }, { screen: "test-screen", parts: [null] }, { screen: "test-screen", parts: [2, 1].map((n) => ({ n, start: 0, set: {}, gone: [] })) }, { screen: "test-screen", parts: Array.from({ length: 9 }, (_, n) => ({ n: n + 1, start: 0, set: {}, gone: [] })) }])
    assert.equal((await api.post(`${B}/${id}/save`, bad)).status, 413, JSON.stringify(bad).slice(0, 80));
  assert.equal(ok(await agent("GET", `/${id}`)).saved.a, undefined, "one that would be too much together with the rest changes nothing");
  assert.ok((await one(id)).savedAt);
  ok(await agent("PUT", `/${id}`, { html: `${PAGE}2` }));
  assert.equal(ok(await agent("GET", `/${id}`)).saved.pick, "\"one\"", "a new version keeps it");
  ok(await api.post(`${B}/${id}/clear`, {}));
  assert.deepEqual(ok(await agent("GET", `/${id}`)).saved, {}); assert.equal((await one(id)).savedAt, null);
});

test("two screens keep each other's work, nothing is taken twice, and nothing from before a Start Over comes back", async () => {
  const { id } = await make({ title: "Two Screens" }), kept = async () => ok(await agent("GET", `/${id}`)).saved;
  const post = async (screen: string, ...parts: object[]) => ok(await api.post(`${B}/${id}/save`, { screen, parts }));
  const part = (n: number, set: object, more: object = {}) => ({ n, start: 0, set, gone: [], ...more });
  await post("the-phone", part(1, { tick: "1", both: "phone" })); await post("the-desk", part(1, { note: "hi", both: "desk" }));
  assert.deepEqual(await kept(), { tick: "1", note: "hi", both: "desk" });
  assert.deepEqual(await post("the-phone", part(1, { tick: "1", both: "phone" })), { saves: 2, was: 2, start: 0 }, "asked again: it has that one");
  assert.equal((await kept()).both, "desk");
  assert.deepEqual(await post("the-phone", part(1, { both: "phone" }), part(2, { tick: "3" })), { saves: 3, was: 2, start: 0 }, "only the new one of the two");
  assert.deepEqual(await post("the-phone", part(2, { tick: "3" })), { saves: 3, was: 2, start: 0 }, "the last save was its own");
  await stop(srv); srv = await start(box);
  assert.deepEqual(await post("the-phone", part(2, { tick: "2" })), { saves: 3, was: 2, start: 0 }, "also after the OS started again");
  assert.deepEqual(await kept(), { tick: "3", note: "hi", both: "desk" });
  await post("the-desk", part(2, {}, { gone: ["both"] })); assert.deepEqual(await kept(), { tick: "3", note: "hi" });
  const a = (await ok(await api.post(`${B}/${id}/clear`, {}))).items.find((x: Item) => x.id === id);
  assert.deepEqual([a.starts, a.saves], [1, 5]);
  assert.deepEqual(await post("the-phone", part(3, { tick: "4" })), { saves: 5, was: 5, start: 1 });
  assert.deepEqual(await kept(), {}); assert.equal((await one(id)).savedAt, null);
  assert.deepEqual(await post("the-phone", part(4, { tick: "1" }, { start: 1 })), { saves: 6, was: 5, start: 1 }); assert.deepEqual(await kept(), { tick: "1" });
  const text = await (await page(`/${id}/page`)).text();
  assert.ok(text.includes(JSON.stringify(JSON.stringify({ start: 1, saves: 6, saved: { tick: "1" } }))), "the page says where it starts from");
});

test("versions: the newest opens, ten are kept, and the owner can go back", async () => {
  const { id } = await make({ title: "Many" });
  ok(await api.raw("PATCH", `${B}/${id}`, { away: true }));
  for (let i = 2; i <= 12; i++) ok(await agent("PUT", `/${id}`, { html: `<p>${i}</p>` }));
  let a = await one(id);
  assert.equal(a.version, 12); assert.equal(a.away, false, "a new version brings it back"); assert.deepEqual(a.versions.map((v) => v.n), [12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
  assert.deepEqual(files().filter((f) => f.startsWith(id)).length, 10);
  ok(await api.raw("PATCH", `${B}/${id}`, { version: 5 }));
  assert.ok((await (await page(`/${id}/page`)).text()).includes("<p>5</p>"));
  assert.equal((await api.raw("PATCH", `${B}/${id}`, { version: 1 })).status, 404);
  ok(await agent("PUT", `/${id}`, { title: "Renamed" }));
  a = await one(id);
  assert.deepEqual([a.title, a.version, a.versions.length], ["Renamed", 5, 10], "new words make no new version");
  ok(await agent("PUT", `/${id}`, { html: "<p>13</p>" }));
  assert.equal((await one(id)).version, 13, "a number is never used twice");
});

test("on a phone the link opens in the app: from the sign-in page, and by itself once App Links is on", async () => {
  const { id } = await make(), link = async () => ok(await agent("GET", `/${id}`)).artifact.link as string;
  assert.equal(await link(), `https://os.example.com/?artifact=${id}`);
  ok(await api.put("/os/api/features", { appLine: true }));
  const signIn = await (await fetch(`${box.base}/os/login?to=${encodeURIComponent(`/?artifact=${id}`)}`)).text();
  assert.ok(signIn.includes(`href="bruceworks://area/artifacts?path=play%2F${id}"`), "the same artifact, playing");
  ok(await api.put("/os/api/features", { appLinks: true }));
  assert.equal(await link(), `https://baselynos.app/open/#os.example.com/?artifact=${id}`);
  ok(await api.put("/os/api/features", { appLinks: false }));
});

test("pinned first; put away unpins; deleted takes its files", async () => {
  const { id } = await make({ title: "Pin me" }); await make({ title: "Newer" });
  ok(await api.raw("PATCH", `${B}/${id}`, { pinned: true }));
  assert.equal((await items())[0].id, id);
  ok(await api.raw("PATCH", `${B}/${id}`, { away: true }));
  assert.deepEqual([(await one(id)).pinned, (await one(id)).away], [false, true]);
  assert.equal(ok(await agent("GET", "")).artifacts.find((a: any) => a.id === id).putAway, true);
  ok(await api.post(`${B}/${id}/save`, change({ a: "1" })));
  ok(await api.raw("DELETE", `${B}/${id}`));
  assert.equal(await one(id), undefined); assert.deepEqual(files().filter((f) => f.startsWith(id)), []);
  assert.equal((await api.post(`${B}/${id}/save`, change({ a: "2" }))).status, 404, "a page still open somewhere saves nothing of one that's gone");
  assert.deepEqual(files().filter((f) => f.startsWith(id)), []);
});

test("the folder is private, and a shelf that can't be read is never written over", async () => {
  const [a] = await items();
  for (const p of ["artifacts/index.json", `artifacts/${a.id}.${a.version}.html`]) assert.ok((await api.get(`/os/api/fs/read?ws=0&path=${encodeURIComponent(p)}`)).status >= 400, p);
  await stop(srv);
  const file = join(dir(), "index.json"), was = readFileSync(file, "utf8");
  writeFileSync(file, "{ half a shelf");
  srv = await start(box);
  const no = await api.get(B);
  assert.equal(no.status, 503); assert.match(no.data.error, /can't be read/);
  assert.equal((await agent("POST", "", { title: "No", html: PAGE })).status, 503);
  assert.equal(readFileSync(file, "utf8"), "{ half a shelf");
  await stop(srv); writeFileSync(file, was); srv = await start(box);
  assert.ok((await items()).length);
});
