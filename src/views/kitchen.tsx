// Family → Kitchen (the Kitchen switch at the top of Family; server/kitchen.ts, src/lib/kitchen.ts, docs/FAMILY-KITCHEN.md):
// tonight's dinner and Quick dinner first, then the fridge clean-out when it's due, the week, the shopping list, what's
// in the house, the budget and the dishes. Built for a phone first: Kira uses it there.
// Nothing on this page is made or changed by an agent. The week's first draft is plain rules on the server; anything a
// person sets is locked and says whose pick it is. The owner and a family sign-in see and do the same, apart from
// loading dishes from a file (the owner's). On a family copy (Kira OS, server/kitchen-copy.ts) it's the same page, with
// where it came from and what's on its way above it, "you" being the copy's family member, and no Load from a file.
import { useMemo, useRef, useState, type ReactNode } from "react";
import { Check, Flame, Pencil, Plus, Store, Trash2, Undo2, Upload, X, Zap } from "lucide-react";
import { useStore, toast } from "../lib/store";
import { ME, OWNER } from "../lib/instance";
import { Button, Empty, EmptyLine, Field, IconButton, LinkButton, Loading, Menu, Sec } from "../components/ui";
import { openMenu, type MenuItem } from "../components/ContextMenu";
import { useConfirm } from "../components/Dialog";
import { addDays, dayLabel } from "../lib/family";
import { METHODS, FILL_ORDER, FILLS, fillIs, fillOf, PLACES, QUICK_METHODS, SHOP_WHY, UNREADABLE, available, dinnerWords, leftShown, money, stands, type Action, type Dinner, type Dish, type KitchenView, type ListItem, type Method, type Night, type Stamp, type WeekView } from "../lib/kitchen";
import { kitchenDo, kitchenImport, useKitchen } from "../lib/kitchen-data";
import { House, PutAway, UseSoon, dateWords } from "./kitchen-house";
import { DrawnKitchen } from "./kitchen-places";
import "./kitchen.css";

// (kitchen-data's requests fail only in plain words: Kitchen's own refusals, or one line of their own)
const errText = (e: unknown) => (e instanceof Error ? e.message : "Couldn't reach the OS just now. Try again in a moment.");
const cap = (n: string) => n.charAt(0).toUpperCase() + n.slice(1);
// who "you" are on this page, and the owner's name: this OS's own, or on a family copy the names that came with it
let me: { role: string; name: string } = { role: ME.role, name: ME.name };
let ownerName = OWNER;
const sides = (v: KitchenView) => { if (v.copy) { me = { role: "family", name: v.copy.person }; ownerName = v.copy.owner || "the owner"; } };
/** "you", the owner's name, or the family member's. */
const whoWords = (s: Pick<Stamp, "by" | "role">) => (s.role === me.role && (s.role === "owner" || s.by === me.name) ? "you" : s.role === "owner" ? ownerName : cap(s.by));
const dishName = (v: KitchenView, id: string) => v.dishes.find((d) => d.id === id)?.name ?? "A dish that was taken off";
/** Whose pick a night is, in words: "Your pick", "Picked by Alex". */
const pickWords = (s: Pick<Stamp, "by" | "role">) => (whoWords(s) === "you" ? "Your pick" : `Picked by ${whoWords(s)}`);
/** Tonight's dinner by name, for its plate in the drawn kitchen: "" when nothing is picked, or it isn't cooked at home. */
const tonightName = (v: KitchenView) => { const t = v.tonight, c = t.cooked; return c ? (c.words ?? dishName(v, c.dish ?? "")) : t.dinner?.kind === "dish" || t.dinner?.kind === "words" ? dinnerWords(v, t.dinner) : ""; };
/** Is this a phone-width screen (the clean-out starts folded there). */
const narrow = () => { try { return window.matchMedia("(max-width: 700px)").matches; } catch { return false; } };

/** Run one change, say how it went in a toast. */
function useAct() {
  const { d } = useStore();
  const [busy, setBusy] = useState(false);
  const run = async (a: Action, done?: string) => {
    setBusy(true);
    // (one that came back after demo mode was switched says nothing: it's another screen now)
    try { const r = await kitchenDo(a); if (r.gone) return false; const msg = r.note ?? done; if (msg) toast(d, msg); return true; }
    catch (e) { toast(d, errText(e), true); return false; }
    finally { setBusy(false); }
  };
  return { busy, run };
}

export function KitchenMain() {
  const { data: v, error, reload } = useKitchen();
  // the one error put in plain words is the kitchen that can't be opened; anything else is said the same plain way
  if (!v) return error ? <Empty title="Kitchen" action={<Button onClick={() => void reload()}>Try again</Button>}>{error === UNREADABLE ? UNREADABLE : "Kitchen couldn't be opened just now."}</Empty> : <Loading label="Opening the kitchen…" />;
  sides(v);
  // the evening before shopping, the trip is next week's: this week (all but tonight gone by) folds away
  const nextTrip = !!v.week && !!v.next && v.shop?.week === v.next.id;
  const jump = (id: string) => { try { document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" }); } catch { /* no scrolling here */ } };
  return (
    <div className="kit">
      {v.copy && <CopyLine c={v.copy} />}
      {/* on a phone: a jump row to each part, and Use soon first (Neon 7, the lead's order: use soon, tonight and the
          week, the list, the house) */}
      <nav className="kit-jump" aria-label="Kitchen parts">
        {[["kit-week", "Week"], ["kit-list", "List"], ["kit-house", "House"], ["kit-budget", "Budget"], ["kit-dishes", "Dishes"]].map(([id, label]) => <Button key={id} kind="ghost" size="sm" onClick={() => jump(id)}>{label}</Button>)}
      </nav>
      {/* (a tap opens the thing's place and brings it into view: kitchen-house.tsx) */}
      <UseSoon v={v} className="kit-soon-top panel" />
      <div className="kit-cols">
        <div className="kit-col">
          <DrawnKitchen v={v} dinner={tonightName(v)} />
        </div>
        <div className="kit-col">
          <Tonight v={v} />
          {v.cleanout?.due && <Cleanout key={v.cleanout.week} v={v} />}
        </div>
      </div>
      <div className="kit-cols">
        <div className="kit-col">
          {v.week && <WeekCard key={`w${v.week.start}${nextTrip}`} v={v} w={v.week} title="This Week" open={!nextTrip} order={nextTrip ? 5 : 4} />}
          {v.next && <WeekCard key={`n${v.next.start}`} v={v} w={v.next} title={v.week ? "Next Week" : "Your First Week"} open={!v.week || v.shop?.week === v.next.id} order={nextTrip || !v.week ? 4 : 5} />}
          <House v={v} />
        </div>
        <div className="kit-col">
          <ShoppingList v={v} />
        </div>
      </div>
      <BudgetCard v={v} />
      <Dishes v={v} />
    </div>
  );
}

// ── a family copy: where it came from, and what's on its way ──
const ago = (iso: string) => { const m = Math.round((Date.now() - Date.parse(iso)) / 60_000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
// a refusal closed here stays closed in this browser (it goes by itself after an hour, or once the same thing is saved)
const SHUT = "bwos.kitchen.closed";
const shutNow = (): string[] => { try { const x = JSON.parse(localStorage.getItem(SHUT) ?? "[]"); return Array.isArray(x) ? x.filter((i) => typeof i === "string").slice(-50) : []; } catch { return []; } };
function CopyLine({ c }: { c: NonNullable<KitchenView["copy"]> }) {
  const o = c.owner || "the owner", theirs = o === "the owner" ? "the owner's" : `${o}'s`;
  const [shut, setShut] = useState(shutNow);
  const close = (id: string) => { const next = [...shut, id].slice(-50); setShut(next); try { localStorage.setItem(SHUT, JSON.stringify(next)); } catch { /* this browser only */ } };
  const way = c.pending ? ` ${c.pending === 1 ? "1 change is" : `${c.pending} changes are`} on the way to ${theirs} OS.` : "";
  return (
    <div className="kit-copy">
      {c.stale
        ? <div className="banner">Catching up with {theirs} OS. This is the kitchen as it was {ago(c.at)}. Changes you make still show here, and go over once it's back.{way}</div>
        : <div className="muted kit-small">From {theirs} OS, {ago(c.at)}.{way}</div>}
      {c.refused.filter((r) => !shut.includes(r.id)).map((r) => (
        <div key={r.id} className="banner alert" role="status">
          <span className="kit-grow">{r.what} didn't go through on {theirs} OS. {r.why}</span>
          <IconButton label="Close this line" title="Close" icon={<X size={14} />} onClick={() => close(r.id)} />
        </div>
      ))}
    </div>
  );
}

// ── tonight and Quick dinner ───────────────────────────
function Tonight({ v }: { v: KitchenView }) {
  const t = v.tonight;
  const { busy, run } = useAct();
  const [other, setOther] = useState<string | null>(null);
  const [save, setSave] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [changing, setChanging] = useState(false);
  const planned = t.dinner?.kind === "dish" ? t.dinner.dish : null;
  const dish = planned ? v.dishes.find((d) => d.id === planned) : undefined;
  const cooked = t.cooked;
  const canCook = !cooked && (t.dinner?.kind === "dish" || t.dinner?.kind === "words");
  return (
    <section id="kit-tonight" className="kit-card kit-tonight kit-o1" aria-label="Tonight">
      <Sec label="Tonight" />
      <div className="panel panel-body kit-stack">
      <div className="kit-tonight-main">
        <div className="kit-dinner">{cooked ? (cooked.words ?? dishName(v, cooked.dish ?? "")) : dinnerWords(v, t.dinner)}</div>
        {!cooked && (t.dinner || dish) && <div className="muted kit-small">{[t.locked && t.set ? pickWords(t.set) : t.dinner ? "Suggested" : "", dish?.cook && `${dish.cook} usually makes it`, dish?.methods.map((m) => METHODS[m]).join(", ")].filter(Boolean).join(" · ")}</div>}
        {!v.dishes.some((d) => !d.retired) && !cooked && <div className="muted kit-small">No dishes yet. Add the dinners you make under Dishes, and the week fills in from them.</div>}
        {cooked && <div className="kit-done"><Check size={14} /> {cooked.words && t.dinner?.kind === "dish" ? "Made something else" : "Cooked"}, marked by {whoWords(cooked)}</div>}
      </div>
      {changing ? <NightEditor v={v} n={t} onDone={() => setChanging(false)} /> : other !== null ? (
        <form className="kit-row" onSubmit={async (e) => { e.preventDefault(); if (await run({ kind: "day.cooked", day: v.today, other, save }, "Saved")) { setOther(null); setSave(false); } }}>
          <input className="input" autoFocus maxLength={80} placeholder="What did you make?" value={other} onChange={(e) => setOther(e.target.value)} aria-label="What you made instead" />
          <label className="kit-check"><input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} /> Save it as a dish</label>
          <Button kind="ghost" onClick={() => setOther(null)}>Cancel</Button>
          <Button type="submit" kind="primary" disabled={busy || !other.trim()}>Save</Button>
        </form>
      ) : (
        <div className="kit-btns">
          {/* (for the dinner and the recipe shown: either changed since, nothing is used up) */}
          {canCook && <Button kind="primary" disabled={busy} icon={<Check size={14} />} onClick={() => run({ kind: "day.cooked", day: v.today, saw: t.dinner, ...(dish ? { rev: dish.rev } : {}) }, "Marked as cooked")}>Cooked it</Button>}
          {!cooked && <Button pressed={quickOpen} disabled={busy} icon={<Zap size={14} />} onClick={() => setQuickOpen(!quickOpen)}>Quick dinner</Button>}
          {!cooked && <Menu label="More for tonight" disabled={busy} items={[
            { label: "Change tonight", icon: <Pencil size={14} />, onClick: () => setChanging(true) },
            { label: "Made something else", icon: <Check size={14} />, onClick: () => setOther("") },
          ]} />}
          {cooked && <Button kind="ghost" disabled={busy} icon={<Undo2 size={14} />} onClick={() => run({ kind: "day.uncook", day: v.today, saw: cooked.id ?? cooked.at }, "Unmarked")}>Undo</Button>}
        </div>
      )}
      {quickOpen && !cooked && <QuickPanel v={v} onDone={() => setQuickOpen(false)} />}
      </div>
    </section>
  );
}

function QuickPanel({ v, onDone }: { v: KitchenView; onDone: () => void }) {
  const { busy, run } = useAct();
  // (the same rule as the plan's: something in the house that stands for it and is still good)
  const has = (name: string) => v.house.some((h) => h.kind !== "leftover" && available(h, v.today) && stands(v.same, name, h.name));
  const picks = v.quick.map((id) => v.dishes.find((d) => d.id === id)).filter(Boolean) as Dish[];
  return (
    <div className="kit-quickpanel">
      {!picks.length && <div className="muted kit-small">No dishes for the air fryer, griddle or grill yet. Add one under Dishes and mark how it's cooked.</div>}
      {picks.map((d) => {
        const need = d.ingredients.filter((i) => !i.staple);
        const got = need.filter((i) => has(i.name)).length;
        return (
          <div key={d.id} className="list-row flush">
            <div className="list-row-main"><span className="list-row-title">{d.name}</span><span className="list-row-meta">{d.methods.filter((m) => QUICK_METHODS.includes(m)).map((m) => METHODS[m]).join(", ")}{need.length ? ` · ${got === need.length ? "everything's in the house" : `${got} of ${need.length} in the house`}` : ""}</span></div>
            <Button size="sm" disabled={busy} onClick={async () => { if (await run({ kind: "quick.pick", dish: d.id, day: v.today })) onDone(); }}>Make this tonight</Button>
          </div>
        );
      })}
    </div>
  );
}

// ── the fridge clean-out ───────────────────────────────
function Cleanout({ v }: { v: KitchenView }) {
  const c = v.cleanout!;
  const { busy, run } = useAct();
  // on a phone it starts folded to one line, so the week and the list stay near the top
  const [open, setOpen] = useState(() => !narrow());
  const left = c.items.length;
  return (
    <section className="kit-card kit-clean kit-o2" aria-label="Fridge clean-out">
      <Sec label={left ? `Fridge Clean-Out · ${left}` : "Fridge Clean-Out"} open={open} onToggle={setOpen}
        right={open ? <Button size="sm" disabled={busy} onClick={() => run({ kind: "cleanout.done", week: c.week })}>Done with the clean-out</Button> : undefined} />
      <div className="panel">
        <div className="kit-line-note">{left ? `Before shopping on ${dayLabel(c.day)}: ${open ? "still have these?" : `${left} ${left === 1 ? "thing" : "things"} to check.`}` : open ? "Nothing left to check." : "Everything's checked. Open it to mark the clean-out done."}</div>
        {open && c.items.map((h) => {
          // (each answer names the thing as this card showed it: one changed since is refused)
          const say = (answer: "good" | "used" | "tossed") => void run({ kind: "cleanout", week: c.week, id: h.id, rev: h.rev, answer });
          const items: MenuItem[] = [
            ...(h.how === "level" ? [...FILL_ORDER.map((l) => ({ label: FILLS[l], on: fillOf(h) === l, disabled: busy, onClick: () => void run({ kind: "cleanout", week: c.week, id: h.id, rev: h.rev, answer: "level", ...fillIs(l) }) })), "sep" as const] : []),
            { label: "Used up", icon: <Check size={14} />, disabled: busy, onClick: () => say("used") },
            { label: "Tossed", icon: <Trash2 size={14} />, danger: true, disabled: busy, onClick: () => say("tossed") },
          ];
          return (
            <div key={h.id} className="list-row kit-clean-line" onContextMenu={(e) => openMenu(e, items)}>
              <div className="list-row-main">
                <span className="list-row-title">{h.name}</span>
                <span className={`list-row-meta ${h.useBy && h.useBy < v.today ? "kit-late" : ""}`}>{[h.kind === "leftover" ? "Leftovers" : `${PLACES[h.place]}`, h.how === "level" ? FILLS[fillOf(h)].toLowerCase() : "", h.kind === "leftover" ? "" : `in since ${dayLabel(h.since)}`, dateWords(h, v.today)].filter(Boolean).join(" · ")}</span>
              </div>
              <Button size="sm" disabled={busy} onClick={() => say("good")}>{h.how === "level" ? "Same as before" : "Still good"}</Button>
              <Menu label={h.how === "level" ? `How full, used up or tossed: ${h.name}` : `Used up or tossed: ${h.name}`} size="sm" kind="ghost" align="end" items={items} />
            </div>
          );
        })}
      </div>
    </section>
  );
}

// ── the week ───────────────────────────────────────────
function WeekCard({ v, w, title, open: startOpen, order }: { v: KitchenView; w: WeekView; title: string; open: boolean; order: number }) {
  const { busy, run } = useAct();
  const [open, setOpen] = useState(startOpen);
  const [editing, setEditing] = useState<string | null>(null);
  const empties = w.nights.filter((n) => n.day >= v.today && !n.dinner && !n.cooked).length;
  const mayPick = !w.trip && (w.start >= v.today || v.week?.start !== w.start);
  const anyDish = v.dishes.some((d) => !d.retired);
  return (
    // (the week shown first is where the jump row's Week goes: Neon, round two)
    <section id={order === 4 ? "kit-week" : undefined} className={`kit-card kit-o${order}`} aria-label={title}>
      <Sec label={title} open={open} onToggle={setOpen}
        right={open && empties > 0 && anyDish ? <Button size="sm" disabled={busy} title="Only empty nights. Nothing anyone set changes." onClick={() => run({ kind: "fill", week: w.id })}>Fill the empty days</Button> : !open ? <span className="muted kit-small">{dayLabel(w.start)} to {dayLabel(w.end)}</span> : undefined} />
      {open && (
        <div className="panel">
          <div className="list-row kit-shopday">
            <div className="list-row-main"><span className="list-row-title">Shopping {dayLabel(w.start)}{w.trip ? ", done" : ""}</span>
              {!w.trip && <span className="list-row-meta">{w.picked ? `Picked by ${whoWords(w.picked)}` : SHOP_WHY[w.why]}</span>}</div>
            {mayPick && <Menu text="Change" kind="ghost" size="sm" align="end" label="Pick another shopping day" disabled={busy} items={shopDays(v, w).map((d) => ({ label: dayLabel(d), on: d === w.start, onClick: () => void run({ kind: "shop.pick", week: w.id, day: d }) }))} />}
          </div>
          {w.nights.map((n) => editing === n.day
            ? <div key={n.day} className="kit-inline"><NightEditor v={v} n={n} onDone={() => setEditing(null)} /></div>
            : <NightRow key={n.day} v={v} n={n} onEdit={() => setEditing(n.day)} />)}
          {!w.drafted && <div className="kit-line-note">The first plan for these nights is made two days before shopping. Anything you set before then stays.</div>}
        </div>
      )}
    </section>
  );
}

function NightRow({ v, n, onEdit }: { v: KitchenView; n: Night; onEdit: () => void }) {
  const past = n.day < v.today;
  const what = n.cooked ? (n.cooked.words ?? dishName(v, n.cooked.dish ?? "")) : dinnerWords(v, n.dinner);
  const note = n.cooked ? (n.cooked.words && n.dinner?.kind === "dish" ? "Made something else" : "Cooked")
    : n.locked && n.set ? pickWords(n.set) : ""; // (a night with nothing said is the plan's own suggestion: its tooltip says so)
  return (
    <button className={`list-row kit-night ${n.day === v.today ? "today" : ""} ${past ? "past" : ""} ${n.dinner || n.cooked ? "" : "is-empty"}`} onClick={onEdit} disabled={!!n.cooked} title={n.cooked ? "Already marked" : n.dinner && !note ? "Suggested. Click to change this night." : "Change this night"}>
      <span className="kit-night-day">{dayLabel(n.day)}</span>
      <span className="kit-night-what">{what}</span>
      <span className="kit-night-note">{n.cooked && <Check size={12} />} {note}</span>
    </button>
  );
}

function NightEditor({ v, n, onDone }: { v: KitchenView; n: Night; onDone: () => void }) {
  const { busy, run } = useAct();
  const active = useMemo(() => v.dishes.filter((d) => !d.retired), [v.dishes]);
  const start = n.dinner?.kind === "dish" ? `dish:${n.dinner.dish}` : n.dinner?.kind ?? "";
  const [pick, setPick] = useState(start);
  const [words, setWords] = useState(n.dinner?.kind === "words" ? n.dinner.text : "");
  const dinner = (): Dinner | null => pick.startsWith("dish:") ? { kind: "dish", dish: pick.slice(5) } : pick === "words" ? { kind: "words", text: words } : pick === "leftovers" || pick === "out" ? { kind: pick } : null;
  const save = async () => { if (await run({ kind: "day.set", day: n.day, dinner: dinner() }, "Saved")) onDone(); };
  return (
    <div className="kit-form" role="group" aria-label={`Dinner on ${dayLabel(n.day, true)}`}>
      <div className="kit-head"><b>{dayLabel(n.day, true)}</b><IconButton label="Close" icon={<X size={14} />} onClick={onDone} /></div>
      <select className="select" value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Dinner">
        <option value="">Nothing planned yet</option>
        <optgroup label="Dishes">{active.map((d) => <option key={d.id} value={`dish:${d.id}`}>{d.name}</option>)}</optgroup>
        <option value="leftovers">Leftovers</option>
        <option value="out">Eating out</option>
        <option value="words">Something else…</option>
      </select>
      {pick === "words" && <input className="input" maxLength={80} placeholder="What's for dinner?" value={words} onChange={(e) => setWords(e.target.value)} autoFocus />}
      <div className="kit-btns">
        <Button kind="ghost" onClick={onDone}>Cancel</Button>
        <Button kind="primary" disabled={busy || (pick === "words" && !words.trim())} onClick={save}>Save</Button>
        <span className="muted kit-small">{pick ? "Saved as your pick. The plan won't replace it." : ""}</span>
      </div>
    </div>
  );
}

function shopDays(v: KitchenView, w: WeekView) {
  // the days this week's shopping day can move to: after the last shopping day, from today, before the next one, within
  // ten days of the suggestion (the server checks the same)
  const prev = w === v.next ? v.week?.start ?? null : null;
  const nextStart = w === v.week ? v.next?.start ?? null : null;
  let first = addDays(w.start, -3) > v.today ? addDays(w.start, -3) : v.today;
  if (prev && first <= prev) first = addDays(prev, 1);
  return Array.from({ length: 9 }, (_, i) => addDays(first, i)).filter((d) => (!nextStart || d < nextStart) && d <= addDays(w.start, 10));
}

// ── the shopping list ──────────────────────────────────
function ShoppingList({ v }: { v: KitchenView }) {
  const sh = v.shop;
  const { busy, run } = useAct();
  const [adding, setAdding] = useState(false);
  // the week (its own name) Trip done was opened for, and the list as it showed then (its token): a list that's changed
  // since is refused
  const [closing, setClosing] = useState<{ week: string; token: string } | null>(null);
  const [paid, setPaid] = useState("");
  if (!sh) return null;
  const groups = new Map<string, ListItem[]>();
  for (const it of sh.items) { const k = it.store || "Any store"; groups.set(k, [...(groups.get(k) ?? []), it]); }
  const left = sh.items.filter((i) => !i.checked && !i.have).length;
  const haveIt = sh.items.filter((i) => i.have).length;
  const last = v.lastTrip && v.lastTrip.week !== sh.week ? v.lastTrip : null;
  return (
    <section id="kit-list" className="kit-card kit-o3" aria-label="Shopping list">
      <Sec label="Shopping List" help={`It fills in from the week's dinners, minus what's in the house.${haveIt > 0 ? " What the house already has isn't counted in the total." : ""}`}
        right={<>
          <Button size="sm" onClick={() => setAdding(true)}>Add an item</Button>
          {sh.items.length > 0 && closing?.week !== sh.week && sh.day <= addDays(v.today, 1) && <Button size="sm" disabled={busy} icon={<Check size={14} />} onClick={() => setClosing({ week: sh.week, token: sh.token })}>Trip done</Button>}
        </>} />
      <div className="panel">
      <div className="kit-line-note">{dayLabel(sh.day)}{sh.items.length > 0 && <> · {left ? `${left} to get` : "everything's checked off"} · <span className="kit-total">about {money(sh.total)}</span>{sh.wic > 0 && <> without {sh.wic === 1 ? "1 WIC item" : `${sh.wic} WIC items`}</>}</>}</div>
      {adding && <div className="kit-inline"><AddItem v={v} week={sh.week} onDone={() => setAdding(false)} /></div>}
      {!sh.items.length && <EmptyLine>Nothing on it yet. It fills in from the week's dinners, minus what's in the house.</EmptyLine>}
      {[...groups.entries()].map(([store, items]) => (
        <div key={store} className="kit-store">
          {(groups.size > 1 || store !== "Any store") && <div className="kit-store-name">{store}</div>}
          {items.map((it) => <ListRow key={`${sh.week}:${it.key}`} v={v} it={it} week={sh.week} />)}
        </div>
      ))}
      {closing?.week === sh.week && (
        <form className="kit-row kit-inline" onSubmit={async (e) => { e.preventDefault(); if (await run({ kind: "trip.done", week: closing.week, paid: paid || null, list: closing.token })) { setClosing(null); setPaid(""); } }}>
          <span className="kit-small">What you paid, if you have it:</span>
          <input className="input kit-money" inputMode="decimal" placeholder="$" value={paid} onChange={(e) => setPaid(e.target.value)} aria-label="What you paid (optional)" />
          <Button type="submit" kind="primary" disabled={busy}>Close the trip</Button>
          <Button kind="ghost" onClick={() => setClosing(null)}>Not yet</Button>
          {sh.wic > 0 && <span className="muted kit-small kit-block">Leave out what WIC paid for.</span>}
        </form>
      )}
      {last && <LastTrip key={last.week} week={last.week} day={last.day} paid={last.trip.paid} rough={last.trip.rough} />}
      {/* (a trip done in the last three days that has things on it: an older one isn't asked about) */}
      {last && !last.trip.stowed && last.trip.items.length > 0 && Date.now() - Date.parse(last.trip.done) < 3 * 86_400_000 && <PutAway key={`put${last.week}`} v={v} />}
      </div>
    </section>
  );
}

function ListRow({ v, it, week }: { v: KitchenView; it: ListItem; week: string }) {
  const { busy, run } = useAct();
  const [moving, setMoving] = useState(false);
  const [store, setStore] = useState(""); // (set to the item's store as it is each time the form is opened)
  const at = (p: keyof typeof PLACE_AT) => PLACE_AT[p];
  const sub = it.have ? `${cap(at(it.have.place))}: ${it.have.what}${it.dishes.length ? ` · for ${it.dishes.join(", ")}` : ""}`
    : it.part ? `${cap(at(it.part.place))}: ${it.part.what}, enough for ${it.part.covers} of ${it.part.of} dinners`
    : it.might ? `Might have it: ${it.might.name}`
    : it.from === "staple" ? "Staple, running low" : it.from === "house" ? "Running low at home" : it.dishes.length ? `For ${it.dishes.join(", ")}${it.anyway ? " · buying it anyway" : ""}` : it.from === "own" ? "Added to the list" : "";
  // a tick: as the row showed it (its price and WIC mark), and a "running low at home" row names its house thing and
  // the version shown (an old tick never uses up a replacement)
  // (an untick names the tick it takes back)
  const tick = (done: boolean) => run({ kind: "list.check", week, key: it.key, done, ...(done ? { price: it.price, wic: it.wic } : { tick: it.tick }), ...(done && it.from === "house" ? { item: it.id, rev: it.rev } : {}) });
  const name = <><span className="kit-item-name">{it.name}</span>{it.amount && <span className="kit-amount"> · {it.amount}</span>}</>;
  const items: MenuItem[] = it.checked ? [] : it.have ? [{ label: "Buy anyway", icon: <Plus size={14} />, disabled: busy, onClick: () => void run({ kind: "list.anyway", week, key: it.key, on: true }) }] : [
    { label: "Another store", icon: <Store size={14} />, onClick: () => { setStore(it.store); setMoving(true); } },
    { label: it.wic ? "Not WIC" : "Paid with WIC", note: it.wic ? undefined : "Not counted in the total", disabled: busy, onClick: () => void run({ kind: "list.wic", week, key: it.key, wic: !it.wic }) },
    ...(it.anyway ? [{ label: "We have it", disabled: busy, onClick: () => void run({ kind: "list.anyway", week, key: it.key, on: false }) }] : []),
    ...(it.from === "dishes" && !it.anyway ? [{ label: "Already have it", disabled: busy, onClick: () => void run({ kind: "list.have", week, key: it.key }) }] : []),
    ...(it.from === "own" ? ["sep" as const, { label: "Take it off", icon: <X size={14} />, danger: true, disabled: busy, onClick: () => void run({ kind: "list.remove", week, id: it.id! }) }] : []),
  ];
  return (
    <div className={`kit-item ${it.checked ? "got" : ""} ${it.have ? "have" : ""}`}>
      <div className="list-row" onContextMenu={items.length ? (e) => openMenu(e, items) : undefined}>
        {/* what the house has is no row to tick: it says so, and Buy anyway is in its menu */}
        {it.have ? (
          <div className="kit-item-main">
            <Check size={16} className="kit-have-mark" aria-hidden="true" />
            <span className="kit-grow">{name}<span className="muted kit-small kit-block">{sub}</span></span>
            <span className="kit-mark kit-tag kit-have" title="The house has it: not counted in the total">Have it</span>
          </div>
        ) : (
          <label className="kit-item-main">
            <input type="checkbox" checked={!!it.checked} disabled={busy} onChange={(e) => tick(e.target.checked)} />
            <span className="kit-grow">{name}<span className="muted kit-small kit-block">{sub}</span></span>
            {/* (a WIC item isn't counted, so no price: the word says why; the price is back once the mark is off) */}
            {it.wic ? <span className="kit-mark kit-tag" title="Paid with WIC, not counted in the total">WIC</span> : it.price !== null && <span className="kit-price">{money(it.price)}</span>}
          </label>
        )}
        {items.length > 0 && <div className="row-acts"><Menu className="kit-more" label={`More for ${it.name}`} size="sm" kind="ghost" align="end" items={items} /></div>}
      </div>
      {it.might && !it.checked && <div className="kit-might"><Button size="sm" disabled={busy} onClick={() => run({ kind: "list.same", week, key: it.key, item: it.might!.id, saw: it.might!.name })}>Yes, we have it</Button></div>}
      {moving && (
        <form className="kit-row kit-inline" onSubmit={async (e) => { e.preventDefault(); if (await run({ kind: "list.move", week, key: it.key, store })) setMoving(false); }}>
          <input className="input" autoFocus list="kit-stores" maxLength={40} placeholder="Which store?" value={store} onChange={(e) => setStore(e.target.value)} aria-label="Store" />
          <StoreList v={v} />
          <Button kind="ghost" onClick={() => setMoving(false)}>Cancel</Button>
          <Button type="submit" disabled={busy}>Move</Button>
        </form>
      )}
    </div>
  );
}
/** Where something is, inside a line: "in the fridge", … and for the other place "at home" (Neon 3). */
const PLACE_AT = { fridge: "in the fridge", freezer: "in the freezer", pantry: "in the pantry", other: "at home" } as const;
const StoreList = ({ v }: { v: KitchenView }) => <datalist id="kit-stores">{v.shop?.stores.map((s) => <option key={s} value={s} />)}</datalist>;

function AddItem({ v, week, onDone }: { v: KitchenView; week: string; onDone: () => void }) {
  const { busy, run } = useAct();
  const [name, setName] = useState(""), [amount, setAmount] = useState(""), [store, setStore] = useState(""), [price, setPrice] = useState("");
  const [wic, setWic] = useState(false);
  return (
    <form className="kit-form" onSubmit={async (e) => { e.preventDefault(); if (await run({ kind: "list.add", week, name, amount, store, price: price || null, ...(wic ? { wic } : {}) }, "Added")) onDone(); }}>
      <input className="input" autoFocus maxLength={60} placeholder="What to get (milk, diapers…)" value={name} onChange={(e) => setName(e.target.value)} aria-label="Item" />
      <div className="kit-grid3">
        <input className="input" maxLength={40} placeholder="How much (optional)" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="How much" />
        <input className="input" list="kit-stores" maxLength={40} placeholder="Store (optional)" value={store} onChange={(e) => setStore(e.target.value)} aria-label="Store" />
        <input className="input" inputMode="decimal" placeholder="About $ (optional)" value={price} onChange={(e) => setPrice(e.target.value)} aria-label="Rough price" />
      </div>
      <StoreList v={v} />
      <div className="kit-btns"><Button kind="ghost" onClick={onDone}>Cancel</Button><Button type="submit" kind="primary" disabled={busy || !name.trim()}>Add</Button>
        <label className="kit-check"><input type="checkbox" checked={wic} onChange={(e) => setWic(e.target.checked)} /> Paid with WIC (not counted in the total)</label></div>
    </form>
  );
}

function LastTrip({ week, day, paid, rough }: { week: string; day: string; paid: number | null; rough: number }) {
  const { busy, run } = useAct();
  const [val, setVal] = useState(""); // (the amount as it is each time the form is opened)
  const [edit, setEdit] = useState(false);
  return (
    <div className="list-row kit-last">
      <div className="list-row-main"><span className="list-row-title">Last trip, {dayLabel(day)}</span><span className="list-row-meta">{paid !== null ? `${money(paid)} paid` : `about ${money(rough)}, no total typed in`}</span></div>
      {edit ? (
        <form className="kit-row" onSubmit={async (e) => { e.preventDefault(); if (await run({ kind: "trip.paid", week, paid: val || null }, "Saved")) setEdit(false); }}>
          <input className="input kit-money" autoFocus inputMode="decimal" placeholder="$" value={val} onChange={(e) => setVal(e.target.value)} aria-label="What you paid" />
          <Button type="submit" size="sm" disabled={busy}>Save</Button>
        </form>
      ) : <Button kind="ghost" size="sm" onClick={() => { setVal(paid === null ? "" : String(paid)); setEdit(true); }}>{paid !== null ? "Change total" : "Add what you paid"}</Button>}
    </div>
  );
}

// ── the budget ─────────────────────────────────────────
function BudgetCard({ v }: { v: KitchenView }) {
  const b = v.budget, st = v.settings;
  const { busy, run } = useAct();
  // the form as the settings were when it was opened (opened), and as it's been changed since (form): only the fields
  // changed in it are sent, so a setting someone else changed meanwhile stays theirs
  const fieldsOf = (x: typeof st) => ({ budget: x.budget === null ? "" : String(x.budget), monthStart: String(x.monthStart), tight: x.tight === null ? "" : String(x.tight), morningFrom: String(x.morningFrom), morningTo: String(x.morningTo), remindHour: String(x.remindHour), lookup: x.lookup ? "on" : "" });
  const owner = ME.role === "owner" && !v.copy;
  type Fields = ReturnType<typeof fieldsOf>;
  const [opened, setOpened] = useState<Fields | null>(null);
  const [form, setForm] = useState<Fields | null>(null);
  const edit = !!form;
  const open = () => { const f = fieldsOf(st); setOpened(f); setForm(f); };
  const close = () => { setOpened(null); setForm(null); };
  const field = (k: keyof Fields) => ({ value: form?.[k] ?? "", onChange: (e: { target: { value: string } }) => setForm((f) => (f ? { ...f, [k]: e.target.value } : f)) });
  const save = async () => {
    if (!form || !opened) return;
    const changed = (Object.keys(form) as (keyof Fields)[]).filter((k) => form[k] !== opened[k]);
    if (!changed.length) return close();
    const settings = Object.fromEntries(changed.map((k) => [k, k === "lookup" ? form[k] === "on" : (k === "budget" || k === "tight") && !form[k] ? null : form[k]]));
    if (await run({ kind: "settings", settings })) close();
  };
  const hourWords = (h: number) => (h === 12 ? "Noon" : h < 12 ? `${h} AM` : `${h - 12} PM`);
  const hours = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const Stat = ({ k, children }: { k: string; children: ReactNode }) => <div className="kit-stat"><div className="k">{k}</div><div className="v">{children}</div></div>;
  const unset = <span className="muted">Not set</span>;
  return (
    <section id="kit-budget" className="kit-card kit-o7" aria-label="Food budget">
      <Sec label="Food Budget" help={`${dayLabel(b.from)} to ${dayLabel(b.to)}. The clean-out reminder goes out at ${hourWords(st.remindHour)} the evening before shopping.`}
        right={!edit ? <Button size="sm" onClick={open}>Change</Button> : undefined} />
      <div className="panel panel-body kit-stack">
      <div className="kit-stats">
        <Stat k="Left this month">{b.left === null ? unset : money(leftShown(b)!)}</Stat>
        <Stat k="Spent so far">{money(b.spent)}{b.amount !== null && <span className="muted kit-of"> of {money(b.amount)}</span>}</Stat>
        <Stat k={b.share === null ? "This week's share" : `This week's share, over ${b.weeksLeft} ${b.weeksLeft === 1 ? "trip" : "trips"}`}>{b.share === null ? unset : money(b.share)}</Stat>
        {b.tossed > 0 && <Stat k="Tossed this month">{b.tossed} {b.tossed === 1 ? "thing" : "things"}</Stat>}
      </div>
      {b.trips.some((t) => !t.real) && <div className="muted kit-small">Trips without a total typed in count at their rough list price.</div>}
      {b.tight && <div className="kit-tight"><Flame size={14} /> Tight week: this week's share is under {money(b.tightAt ?? 0)}, so cheaper dishes come first in the plan.</div>}
      {edit && (
        <form className="kit-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <div className="kit-grid3">
            <Field className="kit-field" label="Monthly food budget"><input className="input" inputMode="decimal" placeholder="$" {...field("budget")} /></Field>
            <Field className="kit-field" label="Budget month starts on day">
              <select className="select" {...field("monthStart")}>{hours(1, 28).map((d) => <option key={d} value={d}>{d}</option>)}</select></Field>
            <Field className="kit-field" label="Tight week under (optional)"><input className="input" inputMode="decimal" placeholder="$" {...field("tight")} /></Field>
          </div>
          <div className="kit-grid3">
            <Field className="kit-field" label="Shopping mornings from">
              <select className="select" {...field("morningFrom")}>{hours(5, 12).map((h) => <option key={h} value={h}>{hourWords(h)}</option>)}</select></Field>
            <Field className="kit-field" label="Until">
              <select className="select" {...field("morningTo")}>{hours(7, 15).map((h) => <option key={h} value={h}>{hourWords(h)}</option>)}</select></Field>
            <Field className="kit-field" label="Clean-out reminder time">
              <select className="select" {...field("remindHour")}>{hours(12, 22).map((h) => <option key={h} value={h}>{hourWords(h)}</option>)}</select></Field>
          </div>
          <div className="muted kit-small">A budget month that would start on a Saturday or Sunday starts the Monday after.</div>
          {owner && (
            <label className="kit-check kit-lookup">
              <input type="checkbox" checked={form?.lookup === "on"} onChange={(e) => setForm((f) => (f ? { ...f, lookup: e.target.checked ? "on" : "" } : f))} />
              <span>Look up new barcodes on Open Food Facts, for a product's name and its picture. Only the barcode numbers are sent by the OS, never anything about the family. Off: type a new item's name once, and no pictures are fetched.</span>
            </label>
          )}
          <div className="kit-btns"><Button kind="ghost" onClick={close}>Cancel</Button><Button type="submit" kind="primary" disabled={busy}>Save</Button></div>
        </form>
      )}
      </div>
    </section>
  );
}

// ── dishes ─────────────────────────────────────────────
function Dishes({ v }: { v: KitchenView }) {
  const { d } = useStore();
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [showRetired, setShowRetired] = useState(false);
  // on a phone it starts folded to its heading (Neon 7)
  const [open, setOpen] = useState(() => !narrow());
  const pickFile = useRef<HTMLInputElement>(null);
  const active = v.dishes.filter((x) => !x.retired), retired = v.dishes.filter((x) => x.retired);
  const load = async (f: File) => {
    let file: unknown;
    try { file = JSON.parse(await f.text()); } catch { toast(d, "That file isn't readable as a list of dishes.", true); return; }
    // (what kitchenImport says when it doesn't go through is already in plain words)
    try {
      const r = await kitchenImport(file);
      if (r.gone) return;
      toast(d, `Added ${r.added.length} ${r.added.length === 1 ? "dish" : "dishes"}.${r.skipped.length ? ` ${r.skipped.length} already on the list, left as they were.` : ""}`);
    } catch (e) { toast(d, errText(e), true); }
  };
  return (
    <section id="kit-dishes" className="kit-card kit-o8" aria-label="Dishes">
      <Sec label={`Dishes · ${active.length}`} open={open} onToggle={setOpen} right={<>
        <Button size="sm" onClick={() => { setOpen(true); setEditing("new"); }}>Add a dish</Button>
        {(retired.length > 0 || (ME.role === "owner" && !v.copy)) && <Menu label="More for dishes" size="sm" kind="ghost" align="end" items={[
          ...(ME.role === "owner" && !v.copy ? [{ label: "Load from a file…", icon: <Upload size={14} />, onClick: () => pickFile.current?.click() }] : []),
          ...(retired.length > 0 ? [{ label: showRetired ? "Hide retired dishes" : `Show retired dishes (${retired.length})`, onClick: () => { setOpen(true); setShowRetired(!showRetired); } }] : []),
        ]} />}
        <input ref={pickFile} type="file" hidden accept=".json,application/json" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void load(f); }} />
      </>} />
      {open && <div className="panel kit-dishes">
        {editing === "new" && <div className="kit-inline"><DishForm v={v} onDone={() => setEditing(null)} /></div>}
        {!active.length && editing !== "new" && <EmptyLine>No dishes yet. Add the dinners you make, with what goes in them and where you buy it.</EmptyLine>}
        {active.map((x) => editing === x.id ? <div key={x.id} className="kit-inline"><DishForm v={v} was={x} onDone={() => setEditing(null)} /></div> : <DishRow key={x.id} v={v} x={x} onEdit={() => setEditing(x.id)} />)}
        {showRetired && retired.map((x) => <DishRow key={x.id} v={v} x={x} onEdit={() => {}} />)}
      </div>}
    </section>
  );
}

function DishRow({ v, x, onEdit }: { v: KitchenView; x: Dish; onEdit: () => void }) {
  const { busy, run } = useAct();
  const confirm = useConfirm();
  const last = v.used[x.id], ahead = v.ahead[x.id];
  const items: MenuItem[] = x.retired
    ? [{ label: "Bring it back", icon: <Undo2 size={14} />, disabled: busy, onClick: () => void run({ kind: "dish.retire", id: x.id, back: true }) }]
    : [
      { label: "Edit", icon: <Pencil size={14} />, onClick: onEdit },
      v.history[x.id]
        ? { label: "Retire…", disabled: busy, onClick: async () => { if (await confirm({ title: `Retire ${x.name}?`, body: "It comes off the menu. It stays in the history and can come back.", yes: "Retire" })) void run({ kind: "dish.retire", id: x.id }); } }
        : { label: "Delete…", icon: <Trash2 size={14} />, danger: true, disabled: busy, onClick: async () => { if (await confirm({ title: `Delete ${x.name}?`, body: "The dish and its ingredients go. It's never been on the menu, so no history is lost.", yes: "Delete", danger: true })) void run({ kind: "dish.delete", id: x.id }); } },
    ];
  return (
    <div className={`list-row kit-dish ${x.retired ? "retired" : ""}`} onContextMenu={(e) => openMenu(e, items)}>
      <div className="list-row-main">
        {x.retired ? <span className="list-row-title">{x.name}</span> : <LinkButton className="kit-name" onClick={onEdit}>{x.name}</LinkButton>}
        <span className="list-row-meta">{[x.cook, x.methods.map((m) => METHODS[m]).join(", "), `${x.ingredients.length} ${x.ingredients.length === 1 ? "ingredient" : "ingredients"}`].filter(Boolean).join(" · ")}</span>
      </div>
      <span className="kit-price">{x.retired ? "Retired" : ahead ? `Next ${dayLabel(ahead)}` : last ? `Last ${dayLabel(last)}` : ""}</span>
      <div className="row-acts"><Menu label={`More for ${x.name}`} size="sm" kind="ghost" align="end" items={items} /></div>
    </div>
  );
}

type IngRow = { name: string; amount: string; store: string; price: string; staple: boolean; wic: boolean };
function DishForm({ v, was, onDone }: { v: KitchenView; was?: Dish; onDone: () => void }) {
  const { busy, run } = useAct();
  // the version the form was opened on (the dish shown above it is the newest once the page catches up): an edit made
  // on an older one is refused on the server, never saved over the other person's
  const [rev] = useState(was?.rev);
  const [name, setName] = useState(was?.name ?? ""), [cook, setCook] = useState(was?.cook ?? ""), [note, setNote] = useState(was?.note ?? "");
  const [methods, setMethods] = useState<Method[]>(was?.methods ?? []);
  const [ings, setIngs] = useState<IngRow[]>(was?.ingredients.map((i) => ({ ...i, price: i.price === null ? "" : String(i.price), wic: i.wic === true })) ?? [{ name: "", amount: "", store: "", price: "", staple: false, wic: false }]);
  const setIng = (n: number, p: Partial<IngRow>) => setIngs(ings.map((x, i) => (i === n ? { ...x, ...p } : x)));
  const dish = { name, cook, note, methods, ingredients: ings.filter((i) => i.name.trim()).map((i) => ({ ...i, price: i.price || null })) };
  const save = async () => { if (await run(was ? { kind: "dish.edit", id: was.id, rev: rev ?? was.rev, dish } : { kind: "dish.add", dish }, was ? "Saved" : undefined)) onDone(); };
  return (
    <div className="kit-form" role="group" aria-label={was ? `Edit ${was.name}` : "New dish"}>
      <div className="kit-head"><b>{was ? `Edit ${was.name}` : "New Dish"}</b><IconButton label="Close" icon={<X size={14} />} onClick={onDone} /></div>
      <div className="kit-grid2">
        <input className="input" autoFocus maxLength={80} placeholder="Dish (chicken tacos)" value={name} onChange={(e) => setName(e.target.value)} aria-label="Dish name" />
        <input className="input" maxLength={40} placeholder="Who usually makes it" value={cook} onChange={(e) => setCook(e.target.value)} aria-label="Who usually makes it" />
      </div>
      <div className="kit-btns kit-wrap" role="group" aria-label="How it's cooked">
        {(Object.keys(METHODS) as Method[]).map((m) => <Button key={m} size="sm" pressed={methods.includes(m)} onClick={() => setMethods(methods.includes(m) ? methods.filter((x) => x !== m) : [...methods, m])}>{METHODS[m]}</Button>)}
      </div>
      <div className="kit-store-name">What goes in it</div>
      {ings.map((i, n) => (
        <div key={n} className="kit-ing">
          <input className="input" maxLength={60} placeholder="Ingredient" value={i.name} onChange={(e) => setIng(n, { name: e.target.value })} aria-label="Ingredient" />
          <input className="input" maxLength={40} placeholder="How much" value={i.amount} onChange={(e) => setIng(n, { amount: e.target.value })} aria-label="How much" />
          <input className="input" list="kit-stores" maxLength={40} placeholder="Store" value={i.store} onChange={(e) => setIng(n, { store: e.target.value })} aria-label="Usual store" />
          <input className="input" inputMode="decimal" placeholder="About $" value={i.price} onChange={(e) => setIng(n, { price: e.target.value })} aria-label="Rough price" />
          <label className="kit-check" title="Spices, sauces, oil: used a bit at a time, never counted"><input type="checkbox" checked={i.staple} onChange={(e) => setIng(n, { staple: e.target.checked })} /> Staple</label>
          <label className="kit-check" title="Paid with WIC: on the list, not counted in the food budget"><input type="checkbox" checked={i.wic} onChange={(e) => setIng(n, { wic: e.target.checked })} /> WIC</label>
          <IconButton label="Take this ingredient out" icon={<X size={13} />} onClick={() => setIngs(ings.filter((_, k) => k !== n))} />
        </div>
      ))}
      <StoreList v={v} />
      <div className="kit-btns"><Button kind="ghost" size="sm" icon={<Plus size={14} />} onClick={() => setIngs([...ings, { name: "", amount: "", store: "", price: "", staple: false, wic: false }])}>Another ingredient</Button></div>
      <input className="input" maxLength={300} placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Note" />
      <div className="kit-btns"><Button kind="ghost" onClick={onDone}>Cancel</Button><Button kind="primary" disabled={busy || !name.trim()} onClick={save}>{was ? "Save" : "Add the dish"}</Button></div>
    </div>
  );
}
