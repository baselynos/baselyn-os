import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { blocksOf, phone, type Phone } from "./phone-pages/demo.ts";
import { demo } from "./phone-pages/projects.ts";
import { python3 } from "../server/python3.ts";
import { siteFixture } from "./security-check/fixture.ts";

let os: Phone;
const root = "p/harbor-street-bakery", api = "/os/api/projects/harbor-street-bakery";
const page = (part = "", act?: NonNullable<Parameters<Phone["page"]>[1]>["act"]) => os.page("projects", { path: root + part, act });
before(async () => {
  os = await phone({ ...demo, env: () => ({ TZ: "UTC", BWOS_AGENT_KEYS: "juno:test-agent-for-project-doors", ...siteFixture }) });
  const folder = (await os.owner.get(api)).data.project.path;
  writeFileSync(join(folder, "Where we left off.md"), "# Where we left off\n\n## Now\nThe menu is ready.\n\n## Decided\nBlue.\n\n## Next\nPrint a proof.\n");
  mkdirSync(join(folder, "Builds"));
  writeFileSync(join(folder, "Builds", "harbor 1.apk"), "PK\x03\x04test build");
});
after(async () => { await os?.stop(); });

// (a note is written for agents too: bold names, links with a file's address, code marks. On the project's page only its words show)
test("the Now and Next lines are plain words, however the note is written", async () => {
  const file = join((await os.owner.get(api)).data.project.path, "Where we left off.md"), before = readFileSync(file, "utf8");
  try {
    writeFileSync(file, [
      "# Where we left off", "", "## Now",
      "- **Tablet check · December 13** Both links passed. [Pictures and checks](<Docs/2026-12-13 Tablet check/Links.md>).",
      "- **The menu is live** at https://harbor.example.", "",
      "## Next", "1. Print the proof from `~/Projects/clients/harbor/build notes/final-text.md`.", "2. [ ] Ask about ASK-51F402C6.", "",
    ].join("\n"));
    assert.deepEqual(blocksOf(await page(), "text").filter((t) => /^(Now|Next) ·/.test(t.text)).map((t) => t.text), [
      "Now · Tablet check · December 13 Both links passed. Pictures and checks. The menu is live at https://harbor.example.",
      "Next · Print the proof from final-text.md. Ask about the ask.",
    ]);
  } finally { writeFileSync(file, before); }
});

test("project doors, progress and the full running note", async () => {
  assert.equal((await os.owner.put(api + "/portal/stage", { stage: "build", line: "Working on the menu." })).status, 200);
  const home = await page();
  assert.deepEqual(home.blocks[0], { kind: "text", text: "Stage: Build (3 of 5) · Working on the menu." });
  const rows = blocksOf(home, "row");
  assert.deepEqual(rows.slice(0, 7).map((r) => r.title), ["Read the full note", "Tasks", "Checks", "Shelf", "Client Portal", "Log", "Activity"]);
  assert.deepEqual(blocksOf(home, "text").filter((t) => /^(Now|Next) ·/.test(t.text)).map((t) => t.text), ["Now · The menu is ready.", "Next · Print a proof."]);
  assert.match(blocksOf(await page("/left-off"), "text")[0].text, /## Decided\nBlue/);
  await os.feature("files", false);
  try {
    assert.doesNotMatch(JSON.stringify(await page()), /Print a proof/);
    await assert.rejects(page("/left-off"), (e: any) => e.kind === "off");
  } finally { await os.feature("files", true); }
  assert.equal((await page("/portal")).title, "Client Portal");
});

test("the Security Check: run it, read it, and make a fix a task", { skip: python3() ? false : "no Python 3 here" }, async () => {
  assert.ok(!blocksOf(await page(), "row").some((r) => r.title === "Security Check"), "off until the owner turns it on");
  await assert.rejects(page("/security"), (e: any) => e.kind === "off");
  await os.feature("securityCheck", true);
  try {
    assert.equal(blocksOf(await page(), "row").find((r) => r.title === "Security Check")?.sub, "Not run yet");
    await assert.rejects(page("/security", { id: "security_run", text: "192.168.50.4" }), (e: any) => /Type the website/.test(e.message));
    assert.match((await page("/security", { id: "security_run", text: "harborbakery.test" })).say!, /Checking now/);
    let read = await page("/security");
    for (let i = 0; i < 100 && !blocksOf(read, "row").length; i++) { await new Promise((r) => setTimeout(r, 50)); read = await page("/security"); }
    assert.equal(blocksOf(read, "row")[0].title, "71 of 100 · Needs work");
    const fix = blocksOf(read, "row").find((r) => r.id === "dmarc")!, make = fix.actions![0];
    assert.deepEqual([fix.title, make.label], ["Stop email from being faked", "Make a task"]);
    await assert.rejects(page("/security", { id: "security_task~older", row: "dmarc" }));
    const made = await page("/security", { id: make.id, row: "dmarc" });
    assert.equal(blocksOf(made, "row").find((r) => r.id === "dmarc")!.value, "In Tasks");
    assert.ok((await os.owner.get(api + "/collab")).data.tasks.some((t: any) => t.title === "Stop email from being faked"));
    assert.deepEqual(read.actions!.map((a) => a.label), ["Check again", "Check another website"]);
    const task = (await os.owner.get(api + "/collab")).data.tasks.find((t: any) => t.title === "Stop email from being faked");
    await os.owner.del(`${api}/tasks/${task.id}`);
  } finally { await os.feature("securityCheck", false); }
});

test("project tasks are the real tasks, ordered, claimable and tickable", async () => {
  const high = await os.owner.post(api + "/tasks", { title: "Print menu proof", priority: "high" });
  assert.equal(high.status, 200);
  const before = await page("/tasks");
  const add = before.actions!.find((a) => a.label === "Add a task")!;
  const added = await page("/tasks", { id: add.id, text: "Check the counter sign" });
  const [first, second] = blocksOf(added, "row");
  assert.deepEqual([first.title, second.title], ["Print menu proof", "Check the counter sign"]);
  const claimed = await page("/tasks", { id: "task_claim", row: first.id });
  assert.ok(blocksOf(claimed, "section").some((s) => s.label === "Claimed"));
  const done = await page("/tasks", { id: "task_tick", row: first.id, on: true });
  assert.deepEqual(blocksOf(done, "row").find((r) => r.id === first.id)?.lead, { act: "task_tick", check: true });
  assert.equal((await os.owner.get(api + "/collab")).data.tasks.find((t: any) => t.id === first.id).status, "done");
});

test("build check lists, instructions, results and notes", async () => {
  const draft = { id: "menu-check", project: "harbor-street-bakery", title: "Menu checks", items: [
    { id: "load", title: "Open the menu", doText: "Tap the menu link", seeText: "Menu opens", mustPass: true },
  ] };
  const made = await os.owner.raw("POST", "/os/api/agent/checks", draft, { authorization: "Bearer test-agent-for-project-doors" });
  assert.equal(made.status, 200);
  const row = blocksOf(await page("/checks"), "row")[0];
  assert.deepEqual(row.open, { path: root + "/checks/menu-check" });
  const detail = "/checks/menu-check";
  const check = blocksOf(await page(detail), "row")[0];
  assert.match(check.sub!, /Must pass.*Do · Tap the menu link.*See · Menu opens/s);
  await assert.rejects(page(detail, { id: "fail", row: "load" }));
  await page(detail, { id: "fail", row: "load", text: "It loaded the old menu." });
  assert.match(JSON.stringify(await page()), /Open the menu/);
  await page(detail, { id: "note", row: "load", text: "The new menu is ready to test." });
  const passed = await page(detail, { id: "pass", row: "load" });
  assert.match(blocksOf(passed, "row")[0].sub!, /new menu is ready/);
  assert.equal(blocksOf(passed, "row")[0].value, "Pass");
  await assert.rejects(os.page("projects", { path: "p/lantern/checks/menu-check" }));
});

test("shelf, log and activity reuse the desktop records", async () => {
  assert.equal((await os.owner.post(api + "/builds", { platform: "ios", label: "Menu 1", testflight: "https://testflight.apple.com/join/Ab12Cd" })).status, 200);
  assert.equal((await os.owner.post(api + "/posted", { what: "Menu preview", where: "website", url: "https://example.com/menu" })).status, 200);
  assert.equal((await page("/shelf")).title, "Shelf");
  const list = await page("/shelf/builds");
  assert.deepEqual(blocksOf(list, "section").map((s) => s.label), ["Latest", "New in Folder"]);
  assert.deepEqual(blocksOf(list, "card")[0].open, { url: "https://testflight.apple.com/join/Ab12Cd" });
  assert.deepEqual(blocksOf(await page("/shelf/posted"), "row")[0].open, { url: "https://example.com/menu" });

  const log = await page("/log");
  const id = (label: string) => log.actions!.find((a) => a.label === label)!.id;
  await page("/log", { id: id("Pin a link"), text: "https://example.com/menu" });
  await page("/log", { id: id("Add a decision"), text: "Use the blue menu" });
  assert.deepEqual(blocksOf(await page("/log"), "row").map((r) => r.title), ["example.com", "Use the blue menu"]);

  const activity = await page("/activity");
  assert.deepEqual(activity.tabs?.map((t) => t.label), ["All", "Pings", "Major"]);
  const ping = activity.actions![0];
  assert.equal(ping.owner, true);
  await page("/activity", { id: ping.id, text: "The menu proof is ready." });
  assert.deepEqual(blocksOf(await page("/activity/pings"), "row").map((r) => r.title), ["Alerts", "The menu proof is ready."]);
  assert.ok(blocksOf(await page("/activity/major"), "row").every((r) => r.title !== "The menu proof is ready."));
});

test("Build 30 pieces are negotiated independently and plain pages keep their fallbacks", async () => {
  const get = (path: string, can?: Parameters<Phone["page"]>[1]) => os.page("projects", { path: root + path, ...can });
  const base = await get("");
  const known = (["steps", "doors", "check", "build"] as const);
  assert.ok(base.blocks.every((b) => !(known as readonly string[]).includes(b.kind)));
  const steps = await get("", { can: ["steps"] });
  assert.deepEqual(blocksOf(steps, "steps")[0], {
    kind: "steps", items: [{ label: "Plan", state: "done" }, { label: "Design", state: "done" }, { label: "Build", state: "now" },
      { label: "Review", state: "next" }, { label: "Live", state: "next" }], say: "Working on the menu.",
  });
  assert.equal(blocksOf(steps, "doors").length, 0);
  const doors = await get("", { can: ["doors"] });
  assert.deepEqual(blocksOf(doors, "doors")[0].items.map((d) => d.id), ["tasks", "checks", "shelf", "portal", "log", "activity"]);
  assert.equal(blocksOf(doors, "steps").length, 0);
  const check = await get("/checks/menu-check", { can: ["checkline"] });
  assert.deepEqual(blocksOf(check, "check")[0].actions.map((a) => a.id), ["pass", "fail", "note"]);
  const rendered = await get("/checks/menu-check", { can: ["steps", "doors", "buildcard", "upload"] });
  assert.deepEqual(rendered, await page("/checks/menu-check"));
  const failed = await get("/checks/menu-check", { can: ["checkline"], act: { id: "fail", row: "load", text: "The button still jumps." } });
  assert.equal(blocksOf(failed, "check")[0].state, "fail");

  const built = await get("/shelf/builds", { can: ["buildcard"] });
  const [ios, android] = blocksOf(built, "build");
  assert.deepEqual([ios.platform, ios.latest, ios.open, ios.share?.owner], ["ios", true, { url: "https://testflight.apple.com/join/Ab12Cd" }, true]);
  assert.deepEqual([android.platform, android.file?.mime, android.share], ["android", "application/octet-stream", undefined]);
  if (!android.file) assert.fail("No APK file on its card");
  const apk = await os.open(android.file);
  assert.ok(apk.ok);
  const revised = await os.owner.patch(api + "/builds/" + ios.id, { testflight: "https://testflight.apple.com/join/Ef34Gh" });
  assert.equal(revised.status, 200);
  await assert.rejects(get("/shelf/builds", { can: ["buildcard"], act: { id: ios.share!.act, row: ios.id, on: true } }));
  const current = blocksOf(await get("/shelf/builds", { can: ["buildcard"] }), "build")[0];
  await get("/shelf/builds", { can: ["buildcard"], act: { id: current.share!.act, row: current.id, on: true } });
  const plain = await get("/shelf/builds");
  assert.equal(blocksOf(plain, "card")[0].actions?.[0].label, "Stop sharing");
  assert.equal(blocksOf(plain, "card")[0].actions?.[0].owner, true);
  const entry = blocksOf(await os.page("projects", { can: ["upload"] }), "row").find((r) => r.title === "Harbor Street Bakery")!;
  const full = await os.page("projects", { can: ["upload"], path: (entry.open as { path: string }).path });
  assert.equal(full.actions?.find((a) => a.id === "add_files")?.owner, true);
  assert.equal(base.actions?.some((a) => a.id === "add_files"), false);
});

test("Android sharing and discovery use the Files switch and the phone file fence", async () => {
  const added = await os.owner.post(api + "/builds", { platform: "android", label: "Menu Android 1", file: "harbor 1.apk" });
  assert.equal(added.status, 200);
  const dir = join((await os.owner.get(api)).data.project.path, "Builds");
  writeFileSync(join(dir, "Undisclosed beta.apk"), "PK\x03\x04test build");
  const draw = (act?: NonNullable<Parameters<Phone["page"]>[1]>["act"]) =>
    os.page("projects", { path: root + "/shelf/builds", can: ["buildcard"], act });
  const offered = blocksOf(await draw(), "build").find((b) => b.version === "Menu Android 1")!;
  assert.ok(offered.file && offered.share?.owner);
  await os.feature("files", false);
  try {
    const list = await draw(), android = blocksOf(list, "build").find((b) => b.id === offered.id);
    assert.ok(android && !android.file && !android.share);
    assert.doesNotMatch(JSON.stringify(list), /Undisclosed beta/);
    await assert.rejects(draw({ id: offered.share!.act, row: offered.id, on: true }));
  } finally { await os.feature("files", true); }
  mkdirSync(join(dir, ".obsidian"));
  const blocked = await draw();
  assert.doesNotMatch(JSON.stringify(blocked), /Undisclosed beta/);
  assert.equal(blocksOf(blocked, "build").find((b) => b.id === offered.id)?.share, undefined);
  await assert.rejects(draw({ id: offered.share!.act, row: offered.id, on: true }));
});

test("portal mutations ask for the owner and apply only to the offered project and round", async () => {
  const get = (act?: NonNullable<Parameters<Phone["page"]>[1]>["act"]) => os.page("projects", { path: root + "/portal", can: ["steps", "choose"], act });
  const portal = await get();
  const stage = portal.actions!.find((a) => a.label === "Move the stage")!;
  assert.equal(stage.id, blocksOf(portal, "steps")[0].act);
  assert.equal(stage.owner, true);
  await assert.rejects(page("/portal", { id: stage.id, text: "review" }));
  await assert.rejects(get({ id: stage.id, text: "" }));
  assert.equal(blocksOf(await get(), "steps")[0].items[2].state, "now");
  assert.equal(blocksOf(await get({ id: stage.id, text: "review" }), "steps")[0].items[3].state, "now");
  await assert.rejects(get({ id: stage.id, text: "live" }));

  const mine = await os.owner.post(api + "/waiting", { title: "Confirm the hours" });
  const key = await os.owner.post(api + "/bridge-keys", { label: "Nadia’s OS", role: "collaborator" });
  assert.equal(mine.status, 200);
  assert.equal(key.status, 200);
  const suggestion = (name: string) => os.owner.raw("POST", "/os/api/agent/projects/harbor-street-bakery/waiting", { title: name }, { authorization: "Bearer test-agent-for-project-doors" });
  const agent = await suggestion("Confirm the tagline"), drop = await suggestion("Send a second photo");
  assert.equal(agent.status, 200);
  assert.equal(drop.status, 200);
  const sign = await os.owner.post(api + "/signoffs", { title: "Menu approval", targetType: "milestone", note: "Review the new prices" });
  assert.equal(sign.status, 200);

  async function press(title: string, label: string, text?: string) {
    const row = blocksOf(await get(), "row").find((r) => r.title === title)!;
    const action = row.actions!.find((a) => a.label === label)!;
    assert.equal(action.owner, true, title + " / " + label);
    return get({ id: action.id, row: row.id, text: text ?? action.choose?.options[0].value });
  }
  await press("Confirm the hours", "Nudge");
  const ping = (await os.owner.get(api + "/collab")).data.pings[0];
  assert.equal(ping.to, "selected");
  assert.match(ping.message, /Confirm the hours/);
  await press("Confirm the hours", "Mark done");
  await press("Confirm the hours", "Ask again");
  await press("Confirm the tagline", "Show to client");
  await press("Send a second photo", "Drop suggestion");
  const after = await press("Menu approval", "Ask again");
  assert.equal(blocksOf(after, "row").find((r) => r.title === "Web share link")?.value, "Off");
  const model = (await os.owner.get(api + "/collab")).data.portal;
  assert.ok(model.waiting.some((w: any) => w.title === "Confirm the tagline" && !w.suggested));
  assert.ok(!model.waiting.some((w: any) => w.title === "Send a second photo"));
  assert.notEqual(model.signoffs[0].roundId, sign.data.roundId);

  const alerts = blocksOf(await page("/activity"), "row")[0];
  const off = alerts.actions!.find((a) => a.label === "Off")!;
  assert.equal(off.owner, true);
  const saved = await page("/activity", { id: off.id, row: alerts.id });
  assert.equal(blocksOf(saved, "row")[0].value, "Off");
});

test("Security Check results that can't be read are one row saying so, never the whole project gone", { skip: python3() ? false : "no Python 3 here" }, async () => {
  const file = join(os.box.dir, "data", "project-security.json");
  writeFileSync(file, '{"v":1,"proj');
  await os.restart();
  await os.feature("securityCheck", true);
  try {
    const home = await page();
    assert.equal(blocksOf(home, "row").find((r) => r.title === "Security Check")?.sub, "Can’t be read right now");
    assert.ok(blocksOf(home, "row").some((r) => r.title === "Tasks"));
  } finally { rmSync(file); await os.feature("securityCheck", false); }
});
