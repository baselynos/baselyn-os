// Image Tools for the crew (imagetools.*, server/image-tools-agent.ts): the owner's four tools through the agent API, the
// bwos CLI and bwos-mcp, against the real server and a fake image service. Every result is a new Library file; nothing
// is ever replaced, and an outside AI reaches only the files its permissions cover.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { client, configure, sandbox, start, stop, type Box } from "./helpers.ts";

const REPO = join(import.meta.dirname, "..");
const MIRA = "mira-key-" + "m".repeat(30);
let box: Box, srv: ChildProcess, service: Server, PHOTO = "";
const S = { down: false, calls: 0, busy: 0, most: 0, models: [] as string[], holdMs: 0, error: "" };
const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");
const inLibrary = (p: string) => p.startsWith("~nws/") ? join(box.dir, "Clients", "nws", "Assets", p.slice(5)) : join(box.library, p);
const meta = () => JSON.parse(readFileSync(join(box.dir, "data", "library-meta.json"), "utf8"));

async function call(key: string, method: string, path: string, body?: unknown, raw = false) {
  const r = await fetch(box.base + path, {
    method, headers: { authorization: `Bearer ${key}`, ...(body ? { "content-type": raw ? "application/octet-stream" : "application/json" } : {}) },
    body: body ? (raw ? new Uint8Array(body as Buffer) : JSON.stringify(body)) : undefined,
  });
  return { status: r.status, data: await r.json().catch(() => null) as any };
}
const tool = (op: string, body: unknown, key = MIRA) => call(key, "POST", `/os/api/agent/image-tools/${op}`, body);
const cliEnv = () => ({ ...process.env, BWOS_URL: box.base, BWOS_AGENT_KEY: MIRA, BWOS_AGENT: "mira", HOME: box.dir });
const bwos = (...args: string[]) =>
  promisify(execFile)(process.execPath, [join(REPO, "scripts", "bwos.mjs"), ...args], { env: cliEnv() }).then(
    (r) => ({ code: 0, out: r.stdout, err: r.stderr }), (e) => ({ code: e.code as number, out: e.stdout as string, err: e.stderr as string }));

before(async () => {
  service = createServer(async (req, res) => {
    if (req.url === "/health") return void res.end(JSON.stringify({ ok: !S.down, model: "birefnet-general", providers: ["CUDAExecutionProvider"], loaded: [] }));
    S.calls++; S.most = Math.max(S.most, ++S.busy);
    const parts: Buffer[] = [];
    for await (const c of req) parts.push(c);
    S.models.push(/name="model"\r\n\r\n([\w-]+)/.exec(Buffer.concat(parts).toString("latin1"))?.[1] ?? "");
    await new Promise((r) => setTimeout(r, S.holdMs));
    if (S.error) { S.busy--; res.writeHead(500, { "content-type": "application/json" }); return void res.end(JSON.stringify({ detail: S.error })); }
    const png = await sharp({ create: { width: 80, height: 60, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: { create: { width: 40, height: 30, channels: 4, background: "#FEB019" } }, left: 20, top: 15 }]).png().toBuffer();
    S.busy--;
    res.writeHead(200, { "content-type": "image/png", "x-model": "birefnet-general", "x-ms": "42", "x-device": "CUDAExecutionProvider" });
    res.end(png);
  });
  await new Promise<void>((r) => service.listen(0, "127.0.0.1", () => r()));
  box = await sandbox();
  mkdirSync(join(box.dir, "Clients", "nws", "Assets", "Images"), { recursive: true });
  configure(box, (c) => { c.projects = { roots: [{ path: join(box.dir, "Clients"), kind: "client" }] }; });
  const photo = await sharp({ create: { width: 800, height: 600, channels: 3, noise: { type: "gaussian", mean: 128, sigma: 50 } } }).jpeg({ quality: 95 }).toBuffer();
  mkdirSync(join(box.library, "Inbox", "Mira"), { recursive: true });
  writeFileSync(join(box.library, "Inbox", "Mira", "2026-12-01_menu-board__apollo.jpg"), photo);
  writeFileSync(join(box.library, "Inbox", "Mira", "notes.txt"), "not a picture");
  writeFileSync(join(box.dir, "Clients", "nws", "Assets", "Images", "logo.jpg"), photo);
  PHOTO = join(box.dir, "My Truck.jpg");
  writeFileSync(PHOTO, photo);
  srv = await start(box, { BWOS_AGENT_KEYS: `mira:${MIRA}`, BWOS_IMAGETOOLS_URL: `http://127.0.0.1:${(service.address() as any).port}` });
});
after(async () => { if (srv) await stop(srv); service?.close(); });

const SRC = "Inbox/Mira/2026-12-01_menu-board__apollo.jpg";

test("the catalog offers the four tools and their status", async () => {
  const names = (await call(MIRA, "GET", "/os/api/agent/actions")).data.actions.map((a: any) => a.name);
  for (const n of ["status", "cutout", "resize", "compress", "vectorize"]) assert.ok(names.includes(`imagetools.${n}`), n);
  assert.deepEqual((await call(MIRA, "GET", "/os/api/agent/image-tools")).data, { resize: true, compress: true, vectorize: true, cutout: true, cutoutModel: "birefnet-general" });
});

test("cutout: a new PNG in the agent's inbox, named and filed as its own; the original is untouched and a second one never replaces the first", async () => {
  const was = sha(join(box.library, SRC));
  const r = await tool("remove-bg", { path: SRC });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.path, /^Inbox\/Mira\/\d{4}-\d\d-\d\d_menu-board-cutout__mira\.png$/, "the old day and maker aren't kept in the new name");
  assert.deepEqual([r.data.width, r.data.height, r.data.from], [80, 60, SRC]);
  assert.equal((await sharp(join(box.library, r.data.path)).metadata()).hasAlpha, true);
  assert.equal(sha(join(box.library, SRC)), was);
  const m = meta()[r.data.path];
  assert.deepEqual([m.agent, m.tool, m.source, m.note], ["mira", "Image Tools", SRC, undefined], "no technical note where the Library shows a name");
  const again = await tool("remove-bg", { path: SRC, quality: "fast", background: "white" });
  assert.notEqual(again.data.path, r.data.path);
  assert.ok(existsSync(join(box.library, r.data.path)));
  assert.equal((await sharp(join(box.library, again.data.path)).metadata()).hasAlpha, false, "on a backdrop");
  assert.deepEqual(S.models.slice(-2), ["birefnet-general", "birefnet-general-lite"]);
});

test("resize, compress and vectorize do what they say, into the folder or project named", async () => {
  const small = await tool("resize", { path: SRC, width: 400, name: "Menu board for the site" });
  assert.match(small.data.path, /_menu-board-for-the-site__mira\.jpg$/);
  assert.deepEqual([small.data.width, small.data.height], [400, 300]);
  const kb = await tool("compress", { path: SRC, targetKB: 20, folder: "Inbox/Mira/Web" });
  assert.match(kb.data.path, /^Inbox\/Mira\/Web\//);
  assert.ok(kb.data.size <= 20 * 1024, String(kb.data.size));
  const svg = await tool("vectorize", { path: SRC, project: "nws", style: "bw" });
  assert.match(svg.data.path, /^~nws\/Images\/.*-vector__mira\.svg$/);
  assert.match(readFileSync(inLibrary(svg.data.path), "utf8"), /<svg/);
  const own = await tool("resize", { path: "~nws/Images/logo.jpg", width: 100, height: 100, fit: "fit" });
  assert.match(own.data.path, /^~nws\/Images\/.*logo-100x100__mira\.png$/, "a project's picture stays in its project");
});

test("wrong asks get plain words and make nothing", async () => {
  const no = async (op: string, body: object, re: RegExp, code = 400) => { const r = await tool(op, body); assert.equal(r.status, code, JSON.stringify(r.data)); assert.match(r.data.error, re); };
  const calls = S.calls;
  await no("remove-bg", {}, /say which image/);
  await no("remove-bg", { path: "Inbox/Mira/nope.jpg" }, /not an image in the Library/);
  await no("remove-bg", { path: "Inbox/Mira/notes.txt" }, /not an image in the Library/);
  await no("remove-bg", { path: "../../data/library-meta.json" }, /not an image in the Library/);
  await no("remove-bg", { path: SRC, background: "plaid" }, /background is/);
  await no("remove-bg", { path: SRC, quality: "ultra" }, /quality is one of/);
  await no("resize", { path: SRC }, /width, a height or both/);
  await no("resize", { path: SRC, width: "wide" }, /width is a number/);
  await no("compress", { path: SRC }, /targetKB/);
  await no("vectorize", { path: SRC, project: "nobody" }, /no project "nobody"/);
  await no("vectorize", { path: SRC, folder: "../out" }, /can't save into/);
  await no("rotate", { path: SRC }, /unknown tool/, 404);
  assert.equal(S.calls, calls, "none of them reached the image service");
});

test("pictures go one at a time, and a line that's too long says so", async () => {
  S.most = 0; S.holdMs = 120;
  const all = await Promise.all(Array.from({ length: 12 }, () => tool("remove-bg", { path: SRC })));
  S.holdMs = 0;
  assert.equal(S.most, 1);
  assert.deepEqual(all.map((r) => r.status).sort(), [...Array(8).fill(200), ...Array(4).fill(429)]);
  assert.equal(new Set(all.filter((r) => r.status === 200).map((r) => r.data.path)).size, 8, "eight different files");
  assert.equal((await tool("remove-bg", { path: SRC })).status, 200, "and the line is open again");
});

test("bwos: a Library path or a local file; the local file is left alone", async () => {
  const was = sha(PHOTO);
  const file = await bwos("imagetools", "cutout", PHOTO, "--background", "bone");
  assert.equal(file.code, 0, file.err);
  assert.match(JSON.parse(file.out).path, /_my-truck-cutout__mira\.png$/);
  assert.equal(sha(PHOTO), was);
  const path = await bwos("imagetools", "resize", "--path", SRC, "--width", "200");
  assert.equal(JSON.parse(path.out).width, 200, path.err);
  assert.match((await bwos("imagetools", "cutout", "/no/such.png")).err, /no file at/);
  assert.match((await bwos("imagetools", "cutout", "--help")).out, /\[file\]/);
});

test("bwos-mcp: file is offered but not required, and both ways work", async () => {
  const mcp = spawn(process.execPath, [join(REPO, "scripts", "bwos-mcp.mjs")], { env: cliEnv(), stdio: ["pipe", "pipe", "pipe"] });
  const replies = new Map<number, any>();
  let buf = "";
  mcp.stdout.on("data", (d) => { buf += d; for (let i; (i = buf.indexOf("\n")) >= 0; buf = buf.slice(i + 1)) if (i) { const m = JSON.parse(buf.slice(0, i)); replies.set(m.id, m); } });
  const ask = async (id: number, method: string, params: unknown = {}) => {
    mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    for (let i = 0; i < 400 && !replies.has(id); i++) await new Promise((r) => setTimeout(r, 25));
    return replies.get(id);
  };
  try {
    const t = (await ask(1, "tools/list")).result.tools.find((x: any) => x.name === "bwos_imagetools_cutout");
    assert.ok(t.inputSchema.properties.file && t.inputSchema.properties.path);
    assert.deepEqual(t.inputSchema.required, []);
    const got = async (id: number, args: object) => JSON.parse((await ask(id, "tools/call", { name: "bwos_imagetools_cutout", arguments: args })).result.content[0].text);
    assert.match((await got(2, { file: PHOTO, project: "nws" })).path, /^~nws\/Images\/.*my-truck-cutout/);
    assert.match((await got(3, { path: SRC })).path, /menu-board-cutout/);
  } finally { mcp.kill(); }
});

test("an outside AI: Content alone isn't enough to read or save Library and project files", async () => {
  const api = client(box);
  const key = async (scopes: string[]) => (await api.post("/os/api/ai-access", { name: scopes.join("-"), scopes, mode: "write" })).data.key as string;
  const content = await key(["content"]), library = await key(["content", "library"]);
  let r = await tool("resize", { path: SRC, width: 50 }, content);
  assert.equal(r.status, 403); assert.match(r.data.error, /Library access/);
  assert.equal((await tool("resize", { path: SRC, width: 50 }, library)).status, 200);
  r = await tool("resize", { path: "~nws/Images/logo.jpg", width: 50 }, library);
  assert.equal(r.status, 403); assert.match(r.data.error, /Projects access/);
  r = await tool("resize", { path: SRC, width: 50, project: "nws" }, library);
  assert.equal(r.status, 403, "nor save into a project");
  r = await tool("resize", { path: SRC, width: 50 }, await key(["library"]));
  assert.equal(r.status, 403, "and the tools themselves come with Content");
});

test("a full graphics card is said in plain words, never as the model's own error, and nothing is saved", async () => {
  const before = Object.keys(meta()).length;
  S.error = "[ONNXRuntimeError] : 6 : RUNTIME_EXCEPTION : bfc_arena.cc:376 void* onnxruntime::BFCArena::AllocateRawInternal(siz";
  const full = await tool("remove-bg", { path: SRC });
  S.error = "[ONNXRuntimeError] : 1 : FAIL : something else";
  const other = await tool("remove-bg", { path: SRC });
  S.error = "";
  assert.equal(full.status, 503);
  assert.match(full.data.error, /graphics card .* is full right now/);
  assert.equal(other.status, 502);
  assert.match(other.data.error, /couldn't cut this picture out/);
  assert.doesNotMatch(full.data.error + other.data.error, /ONNX|arena/i);
  assert.equal(Object.keys(meta()).length, before);
});

test("the image service down: the cutout says so plainly, the other three still work, and the switch turns all of it off", async () => {
  await new Promise<void>((r) => { service.closeAllConnections(); service.close(() => r()); });
  const r = await tool("remove-bg", { path: SRC });
  assert.equal(r.status, 503); assert.match(r.data.error, /isn't answering/);
  assert.equal((await tool("resize", { path: SRC, width: 60 })).status, 200);
  const api = client(box);
  await api.put("/os/api/features", { imageTools: false });
  assert.equal((await tool("resize", { path: SRC, width: 60 })).status, 404);
  const names = (await call(MIRA, "GET", "/os/api/agent/actions")).data.actions.map((a: any) => a.name);
  assert.ok(!names.some((n: string) => n.startsWith("imagetools.")));
});
