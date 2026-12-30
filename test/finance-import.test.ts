// Finance CSV import against the real server: the ChatGPT export renames things between runs (merchant text, a card's
// name), so a second export that overlaps the first must match what's on file instead of adding it again.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { client, sandbox, start, stop, type Box } from "./helpers.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
before(async () => {
  box = await sandbox();
  srv = await start(box);
  api = client(box);
});
after(async () => { if (srv) await stop(srv); });

const csv = (head: string, rows: string[]) => [head, ...rows].join("\n") + "\n";
const accounts = (rows: string[]) => ({ name: "accounts.csv", text: csv("institution,account_name,account_type,last_four,current_balance,available_balance,credit_limit,currency,data_last_updated", rows) });
const txs = (rows: string[]) => ({ name: "transactions.csv", text: csv("date,institution,account_name,merchant_description,amount,category,pending", rows) });
const importNow = async (files: any[], commit = true) => {
  const r = await api.post(`/os/api/finance/import?commit=${commit ? 1 : 0}`, { files });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data;
};
const allTx = async () => (await api.get("/os/api/finance/transactions?limit=5000")).data.rows as any[];
const allAccounts = async () => (await api.get("/os/api/finance/accounts")).data as any[];

const ACCTS = accounts([
  "Harbor CU,EVERYDAY DEBIT,Depository / Checking,1001,100,100,,USD,2026-09-28T00:00:00Z",
  "Summit,SUMMIT REWARDS VISA,Credit / Credit Card,2002,2570,-570,2000,USD,2026-09-28T00:00:00Z",
  "Coastline,PLUS CHECKING,Depository / Checking,3003,50,50,,USD,2026-09-28T00:00:00Z",
]);

test("a later export with renamed merchants and a renamed card adds only what's new", async () => {
  const first = await importNow([ACCTS, txs([
    "2026-08-25,Harbor CU,EVERYDAY DEBIT,DEBIT PURCHASE 0824 1234&@#KFC D,12.36,Dining & Drinks,false",
    "2026-08-29,Harbor CU,EVERYDAY DEBIT,DEBIT PURCHASE 0827 DAVES HOT CHICK,1.61,Dining & Drinks,false",
    "2026-08-29,Harbor CU,EVERYDAY DEBIT,DEBIT PURCHASE 0827 DAVES HOT CHICK,13.09,Dining & Drinks,false",
    "2026-09-22,Summit,SUMMIT REWARDS VISA,LATE FEE,35.0,Financial,false",
    "2026-09-26,Coastline,PLUS CHECKING,Twilio,20.0,Services,true",
    "2026-09-26,Coastline,PLUS CHECKING,Car Wash,26.0,Transportation,false",
  ])]);
  assert.equal(first.txNew, 6);

  const second = await importNow([ACCTS, txs([
    "2026-08-25,Harbor CU,EVERYDAY DEBIT,KFC,12.36,Dining & Drinks,false",                          // renamed merchant
    "2026-08-29,Harbor CU,EVERYDAY DEBIT,Dave's Hot Chicken,1.61,Dining & Drinks,false",
    "2026-08-29,Harbor CU,EVERYDAY DEBIT,Dave's Hot Chicken,13.09,Dining & Drinks,false",
    "2026-09-22,Summit,Summit Rewards Platinum Visa,Late Fee,35.0,Financial,false",            // renamed card and merchant
    "2026-09-27,Coastline,PLUS CHECKING,Twilio,20.0,Services,false",                               // the pending one posted a day later
    "2026-09-26,Coastline,PLUS CHECKING,Car Wash,26.0,Transportation,false",                       // exactly as before
    "2026-09-27,Coastline,PLUS CHECKING,Car Wash,26.0,Transportation,false",                       // a second wash: new
    "2026-10-02,Harbor CU,EVERYDAY DEBIT,Walmart,99.95,Shopping,false",                            // new
    "2026-08-25,Coastline,PLUS CHECKING,KFC,12.36,Dining & Drinks,false",                          // same amount, other account: new
  ])]);
  assert.equal(second.txSeen, 9);
  assert.equal(second.txNew, 3, "the second wash, Walmart, and the Coastline charge");
  assert.equal(second.txRenamed, 5, "KFC, both Dave's, the late fee and Twilio");
  assert.equal(second.txUpdated, 1, "Twilio posted");
  assert.deepEqual(second.renamedAccounts, [{ from: "Summit Rewards Platinum Visa", to: "SUMMIT REWARDS VISA" }]);
  assert.equal(second.unmatched, 0);

  const rows = await allTx();
  assert.equal(rows.length, 9);
  const twilio = rows.filter((t) => t.description === "Twilio");
  assert.equal(twilio.length, 1);
  assert.equal(twilio[0].pending, 0);
  assert.equal(twilio[0].date, "2026-09-27", "a pending charge takes the date it posted on");
  const accts = await allAccounts();
  assert.equal(accts.length, 3, "no second Summit account");
  assert.equal(rows.filter((t) => t.account_name === "SUMMIT REWARDS VISA").length, 1);

  const again = await importNow([ACCTS, txs([
    "2026-08-25,Harbor CU,EVERYDAY DEBIT,KFC,12.36,Dining & Drinks,false",
    "2026-09-22,Summit,Summit Rewards Platinum Visa,Late Fee,35.0,Financial,false",
    "2026-09-27,Coastline,PLUS CHECKING,Car Wash,26.0,Transportation,false",
    "2026-10-02,Harbor CU,EVERYDAY DEBIT,Walmart,99.95,Shopping,false",
  ])]);
  assert.equal(again.txNew, 0, "the same export again adds nothing");
  assert.deepEqual(again.renamedAccounts, [], "the card's other name is remembered");
});

test("a match is one-to-one and never further than 3 days", async () => {
  const before = (await allTx()).length;
  const r = await importNow([txs([
    "2026-10-02,Harbor CU,EVERYDAY DEBIT,WALMART SUPERCENTER,99.95,Shopping,false",   // the Walmart on file
    "2026-10-03,Harbor CU,EVERYDAY DEBIT,WALMART SUPERCENTER #2,99.95,Shopping,false", // a second one the day after: new
    "2026-10-09,Harbor CU,EVERYDAY DEBIT,Walmart,99.95,Shopping,false",                // a week later: new
  ])]);
  assert.equal(r.txRenamed, 1);
  assert.equal(r.txNew, 2);
  assert.equal((await allTx()).length, before + 2);
});

test("a renamed charge that repeats every few weeks matches each time", async () => {
  await importNow([txs([
    "2026-08-21,Coastline,PLUS CHECKING,HARBOR TECHNOLOG PAYROLL PPD ID,-200.0,Income,false",
    "2026-09-04,Coastline,PLUS CHECKING,HARBOR TECHNOLOG PAYROLL PPD ID,-200.0,Income,false",
    "2026-09-22,Coastline,PLUS CHECKING,HARBOR TECHNOLOG PAYROLL PPD ID,-200.0,Income,false",
  ])]);
  const r = await importNow([txs([
    "2026-08-21,Coastline,PLUS CHECKING,Harbor Technology Payroll,-200.0,Income,false",
    "2026-09-04,Coastline,PLUS CHECKING,Harbor Technologies Payroll,-200.0,Income,false",
    "2026-09-22,Coastline,PLUS CHECKING,Harbor Technology Payroll,-200.0,Income,false",
    "2026-10-07,Coastline,PLUS CHECKING,Harbor Technology Payroll,-200.0,Income,false",
  ])]);
  assert.equal(r.txRenamed, 3);
  assert.equal(r.txNew, 1, "only October's");
});

test("a preview writes nothing", async () => {
  const before = (await allTx()).length, accts = (await allAccounts()).length;
  const r = await importNow([accounts(["Amex,Gold Card,Credit / Credit Card,1001,10,,,USD,2026-10-01T00:00:00Z"]),
    txs(["2026-10-20,Amex,Gold Card,Coffee,4.5,Dining & Drinks,false", "2026-10-20,Summit,Summit Rewards Card,Fee,1,Financial,false"])], false);
  assert.equal(r.txNew, 2);
  assert.equal(r.accountsNew, 1);
  assert.equal((await allTx()).length, before);
  assert.equal((await allAccounts()).length, accts);
});

test("an account renamed in accounts.csv keeps its id when the bank and last four match", async () => {
  const before = await allAccounts();
  const r = await importNow([accounts(["Coastline,Coastline Plus Checking,Depository / Checking,3003,75,75,,USD,2026-10-20T00:00:00Z"])]);
  assert.equal(r.accountsNew, 0);
  assert.deepEqual(r.renamedAccounts, [{ from: "Coastline Plus Checking", to: "PLUS CHECKING" }]);
  const after = await allAccounts();
  assert.equal(after.length, before.length);
  assert.equal(after.find((a) => a.last_four === "3003").balance, 75);
});

test("two exports of one kind are turned away, naming both, instead of one being dropped", async () => {
  const before = (await allTx()).length;
  const second = { ...txs(["2026-10-01,Coastline,PLUS CHECKING,Only In The Second,9.0,Services,false"]), name: "transactions (1).csv" };
  const r = await api.post("/os/api/finance/import?commit=1", { files: [txs(["2026-10-01,Coastline,PLUS CHECKING,Only In The First,8.0,Services,false"]), second] });
  assert.equal(r.status, 400);
  assert.equal(r.data.error, "“transactions.csv” and “transactions (1).csv” are both transaction exports. Import one of each kind at a time.");
  assert.equal((await allTx()).length, before);
});
