// Give to Agent and Poke on the phone (server/app-line/pages/project-doors.ts, projects.ts): the same buttons the OS
// screen has, on a real phone line. Alex's OS has two agents and a project of its own; Robin's shares "Blue Anchor" with it.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fakeHermes } from "./fake-hermes-state.ts";
import { client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { blocksOf, phone, type Phone } from "./phone-pages/demo.ts";
import { demo } from "./phone-pages/projects.ts";

const PATH = "p/harbor-street-bakery", API = "/os/api/projects/harbor-street-bakery";
let os: Phone, hermes: Server, h: ReturnType<typeof fakeHermes>, robinBox: Box, robinSrv: ChildProcess, robin: ReturnType<typeof client>, theirs = "", conn = "";
const sent: string[] = [];
/** The way from this OS to Robin's: each read of the shared project is told to `onRead` first, since it was set. */
let way: Server, onRead: ((nth: number) => unknown) | null = null, reads = 0;
const until = async <T>(read: () => Promise<T> | T, good: (v: T) => boolean): Promise<T> => {
  for (const end = Date.now() + 10_000; ;) {
    const value = await read();
    if (good(value)) return value;
    if (Date.now() > end) throw new Error("timed out; last: " + JSON.stringify(value).slice(0, 600));
    await new Promise((r) => setTimeout(r, 60));
  }
};
const tasks = (act?: NonNullable<Parameters<Phone["page"]>[1]>["act"]) => os.page("projects", { path: PATH + "/tasks", can: ["choose"], act });
const rowOf = (page: Awaited<ReturnType<Phone["page"]>>, title: string) => blocksOf(page, "row").find((row) => row.title === title)!;
const labels = (row: ReturnType<typeof rowOf>) => (row.actions ?? []).map((a) => a.label);
const act = (row: ReturnType<typeof rowOf>, label: string) => row.actions!.find((a) => a.label.startsWith(label))!;

before(async () => {
  robinBox = await sandbox();
  const root = join(robinBox.dir, "Projects");
  mkdirSync(join(root, "Blue Anchor"), { recursive: true });
  configure(robinBox, (c) => {
    c.instance = { product: "Robin OS", owner: "Robin", brand: "Robin", short: "OS", pronoun: "they" };
    c.projects = { roots: [{ path: root, kind: "mine" }] };
  });
  robinSrv = await start(robinBox);
  robin = client(robinBox);
  theirs = (await robin.get("/os/api/projects")).data.projects[0].id;
  os = await phone({
    ...demo,
    config(cfg, box) {
      demo.config!(cfg, box);
      h = fakeHermes(join(box.dir, "hermes"));
      let made = 0;
      hermes = createServer((req, res) => {
        const url = req.url ?? "";
        if (req.method === "POST" && /\/chat\/stream$/.test(url)) { let raw = ""; req.on("data", (c) => (raw += c)); req.on("end", () => sent.push(JSON.parse(raw).input)); }
        if (req.method === "POST" && /\/api\/sessions$/.test(url)) {
          const id = `made-${++made}`;
          h.session(id);
          res.writeHead(200, { "content-type": "application/json" });
          return res.end(JSON.stringify({ id }));
        }
        h.handle(req, res);
      });
      cfg.hermes.api = "http://127.0.0.1:0"; // (its real port once it listens, in seed)
    },
    async seed(box) {
      await demo.seed!(box);
      await new Promise<void>((r) => hermes.listen(0, "127.0.0.1", r));
      configure(box, (c) => { c.hermes.api = `http://127.0.0.1:${(hermes.address() as AddressInfo).port}`; });
    },
    env: (box) => ({ TZ: "UTC", BWOS_HERMES_HOME: join(box.dir, "hermes"), HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24), HERMES_KEY_TOMAS: "hermes-tomas-" + "t".repeat(24) }),
  });
  const key = (await robin.post(`/os/api/projects/${theirs}/bridge-keys`, { label: "Alex", role: "collaborator" })).data.key;
  way = createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/os/api/bridge/v1/project") await onRead?.(++reads);
    const body: Buffer[] = [];
    for await (const part of req) body.push(part as Buffer);
    const r = await fetch(robinBox.base + req.url, { method: req.method, headers: { authorization: req.headers.authorization ?? "", "content-type": "application/json" }, body: body.length ? Buffer.concat(body) : undefined });
    res.writeHead(r.status, { "content-type": r.headers.get("content-type") ?? "application/json" });
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise<void>((r) => way.listen(0, "127.0.0.1", r));
  conn = (await os.owner.post("/os/api/connected-projects", { url: `http://127.0.0.1:${(way.address() as AddressInfo).port}`, key, label: "Blue Anchor" })).data.connection.id;
});
after(async () => {
  await os?.stop();
  if (robinSrv) await stop(robinSrv);
  if (robinBox) rmSync(robinBox.dir, { recursive: true, force: true });
  for (const s of h?.streams ?? []) s.destroy();
  way?.closeAllConnections?.(); way?.close();
  hermes?.closeAllConnections?.(); hermes?.close(); h?.close();
});

test("a task on the phone goes to the agent picked, its chat opens, and the next one waits in line", async () => {
  for (const title of ["Print menu proof", "Check the counter sign"]) assert.equal((await os.owner.post(API + "/tasks", { title })).status, 200);
  let row = rowOf(await tasks(), "Print menu proof");
  assert.deepEqual(labels(row), ["Give to…", "Claim"]);
  const pick = act(row, "Give to…");
  assert.deepEqual(pick.choose!.options.map((o) => o.label), ["Juno", "Tomas"]);
  // an older app, which can't pick from a list, isn't offered a button it can't draw
  assert.deepEqual(labels(rowOf(await os.page("projects", { path: PATH + "/tasks" }), "Print menu proof")), ["Claim"]);
  await tasks({ id: pick.id, row: row.id, text: pick.choose!.options[0].value });
  await until(() => sent.length, (n) => n === 1);
  assert.match(sent[0], /> Print menu proof/);
  row = await until(async () => rowOf(await tasks(), "Print menu proof"), (r) => /Juno is working on it/.test(r.sub ?? "") && !!r.open);
  assert.deepEqual([labels(row), "talk" in row.open!], [[], true]);

  const next = rowOf(await tasks(), "Check the counter sign"), again = act(next, "Give to…");
  await tasks({ id: again.id, row: next.id, text: "default" });
  row = rowOf(await tasks(), "Check the counter sign");
  assert.match(row.sub!, /Up next for Juno/);
  assert.deepEqual(labels(row), ["Take back"]);
  await tasks({ id: act(row, "Take back").id, row: row.id });
  assert.deepEqual(labels(rowOf(await tasks(), "Check the counter sign")), ["Give to…", "Claim"]);
  h.send("run.completed", {}, true);
  await until(async () => rowOf(await tasks(), "Print menu proof").sub ?? "", (sub) => /Juno answered/.test(sub));
  assert.equal(sent.length, 1);
});

test("a press on a task that has changed since is refused, and starts nothing", async () => {
  const row = rowOf(await tasks(), "Check the counter sign"), n = sent.length;
  await new Promise((r) => setTimeout(r, 5));
  await os.owner.patch(`${API}/tasks/${row.id}`, { note: "Different words now." });
  await assert.rejects(tasks({ id: act(row, "Give to…").id, row: row.id, text: "default" }));
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(sent.length, n);
});

test("a poke shows on the project and on its task until Got it", async () => {
  const made = await os.owner.post(API + "/bridge-keys", { label: "Robin", role: "collaborator" });
  const id = rowOf(await tasks(), "Check the counter sign").id;
  const r = await fetch(`${os.box.base}/os/api/bridge/v1/tasks/${id}/poke`, { method: "POST", headers: { authorization: `Bearer ${made.data.key}`, "content-type": "application/json" }, body: JSON.stringify({ app: "Atlas", message: "Can do it today." }) });
  assert.equal(r.status, 200);
  assert.ok(blocksOf(await os.page("projects", { path: PATH }), "row").some((x) => x.title === "Check the counter sign" && JSON.stringify(x).includes("Atlas from Robin wants to do this")), "it's in Needs You");
  let row = rowOf(await tasks(), "Check the counter sign");
  assert.match(row.sub!, /Atlas from Robin wants to do this: Can do it today\./);
  await tasks({ id: act(row, "Got it").id, row: row.id });
  row = rowOf(await tasks(), "Check the counter sign");
  assert.doesNotMatch(row.sub ?? "", /wants to do this/);
  assert.ok(!labels(row).includes("Got it"));
});

test("a button left on screen is only for what it showed: Take back for that give, Got it for those pokes", async () => {
  const [busy, next] = await Promise.all(["Holds the line", "Taken back twice"].map(async (title) => (await os.owner.post(API + "/tasks", { title })).data.id as string));
  const n = sent.length, give = async (title: string) => { const row = rowOf(await tasks(), title); await tasks({ id: act(row, "Give to…").id, row: row.id, text: "default" }); return act(rowOf(await tasks(), title), "Take back"); };
  await os.owner.post(`${API}/tasks/${busy}/give`, { agent: "default" });
  await until(() => sent.length, (x) => x === n + 1);
  const old = await give("Taken back twice");
  await tasks({ id: old.id, row: next });
  const now = await give("Taken back twice");
  await assert.rejects(tasks({ id: old.id, row: next }), "the first give's button doesn't take back the second");
  assert.match(rowOf(await tasks(), "Taken back twice").sub!, /Up next for Juno/);
  await tasks({ id: now.id, row: next });
  h.send("run.completed", {}, true);
  await until(async () => rowOf(await tasks(), "Holds the line").sub ?? "", (sub) => /Juno answered/.test(sub));

  const key = async (label: string) => (await os.owner.post(API + "/bridge-keys", { label, role: "collaborator" })).data.key as string;
  const poke = async (by: string) => assert.equal((await fetch(`${os.box.base}/os/api/bridge/v1/tasks/${next}/poke`, { method: "POST", headers: { authorization: `Bearer ${by}`, "content-type": "application/json" }, body: "{}" })).status, 200);
  await poke(await key("Riley"));
  const gotIt = act(rowOf(await tasks(), "Taken back twice"), "Got it");
  await poke(await key("Kit"));
  await assert.rejects(tasks({ id: gotIt.id, row: next }), "Kit's came in after this button was drawn");
  assert.match(rowOf(await tasks(), "Taken back twice").sub!, /Kit wants to do this.*Riley wants to do this/);
});

test("a shared project's task: poke its owner, or give it to an agent here", async () => {
  const add = async (title: string) => (await robin.post(`/os/api/projects/${theirs}/tasks`, { title })).data.id as string;
  const poke = await add("Draft the menu"), give = await add("Proofread the brochure");
  const page = (a?: Parameters<typeof tasks>[0]) => os.page("projects", { path: "c/" + conn, can: ["choose"], act: a });
  const shown = (title: string) => until(async () => rowOf(await page(), title), Boolean);
  let row = await shown("Draft the menu");
  assert.deepEqual(labels(row), ["Give to…", "Poke Robin"]);
  const n = sent.length;
  await page({ id: act(row, "Poke").id, row: row.id });
  row = await until(async () => rowOf(await page(), "Draft the menu"), (x) => /Poked/.test(x.sub ?? ""));
  assert.deepEqual(labels(row), ["Give to…"]);
  const at = async (id: string) => (await robin.get(`/os/api/projects/${theirs}/collab`)).data.tasks.find((t: any) => t.id === id);
  assert.deepEqual([(await at(poke)).pokes[0].words, (await at(poke)).status], ["Alex wants to do this", "open"]);
  assert.equal(sent.length, n, "a poke starts nothing");

  row = await shown("Proofread the brochure");
  await page({ id: act(row, "Give to…").id, row: row.id, text: "default" });
  await until(() => sent.length, (x) => x === n + 1);
  assert.match(sent.at(-1)!, /It’s on Robin’s OS/);
  assert.deepEqual([(await at(give)).status, (await at(give)).assignee], ["claimed", "Alex"]);
  h.send("run.completed", {}, true);
  await until(async () => rowOf(await page(), "Proofread the brochure").sub ?? "", (sub) => /Juno answered/.test(sub));
});

test("a shared task changed between the press and the hand-over isn't handed over", async () => {
  const id = (await robin.post(`/os/api/projects/${theirs}/tasks`, { title: "Fold the flyers" })).data.id as string;
  const page = (a?: Parameters<typeof tasks>[0]) => os.page("projects", { path: "c/" + conn, can: ["choose"], act: a });
  const row = await until(async () => rowOf(await page(), "Fold the flyers"), Boolean), n = sent.length;
  // the press is checked against the page as it is (the first read), then the task is read again to be handed over
  let changed = 0;
  reads = 0;
  onRead = async (nth) => { if (nth === 2) { changed++; await robin.patch(`/os/api/projects/${theirs}/tasks/${id}`, { note: "Fold them the other way." }); } };
  try { await assert.rejects(page({ id: act(row, "Give to…").id, row: id, text: "default" }), /changed since you opened it/); }
  finally { onRead = null; }
  assert.equal(changed, 1);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(sent.length, n);
  assert.equal((await robin.get(`/os/api/projects/${theirs}/collab`)).data.tasks.find((t: any) => t.id === id).status, "open");
});

const LONG = "Bring the easel.\n\nThen, once the paint is dry, " + "check every letter against the proof. ".repeat(12) + "Leave the old sign in the back.";
/** One task's own page: every word it shows, and its buttons. */
const whole = async (path: string, a?: Parameters<typeof tasks>[0]) => {
  const page = await os.page("projects", { path, can: ["choose"], act: a });
  return { words: blocksOf(page, "text").map((b) => b.text), rows: blocksOf(page, "row").map((b) => b.title), actions: blocksOf(page, "buttons").flatMap((b) => b.actions) };
};
const button = (page: Awaited<ReturnType<typeof whole>>, label: string) => page.actions.find((a) => a.label.startsWith(label))!;

test("a task too long for its row is given from its own page, where every word of it is", async () => {
  const id = (await os.owner.post(API + "/tasks", { title: "Paint the new sign", note: LONG })).data.id as string, n = sent.length;
  const row = rowOf(await tasks(), "Paint the new sign");
  assert.deepEqual(labels(row), ["Claim"], "the row can't show it all, so it can't give it");
  assert.deepEqual(row.open, { path: `${PATH}/tasks/${id}` });
  let page = await whole(`${PATH}/tasks/${id}`);
  assert.deepEqual(page.words, ["Paint the new sign", LONG]);
  assert.deepEqual(page.actions.map((a) => a.label), ["Give to…", "Claim"]);
  await whole(`${PATH}/tasks/${id}`, { id: button(page, "Give to…").id, text: "default" });
  await until(() => sent.length, (x) => x === n + 1);
  assert.match(sent.at(-1)!, /Leave the old sign in the back\./);
  page = await whole(`${PATH}/tasks/${id}`);
  assert.deepEqual([page.rows, page.actions], [["Juno is working on it"], []]);

  // the same for one on somebody else's OS, in line now
  const there = (await robin.post(`/os/api/projects/${theirs}/tasks`, { title: "Letter the window", note: LONG })).data.id as string;
  const list = await until(async () => rowOf(await os.page("projects", { path: "c/" + conn, can: ["choose"] }), "Letter the window"), Boolean);
  assert.deepEqual([labels(list), list.open], [["Poke Robin"], { path: `c/${conn}/tasks/${there}` }]);
  page = await whole(`c/${conn}/tasks/${there}`);
  assert.deepEqual([page.words, page.actions.map((a) => a.label)], [["Letter the window", LONG], ["Give to…", "Poke Robin"]]);
  await whole(`c/${conn}/tasks/${there}`, { id: button(page, "Poke").id });
  page = await whole(`c/${conn}/tasks/${there}`);
  assert.deepEqual(page.actions.map((a) => a.label), ["Give to…"]);
  await whole(`c/${conn}/tasks/${there}`, { id: button(page, "Give to…").id, text: "default" });
  page = await whole(`c/${conn}/tasks/${there}`);
  assert.deepEqual([page.rows, page.actions.map((a) => a.label)], [["Up next for Juno"], ["Take back"]]);
  await whole(`c/${conn}/tasks/${there}`, { id: button(page, "Take back").id });
  assert.equal((await robin.get(`/os/api/projects/${theirs}/collab`)).data.tasks.find((t: any) => t.id === there).status, "open");
  h.send("run.completed", {}, true);
  await until(async () => (await whole(`${PATH}/tasks/${id}`)).rows, (rows) => rows.includes("Juno answered"));
  await assert.rejects(whole(`${PATH}/tasks/no-such-task`));
});

test("a poke is for the task as the button showed it", async () => {
  const id = (await robin.post(`/os/api/projects/${theirs}/tasks`, { title: "Hang the bunting" })).data.id as string;
  const page = (a?: Parameters<typeof tasks>[0]) => os.page("projects", { path: "c/" + conn, can: ["choose"], act: a });
  const row = await until(async () => rowOf(await page(), "Hang the bunting"), Boolean);
  // it changes after the press is checked against the page (the first read), before the poke is on its way
  reads = 0;
  onRead = async (nth) => { if (nth === 2) await robin.patch(`/os/api/projects/${theirs}/tasks/${id}`, { note: "Take it down instead." }); };
  try { await assert.rejects(page({ id: act(row, "Poke").id, row: id })); } finally { onRead = null; }
  assert.equal((await robin.get(`/os/api/projects/${theirs}/collab`)).data.tasks.find((t: any) => t.id === id).pokes, undefined);
});

test("with Crew off there is no Give, and a press left on screen is refused", async () => {
  assert.equal((await os.owner.post(API + "/tasks", { title: "Sweep the step" })).status, 200);
  const row = rowOf(await tasks(), "Sweep the step"), button = act(row, "Give to…");
  await os.feature("crew", false);
  try {
    assert.deepEqual(labels(rowOf(await tasks(), "Sweep the step")), ["Claim"]);
    await assert.rejects(tasks({ id: button.id, row: row.id, text: "default" }));
  } finally { await os.feature("crew", true); }
});
