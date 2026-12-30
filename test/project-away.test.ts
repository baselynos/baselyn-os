// "There's no such project" and "the project folders can't be reached" are two answers: an agent told the first gives the
// work up or files it somewhere else, one told the second tries again. Everywhere a project is looked up by its id or its
// name (server/projects.ts absent), with the share gone and with it there.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sandbox, useSandbox, type Box } from "./helpers.ts";

let box: Box, nas: string, looks: [string, (name: string) => unknown][], projects: typeof import("../server/projects.ts");
const code = (f: () => unknown) => { try { f(); return 200; } catch (e: any) { return e.code ?? e.status ?? String(e); } };
before(async () => {
  box = await sandbox();
  nas = join(box.dir, "nas");
  const cfg = JSON.parse(readFileSync(join(box.dir, "config.json"), "utf8"));
  cfg.projects = { roots: [{ path: join(nas, "20 - Business"), kind: "mine" }] };
  writeFileSync(join(box.dir, "config.json"), JSON.stringify(cfg));
  useSandbox(box);
  projects = await import("../server/projects.ts");
  const [checks, collab, office, instagram] = await Promise.all([import("../server/checks.ts"), import("../server/project-collab.ts"), import("../server/office.ts"), import("../server/instagram.ts")]);
  looks = [
    ["the project itself", (n) => projects.get(n)],
    ["build checks", (n) => checks.list(new URLSearchParams({ project: n }), "all")],
    ["a project's own pages", (n) => collab.projectFor(n)],
    ["an agent's, by name", (n) => collab.projectFor(n, true)],
    ["an agent's PDF", (n) => office.agentPdf("juno", { project: n, path: "Docs/a.pdf" })],
    ["Instagram", (n) => instagram.rootFor(n)],
  ];
});
after(() => { if (box) rmSync(box.dir, { recursive: true, force: true }); });
/** The folders as they are now, once the list is old enough to be read again. */
const reread = async () => { await new Promise((r) => setTimeout(r, 3100)); await projects.settle(); return projects.list(); };
const all = (name: string) => Object.fromEntries(looks.map(([what, f]) => [what, code(() => f(name))]));

test("the share away: every look for a project says it can't be reached; there: that there's no such project; its folder a link: 503 again", async () => {
  assert.deepEqual(new Set(Object.values(all("kitchen"))), new Set([503]), `away: ${JSON.stringify(all("kitchen"))}`);
  const root = join(nas, "20 - Business");
  mkdirSync(join(root, "Kitchen"), { recursive: true });
  assert.ok((await reread()).some((p) => p.id === "kitchen"));
  for (const [what, got] of Object.entries(all("nowhere"))) assert.ok(got === 400 || got === 404, `${what}: ${got}`);
  renameSync(join(root, "Kitchen"), join(box.dir, "elsewhere"));
  symlinkSync(join(box.dir, "elsewhere"), join(root, "Kitchen"));
  await reread();
  assert.deepEqual(new Set(Object.values(all("kitchen"))), new Set([503]), `a link: ${JSON.stringify(all("kitchen"))}`);
});
