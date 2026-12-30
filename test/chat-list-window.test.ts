// An agent's chat list in Crew when the agent's own scheduled runs outnumber the owner's chats (under
// Mira: one chat and no "Show more"). Nothing was lost: Hermes lists sessions by last
// activity and can't leave a source out, Mira's ~225 scheduled runs a day filled the 160 newest rows the OS asked for, so
// every chat older than about 17 hours fell off the end. The list now reads on, page by page, until it has the chats it
// was asked for. Against the real server and a stand-in Hermes that pages the way the real one does (limit up to 200,
// offset, newest first, has_more).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { rmSync } from "node:fs";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, type Box } from "./helpers.ts";

type Row = { id: string; source: string; title: string | null; started_at: number; last_activity_at: number; message_count: number };
const key = (p: string) => `hermes-${p}-` + "k".repeat(24);
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, hermes: Server;

/** `n` sessions, newest first: scheduled runs, with a chat at each rank in `chats` (0 = the newest row). */
function rows(n: number, chats: Record<number, [source: string, title: string]>): Row[] {
  const t = 1_800_000_000;
  return Array.from({ length: n }, (_, i) => {
    const chat = chats[i];
    return { id: chat ? `chat_${i}` : `cron_${i}`, source: chat?.[0] ?? "cron", title: chat?.[1] ?? null, started_at: t - i * 400 - 30, last_activity_at: t - i * 400, message_count: chat ? 12 : 0 };
  });
}
// Mira's list as it stood at 1:12 PM on 2026-12-05: the ranks her chats really had (made-up titles)
const MIRA = { 64: ["discord", "Get the part number"], 188: ["bluebubbles", "Draft the quote"], 193: ["bwapp", "Find two tickets"], 197: ["api_server", "Talk it through"],
  230: ["api_server", "Recap the email"], 401: ["discord", "Send it now"], 434: ["bluebubbles", "Check the schedule"], 465: ["api_server", "Listen better"] } as Record<number, [string, string]>;
const busy = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [i * 3, ["api_server", `Chat ${i}`]])) as Record<number, [string, string]>;
const H: Record<string, { rows: Row[]; calls: string[]; ignoreOffset?: boolean; failFrom?: number; bare?: boolean; slow?: number }> = {
  default: { rows: rows(700, MIRA), calls: [] },
  busy: { rows: rows(700, busy), calls: [] },               // plenty of chats near the top: one page is enough
  old: { rows: rows(700, MIRA), calls: [], ignoreOffset: true }, // a Hermes that doesn't know `offset`: the same rows every time
  flaky: { rows: rows(700, MIRA), calls: [], failFrom: 400 }, // answers the first pages, then fails
  slow: { rows: rows(700, MIRA), calls: [], slow: 1500 },   // every page after the newest takes a second and a half
  crons: { rows: rows(6000, {}), calls: [] },               // nothing but scheduled runs, far past any sane number of pages
  small: { rows: rows(30, { 3: ["api_server", "Only chat"], 4: ["subagent", "A helper run"], 5: ["webhook", "A hook"] }), calls: [], bare: true }, // the plain shape older fakes answer with
};

before(async () => {
  hermes = createServer((req, res) => {
    const url = new URL(req.url!, "http://x");
    const m = url.pathname.match(/^(?:\/p\/([^/]+))?\/api\/sessions(?:\/([^/]+))?$/);
    const h = m && H[m[1] ?? "default"];
    const json = (code: number, v: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };
    if (h && m[2] && req.method === "PATCH") { // a rename
      let b = "";
      return void req.on("data", (c) => (b += c)).on("end", () => { const row = h.rows.find((r) => r.id === decodeURIComponent(m[2])); if (row) row.title = JSON.parse(b).title; json(200, { session: row }); });
    }
    if (!h || m[2] || req.method !== "GET") return json(200, {});
    h.calls.push(url.search);
    const limit = Math.min(Number(url.searchParams.get("limit") ?? 50), 200), offset = h.ignoreOffset ? 0 : Number(url.searchParams.get("offset") ?? 0);
    if (h.failFrom !== undefined && offset >= h.failFrom) return json(500, { error: { message: "database is locked" } });
    const data = h.rows.slice(offset, offset + limit);
    setTimeout(() => json(200, h.bare ? { sessions: data } : { object: "list", data, limit, offset, has_more: data.length >= limit }), offset ? h.slow ?? 0 : 0);
  });
  await new Promise<void>((r) => hermes.listen(0, "127.0.0.1", () => r()));
  box = await sandbox();
  configure(box, (c) => { c.hermes = { api: `http://127.0.0.1:${(hermes.address() as any).port}`, profiles: Object.keys(H).map((id) => ({ id, name: id === "default" ? "Mira" : id })) }; });
  srv = await start(box, Object.fromEntries(Object.keys(H).map((p) => [`HERMES_KEY_${p.toUpperCase()}`, key(p)])));
  api = client(box);
});
after(async () => { if (srv) await stop(srv); hermes?.close(); if (box) rmSync(box.dir, { recursive: true, force: true }); });

const list = async (p: string) => { H[p].calls.length = 0; const r = await api.get(`/os/api/comms/${p}/sessions`); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data as { id: string; title: string; source: string }[]; };

test("an agent whose scheduled runs fill the newest rows: every chat is listed, newest first, not only the one near the top", async () => {
  const got = await list("default");
  assert.deepEqual(got.map((s) => s.title), Object.values(MIRA).map(([, title]) => title), "all eight chats, in Hermes's order");
  assert.deepEqual(got.map((s) => s.source), Object.values(MIRA).map(([source]) => source));
  assert.ok(!got.some((s) => s.source === "cron"), "her scheduled runs stay out of the list");
  assert.equal(new Set(got.map((s) => s.id)).size, got.length, "each once");
});

test("the next look asks Hermes for the newest page only, and still lists every chat", async () => {
  const got = await list("default");
  assert.equal(got.length, 8);
  assert.equal(H.default.calls.length, 1, `one call, got ${H.default.calls.join(" ")}`);
});

test("a day of scheduled runs later every chat has left the newest page: all still listed, a new chat first", async () => {
  const t = H.default.rows[0].last_activity_at;
  const newer: Row[] = Array.from({ length: 250 }, (_, i) => ({ id: `late_${i}`, source: i === 2 ? "api_server" : "cron", title: i === 2 ? "Brand new chat" : null, started_at: t + (250 - i) * 400, last_activity_at: t + (250 - i) * 400, message_count: 1 }));
  H.default.rows.unshift(...newer);
  const got = await list("default");
  assert.deepEqual(got.map((s) => s.title), ["Brand new chat", ...Object.values(MIRA).map(([, title]) => title)]);
  assert.equal(H.default.calls.length, 1, "still one call");
});

test("an older chat comes back to life: listed once, at the top", async () => {
  const row = H.default.rows.splice(H.default.rows.findIndex((r) => r.title === "Send it now"), 1)[0];
  H.default.rows.unshift({ ...row, last_activity_at: H.default.rows[0].last_activity_at + 60 });
  const got = await list("default");
  assert.deepEqual(got.slice(0, 2).map((s) => s.title), ["Send it now", "Brand new chat"]);
  assert.equal(got.filter((s) => s.title === "Send it now").length, 1);
  assert.equal(got.length, 9);
});

test("renaming a chat far down the list shows at once", async () => {
  const id = H.default.rows.find((r) => r.title === "Listen better")!.id;
  assert.equal((await api.raw("PATCH", `/os/api/comms/default/sessions/${id}`, { title: "Listening" })).status, 200);
  const got = await list("default");
  assert.equal(got.find((s) => s.id === id)?.title, "Listening");
  assert.equal(H.default.calls.length, 1);
});

test("a slow Hermes: the first look answers with what it has in a few seconds, the rest is there on a later look", async () => {
  const t0 = Date.now(), first = await list("slow");
  assert.ok(Date.now() - t0 < 4000, `didn't wait for the whole reading (${Date.now() - t0} ms)`);
  assert.deepEqual(first.slice(0, 4).map((s) => s.title), ["Get the part number", "Draft the quote", "Find two tickets", "Talk it through"], "the newest page's chats at least");
  const end = Date.now() + 15_000;
  let got = first;
  while (got.length < 8 && Date.now() < end) { await new Promise((r) => setTimeout(r, 300)); got = await list("slow"); }
  assert.deepEqual(got.map((s) => s.title), Object.values(MIRA).map(([, title]) => title));
  await new Promise((r) => setTimeout(r, 2500)); // the reading's last page (nothing on it) lands
  assert.equal((await list("slow")).length, 8);
  assert.deepEqual(H.slow.calls, ["?limit=200"], "after that a look reads only the newest page");
});

test("plenty of chats near the top: one page, no more asked of Hermes than before", async () => {
  const got = await list("busy");
  assert.equal(got.length, 40, "the 40 newest");
  assert.deepEqual(got.slice(0, 3).map((s) => s.title), ["Chat 0", "Chat 1", "Chat 2"]);
  assert.equal(H.busy.calls.length, 1, `one call, got ${H.busy.calls.join(" ")}`);
});

test("a Hermes that hands back the same rows whatever the offset: no chat twice, and the reading stops", async () => {
  const got = await list("old");
  assert.deepEqual(got.map((s) => s.title), ["Get the part number", "Draft the quote", "Find two tickets", "Talk it through"], "what its one page holds");
  assert.ok(H.old.calls.length <= 2, `stops once a page brings nothing new, got ${H.old.calls.length} calls`);
});

test("a later page fails: the chats already read are still listed", async () => {
  const got = await list("flaky");
  assert.deepEqual(got.map((s) => s.title), ["Get the part number", "Draft the quote", "Find two tickets", "Talk it through", "Recap the email"]);
});

test("the first page fails: that is still an error, never an empty list that looks like no chats", async () => {
  H.flaky.failFrom = 0;
  try {
    const r = await api.get("/os/api/comms/flaky/sessions");
    assert.notEqual(r.status, 200, JSON.stringify(r.data));
  } finally { H.flaky.failFrom = 400; }
});

test("nothing but scheduled runs: the reading gives up after a set number of pages", async () => {
  const got = await list("crons");
  assert.deepEqual(got, []);
  assert.ok(H.crons.calls.length <= 12, `a bounded number of calls, got ${H.crons.calls.length}`);
  assert.ok(H.crons.calls.length >= 5, "but it reads well past the first page");
});

test("a short list in the plain shape: one call, helper and hook runs left out", async () => {
  const got = await list("small");
  assert.deepEqual(got.map((s) => s.title), ["Only chat"]);
  assert.equal(H.small.calls.length, 1);
});
