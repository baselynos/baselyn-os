// A project's id is its folder's for good (2026-12-26 review, server/projects.ts "ids"): two roots each holding a
// "Sample", the first one's share goes away, and nothing meant for its project reaches the second one's, whoever asks
// (the page, an agent by id or by name, the phone line's own list), nor after a restart meanwhile.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_KEY, client, configure, sandbox, start, stop, useSandbox, type Box } from "./helpers.ts";

const boxes: Box[] = [];
after(() => { for (const b of boxes) rmSync(b.dir, { recursive: true, force: true }); });
async function two(names = ["Alpha", "Beta"]) {
  const box = await sandbox();
  boxes.push(box);
  const [mine, theirs] = ["Mine", "Theirs"].map((n) => join(box.dir, "nas", n));
  for (const [i, root] of [mine, theirs].entries()) {
    mkdirSync(join(root, "Sample"), { recursive: true });
    writeFileSync(join(root, "Sample", "project.json"), JSON.stringify({ name: names[i], notes: `${names[i]}'s notes` }));
  }
  configure(box, (c) => { c.projects = { roots: [{ kind: "mine", path: mine }, { kind: "client", path: theirs }] }; });
  return { box, mine, theirs, disk: () => JSON.parse(readFileSync(join(theirs, "Sample", "project.json"), "utf8")) };
}
const agent = async (box: Box, method: string, path: string, body?: unknown) => {
  const r = await fetch(box.base + path, { method, headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) as any };
};

for (const names of [["Alpha", "Beta"], ["Sample", "Sample"]]) test(`with its root away, a project called ${names[0]} is out of reach (503), and the other root's Sample is never written in its place`, async () => {
  const { box, mine, disk } = await two(names), api = client(box);
  let srv = await start(box);
  try {
    const list = async () => (await api.get("/os/api/projects?fresh=1")).data.projects.map((p: any) => [p.id, p.kind]);
    assert.deepEqual(await list(), [["sample", "mine"], ["sample-client", "client"]]);
    const was = disk();
    const refused = async (when: string) => {
      assert.deepEqual(await list(), [["sample-client", "client"]], `${when}: the other keeps its own id`);
      const page = await api.patch("/os/api/projects/sample", { notes: "Meant for the first" });
      assert.equal(page.status, 503, `${when}: the page: ${JSON.stringify(page.data)}`);
      for (const ref of ["sample", encodeURIComponent(names[0])]) {
        const r = await agent(box, "POST", `/os/api/agent/projects/${ref}/tasks`, { title: "Meant for the first" });
        assert.equal(r.status, 503, `${when}: an agent, by ${ref}: ${JSON.stringify(r.data)}`);
      }
      assert.deepEqual(disk(), was, when);
      const tasks = (await agent(box, "GET", "/os/api/agent/projects/sample-client/tasks")).data.tasks;
      assert.deepEqual(tasks, [], when);
    };
    renameSync(mine, `${mine}.unmounted`);
    await refused("away");
    await stop(srv);
    srv = await start(box);
    await refused("started again meanwhile");
    mkdirSync(mine); // (a share that isn't mounted often leaves its empty folder)
    assert.deepEqual(await list(), [["sample-client", "client"]]);
    assert.equal((await api.patch("/os/api/projects/sample", { notes: "Meant for the first" })).status >= 400, true);
    assert.deepEqual(disk(), was, "an empty folder in its place");
    rmSync(mine, { recursive: true });
    renameSync(`${mine}.unmounted`, mine);
    assert.deepEqual(await list(), [["sample", "mine"], ["sample-client", "client"]], "back as it was");
    assert.equal((await api.patch("/os/api/projects/sample", { notes: "Now it's there" })).data.notes, "Now it's there");
    assert.deepEqual(disk(), was);
  } finally { await stop(srv); }
});

test("a folder that's really gone lets its id go: moved to the other root it keeps it; the phone line's own reading gives the same ids", async () => {
  const { box, mine, theirs } = await two();
  mkdirSync(join(mine, "Other")); mkdirSync(join(mine, "Harbor"));
  useSandbox(box);
  const projects = await import("../server/projects.ts"), { openChecked } = await import("../server/app-line/fence.ts");
  const ids = () => projects.list().map((p) => `${p.kind}/${p.folder}:${p.id}`);
  const phone = async () => (await projects.listSliced(async () => true, openChecked)).projects.map((p) => `${p.kind}/${p.folder}:${p.id}`);
  const before = ["mine/Harbor:harbor", "mine/Other:other", "mine/Sample:sample", "client/Sample:sample-client"];
  await projects.settle();
  assert.deepEqual([ids(), await phone()], [before, before]);
  renameSync(join(mine, "Harbor"), join(theirs, "Harbor"));
  await projects.overview(true);
  const moved = ["mine/Other:other", "mine/Sample:sample", "client/Harbor:harbor", "client/Sample:sample-client"];
  assert.deepEqual([ids(), await phone()], [moved, moved]);
  assert.equal(projects.resolveRef("Beta")?.id, "sample-client");
});
