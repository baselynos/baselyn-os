// The client portal (Share Portal Phase 1, 2026-12-11): where a project stands (Plan → Live), what it's waiting on the
// client for, and sign-offs on deliverables. The owner sets them in the OS; an agent reads them and only suggests a Waiting
// item; the client answers, sends a file, approves or asks for changes on the share link, signed in with the collaborator
// PIN, and nothing else can do it for them.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { request, type ClientRequest } from "node:http";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { AGENT_KEY, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";

const OWNER = "/os/api/projects/alpha";
const AGENT = "/os/api/agent/projects/alpha";
const PIN = "harbor-4821";
const APK = Buffer.concat([Buffer.from("PK\x03\x04"), Buffer.alloc(2048, 7)]);
const APK_SHA = createHash("sha256").update(APK).digest("hex");

let box: Box, srv: ChildProcess, owner: ReturnType<typeof client>, alpha: string, token = "", robin = "";
const page = () => "/share/p/" + token;
/** The server notes here each time it starts reading a portal form's body, its first look at the link done. */
const formMark = () => join(box.dir, "form-mark");
const formsStarted = () => (existsSync(formMark()) ? readFileSync(formMark(), "utf8").split("\n").filter(Boolean).length : 0);
const serverEnv = () => ({ BWOS_PORTAL_TEST_MARK: formMark() });

before(async () => {
  box = await sandbox();
  const projects = join(box.dir, "Projects");
  alpha = join(projects, "Alpha");
  for (const folder of ["Shared", "Chats", "Docs", "Builds"]) mkdirSync(join(alpha, folder), { recursive: true });
  mkdirSync(join(projects, "Beta", "Shared"), { recursive: true });
  writeFileSync(join(alpha, "project.json"), JSON.stringify({ name: "Alpha Build" }));
  writeFileSync(join(alpha, "Builds", "shop-12.apk"), APK);
  configure(box, (c) => { c.projects = { roots: [{ path: projects, kind: "client" }] }; });
  srv = await start(box, serverEnv());
  owner = client(box);
});
after(async () => {
  if (srv) await stop(srv);
  if (box) rmSync(box.dir, { recursive: true, force: true });
});

async function call(method: string, path: string, { key, body }: { key?: string; body?: unknown } = {}) {
  const res = await fetch(box.base + path, {
    method, redirect: "manual",
    headers: { ...(key && { authorization: `Bearer ${key}` }), ...(body !== undefined && { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await res.text();
  return { status: res.status, data: res.headers.get("content-type")?.includes("application/json") ? JSON.parse(raw) : raw };
}
function ok(r: { status: number; data: any }) {
  assert.equal(r.status, 200, r.status === 200 ? undefined : JSON.stringify(r.data).slice(0, 300));
  return r.data;
}
async function getPage(path: string, cookie = "") {
  const res = await fetch(box.base + path, { redirect: "manual", headers: cookie ? { cookie } : {} });
  return { status: res.status, html: await res.text(), headers: res.headers };
}
async function postForm(path: string, fields: Record<string, string>, cookie = "", headers: Record<string, string> = {}) {
  const res = await fetch(box.base + path, {
    method: "POST", redirect: "manual", body: new URLSearchParams(fields).toString(),
    headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin", ...(cookie && { cookie }), ...headers },
  });
  const setCookie = res.headers.get("set-cookie") ?? "";
  return { status: res.status, location: res.headers.get("location") ?? "", cookie: setCookie.split(";")[0], html: await res.text() };
}
async function postFile(path: string, name: string, data: string, cookie: string, fields: Record<string, string> = {}) {
  const form = new FormData();
  // the round goes before the file, as the page's own form puts it
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  form.append("file", new Blob([data]), name);
  const res = await fetch(box.base + path, { method: "POST", redirect: "manual", headers: { cookie, "sec-fetch-site": "same-origin" }, body: form });
  return { status: res.status, location: res.headers.get("location") ?? "", html: await res.text() };
}
async function signIn(name: string, pin = PIN) {
  const r = await postForm(page() + "/sign-in", { name, pin });
  assert.equal(r.status, 303, r.html.slice(0, 300));
  return r.cookie;
}
const collab = async () => ok(await owner.get(OWNER + "/collab"));
const portal = async () => (await collab()).portal;
/** The round a Waiting item or a sign-off is in now (what the page's hidden field carries). */
const waitRound = async (id: string) => (await portal()).waiting.find((w: any) => w.id === id).roundId as string;
const signRound = async (id: string) => (await portal()).signoffs.find((s: any) => s.id === id).roundId as string;
const inbox = () => join(alpha, "Shared", "Inbox");
const temps = () => (existsSync(inbox()) ? readdirSync(inbox()).filter((n) => n.startsWith(".bwos-upload-")) : []);
async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 400; i++) { if (check()) return; await new Promise((r) => setTimeout(r, 25)); }
  assert.fail(`timed out waiting for ${what}`);
}
const B = "----bwos-portal-test";
/** A multipart body by hand: the fields, then the file's part (its bytes after the head), then the end. */
function multipart(fields: Record<string, string>, name: string) {
  const parts = Object.entries(fields).map(([k, v]) => `--${B}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`).join("");
  return {
    type: `multipart/form-data; boundary=${B}`,
    head: Buffer.from(`${parts}--${B}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
    tail: Buffer.from(`\r\n--${B}--\r\n`),
  };
}
/** A form sent in two halves, chunked: the server has the start of it (and can't finish) until `finish` sends the rest. */
function slowPost(path: string, cookie: string, type: string, first: Buffer | string) {
  const url = new URL(box.base + path);
  let req!: ClientRequest;
  const answer = new Promise<{ status: number; html: string }>((resolve, reject) => {
    req = request({ host: url.hostname, port: url.port, path: url.pathname, method: "POST",
      headers: { "content-type": type, cookie, "sec-fetch-site": "same-origin", "transfer-encoding": "chunked" } }, (res) => {
      let html = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { html += c; });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, html }));
    });
    req.on("error", reject);
  });
  req.write(first);
  return { answer, finish: (rest: Buffer | string) => { req.end(rest); return answer; } };
}
/** The page's own part between two markers (a section's id and its end). */
const part = (html: string, id: string) => {
  const at = html.indexOf(`id="${id}"`);
  assert.ok(at >= 0, `no #${id} on the page`);
  return html.slice(at, html.indexOf("</section>", at));
};
/** One row of a portal section: from its id to the next row (or the section's end). */
const rowOf = (html: string, id: string) => {
  const at = html.indexOf(`id="${id}"`);
  assert.ok(at >= 0, `no #${id} on the page`);
  const ends = [html.indexOf('<div class="portal-row', at + 1), html.indexOf("</section>", at)].filter((n) => n > 0);
  return html.slice(at, Math.min(...ends));
};

test("progress steps: the owner sets and clears them; the share page shows them only while set and shown", async () => {
  token = ok(await owner.put(OWNER + "/share", { enabled: true })).token;
  let html = (await getPage(page())).html;
  assert.ok(!html.includes("<ol class=\"stage-strip\""), "no steps before any are set");

  assert.equal((await owner.put(OWNER + "/portal/stage", { stage: "launch" })).status, 400);
  assert.equal((await owner.put(OWNER + "/portal/stage", { stage: "build", line: "x".repeat(161) })).status, 400);
  const set = ok(await owner.put(OWNER + "/portal/stage", { stage: "build", line: "Waiting on your look at the <new> site" }));
  assert.equal(set.stage.stage, "build");
  assert.equal(set.stage.line, "Waiting on your look at the <new> site");
  assert.deepEqual((await portal()).stage.stage, "build");
  assert.ok((await collab()).activity.some((e: any) => e.text.startsWith("Bruce moved the project to Build")));

  html = (await getPage(page())).html;
  const strip = html.slice(html.indexOf('<ol class="stage-strip"'), html.indexOf("</ol>", html.indexOf('<ol class="stage-strip"')));
  assert.equal((strip.match(/<li class="done"/g) ?? []).length, 2);
  assert.match(strip, /<li class="current" aria-current="step">.*Build/);
  assert.equal((strip.match(/<li class="next"/g) ?? []).length, 2);
  assert.match(html, /<strong>Build:<\/strong> Waiting on your look at the &lt;new&gt; site/);

  // the link's own switch hides it; an agent can't set it
  ok(await owner.put(OWNER + "/share", { enabled: true, showProgress: false }));
  assert.ok(!(await getPage(page())).html.includes("<ol class=\"stage-strip\""));
  ok(await owner.put(OWNER + "/share", { enabled: true, showProgress: true }));
  assert.equal((await call("PUT", OWNER + "/portal/stage", { key: AGENT_KEY, body: { stage: "live" } })).status, 403);
  assert.equal((await call("PUT", AGENT + "/portal/stage", { key: AGENT_KEY, body: { stage: "live" } })).status, 404);

  ok(await owner.put(OWNER + "/portal/stage", { stage: null }));
  assert.equal((await portal()).stage, null);
  assert.ok(!(await getPage(page())).html.includes("<ol class=\"stage-strip\""));
  ok(await owner.put(OWNER + "/portal/stage", { stage: "review", line: "Your look at the site" }));
});

test("a link made before the portal keeps it off until the owner turns it on", async () => {
  const file = join(box.dir, "data", "project-collab.json");
  const store = JSON.parse(readFileSync(file, "utf8"));
  const share = store.scopes.find((s: any) => s.share?.token === token).share;
  delete share.showProgress; delete share.showWaiting; delete share.showSignoffs;
  writeFileSync(file, JSON.stringify(store));
  const now = (await collab()).share;
  assert.deepEqual([now.showProgress, now.showWaiting, now.showSignoffs], [false, false, false]);
  assert.ok(!(await getPage(page())).html.includes("<ol class=\"stage-strip\""));
  ok(await owner.put(OWNER + "/share", { enabled: true, showProgress: true, showWaiting: true, showSignoffs: true }));
  assert.match((await getPage(page())).html, /<ol class="stage-strip"/);
});

test("Waiting on you: the owner's items show at once, an agent's wait as suggestions, and only a PIN sign-in answers", async () => {
  const first = ok(await owner.post(OWNER + "/waiting", { title: "Confirm the business hours <b>now</b>", detail: "9 to 5 or 10 to 6?" }));
  assert.deepEqual([first.kind, first.status, first.suggested], ["answer", "waiting", undefined]);
  const file = ok(await owner.post(OWNER + "/waiting", { title: "Send the label artwork", kind: "file" }));
  const either = ok(await owner.post(OWNER + "/waiting", { title: "Your logo files", kind: "either" }));
  assert.equal((await owner.post(OWNER + "/waiting", { title: "x", kind: "photo" })).status, 400);
  assert.equal((await owner.post(OWNER + "/waiting", { title: "" })).status, 400);

  // an agent suggests; the client never sees it until the owner shows it
  const agentItem = ok(await call("POST", AGENT + "/waiting", { key: AGENT_KEY, body: { title: "Robin: which day works for the shoot?", model: "Opus 5.5" } }));
  assert.equal(agentItem.suggested, true);
  const read = ok(await call("GET", AGENT + "/portal", { key: AGENT_KEY }));
  assert.ok(read.waiting.some((w: any) => w.id === agentItem.id && w.suggested));
  assert.equal(read.stage.stage, "review");
  let html = (await getPage(page())).html;
  assert.ok(!html.includes("which day works for the shoot"));
  ok(await owner.patch(OWNER + "/waiting/" + agentItem.id, { action: "show" }));
  assert.match((await getPage(page())).html, /Robin: which day works for the shoot\?/);

  html = (await getPage(page())).html;
  const card = part(html, "waiting");
  assert.match(card, /Confirm the business hours &lt;b&gt;now&lt;\/b&gt;/);
  assert.ok(!card.includes("<b>now</b>"));
  // no PIN on the link: read-only, and a plain line on how to get one
  assert.match(card, /ask Bruce for a collaborator PIN/);
  assert.ok(!card.includes("<form"));
  const noPin = await postForm(`${page()}/waiting/${first.id}/answer`, { answer: "9 to 5" });
  assert.equal(noPin.status, 403);
  assert.match(noPin.html, /needs to set a collaborator PIN/);

  ok(await owner.put(OWNER + "/share", { enabled: true, pin: PIN, collaboratorEnabled: true }));
  assert.match(part((await getPage(page())).html, "waiting"), /Sign in with the collaborator PIN to reply or send files\. <a href="#access">/);
  assert.equal((await postForm(`${page()}/waiting/${first.id}/answer`, { answer: "9 to 5" })).status, 401);
  assert.equal((await postForm(`${page()}/waiting/${first.id}/answer`, { answer: "9 to 5" }, "", { origin: "https://elsewhere.test" })).status, 403);

  robin = await signIn("Robin");
  const forms = part((await getPage(page(), robin)).html, "waiting");
  assert.match(forms, new RegExp(`action="${page()}/waiting/${first.id}/answer"><input type="hidden" name="round" value="${await waitRound(first.id)}">`));
  assert.match(forms, new RegExp(`action="${page()}/waiting/${file.id}/file" enctype="multipart/form-data"><input type="hidden" name="round" value="${await waitRound(file.id)}">`));
  assert.match(forms, new RegExp(`action="${page()}/waiting/${file.id}/file" enctype="multipart/form-data"`));
  assert.ok(!forms.includes(`/waiting/${file.id}/answer`), "a file-only item takes no typed answer");

  const r1 = await waitRound(first.id);
  assert.equal((await postForm(`${page()}/waiting/${first.id}/answer`, { round: r1, answer: "   " }, robin)).status, 400);
  // a form with no round, or another one, is refused with the reason, and nothing is saved
  for (const round of [undefined, "", "not-this-one"]) {
    const stale = await postForm(`${page()}/waiting/${first.id}/answer`, { ...(round !== undefined && { round }), answer: "From an old page" }, robin);
    assert.equal(stale.status, 409, String(round));
    assert.match(stale.html, /This request was updated — reload the page to see the latest version\./);
  }
  assert.equal((await portal()).waiting.find((w: any) => w.id === first.id).answer, "");
  const answered = await postForm(`${page()}/waiting/${first.id}/answer`, { round: r1, answer: "9 to 5, <i>Sam</i> confirms" }, robin);
  assert.equal(answered.status, 303, answered.html.slice(0, 300));
  assert.equal(answered.location, `${page()}?done=answered#wait-${first.id}`);
  const row = (await portal()).waiting.find((w: any) => w.id === first.id);
  assert.deepEqual([row.status, row.answer, row.answeredBy], ["answered", "9 to 5, <i>Sam</i> confirms", "Robin"]);
  assert.equal((await postForm(`${page()}/waiting/${first.id}/answer`, { round: r1, answer: "again" }, robin)).status, 409);
  const after = await collab();
  assert.ok(after.activity.some((e: any) => e.text === "Robin (name typed on the share page) answered “Confirm the business hours <b>now</b>”"));
  const ping = after.pings.find((x: any) => x.via === "link" && /Answered/.test(x.message));
  assert.ok(ping, "the owner is pinged");
  assert.deepEqual([ping.to, ping.by], ["owner", "Robin"]);
  assert.match(part((await getPage(page(), robin)).html, `wait-${first.id}`), /9 to 5, &lt;i&gt;Sam&lt;\/i&gt; confirms/);

  // a file goes into Shared/Inbox, never over one, never through a path
  writeFileSync(join(alpha, "Shared", "label.png"), "keep");
  mkdirSync(join(alpha, "Shared", "Inbox"), { recursive: true });
  writeFileSync(join(alpha, "Shared", "Inbox", "label.png"), "theirs before");
  const rf = { round: await waitRound(file.id) };
  const sent = await postFile(`${page()}/waiting/${file.id}/file`, "../../Chats/label.png", "artwork", robin, rf);
  assert.equal(sent.status, 303, sent.html.slice(0, 300));
  assert.equal(sent.location, `${page()}?done=file-sent#wait-${file.id}`);
  assert.equal(readFileSync(join(alpha, "Shared", "Inbox", "label.png"), "utf8"), "theirs before");
  assert.equal(readFileSync(join(alpha, "Shared", "Inbox", "label (2).png"), "utf8"), "artwork");
  assert.ok(!readdirSync(join(alpha, "Chats")).length);
  const fileRow = (await portal()).waiting.find((w: any) => w.id === file.id);
  assert.deepEqual([fileRow.status, fileRow.files], ["answered", ["label (2).png"]]);
  for (const name of [".env", "..", ".hidden"]) assert.equal((await postFile(`${page()}/waiting/${file.id}/file`, name, "x", robin, rf)).status, 400, name);
  assert.equal((await postFile(`${page()}/waiting/${first.id}/file`, "a.txt", "x", robin, { round: r1 })).status, 400, "an answer-only item takes no file");
  assert.equal((await postFile(`${page()}/waiting/${file.id}/file`, "a.txt", "x", "", rf)).status, 401);
  const staleFile = await postFile(`${page()}/waiting/${file.id}/file`, "old.png", "x", robin, { round: "an-old-page" });
  assert.equal(staleFile.status, 409);
  assert.match(staleFile.html, /This request was updated/);
  assert.ok(!existsSync(join(inbox(), "old.png")), "nothing kept from a stale form");
  // (the page answers first, then clears its temp file)
  await until(() => temps().length === 0, "the temp file to go");
  assert.ok((await collab()).activity.some((e: any) => e.text.includes("sent “label (2).png” for “Send the label artwork” (Shared / Inbox)")));
  // either: an answer, then a file too
  const re = { round: await waitRound(either.id) };
  assert.equal((await postForm(`${page()}/waiting/${either.id}/answer`, { ...re, answer: "Coming in a sec" }, robin)).status, 303);
  // answered: sending another file is still there, folded away under the answer
  assert.match(part((await getPage(page(), robin)).html, `wait-${either.id}`), /<details class="more-file"><summary>Send another file<\/summary><form method="post"/);
  assert.equal((await postFile(`${page()}/waiting/${either.id}/file`, "logo.svg", "<svg/>", robin, re)).status, 303);
  assert.deepEqual((await portal()).waiting.find((w: any) => w.id === either.id).files, ["logo.svg"]);

  // The cleaned label belongs to a different file. Both agent responses must still open the new one.
  const hidden = "lo\u200bgo.svg";
  assert.equal((await postFile(`${page()}/waiting/${either.id}/file`, hidden, "second logo", robin, re)).status, 303);
  const agent = ok(await call("GET", AGENT + "/portal", { key: AGENT_KEY }));
  const crew = ok(await call("GET", AGENT + "/handoff", { key: AGENT_KEY }));
  for (const response of [agent, crew.handoff.portal]) {
    const item = response.waiting.find((w: any) => w.id === either.id);
    assert.deepEqual(item.files, ["logo.svg", "logo.svg"]);
    assert.deepEqual(item.fileSources.map((f: any) => f.name), item.files);
    assert.deepEqual(item.fileSources.map((f: any) => f.path), ["Shared/Inbox/logo.svg", "Shared/Inbox/" + hidden]);
    assert.deepEqual(item.fileSources.map((f: any) => readFileSync(join(alpha, f.path), "utf8")), ["<svg/>", "second logo"]);
  }
  assert.ok(!crew.markdown.includes(hidden));

  // the owner closes one: the client can't answer it any more; Ask again keeps the earlier answer
  ok(await owner.patch(OWNER + "/waiting/" + file.id, { action: "done" }));
  assert.equal((await postFile(`${page()}/waiting/${file.id}/file`, "late.png", "x", robin, rf)).status, 409);
  assert.ok(!existsSync(join(alpha, "Shared", "Inbox", "late.png")), "nothing written for a closed item");
  const again = ok(await owner.patch(OWNER + "/waiting/" + first.id, { action: "reopen" }));
  assert.deepEqual([again.status, again.answer, again.earlier[0].answer], ["waiting", "", "9 to 5, <i>Sam</i> confirms"]);
  assert.notEqual(again.roundId, r1, "asking again is a new round");
  assert.equal((await postForm(`${page()}/waiting/${first.id}/answer`, { round: r1, answer: "From the page before" }, robin)).status, 409);
  assert.equal((await postForm(`${page()}/waiting/${first.id}/answer`, { round: again.roundId, answer: "10 to 6 after all" }, robin)).status, 303);
  assert.equal((await owner.patch(OWNER + "/waiting/" + first.id, { action: "erase" })).status, 400);
  ok(await owner.del(OWNER + "/waiting/" + agentItem.id));
  assert.ok(!(await portal()).waiting.some((w: any) => w.id === agentItem.id));
  assert.match(part((await getPage(page(), robin)).html, "waiting"), /<details class="done-fold"><summary>Done \(1\)/);

  // agents read and suggest; nothing an agent or a key calls answers for the client
  assert.equal((await call("POST", `${AGENT}/waiting/${first.id}/answer`, { key: AGENT_KEY, body: { answer: "forged" } })).status, 404);
  assert.equal((await call("PATCH", `${OWNER}/waiting/${first.id}`, { key: AGENT_KEY, body: { action: "done" } })).status, 403);
  assert.equal((await call("POST", `${page()}/waiting/${either.id}/answer`, { key: AGENT_KEY, body: { answer: "forged" } })).status, 403);
  assert.equal((await postForm(`${page()}/waiting/${either.id}/answer`, { answer: "forged" }, "", { authorization: `Bearer ${AGENT_KEY}` })).status, 401);
});

test("sign-offs: Approve stamps a Decision with exactly what and which version; Needs changes opens a Task; neither can be undone by the visitor", async () => {
  // an Android build in Builds/, logged: its fingerprint is what a sign-off records
  const build = ok(await owner.post(OWNER + "/builds", { platform: "android", file: "Builds/shop-12.apk", label: "1.0 (Build 12)" }));
  const link = ok(await owner.post(OWNER + "/links", { title: "Home page v2", url: "https://example.test/home-v2" }));
  const targets = (await collab()).signoffTargets;
  assert.ok(targets.builds.some((b: any) => b.id === build.id || b.label === "1.0 (Build 12)"));
  assert.ok(targets.links.some((l: any) => l.id === link.id));
  const buildId = targets.builds.find((b: any) => b.label === "1.0 (Build 12)").id;
  // on the link: a sign-off on a build is about the copy testers get
  ok(await owner.patch(OWNER + "/builds/" + buildId, { shared: true }));

  assert.equal((await owner.post(OWNER + "/signoffs", { targetType: "build", targetId: "not-a-build" })).status, 404);
  assert.equal((await owner.post(OWNER + "/signoffs", { targetType: "milestone" })).status, 400);
  const onBuild = ok(await owner.post(OWNER + "/signoffs", { targetType: "build", targetId: buildId, title: "Shop app Android Build 12", note: "Install and open it." }));
  assert.deepEqual([onBuild.status, onBuild.targetVersion, onBuild.targetFingerprint], ["pending", "Android 1.0 (Build 12)", APK_SHA]);
  const onLink = ok(await owner.post(OWNER + "/signoffs", { targetType: "link", targetId: link.id }));
  assert.deepEqual([onLink.title, onLink.targetVersion], ["Home page v2", "https://example.test/home-v2"]);
  const milestone = ok(await owner.post(OWNER + "/signoffs", { title: "Brand kit <final>", version: "v3" }));
  assert.equal(milestone.targetVersion, "v3");
  assert.equal((await call("POST", AGENT + "/signoffs", { key: AGENT_KEY, body: { title: "Forged" } })).status, 404);
  assert.equal((await call("POST", OWNER + "/signoffs", { key: AGENT_KEY, body: { title: "Forged" } })).status, 403);

  let html = (await getPage(page(), robin)).html;
  const card = part(html, "signoff");
  assert.match(card, /Brand kit &lt;final&gt;/);
  assert.match(card, new RegExp(`action="${page()}/signoffs/${onBuild.id}/approve"><input type="hidden" name="round" value="${onBuild.roundId}">`));
  assert.match(card, new RegExp(`action="${page()}/signoffs/${onLink.id}/changes"><input type="hidden" name="round" value="${onLink.roundId}">`));
  // a link's address is never printed as words on the page, only the link itself
  assert.ok(!card.includes(">https://example.test/home-v2<"));
  assert.match(card, /<a href="https:\/\/example\.test\/home-v2" rel="noreferrer noopener">Open the link<\/a>/);
  assert.ok((await getPage(page())).html.includes("Sign in with the collaborator PIN to approve or ask for changes"));

  // the gate: signed out, a PIN changed, the link off
  assert.equal((await postForm(`${page()}/signoffs/${onBuild.id}/approve`, {})).status, 401);
  assert.equal((await postForm(`${page()}/signoffs/${onBuild.id}/approve`, { round: "old" }, robin)).status, 409);
  const approved = await postForm(`${page()}/signoffs/${onBuild.id}/approve`, { round: onBuild.roundId, note: "Opens fine on my Pixel." }, robin);
  assert.equal(approved.status, 303, approved.html.slice(0, 300));
  assert.equal(approved.location, `${page()}?done=approved#signoff-${onBuild.id}`);
  let state = await collab();
  const row = state.portal.signoffs.find((x: any) => x.id === onBuild.id);
  assert.deepEqual([row.status, row.decidedBy, row.responseNote], ["approved", "Robin", "Opens fine on my Pixel."]);
  const decision = state.decisions.find((d: any) => d.id === row.decisionId);
  assert.equal(decision.title, "Approved: Shop app Android Build 12");
  assert.match(decision.rationale, /^Robin \(name typed on the share page\) approved “Shop app Android Build 12” \(Android 1\.0 \(Build 12\)\) on the share link, /);
  assert.ok(decision.rationale.includes(`File fingerprint (SHA-256): ${APK_SHA}`));
  assert.ok(decision.rationale.includes("Their note: Opens fine on my Pixel."));
  assert.equal(decision.author.via, "link");
  assert.ok(state.activity.some((e: any) => e.text === "Robin (name typed on the share page) approved “Shop app Android Build 12” (Android 1.0 (Build 12))"));
  assert.ok(state.pings.some((p: any) => p.via === "link" && p.message.startsWith("Approved “Shop app Android Build 12”")));
  // decided is decided: neither answer goes in again until the owner asks again
  assert.equal((await postForm(`${page()}/signoffs/${onBuild.id}/approve`, { round: onBuild.roundId }, robin)).status, 409);
  assert.equal((await postForm(`${page()}/signoffs/${onBuild.id}/changes`, { round: onBuild.roundId, note: "Actually no" }, robin)).status, 409);
  html = (await getPage(page(), robin)).html;
  const stamped = rowOf(html, `signoff-${onBuild.id}`);
  assert.match(stamped, /<div class="stamp"><strong>.*Approved<\/strong><span>By Robin \(name typed on the share page\)/);
  assert.ok(!stamped.includes("<form"));
  // the exact file sits under the note and the stamp, for a signed-in visitor only
  assert.ok(stamped.indexOf('<details class="fp">') > stamped.indexOf('<div class="stamp">'));
  assert.ok(stamped.includes(APK_SHA));
  const lockedStamp = rowOf((await getPage(page())).html, `signoff-${onBuild.id}`);
  assert.match(lockedStamp, /<div class="stamp"><strong>.*Approved<\/strong><span>[^<]*<\/span><\/div>/);
  for (const hidden of ["Robin", "Opens fine on my Pixel", APK_SHA, 'class="fp"']) assert.ok(!lockedStamp.includes(hidden), hidden);
  // sign-offs on the page: what waits first, then what was sent back, then what was approved
  const order = (await getPage(page(), robin)).html;
  assert.ok(order.indexOf(`id="signoff-${onLink.id}"`) < order.indexOf(`id="signoff-${onBuild.id}"`));

  // Needs changes needs words; then a task, a comment on it, and a ping
  assert.equal((await postForm(`${page()}/signoffs/${onLink.id}/changes`, { round: onLink.roundId, note: "  " }, robin)).status, 400);
  const changes = await postForm(`${page()}/signoffs/${onLink.id}/changes`, { round: onLink.roundId, note: "The header is too bright on phones." }, robin);
  assert.equal(changes.status, 303);
  state = await collab();
  const sent = state.portal.signoffs.find((x: any) => x.id === onLink.id);
  assert.equal(sent.status, "changes");
  const task = state.tasks.find((t: any) => t.id === sent.taskId);
  assert.deepEqual([task.title, task.note, task.status, task.priority, task.createdBy], ["Changes requested: Home page v2", "The header is too bright on phones.", "open", "high", "Robin"]);
  const comment = state.comments.find((c: any) => c.targetType === "task" && c.targetId === task.id);
  assert.deepEqual([comment.body, comment.via], ["The header is too bright on phones.", "link"]);
  assert.ok(state.pings.some((p: any) => p.message.startsWith("Asked for changes on “Home page v2”")));

  // the owner asks again: the earlier answer is kept as a round, and it waits for the client again
  const again = ok(await owner.patch(OWNER + "/signoffs/" + onLink.id, { action: "rerequest" }));
  assert.deepEqual([again.status, again.rounds[0].status, again.rounds[0].responseNote], ["pending", "changes", "The header is too bright on phones."]);
  assert.notEqual(again.roundId, onLink.roundId);
  assert.equal((await postForm(`${page()}/signoffs/${onLink.id}/approve`, { round: onLink.roundId }, robin)).status, 409, "the earlier round's form");
  assert.ok(state.tasks.some((t: any) => t.id === task.id), "the task stays");

  // a PIN changed mid-session: the old sign-in can't approve
  ok(await owner.put(OWNER + "/share", { enabled: true, pin: "new-pin-2468" }));
  assert.equal((await postForm(`${page()}/signoffs/${onLink.id}/approve`, { round: again.roundId }, robin)).status, 401);
  assert.equal((await portal()).signoffs.find((x: any) => x.id === onLink.id).status, "pending");
  robin = await signIn("Robin", "new-pin-2468");
  // the link turned off: nothing goes in
  ok(await owner.put(OWNER + "/share", { enabled: false }));
  assert.equal((await postForm(`${page()}/signoffs/${onLink.id}/approve`, { round: again.roundId }, robin)).status, 410);
  ok(await owner.put(OWNER + "/share", { enabled: true }));
  // (turning it on again makes a new link)
  token = (await collab()).share.token;
  robin = await signIn("Robin", "new-pin-2468");

  // archive hides it from the link; remove keeps its decision and task
  ok(await owner.patch(OWNER + "/signoffs/" + milestone.id, { action: "archive" }));
  assert.ok(!(await getPage(page())).html.includes("Brand kit"));
  assert.equal((await postForm(`${page()}/signoffs/${milestone.id}/approve`, { round: milestone.roundId }, robin)).status, 404);
  ok(await owner.del(OWNER + "/signoffs/" + onBuild.id));
  assert.ok((await collab()).decisions.some((d: any) => d.id === row.decisionId));
  // the part switched off: 404 for its forms
  ok(await owner.put(OWNER + "/share", { enabled: true, showSignoffs: false }));
  assert.equal((await postForm(`${page()}/signoffs/${onLink.id}/approve`, { round: again.roundId }, robin)).status, 404);
  assert.ok(!(await getPage(page(), robin)).html.includes('id="signoff"'));
  ok(await owner.put(OWNER + "/share", { enabled: true, showSignoffs: true }));
});

test("the share page stays script-free under its own policy, with the portal on it", async () => {
  const res = await getPage(page(), robin);
  assert.equal(res.status, 200);
  assert.ok(!/<script/i.test(res.html));
  assert.ok(!/\son[a-z]+=/i.test(res.html.replace(/<style>[\s\S]*?<\/style>/, "")), "no inline handlers");
  assert.ok(!/ style="/.test(res.html), "no inline styles");
  const csp = res.headers.get("content-security-policy") ?? "";
  // (media-src 'self': the page plays the voice notes a visitor signed in with the PIN may hear, Share Portal Phase 2 review round 1)
  assert.match(csp, /^default-src 'none'; style-src 'sha256-[^']+'; img-src 'self'; font-src 'self'; media-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'$/);
  assert.match(res.html, /class="pill-link" href="#waiting">Waiting on you/);
});

test("rows that don't hold up are passed over, never shown, and never break the project or another one", async () => {
  const file = join(box.dir, "data", "project-collab.json");
  const store = JSON.parse(readFileSync(file, "utf8"));
  const scope = store.scopes.find((s: any) => s.share?.token === token);
  scope.waiting.push(null, 7, "x", { id: "not-a-uuid", title: "Bad", kind: "answer", status: "waiting", createdAt: "2026-12-01T00:00:00Z" },
    { id: "11111111-1111-4111-8111-111111111111", title: "Odd kind", kind: "photo", status: "waiting", createdAt: "2026-12-01T00:00:00Z" },
    { id: "22222222-2222-4222-8222-222222222222", title: "Good old one", kind: "answer", status: "waiting", createdAt: "2026-12-01T00:00:00Z", files: ["../x", "ok.png"], suggested: false },
    // no `suggested` stored at all: kept a suggestion, the owner's alone (fails closed)
    { id: "44444444-4444-4444-8444-444444444444", title: "Flag gone missing", kind: "answer", status: "waiting", createdAt: "2026-12-01T00:00:00Z" });
  scope.signoffs.push({ id: "33333333-3333-4333-8333-333333333333", title: "Approved by nobody", targetType: "milestone", status: "approved", createdAt: "2026-12-01T00:00:00Z" }, []);
  scope.stage = { stage: "orbit" };
  store.scopes.push({ path: join(box.dir, "Projects", "Beta"), links: [], tasks: [], bridgeKeys: [], share: null, decisions: [], comments: [], activity: [], previews: [], waiting: "nope", signoffs: { a: 1 } });
  writeFileSync(file, JSON.stringify(store));
  const p = await portal();
  assert.equal(p.stage, null);
  assert.ok(p.waiting.some((w: any) => w.title === "Good old one" && w.files.join() === "ok.png"));
  assert.ok(!p.waiting.some((w: any) => ["Bad", "Odd kind"].includes(w.title)));
  assert.equal(p.waiting.find((w: any) => w.title === "Flag gone missing")?.suggested, true, "a row with no flag is a suggestion");
  assert.ok(!p.signoffs.some((x: any) => x.title === "Approved by nobody"));
  ok(await owner.get("/os/api/projects/beta/collab"));
  const html = (await getPage(page())).html;
  assert.match(html, /Good old one/);
  assert.ok(!html.includes("Approved by nobody"));
  assert.ok(!html.includes("Flag gone missing"), "never shown to the client");
  assert.ok(!(await getPage(page(), robin)).html.includes("Flag gone missing"));
  // and changes still go in beside them
  ok(await owner.post(OWNER + "/waiting", { title: "One more" }));
  ok(await owner.patch(OWNER + "/waiting/22222222-2222-4222-8222-222222222222", { action: "done" }));
  ok(await owner.put(OWNER + "/portal/stage", { stage: "review", line: "Your look at the site" }));
  // every save writes the flag out: an owner's item says false, and showing a suggestion sets false (never drops it)
  const saved = () => JSON.parse(readFileSync(file, "utf8")).scopes.find((s: any) => s.share?.token === token).waiting;
  const mine = saved().find((w: any) => w?.title === "One more");
  assert.equal(mine.suggested, false);
  assert.equal(saved().find((w: any) => w?.title === "Good old one").suggested, false, "kept false through Done");
  ok(await owner.patch(OWNER + "/waiting/44444444-4444-4444-8444-444444444444", { action: "show" }));
  assert.equal(saved().find((w: any) => w?.title === "Flag gone missing").suggested, false);
  assert.match((await getPage(page())).html, /Flag gone missing/);
  ok(await owner.del(OWNER + "/waiting/44444444-4444-4444-8444-444444444444"));
});

test("the handoff carries the portal for the owner and the crew, never for a project key", async () => {
  const mine = ok(await owner.get(OWNER + "/handoff"));
  assert.equal(mine.handoff.portal.stage.stage, "review");
  assert.match(mine.markdown, /## Progress\n> Owner[^\n]*\n> Review \(Plan → Design → Build → Review → Live\)\n> Your look at the site/);
  assert.match(mine.markdown, /## Waiting on the Client/);
  assert.match(mine.markdown, /## Sign-offs\n> Owner[^\n]*\n> Home page v2\n> <https:\/\/example\.test\/home-v2>\n> Waiting on the client/);
  const crew = ok(await call("GET", AGENT + "/handoff", { key: AGENT_KEY }));
  assert.ok(crew.handoff.portal);
  const { key } = ok(await owner.post(OWNER + "/bridge-keys", { label: "Kira", role: "collaborator" }));
  const theirs = ok(await call("GET", "/os/api/bridge/v1/handoff", { key }));
  assert.equal(theirs.handoff.portal, undefined);
  assert.ok(!theirs.markdown.includes("Waiting on the Client"));
});

test("before signing in, the page carries none of what the client sent: answers, files, names, notes, a build's fingerprint", async () => {
  ok(await owner.put(OWNER + "/share", { enabled: true, showTasks: true, showDecisions: true, showComments: true, showFiles: true }));
  const sent = ["10 to 6 after all", "Coming in a sec", "label (2).png", "logo.svg", "Robin (name typed", "The header is too bright on phones.", "Opens fine on my Pixel.", APK_SHA];
  const locked = (await getPage(page())).html;
  for (const words of sent) assert.ok(!locked.includes(words), `locked page: ${words}`);
  const robinAt = locked.search(/\bRobin\b/);
  assert.ok(robinAt < 0, `no typed name anywhere: …${locked.slice(Math.max(0, robinAt - 300), robinAt + 100)}…`);
  // what was asked, and the headings a sign-off left in Tasks and Decisions, stay
  for (const words of ["Confirm the business hours", "Changes requested: Home page v2", "Approved: Shop app Android Build 12"]) assert.ok(locked.includes(words), words);
  // signed in, it's all there
  const open = (await getPage(page(), robin)).html;
  for (const words of ["10 to 6 after all", "label (2).png", "logo.svg", "The header is too bright on phones.", "Robin (name typed"]) assert.ok(open.includes(words), `signed in: ${words}`);
  // a decision a client's approval made names them as a typed name, never as a checked person
  assert.match(open, /Decided by Robin \(name typed on the share page\) · /);
  assert.ok(!/Decided by Robin · /.test(open));

  // a page drawn for a refused form, signed out
  const any = (await portal()).waiting.find((w: any) => w.status === "waiting");
  const refused = await postForm(`${page()}/waiting/${any.id}/answer`, { round: any.roundId, answer: "x" });
  assert.equal(refused.status, 401);
  for (const words of sent) assert.ok(!refused.html.includes(words), `error page: ${words}`);
  // the owner's static export is for people outside the link: the same
  const exported = JSON.stringify(ok(await owner.get(OWNER + "/share-bundle")));
  for (const words of sent) assert.ok(!exported.includes(words), `export: ${words}`);
  // the Inbox's own files open only for someone signed in on the link
  const enc = encodeURIComponent("Shared/Inbox/label (2).png");
  for (const kind of ["files", "view", "raw", "preview"]) {
    const r = await getPage(`${page()}/${kind}/${enc}`);
    assert.equal(r.status, 404, kind);
    assert.ok(!r.html.includes("label (2).png"), kind);
  }
  assert.equal((await getPage(`${page()}/files/${enc}`, robin)).status, 200);
});

test("an agent's suggestion stays the owner's until shown: no activity, ping or handoff anyone else reads names it", async () => {
  const hidden = ok(await call("POST", AGENT + "/waiting", { key: AGENT_KEY, body: { title: "Quietly ask about the invoice dispute" } }));
  assert.equal(hidden.suggested, true);
  assert.ok((await collab()).activity.some((e: any) => e.text.includes("invoice dispute")), "the owner sees it");
  const { key } = ok(await owner.post(OWNER + "/bridge-keys", { label: "Sam", role: "collaborator" }));
  for (const path of ["handoff", "activity", "pings", "project"]) {
    const r = await call("GET", "/os/api/bridge/v1/" + path, { key });
    assert.equal(r.status, 200, path);
    assert.ok(!JSON.stringify(r.data).includes("invoice dispute"), `bridge ${path}`);
  }
  assert.ok(!JSON.stringify(ok(await call("GET", AGENT + "/activity", { key: AGENT_KEY }))).includes("invoice dispute"), "the crew's activity");
  assert.ok(!(await getPage(page(), robin)).html.includes("invoice dispute"));
  const notices = ok(await owner.get("/os/api/notify?limit=200")).items.filter((n: any) => /invoice dispute/.test(`${n.title} ${n.body}`));
  assert.ok(notices.every((n: any) => n.owner !== false), "only the owner is told");

  // a stored flag that isn't plainly false keeps a row hidden (fail closed)
  const file = join(box.dir, "data", "project-collab.json");
  const edit = (value: unknown) => {
    const store = JSON.parse(readFileSync(file, "utf8"));
    const row = store.scopes.find((s: any) => s.share?.token === token).waiting.find((w: any) => w.id === hidden.id);
    if (value === undefined) delete row.suggested; else row.suggested = value;
    writeFileSync(file, JSON.stringify(store));
  };
  for (const value of [undefined, "no", 0, null, "false", {}]) {
    edit(value);
    assert.ok(!(await getPage(page(), robin)).html.includes("invoice dispute"), JSON.stringify(value));
  }
  edit(false);
  assert.ok((await getPage(page(), robin)).html.includes("invoice dispute"), "plainly false: shown");
  edit(true);
  ok(await owner.patch(OWNER + "/waiting/" + hidden.id, { action: "show" }));
  assert.ok((await getPage(page(), robin)).html.includes("invoice dispute"));
  ok(await owner.del(OWNER + "/waiting/" + hidden.id));
});

test("a form held mid-way is checked again when it arrives: the item closed or asked again, a PIN changed, the link off, the part hidden, what's up for sign-off changed, a save that fails", async () => {
  const item = ok(await owner.post(OWNER + "/waiting", { title: "Send the menu photo", kind: "either" }));
  const filePath = () => `${page()}/waiting/${item.id}/file`;
  const names = () => readdirSync(inbox()).filter((n) => !n.startsWith(".")).sort();
  const was = names();
  /** An upload whose first 64 KB are in (its temp file made), held while `meanwhile` runs, then finished. */
  const held = async (path: () => string, round: string, name: string, meanwhile: () => Promise<void>) => {
    const m = multipart({ round }, name);
    const slow = slowPost(path(), robin, m.type, Buffer.concat([m.head, Buffer.alloc(64 * 1024, 1)]));
    await until(() => temps().length > 0, "the upload's temp file");
    await meanwhile();
    const r = await slow.finish(Buffer.concat([Buffer.alloc(1024, 2), m.tail]));
    await until(() => temps().length === 0, "the temp file to go");
    return r;
  };
  /** A typed form held the same way: its head and first piece sent, then held until the server says it has looked at the
   *  link and the visitor and started reading the body (formsStarted), then `meanwhile`, then the rest. */
  const heldForm = async (path: string, fields: string, meanwhile: () => Promise<void>) => {
    const seen = formsStarted();
    const slow = slowPost(path, robin, "application/x-www-form-urlencoded", fields.slice(0, 20));
    await until(() => formsStarted() > seen, "the server to start reading the form");
    await meanwhile();
    return slow.finish(fields.slice(20));
  };

  // the owner marks it done meanwhile
  let r = await held(filePath, item.roundId, "menu.jpg", async () => { ok(await owner.patch(OWNER + "/waiting/" + item.id, { action: "done" })); });
  assert.equal(r.status, 409);
  assert.match(r.html, /closed while you were writing/);
  assert.deepEqual(names(), was);
  // asked again meanwhile (a new round): the form was for the earlier one
  ok(await owner.patch(OWNER + "/waiting/" + item.id, { action: "reopen" }));
  let round = await waitRound(item.id);
  assert.equal((await postForm(`${page()}/waiting/${item.id}/answer`, { round, answer: "Photo coming" }, robin)).status, 303);
  r = await held(filePath, round, "menu.jpg", async () => { ok(await owner.patch(OWNER + "/waiting/" + item.id, { action: "reopen" })); });
  assert.equal(r.status, 409);
  assert.match(r.html, /This request was updated — reload the page to see the latest version\./);
  assert.deepEqual(names(), was);
  round = await waitRound(item.id);
  // the PIN changed meanwhile
  r = await held(filePath, round, "menu.jpg", async () => { ok(await owner.put(OWNER + "/share", { enabled: true, pin: "third-pin-1357" })); });
  assert.equal(r.status, 401);
  assert.deepEqual(names(), was);
  robin = await signIn("Robin", "third-pin-1357");
  // the link turned off meanwhile
  r = await held(filePath, round, "menu.jpg", async () => { ok(await owner.put(OWNER + "/share", { enabled: false })); });
  assert.equal(r.status, 410);
  assert.deepEqual(names(), was);
  ok(await owner.put(OWNER + "/share", { enabled: true }));
  token = (await collab()).share.token;
  robin = await signIn("Robin", "third-pin-1357");
  // the part hidden meanwhile (a typed answer)
  const typed = ok(await owner.post(OWNER + "/waiting", { title: "Which day suits you?" }));
  let answer = `round=${typed.roundId}&answer=${encodeURIComponent("Tuesday works for us")}`;
  r = await heldForm(`${page()}/waiting/${typed.id}/answer`, answer, async () => { ok(await owner.put(OWNER + "/share", { enabled: true, showWaiting: false })); });
  assert.equal(r.status, 404);
  ok(await owner.put(OWNER + "/share", { enabled: true, showWaiting: true }));
  // closed and asked again meanwhile (a typed answer): the round moved on
  r = await heldForm(`${page()}/waiting/${typed.id}/answer`, answer, async () => {
    ok(await owner.patch(OWNER + "/waiting/" + typed.id, { action: "done" }));
    ok(await owner.patch(OWNER + "/waiting/" + typed.id, { action: "reopen" }));
  });
  assert.equal(r.status, 409);
  assert.equal((await portal()).waiting.find((w: any) => w.id === typed.id).answer, "");
  answer = `round=${await waitRound(typed.id)}&answer=${encodeURIComponent("Tuesday works for us")}`;
  assert.equal((await heldForm(`${page()}/waiting/${typed.id}/answer`, answer, async () => {})).status, 303);

  // a build's sign-off: the build taken off the link meanwhile; back on (the same file), it can be answered again
  const buildId = (await collab()).signoffTargets.builds.find((b: any) => b.label === "1.0 (Build 12)").id;
  const onBuild = ok(await owner.post(OWNER + "/signoffs", { targetType: "build", targetId: buildId, title: "Build 12 again" }));
  const approve = `${page()}/signoffs/${onBuild.id}/approve`;
  r = await heldForm(approve, `round=${onBuild.roundId}&note=${encodeURIComponent("Looks right")}`, async () => { ok(await owner.patch(OWNER + "/builds/" + buildId, { shared: false })); });
  assert.equal(r.status, 409);
  assert.match(r.html, /This app build was replaced or taken off the link since it was sent for sign-off/);
  const row = rowOf((await getPage(page(), robin)).html, `signoff-${onBuild.id}`);
  assert.match(row, /This changed since it was sent for sign-off, or isn’t on this link right now\./);
  assert.ok(!row.includes("<form"), "nothing to press while it doesn't hold");
  assert.equal((await portal()).signoffs.find((s: any) => s.id === onBuild.id).status, "pending");
  ok(await owner.patch(OWNER + "/builds/" + buildId, { shared: true }));
  assert.equal((await postForm(approve, { round: onBuild.roundId, note: "Looks right" }, robin)).status, 303);
  // the build's file replaced and taken again meanwhile: a new fingerprint is not what was asked about
  const again = ok(await owner.patch(OWNER + "/signoffs/" + onBuild.id, { action: "rerequest" }));
  r = await heldForm(approve, `round=${again.roundId}&note=ok`, async () => {
    writeFileSync(join(alpha, "Builds", "shop-12.apk"), Buffer.concat([APK, Buffer.from("rebuilt")]));
    ok(await owner.patch(OWNER + "/builds/" + buildId, { refresh: true }));
  });
  assert.equal(r.status, 409);
  assert.equal((await portal()).signoffs.find((s: any) => s.id === onBuild.id).status, "pending");
  writeFileSync(join(alpha, "Builds", "shop-12.apk"), APK);
  ok(await owner.patch(OWNER + "/builds/" + buildId, { refresh: true }));

  // a site's sign-off: its files changed meanwhile
  mkdirSync(join(alpha, "Web", "promo"), { recursive: true });
  writeFileSync(join(alpha, "Web", "promo", "index.html"), "<h1>Promo</h1>");
  const onSite = ok(await owner.post(OWNER + "/signoffs", { targetType: "site", targetId: "promo" }));
  assert.match(onSite.targetVersion, /^Files as of /);
  r = await heldForm(`${page()}/signoffs/${onSite.id}/approve`, `round=${onSite.roundId}&note=ok`, async () => {
    writeFileSync(join(alpha, "Web", "promo", "index.html"), "<h1>Promo, changed</h1>");
  });
  assert.equal(r.status, 409);
  assert.match(r.html, /This site’s files changed since it was sent for sign-off/);

  // the save fails after the file is in: nothing is left behind, under its own name or a temp one
  const data = join(box.dir, "data"), mode = statSync(data).mode & 0o777;
  try {
    r = await held(filePath, await waitRound(item.id), "menu.jpg", async () => { chmodSync(data, 0o500); });
  } finally { chmodSync(data, mode); }
  assert.equal(r.status, 500);
  assert.deepEqual(names(), was, "no file without its record");
  assert.ok(!(await portal()).waiting.find((w: any) => w.id === item.id).files.length);
  // and with the save working, the same upload goes in
  r = await held(filePath, await waitRound(item.id), "menu.jpg", async () => {});
  assert.equal(r.status, 303, r.html.slice(0, 300));
  assert.ok(names().includes("menu.jpg"));
});

test("what can go into Shared/Inbox: no app files, no private kinds, never over or through a link, within the Inbox's room; a file too big is refused cleanly", async () => {
  const names = () => readdirSync(inbox()).filter((n) => !n.startsWith("."));
  const item = ok(await owner.post(OWNER + "/waiting", { title: "Send the brochure", kind: "file" }));
  const rf = { round: item.roundId };
  const send = (name: string, data = "x") => postFile(`${page()}/waiting/${item.id}/file`, name, data, robin, rf);
  const general = (name: string, data = "x") => postFile(`${page()}/upload`, name, data, robin);
  for (const name of ["app.apk", "App.APKS", "bundle.xapk"]) {
    for (const r of [await send(name), await general(name)]) {
      assert.equal(r.status, 400, name);
      assert.match(r.html, /Android app files can’t be sent here/);
    }
  }
  for (const name of ["server.pem", "vault.kdbx", "notes.sqlite"]) {
    for (const r of [await send(name), await general(name)]) {
      assert.equal(r.status, 400, name);
      assert.match(r.html, /looks like a key, a login or a database/);
    }
  }
  await until(() => temps().length === 0, "the temp files to go");

  // a name taken by a link, or by a second name of another file: the next free name; what it leads to is never touched
  writeFileSync(join(alpha, "Chats", "secret.txt"), "private");
  symlinkSync(join(alpha, "Chats", "secret.txt"), join(inbox(), "brochure.pdf"));
  assert.equal((await send("brochure.pdf", "brochure one")).status, 303);
  assert.equal(readFileSync(join(alpha, "Chats", "secret.txt"), "utf8"), "private");
  assert.equal(readFileSync(join(inbox(), "brochure (2).pdf"), "utf8"), "brochure one");
  writeFileSync(join(alpha, "Docs", "plan.txt"), "the plan");
  linkSync(join(alpha, "Docs", "plan.txt"), join(inbox(), "plan.txt"));
  assert.equal((await general("plan.txt", "theirs")).status, 303);
  assert.equal(readFileSync(join(alpha, "Docs", "plan.txt"), "utf8"), "the plan");
  assert.equal(readFileSync(join(inbox(), "plan (2).txt"), "utf8"), "theirs");
  // a private kind put in the Inbox by hand is never listed or opened from the link
  writeFileSync(join(inbox(), "keys.pem"), "-----BEGIN");
  assert.ok(!(await getPage(page(), robin)).html.includes("keys.pem"));
  assert.equal((await getPage(`${page()}/files/${encodeURIComponent("Shared/Inbox/keys.pem")}`, robin)).status, 404);
  for (const name of ["keys.pem", "brochure.pdf", "plan.txt"]) rmSync(join(inbox(), name));

  // the Inbox swapped for a link to somewhere else: nothing goes in
  const real = join(alpha, "Shared", "Inbox-real");
  rmSync(real, { recursive: true, force: true });
  renameSync(inbox(), real);
  mkdirSync(join(alpha, "Docs", "elsewhere"), { recursive: true });
  symlinkSync(join(alpha, "Docs", "elsewhere"), inbox());
  try {
    for (const r of [await send("through.txt"), await general("through.txt")]) assert.equal(r.status, 409);
    assert.deepEqual(readdirSync(join(alpha, "Docs", "elsewhere")), []);
  } finally { rmSync(inbox()); renameSync(real, inbox()); }

  // a full Inbox: 200 files, or 250 MB, on either way in
  const filler: string[] = [];
  for (let i = names().length; i < 200; i++) { const f = join(inbox(), `fill-${i}.txt`); writeFileSync(f, ""); filler.push(f); }
  for (const r of [await send("one-more.txt"), await general("one-more.txt")]) {
    assert.equal(r.status, 409);
    assert.match(r.html, /This project’s Inbox is full/);
  }
  for (const f of filler) rmSync(f);
  const big = join(inbox(), "big.bin");
  writeFileSync(big, "");
  truncateSync(big, 250 * 1024 * 1024);
  for (const r of [await send("one-more.txt"), await general("one-more.txt")]) assert.equal(r.status, 409);
  rmSync(big);
  assert.equal((await send("one-more.txt")).status, 303);

  // too big, sent with no length (chunked): one whole 413 page, never a reset, and no temp file left
  const m = multipart(rf, "huge.bin");
  const url = new URL(box.base + `${page()}/upload`);
  const tooBig = await new Promise<{ status: number; html: string; reset: boolean }>((resolve) => {
    let answered = false, status = 0, html = "";
    const req = request({ host: url.hostname, port: url.port, path: url.pathname, method: "POST",
      headers: { "content-type": m.type, cookie: robin, "sec-fetch-site": "same-origin", "transfer-encoding": "chunked" } }, (res) => {
      answered = true; status = res.statusCode ?? 0;
      res.setEncoding("utf8");
      res.on("data", (c) => { html += c; });
      res.on("end", () => { req.destroy(); resolve({ status, html, reset: false }); });
      res.on("error", () => resolve({ status, html, reset: true }));
    });
    req.on("error", () => { if (!answered) resolve({ status, html, reset: true }); });
    req.write(m.head);
    const chunk = Buffer.alloc(256 * 1024, 3);
    let sent = 0;
    const pump = () => {
      while (!answered && sent < 40 * 1024 * 1024) { sent += chunk.length; if (!req.write(chunk)) { req.once("drain", pump); return; } }
      if (!answered) req.end(m.tail);
    };
    pump();
  });
  assert.equal(tooBig.reset, false, "the answer arrived whole");
  assert.equal(tooBig.status, 413);
  assert.match(tooBig.html, /Files can be up to 25 MB/);
  await until(() => temps().length === 0, "the temp file to go");
  assert.ok(!names().includes("huge.bin"));
});

test("past the link's pings this hour, answers still go in, and the rest is one notice for the owner", async () => {
  const items = [];
  for (let i = 1; i <= 22; i++) items.push(ok(await owner.post(OWNER + "/waiting", { title: `Question ${i}` })));
  for (const w of items) assert.equal((await postForm(`${page()}/waiting/${w.id}/answer`, { round: w.roundId, answer: `Answer to ${w.title}` }, robin)).status, 303, w.title);
  const state = await collab();
  for (const w of items) assert.equal(state.portal.waiting.find((x: any) => x.id === w.id).status, "answered");
  assert.ok(state.pings.filter((x: any) => x.via === "link").length <= 20, "the link's pings stay within the hour's");
  const more = ok(await owner.get("/os/api/notify?limit=200")).items.filter((n: any) => n.title === "More updates on Alpha Build");
  assert.equal(more.length, 1, "one notice gathers the rest");
  // the replies past the budget aren't major drops (a connected OS raises nothing of its own for them)
  const lines = JSON.parse(readFileSync(join(box.dir, "data", "project-collab.json"), "utf8")).scopes.find((s: any) => s.share?.token === token).activity;
  const lineFor = (title: string) => lines.find((e: any) => e.text?.endsWith(`answered “${title}”`));
  assert.equal(lineFor("Question 1")?.kind, "ping");
  for (const title of ["Question 21", "Question 22"]) {
    assert.ok(lineFor(title), title);
    assert.notEqual(lineFor(title).kind, "major", title);
  }
  // the digest is one notice for the whole hour, not ten minutes: half an hour on, the next one past the budget joins it
  const db = new DatabaseSync(join(box.dir, "data", "notify.sqlite"));
  try {
    db.exec("pragma busy_timeout = 5000");
    db.prepare("update notifications set created_at = ? where title = ?").run(new Date(Date.now() - 30 * 60_000).toISOString(), "More updates on Alpha Build");
  } finally { db.close(); }
  const late = ok(await owner.post(OWNER + "/waiting", { title: "Question 23" }));
  assert.equal((await postForm(`${page()}/waiting/${late.id}/answer`, { round: late.roundId, answer: "Late" }, robin)).status, 303);
  const stillOne = ok(await owner.get("/os/api/notify?limit=200")).items.filter((n: any) => n.title === "More updates on Alpha Build");
  assert.equal(stillOne.length, 1, "still one notice within the hour");
});

test("a long pinned link is kept whole for the owner; the share page links it only while it's pinned and links show", async () => {
  const long = "https://example.test/spec?q=" + "a".repeat(1990);
  assert.ok(long.length <= 2048);
  const link = ok(await owner.post(OWNER + "/links", { title: "Full spec", url: long }));
  const so = ok(await owner.post(OWNER + "/signoffs", { targetType: "link", targetId: link.id }));
  assert.equal((await portal()).signoffs.find((x: any) => x.id === so.id).targetVersion, long, "the owner's record keeps all of it");
  assert.ok(part((await getPage(page(), robin)).html, `signoff-${so.id}`).includes(`href="${long}"`));
  // links hidden on the link: the sign-off stays, its address doesn't
  ok(await owner.put(OWNER + "/share", { enabled: true, showLinks: false }));
  assert.ok(!(await getPage(page(), robin)).html.includes("a".repeat(200)));
  ok(await owner.put(OWNER + "/share", { enabled: true, showLinks: true }));
  // the link taken off the project: the address goes, the sign-off says it changed and takes no answer
  ok(await owner.del(OWNER + "/links/" + link.id));
  const html = (await getPage(page(), robin)).html, row = rowOf(html, `signoff-${so.id}`);
  assert.ok(!html.includes("a".repeat(200)));
  assert.match(row, /This changed since it was sent for sign-off/);
  assert.ok(!row.includes("<form"));
  const refused = await postForm(`${page()}/signoffs/${so.id}/approve`, { round: so.roundId }, robin);
  assert.equal(refused.status, 409);
  assert.match(refused.html, /This link was changed or removed since it was sent for sign-off/);
  assert.equal((await portal()).signoffs.find((x: any) => x.id === so.id).status, "pending");
});

test("after a restart: rounds and what each sign-off was on are as they were, answers still go in, and a stray temp file is cleared", async () => {
  const item = ok(await owner.post(OWNER + "/waiting", { title: "After the restart" }));
  const buildId = (await collab()).signoffTargets.builds.find((b: any) => b.label === "1.0 (Build 12)").id;
  const so = ok(await owner.post(OWNER + "/signoffs", { targetType: "build", targetId: buildId, title: "Build 12, after the restart" }));
  const before = await portal();
  const stray = join(inbox(), ".bwos-upload-11111111-1111-4111-8111-111111111111.part");
  writeFileSync(stray, "half a file");
  const old = new Date(Date.now() - 60 * 60_000);
  utimesSync(stray, old, old);
  await stop(srv);
  srv = await start(box, serverEnv());
  const after = await portal();
  assert.deepEqual(after.waiting.map((w: any) => [w.id, w.roundId]), before.waiting.map((w: any) => [w.id, w.roundId]));
  assert.deepEqual(after.signoffs.map((s: any) => [s.id, s.roundId, s.targetVersion]), before.signoffs.map((s: any) => [s.id, s.roundId, s.targetVersion]));
  await until(() => !existsSync(stray), "the stray temp file to be cleared");
  assert.equal((await postForm(`${page()}/waiting/${item.id}/answer`, { round: item.roundId, answer: "Still here" }, robin)).status, 303);
  assert.equal((await postForm(`${page()}/signoffs/${so.id}/approve`, { round: so.roundId }, robin)).status, 303);
  assert.equal((await portal()).signoffs.find((s: any) => s.id === so.id).status, "approved");
});

test("a build's sign-off holds only while the private copy the link hands out is on disk and is that very file", async () => {
  const buildId = (await collab()).signoffTargets.builds.find((b: any) => b.label === "1.0 (Build 12)").id;
  ok(await owner.patch(OWNER + "/builds/" + buildId, { shared: true }));
  const copies = join(box.dir, "data", "project-builds-shared");
  const copy = () => {
    const found = readdirSync(copies).filter((n) => /^[0-9a-f-]{36}\.apk$/.test(n));
    assert.equal(found.length, 1, "one private copy");
    return join(copies, found[0]);
  };
  const so = ok(await owner.post(OWNER + "/signoffs", { targetType: "build", targetId: buildId, title: "Build 12, the copy" }));
  const approve = `${page()}/signoffs/${so.id}/approve`;
  const holds = async () => {
    const row = rowOf((await getPage(page(), robin)).html, `signoff-${so.id}`);
    return { form: row.includes(`action="${approve}"`), changed: /This changed since it was sent for sign-off/.test(row) };
  };
  assert.deepEqual(await holds(), { form: true, changed: false });

  // the copy altered on disk (same size, other bytes): no buttons, and an answer is refused
  const path = copy(), bytes = readFileSync(path);
  const altered = Buffer.from(bytes);
  altered[altered.length - 1] ^= 0xff;
  chmodSync(path, 0o600);
  writeFileSync(path, altered);
  assert.deepEqual(await holds(), { form: false, changed: true });
  let r = await postForm(approve, { round: so.roundId }, robin);
  assert.equal(r.status, 409);
  assert.match(r.html, /This app build was replaced or taken off the link since it was sent for sign-off/);
  assert.equal((await portal()).signoffs.find((s: any) => s.id === so.id).status, "pending");

  // its own bytes back: it holds again (read again, since the file changed)
  writeFileSync(path, bytes);
  assert.deepEqual(await holds(), { form: true, changed: false });

  // the copy gone from disk: the same
  rmSync(path);
  assert.deepEqual(await holds(), { form: false, changed: true });
  r = await postForm(approve, { round: so.roundId }, robin);
  assert.equal(r.status, 409);
  assert.equal((await portal()).signoffs.find((s: any) => s.id === so.id).status, "pending");

  // shared again (a fresh copy of the same file): it holds, and the answer goes in
  ok(await owner.patch(OWNER + "/builds/" + buildId, { shared: false }));
  ok(await owner.patch(OWNER + "/builds/" + buildId, { shared: true }));
  assert.deepEqual(await holds(), { form: true, changed: false });
  assert.equal((await postForm(approve, { round: so.roundId }, robin)).status, 303);
});

test("a site's sign-off is held to its files' bytes, and a site past what can be read whole has no sign-off (fails closed)", async () => {
  const site = join(alpha, "Web", "launch");
  mkdirSync(site, { recursive: true });
  writeFileSync(join(site, "index.html"), "<h1>AAAA</h1>");
  writeFileSync(join(site, "style.css"), "h1{color:red}");
  utimesSync(join(site, "style.css"), 1_700_000_000, 1_700_000_000);
  const so = ok(await owner.post(OWNER + "/signoffs", { targetType: "site", targetId: "launch" }));
  const approve = `${page()}/signoffs/${so.id}/approve`;
  const row = async () => rowOf((await getPage(page(), robin)).html, `signoff-${so.id}`);
  assert.ok((await row()).includes(`action="${approve}"`));

  // the same size and the same modified time, other bytes: still another revision
  const css = join(site, "style.css"), was = statSync(css);
  writeFileSync(css, "h1{color:tan}");
  utimesSync(css, 1_700_000_000, 1_700_000_000);
  assert.equal(statSync(css).size, was.size);
  assert.equal(statSync(css).mtimeMs, was.mtimeMs);
  assert.match(await row(), /This changed since it was sent for sign-off/);
  let r = await postForm(approve, { round: so.roundId }, robin);
  assert.equal(r.status, 409);
  assert.match(r.html, /This site’s files changed since it was sent for sign-off/);
  // put back as it was: it holds again
  writeFileSync(css, "h1{color:red}");
  assert.ok((await row()).includes(`action="${approve}"`));

  // folders deeper than the sign-off reads: no revision at all, never one of the part it read
  let deep = site;
  for (let i = 0; i < 18; i++) deep = join(deep, `d${i}`);
  mkdirSync(deep, { recursive: true });
  writeFileSync(join(deep, "x.txt"), "deep");
  assert.match(await row(), /This changed since it was sent for sign-off/);
  r = await postForm(approve, { round: so.roundId }, robin);
  assert.equal(r.status, 409);
  const refused = await owner.post(OWNER + "/signoffs", { targetType: "site", targetId: "launch" });
  assert.equal(refused.status, 409);
  assert.match(JSON.stringify(refused.data), /too large to sign off as a whole/);
  rmSync(join(site, "d0"), { recursive: true });
  assert.ok((await row()).includes(`action="${approve}"`), "back within what's read: it holds");
  assert.equal((await postForm(approve, { round: so.roundId }, robin)).status, 303);
});

test("an Android app file already sitting in Shared/Inbox is never listed or sent from the link", async () => {
  ok(await owner.put(OWNER + "/share", { enabled: true, showFiles: true }));
  mkdirSync(inbox(), { recursive: true });
  for (const name of ["sideload.apk", "Bundle.APKS", "extra.xapk"]) writeFileSync(join(inbox(), name), APK);
  writeFileSync(join(inbox(), "notes.txt"), "fine");
  const html = (await getPage(page(), robin)).html;
  for (const name of ["sideload.apk", "Bundle.APKS", "extra.xapk"]) assert.ok(!html.includes(name), name);
  assert.ok(html.includes("notes.txt"), "the rest of the Inbox is listed");
  for (const name of ["sideload.apk", "Bundle.APKS", "extra.xapk"]) {
    const enc = encodeURIComponent(`Shared/Inbox/${name}`);
    for (const kind of ["files", "view", "raw", "preview"]) assert.equal((await getPage(`${page()}/${kind}/${enc}`, robin)).status, 404, `${kind} ${name}`);
  }
  assert.equal((await getPage(`${page()}/files/${encodeURIComponent("Shared/Inbox/notes.txt")}`, robin)).status, 200);
  for (const name of ["sideload.apk", "Bundle.APKS", "extra.xapk", "notes.txt"]) rmSync(join(inbox(), name));
});

test("a pinned link's length is held to 2,048 characters as it's kept, after the address is normalised", async () => {
  // short as typed, long once escaped: refused, never kept cut short
  const typed = "https://example.test/" + "é".repeat(700);
  assert.ok(typed.length <= 2048);
  assert.ok(new URL(typed).href.length > 2048);
  let r = await owner.post(OWNER + "/links", { title: "Too long once kept", url: typed });
  assert.equal(r.status, 400);
  assert.match(JSON.stringify(r.data), /That web address is too long/);
  r = await owner.post(OWNER + "/links", { title: "Too long as typed", url: "https://example.test/" + "a".repeat(2048) });
  assert.equal(r.status, 400);
  assert.ok(!(await collab()).links.some((l: any) => /^Too long/.test(l.title)));
  // up to the cap as kept: kept whole
  const fits = "https://example.test/" + "é".repeat(337);
  assert.ok(new URL(fits).href.length <= 2048);
  const link = ok(await owner.post(OWNER + "/links", { title: "Fits once kept", url: fits }));
  assert.equal(link.url, new URL(fits).href);
});

test("the Inbox moved while a file was arriving: nothing is given a name, in the folder it moved to or the new one", async () => {
  const item = ok(await owner.post(OWNER + "/waiting", { title: "Send the floor plan", kind: "file" }));
  const moved = join(alpha, "Shared", "Inbox-moved");
  rmSync(moved, { recursive: true, force: true });
  const named = (dir: string) => readdirSync(dir).filter((n) => !n.startsWith("."));
  const before = named(inbox());
  const m = multipart({ round: item.roundId }, "floor-plan.pdf");
  const slow = slowPost(`${page()}/waiting/${item.id}/file`, robin, m.type, Buffer.concat([m.head, Buffer.alloc(64 * 1024, 1)]));
  await until(() => temps().length > 0, "the upload's temp file");
  renameSync(inbox(), moved);
  mkdirSync(inbox());
  try {
    const r = await slow.finish(Buffer.concat([Buffer.alloc(1024, 2), m.tail]));
    assert.equal(r.status, 409);
    assert.match(r.html, /The Inbox folder moved while the file was arriving/);
    assert.deepEqual(named(moved), before, "nothing named in the folder it moved to");
    assert.deepEqual(named(inbox()), [], "nor in the new Inbox");
    await until(() => !readdirSync(moved).some((n) => n.startsWith(".bwos-upload-")), "its own temp file to go");
    assert.deepEqual((await portal()).waiting.find((w: any) => w.id === item.id).files, []);
  } finally {
    rmSync(inbox(), { recursive: true, force: true });
    renameSync(moved, inbox());
  }
});
