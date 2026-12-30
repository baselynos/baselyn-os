// A throwaway OS with made-up data AT SIZE, and a way to see how long one phone request holds the OS's one thread
// (the OS is one process: while a request holds it, every screen and every phone waits). Used by
// `node scripts/phone-load.ts` and test/app-line-pages-load.test.ts. Nothing here is real.
//   a Library of 20,000 files · a Files workspace 6 folders deep with 20,000 entries · 300 skills
//   2,000 content items (ideas, videos, X posts) · 5,000 jots · 30 projects with 3,000 files between them
import "../clock-on.ts"; // (first: its made-up times are on the test clock, test/clock.ts)
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Demo, Phone } from "./demo.ts";
import { sandboxEnv, type Box } from "../helpers.ts";
import { clockChild } from "../clock.ts";

const REPO = resolve(import.meta.dirname, "..", "..");
const NOW = Date.now(), H = 3_600_000;
export type Sizes = { library: number; files: number; skills: number; content: number; jots: number; projects: number };
export const FULL: Sizes = { library: 20_000, files: 20_000, skills: 300, content: 2_000, jots: 5_000, projects: 30 };

function put(path: string, body: string, ago = 0) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
  if (ago) utimesSync(path, new Date(NOW - ago), new Date(NOW - ago));
}
const pad = (n: number, width = 5) => String(n).padStart(width, "0");

function library(box: Box, files: number) {
  const kinds = ["png", "png", "md", "pdf", "mp3", "mp4"], perFolder = 250;
  for (let n = 0; n < files; n++) {
    const shelf = Math.floor(n / perFolder), ext = kinds[n % kinds.length];
    const at = join(box.library, `Shelf ${pad(shelf % 20, 2)}`, `Box ${pad(Math.floor(shelf / 20), 2)}`, `Sample file ${pad(n)}.${ext}`);
    put(at, "sample", n * 60_000);
    // every tenth one was made from a prompt, as Studio files them
    if (n % 10 === 0) writeFileSync(at + ".json", JSON.stringify({ prompt: `A made-up plate number ${n} on a bone board`, agent: "studio", ...(ext === "mp4" ? { preset: "video:sample" } : {}) }));
  }
}

function workspace(root: string, entries: number) {
  // 3 folders in every folder, 6 deep: 1,092 folders, and the files spread evenly through them
  const folders: string[] = [];
  const grow = (dir: string, depth: number) => { if (depth > 6) return; for (let i = 1; i <= 3; i++) { const next = join(dir, `Folder ${depth}-${i}`); mkdirSync(next, { recursive: true }); folders.push(next); grow(next, depth + 1); } };
  mkdirSync(root, { recursive: true });
  grow(root, 1);
  for (let n = 0; n < entries - folders.length; n++) writeFileSync(join(folders[n % folders.length], `Sample note ${pad(n)}.md`), "sample\n");
}

function skills(home: string, count: number) {
  const root = join(home, "skills"), usage: Record<string, object> = {};
  for (let n = 1; n <= count; n++) {
    const name = `sample-skill-${pad(n, 3)}`, kind = `kind-${pad(n % 12, 2)}`;
    put(join(root, kind, name, "SKILL.md"), `---\nname: ${name}\ndescription: Sample skill number ${n}, for the made-up bakery.\n---\n\n# ${name}\n\n${"A step. ".repeat(200)}\n`);
    usage[name] = { use_count: n % 40, view_count: n % 50, last_used_at: new Date(NOW - n * H).toISOString(), created_at: new Date(NOW - 300 * 24 * H).toISOString(), state: "active", pinned: false };
  }
  writeFileSync(join(root, ".usage.json"), JSON.stringify(usage));
  writeFileSync(join(root, ".bundled_manifest"), "");
}

function projects(root: string, count: number) {
  for (let n = 1; n <= count; n++) {
    const dir = join(root, `Sample client ${pad(n, 2)}`);
    put(join(dir, "project.json"), JSON.stringify({ name: `Sample client ${pad(n, 2)}`, kind: "client", color: "#feb019", status: n % 5 ? "active" : "done" }));
    for (let f = 1; f <= 50; f++) put(join(dir, "Docs", `Note ${pad(f, 2)}.md`), "sample\n", f * H);
    for (let f = 1; f <= 50; f++) put(join(dir, "Assets", "Images", `Picture ${pad(f, 2)}.png`), "sample", f * H);
  }
}

// content and jots go in through the OS's own modules, in a helper process that reads this sandbox's config and data
function throughModules(box: Box, sizes: Sizes) {
  const script = `
    const sizes = JSON.parse(process.env.SEED_SIZES);
    const jot = await import("./server/jot.ts"), content = await import("./server/content.ts"), x = await import("./server/x.ts");
    for (let n = 1; n <= sizes.jots; n++) jot.create({ kind: n % 9 === 0 ? "note" : "task", source: "typed", project: n % 4 === 0 ? "sample-client-" + String(1 + n % sizes.projects).padStart(2, "0") : undefined,
      text: "Sample jot " + n + ". Call Nadia back about the Friday order and confirm the flyer proof with Priya." }, "Alex");
    const videos = Math.round(sizes.content * 0.03), posts = Math.round(sizes.content * 0.02);
    for (let n = 1; n <= videos; n++) content.create({ title: "Sample video " + n, status: "script" });
    for (let n = 1; n <= posts; n++) x.create({ body: "Sample post " + n + " about the honey loaf.", why: "A made-up reason." }, "tomas");
    for (let n = 1; n <= sizes.content - videos - posts; n++) content.addIdea({ title: "Sample idea " + n, note: "One loaf, one line about it. ".repeat(6) });
    process.exit(0);`;
  const clock = clockChild(); // (its writes are on the test clock too)
  execFileSync(process.execPath, [...clock.args, "--input-type=module", "-e", script], { cwd: REPO, stdio: ["ignore", "ignore", "inherit"],
    env: { ...sandboxEnv(box), ...clock.env, BWOS_CONFIG: join(box.dir, "config.json"), BWOS_DATA: join(box.dir, "data"), BWOS_HERMES_HOME: join(box.dir, "hermes"), HOME: join(box.dir, "hermes"),
      BWOS_PREVIEWS: "off", NODE_ENV: "test", SEED_SIZES: JSON.stringify(sizes) } });
}

/** The made-up OS at size. `lagFile`: where the OS writes each hold of its thread (./lag.mjs). */
export const loadDemo = (sizes: Sizes, lagFile: string): Demo => ({
  config(cfg, box) {
    cfg.hermes = { api: "", profiles: [{ id: "default", name: "Juno" }, { id: "tomas", name: "Tomas" }] };
    cfg.workspaces = [{ name: "Workshop", path: join(box.dir, "workshop") }];
    cfg.projects = { roots: [{ path: join(box.dir, "clients"), kind: "client" }] };
    cfg.features = { ...cfg.features, school: true, pages: true };
  },
  seed(box) {
    mkdirSync(join(box.dir, "bin"), { recursive: true });
    for (const tool of ["systemctl", "crontab"]) { writeFileSync(join(box.dir, "bin", tool), "#!/bin/sh\nexit 1\n"); chmodSync(join(box.dir, "bin", tool), 0o755); }
    library(box, sizes.library);
    workspace(join(box.dir, "workshop"), sizes.files);
    skills(join(box.dir, "hermes"), sizes.skills);
    projects(join(box.dir, "clients"), sizes.projects);
    throughModules(box, sizes);
  },
  env: (box) => ({ BWOS_HERMES_HOME: join(box.dir, "hermes"), HOME: join(box.dir, "hermes"), TZ: "UTC", OPENROUTER_API_KEY: "", BWOS_SPEND_PY: "false", BWOS_PREVIEWS: "off",
    PATH: `${join(box.dir, "bin")}:${process.env.PATH}`, BWOS_LAG_FILE: lagFile, NODE_OPTIONS: `--import=${join(import.meta.dirname, "lag.mjs")}` }),
});

const holds = (lagFile: string) => !existsSync(lagFile) ? [] : readFileSync(lagFile, "utf8").split("\n").filter(Boolean).map((line) => { const [at, ms] = line.split(" ").map(Number); return { at, ms }; });
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

export type Held = { ms: number; longest: number; after: number; refused?: string };
/** Run one request and say how long it took, the longest the OS's thread was held while it ran, and the longest
 *  hold in the `settle` ms after it (work a request leaves running behind it counts too). */
export async function measure(lagFile: string, run: () => Promise<unknown>, settle = 400): Promise<Held> {
  await sleep(30);
  const from = Date.now();
  let refused: string | undefined;
  try { await run(); } catch (error) { refused = String((error as Error)?.message ?? error); } // (measured all the same, and said: see measureAll)
  const until = Date.now();
  await sleep(settle);
  const all = holds(lagFile), worst = (list: { ms: number }[]) => Math.round(list.reduce((most, hold) => Math.max(most, hold.ms), 0));
  // a hold is written down when it ends, so one that ended within the request's time (and a beat after) is the request's
  return { ms: until - from, longest: worst(all.filter((hold) => hold.at >= from && hold.at <= until + 5)), after: worst(all.filter((hold) => hold.at > until + 5 && hold.at <= until + settle)), ...(refused ? { refused } : {}) };
}

/** `os.areas`, Today, Jot's list and every listed area's first page: cold (the first ask after the OS starts), then
 *  warm (asked again `rest` ms later, the worst of three). With `rest` over a minute every short-lived cache has run
 *  out by then, so "warm" also shows what a request costs when it has to read again. */
export async function measureAll(test: Phone, lagFile: string, say: (line: string) => void = () => {}, rest = 3000) {
  const calls: [string, () => Promise<unknown>][] = [["os.areas", () => test.areas()], ["today.get", () => test.call("today.get", { v: 2 })], ["jot.list", () => test.call("jot.list", {})]];
  const first = new Map<string, Held>();
  for (const [what, run] of calls) first.set(what, await measure(lagFile, run, 1500));
  for (const area of (await test.areas()).filter((listed) => listed.page)) {
    calls.push([area.id, () => test.page(area.id)]);
    first.set(area.id, await measure(lagFile, () => test.page(area.id), 1500));
  }
  await sleep(rest);
  // Median of three warm samples: a genuine thread-blocking bug blocks every warm call, whereas a single OS-scheduler
  // or GC preemption on a busy shared machine won't flake the whole run. Any refusal still surfaces.
  const again = async (run: () => Promise<unknown>) => {
    const samples: Held[] = [];
    for (let i = 0; i < 3; i++) samples.push(await measure(lagFile, run));
    const refused = samples.find((h) => h.refused)?.refused;
    samples.sort((a, b) => (a.longest + a.after) - (b.longest + b.after));
    const mid = samples[1];
    return refused ? { ...mid, refused } : mid;
  };
  const out: { what: string; cold: Held; warm: Held }[] = [];
  for (const [what, run] of calls) out.push({ what, cold: first.get(what)!, warm: await again(run) });
  // a page that was refused was not measured at all: the numbers only count when every request was answered
  const refused = out.flatMap((row) => [row.cold.refused, row.warm.refused].filter(Boolean).map((why) => `${row.what}: ${why}`));
  if (refused.length) throw new Error(`These requests were refused, so nothing was measured: ${refused.join("; ")}`);
  for (const row of out) say(`${row.what.padEnd(12)} cold ${String(row.cold.longest).padStart(5)} ms held (${String(row.cold.ms).padStart(5)} ms to answer, ${String(row.cold.after).padStart(4)} after)   warm ${String(row.warm.longest).padStart(4)} ms held (${String(row.warm.ms).padStart(4)} ms to answer, ${String(row.warm.after).padStart(3)} after)`);
  return out;
}
