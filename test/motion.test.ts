// Studio → Motion against the real server, with a fake model CLI (standing in for both Claude Code and Codex), a fake
// preview builder and a fake renderer, so no Chrome or Remotion install is needed: the job folder is built from the
// skill, the model is boxed in, one run at a time, a version is built for the Edit Bay first (a failed build goes back
// to the model once) and rendered only on request, cancel and time limits kill what's running, and only files inside
// a job's own folder are served. The Edit Bay's notes, stage and agent reads: test/edit-bay.test.ts.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ChildProcess } from "node:child_process";
import sharp from "sharp";
import { client, sandbox, start, stop, type Box } from "./helpers.ts";

const FIX = resolve(import.meta.dirname, "fixtures");
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, log = "", env: Record<string, string> = {};
const st: Record<string, any> = {};

// a pocket-size copy of the two Field Manual skills
function skills(root: string) {
  const w = (rel: string, body: string) => { mkdirSync(join(root, rel, ".."), { recursive: true }); writeFileSync(join(root, rel), body); };
  w("remotion-field-manual/SKILL.md", "# Remotion Field Manual (test)\nSix verbs. Holds dominate.\n");
  w("remotion-field-manual/reference/package.json", "{}\n");
  w("remotion-field-manual/reference/src/index.ts", "registerRoot(RemotionRoot);\n");
  w("remotion-field-manual/reference/src/Root.tsx", "// the worked example: OpBrief\n");
  w("remotion-field-manual/reference/src/brand.ts", "export const C = {};\n");
  w("remotion-field-manual/reference/src/components/FieldManual.tsx", "export const OpTag = () => null;\n");
  w("remotion-field-manual/reference/renders/title-card-held.png", "png");
  w("remotion-field-manual/reference/node_modules/junk/index.js", "x");
  w("hyperframes-field-manual/SKILL.md", "# HyperFrames Field Manual (test)\n");
  w("hyperframes-field-manual/reference/index.html", '<div id="root" data-composition-id="main" data-start="0" data-width="1920" data-height="1080" data-duration="8"></div>\n');
  w("hyperframes-field-manual/reference/fonts/Barlow-Regular.ttf", "ttf");
  w("hyperframes-field-manual/reference/vendor/gsap.min.js", "/*! GSAP https://gsap.com */ window.gsap = {};\n");
}

const until = async <T,>(fn: () => Promise<T> | T, ok: (v: T) => boolean, ms = 20_000) => {
  const t = Date.now();
  for (;;) {
    const v = await fn();
    if (ok(v)) return v;
    if (Date.now() - t > ms) throw new Error("timed out waiting: " + JSON.stringify(v).slice(0, 800));
    await new Promise((r) => setTimeout(r, 60));
  }
};
const job = (id: string) => api.get(`/os/api/studio/motion/${id}`).then((r) => r.data);
const settled = (id: string, n = 1) => until(() => job(id), (j) => j.runs?.length >= n && ["ready", "done", "failed", "canceled"].includes(j.runs[n - 1].status));
// Render a version that's ready, and wait until it's done (or back to ready, with why it didn't render)
const rendered = async (id: string, n = 1) => {
  const r = await api.post(`/os/api/studio/motion/${id}/render`, { n });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return until(() => job(id), (j) => j.runs[n - 1].status === "done" || (j.runs[n - 1].status === "ready" && !!j.runs[n - 1].renderError));
};
const logged = (kind: string) => readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith(kind + " ")).map((l) => JSON.parse(l.slice(kind.length + 1)));
const dead = (pid: number) => { try { process.kill(pid, 0); return false; } catch { return true; } };
const make = (b: Record<string, unknown>) => api.post("/os/api/studio/motion", { engine: "remotion", aspect: "16:9", seconds: 3, via: "claude", ...b });
const work = (id: string) => join(box.dir, "data", "motion", id, "work");

before(async () => {
  box = await sandbox();
  skills(join(box.dir, "skills"));
  await sharp({ create: { width: 64, height: 64, channels: 3, background: "#FEB019" } }).png().toFile(join(box.library, "Inbox", "Bruce", "ref.png"));
  log = join(box.dir, "fake.log");
  writeFileSync(log, "");
  env = {
    BWOS_MOTION_SKILLS: join(box.dir, "skills"), BWOS_MOTION_RENDER_CMD: join(FIX, "fake-render.mjs"), BWOS_MOTION_TOOLS_CMD: join(FIX, "fake-motion-tools.mjs"),
    BWOS_CLAUDE_BIN: join(FIX, "fake-motion-model.mjs"), BWOS_CODEX_BIN: join(FIX, "fake-motion-model.mjs"), FAKE_LOG: log,
    // npm's settings, as a service might have them: only `npm ci` gets them (server/motion.ts), never the writer or a render
    npm_config_cache: join(box.dir, "npm-cache"), NPM_CONFIG_REGISTRY: "https://registry.example/",
    BWOS_MOTION_RENDER_TIMEOUT_MS: "1500", BWOS_MOTION_WRITE_TIMEOUT_MS: "20000", BWOS_NOTIFY_SLOW_MS: "0", // every run counts as one that took a while
  };
  srv = await start(box, env);
  api = client(box);
  await until(() => api.get("/os/api/thinkers"), (r) => r.data.find((t: any) => t.id === "codex")?.models?.length > 0); // read in the background
});
after(async () => { if (srv) await stop(srv); });

test("a Remotion job: folder built from the skill, brand art + refs, node_modules linked to the one shared install, built for the Edit Bay, then rendered and filed on request", async () => {
  const s = (await api.get("/os/api/studio/motion")).data;
  assert.deepEqual(s.engines.map((e: any) => [e.id, e.ok]), [["remotion", true], ["hyperframes", true]]);
  assert.deepEqual(s.helpers.map((h: any) => h.id).sort(), ["claude", "codex"]);
  assert.deepEqual(s.shapes.map((x: any) => x.id), ["16:9", "9:16", "1:1"]);
  const r = await make({ prompt: "A 4-second lower third: BRUCE WORKS / OP-01 launch week", aspect: "9:16", seconds: 4, model: "sonnet", refs: ["Inbox/Bruce/ref.png", "Inbox/Bruce/nope.png"] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  let j = await settled(r.data.id), v = j.runs[0];
  const w = work(j.id), dir = join(w, "..");
  assert.equal(v.status, "ready", v.error);

  // the skill's starter project (not its node_modules or sample renders), the skill, the brand art, the owner's reference
  for (const f of ["SKILL.md", "BRIEF.md", "src/index.ts", "src/brand.ts", "src/components/FieldManual.tsx", "public/bots/otto.png", ...(existsSync(join(FIX, "../../public/brand/bruce-full.jpg")) ? ["public/brand/bruce-full.jpg"] : []), "public/brand/logo-reversed.svg", "public/otto.png"]) assert.ok(existsSync(join(w, f)), f);
  assert.ok(!existsSync(join(w, "renders")));
  assert.ok(lstatSync(join(w, "node_modules")).isSymbolicLink(), "node_modules is a link, not a copy");
  assert.equal(readlinkSync(join(w, "node_modules")), join("..", "..", "_remotion-base", "node_modules"));
  assert.deepEqual(readdirSync(join(w, "public/refs")), ["1-ref.png"], "only real Library images become references");
  assert.match(readFileSync(join(w, "src/job.ts"), "utf8"), /width: 1080, height: 1920, fps: 30, durationInFrames: 120/);
  const brief = readFileSync(join(w, "BRIEF.md"), "utf8");
  for (const re of [/OP-01 launch week/, /1080×1920 \(9:16/, /4 s = 120 frames/, /staticFile\('refs\/1-ref\.png'\)/, /64px gutters/]) assert.match(brief, re);

  // Claude Code: file tools only, scoped to its folder; no settings, MCP servers or skills; the doctrine in the prompt
  const call = logged("ARGS").at(-1), a = call.args.join(" ");
  assert.equal(call.cli, "claude");
  for (const names of logged("ENV")) assert.deepEqual(names.filter((k: string) => /^npm_config_|^NPM_CONFIG_/.test(k)), [], "npm's settings go to npm ci alone, never to the model CLI");
  assert.equal(call.cwd, realpathSync(w));
  assert.match(a, /--tools Read,Write,Edit,Glob,Grep --allowedTools Read\(\.\/\*\*\) Write\(\.\/\*\*\) Edit\(\.\/\*\*\) Glob\(\.\/\*\*\) Grep\(\.\/\*\*\)/);
  for (const flag of ["--permission-mode dontAsk", "--strict-mcp-config", "--disable-slash-commands", "--model claude-sonnet-5", "Write(./node_modules/**)"]) assert.ok(a.includes(flag), flag); // the old name "sonnet" → its version
  assert.equal(call.args[call.args.indexOf("--setting-sources") + 1], "", "no settings files → no hooks, no extra permissions");
  assert.ok(!a.includes("--no-session-persistence"), "the session is saved, so Claude Code's usage is counted");
  assert.doesNotMatch(a, /Bash|WebFetch|WebSearch|bypassPermissions|dangerously/);
  const prompt = logged("PROMPT").at(-1);
  for (const re of [/no shell and no network/, /=== SKILL\.md/, /Six verbs/, /--- src\/Root\.tsx ---\n\/\/ the worked example/, /Make version 1 now/]) assert.match(prompt, re);

  // built for the Edit Bay (the preview page, a poster from the held frame), by a builder that never sees the OS's
  // secrets; nothing rendered or filed yet
  const built = logged("BUNDLE").at(-1), drawn = logged("STILLS").at(-1);
  assert.deepEqual([built.marker, built.secret, drawn.secret], ["FAKE-GOOD v1", false, false]);
  assert.deepEqual(drawn.frames, [0, 59, 113], "the first, middle and held last frames are drawn as the check");
  assert.deepEqual([v.preview, v.comp, v.posterFile, v.file, v.video], ["preview/v1", "Main", "renders/v1.jpg", null, null]);
  assert.ok(existsSync(join(dir, "preview/v1/index.html")) && existsSync(join(dir, "renders/v1.jpg")));
  assert.ok(!logged("RENDER").length, "nothing is rendered until Bruce says");
  assert.equal((await api.post(`/os/api/studio/motion/${j.id}/render`, { n: 2 })).status, 404);

  // rendered at the job's size, from the very preview it played, by a renderer that never sees the OS's secrets;
  // kept, versioned and filed
  j = await rendered(j.id, 1);
  v = j.runs[0];
  assert.equal(v.status, "done", v.renderError);
  const rendering = logged("RENDER").at(-1);
  assert.deepEqual(rendering.env, { width: "1080", height: "1920", fps: "30", frames: "120" });
  assert.equal(rendering.secret, false);
  assert.deepEqual(rendering.npm, [], "npm's settings never reach a render");
  assert.equal(realpathSync(rendering.work), realpathSync(join(dir, "preview/v1")), "the render renders the preview Bruce watched");
  assert.equal((await api.post(`/os/api/studio/motion/${j.id}/render`, { n: 1 })).status, 409, "rendered once is enough");
  assert.equal(v.by, "claude (claude-claude-sonnet-5-fake)"); // the fake names itself after --model, now the version
  assert.deepEqual([v.file, v.posterFile], ["renders/v1.mp4", "renders/v1.jpg"]);
  for (const f of ["renders/v1.mp4", "renders/v1.jpg", "versions/v1/src/Root.tsx", "versions/v1/BRIEF.md"]) assert.ok(existsSync(join(dir, f)), f);
  assert.ok(!existsSync(join(dir, "versions/v1/SKILL.md")), "files copied in untouched aren't snapshotted");
  assert.match(v.video, /^Inbox\/Studio\/Motion\/\d{4}-\d\d-\d\d_a-4-second-lower-third-bruce-works-op-01-v1__motion\.mp4$/);
  const lib = (await api.get("/os/api/library/list?folder=Inbox/Studio/Motion")).data;
  const mp4 = lib.find((x: any) => x.path === v.video);
  assert.deepEqual([mp4.type, mp4.meta.engine, mp4.meta.jobId, mp4.meta.via, mp4.meta.model, mp4.meta.aspect], ["video", "remotion", `${j.id}/v1`, "claude", "claude-claude-sonnet-5-fake", "9:16"]);
  assert.ok(lib.some((x: any) => x.path === v.poster && x.type === "image"), "the poster frame is filed too");
  st.job = j;
});

test("only files inside a job's own folder are served, sandboxed", async () => {
  const id = st.job.id, f = (rel: string) => api.raw("GET", `/os/api/studio/motion/${id}/file?rel=${encodeURIComponent(rel)}`);
  const ok = await f("renders/v1.mp4");
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("content-type"), "video/mp4");
  assert.match(ok.headers.get("content-security-policy") ?? "", /sandbox/);
  // make the shared install exist, so following work/node_modules would really lead somewhere
  mkdirSync(join(box.dir, "data/motion/_remotion-base/node_modules"), { recursive: true });
  writeFileSync(join(box.dir, "data/motion/_remotion-base/node_modules/x.txt"), "outside");
  for (const bad of ["../../library-meta.json", "/etc/passwd", "work/node_modules/x.txt", "../_remotion-base/node_modules/x.txt", "work/../../../config.json", "renders"]) {
    const r = await f(bad);
    assert.ok(r.status === 400 || r.status === 404, `${bad} → ${r.status}`);
    assert.notEqual(r.data, "outside");
  }
  rmSync(join(box.dir, "data/motion/_remotion-base"), { recursive: true });
  assert.equal((await api.get("/os/api/studio/motion/..%2F..%2Fdata/file?rel=job.json")).status, 404);
  assert.equal((await api.get("/os/api/studio/motion/zzzzzzzz")).status, 404);
});

test("input is bounded: prompt size, length, shape, engine, helper — and a model that isn't on the list never reaches the CLI", async () => {
  for (const [patch, re] of [
    [{ prompt: "" }, /describe/], [{ prompt: "x".repeat(4001) }, /under 4000/], [{ seconds: 0 }, /1–60/], [{ seconds: 61 }, /1–60/],
    [{ seconds: "abc" }, /1–60/], [{ aspect: "4:3" }, /shape/], [{ engine: "blender" }, /Remotion or HyperFrames/],
    [{ via: "bash" }, /unknown helper "bash" — pick Codex or Claude/], [{ via: "mira" }, /pick Codex or Claude/], [{ saveTo: "@codex" }, /source|Library folder|unknown/],
  ] as [Record<string, unknown>, RegExp][]) {
    const r = await make({ prompt: "fine", ...patch });
    assert.equal(r.status, 400, JSON.stringify(patch));
    assert.match(r.data.error, re);
  }
  const r = await make({ prompt: "model check", via: "codex", model: "--dangerous; rm -rf /" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.runs[0].model, "");
  await settled(r.data.id);
  assert.doesNotMatch(JSON.stringify(logged("ARGS").at(-1).args), /dangerous/);
});

test("Codex writes a HyperFrames piece with its shell, apps, plugins and hooks off; the server holds the root to the job's size", async () => {
  const r = await make({ prompt: "An animated checklist of the 4 minimum-loadout items", engine: "hyperframes", aspect: "1:1", seconds: 6, via: "codex", model: "gpt-6-astra", refs: ["Inbox/Bruce/ref.png"] });
  const j = await settled(r.data.id), v = j.runs[0], w = work(j.id);
  assert.equal(v.status, "ready", v.error);
  assert.equal(v.by, "codex (gpt-6-astra)");
  const a: string[] = logged("ARGS").filter((c) => c.cli === "codex").at(-1).args, s = a.join(" ");
  for (const f of ["shell_tool", "unified_exec", "apps", "plugins", "hooks", "view_image", "image_generation"]) assert.ok(s.includes(`--disable ${f}`), f);
  assert.equal(a[a.indexOf("-s") + 1], "workspace-write");
  assert.equal(realpathSync(a[a.indexOf("-C") + 1]), realpathSync(w));
  assert.equal(a[a.indexOf("-m") + 1], "gpt-6-astra");
  for (const flag of ["--ignore-user-config", "--ignore-rules", "--ephemeral", 'web_search="disabled"', "project_doc_max_bytes=0"]) assert.ok(s.includes(flag), flag);
  assert.ok(a[a.indexOf("-i") + 1].endsWith("assets/refs/1-ref.png"), "the reference is attached");
  assert.deepEqual(a.slice(-2), ["--", "-"], "the prompt comes on stdin, after the images");
  // the fake wrote 640×360 / 99 s — the server held the root to 1080×1080, 6 s
  assert.match(readFileSync(join(w, "index.html"), "utf8"), /data-start="0" data-width="1080" data-height="1080" data-duration="6"/);
  assert.ok(v.adjusted.some((x: string) => x.includes('data-duration="6"')));
  assert.ok(existsSync(join(w, "vendor/gsap.min.js")) && existsSync(join(w, "fonts/Barlow-Regular.ttf")) && existsSync(join(w, "assets/bots/mira.png")));
  assert.ok(!existsSync(join(w, "node_modules")), "HyperFrames jobs don't link the Remotion install");
  // its preview is the project as written (pinned), copied: what the Edit Bay plays and Render renders
  assert.match(readFileSync(join(w, "../preview/v1/index.html"), "utf8"), /data-duration="6"/);
  assert.ok(existsSync(join(w, "../preview/v1/vendor/gsap.min.js")) && !existsSync(join(w, "../preview/v1/node_modules")));
  assert.deepEqual(logged("STILLS").at(-1).frames, [0, 89, 173]);
  const prompt = logged("PROMPT").at(-1);
  assert.match(prompt, /--- index\.html ---/);
  assert.doesNotMatch(prompt, /--- vendor\/gsap/);
  assert.match(prompt, /data-width="1080" data-height="1080" data-duration="6"/);
});

test("a preview that won't build goes back to the model once, with the error; a second failure fails clearly; network use never reaches the builder", async () => {
  const v = (await settled((await make({ prompt: "Stat shot BREAK ONCE" })).data.id)).runs[0];
  assert.equal(v.status, "ready", v.error);
  assert.equal(v.fixed, true);
  const fix = logged("PROMPT").at(-1);
  assert.match(fix, /THE BUILD FAILED/);
  assert.match(fix, /SyntaxError: Unexpected token \(BROKEN\) in src\/Root\.tsx:3:1/);
  assert.doesNotMatch(fix, /Bundling 100%/, "progress lines are trimmed from the error");
  assert.equal(logged("BUNDLE").at(-1).marker, "FAKE-GOOD v1 fixed");

  const v2 = (await settled((await make({ prompt: "Stat shot BREAK ALWAYS" })).data.id)).runs[0];
  assert.equal(v2.status, "failed");
  assert.equal(v2.fixed, true);
  assert.match(v2.error, /still didn't build after one fix[\s\S]*BROKEN/);
  assert.equal(v2.preview, null);

  const builds = logged("BUNDLE").length;
  const v3 = (await settled((await make({ prompt: "Title card NETWORK ONCE" })).data.id)).runs[0];
  assert.equal(v3.status, "ready", v3.error);
  assert.equal(v3.fixed, true);
  assert.match(logged("PROMPT").at(-1), /src\/Root\.tsx reaches for the network \(fetch\(/);
  assert.equal(logged("BUNDLE").length, builds + 1, "only the fixed composition was built");

  // a composition that throws when a frame is drawn: caught by the check, back to the model once
  const v4 = (await settled((await make({ prompt: "Data card THROWS ONCE" })).data.id)).runs[0];
  assert.equal(v4.status, "ready", v4.error);
  assert.equal(v4.fixed, true);
  assert.match(logged("PROMPT").at(-1), /THE BUILD FAILED[\s\S]*Cannot read properties of undefined/);
  // and one that's built at the wrong size goes back too, saying what it has to be
  const v5 = (await settled((await make({ prompt: "Oops WRONG_SIZE" })).data.id)).runs[0];
  assert.equal(v5.status, "failed");
  assert.match(v5.error, /is 640×360, 30 fps, 90 frames\. It has to take \{\.\.\.JOB\} from src\/job\.ts: 1920×1080, 30 fps, 90 frames/);
});

test("config and agent files a renderer or CLI would load are removed; a model that changes nothing fails", async () => {
  const j = await settled((await make({ prompt: "Outro SNEAKY" })).data.id), v = j.runs[0];
  assert.equal(v.status, "ready", v.error);
  for (const f of [".claude", ".env", "remotion.config.ts"]) assert.ok(!existsSync(join(work(j.id), f)), f);
  assert.deepEqual(v.adjusted.sort(), ["removed .claude", "removed .env", "removed remotion.config.ts"]);
  const lazy = (await settled((await make({ prompt: "LAZY" })).data.id)).runs[0];
  assert.equal(lazy.status, "failed");
  assert.match(lazy.error, /finished without changing the composition/);
});

test("Revise: the same folder, a new version, every old one kept", async () => {
  const id = st.job.id, w = work(id);
  const r = await api.post(`/os/api/studio/motion/${id}/revise`, { feedback: "Make the tag bigger" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.n, 2);
  let [v1, v2] = (await settled(id, 2)).runs;
  assert.equal(v2.status, "ready", v2.error);
  assert.deepEqual([v2.via, v2.model], ["claude", "claude-sonnet-5"], "same helper and model unless Bruce picks another (\"sonnet\" kept as its version)");
  for (const f of ["renders/v1.mp4", "renders/v2.jpg", "preview/v1", "preview/v2"]) assert.ok(existsSync(join(w, "..", f)), f);
  assert.ok(!existsSync(join(w, "../renders/v2.mp4")), "not rendered until Bruce says");
  [v1, v2] = (await rendered(id, 2)).runs;
  assert.match(readFileSync(join(w, "../versions/v1/src/Root.tsx"), "utf8"), /FAKE-GOOD v1/);
  assert.match(readFileSync(join(w, "../versions/v2/src/Root.tsx"), "utf8"), /FAKE-GOOD v2/);
  assert.match(v2.video, /-v2__motion\.mp4$/);
  assert.notEqual(v1.video, v2.video);
  const p = logged("PROMPT").at(-1);
  for (const re of [/Bruce watched version 1 and wants this for version 2/, /Make the tag bigger/, /--- src\/Root\.tsx ---\n\/\/ FAKE-GOOD v1/, /v2 — Bruce: “Make the tag bigger”/]) assert.match(p, re);
  const v3 = await api.post(`/os/api/studio/motion/${id}/revise`, { feedback: "Now the Codex take", via: "codex", model: "gpt-6-sol" });
  assert.equal((await settled(id, 3)).runs[2].by, "codex (gpt-6-sol)", JSON.stringify(v3.data));
  const blank = await api.post(`/os/api/studio/motion/${id}/revise`, { feedback: " " });
  assert.equal(blank.status, 400);
  assert.match(blank.data.error, /leave a note on a frame first/);
});

test("one run at a time: the next waits in the queue; cancel stops the running model, or drops a queued run before it starts", async () => {
  rmSync(log + ".model.pid", { force: true });
  const a = (await make({ prompt: "Long one HANG_WRITE" })).data;
  await until(() => job(a.id), (j) => j.runs[0].status === "writing");
  const pid = Number(await until(() => (existsSync(log + ".model.pid") ? readFileSync(log + ".model.pid", "utf8") : ""), Boolean));
  const b = (await make({ prompt: "Waits its turn" })).data, c = (await make({ prompt: "Also waits" })).data;
  assert.equal((await job(b.id)).runs[0].status, "queued");
  assert.equal((await api.get("/os/api/studio/motion")).data.queued, 2);
  assert.equal((await api.post(`/os/api/studio/motion/${a.id}/revise`, { feedback: "more" })).status, 409, "no revising while it works");
  assert.equal((await api.post(`/os/api/studio/motion/${c.id}/cancel`)).status, 200);
  assert.equal((await job(c.id)).runs[0].status, "canceled");
  assert.equal((await api.post(`/os/api/studio/motion/${a.id}/cancel`)).status, 200);
  assert.equal((await settled(a.id)).runs[0].status, "canceled");
  await until(() => dead(pid), Boolean, 8000);
  assert.equal((await settled(b.id)).runs[0].status, "ready", "the queue moves on");
  assert.ok(!logged("PROMPT").some((p: string) => p.includes("Also waits")), "the canceled queued run never started");
  assert.equal((await api.post(`/os/api/studio/motion/${c.id}/cancel`)).status, 409);
});

test("a render that never finishes is killed at the time limit; the version stays ready, saying why", async () => {
  rmSync(log + ".render.pid", { force: true });
  const id = (await settled((await make({ prompt: "Endless HANG_RENDER" })).data.id)).id;
  const v = (await rendered(id, 1)).runs[0];
  assert.equal(v.status, "ready");
  assert.match(v.renderError, /render took longer than 2 s and was stopped/);
  assert.equal(v.fixed, false, "a render isn't sent back to the model: it already built and drew its frames");
  await until(() => dead(Number(readFileSync(log + ".render.pid", "utf8"))), Boolean, 8000);
});

test("the history survives a restart; a run cut off by it is marked failed, never re-run", async () => {
  rmSync(log + ".model.pid", { force: true });
  const a = (await make({ prompt: "Cut off HANG_WRITE" })).data;
  const pid = Number(await until(() => (existsSync(log + ".model.pid") ? readFileSync(log + ".model.pid", "utf8") : ""), Boolean));
  await stop(srv);
  await until(() => dead(pid), Boolean, 8000); // the OS takes what it was running down with it
  srv = await start(box, env);
  const j = await job(a.id);
  assert.equal(j.runs[0].status, "failed");
  assert.match(j.runs[0].error, /restarted/);
  const list = (await api.get("/os/api/studio/motion")).data.jobs;
  assert.ok(list.some((x: any) => x.id === st.job.id && x.runs.length === 3 && x.runs.map((r: any) => r.status).join() === "done,done,ready"));
  assert.ok(!("trusted" in list[0]));
});

test("a version that finishes or fails raises a Studio notification (one line, a link to it); a canceled one doesn't", async () => {
  const studio = async () => ((await api.get("/os/api/notify?limit=200")).data.items as any[]).filter((n) => n.category === "studio");
  const ok = (await make({ prompt: "Notify me when it's done" })).data, bad = (await make({ prompt: "Notify me BREAK ALWAYS" })).data;
  await settled(ok.id);
  await settled(bad.id);
  const n = await studio();
  const a = n.find((x) => x.url === `/?studio=bay&job=${ok.id}`), b = n.find((x) => x.url === `/?studio=bay&job=${bad.id}`);
  assert.deepEqual([a?.title, a?.body], ["Motion v1 ready to review", "Notify me when it's done"]);
  assert.deepEqual([b?.title, b?.body], ["Motion v1 failed", "Notify me BREAK ALWAYS — the preview still didn't build after one fix:"], "the first line of the error, not the build log");
  await rendered(ok.id, 1);
  assert.ok((await studio()).some((x) => x.url === `/?studio=bay&job=${ok.id}` && x.title === "Motion v1 rendered"), "a render that finished says so");
  const c = (await make({ prompt: "Stopped by hand HANG_WRITE" })).data;
  await until(() => job(c.id), (j) => j.runs[0].status === "writing");
  await api.post(`/os/api/studio/motion/${c.id}/cancel`);
  assert.equal((await settled(c.id)).runs[0].status, "canceled");
  assert.ok(!(await studio()).some((x) => x.url === `/?studio=bay&job=${c.id}`), "canceled: Bruce did that himself");
});
