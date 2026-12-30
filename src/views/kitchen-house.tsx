// Family → Kitchen's "In the house" (views/kitchen.tsx puts it on the page; the rules are src/lib/kitchen.ts,
// docs/FAMILY-KITCHEN.md "In the house"): what's in the house by place, what to use soon on top, a barcode box (a
// plug-in handheld scanner types digits and presses Enter, so it works here too), adding by name or by description,
// how full a thing is (its steps here, a bar on the drawn kitchen), used up, thrown out, and the walk through the kitchen on day
// one (the add form staying open for the next thing). Nothing here is made or changed by an agent; a guessed date
// says "about", a typed one is the person's and stays.
import { useEffect, useRef, useState } from "react";
import { Barcode, Check, CheckSquare, Image as ImageIcon, Minus, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import { useStore, toast } from "../lib/store";
import { ME } from "../lib/instance";
import { dayLabel, dayOf } from "../lib/family";
import { HOME, KEEP, FILL_ORDER, FILLS, fillIs, fillOf, PLACES, familyWaits, markOf, printedCode, waitOf, SORTS, amountWords, sortOf, tripKey, type Action, type HouseItem, type How, type KitchenView, type Fill, type Place, type Sort, type Unnamed as Waiting } from "../lib/kitchen";
import { DAY_STEPS, spanWords } from "../lib/kitchen-scene";
import { kitchenDo, picCodeOf } from "../lib/kitchen-data";
import { kitchenPicUrl } from "../lib/api";
import { Button, Field, FoldButton, IconButton, Menu, Sec, Seg } from "../components/ui";
import { openMenu, type MenuItem } from "../components/ContextMenu";
import { useConfirm, usePrompt } from "../components/Dialog";

const errText = (e: unknown) => (e instanceof Error ? e.message : "Couldn't reach the OS just now. Try again in a moment.");
/** Run one change, say how it went in a toast; answers what the server said (null when it didn't go through). */
export function useHouseAct() {
  const { d } = useStore();
  const [busy, setBusy] = useState(false);
  const run = async (a: Action, done?: string, quiet = false) => {
    setBusy(true);
    try { const r = await kitchenDo(a); if (r.gone) return null; const msg = r.note ?? done; if (msg && !quiet) toast(d, msg); return r; }
    catch (e) { toast(d, errText(e), true); return null; }
    finally { setBusy(false); }
  };
  return { busy, run };
}
const PLACE_ORDER: Place[] = ["fridge", "freezer", "pantry", "other"];
/** Open the add form for one place, from the drawn kitchen (kitchen-places.tsx). */
export const ADD_AT = "kit-add-at";
/** A day in words, with its year when it isn't this year's (a can that keeps a year never reads as today: Neon 9). */
const dayYear = (d: string, today: string) => (d.slice(0, 4) === today.slice(0, 4) ? dayLabel(d) : `${dayLabel(d)}, ${d.slice(0, 4)}`);
/** A use-by day in words: "use by about Thu Dec 10" (guessed), "use by Thu Dec 10" (typed), "past its date". */
export function dateWords(h: Pick<HouseItem, "useBy" | "dated" | "sort">, today: string) {
  if (!h.useBy) return "";
  if (h.useBy < today) return `past its date (${dayYear(h.useBy, today)})`;
  const about = h.dated === "guess" && h.sort !== "leftovers" ? "about " : "";
  return h.useBy === today ? `use ${about}today` : `use by ${about}${dayYear(h.useBy, today)}`;
}
/** Is this a phone-width screen (places start folded there). */
const narrow = () => { try { return window.matchMedia("(max-width: 700px)").matches; } catch { return false; } };
const late = (h: HouseItem, today: string) => !!h.useBy && h.useBy < today;
const soonish = (h: HouseItem, today: string) => !!h.useBy && h.useBy <= dayAfter(today, 2);
const dayAfter = (d: string, n: number) => { const t = new Date(`${d}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };

type Start = { walk: boolean; how: How; place?: Place; code?: string; name?: string; pic?: string };
/** The product's own picture (round four): only one this OS keeps for that barcode, asked for by its version. None, or
 *  one that won't load: nothing is drawn. */
function Pic({ code, ver, big = false }: { code: string | null | undefined; ver: string | undefined; big?: boolean }) {
  const [bad, setBad] = useState("");
  const src = code && ver ? kitchenPicUrl(code, ver) : null;
  if (!code || !ver || !src || bad === `${code}:${ver}`) return null;
  return <img className={`kit-pic ${big ? "kit-pic-big" : ""}`} src={src} alt="" loading="lazy" decoding="async" onError={() => setBad(`${code}:${ver}`)} />;
}
/** Pick several (round three): which things are ticked, each by the version it showed when it was ticked. */
type Picking = { on: boolean; picks: Map<string, number>; toggle: (h: HouseItem) => void };
export function House({ v }: { v: KitchenView }) {
  const { busy, run } = useHouseAct();
  const confirm = useConfirm(), ask = usePrompt();
  // Pick several: tick boxes on every thing and one action bar (this browser tab's own; nothing changes until a button)
  const [picking, setPicking] = useState(false);
  const [picks, setPicks] = useState<Map<string, number>>(() => new Map());
  const toggle = (h: HouseItem) => setPicks((was) => { const next = new Map(was); if (next.has(h.id)) next.delete(h.id); else next.set(h.id, h.rev); return next; });
  // a picked thing that isn't in the house any more (someone used it up) comes off the picks, said once (fix 1, Neon S4);
  // the ones this tab's own batch is using up or throwing out aren't someone else's doing, so they're never counted
  // (final fix pass, Neon S4)
  const [dropped, setDropped] = useState(0);
  const mine = useRef(new Set<string>());
  useEffect(() => {
    const here = new Set(v.house.map((h) => h.id));
    const gone = [...picks.keys()].filter((id) => !here.has(id));
    if (gone.length) {
      setPicks((was) => { const next = new Map(was); for (const id of gone) next.delete(id); return next; });
      const others = gone.filter((id) => !mine.current.has(id)).length;
      if (others) setDropped((n) => n + others);
    }
  }, [v.house, picks]);
  const pick: Picking = { on: picking, picks, toggle: (h) => { setDropped(0); toggle(h); } };
  const stopPicking = () => { setPicking(false); setPicks(new Map()); setDropped(0); };
  const batch = async (how: "move" | "used" | "tossed", place?: Place) => {
    const sent = new Map(picks);
    for (const id of sent.keys()) mine.current.add(id);
    try {
      const r = await run({ kind: "house.batch", do: how, ...(place ? { place } : {}), items: [...sent].map(([id, rev]) => ({ id, rev })) });
      // (exactly the picks that went come off; picks made meanwhile stay: fix 1, Sol M4. Done with all of them, picking
      // stops and its notice goes: final fix pass, Neon S4)
      if (r) setPicks((was) => { const next = new Map(was); for (const [id, rev] of sent) if (next.get(id) === rev) next.delete(id); if (!next.size) { setPicking(false); setDropped(0); } return next; });
    } finally { for (const id of sent.keys()) mine.current.delete(id); }
  };
  const tossWords = () => {
    const names = [...picks.keys()].map((id) => v.house.find((h) => h.id === id)?.name).filter((n): n is string => !!n);
    const shown = names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0] ?? "";
    return `Throw out ${picks.size} ${picks.size === 1 ? "thing" : "things"}${shown ? ` (${shown})` : ""}?`;
  };
  const [adding, setAdding] = useState<Start | null>(null);
  const [addKey, setAddKey] = useState(0); // (a new place from the drawn kitchen starts the form again)
  const [code, setCode] = useState("");
  const [opened, setOpened] = useState<string | null>(null); // the level a scan opened, or the thing a Use soon tap is for
  // (a Use soon tap, from here or the top of a phone's page: its place opens, PlaceGroup, and the thing is marked and
  // brought into view, Item, once it's drawn: Neon, round two)
  useEffect(() => {
    const go = (e: Event) => { const id = (e as CustomEvent).detail; if (typeof id === "string") setOpened(id); };
    window.addEventListener("kit-open-item", go);
    const add = (e: Event) => {
      const place = PLACE_ORDER.find((p) => p === (e as CustomEvent).detail);
      if (!place) return;
      setPicking(false); setPicks(new Map()); setDropped(0);
      setAdding({ walk: false, how: "count", place });
      setAddKey((n) => n + 1);
      document.getElementById("kit-house")?.scrollIntoView({ block: "start", behavior: "smooth" });
    };
    window.addEventListener(ADD_AT, add);
    return () => { window.removeEventListener("kit-open-item", go); window.removeEventListener(ADD_AT, add); };
  }, []);
  const scan = async (e: { preventDefault: () => void }) => {
    e.preventDefault();
    const typed = code.trim();
    if (!typed) return;
    // (while the add form is open, into the place picked on it, as the phone's scan button on that place's page does)
    const r = await run({ kind: "scan", code: typed, ...(adding?.place ? { place: adding.place } : {}) }, undefined, false);
    if (!r) return;
    setCode("");
    // (an open walk through the kitchen keeps going: the form takes the new barcode, keeping where you are and how you
    // count: Neon 11)
    if (r.unknown) setAdding({ walk: adding?.walk ?? false, how: adding?.how ?? "count", code: typed, name: r.found ?? "", place: adding?.place, ...(r.pic ? { pic: r.pic } : {}) });
    if (r.open) setOpened(r.open);
  };
  const byPlace = PLACE_ORDER.map((p) => ({ p, items: v.house.filter((h) => h.place === p).sort((a, b) => Number(b.kind === "leftover") - Number(a.kind === "leftover") || (a.useBy ?? "~").localeCompare(b.useBy ?? "~") || a.name.localeCompare(b.name)) }));
  const leftovers = async () => { const what = await ask({ title: "Leftovers", label: "What is it?", placeholder: "Chicken soup", yes: "Add" }); if (what?.trim()) void run({ kind: "leftover", what: what.trim() }); };
  const empty = !v.house.length;
  const owner = ME.role === "owner" && !v.copy;
  return (
    <section id="kit-house" className="kit-card kit-o6 kit-house" aria-label="In the house">
      <Sec label={v.house.length ? `In the House · ${v.house.length}` : "In the House"} help={v.settings.lookup ? "Scan or type a barcode and the house remembers it. A guessed use-by says “about”; one you type stays." : `Scan or type a barcode: type its name once and the house remembers it. A guessed use-by says “about”; one you type stays.${owner ? " To look up names and pictures on Open Food Facts, change it under Food Budget." : ""}`}
        right={!adding && <>
          {!empty && <Button size="sm" onClick={() => { stopPicking(); setAdding({ walk: false, how: "count" }); }}>Add</Button>}
          <Menu label="More for the house" size="sm" kind="ghost" align="end" items={[
            { label: "Add leftovers", icon: <Plus size={14} />, onClick: () => void leftovers() },
            ...(!empty ? [{ label: "Walk the kitchen", note: "Add one thing after another", onClick: () => { stopPicking(); setAdding({ walk: true, how: "count" as const }); } },
              { label: "Pick several", icon: <CheckSquare size={14} />, onClick: () => setPicking(true) }] : []),
          ]} />
        </>} />
      <div className="panel">
      <form className="kit-row kit-scan kit-inline" onSubmit={scan}>
        <div className="search-field kit-grow"><Barcode size={16} aria-hidden="true" /><input className="input kit-barcode-in" inputMode="numeric" autoComplete="off" enterKeyHint="go" maxLength={20} placeholder="Barcode numbers" value={code} onChange={(e) => setCode(e.target.value.replace(/[^\d\s-]/g, ""))} aria-label="Barcode" /></div>
        {code.trim() && <Button type="submit" disabled={busy}>Add barcode</Button>}
        {v.settings.lookup && <span className="muted kit-small kit-block">New barcodes are looked up on Open Food Facts for a name and picture. Only the numbers are sent.</span>}
      </form>
      {empty && !adding && (
        <div className="kit-inline kit-stack">
          <span className="kit-small">Open the fridge, the freezer and the pantry and add what's there, one thing after another. No barcode? Describe it, like "ground beef, about 2 lb".</span>
          <span className="kit-btns"><Button kind="primary" onClick={() => setAdding({ walk: true, how: "count", place: "fridge" })}>Walk the kitchen once</Button></span>
        </div>
      )}
      {adding && <div className="kit-inline"><AddForm key={`${adding.walk}${addKey}`} v={v} start={adding} onPlace={(place) => setAdding((was) => (was ? { ...was, place } : was))} onDone={() => setAdding(null)} /></div>}
      {v.unnamed.length > 0 && <Unnamed v={v} />}
      {v.lastBatch && <div className="list-row kit-undo"><span className="list-row-main muted kit-small">{v.lastBatch.count} {v.lastBatch.how === "tossed" ? "thrown out" : "used up"}: {v.lastBatch.names.join(", ")}{v.lastBatch.count > v.lastBatch.names.length ? " and more" : ""}</span><Button kind="ghost" size="sm" disabled={busy} onClick={() => run({ kind: "house.unbatch", batch: v.lastBatch!.id, items: v.lastBatch!.items })}>Undo</Button></div>}
      {v.lastUsed?.gone && <div className="list-row kit-undo"><span className="list-row-main muted kit-small">{v.lastUsed.name}: {v.lastUsed.gone.how === "tossed" ? "thrown out" : "used up"}</span><Button kind="ghost" size="sm" disabled={busy} onClick={() => run({ kind: "house.back", id: v.lastUsed!.id, mark: markOf(v.lastUsed!.gone!) })}>Undo</Button></div>}
      {/* (on a phone Use soon is its own card at the top of the page: UseSoon, from kitchen.tsx) */}
      <UseSoon v={v} className="kit-soon-in" fold />
      {byPlace.filter((g) => g.items.length).map((g) => <PlaceGroup key={g.p} v={v} p={g.p} items={g.items} opened={opened} pick={pick} />)}
      {picking && !empty && (
        <div className="kit-pickbar" role="group" aria-label="Do this to the ones picked">
          <span className="kit-btns"><b className="kit-pickbar-count">{picks.size ? `${picks.size} picked` : "Tick the things to change"}</b>
            {(picks.size > 0 || dropped > 0) && <Button size="sm" kind="ghost" onClick={() => { setPicks(new Map()); setDropped(0); }}>Clear</Button>}</span>
          {dropped > 0 && <span className="kit-small">{dropped === 1 ? "1 thing you picked isn't in the house any more, so it came off your picks." : `${dropped} things you picked aren't in the house any more, so they came off your picks.`}</span>}
          <span className="kit-btns kit-wrap">
            <Menu text="Move to" label="Move the picked things" size="sm" disabled={busy || !picks.size} items={PLACE_ORDER.map((p) => ({ label: PLACES[p], onClick: () => void batch("move", p) }))} />
            <Button size="sm" disabled={busy || !picks.size} onClick={() => batch("used")}>Used up</Button>
            <Button size="sm" danger className="kit-toss" disabled={busy || !picks.size} onClick={async () => { if (await confirm({ title: tossWords(), body: "They come off the house and count as thrown out. Undo is on the line that follows.", yes: "Thrown out", danger: true })) void batch("tossed"); }}>Thrown out</Button>
            <span className="grow" />
            <Button size="sm" kind="ghost" onClick={stopPicking}>Done picking</Button>
          </span>
        </div>
      )}
      {v.staples.length > 0 && (
        <div className="kit-staples">
          <Sec level={3} label="Staples" />
          <div className="muted kit-small">Tap once for almost out, twice for out. It goes on the next list.</div>
          <div className="kit-btns kit-wrap">
            {v.staples.map((s) => (
              <Button key={s.key} size="sm" className={`kit-staple s-${s.state}`} disabled={busy} title={s.state === "ok" ? "Tap when it's almost out" : s.state === "almost" ? "Tap when it's out" : "Tap when you have it again"}
                onClick={() => run({ kind: "staple", key: s.key, state: s.state === "ok" ? "almost" : s.state === "almost" ? "out" : "ok" })}>
                {s.name}{s.state !== "ok" && <span> · {s.state === "almost" ? "almost out" : "out"}</span>}
              </Button>
            ))}
          </div>
        </div>
      )}
      </div>
    </section>
  );
}

/** What goes bad soonest, and what's past its date, on top (Neon 8): tap one to go to it. */
export function UseSoon({ v, className, fold = false }: { v: KitchenView; className: string; fold?: boolean }) {
  // (inside the house list it's a fold: the places under it already lead with what goes bad first)
  const [open, setOpen] = useState(!fold);
  if (!v.soon.length) return null;
  const go = (id: string) => {
    try { window.dispatchEvent(new CustomEvent("kit-open-item", { detail: id })); } catch { /* an older browser: no jump */ }
  };
  return (
    <div className={`kit-soon ${className}`}>
      {fold ? <div className="kit-place-head"><FoldButton open={open} onToggle={setOpen} label="Use soon" count={v.soon.length} /></div> : <div className="kit-store-name">Use soon</div>}
      {open && v.soon.map((h) => (
        <button key={h.id} type="button" className="list-row kit-soon-line" onClick={() => go(h.id)}>
          <span className="list-row-main"><b className="list-row-title">{h.name}</b><span className="list-row-meta">{h.kind === "leftover" ? "Leftovers" : PLACES[h.place]}</span></span>
          <span className={`kit-price ${late(h, v.today) ? "kit-late" : ""}`}>{dateWords(h, v.today)}</span>
        </button>
      ))}
    </div>
  );
}

/** One place's things: on a phone it starts folded to one line with what in it goes bad first (Neon 7). */
function PlaceGroup({ v, p, items, opened, pick }: { v: KitchenView; p: Place; items: HouseItem[]; opened: string | null; pick: Picking }) {
  const [open, setOpen] = useState(() => !narrow());
  useEffect(() => {
    const open1 = (e: Event) => { if (items.some((h) => h.id === (e as CustomEvent).detail)) setOpen(true); };
    window.addEventListener("kit-open-item", open1);
    return () => window.removeEventListener("kit-open-item", open1);
  }, [items]);
  const first = items.filter((h) => h.useBy).sort((a, b) => a.useBy!.localeCompare(b.useBy!))[0];
  return (
    <div className="kit-place">
      <div className="kit-place-head">
        <FoldButton open={open} onToggle={setOpen} label={PLACES[p]} count={items.length} />
        {!open && first && <span className={`muted kit-small kit-place-first ${late(first, v.today) ? "kit-late" : ""}`}>{first.name}: {dateWords(first, v.today)}</span>}
      </div>
      {open && items.map((h) => <Item key={h.id} v={v} h={h} opened={opened === h.id} pick={pick} />)}
    </div>
  );
}

const NOT_PICKING: Picking = { on: false, picks: new Map(), toggle: () => {} };
/** The one thing pressed in the drawn kitchen (kitchen-places.tsx): the same line the list has, with everything it does. */
export const ItemCard = ({ v, h, card }: { v: KitchenView; h: HouseItem; card: Card }) => <Item v={v} h={h} opened={false} pick={NOT_PICKING} card={card} />;
/** The drawn kitchen's card around the line: told when something on it changed the thing, and used up or thrown out goes
 *  through it, so its own buttons and the line's menu are for the same version of the thing. `bar`: how full it is is on
 *  the card's own bar, so the line doesn't say it again. */
type Card = { changed: () => void; gone: (how: "used" | "tossed") => void; bar?: boolean };

function Item({ v, h, opened, pick, card }: { v: KitchenView; h: HouseItem; opened: boolean; pick: Picking; card?: Card }) {
  const act = useHouseAct(), busy = act.busy;
  const run = async (a: Action) => { if (await act.run(a)) card?.changed(); };
  const gone = (how: "used" | "tossed") => (card ? card.gone(how) : void run({ kind: "house.gone", id: h.id, how, rev: h.rev }));
  const [more, setMore] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const inCard = !!card;
  const [lit, setLit] = useState(false);
  useEffect(() => { if (opened) setTimeout(() => ref.current?.scrollIntoView({ block: "center", behavior: "smooth" }), 30); }, [opened]);
  // (Use soon's tap: go to this one)
  useEffect(() => {
    if (inCard) return;
    const go = (e: Event) => { if ((e as CustomEvent).detail === h.id) { setLit(true); setTimeout(() => ref.current?.scrollIntoView({ block: "center", behavior: "smooth" }), 30); } };
    window.addEventListener("kit-open-item", go);
    return () => window.removeEventListener("kit-open-item", go);
  }, [h.id, inCard]);
  const words = dateWords(h, v.today);
  const about = <>
    <span className="list-row-title"><b>{h.name}</b>{h.how !== "level" && amountWords(h) && <span className="kit-amount"> · {amountWords(h)}</span>}</span>
    <span className={`list-row-meta ${late(h, v.today) ? "kit-late" : ""}`}>{[h.kind === "leftover" ? "Leftovers" : "", words ? (h.kind === "leftover" ? words : words[0].toUpperCase() + words.slice(1)) : "", h.note].filter(Boolean).join(" · ")}</span>
  </>;
  const items: MenuItem[] = [
    ...(h.how === "count" ? [{ label: "One more", icon: <Plus size={14} />, disabled: busy, onClick: () => void run({ kind: "house.more", id: h.id, rev: h.rev }) }] : []),
    { label: "Used up", icon: <Check size={14} />, disabled: busy, onClick: () => gone("used") },
    { label: "Change or move it", icon: <Pencil size={14} />, onClick: () => setMore(true) },
    // (which picture stands on the drawn shelf for its barcode: only when there are two)
    ...(h.code && (v.cuts?.[h.code] || v.plain.includes(h.code)) ? [{ label: v.plain.includes(h.code) ? "Use its own picture" : "Use the plain picture", icon: <ImageIcon size={14} />, disabled: busy, onClick: () => void run({ kind: "house.change", id: h.id, rev: h.rev, look: v.plain.includes(h.code!) ? "own" : "plain" }) }] : []),
    "sep",
    { label: "Thrown out", icon: <Trash2 size={14} />, danger: true, disabled: busy, onClick: () => gone("tossed") },
  ];
  return (
    <div ref={ref} className={`kit-hitem ${opened || lit ? "opened" : ""}`}>
      {/* (while picking the whole line is the tick's, and its buttons are gone: the bar below does the rest) */}
      {pick.on ? <label className="list-row kit-hitem-top kit-pick-row">
        <input type="checkbox" className="kit-pick" checked={pick.picks.has(h.id)} onChange={() => pick.toggle(h)} aria-label={`Pick ${h.name}`} />
        <span className="list-row-main">{about}
          {pick.picks.has(h.id) && pick.picks.get(h.id) !== h.rev && <span className="list-row-meta kit-late">Changed since you picked it</span>}
        </span>
      </label> : <div className="list-row kit-hitem-top" onContextMenu={(e) => openMenu(e, items)}>
        <span className="list-row-main">{about}</span>
        {/* (the product's picture on the right, so every name in a place starts at one left edge) */}
        <Pic code={h.code} ver={h.code ? v.pics?.[h.code] : undefined} />
        {h.how === "level" && !card?.bar && <Menu className="kit-level" text={FILLS[fillOf(h)]} kind="ghost" size="sm" align="end" label={`How full: ${h.name}`} disabled={busy} items={FILL_ORDER.map((l) => ({ label: FILLS[l], on: fillOf(h) === l, onClick: () => void run({ kind: "house.level", id: h.id, ...fillIs(l), rev: h.rev }) }))} />}
        <div className="row-acts"><Menu className="kit-more" label={`More for ${h.name}`} size="sm" kind="ghost" align="end" items={items} /></div>
      </div>}
      {more && !pick.on && <div className="kit-inline"><Edit v={v} h={h} onSaved={card?.changed} onDone={() => setMore(false)} /></div>}
    </div>
  );
}

/** Change one thing: as it was when the form opened (its version), so someone else's change meanwhile isn't written over. */
function Edit({ v, h, onSaved, onDone }: { v: KitchenView; h: HouseItem; onSaved?: () => void; onDone: () => void }) {
  const { busy, run } = useHouseAct();
  const [rev] = useState(h.rev);
  const [name, setName] = useState(h.name), [place, setPlace] = useState<Place>(h.place), [sort, setSort] = useState<Sort>(h.sort);
  const [how, setHow] = useState<How>(h.how), [count, setCount] = useState(String(h.count)), [words, setWords] = useState(h.words);
  const [date, setDate] = useState(h.dated === "typed" ? h.useBy ?? "" : "");
  const [days, setDays] = useState(""); // (no date on it: about how long, the person's own guess)
  const [note, setNote] = useState(h.note ?? "");
  const save = async (again = false) => {
    // (only what changed goes: a name sent back as it was would count as the person's own: fix 1, Sol M8 / Astra L2)
    const a: Action = { kind: "house.change", id: h.id, rev, ...(name.trim() !== h.name ? { name } : {}), ...(place !== h.place ? { place } : {}), ...(sort !== h.sort ? { sort } : {}), ...(how !== h.how ? { how } : {}),
      ...(how === "count" && (how !== h.how || Number(count) !== h.count) ? { count } : how === "words" && (how !== h.how || words !== h.words) ? { words } : {}),
      ...(again ? { useBy: null } : date && date !== (h.dated === "typed" ? h.useBy : "") ? { useBy: date } : !date && days ? { days: Number(days) } : {}), ...(note !== (h.note ?? "") ? { note } : {}) };
    if (await run(a, "Saved")) { onSaved?.(); onDone(); }
  };
  return (
    <div className="kit-form" role="group" aria-label={`Change ${h.name}`}>
      <div className="kit-grid2">
        <input className="input" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} aria-label="What it is" />
        <select className="select" value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Kind of food">{(Object.keys(SORTS) as Sort[]).map((k) => <option key={k} value={k}>{SORTS[k]}</option>)}</select>
      </div>
      <PlacePick value={place} onPick={setPlace} />
      <HowPick value={how} onPick={setHow} />
      {how === "count" && <input className="input kit-money" inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value.replace(/\D/g, ""))} aria-label="How many" />}
      {how === "words" && <input className="input" maxLength={40} placeholder="About how much (about 2 lb)" value={words} onChange={(e) => setWords(e.target.value)} aria-label="About how much" />}
      <Field className="kit-field" label="Printed date (use by, best by)"><input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
      {!date && <Field className="kit-field" label="No date on it? Good for about"><select className="select" value={days} onChange={(e) => setDays(e.target.value)}><option value="">As it is</option>{DAY_STEPS.map((n) => <option key={n} value={n}>{n ? spanWords(n) : "Eat it today"}</option>)}</select></Field>}
      <input className="input" maxLength={80} placeholder="A short note (optional)" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Note" />
      <div className="muted kit-small">{h.dated === "typed" ? "The date was typed in. It stays until someone changes it." : h.useBy ? `Now ${dateWords(h, v.today)}, a guess from what it is and where it's kept.` : "No date for this. Type the printed one if it has one."}</div>
      <div className="kit-btns">
        {h.dated === "typed" && <Button kind="ghost" disabled={busy} onClick={() => save(true)}>Take the date off and guess it</Button>}
        <Button kind="ghost" onClick={onDone}>Cancel</Button>
        <Button kind="primary" disabled={busy || !name.trim()} onClick={() => save()}>Save</Button>
      </div>
    </div>
  );
}

const PlacePick = ({ value, onPick }: { value: Place; onPick: (p: Place) => void }) => (
  <Seg className="kit-places" label="Where it's kept" value={value} onChange={onPick} options={PLACE_ORDER.map((p) => ({ id: p, label: PLACES[p] }))} />
);
const HOW_WORDS: Record<How, string> = { count: "How many", level: "How full", words: "Describe it" };
const HowPick = ({ value, onPick }: { value: How; onPick: (h: How) => void }) => (
  <Seg label="How it's kept track of" value={value} onChange={onPick} options={(Object.keys(HOW_WORDS) as How[]).map((k) => ({ id: k, label: HOW_WORDS[k] }))} />
);

/** Add one thing; on the walk through the kitchen it stays open for the next one, where you were and how you count. */
function AddForm({ v, start, onPlace, onDone }: { v: KitchenView; start: Start; onPlace: (p: Place) => void; onDone: () => void }) {
  const { busy, run } = useHouseAct();
  const [name, setName] = useState(start.name ?? ""), [code, setCode] = useState(start.code ?? "");
  const [place, setPlace] = useState<Place | null>(start.place ?? null), [how, setHow] = useState<How>(start.how);
  const [sortPick, setSortPick] = useState<Sort | null>(null);
  const [count, setCount] = useState("1"), [level, setLevel] = useState<Fill>("full"), [words, setWords] = useState(""), [date, setDate] = useState(""), [note, setNote] = useState("");
  const [added, setAdded] = useState<string[]>([]);
  const nameRef = useRef<HTMLInputElement>(null);
  const sort = sortPick ?? sortOf(name), where = place ?? HOME[sort], days = KEEP[sort]?.[where];
  const guess = date ? `The printed date stays: use by ${dayYear(date, v.today)}.` : !name.trim() ? "" : days !== undefined ? `Keeps about ${days} ${days === 1 ? "day" : "days"}${where === "other" ? "" : ` in the ${PLACES[where].toLowerCase()}`}, so use by about ${dayYear(dayAfter(v.today, days), v.today)}. Type the printed date if it has one.` : "No guess for this. Type the printed date if it has one.";
  // a barcode scanned into the open form (the walk keeps going: Neon 11)
  useEffect(() => { if (start.code !== undefined) { setCode(start.code); if (start.name !== undefined) setName(start.name); nameRef.current?.focus(); } }, [start.code, start.name]);
  const submit = async (e: { preventDefault: () => void }) => {
    e.preventDefault();
    const a: Action = { kind: "house.add", name, place: where, how, sort, ...(how === "count" ? { count } : how === "level" ? fillIs(level) : { words }), ...(date ? { useBy: date } : {}), ...(code ? { code } : {}), ...(note.trim() ? { note } : {}) };
    if (!(await run(a))) return;
    if (!start.walk) return onDone();
    setAdded([...added, name.trim()]);
    setName(""); setCode(""); setDate(""); setCount("1"); setWords(""); setLevel("full"); setSortPick(null); setNote("");
    nameRef.current?.focus();
  };
  return (
    <form className="kit-form kit-add" onSubmit={submit} aria-label={start.walk ? "Walk the kitchen" : "Add to the house"}>
      <div className="kit-head"><b>{start.walk ? "Walking the Kitchen" : code ? "New barcode: what is it?" : "Add to the House"}</b><IconButton label="Close" icon={<X size={14} />} onClick={onDone} /></div>
      {start.walk && <div className="muted kit-small">{added.length ? `${added.length} added: ${added.length > 4 ? "…, " : ""}${added.slice(-4).join(", ")}. Next one?` : "One thing after another. The form stays open."}</div>}
      {/* (the product's picture beside the line about it, not on a row of its own: fix 1, Neon N6) */}
      {code && <div className="kit-add-help">
        {code === start.code && <Pic code={picCodeOf(code)} ver={v.pics?.[picCodeOf(code) ?? ""] ?? start.pic} big />}
        <div className="muted kit-small">{start.name ? "Check the name the lookup found, then add it. The house remembers this barcode." : "Type its name once and the house remembers this barcode."}</div>
      </div>}
      <input ref={nameRef} className="input" autoFocus maxLength={60} placeholder={how === "words" ? "What it is (ground beef)" : "What it is (milk, ketchup, eggs)"} value={name} onChange={(e) => setName(e.target.value)} aria-label="What it is" />
      <PlacePick value={where} onPick={(p) => { setPlace(p); onPlace(p); }} />
      <HowPick value={how} onPick={setHow} />
      {how === "count" && <span className="kit-btns"><span className="kit-small">How many</span>
        <IconButton className="kit-step" label="One less" icon={<Minus size={14} />} onClick={() => setCount(String(Math.max(1, (Number(count) || 1) - 1)))} />
        <input className="input kit-count" inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value.replace(/\D/g, "").slice(0, 2))} aria-label="How many" />
        <IconButton className="kit-step" label="One more" icon={<Plus size={14} />} onClick={() => setCount(String(Math.min(99, (Number(count) || 0) + 1)))} /></span>}
      {how === "level" && <Seg label="How full it is" value={level} onChange={setLevel} options={FILL_ORDER.map((l) => ({ id: l, label: FILLS[l] }))} />}
      {how === "words" && <input className="input" maxLength={40} placeholder="About how much (about 2 lb, half a bag)" value={words} onChange={(e) => setWords(e.target.value)} aria-label="About how much" />}
      <div className="kit-grid2">
        <Field className="kit-field" label="Printed date (optional)"><input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field className="kit-field" label="Kind of food">
          <select className="select" value={sort} onChange={(e) => setSortPick(e.target.value as Sort)}>{(Object.keys(SORTS) as Sort[]).map((k) => <option key={k} value={k}>{SORTS[k]}</option>)}</select></Field>
      </div>
      <input className="input" maxLength={80} placeholder="A short note (optional), like: the spicy one" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Note" />
      {guess && <div className="muted kit-small">{guess}</div>}
      <div className="kit-btns">
        <Button kind="ghost" onClick={onDone}>{start.walk ? "Done walking" : "Cancel"}</Button>
        <Button type="submit" kind="primary" disabled={busy || !name.trim()}>{start.walk ? "Add, then the next" : "Add"}</Button>
      </div>
    </form>
  );
}

/** Barcodes scanned on the phone that the house didn't know: a name once, and it's remembered. */
const ORDER = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];
const INTO: Record<Place, string> = { fridge: "into the fridge", freezer: "into the freezer", pantry: "into the pantry", other: "somewhere else" };
/** Where and when a waiting scan was scanned, and which it was of those in the same minute (round three, A5). */
function scannedWords(v: KitchenView, u: Waiting) {
  const minute = u.at.slice(0, 16), same = v.unnamed.filter((x) => x.at.slice(0, 16) === minute), n = same.indexOf(u);
  // (a no-break space before AM or PM, so it never sits alone on a line: fix 1, Neon N7)
  const t = new Date(u.at), time = t.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: v.tz }).replace(/\s(?=[AP]M$)/, "\u00a0"), day = dayOf(u.at, v.tz);
  // ("today at 1:53 PM", "Tue, Dec 1 at 1:53 PM": never a day's number run into the hour: fix 1, Neon M6)
  return `Scanned ${u.place ? `${INTO[u.place]} ` : ""}${day === v.today ? "today" : dayLabel(day)} at ${time}${same.length > 1 ? `, ${ORDER[n] ?? `number ${n + 1}`}` : ""}`;
}
/** Barcodes scanned on the phone that the house didn't know: a name once, and it's remembered. Each is told apart by the
 *  number under its barcode, as printed, and where and when it was scanned (round three, A5). */
function Unnamed({ v }: { v: KitchenView }) {
  const { busy, run } = useHouseAct();
  const confirm = useConfirm();
  // what's typed for each scan, by that scan's own identity (never its barcode): a scan let go and scanned again is a
  // new one, whose box starts empty, and a draft goes when its scan does (final fix pass, Astra M5)
  const [typed, setNames] = useState<Record<string, string>>({});
  const here = new Set(v.unnamed.map(waitOf));
  const names = Object.fromEntries(Object.entries(typed).filter(([w]) => here.has(w)));
  const owner = ME.role === "owner" && !v.copy;
  return (
    <div className="kit-unnamed">
      <Sec level={3} label={`Scanned, Waiting for a Name · ${v.unnamed.length}`} help="Each shows the number under its barcode: match it to the package in your hand. Scan it again here and it comes up." />
      {v.unnamed.map((u, i) => { const w = waitOf(u); return (
        <form key={w} className="kit-row kit-waiting" onSubmit={async (e) => { e.preventDefault(); if (await run({ kind: "house.add", name: names[w] ?? "", code: u.code, unnamed: true, wait: w, ...(u.place ? { place: u.place } : {}) })) setNames({ ...names, [w]: "" }); }}>
          <span className="kit-waiting-what">
            <span className="kit-barcode" title="The number under the barcode">{printedCode(u)}</span>
            <span className="kit-small muted kit-block">{scannedWords(v, u)}{v.copy?.asking?.includes(u.code) ? `. Looking up its name on ${v.copy.owner || "the owner"}'s OS.` : ""}</span>
          </span>
          {/* (on the right, so the numbers line up across rows with and without one: fix 1, Neon N7) */}
          <Pic code={u.code} ver={v.pics?.[u.code]} />
          <input className="input" maxLength={60} placeholder="What is it?" value={names[w] ?? ""} onChange={(e) => setNames({ ...names, [w]: e.target.value })} aria-label={`Name for scanned thing ${i + 1}`} />
          <Button type="submit" size="sm" disabled={busy || !(names[w] ?? "").trim()}>Save</Button>
          <IconButton label={`Let go of scanned thing ${i + 1}`} title="Let it go (you can scan it again)" icon={<X size={13} />} disabled={busy} onClick={async () => { if (await confirm({ title: "Let go of this one?", body: "The scan and any name typed for it go. You can scan it again any time.", yes: "Let it go" })) void run({ kind: "unnamed.drop", code: u.code, wait: w }, "Let go. Scan it again any time to add it."); }} />
        </form>
      ); })}
      {owner && v.settings.lookup && <div className="kit-btns">
        {!v.asked?.going && <Button kind="ghost" size="sm" disabled={busy} icon={<Search size={14} />} onClick={() => run({ kind: "unnamed.lookup" } as unknown as Action)}>Look up the ones waiting</Button>}
        {v.asked && <span className="muted kit-small">{v.asked.going ? `Looking them up: ${v.asked.named} named so far, ${v.asked.going} to go.` : `Last look: ${v.asked.named} named${v.asked.wait ? `, ${v.asked.wait} still waiting` : ""}.${v.asked.limited ? " The rest wait for the next hour's lookups." : ""}${familyWaits(v.asked.family)}`}</span>}
      </div>}
    </div>
  );
}

/** After Trip done: put what was bought away (what was ticked off is in the house already; tick what else came home). */
export function PutAway({ v }: { v: KitchenView }) {
  const { busy, run } = useHouseAct();
  const last = v.lastTrip;
  // each row by its own key (two rows with one name are two: review M11)
  const left = last ? last.trip.items.map((x, n) => ({ x, key: tripKey(x, n) })).filter((r) => !r.x.got) : [];
  const gotAny = last ? last.trip.items.some((x) => x.got) : false;
  // nothing ticked while shopping: most likely all of it came home (but not what the house already had)
  const [picked, setPicked] = useState<Record<string, boolean>>(() => Object.fromEntries(left.map((r) => [r.key, !gotAny && !r.x.have])));
  // (everything was ticked in the store: it's all in the house already, nothing to ask: Neon 12)
  if (!last || last.trip.stowed || !left.length) return null;
  return (
    <div className="kit-putaway">
      <div className="kit-store-name">Put the trip away ({dayLabel(last.day)})</div>
      <div className="kit-small">{gotAny ? "What you ticked off is in the house already." : "Nothing was ticked off."} {left.length ? "Tick what else came home:" : ""}</div>
      {left.map(({ x, key }) => (
        <label key={key} className="kit-check kit-block"><input type="checkbox" checked={!!picked[key]} onChange={(e) => setPicked({ ...picked, [key]: e.target.checked })} /> {x.name}{x.wic ? " (WIC)" : ""}{x.have ? " (the house had it)" : ""}</label>
      ))}
      <div className="kit-btns">
        <Button disabled={busy} onClick={() => run({ kind: "trip.stow", week: last.week, add: left.filter((r) => picked[r.key]).map((r) => r.key) })}>Put it away</Button>
        <span className="muted kit-small">Each gets a guessed use-by.</span>
      </div>
    </div>
  );
}
