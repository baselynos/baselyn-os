// Invoices and quotes the OS makes (server/documents.ts, finance.ts) against the real server and real Chrome, with a
// stand-in Document Studio page: whoever makes one, it gets its number, its files with the QR codes, and its ledger row.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { CLOCK_ENV, TEST_ZONE } from "./clock.ts";
import { AGENT_KEY, client, sandbox, start, stop, type Box } from "./helpers.ts";

const CHROME = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome"].find(existsSync);
const STUDIO = resolve(import.meta.dirname, "fixtures/document-studio-test.html");
/** The year where the made-up OS is (jot.timezone's default), whatever this machine's clock is set to. */
const YEAR = Number(new Intl.DateTimeFormat("en-CA", { timeZone: TEST_ZONE, year: "numeric" }).format(new Date()));
const skip = CHROME ? false : "no Chrome on this machine";

async function boot(finance: object) {
  const box = await sandbox();
  const cfg = JSON.parse(readFileSync(join(box.dir, "config.json"), "utf8"));
  cfg.finance = { ...cfg.finance, documentStudio: STUDIO, ...finance };
  cfg.browser = { chrome: CHROME };
  writeFileSync(join(box.dir, "config.json"), JSON.stringify(cfg));
  mkdirSync(join(box.dir, "docs"), { recursive: true });
  return { box, srv: await start(box), api: client(box) };
}
const agent = (box: Box) => async (method: string, path: string, json?: unknown) => {
  const r = await fetch(`${box.base}${path}`, { method, headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" }, body: json === undefined ? undefined : JSON.stringify(json) });
  return { status: r.status, data: await r.json() as any };
};
const links = (pdf: string) => (readFileSync(pdf).toString("latin1").match(/https:\/\/(?:venmo|zelle)\.example\/qr/g) ?? []);

let box: Box, srv: ChildProcess, as: ReturnType<typeof agent>, api: ReturnType<typeof client>;
before(async () => {
  if (skip) return;
  ({ box, srv, api } = await boot({}));
  as = agent(box);
});
after(async () => { if (srv) await stop(srv); });

const ITEMS = [{ desc: "Flyer edits", qty: 2, rate: 50 }, { desc: "Print files", qty: 1, rate: "$25.50" }];

test("an agent makes an invoice: number, files with QR codes on by default, a draft row under its name", { skip }, async () => {
  const { status, data: inv } = await as("POST", "/os/api/agent/invoices/make", { client: "Dale Porter", clientDetail: "Coats 4 Coast", items: ITEMS, taxRate: 10, log: "Bruce OKed it on Discord" });
  assert.equal(status, 200, JSON.stringify(inv));
  assert.equal(inv.invoice_number, `BW-INV-${YEAR}-001`);
  assert.equal(inv.status, "draft");
  assert.equal(inv.amount_value, 138.05); // 125.50 + 10%
  assert.match(inv.notes, /Made in the OS by mira/);
  assert.match(inv.notes, /Bruce OKed it/);
  const pdf = inv.files.find((f: any) => f.kind === "pdf"), html = inv.files.find((f: any) => f.kind === "html");
  assert.ok(pdf.path.includes(`${YEAR}/BW-INV-${YEAR}-001-Dale-Porter`));
  assert.equal(new Set(links(pdf.path)).size, 2, "both QR links are on the PDF");
  const page = readFileSync(html.path, "utf8");
  assert.match(page, /"showQr": true/);
  assert.match(page, new RegExp(`<title>Invoice BW-INV-${YEAR}-001 \\| Dale Porter</title>`));
  const owner = await api.get("/os/api/finance/invoices");
  assert.ok(owner.data.rows.some((r: any) => r.invoice_number === inv.invoice_number), "it's in Finance");
  assert.equal(owner.data.next, `BW-INV-${YEAR}-002`);
  assert.equal(owner.data.maker.on, true);
});

test("words a client could type can't break out of the page", { skip }, async () => {
  const { status, data: inv } = await as("POST", "/os/api/agent/invoices/make", { client: "A </script><b>B & C", items: [{ desc: "$& $1 </script>", qty: 1, rate: 1 }] });
  assert.equal(status, 200, JSON.stringify(inv));
  const page = readFileSync(inv.files.find((f: any) => f.kind === "html").path, "utf8");
  assert.ok(!page.includes("A </script>"), "the name is escaped in the script");
});

test("QR codes come off only when asked", { skip }, async () => {
  const { data: inv } = await as("POST", "/os/api/agent/invoices/make", { client: "No QR", items: ITEMS, qr: false });
  assert.equal(links(inv.files.find((f: any) => f.kind === "pdf").path).length, 0);
  assert.match(readFileSync(inv.files.find((f: any) => f.kind === "html").path, "utf8"), /"showQr": false/);
});

test("nothing is made or numbered from a bad request", { skip }, async () => {
  const before = (await api.get("/os/api/finance/invoices")).data.next;
  assert.equal((await as("POST", "/os/api/agent/invoices/make", { client: "", items: ITEMS })).status, 400);
  assert.equal((await as("POST", "/os/api/agent/invoices/make", { client: "X", items: [] })).status, 400);
  assert.equal((await as("POST", "/os/api/agent/invoices/make", { client: "X", items: [{ desc: "", qty: 1, rate: 1 }] })).status, 400);
  assert.equal((await as("POST", "/os/api/agent/invoices/make", { client: "X", items: ITEMS, due: "soon" })).status, 400);
  assert.equal((await api.get("/os/api/finance/invoices")).data.next, before);
});

test("a quote has its own ledger, QR codes on, and a new copy never replaces the old one", { skip }, async () => {
  const { status, data: q } = await as("POST", "/os/api/agent/quotes", { client: "Dale Porter", items: ITEMS, scope: "What's included" });
  assert.equal(status, 200, JSON.stringify(q));
  assert.equal(q.quote_number, `BW-Q-${YEAR}-001`);
  assert.equal(q.amount_value, 125.5);
  const first = q.files.find((f: any) => f.kind === "pdf").path;
  assert.equal(new Set(links(first)).size, 2);
  const before = readFileSync(first);
  const { data: r2 } = await as("POST", `/os/api/agent/quotes/${q.quote_number}/remake`, { items: [{ desc: "Flyer edits", qty: 1, rate: 90 }], log: "price change" });
  assert.equal(r2.quote_number, q.quote_number);
  assert.equal(r2.amount_value, 90);
  assert.equal(r2.document.revision, 2);
  assert.equal(r2.files.filter((f: any) => f.kind === "pdf").length, 2);
  assert.deepEqual(readFileSync(first), before);
  assert.ok(r2.files.some((f: any) => f.path.includes(`${q.quote_number}-R2-Dale-Porter.pdf`)));
  assert.equal((await api.get("/os/api/finance/overview")).status, 200);
});

test("a quote becomes a draft invoice once, and stays on file", { skip }, async () => {
  const { data: q } = await as("POST", "/os/api/agent/quotes", { client: "Quote To Invoice", items: ITEMS, scope: "The scope" });
  const { status, data: inv } = await as("POST", `/os/api/agent/quotes/${q.quote_number}/invoice`, { due: `${YEAR}-12-01`, log: "Bruce said go" });
  assert.equal(status, 200, JSON.stringify(inv));
  assert.match(inv.invoice_number, /^BW-INV-/);
  assert.equal(inv.status, "draft");
  assert.equal(inv.amount_value, 125.5);
  assert.match(inv.notes, new RegExp(`From quote ${q.quote_number}`));
  assert.equal(inv.document.data.notes, "The scope");
  const after = (await as("GET", `/os/api/agent/quotes/${q.quote_number}`)).data;
  assert.equal(after.status, "invoiced");
  assert.equal(after.invoice_id, inv.id);
  assert.equal((await as("POST", `/os/api/agent/quotes/${q.quote_number}/invoice`, {})).status, 400);
});

test("a paid invoice stays as it is; one made by hand has nothing to change from", { skip }, async () => {
  const { data: inv } = await as("POST", "/os/api/agent/invoices/make", { client: "Paid Up", items: ITEMS });
  await as("PUT", `/os/api/agent/invoices/${inv.invoice_number}`, { status: "paid" });
  assert.equal((await as("POST", `/os/api/agent/invoices/${inv.invoice_number}/remake`, { client: "Changed" })).status, 400);
  const { data: bare } = await as("POST", "/os/api/agent/invoices", { client_name: "Reserved only" });
  assert.equal((await as("POST", `/os/api/agent/invoices/${bare.invoice_number}/remake`, { client: "Changed" })).status, 400);
});

test("a number on disk the ledger doesn't have shows as loose, until it's logged", { skip }, async () => {
  const dir = join(box.dir, "invoices");
  mkdirSync(join(dir, "2031"), { recursive: true });
  writeFileSync(join(dir, "2031", "BW-INV-2031-555-Handmade.pdf"), "x");
  writeFileSync(join(dir, "2031", "BW-Q-20311030-ABC-Handmade.pdf"), "x");
  await new Promise((r) => setTimeout(r, 61_000)); // past the 60 s cache
  const loose = (await as("GET", "/os/api/agent/invoices")).data.loose.map((r: any) => r.number);
  assert.ok(loose.includes("BW-INV-2031-555"), JSON.stringify(loose));
  assert.ok(loose.includes("BW-Q-20311030-ABC"), JSON.stringify(loose));
  const { status, data } = await as("POST", "/os/api/agent/quotes/add", {
    number: "BW-Q-20311030-ABC", client: "Handmade", items: ITEMS, date: "2031-10-30", pdf_path: join(dir, "2031", "BW-Q-20311030-ABC-Handmade.pdf"),
  });
  assert.equal(status, 200, JSON.stringify(data));
  assert.match(data.notes, /made outside the OS/);
  assert.equal(data.document.data.client, "Handmade");
  assert.equal((await as("POST", "/os/api/agent/quotes/add", { number: "BW-Q-20311030-ABC", client: "Again" })).status, 400);
  assert.equal((await as("POST", "/os/api/agent/quotes/add", { number: "hand-picked", client: "Bad" })).status, 400);
});

test("every agent's catalog has the actions", { skip }, async () => {
  const names = (await as("GET", "/os/api/agent/actions")).data.actions.map((a: any) => a.name);
  for (const n of ["invoices.make", "invoices.remake", "invoices.list", "invoices.get", "quotes.make", "quotes.remake", "quotes.list", "quotes.get", "quotes.update", "quotes.invoice", "quotes.add"]) assert.ok(names.includes(n), n);
});

test("the agent's CLI makes and lists them", { skip }, () => {
  const env = { ...process.env, BWOS_URL: box.base, BWOS_AGENT_KEYS: `mira:${AGENT_KEY}` };
  const out = execFileSync("python3", ["scripts/bw-invoice", "quote", "--client", "From The CLI", "--item", "Flyer | edits|1|75", "--scope", "Words"], { env, encoding: "utf8" });
  assert.match(out, /BW-Q-\d{4}-\d{3}\s+DRAFT\s+\$75\.00\s+From The CLI/);
  assert.match(execFileSync("python3", ["scripts/bw-invoice", "quotes"], { env, encoding: "utf8" }), /From The CLI/);
});

// A printed "fi" or "ff" is one joined letter shape, and it comes back from the PDF as a piece of its own ("O ffi ces"),
// so the check that the client's name is on the page must not mind where the pieces were cut (found 2026-12-02: the owner's
// own filed quotes read back "con fi rming", and a quote for a "Law Offices of…" was refused).
test("a client whose name has fi, ff or fl in it gets its invoice and its quote", { skip }, async () => {
  const { box: b, srv: s } = await boot({});
  try {
    for (const name of ["Law Offices of Maria L. Brennan APC", "Pacific Affinity Staffing", "Truffle & Toffee Flowers"]) {
      const inv = await agent(b)("POST", "/os/api/agent/invoices/make", { client: name, items: ITEMS });
      assert.equal(inv.status, 200, `${name}: ${JSON.stringify(inv.data)}`);
      assert.equal(inv.data.client_name, name);
      const q = await agent(b)("POST", "/os/api/agent/quotes", { client: name, items: ITEMS, scope: "The first office fit-out, confirmed" });
      assert.equal(q.status, 200, `${name}: ${JSON.stringify(q.data)}`);
    }
  } finally { await stop(s); }
});

test("with the NAS away nothing lands on local disk", { skip }, async () => {
  const { box: b, srv: s } = await (async () => {
    const away = await sandbox();
    const cfg = JSON.parse(readFileSync(join(away.dir, "config.json"), "utf8"));
    cfg.finance = { ...cfg.finance, documentStudio: STUDIO, invoiceDir: join(away.dir, "not-mounted", "Documents", "Invoices") };
    cfg.browser = { chrome: CHROME };
    writeFileSync(join(away.dir, "config.json"), JSON.stringify(cfg));
    return { box: away, srv: await start(away) };
  })();
  try {
    const r = await agent(b)("POST", "/os/api/agent/invoices/make", { client: "Away", items: ITEMS });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /NAS mounted/);
    assert.ok(!existsSync(join(b.dir, "not-mounted")));
    assert.equal((await client(b).get("/os/api/finance/invoices")).data.rows.length, 0);
  } finally { await stop(s); }
});

test("an OS without the page has no maker, and the tracker still works", { skip }, async () => {
  const bare = await sandbox();
  const s = await start(bare);
  try {
    const list = (await client(bare).get("/os/api/finance/invoices")).data;
    assert.equal(list.maker.on, false);
    assert.equal(list.rows.length, 0);
    const r = await agent(bare)("POST", "/os/api/agent/invoices/make", { client: "Nope", items: ITEMS });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /can't make documents/);
    const tracked = await agent(bare)("POST", "/os/api/agent/invoices", { client_name: "Tracker" });
    assert.equal(tracked.status, 200, JSON.stringify(tracked.data));
  } finally { await stop(s); }
});

// 2026-12-31: run where the clock is UTC, an invoice made after 4 PM was numbered 2027 and filed and dated in 2026.
test("on a server whose clock is UTC, New Year's Eve is still this year until midnight where the owner is", async () => {
  const box = await sandbox(), api = client(box), as = agent(box);
  const evening = Date.parse("2027-01-01T02:00:00Z"); // 6 PM on December 31, 2026 in Los Angeles
  const srv = await start(box, { TZ: "UTC", NODE_OPTIONS: `--import ${join(import.meta.dirname, "clock-on.ts")}`, [CLOCK_ENV]: String(evening - Date.now()) });
  try {
    const { data: one } = await as("POST", "/os/api/agent/invoices", { client_name: "Dale Porter" });
    assert.equal(one.invoice_number, "BW-INV-2026-001");
    await as("PUT", `/os/api/agent/invoices/${one.invoice_number}`, { amount: "100", status: "paid" });
    const { data: money } = await api.get("/os/api/finance/invoices");
    assert.equal(money.next, "BW-INV-2026-002");
    assert.equal(money.rows[0].paid_date, "2026-12-31", "paid on the day it was paid");
    assert.equal(money.summary.paidYtd, 100, "and counted in the year that isn't over yet");
    assert.equal((await api.get("/os/api/finance/quotes")).data.next, "BW-Q-2026-001");
  } finally { await stop(srv); }
});
