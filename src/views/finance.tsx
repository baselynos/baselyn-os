import { Fragment, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { ExternalLink, FileText, ListFilter, Plus, Search, Upload, Check, X, Maximize2, Lock as LockIcon } from "lucide-react";
import { useStore, toast } from "../lib/store";
import { useData } from "../lib/data";
import { api, post, put } from "../lib/api";
import { Button, Empty, EmptyLine, Field, IconButton, Loading, Menu, PageHead, Popover, Sec, Seg, Switch, Tabs } from "../components/ui";
import { SideTop } from "../components/SideSection";
import { usePrompt } from "../components/Dialog";
import { useStripFade } from "../components/strip-fade";
import { usePhone } from "../lib/viewport";
import "./finance.css";
import { ago, cap, money } from "../lib/format";
import { AGENT, FAMILY, STOCK } from "../lib/instance";
import { Plan, shortDay } from "./finance-plan";
import { PdfView } from "./pdf-view";
import { LockMenu, NoPin, PinGate, Studio, useFinanceLock, useIdleLock, useLockTime } from "./finance-lock";
import { placeInto, type AddonClient } from "../lib/addon";
import { ADDON_CLIENTS } from "../../addons/client";
import { ADDON_UIS } from "../../addons/ui";
import type { Shown } from "../lib/addon-ui";
import type { AddonFinanceTab } from "../lib/store";

export type FinanceTab = AddonFinanceTab | "new-invoice" | "new-quote" | "plan" | "overview" | "accounts" | "transactions" | "bills" | "invoices" | "quotes" | "import";
const TABS: { id: FinanceTab; label: string }[] = [
  { id: "plan", label: "Plan" }, { id: "overview", label: "Overview" }, { id: "accounts", label: "Accounts" }, { id: "transactions", label: "Transactions" },
  { id: "bills", label: "Bills" }, { id: "invoices", label: "Invoices" }, { id: "quotes", label: "Quotes" }, { id: "import", label: "Import CSVs" },
];
// an add-on's own tabs (addons/client.ts `financeTabs`, panels in addons/ui.ts), each after the core tab it names
const ADDON_TABS = (ADDON_CLIENTS as readonly AddonClient[]).flatMap((c) => c.financeTabs ?? []);
placeInto(TABS, ADDON_TABS.map((a) => ({ id: a.id as FinanceTab, label: a.label, after: a.after })), (x) => x.id);
const ADDON_PANEL = Object.assign({}, ...ADDON_UIS.map((u) => u.financeTabs ?? {})) as Record<string, Shown>;
/** An add-on's tab this sign-in doesn't get: one for the owner's own OS only, or one a family sign-in never sees. */
const hiddenTab = (id: string) => ADDON_TABS.some((a) => a.id === id && ((a.stockOnly && !STOCK) || (a.ownerOnly && FAMILY)));
/** What a family sign-in with Finance shared (views/family-screen) can open: everything but Import. On that sign-in this
 *  view only looks: no import, no account or invoice changes (the server refuses them either way, server/people.ts). */
export const FINANCE_VIEW_TABS = TABS.filter((t) => t.id !== "import" && !ADDON_TABS.some((a) => a.id === t.id && a.ownerOnly));

/** A row's folded line (.fin-table): the lesser columns' values under its main cell once the table is narrower than its
 *  columns. A blank value ("—", nothing) is left out, so the line never reads as a row of dashes; nothing left, no line. */
function Folded({ parts, className = "" }: { parts: { v: ReactNode; mono?: boolean; words?: boolean; label?: string; last?: boolean }[]; className?: string }) {
  const shown = parts.filter((p) => p.v !== null && p.v !== undefined && p.v !== false && String(p.v).trim() !== "" && p.v !== "—");
  if (!shown.length) return null;
  return (
    <div className={`folded ${className}`.trim()}>
      {shown.map((p, i) => <span key={i} className={p.last ? "folded-last" : undefined}>{i ? " · " : ""}{p.mono ? <span className={p.words ? "mono words" : "mono"}>{p.label}{p.v}</span> : <>{p.label}{p.v}</>}</span>)}
    </div>
  );
}

/** Money in one figure style: the page's numbers (tabular, so columns line up), right-aligned in a table's column. A
 *  negative amount keeps its minus sign and says what it is in a word (`neg`: out, owed, below zero), so it never rests
 *  on colour alone. `signed` puts a + on money in. */
function Amt({ v, neg = "out", signed, className }: { v: number | null | undefined; neg?: string; signed?: boolean; className?: string }) {
  const n = typeof v === "number" && Number.isFinite(v) ? v : null;
  const below = n !== null && n < 0;
  return (
    <span className={`fin-num ${below ? "neg" : ""} ${className ?? ""}`.trim()}>
      {signed && n !== null && n > 0 ? "+" : ""}{money(n)}{below && neg ? <span className="fin-neg"> {neg}</span> : null}
    </span>
  );
}

/** A screen's load failed: plain words and Try again (never the raw error). */
const LoadError = ({ what, retry }: { what: string; retry: () => void }) => (
  <div className="banner alert" role="alert">{`Couldn't load ${what}.`}<Button size="sm" onClick={retry}>Try again</Button></div>
);

/** "Jan 2", then how far off it is while that's worth saying: today, tomorrow, in 8 days, 3 days late. */
function dueDay(d: string | null | undefined) {
  if (!d) return "No date";
  const days = Math.round((+new Date(`${d.slice(0, 10)}T12:00:00`) - +new Date(`${localDay()}T12:00:00`)) / 86400_000);
  if (!Number.isFinite(days)) return d;
  const off = days === 0 ? "today" : days === 1 ? "tomorrow" : days < 0 ? `${-days} ${days === -1 ? "day" : "days"} late` : days <= 31 ? `in ${days} days` : "";
  return `${shortDay(d)}${off ? `, ${off}` : ""}`;
}
const clock = (iso: string) => { const x = new Date(iso); return Number.isNaN(+x) ? iso : `${shortDay(x.toLocaleDateString("en-CA"))}, ${x.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`; };

/** One of Finance's answers, asked again when `rev` moves. `on` false: nothing is asked, and nothing is shown. */
function useFin<T>(path: string, rev = 0, on = true) {
  const [got, setGot] = useState<{ data: T | null; error: string | null }>({ data: null, error: null });
  const load = useCallback(async () => {
    if (!on) return setGot({ data: null, error: null });
    try { const data = await api<T>(path); setGot({ data, error: null }); } catch (e) { setGot((was) => ({ ...was, error: (e as Error).message })); }
  }, [path, on]);
  useEffect(() => { void load(); }, [load, rev]);
  return { ...got, reload: load };
}

const openInvoice = (d: any, inv: { id: string; invoice_number: string | null; client_name: string }) =>
  d({ type: "open", tab: { id: `invoice:${inv.id}`, kind: "invoice", view: "finance", title: inv.invoice_number ?? inv.client_name, payload: { id: inv.id } } });

/** How an invoice or a quote stands: a dot and its word, one mark (overdue in red words too). */
const STATE_DOT: Record<string, string> = { sent: "signal", open: "signal", unpaid: "signal", accepted: "signal", overdue: "alert", paid: "ok", invoiced: "ok" };
const State = ({ of }: { of: string }) => <span className={`fin-state ${of === "overdue" ? "alert-text" : ""}`}><i className={`need-dot ${STATE_DOT[of] ?? ""}`} aria-hidden />{cap(of)}</span>;
const invState = (inv: any) => <State of={inv.overdue ? "overdue" : inv.status} />;
const isDebt = (a: any) => /credit|loan/i.test(a.type);

export function FinanceSide() {
  const { s, d } = useStore();
  const ov = useFin<any>("/os/api/finance/overview", s.financeRev);
  const lock = useFinanceLock(s.financeRev);
  const lockTime = useLockTime(!FAMILY && lock.set && lock.unlocked, s.financeRev);
  if (s.demo) return <div className="row dim">Hidden in demo mode.</div>;
  const o = ov.data;
  const go = (tab: FinanceTab) => { d({ type: "financeTab", tab }); d({ type: "open", tab: { id: "view:finance", kind: "view", view: "finance", title: "Finance" } }); };
  const shut = !FAMILY && lock.set && !lock.unlocked;
  const here = (id: string) => s.active === "view:finance" && (s.financeTab === id || (id === "invoices" && s.financeTab === "new-invoice") || (id === "quotes" && s.financeTab === "new-quote"));
  return (
    <>
      {!FAMILY && <SideTop>
        {lock.set && lock.unlocked && <LockMenu time={lockTime} />}
        <Menu label="New invoice or quote" icon={<Plus size={14} />} align="end" items={[
          { label: "New invoice", onClick: () => go("new-invoice") }, { label: "New quote", onClick: () => go("new-quote") }]} />
      </SideTop>}
      {shut && <button className={`row ${s.active === "view:finance" && !s.financeTab.startsWith("new-") ? "selected" : ""}`} onClick={() => go("plan")}><span><LockIcon size={12} className="fin-side-icon" aria-hidden />Unlock Finance</span></button>}
      {!shut && TABS.filter((t) => !hiddenTab(t.id)).map((t) => (
        <button key={t.id} className={`row ${here(t.id) ? "selected" : ""}`} onClick={() => go(t.id)}>
          <span>{t.label}</span>
          {t.id === "invoices" && o && <span className={`count ${o.invoices.overdueCount ? "alert" : ""}`}>{o.invoices.outstandingCount || ""}</span>}
          {t.id === "bills" && o && <span className="count">{o.bills.length || ""}</span>}
        </button>
      ))}
      {!FAMILY && lock.ready && !lock.set && <NoPin side />}
    </>
  );
}

// Demo mode is checked before FinanceBody mounts, so turning it on or off never changes how many hooks one render calls
export function FinanceMain() {
  const { s } = useStore();
  if (s.demo) return <Empty title="Finance">Hidden in demo mode.</Empty>;
  return <FinanceBody />;
}

function FinanceBody() {
  const { s, d } = useStore();
  const lock = useFinanceLock(s.financeRev);
  const lockTime = useLockTime(!FAMILY && lock.set && lock.unlocked, s.financeRev);
  useIdleLock(!FAMILY && lock.set && lock.unlocked, lockTime.minutes);
  // the tab strip repeats the side panel's list (as Settings does): shown where that list isn't beside the page (the
  // panel closed, a phone, where the panel is a drawer over it, or a family sign-in's screen, which has no side panel)
  const phone = usePhone();
  const [strip, setStrip] = useState<HTMLDivElement | null>(null);
  useStripFade(strip);
  const tab = (FAMILY && (s.financeTab === "import" || s.financeTab.startsWith("new-"))) || hiddenTab(s.financeTab) ? "plan" : s.financeTab; // an add-on's tab this sign-in doesn't get falls back to Plan
  useEffect(() => { strip?.querySelector<HTMLElement>("button.on")?.scrollIntoView({ block: "nearest", inline: "center" }); }, [tab, strip]);
  if (tab === "new-invoice" || tab === "new-quote") return <div className="page wide"><Studio kind={tab === "new-invoice" ? "invoice" : "quote"} /></div>;
  if (!FAMILY && lock.set && !lock.unlocked) return <div className="page wide"><PinGate /></div>;
  const tabs = (FAMILY ? FINANCE_VIEW_TABS : TABS).filter((t) => !hiddenTab(t.id));
  return (
    <div className="page wide">
      {(FAMILY || !s.sideOpen || phone) && <div className="set-tabs-wrap fin-tabs-wrap" ref={(el) => setStrip((el?.firstElementChild as HTMLDivElement | null) ?? null)}>
        <Tabs className="set-tabs fin-tabs" label="Finance pages" value={tab} onChange={(id) => d({ type: "financeTab", tab: id })} items={tabs} />
      </div>}
      {!FAMILY && lock.ready && !lock.set && <NoPin />}
      {tab === "plan" && <Plan />}
      {ADDON_PANEL[tab] && (() => { const Panel = ADDON_PANEL[tab]; return <Panel />; })()}
      {tab === "overview" && <Overview />}
      {tab === "accounts" && <Accounts />}
      {tab === "transactions" && <Transactions />}
      {tab === "bills" && <Bills />}
      {tab === "invoices" && <Invoices />}
      {tab === "quotes" && <Quotes />}
      {tab === "import" && <Import />}
    </div>
  );
}

function Overview() {
  const { s, d } = useStore();
  const { data: o, error, reload } = useFin<any>("/os/api/finance/overview", s.financeRev);

  const head = <PageHead title="Overview"
    help={o?.txRange?.n ? `From ${o.txRange.n.toLocaleString("en-US")} transactions, ${shortDay(o.txRange.first)} to ${shortDay(o.txRange.last)}.` : undefined}
    sub={o && !o.txRange?.n ? "No transactions yet." : undefined} />;
  if (error) return <>{head}<LoadError what="the overview" retry={reload} /></>;
  if (!o) return <>{head}<Loading label="Opening Finance…" /></>;
  const maxCat = Math.max(1, ...o.categories.map((c: any) => c.spent));
  const stale = !o.lastImport || Date.now() - +new Date(o.lastImport.at) > 14 * 86400_000;
  return (
    <>
      {head}
      {stale && !FAMILY && (
        <div className="banner fin-banner">
          <span className="grow">{o.lastImport ? `These numbers are behind: the last import was ${ago(o.lastImport.at)}.` : "Nothing has been imported yet."}</span>
          <Button size="sm" onClick={() => d({ type: "financeTab", tab: "import" })} icon={<Upload size={12} />}>Import</Button>
        </div>
      )}
      <div className="grid cols-3 fin-stats">
        <Stat label="Net position" help="Cash minus credit owed." bad={o.net < 0}><Amt v={o.net} neg="below zero" /></Stat>
        <Stat label="Cash" help="Checking, savings and other cash accounts."><Amt v={o.cash} /></Stat>
        <Stat label="Credit owed" note={o.utilization !== null && <>{Math.round(o.utilization * 100)}% of {money(o.limits)} limits{o.utilization > 0.5 ? <span className="alert-text"> · over half used</span> : ""}</>}><Amt v={o.debt} /></Stat>
        {/* one grid of six (two rows of three on a desktop, as before): narrower, an even two by three, never 2+1 twice */}
        <button type="button" className="stat fin-stat-link" onClick={() => d({ type: "financeTab", tab: "invoices" })}>
          <div className="label">Invoices outstanding</div><div className="v"><Amt v={o.invoices.outstanding} /></div>
          <div className="note">{o.invoices.outstandingCount} open{o.invoices.overdueCount ? <span className="alert-text"> · {o.invoices.overdueCount} overdue</span> : ""}</div>
        </button>
        <Stat label="Paid this year" help="Invoices marked paid."><Amt v={o.invoices.paidYtd} /></Stat>
        <Stat label="Last 30 days" note={<>in {money(o.flow.inflow)} · out {money(o.flow.outflow)}</>}><Amt v={o.flow.inflow - o.flow.outflow} /></Stat>
      </div>
      <div className="grid pair fin-pair">
        <div>
          <Sec label={`Bills · Next 30 Days · ${money(o.billsTotal)}`} />
          <div className="panel">
            {o.bills.map((b: any) => <BillRow key={b.id} b={b} />)}
            {!o.bills.length && <EmptyLine>Nothing due in the next 30 days.</EmptyLine>}
          </div>
        </div>
        <div>
          <Sec label="Spending by Category · 30 Days" />
          <div className="panel panel-body fin-cats">
            {o.categories.map((c: any) => (
              <div key={c.category}>
                <div className="fin-cat"><span className="grow">{c.category}</span><Amt v={c.spent} /></div>
                <div className="meter"><i style={{ width: `${(c.spent / maxCat) * 100}%` }} /></div>
              </div>
            ))}
            {!o.categories.length && <span className="muted">No spending in the last 30 days of data.</span>}
          </div>
        </div>
      </div>
    </>
  );
}

/** One number: its name (what it's made of waits behind it), the figure, and a line only when there's something to say. */
const Stat = ({ label, help, note, bad, children }: { label: string; help?: string; note?: ReactNode; bad?: boolean; children: ReactNode }) => (
  <div className="stat"><div className="label">{label}{help && <span className="help">{help}</span>}</div><div className={`v ${bad ? "alert" : ""}`}>{children}</div>{note && <div className="note">{note}</div>}</div>
);

/** A charge that repeats: who, when it's next and how often, and what it's expected to be. */
const SURE: Record<string, string> = { low: "might not repeat", medium: "probably repeats" };
function BillRow({ b }: { b: any }) {
  const often = /^month/i.test(b.frequency ?? "") ? "" : (b.frequency ?? "").toLowerCase();
  return (
    <div className="list-row">
      <div className="list-row-main"><span className="list-row-title">{b.merchant}</span>
        <span className="list-row-meta">{[dueDay(b.next_date), often, b.account, SURE[(b.confidence ?? "").toLowerCase()]].filter(Boolean).join(" · ")}</span></div>
      <Amt v={b.expected_amount} />
    </div>
  );
}

/** The bank's own words for a kind of account, in a person's. What's stored stays the bank's. */
const KIND: Record<string, string> = { Depository: "Checking and Savings", Credit: "Credit Cards", Loan: "Loans", Investment: "Investments", Other: "Other Accounts" };
const kindOf = (type: string) => KIND[cap((type ?? "").toLowerCase())] ?? type;

function Accounts() {
  const { s, d } = useStore();
  const { data, reload } = useFin<any[]>("/os/api/finance/accounts", s.financeRev);
  const [form, setForm] = useState<any | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const groups = useMemo(() => {
    const g: Record<string, any[]> = {};
    for (const a of data ?? []) if ((showHidden && !FAMILY) || !a.hidden) (g[a.type] ??= []).push(a);
    return g;
  }, [data, showHidden]);
  const hiddenCount = (data ?? []).filter((a) => a.hidden).length;
  const save = async (a: any) => {
    try { await post("/os/api/finance/accounts", a); setForm(null); reload(); d({ type: "financeRev" }); toast(d, "Saved"); } catch (e: any) { toast(d, e.message, true); }
  };
  return (
    <>
      <PageHead title="Accounts"
        help={FAMILY ? "Balances as of the last update." : "Imported accounts update with each import. Add the ones it misses by hand and keep their balance current here."}
        actions={!FAMILY && <>
          {(hiddenCount > 0 || showHidden) && <Menu label="More for accounts" align="end" items={[{ label: showHidden ? "Put hidden ones away" : `Show ${hiddenCount} hidden`, onClick: () => setShowHidden(!showHidden) }]} />}
          {!form && <Button kind="primary" onClick={() => setForm({ institution: "", name: "", type: "Depository", balance: "" })} icon={<Plus size={13} />}>Manual account</Button>}
        </>} />
      {/* one row on a desktop, as it was; narrower, the names, then type, balance and last 4, then the buttons (.acct-form) */}
      {form && <div className="acct-form-wrap">
        <div className="panel panel-body acct-form">
          <Field label="Institution" className="fin-field"><input className="input" value={form.institution} onChange={(e) => setForm({ ...form, institution: e.target.value })} /></Field>
          <Field label="Account name" className="fin-field"><input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Type" className="fin-field">
            <select className="select" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
              {Object.entries({ Depository: "Checking or savings", Credit: "Credit card", Loan: "Loan", Investment: "Investment", Other: "Other" }).map(([t, name]) => <option key={t} value={t}>{name}</option>)}
            </select></Field>
          <Field label={/credit|loan/i.test(form.type) ? "Amount owed" : "Balance"} className="fin-field"><input className="input mono fin-in-num" inputMode="decimal" value={form.balance} onChange={(e) => setForm({ ...form, balance: e.target.value })} /></Field>
          <Field label="Last 4 (optional)" className="fin-field"><input className="input mono" value={form.last_four ?? ""} onChange={(e) => setForm({ ...form, last_four: e.target.value })} /></Field>
          <div className="fin-acts">
            <Button kind="ghost" onClick={() => setForm(null)}>Cancel</Button>
            <Button kind="primary" disabled={!form.name} onClick={() => save(form)} icon={<Check size={13} />}>Save</Button>
          </div>
        </div>
      </div>}
      {Object.entries(groups).map(([type, list]) => { const debt = isDebt(list[0]), all = list.reduce((n, a) => n + (isDebt(a) ? -a.balance : a.balance), 0); return (
        <Fragment key={type}>
          <Sec label={<>{kindOf(type)} · <Amt v={all} neg={debt ? "in credit" : "below zero"} />{debt && all > 0 ? " owed" : ""}</>} />
          <div className="panel">
            {list.map((a) => (
              <div key={a.id} className={`list-row ${a.hidden ? "fin-hidden" : ""}`}>
                <div className="list-row-main"><span className="list-row-title">{a.name}{a.last_four && <span className="fin-last"> ··{a.last_four}</span>}</span>
                  <span className="list-row-meta">{[a.institution, a.subtype && a.subtype !== a.type && !a.name.toLowerCase().includes(a.subtype.toLowerCase()) ? a.subtype : "", a.data_updated ? `updated ${shortDay(a.data_updated)}` : a.manual ? "" : "no update date", a.manual ? "kept by hand" : "", a.hidden ? "hidden" : ""].filter(Boolean).join(" · ")}</span></div>
                {!FAMILY && <span className="row-acts">
                  {a.manual ? <Button size="sm" onClick={() => setForm({ ...a, balance: String(isDebt(a) ? -a.balance : a.balance) })}>Edit</Button> : null}
                  <Button size="sm" onClick={() => save({ id: a.id, hidden: !a.hidden, ...(a.manual ? { ...a, balance: isDebt(a) ? -a.balance : a.balance, hidden: !a.hidden } : {}) })}>{a.hidden ? "Unhide" : "Hide"}</Button>
                </span>}
                <Amt v={isDebt(a) ? -a.balance : a.balance} neg={isDebt(a) ? "in credit" : "below zero"} />
              </div>
            ))}
          </div>
        </Fragment>
      ); })}
      {data && !data.length && <Empty title="No accounts yet">Import your CSVs or add a manual account.</Empty>}
    </>
  );
}

function Transactions() {
  const { s } = useStore();
  const [q, setQ] = useState({ search: "", account: "", category: "" });
  const [debounced, setDebounced] = useState(q);
  useEffect(() => { const t = setTimeout(() => setDebounced(q), 250); return () => clearTimeout(t); }, [q]);
  const qs = new URLSearchParams(Object.entries({ ...debounced, limit: "800" }).filter(([, v]) => v)).toString();
  const { data } = useFin<any>(`/os/api/finance/transactions?${qs}`, s.financeRev);
  const accts = useFin<any[]>("/os/api/finance/accounts", s.financeRev).data ?? [];
  const rows = data?.rows ?? [];
  const inflow = rows.filter((r: any) => r.amount > 0).reduce((n: number, r: any) => n + r.amount, 0);
  const outflow = rows.filter((r: any) => r.amount < 0).reduce((n: number, r: any) => n - r.amount, 0);
  const [filterAt, setFilterAt] = useState<HTMLElement | null>(null);
  const on = +!!q.account + +!!q.category;
  return (
    <>
      <PageHead title="Transactions" />
      <div className="fin-filters">
        <SearchBox label="Search transactions" value={q.search} onChange={(search) => setQ({ ...q, search })} />
        <Button icon={<ListFilter size={14} />} pressed={on > 0} aria-haspopup="dialog" aria-expanded={!!filterAt} onClick={(e) => setFilterAt(filterAt ? null : e.currentTarget)}>Filter{on ? ` ${on}` : ""}</Button>
        {filterAt && (
          <Popover anchor={filterAt} label="Filter" width={300} focus className="fin-filter" onClose={() => setFilterAt(null)}>
            <Field label="Account"><select className="select" value={q.account} onChange={(e) => setQ({ ...q, account: e.target.value })}>
              <option value="">All accounts</option>
              {accts.map((a) => <option key={a.id} value={a.id}>{a.institution} · {a.name}</option>)}
            </select></Field>
            <Field label="Category"><select className="select" value={q.category} onChange={(e) => setQ({ ...q, category: e.target.value })}>
              <option value="">All categories</option>
              {(data?.categories ?? []).map((c: any) => <option key={c.c} value={c.c}>{c.c} ({c.n})</option>)}
            </select></Field>
            <div className="fin-acts">
              {on > 0 && <Button kind="ghost" onClick={() => setQ({ ...q, account: "", category: "" })}>Clear</Button>}
              <Button onClick={() => setFilterAt(null)}>Done</Button>
            </div>
          </Popover>
        )}
        {rows.length > 0 && <span className="fin-count fin-num">In {money(inflow)} · out {money(outflow)}</span>}
      </div>
      {/* narrower than its columns (an upright iPad), Category and Account fold under the description (.fin-table) */}
      {rows.length > 0 && <div className="panel fin-table fin-tx">
      <table className="table">
        <thead><tr><th>Date</th><th>Description</th><th className="fold">Category</th><th className="fold">Account</th><th className="fin-num">Amount</th></tr></thead>
        <tbody>
          {rows.map((t: any) => (
            <tr key={t.id}>
              <td className="when">{shortDay(t.date)}{t.pending ? <span className="dim">, pending</span> : ""}</td>
              <td className="main-cell fin-desc"><div className="ellipsis">{t.description}</div>
                <Folded parts={[{ v: t.category, mono: true, words: true }, { v: t.account_name }]} /></td>
              <td className="fold fin-acct">{t.category ?? "—"}</td>
              <td className="fold fin-acct"><div className="ellipsis" title={`${t.institution} · ${t.account_name}`}>{t.account_name}</div></td>
              <td className={`fin-num ${t.amount > 0 ? "" : "fin-out"}`}><Amt v={t.amount} neg="" signed /></td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>}
      {!data && <Loading label="Opening transactions…" />}
      {data && !rows.length && (q.search || on ? <Empty title="No matches" action={<Button onClick={() => setQ({ search: "", account: "", category: "" })}>Clear the search</Button>} />
        : <Empty title="No transactions yet">They come in with your first import.</Empty>)}
    </>
  );
}

/** A search over a list: the shared field with its glass. */
const SearchBox = ({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) => (
  <div className="search-field fin-search"><Search size={14} aria-hidden /><input className="input" type="search" aria-label={label} placeholder="Search" value={value} onChange={(e) => onChange(e.target.value)} /></div>
);

function Bills() {
  const { s } = useStore();
  const { data } = useFin<any[]>("/os/api/finance/bills", s.financeRev);
  const monthly = (data ?? []).filter((b) => /month/i.test(b.frequency ?? "")).reduce((n, b) => n + (b.expected_amount ?? 0), 0);
  return (
    <>
      <PageHead title="Bills" sub={data?.length ? `About ${money(monthly)} a month in monthly bills.` : undefined}
        help="Charges that repeat, found in your bank history. Each amount is what it's expected to be next time." />
      {!!data?.length && <div className="panel">{data.map((b) => <BillRow key={b.id} b={b} />)}</div>}
      {data && !data.length && <Empty title="No repeating charges yet">They show up once an import has a month or two of history.</Empty>}
      {!data && <Loading label="Opening your bills…" />}
    </>
  );
}

type SortKey = "number" | "client" | "status" | "issued" | "due" | "amount";
const STATUS_ORDER: Record<string, number> = { overdue: 0, sent: 1, open: 1, unpaid: 1, draft: 2, paid: 3, void: 4 };
const SORTERS: Record<SortKey, (i: any) => string | number | null> = {
  number: (i) => i.invoice_number ?? "",
  client: (i) => (i.client_name ?? "").toLowerCase(),
  status: (i) => (i.overdue ? 0 : STATUS_ORDER[i.status] ?? 9),
  issued: (i) => i.issued_date ?? null,
  due: (i) => i.due_date ?? null,
  amount: (i) => i.amount_value ?? 0,
};

const INV_FILTERS = [
  { id: "all", label: "All", test: () => true },
  { id: "outstanding", label: "Outstanding", test: (i: any) => ["sent", "open", "unpaid", "overdue"].includes(i.status) },
  { id: "overdue", label: "Overdue", test: (i: any) => i.overdue },
  { id: "draft", label: "Drafts", test: (i: any) => i.status === "draft" },
  { id: "paid", label: "Paid", test: (i: any) => i.status === "paid" },
];

const today = () => new Date().toISOString().slice(0, 10);
const fileUrl = (id: string, p: string) => `/os/api/finance/invoices/${id}/file?path=${encodeURIComponent(p)}`;

// Quick panel: preview + one-tap paid without leaving the list. Date is optional (blank = unknown).
/** A note's dates as people write them: the OS stamps its own notes "2026-12-25 18:16Z". */
const plainDates = (s: string) => s.replace(/\b\d{4}-\d{2}-\d{2}(?: (\d{2}:\d{2})Z)?/g, (m, clock) => {
  if (!clock) return shortDay(m);
  const at = new Date(`${m.slice(0, 10)}T${clock}:00Z`);
  return `${at.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(at.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) })}, ${at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`;
});

function QuickInvoice({ inv, onClose, onSaved, onChange }: { inv: any; onClose: () => void; onSaved: () => void; onChange: () => void }) {
  const { d } = useStore();
  const [date, setDate] = useState(inv.paid_date ?? today());
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { setDate(inv.paid_date ?? today()); setNote(""); }, [inv.id]);
  const pdf = newestPdf(inv);
  const save = async (body: any, msg: string) => {
    setBusy(true);
    try { await put(`/os/api/finance/invoices/${inv.id}`, body); onSaved(); toast(d, msg); } catch (e: any) { toast(d, e.message, true); }
    setBusy(false);
  };
  return (
    <div className="quick">
      <div className="panel-head">
        <span className="label ellipsis">{inv.client_name}</span>
        {!FAMILY && <Menu label="More for this invoice" align="end" items={[
          { label: "Open full invoice", icon: <Maximize2 size={13} />, onClick: () => openInvoice(d, inv) },
          ...(inv.status === "paid" ? [{ label: "Mark unpaid", disabled: busy, onClick: () => { save({ status: "sent", paid_date: null }, "Marked unpaid"); } }]
            : inv.document && inv.status !== "void" ? [{ label: "Change it", hint: "makes a new copy", onClick: onChange }] : []),
        ]} />}
        <IconButton label="Close" onClick={onClose} icon={<X size={14} />} />
      </div>
      {pdf ? <div className="doc"><PdfView title="Invoice PDF" src={fileUrl(inv.id, pdf.path)} /></div>
        : null}
      <div className="panel-body fin-quick-body">
        <div className="fin-quick-top"><Amt v={inv.amount_value} className="fin-big grow" />{invState(inv)}</div>
        <div className="muted fin-small">{[inv.invoice_number ?? "No number", inv.issued_date && `issued ${shortDay(inv.issued_date)}`, inv.status === "paid" ? (inv.paid_date ? `paid ${shortDay(inv.paid_date)}` : "paid, date not recorded") : inv.due_date ? `due ${shortDay(inv.due_date)}` : "no due date", !pdf && "no PDF attached"].filter(Boolean).join(" · ")}</div>
        {!FAMILY && inv.status !== "paid" && (
          <>
            <div className="fin-paid-on">
              <Field label="Paid on" className="fin-field fin-min">
                <input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
              <Button kind="ghost" onClick={() => setDate("")} disabled={!date} title="Leave the date blank">No date</Button>
            </div>
            <input className="input" aria-label="Note" placeholder="Note, like Zelle or a check number" value={note} onChange={(e) => setNote(e.target.value)} />
            <Button kind="primary" disabled={busy} className="fin-wide" icon={<Check size={14} />}
              onClick={() => save({ status: "paid", paid_date: date || null, ...(note ? { notes_append: `Paid${date ? ` ${date}` : ""} — ${note}` } : {}) }, `${inv.invoice_number} marked paid`)}>
              Mark paid
            </Button>
          </>
        )}
        {inv.notes && <div className="muted fin-notes">{plainDates(inv.notes)}</div>}
      </div>
    </div>
  );
}

function Invoices() {
  const { s, d } = useStore();
  const { data, reload } = useFin<any>("/os/api/finance/invoices", s.financeRev);
  const [filter, setFilter] = useState("all");
  const [sel, setSel] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "issued", dir: -1 });
  const [making, setMaking] = useState<"new" | any | null>(null);
  const f = INV_FILTERS.find((x) => x.id === filter)!;
  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = (data?.rows ?? []).filter(f.test).filter((i: any) => !q || `${i.client_name} ${i.invoice_number ?? ""} ${i.notes ?? ""}`.toLowerCase().includes(q));
    const val = (i: any) => SORTERS[sort.key](i);
    return [...list].sort((a, b) => {
      const x = val(a), y = val(b);
      if (x === y) return 0;
      if (x === null || x === "") return 1; // blanks last either way
      if (y === null || y === "") return -1;
      return (x < y ? -1 : 1) * sort.dir;
    });
  }, [data, filter, search, sort]);
  const flip = (key: SortKey) => setSort(sort.key === key ? { key, dir: sort.dir === 1 ? -1 : 1 } : { key, dir: key === "issued" || key === "due" || key === "amount" ? -1 : 1 });
  const arrow = (key: SortKey) => (sort.key === key ? (sort.dir === 1 ? "\u00a0↑" : "\u00a0↓") : "");
  const th = (key: SortKey, label: string, align?: "right", fold: boolean | "fold-last" = false, under?: ReactNode) => (
    <th className={["fin-th-sort", fold && (fold === true ? "fold" : fold), align === "right" && "fin-num", sort.key === key && "on"].filter(Boolean).join(" ")}
      aria-sort={sort.key === key ? (sort.dir === 1 ? "ascending" : "descending") : undefined} onClick={() => flip(key)} title="Sort">
      {label}{arrow(key)}{under}
    </th>
  );
  // folded, Number's and Issued's headings are gone: their sorts (and Issued's arrow, the default) move under Client's
  const sortBy = (key: SortKey, label: string, cls = "") => (
    <button type="button" className={`th-sort ${sort.key === key ? "on" : ""} ${cls}`} title="Sort" onClick={(e) => { e.stopPropagation(); flip(key); }}>{label}{arrow(key)}</button>
  );
  const ask = usePrompt();
  const create = async () => {
    if (data?.maker?.on) return d({ type: "financeTab", tab: "new-invoice" });
    const client = (await ask({ title: "New Invoice", label: "Client name", placeholder: "Who it's for", yes: "Reserve the number" }))?.trim();
    if (!client) return;
    try {
      const inv = await post("/os/api/finance/invoices", { client_name: client });
      reload(); d({ type: "financeRev" });
      openInvoice(d, inv);
      toast(d, `Reserved ${inv.invoice_number}`);
    } catch (e: any) { toast(d, e.message, true); }
  };
  return (
    <>
      <PageHead title="Invoices"
        help={<>{data?.next && !FAMILY ? `The next number is ${data.next}. ` : ""}{FAMILY ? "Pick one to see it." : "Pick one to see it and mark it paid. Double-click opens it on its own."}</>}
        sub={data && data.rows.length > 0 && <><Amt v={data.summary.outstanding} /> outstanding · {data.summary.overdueCount ? <span className="alert-text">{data.summary.overdueCount} overdue</span> : "none overdue"} · <Amt v={data.summary.paidYtd} /> paid this year</>}
        actions={!FAMILY && <Button kind={sel ? undefined : "primary"} onClick={create} icon={<Plus size={13} />}>New invoice</Button>} />
      {!FAMILY && <LooseBanner rows={data?.loose} />}
      {making && <DocMaker kind="invoice" editing={making === "new" ? null : making} onClose={() => setMaking(null)}
        onMade={(inv) => { setMaking(null); reload(); d({ type: "financeRev" }); setSel(inv.id); }} />}
      {data?.rows.length > 0 && <div className="fin-filters">
        <SearchBox label="Search invoices" value={search} onChange={setSearch} />
        <Seg label="Show" value={filter} onChange={setFilter} options={INV_FILTERS.map((x) => ({ id: x.id, label: x.label }))} />
        {(filter !== "all" || search) && rows.length > 0 && <span className="fin-count fin-num">{rows.length} shown · {money(rows.reduce((n: number, i: any) => n + (i.amount_value ?? 0), 0))}</span>}
      </div>}
      <div className={sel ? "split" : ""}>
      <div className="fin-min">
      {/* narrower than its columns, Number and Issued fold under the client (.fin-table) */}
      {(!data || rows.length > 0) && <div className="panel fin-table fin-invoices">
      <table className="table">
        <thead><tr>{th("number", "Number", undefined, true)}{th("client", "Client", undefined, false, <div className="folded">{sortBy("number", "Number")}{sortBy("issued", "Issued")}{sortBy("due", "Due", "folded-last")}</div>)}{th("status", "Status")}{th("issued", "Issued", undefined, true)}{th("due", "Due", undefined, "fold-last")}{th("amount", "Amount", "right")}</tr></thead>
        <tbody>
          {rows.map((i: any) => (
            <tr key={i.id} className={`click ${sel === i.id ? "sel" : ""}`} onClick={() => setSel(sel === i.id ? null : i.id)} onDoubleClick={() => { if (!FAMILY) openInvoice(d, i); }}>
              <td className="fold id">{i.invoice_number ?? "—"}</td>
              <td className="main-cell">{i.client_name}<Folded parts={[{ v: i.invoice_number, mono: true }, { v: i.issued_date && shortDay(i.issued_date), mono: true, label: "issued " }, { v: i.due_date && shortDay(i.due_date), mono: true, label: "due ", last: true }]} /></td>
              <td>{invState(i)}</td>
              <td className="fold when">{shortDay(i.issued_date)}</td>
              <td className={`when fold-last ${i.overdue ? "alert-text" : ""}`}>{shortDay(i.due_date)}</td>
              <td className="fin-num"><Amt v={i.amount_value} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>}
      {!data && <Loading label="Opening invoices…" />}
      {data && !rows.length && (data.rows.length ? <Empty title="No matches" action={<Button onClick={() => { setFilter("all"); setSearch(""); }}>Show all</Button>} /> : <Empty title="No invoices yet" />)}
      </div>
      {sel && data?.rows.find((i: any) => i.id === sel) && (
        <QuickInvoice inv={data.rows.find((i: any) => i.id === sel)} onClose={() => setSel(null)} onSaved={() => { reload(); d({ type: "financeRev" }); }} onChange={() => setMaking(data.rows.find((i: any) => i.id === sel))} />
      )}
      </div>
    </>
  );
}

const newestPdf = (doc: any) => [...doc.files].reverse().find((f: any) => f.kind === "pdf");
const localDay = () => new Date().toLocaleDateString("en-CA");

/** Documents on disk with a number Finance has never heard of: someone made them outside the OS. */
function LooseBanner({ rows }: { rows?: { kind: string; number: string; file: string }[] }) {
  if (!rows?.length) return null;
  return (
    <div className="banner fin-banner fin-block">
      {rows.length === 1 ? "1 document was made outside the OS and isn't" : `${rows.length} documents were made outside the OS and aren't`} logged here: {rows.map((r) => r.number).join(", ")}
    </div>
  );
}

type Line = { desc: string; qty: string; rate: string };
const NO_LINE: Line = { desc: "", qty: "1", rate: "" };

/** The form for a new invoice or quote, or a new copy of one. The OS picks the number, prints it and logs it; nothing is sent. */
function DocMaker({ kind, editing, onClose, onMade }: { kind: "invoice" | "quote"; editing: any; onClose: () => void; onMade: (row: any) => void }) {
  const { d } = useStore();
  const was = editing?.document?.data;
  const [client, setClient] = useState<string>(was?.client ?? "");
  const [detail, setDetail] = useState<string>(was?.clientDetail ?? "");
  const [lines, setLines] = useState<Line[]>(was?.items?.map((i: any) => ({ desc: i.desc, qty: String(i.qty), rate: String(i.rate) })) ?? [{ ...NO_LINE }]);
  const [date, setDate] = useState<string>(was?.date ?? localDay());
  const [until, setUntil] = useState<string>((kind === "invoice" ? was?.due : was?.valid) ?? "");
  const [terms, setTerms] = useState<string>(was?.terms ?? "");
  const [notes, setNotes] = useState<string>((kind === "invoice" ? was?.notes : was?.scope) ?? "");
  const [tax, setTax] = useState<string>(was?.taxRate ? String(was.taxRate) : "");
  const [qr, setQr] = useState<boolean>(was?.showQr ?? true);
  const [busy, setBusy] = useState(false);
  const Word = kind === "invoice" ? "invoice" : "quote";
  const sub = lines.reduce((n, l) => n + (parseFloat(l.qty) || 0) * (parseFloat(l.rate.replace(/[$,]/g, "")) || 0), 0);
  const total = sub + (kind === "invoice" ? (sub * (parseFloat(tax) || 0)) / 100 : 0);
  const line = (i: number, k: keyof Line, v: string) => setLines(lines.map((l, n) => (n === i ? { ...l, [k]: v } : l)));
  const make = async () => {
    setBusy(true);
    const body = {
      client, clientDetail: detail, date, qr, items: lines.filter((l) => l.desc.trim() || l.rate.trim()),
      ...(kind === "invoice" ? { due: until, terms, notes, taxRate: tax } : { valid: until, scope: notes }),
    };
    const base = kind === "invoice" ? "/os/api/finance/invoices" : "/os/api/finance/quotes";
    const path = editing ? `${base}/${editing.id}/remake` : kind === "invoice" ? `${base}/make` : base;
    try {
      const row = await post<any>(path, body);
      toast(d, `${row.invoice_number ?? row.quote_number} made and logged. Nothing was sent.`);
      for (const w of row.warnings ?? []) toast(d, w, true);
      onMade(row);
    } catch (e: any) { toast(d, e.message, true); setBusy(false); }
  };
  return (
    <div className="panel fin-maker">
      <div className="panel-head">
        <span className="label">{editing ? `New copy of ${editing.invoice_number ?? editing.quote_number}` : `New ${Word}`}</span>
        <IconButton label="Close" onClick={onClose} icon={<X size={14} />} />
      </div>
      <div className="panel-body fin-maker-body">
      <div className="fin-grid-2">
        <Field label="Client" className="fin-field"><input className="input" value={client} onChange={(e) => setClient(e.target.value)} /></Field>
        <Field label="Under the name (company, job)" className="fin-field"><input className="input" value={detail} onChange={(e) => setDetail(e.target.value)} /></Field>
      </div>
      <div className="fin-lines">
        <span className="label">Lines</span>
        {lines.map((l, i) => (
          <div key={i} className="fin-line">
            <input className="input" aria-label="Description" placeholder="Description" value={l.desc} onChange={(e) => line(i, "desc", e.target.value)} />
            <input className="input mono fin-in-num" aria-label="Quantity" inputMode="decimal" value={l.qty} onChange={(e) => line(i, "qty", e.target.value)} />
            <input className="input mono fin-in-num" aria-label="Rate" inputMode="decimal" placeholder="Rate" value={l.rate} onChange={(e) => line(i, "rate", e.target.value)} />
            <IconButton label="Take this line off" disabled={lines.length === 1} onClick={() => setLines(lines.filter((_, n) => n !== i))} icon={<X size={13} />} />
          </div>
        ))}
        <div><Button kind="ghost" size="sm" onClick={() => setLines([...lines, { ...NO_LINE }])} icon={<Plus size={12} />}>Line</Button></div>
      </div>
      <div className="fin-grid-3">
        <Field label="Issued" className="fin-field"><input type="date" className="input mono" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label={kind === "invoice" ? "Due (optional)" : "Valid until (optional)"} className="fin-field"><input type="date" className="input mono" value={until} onChange={(e) => setUntil(e.target.value)} /></Field>
        {kind === "invoice" && <Field label="Tax % (optional)" className="fin-field"><input className="input mono fin-in-num" inputMode="decimal" value={tax} onChange={(e) => setTax(e.target.value)} /></Field>}
      </div>
      {kind === "invoice" && <Field label="Terms (optional)" className="fin-field"><input className="input" value={terms} onChange={(e) => setTerms(e.target.value)} /></Field>}
      <Field label={kind === "invoice" ? "Notes (optional)" : "What's included (optional)"} className="fin-field"><textarea className="textarea" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      <label className="fin-toggle-row"><Switch checked={qr} onChange={setQr} label="Venmo and Zelle QR codes" /> Venmo and Zelle QR codes</label>
      </div>
      <div className="modal-foot fin-maker-foot">
        <Amt v={total} className="fin-big" />
        <span className="muted fin-small grow">Saved as a draft. Nothing is sent.</span>
        <Button kind="ghost" onClick={onClose}>Cancel</Button>
        <Button kind="primary" disabled={busy || !client.trim()} onClick={make} icon={<FileText size={13} />}>{busy ? "Making it…" : editing ? "Make the new copy" : `Make ${Word}`}</Button>
      </div>
    </div>
  );
}

const quoteFileUrl = (id: string, p: string) => `/os/api/finance/quotes/${id}/file?path=${encodeURIComponent(p)}`;

function QuickQuote({ q, onClose, onSaved, onChange }: { q: any; onClose: () => void; onSaved: () => void; onChange: () => void }) {
  const { d } = useStore();
  const [busy, setBusy] = useState(false);
  const pdf = newestPdf(q);
  const act = async (run: () => Promise<any>, msg: string) => {
    setBusy(true);
    try { await run(); onSaved(); toast(d, msg); } catch (e: any) { toast(d, e.message, true); }
    setBusy(false);
  };
  const mark = (status: string) => act(() => put(`/os/api/finance/quotes/${q.id}`, { status }), `${q.quote_number} marked ${status}`);
  const open = !["invoiced", "void", "declined"].includes(q.status);
  return (
    <div className="quick">
      <div className="panel-head">
        <span className="label ellipsis">{q.client_name}</span>
        {!FAMILY && open && <Menu label="More for this quote" align="end" items={[
          ...(q.status === "draft" ? [{ label: "Mark accepted", disabled: busy, onClick: () => { mark("accepted"); } }] : []),
          { label: "Mark declined", disabled: busy, onClick: () => { mark("declined"); } },
          ...(q.document ? [{ label: "Change it", hint: "makes a new copy", disabled: busy, onClick: onChange }] : []),
        ]} />}
        <IconButton label="Close" onClick={onClose} icon={<X size={14} />} />
      </div>
      {pdf ? <div className="doc"><PdfView title="Quote PDF" src={quoteFileUrl(q.id, pdf.path)} /></div>
        : null}
      <div className="panel-body fin-quick-body">
        <div className="fin-quick-top"><Amt v={q.amount_value} className="fin-big grow" /><State of={q.status} /></div>
        <div className="muted fin-small">{[q.quote_number, q.issued_date && `issued ${shortDay(q.issued_date)}`, q.valid_until && `good until ${shortDay(q.valid_until)}`, !pdf && "no PDF attached"].filter(Boolean).join(" · ")}</div>
        {!FAMILY && open && (
          <div className="fin-acts">
            {q.status === "draft" && <Button disabled={busy} onClick={() => mark("sent")}>Mark sent</Button>}
            {q.status === "sent" && <Button disabled={busy} onClick={() => mark("accepted")}>Mark accepted</Button>}
            {q.document && <Button kind="primary" disabled={busy} icon={<FileText size={14} />}
              onClick={() => act(() => post(`/os/api/finance/quotes/${q.id}/invoice`, {}), "Invoice made from this quote. Nothing was sent.")}>Make the invoice</Button>}
          </div>
        )}
        {q.notes && <div className="muted fin-notes">{plainDates(q.notes)}</div>}
      </div>
    </div>
  );
}

function Quotes() {
  const { s, d } = useStore();
  const { data, reload } = useFin<any>("/os/api/finance/quotes", s.financeRev);
  const [sel, setSel] = useState<string | null>(null);
  const [making, setMaking] = useState<"new" | any | null>(null);
  const [search, setSearch] = useState("");
  const q = search.trim().toLowerCase();
  const rows = (data?.rows ?? []).filter((r: any) => !q || `${r.client_name} ${r.quote_number} ${r.notes ?? ""}`.toLowerCase().includes(q));
  const chosen = data?.rows.find((r: any) => r.id === sel);
  const saved = () => { reload(); d({ type: "financeRev" }); };
  return (
    <>
      <PageHead title="Quotes"
        help={`Quotes aren't money owed, so they don't count in the invoice totals.${data?.next && !FAMILY ? ` The next number is ${data.next}.` : ""}`}
        actions={!FAMILY && data?.maker?.on && <Button kind={chosen ? undefined : "primary"} onClick={() => d({ type: "financeTab", tab: "new-quote" })} icon={<Plus size={13} />}>New quote</Button>} />
      {!FAMILY && <LooseBanner rows={data?.loose} />}
      {making && <DocMaker kind="quote" editing={making === "new" ? null : making} onClose={() => setMaking(null)} onMade={(row) => { setMaking(null); saved(); setSel(row.id); }} />}
      {data?.rows.length > 0 && <div className="fin-filters"><SearchBox label="Search quotes" value={search} onChange={setSearch} /></div>}
      <div className={chosen ? "split" : ""}>
        <div className="fin-min">
          {rows.length > 0 && <div className="panel fin-table fin-quotes"><table className="table">
            <thead><tr><th className="fold">Number</th><th>Client</th><th>Status</th><th className="fold">Issued</th><th className="fold-last">Good until</th><th className="fin-num">Amount</th></tr></thead>
            <tbody>
              {rows.map((r: any) => (
                <tr key={r.id} className={`click ${sel === r.id ? "sel" : ""}`} onClick={() => setSel(sel === r.id ? null : r.id)}>
                  <td className="fold id">{r.quote_number}</td>
                  <td className="main-cell">{r.client_name}<Folded parts={[{ v: r.quote_number, mono: true }, { v: r.issued_date && shortDay(r.issued_date), mono: true, label: "issued " }, { v: r.valid_until && shortDay(r.valid_until), mono: true, label: "good until ", last: true }]} /></td>
                  <td><State of={r.status} /></td>
                  <td className="fold when">{shortDay(r.issued_date)}</td>
                  <td className="when fold-last">{shortDay(r.valid_until)}</td>
                  <td className="fin-num"><Amt v={r.amount_value} /></td>
                </tr>
              ))}
            </tbody>
          </table></div>}
          {!data && <Loading label="Opening quotes…" />}
          {data && !rows.length && <Empty title={search ? "No matches" : "No quotes yet"} />}
        </div>
        {chosen && <QuickQuote q={chosen} onClose={() => setSel(null)} onSaved={saved} onChange={() => setMaking(chosen)} />}
      </div>
    </>
  );
}

export function InvoiceTab({ id }: { id: string }) {
  const { d } = useStore();
  const { data: inv, reload } = useFin<any>(`/os/api/finance/invoices/${encodeURIComponent(id)}`);
  const [draft, setDraft] = useState<any>(null);
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => { if (inv) { setDraft({ ...inv, amount: inv.amount_value }); setPreview(newestPdf(inv)?.path ?? null); } }, [inv]);
  if (!inv || !draft) return <div className="page"><Loading label="Opening the invoice…" /></div>;
  const set = (k: string, v: any) => setDraft({ ...draft, [k]: v });
  const save = async (extra: any = {}) => {
    try {
      await put(`/os/api/finance/invoices/${inv.id}`, {
        client_name: draft.client_name, amount: draft.amount, status: draft.status, issued_date: draft.issued_date,
        due_date: draft.due_date, paid_date: draft.paid_date, notes: draft.notes, ...extra,
      });
      reload(); d({ type: "financeRev" }); toast(d, "Invoice saved");
    } catch (e: any) { toast(d, e.message, true); }
  };
  const url = (p: string) => fileUrl(inv.id, p);
  const dropDoc = async (e: React.DragEvent) => {
    if (![...e.dataTransfer.types].includes("Files")) return;
    e.preventDefault();
    for (const file of [...e.dataTransfer.files]) {
      try {
        const r = await fetch(`/os/api/finance/invoices/${inv.id}/upload?name=${encodeURIComponent(file.name)}`, { method: "POST", body: file });
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? r.status);
        toast(d, `${file.name} filed on ${inv.invoice_number}`);
      } catch (err: any) { toast(d, `${file.name}: ${err.message}`, true); }
    }
    reload(); d({ type: "financeRev" });
  };
  return (
    <div className="fin-inv"
      onDragOver={(e) => { if ([...e.dataTransfer.types].includes("Files")) e.preventDefault(); }} onDrop={dropDoc}>
      <div className="page fin-inv-side">
        <PageHead chips={invState(inv)} title={inv.invoice_number ?? "Unnumbered"} help={`Made ${clock(inv.created_at)}. Last changed ${clock(inv.updated_at)}.`} />
        <Field label="Client"><input className="input" value={draft.client_name} onChange={(e) => set("client_name", e.target.value)} /></Field>
        <div className="fin-grid-pair">
          <Field label="Amount"><input className="input mono fin-in-num" inputMode="decimal" value={draft.amount} onChange={(e) => set("amount", e.target.value)} /></Field>
          <Field label="Status">
            <select className="select" value={draft.status} onChange={(e) => set("status", e.target.value)}>
              {["draft", "sent", "open", "unpaid", "overdue", "paid", "void"].map((x) => <option key={x} value={x}>{cap(x)}</option>)}
            </select></Field>
          <Field label="Issued"><input type="date" className="input mono" value={draft.issued_date ?? ""} onChange={(e) => set("issued_date", e.target.value)} /></Field>
          <Field label="Due"><input type="date" className="input mono" value={draft.due_date ?? ""} onChange={(e) => set("due_date", e.target.value)} /></Field>
          <Field label="Paid"><input type="date" className="input mono" value={draft.paid_date ?? ""} onChange={(e) => set("paid_date", e.target.value)} /></Field>
        </div>
        <Field label="Notes"><textarea className="textarea" rows={7} value={draft.notes ?? ""} onChange={(e) => set("notes", e.target.value)} /></Field>
        <div className="fin-acts">
          {inv.status !== "paid" && <Button onClick={() => save({ status: "paid", paid_date: new Date().toISOString().slice(0, 10) })}>Mark paid today</Button>}
          <Button kind="primary" onClick={() => save()} icon={<Check size={13} />}>Save</Button>
        </div>
        <Sec label="Files" />
        {inv.files.length > 0 && <div className="panel">
          {inv.files.map((f: any) => (
            <div key={f.path} className={`list-row fin-file ${preview === f.path ? "on" : ""}`}>
              <button type="button" className="fin-file-open" onClick={() => setPreview(f.path)} aria-pressed={preview === f.path}>
                <FileText size={13} aria-hidden /><span className="ellipsis">{f.path.split("/").pop()}</span>
              </button>
              <a className="icon-btn" aria-label={`Open ${f.path.split("/").pop()} on its own`} title="Open on its own" href={url(f.path)} target="_blank" rel="noreferrer"><ExternalLink size={12} /></a>
            </div>
          ))}
        </div>}
        {!inv.files.length && <EmptyLine>{`Drop a PDF anywhere on this page, or ask ${AGENT} to attach it.`}</EmptyLine>}
      </div>
      <div className="fin-inv-paper">
        {preview ? (/\.pdf$/i.test(preview) ? <div className="doc-pdf-full"><PdfView title="Invoice" src={url(preview)} /></div> : <iframe className="fin-inv-frame" title="Invoice" src={url(preview)} style={{ background: "#fff" }} />) : <Empty title="No PDF yet" />}
      </div>
    </div>
  );
}

const HOW = "In ChatGPT, export your connected accounts as accounts.csv, transactions.csv and recurring-bills.csv, then drop them here. Each import adds to what's here, and duplicates are skipped.";
/** Where an import came from, when it wasn't the usual export. */
const FROM: Record<string, string> = { "chatgpt-csv": "", seed: "the first load" };
const many = (n: number, one: string, more = `${one}s`) => `${(n ?? 0).toLocaleString("en-US")} ${n === 1 ? one : more}`;

function Import() {
  const { s, d } = useStore();
  const hist = useFin<any[]>("/os/api/finance/imports", s.financeRev);
  const [files, setFiles] = useState<{ name: string; text: string }[]>([]);
  const [preview, setPreview] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const add = async (list: FileList | File[]) => {
    const read = await Promise.all([...list].filter((f) => /\.csv$/i.test(f.name)).map(async (f) => ({ name: f.name, text: await f.text() })));
    const merged = [...files.filter((x) => !read.some((r) => r.name === x.name)), ...read];
    setFiles(merged);
    try { setPreview(await post("/os/api/finance/import?commit=0", { files: merged })); } catch (e: any) { toast(d, e.message, true); }
  };
  const empty = hist.data !== null && !hist.data.length; // (the first time, how it's done stays on the page)
  const commit = async () => {
    setBusy(true);
    try {
      const r = await post("/os/api/finance/import?commit=1", { files });
      toast(d, r.txNew ? "Imported. The history below has what came in." : "Imported. Nothing new was in those files.");
      setFiles([]); setPreview(null); hist.reload(); d({ type: "financeRev" });
    } catch (e: any) { toast(d, e.message, true); }
    setBusy(false);
  };
  return (
    <>
      <PageHead title="Import CSVs" help={!empty ? HOW : undefined} sub={empty ? HOW : undefined} />
      <label
        className={`panel fin-drop ${over ? "over" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); add(e.dataTransfer.files); }}>
        <div>
          <Upload size={20} className="muted" aria-hidden />
          <div className="fin-drop-title">Drop the 3 CSVs here</div>
          <div className="muted fin-small">or choose them</div>
        </div>
        <input type="file" accept=".csv" multiple hidden onChange={(e) => e.target.files && add(e.target.files)} />
      </label>
      {files.length > 0 && preview && (
        <div className="panel fin-preview">
          <div className="panel-head"><span className="label">Nothing is saved yet</span></div>
          <div className="panel-body fin-preview-body">
            <div><b>{many(preview.txNew, "new transaction")}</b>{preview.range?.length ? `, ${shortDay(preview.range[0])} to ${shortDay(preview.range[1])}` : ""}. {preview.txUpdated} updated, {preview.txSeen - preview.txNew - preview.txUpdated} already here, {preview.txSeen} in the files.</div>
            <div>{many(preview.accounts, "account")} ({preview.accountsNew} new) and {many(preview.bills, "repeating bill")}.</div>
            {preview.txRenamed > 0 && <div className="muted">{preview.txRenamed} of those are here under an older name (same account and amount, within 3 days), so they're skipped.</div>}
            {preview.renamedAccounts?.map((r: any) => <div key={r.from} className="muted">"{r.from}" is your "{r.to}" account under a new name, so it goes there.</div>)}
            {preview.unmatched > 0 && <div className="alert-text">{many(preview.unmatched, "transaction")} name an account that isn't in accounts.csv. They'll go under a stand-in account.</div>}
            {preview.unknown?.length > 0 && <div className="alert-text">Not recognized: {preview.unknown.join(", ")}</div>}
            <div className="fin-acts">
              <Button kind="ghost" onClick={() => { setFiles([]); setPreview(null); }}>Clear</Button>
              <Button kind="primary" disabled={busy} onClick={commit} icon={<Check size={13} />}>Import</Button>
            </div>
          </div>
        </div>
      )}
      {!!hist.data?.length && <>
        <Sec label="Import History" />
        <div className="panel">
          {hist.data.map((h) => (
            <div key={h.id} className="list-row">
              <div className="list-row-main"><span className="list-row-title">{clock(h.at)}</span>
                <span className="list-row-meta">{[many(h.accounts, "account"), many(h.bills, "bill"), FROM[h.source] ?? "another source"].filter(Boolean).join(" · ")}</span>
                {h.note && h.source !== "seed" && <span className="help">{h.note}</span>}</div>
              <span className="fin-num fin-small">{many(h.tx_new, "new transaction")}</span>
            </div>
          ))}
        </div>
      </>}
    </>
  );
}
