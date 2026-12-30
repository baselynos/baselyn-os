// Pay by card on an invoice, against the real server and a stand-in Square: the exact total goes to Square, the link lands
// on the printed invoice, only the owner's button makes one, and a failure at Square makes no invoice.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { findChrome } from "./cdp.ts";

// documents are printed with Chrome; outside a Mac the OS only knows the one its config names (Mira: /usr/bin/google-chrome)
const found = findChrome(), CHROME = "bin" in found ? found.bin : "";

const STUDIO = resolve(import.meta.dirname, "fixtures/document-studio-test.html");
const LINK = "https://square.link/u/testlink";
const calls: any[] = [];
let failNext = false;
const square = createServer((req, res) => {
  let b = "";
  req.on("data", (c) => (b += c));
  req.on("end", () => {
    calls.push({ auth: req.headers.authorization, url: req.url, body: JSON.parse(b) });
    res.writeHead(failNext ? 401 : 200, { "content-type": "application/json" });
    res.end(JSON.stringify(failNext ? { errors: [{ detail: "This request could not be authorized." }] } : { payment_link: { url: LINK } }));
  });
});
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
before(async () => {
  await new Promise<void>((r) => square.listen(0, "127.0.0.1", r));
  box = await sandbox();
  configure(box, (c) => { c.browser = { ...c.browser, chrome: CHROME }; c.finance = { ...c.finance, documentStudio: STUDIO, squareLocation: "LOC1" }; });
  srv = await start(box, { SQUARE_ACCESS_TOKEN: "sq-test", BWOS_SQUARE_URL: `http://127.0.0.1:${(square.address() as any).port}` });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); square.close(); });

const ITEM = [{ desc: "One-page website", qty: 1, rate: 500 }];
const pageOf = (row: any) => readFileSync(row.files.find((f: any) => f.kind === "html").path, "utf8");

test("the checkbox: Square gets the exact total and the link prints on the invoice", async () => {
  assert.equal((await api.get("/os/api/finance/studio?check=1")).data.square, true);
  const made = await api.post("/os/api/finance/invoices/make", { client: "Card Client", items: ITEM, taxRate: 10, card: true });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].auth, "Bearer sq-test");
  assert.equal(calls[0].url, "/v2/online-checkout/payment-links");
  assert.deepEqual(calls[0].body.quick_pay.price_money, { amount: 55000, currency: "USD" });
  assert.equal(calls[0].body.quick_pay.location_id, "LOC1");
  assert.match(calls[0].body.quick_pay.name, /Card Client/);
  assert.equal(made.data.document.data.payUrl, LINK);
  assert.match(pageOf(made.data), /square\.link\/u\/testlink/);
});

test("a remake with the same total keeps the link; a new total drops it and says so", async () => {
  const made = await api.post("/os/api/finance/invoices/make", { client: "Remake Client", items: ITEM, card: true });
  const same = await api.post(`/os/api/finance/invoices/${made.data.id}/remake`, { notes: "Thanks" });
  assert.equal(same.status, 200, JSON.stringify(same.data));
  assert.equal(same.data.document.data.payUrl, LINK);
  const more = await api.post(`/os/api/finance/invoices/${made.data.id}/remake`, { items: [{ desc: "One-page website", qty: 1, rate: 600 }] });
  assert.equal(more.status, 200, JSON.stringify(more.data));
  assert.equal(more.data.document.data.payUrl, undefined);
  assert.ok(more.data.warnings.some((w: string) => /old Pay by card link/.test(w)));
});

test("the crew can't create a link, and a pasted link has to be Square's", async () => {
  const before = calls.length;
  const r = await fetch(`${box.base}/os/api/agent/invoices/make`, { method: "POST", headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" }, body: JSON.stringify({ client: "Crew Client", items: ITEM, card: true }) });
  assert.equal(r.status, 200);
  assert.equal(calls.length, before);
  assert.equal(((await r.json()) as any).document.data.payUrl, undefined);
  const bad = await api.post("/os/api/finance/invoices/make", { client: "Bad Link", items: ITEM, payUrl: "https://evil.example/pay" });
  assert.notEqual(bad.status, 200);
  const good = await api.post("/os/api/finance/invoices/make", { client: "Pasted Link", items: ITEM, payUrl: "https://square.link/u/pasted" });
  assert.equal(good.status, 200, JSON.stringify(good.data));
  assert.equal(calls.length, before);
  assert.match(pageOf(good.data), /square\.link\/u\/pasted/);
});

test("when Square says no, no invoice is made", async () => {
  const count = (await api.get("/os/api/finance/invoices")).data.rows.length;
  failNext = true;
  const r = await api.post("/os/api/finance/invoices/make", { client: "Refused Client", items: ITEM, card: true });
  failNext = false;
  assert.notEqual(r.status, 200);
  assert.match(JSON.stringify(r.data), /could not be authorized/);
  assert.equal((await api.get("/os/api/finance/invoices")).data.rows.length, count);
});
