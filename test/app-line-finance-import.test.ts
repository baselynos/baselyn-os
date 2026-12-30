// Finance from the owner's phone: pick the money exports, unlock, see the OS's preview, Import. The
// same PIN, tries and wait as the Finance tab, the same import and audit line, and only for a phone the owner paired.
// Made-up money only; the phone line is the private socket with a test key.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { connectLocal } from "../server/app-line/local.ts";
import { client, configure, sandbox, start, stop, type Box } from "./helpers.ts";

const fakeLocalKey = "47".repeat(32);
const phone = "owner-phone", other = "second-phone";
const csv = (head: string, rows: string[]) => [head, ...rows].join("\n") + "\n";
const ACCOUNTS = csv("institution,account_name,account_type,last_four,current_balance,available_balance,credit_limit,currency,data_last_updated", [
  "Sample Bank,EVERYDAY CHECKING,Depository / Checking,1111,250,250,,USD,2026-11-30T00:00:00Z",
  "Sample Bank,SAMPLE REWARDS CARD,Credit / Credit Card,2222,120,880,1000,USD,2026-11-30T00:00:00Z",
]);
const TRANSACTIONS = "﻿" + csv("date,institution,account_name,merchant_description,amount,category,pending", [
  "2026-11-20,Sample Bank,EVERYDAY CHECKING,Corner Market,12.50,Groceries,false",
  "2026-11-24,Sample Bank,SAMPLE REWARDS CARD,Café Example,4.75,Dining & Drinks,true",
]);
const BILLS = csv("merchant,expected_amount,frequency,next_estimated_date,account,confidence", [
  "Sample Phone Co,45.00,monthly,2026-12-15,SAMPLE REWARDS CARD,high",
]);

async function line(path: string) {
  const ws = await connectLocal(path, "/os/api/app-line/local", "os", fakeLocalKey);
  const frames: any[] = [];
  const waiting = new Set<() => void>();
  ws.on("message", (raw) => { frames.push(JSON.parse(raw.toString())); for (const check of waiting) check(); });
  let count = 0;
  const wait = (match: (frame: any) => boolean) => new Promise<any>((resolve, reject) => {
    const timer = setTimeout(() => { waiting.delete(check); reject(new Error("No answer in time")); }, 15_000);
    function check() {
      const frame = frames.find(match);
      if (frame) { clearTimeout(timer); waiting.delete(check); resolve(frame); }
    }
    waiting.add(check);
    check();
  });
  const frame = (payload: object) => { const id = String(++count); ws.send(JSON.stringify({ id, ...payload })); return wait((f) => f.id === id); };
  const call = async (device: string, m: string, p: unknown = {}) => {
    const id = String(++count);
    ws.send(JSON.stringify({ device, req: { t: "req", id, m, p } }));
    return (await wait((f) => f.res?.id === id)).res;
  };
  const ok = async (device: string, m: string, p: unknown = {}) => {
    const res = await call(device, m, p);
    assert.equal(res.ok, true, JSON.stringify(res));
    return res.r;
  };
  async function upload(device: string, name: string, text: string | Buffer, mime = "text/csv") {
    const bytes = Buffer.from(text);
    const { transfer } = await ok(device, "upload.begin", { for: "finance", name, mime, size: bytes.length });
    for (let seq = 0, at = 0; at < bytes.length; seq++, at += 65_000)
      assert.equal((await frame({ device, chunk: { transfer, seq, data: bytes.subarray(at, at + 65_000).toString("base64") } })).next, seq + 1);
    assert.equal((await frame({ device, finish: transfer })).done, true);
    return transfer as string;
  }
  return { ws, call, ok, upload };
}

async function os(t: { after: (fn: () => unknown) => void }, finance = true) {
  const box = await sandbox();
  // The socket's folder is checked by its real path (a Mac's temp folder is behind a link).
  const osSocket = join(realpathSync(box.dir), "sock", "os.sock");
  // A voice service address only so a voice sample can be started (a transfer for another purpose); nothing calls it.
  configure(box, (c) => { c.features = { appLine: true, finance }; c.appLine = { osSocket, transcript: "http://127.0.0.1:9" }; });
  const server = await start(box, { BWOS_APP_LINE_LOCAL_KEY: fakeLocalKey });
  t.after(() => stop(server));
  const peer = await line(osSocket);
  t.after(async () => { peer.ws.terminate(); });
  for (const device of [phone, other]) await peer.ok(device, "boot", { app: "Fixture", protocol: 0, platform: "ios" });
  return { box, server, peer, web: client(box) };
}
const audits = (box: Box) => {
  const db = new DatabaseSync(join(box.dir, "finance.sqlite"), { readOnly: true });
  try { return db.prepare("select action, provider, detail from audit_log where action = 'bwos_finance_import'").all().map((row) => ({ ...row })); }
  finally { db.close(); }
};
const uploadKept = (box: Box, transfer: string) => existsSync(join(box.dir, "data", "app-line", "uploads", transfer));

test("with Finance off the phone isn't offered money imports and every door says so", { timeout: 40_000 }, async (t) => {
  const { peer } = await os(t, false);
  const boot = await peer.ok(phone, "boot", { app: "Fixture", protocol: 0, platform: "ios" });
  assert.ok(boot.has.includes("recordingRetry"));
  assert.ok(!boot.has.includes("financeImport"));
  for (const [m, p] of [["finance.locked", {}], ["finance.import", { files: ["a".repeat(32)], commit: false }],
    ["upload.begin", { for: "finance", name: "accounts.csv", mime: "text/csv", size: 10 }]] as const) {
    const res = await peer.call(phone, m, p);
    assert.deepEqual(res.error, { kind: "off", say: "Finance is turned off on your OS." }, m);
  }
});

test("money uploads are CSV files of 20 MB at most", { timeout: 40_000 }, async (t) => {
  const { peer, web } = await os(t);
  const boot = await peer.ok(phone, "boot", { app: "Fixture", protocol: 0, platform: "ios" });
  assert.ok(boot.has.includes("financeImport"));
  assert.ok((await web.get("/os/api/health")).data.loops.includes("phone-uploads"), "abandoned uploads are swept on their own");
  const begin = (p: object) => peer.call(phone, "upload.begin", { for: "finance", name: "accounts.csv", mime: "text/csv", size: 100, ...p });
  for (const name of ["accounts.txt", "accounts.csv.exe", "accounts", "accounts.xlsx"])
    assert.equal((await begin({ name })).error?.kind, "failed", name);
  for (const mime of ["image/png", "text/html", "application/json", ""])
    assert.equal((await begin({ mime })).error?.kind, "failed", mime);
  assert.equal((await begin({ size: 20 * 1024 * 1024 + 1 })).error?.kind, "too-big");
  assert.equal((await begin({ size: -1 })).error?.kind, "failed");
  for (const mime of ["text/csv", "text/csv; charset=utf-8", "TEXT/PLAIN", "application/vnd.ms-excel", "application/octet-stream",
    "application/csv", "text/comma-separated-values"])
    assert.equal((await begin({ mime, name: "Transactions.CSV" })).ok, true, mime);
  assert.equal((await begin({ size: 20 * 1024 * 1024 })).ok, true);
});

test("preview changes nothing and keeps the files; Import writes the same audit line as the web and removes them", { timeout: 40_000 }, async (t) => {
  const { box, peer, web } = await os(t);
  assert.deepEqual(await peer.ok(phone, "finance.locked"), { locked: false });
  const files = [await peer.upload(phone, "accounts.csv", ACCOUNTS), await peer.upload(phone, "transactions.csv", TRANSACTIONS, "text/plain"),
    await peer.upload(phone, "bills.csv", BILLS, "application/octet-stream")];

  const expected = { accounts: 2, accountsNew: 2, txSeen: 2, txNew: 2, txUpdated: 0, txRenamed: 0, bills: 1, unknown: [], unmatched: 0,
    renamedAccounts: [], range: ["2026-11-20", "2026-11-24"] };
  const preview = await peer.ok(phone, "finance.import", { files, commit: false });
  assert.deepEqual(preview, { summary: expected });
  assert.deepEqual((await web.get("/os/api/finance/accounts")).data, []);
  assert.deepEqual(audits(box), []);
  assert.ok(files.every((id) => uploadKept(box, id)), "a preview keeps the uploads for Import");

  assert.equal((await peer.call(other, "finance.import", { files, commit: true })).error?.kind, "not-found", "another phone's uploads aren't its own");
  const done = await peer.ok(phone, "finance.import", { files, commit: true });
  assert.deepEqual(done, { summary: expected });
  assert.equal((await web.get("/os/api/finance/accounts")).data.length, 2);
  assert.deepEqual((await web.get("/os/api/finance/transactions?limit=50")).data.rows.map((r: any) => r.description).sort(), ["Café Example", "Corner Market"]);
  assert.deepEqual(audits(box), [{ action: "bwos_finance_import", provider: "bruce-works-os", detail: "2 new tx, 2 accounts, 1 bills" }]);
  assert.ok(files.every((id) => !uploadKept(box, id)), "Import removes the uploads");
  // The phone lost the answer and asks again: the first import's own summary, and nothing imported twice.
  assert.deepEqual(await peer.ok(phone, "finance.import", { files: [...files].reverse(), commit: true }), { summary: expected });
  assert.equal(audits(box).length, 1);
  assert.equal((await peer.call(other, "finance.import", { files, commit: true })).error?.kind, "not-found", "a receipt is the phone's own");
  assert.equal((await peer.call(phone, "finance.import", { files, commit: false })).error?.kind, "not-found", "a preview has no receipt");

  // The same import again finds everything on file.
  const again = [await peer.upload(phone, "transactions.csv", TRANSACTIONS)];
  assert.equal((await peer.ok(phone, "finance.import", { files: again, commit: false })).summary.txNew, 0);
});

test("one to three different money files of this phone's own, for Finance", { timeout: 40_000 }, async (t) => {
  const { peer } = await os(t);
  const mine = await peer.upload(phone, "accounts.csv", ACCOUNTS);
  const { transfer: voice } = await peer.ok(phone, "upload.begin", { for: "voice", name: "accounts.csv", mime: "text/csv", size: 1 });
  const refuse = async (p: object, kind = "failed") => assert.equal((await peer.call(phone, "finance.import", { commit: false, ...p })).error?.kind, kind, JSON.stringify(p));
  await refuse({ files: [] });
  await refuse({ files: [mine, mine] });
  await refuse({ files: [mine, mine + "0", mine + "1", mine + "2"] });
  await refuse({ files: "accounts.csv" });
  await refuse({ files: [mine], commit: "yes" });
  await refuse({ files: [voice] });
  await refuse({ files: ["../../finance.sqlite"], commit: false }, "not-found");
  assert.equal((await peer.ok(phone, "finance.import", { files: [mine], commit: false })).summary.accounts, 2);
});

test("with a PIN: every import asks for it, wrong tries count with the web's, then everyone waits", { timeout: 40_000 }, async (t) => {
  const { box, peer, web } = await os(t);
  const pin = "4821";
  assert.equal((await web.post("/os/api/finance/lock/set", { pin })).status, 200);
  assert.deepEqual(await peer.ok(phone, "finance.locked"), { locked: true });
  const files = [await peer.upload(phone, "accounts.csv", ACCOUNTS)];
  const attempt = (p: object) => peer.call(phone, "finance.import", { files, commit: false, ...p });

  assert.deepEqual((await attempt({})).error, { kind: "failed", say: "Enter your Finance PIN." });
  assert.equal((await attempt({ pin })).ok, true, "the right PIN previews");
  assert.deepEqual((await attempt({ pin: "0000" })).error, { kind: "failed", say: "That's not it. 4 tries left." });
  assert.deepEqual((await attempt({ pin: "1111" })).error, { kind: "failed", say: "That's not it. 3 tries left." });
  // The web's unlock and the phone share one count.
  assert.equal((await web.post("/os/api/finance/lock/unlock", { pin: "2222" })).data.error, "That's not it. 2 tries left.");
  assert.deepEqual((await attempt({ pin: 4821 })).error, { kind: "failed", say: "That's not it. 1 try left." }, "a PIN that isn't text is a wrong try");
  const last = await attempt({ pin: "9999" });
  assert.deepEqual(last.error, { kind: "busy", say: "Too many wrong tries. Wait 15 minutes." });
  assert.deepEqual((await attempt({ pin })).error, { kind: "busy", say: "Too many wrong tries. Wait 15 minutes." }, "even the right PIN waits");
  assert.equal((await peer.call(phone, "finance.import", { files, commit: true, pin })).error?.kind, "busy", "and so does Import");
  assert.equal((await web.post("/os/api/finance/lock/unlock", { pin })).status, 429, "the web waits too");
  assert.deepEqual(audits(box), []);
  assert.ok(uploadKept(box, files[0]));
});

test("a wrong PIN never comes back in an answer and the right one resets the count", { timeout: 40_000 }, async (t) => {
  const { peer, web } = await os(t);
  const pin = "735019";
  await web.post("/os/api/finance/lock/set", { pin });
  const files = [await peer.upload(phone, "transactions.csv", TRANSACTIONS)];
  for (const guess of ["735018", "735017", "735016", "735015"]) {
    const res = await peer.call(phone, "finance.import", { files, commit: false, pin: guess });
    assert.doesNotMatch(JSON.stringify(res), new RegExp(guess));
  }
  const res = await peer.ok(phone, "finance.import", { files, commit: true, pin });
  assert.equal(res.summary.txNew, 2);
  assert.deepEqual((await peer.call(phone, "finance.import", { files: [await peer.upload(phone, "a.csv", ACCOUNTS)], commit: false, pin: "000000" })).error,
    { kind: "failed", say: "That's not it. 4 tries left." }, "the right PIN started the count over");
});

test("a Finance lock file that can't be read keeps the phone's import, the Finance tab and the lock locked", { timeout: 40_000 }, async (t) => {
  const { box, peer, web } = await os(t);
  const files = [await peer.upload(phone, "accounts.csv", ACCOUNTS)];
  mkdirSync(join(box.dir, "data"), { recursive: true });
  writeFileSync(join(box.dir, "data", "finance-lock.json"), "{not a pin", { mode: 0o600 });
  assert.deepEqual(await peer.ok(phone, "finance.locked"), { locked: true });
  const said = { kind: "failed", say: "Finance's lock can't be read on your OS. Check it on the OS." };
  assert.deepEqual((await peer.call(phone, "finance.import", { files, commit: false })).error, said, "no PIN given");
  assert.deepEqual((await peer.call(phone, "finance.import", { files, commit: true, pin: "4821" })).error, said);
  assert.equal((await web.get("/os/api/finance/overview")).status, 423);
  assert.deepEqual((await web.get("/os/api/finance/lock")).data, { set: true, unlocked: false });
  assert.equal((await web.post("/os/api/finance/lock/unlock", { pin: "4821" })).status, 503);
  assert.ok(!existsSync(join(box.dir, "finance.sqlite")) || !audits(box).length, "nothing was imported");
  assert.ok(uploadKept(box, files[0]));
});

test("two exports of the same kind are turned away before anything, naming both, and the uploads stay", { timeout: 40_000 }, async (t) => {
  const { box, peer, web } = await os(t);
  const later = TRANSACTIONS.replace("Corner Market", "Corner Market Two");
  const files = [await peer.upload(phone, "transactions.csv", TRANSACTIONS), await peer.upload(phone, "transactions (1).csv", later),
    await peer.upload(phone, "accounts.csv", ACCOUNTS)];
  const said = { kind: "failed", say: "“transactions.csv” and “transactions (1).csv” are both transaction exports. Import one of each kind at a time." };
  for (const commit of [false, true]) assert.deepEqual((await peer.call(phone, "finance.import", { files, commit })).error, said, `commit ${commit}`);
  assert.ok(files.every((id) => uploadKept(box, id)), "nothing was removed");
  assert.deepEqual((await web.get("/os/api/finance/accounts")).data, []);
  assert.ok(!existsSync(join(box.dir, "finance.sqlite")) || !audits(box).length);
});

test("a file that isn't UTF-8 is turned away before anything, with how to fix it", { timeout: 40_000 }, async (t) => {
  const { box, peer, web } = await os(t);
  const windows = Buffer.from(TRANSACTIONS.replace("﻿", ""), "latin1"); // "Café" as Windows writes it: one byte, not UTF-8
  const files = [await peer.upload(phone, "transactions.csv", windows)];
  for (const commit of [false, true]) {
    const { error } = await peer.call(phone, "finance.import", { files, commit });
    assert.deepEqual(error, { kind: "failed", say: "“transactions.csv” isn't UTF-8 text. Export the file again as UTF-8 and try again." });
  }
  assert.ok(uploadKept(box, files[0]));
  assert.deepEqual((await web.get("/os/api/finance/transactions?limit=50")).data.rows ?? [], []);
});

test("a commit whose uploads couldn't be cleaned up still answers a replay with its first summary, for a day", { timeout: 40_000 }, async (t) => {
  if (process.getuid?.() === 0) return t.skip("root removes anything");
  const { box, peer } = await os(t);
  const files = [await peer.upload(phone, "transactions.csv", TRANSACTIONS)];
  const folders = files.map((id) => join(box.dir, "data", "app-line", "uploads", id));
  for (const folder of folders) chmodSync(folder, 0o555);
  let first;
  try {
    first = await peer.ok(phone, "finance.import", { files, commit: true });
    assert.equal(first.summary.txNew, 2);
    assert.ok(uploadKept(box, files[0]), "the cleanup didn't go through");
    assert.deepEqual(await peer.ok(phone, "finance.import", { files, commit: true }), first, "the replay is the first answer, not a second import");
  } finally { for (const folder of folders) chmodSync(folder, 0o755); }
  assert.equal(audits(box).length, 1);
  // A day on, the receipt is gone: the same ids are just uploads again (here still on disk) and import as such.
  const db = new DatabaseSync(join(box.dir, "finance.sqlite"));
  try { db.prepare("update bwos_import_receipts set at = ?").run(new Date(Date.now() - 25 * 60 * 60_000).toISOString()); }
  finally { db.close(); }
  const again = await peer.ok(phone, "finance.import", { files, commit: true });
  assert.equal(again.summary.txNew, 0);
  assert.equal(audits(box).length, 2);
});
