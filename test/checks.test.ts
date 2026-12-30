import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { formatCheckSummary, summarizeCheckRun, type CheckRun } from "../src/lib/checks.ts";
import { AGENT_KEY, client, configure, sandbox, sandboxEnv, start, stop, type Box } from "./helpers.ts";

let box: Box, srv: ChildProcess, owner: ReturnType<typeof client>, projects: string;
const AGENT = "/os/api/agent/checks", OWNER = "/os/api/checks";
const definitions = [
  { id: "launch", group: "First run", title: "Open the app", doText: "Tap the icon", seeText: "The dashboard opens", mustPass: true },
  { id: "record", group: "Trips", title: "Record a trip", mustPass: true },
  { id: "color", group: "Trips", title: "Check the trip color", optional: true },
];
const payload = { project: "Redlyn", title: "Phone smoke test", build: "Build 9", summary: "Trip recording updated.", notes: ["Try it on a phone."], items: definitions };

before(async () => {
  box = await sandbox();
  projects = join(box.dir, "Projects");
  for (const project of ["Redlyn", "Sample Apps"]) mkdirSync(join(projects, project), { recursive: true });
  configure(box, (c) => { c.projects = { roots: [{ path: projects, kind: "mine" }] }; });
  srv = await start(box); owner = client(box);
});
after(async () => { if (srv) await stop(srv); });

async function agent(method: string, path: string, body?: unknown) {
  const r = await fetch(box.base + path, {
    method, headers: { authorization: `Bearer ${AGENT_KEY}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await r.json();
  return { status: r.status, data };
}

function ok(r: { status: number; data: any }) {
  assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 300));
  return r.data;
}
const push = async (input: unknown): Promise<CheckRun> => ok(await agent("POST", AGENT, input));
const itemPath = (run: CheckRun, id: string) => `${OWNER}/${run.id}/items/${id}`;
async function assertCrewRead(run: CheckRun) {
  const { creator, lastEditor, source, ...detail } = ok(await agent("GET", `${AGENT}/${run.id}`));
  assert.deepEqual(detail, run);
  assert.equal(creator.agent, "mira");
  assert.equal(lastEditor.kind, "crew");
  assert.equal(source.kind, "crew");
}

test("agents create, list and read builds by project; list contains progress and sorts newest first", async () => {
  assert.deepEqual(ok(await owner.get(OWNER)), { runs: [], counts: { open: 0, archived: 0, total: 0 } });
  const first = await push({ ...payload, project: "rEdLyN", id: "redlyn-9" });
  const second = await push({ ...payload, project: "REDLYN", build: "Build 10" });
  await push({ ...payload, project: "sAmPlE aPpS", id: "sample-checks" });
  const listed = ok(await agent("GET", `${AGENT}?project=REDLYN`));
  assert.deepEqual(listed.counts, { open: 2, archived: 0, total: 2 });
  assert.deepEqual(listed.runs.map((r: CheckRun) => r.id), [second.id, first.id]);
  assert.deepEqual(listed.runs[1].counts, { total: 3, passed: 0, failed: 0, left: 3, mustPassTotal: 2, mustPassLeft: 2 });
  assert.equal(first.project, "redlyn");
  assert.equal(first.createdBy, "mira");
  assert.equal(first.updatedBy, "mira");
  assert.equal(first.status, "open");
  await assertCrewRead(first);
  assert.deepEqual(ok(await owner.get(`${OWNER}/${first.id}`)), first);
  assert.equal((await agent("GET", `${AGENT}/no-such-run`)).status, 404);
  assert.equal(ok(await agent("GET", `${AGENT}?project=sample%20apps`)).runs[0].id, "sample-checks");
});

test("owner ticks, clears, writes notes, archives, reopens and deletes, with exact progress", async () => {
  const run = await push({ ...payload, id: "owner-steps", build: "Owner steps" });
  ok(await owner.patch(itemPath(run, "launch"), { state: "pass" }));
  const failed = ok(await owner.patch(itemPath(run, "record"), { state: "fail", note: "No trip appeared.\u0000\r\nTry again." }));
  assert.deepEqual(summarizeCheckRun(failed), { total: 3, passed: 1, failed: 1, left: 1, mustPassTotal: 2, mustPassLeft: 1 });
  assert.equal(failed.updatedBy, "owner");
  assert.equal(failed.items[1].updatedBy, "owner");
  assert.equal(failed.updatedAt, failed.items[1].updatedAt);
  assert.equal(failed.items[1].note, "No trip appeared.\nTry again.");
  const cleared = ok(await owner.patch(itemPath(run, "record"), { state: "" }));
  assert.equal(cleared.items[1].note, failed.items[1].note);
  assert.deepEqual(summarizeCheckRun(cleared), { total: 3, passed: 1, failed: 0, left: 2, mustPassTotal: 2, mustPassLeft: 1 });
  const note = ok(await owner.patch(itemPath(run, "launch"), { note: "Opened right away." }));
  assert.equal(note.items[0].state, "pass");
  assert.equal(note.items[0].note, "Opened right away.");
  assert.equal(ok(await owner.patch(itemPath(run, "launch"), { note: "" })).items[0].note, "");

  assert.equal(ok(await owner.patch(`${OWNER}/${run.id}`, { status: "archived" })).status, "archived");
  const archived = ok(await owner.get(`${OWNER}?project=redlyn&status=archived`));
  assert.deepEqual(archived.runs.map((r: CheckRun) => r.id), [run.id]);
  assert.deepEqual(archived.counts, { open: 2, archived: 1, total: 3 });
  assert.equal(ok(await owner.get(`${OWNER}?project=redlyn`)).runs[0].id, run.id);
  assert.ok(!ok(await agent("GET", AGENT)).runs.some((r: CheckRun) => r.id === run.id));
  assert.equal(ok(await agent("GET", `${AGENT}?status=archived`)).runs[0].id, run.id);
  assert.equal(ok(await owner.patch(`${OWNER}/${run.id}`, { status: "open" })).status, "open");
  assert.ok(ok(await agent("GET", AGENT)).runs.some((r: CheckRun) => r.id === run.id));
  assert.deepEqual(ok(await owner.del(`${OWNER}/${run.id}`)), { ok: true });
  assert.equal((await owner.get(`${OWNER}/${run.id}`)).status, 404);
});

test("push upserts by id or project and build, preserving every owner result and its metadata", async () => {
  const build = "Revision check";
  const run = await push({ ...payload, build });
  const first = ok(await owner.patch(itemPath(run, "launch"), { state: "pass", note: "Fast launch." }));
  const reviewed = ok(await owner.patch(itemPath(run, "record"), { state: "fail", note: "Needs another run." }));
  ok(await owner.patch(`${OWNER}/${run.id}`, { status: "archived" }));
  const edited = await push({
    ...payload, project: "redlyn", build, title: "Revised checklist", summary: "Adjusted wording.", notes: ["Use the new instructions."],
    status: "open", items: [{ ...definitions[0], title: "Restart the app", state: "fail", note: "Replace Bruce’s note", updatedBy: "agent" },
      { id: "sync", title: "Wait for the trip to sync", state: "pass", note: "Set by agent" }],
  });
  assert.equal(edited.id, run.id);
  assert.equal(edited.createdAt, run.createdAt);
  assert.equal(edited.status, "archived");
  assert.equal(edited.summary, "Adjusted wording.");
  assert.deepEqual(edited.notes, ["Use the new instructions."]);
  assert.deepEqual(edited.items[0], { ...first.items[0], title: "Restart the app" });
  assert.deepEqual(edited.items[1], {
    id: "sync", group: "General", title: "Wait for the trip to sync", state: "", note: "", updatedAt: null, updatedBy: null,
  });
  assert.deepEqual(edited.items[2], reviewed.items[1], "an omitted reviewed check is kept");
  assert.equal(edited.items.length, 3, "an omitted untouched definition can be removed");
  const renamed = await push({ ...payload, id: run.id, build: "Revision check again" });
  assert.equal(renamed.items[0].updatedAt, first.items[0].updatedAt);
  assert.equal(renamed.items[1].updatedAt, reviewed.items[1].updatedAt);
  assert.equal(renamed.build, "Revision check again");
  assert.equal((await agent("POST", AGENT, { ...payload, project: "Sample Apps", id: run.id })).status, 409);
});

test("a push and owner saves can land together without losing results or definitions", async () => {
  const run = await push({ ...payload, id: "concurrent-saves", build: "Concurrent saves" });
  const items = [{ ...definitions[0], title: "Open the updated app" }, ...definitions.slice(1)];
  const [tick, note] = await Promise.all([
    owner.patch(itemPath(run, "launch"), { state: "pass" }),
    owner.patch(itemPath(run, "launch"), { note: "Opened the dashboard." }),
    push({ ...payload, id: run.id, build: run.build, items }),
  ]);
  ok(tick); ok(note);
  const saved = ok(await owner.get(`${OWNER}/${run.id}`)).items[0];
  assert.equal(saved.title, "Open the updated app");
  assert.equal(saved.state, "pass");
  assert.equal(saved.note, "Opened the dashboard.");
  ok(await owner.del(`${OWNER}/${run.id}`));
});

test("agent keys cannot write owner results, archive, or delete", async () => {
  const path = `${AGENT}/redlyn-9`;
  const original = ok(await agent("GET", path));
  assert.equal((await agent("DELETE", path)).status, 404);
  assert.equal((await agent("PATCH", path, { status: "archived" })).status, 404);
  assert.equal((await agent("PATCH", `${path}/items/launch`, { state: "fail" })).status, 404);
  assert.equal((await agent("DELETE", `${OWNER}/redlyn-9`)).status, 403);
  assert.equal((await agent("PATCH", `${OWNER}/redlyn-9`, { status: "archived" })).status, 403);
  assert.equal((await agent("PATCH", `${OWNER}/redlyn-9/items/launch`, { state: "fail" })).status, 403);
  assert.deepEqual(ok(await agent("GET", path)), original);
});

test("bad projects, invalid fields and oversized requests leave stored checklists alone", async () => {
  const before = ok(await owner.get(OWNER));
  for (const input of [
    { project: "Somewhere else" }, { project: "" }, { project: null }, { title: undefined }, { title: "\u0000\r\n" }, { title: "x".repeat(181) },
    { items: undefined }, { items: [] }, { items: [null] }, { items: [{ id: "item" }] },
    { items: [...definitions, definitions[0]] }, { items: [{ ...definitions[0], id: "../item" }] },
    { items: [{ ...definitions[0], optional: "yes" }] }, { items: [{ ...definitions[0], optional: true }] },
    { items: Array.from({ length: 201 }, (_, i) => ({ id: `check-${i}`, title: "Check" })) },
    { notes: "No list" }, { notes: Array(31).fill("Too many") }, { id: "Not a slug" },
  ]) {
    const r = await agent("POST", AGENT, { ...payload, ...input });
    assert.equal(r.status, input.project === "Somewhere else" ? 404 : 400, JSON.stringify(input).slice(0, 200));
  }
  assert.equal((await agent("POST", AGENT, { ...payload, summary: "x".repeat(1_000_000) })).status, 413);
  assert.equal((await agent("GET", `${AGENT}?status=other`)).status, 400);
  assert.equal((await agent("GET", `${AGENT}?project=no-such-project`)).status, 404);
  assert.equal((await owner.patch(`${OWNER}/redlyn-9/items/missing`, { state: "pass" })).status, 404);
  assert.equal((await owner.patch(`${OWNER}/redlyn-9/items/launch`, { state: "ready" })).status, 400);
  assert.equal((await owner.patch(`${OWNER}/redlyn-9/items/launch`, { note: "x".repeat(2_001) })).status, 400);
  assert.deepEqual(ok(await owner.get(OWNER)), before);
});

test("save remains local and private with the project folders offline", async () => {
  const off = projects + "-offline";
  renameSync(projects, off);
  try {
    assert.equal(ok(await owner.get(`${OWNER}?project=redlyn`)).counts.open, 2);
    assert.equal(ok(await owner.patch(`${OWNER}/redlyn-9/items/launch`, { note: "Saved offline." })).items[0].note, "Saved offline.");
    assert.equal(ok(await agent("GET", `${AGENT}/redlyn-9`)).items[0].note, "Saved offline.");
    const data = join(box.dir, "data");
    assert.equal(statSync(join(data, "project-checks.json")).mode & 0o777, 0o600);
    assert.ok(!readdirSync(data).some((name) => name.startsWith("project-checks.json.")));
  } finally { renameSync(off, projects); }
});

test("agent catalog exposes the checklist actions and the CLI accepts a checklist payload", async () => {
  const actions = ok(await agent("GET", "/os/api/agent/actions")).actions
    .filter((a: { name: string }) => a.name.startsWith("checks."));
  assert.deepEqual(actions.map(({ name, method, path }: any) => [name, method, path]), [
    ["checks.list", "GET", AGENT], ["checks.get", "GET", `${AGENT}/:id`], ["checks.push", "POST", AGENT],
  ]);
  const input = { ...payload, id: "cli-checks", build: "CLI build" };
  const { stdout } = await promisify(execFile)(process.execPath,
    [join(import.meta.dirname, "..", "scripts", "bwos.mjs"), "checks", "push", "--json", JSON.stringify(input)],
    { env: { ...sandboxEnv(box), BWOS_URL: box.base, BWOS_AGENT: "mira", BWOS_AGENT_KEY: AGENT_KEY } });
  const run = JSON.parse(stdout);
  assert.equal(run.id, input.id);
  await assertCrewRead(run);
});

test("MCP discovers all three tools and can push a build checklist", { timeout: 5_000 }, async () => {
  const env = { ...sandboxEnv(box), BWOS_URL: box.base, BWOS_AGENT: "mira", BWOS_AGENT_KEY: AGENT_KEY };
  const mcp = spawn(process.execPath, [join(import.meta.dirname, "..", "scripts", "bwos-mcp.mjs")], { env, stdio: ["pipe", "pipe", "ignore"] });
  const lines = createInterface({ input: mcp.stdout });
  const replies = lines[Symbol.asyncIterator]();
  let id = 0;
  const ask = async (method: string, params = {}) => {
    mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n");
    const line = await replies.next();
    assert.equal(line.done, false);
    const reply = JSON.parse(line.value);
    assert.equal(reply.id, id);
    assert.equal(reply.error, undefined);
    return reply.result;
  };
  try {
    const { tools } = await ask("tools/list");
    assert.deepEqual(tools.map((t: { name: string }) => t.name).filter((name: string) => name.startsWith("bwos_checks_")),
      ["bwos_checks_list", "bwos_checks_get", "bwos_checks_push"]);
    const input = { ...payload, id: "mcp-checks", build: "MCP build" };
    const result = await ask("tools/call", { name: "bwos_checks_push", arguments: input });
    assert.equal(result.isError, false);
    const run = JSON.parse(result.content[0].text);
    assert.equal(run.id, input.id);
    assert.deepEqual(ok(await owner.get(`${OWNER}/${run.id}`)), run);
  } finally {
    lines.close();
    mcp.kill();
  }
});

test("copied summary includes Pass, Fail, Left, and the build and item notes", () => {
  const run: CheckRun = {
    ...payload, id: "summary", status: "open", createdBy: "mira", updatedBy: "owner",
    createdAt: "2026-12-04T00:00:00.000Z", updatedAt: "2026-12-04T00:01:00.000Z",
    items: definitions.map((item, i) => ({ ...item, state: (["pass", "fail", ""] as const)[i], note: i === 1 ? "Couldn’t start.\nTry again." : "", updatedAt: null, updatedBy: null })),
  };
  assert.equal(formatCheckSummary(run), [
    "Phone smoke test", "Build 9", "1/3 passed · 1 failed · 1 left", "1/2 must-pass checks still need a pass",
    "", "What changed", "Trip recording updated.", "", "Notes", "- Try it on a phone.",
    "", "Pass (1)", "- First run — Open the app (Must pass)", "", "Fail (1)", "- Trips — Record a trip (Must pass)",
    "  Couldn’t start.", "  Try again.", "", "Left (1)", "- Trips — Check the trip color (Optional)",
  ].join("\n"));
});
