// The Finance lock against the real server: locked means no money comes back, making a new document stays open, Kira's
// sign-in never asks, and guessing stays slow. Plus the Studio page and the client list behind New invoice.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { readFileSync } from "node:fs";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome } from "./cdp.ts";

// documents are printed with Chrome; outside a Mac the OS only knows the one its config names (Mira: /usr/bin/google-chrome)
const found = findChrome(), CHROME = "bin" in found ? found.bin : "";

const STUDIO = resolve(import.meta.dirname, "fixtures/document-studio-test.html");
const KIRA = "k".repeat(32);
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
before(async () => {
  box = await sandbox();
  configure(box, (c) => { c.browser = { ...c.browser, chrome: CHROME }; c.finance = { ...c.finance, documentStudio: STUDIO }; c.family = { calendar: "f@x", signin: { finance: "view" } }; });
  srv = await start(box, { BWOS_USERS: `kira:family:${KIRA}` });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); });

const cookieOf = (r: any) => (r.headers.get("set-cookie") ?? "").split(";")[0];

test("no PIN set: nothing is locked and a too-short PIN is refused", async () => {
  assert.equal((await api.get("/os/api/finance/overview")).status, 200);
  assert.deepEqual((await api.get("/os/api/finance/lock")).data, { set: false, unlocked: true });
  assert.equal((await api.post("/os/api/finance/lock/set", { pin: "12" })).status, 400);
  assert.equal((await api.post("/os/api/finance/lock/set", { pin: "abcd" })).status, 400);
});

test("with a PIN: the money is refused, New invoice and its client list stay open, the Studio page has its export buttons hidden", async () => {
  assert.equal((await api.post("/os/api/finance/invoices/make", { client: "Connie Test", clientDetail: "1 Main St", items: [{ desc: "Site", qty: 1, rate: 500 }] })).status, 200);
  const set = await api.post("/os/api/finance/lock/set", { pin: "4821" });
  assert.equal(set.status, 200);
  await api.post("/os/api/finance/lock/lock");
  for (const p of ["plan", "overview", "accounts", "transactions", "bills", "invoices", "quotes", "imports"]) assert.equal((await api.get(`/os/api/finance/${p}`)).status, 423, p);
  assert.equal((await api.post("/os/api/finance/accounts", { name: "x" })).status, 423);
  const list = await api.get("/os/api/finance/clients");
  assert.equal(list.status, 200);
  const connie = list.data.find((c: any) => c.name === "Connie Test");
  assert.equal(connie.detail, "1 Main St");
  assert.deepEqual(connie.lastItems, [{ desc: "Site", qty: 1, rate: 500 }]);
  assert.equal(JSON.stringify(list.data).includes("paid"), false);
  const page = await api.get("/os/api/finance/studio?kind=invoice");
  assert.equal(page.status, 200);
  assert.match(String(page.data), /#btn-pdf/);
  assert.match(String(page.data), /studio-state/);
  const made = await api.post("/os/api/finance/invoices/make", { client: "New While Locked", items: [{ desc: "Site", qty: 1, rate: 500 }] });
  assert.equal(made.status, 200);
  assert.ok(made.data.invoice_number);
  assert.equal((await api.get("/os/api/finance/lock")).data.unlocked, false);
});

test("a saved client's details fill in and are kept through the next document", async () => {
  assert.equal((await api.post("/os/api/finance/clients", { name: "Connie Test", company: "Connie Co", phone: "619-555-0100", address: "2 Oak St", email: "c@example.com" })).status, 200);
  await api.post("/os/api/finance/invoices/make", { client: "Connie Test", clientDetail: "something typed", items: [{ desc: "Fix", qty: 1, rate: 75 }] });
  const c = (await api.get("/os/api/finance/clients")).data.find((x: any) => x.name === "Connie Test");
  assert.equal(c.detail, "Connie Co · 2 Oak St · 619-555-0100 · c@example.com");
  assert.equal(c.lastItems[0].desc, "Fix");
});

test("Kira's sign-in reads Finance with no PIN and still can't use the owner's routes", async () => {
  const r = await fetch(`${box.base}/os/api/finance/plan`, { headers: { cookie: `bwos=${KIRA}` } });
  assert.equal(r.status, 200);
  for (const p of ["lock/unlock", "lock/set", "clients"]) {
    const w = await fetch(`${box.base}/os/api/finance/${p}`, { method: "POST", headers: { cookie: `bwos=${KIRA}`, "content-type": "application/json" }, body: "{}" });
    assert.equal(w.status, 403, p);
  }
});

test("the right PIN opens it for this browser only, Lock shuts it, and a new PIN needs the old one", async () => {
  const open = await api.post("/os/api/finance/lock/unlock", { pin: "4821" });
  assert.equal(open.status, 200);
  const cookie = cookieOf(open);
  assert.match(cookie, /^bwosfin=[a-f0-9]+$/);
  assert.match(open.headers.get("set-cookie")!, /HttpOnly/);
  const auth = `bwos=${TOKEN}; ${cookie}`;
  assert.equal((await fetch(`${box.base}/os/api/finance/plan`, { headers: { cookie: auth } })).status, 200);
  assert.equal((await api.get("/os/api/finance/plan")).status, 423, "another browser is still locked");
  assert.equal((await api.post("/os/api/finance/lock/set", { pin: "9999" })).status, 401);
  assert.equal((await api.post("/os/api/finance/lock/unlock", { pin: "4821" })).status, 200, "a right try clears the wrong one");
  const shut = await fetch(`${box.base}/os/api/finance/lock/lock`, { method: "POST", headers: { cookie: auth, "content-type": "application/json" }, body: "{}" });
  assert.equal(shut.status, 200);
  assert.equal((await fetch(`${box.base}/os/api/finance/plan`, { headers: { cookie: auth } })).status, 423);
});

test("Lock after: he picks the idle time only while it's unlocked, and an unlock lasts through a restart", async () => {
  const open = await api.post("/os/api/finance/lock/unlock", { pin: "4821" });
  const cookie = cookieOf(open), auth = `bwos=${TOKEN}; ${cookie}`;
  const call = (method: string, path: string, body?: unknown) => fetch(`${box.base}${path}`, { method, headers: { cookie: auth, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  assert.equal((await (await call("GET", "/os/api/finance/lock/time")).json()).minutes, 15);
  assert.equal((await api.get("/os/api/finance/lock/time")).status, 423, "a locked browser can't read it");
  assert.equal((await api.post("/os/api/finance/lock/time", { minutes: 120 })).status, 423, "or stretch it");
  assert.equal((await call("POST", "/os/api/finance/lock/time", { minutes: 7 })).status, 400);
  assert.equal((await (await call("POST", "/os/api/finance/lock/time", { minutes: 60 })).json()).minutes, 60);
  const kept = readFileSync(join(box.dir, "data", "finance-lock-sessions.json"), "utf8");
  assert.ok(!kept.includes(cookie.split("=")[1]), "the file holds a hash, never the cookie's value");
  await stop(srv);
  srv = await start(box, { BWOS_USERS: `kira:family:${KIRA}` });
  assert.equal((await call("GET", "/os/api/finance/plan")).status, 200, "a restart isn't a lock");
  assert.equal((await (await call("GET", "/os/api/finance/lock/time")).json()).minutes, 60, "and the pick is kept");
  assert.equal((await api.get("/os/api/finance/plan")).status, 423, "a browser that never unlocked is still out");
  await call("POST", "/os/api/finance/lock/lock", {});
  assert.equal((await call("GET", "/os/api/finance/plan")).status, 423);
});

test("Kira's sign-in has no Simulation and can't touch the lock's time", async () => {
  const get = (p: string) => fetch(`${box.base}/os/api/finance/${p}`, { headers: { cookie: `bwos=${KIRA}` } });
  assert.equal((await get("plan")).status, 200);
  assert.equal((await get("sim")).status, 403);
  assert.equal((await get("lock/time")).status, 403);
  const w = await fetch(`${box.base}/os/api/finance/sim`, { method: "POST", headers: { cookie: `bwos=${KIRA}`, "content-type": "application/json" }, body: JSON.stringify({ facts: {}, options: [] }) });
  assert.equal(w.status, 403);
});

test("five wrong PINs stop even the right one for a while", async () => {
  for (let i = 0; i < 4; i++) assert.equal((await api.post("/os/api/finance/lock/unlock", { pin: "0000" })).status, 401);
  assert.equal((await api.post("/os/api/finance/lock/unlock", { pin: "0000" })).status, 429);
  assert.equal((await api.post("/os/api/finance/lock/unlock", { pin: "4821" })).status, 429);
});
