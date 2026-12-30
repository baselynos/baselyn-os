// Family → Kitchen's drawn kitchen (views/kitchen.tsx puts it on the page; docs/FAMILY-KITCHEN.md "The places, drawn"):
// the kitchen with its fridge, freezer, cabinets and under the sink to press, and each one open with what's in the house
// standing on its shelves: its own picture cut out when there is one, drained as far as it's used up, a day sticker on
// what goes bad within a week, the same things in one stack, and a shelf with more on it than fits opening on its own.
// Press a thing for the same line the list has, with a bar for how full it is, Used Up and Thrown Out under it. Which
// picture and which shelf is src/lib/kitchen-scene.ts, the same as on the phone. Only another way to see "In the House":
// the list is still there under it, and everything here goes through the same changes.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { Check, ChevronLeft, Plus, Undo2 } from "lucide-react";
import { kitchenCutUrl } from "../lib/api";
import { amountWords, FILL_ORDER, FILLS, fillIs, markOf, type Fill, type KitchenView, type Place } from "../lib/kitchen";
import { kitchenSnapshot, reloadKitchen } from "../lib/kitchen-data";
import { cutSize, DOOR_AT, DOOR_LIPS, DOOR_NAMES, FILL_AT, foodIn, frontsOf, fullness, goodFor, PLACE_ART, planShelf, ROOM_CROP, SCENE_NAMES, SHELF_AT, SHELF_NAMES, SPOTS, plateOf, roomSpots, shelve, soonestFirst, spotSays, stickerOf, tagWide, tallOf, wideOf, type Food, type Front, type ShelfAt, type Spot, type Standing } from "../lib/kitchen-scene";
import { Button, IconButton, Sec, Seg } from "../components/ui";
import { ADD_AT, ItemCard, dateWords, useHouseAct } from "./kitchen-house";

const pct = (n: number) => `${(n * 100).toFixed(2)}%`;
const art = (name: string) => `/kitchen/${name}.webp`;
/** How it looks on the shelf: its own cut-out when this OS has one, else the stock picture; how tall and wide it stands
 *  (shares of the room over a shelf), and where the food in the picture is. */
function lookOf(v: KitchenView, x: Pick<Standing, "item" | "art">): { src: string; tall: number; wide: number; food: Food; own: boolean } {
  const cut = x.item.code ? v.cuts?.[x.item.code] : undefined, src = cut && x.item.code ? kitchenCutUrl(x.item.code, cut.v) : null;
  return cut && src ? { src, ...cutSize(x.art, cut), food: cut, own: true } : { src: art(x.art), tall: tallOf(x.art), wide: wideOf(x.art), food: foodIn(x.art), own: false };
}
/** The step nearest a share of full (0 to 1). */
const stepAt = (share: number): Fill => FILL_ORDER.reduce((a, b) => (Math.abs(FILL_AT[b] - share) < Math.abs(FILL_AT[a] - share) ? b : a));

export function DrawnKitchen({ v, dinner }: { v: KitchenView; dinner: string }) {
  const [at, setAt] = useState<Place | null>(null);
  return (
    <section id="kit-places" className="kit-card kit-o0 kit-drawn" aria-label="The kitchen, drawn">
      {at ? <OnePlace key={at} v={v} place={at} onBack={() => setAt(null)} /> : <>
        <Sec label="The Kitchen" help="Press a place to open it. Everything here is also in the list under In the House." />
        <Room v={v} dinner={dinner} onPlace={setAt} />
      </>}
    </section>
  );
}

/** The kitchen itself. Its picture is cut to the part with the places in it, so the spots are worked out for that. */
function Room({ v, dinner, onPlace }: { v: KitchenView; dinner: string; onPlace: (p: Place) => void }) {
  const tall = ROOM_CROP.bottom - ROOM_CROP.top;
  const spot = (s: Spot): CSSProperties => ({ left: pct(s.x), width: pct(s.w), top: pct((s.y - ROOM_CROP.top) / tall), height: pct(s.h / tall) });
  return (
    <div className="kit-room" style={{ aspectRatio: `2 / ${(3 * tall).toFixed(3)}` }}>
      <img className="kit-room-pic" src={art(PLACE_ART.kitchen)} alt="" decoding="async" style={{ height: pct(1 / tall), top: pct(-ROOM_CROP.top / tall) }} />
      {roomSpots(v).map((s) => (
        <button key={s.place} type="button" className="kit-spot" style={spot(SPOTS[s.place])} onClick={() => onPlace(s.place)}>
          <span className="kit-tag kit-tag-big"><b>{s.soon > 0 && <i className="kit-dot kit-dot-late" />}{s.name}</b><span>{spotSays(s)}</span></span>
        </button>
      ))}
      {dinner && (
        <button type="button" className="kit-spot kit-plate" style={spot(SPOTS.dinner)} onClick={() => document.getElementById("kit-tonight")?.scrollIntoView({ block: "center", behavior: "smooth" })}>
          <img src={art(plateOf(dinner))} alt="" decoding="async" />
          <span className="kit-tag kit-tag-big"><b>Tonight</b><span>{dinner}</span></span>
        </button>
      )}
    </div>
  );
}

/** One place, open: what's in it on its shelves, the one pressed on a card under it. */
function OnePlace({ v, place, onBack }: { v: KitchenView; place: Place; onBack: () => void }) {
  const { busy, run } = useHouseAct();
  // the thing pressed, as it was then: its buttons are for that version, so one more of it added meanwhile by someone
  // else isn't used up with it (the OS refuses, and the next press is for what the card shows by then)
  const [picked, setPicked] = useState<{ id: string; rev: number } | null>(null);
  const pickNow = (id: string) => { const now = kitchenSnapshot().data?.house.find((x) => x.id === id); setPicked(now ? { id, rev: now.rev } : null); };
  // what this screen just used up or threw out, by that very marking: its Undo. Someone else's later marking of the same
  // thing isn't this screen's to take back
  const [did, setDid] = useState<{ id: string; mark: string } | null>(null);
  const [door, setDoor] = useState(false);
  const [open, setOpen] = useState<number | null>(null); // the shelf (or bin) open on its own page
  // how full the bar says it is while it's being moved, for that thing's picture (gone once the change is in)
  const [live, setLive] = useState<{ id: string; share: number } | null>(null);
  const back = useRef<HTMLButtonElement>(null), pic = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => { back.current?.focus({ preventScroll: true }); }, [open]);
  useLayoutEffect(() => {
    const el = pic.current;
    if (!el) return;
    const see = () => setSize((was) => (was.w === el.clientWidth && was.h === el.clientHeight ? was : { w: el.clientWidth, h: el.clientHeight }));
    see();
    if (typeof ResizeObserver === "undefined") return;
    const seen = new ResizeObserver(see);
    seen.observe(el);
    return () => seen.disconnect();
  }, [open, door]);
  const standing = shelve(place, v.house.filter((h) => h.place === place).sort(soonestFirst), new Set(v.soon.map((h) => h.id)));
  const names = door ? DOOR_NAMES : SHELF_NAMES[place], at = door ? DOOR_AT : SHELF_AT[place];
  const shelves = names.map((_, n) => frontsOf(standing.filter((x) => x.door === door && x.shelf === n)));
  const total = (some: readonly Standing[]) => some.reduce((n, x) => n + x.n, 0), inDoor = standing.filter((x) => x.door);
  const one = standing.find((s) => s.item.id === picked?.id), h = one?.item, full = one ? fullness(one.item, one.art) : null;
  const undo = v.lastUsed?.gone && v.lastUsed.id === did?.id && markOf(v.lastUsed.gone) === did.mark ? v.lastUsed : null;
  const pick = (id: string) => { setLive(null); if (id === picked?.id) setPicked(null); else pickNow(id); };
  const gone = async (how: "used" | "tossed") => {
    if (!picked) return;
    if (await run({ kind: "house.gone", id: picked.id, how, rev: picked.rev }, undefined, true)) {
      const last = kitchenSnapshot().data?.lastUsed;
      setDid(last?.gone && last.id === picked.id ? { id: last.id, mark: markOf(last.gone) } : null); setPicked(null);
    }
    else { await reloadKitchen(); pickNow(picked.id); }
  };
  /** The bar let go at a step: a single bottle that was only counted is kept by how full it is from now on. */
  const fillTo = async (f: Fill) => {
    if (!picked || !h) return;
    if (f !== full) {
      if (!await run(h.how === "level" ? { kind: "house.level", id: picked.id, rev: picked.rev, ...fillIs(f) } : { kind: "house.change", id: picked.id, rev: picked.rev, how: "level", ...fillIs(f) }, undefined, true)) await reloadKitchen();
      pickNow(picked.id);
    }
    setLive(null);
  };
  const thing = (f: Front, room: number, more: { name?: number; good?: boolean; still?: boolean }) => (
    <Thing key={f.front.item.id} v={v} f={f} room={room} {...more} on={f.front.item.id === picked?.id} share={live?.id === f.front.item.id ? live.share : null} onPick={() => pick(f.front.item.id)}
      drag={f.front.item.id === picked?.id && full && !busy ? { from: FILL_AT[full], move: (share) => setLive({ id: f.front.item.id, share }), end: (share) => void fillTo(stepAt(share)) } : undefined} />
  );
  return <>
    <div className="kit-drawn-head">
      <IconButton ref={back} size="lg" label={open === null ? "Back to the kitchen" : `Back to the ${door ? "door" : "shelves"}`} icon={<ChevronLeft size={18} />} onClick={() => { if (open === null) onBack(); else { setOpen(null); setPicked(null); } }} />
      <Sec label={open === null ? SCENE_NAMES[place] : names[open]} right={<Button size="sm" icon={<Plus size={14} />} onClick={() => window.dispatchEvent(new CustomEvent(ADD_AT, { detail: place }))}>{place === "other" ? "Add Something" : "Add Food"}</Button>} />
    </div>
    {place === "fridge" && open === null && (
      <Seg className="kit-door-seg" label="The shelves or the door" value={door ? "door" : "shelves"} onChange={(x) => { setDoor(x === "door"); setPicked(null); setLive(null); }}
        options={[{ id: "shelves", label: `Shelves · ${total(standing) - total(inDoor)}` }, { id: "door", label: `Door · ${total(inDoor)}` }]} />
    )}
    {open !== null ? (
      // (every one of a stack on its own here: each has its own date)
      <div className="kit-shelf-page" onClick={(e) => { if (!(e.target as Element).closest("button")) setPicked(null); }}>
        {standing.filter((x) => x.door === door && x.shelf === open).map((x) => thing({ front: x, n: x.n }, 150, { name: 150, good: true }))}
        {!shelves[open]?.length && <span className="kit-tag kit-tag-big"><b>Nothing here now</b></span>}
      </div>
    ) : (
      <div ref={pic} className={`kit-place-pic ${door ? "kit-door-pic" : ""}`} onClick={(e) => { if (!(e.target as Element).closest("button")) setPicked(null); }}>
        <img className="kit-room-pic" src={art(door ? PLACE_ART.door : PLACE_ART[place])} alt="" decoding="async" />
        {size.w > 0 && shelves.map((here, n) => (
          <Shelf key={n} v={v} at={at[n]} size={size} here={here} name={names[n]} first={place === "fridge" && !door && n === 0} lip={door ? DOOR_LIPS[n] : undefined}
            quiet={standing.length > inDoor.length} onOpen={() => { setOpen(n); setPicked(null); }} thing={thing} />
        ))}
        {!shelves.some((s) => s.length) && <span className="kit-tag kit-tag-big kit-nothing"><b>{door ? "Nothing in the door yet" : "Nothing here yet"}</b></span>}
      </div>
    )}
    {one && h ? (
      <div className="panel kit-picked" role="group" aria-label={h.name}>
        <ItemCard key={h.id} v={v} h={h} card={{ changed: () => pickNow(h.id), gone: (how) => void gone(how), bar: !!full }} />
        {full && <FillBar key={`${h.id}-bar`} name={h.name} at={live?.id === h.id ? live.share : FILL_AT[full]} color={lookOf(v, one).food.color} disabled={busy} onMove={(share) => setLive({ id: h.id, share })} onEnd={(f) => void fillTo(f)} />}
        <div className="kit-btns kit-inline">
          <Button kind="primary" disabled={busy} icon={<Check size={14} />} onClick={() => void gone("used")}>Used up</Button>
          <Button disabled={busy} onClick={() => void gone("tossed")}>Thrown out</Button>
        </div>
      </div>
    ) : undo ? (
      <div className="panel kit-picked list-row" role="status">
        <span className="list-row-main">{undo.name}: {undo.gone!.how === "tossed" ? "thrown out" : "used up"}</span>
        <Button size="sm" disabled={busy} icon={<Undo2 size={14} />} onClick={async () => { if (await run({ kind: "house.back", id: undo.id, mark: markOf(undo.gone!) }, undefined, true)) setDid(null); }}>Undo</Button>
      </div>
    ) : null}
  </>;
}

/** One shelf, or one bin of the door. Every thing with its name under it while there's room to read them; past that the
 *  shelf says what it is and how much is on it, and a press on it, or on how many more there are, opens it. */
function Shelf({ v, at, size, here, name, first, lip, quiet, onOpen, thing }: {
  v: KitchenView; at: ShelfAt; size: { w: number; h: number }; here: Front[]; name: string; first: boolean; lip?: readonly [number, number]; quiet: boolean; onOpen: () => void;
  thing: (f: Front, room: number, more: { name?: number }) => ReactNode;
}) {
  const wide = (at.right - at.left) * size.w, room = at.gap * size.h * 0.96;
  const plan = planShelf(here.map((f) => lookOf(v, f.front).wide * room), here.map((f) => tagWide(f.front.item.name)), here.map((f) => f.n), wide), packed = !plan.name;
  const more = here.length - plan.show, all = here.reduce((n, f) => n + f.n, 0);
  const box: CSSProperties = { left: pct(at.left), width: pct(at.right - at.left), top: pct(at.line - at.gap), height: pct(at.gap) };
  return <>
    {first && here.length > 0 && <span className="kit-first-glow" aria-hidden="true" style={{ top: pct(at.line - at.gap), height: pct(at.gap + 0.04) }} />}
    {first && !here.length && quiet && <span className="kit-tag kit-first-none" style={{ top: pct(at.line - 0.055) }}>Nothing to eat first</span>}
    {here.length > 0 && <div className={`kit-shelf-at ${packed ? "packed" : ""}`} style={box}>
      {packed && <button type="button" className="kit-shelf-hit" aria-label={`Open ${name}, ${all} ${all === 1 ? "thing" : "things"}`} onClick={onOpen} />}
      <div className="kit-shelf" style={packed && more > 0 ? { right: 46 } : undefined}>{here.slice(0, plan.show).map((f) => thing(f, room, { name: plan.name }))}</div>
      {more > 0 && <button type="button" className="kit-shelf-more" aria-label={`${more} more on ${name}`} onClick={onOpen}>+{more}</button>}
      {packed ? <button type="button" tabIndex={-1} aria-hidden="true" className={`kit-shelf-name ${first ? "first" : ""}`} onClick={onOpen}>{name} · {all}</button>
        : first && <button type="button" className="kit-shelf-name first corner" onClick={onOpen}>{name}</button>}
    </div>}
    {lip && here.length > 0 && <span className="kit-lip" aria-hidden="true" style={{ clipPath: `inset(${pct(lip[0])} 0 ${pct(1 - lip[1])} 0)`, backgroundImage: `url(${art(PLACE_ART.door)})` }} />}
  </>;
}

type Drag = { from: number; move: (share: number) => void; end: (share: number) => void };
/** One thing (or a stack of them) standing on a shelf: as full as it is, its sticker, how many, and its name under it.
 *  The one pressed can be dragged up and down to say how full it is, as the bar under it does. */
function Thing({ v, f, room, name, good, on, share, drag, onPick }: { v: KitchenView; f: Front; room: number; name?: number; good?: boolean; on: boolean; share: number | null; drag?: Drag; onPick: () => void }) {
  const h = f.front.item, look = lookOf(v, f.front), at = fullness(h, f.front.art), day = stickerOf(h, v.today), full = share ?? (at ? FILL_AT[at] : 1);
  const [bad, setBad] = useState(""); // (its own picture that didn't come: the stock one stands there)
  const src = bad === look.src ? art(f.front.art) : look.src, tall = Math.round(look.tall * room), wide = Math.round(look.wide * room);
  const food = 1 - (look.food.from + full * (look.food.to - look.food.from));
  const start = useRef<{ y: number; moved: boolean } | null>(null);
  const shareAt = (e: PointerEvent) => Math.max(0, Math.min(1, drag!.from + (start.current!.y - e.clientY) / (tall * (look.food.to - look.food.from))));
  const img = (cls: string, style?: CSSProperties) => <img className={cls} src={src} alt="" decoding="async" draggable={false} style={style} onError={() => { if (look.own) setBad(look.src); }} />;
  return (
    <button type="button" className={`kit-thing ${on ? "on" : ""} ${drag ? "drag" : ""}`} aria-pressed={on} style={{ width: name ? Math.max(48, wide + 6, Math.min(Math.max(tagWide(h.name), good ? tagWide(goodFor(h, v.today)) : 0), name)) : undefined }}
      aria-label={[h.name, f.n > 1 ? `${f.n} of them` : at ? FILLS[at] : amountWords(h), dateWords(h, v.today)].filter(Boolean).join(", ")}
      onClick={() => { if (start.current?.moved) start.current = null; else onPick(); }}
      onPointerDown={(e) => { start.current = null; if (drag) { start.current = { y: e.clientY, moved: false }; e.currentTarget.setPointerCapture?.(e.pointerId); } }}
      onPointerMove={(e) => { if (!drag || !start.current || !e.buttons) return; if (start.current.moved || Math.abs(e.clientY - start.current.y) > 4) { start.current.moved = true; drag.move(shareAt(e)); } }}
      onPointerUp={(e) => { if (drag && start.current?.moved) drag.end(shareAt(e)); }} onPointerCancel={() => { if (drag && start.current?.moved) drag.end(drag.from); start.current = null; }}>
      <span className="kit-thing-pic" style={{ width: wide, height: tall }}>
        {f.n > 1 && (f.n > 2 ? [2, 1] : [1]).map((i) => <span key={i} className="kit-behind" style={{ transform: `translate(${i * 7}px, ${-i * 4}px) scale(${1 - i * 0.03})` }}>{img("")}</span>)}
        {full >= 1 ? img("") : <>{img("kit-glass")}{img("kit-ghost")}{img("kit-food", { "--y": `${(food * tall).toFixed(1)}px` } as CSSProperties)}</>}
        {day && <span className={`kit-sticker ${day.tone} ${/^\d+$/.test(day.say) ? "" : "wide"}`}>{day.say}</span>}
        {f.n > 1 && <span className="kit-times">×{f.n}</span>}
      </span>
      {name ? <span className="kit-tag">{h.name}{good && goodFor(h, v.today) && <em>{goodFor(h, v.today)}</em>}</span> : null}
    </button>
  );
}

/** How full it is: a bar in the food's own color, from empty to full, that stops at each step. Arrow keys move it too. */
function FillBar({ name, at, color, disabled, onMove, onEnd }: { name: string; at: number; color: string; disabled: boolean; onMove: (share: number) => void; onEnd: (f: Fill) => void }) {
  const bar = useRef<HTMLDivElement>(null), moving = useRef(false), step = stepAt(at), low = FILL_AT[step] <= FILL_AT.low;
  const shareAt = (e: PointerEvent) => { const r = bar.current!.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left - 23) / (r.width - 46))); };
  const key = (e: KeyboardEvent) => {
    const by = ({ ArrowLeft: 1, ArrowDown: 1, ArrowRight: -1, ArrowUp: -1 } as Record<string, number>)[e.key], n = FILL_ORDER.indexOf(step);
    const to = e.key === "Home" ? "empty" : e.key === "End" ? "full" : by ? FILL_ORDER[n + by] : undefined;
    if (by || e.key === "Home" || e.key === "End") e.preventDefault();
    if (to && to !== step && !disabled) onEnd(to);
  };
  return (
    <div className="kit-fill">
      <div className="kit-fill-head"><span>How Full</span><b>{FILLS[step]}</b></div>
      <div ref={bar} className="kit-fill-bar" role="slider" tabIndex={0} aria-label={`How full: ${name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(FILL_AT[step] * 100)} aria-valuetext={FILLS[step]} aria-disabled={disabled}
        style={{ "--at": at, "--food": color } as CSSProperties} onKeyDown={key}
        onPointerDown={(e) => { if (disabled) return; moving.current = true; e.currentTarget.setPointerCapture?.(e.pointerId); onMove(shareAt(e)); }}
        onPointerMove={(e) => { if (moving.current) onMove(shareAt(e)); }}
        onPointerUp={(e) => { if (moving.current) { moving.current = false; onEnd(stepAt(shareAt(e))); } }} onPointerCancel={() => { if (moving.current) { moving.current = false; onEnd(step); } }}>
        <span className="kit-fill-food" /><span className="kit-fill-knob" />
      </div>
      <div className="kit-fill-marks" aria-hidden="true"><span>Empty</span><span>¼</span><span>½</span><span>¾</span><span>Full</span></div>
      {low && <div className="muted kit-small">It goes on the shopping list by itself.</div>}
    </div>
  );
}
