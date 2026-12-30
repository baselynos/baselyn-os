// GitHub access from the Share window (review round 2, 2026-12-05): every invite leaves a grant record (host, owner,
// repo, login, what was asked and what GitHub confirmed); removal goes to the grant's own repo, never the project's
// current one; each action is bound to the repo and folder the owner saw; the access shown is what GitHub really gives
// (an organization repo: read or write; a personal repo: write only), read back after every change; removal is verified;
// grant changes run one at a time per project; and invite activity stays with the owner. Review round 3: the invite is its
// own switch, off until the owner turns it on; every GitHub change goes to the repository by its number and the account
// by its number; a record is saved before GitHub is asked; access another project or GitHub itself already gives is
// named before it's touched; and changes go one at a time per repository across projects. The stand-in gh
// (test/fixtures/fake-gh.mjs) keeps GitHub's state in a file, so each test checks who is really on which repo.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { AGENT_KEY, TOKEN, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import type { ChildProcess } from "node:child_process";

const OWNER = "/os/api/projects/alpha", BETA = "/os/api/projects/beta";
const ORG = "https://github.com/test-owner/alpha-site", OTHER = "https://github.com/test-owner/beta-site";
const PERSONAL = "https://github.com/solo-dev/personal-site";

let box: Box, srv: ChildProcess, owner: ReturnType<typeof client>, ghDir: string, ghLog: string, projects: string, spare: string;
let folder = "", betaFolder = "";
const env = () => ({ FAKE_GH_DIR: ghDir, FAKE_GH_LOG: ghLog, BWOS_GH_CACHE_MS: "0" });

const GITHUB = () => ({
  repos: {
    "test-owner/alpha-site": { id: 101, ownerType: "Organization", private: true, admin: true },
    "test-owner/beta-site": { id: 102, ownerType: "Organization", private: true, admin: true },
    "solo-dev/personal-site": { id: 103, ownerType: "User", private: true, admin: true },
    "test-owner/public-site": { id: 104, ownerType: "Organization", private: false, admin: true },
    "other-org/not-mine": { id: 105, ownerType: "Organization", private: true, admin: false },
  } as Record<string, any>,
  users: { "kira-dev": 9001, "jo-dev": 9002, "lee-dev": 9003, "ann-dev": 9004, "pat-dev": 9005, "x1": 1, "x2": 2, "x3": 3, "x4": 4 } as Record<string, number>,
  direct: ["lee-dev"],
});

before(async () => {
  box = await sandbox();
  projects = join(box.dir, "Projects");
  spare = join(box.dir, "Spare");
  mkdirSync(join(projects, "Alpha", "Shared"), { recursive: true });
  mkdirSync(join(projects, "Beta", "Shared"), { recursive: true });
  // the same folder name under a second root: with the first root offline, "gamma" names the other folder
  mkdirSync(join(projects, "Gamma", "Shared"), { recursive: true });
  mkdirSync(join(spare, "Gamma", "Shared"), { recursive: true });
  writeFileSync(join(projects, "Alpha", "project.json"), JSON.stringify({ name: "Alpha", notes: "The alpha brief." }));
  configure(box, (c) => { c.projects = { roots: [{ path: projects, kind: "mine" }, { path: spare, kind: "mine" }] }; });
  ghDir = join(box.dir, "fake-gh");
  ghLog = join(box.dir, "gh.log");
  mkdirSync(ghDir);
  srv = await start(box, env());
  owner = client(box);
  // the automatic invite is its own switch, off by default (AGENTS.md §4): these tests are about it, so it's on
  ok(await owner.put("/os/api/features", { projectRepoInvites: true }));
  folder = ok(await owner.get(OWNER + "/collab")).folder;
  betaFolder = ok(await owner.get(BETA + "/collab")).folder;
});
after(async () => {
  if (srv) await stop(srv);
  if (box) rmSync(box.dir, { recursive: true, force: true });
});
beforeEach(async () => {
  writeFileSync(join(ghDir, "state"), "in");
  writeFileSync(join(ghDir, "github.json"), JSON.stringify(GITHUB()));
  for (const f of ["slow", "hold", "held"]) rmSync(join(ghDir, f), { force: true });
  writeFileSync(ghLog, "");
  // each test starts with no keys holding GitHub access on either project (revoked keys stay revoked)
  for (const base of [OWNER, BETA]) for (const key of ok(await owner.get(base + "/collab")).bridgeKeys) if (!key.revokedAt) await owner.del(`${base}/bridge-keys/${key.id}`);
});

async function call(method: string, path: string, { key, cookie = false, body, authorization }: { key?: string; cookie?: boolean; body?: unknown; authorization?: string } = {}) {
  const res = await fetch(box.base + path, {
    method, redirect: "manual", headers: {
      ...(key && { authorization: `Bearer ${key}` }), ...(authorization !== undefined && { authorization }), ...(cookie && { cookie: `bwos=${TOKEN}` }),
      ...(body !== undefined && { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await res.text();
  return { status: res.status, data: res.headers.get("content-type")?.includes("application/json") ? JSON.parse(raw) : raw };
}
function ok(r: { status: number; data: any }) {
  assert.equal(r.status, 200, r.status === 200 ? undefined : JSON.stringify(r.data).slice(0, 300));
  return r.data;
}
const github = () => JSON.parse(readFileSync(join(ghDir, "github.json"), "utf8"));
const setGithub = (edit: (g: any) => void) => { const g = github(); edit(g); writeFileSync(join(ghDir, "github.json"), JSON.stringify(g)); };
const repoOn = (full: string) => github().repos[full] as { collaborators?: Record<string, string>; invitations?: any[] };
const apiCalls = () => readFileSync(ghLog, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line).args as string[]).filter((a) => a[0] === "api");
const collab = async (base = OWNER) => ok(await owner.get(base + "/collab"));
const setRepo = async (url: string | null, base = OWNER) => ok(await owner.put(base + "/repo", { url }));
const offer = async (base = OWNER) => ok(await owner.get(base + "/repo-access"));
/** What the owner's Share window sends: the repo address and folder it showed, GitHub's number for that repository, and
 *  the access its line said. */
const seen = async (role: "viewer" | "collaborator", more: Record<string, unknown> = {}, base = OWNER) => {
  const [access, data] = await Promise.all([offer(base), collab(base)]);
  return { repo: data.repo?.url, folder: data.folder, repoId: access.repoId, access: access.offer?.[role]?.access, ...more };
};
const mint = async (label: string, role: "viewer" | "collaborator", github?: string, base = OWNER) =>
  ok(await owner.post(base + "/bridge-keys", { label, role, ...(github && { inviteRepo: true, github, ...(await seen(role, {}, base)) }) }));
const invite = async (id: string, role: "viewer" | "collaborator", login: string) =>
  owner.post(`${OWNER}/bridge-keys/${id}/repo-invite`, { github: login, ...(await seen(role)) });
const removeGrant = (grant: string, more: Record<string, unknown> = {}, base = OWNER) =>
  owner.post(`${base}/repo-grants/${grant}/remove`, { folder: base === OWNER ? folder : betaFolder, ...more });
/** The grant records a key holds (records from earlier tests' keys stay on the project, revoked). */
const grantsOf = async (key: { record: { id: string } }, base = OWNER) => (await collab(base)).repoGrants.filter((g: any) => g.keyId === key.record.id);
const writes = () => apiCalls().filter((a) => a.includes("PUT") || a.includes("DELETE"));
/** A GitHub account renamed: its number stays, its user name changes everywhere GitHub shows it. */
const renameUser = (from: string, to: string) => setGithub((g) => {
  const id = g.users[from];
  delete g.users[from];
  g.users[to] = id;
  for (const r of Object.values(g.repos) as any[]) {
    if (r.collaborators?.[from]) { r.collaborators[to] = r.collaborators[from]; delete r.collaborators[from]; }
    for (const i of r.invitations ?? []) if (i.userId === id) i.login = to;
  }
});
/** They accepted the invite on GitHub. */
const accept = (full: string, login: string) => setGithub((g) => {
  const r = g.repos[full], at = r.invitations.findIndex((i: any) => i.login === login);
  const [inv] = r.invitations.splice(at, 1);
  r.collaborators = { ...r.collaborators, [login]: inv.permissions };
});
/** Wait for something a test can see (a file, a record), up to a deadline: a milestone, not a guess at timing. */
async function until<T>(what: string, look: () => T | Promise<T>, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const got = await look();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

test("the tick says what GitHub will really give: read or write on an organization repo, write only on a personal one, nothing it can't do", async () => {
  await setRepo(ORG);
  const org = await offer();
  assert.equal(org.gh, "ready");
  assert.equal(org.offer.viewer.access, "read");
  assert.equal(org.offer.collaborator.access, "write");
  assert.match(org.offer.viewer.line, /read access/);
  assert.match(org.offer.collaborator.line, /write access/);

  await setRepo(PERSONAL);
  const personal = await offer();
  for (const role of ["viewer", "collaborator"]) {
    assert.equal(personal.offer[role].access, "write", role);
    assert.match(personal.offer[role].line, /GitHub only has one access level on a personal repo: they will be able to change the code\./);
  }

  await setRepo("https://github.com/test-owner/public-site");
  const open = await offer();
  assert.equal(open.offer, null);
  assert.match(open.why, /public/);
  await setRepo("https://github.com/other-org/not-mine");
  const notMine = await offer();
  assert.equal(notMine.offer, null);
  assert.match(notMine.why, /can’t manage who’s on/);
  await setRepo("https://github.com/test-owner/no-such-repo");
  assert.match((await offer()).why, /couldn’t find/);

  // a gh signed in only to an Enterprise host never sends anything: github.com is asked for by name, every time
  writeFileSync(join(ghDir, "state"), "enterprise");
  await setRepo(ORG);
  const enterprise = await offer();
  assert.equal(enterprise.gh, "signed-out");
  assert.equal(enterprise.offer, null);
  for (const args of apiCalls()) assert.deepEqual(args.slice(0, 3), ["api", "--hostname", "github.com"], args.join(" "));
  assert.ok(apiCalls().length > 0);
  const auth = readFileSync(ghLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).args).filter((a) => a[0] === "auth");
  for (const args of auth) assert.deepEqual(args, ["auth", "status", "--hostname", "github.com"]);
});

test("an invite is read back from GitHub: what it confirmed is shown and recorded, never success from a status code", async () => {
  await setRepo(ORG);
  // a viewer on an organization repo: an invitation with read access
  const kira = await mint("Kira", "viewer", "kira-dev");
  assert.equal(kira.repoInvite.ok, true);
  assert.match(kira.repoInvite.message, /GitHub invited kira-dev to test-owner\/alpha-site.*read access/);
  assert.deepEqual(repoOn("test-owner/alpha-site").invitations!.map((i) => [i.login, i.permissions]), [["kira-dev", "read"]]);
  const [grant] = await grantsOf(kira);
  assert.deepEqual({ ...grant, id: "", at: "", message: "" }, {
    ...grant, id: "", at: "", message: "",
    keyId: kira.record.id, host: "github.com", owner: "test-owner", name: "alpha-site", repoId: 101, kind: "organization",
    login: "kira-dev", accountId: 9001, asked: "read", confirmed: "read", invitation: repoOn("test-owner/alpha-site").invitations![0].id, state: "invited",
  });

  // added straight away (GitHub's 204): read back as a collaborator with write
  const lee = await mint("Lee", "collaborator", "lee-dev");
  assert.equal(repoOn("test-owner/alpha-site").collaborators!["lee-dev"], "write");
  assert.deepEqual((await grantsOf(lee)).map((g: any) => [g.state, g.confirmed, g.invitation]), [["member", "write", null]]);
  assert.match(lee.repoInvite.message, /lee-dev is on test-owner\/alpha-site.*write access/);

  // GitHub answers as if it worked but holds nothing: never shown as done
  setGithub((g) => { g.fail = { "PUT collaborators": "lie" }; });
  const ann = await mint("Ann", "viewer", "ann-dev");
  assert.equal(ann.repoInvite.ok, false);
  assert.doesNotMatch(ann.repoInvite.message, /GitHub invited/);
  assert.match(ann.repoInvite.message, /couldn’t confirm/);
  assert.deepEqual((await grantsOf(ann)).map((g: any) => [g.state, g.confirmed]), [["unconfirmed", null]]);
});

test("a personal repo: GitHub gives write whatever the key, the owner's tick says so, and a stale screen is refused", async () => {
  await setRepo(PERSONAL);
  const kira = await mint("Kira", "viewer", "kira-dev");
  assert.deepEqual(repoOn("solo-dev/personal-site").invitations!.map((i) => i.permissions), ["write"]);
  assert.deepEqual((await grantsOf(kira)).map((g: any) => [g.kind, g.asked, g.confirmed]), [["personal", "write", "write"]]);
  assert.match(kira.repoInvite.message, /write access/);
  // a window that still said "read" (what an organization repo would give) is refused, nothing sent
  writeFileSync(ghLog, "");
  const plain = ok(await owner.post(OWNER + "/bridge-keys", { label: "Jo", role: "viewer" }));
  const stale = await owner.post(`${OWNER}/bridge-keys/${plain.record.id}/repo-invite`, { github: "jo-dev", repo: PERSONAL, folder, access: "read" });
  assert.equal(stale.status, 409);
  assert.match(stale.data.error, /look again/i);
  assert.deepEqual(apiCalls().filter((a) => a.includes("PUT")), []);
});

test("removal goes to the repo the invite went to, even after the project's repo changed, and is checked on GitHub", async () => {
  await setRepo(ORG);
  const kira = await mint("Kira", "viewer", "kira-dev");
  const [grant] = await grantsOf(kira);
  await setRepo(OTHER);
  setGithub((g) => { g.repos["test-owner/beta-site"].invitations = [{ id: 7777, login: "kira-dev", userId: 9001, permissions: "read" }]; });
  // the old repo's grant is still listed, with words saying so
  const listed = (await grantsOf(kira))[0];
  assert.equal(listed.holding, true);
  assert.match(listed.attention, /old repo/);
  ok(await owner.del(`${OWNER}/bridge-keys/${kira.record.id}`));
  writeFileSync(ghLog, "");
  const gone = ok(await removeGrant(grant.id));
  assert.equal(gone.repoInvite.ok, true);
  assert.match(gone.repoInvite.message, /test-owner\/alpha-site/);
  assert.deepEqual(repoOn("test-owner/alpha-site").invitations, [], "taken off the repo they were invited to");
  assert.deepEqual(repoOn("test-owner/beta-site").invitations!.map((i) => i.id), [7777], "the project's new repo untouched");
  // by GitHub's number for the repository the invite went to (101, alpha-site), and kira-dev's account number
  for (const args of apiCalls()) assert.ok(args.some((a) => a.startsWith("repositories/101") || a === "user/9001"), args.join(" "));
  assert.equal((await grantsOf(kira))[0].state, "removed");
});

test("every action is bound to the repo and folder the owner saw: a changed repo or a reused project id gets nothing", async () => {
  await setRepo(ORG);
  const plain = ok(await owner.post(OWNER + "/bridge-keys", { label: "Late", role: "viewer" }));
  const shown = await seen("viewer");
  await setRepo(OTHER);
  writeFileSync(ghLog, "");
  const stale = await owner.post(`${OWNER}/bridge-keys/${plain.record.id}/repo-invite`, { github: "kira-dev", ...shown });
  assert.equal(stale.status, 409);
  assert.match(stale.data.error, /repo changed/);
  const made = await owner.post(OWNER + "/bridge-keys", { label: "Late two", role: "viewer", inviteRepo: true, github: "kira-dev", ...shown });
  assert.equal(made.status, 409, "no key made either");
  assert.ok(!(await collab()).bridgeKeys.some((k: any) => k.label === "Late two"));
  assert.deepEqual(apiCalls(), []);

  // two folders called Gamma: with the first root offline "gamma" is out of reach, and an invite with the first one's
  // view sent to the other never lands
  const gammaOld = ok(await owner.get("/os/api/projects/gamma/collab")).folder;
  ok(await owner.put("/os/api/projects/gamma/repo", { url: ORG }));
  // the project list notices a root coming or going at once (server/projects.ts discover): no waiting on its cache
  renameSync(projects, projects + "-offline");
  try {
    const away = { label: "Wrong folder", role: "viewer", inviteRepo: true, github: "kira-dev", repo: ORG, repoId: 101, folder: gammaOld, access: "read" };
    assert.equal((await owner.post("/os/api/projects/gamma/bridge-keys", away)).status, 409);
    assert.equal((await owner.put("/os/api/projects/gamma/repo", { url: ORG })).status, 503);
    const other = `/os/api/projects/${ok(await owner.get("/os/api/projects")).projects.find((p: any) => p.folder === "Gamma").id}`;
    const now = ok(await owner.get(`${other}/collab`)).folder;
    assert.notEqual(now, gammaOld);
    ok(await owner.put(`${other}/repo`, { url: ORG }));
    const r = await owner.post(`${other}/bridge-keys`, away);
    assert.equal(r.status, 409);
    assert.match(r.data.error, /isn’t the one you were looking at/);
    assert.ok(!ok(await owner.get(`${other}/collab`)).bridgeKeys.some((k: any) => k.label === "Wrong folder"));
    assert.deepEqual(apiCalls(), []);
  } finally {
    renameSync(projects + "-offline", projects);
  }
  assert.equal(ok(await owner.get("/os/api/projects/gamma/collab")).folder, gammaOld, "back as it was");
});

test("removal is verified: a pending invite that won't go means not removed; found again on any page, by account or name", async () => {
  await setRepo(ORG);
  const kira = await mint("Kira", "collaborator", "kira-dev");
  const [grant] = await grantsOf(kira);
  ok(await owner.del(`${OWNER}/bridge-keys/${kira.record.id}`));
  // the invitation can't be withdrawn, the collaborator delete "works": not removed, and the record stays to try again
  setGithub((g) => { g.fail = { "DELETE invitations": "500" }; });
  const first = ok(await removeGrant(grant.id));
  assert.equal(first.repoInvite.ok, false);
  assert.match(first.repoInvite.message, /still/);
  assert.equal(repoOn("test-owner/alpha-site").invitations!.length, 1);
  const left = (await grantsOf(kira))[0];
  assert.deepEqual([left.state, left.holding, left.keyActive], ["remove-failed", true, false]);
  assert.equal(left.accessUrl, `${ORG}/settings/access`);

  // GitHub re-sent the invitation under another number, behind other people's, three pages in, and the name's case differs
  setGithub((g) => {
    g.fail = {};
    g.pageSize = 2;
    g.repos["test-owner/alpha-site"].invitations = [1, 2, 3, 4].map((n) => ({ id: 500 + n, login: `x${n}`, userId: n, permissions: "read" }))
      .concat([{ id: 9999, login: "KIRA-DEV", userId: 9001, permissions: "write" }]);
  });
  const again = ok(await removeGrant(grant.id));
  assert.equal(again.repoInvite.ok, true, again.repoInvite.message);
  assert.deepEqual(repoOn("test-owner/alpha-site").invitations!.map((i) => i.login), ["x1", "x2", "x3", "x4"], "only theirs went");
  assert.equal((await grantsOf(kira))[0].state, "removed");

  // a collaborator GitHub won't take off (the delete "works", nothing changes): not removed
  const lee = await mint("Lee", "collaborator", "lee-dev");
  const [leeGrant] = await grantsOf(lee);
  ok(await owner.del(`${OWNER}/bridge-keys/${lee.record.id}`));
  setGithub((g) => { g.fail = { "DELETE collaborators": "lie" }; });
  const stuck = ok(await removeGrant(leeGrant.id));
  assert.equal(stuck.repoInvite.ok, false);
  assert.equal(repoOn("test-owner/alpha-site").collaborators!["lee-dev"], "write");
  assert.equal((await grantsOf(lee))[0].state, "remove-failed");
});

test("another key on the same GitHub name keeps it unless the owner confirms; a replaced key's access is named", async () => {
  await setRepo(ORG);
  const laptop = await mint("Kira laptop", "viewer", "kira-dev");
  const phone = await mint("Kira phone", "viewer", "kira-dev");
  const [first] = await grantsOf(laptop);
  assert.deepEqual(first.sharedWith, ["Kira phone’s key"]);
  ok(await owner.del(`${OWNER}/bridge-keys/${laptop.record.id}`));
  const refused = await removeGrant(first.id);
  assert.equal(refused.status, 409);
  assert.match(refused.data.error, /Kira phone/);
  assert.equal(repoOn("test-owner/alpha-site").invitations!.length, 1, "left alone");
  const sure = ok(await removeGrant(first.id, { confirmShared: true }));
  assert.equal(sure.repoInvite.ok, true);
  assert.deepEqual([(await grantsOf(laptop))[0].state, (await grantsOf(phone))[0].state], ["removed", "removed"], "one GitHub access, both records");

  // a collaborator key replaced by a viewer key for the same person: the old write access is named on the new key
  const jo = await mint("Jo", "collaborator", "jo-dev");
  ok(await owner.del(`${OWNER}/bridge-keys/${jo.record.id}`));
  const viewer = await mint("Jo", "viewer");
  const old = (await grantsOf(jo))[0];
  assert.equal(old.holding, true);
  assert.equal(old.replacedBy, viewer.record.id);
  assert.match(old.attention, /write access/);
  assert.match(old.attention, /Viewer/);
});

test("grant changes go one at a time per project, and a key can't be revoked under a running invite", async () => {
  await setRepo(ORG);
  const a = ok(await owner.post(OWNER + "/bridge-keys", { label: "A", role: "viewer" }));
  const b = ok(await owner.post(OWNER + "/bridge-keys", { label: "B", role: "viewer" }));
  const shown = await seen("viewer");
  writeFileSync(join(ghDir, "hold"), "1");
  const first = owner.post(`${OWNER}/bridge-keys/${a.record.id}/repo-invite`, { github: "kira-dev", ...shown });
  try {
    await until("the first invite to reach GitHub", () => existsSync(join(ghDir, "held")));
    const second = await owner.post(`${OWNER}/bridge-keys/${b.record.id}/repo-invite`, { github: "jo-dev", ...shown });
    assert.equal(second.status, 409);
    assert.match(second.data.error, /Another GitHub change/);
    const revoke = await owner.del(`${OWNER}/bridge-keys/${a.record.id}`);
    assert.equal(revoke.status, 409);
  } finally {
    rmSync(join(ghDir, "hold"), { force: true });
  }
  assert.equal(ok(await first).repoInvite.ok, true);
  assert.equal(ok(await invite(b.record.id, "viewer", "jo-dev")).repoInvite.ok, true, "free again after");
});

test("invite activity is the owner's alone; the repo address stays on the bridge and on the share page with links", async () => {
  await setRepo(ORG);
  const viewer = await mint("Watcher", "viewer");
  const kira = await mint("Kira", "viewer", "kira-dev");
  ok(await owner.del(`${OWNER}/bridge-keys/${kira.record.id}`));
  ok(await removeGrant((await grantsOf(kira))[0].id));
  const mine = (await collab()).activity.map((a: any) => a.text).join("\n");
  assert.match(mine, /invited kira-dev/);
  assert.match(mine, /took kira-dev off/);

  const bridgeGet = async (path: string) => ok(await call("GET", "/os/api/bridge/v1" + path, { key: viewer.key }));
  const agentGet = async (path: string) => ok(await call("GET", "/os/api/agent/projects/alpha" + path, { key: AGENT_KEY }));
  const share = ok(await owner.put(OWNER + "/share", { enabled: true, showLinks: true, showComments: true, showDecisions: true }));
  const page = await (await fetch(`${box.base}/share/p/${share.token}`)).text();
  for (const [where, text] of [
    ["bridge activity", JSON.stringify(await bridgeGet("/activity"))], ["bridge handoff", JSON.stringify(await bridgeGet("/handoff"))],
    ["bridge project", JSON.stringify(await bridgeGet("/project"))], ["agent activity", JSON.stringify(await agentGet("/activity"))],
    ["agent handoff", JSON.stringify(await agentGet("/handoff"))], ["owner handoff", JSON.stringify(ok(await owner.get(OWNER + "/handoff")))], ["share page", page],
  ] as const) {
    for (const secret of ["kira-dev", "invited", "took kira"]) assert.ok(!text.includes(secret), `${where}: ${secret}`);
  }
  // the repo address itself: on the bridge for every key, on the share page while links show
  assert.equal((await bridgeGet("/project")).repo, ORG);
  assert.match((await bridgeGet("/handoff")).markdown, new RegExp(`\\nRepo: ${ORG}\\n`));
  assert.ok(page.includes(ORG));
  ok(await owner.put(OWNER + "/share", { enabled: true, showLinks: false }));
  assert.ok(!(await (await fetch(`${box.base}/share/p/${share.token}`)).text()).includes("alpha-site"));
  ok(await owner.put(OWNER + "/share", { enabled: false }));
});

test("GitHub routes are the owner's own: an Authorization header is refused by its presence, agent and project keys too", async () => {
  await setRepo(ORG);
  const kira = await mint("Kira", "viewer", "kira-dev");
  const [grant] = await grantsOf(kira);
  writeFileSync(ghLog, "");
  for (const [method, path, body] of [
    ["GET", OWNER + "/repo-access", undefined], ["POST", `${OWNER}/bridge-keys/${kira.record.id}/repo-invite`, { github: "jo-dev", repo: ORG, folder, access: "read" }],
    ["POST", `${OWNER}/repo-grants/${grant.id}/remove`, { folder }], ["PUT", OWNER + "/repo", { url: OTHER }],
  ] as const) {
    assert.equal((await call(method, path, { cookie: true, key: AGENT_KEY, body })).status, 403, `${path}: cookie + agent key`);
    assert.equal((await call(method, path, { cookie: true, key: kira.key, body })).status, 403, `${path}: cookie + project key`);
    assert.equal((await call(method, path, { key: AGENT_KEY, body })).status, 403, `${path}: agent key`);
    assert.equal((await call(method, path, { cookie: true, authorization: "", body })).status, 403, `${path}: cookie + an empty Authorization header`);
  }
  assert.deepEqual(apiCalls(), []);
});

test("gh failures are plain words with GitHub's own page, never gh's text; the key is still made", async () => {
  await setRepo(ORG);
  writeFileSync(join(ghDir, "state"), "out");
  assert.match((await offer()).message, /GitHub isn’t signed in on this OS’s computer/);
  const blocked = await owner.post(OWNER + "/bridge-keys", { label: "Out", role: "viewer", inviteRepo: true, github: "kira-dev", repo: ORG, repoId: 101, folder, access: "read" });
  assert.equal(blocked.status, 409, "no invite offered: refused before a key is made");
  writeFileSync(join(ghDir, "state"), "in");
  for (const [fail, words] of [["403", /isn’t allowed to add people/], ["500", /Couldn’t reach GitHub/]] as const) {
    setGithub((g) => { g.fail = { "PUT collaborators": fail }; });
    const r = await mint(`Fail ${fail}`, "viewer", "kira-dev");
    assert.equal(r.key.startsWith("bwp_"), true);
    assert.equal(r.repoInvite.ok, false);
    assert.equal(r.repoInvite.manualUrl, `${ORG}/settings/access`);
    assert.match(r.repoInvite.message, words);
  }
  setGithub((g) => { g.fail = {}; });
  // a user name GitHub doesn't have: refused before a key is made, nothing sent
  writeFileSync(ghLog, "");
  const unknown = await owner.post(OWNER + "/bridge-keys", { label: "Nobody", role: "viewer", inviteRepo: true, github: "no-such-user", ...(await seen("viewer")) });
  assert.equal(unknown.status, 409);
  assert.match(unknown.data.error, /GitHub has no user called no-such-user/);
  assert.ok(!(await collab()).bridgeKeys.some((k: any) => k.label === "Nobody"));
  assert.deepEqual(writes(), []);
  const everything = JSON.stringify(await collab());
  for (const raw of ["HTTP 4", "HTTP 5", "x-github-request-id", "gh auth login", "Something went wrong", "ABCD:1234"]) assert.ok(!everything.includes(raw), raw);
});

test("a gh that hangs and ignores SIGTERM is killed, and the request still answers", async () => {
  const stuckDir = join(box.dir, "stuck-gh");
  mkdirSync(stuckDir, { recursive: true });
  writeFileSync(join(stuckDir, "stuck"), "1");
  const keep = { ...process.env };
  // the time limit is long enough for the stand-in to put its SIGTERM handler in place (it says so in stuck.pid); what's
  // checked are its milestones (the handler ran, the process is gone), not how long anything took
  Object.assign(process.env, {
    BWOS_GH_BIN: join(import.meta.dirname, "fixtures", "fake-gh.mjs"), FAKE_GH_DIR: stuckDir, NODE_ENV: "test",
    BWOS_GH_TIMEOUT_MS: "2000", BWOS_GH_KILL_MS: "500",
  });
  let pid = 0;
  try {
    const repoGh = await import("../server/project-repo.ts");
    const access = await repoGh.access();
    assert.equal(access.gh, "signed-out");
    assert.match(access.message, /didn’t answer in time/);
    pid = Number(readFileSync(join(stuckDir, "stuck.pid"), "utf8"));
    assert.ok(pid > 0, "the stand-in had its SIGTERM handler in place");
    assert.match(readFileSync(join(stuckDir, "stuck.term"), "utf8"), /SIGTERM ignored/, "it was asked to stop, and ignored it");
    await until("the stuck gh to be gone", () => { try { process.kill(pid, 0); return false; } catch { return true; } }, 5_000);
    pid = 0;
  } finally {
    if (pid) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
    for (const name of Object.keys(process.env)) if (!(name in keep)) delete process.env[name];
    Object.assign(process.env, keep);
  }
});

// ── Review round 3 ────────────────────────────────────────

test("the invite is its own switch, off by default: no tick, no gh, the routes are gone; the repo slot stays", async () => {
  await setRepo(ORG);
  const kira = await mint("Kira", "viewer", "kira-dev");
  const [grant] = await grantsOf(kira);
  const shown = await seen("viewer");
  ok(await owner.put("/os/api/features", { projectRepoInvites: false }));
  try {
    writeFileSync(ghLog, "");
    const gone = (r: { status: number; data: any }) => r.status === 404 && r.data?.error === "this feature is off on this OS";
    assert.ok(gone(await owner.get(OWNER + "/repo-access")));
    assert.ok(gone(await owner.post(`${OWNER}/bridge-keys/${kira.record.id}/repo-invite`, { github: "jo-dev", ...shown })));
    assert.ok(gone(await removeGrant(grant.id)));
    assert.ok(gone(await owner.post(`${OWNER}/repo-grants/${grant.id}/check`, { folder })));
    const made = await owner.post(OWNER + "/bridge-keys", { label: "Off", role: "viewer", inviteRepo: true, github: "jo-dev", ...shown });
    assert.ok(gone(made), "a key asked for with the tick: refused, no key");
    assert.ok(!(await collab()).bridgeKeys.some((k: any) => k.label === "Off"));
    // a plain key, the repo slot and its link work as before; the records aren't listed while it's off
    ok(await owner.post(OWNER + "/bridge-keys", { label: "Plain", role: "viewer" }));
    const data = await collab();
    assert.equal(data.repo.url, ORG);
    assert.deepEqual(data.repoGrants, []);
    assert.deepEqual((await setRepo(OTHER)).stillOnOldRepo, [], "no names from the records while it's off");
    await setRepo(ORG);
    assert.equal(readFileSync(ghLog, "utf8"), "", "gh was never started");
  } finally {
    ok(await owner.put("/os/api/features", { projectRepoInvites: true }));
  }
  assert.ok((await grantsOf(kira)).some((g: any) => g.id === grant.id), "listed again once it's on");
});

test("every GitHub change goes to the repository by its number: a moved repo and another one on its old address", async () => {
  await setRepo(ORG);
  const kira = await mint("Kira", "viewer", "kira-dev");
  const [grant] = await grantsOf(kira);
  const late = ok(await owner.post(OWNER + "/bridge-keys", { label: "Late", role: "viewer" }));
  const shown = await seen("viewer");
  assert.equal(shown.repoId, 101);
  // repo 101 moves to a new address, and a different repository (106) takes the old one, with kira-dev on it for its own reasons
  setGithub((g) => {
    g.repos["test-owner/alpha-renamed"] = g.repos["test-owner/alpha-site"];
    g.repos["test-owner/alpha-site"] = { id: 106, ownerType: "Organization", private: true, admin: true, collaborators: { "kira-dev": "write" }, invitations: [] };
  });
  writeFileSync(ghLog, "");
  // the window that still shows 101: nothing goes to 106
  const stale = await owner.post(`${OWNER}/bridge-keys/${late.record.id}/repo-invite`, { github: "ann-dev", ...shown });
  assert.equal(stale.status, 409);
  assert.match(stale.data.error, /leads to a different repository on GitHub now/);
  assert.deepEqual(writes(), [], "nothing was changed anywhere");
  // taking kira-dev off goes to 101 at its new address; 106's own kira-dev stays
  ok(await owner.del(`${OWNER}/bridge-keys/${kira.record.id}`));
  const gone = ok(await removeGrant(grant.id));
  assert.equal(gone.repoInvite.ok, true, gone.repoInvite.message);
  assert.deepEqual(repoOn("test-owner/alpha-renamed").invitations, [], "the invite on 101 is withdrawn");
  assert.deepEqual(repoOn("test-owner/alpha-site").collaborators, { "kira-dev": "write" }, "106 untouched");
  for (const args of writes()) assert.ok(args.some((a) => a.startsWith("repositories/101/")), args.join(" "));
  const after = (await grantsOf(kira))[0];
  assert.deepEqual([after.state, after.owner, after.name], ["removed", "test-owner", "alpha-renamed"], "followed by number, name refreshed");
  // a repository that doesn't answer to its number: refused in plain words, nothing changed
  const jo = await mint("Jo", "viewer", "jo-dev");
  ok(await owner.del(`${OWNER}/bridge-keys/${jo.record.id}`));
  setGithub((g) => { delete g.repos["test-owner/alpha-site"]; });
  writeFileSync(ghLog, "");
  const lost = ok(await removeGrant((await grantsOf(jo))[0].id));
  assert.equal(lost.repoInvite.ok, false);
  assert.match(lost.repoInvite.message, /can’t find that repository.*Nothing was changed/);
  assert.deepEqual(writes(), []);
  assert.equal((await grantsOf(jo))[0].holding, true, "kept, to try again");
});

test("removal goes by the GitHub account, not its name: a renamed account is found, a new owner of the name is left alone", async () => {
  await setRepo(ORG);
  const kira = await mint("Kira", "viewer", "kira-dev");
  const [grant] = await grantsOf(kira);
  assert.equal(grant.accountId, 9001);
  accept("test-owner/alpha-site", "kira-dev");
  // kira-dev (account 9001) renames to kira-new, and someone else (9100) takes the name kira-dev and is on the repo
  renameUser("kira-dev", "kira-new");
  setGithub((g) => { g.users["kira-dev"] = 9100; g.repos["test-owner/alpha-site"].collaborators["kira-dev"] = "write"; });
  ok(await owner.del(`${OWNER}/bridge-keys/${kira.record.id}`));
  const gone = ok(await removeGrant(grant.id));
  assert.equal(gone.repoInvite.ok, true, gone.repoInvite.message);
  assert.deepEqual(repoOn("test-owner/alpha-site").collaborators, { "kira-dev": "write" }, "account 9001 is off; the new kira-dev keeps their access");
  assert.match(gone.repoInvite.message, /kira-new/);

  // a waiting invitation whose name matches but whose account number doesn't is someone else's: never withdrawn
  const ann = await mint("Ann", "viewer", "ann-dev");
  const [annGrant] = await grantsOf(ann);
  renameUser("ann-dev", "ann-old");
  setGithub((g) => {
    g.users["ann-dev"] = 9200;
    g.repos["test-owner/alpha-site"].invitations.push({ id: 8800, login: "ann-dev", userId: 9200, permissions: "write" });
  });
  ok(await owner.del(`${OWNER}/bridge-keys/${ann.record.id}`));
  ok(await removeGrant(annGrant.id));
  assert.deepEqual(repoOn("test-owner/alpha-site").invitations!.map((i) => [i.id, i.userId]), [[8800, 9200]], "only account 9004’s went");

  // who the account is can't be established: nothing changes, the record stays to try again, in plain words
  const lee = await mint("Lee", "viewer", "lee-dev");
  ok(await owner.del(`${OWNER}/bridge-keys/${lee.record.id}`));
  setGithub((g) => { g.fail = { "GET user": "500" }; });
  writeFileSync(ghLog, "");
  const unsure = ok(await removeGrant((await grantsOf(lee))[0].id));
  assert.equal(unsure.repoInvite.ok, false);
  assert.match(unsure.repoInvite.message, /couldn’t confirm which GitHub account/);
  assert.deepEqual(writes(), []);
  assert.equal(repoOn("test-owner/alpha-site").collaborators!["lee-dev"], "read");
  assert.deepEqual((await grantsOf(lee)).map((g: any) => [g.state, g.holding]), [["remove-failed", true]]);
});

test("a record is saved before GitHub is asked: a lost answer is read back, and an OS that stopped half-way finds it on start", async () => {
  await setRepo(ORG);
  // GitHub made the invite but its answer never arrived: what GitHub holds is the outcome
  setGithub((g) => { g.fail = { "PUT collaborators": "lost" }; });
  const kira = await mint("Kira", "viewer", "kira-dev");
  assert.equal(kira.repoInvite.ok, true, kira.repoInvite.message);
  assert.deepEqual((await grantsOf(kira)).map((g: any) => [g.state, g.holding, g.confirmed]), [["invited", true, "read"]]);

  // the OS stops after GitHub made the change and before it read it back
  setGithub((g) => { g.fail = { "PUT collaborators": "crash" }; });
  const shown = await seen("viewer");
  const plain = ok(await owner.post(OWNER + "/bridge-keys", { label: "Jo", role: "viewer" }));
  const cut = await owner.post(`${OWNER}/bridge-keys/${plain.record.id}/repo-invite`, { github: "jo-dev", ...shown }).catch((e) => e);
  assert.ok(cut instanceof Error || cut.status >= 500, "the request never got its answer");
  await until("the OS to stop", () => srv.exitCode !== null || srv.signalCode !== null);
  assert.equal(repoOn("test-owner/alpha-site").invitations!.filter((i) => i.login === "jo-dev").length, 1, "GitHub has the invite");
  setGithub((g) => { g.fail = {}; });
  srv = await start(box, env());
  const jo = { record: plain.record };
  assert.ok((await grantsOf(jo)).length === 1, "the record was there before GitHub was asked");
  const settled = await until("the record left half-way to be read back", async () => (await grantsOf(jo)).find((g: any) => g.state !== "sending"));
  assert.deepEqual([settled.state, settled.confirmed, settled.holding], ["invited", "read", true]);
  assert.equal(settled.invitation, repoOn("test-owner/alpha-site").invitations!.find((i) => i.login === "jo-dev")!.id);
});

test("Check again reads back what GitHub holds; records that may still hold access are never dropped by the cap", async () => {
  await setRepo(ORG);
  setGithub((g) => { g.fail = { "PUT collaborators": "lie" }; });
  const ann = await mint("Ann", "viewer", "ann-dev");
  assert.equal((await grantsOf(ann))[0].state, "unconfirmed");
  setGithub((g) => { g.fail = {}; g.repos["test-owner/alpha-site"].invitations = [{ id: 6100, login: "ann-dev", userId: 9004, permissions: "read" }]; });
  writeFileSync(ghLog, "");
  const checked = ok(await owner.post(`${OWNER}/repo-grants/${(await grantsOf(ann))[0].id}/check`, { folder }));
  assert.deepEqual([checked.grant.state, checked.grant.invitation, checked.grant.confirmed], ["invited", 6100, "read"]);
  assert.deepEqual(writes(), [], "a check changes nothing on GitHub");

  // 600 finished records behind one that may still hold access: the cap keeps that one
  const file = join(box.dir, "data", "project-collab.json");
  const store = JSON.parse(readFileSync(file, "utf8"));
  const scope = store.scopes.find((s: any) => s.path.endsWith("/Alpha"));
  const old = { id: "00000000-0000-4000-8000-00000000beef", keyId: "gone", host: "github.com", owner: "test-owner", name: "alpha-site", repoId: 101,
    kind: "organization", login: "x1", accountId: 1, asked: "read", confirmed: "read", invitation: 1, state: "invited", at: "2026-01-01T00:00:00.000Z", message: "" };
  scope.repoGrants = [...scope.repoGrants, ...Array.from({ length: 600 }, (_, n) => ({ ...old, id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, state: "failed" })), old];
  writeFileSync(file, JSON.stringify(store));
  await mint("Lee", "viewer", "lee-dev");
  const grants = (await collab()).repoGrants;
  assert.ok(grants.length <= 500 + grants.filter((g: any) => g.holding).length);
  assert.ok(grants.some((g: any) => g.id === old.id), "the old record that may still hold access is kept");
});

test("access other projects rely on, or that GitHub already gives, is named and needs the owner's yes; one change per repo across projects", async () => {
  await setRepo(ORG);
  await setRepo(ORG, BETA);
  const kira = await mint("Kira", "viewer", "kira-dev");
  const kiraB = await mint("Kira B", "viewer", "kira-dev", BETA);
  assert.equal(kiraB.repoInvite.ok, true, "the same access, recorded by another project: no question");
  ok(await owner.del(`${OWNER}/bridge-keys/${kira.record.id}`));
  const [grant] = await grantsOf(kira);
  assert.deepEqual(grant.sharedWith, ["Kira B’s key on Beta"]);
  const refused = await removeGrant(grant.id);
  assert.equal(refused.status, 409);
  assert.match(refused.data.error, /Kira B’s key on Beta also uses kira-dev’s access/);
  assert.equal(repoOn("test-owner/alpha-site").invitations!.length, 1, "left alone");
  ok(await removeGrant(grant.id, { confirmShared: true }));
  assert.equal((await grantsOf(kiraB, BETA))[0].state, "removed", "Beta's record says so too");

  // someone made admin on GitHub itself: a viewer invite names it and changes nothing until the owner says so
  setGithub((g) => { g.repos["test-owner/alpha-site"].collaborators = { "pat-dev": "admin" }; });
  writeFileSync(ghLog, "");
  const pat = await owner.post(OWNER + "/bridge-keys", { label: "Pat", role: "viewer", inviteRepo: true, github: "pat-dev", ...(await seen("viewer")) });
  assert.equal(pat.status, 409);
  assert.deepEqual([pat.data.existing.login, pat.data.existing.role], ["pat-dev", "admin"]);
  assert.match(pat.data.error, /already gives pat-dev admin \(full control\) access on test-owner\/alpha-site, given on GitHub, not by this OS\. Sending this invite changes it to read\./);
  assert.deepEqual(writes(), []);
  assert.equal(repoOn("test-owner/alpha-site").collaborators!["pat-dev"], "admin");
  assert.ok(!(await collab()).bridgeKeys.some((k: any) => k.label === "Pat"), "no key either");
  const yes = ok(await owner.post(OWNER + "/bridge-keys", { label: "Pat", role: "viewer", inviteRepo: true, github: "pat-dev", confirmExisting: "admin", ...(await seen("viewer")) }));
  assert.equal(yes.repoInvite.ok, true);
  assert.equal(repoOn("test-owner/alpha-site").collaborators!["pat-dev"], "read");

  // one GitHub change per repository across projects: Beta waits while Alpha's invite is on its way
  const a = ok(await owner.post(OWNER + "/bridge-keys", { label: "A", role: "viewer" }));
  const b = ok(await owner.post(BETA + "/bridge-keys", { label: "B", role: "viewer" }));
  const [alphaSeen, betaSeen] = [await seen("viewer"), await seen("viewer", {}, BETA)];
  writeFileSync(join(ghDir, "hold"), "1");
  const first = owner.post(`${OWNER}/bridge-keys/${a.record.id}/repo-invite`, { github: "lee-dev", ...alphaSeen });
  try {
    await until("Alpha's invite to reach GitHub", () => existsSync(join(ghDir, "held")));
    const second = await owner.post(`${BETA}/bridge-keys/${b.record.id}/repo-invite`, { github: "ann-dev", ...betaSeen });
    assert.equal(second.status, 409);
    assert.match(second.data.error, /Another GitHub change/);
  } finally {
    rmSync(join(ghDir, "hold"), { force: true });
  }
  ok(await first);
  assert.ok(!repoOn("test-owner/alpha-site").invitations!.some((i) => i.login === "ann-dev"));
});

test("a read invite GitHub records as triage: the exact role is saved and the difference is flagged", async () => {
  await setRepo(ORG);
  setGithub((g) => { g.grantAs = { "kira-dev": "triage" }; });
  const kira = await mint("Kira", "viewer", "kira-dev");
  assert.match(kira.repoInvite.message, /read and triage access.*You asked for read/);
  const [grant] = await grantsOf(kira);
  assert.deepEqual([grant.asked, grant.confirmed], ["read", "triage"]);
  assert.match(grant.attention, /GitHub gives kira-dev read and triage access on test-owner\/alpha-site\. The OS asked for read\./);
});
