#!/usr/bin/env node
// Stands in for GitHub's `gh` CLI (server/project-repo.ts), so no test ever reaches GitHub. It behaves like GitHub where
// the OS depends on it, with its state in a file, so a test proves outcomes (who is on which repo with what access), not
// just the argv it was sent.
//   • FAKE_GH_LOG: every call's argv and the names in its environment, one JSON line each.
//   • FAKE_GH_DIR/state: "in" (signed in to github.com), "out" (signed in nowhere), "enterprise" (signed in only to an
//     Enterprise host: `gh auth status --hostname github.com` fails, and an `api` call without `--hostname github.com`
//     goes to that host, which knows none of these repos).
//   • FAKE_GH_DIR/github.json: GitHub itself, read and written back on every call:
//       { repos: { "owner/name": { id, ownerType: "User" | "Organization", private, admin,
//                                  collaborators: { login: "read" | "triage" | "write" | "maintain" | "admin" },
//                                  invitations: [{ id, login, userId, permissions }] } },
//         users: { login: id },            // who exists on GitHub (anyone else: 422 on an invite, 404 on users/<login>)
//         direct: [login],                 // people GitHub adds straight away (204) instead of inviting (201)
//         grantAs: { login: role },        // GitHub records this role whatever was asked (e.g. triage for a read invite)
//         pageSize: n,                     // invitations per page (GitHub's own is up to 100), to prove paging
//         fail: { "<METHOD> <kind>": "403" | "404" | "422" | "500" | "lie" | "lost" | "crash" } }
//     A repo is reached by its address (repos/<owner>/<name>/…) or by its number (repositories/<id>/…), as on GitHub; a
//     repo moved to another address is just its entry under another key (its number stays). kind: repo, collaborators,
//     invitations, permission, user. "lie" answers success and changes nothing; "lost" makes the change, then fails as a
//     dropped connection would (the answer never arrives); "crash" makes the change, then kills the process that started
//     gh (the OS) before answering: an OS that stopped half-way.
//   • FAKE_GH_DIR/hold: while this file exists, the first PUT writes FAKE_GH_DIR/held (the milestone a test waits for: a
//     GitHub change is under way) and waits, and goes on once the test deletes `hold`. Any other PUT while `held` is
//     there goes straight through, so a second change the OS should have refused shows up as done.
//   • FAKE_GH_DIR/stuck: hang forever and ignore SIGTERM (the OS's hard stop must still end it). Once its SIGTERM handler
//     is in place it writes its pid to stuck.pid (the milestone), and each SIGTERM it ignores adds a line to stuck.term.
// With no FAKE_GH_DIR at all it answers "not signed in": the default every test OS gets (test/helpers.ts start).
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const dir = process.env.FAKE_GH_DIR;
const read = (f, d) => { try { return readFileSync(join(dir, f), "utf8").trim(); } catch { return d; } };
if (process.env.FAKE_GH_LOG) appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify({ args, env: Object.keys(process.env).sort() }) + "\n");
const state = dir ? read("state", "in") : "out";

if (dir && existsSync(join(dir, "stuck"))) {
  process.on("SIGTERM", () => { appendFileSync(join(dir, "stuck.term"), "SIGTERM ignored\n"); });
  writeFileSync(join(dir, "stuck.pid"), String(process.pid));
  setInterval(() => {}, 1_000);
} else if (args[0] === "api" && dir && args.includes("PUT") && existsSync(join(dir, "hold")) && !existsSync(join(dir, "held"))) {
  writeFileSync(join(dir, "held"), String(process.pid));
  const wait = setInterval(() => { if (!existsSync(join(dir, "hold"))) { clearInterval(wait); run(); } }, 10);
} else run();

function fail(code, words = "Something went wrong") {
  console.error(`gh: ${words} (HTTP ${code}) {"message":"x-github-request-id: ABCD:1234"}`);
  process.exit(1);
}

function run() {
  if (args[0] === "auth" && args[1] === "status") {
    const host = args[args.indexOf("--hostname") + 1];
    if (state === "in" && host === "github.com") { console.error("github.com\n  ✓ Logged in to github.com account test-owner (keyring)"); process.exit(0); }
    if (state === "enterprise") { console.error("You are not logged into github.com. ghe.example.test\n  ✓ Logged in"); process.exit(1); }
    console.error("You are not logged into any GitHub hosts. To log in, run: gh auth login");
    process.exit(1);
  }
  if (args[0] !== "api") { console.error(`unknown command ${args.join(" ")}`); process.exit(1); }
  if (state === "out") { console.error("To get started with GitHub CLI, please run:  gh auth login"); process.exit(4); }
  const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const host = flag("--hostname");
  if (state === "enterprise" && host !== "github.com") fail(404, "Not Found");
  const method = flag("-X") ?? "GET";
  const fields = Object.fromEntries(args.flatMap((a, i) => (args[i - 1] === "-f" ? [a.split("=", 2)] : [])));
  const flags = new Set(["--hostname", "-X", "-f"]);
  const path = args.slice(1).find((a, i) => !a.startsWith("-") && !flags.has(args[i])) ?? "";
  const [route, query = ""] = path.split("?");
  const params = new URLSearchParams(query);

  const file = join(dir, "github.json");
  const gh = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  gh.repos ??= {}; gh.users ??= {}; gh.direct ??= []; gh.fail ??= {}; gh.grantAs ??= {};
  const saveGh = () => writeFileSync(file, JSON.stringify(gh, null, 2));
  const lower = (s) => String(s).toLowerCase();

  // the accounts: users/<login> and user/<id>
  const userRoute = /^users\/([^/]+)$/.exec(route) ?? /^user\/(\d+)$/.exec(route);
  if (userRoute) {
    const injected = gh.fail[`${method} user`];
    if (injected && !["lie", "lost", "crash"].includes(injected)) fail(Number(injected));
    const byId = route.startsWith("user/");
    const found = Object.entries(gh.users).find(([login, id]) => (byId ? String(id) === userRoute[1] : lower(login) === lower(userRoute[1])));
    if (!found) fail(404, "Not Found");
    console.log(JSON.stringify({ login: found[0], id: found[1], type: "User" }));
    process.exit(0);
  }

  const byName = /^repos\/([^/]+)\/([^/]+)(?:\/(collaborators|invitations)(?:\/([^/]+)(?:\/(permission))?)?)?$/.exec(route);
  const byNumber = /^repositories\/(\d+)(?:\/(collaborators|invitations)(?:\/([^/]+)(?:\/(permission))?)?)?$/.exec(route);
  if (!byName && !byNumber) fail(404, "Not Found");
  const [section, item, sub] = byName ? byName.slice(3) : byNumber.slice(2);
  const kind = sub ? "permission" : section ?? "repo";
  const injected = gh.fail[`${method} ${kind}`];
  if (injected && !["lie", "lost", "crash"].includes(injected)) fail(Number(injected));
  const full = byName ? Object.keys(gh.repos).find((k) => lower(k) === lower(`${byName[1]}/${byName[2]}`))
    : Object.keys(gh.repos).find((k) => String(gh.repos[k].id) === byNumber[1]);
  const repo = full && gh.repos[full];
  if (!repo) fail(404, "Not Found");
  const [owner, name] = full.split("/");
  repo.collaborators ??= {}; repo.invitations ??= [];
  const org = repo.ownerType === "Organization";
  const WORD = { pull: "read", triage: "triage", push: "write", maintain: "maintain", admin: "admin" };
  const collaborator = (login) => Object.keys(repo.collaborators).find((c) => lower(c) === lower(login));
  const done = (body) => {
    if (injected !== "lie") saveGh();
    if (injected === "lost") { console.error("gh: connection reset by peer"); process.exit(1); }
    if (injected === "crash") { try { process.kill(process.ppid, "SIGKILL"); } catch { /* already gone */ } process.exit(1); }
    if (body !== undefined) console.log(JSON.stringify(body));
    process.exit(0);
  };

  if (kind === "repo" && method === "GET") {
    done({ id: repo.id, full_name: `${owner}/${name}`, private: !!repo.private, owner: { login: owner, type: repo.ownerType }, permissions: { admin: !!repo.admin, push: true, pull: true } });
  }
  if (!repo.admin) fail(403, "Must have admin rights to Repository.");
  if (kind === "collaborators" && method === "PUT" && item) {
    const user = Object.entries(gh.users).find(([u]) => lower(u) === lower(item));
    if (!user) fail(422, "Validation Failed");
    const [login, userId] = user;
    // a personal repo has one access level for a collaborator: write, whatever was asked
    const word = gh.grantAs[login] ?? (org ? WORD[fields.permission ?? "push"] ?? "write" : "write");
    const on = collaborator(login);
    if (on) { if (injected !== "lie") repo.collaborators[on] = word; done(); }
    const pending = repo.invitations.find((i) => i.userId === userId);
    if (pending) { if (injected !== "lie") pending.permissions = word; done(); }
    if (gh.direct.some((d) => lower(d) === lower(login))) { if (injected !== "lie") repo.collaborators[login] = word; done(); }
    gh.nextInvitation = (gh.nextInvitation ?? 4241) + 1;
    const invitation = { id: gh.nextInvitation, login, userId, permissions: word };
    if (injected !== "lie") repo.invitations.push(invitation);
    done({ id: invitation.id, permissions: word, invitee: { login, id: userId }, repository: { id: repo.id, full_name: `${owner}/${name}` }, html_url: `https://github.com/${owner}/${name}/invitations` });
  }
  if (kind === "collaborators" && method === "GET" && item) { if (collaborator(item)) done(); fail(404, "Not Found"); }
  if (kind === "permission" && method === "GET") {
    const on = collaborator(item), userId = Object.entries(gh.users).find(([u]) => lower(u) === lower(item))?.[1] ?? null;
    if (!userId) fail(404, "Not Found");
    const word = on ? repo.collaborators[on] : "none";
    done({ permission: word === "triage" ? "read" : word === "maintain" ? "write" : word, role_name: word, user: { login: on ?? item, id: userId } });
  }
  if (kind === "collaborators" && method === "DELETE" && item) {
    const on = collaborator(item);
    if (on && injected !== "lie") delete repo.collaborators[on];
    done();
  }
  if (kind === "invitations" && method === "GET" && !item) {
    const size = Math.min(Number(params.get("per_page") ?? 30), gh.pageSize ?? 100), page = Number(params.get("page") ?? 1);
    done(repo.invitations.slice((page - 1) * size, page * size).map((i) => ({ id: i.id, permissions: i.permissions, invitee: { login: i.login, id: i.userId }, repository: { id: repo.id } })));
  }
  if (kind === "invitations" && method === "DELETE" && item) {
    const at = repo.invitations.findIndex((i) => String(i.id) === item);
    if (at < 0) fail(404, "Not Found");
    if (injected !== "lie") repo.invitations.splice(at, 1);
    done();
  }
  fail(404, "Not Found");
}
