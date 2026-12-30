import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import { MAX_BYTES } from "../server/app-line/pages/doc.ts";
import { bridgeDemo, BRIDGE_KEY } from "./phone-pages/call-desk.ts";
import { phone } from "./phone-pages/demo.ts";

const prefix = "/os/api/phone-bridge/call-desk/";
const unavailable = /^Call Desk is unavailable\./;

test("Call Desk stays hidden without both the switch and a valid bridge", async (t) => {
  for (const [name, url, key, on] of [
    ["off", "http://127.0.0.1:9", BRIDGE_KEY, false],
    ["no URL", undefined, BRIDGE_KEY, true],
    ["malformed", "http:127.0.0.1:9", BRIDGE_KEY, true],
    ["insecure remote", "http://example.test", BRIDGE_KEY, true],
    ["user info", "https://name:pass@example.test", BRIDGE_KEY, true],
    ["query", "https://example.test?", BRIDGE_KEY, true],
    ["fragment", "https://example.test/#", BRIDGE_KEY, true],
    ["no environment key, even with a key in JSON", "http://127.0.0.1:9", undefined, true],
    ["short key", "http://127.0.0.1:9", "short", true],
  ] as const) {
    await t.test(name, async () => {
      const os = await phone(bridgeDemo(url, key, on));
      try {
        assert.ok(!(await os.areas()).some(({ id }) => id === "callDesk"));
        await assert.rejects(os.page("callDesk"), { kind: "off" });
      } finally { await os.stop(); }
    });
  }
});

test("a paired phone reads the bridge, fits native data and can press only a live allowed button", async (t) => {
  const hits: { route: string; method: string | undefined; auth: string | undefined; input: any }[] = [];
  const data = { v: 1, kind: "today", caller: "alex" };
  let factMode = "hang", pageMode = "normal", actMode = "normal", refusal = "";
  const upstream = createServer(async (req, res) => {
    const route = (req.url ?? "").replace("/replica" + prefix, "");
    const bytes = Buffer.concat(await Array.fromAsync(req));
    hits.push({ route, method: req.method, auth: req.headers.authorization, input: bytes.length ? JSON.parse(bytes.toString()) : null });
    res.setHeader("content-type", "application/json");
    const send = (value: unknown) => res.end(JSON.stringify(value));
    if (route === "fact") {
      if (factMode === "hang") return;
      if (factMode === "oversized") return res.end(" ".repeat(8 * 1024 + 1));
      return send({ fact: "2 to call", count: 2, alert: true });
    }
    if (route === "page") {
      if (pageMode === "redirect") { res.writeHead(307, { location: "/trap" }); return res.end(); }
      if (pageMode === "oversized") { res.write('{"filler":"'); return res.end("x".repeat(MAX_BYTES)); }
      if (pageMode === "bad") return send({ ok: true, doc: { v: 1, title: "Calls", blocks: [{ kind: "buttons", actions: "bad" }] } });
      return send({ ok: true, doc: { v: 1, title: "Today's Calls", blocks: [
        { kind: "buttons", actions: [{ id: "dial", label: "Call" }, { id: "dial-number", label: "Call a number" }] },
      ], data: pageMode === "bad-data" ? { v: 2 } : data } });
    }
    if (route === "act") {
      if (actMode === "redirect") { res.writeHead(308, { location: "/trap" }); return res.end(); }
      if (actMode === "refused") return send({ ok: false, kind: "not-found", say: `ECONNREFUSED https://secret.example/${BRIDGE_KEY}` });
      if (refusal) return send({ ok: false, kind: "failed", say: refusal });
      return send({ ok: true, say: "Calling your phone." });
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((done) => upstream.listen(0, "127.0.0.1", done));
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });
  const os = await phone(bridgeDemo(`http://127.0.0.1:${(upstream.address() as AddressInfo).port}/replica///`, `  ${BRIDGE_KEY}  `));
  t.after(() => os.stop());

  const area = async () => (await os.areas()).find(({ id }) => id === "callDesk")!;
  await t.test("an offline fact never holds up areas, and times out", async () => {
    const start = performance.now();
    const first = await area();
    assert.equal(first.icon, "phone-call");
    assert.equal(first.fact, undefined);
    assert.ok(performance.now() - start < 2_000);
    assert.equal((await area()).fact, undefined);
    assert.equal(hits.filter(({ route }) => route === "fact").length, 1);
    await sleep(2_650);
    const offline = await area();
    assert.equal(offline.fact, "Unavailable");
    assert.equal(offline.alert, true);
  });

  await t.test("page uses a read without act and only passes data to a client that draws it", async () => {
    const native = await os.page("callDesk", { path: "native", q: "  florist  ", cursor: "10", can: ["data", "unknown"] });
    assert.deepEqual(native.data, data);
    assert.deepEqual(hits.findLast(({ route }) => route === "page")?.input, { path: "native", q: "florist", cursor: "10", can: ["data"] });
    assert.deepEqual(native.blocks, [{ kind: "buttons", actions: [{ id: "dial", label: "Call" }] }]);
    assert.equal((await os.page("callDesk")).data, undefined);
    pageMode = "bad-data";
    assert.equal((await os.page("callDesk", { can: ["data"] })).data, undefined);
    pageMode = "normal";
    assert.equal(hits.filter(({ route }) => route === "act").length, 0);
    assert.equal((await os.owner.get(prefix + "fact")).status, 404);
  });

  await t.test("kit checks the whitelist and offered buttons before sending an action, then reads the page again", async () => {
    await assert.rejects(os.page("callDesk", { act: { id: "dial-number" } }), { kind: "failed" });
    await assert.rejects(os.page("callDesk", { act: { id: "send_now" } }), { kind: "failed" });
    assert.equal(hits.filter(({ route }) => route === "act").length, 0);
    const start = hits.length;
    const act = { id: "dial", text: '{"key":"555","list":"first"}' };
    factMode = "normal";
    const page = await os.page("callDesk", { path: "native", can: ["data"], act });
    assert.equal(page.say, "Calling your phone.");
    assert.deepEqual(hits.slice(start).map(({ route, method, auth, input }) => [route, method, auth, input]), [
      ["page", "POST", `Bearer ${BRIDGE_KEY}`, { path: "native", q: "", cursor: null, can: ["data"] }],
      ["act", "POST", `Bearer ${BRIDGE_KEY}`, { path: "native", q: "", cursor: null, can: ["data"], act }],
      ["page", "POST", `Bearer ${BRIDGE_KEY}`, { path: "native", q: "", cursor: null, can: ["data"] }],
    ]);
    await area();
    await sleep(150);
    assert.equal((await area()).fact, "2 to call");
  });

  await t.test("keeps only the fixed, actionable validation replies from the replica", async (t) => {
    t.after(() => { refusal = ""; });
    for (const say of [
      "Pick a valid callback date.", "Pick a callback date today or later.", "Pick a callback date within 180 days.",
      "Keep the note under 300 characters.", "Enter a price from $1 to $50,000 in whole dollars.",
      "Check the email and try again.", "Enter their name for the invite.", "That time is no longer open.",
      "Take calls couldn't be saved. Try again.", "This call can no longer be undone.",
      "Your call list is paused. Check back in a few minutes.",
    ]) {
      refusal = say;
      await assert.rejects(os.page("callDesk", { act: { id: "dial" } }), { kind: "failed", message: say });
    }
    refusal = "Pick a valid callback date. More details.";
    await assert.rejects(os.page("callDesk", { act: { id: "dial" } }), { kind: "failed", message: "Call Desk couldn't finish that. Check the lead and try again." });
  });

  await t.test("rejects a streamed fact over 8 KB", async () => {
    factMode = "oversized";
    await os.page("callDesk", { act: { id: "dial" } }); // a successful action invalidates the old count
    await area();
    await sleep(150);
    const result = await area();
    assert.equal(result.fact, "Unavailable");
    assert.equal(result.alert, true);
  });

  await t.test("rejects redirects, oversized or malformed pages and raw remote errors", async () => {
    for (const mode of ["redirect", "oversized", "bad"]) {
      pageMode = mode;
      await assert.rejects(os.page("callDesk"), { kind: "failed", message: unavailable });
    }
    pageMode = "normal";
    actMode = "redirect";
    await assert.rejects(os.page("callDesk", { act: { id: "dial" } }), { kind: "failed", message: unavailable });
    assert.ok(!hits.some(({ route }) => route === "/trap"));
    actMode = "refused";
    await assert.rejects(os.page("callDesk", { act: { id: "dial" } }), { kind: "not-found", message: "That item is no longer on your Call Desk." });
  });
});
