// Synthetic Winston fixtures ONLY, never a paid/live provider.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs, { mkdirSync, mkdtempSync, readFileSync, readdirSync, chmodSync, lstatSync, existsSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { registerEssays } from "../server/school-essays-routes.ts";
import { ESSAYS_API as P } from "../src/lib/school-essays.ts";
import { sandbox, configure, client, start, stop, AGENT_KEY } from "./helpers.ts";
import { FEATURE_KEYS } from "../src/lib/instance-defs.ts";

const TEXT = "Synthetic classroom notes, reviewed by the owner. ".repeat(25);
const score = { score: 99.9, sentences: [{ text: "Synthetic only.", score: 23.4 }], chars: TEXT.trim().length, shaky: false, credits: { used: 100, left: 5000 }, readability: null, version: "synthetic", language: "en", tricks: { zeroWidth: false, lookAlike: false } };
const scratch = () => mkdtempSync(join(tmpdir(), "essays-http-"));

type Handler = (q: IncomingMessage, r: ServerResponse, u: URL, p: string[]) => unknown;
async function harness(t: TestContext) {
  const data = scratch(), routes: [string, RegExp, Handler][] = [];
  chmodSync(data, 0o775);
  let enabled = true, demo = false, auth = true, factories = 0, checks = 0, reads = 0;
  const app = createServer((q, r) => {
    const u = new URL(q.url!, "http://localhost"), hit = routes.find(([m, re]) => m === q.method && re.test(u.pathname));
    if (!hit) { r.writeHead(404).end(); return; }
    Promise.resolve(hit[2](q, r, u, hit[1].exec(u.pathname)!.slice(1))).catch(() => { if (!r.headersSent) r.writeHead(500); r.end(); });
  });
  registerEssays({
    on: (m, p, h) => routes.push([m, new RegExp("^" + p.replace(/:[a-z]+/g, "([^/]+)") + "$"), h]),
    dataDir: data,
    json: (r, code, body) => { r.writeHead(code, { "content-type": "application/json" }); r.end(JSON.stringify(body)); },
    body: async (q, max = 1_000_000) => {
      reads++;
      let size = 0;
      const chunks: Buffer[] = [];
      for await (const c of q) { size += c.length; if (size > max) throw Object.assign(Error("Body too large."), { code: 413 }); chunks.push(c); }
      try { return JSON.parse(Buffer.concat(chunks).toString()); } catch { throw Object.assign(Error("Invalid JSON."), { code: 400 }); }
    },
    role: (q) => (auth ? q.headers.cookie?.match(/role=(owner|viewer|family|agent|caller|admin)/)?.[1] ?? null : null),
    enabled: () => enabled,
    demo: () => demo,
    checker: async () => {
      factories++;
      return {
        status: () => ({ on: true, credits: 5000, at: null }),
        textOf: async () => { throw Error("Path extraction is forbidden"); },
        check: async (_input, capture) => { checks++; capture({ synthetic: true, score: 99.9 }); return score; },
      };
    },
  });
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
  t.after(async () => { await new Promise<void>((r) => app.close(() => r())); rmSync(data, { recursive: true, force: true }); });
  const port = (app.address() as any).port;
  const call = (path = P, method = "GET", body?: unknown, headers: Record<string, string> = { cookie: "role=owner" }) => new Promise<any>((resolve, reject) => {
    const bytes = body === undefined ? undefined : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    const q = request({ hostname: "127.0.0.1", port, path, method, headers: { ...headers, ...(bytes ? { "content-length": String(bytes.length) } : {}) } }, (r) => {
      const chunks: Buffer[] = [];
      r.on("data", (c) => chunks.push(c));
      r.on("end", () => {
        const buf = Buffer.concat(chunks);
        let json: any;
        try { json = JSON.parse(buf.toString()); } catch {}
        resolve({ status: r.statusCode, headers: r.headers, bytes: buf, json });
      });
    });
    q.on("error", reject);
    q.end(bytes);
  });
  return { data, call, enable: (v: boolean) => enabled = v, demo: (v: boolean) => demo = v, auth: (v: boolean) => auth = v, counts: () => ({ factories, checks, reads }) };
}

function privateHeaders(r: any) {
  assert.equal(r.headers["cache-control"], "private, no-store");
  assert.equal(r.headers["x-content-type-options"], "nosniff");
  assert.equal(r.headers["cross-origin-resource-policy"], "same-origin");
}

test("handler HTTP: every owner/header/feature/demo/method gate performs zero FS/provider/body operations", async (t) => {
  const h = await harness(t), id = randomUUID();
  const paths = [P, P + "/status", P + "/" + id, P + "/" + id + "/uploads?name=x.txt&base=" + id, P + "/" + id + "/revisions", P + "/" + id + "/checks", P + "/" + id + "/checks/" + id, P + "/" + id + "/originals/" + id, P + "/" + id + "/revisions/" + id + "/word"];
  let fsCalls = 0;
  for (const key of ["openSync", "lstatSync", "realpathSync", "mkdirSync", "readdirSync", "readFileSync", "writeFileSync", "unlinkSync", "linkSync"] as const) {
    t.mock.method(fs, key, () => { fsCalls++; throw Error("Filesystem forbidden behind gate"); });
  }
  syncBuiltinESMExports();
  try {
    for (const path of paths) {
      for (const method of ["GET", "POST"]) {
        for (const role of ["", "viewer", "family", "agent", "caller", "admin"]) {
          const r = await h.call(path, method, undefined, role ? { cookie: "role=" + role } : {});
          assert.equal(r.status, 403);
          privateHeaders(r);
        }
        for (const Authorization of ["", "Basic synthetic", "Bearer synthetic-agent", "Bearer synthetic-owner"]) {
          for (const cookie of ["", "role=owner"]) {
            const r = await h.call(path, method, undefined, { Authorization, cookie });
            assert.equal(r.status, 403);
            privateHeaders(r);
          }
        }
        h.auth(false); assert.equal((await h.call(path, method)).status, 403); h.auth(true);
        h.enable(false); assert.equal((await h.call(path, method)).status, 404); h.enable(true);
        h.demo(true); assert.equal((await h.call(path, method)).status, 403); h.demo(false);
        assert.equal((await h.call(path, method, undefined, { cookie: "role=owner", "x-bwos-demo": "1" })).status, 403);
      }
    }
    for (const method of ["DELETE", "PUT", "PATCH", "OPTIONS", "HEAD", "TRACE", "COPY"]) {
      const r = await h.call(P, method);
      assert.equal(r.status, 405);
      assert.equal(r.headers.allow, "GET, POST");
      privateHeaders(r);
    }
    assert.equal(fsCalls, 0);
    assert.deepEqual(h.counts(), { factories: 0, checks: 0, reads: 0 });
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.deepEqual(readdirSync(h.data), []);
});

test("handler HTTP: durable drafts/uploads/downloads, 409, exact decimals, one confirmed scan and report", async (t) => {
  const h = await harness(t);
  let r = await h.call();
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.essays, []);
  assert.deepEqual(readdirSync(h.data), []);
  r = await h.call(P, "POST", { title: "Synthetic", instructions: "Fixture rubric", text: TEXT });
  assert.equal(r.status, 201);
  const a = r.json, base = a.revisions[0].id;
  assert.equal((await h.call(P + "/" + a.id + "/revisions", "POST", { base, title: "Edited", instructions: "", text: TEXT + "Edited" })).status, 201);
  r = await h.call(P + "/" + a.id + "/revisions", "POST", { base, title: "Stale", instructions: "", text: "stale" });
  assert.equal(r.status, 409);
  privateHeaders(r);
  const d = (await h.call(P + "/" + a.id)).json, latest = d.revisions.at(-1).id;
  const bytes = Buffer.from("\ufeff# My own uploaded draft\r\n\r\nExact bytes, not normalized.\r\n");
  r = await h.call(P + "/" + a.id + "/uploads?name=" + encodeURIComponent("owner's draft.md") + "&base=" + latest, "POST", bytes);
  assert.equal(r.status, 201, JSON.stringify(r.json));
  const original = r.json.originals[0], imported = r.json.revisions.at(-1);
  assert.equal(imported.text, bytes.toString());
  assert.equal(imported.sha256, createHash("sha256").update(bytes).digest("hex"));
  r = await h.call(P + "/" + a.id + "/originals/" + original.id);
  assert.equal(r.status, 200);
  assert.deepEqual(r.bytes, bytes);
  privateHeaders(r);
  assert.match(r.headers["content-security-policy"], /sandbox/);
  r = await h.call(P + "/" + a.id + "/revisions/" + base + "/word");
  assert.equal(r.status, 200);
  assert.equal(r.bytes.subarray(0, 2).toString(), "PK");
  const requestId = randomUUID(), args = { revisionId: base, requestId, confirm: true }, path = P + "/" + a.id + "/checks";
  assert.equal((await h.call(path, "POST", { ...args, confirm: false })).status, 400);
  r = await h.call(path, "POST", args);
  assert.equal(r.status, 200);
  assert.equal(r.json.result.score, 99.9);
  assert.equal(r.json.result.sentences[0].score, 23.4);
  assert.equal(r.json.provider, undefined);
  const first = r.json;
  assert.deepEqual((await h.call(path, "POST", args)).json, first);
  assert.equal(h.counts().checks, 1);
  r = await h.call(path + "/" + requestId);
  assert.equal(r.json.inputText, TEXT.trim());
  assert.equal(r.json.provider.synthetic, true);
  assert.equal(lstatSync(h.data).mode & 0o777, 0o775);
  assert.equal(lstatSync(join(h.data, "school-essays")).mode & 0o777, 0o700);
});

test("native server router + Office transport: synthetic Winston exact decimals and auth/feature gates", { timeout: 120000 }, async (t) => {
  const box = await sandbox();
  t.after(() => rmSync(box.dir, { recursive: true, force: true }));
  mkdirSync(join(box.dir, "data"), { mode: 0o775 });
  chmodSync(join(box.dir, "data"), 0o775);
  configure(box, (c) => {
    c.instance = { product: "Fixture OS", owner: "Alex", brand: "Fixture", short: "OS", pronoun: "they", nav: [] };
    c.features = { ...Object.fromEntries(FEATURE_KEYS.map((k) => [k, false])), school: true, office: true };
    c.featuresLocked = [];
    c.hermes = { api: "", profiles: [] };
    c.services = [];
  });
  const raw = '{ "score":99.9, "sentences":[{"text":"Synthetic only.","score":23.4}], "credits_remaining":5000, "version":"fixture" }\n';
  let providerCalls = 0;
  const winston = createServer((q, r) => {
    let bytes = "";
    q.on("data", (c) => bytes += c);
    q.on("end", () => {
      providerCalls++;
      assert.equal(q.headers.authorization, "Bearer SYNTHETIC-WINSTON-NOT-A-REAL-KEY");
      r.writeHead(200, { "content-type": "application/json" }).end(raw);
    });
  });
  await new Promise<void>((r) => winston.listen(0, "127.0.0.1", r));
  t.after(() => new Promise<void>((r) => winston.close(() => r())));
  const env = {
    BWOS_USERS: "viewer:viewer:synthetic-viewer-00000000000000000000,family:family:synthetic-family-00000000000000000000",
    WINSTON_API_KEY: "SYNTHETIC-WINSTON-NOT-A-REAL-KEY",
    BWOS_WINSTON_URL: "http://127.0.0.1:" + (winston.address() as any).port,
  };
  let srv = await start(box, env);
  const api = client(box);
  try {
    for (const headers of [{ cookie: "" }, { cookie: "bwos=synthetic-viewer-00000000000000000000" }, { authorization: `Bearer ${AGENT_KEY}` }]) {
      assert.equal((await api.raw("GET", P, undefined, headers)).status, 403);
    }
    assert.equal((await api.get(P)).status, 200);
    assert.equal(existsSync(join(box.dir, "data/school-essays")), false);
    const a = (await api.post(P, { title: "Synthetic private essay", instructions: "Synthetic rubric", text: "  " + TEXT + "\n" })).data;
    const rev = a.revisions[0], requestId = randomUUID(), args = { revisionId: rev.id, requestId, confirm: true }, checks = P + "/" + a.id + "/checks";
    assert.equal((await api.raw("POST", checks, args, { authorization: `Bearer ${AGENT_KEY}` })).status, 403);
    assert.equal(providerCalls, 0);
    const r = await api.post(checks, args);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.result.score, 99.9);
    assert.equal(r.data.result.sentences[0].score, 23.4);
    assert.equal(providerCalls, 1);
    const office = await api.post("/os/api/office/aicheck", { text: TEXT, name: "Synthetic Office regression" });
    assert.equal(office.status, 200);
    assert.equal(office.data.score, 100);
    assert.equal(office.data.sentences[0].score, 23);
    assert.equal(providerCalls, 2);
  } finally {
    await stop(srv);
  }
});
