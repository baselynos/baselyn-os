// Finance — runs on the existing FinanceOS SQLite file (config.finance.db).
//   • Invoices use the original business_invoices / business_invoice_documents tables, untouched in shape.
//   • Accounts, transactions and bills live in new bwos_* tables fed by the ChatGPT connected-accounts CSV export
//     (accounts.csv, transactions.csv, recurring-bills.csv). Each import merges; history accumulates past the export cap.
// Amount convention (same as the old FinanceOS): money in is positive, money out negative; debt balances negative.
import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { config } from "./config.ts";
import * as Docs from "./documents.ts";
import { notify } from "./notify.ts";
import { every } from "./timers.ts";
import * as features from "./features.ts";
import * as Square from "./square.ts";

const f = config.finance;
mkdirSync(dirname(f.db), { recursive: true });
const db = new DatabaseSync(f.db);
db.exec("pragma busy_timeout = 5000");

db.exec(`
  create table if not exists business_invoices (
    id text primary key, job_id text, client_name text not null, invoice_number text,
    amount text not null default '0', status text not null default 'draft', issued_date text, due_date text,
    paid_date text, notes text, created_at text not null, updated_at text not null);
  create table if not exists business_invoice_documents (
    invoice_id text primary key references business_invoices(id), html_filename text, pdf_filename text,
    sha256 text, created_at text not null, updated_at text not null);
  create table if not exists audit_log (
    id integer primary key autoincrement, at text not null, action text not null, provider text not null,
    status text not null, detail text);
  create table if not exists bwos_accounts (
    id text primary key, institution text not null, name text not null, type text not null, subtype text,
    last_four text, balance real not null default 0, available real, credit_limit real, currency text default 'USD',
    data_updated text, manual integer not null default 0, hidden integer not null default 0, notes text,
    updated_at text not null);
  create table if not exists bwos_transactions (
    id text primary key, account_id text not null, date text not null, description text not null, category text,
    amount real not null, pending integer not null default 0, import_id text, created_at text not null);
  create index if not exists bwos_tx_date on bwos_transactions(date);
  create table if not exists bwos_bills (
    id text primary key, merchant text not null, expected_amount real, frequency text, next_date text,
    account text, confidence text, import_id text, updated_at text not null);
  create table if not exists bwos_account_aliases (
    key text primary key, account_id text not null, added_at text not null);
  create table if not exists bwos_imports (
    id text primary key, at text not null, source text not null, accounts integer, tx_new integer,
    tx_updated integer, tx_seen integer, bills integer, note text);
  create table if not exists bwos_invoice_files (
    invoice_id text not null, kind text not null, path text not null, sha256 text, added_at text not null,
    primary key (invoice_id, path));
  create table if not exists bwos_quotes (
    id text primary key, quote_number text unique not null, client_name text not null, amount text, status text not null default 'draft',
    issued_date text, valid_until text, notes text, invoice_id text, created_at text not null, updated_at text not null);
  create table if not exists bwos_document_data (
    ref_id text primary key, kind text not null, data text not null, revision integer not null default 1, updated_at text not null);
  create table if not exists bwos_loose_seen (number text primary key, at text not null);
  create table if not exists bwos_import_receipts (key text primary key, at text not null, summary text not null);
`);

const now = () => new Date().toISOString();
/** Today, and this year, where the owner is. The server's own clock is often UTC: there, every evening is already
 *  tomorrow, and on December 31 the next invoice was numbered for the new year while it was dated and filed in the old. */
const today = () => Docs.localToday();
const thisYear = () => today().slice(0, 4);
const sid = (...parts: string[]) => createHash("sha1").update(parts.join("|")).digest("hex").slice(0, 16);
const num = (v: unknown) => {
  const n = parseFloat(String(v ?? "").replace(/[$,\s]/g, ""));
  return Number.isFinite(n) ? n : 0;
};
/** Who did it, as a note says it: the owner is "bruce" in the code of every OS, and their own name in what they read. */
const named = (who: string) => (who === "bruce" && !config.instance.stock ? config.instance.owner : who);
const audit = (action: string, who: string, detail: string) =>
  db.prepare("insert into audit_log (at, action, provider, status, detail) values (?,?,?,?,?)").run(now(), action, who, "ok", detail);

// ── One-time seed from the old FinanceOS tables ─────────
function seed() {
  const has = (t: string) => !!db.prepare("select 1 from sqlite_master where type='table' and name=?").get(t);
  const count = (db.prepare("select count(*) n from bwos_accounts").get() as any).n;
  if (count > 0 || !has("accounts")) return;
  const accts = db.prepare("select * from accounts").all() as any[];
  const ins = db.prepare(`insert or ignore into bwos_accounts (id, institution, name, type, subtype, last_four, balance, currency, data_updated, updated_at)
    values (?,?,?,?,?,?,?,?,?,?)`);
  for (const a of accts) ins.run(a.id, a.institution, a.name, a.type, a.subtype, a.mask, num(a.balance), a.currency ?? "USD", a.updated_at, now());
  if (has("transactions")) {
    const tins = db.prepare(`insert or ignore into bwos_transactions (id, account_id, date, description, category, amount, pending, import_id, created_at)
      values (?,?,?,?,?,?,?,?,?)`);
    for (const t of db.prepare("select * from transactions").all() as any[]) {
      tins.run(t.id, t.account_id, t.date, t.merchant || t.name, t.category, num(t.amount), t.pending ? 1 : 0, "seed", now());
    }
  }
  if (has("recurring_bills")) {
    const bins = db.prepare(`insert or ignore into bwos_bills (id, merchant, expected_amount, frequency, next_date, account, confidence, import_id, updated_at)
      values (?,?,?,?,?,?,?,?,?)`);
    for (const b of db.prepare("select * from recurring_bills").all() as any[]) {
      bins.run(b.id, b.merchant, num(b.expected_amount), b.frequency, b.next_estimated_date, b.account_label, b.confidence, "seed", now());
    }
  }
  db.prepare("insert into bwos_imports (id, at, source, accounts, tx_new, tx_updated, tx_seen, bills, note) values (?,?,?,?,?,?,?,?,?)")
    .run(randomUUID(), now(), "seed", accts.length, 0, 0, 0, 0, "Seeded from the original FinanceOS tables");
}
seed();

// ── CSV import (ChatGPT connected-accounts export) ──────
function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows.filter((r) => r.some((x) => x.trim()));
  if (!head) return [];
  const keys = head.map((h) => h.trim().toLowerCase().replace(/\s+/g, "_"));
  return body.map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? "").trim()])));
}

type Kind = "accounts" | "transactions" | "bills";
function kindOf(rows: Record<string, string>[]): Kind | null {
  const k = new Set(Object.keys(rows[0] ?? {}));
  if (k.has("merchant_description") || (k.has("amount") && k.has("date"))) return "transactions";
  if (k.has("expected_amount") || k.has("next_estimated_date")) return "bills";
  if (k.has("current_balance") || k.has("account_type")) return "accounts";
  return null;
}

const acctId = (inst: string, name: string, last4: string) => "acct_" + sid(inst.toLowerCase(), name.toLowerCase(), last4);
const acctKey = (inst: string, name: string) => `${inst.toLowerCase()}|${name.toLowerCase()}`;
const words = (s: string) => new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
const dayGap = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400_000;

// The export renames things between runs: a card's name ("SUMMIT REWARDS VISA" one month, "Summit Rewards
// Platinum Visa" the next) and merchant text ("DEBIT PURCHASE 0824 … KFC", later just "KFC"). Exact matching alone files
// those as new, so a row that isn't on file by its exact text is matched to one that is: same account, same amount,
// within RENAME_DAYS, and not already claimed by another row of this import.
const RENAME_DAYS = 3;

/** An import turned away before anything was read into the books, in words for the person importing. */
export class ImportProblem extends Error {}
const KIND_WORDS: Record<Kind, string> = { accounts: "account", transactions: "transaction", bills: "recurring-bill" };
/** How long a phone's commit receipt answers a replay of the same import (`importReceipt`). */
const RECEIPT_MS = 24 * 60 * 60_000;
/** The summary a commit saved under `key` within the last day, if any (the phone line: a replayed commit). */
export function importReceipt(key: string): ReturnType<typeof importCsv> | null {
  const row = db.prepare("select at, summary from bwos_import_receipts where key = ?").get(key) as { at: string; summary: string } | undefined;
  if (!row || !(Date.now() - Date.parse(row.at) < RECEIPT_MS)) return null;
  try { return JSON.parse(row.summary); } catch { return null; }
}

/** `receipt`: a key the summary of a commit is saved under, in the import's own transaction (the phone line). */
export function importCsv(files: { name: string; text: string }[], commit: boolean, receipt?: string) {
  const parsed: Partial<Record<Kind, Record<string, string>[]>> = {};
  const from: Partial<Record<Kind, string>> = {};
  const unknown: string[] = [];
  for (const file of files) {
    const rows = parseCsv(file.text);
    const k = kindOf(rows);
    // Two exports of one kind: one would be dropped without a word. Say so before anything is read in.
    if (k && from[k] !== undefined)
      throw new ImportProblem(`“${from[k]}” and “${file.name}” are both ${KIND_WORDS[k]} exports. Import one of each kind at a time.`);
    if (k) { parsed[k] = rows; from[k] = file.name; } else unknown.push(file.name);
  }
  const importId = randomUUID();
  const summary = { accounts: 0, accountsNew: 0, txSeen: 0, txNew: 0, txUpdated: 0, txRenamed: 0, bills: 0, unknown, unmatched: 0,
    renamedAccounts: [] as { from: string; to: string }[], range: [] as string[] };

  const known = (db.prepare("select id, institution, name, last_four, manual from bwos_accounts").all() as any[]);
  const existing = new Map(known.map((a) => [acctKey(a.institution, a.name), a.id as string]));
  for (const a of db.prepare("select key, account_id from bwos_account_aliases").all() as any[]) if (!existing.has(a.key)) existing.set(a.key, a.account_id);
  const upsertAcct = db.prepare(`insert into bwos_accounts (id, institution, name, type, subtype, last_four, balance, available, credit_limit, currency, data_updated, updated_at)
    values (?,?,?,?,?,?,?,?,?,?,?,?)
    on conflict(id) do update set type=excluded.type, subtype=excluded.subtype, balance=excluded.balance, available=excluded.available,
      credit_limit=excluded.credit_limit, data_updated=excluded.data_updated, updated_at=excluded.updated_at`);
  const insAlias = db.prepare("insert or replace into bwos_account_aliases (key, account_id, added_at) values (?,?,?)");
  // an account the export now calls something else: the one imported account at that bank with the same last four, or
  // (transactions carry no last four) whose name's words all appear in the new name or the other way round, 3+ shared
  const renamedFrom = (inst: string, name: string, last4: string) => {
    const same = known.filter((a) => !a.manual && a.institution.toLowerCase() === inst.toLowerCase());
    let hits = last4 ? same.filter((a) => a.last_four === last4) : [];
    if (!hits.length) {
      const w = words(name);
      hits = same.filter((a) => {
        if (last4 && a.last_four && a.last_four !== last4) return false; // another card at the same bank
        const v = words(a.name), shared = [...w].filter((x) => v.has(x)).length;
        return shared >= 3 && (shared === w.size || shared === v.size);
      });
    }
    if (hits.length !== 1) return null;
    const key = acctKey(inst, name);
    existing.set(key, hits[0].id);
    summary.renamedAccounts.push({ from: name, to: hits[0].name });
    if (commit) insAlias.run(key, hits[0].id, now());
    return hits[0].id as string;
  };

  db.exec("begin");
  try {
    for (const a of parsed.accounts ?? []) {
      const inst = a.institution || "Manual", name = a.account_name || "";
      if (!name) continue;
      const [type, subtype] = (a.account_type || "Other").split("/").map((x) => x.trim());
      const debt = /credit|loan/i.test(type);
      const bal = num(a.current_balance);
      const key = acctKey(inst, name);
      let id = existing.get(key) ?? renamedFrom(inst, name, a.last_four || "");
      if (!id) {
        id = acctId(inst, name, a.last_four || "");
        summary.accountsNew++;
        known.push({ id, institution: inst, name, last_four: a.last_four || null, manual: 0 });
      }
      existing.set(key, id);
      summary.accounts++;
      if (commit) upsertAcct.run(id, inst, name, type || "Other", subtype || null, a.last_four || null, debt && bal > 0 ? -bal : bal,
        a.available_balance ? num(a.available_balance) : null, a.credit_limit ? num(a.credit_limit) : null,
        a.currency || "USD", a.data_last_updated_date || a.data_last_updated || null, now());
    }

    // Pass 1: each row's account and id; rows on file by exact text claim their match first.
    const seen = new Map<string, number>();
    const getTx = db.prepare("select id, date, pending from bwos_transactions where id = ?");
    const rows = (parsed.transactions ?? []).map((t) => {
      summary.txSeen++;
      const inst = t.institution || "Manual", name = t.account_name || "";
      let account = existing.get(acctKey(inst, name)) ?? renamedFrom(inst, name, "");
      if (!account) {
        summary.unmatched++;
        account = acctId(inst, name, "");
        if (commit) upsertAcct.run(account, inst, name || "Unknown account", "Other", null, null, 0, null, null, "USD", null, now());
        existing.set(acctKey(inst, name), account);
        known.push({ id: account, institution: inst, name, last_four: null, manual: 0 });
      }
      const desc = t.merchant_description || t.merchant || t.name || "Unknown";
      const raw = num(t.amount);
      const pendingRaw = (t.pending_status || t.pending || "").toLowerCase();
      const pending = ["true", "yes", "1", "pending"].includes(pendingRaw) ? 1 : 0;
      const identity = [t.date, inst.toLowerCase(), name.toLowerCase(), desc.toLowerCase(), raw.toFixed(2)].join("|");
      const occ = seen.get(identity) ?? 0;
      seen.set(identity, occ + 1);
      const id = "tx_" + sid(identity, String(occ));
      return { t, account, desc, amount: -raw, pending, id, prior: getTx.get(id) as any }; // export: +out/−in → flip
    });
    const claimed = new Set(rows.filter((r) => r.prior).map((r) => r.id as string));

    // Pass 2: the rest look for a renamed twin among what was on file before this import.
    const near = db.prepare(`select id, date, pending from bwos_transactions where account_id = ? and round(amount, 2) = round(?, 2)
      and date between date(?, ?) and date(?, ?) and coalesce(import_id, '') != ?`);
    const twin = (r: (typeof rows)[number]) => {
      const hit = (near.all(r.account, r.amount, r.t.date, `-${RENAME_DAYS} days`, r.t.date, `+${RENAME_DAYS} days`, importId) as any[])
        .filter((x) => !claimed.has(x.id) && dayGap(x.date, r.t.date) <= RENAME_DAYS)
        .sort((a, b) => dayGap(a.date, r.t.date) - dayGap(b.date, r.t.date))[0];
      if (hit) claimed.add(hit.id);
      return hit;
    };

    const insTx = db.prepare(`insert into bwos_transactions (id, account_id, date, description, category, amount, pending, import_id, created_at) values (?,?,?,?,?,?,?,?,?)`);
    const updTx = db.prepare("update bwos_transactions set pending = ?, category = ?, date = ? where id = ?");
    for (const r of rows) {
      const { t } = r;
      let prior = r.prior;
      if (!prior && r.t.date && (prior = twin(r))) summary.txRenamed++;
      if (!prior) {
        summary.txNew++;
        if (commit) insTx.run(r.id, r.account, t.date, r.desc, t.category || null, r.amount, r.pending, importId, now());
      } else if (prior.pending !== r.pending) {
        summary.txUpdated++;
        if (commit) updTx.run(r.pending, t.category || null, t.date || prior.date, prior.id); // a pending charge posts on its own date
      }
      if (t.date) {
        if (!summary.range[0] || t.date < summary.range[0]) summary.range[0] = t.date;
        if (!summary.range[1] || t.date > summary.range[1]) summary.range[1] = t.date;
      }
    }

    if (parsed.bills) {
      summary.bills = parsed.bills.length;
      if (commit) {
        db.exec("delete from bwos_bills"); // the export is a full snapshot of recurring bills
        const ins = db.prepare(`insert or replace into bwos_bills (id, merchant, expected_amount, frequency, next_date, account, confidence, import_id, updated_at) values (?,?,?,?,?,?,?,?,?)`);
        parsed.bills.forEach((b, i) => ins.run("bill_" + sid(b.merchant, b.account ?? "", String(i)), b.merchant || "Unknown", num(b.expected_amount || b.last_amount || b.average_amount),
          b.frequency || null, b.next_estimated_date || null, b.account || null, b.confidence || null, importId, now()));
      }
    }

    if (commit) {
      db.prepare("insert into bwos_imports (id, at, source, accounts, tx_new, tx_updated, tx_seen, bills, note) values (?,?,?,?,?,?,?,?,?)")
        .run(importId, now(), "chatgpt-csv", summary.accounts, summary.txNew, summary.txUpdated, summary.txSeen, summary.bills, files.map((x) => x.name).join(", "));
      audit("bwos_finance_import", "bruce-works-os", `${summary.txNew} new tx, ${summary.accounts} accounts, ${summary.bills} bills`);
      if (receipt) {
        db.prepare("delete from bwos_import_receipts where at < ?").run(new Date(Date.now() - RECEIPT_MS).toISOString());
        db.prepare("insert or replace into bwos_import_receipts (key, at, summary) values (?,?,?)").run(receipt, now(), JSON.stringify(summary));
      }
      db.exec("commit");
    } else db.exec("rollback");
  } catch (e) {
    db.exec("rollback");
    throw e;
  }
  return summary;
}

// ── Reads ───────────────────────────────────────────────
export function overview(opts?: { excludeHidden?: boolean }) {
  const accounts = db.prepare("select * from bwos_accounts where hidden = 0 order by type, institution, name").all() as any[];
  const isDebt = (a: any) => /credit|loan/i.test(a.type);
  const cash = accounts.filter((a) => !isDebt(a)).reduce((n, a) => n + a.balance, 0);
  const debt = accounts.filter(isDebt).reduce((n, a) => n - Math.min(0, a.balance), 0);
  const limits = accounts.filter(isDebt).reduce((n, a) => n + (a.credit_limit ?? 0), 0);
  const in30 = new Date(Date.now() + 30 * 86400_000).toISOString().slice(0, 10);
  const bills = db.prepare("select * from bwos_bills where next_date is not null and next_date >= ? and next_date <= ? order by next_date").all(today(), in30) as any[];
  const since = new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10);
  // moving money between your own accounts (transfers, card payments) isn't income or spending
  const real = `coalesce(t.category, '') not like '%transfer%' and coalesce(t.category, '') not like '%credit card payment%' and coalesce(t.category, '') not like '%loan payment%'`;
  const vis = opts?.excludeHidden ? "and (a.id is null or coalesce(a.hidden, 0) = 0)" : "";
  const flow = db.prepare(`select coalesce(sum(case when t.amount > 0 then t.amount end), 0) inflow, coalesce(sum(case when t.amount < 0 then -t.amount end), 0) outflow
    from bwos_transactions t left join bwos_accounts a on a.id = t.account_id where t.date >= ? and ${real} ${vis}`).get(since) as any;
  const cats = db.prepare(`select coalesce(t.category, 'Uncategorized') category, sum(-t.amount) spent, count(*) n from bwos_transactions t
    left join bwos_accounts a on a.id = t.account_id where t.date >= ? and t.amount < 0 and ${real} ${vis} group by 1 order by 2 desc limit 8`).all(since);
  const lastImport = db.prepare("select * from bwos_imports order by at desc limit 1").get() ?? null;
  const txRange = db.prepare(`select min(t.date) first, max(t.date) last, count(*) n from bwos_transactions t left join bwos_accounts a on a.id = t.account_id where 1=1 ${vis}`).get();
  return {
    cash, debt, net: cash - debt, limits, utilization: limits ? debt / limits : null,
    bills, billsTotal: bills.reduce((n, b) => n + (b.expected_amount ?? 0), 0),
    flow, categories: cats, lastImport, txRange, invoices: invoiceSummary(),
    staleAccounts: accounts.filter((a) => !a.manual && a.data_updated && a.data_updated < since).length,
  };
}

export const accounts = () => db.prepare("select * from bwos_accounts order by hidden, type, institution, name").all();

export function transactions(q: { search?: string; account?: string; category?: string; from?: string; to?: string; limit?: number; excludeHidden?: boolean }) {
  const where: string[] = [], args: any[] = [];
  if (q.excludeHidden) where.push("(a.id is null or coalesce(a.hidden, 0) = 0)");
  if (q.search) { where.push("(t.description like ? or t.category like ?)"); args.push(`%${q.search}%`, `%${q.search}%`); }
  if (q.account) { where.push("t.account_id = ?"); args.push(q.account); }
  if (q.category) { where.push("coalesce(t.category, 'Uncategorized') = ?"); args.push(q.category); }
  if (q.from) { where.push("t.date >= ?"); args.push(q.from); }
  if (q.to) { where.push("t.date <= ?"); args.push(q.to); }
  const sql = `select t.*, a.institution, a.name account_name from bwos_transactions t left join bwos_accounts a on a.id = t.account_id
    ${where.length ? "where " + where.join(" and ") : ""} order by t.date desc, t.created_at desc limit ?`;
  const rows = db.prepare(sql).all(...args, Math.min(q.limit ?? 500, 5000));
  const catWhere = q.excludeHidden ? "where a.id is null or coalesce(a.hidden, 0) = 0" : "";
  const categories = db.prepare(`select coalesce(t.category, 'Uncategorized') c, count(*) n from bwos_transactions t left join bwos_accounts a on a.id = t.account_id ${catWhere} group by 1 order by 2 desc`).all();
  return { rows, categories };
}

export const bills = () => db.prepare("select * from bwos_bills order by coalesce(next_date, '9999')").all();
export const imports = () => db.prepare("select * from bwos_imports order by at desc limit 30").all();

// ── Manual accounts (the ones the export misses) ───────
export function saveAccount(input: any) {
  const id = input.id || "manual_" + randomUUID().slice(0, 8);
  const existing = db.prepare("select * from bwos_accounts where id = ?").get(id) as any;
  if (existing && !existing.manual) {
    // imported accounts: only hide/notes are editable; balances come from the export
    db.prepare("update bwos_accounts set hidden = ?, notes = ?, updated_at = ? where id = ?").run(input.hidden ? 1 : 0, input.notes ?? existing.notes, now(), id);
    return db.prepare("select * from bwos_accounts where id = ?").get(id);
  }
  const type = String(input.type || "Depository");
  const bal = num(input.balance);
  db.prepare(`insert into bwos_accounts (id, institution, name, type, subtype, last_four, balance, credit_limit, manual, hidden, notes, data_updated, updated_at)
    values (?,?,?,?,?,?,?,?,1,?,?,?,?)
    on conflict(id) do update set institution=excluded.institution, name=excluded.name, type=excluded.type, subtype=excluded.subtype,
      last_four=excluded.last_four, balance=excluded.balance, credit_limit=excluded.credit_limit, hidden=excluded.hidden, notes=excluded.notes,
      data_updated=excluded.data_updated, updated_at=excluded.updated_at`)
    .run(id, String(input.institution || "Manual"), String(input.name || "Account"), type, input.subtype || null, input.last_four || null,
      /credit|loan/i.test(type) && bal > 0 ? -bal : bal, input.credit_limit ? num(input.credit_limit) : null, input.hidden ? 1 : 0,
      input.notes || null, today(), now());
  audit("bwos_manual_account", "bruce-works-os", `saved ${id}`);
  return db.prepare("select * from bwos_accounts where id = ?").get(id);
}

// ── Invoices (original tracker tables) ──────────────────
const NUM_RE = new RegExp(`${f.invoicePrefix}-(\\d{4})-(\\d{3,})(?:-([A-Z]))?`, "g");
const STATUSES = ["draft", "sent", "open", "unpaid", "overdue", "paid", "void"];
const ISSUED = ["sent", "open", "unpaid", "overdue"];

function invoiceSummary() {
  const rows = db.prepare("select status, amount, issued_date, due_date, paid_date from business_invoices").all() as any[];
  const y = thisYear();
  const outstanding = rows.filter((r) => ISSUED.includes(r.status));
  return {
    count: rows.length,
    outstanding: outstanding.reduce((n, r) => n + num(r.amount), 0),
    outstandingCount: outstanding.length,
    overdueCount: outstanding.filter((r) => r.due_date && r.due_date < today()).length,
    paidYtd: rows.filter((r) => r.status === "paid" && (r.paid_date ?? r.issued_date ?? "").startsWith(y)).reduce((n, r) => n + num(r.amount), 0),
    drafts: rows.filter((r) => r.status === "draft").length,
  };
}

function withFiles(inv: any) {
  if (!inv) return null;
  const files = db.prepare("select kind, path, sha256, added_at from bwos_invoice_files where invoice_id = ? order by added_at").all(inv.id) as any[];
  const doc = db.prepare("select * from business_invoice_documents where invoice_id = ?").get(inv.id) as any;
  if (doc?.pdf_filename) files.unshift({ kind: "pdf", path: join(f.legacyDocDir, doc.pdf_filename), sha256: doc.sha256, added_at: doc.created_at });
  if (doc?.html_filename) files.push({ kind: "html", path: join(f.legacyDocDir, doc.html_filename), sha256: null, added_at: doc.created_at });
  const late = ISSUED.includes(inv.status) && inv.due_date && inv.due_date < today();
  return { ...inv, amount_value: num(inv.amount), overdue: !!late, files: files.filter((x) => existsSync(x.path)), document: documentOf(inv.id) };
}

export function invoices(q: { status?: string } = {}) {
  const rows = (q.status
    ? db.prepare("select * from business_invoices where status = ? order by coalesce(issued_date, created_at) desc").all(q.status)
    : db.prepare("select * from business_invoices order by coalesce(issued_date, created_at) desc").all()) as any[];
  return { rows: rows.map(withFiles), summary: invoiceSummary(), next: nextNumber(), maker: Docs.makerStatus(), loose: looseDocuments() };
}

export function invoice(ref: string) {
  return withFiles(db.prepare("select * from business_invoices where id = ? or invoice_number = ?").get(ref, ref));
}

// Next number = highest BW-INV-YYYY-NNN seen in the tracker OR on disk, +1. Disk matters: Mira's invoices
// historically never reached the tracker, and a DB-only counter reissued numbers that already existed.
function scanDisk(dir: string, depth: number, out: Set<string>) {
  if (depth < 0 || !existsSync(dir)) return;
  let entries: import("node:fs").Dirent[] = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.name.startsWith(".") || e.name === "node_modules") continue;
    for (const m of e.name.matchAll(NUM_RE)) out.add(`${m[1]}-${m[2]}`);
    if (e.isDirectory()) scanDisk(join(dir, e.name), depth - 1, out);
  }
}

export function nextNumber(year = thisYear()) {
  const seen = new Set<string>();
  for (const r of db.prepare("select invoice_number from business_invoices where invoice_number is not null").all() as any[]) {
    for (const m of String(r.invoice_number).matchAll(NUM_RE)) seen.add(`${m[1]}-${m[2]}`);
  }
  for (const d of [f.invoiceDir, ...f.invoiceScanDirs]) scanDisk(d, 5, seen);
  const max = [...seen].filter((k) => k.startsWith(`${year}-`)).reduce((n, k) => Math.max(n, parseInt(k.split("-")[1])), 0);
  return `${f.invoicePrefix}-${year}-${String(max + 1).padStart(3, "0")}`;
}

function allowedFile(p: string) {
  const abs = resolve(p);
  if (!existsSync(abs) || !statSync(abs).isFile()) throw new Error(`file not found: ${p}`);
  const real = realpathSync(abs);
  const roots = [f.invoiceDir, f.quoteDir, f.legacyDocDir, ...f.invoiceScanDirs].filter(existsSync).map((r) => realpathSync(r));
  if (!roots.some((r) => real === r || real.startsWith(r + sep))) throw new Error("invoice files must live in an invoice folder (see finance.invoiceScanDirs)");
  return real;
}

export function reserveInvoice(input: { client_name?: string; notes?: string; amount?: string | number; due_date?: string }, who: string) {
  const client = String(input.client_name ?? "").trim();
  if (!client) throw new Error("client_name required");
  db.exec("begin immediate"); // serialize reservations across agents
  try {
    const number = nextNumber();
    const id = "inv_" + randomUUID().replace(/-/g, "").slice(0, 16);
    const stamp = now();
    const note = [`Number reserved by ${named(who)} ${stamp.slice(0, 16).replace("T", " ")}Z.`, input.notes].filter(Boolean).join("\n");
    db.prepare(`insert into business_invoices (id, client_name, invoice_number, amount, status, due_date, notes, created_at, updated_at)
      values (?,?,?,?,'draft',?,?,?,?)`).run(id, client, number, String(num(input.amount ?? 0).toFixed(2)), input.due_date ?? null, note, stamp, stamp);
    audit("business_invoice_reserved", `bruce-works-os:${who}`, `${number} for client (${id})`);
    db.exec("commit");
    return invoice(id);
  } catch (e) {
    db.exec("rollback");
    throw e;
  }
}

export function updateInvoice(ref: string, input: any, who: string) {
  const inv = db.prepare("select * from business_invoices where id = ? or invoice_number = ?").get(ref, ref) as any;
  if (!inv) throw new Error("invoice not found");
  const next: any = { ...inv };
  if (input.client_name) next.client_name = String(input.client_name);
  if (input.amount !== undefined) next.amount = num(input.amount).toFixed(2);
  if (input.status) {
    if (!STATUSES.includes(input.status)) throw new Error(`status must be one of ${STATUSES.join(", ")}`);
    next.status = input.status;
    if (input.status === "paid" && !input.paid_date && !next.paid_date) next.paid_date = today();
  }
  for (const k of ["issued_date", "due_date", "paid_date"]) if (input[k] !== undefined) next[k] = input[k] || null;
  if (input.notes !== undefined) next.notes = String(input.notes);
  if (input.notes_append) next.notes = [next.notes, `${today()} ${named(who)}: ${input.notes_append}`].filter(Boolean).join("\n");
  next.updated_at = now();
  db.prepare(`update business_invoices set client_name=?, amount=?, status=?, issued_date=?, due_date=?, paid_date=?, notes=?, updated_at=? where id=?`)
    .run(next.client_name, next.amount, next.status, next.issued_date, next.due_date, next.paid_date, next.notes, next.updated_at, inv.id);

  // attach files; PDFs/HTML are also filed into the canonical invoice folder (<invoiceDir>/<year>/)
  for (const [kind, p] of [["pdf", input.pdf_path], ["html", input.html_path], ["file", input.file_path]] as const) {
    if (!p) continue;
    const real = allowedFile(p);
    const year = (next.issued_date ?? today()).slice(0, 4);
    const canonDir = join(f.invoiceDir, year);
    let filed = real;
    if (!real.startsWith(realpathSync(f.invoiceDir) + sep)) {
      mkdirSync(canonDir, { recursive: true });
      filed = join(canonDir, basename(real));
      if (!existsSync(filed)) copyFileSync(real, filed);
    }
    const sha = createHash("sha256").update(readFileSync(filed)).digest("hex");
    db.prepare("insert or replace into bwos_invoice_files (invoice_id, kind, path, sha256, added_at) values (?,?,?,?,?)").run(inv.id, kind, filed, sha, now());
  }
  audit("business_invoice_updated", `bruce-works-os:${who}`, `${next.invoice_number}: ${Object.keys(input).join(", ")}`);
  return invoice(inv.id);
}

// Drop a PDF/HTML onto an invoice: saved into the canonical folder (<invoiceDir>/<year>/) and linked.
export async function uploadInvoiceFile(ref: string, name: string, body: import("node:http").IncomingMessage) {
  const inv = invoice(ref);
  if (!inv) throw new Error("invoice not found");
  const clean = basename(name).replace(/[\u0000-\u001f<>:"\\|?*]/g, "").trim();
  if (!clean || clean.startsWith(".")) throw new Error("bad file name");
  const dir = join(f.invoiceDir, (inv.issued_date ?? today()).slice(0, 4));
  mkdirSync(dir, { recursive: true });
  let dest = join(dir, clean);
  for (let n = 1; existsSync(dest); n++) dest = join(dir, clean.replace(/(\.[^.]+)?$/, `-${n}$1`));
  const { createWriteStream } = await import("node:fs");
  const { pipeline } = await import("node:stream/promises");
  await pipeline(body, createWriteStream(dest));
  const kind = extname(dest).slice(1).toLowerCase() || "file";
  const sha = createHash("sha256").update(readFileSync(dest)).digest("hex");
  db.prepare("insert or replace into bwos_invoice_files (invoice_id, kind, path, sha256, added_at) values (?,?,?,?,?)").run(inv.id, kind, dest, sha, now());
  audit("business_invoice_file", "bruce-works-os:bruce", `${inv.invoice_number}: ${clean}`);
  return invoice(inv.id);
}

// Serve a file that belongs to an invoice (only paths recorded for it).
export function invoiceFile(ref: string, path: string) {
  const inv = invoice(ref);
  const hit = inv?.files.find((x: any) => x.path === path);
  if (!hit) throw new Error("file not attached to this invoice");
  return hit.path as string;
}

// ── Documents the OS makes (server/documents.ts): one call makes the PDF and its source, files them, writes the ledger row ──
const QUOTE_NUM_RE = new RegExp(`${f.quotePrefix}-(?:(\\d{4})-(\\d{3,})|\\d{8}-[A-Z0-9]+)`, "g");
const QUOTE_STATUSES = ["draft", "sent", "accepted", "declined", "invoiced", "void"];

function documentOf(id: string) {
  const r = db.prepare("select kind, data, revision from bwos_document_data where ref_id = ?").get(id) as any;
  return r ? { kind: r.kind as Docs.DocKind, revision: r.revision as number, data: JSON.parse(r.data) as Docs.DocData } : null;
}
function saveDocument(id: string, kind: Docs.DocKind, data: Docs.DocData, revision: number) {
  db.prepare("insert or replace into bwos_document_data (ref_id, kind, data, revision, updated_at) values (?,?,?,?,?)").run(id, kind, JSON.stringify(data), revision, now());
}

// The folder a document goes in. Its parent has to be there: an unmounted NAS is an error, never a folder on local disk.
function docDir(kind: Docs.DocKind, date: string) {
  const root = kind === "invoice" ? f.invoiceDir : f.quoteDir;
  if (!existsSync(dirname(root))) throw new Error(`the ${kind} folder isn't there (${dirname(root)}). Is the NAS mounted?`);
  const dir = join(root, date.slice(0, 4));
  mkdirSync(dir, { recursive: true });
  return dir;
}
function linkFile(id: string, kind: string, path: string) {
  const sha = createHash("sha256").update(readFileSync(path)).digest("hex");
  db.prepare("insert or replace into bwos_invoice_files (invoice_id, kind, path, sha256, added_at) values (?,?,?,?,?)").run(id, kind, path, sha, now());
}
// Writes the PDF and its editable page; a name that's taken is never written over
function fileDocument(id: string, kind: Docs.DocKind, number: string, d: Docs.DocData, made: { pdf: Buffer; html: string }, revision: number) {
  const dir = docDir(kind, d.date);
  const stem = `${number}${revision > 1 ? `-R${revision}` : ""}-${Docs.slug(d.client)}`;
  let name = stem;
  for (let n = 2; existsSync(join(dir, `${name}.pdf`)) || existsSync(join(dir, `${name}.html`)); n++) name = `${stem}-${n}`;
  writeFileSync(join(dir, `${name}.pdf`), made.pdf, { flag: "wx" });
  writeFileSync(join(dir, `${name}.html`), made.html, { flag: "wx" });
  linkFile(id, "pdf", join(dir, `${name}.pdf`));
  linkFile(id, "html", join(dir, `${name}.html`));
}

// A number is claimed by the row, and printing takes seconds, so someone may take the same number meanwhile: if the next
// free number moved while this one printed, print again with the new one.
async function makeNumbered(kind: Docs.DocKind, data: Docs.DocData, next: () => string, write: (number: string, made: Awaited<ReturnType<typeof Docs.render>>) => string) {
  docDir(kind, data.date);
  for (let tries = 0; tries < 4; tries++) {
    const number = next();
    const made = await Docs.render(kind, number, data);
    db.exec("begin immediate");
    try {
      if (next() !== number) { db.exec("rollback"); continue; }
      const id = write(number, made);
      db.exec("commit");
      return { id, warnings: made.warnings, pages: made.pages };
    } catch (e) {
      db.exec("rollback");
      throw e;
    }
  }
  throw new Error("couldn't get a free number: try again");
}

const madeBy = (who: string, number: string, log?: unknown) =>
  [`Made in the OS by ${named(who)} ${now().slice(0, 16).replace("T", " ")}Z (${number}).`, log ? String(log).trim() : ""].filter(Boolean).join("\n");

/** Make an invoice: the number, the PDF and page with the QR codes, the ledger row. Always a draft: nothing is sent. */
export async function makeInvoice(input: any, who: string) {
  const data = Docs.normalize("invoice", input);
  // A new Square link is the owner's button only: the crew's invoices can carry a pasted link but never create one
  if (input?.card === true && who === "bruce" && !data.payUrl) data.payUrl = await Square.payLink(Math.round(Docs.totalOf(data) * 100), `Invoice ${nextNumber()} for ${data.client}`);
  const r = await makeNumbered("invoice", data, () => nextNumber(), (number, made) => {
    const id = "inv_" + randomUUID().replace(/-/g, "").slice(0, 16), stamp = now();
    db.prepare(`insert into business_invoices (id, client_name, invoice_number, amount, status, issued_date, due_date, notes, created_at, updated_at)
      values (?,?,?,?,'draft',?,?,?,?,?)`).run(id, data.client, number, Docs.totalOf(data).toFixed(2), data.date, data.due || null, madeBy(who, number, input?.log), stamp, stamp);
    fileDocument(id, "invoice", number, data, made, 1);
    saveDocument(id, "invoice", data, 1);
    saveClient({ name: data.client, detail: data.clientDetail }, true);
    audit("business_invoice_made", `bruce-works-os:${who}`, `${number} $${Docs.totalOf(data).toFixed(2)} for client (${id})`);
    return id;
  });
  return { ...invoice(r.id), warnings: r.warnings, pages: r.pages };
}

/** A new copy of a document the OS made, with changes. The old copy stays; the row points at both. */
export async function remakeInvoice(ref: string, input: any, who: string) {
  const inv = db.prepare("select * from business_invoices where id = ? or invoice_number = ?").get(ref, ref) as any;
  if (!inv) throw new Error("invoice not found");
  if (["paid", "void"].includes(inv.status)) throw new Error(`${inv.invoice_number} is ${inv.status}: it stays as it is`);
  const doc = documentOf(inv.id);
  if (!doc) throw new Error(`${inv.invoice_number} wasn't made in the OS, so there's nothing to change it from`);
  const data = Docs.normalize("invoice", { ...doc.data, ...input });
  // A card link is for one exact amount: a new total can't keep the old link
  const staleLink = !!data.payUrl && Docs.totalOf(data).toFixed(2) !== Docs.totalOf(doc.data).toFixed(2) && input?.payUrl === undefined;
  if (staleLink) delete data.payUrl;
  const revision = doc.revision + 1;
  const made = await Docs.render("invoice", inv.invoice_number, data, revision);
  if (staleLink) made.warnings.push("The total changed, so the old Pay by card link came off. It charges the old amount: make a new link in Square if you want one on this.");
  fileDocument(inv.id, "invoice", inv.invoice_number, data, made, revision);
  saveDocument(inv.id, "invoice", data, revision);
  db.prepare("update business_invoices set client_name=?, amount=?, issued_date=?, due_date=?, notes=?, updated_at=? where id=?").run(data.client, Docs.totalOf(data).toFixed(2), data.date, data.due || null,
    [inv.notes, `${today()} ${named(who)}: revision ${revision}${input?.log ? ` (${String(input.log).trim()})` : ""}`].filter(Boolean).join("\n"), now(), inv.id);
  audit("business_invoice_remade", `bruce-works-os:${who}`, `${inv.invoice_number} revision ${revision}`);
  return { ...invoice(inv.id), warnings: made.warnings, pages: made.pages };
}

// ── Quotes: their own ledger. A quote isn't money owed, so it never counts in the invoice totals ──
function quoteRow(q: any) {
  if (!q) return null;
  const files = db.prepare("select kind, path, sha256, added_at from bwos_invoice_files where invoice_id = ? order by added_at").all(q.id) as any[];
  return { ...q, amount_value: num(q.amount), files: files.filter((x) => existsSync(x.path)), document: documentOf(q.id) };
}
const quoteSeen = () => {
  const seen = new Set<string>();
  const add = (s: string) => { for (const m of s.matchAll(QUOTE_NUM_RE)) seen.add(m[0]); };
  for (const r of db.prepare("select quote_number from bwos_quotes").all() as any[]) add(r.quote_number);
  return { seen, add };
};
function scanNames(dir: string, depth: number, visit: (name: string, path: string) => void) {
  if (depth < 0 || !existsSync(dir)) return;
  let entries: import("node:fs").Dirent[] = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.name.startsWith(".") || e.name === "node_modules") continue;
    visit(e.name, join(dir, e.name));
    if (e.isDirectory()) scanNames(join(dir, e.name), depth - 1, visit);
  }
}
const documentDirs = () => [f.invoiceDir, f.quoteDir, join(config.library.root, "Documents"), ...f.invoiceScanDirs];

export function nextQuoteNumber(year = thisYear()) {
  const { seen, add } = quoteSeen();
  for (const d of documentDirs()) scanNames(d, 5, (name) => add(name));
  let max = 0;
  for (const k of seen) {
    const m = k.match(new RegExp(`^${f.quotePrefix}-${year}-(\\d{3,})$`));
    if (m) max = Math.max(max, parseInt(m[1]));
  }
  return `${f.quotePrefix}-${year}-${String(max + 1).padStart(3, "0")}`;
}

export function quotes(q: { status?: string } = {}) {
  const rows = (q.status
    ? db.prepare("select * from bwos_quotes where status = ? order by coalesce(issued_date, created_at) desc").all(q.status)
    : db.prepare("select * from bwos_quotes order by coalesce(issued_date, created_at) desc").all()) as any[];
  return { rows: rows.map(quoteRow), next: nextQuoteNumber(), maker: Docs.makerStatus(), loose: looseDocuments() };
}
export const quote = (ref: string) => quoteRow(db.prepare("select * from bwos_quotes where id = ? or quote_number = ?").get(ref, ref));
// ── A project's Billing card (server/project-billing.ts, Share Portal Phase 2) ──
// Read only: one document by its row id, with what its made document says (lines, tax, the card link, the QR choice),
// and the list to pick from. Nothing here scans the disk or numbers anything.
export type BillingRow = {
  kind: "invoice" | "quote"; id: string; number: string; client: string; status: string; overdue: boolean; amount: number;
  issued: string | null; until: string | null; document: { data: Docs.DocData } | null;
};
function billingRow(kind: "invoice" | "quote", r: any): BillingRow {
  const doc = documentOf(r.id);
  const late = kind === "invoice" && ISSUED.includes(r.status) && !!r.due_date && r.due_date < today();
  return {
    kind, id: r.id, number: String((kind === "invoice" ? r.invoice_number : r.quote_number) ?? ""), client: String(r.client_name ?? ""),
    status: String(r.status ?? "draft"), overdue: late, amount: num(r.amount), issued: r.issued_date ?? doc?.data.date ?? null,
    until: (kind === "invoice" ? r.due_date ?? doc?.data.due : r.valid_until ?? doc?.data.valid) || null, document: doc ? { data: doc.data } : null,
  };
}
export function billingDoc(kind: "invoice" | "quote", id: string): BillingRow | null {
  const r = kind === "invoice" ? db.prepare("select * from business_invoices where id = ?").get(id) : db.prepare("select * from bwos_quotes where id = ?").get(id);
  return r ? billingRow(kind, r) : null;
}
export function billingChoices(): BillingRow[] {
  const inv = db.prepare("select * from business_invoices order by coalesce(issued_date, created_at) desc limit 200").all() as any[];
  const quo = db.prepare("select * from bwos_quotes order by coalesce(issued_date, created_at) desc limit 200").all() as any[];
  return [...inv.map((r) => billingRow("invoice", r)), ...quo.map((r) => billingRow("quote", r))];
}


/** Make a quote: the number, the PDF and page with the QR codes, the ledger row. Always a draft: nothing is sent. */
export async function makeQuote(input: any, who: string) {
  const data = Docs.normalize("quote", input);
  const r = await makeNumbered("quote", data, () => nextQuoteNumber(), (number, made) => {
    const id = "qt_" + randomUUID().replace(/-/g, "").slice(0, 16), stamp = now();
    db.prepare(`insert into bwos_quotes (id, quote_number, client_name, amount, status, issued_date, valid_until, notes, created_at, updated_at)
      values (?,?,?,?,'draft',?,?,?,?,?)`).run(id, number, data.client, Docs.totalOf(data).toFixed(2), data.date, data.valid || null, madeBy(who, number, input?.log), stamp, stamp);
    fileDocument(id, "quote", number, data, made, 1);
    saveDocument(id, "quote", data, 1);
    saveClient({ name: data.client, detail: data.clientDetail }, true);
    audit("business_quote_made", `bruce-works-os:${who}`, `${number} $${Docs.totalOf(data).toFixed(2)} for client (${id})`);
    return id;
  });
  return { ...quote(r.id), warnings: r.warnings, pages: r.pages };
}

export async function remakeQuote(ref: string, input: any, who: string) {
  const q = db.prepare("select * from bwos_quotes where id = ? or quote_number = ?").get(ref, ref) as any;
  if (!q) throw new Error("quote not found");
  if (["invoiced", "void"].includes(q.status)) throw new Error(`${q.quote_number} is ${q.status}: it stays as it is`);
  const doc = documentOf(q.id);
  if (!doc) throw new Error(`${q.quote_number} has no line items on file, so there's nothing to change it from`);
  const data = Docs.normalize("quote", { ...doc.data, ...input });
  const revision = doc.revision + 1;
  const made = await Docs.render("quote", q.quote_number, data, revision);
  fileDocument(q.id, "quote", q.quote_number, data, made, revision);
  saveDocument(q.id, "quote", data, revision);
  db.prepare("update bwos_quotes set client_name=?, amount=?, issued_date=?, valid_until=?, notes=?, updated_at=? where id=?").run(data.client, Docs.totalOf(data).toFixed(2), data.date, data.valid || null,
    [q.notes, `${today()} ${named(who)}: revision ${revision}${input?.log ? ` (${String(input.log).trim()})` : ""}`].filter(Boolean).join("\n"), now(), q.id);
  audit("business_quote_remade", `bruce-works-os:${who}`, `${q.quote_number} revision ${revision}`);
  return { ...quote(q.id), warnings: made.warnings, pages: made.pages };
}

export function updateQuote(ref: string, input: any, who: string) {
  const q = db.prepare("select * from bwos_quotes where id = ? or quote_number = ?").get(ref, ref) as any;
  if (!q) throw new Error("quote not found");
  const next: any = { ...q };
  if (input.status) {
    if (!QUOTE_STATUSES.includes(input.status)) throw new Error(`status must be one of ${QUOTE_STATUSES.join(", ")}`);
    next.status = input.status;
  }
  if (input.notes !== undefined) next.notes = String(input.notes);
  if (input.notes_append) next.notes = [next.notes, `${today()} ${named(who)}: ${input.notes_append}`].filter(Boolean).join("\n");
  db.prepare("update bwos_quotes set status=?, notes=?, updated_at=? where id=?").run(next.status, next.notes, now(), q.id);
  audit("business_quote_updated", `bruce-works-os:${who}`, `${q.quote_number}: ${Object.keys(input).join(", ")}`);
  return quote(q.id);
}

/** Log a quote that was already made by hand, with the number it already has. Its files stay where they are if they're in a
 *  document folder, else they're copied into the quotes folder. Give it items and it can be changed or invoiced later. */
export function addQuote(input: any, who: string) {
  const number = String(input.number ?? "").trim();
  if (!new RegExp(`^${f.quotePrefix}-(\\d{4}-\\d{3,}|\\d{8}-[A-Z0-9]+)$`).test(number)) throw new Error(`number must look like ${f.quotePrefix}-2026-001`);
  if (db.prepare("select 1 from bwos_quotes where quote_number = ?").get(number)) throw new Error(`${number} is already in the ledger`);
  const client = String(input.client ?? "").trim();
  if (!client) throw new Error("client required");
  const data = Array.isArray(input.items) && input.items.length ? Docs.normalize("quote", input) : null;
  const status = input.status ?? "draft";
  if (!QUOTE_STATUSES.includes(status)) throw new Error(`status must be one of ${QUOTE_STATUSES.join(", ")}`);
  const id = "qt_" + randomUUID().replace(/-/g, "").slice(0, 16), stamp = now();
  const paths = [["pdf", input.pdf_path], ["html", input.html_path]].filter(([, p]) => p).map(([kind, p]) => [kind, allowedFile(p)]);
  db.prepare(`insert into bwos_quotes (id, quote_number, client_name, amount, status, issued_date, valid_until, notes, created_at, updated_at) values (?,?,?,?,?,?,?,?,?,?)`).run(
    id, number, client, (data ? Docs.totalOf(data) : num(input.amount)).toFixed(2), status, input.date || null, input.valid || null,
    [`Logged by ${named(who)} ${stamp.slice(0, 16).replace("T", " ")}Z; made outside the OS.`, input.log ? String(input.log).trim() : ""].filter(Boolean).join("\n"), stamp, stamp);
  for (const [kind, p] of paths) linkFile(id, kind, p);
  if (data) saveDocument(id, "quote", data, 1);
  audit("business_quote_logged", `bruce-works-os:${who}`, `${number} for client (${id})`);
  return quote(id);
}

/** Turn a quote into an invoice with the same lines. The quote stays, marked invoiced and pointing at it. */
export async function invoiceFromQuote(ref: string, input: any, who: string) {
  const q = db.prepare("select * from bwos_quotes where id = ? or quote_number = ?").get(ref, ref) as any;
  if (!q) throw new Error("quote not found");
  if (q.invoice_id) throw new Error(`${q.quote_number} was already invoiced: ${invoice(q.invoice_id)?.invoice_number ?? q.invoice_id}`);
  if (["declined", "void"].includes(q.status)) throw new Error(`${q.quote_number} is ${q.status}`);
  const doc = documentOf(q.id);
  if (!doc) throw new Error(`${q.quote_number} has no line items on file: give it some with quotes.add, or make the invoice with invoices.make`);
  const { client, clientDetail, items, showQr, taxRate, scope } = doc.data;
  const inv = await makeInvoice({
    client, clientDetail, items, showQr, taxRate, notes: input?.notes ?? scope, terms: input?.terms, due: input?.due, date: input?.date,
    log: [`From quote ${q.quote_number}.`, input?.log].filter(Boolean).join(" "),
  }, who);
  db.prepare("update bwos_quotes set status='invoiced', invoice_id=?, updated_at=? where id=?").run(inv.id, now(), q.id);
  audit("business_quote_invoiced", `bruce-works-os:${who}`, `${q.quote_number} → ${inv.invoice_number}`);
  return inv;
}

export function quoteFile(ref: string, path: string) {
  const hit = quote(ref)?.files.find((x: any) => x.path === path);
  if (!hit) throw new Error("file not attached to this quote");
  return hit.path as string;
}

// ── Documents with a number the ledger has never heard of: made outside the OS ──
let looseCache: { at: number; rows: { kind: Docs.DocKind; number: string; file: string }[] } | null = null;
export function looseDocuments(fresh = false) {
  if (!fresh && looseCache && Date.now() - looseCache.at < 60_000) return looseCache.rows;
  const invoiceKeys = new Set<string>();
  for (const r of db.prepare("select invoice_number from business_invoices where invoice_number is not null").all() as any[]) {
    for (const m of String(r.invoice_number).matchAll(NUM_RE)) invoiceKeys.add(`${m[1]}-${m[2]}`);
  }
  const quoteNumbers = new Set((db.prepare("select quote_number from bwos_quotes").all() as any[]).map((r) => r.quote_number as string));
  const found = new Map<string, { kind: Docs.DocKind; number: string; file: string }>();
  for (const d of documentDirs()) scanNames(d, 5, (name) => {
    for (const m of name.matchAll(NUM_RE)) {
      const number = `${f.invoicePrefix}-${m[1]}-${m[2]}`;
      if (!invoiceKeys.has(`${m[1]}-${m[2]}`) && !found.has(number)) found.set(number, { kind: "invoice", number, file: name });
    }
    for (const m of name.matchAll(QUOTE_NUM_RE)) {
      if (!quoteNumbers.has(m[0]) && !found.has(m[0])) found.set(m[0], { kind: "quote", number: m[0], file: name });
    }
  });
  looseCache = { at: Date.now(), rows: [...found.values()] };
  return looseCache.rows;
}
/** The ones nobody has been told about yet, once each. */
export function newLooseDocuments() {
  const fresh = looseDocuments(true).filter((r) => !db.prepare("select 1 from bwos_loose_seen where number = ?").get(r.number));
  for (const r of fresh) db.prepare("insert or ignore into bwos_loose_seen (number, at) values (?,?)").run(r.number, now());
  return fresh;
}

// Tell the owner once when a document turns up that nobody logged (only on an OS with a maker to log it with)
if (f.documentStudio) every("loose-documents", "Unlogged invoices and quotes", 30 * 60_000, () => {
  const fresh = newLooseDocuments();
  if (fresh.length) notify({
    category: "system", title: fresh.length === 1 ? `${fresh[0].number} was made outside the OS` : `${fresh.length} documents were made outside the OS`,
    body: `${fresh.map((r) => r.number).join(", ").slice(0, 200)}: not logged in Finance.`, url: "/?view=finance",
  });
  return fresh.length ? `${fresh.length} new` : "";
}, { first: 2 * 60_000, what: "Looks for invoice and quote numbers on disk that Finance doesn't have", on: () => features.on("finance") });

export const MIME_OK = new Set([".pdf", ".html", ".png", ".jpg", ".jpeg", ".json", ".txt"]);
export const fileExt = (p: string) => extname(p).toLowerCase();

// ── The money plan (Finance → Plan) ─────────────────────────────────────────────────────────────────────────────────
// One month on one screen: what's coming in, what has to be paid and by when, and what's optional. Rows are sorted into
// income, need, debt (the minimums), want and tool (what the business runs on). The imported bills fill in by themselves
// with a guessed bucket until someone sorts them; a sort is saved under the merchant's key, because every import replaces
// the bills table. A blank amount stays blank and is counted, so the month's number never looks surer than it is.
db.exec(`
  create table if not exists bwos_plan_items (
    id text primary key, kind text not null, name text not null, amount real, times integer not null default 1,
    frequency text not null default 'monthly', due_day integer, due_date text, who text, account text, match text,
    account_id text, balance real, flag text, note text, decision text not null default 'keep', bill_key text unique,
    active integer not null default 1, created_at text not null, updated_at text not null);
  create table if not exists bwos_plan_paid (
    item_id text not null, month text not null, amount real not null, at text not null, primary key (item_id, month));
  create table if not exists bwos_clients (
    key text primary key, name text not null, company text, email text, phone text, address text, updated_at text not null);
  create table if not exists bwos_plan_goals (
    id text primary key, kind text not null, name text not null, target real not null default 0, stretch real,
    saved real not null default 0, by_date text, note text, active integer not null default 1, updated_at text not null);
`);

const PLAN_KINDS = ["income", "need", "debt", "want", "tool"] as const;
const billKey = (merchant: string) => merchant.toLowerCase().replace(/\$?\d+([.,]\d+)?/g, " ").replace(/\b(billing|svc|inc|llc|deliv)\b/g, " ").replace(/[^a-z&]+/g, " ").trim();
/** Interest, fees and card payments aren't bills to sort: the debt list carries them. */
const BILL_IS_DEBT = /interest|late fee|past due|e-?payment|credit ?card|crcard|\bpayment\b|mobile pmt|\bavant\b/i;
const BILL_NEED = /sdg|gas & electric|san diego gas|sd gas|verizon|at&t|\batt\b|cricket|tello|starlink|insurance/i;
const BILL_TOOL = /canva|grasshopper|hetzner|siteground|squarespace|domain|microsoft|zoom|experian|grammarly|expressvpn|instant ink|anytime mailbox|twilio|vercel|anthropic|openai|elevenlabs/i;
const guessKind = (merchant: string) => (BILL_NEED.test(merchant) ? "need" : BILL_TOOL.test(merchant) ? "tool" : "want");

const monthEnd = (month: string) => { const [y, m] = month.split("-").map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
const dayOf = (month: string, day: number) => `${month}-${String(Math.min(day, +monthEnd(month).slice(8))).padStart(2, "0")}`;
const matchWords = (match: string | null) => (match ?? "").toLowerCase().split("|").map((w) => w.trim()).filter(Boolean);

/** When a row falls in this month: null when it doesn't. A one-time row stays on every month from its date until it's paid. */
function dueIn(row: any, month: string, paidEver: number): { date: string | null } | null {
  if (row.frequency === "once") {
    if (row.amount !== null && paidEver >= row.amount) return row.due_date?.slice(0, 7) === month ? { date: row.due_date } : null;
    return !row.due_date || row.due_date.slice(0, 7) <= month ? { date: row.due_date ?? null } : null;
  }
  if (row.frequency === "yearly") return row.due_date?.slice(5, 7) === month.slice(5, 7) ? { date: dayOf(month, +row.due_date.slice(8)) } : null;
  return { date: row.due_day ? dayOf(month, row.due_day) : null };
}

export function plan(monthIn?: string) {
  const month = /^\d{4}-\d{2}$/.test(monthIn ?? "") ? monthIn! : today().slice(0, 7);
  const items = db.prepare("select * from bwos_plan_items where active = 1").all() as any[];
  const paidRows = db.prepare("select item_id, month, amount from bwos_plan_paid").all() as any[];
  const paidHere = new Map(paidRows.filter((p) => p.month === month).map((p) => [p.item_id, p.amount as number]));
  const paidEver = new Map<string, number>();
  for (const p of paidRows) paidEver.set(p.item_id, (paidEver.get(p.item_id) ?? 0) + p.amount);

  // What the bank already shows for a row this month: by its match words, or a payment landing on the card it's tied to.
  const txs = db.prepare("select account_id, description, amount from bwos_transactions where date >= ? and date <= ? and pending = 0").all(`${month}-01`, monthEnd(month)) as any[];
  const seenFor = (it: any) => {
    const w = matchWords(it.match);
    let n = 0;
    for (const t of txs) {
      const d = t.description.toLowerCase();
      if (it.kind === "income" ? t.amount <= 0 : false) continue;
      if (it.kind !== "income" && it.account_id && t.account_id === it.account_id && t.amount > 0 && /pay/.test(d) && !/return|fee|interest/.test(d)) { n += t.amount; continue; }
      if (w.length && w.some((x) => d.includes(x)) && (it.kind === "income" ? t.amount > 0 : t.amount < 0)) n += Math.abs(t.amount);
    }
    return n;
  };

  const now = today();
  const rowFor = (it: any, guess = false, count = 1) => {
    const ever = paidEver.get(it.id) ?? 0;
    const due = dueIn(it, month, ever);
    const planned = it.amount === null ? null : it.amount * (it.times || 1);
    const mine = paidHere.get(it.id);
    const seen = guess ? 0 : seenFor(it);
    const paid = mine ?? seen;
    const owed = it.frequency === "once" && planned !== null ? Math.max(0, planned - ever) : planned;
    const done = planned !== null && paid > 0 && paid >= (it.frequency === "once" ? owed ?? 0 : planned) * 0.98;
    const state = done || (it.frequency === "once" && owed === 0) ? "paid" : paid > 0 ? "part" : due?.date && due.date < now ? "late" : "due";
    return {
      id: it.id, kind: it.kind, name: it.name, amount: it.amount, times: it.times || 1, planned: it.frequency === "once" ? owed : planned, frequency: it.frequency,
      due_day: it.due_day, due_date: it.due_date, date: due?.date ?? null, inMonth: !!due, who: it.who, account: it.account, match: it.match, account_id: it.account_id,
      balance: it.balance, flag: it.flag, note: it.note, decision: it.decision, bill_key: it.bill_key, guess, count,
      paid, paidBy: mine !== undefined ? "marked" : seen > 0 ? "bank" : null, state,
      perMonth: it.amount === null ? null : it.frequency === "yearly" ? it.amount / 12 : it.frequency === "once" ? 0 : planned,
    };
  };

  // The imported bills nobody has sorted yet. The same merchant on two cards is one row with a count, which is how a double charge shows up.
  const sorted = new Set(items.map((i) => i.bill_key).filter(Boolean));
  const covered = items.flatMap((i) => matchWords(i.match));
  const groups = new Map<string, any>();
  for (const b of db.prepare("select * from bwos_bills").all() as any[]) {
    if (BILL_IS_DEBT.test(b.merchant)) continue;
    const yearly = /year|annual/i.test(b.frequency ?? "");
    const key = `${billKey(b.merchant)}${yearly ? "#y" : ""}`;
    if (sorted.has(key) || covered.some((w) => b.merchant.toLowerCase().includes(w))) continue;
    const g = groups.get(key);
    if (g) { g.amount = (g.amount ?? 0) + (b.expected_amount ?? 0); g.count++; if (b.account && !g.account.includes(b.account)) g.account += `, ${b.account}`; continue; }
    groups.set(key, {
      id: `bill:${key}`, kind: guessKind(b.merchant), name: b.merchant, amount: b.expected_amount, times: 1, frequency: yearly ? "yearly" : "monthly",
      due_day: b.next_date ? +b.next_date.slice(8) : null, due_date: yearly ? b.next_date : null, who: null, account: b.account ?? "", match: null, account_id: null,
      balance: null, flag: null, note: null, decision: "keep", bill_key: key, count: 1,
    });
  }
  const rows = [...items.map((i) => rowFor(i)), ...[...groups.values()].map((g) => rowFor(g, true, g.count))];
  const inMonth = rows.filter((r) => r.inMonth);
  const live = (kind: string) => inMonth.filter((r) => r.kind === kind && r.decision !== "cut");
  const sum = (list: any[]) => list.reduce((n, r) => n + (r.planned ?? 0), 0);

  // Debt: every card with a balance shows up even with no minimum entered, so the total can't quietly leave one out.
  const accounts = db.prepare("select * from bwos_accounts where hidden = 0").all() as any[];
  const debtRows = rows.filter((r) => r.kind === "debt");
  const tied = new Set(debtRows.map((r) => r.account_id).filter(Boolean));
  const stale = new Date(Date.now() - 30 * 86400_000).toISOString();
  const debtLine = (r: any, a: any) => {
    const owed = a ? Math.abs(Math.min(0, a.balance)) : r?.balance ?? null;
    return {
      ...(r ?? { id: `acct:${a.id}`, kind: "debt", name: `${a.institution} ${a.name}`, amount: null, planned: null, state: "due", date: null, account_id: a.id, decision: "keep", flag: null, note: null, frequency: "monthly", due_day: null }),
      owed, limit: a?.credit_limit ?? null, over: !!(a?.credit_limit && owed > a.credit_limit), lastFour: a?.last_four ?? null,
      asOf: a?.data_updated ?? null, oldBalance: !!(a?.data_updated && a.data_updated < stale),
    };
  };
  const debts = [
    ...debtRows.map((r) => debtLine(r, accounts.find((a) => a.id === r.account_id))),
    ...accounts.filter((a) => /credit|loan/i.test(a.type) && a.balance < 0 && !tied.has(a.id)).map((a) => debtLine(null, a)),
  ].sort((x, y) => Number(y.flag === "late") - Number(x.flag === "late") || Number(y.over || !!y.flag) - Number(x.over || !!x.flag) || (y.owed ?? -1) - (x.owed ?? -1));

  // What interest and fees cost: the last three months the bank data covers.
  const lastTx = (db.prepare("select max(date) d from bwos_transactions").get() as any)?.d ?? null;
  const feeSince = lastTx ? new Date(+new Date(lastTx) - 90 * 86400_000).toISOString().slice(0, 10) : "";
  const fees = lastTx ? (db.prepare(`select coalesce(sum(-amount), 0) n from bwos_transactions where date > ? and amount < 0 and (lower(description) like '%interest%' or lower(description) like '%late fee%'
    or lower(description) like '%past due fee%' or lower(description) like '%overdraft fee%' or lower(description) like '%return payment fee%' or lower(description) like '%returned%fee%')`).get(feeSince) as any).n as number : 0;

  const earned = (db.prepare("select coalesce(sum(cast(replace(replace(amount, ',', ''), '$', '') as real)), 0) n from business_invoices where status = 'paid' and paid_date >= ? and paid_date <= ?").get(`${month}-01`, monthEnd(month)) as any).n as number;
  const goals = (db.prepare("select * from bwos_plan_goals where active = 1 order by kind, name").all() as any[]).map((g) => ({ ...g, have: g.kind === "earn" ? earned : g.saved }));
  const cash = accounts.filter((a) => !/credit|loan/i.test(a.type)).reduce((n, a) => n + a.balance, 0);

  const totals = { income: sum(live("income")), need: sum(live("need")), debt: sum(live("debt")), want: sum(live("want")), tool: sum(live("tool")) };
  const out = totals.need + totals.debt + totals.want + totals.tool;
  const toPay = inMonth.filter((r) => (r.kind === "need" || r.kind === "debt") && r.decision !== "cut");
  return {
    month, today: now, rows, debts, goals, earned, cash,
    totals: { ...totals, out, left: totals.income - out },
    stillToPay: toPay.reduce((n, r) => n + (r.state === "paid" ? 0 : Math.max(0, (r.planned ?? 0) - r.paid)), 0),
    blanks: inMonth.filter((r) => r.amount === null && r.decision !== "cut").map((r) => ({ id: r.id, kind: r.kind, name: r.name })).concat(debts.filter((d) => d.amount === null).map((d) => ({ id: d.id, kind: "debt", name: d.name }))).filter((b, i, l) => l.findIndex((o) => o.id === b.id) === i),
    cutSaves: rows.filter((r) => r.decision === "cut").reduce((n, r) => n + (r.perMonth ?? 0), 0),
    owed: debts.reduce((n, d) => n + (d.owed ?? 0), 0), feesPerMonth: fees / 3, bankThrough: lastTx,
  };
}

export function savePlanItem(input: any) {
  if (!PLAN_KINDS.includes(input.kind)) throw new Error("kind must be income, need, debt, want or tool");
  const name = String(input.name ?? "").trim();
  if (!name) throw new Error("a name is required");
  const num = (v: any) => (v === null || v === undefined || v === "" ? null : Number.isFinite(+String(v).replace(/[$,\s]/g, "")) ? +String(v).replace(/[$,\s]/g, "") : (() => { throw new Error(`not a number: ${v}`); })());
  const frequency = ["monthly", "yearly", "once"].includes(input.frequency) ? input.frequency : "monthly";
  const dueDay = num(input.due_day);
  if (dueDay !== null && (dueDay < 1 || dueDay > 31)) throw new Error("due day must be 1 to 31");
  const dueDate = input.due_date ? String(input.due_date) : null;
  if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) throw new Error("due date must be YYYY-MM-DD");
  const billed = input.bill_key ? (db.prepare("select id from bwos_plan_items where bill_key = ?").get(String(input.bill_key)) as any) : null;
  const id = /^(bill|acct):/.test(input.id ?? "") ? billed?.id ?? randomUUID() : input.id || billed?.id || randomUUID();
  const at = now();
  db.prepare(`insert into bwos_plan_items (id, kind, name, amount, times, frequency, due_day, due_date, who, account, match, account_id, balance, flag, note, decision, bill_key, active, created_at, updated_at)
    values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    on conflict(id) do update set kind = excluded.kind, name = excluded.name, amount = excluded.amount, times = excluded.times, frequency = excluded.frequency,
      due_day = excluded.due_day, due_date = excluded.due_date, who = excluded.who, account = excluded.account, match = excluded.match, account_id = excluded.account_id,
      balance = excluded.balance, flag = excluded.flag, note = excluded.note, decision = excluded.decision, bill_key = excluded.bill_key, active = excluded.active, updated_at = excluded.updated_at`).run(
    id, input.kind, name, num(input.amount), Math.max(1, Math.min(4, num(input.times) ?? 1)), frequency, dueDay, dueDate, input.who || null, input.account || null, input.match || null,
    input.account_id || null, num(input.balance), input.flag || null, input.note || null, input.decision === "cut" ? "cut" : "keep", input.bill_key || null, input.active === 0 || input.active === false ? 0 : 1, at, at);
  return { id };
}

/** Mark a row paid for the month (amount = the full planned amount unless a part is given); amount null takes the mark back. */
export function markPlanPaid(id: string, input: { month?: string; amount?: number | string | null }) {
  const month = /^\d{4}-\d{2}$/.test(input.month ?? "") ? input.month! : today().slice(0, 7);
  if (!db.prepare("select 1 from bwos_plan_items where id = ?").get(id)) throw new Error("not on the plan");
  if (input.amount === null || input.amount === undefined || input.amount === "") { db.prepare("delete from bwos_plan_paid where item_id = ? and month = ?").run(id, month); return { ok: true }; }
  const amount = +String(input.amount).replace(/[$,\s]/g, "");
  if (!Number.isFinite(amount) || amount < 0) throw new Error("amount must be a number");
  db.prepare("insert into bwos_plan_paid (item_id, month, amount, at) values (?, ?, ?, ?) on conflict(item_id, month) do update set amount = excluded.amount, at = excluded.at").run(id, month, amount, now());
  return { ok: true };
}

export function savePlanGoal(input: any) {
  if (!["earn", "save"].includes(input.kind)) throw new Error("kind must be earn or save");
  const name = String(input.name ?? "").trim();
  if (!name) throw new Error("a name is required");
  const id = input.id || randomUUID();
  db.prepare(`insert into bwos_plan_goals (id, kind, name, target, stretch, saved, by_date, note, active, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    on conflict(id) do update set kind = excluded.kind, name = excluded.name, target = excluded.target, stretch = excluded.stretch, saved = excluded.saved, by_date = excluded.by_date,
      note = excluded.note, active = excluded.active, updated_at = excluded.updated_at`).run(
    id, input.kind, name, +input.target || 0, input.stretch ? +input.stretch : null, +input.saved || 0, input.by_date || null, input.note || null, input.active === 0 ? 0 : 1, now());
  return { id };
}

// ── A document table for an add-on that lives in Finance (Simulation: addons/finance-sim) ──
// One JSON document per id in a table of its own, in Finance's database: nothing else of Finance is handed out.
export function docTable(table: string) {
  if (!/^bwos_[a-z_]{1,40}$/.test(table)) throw new Error("a table name is bwos_ and lowercase words");
  db.exec(`create table if not exists ${table} (id text primary key, doc text not null, updated_at text not null)`);
  return {
    get: (id: string) => db.prepare(`select doc, updated_at from ${table} where id = ?`).get(id) as { doc: string; updated_at: string } | undefined,
    put: (id: string, doc: string, at: string) => { db.prepare(`insert into ${table} (id, doc, updated_at) values (?, ?, ?) on conflict(id) do update set doc = excluded.doc, updated_at = excluded.updated_at`).run(id, doc, at); },
  };
}

// ── Clients for New invoice ─────────────────────────────────────────────────────────────────────────────────────────
// Everyone who's on an invoice or a quote, plus their details once anyone's typed them, so picking a name fills the paper.
// Open with Finance locked because making a document is. No totals and no paid or unpaid here: those stay behind the PIN.
const clientKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ");
const clientLine = (c: any) => [c.company, c.address, c.phone, c.email].filter(Boolean).join(" · ");

export function clients() {
  const saved = new Map((db.prepare("select * from bwos_clients").all() as any[]).map((c) => [c.key, c]));
  const rows = db.prepare(`select client_name name, max(coalesce(issued_date, created_at)) last from (
      select client_name, issued_date, created_at from business_invoices union all select client_name, issued_date, created_at from bwos_quotes)
    where client_name != '' group by lower(client_name) order by last desc`).all() as any[];
  const seen = new Set<string>();
  const out = rows.map((r) => { seen.add(clientKey(r.name)); return { name: r.name as string }; });
  for (const [key, c] of saved) if (!seen.has(key)) out.push({ name: c.name });
  const docs = db.prepare(`select d.data, coalesce(i.client_name, q.client_name) name from bwos_document_data d
    left join business_invoices i on i.id = d.ref_id left join bwos_quotes q on q.id = d.ref_id order by d.updated_at desc, d.rowid desc`).all() as any[];
  return out.map((c) => {
    const s: any = saved.get(clientKey(c.name)), last = docs.find((d) => d.name && clientKey(d.name) === clientKey(c.name));
    let lastDoc: any = null;
    try { lastDoc = last ? JSON.parse(last.data) : null; } catch { /* an old row with no usable data */ }
    return { name: c.name, company: s?.company ?? "", email: s?.email ?? "", phone: s?.phone ?? "", address: s?.address ?? "",
      detail: (s && clientLine(s)) || lastDoc?.clientDetail || "", lastItems: lastDoc?.items ?? [] };
  });
}

/** A client's details. When a document is made (fromDocument) a detail line only lands if there's nothing saved yet. */
export function saveClient(input: any, fromDocument = false) {
  const name = String(input.name ?? "").trim();
  if (!name) throw new Error("a client name is required");
  const key = clientKey(name), was: any = db.prepare("select * from bwos_clients where key = ?").get(key);
  if (fromDocument) {
    const detail = String(input.detail ?? "").trim();
    if (!was && detail) db.prepare("insert into bwos_clients (key, name, address, updated_at) values (?, ?, ?, ?)").run(key, name, detail, now());
    return { key };
  }
  const f = (k: string) => String(input[k] ?? was?.[k] ?? "").trim() || null;
  db.prepare(`insert into bwos_clients (key, name, company, email, phone, address, updated_at) values (?, ?, ?, ?, ?, ?, ?)
    on conflict(key) do update set name = excluded.name, company = excluded.company, email = excluded.email, phone = excluded.phone, address = excluded.address, updated_at = excluded.updated_at`)
    .run(key, name, f("company"), f("email"), f("phone"), f("address"), now());
  return { key };
}

/** The Studio page for New invoice / New quote, showing the number the document would get. */
export const studioPage = (kind: "invoice" | "quote") => Docs.studioHtml(kind, kind === "invoice" ? nextNumber() : nextQuoteNumber());
export const studioCheck = () => ({ ...Docs.makerStatus(), square: Square.on() });
