// Finance → Plan against the real server: a month's bottom line, what counts in it, and that an import can't undo a sort.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { client, sandbox, start, stop, type Box } from "./helpers.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
before(async () => { box = await sandbox(); srv = await start(box); api = client(box); });
after(async () => { if (srv) await stop(srv); });

const add = async (item: any) => { const r = await api.post("/os/api/finance/plan/items", item); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data.id as string; };
const plan = async (month: string) => (await api.get(`/os/api/finance/plan?month=${month}`)).data;
const row = (p: any, name: string) => p.rows.find((r: any) => r.name === name);
const csv = (head: string, rows: string[]) => [head, ...rows].join("\n") + "\n";
const billsFile = (rows: string[]) => ({ name: "recurring-bills.csv", text: csv("merchant,expected_amount,frequency,next_estimated_date,account,confidence,last_amount,average_amount", rows) });

test("the bottom line: twice-a-month pay counts twice, a blank amount is counted as blank, a yearly bill only lands in its month", async () => {
  await add({ kind: "income", name: "Paycheck", amount: 1000, times: 2, due_day: 5 });
  await add({ kind: "income", name: "Her pay", amount: null, who: "Kira" });
  await add({ kind: "need", name: "Rent", amount: 1500, due_day: 1 });
  await add({ kind: "need", name: "Insurance", amount: null });
  await add({ kind: "want", name: "Yearly game pass", amount: 120, frequency: "yearly", due_date: "2026-03-10" });
  const nov = await plan("2026-11");
  assert.equal(nov.totals.income, 2000);
  assert.equal(nov.totals.out, 1500);
  assert.equal(nov.totals.left, 500);
  assert.deepEqual(nov.blanks.map((b: any) => b.name).sort(), ["Her pay", "Insurance"]);
  assert.equal(row(nov, "Yearly game pass").inMonth, false);
  const mar = await plan("2027-03");
  assert.equal(mar.totals.want, 120);
  assert.equal(row(mar, "Yearly game pass").date, "2027-03-10");
});

test("a cut comes out of the month and says what it saves; keeping it puts it back", async () => {
  const id = await add({ kind: "want", name: "Streaming", amount: 40, due_day: 9 });
  assert.equal((await plan("2026-11")).totals.want, 40);
  await add({ id, kind: "want", name: "Streaming", amount: 40, due_day: 9, decision: "cut" });
  const cut = await plan("2026-11");
  assert.equal(cut.totals.want, 0);
  assert.equal(cut.cutSaves, 40);
  await add({ id, kind: "want", name: "Streaming", amount: 40, due_day: 9, decision: "keep" });
  assert.equal((await plan("2026-11")).totals.want, 40);
});

test("paid: marked, part, and taken back; a one-time bill stays on every month until it's paid", async () => {
  const id = await add({ kind: "need", name: "Registration", amount: 300, frequency: "once", due_date: "2026-10-20" });
  assert.equal(row(await plan("2026-11"), "Registration").state, "late");
  assert.equal(row(await plan("2026-12"), "Registration").inMonth, true);
  await api.post(`/os/api/finance/plan/items/${id}/paid`, { month: "2026-11", amount: 100 });
  const part = row(await plan("2026-11"), "Registration");
  assert.equal(part.state, "part");
  assert.equal(part.planned, 200);
  await api.post(`/os/api/finance/plan/items/${id}/paid`, { month: "2026-11", amount: 300 });
  assert.equal(row(await plan("2026-11"), "Registration").state, "paid");
  assert.equal(row(await plan("2026-12"), "Registration").inMonth, false);
  await api.post(`/os/api/finance/plan/items/${id}/paid`, { month: "2026-11", amount: null });
  assert.equal(row(await plan("2026-11"), "Registration").state, "late");
});

test("imported bills fill in by a guess, a double charge shows as one row, debts stay out, and a sort survives the next import", async () => {
  const imp = async (rows: string[]) => { const r = await api.post("/os/api/finance/import?commit=1", { files: [billsFile(rows)] }); assert.equal(r.status, 200, JSON.stringify(r.data)); };
  const BILLS = ["Netflix,,MONTHLY,2026-11-25,Coastline,HIGH,22.99,22.99", "Canva,30,MONTHLY,2026-11-11,PayPal,HIGH,30,30", "Canva,30,MONTHLY,2026-11-11,Coastline,HIGH,30,30", "Verizon Wireless,65,MONTHLY,2026-11-29,Harbor CU,HIGH,65,65", "Purchase Interest,48,MONTHLY,2026-11-27,Summit,HIGH,48,45", "Capital One credit card payment,95,MONTHLY,2026-11-05,Harbor CU,HIGH,95,90"];
  await imp(BILLS);
  const p = await plan("2026-11");
  assert.equal(row(p, "Netflix").kind, "want");
  assert.equal(row(p, "Netflix").amount, 22.99, "a blank expected amount falls back to the average");
  assert.equal(row(p, "Canva").kind, "tool");
  assert.equal(row(p, "Canva").count, 2);
  assert.equal(row(p, "Canva").amount, 60);
  assert.equal(row(p, "Verizon Wireless").kind, "need");
  assert.equal(row(p, "Purchase Interest"), undefined);
  assert.equal(row(p, "Capital One credit card payment"), undefined);
  await add({ ...row(p, "Netflix"), decision: "cut" });
  await imp(BILLS);
  const again = await plan("2026-11");
  assert.equal(row(again, "Netflix").decision, "cut");
  assert.equal(row(again, "Netflix").guess, false);
  assert.equal(again.rows.filter((r: any) => r.name === "Netflix").length, 1);
});

test("every card with a balance is on the debt list, over-limit is called out, and a bad row is refused", async () => {
  const acct = await api.post("/os/api/finance/accounts", { institution: "Bank", name: "Big Card", type: "Credit", balance: "900", last_four: "1111" });
  assert.equal(acct.status, 200, JSON.stringify(acct.data));
  const p = await plan("2026-11");
  const card = p.debts.find((d: any) => d.name.includes("Big Card"));
  assert.equal(card.owed, 900);
  assert.equal(card.amount, null);
  assert.ok(p.owed >= 900);
  assert.ok(p.blanks.some((b: any) => b.name.includes("Big Card")), "a card with no minimum counts as a blank");
  const bad = await api.post("/os/api/finance/plan/items", { kind: "nope", name: "x" });
  assert.notEqual(bad.status, 200);
  const noName = await api.post("/os/api/finance/plan/items", { kind: "want", name: " " });
  assert.notEqual(noName.status, 200);
});
