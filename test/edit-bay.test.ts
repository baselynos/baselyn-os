// Studio → Edit Bay against the real server (fake writer, fake preview builder and renderer, as in test/motion.test.ts):
// notes pinned to frames and their pictures, sending them to the writer and what it says about each, checking the
// fixes, what can and can't change once a note is sent, Render on request, older previews let go, the live preview's
// stage ticket (sandboxed, no network, the bridge added, no login), and the read-only agent routes.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ChildProcess } from "node:child_process";
import sharp from "sharp";
import { AGENT_KEY, client, sandbox, start, stop, type Box } from "./helpers.ts";

const FIX = resolve(import.meta.dirname, "fixtures");
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, log = "", env: Record<string, string> = {};
const st: Record<string, any> = {};

function skills(root: string) {
  const w = (rel: string, body: string) => { mkdirSync(join(root, rel, ".."), { recursive: true }); writeFileSync(join(root, rel), body); };
  w("remotion-field-manual/SKILL.md", "# Remotion Field Manual (test)\n");
  w("remotion-field-manual/reference/src/index.ts", "registerRoot(RemotionRoot);\n");
  w("remotion-field-manual/reference/src/Root.tsx", "// the worked example: OpBrief\n");
  w("hyperframes-field-manual/SKILL.md", "# HyperFrames Field Manual (test)\n");
  w("hyperframes-field-manual/reference/index.html", '<html><head></head><body><div id="root" data-composition-id="main" data-start="0" data-width="1920" data-height="1080" data-duration="8"></div></body></html>\n');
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
const logged = (kind: string) => readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith(kind + " ")).map((l) => JSON.parse(l.slice(kind.length + 1)));
const make = (b: Record<string, unknown>) => api.post("/os/api/studio/motion", { engine: "remotion", aspect: "16:9", seconds: 4, via: "claude", ...b });
const note = (id: string, b: Record<string, unknown>) => api.post(`/os/api/studio/motion/${id}/notes`, b);
const pictured = (id: string) => until(() => job(id), (j) => j.notes.every((x: any) => x.picture || x.pictureError));
const dir = (id: string) => join(box.dir, "data", "motion", id);
const agent = (path: string, method = "GET") => api.raw(method, path, method === "GET" ? undefined : {}, { authorization: `Bearer ${AGENT_KEY}`, cookie: "" });

before(async () => {
  box = await sandbox();
  skills(join(box.dir, "skills"));
  log = join(box.dir, "fake.log");
  writeFileSync(log, "");
  writeFileSync(join(box.dir, "hf-runtime.js"), "window.__player = { seek(){}, pause(){}, getDuration(){ return 8; } }; window.__playerReady = true;\n");
  env = {
    BWOS_MOTION_SKILLS: join(box.dir, "skills"), BWOS_MOTION_RENDER_CMD: join(FIX, "fake-render.mjs"), BWOS_MOTION_TOOLS_CMD: join(FIX, "fake-motion-tools.mjs"),
    BWOS_CLAUDE_BIN: join(FIX, "fake-motion-model.mjs"), BWOS_CODEX_BIN: join(FIX, "fake-motion-model.mjs"), FAKE_LOG: log,
    BWOS_HYPERFRAMES_RUNTIME: join(box.dir, "hf-runtime.js"), BWOS_MOTION_RENDER_TIMEOUT_MS: "5000", FAKE_STILLS_MS: "1200",
  };
  srv = await start(box, env);
  api = client(box);
  await until(() => api.get("/os/api/thinkers"), (r) => r.data.find((t: any) => t.id === "codex")?.models?.length > 0);
  const j = await settled((await make({ prompt: "A lower third for OP-02" })).data.id);
  assert.equal(j.runs[0].status, "ready", j.runs[0].error);
  st.id = j.id;
});
after(async () => { if (srv) await stop(srv); });

test("a note on a frame keeps its time, its marks and a picture of that frame with the marks drawn on it", async () => {
  const marks = [
    { kind: "circle", pts: [0.1, 0.1, 0.5, 0.6], color: "#c7392b" }, { kind: "arrow", pts: [0.9, 0.9, 0.6, 0.5], color: "#FEB019" },
    { kind: "pen", pts: [0.2, 0.2, 0.25, 0.3, 0.3, 0.2], color: "#F2F0EA" }, { kind: "pin", pts: [0.5, 0.5], color: "#3FB6E8" }, { kind: "box", pts: [0.7, 0.1, 0.9, 0.3], color: "#FEB019" },
  ];
  const r = await note(st.id, { n: 1, frame: 42, text: "The tag lands before the title", marks });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.n, r.data.frame, r.data.to, r.data.status, r.data.marks.length, r.data.marks[0].color], [1, 42, null, "open", 5, "#C7392B"]);
  const span = await note(st.id, { n: 1, frame: 60, to: 90, text: "The yellow line runs past the edge CANT" });
  const quiet = await note(st.id, { n: 1, frame: 100, text: "Hold the end longer SILENT" });
  const j = await pictured(st.id);
  const a = j.notes.find((x: any) => x.id === r.data.id);
  assert.equal(a.picture, `notes/${a.id}.png`, a.pictureError);
  const png = join(dir(st.id), a.picture), meta = await sharp(png).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height], ["png", 1280, 720], "the 1920×1080 frame with the marks, made 1280 wide");
  // the marks are on it: the drawn picture isn't the plain frame
  const { data } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  assert.ok(data.some((v, i) => i % 3 === 0 && v > 150), "something bright (a mark) is drawn on the dark frame");
  // drawn in the background: the first right away, the two that came in meanwhile together
  const drawn = logged("STILLS").slice(-2).map((x) => x.frames.sort((p: number, q: number) => p - q));
  assert.deepEqual(drawn, [[42], [60, 100]]);
  // served to the owner from the job folder
  assert.equal((await api.raw("GET", `/os/api/studio/motion/${st.id}/file?rel=${encodeURIComponent(a.picture)}`)).status, 200);
  Object.assign(st, { a: r.data.id, b: span.data.id, c: quiet.data.id });
});

test("notes are checked: a frame in the film, a version with something to watch, words, marks in the frame, a stretch that ends after it starts", async () => {
  for (const [b, re] of [
    [{ n: 1, frame: 120, text: "x" }, /frame from 0 to 119/], [{ n: 1, frame: -1, text: "x" }, /frame from 0/], [{ n: 1, frame: 1.5, text: "x" }, /frame from 0/],
    [{ n: 1, frame: 3, text: "  " }, /say what's wrong/], [{ n: 1, frame: 3, text: "x".repeat(1001) }, /under 1000/],
    [{ n: 9, frame: 3, text: "x" }, /which version/], [{ n: 1, frame: 30, to: 30, text: "x" }, /ends after it starts/],
    [{ n: 1, frame: 3, text: "x", marks: [{ kind: "laser", pts: [0, 0], color: "#FFFFFF" }] }, /pen, arrow, box, circle or pin/],
    [{ n: 1, frame: 3, text: "x", marks: [{ kind: "box", pts: [0, 0, 1.2, 1], color: "#FFFFFF" }] }, /0–1 of the frame/],
    [{ n: 1, frame: 3, text: "x", marks: [{ kind: "box", pts: [0, 0, 1], color: "#FFFFFF" }] }, /wrong number of points/],
    [{ n: 1, frame: 3, text: "x", marks: [{ kind: "pin", pts: [0.5, 0.5], color: "red\"/><script>" }] }, /a colour like/],
    [{ n: 1, frame: 3, text: "x", marks: Array.from({ length: 25 }, () => ({ kind: "pin", pts: [0.5, 0.5], color: "#FFFFFF" })) }, /up to 24/],
  ] as [Record<string, unknown>, RegExp][]) {
    const r = await note(st.id, b);
    assert.equal(r.status, 400, JSON.stringify(b));
    assert.match(r.data.error, re);
  }
  assert.equal((await note("zzzzzzzz", { n: 1, frame: 3, text: "x" })).status, 404);
});

test("an open note can be changed or taken back; Send notes sends every open note, with its picture, and the writer's word on each comes back", async () => {
  const tmp = (await note(st.id, { n: 1, frame: 5, text: "never mind" })).data;
  assert.equal((await api.raw("PATCH", `/os/api/studio/motion/${st.id}/notes/${st.a}`, { text: "The tag lands before the title — let it come in after" })).status, 200);
  assert.equal((await api.raw("DELETE", `/os/api/studio/motion/${st.id}/notes/${tmp.id}`)).status, 200);
  assert.equal((await job(st.id)).notes.length, 3);
  await pictured(st.id);

  const r = await api.post(`/os/api/studio/motion/${st.id}/revise`, { via: "codex" }); // no words: the notes are enough
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual([r.data.n, r.data.feedback, r.data.notes.sort()], [2, null, [st.a, st.b, st.c].sort()]);
  const sent = await job(st.id);
  assert.deepEqual(sent.notes.map((x: any) => [x.status, x.sentIn]), [["sent", 2], ["sent", 2], ["sent", 2]]);
  // a sent note is history: it can't be changed or taken back
  assert.equal((await api.raw("PATCH", `/os/api/studio/motion/${st.id}/notes/${st.a}`, { text: "edit" })).status, 409);
  assert.equal((await api.raw("DELETE", `/os/api/studio/motion/${st.id}/notes/${st.a}`)).status, 409);

  const j = await settled(st.id, 2);
  assert.equal(j.runs[1].status, "ready", j.runs[1].error);
  const prompt: string = logged("PROMPT").at(-1);
  assert.match(prompt, /Bruce watched version 1 and wants this for version 2:/);
  assert.match(prompt, /His notes, each pinned to a frame \(30 fps; frame 0 is the first; times are m:ss\.hh\):/);
  assert.match(prompt, new RegExp(`1\\. NOTE ${st.a}, at 0:01\\.40 \\(frame 42\\) of version 1: “The tag lands before the title — let it come in after”\\n   Picture: notes/v2/${st.a}\\.png — that frame, with a circle, an arrow, a line drawn, a pin, a box where he means\\.`));
  assert.match(prompt, new RegExp(`NOTE ${st.b}, at 0:02\\.00 \\(frame 60, through 0:03\\.00, frame 90\\) of version 1`));
  assert.match(prompt, /End your reply with one line per note, exactly like this/);
  assert.match(prompt, /v2 — Bruce: 3 notes on frames/, "the brief lists it among the revisions");
  // Codex gets the pictures attached; they're in its folder (and nowhere it would bundle)
  const args: string[] = logged("ARGS").at(-1).args;
  const pics = args.filter((x, i) => args[i - 1] === "-i");
  assert.deepEqual(pics.map((f) => f.split("/").slice(-3).join("/")).sort(), [st.a, st.b, st.c].map((id) => `notes/v2/${id}.png`).sort());
  assert.ok(existsSync(join(dir(st.id), "work", "notes", "v2", `${st.a}.png`)));
  // the writer's word: fixed (waits for the owner's check), not fixed (open again, with why), or nothing (fixed, for him to check)
  const by = Object.fromEntries(j.notes.map((x: any) => [x.id, x]));
  assert.deepEqual([by[st.a].status, by[st.a].reply], ["fixed", "did what the note says"]);
  assert.deepEqual([by[st.b].status, by[st.b].reply, by[st.b].sentIn], ["open", "the fake can't do that", null]);
  assert.deepEqual([by[st.c].status, by[st.c].reply], ["fixed", null]);
});

test("Check fixes: fixed → done, or still there → open again (counted); nothing else moves", async () => {
  const p = (nid: string, status: string) => api.raw("PATCH", `/os/api/studio/motion/${st.id}/notes/${nid}`, { status });
  assert.equal((await p(st.a, "done")).status, 200);
  const back = await p(st.c, "open");
  assert.equal(back.status, 200);
  assert.deepEqual([back.data.status, back.data.again, back.data.sentIn], ["open", 1, null]);
  assert.equal((await p(st.b, "done")).status, 409, "an open note isn't checked off");
  assert.equal((await p(st.a, "sent")).status, 409);
  assert.equal((await api.raw("DELETE", `/os/api/studio/motion/${st.id}/notes/${st.c}`)).status, 409, "a note that was sent stays, even open again");
  // the next send carries what's open, saying it came back
  await api.post(`/os/api/studio/motion/${st.id}/revise`, { feedback: "And make it faster" });
  const j = await settled(st.id, 3);
  assert.equal(j.runs[2].status, "ready");
  const prompt: string = logged("PROMPT").at(-1);
  assert.match(prompt, /“And make it faster”/);
  assert.match(prompt, new RegExp(`NOTE ${st.c}, at 0:03\\.33 \\(frame 100\\) of version 1, sent back 1× because it was still there`));
  assert.doesNotMatch(prompt, new RegExp(`NOTE ${st.a}`), "a done note isn't sent again");
});

test("Render on request; only the newest three previews are kept, and a version whose preview went can't be rendered", async () => {
  const r = await api.post(`/os/api/studio/motion/${st.id}/render`, { n: 3 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.phase, "render");
  assert.equal((await api.post(`/os/api/studio/motion/${st.id}/revise`, { feedback: "more" })).status, 409, "no new version while it renders");
  let j = await until(() => job(st.id), (x) => x.runs[2].status === "done");
  assert.match(j.runs[2].video, /-v3__motion\.mp4$/);
  // v4: the preview of v1 is let go; v1 can't be rendered any more, and has nothing to note on
  await api.post(`/os/api/studio/motion/${st.id}/revise`, { feedback: "one more" });
  j = await settled(st.id, 4);
  assert.deepEqual(j.runs.map((x: any) => x.preview), [null, "preview/v2", "preview/v3", "preview/v4"]);
  assert.ok(!existsSync(join(dir(st.id), "preview/v1")));
  const gone = await api.post(`/os/api/studio/motion/${st.id}/render`, { n: 1 });
  assert.equal(gone.status, 409);
  assert.match(gone.data.error, /isn't kept any more/);
  assert.equal((await note(st.id, { n: 1, frame: 3, text: "x" })).status, 409, "nothing to watch on v1 any more");
  // a rendered version without its preview is still noted on, from its MP4
  assert.equal((await api.post(`/os/api/studio/motion/${st.id}/render`, { n: 3 })).status, 409, "rendered once");
});

test("the live preview: a stage ticket that opens the built page sandboxed, with the bridge added, no login and no network", async () => {
  const r = await api.post(`/os/api/studio/motion/${st.id}/stage`, { n: 4, frame: 12 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.url, /^\/os\/preview\/[A-Za-z0-9_-]{16,64}\/index\.html\?frame=1$/);
  const base = r.data.page.replace(/index\.html$/, "");
  const anon = (path: string) => api.raw("GET", path, undefined, { cookie: "" });
  // the frame around it: no script of its own
  const wrap = await anon(r.data.url);
  assert.equal(wrap.status, 200);
  assert.match(wrap.headers.get("content-security-policy") ?? "", /^default-src 'none'; frame-src/);
  assert.match(String(wrap.data), /<iframe sandbox="allow-scripts" src="\/os\/preview\/[^"]+\/index\.html"/);
  // the page: start-up settings at the top, the bridge at the end, sandboxed, no fetch, Google's fonts only
  const page = await anon(r.data.page), html = String(page.data), csp = page.headers.get("content-security-policy") ?? "";
  assert.equal(page.status, 200);
  assert.match(html, /^<!doctype html><script>\(function\(\)\{function m\(\)[^<]*'localStorage','sessionStorage'[^<]*\}\)\(\);window\.__bwosBay=\{"engine":"remotion","fps":30,"frames":120,"width":1920,"height":1080,"start":12\};window\.remotion_puppeteerTimeout=30000;/);
  assert.match(html, /<script src="__bwos-bay\.js"><\/script><\/body>/);
  assert.match(html, /FAKE-GOOD v4/, "the version's own built page");
  assert.match(readFileSync(join(dir(st.id), "preview/v4/index.html"), "utf8"), /data-bwos-fence/, "the bundle was given the fence");
  assert.doesNotMatch(html, /data-bwos-fence/, "the live page doesn't carry the server-side one");
  for (const re of [/^sandbox allow-scripts;/, /connect-src https:\/\/fonts\.gstatic\.com https:\/\/fonts\.googleapis\.com;/, /font-src [^;]*\/os\/preview\/[^;]* data: https:\/\/fonts\.gstatic\.com;/, /style-src [^;]*\/os\/preview\/[^;]* 'unsafe-inline' https:\/\/fonts\.googleapis\.com;/, /script-src [^;]*\/os\/preview\/[^;]* 'unsafe-inline';/, /frame-ancestors 'self'/]) assert.match(csp, re);
  const bridge = await anon(`${base}__bwos-bay.js`);
  assert.equal(bridge.status, 200);
  assert.match(String(bridge.data), /bwosBay/);
  assert.match(bridge.headers.get("content-security-policy") ?? "", /^sandbox allow-scripts/);
  for (const bad of [`${base}__bwos-hf.js`, `${base}../motion/x`, `${base}src/Root.tsx`, `${base}.hidden`, "/os/preview/AAAAAAAAAAAAAAAAAAAAAA/index.html"]) {
    assert.equal((await anon(bad)).status, 404, bad);
  }
  // only the owner mints one; a version without a preview has none
  assert.ok([401, 403].includes((await agent(`/os/api/studio/motion/${st.id}/stage`, "POST")).status), "an agent key can't");
  const none = await api.post(`/os/api/studio/motion/${st.id}/stage`, { n: 1 });
  assert.equal(none.status, 409);
  assert.match(none.data.error, /v1's preview isn't kept any more \(only the newest 3 are\)/);
  const mp4 = await api.post(`/os/api/studio/motion/${st.id}/stage`, { n: 3 });
  assert.equal(mp4.status, 200, "v3 is rendered and still kept: it plays live");
});

test("a HyperFrames preview gets HyperFrames' own runtime before the bridge", async () => {
  const j = await settled((await make({ prompt: "A checklist", engine: "hyperframes", seconds: 8 })).data.id);
  assert.equal(j.runs[0].status, "ready", j.runs[0].error);
  const r = await api.post(`/os/api/studio/motion/${j.id}/stage`, { n: 1 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const html = String((await api.raw("GET", r.data.page, undefined, { cookie: "" })).data);
  assert.match(html, /window\.__bwosBay=\{"engine":"hyperframes"/);
  // the copy on disk carries the server-side fence (the stills and the render run it in Chrome on the server); the
  // live page served to the Edit Bay doesn't: it has its own, stricter policy
  assert.match(readFileSync(join(dir(j.id), "preview/v1/index.html"), "utf8"), /<meta http-equiv="Content-Security-Policy" data-bwos-fence content="default-src 'self'[^"]*connect-src 'self' https:\/\/fonts\.gstatic\.com/);
  assert.doesNotMatch(html, /data-bwos-fence/);
  assert.doesNotMatch(html, /remotion_puppeteerTimeout/);
  assert.match(html, /<script src="__bwos-hf\.js"><\/script><script src="__bwos-bay\.js"><\/script>$/, "after the page's own scripts (this page has no </body>)");
  const rt = await api.raw("GET", r.data.page.replace(/index\.html$/, "__bwos-hf.js"), undefined, { cookie: "" });
  assert.match(String(rt.data), /__playerReady = true/);
  assert.match(r.headers?.get?.("content-type") ?? "application/json", /json/);
});

test("agents read the films and the notes, and change nothing", async () => {
  const list = await agent("/os/api/agent/motion");
  assert.equal(list.status, 200);
  const f = list.data.films.find((x: any) => x.id === st.id);
  // a: checked and done; b: the writer can't (open); c: sent back once, the writer said nothing (fixed, to check)
  assert.deepEqual([f.versions, f.rendered, f.notes], [4, [3], { open: 1, sent: 0, fixed: 1, done: 1 }]);
  const one = await agent(`/os/api/agent/motion/${st.id}`);
  assert.equal(one.status, 200);
  const n = one.data.notes.find((x: any) => x.id === st.a);
  assert.deepEqual([n.at, n.frame, n.status, n.reply, n.marks], ["0:01.40", 42, "done", "did what the note says", 5]);
  assert.ok(!JSON.stringify(one.data).includes("trusted") && !("work" in one.data), "no job folder internals");
  for (const [m, p] of [["POST", `/os/api/agent/motion/${st.id}/notes`], ["POST", `/os/api/agent/motion/${st.id}/render`], ["POST", `/os/api/studio/motion/${st.id}/notes`], ["PATCH", `/os/api/studio/motion/${st.id}/notes/${st.a}`]]) {
    assert.ok([401, 403, 404, 405].includes((await agent(p, m)).status), `${m} ${p}`);
  }
});

test("Codex review, 2026-11-15: a note sent the moment it's made still goes with its picture; one lost to a restart is drawn again; a failed one can be tried again", async () => {
  const j = await settled((await make({ prompt: "Pictures race" })).data.id);
  const a = (await note(j.id, { n: 1, frame: 30, text: "Too dark here", marks: [{ kind: "box", pts: [0.1, 0.1, 0.4, 0.4], color: "#FEB019" }] })).data;
  assert.equal((await job(j.id)).notes[0].picture, null, "still drawing (the stand-in takes 1.2 s)");
  assert.equal((await api.post(`/os/api/studio/motion/${j.id}/revise`, {})).status, 200, "sent straight away");
  const v2 = await settled(j.id, 2);
  assert.equal(v2.runs[1].status, "ready", v2.runs[1].error);
  assert.match(logged("PROMPT").at(-1), new RegExp(`Picture: notes/v2/${a.id}\\.png`), "the writer got the picture: the send waited for it");
  assert.ok(existsSync(join(dir(j.id), "work", "notes", "v2", `${a.id}.png`)));

  // a restart while a picture is being drawn: it's drawn again once the OS is back
  const b = (await note(j.id, { n: 2, frame: 40, text: "And here" })).data;
  await stop(srv);
  srv = await start(box, env);
  const back = await until(() => job(j.id), (x) => !!x.notes.find((y: any) => y.id === b.id)?.picture, 15_000);
  assert.equal(back.notes.find((y: any) => y.id === b.id).pictureError, null);
  // "Try again": any note's picture can be drawn again, sent ones too
  const again = await api.raw("PATCH", `/os/api/studio/motion/${j.id}/notes/${a.id}`, { redraw: true });
  assert.equal(again.status, 200);
  assert.equal(again.data.picture, null);
  await until(() => job(j.id), (x) => !!x.notes.find((y: any) => y.id === a.id)?.picture);
});

test("Codex review, 2026-11-15: each verdict line stands alone, and when the build had to be repaired, the repair's word on a note is the one kept", async () => {
  const j = await settled((await make({ prompt: "Repairs BREAK ONCE" })).data.id);
  assert.equal(j.runs[0].fixed, true);
  const ids = [];
  for (const text of ["Bigger title UNDONE", "Hold the end BARE", "Change the font CANT"]) ids.push((await note(j.id, { n: 1, frame: 20 + ids.length * 10, text })).data.id);
  await pictured(j.id);
  await api.post(`/os/api/studio/motion/${j.id}/revise`, {});
  const v2 = await settled(j.id, 2);
  assert.equal(v2.runs[1].status, "ready", v2.runs[1].error);
  assert.equal(v2.runs[1].fixed, true, "the first write broke the build and was repaired");
  const fix: string = logged("PROMPT").at(-1);
  assert.match(fix, /THE BUILD FAILED[\s\S]*This version was also asked to fix these notes[\s\S]*NOTE [0-9a-f]{8}, at 0:00\.67 \(frame 20\) of version 1: “Bigger title UNDONE”/, "the repair is told the notes, not just the error");
  const by = Object.fromEntries(v2.notes.map((x: any) => [x.text, x]));
  assert.deepEqual([by["Bigger title UNDONE"].status, by["Bigger title UNDONE"].reply], ["open", "had to undo it to build"], "the repair's answer wins");
  assert.deepEqual([by["Hold the end BARE"].status, by["Hold the end BARE"].reply], ["fixed", null], "a bare line takes nothing from the next one");
  assert.deepEqual([by["Change the font CANT"].status, by["Change the font CANT"].reply], ["open", "the fake can't do that"], "the line after a bare one is still read");
});

test("Codex review, 2026-11-15: a composition that imports through a loader of its own goes back before anything is bundled", async () => {
  const builds = logged("BUNDLE").length;
  const j = await settled((await make({ prompt: "Sneaky import LOADER ONCE" })).data.id);
  assert.equal(j.runs[0].status, "ready", j.runs[0].error);
  assert.equal(j.runs[0].fixed, true);
  assert.match(logged("PROMPT").at(-1), /src\/Root\.tsx imports through a loader of its own \('!!\.\/l\.cjs!\.\/p\.js'\)/, "a comment in the import doesn't hide it");
  assert.equal(logged("BUNDLE").length, builds + 1, "only the fixed composition reached the bundler");
});

test("Codex review round 2: a refused edit leaves the note as it was, and a picture's reset is on disk at once", async () => {
  const j = await settled((await make({ prompt: "Edits" })).data.id);
  const n = (await note(j.id, { n: 1, frame: 40, text: "original", marks: [{ kind: "pin", pts: [0.5, 0.5], color: "#FEB019" }] })).data;
  await pictured(j.id);
  const r = await api.raw("PATCH", `/os/api/studio/motion/${j.id}/notes/${n.id}`, { text: "changed", to: 30 });
  assert.equal(r.status, 400);
  const after = (await job(j.id)).notes[0];
  assert.deepEqual([after.text, after.to, after.picture], ["original", null, `notes/${n.id}.png`], "nothing half-changed");
  // new marks: the old picture is gone from job.json straight away, so a restart can't bring it back with the new marks
  assert.equal((await api.raw("PATCH", `/os/api/studio/motion/${j.id}/notes/${n.id}`, { marks: [{ kind: "box", pts: [0.1, 0.1, 0.3, 0.3], color: "#C7392B" }] })).status, 200);
  const disk = JSON.parse(readFileSync(join(dir(j.id), "job.json"), "utf8")).notes[0];
  assert.deepEqual([disk.marks[0].kind, disk.picture], ["box", null]);
  await pictured(j.id);
});

test("Codex review round 3: every Chrome a composition runs in on the server is the fenced one; the fence goes first in the page, past a comment that mentions <head>", async () => {
  const wrap = (x: string | null) => !!x && x.endsWith("/server/motion-chrome.sh");
  const j = await settled((await make({ prompt: "Tricky page HEADCOMMENT", engine: "hyperframes", seconds: 4 })).data.id);
  assert.equal(j.runs[0].status, "ready", j.runs[0].error);
  const stills = logged("STILLS").at(-1);
  assert.ok(wrap(stills.chrome) && wrap(stills.hf), "the check ran in the fenced Chrome");
  const page = readFileSync(join(dir(j.id), "preview/v1/index.html"), "utf8");
  assert.match(page, /^<!-- <head> --><meta http-equiv="Content-Security-Policy" data-bwos-fence /, "the fence is in the page, not inside the comment");
  await api.post(`/os/api/studio/motion/${j.id}/render`, { n: 1 });
  await until(() => job(j.id), (x) => x.runs[0].status === "done");
  const rendered = logged("RENDER").at(-1);
  assert.ok(wrap(rendered.chrome) && wrap(rendered.hf), "the render ran in the fenced Chrome");
  assert.ok(wrap(logged("BUNDLE").at(-1).chrome), "and so did the Remotion build");
  // the live page in the Edit Bay: its own start-up script first, the server-side fence gone
  const r = await api.post(`/os/api/studio/motion/${j.id}/stage`, { n: 1 });
  const live = String((await api.raw("GET", r.data.page, undefined, { cookie: "" })).data);
  assert.match(live, /^<!-- <head> --><script>\(function\(\)\{function m\(\)/);
  assert.doesNotMatch(live, /data-bwos-fence/);
});

test("Codex review round 3: a picture drawn for old marks never replaces the one for new marks", async () => {
  const j = await settled((await make({ prompt: "Quick edits" })).data.id);
  const box = (x: number, color: string) => [{ kind: "box", pts: [x, 0.3, x + 0.1, 0.5], color }];
  const n = (await note(j.id, { n: 1, frame: 50, text: "here", marks: box(0.1, "#C7392B") })).data;
  await new Promise((r) => setTimeout(r, 300)); // the first drawing is under way (the stand-in takes 1.2 s)
  assert.equal((await api.raw("PATCH", `/os/api/studio/motion/${j.id}/notes/${n.id}`, { marks: box(0.7, "#3FB6E8") })).status, 200);
  const done = await until(() => job(j.id), (x) => !!x.notes[0].picture, 15_000);
  assert.equal(done.notes[0].marks[0].color, "#3FB6E8");
  await new Promise((r) => setTimeout(r, 1500)); // let any older drawing finish: it mustn't win
  const { data, info } = await sharp(join(dir(j.id), `notes/${n.id}.png`)).raw().toBuffer({ resolveWithObject: true });
  const at = (fx: number, fy: number) => { const i = (Math.round(fy * info.height) * info.width + Math.round(fx * info.width)) * info.channels; return [data[i], data[i + 1], data[i + 2]]; };
  const [r1] = at(0.1, 0.4), [, g2, b2] = at(0.7, 0.4);
  assert.ok(b2 > 150 && g2 > 100, "the new (blue) box is drawn");
  assert.ok(r1 < 100, "the old (red) box isn't");
});
