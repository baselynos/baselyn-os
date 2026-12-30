// Sign-in for more than one person (server/people.ts): a team space's owner and its view-only people, each with their
// own login token, and the owner's own OS unchanged with its one token.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, TOKEN, fakeDist, logOf, sandbox, start, stop, type Box } from "./helpers.ts";

const ROBIN = "robin-view-token-" + "r".repeat(24);
const SECRET = "z".repeat(30); // a skipped entry's token: it must never reach the log
const VIEW_ONLY = "View only. This sign-in can look, not change anything.";
let team: Box, teamSrv: ChildProcess, solo: Box, soloSrv: ChildProcess;

before(async () => {
  team = await sandbox();
  teamSrv = await start(team, {
    BWOS_TOKEN: "",
    BWOS_USERS: `bruce:owner:${TOKEN}, robin:viewer:${ROBIN}, robin2:admin:${SECRET}, nonsense`,
    BWOS_DIST: fakeDist(team),
  });
  solo = await sandbox();
  soloSrv = await start(solo, { BWOS_DIST: fakeDist(solo) });
});
after(async () => {
  await stop(teamSrv);
  await stop(soloSrv);
});

async function call(box: Box, token: string | null, method: string, path: string, body?: unknown) {
  const r = await fetch(box.base + path, {
    method,
    redirect: "manual",
    headers: { ...(token ? { cookie: `bwos=${encodeURIComponent(token)}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch {}
  return { status: r.status, data, headers: r.headers };
}
const login = (box: Box, token: string) =>
  fetch(box.base + "/os/login", { method: "POST", redirect: "manual", body: new URLSearchParams({ token }) });

test("each person signs in with their own token; a wrong token doesn't get in", async () => {
  const robin = await login(team, ROBIN);
  assert.equal(robin.status, 303);
  assert.match(robin.headers.get("set-cookie") ?? "", new RegExp(`^bwos=${ROBIN}; HttpOnly; SameSite=Strict`));
  const bruce = await login(team, TOKEN);
  assert.equal(bruce.status, 303);
  assert.match(bruce.headers.get("set-cookie") ?? "", new RegExp(`^bwos=${TOKEN};`));
  assert.equal((await login(team, "not-a-token-" + "x".repeat(20))).status, 401);
  assert.equal((await login(team, SECRET)).status, 401, "a skipped entry's token isn't a login");
});

test("/os/api/me says who's signed in", async () => {
  assert.deepEqual((await call(team, TOKEN, "GET", "/os/api/me")).data, { name: "bruce", role: "owner", team: true });
  assert.deepEqual((await call(team, ROBIN, "GET", "/os/api/me")).data, { name: "robin", role: "viewer", team: true });
  assert.equal((await call(team, null, "GET", "/os/api/me")).status, 403);
});

test("a viewer reads only what's listed; everything else is refused, whatever the area", async () => {
  for (const p of ["/os/api/health", "/os/api/config", "/os/api/features", "/os/api/notify"]) {
    assert.equal((await call(team, ROBIN, "GET", p)).status, 200, p);
  }
  for (const p of ["/os/api/jot", "/os/api/pages", "/os/api/signins", "/os/api/notify/devices/x", "/os/browser/ws"]) {
    const owner = await call(team, TOKEN, "GET", p);
    const viewer = await call(team, ROBIN, "GET", p);
    assert.equal(viewer.status, 403, `viewer ${p}`);
    assert.deepEqual(viewer.data, { error: VIEW_ONLY, viewOnly: true }, `viewer ${p}`);
    assert.notEqual(owner.status, 403, `owner ${p}`);
  }
});

test("a viewer never writes", async () => {
  const writes: [string, string, unknown][] = [
    ["PUT", "/os/api/features", { jot: false }],
    ["PUT", "/os/api/notify/settings", {}],
    ["POST", "/os/api/notify/read", {}],
    ["POST", "/os/api/jot", { text: "x" }],
    ["DELETE", "/os/api/notify/devices/1", undefined],
  ];
  for (const [method, path, body] of writes) {
    const r = await call(team, ROBIN, method, path, body);
    assert.equal(r.status, 403, `${method} ${path}`);
    assert.equal(r.data.viewOnly, true, `${method} ${path}`);
  }
  const before = (await call(team, TOKEN, "GET", "/os/api/features")).data.features.jot;
  assert.equal((await call(team, ROBIN, "PUT", "/os/api/features", { jot: !before })).status, 403);
  assert.equal((await call(team, TOKEN, "GET", "/os/api/features")).data.features.jot, before, "the switch didn't move");
  assert.equal((await call(team, TOKEN, "PUT", "/os/api/features", { jot: !before })).status, 200, "the owner can");
  await call(team, TOKEN, "PUT", "/os/api/features", { jot: before });
});

test("a viewer can't become the owner by saying so in a request", async () => {
  // Fields and headers the app never sends, in case something ever reads the role from the request.
  const claim = { role: "owner", owner: true, isOwner: true, isAdmin: true, admin: true, name: "bruce", user: "bruce" };
  const headers = { "x-role": "owner", "x-bwos-role": "owner", "x-user": "bruce", "x-bwos-user": "bruce", "x-admin": "true" };
  const send = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(team.base + path, {
      method,
      redirect: "manual",
      headers: { ...headers, cookie: `bwos=${encodeURIComponent(ROBIN)}; role=owner; name=bruce`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, data: (await r.json()) as any };
  };
  const query = new URLSearchParams(Object.entries(claim).map(([k, v]) => [k, String(v)]));
  assert.deepEqual((await send("GET", `/os/api/me?${query}`)).data, { name: "robin", role: "viewer", team: true });
  const before = (await call(team, TOKEN, "GET", "/os/api/features")).data;
  for (const [method, path, body] of [
    ["GET", `/os/api/jot?${query}`, undefined],
    ["POST", `/os/api/jot?${query}`, { text: "x", ...claim }],
    ["PUT", `/os/api/features?${query}`, { jot: !before.features.jot, ...claim }],
  ] as const) {
    const r = await send(method, path, body);
    assert.equal(r.status, 403, `${method} ${path}`);
    assert.deepEqual(r.data, { error: VIEW_ONLY, viewOnly: true }, `${method} ${path}`);
  }
  assert.deepEqual((await call(team, TOKEN, "GET", "/os/api/features")).data, before, "nothing changed");

  // Signing in with the claim still gets the person the token belongs to.
  const signedIn = await fetch(team.base + "/os/login", {
    method: "POST",
    redirect: "manual",
    headers,
    body: new URLSearchParams({ token: ROBIN, role: "owner", name: "bruce" }),
  });
  assert.equal(signedIn.status, 303);
  const cookie = signedIn.headers.get("set-cookie")!.split(";")[0];
  const me = await fetch(team.base + "/os/api/me", { headers: { ...headers, cookie } });
  assert.deepEqual(await me.json(), { name: "robin", role: "viewer", team: true });
});

test("the app loads for anyone signed in; without a sign-in it's the login page", async () => {
  const shell = await call(team, ROBIN, "GET", "/");
  assert.equal(shell.status, 200);
  assert.match(String(shell.data), /<html/i);
  const out = await call(team, null, "GET", "/");
  assert.equal(out.status, 303);
  assert.equal(out.headers.get("location"), "/os/login");
  assert.equal((await call(team, null, "GET", "/os/api/health")).status, 403);
});

test("the app shell tells the UI who it was served to, so a viewer's screen hides what they can't do", async () => {
  const me = (html: string) => JSON.parse(html.match(/window\.__BWOS_INSTANCE__=(\{.*?\});/)![1]).me;
  assert.deepEqual(me(String((await call(team, ROBIN, "GET", "/")).data)), { name: "robin", role: "viewer", team: true });
  assert.deepEqual(me(String((await call(team, TOKEN, "GET", "/")).data)), { name: "bruce", role: "owner", team: true });
  assert.deepEqual(me(String((await call(solo, TOKEN, "GET", "/")).data)), { name: "owner", role: "owner", team: false });
});

test("logout clears the sign-in", async () => {
  const r = await call(team, ROBIN, "GET", "/os/logout");
  assert.equal(r.status, 303);
  assert.equal(r.headers.get("location"), "/os/login");
  assert.match(r.headers.get("set-cookie") ?? "", /^bwos=; .*Max-Age=0/);
});

test("a bad BWOS_USERS entry is skipped, and its token never reaches the log", () => {
  const log = logOf(teamSrv);
  assert.match(log, /BWOS_USERS entry \(robin2\) was skipped/);
  assert.match(log, /BWOS_USERS entry \(unnamed\) was skipped|BWOS_USERS entry \(nonsense\) was skipped/);
  assert.ok(!log.includes(SECRET), "no token in the log");
});

test("agents keep their own keys on a team space", async () => {
  const r = await fetch(team.base + "/os/api/agent/actions", { headers: { authorization: `Bearer ${AGENT_KEY}` } });
  assert.equal(r.status, 200);
  const viewerAsAgent = await fetch(team.base + "/os/api/agent/actions", { headers: { authorization: `Bearer ${ROBIN}` } });
  assert.equal(viewerAsAgent.status, 403, "a person's token isn't an agent key");
});

test("Bruce's own OS is unchanged: one token, the owner, no team", async () => {
  assert.deepEqual((await call(solo, TOKEN, "GET", "/os/api/me")).data, { name: "owner", role: "owner", team: false });
  assert.equal((await login(solo, TOKEN)).status, 303);
  assert.equal((await login(solo, ROBIN)).status, 401);
  assert.equal((await call(solo, TOKEN, "GET", "/os/api/jot")).status, 200);
  assert.equal((await call(solo, TOKEN, "GET", "/os/api/notify/devices/x")).status === 403, false, "the owner isn't held to the viewer list");
});
