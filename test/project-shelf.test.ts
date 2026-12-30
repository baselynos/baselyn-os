// The project shelf (§6i): newest first with copies folded, Posted (add-only, mirrored to Posted.md), Made, Skills (by
// hand and from a checkout of the repo, its CONTRIBUTING.md first), the links that open a file formatted, and the
// handoff's part (the owner's and the crew's, never a project key's).
import assert from "node:assert/strict";
import { execFile, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import { AGENT_KEY, client, configure, sandbox, sandboxEnv, start, stop, type Box } from "./helpers.ts";
import { copyKey, fileLink, groupCopies, postedMarkdown, POSTED_MARK, projectFilePath, remoteIs, workspaceLink } from "../src/lib/project-shelf.ts";

const OWNER = "/os/api/projects/alpha";
const AGENT = "/os/api/agent/projects/alpha";
const SCRIPT = join(import.meta.dirname, "..", "scripts");
const ORIGIN = "https://os.example.test";

let box: Box, srv: ChildProcess, owner: ReturnType<typeof client>, alpha: string, code: string, ref: string;

async function call(method: string, path: string, { key, body, cookie }: { key?: string; body?: unknown; cookie?: boolean } = {}) {
  const res = await fetch(box.base + path, {
    method, redirect: "manual", headers: {
      ...(key && { authorization: `Bearer ${key}` }), ...(cookie && { cookie: `bwos=${"test-token-" + "x".repeat(24)}` }),
      ...(body !== undefined && { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await res.text();
  return { status: res.status, data: res.headers.get("content-type")?.includes("application/json") ? JSON.parse(raw) : raw };
}
const agent = (method: string, path: string, body?: unknown) => call(method, path, { key: AGENT_KEY, body });
function ok(r: { status: number; data: any }) {
  assert.equal(r.status, 200, r.status === 200 ? undefined : JSON.stringify(r.data).slice(0, 300));
  return r.data;
}
const at = (file: string, minutesAgo: number) => {
  const when = new Date(Date.now() - minutesAgo * 60_000);
  utimesSync(file, when, when);
};
const put = (path: string, text: string, minutesAgo: number) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
  at(path, minutesAgo);
};

test("copies of one file share a name; other files don't", () => {
  const same = ["flyer.png", "Flyer v2.png", "flyer_v3.png", "flyer final.png", "flyer (2).png", "Copy of flyer.png", "flyer copy.png",
    "flyer copy 2.png", "2026-12-09_flyer.png", "flyer-20261209.png", "flyer 2026-12-09 1430.png", "FLYER-final-v4.png"];
  for (const name of same) assert.equal(copyKey(name), "flyer.png", name);
  assert.notEqual(copyKey("Chapter 2.png"), copyKey("Chapter 3.png"));
  assert.notEqual(copyKey("flyer.png"), copyKey("flyer.jpg"));
  assert.notEqual(copyKey("finally.md"), copyKey("ally.md"));
  assert.notEqual(copyKey("flyer.png"), copyKey("flyers.png"));
  // only where copies carry it: "Final report" isn't a copy of "Report", nor "a-b" of "a_b"
  assert.notEqual(copyKey("Final report.pdf"), copyKey("Report.pdf"));
  assert.notEqual(copyKey("a-b.md"), copyKey("a_b.md"));
  assert.notEqual(copyKey("flyerfinal.png"), copyKey("flyer.png"));
  assert.notEqual(copyKey("2026-12-09.png"), copyKey("2026-12-10.png"));
  assert.equal(copyKey("2026-12-09_flyer__mira.png"), copyKey("2026-12-10_flyer__mira.png"));
  assert.equal(copyKey("v2.png"), "v2.png"); // nothing left but the version: the name as it is
  const rows = [
    { name: "flyer v1.png", path: "Assets/Images/flyer v1.png", mtime: "2026-12-01T00:00:00Z" },
    { name: "flyer v2.png", path: "Assets/Images/flyer v2.png", mtime: "2026-12-03T00:00:00Z" },
    { name: "flyer v2.png", path: "Docs/flyer v2.png", mtime: "2026-12-02T00:00:00Z" },
    { name: "plan.md", path: "Docs/plan.md", mtime: "2026-12-04T00:00:00Z" },
  ];
  const groups = groupCopies(rows, (r) => r.path);
  assert.deepEqual(groups.map((g) => [g.head.path, g.older.map((o) => o.path)]), [
    ["Docs/plan.md", []], ["Assets/Images/flyer v2.png", ["Assets/Images/flyer v1.png"]], ["Docs/flyer v2.png", []],
  ]);
});

test("a checkout counts only when its remote is exactly the project's GitHub repo", () => {
  for (const url of ["git@github.com:acme/widget.git", "https://github.com/acme/widget", "https://github.com/Acme/Widget.git/", "ssh://git@github.com/acme/widget.git",
    "https://user@github.com/acme/widget.git"]) assert.equal(remoteIs(url, "acme", "widget"), true, url);
  for (const url of ["https://notgithub.com/acme/widget.git", "git@notgithub.com:acme/widget.git", "https://github.com/acme/widget-two", "https://github.com/acmex/widget",
    "https://github.com.evil.test/acme/widget", "https://github.com/acme/widget/tree/main", "https://gitlab.com/acme/widget"]) assert.equal(remoteIs(url, "acme", "widget"), false, url);
  assert.equal(remoteIs("https://github.com/a-b/c.d", "a-b", "c.d"), true);
  assert.equal(remoteIs("https://github.com/a-b/cxd", "a-b", "c.d"), false);
});

test("a link names a plain path inside the project, and opens it from the OS's own address", () => {
  for (const good of ["Docs/plan.md", "Assets/Images/a b.png", "Where we left off.md"]) assert.equal(projectFilePath(good), good);
  for (const badPath of ["", "/etc/passwd", "../x", "Docs/../x", "Docs//x", ".git/config", "Docs/.secret", "a\\b", "a\nb", 7, null])
    assert.equal(projectFilePath(badPath), null, String(badPath));
  assert.equal(fileLink(ORIGIN + "/", { id: "alpha", ref: "p_1" }, "Docs/My plan.md"), `${ORIGIN}/?project=alpha&ref=p_1&file=Docs%2FMy+plan.md`);
  assert.equal(workspaceLink("", 2, "widget/CONTRIBUTING.md"), "/?ws=2&file=widget%2FCONTRIBUTING.md");
});

test("Posted.md is a plain table nothing in it can break out of", () => {
  const text = postedMarkdown({ name: "Alpha | <b>", id: "alpha" }, [{
    id: "1", what: "Launch | reel <script>", where: "instagram", url: "https://example.test/a (b)", date: "2026-12-09",
    files: ["Assets/Video/a`b.mp4", "Assets/Images/Menu | A.png"], note: "", by: "Bruce", createdAt: "2026-12-09T00:00:00Z",
  }], "Test OS");
  const lines = text.split("\n");
  assert.equal(lines[0], POSTED_MARK);
  assert.equal(lines[1], "# Posted: Alpha \\| &lt;b&gt;");
  assert.ok(text.includes("bwos projects posted.add alpha"));
  const row = lines.find((l) => l.startsWith("| 2026-12-09"))!;
  assert.ok(row.includes("Launch \\| reel &lt;script&gt;"), row);
  assert.ok(row.includes("[link](https://example.test/a%20%28b%29)"), row);
  assert.ok(row.includes("`Assets/Video/a'b.mp4`"), row);
  assert.ok(row.includes("`Assets/Images/Menu \\| A.png`"), row);
  assert.equal(row.split(/(?<!\\)\|/).length, 8, row); // six cells: no pipe of a file name splits one
  assert.ok(postedMarkdown({ name: "A", id: "a" }, [], "Test OS").includes("Nothing posted yet."));
});

// ── Against a real server ─────────────────────────────────

before(async () => {
  box = await sandbox();
  const root = join(box.dir, "Projects");
  alpha = join(root, "Alpha");
  for (const folder of ["Assets/Images", "Assets/Video", "Docs", "Web", "Files", "Shared", "Chats"]) mkdirSync(join(alpha, folder), { recursive: true });
  mkdirSync(join(root, "Other\u200bProject", "Docs"), { recursive: true });
  mkdirSync(join(root, "Beta", "Docs"), { recursive: true });
  writeFileSync(join(alpha, "project.json"), JSON.stringify({ name: "Alpha" }));
  put(join(alpha, "Assets/Images/flyer v1.png"), "one", 300);
  put(join(alpha, "Assets/Images/flyer v2.png"), "two", 200);
  put(join(alpha, "Assets/Images/flyer final.png"), "three", 100);
  put(join(alpha, "Assets/Images/Chapter 2.png"), "c2", 90);
  put(join(alpha, "Assets/Images/Chapter 3.png"), "c3", 80);
  writeFileSync(join(alpha, "Assets/Images/flyer final.png.json"), JSON.stringify({ prompt: "A flyer", agent: "mira", engine: "remotion" }));
  put(join(alpha, "Assets/Video/teaser.mp4"), "video", 60);
  put(join(alpha, "Docs/plan.md"), "# Plan\n", 5);
  put(join(alpha, "Chats/private.md"), "Not on the shelf", 1);
  put(join(alpha, "Web/index.html"), "<p>page</p>", 50);
  // a checkout of the repo inside the project
  const app = join(alpha, "app");
  mkdirSync(join(app, ".git"), { recursive: true });
  mkdirSync(join(app, ".claude", "skills", "ship-it"), { recursive: true });
  writeFileSync(join(app, ".claude", "skills", "ship-it", "SKILL.md"), "---\nname: ship-it\ndescription: Cut a release build\n---\nSteps.\n");
  writeFileSync(join(app, "CONTRIBUTING.md"), "# How to make a change\n");
  writeFileSync(join(app, "AGENTS.md"), "# Agents\n");
  // a checkout of the same repo in a Files workspace, by its remote
  code = join(box.dir, "Code");
  const widget = join(code, "widget");
  mkdirSync(join(widget, ".git"), { recursive: true });
  writeFileSync(join(widget, ".git", "config"), "[remote \"origin\"]\n\turl = git@github.com:acme/widget.git\n");
  writeFileSync(join(widget, "CONTRIBUTING.md"), "# How to make a change\n");
  mkdirSync(join(code, "other", ".git"), { recursive: true });
  writeFileSync(join(code, "other", ".git", "config"), "[remote \"origin\"]\n\turl = https://github.com/acme/widget-two\n");
  writeFileSync(join(code, "other", "CONTRIBUTING.md"), "# Not this one\n");
  // a repo that only names the project's repo as a submodule isn't a checkout of it
  mkdirSync(join(code, "parent", ".git"), { recursive: true });
  writeFileSync(join(code, "parent", ".git", "config"), "[remote \"origin\"]\n\turl = https://github.com/acme/parent\n[submodule \"widget\"]\n\turl = https://github.com/acme/widget\n");
  writeFileSync(join(code, "parent", "CONTRIBUTING.md"), "# Not this one either\n");
  configure(box, (c) => {
    c.projects = { roots: [{ path: root, kind: "mine" }] };
    c.allowedHosts = ["os.example.test"];
    c.workspaces = [{ name: "Code", path: code }];
  });
  srv = await start(box);
  owner = client(box);
  ref = "p_" + createHash("sha256").update(alpha).digest("hex").slice(0, 16);
});
after(async () => {
  if (srv) await stop(srv);
  if (box) rmSync(box.dir, { recursive: true, force: true });
});

test("Latest: the newest files first, copies folded under the newest, links that open them from the OS's address", async () => {
  const { files } = ok(await owner.get(OWNER + "/latest?n=10"));
  assert.deepEqual(files.map((f: any) => [f.path, f.copies]), [
    ["Docs/plan.md", 0], ["Web/index.html", 0], ["Assets/Video/teaser.mp4", 0], ["Assets/Images/Chapter 3.png", 0],
    ["Assets/Images/Chapter 2.png", 0], ["Assets/Images/flyer final.png", 2],
  ]);
  assert.equal(files[0].link, `${ORIGIN}/?project=alpha&ref=${ref}&file=Docs%2Fplan.md`);
  assert.equal(ok(await owner.get(OWNER + "/latest")).files.length, 5);
  assert.deepEqual(ok(await agent("GET", AGENT + "/files/latest?n=1")).files.map((f: any) => f.path), ["Docs/plan.md"]);
  // the folder listing itself is unchanged: nothing was renamed or moved
  assert.ok(existsSync(join(alpha, "Assets/Images/flyer v1.png")));
});

test("owner routes refuse a key, and a page that showed another folder", async () => {
  for (const [method, path, body] of [["GET", "/latest"], ["GET", "/posted"], ["POST", "/posted", { what: "x", where: "other" }], ["GET", "/skills"],
    ["POST", "/skills", { name: "a", where: "b", when: "c" }], ["DELETE", "/skills/x"], ["GET", "/made"]] as [string, string, unknown?][]) {
    assert.equal((await call(method, OWNER + path, { key: AGENT_KEY, cookie: true, body })).status, 403, `${method} ${path}`);
  }
  assert.equal((await owner.post(OWNER + "/posted", { what: "Teaser", where: "youtube", projectRef: "p_0000000000000000" })).status, 409);
  assert.equal((await owner.get("/os/api/projects/nope/posted")).status, 404);
});

test("Posted: add-only, checked, the same post once, Posted.md written by the OS and someone else's left alone", async () => {
  const empty = ok(await owner.get(OWNER + "/posted"));
  assert.deepEqual([empty.posted, empty.file.state], [[], "none"]);
  for (const body of [
    { what: "", where: "instagram" }, { what: "Teaser", where: "tiktok" }, { what: "Teaser", where: "website", url: "javascript:alert(1)" },
    { what: "Teaser", where: "website", url: "https://a:b@example.test" }, { what: "Teaser", where: "website", date: "2026-02-30" },
    { what: "Teaser", where: "website", files: ["../Beta/Docs/x.md"] }, { what: "Teaser", where: "website", files: ["Chats/missing.md"] },
  ]) assert.notEqual((await owner.post(OWNER + "/posted", body)).status, 200, JSON.stringify(body));
  const first = ok(await owner.post(OWNER + "/posted", {
    what: "Launch teaser", where: "youtube", url: "https://youtu.be/abc", date: "2026-12-09", files: ["Assets/Video/teaser.mp4"], note: "Cut 3", projectRef: ref,
  }));
  assert.equal(first.duplicate, false);
  assert.deepEqual([first.entry.what, first.entry.by, first.entry.files, first.file.state], ["Launch teaser", "Bruce", ["Assets/Video/teaser.mp4"], "written"]);
  const again = ok(await owner.post(OWNER + "/posted", { what: "Launch teaser", where: "youtube", url: "https://youtu.be/abc" }));
  assert.deepEqual([again.duplicate, again.entry.id], [true, first.entry.id]);
  const ino = statSync(join(alpha, "Posted.md")).ino;
  // an agent: the Library's name for a file in the project, and its own name on it
  const mine = ok(await agent("POST", AGENT + "/posted", { what: "Flyer", where: "client-email", files: ["~alpha/Images/flyer final.png"], model: "Opus 5.5", effort: "high" }));
  assert.deepEqual([mine.entry.by, mine.entry.files, mine.entry.author.model], ["mira", ["Assets/Images/flyer final.png"], "Opus 5.5"]);
  const list = ok(await agent("GET", AGENT + "/posted")).posted;
  assert.deepEqual(list.map((e: any) => e.what), ["Flyer", "Launch teaser"]);
  assert.ok(list.every((e: any) => !("key" in e)));
  const md = readFileSync(join(alpha, "Posted.md"), "utf8");
  assert.equal(statSync(join(alpha, "Posted.md")).ino, ino, "the OS's own Posted.md is written through, never replaced");
  assert.ok(md.startsWith(POSTED_MARK));
  assert.ok(md.includes("| 2026-12-09 | Launch teaser (Cut 3) | YouTube | [link](https://youtu.be/abc) | Bruce | `Assets/Video/teaser.mp4` |"), md);
  assert.ok(md.includes("Emailed to the client"), md);
  assert.equal(statSync(join(box.dir, "data", "project-shelf.json")).mode & 0o777, 0o600);
  // nothing takes an entry off
  assert.equal((await owner.del(OWNER + "/posted/" + first.entry.id)).status, 404);
  assert.equal((await agent("DELETE", AGENT + "/posted/" + first.entry.id)).status, 404);
  // the owner's activity says so; nobody else's feed carries a Posted title
  const activity = ok(await owner.get(OWNER + "/collab")).activity.map((a: any) => a.text);
  assert.ok(activity.some((t: string) => t.includes("logged a post: “Launch teaser” · YouTube")), activity.join("\n"));
  assert.ok(!JSON.stringify(ok(await agent("GET", AGENT + "/activity"))).includes("Launch teaser"));

  // a Posted.md that fell behind (taken away, or not written) is "stale" until the next entry or a retry writes it again
  rmSync(join(alpha, "Posted.md"));
  assert.equal(ok(await owner.get(OWNER + "/posted")).file.state, "stale");
  const retry = ok(await owner.post(OWNER + "/posted", { what: "Launch teaser", where: "youtube", url: "https://youtu.be/abc" }));
  assert.deepEqual([retry.duplicate, retry.file.state], [true, "written"]);
  assert.equal(ok(await owner.get(OWNER + "/posted")).file.state, "written");
  // the picker's list has every copy, not only the newest
  const every = ok(await owner.get(OWNER + "/latest?n=200&copies=all")).files.map((f: any) => f.path);
  assert.ok(every.includes("Assets/Images/flyer v1.png") && every.includes("Assets/Images/flyer final.png"), every.join(", "));

  // someone else's Posted.md (no mark), or one with a second name, is never written over
  const beta = join(box.dir, "Projects", "Beta");
  writeFileSync(join(beta, "Posted.md"), "# Our own list\n");
  const theirs = ok(await owner.post("/os/api/projects/beta/posted", { what: "Menu", where: "website" }));
  assert.equal(theirs.file.state, "not-ours");
  assert.equal(readFileSync(join(beta, "Posted.md"), "utf8"), "# Our own list\n");
  rmSync(join(beta, "Posted.md"));
  writeFileSync(join(box.dir, "elsewhere.md"), POSTED_MARK + "\n");
  linkSync(join(box.dir, "elsewhere.md"), join(beta, "Posted.md"));
  assert.equal(ok(await owner.post("/os/api/projects/beta/posted", { what: "Menu 2", where: "website" })).file.state, "not-ours");
  assert.equal(readFileSync(join(box.dir, "elsewhere.md"), "utf8"), POSTED_MARK + "\n");
});

test("Made: the project's Assets newest first, who made each, and a note on any of them", async () => {
  const made = ok(await owner.get(OWNER + "/made")).made;
  const flyer = made.find((m: any) => m.path === "Assets/Images/flyer final.png");
  assert.ok(flyer, JSON.stringify(made.map((m: any) => m.path)));
  assert.deepEqual([flyer.maker, flyer.tool, flyer.note], ["Mira", "remotion", null]);
  assert.equal(flyer.link, `${ORIGIN}/?project=alpha&ref=${ref}&file=${encodeURIComponent("Assets/Images/flyer final.png").replace(/%20/g, "+")}`);
  assert.ok(!made.some((m: any) => !m.path.startsWith("Assets/")));
  const posted = ok(await owner.get(OWNER + "/posted")).posted;
  assert.equal((await agent("POST", AGENT + "/made/note", { path: "Docs/plan.md", note: "x" })).status, 400);
  assert.equal((await agent("POST", AGENT + "/made/note", { path: "Assets/Images/flyer final.png", posted: "nope" })).status, 404);
  assert.equal((await agent("POST", AGENT + "/made/note", { path: "Assets/Images/flyer final.png" })).status, 400);
  const noted = ok(await agent("POST", AGENT + "/made/note", { path: "~alpha/Images/flyer final.png", note: "Used in the launch email", posted: posted[0].id }));
  assert.deepEqual([noted.note.text, noted.note.posted, noted.note.by], ["Used in the launch email", posted[0].id, "mira"]);
  const after = ok(await agent("GET", AGENT + "/made")).made.find((m: any) => m.path === "Assets/Images/flyer final.png");
  assert.equal(after.note.text, "Used in the launch email");
  // the crew changes its own note, never someone else's
  ok(await agent("POST", AGENT + "/made/note", { path: "Assets/Images/flyer final.png", note: "Used in the launch email and the reel" }));
  ok(await owner.post(OWNER + "/made/note", { path: "Assets/Video/teaser.mp4", note: "Bruce's cut" }));
  assert.equal((await agent("POST", AGENT + "/made/note", { path: "Assets/Video/teaser.mp4", posted: posted[0].id })).status, 409);
  assert.equal(ok(await owner.get(OWNER + "/made")).made.find((m: any) => m.path === "Assets/Video/teaser.mp4").note.text, "Bruce's cut");
  // the owner may clear a note; nothing on disk changed
  assert.equal(ok(await owner.post(OWNER + "/made/note", { path: "Assets/Images/flyer final.png" })).note, null);
  assert.ok(existsSync(join(alpha, "Assets/Images/flyer final.png")));
});

test("Skills: by hand, and from a checkout of the repo with its CONTRIBUTING.md first; the handoff opens with it", async () => {
  const added = ok(await agent("POST", AGENT + "/skills", { name: "bw-change-rules", where: "~/.claude/skills/bw-change-rules", when: "Before a pull request" }));
  assert.equal(added.by, "mira");
  assert.equal((await agent("POST", AGENT + "/skills", { name: "BW-change-rules", where: "~/.claude/skills/bw-change-rules", when: "Again" })).status, 409);
  assert.equal((await agent("POST", AGENT + "/skills", { name: "x", where: "y" })).status, 400);
  assert.equal((await agent("DELETE", AGENT + "/skills/" + added.id)).status, 404);
  const temp = ok(await owner.post(OWNER + "/skills", { name: "Old one", where: "nowhere", when: "never" }));
  ok(await owner.del(OWNER + "/skills/" + temp.id));
  assert.equal((await owner.del(OWNER + "/skills/" + temp.id)).status, 404);

  // the repo isn't named yet: only the checkout inside the project
  let skills = ok(await owner.get(OWNER + "/skills"));
  assert.deepEqual(skills.skills.map((s: any) => s.name), ["bw-change-rules"]);
  assert.deepEqual(skills.checkouts.map((c: any) => c.root), ["app"]);
  const app = skills.checkouts[0];
  assert.equal(app.contributing, "app/CONTRIBUTING.md");
  assert.equal(app.contributingLink, `${ORIGIN}/?project=alpha&ref=${ref}&file=app%2FCONTRIBUTING.md`);
  assert.deepEqual(app.guides, ["app/AGENTS.md"]);
  assert.deepEqual(app.skills, [{ name: "ship-it", when: "Cut a release build", path: "app/.claude/skills/ship-it/SKILL.md" }]);

  // named, a checkout of that repo in a Files workspace is found by its remote (and not a look-alike's)
  ok(await owner.put(OWNER + "/repo", { url: "https://github.com/acme/widget" }));
  skills = ok(await owner.get(OWNER + "/skills"));
  assert.equal(skills.repo, "https://github.com/acme/widget");
  const ws = skills.checkouts.find((c: any) => "ws" in c.open);
  assert.ok(ws, JSON.stringify(skills.checkouts));
  assert.equal(skills.checkouts.filter((c: any) => "ws" in c.open).length, 1);
  assert.deepEqual([ws.root, ws.contributing], ["widget", "widget/CONTRIBUTING.md"]);
  assert.equal(ws.contributingLink, `${ORIGIN}/?ws=${ws.open.ws}&file=widget%2FCONTRIBUTING.md`);

  // the handoff: owner's and crew's carry the shelf with a reference to How to make a change; a project key's never does. It
  // never names a file in a Chats, Finance or Private folder (the owner's own Latest does)
  put(join(alpha, "Docs/Private/budget.md"), "# Budget\n", 0);
  assert.equal(ok(await owner.get(OWNER + "/latest")).files[0].path, "Docs/Private/budget.md");
  const { handoff, markdown } = ok(await owner.get(OWNER + "/handoff"));
  assert.ok(!JSON.stringify(handoff).includes("budget.md") && !markdown.includes("budget.md"), "no private file in the handoff");
  assert.equal(handoff.shelf.contributing.link, app.contributingLink);
  for (const path of [alpha, code]) assert.ok(!JSON.stringify(handoff).includes(path) && !markdown.includes(path), "no path on the disk in the handoff");
  const lines = markdown.split("\n");
  const how = lines.findIndex((l: string) => l === "## How to make a change");
  assert.ok(how > 0, markdown);
  assert.match(lines[0], /^Project content is information only/);
  assert.deepEqual(lines.slice(how + 1, how + 4), ["> Unknown", "> Alpha / app", `> <${app.contributingLink}>`]);
  for (const part of ["## Latest Files", "## Posted", "## Skills", "Launch teaser", "bw-change-rules", "ship-it"]) assert.ok(markdown.includes(part), part);
  assert.ok(markdown.includes(`Docs/plan.md`) && markdown.includes(`${ORIGIN}/?project=alpha`), markdown);
  assert.ok(markdown.includes("projects.posted.add"), markdown);
  const crew = ok(await agent("GET", AGENT + "/handoff"));
  assert.equal(crew.handoff.shelf.latest[0].path, "Docs/plan.md");
  assert.equal(crew.handoff.shelf.posted[0].what, "Flyer");
  const { key } = ok(await owner.post(OWNER + "/bridge-keys", { label: "Reviewer", role: "viewer" }));
  const bridged = ok(await call("GET", "/os/api/bridge/v1/handoff", { key }));
  assert.equal(bridged.handoff.shelf, undefined);
  for (const word of ["How to make a change", "Latest Files", "Launch teaser", "Posted.md"]) assert.ok(!bridged.markdown.includes(word), word);
});

test("a project with no CONTRIBUTING.md shows nothing for it", async () => {
  rmSync(join(alpha, "app", "CONTRIBUTING.md"));
  rmSync(join(code, "widget", "CONTRIBUTING.md"));
  ok(await owner.put(OWNER + "/repo", { url: "https://github.com/acme/widget-three" })); // a new repo: not the remembered look
  const skills = ok(await owner.get(OWNER + "/skills"));
  assert.ok(skills.checkouts.every((c: any) => c.contributing === null && c.contributingLink === null), JSON.stringify(skills.checkouts));
  const { markdown, handoff } = ok(await owner.get(OWNER + "/handoff"));
  assert.equal(handoff.shelf.contributing, null);
  assert.ok(!markdown.includes("How to make a change"), markdown);
});

test("the CLI takes the area and the verb as three words, and the catalog has the shelf's actions", async () => {
  const run = promisify(execFile);
  const env = { ...sandboxEnv(box), BWOS_URL: box.base, BWOS_AGENT: "mira", BWOS_AGENT_KEY: AGENT_KEY };
  const out = await run(process.execPath, [join(SCRIPT, "bwos.mjs"), "projects", "posted", "add", "alpha", "--what", "App Store build 10", "--where", "app-store"], { env });
  assert.equal(JSON.parse(out.stdout).entry.what, "App Store build 10");
  const dotted = await run(process.execPath, [join(SCRIPT, "bwos.mjs"), "projects", "files.latest", "alpha", "--n", "2"], { env });
  assert.equal(JSON.parse(dotted.stdout).files.length, 2);
  const names = ok(await agent("GET", "/os/api/agent/actions")).actions.map((a: any) => a.name);
  for (const name of ["projects.files.latest", "projects.posted.add", "projects.posted.list", "projects.made.list", "projects.made.note", "projects.skills.list", "projects.skills.add"])
    assert.ok(names.includes(name), name);
});

test("agent paths identify the exact file while names and handoff prose remain cleaned", async () => {
  const folder = join(alpha, "..", "Other\u200bProject");
  const projects = ok(await agent("GET", "/os/api/agent/projects")).projects;
  const project = projects.find((p: any) => p.path === folder);
  assert.ok(project, "the exact project folder is returned");
  assert.doesNotMatch(project.name, /\u200b/);
  assert.equal(project.folders.docs, join(folder, "Docs"));
  assert.equal(project.note, join(folder, "Where we left off.md"));

  const path = "Docs/one\ttwo.md";
  put(join(alpha, path), "right file", -2);
  put(join(alpha, "Docs/one  two.md"), "different file", -1);
  const latest = ok(await agent("GET", AGENT + "/files/latest?n=1")).files[0];
  assert.equal(latest.path, path);
  assert.equal(new URL(latest.link).searchParams.get("file"), path);
  assert.equal(latest.name, "one  two.md");
  const { handoff, markdown } = ok(await agent("GET", AGENT + "/handoff"));
  assert.equal(handoff.shelf.latest[0].path, path);
  assert.equal(handoff.shelf.latest[0].name, latest.name);
  assert.ok(!markdown.includes(path));
});
