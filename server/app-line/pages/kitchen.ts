// Family → Kitchen on the phone (docs/FAMILY-KITCHEN.md). The same page on the owner's OS (the kitchen itself) and on a
// family copy (Kira OS: the kitchen that came over, with her changes on their way), read and changed through one door,
// server/kitchen-side.ts. Nothing here is made or changed by an agent: every button is one person's change through the
// same act() the OS's own Kitchen buttons use, and a look reads only (no calendar read, nothing written).
//   ""            tonight (Cooked it, Made something else, Quick dinner), the fridge clean-out's line when it's due, the
//                 week whose trip is next first (the evening before shopping that's next week), then the other
//   cleanout      the fridge clean-out: Still good, Used up or Tossed for each thing, and Done with the clean-out
//   list          the shopping list by store, each row a tick; Trip done
//   quick         Quick dinner: up to three picks, one sets tonight
//   day/<ymd>     one night: pick a dish, leftovers, eating out, something else, or clear it
//   house         in the house: use soon, the places, scanned things waiting for a name, staples running low; the scan
//                 button (an app that draws it), Type a barcode, Add something, Describe something, Add leftovers
//   house/<place> the fridge, the freezer, the pantry or other: each thing, with One more, Used up and Thrown out on a
//                 long press; scanning or adding there puts things there
//   house/item/<id> one thing: how full it is (its steps), One more, Used up, Thrown out, Rename, move it, its printed
//                 date
//   house/pick, house/<place>/pick  Pick several (round three): tick rows, then one press moves them all, or marks them
//                 used up or thrown out; the picks are this phone's own, for that page, and go after half an hour
//   house/waiting the waiting pile (round three): one place for all named next, the next one on top, a looked-up name
//                 checked with one press
//   budget        the month's food money (to look at)
// Round three also: a house row's press-and-hold has Rename and Move to the other places; a waiting scan reads as the
// number under its barcode (A5) and can be let go with no name; an app that says `can: ["details"]` gets a small form
// after a scan (docs/PAGE-SCAN.md §9), one that says "slide" a slide on a row (§10).
// Dish editing, the budget settings and loading dishes from a file stay on the OS's own Kitchen screen; the pages say so.
// A press names what the person saw: tonight's card carries the night and the dinner on it (or the cooked mark it
// shows), Clear this night and the night's Undo the same, a Quick dinner pick its night, a list row, Trip done and the
// clean-out their trip (its week's own name). The handlers pass that on as what was seen, never what's there when the
// button is pressed, so a button left open past midnight, or after someone changed the night, is refused as no longer
// there instead of acting on the next night, a replacement dinner or another trip.
import { randomBytes } from "node:crypto";
import { config } from "../../config.ts";
import * as features from "../../features.ts";
import * as kitchenCopy from "../../kitchen-copy.ts";
import * as cuts from "../../kitchen-cuts.ts";
import * as pics from "../../kitchen-pics.ts";
import { side } from "../../kitchen-side.ts";
import { addDays, dayOf as dayAt } from "../../../src/lib/family.ts";
import { partsIn, zoned } from "../../../src/lib/when.ts";
import { makeWords } from "./words.ts";
import { amountWords, available, codeOf, dinnerWords, familyWaits, fillIs, FILL_ORDER, FILLS, fillOf, isFill, itemIdFor, KitchenError, leftShown, markOf, MAX, METHODS, plainText, printedCode, waitOf, stands, PLACES, QUICK_METHODS, type Action, type Dinner, type Dish, type Fill, type HouseItem, type KitchenView, type Night, type Place, type Stamp, type Unnamed, type WeekView } from "../../../src/lib/kitchen.ts";
import { binOf, artOf, cutSize, DAY_STEPS, DOOR_NAMES, foodIn, fullness, goodFor, plateOf, roomSpots, SCENE_NAMES, SHELF_NAMES, shelve, soonestFirst, spanWords, stickerOf, type Art, type Food } from "../../../src/lib/kitchen-scene.ts";
import type { Scanned } from "../../kitchen-side.ts";
import { buttons, card, count, cut, definePage, doc, fail, fields, finder, lookup, money, pathTo, pictures, row, say, scan, section, slice, stamped, stats, text, to, words, type Done, type PageAction, type PageBlock, type FileRef, type PageCtx, type PageAct, type PageField, type PageForm } from "./kit.ts";

const TITLE = "Kitchen", GONE = "That page is no longer there. Go back and open it again.";
const YMD = /^\d{4}-\d{2}-\d{2}$/;
// a week's own name (src/lib/kitchen.ts weekId): never its shopping day, so a press can't reach another week
const WEEK = /^wk-\d{4}-\d{2}-\d{2}(-\d+)?$/;
const cap = (n: string) => n.charAt(0).toUpperCase() + n.slice(1);

function read(): KitchenView {
  let v: KitchenView | null;
  try { v = side().read(); } catch (e) { if (e instanceof KitchenError) return fail("failed", e.message); throw e; }
  if (!v) return fail("failed", "Kitchen hasn't come over to the OS yet. It comes with the Family month, so check back in a few minutes.");
  sayK = kitchenWords(v);
  return v;
}
/** Day words ("Today", "Tomorrow", "Fri", "Mon Nov 30", with the year when it's another year's) from the kitchen's own
 *  today in its own time zone, never this OS's clock or zone (on a family copy they can differ: review L2). */
function kitchenWords(v: KitchenView) {
  const [y, m, d] = v.today.split("-").map(Number);
  return makeWords(v.tz, () => +zoned(y, m, d, 12, 0, v.tz));
}
let sayK = say;
/** A day inside a sentence: "today", "tomorrow", "yesterday" in small letters, any other day as it's written. */
const dayIn = (ymd: string) => { const w = sayK.day(ymd); return /^(Today|Tomorrow|Yesterday)$/.test(w) ? w.toLowerCase() : w; };
// What a press names, as the page drew it: a row "<week or day>|<thing>" (a week by its own name), tonight's card
// "tonight|<day>|<what it showed>", a button "<button>~<week, a dinner or a cooked mark>". Anything else is out of date.
const LATE = "That's no longer there. Go back and open it again.";
function pair(id: string | undefined, head: RegExp): { at: string; what: string } {
  const all = String(id ?? ""), bar = all.indexOf("|"), at = all.slice(0, bar), what = all.slice(bar + 1);
  return bar > 0 && head.test(at) && what ? { at, what } : fail("failed", LATE);
}
const after = (id: string, mark: string) => { const at = id.split(mark)[1] ?? ""; return WEEK.test(at) ? at : fail("failed", LATE); };
/** What a button shows after its "~" (a dinner, a cooked mark), whatever's in it. */
const shownIn = (id: string) => (id.includes("~") ? id.slice(id.indexOf("~") + 1) : fail("failed", LATE));
/** A night's dinner as a press carries it, and back: what the page showed when it drew the button. */
const dinnerKey = (d: Dinner | null) => (!d ? "none" : d.kind === "dish" ? `dish:${d.dish}` : d.kind === "words" ? `words:${d.text}` : d.kind);
function dinnerFrom(key: string): Dinner | null {
  if (key === "none") return null;
  if (key === "leftovers" || key === "out") return { kind: key };
  if (key.startsWith("dish:")) return { kind: "dish", dish: key.slice(5) };
  if (key.startsWith("words:")) return { kind: "words", text: key.slice(6) };
  return fail("failed", LATE);
}
/** What tonight's card shows: the dinner on it (and its dish's version: Cooked it is for the recipe shown, review M2),
 *  or the cooked mark (by its id). */
const tonightShows = (v: KitchenView, n: Night) => (n.cooked ? `-|cooked:${n.cooked.id ?? n.cooked.at}` : `${n.dinner?.kind === "dish" ? v.dishes.find((d) => d.id === (n.dinner as { dish: string }).dish)?.rev ?? "-" : "-"}|${dinnerKey(n.dinner)}`);
function tonightOf(row: string | undefined): { day: string; rev: number | undefined; shown: string } {
  const m = /^tonight\|(\d{4}-\d{2}-\d{2})\|(\d+|-)\|(.+)$/s.exec(row ?? "");
  return m ? { day: m[1], rev: m[2] === "-" ? undefined : Number(m[2]), shown: m[3] } : fail("failed", LATE);
}
/** Whose OS it is, in words. */
const ownerName = (v: KitchenView) => v.copy?.owner || config.instance.owner || "the owner";
/** "you", or the person's name. */
const byWords = (s: Pick<Stamp, "by" | "role">, v: KitchenView) => side().mine(s, v) ? "you" : s.role === "owner" ? ownerName(v) : cap(s.by);
const nightWords = (v: KitchenView, n: Night) => n.cooked ? (n.cooked.words ?? dinnerWords(v, n.cooked.dish ? { kind: "dish", dish: n.cooked.dish } : null)) : dinnerWords(v, n.dinner);
function nightSub(v: KitchenView, n: Night) {
  if (n.cooked) return n.cooked.words && n.dinner?.kind === "dish" ? "Made something else" : "Cooked";
  if (n.locked && n.set) return side().mine(n.set, v) ? "Your pick" : `Picked by ${byWords(n.set, v)}`;
  return n.dinner ? "Suggested" : "";
}
const dishFacts = (d: Dish) => [d.cook && `${d.cook} usually makes it`, d.methods.map((m) => METHODS[m]).join(", ")].filter(Boolean).join(" · ");
const tabs = (on: string, v: KitchenView) => [
  { label: "Tonight", path: "", on: on === "" },
  { label: "List", path: "list", on: on === "list", ...(v.shop ? { count: v.shop.items.filter((i) => !i.checked && !i.have).length } : {}) },
  { label: "House", path: "house", on: on === "house" },
  { label: "Budget", path: "budget", on: on === "budget" },
];
/** On a family copy: where it came from, what's on its way, and what the owner's OS didn't take. */
function copyLines(v: KitchenView): PageBlock[] {
  const c = v.copy;
  if (!c) return [];
  const theirs = `${ownerName(v)}'s OS`, way = c.pending ? ` ${c.pending === 1 ? "1 change is" : `${c.pending} changes are`} on the way.` : "";
  return [
    text(c.stale ? `Catching up with ${theirs}. This is the kitchen as it was ${say.ago(c.at)}. Changes you make still go over once it's back.${way}` : `From ${theirs}, ${say.ago(c.at)}.${way}`, "quiet"),
    ...c.refused.map((r) => card(`${r.what} didn't go through on ${theirs}`, { tone: "alert", body: cut(r.why, 300) })),
  ];
}
const LEFTOVERS: PageAction = { id: "leftover", label: "Add leftovers", ask: { hint: "What's left over?" } };
/** Where the rest is done: the OS's own Kitchen screen (this phone's OS, which on a copy is hers). */
const onTheOs = (what: string) => text(`To ${what}, open Family, then Kitchen, on the OS.`, "quiet");
/** A use-by day in words: "use by about Thu Dec 10" when it's a guess, "use by Thu Dec 10" when a person typed it (a
 *  leftover's is the house's own 4-day rule: no "about"). */
const useBy = (h: Pick<HouseItem, "useBy" | "dated" | "sort">, today: string) => {
  if (!h.useBy) return "";
  if (h.useBy < today) return `past its date (${dayIn(h.useBy)})`;
  const about = h.dated === "guess" && h.sort !== "leftovers" ? "about " : "";
  return h.useBy === today ? `use ${about}today` : `use by ${about}${dayIn(h.useBy)}`;
};
/** A place in words inside a sentence: "the fridge", "the freezer", "the pantry", "somewhere else". */
const PLACE_WORDS: Record<Place, { to: string; into: string; nothing: string }> = {
  fridge: { to: "To the fridge", into: "the fridge", nothing: "Nothing in the fridge yet." },
  freezer: { to: "To the freezer", into: "the freezer", nothing: "Nothing in the freezer yet." },
  pantry: { to: "To the pantry", into: "the pantry", nothing: "Nothing in the pantry yet." },
  other: { to: "Somewhere else", into: "somewhere else", nothing: "Nothing kept here yet." },
};
/** The night a page is about: one the page shows (this week, next week, or tonight), never another. */
function nightOf(v: KitchenView, day: string) {
  if (!YMD.test(day)) fail("not-found", GONE);
  return lookup([v.tonight, ...(v.week?.nights ?? []), ...(v.next?.nights ?? [])].find((n) => n.day === day), "That night isn't one this page plans. Go back and open it again.");
}

// ---- the first page: tonight, the clean-out's line, the weeks ----
function weekRows(v: KitchenView, w: WeekView, title: string, fromToday: boolean): PageBlock[] {
  const nights = fromToday ? w.nights.filter((n) => n.day >= v.today) : w.nights;
  if (!nights.length) return [];
  return [
    section(title, w.trip ? "Shopping done" : `Shopping ${dayIn(w.start)}`),
    ...nights.map((n) => row(cut(nightWords(v, n), 100), {
      id: `night-${n.day}`, lead: { time: n.day === v.today ? "Today" : sayK.weekday(`${n.day}T12:00:00Z`) },
      sub: [sayK.day(n.day) === "Today" ? "" : sayK.dayHeading(n.day), nightSub(v, n)].filter(Boolean).join(" · "),
      ...(n.day === v.today ? { value: "Tonight" } : n.day < v.today ? { tone: "quiet" as const } : {}),
      ...(n.day >= addDays(v.today, -14) ? { open: to.path(pathTo("day", n.day)) } : {}),
    })),
  ];
}
function tonight() {
  const v = read(), t = v.tonight;
  const dish = t.dinner?.kind === "dish" ? v.dishes.find((d) => d.id === (t.dinner as { dish: string }).dish) : undefined;
  const canCook = !t.cooked && (t.dinner?.kind === "dish" || t.dinner?.kind === "words");
  const actions: PageAction[] = t.cooked ? [{ id: "uncook", label: "Undo Cooked it" }] : [
    ...(canCook ? [{ id: "cooked", label: "Cooked it", look: "yellow" as const }] : []),
    { id: "other", label: "Made something else", ask: { hint: "What did you make?" } },
  ];
  const co = v.cleanout?.due ? v.cleanout : null;
  // the evening before shopping, the week starting tomorrow is the one being planned: it comes first
  const nextFirst = !!v.next && !!v.week && v.shop?.week === v.next.id;
  const weeks = !v.week ? (v.next ? weekRows(v, v.next, "Your first week", false) : [])
    : nextFirst ? [...weekRows(v, v.next!, "Next Week", false), ...weekRows(v, v.week, "This Week", true)]
    : [...weekRows(v, v.week, "This Week", false), ...(v.next ? weekRows(v, v.next, "Next Week", false) : [])];
  const noDishes = !v.dishes.some((d) => !d.retired);
  return doc(TITLE, [
    ...copyLines(v),
    card(cut(nightWords(v, t), 120), {
      id: `tonight|${v.today}|${tonightShows(v, t)}`, label: `Tonight · ${sayK.day(v.today)}`,
      body: [t.cooked ? `${nightSub(v, t)}, marked by ${byWords(t.cooked, v)}` : nightSub(v, t), dish && !t.cooked ? dishFacts(dish) : ""].filter(Boolean).join("\n"),
      open: to.path(pathTo("day", v.today)), actions,
    }),
    noDishes ? text("No dishes yet. Add the dinners you make in Family, then Kitchen, on the OS, and the week fills in from them.") : null,
    ...(t.cooked ? [] : [
      row("Quick Dinner", { sub: "Air fryer, griddle or grill", open: to.path("quick") }),
      row("Change tonight", { sub: "Pick a dish, leftovers or eating out", open: to.path(pathTo("day", v.today)) }),
    ]),
    co ? row("Fridge Clean-Out", {
      sub: co.items.length ? `${count(co.items.length, "thing")} to check before shopping ${shopWhen(v, co.day)}` : "Everything's checked. Mark it done.",
      tone: "alert", open: to.path("cleanout"),
    }) : null,
    ...weeks,
    onTheOs("change dishes or the budget"),
  ], { sub: v.shop ? `Shopping ${dayIn(v.shop.day)}` : undefined, tabs: tabs("", v), actions: [LEFTOVERS], every: v.copy?.pending ? 10 : 60, data: roomData(v) });
}
const shopWhen = (v: KitchenView, day: string) => (day === addDays(v.today, 1) ? "tomorrow" : day === v.today ? "today" : `on ${sayK.day(day)}`);

// ---- the fridge clean-out ----
function cleanout() {
  const v = read(), co = v.cleanout?.due ? v.cleanout : null;
  if (!co) return doc("Fridge Clean-Out", [...copyLines(v), text("The clean-out isn't due now. It comes up the day before shopping.", "quiet")]);
  return doc("Fridge Clean-Out", [
    ...copyLines(v),
    text(co.items.length ? `Before shopping ${shopWhen(v, co.day)}. Still have this?` : "Nothing left to check.", "quiet"),
    ...co.items.slice(0, 60).map((h) => card(cut(h.name, 80), {
      id: `${co.week}|${h.id}|${h.rev}`, label: [h.kind === "leftover" ? "Leftovers" : `${PLACES[h.place]}, in since ${dayIn(h.since)}`, h.how === "level" ? `now ${amountWords(h).toLowerCase()}` : "", useBy(h, v.today)].filter(Boolean).join(" · "),
      // a thing kept by level: how full it is now is set on its own page (five steps; a card holds four buttons)
      ...(h.how === "level" ? { open: to.path(pathTo("house", "item", h.id)), body: "Tap to say how full it is now." } : {}),
      actions: [{ id: "good", label: h.how === "level" ? "Same as before" : "Still good" }, { id: "used", label: "Used up" }, { id: "tossed", label: "Tossed", look: "red" }],
    })),
    buttons({ id: `cleanoutdone~${co.week}`, label: "Done with the clean-out", look: "yellow" }),
  ], { sub: co.items.length ? `${count(co.items.length, "thing")} to check` : "All checked", every: v.copy?.pending ? 10 : 60 });
}

// ---- the shopping list ----
function list() {
  const v = read(), shop = v.shop;
  if (!shop) return doc(TITLE, [...copyLines(v), text(v.lastTrip ? `The last trip is done. The next list starts with the next week.` : "There's no shopping trip planned yet.", "quiet")], { tabs: tabs("list", v) });
  const stores = [...new Set(shop.items.map((i) => i.store))];
  const left = shop.items.filter((i) => !i.checked && !i.have).length;
  const canClose = shop.day <= addDays(v.today, 1);
  const blocks: PageBlock[] = [...copyLines(v)];
  // the small add (2026-11-29): something to get, by name, and the shopping day, from the phone too
  const adding = buttons({ id: `listadd~${shop.week}`, label: "Add to the list", ask: { hint: "What to get, like dish soap" } });
  if (adding) blocks.push(adding);
  if (!shop.picked || shop.day >= v.today) blocks.push(row(`Shopping day: ${sayK.day(shop.day)}`, { id: "shop-day", sub: shop.picked ? `Picked by ${byWords(shop.picked, v)}` : "Suggested from the Family calendar", open: to.path(pathTo("list", "day")) }));
  // WIC pays for these (marked on the OS's own screen; the phone only shows it): left out of the rough total above, and
  // "WIC" where a row's price would be
  if (shop.wic) blocks.push(text(`${shop.wic === 1 ? "1 WIC item isn't" : `${shop.wic} WIC items aren't`} counted in the total.`, "quiet"));
  const haveIt = shop.items.filter((i) => i.have).length;
  if (haveIt) blocks.push(text(`The house has ${haveIt === 1 ? "1 of these" : `${haveIt} of these`}: marked Have it, not counted in the total.`, "quiet"));
  for (const store of stores) {
    const items = shop.items.filter((i) => i.store === store);
    blocks.push(section(store || "Any Store", items.filter((i) => !i.checked && !i.have).length || "done"));
    // a row names its trip, the price and WIC mark it shows, for "running low at home" the house thing and its
    // version (an old tick never uses up a replacement: review M6), and a ticked row the tick its untick takes back
    // (k<tick>: Sol, round two). What the house has is no row to tick: Buy anyway puts it back on the list (Neon 4)
    for (const it of items) blocks.push(row(cut(it.name, 80), {
      id: `${shop.week}|${it.price ?? "none"}|${it.wic ? "wic" : "paid"}|${it.checked && it.tick ? `k${it.tick}` : it.from === "house" ? `${it.id}.${it.rev}` : "-"}|${it.key}`,
      ...(it.have ? { actions: [{ id: "anyway", label: "Buy anyway" }] } : { lead: { check: !!it.checked, act: "tick" } }),
      // (how much to get on every row that's to get, and how far what's at home goes: Neon, round two)
      sub: [it.have ? `Have it: ${it.have.what}, ${PLACE_WORDS[it.have.place].into}` : it.amount, it.part ? `Have ${it.part.what} at home, enough for ${it.part.covers} of ${it.part.of} dinners` : it.might ? `Might have it: ${cut(it.might.name, 40)}` : "", it.from === "staple" ? "Running low" : it.from === "house" ? "Running low at home" : it.from === "own" ? "Added to the list" : cut(it.dishes.join(", "), 80)].filter(Boolean).join(" · "),
      ...(it.have ? { value: "Have it", tone: "quiet" as const } : it.wic ? { value: "WIC" } : it.price !== null ? { value: money(it.price) } : {}), ...(it.checked ? { tone: "quiet" as const } : {}),
    }));
  }
  return doc(TITLE, blocks, {
    sub: [`Shopping ${dayIn(shop.day)}`, shop.items.length ? `${count(left, "item")} to get` : "", shop.items.length ? `about ${money(shop.total)}` : ""].filter(Boolean).join(" · "), tabs: tabs("list", v),
    empty: "Nothing on the list yet.",
    actions: canClose ? [{ id: `trip~${shop.week}~${shop.token}`, label: "Trip done", ask: { hint: shop.wic ? "What you paid, leaving out what WIC paid for (or leave it empty)" : "What you paid, if you have it. You can leave it empty." } }] : [],
    every: v.copy?.pending ? 10 : 30,
  });
}

// ---- the shopping day (the small add): the days it can move to, as the OS's own screen offers them ----
function shopDays(v: KitchenView): string[] {
  const shop = v.shop;
  if (!shop) return [];
  // after the last shopping day, from today, before the next one, within ten days of the suggestion (the rules say the
  // same: shop.pick)
  const w = [v.week, v.next].find((x) => x?.id === shop.week);
  const prev = w && w === v.next ? v.week?.start ?? null : null, next = w && w === v.week ? v.next?.start ?? null : null;
  let first = addDays(shop.day, -3) > v.today ? addDays(shop.day, -3) : v.today;
  if (prev && first <= prev) first = addDays(prev, 1);
  return Array.from({ length: 9 }, (_, i) => addDays(first, i)).filter((d) => (!next || d < next) && d <= addDays(shop.day, 10));
}
function shopDay() {
  const v = read(), shop = v.shop;
  if (!shop) return doc("Shopping Day", [text("There's no shopping trip planned yet.", "quiet")]);
  return doc("Shopping Day", [
    ...copyLines(v),
    text("Pick the day for this week's trip. It sticks for this week.", "quiet"),
    ...shopDays(v).map((d) => row(sayK.dayHeading(d), { id: `${shop.week}|${d}`, lead: { check: d === shop.day, act: "shopday" }, ...(d === shop.day ? { value: "Now" } : {}) })),
  ], { sub: `Now ${dayIn(shop.day)}` });
}

// ---- Quick dinner ----
function quick() {
  const v = read();
  const has = (name: string) => v.house.some((h) => h.kind !== "leftover" && available(h, v.today) && stands(v.same, name, h.name));
  const picks = v.quick.map((id) => v.dishes.find((d) => d.id === id)).filter((d): d is Dish => !!d);
  if (v.tonight.cooked) return doc("Quick Dinner", [text("Tonight is already marked as cooked.", "quiet")], { sub: "Air fryer, griddle or grill" });
  return doc("Quick Dinner", [
    ...copyLines(v),
    ...picks.map((d) => {
      const need = d.ingredients.filter((i) => !i.staple), got = need.filter((i) => has(i.name)).length;
      return card(cut(d.name, 80), {
        id: `${v.today}|${d.id}`, label: d.methods.filter((m) => QUICK_METHODS.includes(m)).map((m) => METHODS[m]).join(", "),
        body: need.length ? (got === need.length ? "Everything's in the house." : `${got} of ${need.length} in the house.`) : "",
        actions: [{ id: "quick", label: "Make this tonight" }],
      });
    }),
  ], { sub: "Air fryer, griddle or grill · what the house has first", empty: "No dishes for the air fryer, griddle or grill yet. Add one in Family, then Kitchen, on the OS." });
}

// ---- one night ----
function night(day: string, ctx: PageCtx) {
  const v = read(), n = nightOf(v, day);
  const title = n.day === v.today ? "Tonight" : sayK.dayHeading(n.day);
  const top = card(cut(nightWords(v, n), 120), { label: n.day === v.today ? `Tonight · ${sayK.day(n.day)}` : sayK.dayHeading(n.day), body: nightSub(v, n) });
  if (n.cooked) return doc(title, [...copyLines(v), top, buttons({ id: `uncook~${n.cooked.id ?? n.cooked.at}`, label: "Undo Cooked it" })], { sub: "Marked as cooked" });
  const has = finder(ctx.q);
  const is = (d: Dinner | null) => JSON.stringify(n.dinner) === JSON.stringify(d);
  const dishes = v.dishes.filter((d) => !d.retired).filter((d) => has(d.name, d.cook)).sort((a, b) => a.name.localeCompare(b.name));
  const { rows, next } = slice(dishes, ctx.cursor);
  const last = (d: Dish) => v.ahead[d.id] && v.ahead[d.id] !== n.day ? `Planned ${dayIn(v.ahead[d.id])}` : v.used[d.id] ? `Last made ${dayIn(v.used[d.id])}` : "Not made yet";
  const first = !ctx.cursor && !ctx.q; // (a search lists the dishes that match, nothing else)
  return doc(title, [
    ...(first ? [...copyLines(v), top,
      section("Other Choices"),
      row("Leftovers", { id: "leftovers", lead: { check: is({ kind: "leftovers" }), act: "pick" } }),
      row("Eating out", { id: "out", lead: { check: is({ kind: "out" }), act: "pick" } }),
      buttons(
        { id: "words", label: "Something else", ask: { hint: "What's for dinner?" } },
        ...(n.day <= v.today ? [{ id: "other", label: "Made something else", ask: { hint: "What did you make?" } }] : []),
        ...(n.dinner ? [{ id: `clear~${dinnerKey(n.dinner)}`, label: "Clear this night" }] : []),
      ),
      section("Dishes", dishes.length),
    ] : []),
    ...rows.map((d) => row(cut(d.name, 80), { id: d.id, sub: [last(d), d.cook].filter(Boolean).join(" · "), lead: { check: is({ kind: "dish", dish: d.id }), act: "pick" } })),
  ], { sub: n.dinner ? `Now: ${cut(nightWords(v, n), 60)}` : "Nothing planned yet", search: { hint: "Find a dish" }, next, empty: "No dish matches that." });
}

// ---- the house ----
const PLACE_ORDER: Place[] = ["fridge", "freezer", "pantry", "other"];
const placeIn = (p: string | undefined): Place | null => (p && (PLACE_ORDER as string[]).includes(p) ? (p as Place) : null);
/** How much, in words, for a row's right side: "3", "Half", "about 2 lb". */
const howMuch = (h: HouseItem) => cut(amountWords(h), 30);
/** Rename's box, starting with the thing's name (round three). */
const renameAsk = (h: HouseItem) => ({ hint: "What is it called?", value: cut(h.name, 60) });
/** "Move to the fridge" … for the places a thing isn't in. */
const moveLabel = (p: Place) => (p === "other" ? "Move to somewhere else" : `Move to the ${PLACES[p].toLowerCase()}`);
/** The product's own picture for a barcode (round four), as the phone opens it: one this OS keeps, its bytes handed
 *  over from here, never a path. None, or one that's changed since the page was read: nothing is drawn. (The real size
 *  goes with it, under the app's 400 KB for a row's picture: the OS keeps none over 200 KB.) */
type PicOf = (code: string | null | undefined, name: string) => FileRef | null;
const picsFor = (ctx: PageCtx, v: KitchenView): PicOf => (code, name) => {
  const ver = code ? v.pics?.[code] : undefined, e = code && ver ? pics.index().get(code) : undefined;
  if (!code || !e || e.v !== ver) return null;
  return ctx.ref.media(`pic:${code}:${ver}`, cut(name, 60), `${code}.webp`, e.size, () => { const p = pics.read(code); return p && p.v === ver ? p.bytes : null; });
};
const NO_PICS: PicOf = () => null;
/** The same picture cut out of its background, for the drawn shelves: the file, how tall and wide it stands (shares of
 *  the room over a shelf) and where the food in it is. None for a barcode a person gave the plain picture. */
type DrawnCut = { file: FileRef; tall: number; wide: number } & Food;
type CutOf = (h: { code: string | null; name: string }, art: Art) => DrawnCut | null;
const cutsFor = (ctx: PageCtx, v: KitchenView): CutOf => ({ code, name }, art) => {
  const c = code ? v.cuts?.[code] : undefined, e = code && c ? pics.index(cuts.CUTS).get(code) : undefined;
  if (!code || !c || !e || e.v !== c.v) return null;
  const file = ctx.ref.media(`cut:${code}:${c.v}`, cut(name, 60), `${code}-cut.webp`, e.size, () => { const p = pics.read(code, cuts.CUTS); return p && p.v === c.v ? p.bytes : null; });
  return file && { file, ...cutSize(art, c), from: c.from, to: c.to, color: c.color };
};
/** What the drawing says of one thing: its stock picture, its own cut-out, how full it is (and where the food is in the
 *  stock picture), its day sticker, and how long it's good in words. */
function drawnThing(v: KitchenView, h: HouseItem, art: Art, cutOf: CutOf) {
  const at = fullness(h, art), day = stickerOf(h, v.today), good = goodFor(h, v.today), own = cutOf(h, art);
  return { art, ...(own ? { cut: own } : {}), ...(at ? { fill: { at, ...foodIn(art) } } : {}), ...(day ? { day } : {}), ...(good ? { good } : {}) };
}
/** The day it's good until, for the screens that change it: today, that day, and whether it's the package's own. */
const drawnDate = (v: KitchenView, h: HouseItem) => ({ today: v.today, ...(h.useBy ? { useBy: h.useBy } : {}), typed: h.dated === "typed" });
/** How Full, one press for its steps: on a thing that shows how full it is (one kept by level, or a single bottle, jar
 *  or carton, which is kept by how full it is from then on). */
const fillAction = (h: HouseItem, id: string): PageAction[] => {
  const at = fullness(h, artOf(h));
  return at ? [{ id, label: "How full", choose: { options: FILL_ORDER.map((f) => ({ value: f, label: FILLS[f] })), value: at } }] : [];
};
const leadOf = (f: FileRef | null) => (f ? { lead: { picture: f } } : {});
// a house row: press and hold for One more, Used up, then Rename and Move to the other places as a buffer, and Thrown
// out last, apart, in red (fix 1, Neon S5); an app that slides gets Thrown out on a slide
const itemRowId = (h: HouseItem) => `item|${h.id}|${h.rev}`;
const itemRow = (v: KitchenView, h: HouseItem, pic: PicOf = NO_PICS) => row(cut(h.name, 80), {
  id: itemRowId(h), ...leadOf(pic(h.code, h.name)), sub: [h.kind === "leftover" ? "Leftovers" : "", useBy(h, v.today), h.note ? cut(h.note, 60) : ""].filter(Boolean).join(" · "),
  ...(h.how === "words" && !h.words ? {} : { value: howMuch(h) }), ...(h.useBy && h.useBy < v.today ? { tone: "alert" as const } : {}),
  open: to.path(pathTo("house", "item", h.id)),
  actions: [...(h.how === "count" ? [{ id: "more", label: "One more" }] : []), { id: "used", label: "Used up" }, ...fillAction(h, "fill"), { id: "rename", label: "Rename", ask: renameAsk(h) },
    ...PLACE_ORDER.filter((p) => p !== h.place).map((p) => ({ id: `moveto~${p}`, label: moveLabel(p) })),
    { id: "tossed", label: "Thrown out", look: "red" as const, confirm: `Throw out ${cut(h.name, 40)}?` }],
  slide: "tossed",
});
// ---- the places, drawn (docs/FAMILY-KITCHEN.md): what an app that draws the kitchen itself (`can: ["data"]`) needs
// beyond the page's rows. Only which picture and which shelf: names, dates and every button stay the rows' own, and an
// app that doesn't draw it shows the same page as a list. ----
/** The kitchen: how many things each place holds and how many to eat soon, and the plate for tonight's dinner. */
function roomData(v: KitchenView) {
  const t = v.tonight;
  const dinner = t.cooked || t.dinner?.kind === "dish" || t.dinner?.kind === "words" ? cut(nightWords(v, t), 60) : "";
  return { v: 1, scene: "kitchen", ...(dinner ? { dinner: { name: dinner, art: plateOf(dinner) } } : {}), places: roomSpots(v) };
}
/** One place: its shelves (and the fridge's door) by name, and where each row's thing stands, left to right as the rows
 *  go. `n`: how many it is; `like`: the row of the one in front of it, when the same thing is there more than once. */
function placeData(v: KitchenView, where: Place, items: HouseItem[], cutOf: CutOf) {
  const soon = new Set(v.soon.map((h) => h.id)), row = new Map(items.map((h) => [h.id, itemRowId(h)]));
  return {
    v: 1, scene: where, name: SCENE_NAMES[where], shelves: SHELF_NAMES[where], ...(where === "fridge" ? { door: DOOR_NAMES } : {}),
    stand: shelve(where, items, soon).map(({ item, art, door, shelf, n, like }) => ({
      id: row.get(item.id)!, shelf, ...(door ? { door } : {}), ...(n > 1 ? { n } : {}), ...(like ? { like: row.get(like)! } : {}), ...(soon.has(item.id) ? { soon: true } : {}), ...drawnThing(v, item, art, cutOf),
    })),
  };
}
// ---- the waiting scans (round three, A5): the number under the barcode, where and when, in the order scanned ----
const ORDER = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];
const INTO: Record<Place, string> = { fridge: "into the fridge", freezer: "into the freezer", pantry: "into the pantry", other: "somewhere else" };
/** "today at 1:53 PM", "Mon Nov 30 at 9:05 AM": in the kitchen's own time zone (fix 1, Neon M6). */
const whenIn = (v: KitchenView, at: string) => `${dayIn(dayAt(at, v.tz))} at ${new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: v.tz })}`;
/** Where and when it was scanned, and which it was of those scanned in the same minute. */
function scannedWords(v: KitchenView, u: Unnamed) {
  const minute = u.at.slice(0, 16), same = v.unnamed.filter((x) => x.at.slice(0, 16) === minute);
  const nth = same.length > 1 ? `, ${ORDER[same.indexOf(u)] ?? `number ${same.indexOf(u) + 1}`}` : "";
  return `Scanned ${u.place ? `${INTO[u.place]} ` : ""}${whenIn(v, u.at)}${nth}`;
}
const LET_GO = "Let go of this one? You can scan it again any time.";
/** Name it, and Let it go (red, asks first: fix 1, Neon M3). (Name it stays plain: the app draws one yellow button a
 *  screen, and on the waiting pile that's the place the next ones go in.) */
function waitingActions(): PageAction[] {
  return [{ id: "name", label: "Name it", ask: { hint: "What is it?" } }, { id: "drop", label: "Let it go", look: "red" as const, confirm: LET_GO }];
}
function waitingSub(v: KitchenView, u: Unnamed) {
  const asking = v.copy?.asking?.includes(u.code) ? `. Looking up its name on ${ownerName(v)}'s OS` : "";
  return `${scannedWords(v, u)}${asking}`;
}
/** A waiting scan's row: what it names is the scan itself (its identity), never only its barcode (fix 1). */
const waitingId = (u: Unnamed) => `unnamed|${u.code}|${waitOf(u)}`;
const waitingRow = (v: KitchenView, u: Unnamed, open = false, pic: PicOf = NO_PICS) => row(printedCode(u), { id: waitingId(u), sub: waitingSub(v, u), lines: 3, actions: waitingActions(), slide: "drop",
  ...leadOf(pic(u.code, `Barcode ${printedCode(u)}`)),
  ...(open ? { open: to.path("house/waiting") } : {}) });
const BARCODE_LINE = "Each shows the number printed under its barcode.";
/** The ways to add on the phone: the camera (an app that draws it), a typed barcode, a name, a description; then Pick
 *  several, when there's something to pick (fix 1, Neon M9). */
function adders(where: Place | null, hasItems: boolean): (PageBlock | null)[] {
  const into = where && where !== "other" ? PLACE_WORDS[where].into : "";
  return [
    scan("scan", into ? `Scan into ${into}` : "Scan barcodes", "Point the camera at a barcode. Each one is counted or added, one after another."),
    buttons(
      { id: "code", label: "Type a barcode", ask: { hint: "The numbers under the lines" } },
      { id: "add", label: into ? `Add something to ${into}` : "Add something", ask: { hint: "What is it? Add how many at the end, like: eggs 12" } },
      { id: "describe", label: "Describe something", ask: { hint: "What it is, then about how much, like: ground beef, about 2 lb" } },
    ),
    // (Pick several opens its own page: today's app goes there by a row)
    hasItems ? row("Pick several", { sub: "Tick things, then move them or mark them all at once", open: to.path(where ? pathTo("house", where, "pick") : "house/pick") }) : null,
  ];
}
const INLINE_WAITING = 5;
function house(ctx: PageCtx) {
  const v = read(), pic = picsFor(ctx, v);
  const low = v.staples.filter((s) => s.state !== "ok");
  const empty = !v.house.length;
  const pile = v.unnamed.length
    ? row("Name the waiting ones", { sub: v.unnamed.length > INLINE_WAITING ? `See all ${v.unnamed.length} waiting` : v.looked.length ? `${count(v.looked.length, "name")} from the lookup to check, too` : "One after another, all into one place if you like", open: to.path("house/waiting") })
    : row("Check looked-up names", { sub: "Press That's right, or fix the name", open: to.path("house/waiting") });
  return doc(TITLE, [
    ...copyLines(v),
    empty ? text("Nothing in the house list yet. Walk the kitchen once: open the fridge, the freezer and the pantry and add what's there, one thing after another. Each barcode is remembered.") : null,
    ...adders(null, !empty),
    undoLine(v),
    ...(v.soon.length ? [section("Use Soon", v.soon.length, true), ...v.soon.slice(0, 20).map((h) => itemRow(v, h, pic))] : []),
    ...(v.unnamed.length || v.looked.length ? [section(v.unnamed.length ? "Scanned, Waiting for a Name" : "Names from the Lookup to Check", v.unnamed.length || v.looked.length),
      pile,
      ...lookupLines(v),
      v.unnamed.length ? text(BARCODE_LINE, "quiet") : null,
      // (a few here; a big pile is on its own page, and a tap on one goes there: Neon N1)
      ...v.unnamed.slice(0, INLINE_WAITING).map((u) => waitingRow(v, u, true, pic))] : []),
    ...(empty ? [] : [section("By Place"), ...PLACE_ORDER.map((p) => ({ p, n: v.house.filter((h) => h.place === p).length })).filter((x) => x.n).map(({ p, n }) =>
      row(PLACES[p], { id: `place-${p}`, value: String(n), sub: placeSub(v, p), open: to.path(pathTo("house", p)) }))]),
    ...(low.length ? [section("Staples Running Low", low.length), ...low.map((s) => row(cut(s.name, 80), { value: s.state === "out" ? "Out" : "Almost out", ...(s.state === "out" ? { tone: "alert" as const } : {}) }))] : []),
    onTheOs("change a thing's kind of food, or mark a staple running low"),
  ], { tabs: tabs("house", v), actions: [LEFTOVERS], every: v.copy?.pending || v.asked?.going ? 10 : 60 });
}
/** A place's line: what in it goes bad first. */
function placeSub(v: KitchenView, p: Place) {
  const first = v.house.filter((h) => h.place === p && h.useBy).sort((a, b) => a.useBy!.localeCompare(b.useBy!))[0];
  return first ? `${cut(first.name, 40)}: ${useBy(first, v.today)}` : "";
}
/** What a batch's Undo was drawn for: its label and each mark it showed (a press after any of it changed is refused). */
const batchStamp = (b: NonNullable<KitchenView["lastBatch"]>) => stamped("b", b.id, ...b.items.map((x) => `${x.id}.${x.mark}`)).split("~")[1];
/** The newest Used up or Thrown out today has an Undo: one thing, or a whole batch from Pick several (round three). */
function undoLine(v: KitchenView) {
  if (v.lastBatch) return buttons({ id: `unbatch~${batchStamp(v.lastBatch)}`, label: `Undo: ${v.lastBatch.count} ${v.lastBatch.how === "tossed" ? "thrown out" : "used up"}` });
  return v.lastUsed?.gone ? buttons({ id: `back~${v.lastUsed.id}~${markOf(v.lastUsed.gone)}`, label: `Undo: ${cut(v.lastUsed.name, 40)} ${v.lastUsed.gone.how === "tossed" ? "thrown out" : "used up"}` }) : null;
}
/** The owner's "Look up the ones waiting" (the owner's OS, lookup on), and how it's going or how the last look went. */
function lookupLines(v: KitchenView): (PageBlock | null)[] {
  if (v.copy || !v.settings.lookup) return [];
  const a = v.asked;
  return [
    a ? text(a.going ? `Looking up the ones waiting: ${a.named} named so far, ${a.going} to go.` : `Looked up ${say.ago(a.at)}: ${a.named} named${a.wait ? `, ${a.wait} still waiting` : ""}.${a.limited ? " The rest wait for the next hour's lookups." : ""}${familyWaits(a.family)}`, "quiet") : null,
    v.unnamed.length && !a?.going ? buttons({ id: "lookupwait", label: "Look up the ones waiting" }) : null,
  ];
}
function place(where: Place, ctx: PageCtx) {
  const v = read(), pic = picsFor(ctx, v), items = v.house.filter((h) => h.place === where).sort(soonestFirst);
  return doc(PLACES[where], [
    ...copyLines(v),
    ...adders(where, items.length > 0),
    undoLine(v), // (a thing used up from its shelf is put back from there too)
    section(PLACES[where], items.length),
    ...items.map((h) => itemRow(v, h, pic)),
  ], { sub: "Press and hold a thing to rename, move, or mark it", empty: PLACE_WORDS[where].nothing, every: v.copy?.pending ? 10 : 60, data: placeData(v, where, items, cutsFor(ctx, v)) });
}
function item(id: string, ctx: PageCtx) {
  const v = read(), h = lookup(v.house.find((x) => x.id === id), "That isn't in the house list any more.");
  const at = `${h.id}~${h.rev}`, pic = picsFor(ctx, v)(h.code, h.name), picks = ctx.can("choose"), full = fullness(h, artOf(h));
  // (which picture stands on the shelf: only when there are two to pick from)
  const plain = !!h.code && v.plain.includes(h.code), two = plain ? pics.index(cuts.CUTS).has(h.code!) : !!(h.code && v.cuts?.[h.code]);
  return doc(cut(h.name, 60), [
    ...copyLines(v),
    pic ? pictures([{ file: pic }]) : null,
    fields(
      { label: "Where", value: PLACES[h.place] },
      { label: h.how === "level" ? "How full" : "How much", value: h.how === "words" ? h.words || "Not said" : amountWords(h) },
      { label: "Use by", value: h.useBy ? `${h.dated === "guess" && h.sort !== "leftovers" ? `about ${dayIn(h.useBy)}` : sayK.day(h.useBy)}${h.useBy < v.today ? ", past its date" : ""}${h.dated === "typed" ? " (the printed date)" : h.sort === "leftovers" ? "" : " (a guess)"}` : "No date" },
      { label: "In the house since", value: sayK.day(h.since) },
      { label: "Note", value: h.note ? cut(h.note, 80) : "" },
    ),
    // (one press with its steps; an app that can't show steps to pick from gets a button each, the one it's at now
    // yellow: Neon 13)
    ...(full && picks ? [buttons(...fillAction(h, `fill~${at}`))]
      : h.how === "level" ? [section("How full is it now?"), buttons(...FILL_ORDER.map((l) => ({ id: `level~${at}~${l}`, label: FILLS[l], ...(fillOf(h) === l ? { look: "yellow" as const } : {}) })))] : []),
    buttons(
      ...(h.how === "count" ? [{ id: `more~${at}`, label: "One more" }] : []),
      { id: `used~${at}`, label: "Used up" },
      { id: `rename~${at}`, label: "Rename", ask: renameAsk(h) },
    ),
    // (Thrown out on a row of its own, apart from the safe ones: it has an Undo on the house page)
    buttons({ id: `tossed~${at}`, label: "Thrown out", look: "red" as const, confirm: `Throw out ${cut(h.name, 40)}?` }),
    section("Move It"),
    buttons(...PLACE_ORDER.filter((p) => p !== h.place).map((p) => ({ id: `move~${at}~${p}`, label: PLACE_WORDS[p].to }))),
    // (filled in with the date as the box's own words read it, so sending it unchanged is taken: review L2)
    buttons(
      { id: `date~${at}`, label: h.dated === "typed" ? "Change the printed date" : "Type the printed date", ask: { hint: "As it's printed, like Dec 9 or 12/9", ...(h.dated === "typed" && h.useBy ? { value: printedWords(h.useBy, v.today) } : {}) } },
      // (no date on it: about how long, a person's own guess)
      ...(picks ? [{ id: `lasts~${at}`, label: "No date on it", choose: { options: DAY_STEPS.map((n) => ({ value: String(n), label: n ? `About ${spanWords(n)}` : "Eat it today" })) } }] : []),
      ...(two ? [{ id: `look~${at}~${plain ? "own" : "plain"}`, label: plain ? "Use its own picture" : "Use the plain picture" }] : []),
      // (the note, on today's app too: fix 1, Neon S10)
      { id: `note~${at}`, label: h.note ? "Change the note" : "Add a note", ask: { hint: "A short note, like: the spicy one", ...(h.note ? { value: cut(h.note, MAX.houseNote) } : {}) } },
    ),
  ], { sub: [h.kind === "leftover" ? "Leftovers" : "", useBy(h, v.today)].filter(Boolean).join(" · ") || undefined,
    data: { v: 1, scene: "thing", name: cut(h.name, 60), place: SCENE_NAMES[h.place], ...(h.how === "count" ? { n: h.count } : {}), ...drawnThing(v, h, artOf(h), cutsFor(ctx, v)), date: drawnDate(v, h) } });
}
// ---- Pick several (round three, A3) ----
// The picks live here, in memory: one set a phone (its pairing is one sign-in on one device), for the one page it was
// made on (another page starts afresh), each pick the thing's version as the row showed it. Untouched (no tick, no
// press) for half an hour, or after a restart of the OS, they're gone: looking at the page doesn't keep them (fix 1,
// Sol L2). A press does exactly the picks it was drawn for and then lets go of exactly those (picks made meanwhile stay:
// Sol M4); a picked thing that left the page (used up, moved) comes off the picks, said once (Neon S4).
const PICK_MS = 30 * 60_000;
type Picks = { scope: string; items: Map<string, number>; at: number; dropped: number };
const picked = new Map<string, Picks>();
export function picksFor(device: string, scope: string, now = Date.now(), touch = true): Picks {
  for (const [d, p] of picked) if (now - p.at > PICK_MS) picked.delete(d);
  let p = picked.get(device);
  if (!p || p.scope !== scope) {
    p = { scope, items: new Map(), at: now, dropped: 0 };
    picked.delete(device);
    if (picked.size >= 256) picked.delete(picked.keys().next().value!);
    picked.set(device, p);
  }
  if (touch) p.at = now;
  return p;
}
/** What the buttons on a pick page were drawn for: the picks as they stood (a press after they changed is refused). */
const pickStamp = (p: Picks) => stamped("p", ...[...p.items].map(([id, rev]) => `${id}.${rev}`).sort()).split("~")[1];
const pickScope = (where: Place | null) => (where ? `house/${where}` : "house");
const pickTitle = (where: Place | null) => (!where ? "Pick several" : where === "other" ? "Pick in Other" : `Pick in the ${PLACES[where].toLowerCase()}`);
/** "Throw out 3 things (Broccoli, Ketchup, Lettuce)?" (fix 1, Neon M2). */
function tossWords(v: KitchenView, p: Picks) {
  const names = [...p.items.keys()].map((id) => v.house.find((h) => h.id === id)?.name).filter((n): n is string => !!n).map((n) => cut(n, 30));
  const shown = names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0] ?? "";
  return `Throw out ${count(p.items.size, "thing")}${shown ? ` (${shown})` : ""}?`;
}
function pickPage(ctx: PageCtx, where: Place | null) {
  const v = read(), p = picksFor(ctx.device, pickScope(where), Date.now(), false);
  const all = v.house.filter((h) => !where || h.place === where).sort((a, b) => PLACE_ORDER.indexOf(a.place) - PLACE_ORDER.indexOf(b.place) || a.name.localeCompare(b.name));
  // a picked thing that isn't on this page any more (used up, moved) comes off the picks, and the page says so once
  const here = new Set(all.map((h) => h.id));
  for (const id of p.items.keys()) if (!here.has(id)) { p.items.delete(id); p.dropped++; }
  const gone = p.dropped;
  const { rows, next } = slice(all, ctx.cursor);
  const n = p.items.size, at = pickStamp(p);
  const first = !ctx.cursor;
  return doc(pickTitle(where), [
    ...(first ? [...copyLines(v),
      gone ? text(`${gone === 1 ? "1 thing you picked isn't" : `${gone} things you picked aren't`} here any more, so ${gone === 1 ? "it came" : "they came"} off your picks.`, "quiet") : null,
      text("Tick the things, then press one button below for all of them.", "quiet"),
      undoLine(v),
      ...(n ? [
        buttons(...PLACE_ORDER.filter((x) => x !== where).map((x) => ({ id: `bmove~${x}~${at}`, label: moveLabel(x) }))),
        buttons({ id: `bused~${at}`, label: "Used up" }, { id: `bclear~${at}`, label: "Clear the picks" }),
        // (Thrown out on a row of its own, red, naming what it throws out: Neon M2)
        buttons({ id: `btossed~${at}`, label: "Thrown out", look: "red" as const, confirm: tossWords(v, p) }),
      ] : []),
      section(where ? PLACES[where] : "In the House", all.length)] : []),
    ...rows.map((h) => {
      const was = p.items.get(h.id);
      return row(cut(h.name, 80), {
        id: `pick|${h.id}|${h.rev}`, lead: { check: was !== undefined, act: "choose" },
        sub: [where ? "" : PLACES[h.place], useBy(h, v.today), was !== undefined && was !== h.rev ? "Changed since you picked it" : ""].filter(Boolean).join(" · "),
        ...(h.how === "words" && !h.words ? {} : { value: howMuch(h) }), ...(was !== undefined && was !== h.rev ? { tone: "alert" as const } : {}),
      });
    }),
  ], { sub: n ? `${n} picked` : "Nothing picked yet", empty: where ? PLACE_WORDS[where].nothing : "Nothing in the house list yet.", next, every: 60 });
}
const pickWhere = (ctx: PageCtx): Place | null => (ctx.parts[0] === "house" && ctx.parts[1] !== "pick" ? placeIn(ctx.parts[1]) : null);
/** One press for every pick: Move to…, Used up, Thrown out. Exactly the picks the buttons were drawn for go, and only
 *  they come off the picks; the changed ones are named. */
async function pickPress(ctx: PageCtx, act: PageAct, how: "move" | "used" | "tossed") {
  const parts = act.id.split("~"), p = picksFor(ctx.device, pickScope(pickWhere(ctx)));
  if (parts.at(-1) !== pickStamp(p)) fail("failed", "Your picks changed since you opened this page. Look again.");
  if (!p.items.size) fail("failed", "Pick something first.");
  const place = how === "move" ? placeIn(parts[1]) ?? fail("failed", LATE) : undefined;
  const sent = new Map(p.items);
  p.dropped = 0;
  try {
    const r = await side().act({ kind: "house.batch", do: how, ...(place ? { place } : {}), items: [...sent].map(([id, rev]) => ({ id, rev })) });
    for (const [id, rev] of sent) if (p.items.get(id) === rev) p.items.delete(id);
    return { say: r.note ?? "Done." };
  } catch (e) {
    // (nothing went: the ones that changed come off the picks, so a second look shows what's left to press)
    if (e instanceof KitchenError) {
      const v = read();
      for (const [id, rev] of sent) if (p.items.get(id) === rev && v.house.find((h) => h.id === id)?.rev !== rev) p.items.delete(id);
      return fail("failed", e.message);
    }
    throw e;
  }
}

// ---- the waiting pile (round three, A4) ----
// Which place the next ones go in, by phone (the same half hour as the picks): every one named next goes there, else
// where it was scanned into.
const goesIn = new Map<string, { place: Place | null; at: number }>();
function placeFor(device: string, now = Date.now()) {
  for (const [d, x] of goesIn) if (now - x.at > PICK_MS) goesIn.delete(d);
  return goesIn.get(device)?.place ?? null;
}
const intoWords = (p: Place) => (p === "other" ? "somewhere else" : `into the ${PLACES[p].toLowerCase()}`);
/** A product's picture over a card (a card has no place for one in today's app): a `pictures` block, or nothing. */
const picAbove = (f: FileRef | null): PageBlock[] => { const b = f ? pictures([{ file: f }]) : null; return b ? [b] : []; };
/** What the lookup does, where its work is checked (fix 1, Neon N9: it fetches pictures too, so it says so). */
const lookupSaid = (v: KitchenView) => text(v.settings.lookup
  ? "New barcodes are looked up on Open Food Facts, for their names and pictures. Only the numbers are sent."
  : "New barcodes aren't looked up anywhere: name each one once and the house remembers it.", "quiet");
function waitingPage(ctx: PageCtx) {
  const v = read(), chosen = placeFor(ctx.device), pic = picsFor(ctx, v);
  const looked = v.looked.map((id) => v.house.find((h) => h.id === id)).filter((h): h is HouseItem => !!h);
  const [top, ...rest] = v.unnamed;
  const onlyLooked = !v.unnamed.length && looked.length > 0;
  return doc(onlyLooked ? "Check Looked-Up Names" : "Waiting for a Name", [
    ...copyLines(v),
    // (one place for every one named next: one row of buttons, the one in use yellow; only while some wait: Neon M10)
    ...(v.unnamed.length ? [section("These Go In"), buttons(
      { id: "wplace~scan", label: "Where scanned", ...(chosen === null ? { look: "yellow" as const } : {}) },
      ...PLACE_ORDER.map((p) => ({ id: `wplace~${p}`, label: p === "other" ? "Somewhere else" : PLACES[p], ...(chosen === p ? { look: "yellow" as const } : {}) })),
    )] : []),
    // (the product's picture just above a card, which can't carry one yet: fix 1, Neon N1)
    ...(top ? [section("Next to Name", v.unnamed.length),
      ...picAbove(pic(top.code, `Barcode ${printedCode(top)}`)),
      card(printedCode(top), { id: waitingId(top), label: "Next to name", body: waitingSub(v, top), actions: waitingActions() }),
      text(BARCODE_LINE, "quiet"),
      ...rest.map((u) => waitingRow(v, u, false, pic))] : []),
    ...lookupLines(v),
    ...(v.unnamed.length || looked.length ? [lookupSaid(v)] : []),
    ...(looked.length ? [section("Named by the lookup: is that right?", looked.length),
      ...looked.slice(0, 20).flatMap((h) => [...picAbove(pic(h.code, h.name)), card(cut(h.name, 80), { id: `item|${h.id}|${h.rev}`, label: `${PLACES[h.place]} · named by the lookup`,
        actions: [{ id: "lookok", label: "That's right", look: "yellow" as const }, { id: "rename", label: "Fix the name", ask: renameAsk(h) }] })])] : []),
  ], { sub: v.unnamed.length ? `${count(v.unnamed.length, "scan")} waiting${chosen ? ` · ${intoWords(chosen)}` : ""}` : looked.length ? `${count(looked.length, "name")} from the lookup to check` : "Nothing waiting",
    empty: "Nothing is waiting for a name.", every: v.copy?.pending || v.asked?.going ? 10 : 60 });
}

// ---- a form after a scan (round three, B1; docs/PAGE-SCAN.md §9): only to an app that says "details" ----
const PLACE_OPTIONS = PLACE_ORDER.map((p) => ({ value: p, label: p === "other" ? "Other" : PLACES[p] }));
const LEVEL_OPTIONS = FILL_ORDER.map((l) => ({ value: l, label: FILLS[l] }));
const HOW_OPTIONS = [{ value: "count", label: "How many" }, { value: "level", label: "How full" }];
const noteField = (value?: string): PageField => ({ kind: "text", key: "note", label: "Note (optional)", hint: "Like: the spicy one", max: MAX.houseNote, ...(value ? { value } : {}) });
/** The form for a thing a scan added or opened: its name, how much, its date (the guess shown as one), its place, a note.
 *  A single bottle, jar or carton can be said to be part full; one kept by how full asks first whether this is that one
 *  or another one (a second ranch bought before the first is gone). `drawn`: the same facts the drawn kitchen has of it,
 *  and the bin of the door it goes in. An app that draws (`draws`) may also give it the plain picture there and then. */
function thingForm(h: HouseItem, v: KitchenView, title: string, pic: PicOf = NO_PICS, cutOf: CutOf = () => null, draws = false): PageForm {
  const picture = pic(h.code, h.name), art = artOf(h), bin = binOf(h, art), n = Math.min(Math.max(h.count, 1), MAX.count);
  const many = { kind: "count", key: "count", label: "How many", value: n, min: 1, max: MAX.count } as const;
  const how: PageField[] = h.how === "level" ? [
    ...(h.code ? [{ kind: "choice", key: "which", label: "Is it the one here?", options: [{ value: "this", label: "Yes, this one" }, { value: "another", label: "No, another one" }], value: "this" } as PageField] : []),
    { kind: "choice", key: "level", label: "How full", options: LEVEL_OPTIONS, value: fillOf(h), ...(h.code ? { show: { key: "which", is: "this" } } : {}) }]
    : h.how === "words" ? [{ kind: "text", key: "words", label: "About how much", value: h.words, hint: "Like: about 2 lb", max: MAX.amount }]
    : fullness(h, art) ? [
      { kind: "choice", key: "how", label: "Keep track of it by", options: HOW_OPTIONS, value: "count" },
      { ...many, show: { key: "how", is: "count" } }, { kind: "choice", key: "level", label: "How full", options: LEVEL_OPTIONS, value: "full", show: { key: "how", is: "level" } }]
    : [many];
  return {
    act: "details", row: `item|${h.id}|${h.rev}`, title: cut(title, 200), note: "Fix anything that's off. Skip keeps it as it is.", ...(picture ? { picture } : {}),
    drawn: { v: 1, name: cut(h.name, 60), place: SCENE_NAMES[h.place], ...(bin === null ? {} : { bin }), ...drawnThing(v, h, art, cutOf), date: drawnDate(v, h) },
    fields: [
      { kind: "text", key: "name", label: "What it is", value: cut(h.name, 60), max: MAX.ingName, required: true },
      ...(draws && cutOf(h, art) ? [{ kind: "choice", key: "look", label: "Picture", options: [{ value: "own", label: "Its own" }, { value: "plain", label: "Plain" }], value: "own" } as PageField] : []), ...how,
      { kind: "date", key: "useBy", label: "Best by", ...(h.dated === "typed" && h.useBy ? { value: printedWords(h.useBy, v.today) } : h.useBy ? { guess: useBy(h, v.today) } : {}),
        hint: h.dated === "typed" ? "As it's printed, like Dec 9 or 12/9." : "As it's printed, like Dec 9 or 12/9. Leave it empty to keep the guess." },
      { kind: "choice", key: "place", label: "Where", options: PLACE_OPTIONS, value: h.place }, noteField(h.note),
    ],
    confirm: "Confirm", skip: "Skip",
  };
}
/** The form for a barcode waiting for a name: the name (needed), counted or how full, the date, the place, a note. Its row
 *  names the scan itself (its identity), so Confirm reaches that very scan, or the thing the lookup made of it. */
function waitingForm(u: Unnamed, where: Place | null, pic: PicOf = NO_PICS, today = "", cutOf: CutOf = () => null): PageForm {
  const place = where ?? u.place, picture = pic(u.code, `Barcode ${printedCode(u)}`), own = cutOf({ code: u.code, name: `Barcode ${printedCode(u)}` }, "jar");
  return {
    act: "details", row: waitingId(u), title: "New one. What is it?", note: "Confirm adds it and the house remembers it. Skip keeps it waiting for a name.", ...(picture ? { picture } : {}),
    // (no name: nobody has said what it is yet. Its own picture when there is one, else a plain jar to say how full on)
    drawn: { v: 1, ...(place ? { place: SCENE_NAMES[place] } : {}), art: "jar", ...(own ? { cut: own } : {}), fill: { at: "full", ...foodIn("jar") }, date: { today, typed: false } },
    fields: [
      { kind: "text", key: "name", label: "What it is", hint: "Like: rolled oats", max: MAX.ingName, required: true },
      { kind: "choice", key: "how", label: "Keep track of it by", options: HOW_OPTIONS, value: "count" },
      { kind: "count", key: "count", label: "How many", value: 1, min: 1, max: MAX.count, show: { key: "how", is: "count" } },
      { kind: "choice", key: "level", label: "How full", options: LEVEL_OPTIONS, value: "full", show: { key: "how", is: "level" } },
      { kind: "date", key: "useBy", label: "Best by", hint: "As it's printed, like Dec 9 or 12/9. Leave it empty and the house guesses from what it is." },
      { kind: "choice", key: "place", label: "Where", options: PLACE_OPTIONS, ...(place ? { value: place } : {}) }, noteField(),
    ],
    confirm: "Confirm", skip: "Skip",
  };
}
/** The form after this scan, if one fits: none for one more of a lot (it has its details already). Made whatever the
 *  app draws: the kit sends it only to one that draws it, so a repeat answer has it for either (fix 1, Sol L1). */
function formAfter(r: Scanned, where: Place | null, ctx: PageCtx): PageForm | undefined {
  const v = r.view ?? read(), pic = picsFor(ctx, v), cutOf = cutsFor(ctx, v);
  if (r.did && "more" in r.did) return undefined;
  const id = r.open ?? (r.did && "added" in r.did ? r.id : undefined);
  const h = id ? v.house.find((x) => x.id === id) : undefined;
  // (the scan has a mark of its own in the row: the same bottle scanned again, with nothing changed the first time, is not
  // answered as if it were that first Confirm; and that one sent again still is)
  if (h) { const form = thingForm(h, v, r.note ?? h.name, pic, cutOf, ctx.can("data")); return { ...form, row: `${form.row}|${randomBytes(4).toString("hex")}` }; }
  const wait = r.wait ?? r.waiting, u = wait ? v.unnamed.find((x) => waitOf(x) === wait) : undefined;
  return u ? waitingForm(u, where, pic, v.today, cutOf) : undefined;
}
/** How full, as a press or a form says it: one of the steps, or refused. */
const fillFrom = (v: string | undefined): Fill => (v === undefined ? "full" : isFill(v) ? v : fail("failed", "Pick how full it is."));
/** "today", "6 days", "about 6 days": how many days a person says it's good, or null when that isn't what it says. */
const daysSaid = (typed: string): number | null => { const m = /^(?:about )?(\d{1,3}) days?$/i.exec(typed.trim()); return m ? Number(m[1]) : /^(?:eat it )?today$/i.test(typed.trim()) ? 0 : null; };
const field = (act: PageAct, key: string) => (act.fields && Object.hasOwn(act.fields, key) ? act.fields[key] : undefined);
/** A form's Confirm. The kit has checked it was sent to this phone and its fields against that very form (keys, choices,
 *  ranges, lengths), answers a repeat itself, and hands on only the fields that differ from what the form SHOWED (a
 *  field sent back as it was shown, emoji and all left out, is no change: final fix pass, Astra H5); so nothing is
 *  renamed, approved or rewritten by being sent back unchanged, and each untouched field keeps what's saved. */
async function confirmDetails(ctx: PageCtx, act: PageAct): Promise<Done> {
  const v = read(), name = field(act, "name"), date = (field(act, "useBy") ?? "").trim(), note = field(act, "note");
  const place = placeIn(field(act, "place"));
  // ("about 6 days" in the date box, as the slider for food with no date writes it: a person's own guess, never a
  // printed date)
  const days = daysSaid(date), typedDate = date && days === null ? printedDate(date, v.today) : undefined;
  if (name !== undefined && !name.trim()) fail("failed", "Type what it is, then Confirm.");
  if ((act.row ?? "").startsWith("unnamed|")) {
    const [, code, wait] = (act.row ?? "").split("|");
    // (the form starts with no name, so one always comes back)
    if (!name?.trim()) fail("failed", "Type what it is, then Confirm.");
    const u = v.unnamed.find((x) => x.code === code && waitOf(x) === wait);
    const how = field(act, "how") === "level" ? "level" : "count";
    // (where, as the form showed it unless changed: this page's place, else where it was scanned)
    const goes = place ?? placeOf(ctx).place ?? u?.place ?? undefined;
    await change({ kind: "house.add", name: words(name!, 60, "Say what it is, in fewer words."), code, unnamed: true, wait, how, ...(goes ? { place: goes } : {}),
      ...(how === "count" ? { count: field(act, "count") ?? "1" } : fillIs(fillFrom(field(act, "level")))), ...(typedDate ? { useBy: typedDate } : days !== null ? { days } : {}), ...(note?.trim() ? { note } : {}) });
    return { say: `${plainText(name!)}: saved. Ready for the next one.` };
  }
  const h = thing(act);
  const count = field(act, "count"), level = field(act, "level"), amount = field(act, "words"), look = field(act, "look") === "plain" ? "plain" as const : undefined;
  // another one of a thing kept by how full it is: a new one beside it, full, counted from here on
  if (field(act, "which") === "another" && h.how === "level" && h.code) {
    const called = name !== undefined ? words(name, 60, "Say what it is, in fewer words.") : h.name;
    await change({ kind: "house.add", name: called, code: h.code, place: place ?? h.place, sort: h.sort, how: "count", count: "1", ...(typedDate ? { useBy: typedDate } : days !== null ? { days } : {}), ...(note?.trim() && note !== h.note ? { note } : {}), ...(look ? { look } : {}) });
    return { say: `${plainText(called)}: another one added. Ready for the next one.` };
  }
  const edit = {
    ...(name !== undefined ? { name: words(name, 60, "Say what it is, in fewer words.") } : {}),
    ...(h.how === "count" && field(act, "how") === "level" ? { how: "level" as const, ...fillIs(fillFrom(level)) }
      : h.how === "count" && count !== undefined && Number(count) !== h.count ? { count } : {}),
    ...(h.how === "level" && level !== undefined && level !== fillOf(h) ? fillIs(fillFrom(level)) : {}),
    ...(h.how === "words" && amount !== undefined && amount !== h.words ? { words: amount } : {}),
    ...(place && place !== h.place ? { place } : {}), ...(typedDate && !(h.dated === "typed" && h.useBy === typedDate) ? { useBy: typedDate } : days !== null ? { days } : {}),
    // (a note sent back changed: what it says now, or empty to take it off)
    ...(note !== undefined ? { note } : {}), ...(look ? { look } : {}),
  };
  if (!Object.keys(edit).length) return { say: `${plainText(h.name)}: nothing changed. Ready for the next one.` };
  await change({ kind: "house.change", id: h.id, rev: h.rev, ...edit });
  return { say: `${plainText(name ?? h.name)}: saved. Ready for the next one.` };
}
/** A form whose receipt is gone (past ten minutes, a restart of the OS): nothing in it was saved, and the scan was done
 *  already, so it never says to scan again (that would count it twice: final fix pass, Sol 3). Where to finish instead:
 *  the thing's own page, or the list of scans waiting for a name. */
const LOST = "That form was open too long, so nothing in it was saved.";
function formLost(_ctx: PageCtx, act: PageAct): Done {
  const v = read(), row = act.row ?? "";
  const at = (h: HouseItem): Done => ({ say: `${LOST} ${cap(cut(plainText(h.name), 40))} is in the house already: open it to finish there.`, link: { title: cut(h.name, 80), body: "Open it to finish what the form had.", path: pathTo("house", "item", h.id) } });
  const list = (words: string): Done => ({ say: `${LOST} ${words}`, link: { title: "Waiting for a name", body: "Open the list to name them.", path: "house/waiting" } });
  if (row.startsWith("item|")) {
    const h = v.house.find((x) => x.id === row.split("|")[1] && !x.gone);
    return h ? at(h) : { say: `${LOST} It isn't in the house any more.` };
  }
  const m = /^unnamed\|(\d{8,14})\|([a-z0-9:.TZ-]{1,60})$/.exec(row);
  if (m) {
    if (v.unnamed.some((x) => x.code === m[1] && waitOf(x) === m[2])) return list("The scan still waits for a name: open the waiting list to name it.");
    // (named meanwhile, by the owner's lookup: the thing that scan became)
    const h = v.house.find((x) => x.id === itemIdFor(m[2]) && x.code === m[1] && !x.gone);
    return h ? at(h) : list("It isn't waiting for a name any more: open the waiting list to see what is.");
  }
  return fail("failed", `${LOST} Open the page again to finish.`);
}

function budget() {
  const v = read(), b = v.budget;
  return doc(TITLE, [
    ...copyLines(v),
    stats(
      { label: "This month", value: b.amount === null ? "Not set" : money(b.amount) },
      { label: "Spent", value: money(b.spent) },
      { label: "Left", value: b.left === null ? "Not set" : money(leftShown(b)!), ...(b.left !== null && b.left < 0 ? { tone: "alert" as const } : {}) },
      { label: "This week", value: b.share === null ? "Not set" : money(b.share), ...(b.tight ? { tone: "alert" as const } : {}) },
    ),
    b.tight ? text(`A tight week: this week's share is under ${money(b.tightAt ?? 0)}, so cheaper dishes come first in the plan.`) : null,
    fields(
      { label: "Budget month", value: `${sayK.day(b.from)} to ${sayK.day(b.to)}` },
      { label: "Shopping trips left", value: String(b.weeksLeft) },
      { label: "Tossed this month", value: b.tossed ? count(b.tossed, "thing") : "" },
      { label: "Last trip", value: v.lastTrip ? `${sayK.day(v.lastTrip.day)} · ${money(v.lastTrip.trip.paid ?? v.lastTrip.trip.rough)}${v.lastTrip.trip.paid === null ? " (rough)" : ""}` : "" },
    ),
    onTheOs("change the budget or the dishes"),
  ], { tabs: tabs("budget", v) });
}

// ---- buttons: each one is the change the OS's own Kitchen button makes ----
// (the kit has already checked that the page the press names shows this button, on this row, as it stands now)
async function change(a: Action, said?: string): Promise<{ say: string }> {
  try {
    // (on a copy, the line at the top already says what's on its way to the owner's OS)
    const r = await side().act(a);
    return { say: r.note ?? said ?? "Done." };
  } catch (e) {
    if (e instanceof KitchenError) return fail("failed", e.message);
    throw e;
  }
}
// typed words sent twice (an answer lost on the way) add once: what went through is remembered for two minutes and
// answered again; the same words sent while the first is still on its way share its answer; one that was refused (the
// house full, a save that failed) is forgotten at once, so a try again is a try (Astra 17)
const typed = new Map<string, { at: number; going: Promise<{ say: string }> | null; say: string }>();
async function once(ctx: PageCtx, key: string, run: () => Promise<{ say: string }>): Promise<{ say: string }> {
  const now = Date.now(), k = `${ctx.device}\0${key}`;
  for (const [x, t] of typed) if (!t.going && now - t.at > 120_000) typed.delete(x);
  const was = typed.get(k);
  if (was?.going) return was.going;
  if (was) return { say: was.say };
  const held = { at: now, going: run() as Promise<{ say: string }> | null, say: "" };
  typed.set(k, held);
  try { const r = await held.going!; held.say = r.say; held.at = Date.now(); held.going = null; return r; }
  catch (e) { if (typed.get(k) === held) typed.delete(k); throw e; }
}
const dayFrom = (ctx: PageCtx) => ctx.parts[0] === "day" && YMD.test(ctx.parts[1] ?? "") ? ctx.parts[1] : read().today;
/** The night a press is for: tonight's card names it; on a night's own page it's the page's. */
const dayOf = (ctx: PageCtx, act: PageAct) => (act.row === undefined ? dayFrom(ctx) : tonightOf(act.row).day);
const said = (act: PageAct, limit: number, what: string) => words(act.text, limit, what);

export default definePage({
  area: "kitchen",
  // (two reads of one product are one scan, however the code is spelled: a UPC-A and its EAN-13, a UPC-E and its UPC-A)
  scanKey: (text, format) => codeOf(text, format),
  // a family copy has Kitchen once the owner's OS has sent one
  on: () => features.on("kitchen") && (!config.family.replica || kitchenCopy.here()),
  fact() {
    const v = side().read();
    if (!v) return null;
    const hour = partsIn(new Date(), v.tz).h;
    if (v.shop && v.today === addDays(v.shop.day, -1) && hour >= v.settings.remindHour) return { fact: "Shopping tomorrow" };
    const t = v.tonight;
    return { fact: t.cooked ? `Tonight: ${nightWords(v, t)} (cooked)` : t.dinner ? `Tonight: ${nightWords(v, t)}` : "Nothing planned tonight" };
  },
  actions: {
    // tonight's card names its night and the dinner on it: Cooked it is for that dinner, as the page showed it
    cooked: (ctx, act) => {
      const { day, rev, shown } = tonightOf(act.row);
      return change({ kind: "day.cooked", day, saw: dinnerFrom(shown), ...(rev !== undefined ? { rev } : {}) }, "Marked as cooked.");
    },
    // Undo names the cooked mark it undoes (on tonight's card, or the night's own page)
    uncook(ctx, act) {
      const shown = act.row === undefined ? `cooked:${shownIn(act.id)}` : tonightOf(act.row).shown;
      if (!shown.startsWith("cooked:")) fail("failed", LATE);
      return change({ kind: "day.uncook", day: dayOf(ctx, act), saw: shown.slice(7) }, "Unmarked.");
    },
    other(ctx, act) {
      const what = said(act, 80, "Say what you made, in fewer words."), day = dayOf(ctx, act);
      return once(ctx, `other:${day}:${what}`, () => change({ kind: "day.cooked", day, other: what }, "Saved."));
    },
    quick(ctx, act) {
      const { at, what } = pair(act.row, YMD);
      return change({ kind: "quick.pick", day: at, dish: lookup(read().dishes.find((d) => d.id === what && !d.retired), "That dish is no longer on the list.").id });
    },
    pick(ctx, act) {
      const day = dayFrom(ctx);
      if (act.on === false) return change({ kind: "day.set", day, dinner: null }, "Cleared.");
      const v = read();
      const dinner: Dinner = act.row === "leftovers" ? { kind: "leftovers" } : act.row === "out" ? { kind: "out" }
        : { kind: "dish", dish: lookup(v.dishes.find((d) => d.id === act.row && !d.retired), "That dish is no longer on the list.").id };
      return change({ kind: "day.set", day, dinner }, `${day === v.today ? "Tonight" : sayK.day(day)}: ${dinnerWords(v, dinner)}.`);
    },
    words(ctx, act) {
      const what = said(act, 80, "Say what's for dinner, in fewer words."), day = dayFrom(ctx);
      return change({ kind: "day.set", day, dinner: { kind: "words", text: what } }, `${day === read().today ? "Tonight" : sayK.day(day)}: ${what}.`);
    },
    // Clear this night names the dinner it clears
    clear: (ctx, act) => change({ kind: "day.set", day: dayFrom(ctx), dinner: null, saw: dinnerFrom(shownIn(act.id)) }, "Cleared."),
    good: (ctx, act) => clean(act, "good"),
    // Used up and Thrown out: a house row or one thing's own page (its id and the version the page showed), else the
    // clean-out's card
    used: (ctx, act) => (isHouse(act) ? gone(act, "used") : clean(act, "used")),
    tossed: (ctx, act) => (isHouse(act) ? gone(act, "tossed") : clean(act, "tossed")),
    // the house: a barcode from the camera (the scan button) or typed, something added by name or described
    scan: (ctx, act) => scanned(ctx, act.text ?? "", act.format, true),
    code: (ctx, act) => scanned(ctx, said(act, 40, "A barcode is the numbers under the lines.")),
    add(ctx, act) {
      const typed = said(act, 80, "Say what it is, in fewer words."), m = /^(.*?)\s+(?:x\s*)?(\d{1,2})$/i.exec(typed);
      const name = m ? m[1] : typed, n = m ? Number(m[2]) : 1;
      return once(ctx, `add:${ctx.path}:${typed}`, () => change({ kind: "house.add", name, count: n, ...placeOf(ctx) }));
    },
    describe(ctx, act) {
      const typed = said(act, 120, "Say what it is and about how much, in fewer words."), comma = typed.indexOf(",");
      const name = (comma > 0 ? typed.slice(0, comma) : typed).trim(), amount = comma > 0 ? typed.slice(comma + 1).trim() : "";
      return once(ctx, `describe:${ctx.path}:${typed}`, () => change({ kind: "house.add", name, how: "words", words: amount, ...placeOf(ctx) }));
    },
    name(ctx, act) {
      // (a row names the scan itself, by its identity: fix 1. The lib checks it inside the step that saves it.)
      const { code, wait } = waitingOf(act.row);
      const u = read().unnamed.find((x) => x.code === code && waitOf(x) === wait);
      // on the waiting pile, the place picked for all of them goes first (round three, A4)
      const goes = ctx.parts[0] === "house" && ctx.parts[1] === "waiting" ? placeFor(ctx.device) : null;
      const place = goes ?? u?.place;
      return change({ kind: "house.add", name: said(act, 60, "Say what it is, in fewer words."), code, unnamed: true, wait, ...(place ? { place } : {}) });
    },
    // Let it go, with no name typed (round three, A5): the waiting scan the row showed, by its identity
    async drop(ctx, act) {
      const { code, wait } = waitingOf(act.row);
      await change({ kind: "unnamed.drop", code, wait });
      return { say: "Let go. Scan it again any time to add it." };
    },
    // Rename: on a house row, or one thing's page (round three, A1)
    rename(ctx, act) { const h = thing(act); return change({ kind: "house.change", id: h.id, rev: h.rev, name: said(act, 60, "Say what it's called, in fewer words.") }); },
    // the note, on one thing's page (fix 1, Neon S10): empty takes it off (final fix pass, Neon S2)
    async note(ctx, act) {
      const h = thing(act), typed = act.text ?? "";
      if (typeof typed !== "string" || typed.length > MAX.houseNote || typed.includes("\0")) fail("failed", `A note is ${MAX.houseNote} letters at most.`);
      const text = typed.trim();
      await change({ kind: "house.change", id: h.id, rev: h.rev, note: text });
      return { say: text ? "Saved." : "Note taken off." };
    },
    // Move to…, from a house row's press-and-hold
    moveto(ctx, act) { const h = thing(act), p = placeIn(act.id.split("~")[1]) ?? fail("failed", LATE); return change({ kind: "house.move", id: h.id, rev: h.rev, place: p }); },
    // the waiting pile: a looked-up name is right (said so, explicitly: it becomes the family's), and where the next go
    async lookok(ctx, act) { const h = thing(act); await change({ kind: "house.change", id: h.id, rev: h.rev, approve: true }); return { say: `${h.name}: kept as its name.` }; },
    wplace(ctx, act) {
      const w = act.id.split("~")[1] ?? "", to = w === "scan" ? null : placeIn(w) ?? fail("failed", LATE);
      goesIn.set(ctx.device, { place: to, at: Date.now() });
      return { say: to === "other" ? "These go somewhere else." : to ? `These go in the ${PLACES[to].toLowerCase()}.` : "Each goes where it was scanned." };
    },
    lookupwait() {
      const going = side().lookupWaiting();
      if (going === null) return fail("failed", "Looking up barcodes is done on the owner's OS.");
      return { say: going };
    },
    // Pick several (round three, A3): a tick or an untick is what keeps the picks alive
    choose(ctx, act) {
      const { what } = pair(act.row, /^pick$/), [id, rev] = what.split("|"), p = picksFor(ctx.device, pickScope(pickWhere(ctx)));
      p.dropped = 0;
      if (act.on === false) { p.items.delete(id); return {}; }
      if (p.items.size >= MAX.batch) fail("failed", `Pick ${MAX.batch} at most, then do the rest.`);
      p.items.set(lookup(read().house.find((h) => h.id === id), "That isn't in the house list any more.").id, Number(rev));
      return {};
    },
    bmove: (ctx, act) => pickPress(ctx, act, "move"),
    bused: (ctx, act) => pickPress(ctx, act, "used"),
    btossed: (ctx, act) => pickPress(ctx, act, "tossed"),
    bclear(ctx, act) {
      const p = picksFor(ctx.device, pickScope(pickWhere(ctx)));
      if (act.id.split("~").at(-1) !== pickStamp(p)) fail("failed", "Your picks changed since you opened this page. Look again.");
      p.items.clear(); p.dropped = 0;
      return { say: "Picks cleared." };
    },
    // the batch's one Undo: the label and the marks the button was drawn for, each checked again by the rules
    unbatch(ctx, act) {
      const b = read().lastBatch;
      if (!b || act.id.split("~")[1] !== batchStamp(b)) fail("failed", LATE);
      return change({ kind: "house.unbatch", batch: b.id, items: b.items });
    },
    more(ctx, act) { const h = thing(act); return change({ kind: "house.more", id: h.id, rev: h.rev }); },
    level(ctx, act) { const h = thing(act); return change({ kind: "house.level", id: h.id, rev: h.rev, ...fillIs(fillFrom(act.id.split("~")[3])) }); },
    // How full, from the slider or its steps: a single bottle that was only counted is kept by how full it is from now on
    async fill(ctx, act) {
      const h = thing(act), f = fillFrom(act.text ?? "");
      if (h.how === "level") return change({ kind: "house.level", id: h.id, rev: h.rev, ...fillIs(f) });
      if (!fullness(h, artOf(h))) fail("failed", LATE);
      if (f === "full") return { say: `${h.name}: full.` };
      await change({ kind: "house.change", id: h.id, rev: h.rev, how: "level", ...fillIs(f) });
      return { say: `${h.name}: ${FILLS[f].toLowerCase()}.` };
    },
    // no date on it: about how many days a person says it's good
    async lasts(ctx, act) {
      const h = thing(act), n = Number(act.text);
      if (!(DAY_STEPS as readonly number[]).includes(n)) fail("failed", "Pick about how long it's good.");
      await change({ kind: "house.change", id: h.id, rev: h.rev, days: n });
      return { say: n ? `${h.name}: good for about ${spanWords(n)}.` : `${h.name}: eat it today.` };
    },
    // which picture stands on the shelf for this barcode: its own, cut out, or the plain one
    async look(ctx, act) {
      const h = thing(act), look = act.id.split("~")[3] === "plain" ? "plain" : "own";
      await change({ kind: "house.change", id: h.id, rev: h.rev, look });
      return { say: look === "plain" ? `${h.name}: the plain picture is on the shelf now.` : `${h.name}: its own picture is on the shelf now.` };
    },
    move(ctx, act) { const h = thing(act), p = placeIn(act.id.split("~")[3]) ?? fail("failed", LATE); return change({ kind: "house.move", id: h.id, rev: h.rev, place: p }); },
    async date(ctx, act) {
      const h = thing(act), d = printedDate(said(act, 40, "Type the date as it's printed, like Dec 9."), read().today);
      await change({ kind: "house.change", id: h.id, rev: h.rev, useBy: d });
      return { say: `${h.name}: use by ${dayIn(d)}.` };
    },
    // Undo names the mark it undoes, by its own id
    back(ctx, act) { const [, id, mark] = act.id.split("~"); return change({ kind: "house.back", id: id ?? "", mark: mark ?? "" }); },
    // a list row and Trip done name their trip: an old press after the trip moved or closed is no longer there
    // and a tick keeps the price and the WIC mark the row showed
    tick(ctx, act) {
      const { at, what } = pair(act.row, WEEK), m = /^(none|\d+(?:\.\d+)?)\|(wic|paid)\|(-|[^|.]+\.\d+|k[^|.]+)\|(.+)$/s.exec(what) ?? fail("failed", LATE);
      const seen = act.on === true ? { price: m[1] === "none" ? null : Number(m[1]), wic: m[2] === "wic" } : {};
      // (an untick names the tick it takes back; a tick on a running-low row, the thing and its version)
      const thing = m[3] === "-" ? {} : m[3].startsWith("k") ? (act.on === true ? fail("failed", LATE) : { tick: m[3].slice(1) })
        : { item: m[3].slice(0, m[3].lastIndexOf(".")), rev: Number(m[3].slice(m[3].lastIndexOf(".") + 1)) };
      return change({ kind: "list.check", week: at, key: m[4], done: act.on === true, ...seen, ...thing }, act.on ? "Got it." : "Back on the list.");
    },
    anyway(ctx, act) {
      const { at, what } = pair(act.row, WEEK), key = what.split("|").slice(3).join("|");
      return change({ kind: "list.anyway", week: at, key, on: true }, "Back on the list.");
    },
    trip(ctx, act) {
      const week = after(act.id, "~");
      const raw = (act.text ?? "").trim();
      if (raw && !/^\$?\s*\d{1,4}(\.\d{1,2})?$/.test(raw.replace(/,/g, ""))) fail("failed", "What you paid is a dollar amount, like 84.20. Or leave it empty.");
      // (the list as the page showed it: the trip closes only on that list, review M10)
      const list = act.id.split("~")[2];
      if (!list) fail("failed", LATE);
      return change({ kind: "trip.done", week, list, ...(raw ? { paid: raw } : {}) }, "Trip done.");
    },
    listadd(ctx, act) {
      const week = after(act.id, "~"), name = said(act, 60, "Say what to get, in fewer words.");
      // (named back as the list keeps it: Astra 10)
      return once(ctx, `listadd:${week}:${name}`, () => change({ kind: "list.add", week, name }, `${plainText(name)}: on the list.`));
    },
    shopday(ctx, act) {
      const { at, what } = pair(act.row, WEEK);
      if (!YMD.test(what)) fail("failed", LATE);
      if (act.on === false) return { say: "That's the day already." };
      return change({ kind: "shop.pick", week: at, day: what });
    },
    cleanoutdone: (ctx, act) => change({ kind: "cleanout.done", week: after(act.id, "~") }, "Clean-out done."),
    leftover(ctx, act) {
      const what = said(act, 80, "Say what the leftovers are, in fewer words.");
      return once(ctx, `leftover:${what}`, () => change({ kind: "leftover", what }));
    },
  },
  // a form's Confirm (an app that says "details"): what was just scanned, as the person corrected it
  forms: { details: confirmDetails },
  formLost,
  page(ctx) {
    const [first, id, more, extra] = ctx.parts;
    if (first === "house" && id === "pick" && !more) return pickPage(ctx, null);
    if (first === "house" && id === "waiting" && !more) return waitingPage(ctx);
    if (first === "house" && more === "pick" && !extra) return pickPage(ctx, placeIn(id) ?? fail("not-found", GONE));
    if (first === "house" && id === "item" && more && !extra) return item(more, ctx);
    if (first === "house" && id && !more) return place(placeIn(id) ?? fail("not-found", GONE), ctx);
    if (first === "list" && id === "day" && !more) return shopDay();
    if (more) return fail("not-found", GONE);
    if (!first) return tonight();
    if (first === "day" && id) return night(id, ctx);
    if (id) return fail("not-found", GONE);
    if (first === "list") return list();
    if (first === "cleanout") return cleanout();
    if (first === "quick") return quick();
    if (first === "house") return house(ctx);
    if (first === "budget") return budget();
    return fail("not-found", GONE);
  },
});

function clean(act: PageAct, answer: "good" | "used" | "tossed") {
  // the card names the thing and the version it showed (an old answer after someone changed it is refused: review H3)
  const { at, what } = pair(act.row, WEEK), [id, rev] = what.split("|"), v = read();
  const h = lookup(v.house.find((x) => x.id === id), "That isn't in the house list any more.");
  if (!/^\d+$/.test(rev ?? "")) fail("failed", LATE);
  return change({ kind: "cleanout", week: at, id: h.id, rev: Number(rev), answer }, answer === "good" ? `${h.name}: still good.` : answer === "used" ? `${h.name}: used up.` : `${h.name}: tossed.`);
}

// ---- the house's presses ----
const isHouse = (act: PageAct) => (act.row ?? "").startsWith("item|") || act.id.includes("~");
/** The thing a press names, as the page showed it: a row "item|<id>|<version>" or a button "<press>~<id>~<version>".
 *  A thing that's changed since (someone set its level, took one) is refused, never acted on as it is now. */
function thing(act: PageAct): HouseItem {
  const [id, rev] = act.row?.startsWith("item|") ? act.row.split("|").slice(1) : act.id.split("~").slice(1);
  const h = lookup(read().house.find((x) => x.id === id), "That isn't in the house list any more.");
  if (String(h.rev) !== rev) fail("failed", "Someone changed it since you opened it. Pull down and try again.");
  return h;
}
const gone = (act: PageAct, how: "used" | "tossed") => { const h = thing(act); return change({ kind: "house.gone", id: h.id, rev: h.rev, how }); };
/** Where an add from this page goes: the place the page is (house/<place>), else where that kind of food lives. */
const placeOf = (ctx: PageCtx): { place?: Place } => { const p = ctx.parts[0] === "house" ? placeIn(ctx.parts[1]) : null; return p ? { place: p } : {}; };
async function scanned(ctx: PageCtx, code: string, format?: PageAct["format"], camera = false): Promise<Done> {
  try {
    const r = await side().scan(code, placeOf(ctx).place, format);
    // a barcode already waiting: which one, in words the person can match (round three, A5)
    const v = r.view ?? read(), u = r.waiting ? v.unnamed.find((x) => waitOf(x) === r.waiting) : undefined;
    const line = u && !r.view?.copy?.asking?.includes(u.code) ? `Already waiting for a name: the one scanned ${u.place ? `${INTO[u.place]} ` : ""}${whenIn(v, u.at)}. Name it on the house page, or let it go.` : r.note ?? "Done.";
    // the form after a scan (the kit sends it only to an app that draws one)
    let form: PageForm | undefined;
    if (camera) { try { form = formAfter(r, placeOf(ctx).place ?? null, ctx); } catch { form = undefined; } }
    return { say: line, ...(form ? { form } : {}) };
  }
  catch (e) { if (e instanceof KitchenError) return fail("failed", e.message); throw e; }
}
/** A waiting row's or form's id: "unnamed|<code>|<the scan's identity>". */
function waitingOf(row: string | undefined): { code: string; wait: string } {
  const m = /^unnamed\|(\d{8,14})\|([a-z0-9:.TZ-]{1,60})$/.exec(row ?? "");
  return m ? { code: m[1], wait: m[2] } : fail("failed", LATE);
}
/** A day as a box prints it, and as printedDate reads it back: "Dec 9", with the year when it isn't this year's. */
const printedWords = (ymd: string, today: string) => `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(ymd.slice(5, 7)) - 1]} ${Number(ymd.slice(8, 10))}${ymd.slice(0, 4) === today.slice(0, 4) ? "" : ` ${ymd.slice(0, 4)}`}`;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** A date as it's printed on a box, in a few common ways ("Dec 9", "12/9", "12/9/26", "2026-12-09", "9 Dec"), as a
 *  day; without a year, the next such day from today (a printed date a little past still counts: two months back). */
export function printedDate(typed: string, today: string): string {
  const t = typed.trim().toLowerCase().replace(/[.,]/g, " ").replace(/\s+/g, " ");
  let y: number | null = null, m = 0, d = 0, x: RegExpExecArray | null;
  if ((x = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t))) [y, m, d] = [Number(x[1]), Number(x[2]), Number(x[3])];
  else if ((x = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/.exec(t))) [m, d, y] = [Number(x[1]), Number(x[2]), x[3] ? Number(x[3].length === 2 ? `20${x[3]}` : x[3]) : null];
  else if ((x = /^(?:best by |use by |exp |sell by )?([a-z]{3})[a-z]* (\d{1,2})(?: (\d{4}))?$/.exec(t)) && MONTHS.includes(x[1])) [m, d, y] = [MONTHS.indexOf(x[1]) + 1, Number(x[2]), x[3] ? Number(x[3]) : null];
  else if ((x = /^(\d{1,2}) ([a-z]{3})[a-z]*(?: (\d{4}))?$/.exec(t)) && MONTHS.includes(x[2])) [d, m, y] = [Number(x[1]), MONTHS.indexOf(x[2]) + 1, x[3] ? Number(x[3]) : null];
  else return fail("failed", "Type the date as it's printed, like Dec 9 or 12/9.");
  const mk = (yy: number) => `${yy}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const ty = Number(today.slice(0, 4));
  let out = y !== null ? mk(y) : mk(ty);
  if (y === null && out < addDays(today, -60)) out = mk(ty + 1);
  const real = new Date(`${out}T12:00:00Z`);
  if (m < 1 || m > 12 || Number.isNaN(real.getTime()) || real.toISOString().slice(0, 10) !== out) fail("failed", "That isn't a real date. Type it as it's printed, like Dec 9.");
  return out;
}
