// Studio → Video against the real server, a stand-in ComfyUI (the real one is on Helios' 3090 Ti) and a stand-in
// Higgsfield API: what each engine is asked for, following a job to the end, saving the clip into the Library, the
// price check, the month's cap, refunds for failed / NSFW / canceled runs, start images, and that agents can't spend.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, client, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";

let box: Box, srv: ChildProcess, comfy: Server, hf: Server, api: ReturnType<typeof client>;
const CLIP = Buffer.alloc(16384, 9);
const readBody = async (req: any) => { const c: Buffer[] = []; for await (const x of req) c.push(x); return Buffer.concat(c); };
const port = (s: Server) => (s.address() as any).port;

// ── stand-in ComfyUI ──
const C = { prompts: new Map<string, { graph: any; looks: number }>(), uploads: 0, n: 0, deleted: new Set<string>(),
  late: true, viewStarted: false, letView: null as null | (() => void), down: false, promptHeld: false, letPrompt: null as null | (() => void) }; // the deadline race: a late finisher, a slow download
// ── stand-in Higgsfield ──
const H = { estimates: [] as { route: string; body: any }[], submits: [] as { route: string; body: any; auth: string; idem: string }[], puts: [] as { auth?: string }[],
  reqs: new Map<string, { body: any; looks: number; canceled?: boolean }>(), n: 0, dropped: new Set<string>(), downloads: new Map<string, number>() };
const price = (b: any) => (b.duration ?? 5) * (String(b.resolution ?? "") === "1080p" ? 0.3 : 0.2);

before(async () => {
  comfy = createServer(async (req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    res.setHeader("content-type", "application/json");
    if (u.pathname === "/system_stats") return res.end(JSON.stringify({ devices: [{ vram_free: 22 * 2 ** 30 }] }));
    if (u.pathname === "/prompt" && req.method === "POST") {
      const b = JSON.parse(String(await readBody(req)));
      if (/slow to send/.test(JSON.stringify(b.prompt))) { C.promptHeld = true; await new Promise<void>((ok) => { C.letPrompt = ok; }); }
      if (/a missing node/.test(JSON.stringify(b.prompt))) { res.statusCode = 400; return res.end(JSON.stringify({ error: { type: "missing_node_type", message: "Cannot execute because node LTXVSomething does not exist.", details: "" }, node_errors: {} })); }
      if (/a bad value/.test(JSON.stringify(b.prompt))) { res.statusCode = 400; return res.end(JSON.stringify({ error: { type: "prompt_outputs_failed_validation", message: "Prompt outputs failed validation" }, node_errors: { "75": { errors: [{ message: "Value not in list", details: "ckpt_name: 'ltx.safetensors' not in []" }] } } })); }
      const id = `c-${++C.n}`;
      C.prompts.set(id, { graph: b.prompt, looks: 0 });
      return res.end(JSON.stringify({ prompt_id: id, number: C.n }));
    }
    if (u.pathname === "/queue" && req.method === "POST") { const b = JSON.parse(String(await readBody(req))); for (const id of b.delete ?? []) C.deleted.add(id); return res.end("{}"); }
    if (C.down && u.pathname !== "/prompt") { res.statusCode = 502; return res.end("<html>bad gateway</html>"); } // Helios away
    if (u.pathname === "/queue" && req.method === "GET") {
      const running: any[] = [], pending: any[] = [];
      for (const [id, p] of C.prompts) {
        if (/hold on helios/.test(JSON.stringify(p.graph))) { if (!C.deleted.has(id)) pending.push([1, id]); continue; }
        if (/a late finisher/.test(JSON.stringify(p.graph))) { if (C.late) running.push([1, id]); else p.looks = 3; continue; }
        if (/a slow download|finished at once|then silence/.test(JSON.stringify(p.graph))) { p.looks = 3; continue; }
        p.looks++; if (p.looks === 1) pending.push([1, id]); else if (p.looks === 2) running.push([1, id]);
      }
      return res.end(JSON.stringify({ queue_running: running, queue_pending: pending }));
    }
    if (u.pathname.startsWith("/history/")) {
      const id = decodeURIComponent(u.pathname.slice(9)), p = C.prompts.get(id);
      if (!p || p.looks < 3) return res.end("{}");
      const text = JSON.stringify(p.graph);
      if (/fail me/.test(text)) return res.end(JSON.stringify({ [id]: { status: { status_str: "error", completed: false, messages: [["execution_error", { node_type: "SamplerCustomAdvanced", exception_message: "CUDA out of memory\nmore" }]] }, outputs: {} } }));
      return res.end(JSON.stringify({ [id]: { status: { status_str: "success", completed: true }, outputs: { "75": { images: [{ filename: `${id}.mp4`, subfolder: "bwos", type: "output" }], animated: [true] } } } }));
    }
    if (u.pathname === "/view") {
      const id = String(u.searchParams.get("filename")).replace(/\.mp4$/, "");
      if (/then silence/.test(JSON.stringify(C.prompts.get(id)?.graph))) { C.down = true; res.statusCode = 500; return res.end("disk hiccup"); }
      if (/a slow download/.test(JSON.stringify(C.prompts.get(id)?.graph))) { C.viewStarted = true; await new Promise<void>((r) => { C.letView = r; }); }
      res.setHeader("content-type", "video/mp4"); return res.end(CLIP);
    }
    if (u.pathname === "/upload/image" && req.method === "POST") { await readBody(req); C.uploads++; return res.end(JSON.stringify({ name: "start.png", subfolder: "", type: "input" })); }
    res.statusCode = 404; res.end("{}");
  });
  hf = createServer(async (req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    res.setHeader("content-type", "application/json");
    const auth = String(req.headers.authorization ?? "");
    if (u.pathname.startsWith("/put/") && req.method === "PUT") { H.puts.push({ auth: req.headers.authorization }); await readBody(req); res.statusCode = 200; return res.end(""); }
    if (u.pathname.startsWith("/files/") && u.pathname.endsWith(".mp4")) {
      const id = u.pathname.slice(7, -4), n = (H.downloads.get(id) ?? 0) + 1; H.downloads.set(id, n);
      if (/flaky/.test(H.reqs.get(id)?.body?.prompt ?? "") && n <= 2) { res.statusCode = 500; return res.end("storage hiccup"); }
      res.setHeader("content-type", "video/mp4"); return res.end(CLIP);
    }
    if (auth !== "Key kid:ksecret") { res.statusCode = 401; return res.end(JSON.stringify({ detail: "Invalid credentials" })); }
    if (u.pathname === "/files/generate-upload-url") {
      const b = JSON.parse(String(await readBody(req)));
      return res.end(JSON.stringify({ upload_url: `http://127.0.0.1:${port(hf)}/put/1`, public_url: "https://cdn.example/start.png", content_type: b.content_type, upload_headers: { "Content-Type": b.content_type } }));
    }
    if (u.pathname.startsWith("/estimate/")) {
      const b = JSON.parse(String(await readBody(req)));
      H.estimates.push({ route: u.pathname.slice(9), body: b });
      if (/no price/.test(b.prompt)) return res.end(JSON.stringify({ credits: "0", usd: /blank/.test(b.prompt) ? " " : null }));
      return res.end(JSON.stringify({ credits: (price(b) * 16).toFixed(3), usd: price(b).toFixed(3) }));
    }
    const st = u.pathname.match(/^\/requests\/([^/]+)\/(status|cancel)$/);
    if (st) {
      const r = H.reqs.get(st[1]);
      if (!r) { res.statusCode = 404; return res.end(JSON.stringify({ detail: "not found" })); }
      if (st[2] === "cancel") { if (r.looks === 0) { r.canceled = true; res.statusCode = 202; return res.end(); } res.statusCode = 400; return res.end(JSON.stringify({ detail: "already processing" })); }
      if (r.canceled) return res.end(JSON.stringify({ status: "canceled", request_id: st[1] }));
      if (/held/.test(r.body.prompt)) return res.end(JSON.stringify({ status: "queued", request_id: st[1] }));
      r.looks++;
      if (r.looks < 2) return res.end(JSON.stringify({ status: "in_progress", request_id: st[1] }));
      if (/unsafe/.test(r.body.prompt)) return res.end(JSON.stringify({ status: "nsfw", request_id: st[1] }));
      if (/fail me/.test(r.body.prompt)) return res.end(JSON.stringify({ status: "failed", request_id: st[1], error: "Generation failed" }));
      return res.end(JSON.stringify({ status: "completed", request_id: st[1], video: { url: `http://127.0.0.1:${port(hf)}/files/${st[1]}.mp4` } }));
    }
    if (req.method === "POST") {
      const b = JSON.parse(String(await readBody(req)));
      const idem = String(req.headers["idempotency-key"] ?? "");
      if (/drop the reply/.test(b.prompt) && !H.dropped.has(idem)) { H.dropped.add(idem); H.submits.push({ route: u.pathname, body: b, auth, idem }); return req.socket.destroy(); }
      if (/broke/.test(b.prompt)) { res.statusCode = 403; return res.end(JSON.stringify({ detail: "Not enough credits" })); }
      if (/resting model/.test(b.prompt)) { res.statusCode = 503; return res.end(JSON.stringify({ detail: "Model is disabled or not ready" })); }
      if (/gateway page/.test(b.prompt) && !H.dropped.has(idem)) { // a proxy in between, not Higgsfield: the request may have got through
        H.dropped.add(idem); H.submits.push({ route: u.pathname, body: b, auth, idem });
        res.statusCode = 503; res.setHeader("content-type", "text/html"); return res.end("<html><body>503 Service Temporarily Unavailable</body></html>");
      }
      if (/garbled/.test(b.prompt) && !H.dropped.has(idem)) { H.dropped.add(idem); H.submits.push({ route: u.pathname, body: b, auth, idem }); return res.end('{"status":"queu'); }
      const id = `h-${++H.n}`;
      H.submits.push({ route: u.pathname, body: b, auth, idem: String(req.headers["idempotency-key"] ?? "") });
      H.reqs.set(id, { body: b, looks: 0 });
      return res.end(JSON.stringify({ status: "queued", request_id: id, status_url: `x/requests/${id}/status`, cancel_url: `x/requests/${id}/cancel` }));
    }
    res.statusCode = 404; res.end("{}");
  });
  await Promise.all([comfy, hf].map((s) => new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()))));
  box = await sandbox();
  mkdirSync(join(box.library, "Inbox", "Studio", "Images"), { recursive: true });
  writeFileSync(join(box.library, "Inbox", "Studio", "Images", "start.png"), Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"));
  srv = await start(box, { BWOS_COMFY_URL: `http://127.0.0.1:${port(comfy)}`, BWOS_HIGGSFIELD_URL: `http://127.0.0.1:${port(hf)}`, HIGGSFIELD_KEY: "kid:ksecret", BWOS_NOTIFY_SLOW_MS: "1" });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); comfy?.close(); hf?.close(); });

const settle = async (id: string) => {
  for (let i = 0; i < 60; i++) {
    const r = await api.get(`/os/api/studio/video/${id}`);
    if (["done", "failed", "canceled"].includes(r.data?.status)) return r.data;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`video ${id} never finished`);
};
const money = async () => (await api.get("/os/api/studio/video")).data.status.money;

test("status: both engines' models, and the month's money", async () => {
  const r = await api.get("/os/api/studio/video");
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const ids = r.data.status.models.map((m: any) => m.id);
  assert.deepEqual(ids.slice(0, 2), ["ltx-2.5", "wan-2.2-5b"]);
  assert.ok(ids.includes("hf-seedance-2.5") && ids.includes("hf-kling-3.0-pro"));
  assert.deepEqual(r.data.status.money, { month: r.data.status.money.month, spent: 0, cap: 20, left: 20 });
  assert.equal(r.data.status.local.ok, true);
});

test("checks what's asked before anything is sent", async () => {
  for (const [b, why] of [
    [{ model: "ltx-2.5" }, /describe the clip/],
    [{ model: "nope", prompt: "x" }, /pick a model/],
    [{ model: "ltx-2.5", prompt: "x", seconds: 7 }, /3, 5, 8, 10 second/],
    [{ model: "ltx-2.5", prompt: "x", aspect: "4:3" }, /shapes are/],
    [{ model: "ltx-2.5", prompt: "x", image: "Inbox/Studio/Images/start.png" }, /prompt only/],
    [{ model: "wan-2.2-5b", prompt: "x", image: "Inbox/Studio/Images/none.png" }, /isn't in the Library/],
    [{ model: "ltx-2.5", prompt: "x", seed: 3_000_000_000 }, /seed is a whole number from 1 to 2147483647/],
    [{ model: "ltx-2.5", prompt: "x", saveTo: "~no-such-project/Video" }, /can't be saved into ~no-such-project\/Video/],
  ] as const) {
    const r = await api.post("/os/api/studio/video", b);
    assert.equal(r.status, 400, JSON.stringify(b));
    assert.match(r.data.error, why);
  }
  assert.equal(C.prompts.size + H.submits.length, 0, "nothing was sent anywhere");
});

test("LTX-2.5 on Helios: the template with this prompt, length, shape and seed; the clip lands in the Library, free", async () => {
  const r = await api.post("/os/api/studio/video", { model: "ltx-2.5", prompt: "A slow push-in on a yellow robot waving in a sunny workshop", seconds: 8, aspect: "9:16", seed: 1234 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.usd, 0);
  const done = await settle(r.data.id);
  assert.equal(done.status, "done", done.error);
  const g = [...C.prompts.values()].at(-1)!.graph;
  assert.equal(g["405:376"].inputs.value, "A slow push-in on a yellow robot waving in a sunny workshop");
  assert.equal(g["405:362"].inputs.value, 8);
  assert.equal(g["409"].inputs.aspect_ratio, "9:16 (Portrait Widescreen)");
  assert.equal(g["405:338"].inputs.noise_seed, 1234);
  assert.equal(g["405:383"].inputs.value, false, "the prompt goes in as written");
  assert.equal(g["75"].inputs.filename_prefix, `bwos/${r.data.id}`);
  assert.match(done.output, /^Inbox\/Studio\/Video\/\d{4}-\d\d-\d\d_a-slow-push-in-on-a-yellow-robot-waving__video\.mp4$/);
  assert.equal(statSync(join(box.library, done.output)).size, CLIP.length);
  const lib = (await api.get("/os/api/library/list?folder=Inbox/Studio/Video&recursive=1&type=all&generated=1&limit=10")).data;
  assert.equal(lib[0].meta.video.model, "LTX-2.5");
  assert.equal(lib[0].meta.agent, "studio");
  assert.equal(lib[0].meta.engine, undefined, "no top-level engine: that would make it look like a Motion job");
  assert.equal((await money()).spent, 0, "Helios is free");
});

test("Wan 2.2 5B from a start image: the picture goes up to ComfyUI and starts the clip", async () => {
  const r = await api.post("/os/api/studio/video", { model: "wan-2.2-5b", prompt: "The robot starts to dance", seconds: 3, aspect: "9:16", image: "Inbox/Studio/Images/start.png" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await settle(r.data.id)).status, "done");
  const g = [...C.prompts.values()].at(-1)!.graph;
  assert.equal(C.uploads, 1);
  assert.deepEqual(g["56"], { class_type: "LoadImage", inputs: { image: "start.png" } });
  assert.deepEqual(g["55"].inputs.start_image, ["56", 0]);
  assert.deepEqual([g["55"].inputs.width, g["55"].inputs.height, g["55"].inputs.length], [704, 1280, 73]);
});

test("canceling a free clip still in ComfyUI's queue: taken off there first, then canceled here", async () => {
  const r = await api.post("/os/api/studio/video", { model: "ltx-2.5", prompt: "hold on helios please", seconds: 3 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const c = await api.post(`/os/api/studio/video/${r.data.id}/cancel`);
  assert.equal(c.status, 200, JSON.stringify(c.data));
  assert.equal(c.data.status, "canceled");
  assert.ok(C.deleted.has(r.data.remoteId), "ComfyUI was asked to drop it");
});

test("Cancel on a free clip ComfyUI already finished: refused, and the clip still goes into the Library", async () => {
  const r = await api.post("/os/api/studio/video", { model: "ltx-2.5", prompt: "a clip finished at once", seconds: 3 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const c = await api.post(`/os/api/studio/video/${r.data.id}/cancel`);
  if (c.status === 200) assert.equal(c.data.status, "done", "a pass collected it first: that stands"); // rare: the 5 s pass won
  else { assert.equal(c.status, 409, JSON.stringify(c.data)); assert.match(c.data.error, /already finished it/); }
  const done = await settle(r.data.id);
  assert.equal(done.status, "done", done.error);
  assert.ok(existsSync(join(box.library, done.output)));
});

test("ComfyUI turning a job down says why: the node's own error, else ComfyUI's line", async () => {
  const a = await api.post("/os/api/studio/video", { model: "ltx-2.5", prompt: "a missing node", seconds: 3 });
  assert.equal(a.status, 502);
  assert.match(a.data.error, /refused the job: Cannot execute because node LTXVSomething does not exist/);
  const b = await api.post("/os/api/studio/video", { model: "ltx-2.5", prompt: "a bad value", seconds: 3 });
  assert.equal(b.status, 502);
  assert.match(b.data.error, /refused the job: Value not in list: ckpt_name/);
});

test("a ComfyUI error fails the job with where it stopped", async () => {
  const r = await api.post("/os/api/studio/video", { model: "ltx-2.5", prompt: "fail me please", seconds: 3 });
  const done = await settle(r.data.id);
  assert.equal(done.status, "failed");
  assert.match(done.error, /ComfyUI stopped at SamplerCustomAdvanced: CUDA out of memory$/);
});

test("Seedance 2.5: Higgsfield's own estimate for exactly these settings, and only the fields its route takes", async () => {
  const e = await api.post("/os/api/studio/video/estimate", { model: "hf-seedance-2.5", prompt: "A drone shot over a harbor at dawn", seconds: 10, aspect: "21:9", resolution: "1080p", audio: false });
  assert.equal(e.status, 200, JSON.stringify(e.data));
  assert.equal(e.data.usd, 3);
  assert.equal(e.data.credits, 48);
  assert.equal(e.data.over, false);
  const asked = H.estimates.at(-1)!;
  assert.equal(asked.route, "/bytedance/seedance-2.5/text-to-video");
  assert.deepEqual(asked.body, { prompt: "A drone shot over a harbor at dawn", duration: 10, aspect_ratio: "21:9", resolution: "1080p", generate_audio: false });
});

test("a paid clip: the price shown is checked again, then it's made, saved and counted against the month", async () => {
  const b = { model: "hf-seedance-2.5", prompt: "A drone shot over a harbor at dawn", seconds: 5, aspect: "16:9", resolution: "720p" };
  let r = await api.post("/os/api/studio/video", b);
  assert.equal(r.status, 409, "no price shown, no run");
  r = await api.post("/os/api/studio/video", { ...b, confirmUsd: 0.5 });
  assert.equal(r.status, 409);
  assert.match(r.data.error, /the price is \$1\.00 now/);
  assert.equal(r.data.usd, 1);
  assert.equal(H.submits.length, 0, "nothing sent while the price didn't match");
  r = await api.post("/os/api/studio/video", { ...b, confirmUsd: 1 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.usd, 1);
  const sent = H.submits.at(-1)!;
  assert.equal(sent.route, "/bytedance/seedance-2.5/text-to-video");
  assert.equal(sent.auth, "Key kid:ksecret");
  assert.equal(sent.idem, `bwos-video-${r.data.id}`, "a resend is the same request, charged once");
  assert.equal((await money()).spent, 1, "counted the moment it's sent");
  const done = await settle(r.data.id);
  assert.equal(done.status, "done", done.error);
  assert.equal(statSync(join(box.library, done.output)).size, CLIP.length);
  assert.deepEqual(await money(), { month: (await money()).month, spent: 1, cap: 20, left: 19 });
});

test("the month's cap: a clip that would pass it is refused before it's sent", async () => {
  const c = await api.put("/os/api/studio/video/cap", { capUsd: 2 });
  assert.equal(c.status, 200);
  assert.equal(c.data.cap, 2);
  const b = { model: "hf-seedance-2.5", prompt: "A long drone shot", seconds: 10, aspect: "16:9", resolution: "720p" };
  const e = await api.post("/os/api/studio/video/estimate", b);
  assert.equal(e.data.over, true);
  const before = H.submits.length;
  const r = await api.post("/os/api/studio/video", { ...b, confirmUsd: e.data.usd });
  assert.equal(r.status, 402, JSON.stringify(r.data));
  assert.match(r.data.error, /pass this month's \$2 cap \(\$1\.00 spent so far\)/);
  assert.equal(H.submits.length, before);
  assert.equal((await money()).spent, 1);
  assert.equal((await api.put("/os/api/studio/video/cap", { capUsd: -1 })).status, 400);
  await api.put("/os/api/studio/video/cap", { capUsd: 20 });
});

test("failed and NSFW paid runs are taken back off the month (Higgsfield doesn't charge them)", async () => {
  for (const [prompt, why] of [["fail me now", /couldn't make it \(not charged\): Generation failed/], ["something unsafe", /unsafe \(not charged\)/]] as const) {
    const b = { model: "hf-kling-3.0-std", prompt, seconds: 5, aspect: "16:9" };
    const e = await api.post("/os/api/studio/video/estimate", b);
    const r = await api.post("/os/api/studio/video", { ...b, confirmUsd: e.data.usd });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const done = await settle(r.data.id);
    assert.equal(done.status, "failed");
    assert.match(done.error, why);
  }
  assert.equal((await money()).spent, 1, "only the clip that was made counts");
  assert.deepEqual(Object.keys(H.submits.at(-1)!.body).sort(), ["aspect_ratio", "duration", "prompt", "sound"]);
  assert.equal(H.submits.at(-1)!.body.sound, "on", "Kling takes sound as on/off");
});

test("a paid clip canceled while queued is refunded", async () => {
  const b = { model: "hf-kling-2.5-turbo", prompt: "held in the queue", seconds: 5 };
  const e = await api.post("/os/api/studio/video/estimate", b);
  const r = await api.post("/os/api/studio/video", { ...b, confirmUsd: e.data.usd });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await money()).spent, 2);
  assert.deepEqual(Object.keys(H.submits.at(-1)!.body).sort(), ["duration", "prompt"], "Kling 2.5 takes no sound or shape");
  const c = await api.post(`/os/api/studio/video/${r.data.id}/cancel`);
  assert.equal(c.status, 200, JSON.stringify(c.data));
  assert.equal(c.data.status, "canceled");
  assert.equal((await money()).spent, 1);
});

test("Seedance from a start image: uploaded through Higgsfield's presigned link (no key sent there); the clip follows its shape", async () => {
  const b = { model: "hf-seedance-2.5", prompt: "The harbor wakes up", seconds: 5, aspect: "16:9", resolution: "480p", image: "Inbox/Studio/Images/start.png" };
  const e = await api.post("/os/api/studio/video/estimate", b);
  assert.equal(e.status, 200, JSON.stringify(e.data));
  const r = await api.post("/os/api/studio/video", { ...b, confirmUsd: e.data.usd });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.aspect, "image");
  const sent = H.submits.at(-1)!;
  assert.equal(sent.route, "/bytedance/seedance-2.5/image-to-video");
  assert.equal(sent.body.image_url, "https://cdn.example/start.png");
  assert.equal(sent.body.aspect_ratio, undefined, "Seedance image-to-video takes no shape");
  assert.equal(H.puts.length, 1, "uploaded once, for the estimate and the run");
  assert.equal(H.puts[0].auth, undefined, "the key never goes to the storage link");
  assert.equal((await settle(r.data.id)).status, "done");
});

test("no answer to a paid submit: it stays counted and the same request is sent again (charged once)", async () => {
  const b = { model: "hf-kling-3.0-std", prompt: "drop the reply once", seconds: 5, aspect: "16:9" };
  const e = await api.post("/os/api/studio/video/estimate", b);
  const spent = (await money()).spent;
  const r = await api.post("/os/api/studio/video", { ...b, confirmUsd: e.data.usd });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.status, "queued");
  assert.match(r.data.error, /didn't answer .*sending the same request again/);
  assert.equal((await money()).spent, spent + e.data.usd, "counted while Higgsfield may have it");
  const done = await settle(r.data.id);
  assert.equal(done.status, "done", done.error);
  const sends = H.submits.filter((x) => x.body.prompt === "drop the reply once");
  assert.equal(sends.length, 2);
  assert.equal(sends[0].idem, sends[1].idem, "the same idempotency key both times");
  assert.equal((await money()).spent, spent + e.data.usd, "and counted once");
});

test("a success reply that comes back cut off counts as no answer: still counted, sent again", async () => {
  const b = { model: "hf-kling-3.0-std", prompt: "a garbled reply", seconds: 5, aspect: "16:9" };
  const e = await api.post("/os/api/studio/video/estimate", b);
  const spent = (await money()).spent;
  const r = await api.post("/os/api/studio/video", { ...b, confirmUsd: e.data.usd });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.error, /couldn't be read .*sending the same request again/);
  assert.equal((await settle(r.data.id)).status, "done");
  assert.equal((await money()).spent, spent + e.data.usd, "counted once");
});

test("a refusal (too little balance) isn't charged, and says so", async () => {
  const b = { model: "hf-kling-3.0-std", prompt: "broke now", seconds: 5, aspect: "16:9" };
  const e = await api.post("/os/api/studio/video/estimate", b);
  const spent = (await money()).spent;
  const r = await api.post("/os/api/studio/video", { ...b, confirmUsd: e.data.usd });
  assert.equal(r.status, 402, JSON.stringify(r.data));
  assert.match(r.data.error, /balance is too low .*top it up/);
  assert.equal((await money()).spent, spent);
});

test("a 503 page from a gateway isn't a refusal: still counted, the same request sent again", async () => {
  const b = { model: "hf-kling-3.0-std", prompt: "a gateway page in the way", seconds: 5, aspect: "16:9" };
  const e = await api.post("/os/api/studio/video/estimate", b);
  const spent = (await money()).spent;
  const r = await api.post("/os/api/studio/video", { ...b, confirmUsd: e.data.usd });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.error, /didn't answer .*sending the same request again/);
  assert.equal((await money()).spent, spent + e.data.usd, "counted while Higgsfield may have it");
  assert.equal((await settle(r.data.id)).status, "done");
  const sends = H.submits.filter((x) => x.body.prompt === b.prompt);
  assert.equal(sends.length, 2);
  assert.equal(sends[0].idem, sends[1].idem);
  assert.equal((await money()).spent, spent + e.data.usd, "and counted once");
});

test("Higgsfield's own 503 (the model is switched off) is a refusal: not charged", async () => {
  const b = { model: "hf-kling-3.0-std", prompt: "a resting model", seconds: 5, aspect: "16:9" };
  const e = await api.post("/os/api/studio/video/estimate", b);
  const spent = (await money()).spent;
  const r = await api.post("/os/api/studio/video", { ...b, confirmUsd: e.data.usd });
  assert.equal(r.status, 503, JSON.stringify(r.data));
  assert.match(r.data.error, /busy or switched off .*Model is disabled/);
  assert.equal((await money()).spent, spent);
});

test("an estimate with the price missing or blank is no price, never a free clip", async () => {
  for (const prompt of ["no price at all", "a blank no price"]) {
    const e = await api.post("/os/api/studio/video/estimate", { model: "hf-kling-3.0-std", prompt, seconds: 5, aspect: "16:9" });
    assert.equal(e.status, 502, JSON.stringify(e.data));
    assert.match(e.data.error, /had no price in it/);
    const r = await api.post("/os/api/studio/video", { model: "hf-kling-3.0-std", prompt, seconds: 5, aspect: "16:9", confirmUsd: 0 });
    assert.equal(r.status, 502, JSON.stringify(r.data));
  }
});

test("a finished clip that doesn't download at first is fetched again, then saved", async () => {
  const b = { model: "hf-kling-3.0-std", prompt: "a flaky download", seconds: 5, aspect: "16:9" };
  const e = await api.post("/os/api/studio/video/estimate", b);
  const r = await api.post("/os/api/studio/video", { ...b, confirmUsd: e.data.usd });
  const done = await settle(r.data.id);
  assert.equal(done.status, "done", done.error);
  assert.equal(done.saveTries, 2);
  assert.ok(existsSync(join(box.library, done.output)));
});

test("agents can't use Studio → Video at all, even with the login cookie", async () => {
  for (const [m, p] of [["GET", "/os/api/studio/video"], ["POST", "/os/api/studio/video"], ["POST", "/os/api/studio/video/estimate"], ["PUT", "/os/api/studio/video/cap"]] as const) {
    const r = await api.raw(m, p, m === "GET" ? undefined : { model: "hf-seedance-2.5", prompt: "x", capUsd: 500 }, { authorization: `Bearer ${AGENT_KEY}` });
    assert.equal(r.status, 403, `${m} ${p}`);
  }
  assert.equal((await money()).cap, 20, "the cap didn't move");
});

test("jobs survive a restart (the spend too)", async () => {
  await stop(srv);
  srv = await start(box, { BWOS_COMFY_URL: `http://127.0.0.1:${port(comfy)}`, BWOS_HIGGSFIELD_URL: `http://127.0.0.1:${port(hf)}`, HIGGSFIELD_KEY: "kid:ksecret" });
  const r = await api.get("/os/api/studio/video");
  assert.ok(r.data.jobs.length >= 6);
  assert.equal(r.data.status.money.spent, 6, "the clips made: Seedance, Seedance from a picture, and the four Kling ones ($1 each)");
  assert.ok(existsSync(join(box.dir, "data", "video", "spend.json")));
  assert.ok(JSON.parse(readFileSync(join(box.dir, "data", "video", "spend.json"), "utf8")));
  assert.equal(TOKEN.length > 0, true);
});

test("a Helios clip ComfyUI said was running before the deadline isn't failed while another clip downloads: it's collected", async () => {
  await stop(srv);
  srv = await start(box, { BWOS_COMFY_URL: `http://127.0.0.1:${port(comfy)}`, BWOS_HIGGSFIELD_URL: `http://127.0.0.1:${port(hf)}`, HIGGSFIELD_KEY: "kid:ksecret", BWOS_VIDEO_JOB_SECONDS: "12" });
  const t0 = Date.now();
  const late = await api.post("/os/api/studio/video", { model: "ltx-2.5", prompt: "a late finisher in the workshop", seconds: 3 });
  assert.equal(late.status, 200, JSON.stringify(late.data));
  const slow = await api.post("/os/api/studio/video", { model: "ltx-2.5", prompt: "a slow download of the harbor", seconds: 3 });
  assert.equal(slow.status, 200, JSON.stringify(slow.data));
  // a pass reads the queue (the late one running, well inside its 12 s), then holds on the other clip's download …
  while (!C.viewStarted) await new Promise((r) => setTimeout(r, 100));
  assert.ok(Date.now() - t0 < 11_000, "the queue was read before the deadline");
  // … past the late one's deadline, and it finishes meanwhile
  while (Date.now() - t0 < 13_500) await new Promise((r) => setTimeout(r, 100));
  C.late = false; C.letView!();
  const done = await settle(late.data.id);
  assert.equal(done.status, "done", done.error);
  assert.ok(done.output);
  assert.equal((await settle(slow.data.id)).status, "done");
});

test("while a clip waits, when ComfyUI last said it's on it keeps reaching the disk (a restart reads a fresh one)", async () => {
  await stop(srv);
  // writes at most every 7 s here; passes come every 5 s, so a write timed from the last pass (not the last write) never comes
  srv = await start(box, { BWOS_COMFY_URL: `http://127.0.0.1:${port(comfy)}`, BWOS_HIGGSFIELD_URL: `http://127.0.0.1:${port(hf)}`, HIGGSFIELD_KEY: "kid:ksecret", BWOS_VIDEO_WRITE_SECONDS: "7" });
  const r = await api.post("/os/api/studio/video", { model: "ltx-2.5", prompt: "hold on helios a while", seconds: 3 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const onDisk = () => JSON.parse(readFileSync(join(box.dir, "data", "video", "jobs.json"), "utf8")).find((x: any) => x.id === r.data.id)?.workingAt as string | undefined;
  let first: string | undefined;
  for (let i = 0; i < 80 && !first; i++) { await new Promise((ok) => setTimeout(ok, 100)); first = onDisk(); }
  assert.ok(first, "the first word is written");
  await new Promise((ok) => setTimeout(ok, 16_000));
  const later = onDisk();
  assert.ok(later && +new Date(later) - +new Date(first!) >= 7_000, `still written later on (${first} → ${later})`);
  assert.equal((await api.post(`/os/api/studio/video/${r.data.id}/cancel`)).status, 200);
});

test("a clip still on the way is never trimmed out of the saved jobs, however many finished after it", async () => {
  await stop(srv);
  const file = join(box.dir, "data", "video", "jobs.json");
  const now = Date.now(), at = (ms: number) => new Date(now - ms).toISOString();
  H.reqs.set("h-seed", { body: { prompt: "held from before" }, looks: 0 });
  const waitingOne = { id: "vseed", by: "bruce", title: "held from before", prompt: "held from before", model: "hf-kling-3.0-std", engine: "higgsfield", seconds: 5, aspect: "16:9", resolution: "", audio: false,
    image: null, seed: null, saveTo: "Inbox/Studio/Video", status: "queued", remoteId: "h-seed", queuePosition: null, usd: 1, credits: 16, createdAt: at(60_000), startedAt: null, endedAt: null, error: null, output: null };
  const finished = Array.from({ length: 205 }, (_, i) => ({ ...waitingOne, id: `vdone${i}`, remoteId: `h-old-${i}`, status: "done", createdAt: at(1000 + i), endedAt: at(500), output: `Inbox/Studio/Video/old ${i}.mp4` }));
  mkdirSync(join(box.dir, "data", "video"), { recursive: true });
  writeFileSync(file, JSON.stringify([...finished, waitingOne]));
  srv = await start(box, { BWOS_COMFY_URL: `http://127.0.0.1:${port(comfy)}`, BWOS_HIGGSFIELD_URL: `http://127.0.0.1:${port(hf)}`, HIGGSFIELD_KEY: "kid:ksecret" });
  // the next pass asks Higgsfield about it (still queued there) and writes the jobs down
  let saved: any[] = [];
  for (let i = 0; i < 100; i++) {
    await new Promise((ok) => setTimeout(ok, 100));
    saved = JSON.parse(readFileSync(file, "utf8"));
    if (saved.length <= 201 && saved.some((x) => x.id === "vseed" && x.workingAt)) break;
  }
  assert.ok(saved.some((x) => x.id === "vseed" && x.status === "queued"), "the waiting clip is still in the file");
  assert.equal(saved.filter((x) => x.status === "done").length, 200, "and the newest 200 finished ones");
  const shown = (await api.get("/os/api/studio/video")).data.jobs;
  assert.ok(shown.some((x: any) => x.id === "vseed"), "and the page still lists it (with its Cancel), behind 40 newer finished ones");
});

test("a made clip whose save waits on a ComfyUI that stopped answering is given up after the quiet time, not kept forever", async () => {
  await stop(srv);
  srv = await start(box, { BWOS_COMFY_URL: `http://127.0.0.1:${port(comfy)}`, BWOS_HIGGSFIELD_URL: `http://127.0.0.1:${port(hf)}`, HIGGSFIELD_KEY: "kid:ksecret", BWOS_VIDEO_QUIET_SECONDS: "6" });
  try {
    const r = await api.post("/os/api/studio/video", { model: "ltx-2.5", prompt: "a save then silence", seconds: 3 });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const done = await settle(r.data.id);
    assert.equal(done.status, "failed");
    assert.equal(done.saveTries, 1, "one save tried, then nothing more answered");
    assert.match(done.error, /ComfyUI stopped answering before it could be saved/);
  } finally { C.down = false; }
});

test("a paid clip Higgsfield never confirmed, found past the 30 minutes after a restart, is never sent again", async () => {
  await stop(srv);
  const file = join(box.dir, "data", "video", "jobs.json");
  const saved = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
  const prompt = "an old unconfirmed one";
  saved.unshift({ id: "vunsure", by: "bruce", title: prompt, prompt, model: "hf-kling-3.0-std", engine: "higgsfield", seconds: 5, aspect: "16:9", resolution: "", audio: false, image: null, seed: null,
    saveTo: "Inbox/Studio/Video", status: "queued", remoteId: null, queuePosition: null, usd: 1, credits: 16, createdAt: new Date(Date.now() - 3600_000).toISOString(), startedAt: null, endedAt: null,
    error: "Higgsfield didn't answer; sending the same request again", output: null, sendTries: 1, request: { route: "/kling-video/v3.0/std/text-to-video", body: { prompt, duration: 5 }, name: "Kling 3.0 Standard" } });
  mkdirSync(join(box.dir, "data", "video"), { recursive: true });
  writeFileSync(file, JSON.stringify(saved));
  srv = await start(box, { BWOS_COMFY_URL: `http://127.0.0.1:${port(comfy)}`, BWOS_HIGGSFIELD_URL: `http://127.0.0.1:${port(hf)}`, HIGGSFIELD_KEY: "kid:ksecret" });
  const done = await settle("vunsure");
  assert.equal(done.status, "failed");
  assert.match(done.error, /never confirmed .*stays counted — check console\.higgsfield\.ai/);
  assert.equal(H.submits.filter((x) => x.body.prompt === prompt).length, 0, "not sent again");
});

test("a free clip still being sent when the queue is read isn't called gone because another clip took long to save", async () => {
  await stop(srv);
  srv = await start(box, { BWOS_COMFY_URL: `http://127.0.0.1:${port(comfy)}`, BWOS_HIGGSFIELD_URL: `http://127.0.0.1:${port(hf)}`, HIGGSFIELD_KEY: "kid:ksecret", BWOS_VIDEO_GONE_SECONDS: "3" });
  C.viewStarted = false; C.promptHeld = false;
  const t0 = Date.now();
  const sending = api.post("/os/api/studio/video", { model: "ltx-2.5", prompt: "a clip slow to send", seconds: 3 });
  while (!C.promptHeld) await new Promise((ok) => setTimeout(ok, 50));
  const other = await api.post("/os/api/studio/video", { model: "ltx-2.5", prompt: "a slow download again", seconds: 3 });
  assert.equal(other.status, 200, JSON.stringify(other.data));
  // a pass reads the queue while the first is still being sent, then holds on the other clip's download …
  while (!C.viewStarted) await new Promise((ok) => setTimeout(ok, 50));
  C.letPrompt!(); // … the first one's send lands meanwhile (ComfyUI queues it) …
  const first = await sending;
  assert.equal(first.status, 200, JSON.stringify(first.data));
  while (Date.now() - t0 < 4500) await new Promise((ok) => setTimeout(ok, 100)); // … and the download outlasts the grace
  C.letView!();
  const done = await settle(first.data.id);
  assert.equal(done.status, "done", done.error);
  assert.equal((await settle(other.data.id)).status, "done");
});
