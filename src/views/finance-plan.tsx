// Finance → Plan: one month on one screen. The bottom line first, then what to pay next, then the buckets (needs, debt,
// tools, wants, coming in) with a Keep or Cut on the optional ones, the debts, and the goals. A family sign-in sees all of
// it and changes nothing (the server refuses the writes either way, server/people.ts).
import { Fragment, useCallback, useEffect, useState, type ReactNode } from "react";
import { Check, ChevronLeft, ChevronRight, Pencil, Plus } from "lucide-react";
import { useStore, toast } from "../lib/store";
import { api, post } from "../lib/api";
import { Button, Chip, EmptyLine, Field, FoldButton, IconButton, Loading, Menu, PageHead, Sec } from "../components/ui";
import { NeedRow } from "../components/NeedRow";
import { Dialog, useConfirm, usePrompt } from "../components/Dialog";
import { BRAND, FAMILY, OWNER } from "../lib/instance";
import { usePhone } from "../lib/viewport";

type Kind = "income" | "need" | "debt" | "want" | "tool";
const BUCKETS: { id: Kind; label: string; hint: string }[] = [
  { id: "need", label: "Needs", hint: "Roof, car, lights, phones, food" },
  { id: "debt", label: "Debt minimums", hint: "What keeps the cards current" },
  { id: "tool", label: "Business tools", hint: `What ${BRAND} runs on` },
  { id: "want", label: "Wants", hint: "Everything optional" },
];
const whole = (n: number | null | undefined) => (n === null || n === undefined ? "—" : `${n < 0 ? "−" : ""}$${Math.abs(Math.round(n)).toLocaleString("en-US")}`);
const cents = (n: number | null | undefined) => (n === null || n === undefined ? "—" : `$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const monthName = (m: string, opts: Intl.DateTimeFormatOptions = { month: "long" }) => new Date(`${m}-15T12:00:00`).toLocaleDateString("en-US", opts);
const shift = (m: string, by: number) => { const [y, mo] = m.split("-").map(Number); const d = new Date(Date.UTC(y, mo - 1 + by, 15)); return d.toISOString().slice(0, 7); };
/** A stored day (2026-12-24, or a full timestamp) the way a person says it: "Dec 24", with the year when it isn't this one. */
export function shortDay(d: string | null | undefined) {
  if (!d) return "—";
  const x = new Date(`${d.slice(0, 10)}T12:00:00`);
  if (Number.isNaN(+x)) return d;
  return x.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(x.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) });
}
function whenLabel(date: string | null, today: string) {
  if (!date) return "No date yet";
  const days = Math.round((+new Date(`${date}T12:00:00`) - +new Date(`${today}T12:00:00`)) / 86400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days < 0) return `${-days} ${days === -1 ? "day" : "days"} late`;
  return shortDay(date);
}
const FREQ_NOTE: Record<string, string> = { yearly: "Once a year", once: "One time" };

export function Plan() {
  const phone = usePhone(); // (a phone's title gives the month arrows and Add room beside it)
  const { s, d } = useStore();
  const [month, setMonth] = useState<string | null>(null);
  const [p, setP] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [bucket, setBucket] = useState<Kind>("want");
  const [edit, setEdit] = useState<any | null>(null);
  const [allPay, setAllPay] = useState(false);
  const [showPaid, setShowPaid] = useState(false);
  const ask = usePrompt();
  const load = useCallback(() => api<any>(`/os/api/finance/plan${month ? `?month=${month}` : ""}`).then((x) => { setP(x); setError(null); }).catch((e) => setError(e.message)), [month]);
  useEffect(() => { load(); }, [load, s.financeRev]);
  if (error) return <><PageHead title="Plan" /><div className="banner alert" role="alert">Couldn't load the plan.<Button size="sm" onClick={load}>Try again</Button></div></>;
  if (!p) return <><PageHead title="Plan" /><Loading label="Opening the plan…" /></>;

  const act = async (fn: () => Promise<any>) => { try { await fn(); await load(); d({ type: "financeRev" }); } catch (e: any) { toast(d, e.message, true); } };
  // A row that only exists because of an import or a card balance gets saved the first time someone touches it.
  const saved = async (r: any, patch: any = {}) => post<{ id: string }>("/os/api/finance/plan/items", { ...r, ...patch });
  const decide = (r: any, decision: "keep" | "cut") => act(() => saved(r, { decision }));
  const markPaid = (r: any, amount: number | string | null) => act(async () => {
    const id = /^(bill|acct):/.test(r.id) ? (await saved(r)).id : r.id;
    await post(`/os/api/finance/plan/items/${encodeURIComponent(id)}/paid`, { month: p.month, amount });
  });
  const save = (r: any) => act(async () => { await saved(r); setEdit(null); toast(d, "Saved"); });

  const t = p.totals;
  const green = t.left >= 0;
  const blanks = p.blanks.length;
  const toPay = p.rows.filter((r: any) => (r.kind === "need" || r.kind === "debt") && r.inMonth && r.decision !== "cut" && (r.date || r.flag || r.frequency === "once"));
  // What's late or due inside a week comes first, then anything flagged to check, then the rest of the month by date.
  const soon = p.month === p.today.slice(0, 7) ? new Date(+new Date(`${p.today}T12:00:00`) + 7 * 86400_000).toISOString().slice(0, 10) : "";
  const order = (r: any) => (r.state === "late" ? 0 : r.date && r.date <= soon ? 1 : r.flag ? 2 : r.date ? 3 : 4);
  const open = toPay.filter((r: any) => r.state !== "paid").sort((a: any, b: any) => order(a) - order(b) || (a.date ?? "9").localeCompare(b.date ?? "9"));
  const done = toPay.filter((r: any) => r.state === "paid");
  const list = allPay ? open : open.slice(0, 8);
  const inBucket = (k: Kind) => p.rows.filter((r: any) => r.kind === k).sort((a: any, b: any) => (b.perMonth ?? 0) - (a.perMonth ?? 0));
  const income = inBucket("income");
  const blank = () => ({ kind: bucket, name: "", amount: "", frequency: "monthly", due_day: "", due_date: "", who: "", note: "", match: "", times: 1 });

  // Bank data more than two weeks old: the numbers under it are behind, so it says so on the page, not behind the title.
  const behind = !p.bankThrough || +new Date(`${p.today}T12:00:00`) - +new Date(`${p.bankThrough.slice(0, 10)}T12:00:00`) > 14 * 86400_000;
  const bank = p.bankThrough ? `Bank data through ${shortDay(p.bankThrough)}.` : "No bank data yet.";
  const picked = BUCKETS.find((b) => b.id === bucket)!;
  const inside = bucket === "debt" ? [] : inBucket(bucket);

  return (
    <>
      <PageHead title={`${monthName(p.month, { month: phone ? "short" : "long" })} Plan`} sub={behind ? bank : undefined}
        help={[behind ? "" : bank, FAMILY ? "" : "What you change here stays changed through the next import."].filter(Boolean).join(" ") || undefined}
        actions={<>
          <span className="plan-months">
            <IconButton label="Last month" onClick={() => setMonth(shift(p.month, -1))} icon={<ChevronLeft size={14} />} />
            <IconButton label="Next month" onClick={() => setMonth(shift(p.month, 1))} icon={<ChevronRight size={14} />} />
          </span>
          {!FAMILY && <Button kind="primary" onClick={() => setEdit(blank())} icon={<Plus size={13} />}>Add</Button>}
        </>} />

      <div className="plan-hero">
        <div className={`plan-verdict fin-num ${green ? "" : "alert"}`}>{green ? `${whole(t.left)} left` : `Short ${whole(-t.left)}`}</div>
        <p className="plan-sentence">
          {whole(t.income)} coming in, {whole(t.out)} going out.
          {p.cutSaves > 0 && <> Cuts save {whole(p.cutSaves)} a month.</>}
          {blanks > 0 && <> <b>{blanks} {blanks === 1 ? "amount is" : "amounts are"} still blank</b>, so this will move.</>}
        </p>
        {blanks > 0 && (
          <div className="plan-blanks">
            {p.blanks.slice(0, 12).map((b: any) => {
              const row = p.rows.find((r: any) => r.id === b.id) ?? p.debts.find((r: any) => r.id === b.id);
              return FAMILY ? <span key={b.id} className="chip">{b.name}</span> : <Button key={b.id} size="sm" title={`Fill in ${b.name}`} onClick={() => row && setEdit(row)}>{b.name}</Button>;
            })}
          </div>
        )}
      </div>

      {edit && <ItemForm item={edit} whos={p.rows.map((r: any) => r.who)} onSave={save} onClose={() => setEdit(null)} />}

      <Sec label={`Pay Next · ${whole(p.stillToPay)}`} help="What's still to pay this month: late and due this week first." right={<span className="fin-small fin-num">{whole(p.cash)} in the bank</span>} />
      <div className="panel">
        {list.map((r: any) => <PayRow key={r.id} r={r} today={p.today} onPaid={markPaid} onEdit={setEdit} />)}
        {!open.length && <EmptyLine>Nothing left to pay this month.</EmptyLine>}
        {open.length > 8 && <Button kind="ghost" className="plan-more" onClick={() => setAllPay(!allPay)}>{allPay ? "Show fewer" : `Show all ${open.length}`}</Button>}
        {done.length > 0 && <div className="plan-paid"><FoldButton quiet open={showPaid} onToggle={setShowPaid} label={`${done.length} paid this month`} /></div>}
        {showPaid && done.map((r: any) => <PayRow key={r.id} r={r} today={p.today} onPaid={markPaid} onEdit={setEdit} />)}
      </div>

      <Sec label={`Going Out · ${whole(t.out)}`} help="Pick a total to see what's in it." />
      <div className="plan-tiles plan-totals">
        {BUCKETS.map((b) => (
          <button key={b.id} className={`stat plan-tile ${bucket === b.id ? "on" : ""}`} aria-pressed={bucket === b.id} title={b.hint} onClick={() => setBucket(b.id)}>
            <span className="label">{b.label}</span>
            <span className="v fin-num">{whole(t[b.id])}</span>
            {t.income > 0 && <span className="note">{Math.round((t[b.id] / t.income) * 100)}% of income</span>}
          </button>
        ))}
      </div>
      <div className="panel" role="group" aria-label={picked.label}>
        {inside.map((r: any) => <BucketRow key={r.id} r={r} onDecide={decide} onEdit={setEdit} />)}
        {!inside.length && <EmptyLine>{bucket === "debt" ? "The cards and loans are under Debt, below." : `No ${picked.label.toLowerCase()} on the plan yet.`}</EmptyLine>}
      </div>

      <Sec label={`Coming In · ${whole(t.income)}`} />
      <div className="panel">
        {income.map((r: any) => (
          <MoneyRow key={r.id} name={r.name} meta={[r.who, r.paid > 0 ? `${whole(r.paid)} in so far` : null, r.note]}
            amount={r.amount === null ? null : r.times > 1 ? `${r.times} × ${cents(r.amount)}` : cents(r.amount)}
            acts={!FAMILY && <IconButton label={`Edit ${r.name}`} onClick={() => setEdit(r)} icon={<Pencil size={12} />} />} />
        ))}
        {!income.length && <EmptyLine>No income on the plan yet.</EmptyLine>}
      </div>

      <Sec label={`Debt · ${whole(p.owed)} owed`} right={p.feesPerMonth > 0 ? <span className="alert-text fin-small">about {whole(p.feesPerMonth)} a month in interest and fees</span> : undefined} />
      <div className="panel">
        {p.debts.map((r: any) => {
          const wrong = [r.flag === "late" && "Late", r.over && "Over limit"].filter(Boolean).join(", ");
          const old = r.oldBalance || (!r.asOf && r.flag === "old");
          return (
            <NeedRow key={r.id} tone={wrong ? "alert" : r.flag === "check" || r.owed === null ? "signal" : "calm"} title={r.name}
              meta={<Words parts={[wrong && <span key="wrong" className="alert-text">{wrong}</span>, r.flag === "check" && "Check this one", old && "Old balance",
                r.date ? `Due ${shortDay(r.date)}` : "No due date", r.amount !== null ? `${cents(r.amount)} minimum` : "No minimum on file", r.note]} />}
              state={<Right amount={r.owed === null ? "Balance?" : whole(r.owed)}
                acts={!FAMILY && <IconButton label={`Edit ${r.name}`} onClick={() => setEdit({ ...r, kind: "debt", balance: r.balance })} icon={<Pencil size={12} />} />} />} />
          );
        })}
        {!p.debts.length && <EmptyLine>No debts on file.</EmptyLine>}
      </div>

      {p.goals.length > 0 && <>
        <Sec label="Goals" />
        <div className="plan-tiles plan-goals">
          {p.goals.map((g: any) => (
            <div key={g.id} className="stat row-hover">
              <div className="plan-goal-head">
                <span className="label">{g.name}{(g.note || g.kind === "earn") && <span className="help">{[g.kind === "earn" && "Paid invoices this month.", g.note].filter(Boolean).join(" ")}</span>}</span>
                {!FAMILY && g.kind === "save" && <span className="row-acts"><Button kind="ghost" size="sm" onClick={async () => {
                  const v = await ask({ title: `Update ${g.name}`, label: "How much is in it now", value: String(g.saved), yes: "Save" });
                  if (v !== null) act(() => post("/os/api/finance/plan/goals", { ...g, saved: v.replace(/[$,\s]/g, "") }));
                }}>Update</Button></span>}
              </div>
              <div className="v fin-num">{whole(g.have)}</div>
              <div className="meter"><i style={{ width: `${g.target ? Math.min(100, (g.have / g.target) * 100) : 0}%` }} /></div>
              <div className="note">of {whole(g.target)}{g.by_date ? ` by ${shortDay(g.by_date)}` : ""}{g.stretch ? `, stretch ${whole(g.stretch)}` : ""}</div>
            </div>
          ))}
        </div>
      </>}
    </>
  );
}

/** A row's quiet line: the parts it has, dots between. */
function Words({ parts }: { parts: ReactNode[] }) {
  const shown = parts.filter((x) => x !== null && x !== undefined && x !== false && x !== "");
  return <>{shown.map((x, i) => <Fragment key={i}>{i ? " · " : ""}{x}</Fragment>)}</>;
}

/** A line of money: its name, one quiet line, the amount (or "Amount?" while it's blank), its buttons. `guess`: its
 *  bucket was picked from the name and nobody has settled it, so the row says so; the words are what to do about it. */
function MoneyRow({ name, meta, amount, acts, cut, guess }: { name: string; meta: ReactNode[]; amount: ReactNode; acts?: ReactNode; cut?: boolean; guess?: string }) {
  const has = meta.some(Boolean);
  return (
    <div className={`list-row money-row ${cut ? "plan-cut" : ""}`}>
      <div className="list-row-main">
        <span className="list-row-title">{name}{guess && <> <Chip tone="quiet">Guess</Chip></>}</span>
        {has && <span className="list-row-meta"><Words parts={meta} /></span>}
        {guess && <span className="list-row-meta help">{guess}</span>}
      </div>
      {acts && <span className="row-acts">{acts}</span>}
      {amount === null ? <span className="chip signal">Amount?</span> : <span className="money-amt fin-num">{amount}</span>}
    </div>
  );
}

/** The right end of a row waiting to be paid: its buttons (when pointed at), then its amount on the list's right edge. */
const Right = ({ amount, acts }: { amount: string; acts: ReactNode }) => (
  <span className="plan-right">{acts && <span className="row-acts">{acts}</span>}<span className="money-amt fin-num">{amount}</span></span>
);

function PayRow({ r, today, onPaid, onEdit }: { r: any; today: string; onPaid: (r: any, amount: number | string | null) => void; onEdit: (r: any) => void }) {
  const ask = usePrompt();
  const paid = r.state === "paid";
  const due = !paid && (r.state === "late" || (r.date && r.date <= today));
  const some = async (whole = false) => {
    const v = await ask({ title: `${whole ? "Mark Paid" : "Part Paid"}: ${r.name}`, label: "How much was paid", placeholder: "0.00", yes: "Save" });
    if (v?.trim()) onPaid(r, v.trim());
  };
  const when = paid ? "Paid" : whenLabel(r.date, today);
  return (
    <NeedRow tone={due ? "alert" : !paid && (r.flag || r.planned === null) ? "signal" : "calm"} title={r.name}
      meta={<Words parts={[due ? <span key="due" className="alert-text">{when}</span> : when, !paid && r.flag === "check" && "Check this one",
        r.state === "part" && `${cents(r.paid)} paid so far`, (paid || r.state === "part") && r.paidBy === "bank" && "seen at the bank", r.note]} />}
      state={<Right amount={r.planned === null ? "Amount?" : cents(r.planned)} acts={!FAMILY && <>
        {r.paidBy === "marked" ? <Button size="sm" onClick={() => onPaid(r, null)}>Undo</Button>
          : !paid && <Button size="sm" onClick={() => (r.planned === null ? some(true) : onPaid(r, r.planned))} icon={<Check size={12} />}>Paid</Button>}
        <Menu label={`More for ${r.name}`} align="end" items={[
          ...(r.paidBy !== "marked" && !paid && r.planned !== null ? [{ label: "Part of it was paid", onClick: () => { some(); } }] : []),
          { label: "Edit", onClick: () => onEdit(r) },
        ]} />
      </>} />} />
  );
}

function BucketRow({ r, onDecide, onEdit }: { r: any; onDecide: (r: any, decision: "keep" | "cut") => void; onEdit: (r: any) => void }) {
  const cut = r.decision === "cut";
  const optional = r.kind === "want" || r.kind === "tool";
  return (
    <MoneyRow cut={cut} name={r.name} guess={r.guess ? `This bucket was guessed from the name.${FAMILY ? "" : " Edit it to pick the right one, then save."}` : undefined}
      meta={[cut && "Cut", r.flag === "check" && "Check this one", r.count > 1 && `${r.count} separate charges, check for a double`,
        r.frequency === "yearly" && r.due_date ? `Once a year, ${shortDay(r.due_date)}` : FREQ_NOTE[r.frequency], r.note, r.account]}
      amount={r.amount === null ? null : <>{cents(r.frequency === "yearly" ? r.amount : r.amount * (r.times || 1))}{r.frequency === "yearly" ? " a year" : ""}</>}
      acts={!FAMILY && <>
        {optional && <Button size="sm" onClick={() => onDecide(r, cut ? "keep" : "cut")}>{cut ? "Keep it" : "Cut"}</Button>}
        <IconButton label={`Edit ${r.name}`} onClick={() => onEdit(r)} icon={<Pencil size={12} />} />
      </>} />
  );
}

function ItemForm({ item, whos, onSave, onClose }: { item: any; whos: unknown[]; onSave: (r: any) => void; onClose: () => void }) {
  // whose it is: offered the owner, anyone already named on the plan, both, the business; any other name can be typed
  const people = [...new Set([OWNER, ...whos.filter((w): w is string => typeof w === "string" && !!w.trim()), "Both", BRAND])];
  const [f, setF] = useState<any>({ ...item, amount: item.amount ?? "", due_day: item.due_day ?? "", due_date: item.due_date ?? "", who: item.who ?? "", note: item.note ?? "", balance: item.balance ?? "" });
  const set = (k: string, v: any) => setF({ ...f, [k]: v });
  const confirm = useConfirm();
  const takeOff = async () => {
    if (await confirm({ title: `Take ${f.name || "this"} off the plan?`, body: "It stops counting in this plan's totals and its Pay Next line goes. What's already been paid stays in the bank data.", yes: "Take it off", danger: true })) onSave({ ...f, active: 0 });
  };
  return (
    <Dialog title={item.name || "Add to the Plan"} onClose={onClose} keepOnOutside bodyClassName="plan-form"
      footer={<>
        {item.id && !/^(bill|acct):/.test(item.id) && <Button kind="ghost" danger className="plan-take-off" onClick={takeOff}>Take off the plan</Button>}
        <Button kind="ghost" onClick={onClose}>Cancel</Button>
        <Button kind="primary" disabled={!f.name} onClick={() => onSave(f)} icon={<Check size={13} />}>Save</Button>
      </>}>
      <Field label="Name"><input className="input" value={f.name} onChange={(e) => set("name", e.target.value)} /></Field>
      <Field label="Bucket">
        <select className="select" value={f.kind} onChange={(e) => set("kind", e.target.value)}>
          <option value="income">Coming in</option><option value="need">Need</option><option value="debt">Debt minimum</option><option value="tool">Business tool</option><option value="want">Want</option>
        </select></Field>
      <Field label="Amount"><input className="input mono fin-in-num" inputMode="decimal" placeholder="Blank if unknown" value={f.amount} onChange={(e) => set("amount", e.target.value)} /></Field>
      <Field label="How often">
        <select className="select" value={f.frequency === "monthly" && f.times === 2 ? "twice" : f.frequency} onChange={(e) => setF({ ...f, frequency: e.target.value === "twice" ? "monthly" : e.target.value, times: e.target.value === "twice" ? 2 : 1 })}>
          <option value="monthly">Every month</option><option value="twice">Twice a month</option><option value="yearly">Once a year</option><option value="once">One time</option>
        </select></Field>
      {f.frequency === "monthly"
        ? <Field label="Day of the month"><input className="input mono" inputMode="numeric" value={f.due_day} onChange={(e) => set("due_day", e.target.value)} /></Field>
        : <Field label="Date"><input className="input mono" type="date" value={f.due_date} onChange={(e) => set("due_date", e.target.value)} /></Field>}
      <Field label="Whose">
        <input className="input" list="plan-whose" placeholder="Pick or type a name" value={f.who} onChange={(e) => set("who", e.target.value)} />
        <datalist id="plan-whose">{people.map((w) => <option key={w} value={w} />)}</datalist></Field>
      {f.kind === "debt" && !f.account_id && <Field label="Balance owed"><input className="input mono fin-in-num" inputMode="decimal" value={f.balance} onChange={(e) => set("balance", e.target.value)} /></Field>}
      <Field label="Note" className="plan-wide"><input className="input" value={f.note} onChange={(e) => set("note", e.target.value)} /></Field>
    </Dialog>
  );
}
