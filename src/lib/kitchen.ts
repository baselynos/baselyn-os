// Family → Kitchen (views/kitchen.tsx, server/kitchen.ts; AGENTS.md §6t, docs/FAMILY-KITCHEN.md): the week's dinners, the
// shopping list, what's in the house, the fridge clean-out and the monthly food budget, on one page.
// The rule this whole module keeps (the last attempt had an agent remake the plan from memory every
// run, repeat the same food and overwrite Kira's edits): NOTHING here is made or changed by an agent or a model.
// Everything is saved data plus the plain rules below, and every change is one person's, under their name.
// - A week runs from its shopping day to the day before the next one. Days are kept by date, so moving a shopping day
//   only moves the line between two weeks; no dinner moves or is lost.
// - The first draft of a week is made once (two days before its shopping day), by draft(), only into empty days.
//   A dinner a person set is locked: no code ever changes it. "Fill the empty days" drafts again into empty days only.
// - The shopping list is worked out from the week's dinners every time it's read (listFor), minus what the house has,
//   plus what people added and the staples marked almost out or out. Only what people did with it is stored.
// - Shopping day: suggested from the Family calendar (suggestShop: Tuesday first, never Sunday, a free morning), or
//   Tuesday when the calendar can't be read; a person's pick sticks for that week.
// Pure: no DOM, no Node, so the server, the browser (demo mode) and the tests share it.
import { addDays, dayLabel, dayOf, YMD, type Busy } from "./family.ts";
import { partsIn, zoned } from "./when.ts";

export type Role = "owner" | "caller" | "viewer" | "family";
export type Who = { name: string; role: Role };
/** Who did something, and when. */
export type Stamp = { by: string; role: Role; at: string };

export const METHODS = {
  stove: "Stove", "rice-cooker": "Rice cooker", oven: "Oven", "air-fryer": "Air fryer", griddle: "Griddle", grill: "Grill", "slow-cooker": "Slow cooker", "no-cook": "No cooking",
} as const;
export type Method = keyof typeof METHODS;
/** What the backup cook uses on a short night (Quick dinner). */
export const QUICK_METHODS: Method[] = ["air-fryer", "griddle", "grill"];

// wic: paid for with WIC (a food benefit), so it's on the list but costs the food budget nothing; set on a dish's
// ingredient it goes with that ingredient onto every list (an older ingredient without it isn't WIC)
export type Ingredient = { name: string; amount: string; store: string; price: number | null; staple: boolean; wic?: boolean };
export type Dish = {
  id: string; name: string;
  cook: string; // who usually makes it, in words
  methods: Method[]; ingredients: Ingredient[]; note: string;
  retired: string | null; // retired (kept for its history), never deleted once it has some
  rev: number; // goes up with every edit: an edit made on an older copy is refused, never written over the newer one
  added: Stamp; changed: Stamp | null;
  // the family copy's change that last added or changed it ("<person>:<change id>"), null for anyone else's: a copy's
  // later edit of the same dish, queued before the owner's OS took this one, names it (`after`) and goes through only
  // while it's still the last change (server/kitchen-copy.ts)
  edit?: string | null;
};
export type Dinner = { kind: "dish"; dish: string } | { kind: "words"; text: string } | { kind: "leftovers" } | { kind: "out" };
/** What was really made that night: the planned dish (dish), or something else (words). */
// used: the house items cooking it used up (gone), less: the counted ones it took one of (Undo puts both back)
// id: the mark's own (Undo names it, never its time); revs: each house item's version right after cooking touched it
// (Undo is refused whole when any of them has changed since)
export type Cooked = { dish?: string; words?: string; used?: string[]; less?: string[]; id?: string; revs?: Record<string, number>; by: string; role: Role; at: string };
/** One night. `set` is the person who chose the dinner (locked); null when the plan's draft put it there. */
export type Day = { dinner: Dinner | null; set: Stamp | null; cooked: Cooked | null; cleared?: string[] };
// cleared: dishes a person took off this night; "Fill the empty days" doesn't put them back that week
export type OwnItem = { id: string; name: string; amount: string; store: string; price: number | null; added: Stamp; wic?: boolean };
// have: the house had it then ("Have it"), so it wasn't bought unless it was ticked
// key: the list row's own key (Put the trip away picks rows by it: two rows with one name stay two); a trip saved
// before keys were kept gets one from its place in the list (tripKey)
export type TripItem = { name: string; amount: string; store: string; price: number | null; got: boolean; wic?: boolean; have?: boolean; key?: string };
// stowed: someone put the trip away (what was bought is in the house, each with a use-by to fix)
export type Trip = { done: string; by: Stamp | null; paid: number | null; rough: number; items: TripItem[]; auto?: boolean; stowed?: Stamp | null };
export type Week = {
  // the week's own name, given once when it's made and never moved to another week, whatever its shopping day becomes:
  // every change, phone press and form names a week by it, never by its date (weekId)
  id: string;
  start: string; // its shopping day (YYYY-MM-DD); it runs to the day before the next week's
  picked: Stamp | null; // a person picked this shopping day: it sticks
  why: ShopWhy; // how the day was suggested, when nobody picked it
  drafted: string | null; // when the first draft ran (once)
  checked: Record<string, Checked>; // list items checked off while shopping, by item key
  moved: Record<string, string>; // list items moved to another store, by item key
  wic?: Record<string, boolean>; // a list item marked "Paid with WIC" (true) or "Not WIC" (false) for this trip only, by item key
  anyway?: Record<string, Stamp>; // the house has it, and someone said "Buy anyway" (by item key): counted again
  own: OwnItem[]; // items people added to this week's list
  trip: Trip | null; // Trip done
  cleanout: { seen: string[]; done: Stamp | null }; // the fridge clean-out before this shopping day
  reminded: string | null; // the one weekly note went out
};
/** A list item checked off: who, and what it was (so a closed trip still lists it, at the price it had when it was
 *  checked), a staple's mark before, and the house item checking it off made (unchecking takes that one back). */
export type Checked = Stamp & { name: string; store: string; price: number | null; staple?: Staple | null; house?: string; was?: string; wic?: boolean; id?: string };
// (was: the running-low house item a tick replaced with a full one; unticking brings it back. id: a staple's tick, which
// puts nothing in the house, has an id of its own: tickOf)
/** A tick as an untick names it (review H4: an untick after the row was unticked and ticked again never takes back the
 *  newer one): what it put in the house, else its own id, else (a tick from before either was kept) its time. */
export const tickOf = (c: Checked) => c.house ?? c.id ?? `t${Date.parse(c.at)}`;
// ── the house (round two, 2026-11-29: what's in the house, so the OS can say what's needed, what isn't, and what goes
// bad when) ──
export const PLACES = { fridge: "Fridge", freezer: "Freezer", pantry: "Pantry", other: "Other" } as const;
export type Place = keyof typeof PLACES;
/** How full something used a bit at a time is (drinks, spices, ketchup): five steps, never a number. */
export const LEVELS = { full: "Full", half: "Half", quarter: "Quarter", low: "Almost empty", empty: "Empty" } as const;
export type Level = keyof typeof LEVELS;
/** How full, as every screen shows it (Kira's slider, 2026-12-29): the saved steps, and Three quarters between Full and
 *  Half. That one is saved as Full with `most` beside it, so an OS from before reads the same file and shows it as Full. */
export const FILLS = { full: "Full", most: "Three quarters", half: "Half", quarter: "Quarter", low: "Almost empty", empty: "Empty" } as const;
export type Fill = keyof typeof FILLS;
export const FILL_ORDER = Object.keys(FILLS) as Fill[];
export const isFill = (v: unknown): v is Fill => typeof v === "string" && Object.hasOwn(FILLS, v);
export const fillOf = (h: { level: Level | null; most?: boolean }): Fill => ((h.level ?? "full") === "full" && h.most ? "most" : h.level ?? "full");
/** A step as a change says it. */
export const fillIs = (f: Fill): { level: Level; most?: true } => (f === "most" ? { level: "full", most: true } : { level: f });
/** How much there is: how many (count), how full (level), or in a person's own words (freezer meat: "about 2 lb"). */
export type How = "count" | "level" | "words";
/** The kinds of food the keep-time table knows. */
export const SORTS = {
  meat: "Fresh meat or chicken", fish: "Fish", milk: "Milk, yogurt or cream", eggs: "Eggs", cheese: "Cheese or butter", produce: "Fruit or vegetables",
  bread: "Bread or tortillas", leftovers: "Leftovers", drink: "Drinks", sauce: "Sauces and spreads", cans: "Cans, boxes and dry food", frozen: "Frozen food", other: "Something else",
} as const;
export type Sort = keyof typeof SORTS;
/** How many days a kind of food usually keeps, by where it's kept: the one table the guessed use-by days come from.
 *  Plain, rounded, on the safe side; a kind with no number for a place gets no guess there. A printed date a person
 *  types always wins over this. */
export const KEEP: Record<Sort, Partial<Record<Place, number>>> = {
  meat: { fridge: 2, freezer: 120 }, fish: { fridge: 2, freezer: 90 }, milk: { fridge: 7, freezer: 90 }, eggs: { fridge: 21 },
  cheese: { fridge: 21, freezer: 180 }, produce: { fridge: 5, freezer: 240, pantry: 5, other: 5 }, bread: { fridge: 10, freezer: 90, pantry: 5, other: 5 },
  leftovers: { fridge: 4, freezer: 60 }, drink: { fridge: 7, pantry: 180, other: 180 }, sauce: { fridge: 180, pantry: 365, other: 365 },
  cans: { fridge: 365, pantry: 365, other: 365 }, frozen: { freezer: 180, fridge: 2 }, other: {},
};
/** Where each kind of food usually lives (a scanned or upgraded thing with no place said goes there). */
export const HOME: Record<Sort, Place> = {
  meat: "fridge", fish: "fridge", milk: "fridge", eggs: "fridge", cheese: "fridge", produce: "fridge", leftovers: "fridge",
  bread: "pantry", drink: "pantry", sauce: "pantry", cans: "pantry", frozen: "freezer", other: "other",
};
/** Words in a name that say what kind of food it is, looked at in this order (the first kind with a word in the name
 *  wins: "frozen chicken" is frozen food, "peanut butter" a spread, "chicken broth" a can, "orange juice" a drink). A
 *  person can change it. */
export const SORT_WORDS: [Sort, string[]][] = [
  ["frozen", ["frozen", "ice cream", "popsicle", "nugget", "fries", "waffle"]],
  ["sauce", ["ketchup", "mustard", "mayo", "mayonnaise", "sauce", "salsa", "dressing", "jam", "jelly", "peanut butter", "syrup", "honey", "oil", "vinegar", "relish"]],
  ["cans", ["can", "canned", "broth", "stock", "bean", "rice", "pasta", "spaghetti", "noodle", "macaroni", "cereal", "flour", "sugar", "oat", "oatmeal", "cracker", "chip", "soup", "box", "mix"]],
  ["fish", ["fish", "salmon", "shrimp", "tilapia", "cod", "tuna steak"]],
  ["meat", ["beef", "steak", "chicken", "pork", "turkey", "sausage", "bacon", "ham", "hot dog", "lamb", "rib", "wing", "thigh", "breast", "chorizo", "carne", "meat"]],
  ["milk", ["milk", "yogurt", "cream", "half and half", "kefir"]],
  ["eggs", ["egg"]],
  ["cheese", ["cheese", "butter", "queso"]],
  ["bread", ["bread", "tortilla", "bun", "bagel", "roll", "pita"]],
  ["drink", ["juice", "soda", "water", "tea", "coffee", "lemonade", "sports drink"]],
  ["produce", ["apple", "banana", "lettuce", "tomato", "onion", "potato", "carrot", "avocado", "pepper", "spinach", "berry", "berries", "strawberries", "blueberries", "raspberries", "grape", "lemon", "lime", "cilantro", "broccoli", "cucumber", "fruit", "vegetable", "salad", "orange", "mango", "celery", "corn"]],
];
/** Who put a use-by day there: a person typed it (the printed date, never replaced), the keep-time table guessed it
 *  ("about"), or there's none. A leftover's is the house rule (LEFTOVER_DAYS), a guess too. */
export type Dated = "typed" | "guess" | "none";
// id: the mark's own (from the change that made it: on a family copy, worked out from her change's id), what Undo names
// batch: round three, the id of a batch of Used up or Thrown out made in one press (its one Undo names it)
export type Gone = { how: "used" | "tossed"; by: string; role: Role; at: string; id?: string; batch?: string };
export type HouseItem = {
  id: string; name: string; kind: "bought" | "leftover";
  added: Stamp; useBy: string | null; // its last good day
  from: string | null; // "<week start>:<item key>" when checking it off a list put it here
  gone: Gone | null;
  // round two
  place: Place; how: How; count: number; level: Level | null; words: string;
  most?: boolean; // with level "full": three quarters of it (FILLS)
  sort: Sort; dated: Dated;
  since: string; // the day it came into the house (a guessed use-by counts from it)
  code: string | null; // its barcode (digits), when it has one
  rev: number; // goes up with every change of it: a change made on an older look at it is refused
  changed: Stamp | null;
  wic?: boolean; // it came off the list as paid with WIC (history only: the next list's mark is the ingredient's own)
  // the family copy's change that last changed it ("<person>:<change id>"), null for anyone else's: a copy's later
  // change of the same thing, queued before the owner's OS took this one, names it (`after`), as dish edits do
  edit?: string | null;
  note?: string; // round three: one short line a person added ("the spicy one is on top"), shown with it
  // round four: the identities of waiting scans this thing took in besides its own (a family copy's scan of the same
  // barcode that met this one, or was counted as one more of it): a later name or Let it go for that scan finds it
  waits?: string[];
};
/** What the house remembers about a barcode a person named (so the second scan needs nobody and nothing outside):
 *  the name, how it's counted, where it lives, its kind, and how long it kept last time a date was typed for it.
 *  from: "lookup" when its name came from the outside lookup (Open Food Facts) and nobody has named it since.
 *  Round four: whoever names it last sets all of it, the owner or the family. */
// named: round four (fix pass 1, S-H4), when the name it has now was given, as the person made that rename (a family
// copy's when it was made there), and a key that settles two made at the same moment the same way on every OS: a rename
// made earlier than that, arriving later, renames its own thing only
export type Code = { name: string; how: How; place: Place; sort: Sort; keep: number | null; by: Stamp; from: "person" | "lookup"; named?: Named; look?: "plain" };
// look: "plain" when a person said the shelf shows the stock picture for it, never the product's own cut-out one
export type Named = { at: string; key: string };
/** A barcode scanned that the house didn't know, waiting for a person to type its name once. */
// printed: round three, the digits as the package prints them when they aren't the code kept (a UPC-E's 8), so the
// waiting row can show the number under the barcode the person has in their hand
// id: round three (fix 1), the waiting scan's own identity: worked out from the change that made it on a family copy
// (the same on her copy's replay, on its way and on the owner's OS), else a fresh one. Rows from before have none: their
// identity is their barcode and time (waitOf). at: when it was scanned (a copy's own scan time, kept for showing it; an
// older copy's, when her change was made there: final fix pass, A2).
// copies: the family copies (by person) whose scan parked this very row or found it waiting, when that copy names no
// waiting scan (an older copy's code): a later name or Let it go from that copy, which names none either, is taken for
// this row only (final fix pass, A2)
// aka: round four, the identities a family copy gave its own scan of this barcode when it met this one here (both
// scanned it before the two OSes met): that copy's later name or Let it go for its scan names this one
// akaAt: round four (fix pass 1, S-H3), each of those scans' own place, time and person, so a Let it go of this row's
// own scan leaves the other one waiting as it was scanned
export type Unnamed = { code: string; place: Place | null; by: string; role: Role; at: string; printed?: string; id?: string; copies?: string[]; aka?: string[]; akaAt?: Record<string, AkaScan> };
export type AkaScan = { place: Place | null; at: string; by: string; role: Role };
export type Staple = { name: string; state: "almost" | "out"; by: string; role: Role; at: string };
export type Settings = {
  budget: number | null; // the month's food money
  monthStart: number; // the day of the month the budget month starts (a Saturday or Sunday start moves to the Monday)
  tight: number | null; // a week whose fair share is under this is a tight week (cheaper dishes come first)
  morningFrom: number; morningTo: number; // a shopping morning, in hours (8 to 12)
  remindHour: number; // the weekly note goes out from this hour the evening before the shopping day (18: 6 PM), here and on a family copy
  // the owner's switch: a barcode the house hasn't seen may be looked up by name on Open Food Facts, by this OS's server,
  // sending the digits only (off unless the owner turns it on)
  lookup: boolean;
};
/** The saved file's shape. 1: round one (2026-11-28); 2: round two, the house list (2026-11-29). A file of 1 is read
 *  and brought up to 2 (upgradeV1); one of a number this code doesn't know isn't read at all. */
export const STORE_V = 2;
export type Store = {
  v: 2; dishes: Dish[]; days: Record<string, Day>; weeks: Week[]; house: HouseItem[]; staples: Record<string, Staple>; settings: Settings;
  codes: Record<string, Code>; unnamed: Unnamed[];
  // a person said a house item's name is the ingredient ("Might have it" → yes): ingredient key → item name keys
  same?: Record<string, string[]>;
  // the family copy's changes already run here ("<person>:<change id>" → when), saved with the change itself, so a
  // change pulled twice is run once (server/kitchen.ts act); never sent to a copy
  copied?: Record<string, string>;
};

export const DEFAULT_SETTINGS: Settings = { budget: null, monthStart: 5, tight: null, morningFrom: 8, morningTo: 12, remindHour: 18, lookup: false };
/** The whole-number settings and the range each one may be in (apply's "settings" and storeFrom hold them to it). */
export const SETTING_RANGE = { monthStart: [1, 28], morningFrom: [5, 12], morningTo: [7, 15], remindHour: [12, 22] } as const;
export const emptyStore = (): Store => ({ v: 2, dishes: [], days: {}, weeks: [], house: [], staples: {}, settings: { ...DEFAULT_SETTINGS }, codes: {}, unnamed: [] });
/** A store as read back from a file or as a family copy was sent it, checked whole: every collection and every field
 *  the rules rely on the right kind (a setting a whole one in its range). Anything else, null: it isn't read at all, so
 *  a file that's damaged but still parses is never taken for an emptier kitchen and saved over (final round, item 1).
 *  A round-one file (v: 1) is checked as round one wrote it, then brought up to round two (upgradeV1); a file from a
 *  newer OS (v: 3 or more) is null, never half-read. */
export function storeFrom(raw: unknown, tz = "UTC"): Store | null {
  let s = raw as any;
  if (isObj(s) && s.v === 1) {
    if (!every(s.house, isHouseV1) || !isSettingsV1(s.settings)) return null;
    s = upgradeV1(s, tz);
  }
  if (!isObj(s) || s.v !== 2) return null;
  const weeks: Week[] = Array.isArray(s.weeks) ? s.weeks : [];
  // (the weeks in order of their shopping days, each with a name of its own)
  const ok = every(s.dishes, isDish) && values(s.days, isNight) && Object.keys(s.days).every((d) => YMD.test(d)) && Array.isArray(s.weeks) && weeks.every(isWeek)
    && new Set(weeks.map((w) => w.id)).size === weeks.length && weeks.every((w, i) => i === 0 || weeks[i - 1].start < w.start)
    && every(s.house, isHouse) && new Set(s.house.map((h: HouseItem) => h.id)).size === s.house.length
    && values(s.staples, isStaple) && isSettings(s.settings) && (s.copied === undefined || values(s.copied, isTime))
    && values(s.codes, isCode) && Object.keys(s.codes).every((c) => CODE.test(c)) && every(s.unnamed, isUnnamed)
    && (s.same === undefined || values(s.same, (x) => every(x, isStr)));
  if (!ok) return null;
  uniqueWaits(s.unnamed);
  return { v: 2, dishes: s.dishes, days: s.days, weeks, house: s.house, staples: s.staples, settings: s.settings, codes: s.codes, unnamed: s.unnamed, ...(s.same ? { same: s.same } : {}), ...(s.copied ? { copied: s.copied } : {}) };
}
/** A round-one kitchen (v: 1, live from 2026-11-28 to round two) brought up to round two, on a copy (the file itself
 *  is written as round two only by the next save). Every house item gets the fields round two added, worked out by
 *  the same plain rules a new one would get: leftovers stay leftovers in the fridge with their own last good day (the
 *  4-day rule); what was bought is one of it, its kind of food guessed from its name, kept where that kind usually
 *  lives, with a guessed use-by from the day it came in (none where the table has none). Nothing is dropped. */
export function upgradeV1(old: any, tz = "UTC"): any {
  const s = structuredClone(old);
  s.v = 2;
  // round one checked only a shopping day's shape, so one sent by hand could be a day that isn't (Feb 30): it's mended
  // to the nearest real day that still sits between its neighbours, the week keeping its name and all it holds. One
  // with no real day left between them stays as it is, and the file isn't read (Sol, round two)
  if (Array.isArray(s.weeks)) s.weeks.forEach((w: any, i: number) => {
    if (!isObj(w) || !isStr(w.start) || !YMD.test(w.start) || isDate(w.start)) return;
    // (the real day nearest it: a month past 12 is that year's last day, a month of 00 its first, a day past the
    // month's last that month's last, a day of 00 the month's first)
    const [y, m, d] = w.start.split("-").map(Number), z = (n: number) => String(n).padStart(2, "0");
    const near = m > 12 ? `${y}-12-31` : m < 1 ? `${y}-01-01` : `${y}-${z(m)}-${z(Math.min(Math.max(1, d), new Date(Date.UTC(y, m, 0)).getUTCDate()))}`;
    const [before, after] = near < w.start ? [near, addDays(near, 1)] : [addDays(near, -1), near];
    const prev = s.weeks[i - 1]?.start, next = s.weeks[i + 1]?.start;
    const fits = (x: string) => (!isStr(prev) || x > prev) && (!isStr(next) || x < next);
    if (fits(before)) w.start = before;
    else if (fits(after)) w.start = after;
  });
  s.house = s.house.map((h: any) => upgradeHouse(h, tz));
  s.settings = { ...s.settings, lookup: false };
  s.codes = {};
  s.unnamed = [];
  return s;
}
/** One round-one house item as round two keeps it (upgradeV1): `since` is the day it came in, on the kitchen's own
 *  clock (`tz`). */
export function upgradeHouse(h: any, tz = "UTC"): HouseItem {
  const t = isStr(h.added?.at) ? Date.parse(h.added.at) : NaN, since = Number.isFinite(t) ? dayOf(t, tz) : "2026-11-28";
  if (h.kind === "leftover") return { ...h, place: "fridge", how: "words", count: 1, level: null, words: "", sort: "leftovers", dated: h.useBy ? "guess" : "none", since, code: null, rev: 1, changed: null };
  const sort = sortOf(h.name), place = HOME[sort], guess = h.useBy ? null : keepUntil(sort, place, since);
  return { ...h, useBy: h.useBy ?? guess, place, how: "count", count: 1, level: null, words: "", sort, dated: h.useBy ? "typed" : guess ? "guess" : "none", since, code: null, rev: 1, changed: null };
}
// ── what storeFrom checks, one kind of thing at a time ──
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const strOrNull = (v: unknown) => v === null || isStr(v);
const optBool = (v: unknown) => v === undefined || typeof v === "boolean";
const every = (v: unknown, ok: (x: any) => boolean) => Array.isArray(v) && v.every(ok);
const values = (v: unknown, ok: (x: any) => boolean) => isObj(v) && Object.values(v).every(ok);
// a day or a time the rules read is a real one (an unreal one would throw while the page is worked out, after the
// file had been written: review M16)
const isDate = (v: unknown) => isStr(v) && YMD.test(v) && Number.isFinite(Date.parse(`${v}T12:00:00Z`)) && new Date(`${v}T12:00:00Z`).toISOString().slice(0, 10) === v;
const isTime = (v: unknown) => isStr(v) && v.length <= 40 && Number.isFinite(Date.parse(v));
const timeOrNull = (v: unknown) => v === null || isTime(v);
const isAmount = (v: unknown) => v === null || (typeof v === "number" && Number.isFinite(v) && v >= 0);
const isRole = (v: unknown) => v === "owner" || v === "caller" || v === "viewer" || v === "family";
const isStamp = (v: any) => isObj(v) && isStr(v.by) && isRole(v.role) && isTime(v.at);
const isDinner = (d: any) => d === null || (isObj(d) && (d.kind === "leftovers" || d.kind === "out" || (d.kind === "dish" && isStr(d.dish)) || (d.kind === "words" && isStr(d.text))));
const isIngredient = (i: any) => isObj(i) && isStr(i.name) && isStr(i.amount) && isStr(i.store) && isAmount(i.price) && typeof i.staple === "boolean" && optBool(i.wic);
const isDish = (d: any) => isObj(d) && isStr(d.id) && isStr(d.name) && isStr(d.cook) && every(d.methods, (m) => isStr(m) && Object.hasOwn(METHODS, m)) && every(d.ingredients, isIngredient)
  && isStr(d.note) && strOrNull(d.retired) && Number.isInteger(d.rev) && isStamp(d.added) && (d.changed === null || isStamp(d.changed)) && (d.edit === undefined || strOrNull(d.edit));
const isCooked = (c: any) => c === null || (isObj(c) && (c.dish === undefined || isStr(c.dish)) && (c.words === undefined || isStr(c.words)) && (c.used === undefined || every(c.used, isStr)) && (c.less === undefined || every(c.less, isStr)) && (c.id === undefined || isStr(c.id))
  && (c.revs === undefined || values(c.revs, (r) => Number.isInteger(r))) && isStamp(c));
const isNight = (d: any) => isObj(d) && isDinner(d.dinner) && (d.set === null || isStamp(d.set)) && isCooked(d.cooked) && (d.cleared === undefined || every(d.cleared, isStr));
const isStaple = (x: any) => isStamp(x) && isStr(x.name) && (x.state === "almost" || x.state === "out");
const isChecked = (c: any) => isStamp(c) && isStr(c.name) && isStr(c.store) && isAmount(c.price) && (c.staple === undefined || c.staple === null || isStaple(c.staple)) && (c.house === undefined || isStr(c.house)) && (c.was === undefined || isStr(c.was)) && optBool(c.wic) && (c.id === undefined || isStr(c.id));
const isOwnItem = (o: any) => isObj(o) && isStr(o.id) && isStr(o.name) && isStr(o.amount) && isStr(o.store) && isAmount(o.price) && isStamp(o.added) && optBool(o.wic);
const isTripItem = (x: any) => isObj(x) && isStr(x.name) && isStr(x.amount) && isStr(x.store) && isAmount(x.price) && typeof x.got === "boolean" && optBool(x.wic) && optBool(x.have) && (x.key === undefined || isStr(x.key));
const isTrip = (t: any) => t === null || (isObj(t) && isTime(t.done) && (t.by === null || isStamp(t.by)) && isAmount(t.paid) && typeof t.rough === "number" && Number.isFinite(t.rough) && every(t.items, isTripItem) && optBool(t.auto) && (t.stowed === undefined || t.stowed === null || isStamp(t.stowed)));
const isWeek = (w: any) => isObj(w) && isStr(w.id) && isDate(w.start) && (w.picked === null || isStamp(w.picked)) && isStr(w.why) && Object.hasOwn(SHOP_WHY, w.why) && timeOrNull(w.drafted)
  && values(w.checked, isChecked) && values(w.moved, isStr) && (w.wic === undefined || values(w.wic, (x) => typeof x === "boolean")) && (w.anyway === undefined || values(w.anyway, isStamp)) && every(w.own, isOwnItem) && isTrip(w.trip)
  && isObj(w.cleanout) && every(w.cleanout.seen, isStr) && (w.cleanout.done === null || isStamp(w.cleanout.done)) && timeOrNull(w.reminded);
// (round one's house item, as a v: 1 file has it; upgradeHouse brings it up)
const isHouseV1 = (h: any) => isObj(h) && isStr(h.id) && isStr(h.name) && (h.kind === "bought" || h.kind === "leftover") && isStamp(h.added) && (h.useBy === null || isDate(h.useBy)) && strOrNull(h.from)
  && (h.gone === null || (isStamp(h.gone) && (h.gone.how === "used" || h.gone.how === "tossed") && (h.gone.id === undefined || isStr(h.gone.id)) && (h.gone.batch === undefined || isStr(h.gone.batch))));
const isPlace = (v: unknown) => isStr(v) && Object.hasOwn(PLACES, v);
const isLevel = (v: unknown) => isStr(v) && Object.hasOwn(LEVELS, v);
const isSort = (v: unknown) => isStr(v) && Object.hasOwn(SORTS, v);
const isHow = (v: unknown) => v === "count" || v === "level" || v === "words";
const isHouse = (h: any) => isHouseV1(h) && isPlace(h.place) && isHow(h.how) && Number.isInteger(h.count) && h.count >= 0 && h.count <= MAX.count
  && (h.how === "level" ? isLevel(h.level) : h.level === null) && optBool(h.most) && isStr(h.words) && h.words.length <= MAX.amount && isSort(h.sort)
  && (h.dated === "typed" || h.dated === "guess" || h.dated === "none") && (h.dated === "none") === (h.useBy === null) && isDate(h.since)
  && (h.code === null || (isStr(h.code) && CODE.test(h.code))) && Number.isInteger(h.rev) && h.rev >= 1 && (h.changed === null || isStamp(h.changed)) && optBool(h.wic) && (h.edit === undefined || strOrNull(h.edit))
  && (h.note === undefined || (isStr(h.note) && h.note.length <= MAX.houseNote)) && waitList(h.waits);
const isCode = (c: any) => isObj(c) && isStr(c.name) && c.name.length > 0 && c.name.length <= MAX.ingName && isHow(c.how) && isPlace(c.place) && isSort(c.sort)
  && (c.keep === null || (Number.isInteger(c.keep) && c.keep >= 0 && c.keep <= MAX.keep)) && isStamp(c.by) && (c.from === "person" || c.from === "lookup")
  && (c.named === undefined || (isObj(c.named) && isTime(c.named.at) && isStr(c.named.key) && c.named.key.length <= 120)) && (c.look === undefined || c.look === "plain");
const isUnnamed = (u: any) => isObj(u) && isStr(u.code) && CODE.test(u.code) && (u.place === null || isPlace(u.place)) && isStr(u.by) && isRole(u.role) && isTime(u.at)
  && (u.printed === undefined || (isStr(u.printed) && /^\d{6,14}$/.test(u.printed))) && (u.id === undefined || (isStr(u.id) && /^[a-z0-9]{1,40}$/.test(u.id)))
  && (u.copies === undefined || (Array.isArray(u.copies) && u.copies.length <= COPIES && u.copies.every((c: unknown) => isStr(c) && /^[a-z][a-z0-9-]{0,30}$/.test(c)))) && waitList(u.aka)
  && (u.akaAt === undefined || (isObj(u.akaAt) && Object.keys(u.akaAt).length <= COPIES && Object.entries(u.akaAt).every(([k, x]: [string, any]) => !!u.aka?.includes(k)
    && isObj(x) && (x.place === null || isPlace(x.place)) && isTime(x.at) && isStr(x.by) && x.by.length <= 40 && isRole(x.role))));
/** A list of waiting scans' identities kept beside a row or a thing (round four), at most COPIES. */
const waitList = (v: unknown) => v === undefined || (Array.isArray(v) && v.length <= COPIES && v.every((w) => isStr(w) && /^[A-Za-z0-9:.-]{1,80}$/.test(w)));
/** The copies a waiting row remembers as having scanned it (Unnamed.copies), at most. */
const COPIES = 8;
const isSettingsV1 = (st: any) => isObj(st) && (["budget", "tight"] as const).every((k) => st[k] === null || (typeof st[k] === "number" && Number.isFinite(st[k]) && st[k] >= 0 && st[k] <= MAX.budget))
  && (Object.entries(SETTING_RANGE) as [string, readonly [number, number]][]).every(([k, [lo, hi]]) => Number.isInteger(st[k]) && st[k] >= lo && st[k] <= hi) && st.morningTo > st.morningFrom;
const isSettings = (st: any) => isSettingsV1(st) && typeof st.lookup === "boolean";
/** A barcode as the house keeps it: digits only, 8 to 14 of them (EAN-8, UPC-A, EAN-13, a case code). */
export const CODE = /^\d{8,14}$/;
export const LEFTOVER_DAYS = 4;
export const MAX = { gone: 1000, goneAll: 2000, same: 200, dishes: 300, name: 80, cook: 40, ingredients: 40, ingName: 60, amount: 40, store: 40, note: 300, words: 80, own: 60, house: 400, price: 1000, budget: 100_000, count: 99, keep: 3650, codes: 3000, unnamed: 40, houseNote: 80, batch: 100 };

/** What every Kitchen screen says when its saved file is there but can't be read (it's left exactly as it is). */
export const UNREADABLE = "Kitchen couldn't be opened, so nothing was changed. What was saved is kept as it was.";
/** What a change is answered with when its file couldn't be written (the detail goes to the journal, never here). */
export const UNSAVED = "Kitchen couldn't save that just now, so nothing was changed. Try again in a moment.";
export class KitchenError extends Error {
  code: number;
  // (a refusal can name a thing someone typed, from before names were cleaned: the words go out plain)
  // (the same characters the input cleaner takes out: control, direction and invisible ones, Astra 10)
  constructor(code: number, message: string) { super(message.replace(/[\p{Cc}\p{Bidi_Control}\u200b\u2060\ufeff]/gu, "")); this.code = code; }
}
const bad = (m: string, code = 400) => new KitchenError(code, m);

// ── small helpers ──────────────────────────────────────
/** A record's own entry by a name people typed (an item called "constructor" is an item, never one of Object's own). */
export const own = <T>(r: Record<string, T> | undefined, k: string): T | undefined => (r && Object.hasOwn(r, k) ? r[k] : undefined);
/** Set a record's entry by a name people typed, as its own entry whatever the name. */
const put = <T>(r: Record<string, T>, k: string, v: T) => { Object.defineProperty(r, k, { value: v, writable: true, enumerable: true, configurable: true }); };
/** Typed words as plain text: no control or direction characters (they can disguise a label or a warning), one line.
 *  Used on the way in (one) and on old values when they're shown (view, refusals). */
export const plainText = (v: unknown) => String(v ?? "").replace(/[\p{Cc}\p{Bidi_Control}\u200b\u2060\ufeff]/gu, (c) => (/\s/.test(c) ? " " : "")).replace(/\s+/g, " ").trim();
const one = (v: unknown, n: number) => plainText(v).slice(0, n).trim();
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** The same item however it's typed: "Tomatoes", "tomato ", "TOMATO". */
export function itemKey(name: string) {
  const k = name.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
  return k.endsWith("oes") ? k.slice(0, -2) : /[^s]s$/.test(k) && k.length > 3 ? k.slice(0, -1) : k;
}
const weekday = (ymd: string) => new Date(`${ymd}T12:00:00Z`).getUTCDay(); // 0 Sunday … 6 Saturday
export const stamp = (who: Who, nowMs: number): Stamp => ({ by: who.name, role: who.role, at: new Date(nowMs).toISOString() });
export const money = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const price = (v: unknown) => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/[$,\s]/g, ""));
  if (!Number.isFinite(n) || n < 0 || n > MAX.price) throw bad("A price is a dollar amount, like 4.50.");
  return Math.round(n * 100) / 100;
};
const days = (from: string, to: string) => { const out: string[] = []; for (let d = from; d <= to && out.length < 62; d = addDays(d, 1)) out.push(d); return out; };
/** A dish's rough cost: what its non-staple ingredients usually cost (one paid with WIC costs nothing). */
export const dishCost = (d: Dish) => d.ingredients.reduce((n, i) => n + (i.staple || i.wic ? 0 : i.price ?? 0), 0);
export const activeDishes = (s: Store) => s.dishes.filter((d) => !d.retired);
const dishOf = (s: Store, id: string) => s.dishes.find((d) => d.id === id);

// ── the house: kinds of food, keep times, barcodes ─────
/** The words of a name, each the way itemKey says it ("Strawberries" → "strawberry"). */
const wordsOf = (name: string) => itemKey(name).split(" ").filter(Boolean).map((w) => itemKey(w));
/** The same, for the drawn places (kitchen-scene.ts), which match a name to its picture the way sortOf matches its kind. */
export const wordKeys = wordsOf;
/** What kind of food a name is, by the words in it (SORT_WORDS, in order); "other" when none says. */
export function sortOf(name: string): Sort {
  const said = ` ${wordsOf(name).join(" ")} `;
  for (const [sort, words] of SORT_WORDS) if (words.some((w) => said.includes(` ${wordsOf(w).join(" ")} `))) return sort;
  return "other";
}
/** The guessed last good day for a kind of food kept in a place, counted from the day it came in; null when the
 *  table has no number for it. */
export function keepUntil(sort: Sort, place: Place, from: string): string | null {
  const n = KEEP[sort]?.[place];
  return n === undefined ? null : addDays(from, n);
}
/** The kind of barcode a scanner says it read (docs/PAGE-SCAN.md): none said, the digits decide. */
const CODE_FORMATS = ["ean13", "ean8", "upca", "upce"] as const;
type CodeFormat = (typeof CODE_FORMATS)[number];
const checkOk = (d: string) => {
  const digits = [...d].map(Number), check = digits.pop()!;
  const sum = digits.reverse().reduce((n, x, i) => n + x * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
};
/** A UPC-E (8 digits: the number system 0 or 1, six digits, the check digit) as the UPC-A it stands for, or null. */
function fromUpcE(d: string): string | null {
  if (!/^[01]\d{7}$/.test(d)) return null;
  const [ns, a, b, c, x, y, z, check] = [...d];
  const body = z <= "2" ? `${a}${b}${z}0000${c}${x}${y}` : z === "3" ? `${a}${b}${c}00000${x}${y}` : z === "4" ? `${a}${b}${c}${x}00000${y}` : `${a}${b}${c}${x}${y}0000${z}`;
  const upca = `${ns}${body}${check}`;
  return checkOk(upca) ? upca : null;
}
/** A barcode as typed or scanned, checked: digits only (spaces and dashes taken out), its check digit right. `format`
 *  is what a phone's scanner said it read: a UPC-E is expanded to its UPC-A first. With none, the digits decide: 8 of
 *  them are EAN-8 when that check digit is right, else a UPC-E when they are one. A 12-digit UPC-A is kept as the EAN-13
 *  it is (a 0 in front) and a 14-digit case code that starts with 0 likewise, so the same thing scanned by a phone or
 *  typed off the box is one code. Throws in plain words. */
export function codeOf(raw: unknown, format?: unknown): string {
  if (format !== undefined && format !== null && !(CODE_FORMATS as readonly unknown[]).includes(format)) throw bad("That isn't a kind of barcode the house reads.");
  let d = String(raw ?? "").replace(/[\s-]+/g, "");
  if (!/^\d+$/.test(d)) throw bad("A barcode is the numbers under the lines. Type only those.");
  const len = { ean13: [13], ean8: [8], upca: [12], upce: [8] }[format as CodeFormat] ?? [8, 12, 13, 14];
  if (!len.includes(d.length)) throw bad("That isn't a barcode's length. Check the numbers and try again.");
  const NO = "Those numbers don't add up to a barcode. Check them and try again.";
  if (format === "upce") d = fromUpcE(d) ?? (() => { throw bad(NO); })();
  else if (d.length === 8 && format !== "ean8" && !checkOk(d)) d = fromUpcE(d) ?? (() => { throw bad(NO); })();
  else if (!checkOk(d)) throw bad(NO);
  return d.length === 12 ? `0${d}` : d.length === 14 && d.startsWith("0") ? d.slice(1) : d;
}
/** A waiting scan's identity: its own id, or (a row from before ids were kept) its barcode and its time, so two old rows
 *  of the same moment are two (final fix pass, Sol 5). What every press on a waiting row names, and what a lookup's
 *  result is for. */
export const waitOf = (u: Pick<Unnamed, "id" | "at" | "code">) => u.id ?? `t:${u.code}:${u.at}`;
/** Every waiting row an identity of its own, as a file is read (final fix pass, A3): a row whose identity another row
 *  before it already has (a copy's change id seen again, a mended file) is given one worked out from where it is and
 *  what it is, the same every time the same rows are read, here and on a family copy. */
function uniqueWaits(rows: Unnamed[]) {
  const seen = new Set<string>();
  rows.forEach((u, i) => {
    if (seen.has(waitOf(u))) { const next = seededIds(`dup:${u.code}:${u.at}:${i}`); do u.id = next(); while (seen.has(u.id)); }
    seen.add(waitOf(u));
  });
}
/** The house thing a waiting scan becomes, when a person names it by its identity or the lookup does: the same id on
 *  her copy and on the owner's OS, so her later changes of it land (fix 1). */
export const itemIdFor = (wait: string) => seededIds(`item:${wait}`)();
/** The number under a barcode, as the package prints it (round three: what tells waiting scans apart, matched to the
 *  package in your hand): a UPC-A "0 12345 67890 5", an EAN-13 "4 006381 333931", an EAN-8 "9638 5074", a UPC-E
 *  "0 123456 5". */
export function printedCode(u: { code: string; printed?: string }): string {
  const d = u.printed ?? (u.code.length === 13 && u.code.startsWith("0") ? u.code.slice(1) : u.code);
  if (d.length === 12) return `${d[0]} ${d.slice(1, 6)} ${d.slice(6, 11)} ${d[11]}`;
  if (d.length === 13) return `${d[0]} ${d.slice(1, 7)} ${d.slice(7)}`;
  if (d.length === 8) return u.printed ? `${d[0]} ${d.slice(1, 7)} ${d[7]}` : `${d.slice(0, 4)} ${d.slice(4)}`;
  if (d.length === 14) return `${d[0]} ${d.slice(1, 3)} ${d.slice(3, 8)} ${d.slice(8, 13)} ${d[13]}`;
  return d;
}
/** Is it still something the house has: not used up or thrown out, some of it left (a level above almost empty), and
 *  not past its date. A leftover counts only as itself (never as an ingredient). */
export function available(h: HouseItem, today: string) {
  if (h.gone) return false;
  if (h.how === "count" && h.count < 1) return false;
  if (h.how === "level" && (h.level === "low" || h.level === "empty")) return false;
  return !(h.useBy && h.useBy < today);
}
/** Does a house item's name have every word of the ingredient's in it ("Spaghetti" in "Spaghetti squash"): a "Might
 *  have it", never Have it by itself (review M9: the squash isn't spaghetti until a person says so). */
export function matches(ingredient: string, item: string) {
  const want = wordsOf(ingredient), have = new Set(wordsOf(item));
  return want.length > 0 && want.every((w) => have.has(w));
}
/** Does a house item stand for an ingredient: the same name (however it's typed: "Tomatoes", "tomato"), or a name a
 *  person said is the same (`same`, from "Might have it" → yes). */
export function stands(same: Store["same"], ingredient: string, item: string) {
  const k = itemKey(ingredient), i = itemKey(item);
  return !!k && (k === i || !!own(same, k)?.includes(i));
}
/** The house as the rules look things up in it, worked out once per page (review: Astra 2, a sort that looked the
 *  house over for every pair of dishes stalled the server): what's still there (not leftovers), by name key, and each
 *  ingredient's answers kept. */
type Index = { have: (name: string) => HouseItem[]; might: (name: string) => HouseItem | undefined; soon: (name: string) => boolean };
const indexes = new WeakMap<Store, { key: string; idx: Index }>();
function houseIndex(s: Store, today: string): Index {
  // (worked out again whenever any thing in the house changed: every change of one moves its version)
  const key = `${today}|${s.house.map((h) => `${h.id}.${h.rev}${h.gone ? "g" : ""}`).join(",")}|${JSON.stringify(s.same ?? {})}`;
  const was = indexes.get(s);
  if (was && was.key === key) return was.idx;
  const live = s.house.filter((h) => h.kind !== "leftover" && available(h, today));
  const byKey = new Map<string, HouseItem[]>();
  for (const h of live) { const k = itemKey(h.name); byKey.set(k, [...(byKey.get(k) ?? []), h]); }
  const words = live.map((h) => ({ h, w: new Set(wordsOf(h.name)) }));
  const soonIds = new Set(soonItems(s, today).filter((h) => h.kind !== "leftover").map((h) => h.id));
  const memo = new Map<string, HouseItem[]>(), mightMemo = new Map<string, HouseItem | undefined>();
  const have = (name: string) => {
    const k = itemKey(name);
    let out = memo.get(k);
    if (!out) {
      out = [...(byKey.get(k) ?? []), ...(own(s.same, k) ?? []).filter((x) => x !== k).flatMap((x) => byKey.get(x) ?? [])]
        .sort((a, b) => (a.useBy ?? "~").localeCompare(b.useBy ?? "~") || a.added.at.localeCompare(b.added.at));
      memo.set(k, out);
    }
    return out;
  };
  const might = (name: string) => {
    const k = itemKey(name);
    if (mightMemo.has(k)) return mightMemo.get(k);
    const want = wordsOf(name);
    const found = have(name).length || !want.length ? undefined : words.filter((x) => want.every((w) => x.w.has(w))).map((x) => x.h).sort((a, b) => (a.useBy ?? "~").localeCompare(b.useBy ?? "~"))[0];
    mightMemo.set(k, found);
    return found;
  };
  const idx: Index = { have, might, soon: (name) => have(name).some((h) => soonIds.has(h.id)) };
  indexes.set(s, { key, idx });
  return idx;
}
/** The house items whose last good day is today or within `days` days (past their date ones are for the clean-out). Almost
 *  empty is still something to finish first; empty isn't (and a dinner never counts on either: `have`). */
export const soonItems = (s: Store, today: string, days = 3) => s.house.filter((h) => !h.gone && h.useBy && h.useBy >= today && h.useBy <= addDays(today, days) && !(h.how === "count" && h.count < 1) && h.level !== "empty")
  .sort((a, b) => a.useBy!.localeCompare(b.useBy!) || a.name.localeCompare(b.name));
/** Does a dish use something about to go bad (within three days of the day `idx` was worked out for). The index is
 *  worked out once by the caller, never once per dish or ingredient (Astra, round two: that rescanned the whole house
 *  and its history for every ingredient on the page). */
const usesSoon = (idx: Index, d: Dish) => d.ingredients.some((i) => !i.staple && idx.soon(i.name));

// ── weeks ──────────────────────────────────────────────
/** Where the shopping day after a week's is looked for: the 7 days from 4 to 10 days after it. */
export const nextWindow = (start: string) => ({ from: addDays(start, 4), to: addDays(start, 10) });
/** The Tuesday in a 7-day window (there's exactly one). */
const tuesdayIn = (from: string) => addDays(from, (2 - weekday(from) + 7) % 7);
/** A week's last day: the day before the next week's shopping day, or, for the last week there is, the day before the
 *  Tuesday it would most likely be (provisional: the next week isn't made yet). */
export function weekEnd(s: Store, i: number) {
  const next = s.weeks[i + 1];
  return addDays(next ? next.start : tuesdayIn(nextWindow(s.weeks[i].start).from), -1);
}
/** The week a day is in (its index), or -1. */
export function weekOf(s: Store, day: string) {
  for (let i = s.weeks.length - 1; i >= 0; i--) if (s.weeks[i].start <= day) return day <= weekEnd(s, i) ? i : -1;
  return -1;
}
/** The week whose shopping trip is next: the first one, from this week on, that isn't done. From the day before the
 *  next shopping day, that's the next week's, whether or not anyone closed this week's trip. */
export function upcoming(s: Store, today: string) {
  const cur = weekOf(s, today);
  const from = cur >= 0 ? cur : s.weeks.findIndex((w) => w.start > today);
  if (from < 0) return -1;
  for (let i = from; i < s.weeks.length; i++) {
    const nx = s.weeks[i + 1];
    if (s.weeks[i].trip || (i === cur && nx && today >= addDays(nx.start, -1))) continue;
    return i;
  }
  return -1;
}

// ── shopping day ───────────────────────────────────────
export type ShopWhy = "free" | "busy" | "no-calendar" | "picked" | "restart";
/** What the calendar says: the Family calendar's busy events around the days asked about, or null when it couldn't be read. */
export type CalRead = { busy: Busy[] } | null;
const RANK = [9, 2, 0, 1, 3, 4, 5]; // Sunday never; Tuesday, then Wednesday, Monday, Thursday, Friday, Saturday
/** The shopping day for a window of days: never a Sunday, a morning with nothing busy on the Family calendar, Tuesday
 *  first (then Wednesday, Monday, Thursday, Friday, Saturday). Nothing free: the first of those anyway ("busy"). The
 *  calendar couldn't be read: Tuesday ("no-calendar"). `min`: the earliest day it may be. */
export function suggestShop(from: string, to: string, min: string, cal: CalRead, tz: string, st: Pick<Settings, "morningFrom" | "morningTo">): { day: string; why: ShopWhy } {
  const cands = days(from < min ? min : from, to).filter((d) => weekday(d) !== 0).sort((a, b) => RANK[weekday(a)] - RANK[weekday(b)] || a.localeCompare(b));
  if (!cands.length) { const d = addDays(min, weekday(min) === 0 ? 1 : 0); return { day: d, why: cal ? "busy" : "no-calendar" }; }
  if (!cal) return { day: cands[0], why: "no-calendar" };
  // the morning's hours on that day's own clock (a day the clocks change on keeps 8 AM at 8 AM)
  const morning = (d: string) => { const [y, m, dd] = d.split("-").map(Number); return { s: +zoned(y, m, dd, st.morningFrom, 0, tz), e: +zoned(y, m, dd, st.morningTo, 0, tz) }; };
  const free = cands.find((d) => { const m = morning(d); return !cal.busy.some((b) => b.start < m.e && b.end > m.s); });
  return free ? { day: free, why: "free" } : { day: cands[0], why: "busy" };
}
/** A new week's own name: "wk-" and its first shopping day, with "-2", "-3"… after it when another week already has
 *  that one (a week moved onto the day the next one was first given). Never changed afterwards. */
function weekId(s: Store, start: string) {
  const taken = new Set(s.weeks.map((w) => w.id));
  let id = `wk-${start}`;
  for (let n = 2; taken.has(id); n++) id = `wk-${start}-${n}`;
  return id;
}
const newWeek = (s: Store, start: string, why: ShopWhy): Week => ({ id: weekId(s, start), start, picked: null, why, drafted: null, checked: {}, moved: {}, own: [], trip: null, cleanout: { seen: [], done: null }, reminded: null });

/** Keep the weeks up to date for today (the server runs it before every read and change, and once a minute or so).
 *  Makes the week we're in (or the first one) and the one after it, follows an unpicked next shopping day as the
 *  calendar changes until two days before it, closes a past trip nobody closed (when anything was checked off), and
 *  makes each week's first draft once, two days before its shopping day. Returns whether anything changed. */
export function ensure(s: Store, today: string, nowMs: number, cal: CalRead, tz: string): boolean {
  let changed = false;
  const morningOver = partsIn(new Date(nowMs), tz).h >= s.settings.morningTo;
  // a week from today on, picked by the same rule as any other (never a Sunday): the first one, or the first after a gap
  const freshWeek = () => {
    const pick = suggestShop(today, addDays(today, 6), morningOver ? addDays(today, 1) : today, cal, tz, s.settings);
    s.weeks.push(newWeek(s, pick.day, pick.why));
    changed = true;
  };
  if (!s.weeks.length || today > weekEnd(s, s.weeks.length - 1)) freshWeek(); // (a gap: nobody's opened Kitchen for a while)
  const cur = weekOf(s, today);
  const anchor = cur >= 0 ? cur : s.weeks.findIndex((w) => w.start > today);
  // a past week whose trip nobody closed: closed as it stands when anything was checked off
  for (let i = 0; i < anchor; i++) {
    const w = s.weeks[i];
    if (!w.trip && Object.keys(w.checked).length) { closeTrip(s, i, null, null, today, nowMs, true); changed = true; }
  }
  // the week after: made with its suggested shopping day
  if (anchor === s.weeks.length - 1) {
    const w = nextWindow(s.weeks[anchor].start);
    const pick = suggestShop(w.from, w.to, addDays(today, 1), cal, tz, s.settings);
    s.weeks.push(newWeek(s, pick.day, pick.why));
    changed = true;
  }
  // its shopping day follows the calendar until someone picks one, or it's two days off (then the draft and list are made)
  const nx = s.weeks[anchor + 1];
  if (nx && !nx.picked && !nx.drafted && cal && today < addDays(nx.start, -2)) {
    const w = nextWindow(s.weeks[anchor].start);
    const pick = suggestShop(w.from, w.to, addDays(today, 1), cal, tz, s.settings);
    if (pick.day !== nx.start || pick.why !== nx.why) { nx.start = pick.day; nx.why = pick.why; changed = true; }
  }
  // the first draft, once per week: this week's (or the first one's) straight away, the next one's two days before it
  for (const i of [anchor, anchor + 1]) {
    const w = s.weeks[i];
    if (w && !w.drafted && (i === anchor || today >= addDays(w.start, -2))) { draft(s, i, today, tz); w.drafted = new Date(nowMs).toISOString(); changed = true; }
  }
  // keep a year of weeks, and what's gone within bounds
  if (s.weeks.length > 60) { s.weeks.splice(0, s.weeks.length - 60); changed = true; }
  const had = s.house.length;
  trimGone(s, nowMs);
  if (s.house.length !== had) changed = true;
  return changed;
}

// ── the draft (plain rules, deterministic) ─────────────
/** The dish a night really went to: what was cooked, else what was planned (not counted when something else was made). */
const dishThatNight = (d: Day | undefined) => d?.cooked ? d.cooked.dish ?? null : d?.dinner?.kind === "dish" ? d.dinner.dish : null;
/** The last night before `before` each dish was cooked or planned. */
export function lastNights(s: Store, before: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const [day, d] of Object.entries(s.days)) {
    if (day >= before) continue;
    const id = dishThatNight(d);
    if (id && (out.get(id) ?? "") < day) out.set(id, day);
  }
  return out;
}
/** Does the house have an ingredient (a house item that stands for it is still there: available, matches). */
export type Have = (ingredient: string) => boolean;
export const inHouse = (s: Store, today: string): Have => { const idx = houseIndex(s, today); return (name) => idx.have(name).length > 0; };
/** How much of a dish's non-staple ingredients the house has (1: all of it; a dish with none counts as all). */
export function haveShare(d: Dish, have: Have) {
  const need = d.ingredients.filter((i) => !i.staple);
  return need.length ? need.filter((i) => have(i.name)).length / need.length : 1;
}
/** How a dish ranks for the draft: days since it was last cooked or planned (28 at most; never: 28), plus 2 when the
 *  house already has its non-staple ingredients, plus 3 in a tight week when it costs no more than the middle dish,
 *  plus 4 when it uses something in the house that goes bad within three days (`soon`): a higher rank is an earlier
 *  night, so what's about to go bad is cooked first. */
export function draftScore(d: Dish, last: string | undefined, today: string, have: Have, tight: boolean, middle: number, soon = false) {
  const since = last ? Math.round((Date.parse(`${today}T12:00:00Z`) - Date.parse(`${last}T12:00:00Z`)) / 86_400_000) : 28;
  return Math.min(28, Math.max(0, since)) + (haveShare(d, have) === 1 ? 2 : 0) + (tight && dishCost(d) <= middle ? 3 : 0) + (soon ? 4 : 0);
}
/** Put dishes into a week's empty nights (from today on), best-ranked first, each dish at most once in the week. Never
 *  touches a night that has a dinner. Returns the nights it filled. */
export function draft(s: Store, i: number, today: string, tz: string): string[] {
  const w = s.weeks[i];
  if (!w) return [];
  const end = weekEnd(s, i);
  const nights = days(w.start, end);
  const used = new Set(nights.flatMap((d) => [dishThatNight(s.days[d]), s.days[d]?.dinner?.kind === "dish" ? (s.days[d].dinner as { dish: string }).dish : null, ...(s.days[d]?.cleared ?? [])]).filter(Boolean) as string[]);
  const empty = nights.filter((d) => d >= today && !s.days[d]?.dinner && !s.days[d]?.cooked);
  if (!empty.length) return [];
  const first = empty[0], last = lastNights(s, w.start), have = inHouse(s, today), soon = houseIndex(s, first > today ? first : today);
  const tight = budget(s, today, tz, w.start)?.tight ?? false; // the money of the month the week starts in
  const costs = activeDishes(s).map(dishCost).sort((a, b) => a - b);
  const middle = costs.length ? costs[Math.floor((costs.length - 1) / 2)] : 0;
  const ranked = activeDishes(s).filter((d) => !used.has(d.id))
    .map((d) => ({ d, score: draftScore(d, last.get(d.id), w.start, have, tight, middle, usesSoon(soon, d)), last: last.get(d.id) ?? "" }))
    .sort((a, b) => b.score - a.score || a.last.localeCompare(b.last) || a.d.name.localeCompare(b.d.name) || a.d.id.localeCompare(b.d.id));
  const filled: string[] = [];
  for (const night of empty) {
    const next = ranked.shift();
    if (!next) break;
    s.days[night] = { ...s.days[night], dinner: { kind: "dish", dish: next.d.id }, set: null, cooked: s.days[night]?.cooked ?? null };
    filled.push(night);
  }
  return filled;
}

// ── the shopping list (worked out on every read) ───────
export type ListItem = {
  key: string; name: string; amount: string; store: string; price: number | null;
  from: "dishes" | "staple" | "own" | "house"; dishes: string[]; // the dinners it's for ("house": a level item in the house running low)
  id?: string; // an item someone added; for "house", the house item running low
  checked: Stamp | null;
  wic: boolean; // paid with WIC: on the list, left out of the rough total
  // the house already has it (shown as "Have it", left out of the rough total) and nobody said "Buy anyway": where, and
  // how much in words ("2", "Half", "about 2 lb")
  have: { place: Place; what: string } | null;
  anyway: boolean; // the house has it and someone said Buy anyway
  // the house has some, not enough for every dinner it's for (a counted package covers one dinner, once): where, how
  // much, and for how many of the dinners; the rest is to get, and its price is only the rest's
  part?: { place: Place; what: string; covers: number; of: number };
  // a house item whose name has every word of the ingredient's but isn't the same ("Spaghetti squash" for
  // "Spaghetti"): "Might have it", counted until a person says it's the same (list.same)
  might?: { id: string; name: string };
  rev?: number; // a "house" row: the version of the house item running low it shows (a tick names it)
  // a ticked row: the tick (tickOf), what its untick names. A ticked running-low row names the purchase, never the old
  // container (`id` and `rev` are the low one's on an unticked row only: Sol, round two)
  tick?: string;
};
/** How much of something there is, in words: "3", "Half", "about 2 lb". */
export const amountWords = (h: Pick<HouseItem, "how" | "count" | "level" | "words" | "most">) => (h.how === "count" ? String(h.count) : h.how === "level" ? FILLS[fillOf(h)] : h.words);
/** A week's shopping list: the non-staple ingredients of its dinners still to come (from its shopping day, or today, to
 *  its last day), merged by name; the staples marked almost out or out; what's in the house and running low (a level
 *  item at almost empty or empty, with nothing else in the house for it); and what people added. Checked items stay
 *  on it, checked. Each one in its usual store, or where someone moved it.
 *  What the house already has (round two) stays on the list as "Have it" and out of the rough total, until someone
 *  says Buy anyway; a checked item is never "Have it" (checking it off is what put it in the house).
 *  WIC: an item from the dishes is WIC only when every dish's ingredient it merges is marked; one people added is as
 *  they marked it; a mark on the list for this trip ("Paid with WIC", "Not WIC") goes over either; a checked item is
 *  as it was when it was checked. */
export function listFor(s: Store, i: number, today: string): ListItem[] {
  const w = s.weeks[i];
  if (!w) return [];
  const idx = houseIndex(s, today);
  const out = new Map<string, ListItem>();
  // what each ingredient is needed for: one dinner each, with its night and price (a counted package covers one)
  const need = new Map<string, { night: string; price: number | null }[]>();
  const from = w.start > today ? w.start : today;
  for (const night of days(from, weekEnd(s, i))) {
    const d = s.days[night];
    if (!d || d.cooked || d.dinner?.kind !== "dish") continue;
    const dish = dishOf(s, d.dinner.dish);
    if (!dish) continue;
    for (const ing of dish.ingredients) {
      if (ing.staple) continue;
      const key = itemKey(ing.name);
      if (!key) continue;
      need.set(key, [...(need.get(key) ?? []), { night, price: ing.price }]);
      const it = out.get(key);
      if (!it) out.set(key, { key, name: ing.name, amount: ing.amount, store: ing.store, price: ing.price, from: "dishes", dishes: [dish.name], checked: null, wic: ing.wic === true, have: null, anyway: false });
      else {
        if (!it.dishes.includes(dish.name)) it.dishes.push(dish.name);
        if (ing.wic !== true) it.wic = false; // WIC only when every dish's is
        if (ing.amount && !it.amount.split(" + ").includes(ing.amount)) it.amount = it.amount ? `${it.amount} + ${ing.amount}` : ing.amount;
        if (ing.price !== null) it.price = (it.price ?? 0) + ing.price;
        if (!it.store) it.store = ing.store;
      }
    }
  }
  // each ingredient's usual store and price, by name, looked up once per list (never by going over every dish again)
  const usuals = new Map<string, Ingredient>();
  for (const d of s.dishes) for (const x of d.ingredients) { const k = itemKey(x.name); if (!usuals.has(k)) usuals.set(k, x); }
  const usual = (key: string) => usuals.get(key);
  for (const [key, st] of Object.entries(s.staples)) {
    if (out.has(key)) continue;
    const ing = usual(key);
    out.set(key, { key, name: st.name, amount: st.state === "out" ? "Out" : "Almost out", store: ing?.store ?? "", price: ing?.price ?? null, from: "staple", dishes: [], checked: null, wic: ing?.wic === true, have: null, anyway: false });
  }
  // a level item running low (and nothing else in the house for it): on the list as the house's. Its WIC mark is the
  // ingredient's own (and this trip's, below), never the last purchase's (review M13)
  for (const h of s.house) {
    if (h.gone || h.how !== "level" || (h.level !== "low" && h.level !== "empty") || h.kind === "leftover") continue;
    const key = itemKey(h.name);
    if (!key || out.has(key) || idx.have(h.name).length) continue;
    const ing = usual(key);
    out.set(key, { key, name: h.name, amount: LEVELS[h.level], store: ing?.store ?? "", price: ing?.price ?? null, from: "house", dishes: [], id: h.id, rev: h.rev, checked: null, wic: ing?.wic === true, have: null, anyway: false });
  }
  // what was checked off stays on the list, checked, even once its dinner is past or its staple is fine again
  for (const [key, c] of Object.entries(w.checked)) {
    if (out.has(key) || key.startsWith("own:")) continue;
    out.set(key, { key, name: c.name, amount: "", store: c.store, price: c.price, from: c.staple !== undefined ? "staple" : c.was ? "house" : "dishes", dishes: [], checked: null, wic: false, have: null, anyway: false });
  }
  for (const o of w.own) {
    const key = `own:${o.id}`;
    out.set(key, { key, name: o.name, amount: o.amount, store: o.store, price: o.price, from: "own", dishes: [], id: o.id, checked: null, wic: o.wic === true, have: null, anyway: false });
  }
  const items = [...out.values()];
  // what the house has, shared out: each counted package covers one dinner (soonest to go bad first, only a dinner on
  // or before its last good day), a thing kept by level or in words every dinner up to its day. Two ingredients of one
  // name share the same packages (they're one row), and so do two rows a person said are the same thing: what's left of
  // each package is counted once for the whole list, never again for every row (review M8)
  const left = new Map<string, number>();
  const leftOf = (h: HouseItem) => left.get(h.id) ?? (h.how === "count" ? h.count : Infinity);
  for (const it of items) {
    const c = own(w.checked, it.key), moved = own(w.moved, it.key), mark = own(w.wic, it.key);
    it.checked = c ? { by: c.by, role: c.role, at: c.at } : null;
    if (c) { it.tick = tickOf(c); if (it.from === "house") { delete it.id; delete it.rev; } }
    if (mark !== undefined) it.wic = mark;
    if (c) { it.price = c.price; it.wic = c.wic === true; } // what it cost, and whether WIC paid, when it was checked
    if (moved !== undefined) it.store = moved;
    if (it.from !== "dishes" || c) continue;
    it.anyway = !!own(w.anyway, it.key);
    const haves = idx.have(it.name);
    if (!haves.length) { const m = idx.might(it.name); if (m && !it.anyway) it.might = { id: m.id, name: m.name }; continue; }
    if (it.anyway) continue;
    const wants = [...(need.get(it.key) ?? [])].sort((a, b) => a.night.localeCompare(b.night));
    let covers = 0, rest: number | null = null;
    const used: HouseItem[] = [];
    for (const want of wants) {
      const h = haves.find((x) => leftOf(x) > 0 && (!x.useBy || x.useBy >= want.night));
      if (h) { left.set(h.id, leftOf(h) - 1); covers++; if (!used.includes(h)) used.push(h); }
      else if (want.price !== null) rest = (rest ?? 0) + want.price;
    }
    const first = used[0] ?? haves[0];
    if (covers === wants.length) it.have = { place: first.place, what: amountWords(first) };
    else if (covers) { it.part = { place: first.place, what: amountWords(first), covers, of: wants.length }; it.price = rest; }
  }
  return items.sort((a, b) => (a.store || "~").localeCompare(b.store || "~") || a.name.localeCompare(b.name));
}
/** The list as the person saw it, in a few characters: its week, and each row's key, whether it's ticked, Have it,
 *  WIC, its price and how much (one box or two: review M10). Trip done carries it, and a list that's changed since (a different basket with the same total:
 *  review M10) is refused. */
export function listToken(week: string, items: ListItem[]) {
  const shown = [week, ...items.map((x) => [x.key, x.checked ? 1 : 0, x.have ? 1 : 0, x.part?.covers ?? 0, x.wic ? 1 : 0, x.price ?? "-", x.amount].join(":")).sort()].join("|");
  let a = 2166136261, b = 3141592653;
  for (let k = 0; k < shown.length; k++) { const c = shown.charCodeAt(k); a = Math.imul(a ^ c, 16777619) >>> 0; b = Math.imul(b ^ c, 2246822519) >>> 0; }
  return a.toString(36) + b.toString(36);
}
/** What a list costs, roughly: every item's price but the ones paid with WIC and the ones the house already has. */
export const roughTotal = (items: { price: number | null; wic?: boolean; have?: unknown }[]) => items.reduce((n, i) => n + (i.wic || i.have ? 0 : i.price ?? 0), 0);
/** What Trip done with no amount typed in counts for a list: what was ticked off, or all of it when nothing was, WIC
 *  and what the house has left out, to the cent. The screen shows it (shop.rough) and Trip done says it back (saw). */
export const tripRough = (items: ListItem[]) => { const got = items.filter((x) => x.checked); return Math.round(roughTotal(got.length ? got : items) * 100) / 100; };

function closeTrip(s: Store, i: number, paid: number | null, who: Who | null, today: string, nowMs: number, auto = false) {
  const w = s.weeks[i];
  // a person closes the list as it shows today (closed late, the nights gone by aren't brought back into it); a past
  // week nobody closed is closed as it stood from its shopping day
  const items = listFor(s, i, auto ? w.start : today);
  w.trip = {
    done: new Date(nowMs).toISOString(), by: who ? stamp(who, nowMs) : null, paid, rough: tripRough(items),
    items: items.map((x) => ({ name: x.name, amount: x.amount, store: x.store, price: x.price, got: !!x.checked, key: x.key, ...(x.wic ? { wic: true } : {}), ...(x.have ? { have: true } : {}) })), ...(auto ? { auto: true } : {}),
  };
  // what people added and didn't get goes on the next list
  const left = w.own.filter((o) => !own(w.checked, `own:${o.id}`));
  const next = s.weeks[i + 1];
  // (each as a copy of its own: a change of it on the next list never changes the row as it was carried)
  if (next && left.length) next.own.push(...left.filter((o) => !next.own.some((x) => itemKey(x.name) === itemKey(o.name))).map((o) => structuredClone(o)));
}

/** A trip row's own key: the list row's, or (a trip saved before keys were kept) its place in the list. */
export const tripKey = (x: TripItem, n: number) => x.key ?? `#${n}`;
/** Drop what's gone past what anything still needs: what went in the last 45 days (Undo of a use-up or a cooked dinner
 *  reaches 14 days back, the budget's tossed count a month) up to MAX.goneAll of the newest (Astra 9: a busy kitchen
 *  never grows the file past that), and beyond 45 days only MAX.gone of the newest, less the recent ones kept. */
function trimGone(s: Store, nowMs: number) {
  const year = new Date(nowMs - 400 * 86_400_000).toISOString(), keep = new Date(nowMs - 45 * 86_400_000).toISOString();
  s.house = s.house.filter((x) => !x.gone || x.gone.at >= year);
  const newest = (a: HouseItem, b: HouseItem) => b.gone!.at.localeCompare(a.gone!.at);
  const recent = s.house.filter((x) => x.gone && x.gone.at >= keep).sort(newest), old = s.house.filter((x) => x.gone && x.gone.at < keep).sort(newest);
  const room = Math.max(0, MAX.gone - recent.length);
  if (recent.length > MAX.goneAll || old.length > room) {
    const drop = new Set([...recent.slice(MAX.goneAll), ...old.slice(room)].map((x) => x.id));
    s.house = s.house.filter((x) => !drop.has(x.id));
  }
}

// ── budget ─────────────────────────────────────────────
const monthStartOf = (y: number, m: number, day: number) => {
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const d = `${y}-${String(m).padStart(2, "0")}-${String(Math.min(day, last)).padStart(2, "0")}`;
  const wd = weekday(d);
  return wd === 6 ? addDays(d, 2) : wd === 0 ? addDays(d, 1) : d;
};
/** The budget month a day is in: from the set day of the month (a Saturday or Sunday: the Monday after) to the day
 *  before the next one. */
export function budgetMonth(day: string, startDay: number) {
  const [y, m] = day.split("-").map(Number);
  const prev = (yy: number, mm: number) => (mm === 1 ? [yy - 1, 12] : [yy, mm - 1]);
  const next = (yy: number, mm: number) => (mm === 12 ? [yy + 1, 1] : [yy, mm + 1]);
  let [sy, sm] = [y, m];
  if (day < monthStartOf(y, m, startDay)) [sy, sm] = prev(y, m);
  const [ny, nm] = next(sy, sm);
  return { from: monthStartOf(sy, sm, startDay), to: addDays(monthStartOf(ny, nm, startDay), -1) };
}
export type Budget = {
  from: string; to: string; amount: number | null; spent: number; left: number | null;
  weeksLeft: number; share: number | null; tight: boolean; tightAt: number | null;
  trips: { day: string; spent: number; real: boolean }[];
  tossed: number; // things tossed this budget month
};
/** The month's money: the amount typed in, what's been spent (the real total where it was typed, else the done trip's
 *  rough total), what's left, and this week's fair share: what's left over the shopping weeks still to come this
 *  month, this one included. The month is the one today is in (`day`: another day's, for the draft of a week ahead),
 *  and a trip's money is its own shopping day's, whenever it was closed. */
export function budget(s: Store, today: string, tz: string, day = today): Budget {
  const up = upcoming(s, today);
  const m = budgetMonth(day, s.settings.monthStart);
  const trips = s.weeks.filter((w) => w.trip).map((w) => ({ day: w.start, spent: w.trip!.paid ?? w.trip!.rough, real: w.trip!.paid !== null }))
    .filter((t) => t.day >= m.from && t.day <= m.to);
  const spent = Math.round(trips.reduce((n, t) => n + t.spent, 0) * 100) / 100;
  // the shopping days still to come this month: the weeks there are, then one every 7 days
  const starts = s.weeks.filter((w, i) => i >= (up < 0 ? s.weeks.length : up) && !w.trip).map((w) => w.start);
  let last = starts.at(-1) ?? day;
  const all = [...starts];
  while (addDays(last, 7) <= m.to && all.length < 10) { last = addDays(last, 7); all.push(last); }
  const weeksLeft = Math.max(1, all.filter((d) => d >= m.from && d <= m.to).length);
  const amount = s.settings.budget;
  const left = amount === null ? null : Math.round((amount - spent) * 100) / 100;
  const share = left === null ? null : Math.max(0, Math.round((left / weeksLeft) * 100) / 100);
  const tossed = s.house.filter((h) => h.gone?.how === "tossed" && dayOf(h.gone.at, tz) >= m.from && dayOf(h.gone.at, tz) <= m.to).length;
  return { ...m, amount, spent, left, weeksLeft, share, tightAt: s.settings.tight, tight: share !== null && s.settings.tight !== null && share < s.settings.tight, trips, tossed };
}
/** What's left as the screen shows it: the month's amount less what's spent, each in whole dollars as they're shown,
 *  so the three numbers on the screen add up. */
export const leftShown = (b: Pick<Budget, "amount" | "spent">) => (b.amount === null ? null : Math.round(b.amount) - Math.round(b.spent));

// ── quick dinner, the clean-out, staples ───────────────
/** Up to three dishes for the air fryer, the griddle or the grill: the ones that use something in the house about to
 *  go bad first, then the ones the house has the ingredients for, then the longest since they were made. */
export function quick(s: Store, today: string): Dish[] {
  const idx = houseIndex(s, today), have: Have = (name) => idx.have(name).length > 0, last = lastNights(s, addDays(today, 1));
  // each dish's scores worked out once, before the sort (never inside its comparison: Astra 2)
  return activeDishes(s).filter((d) => d.methods.some((m) => QUICK_METHODS.includes(m)))
    .map((d) => ({ d, soon: usesSoon(idx, d) ? 1 : 0, share: haveShare(d, have), last: last.get(d.id) ?? "" }))
    .sort((a, b) => b.soon - a.soon || b.share - a.share || a.last.localeCompare(b.last) || a.d.name.localeCompare(b.d.name))
    .slice(0, 3).map((x) => x.d);
}
/** The clean-out is due the day before a shopping day, and on the day itself until the trip's done. */
export function cleanoutDue(s: Store, i: number, today: string) {
  const w = s.weeks[i];
  return !!w && !w.trip && !w.cleanout.done && (today === addDays(w.start, -1) || today === w.start);
}
/** "Still have this?": what's in the house past its date or near it (its last good day by two days after the
 *  shopping day), soonest first, leftovers first on the same day; then the things kept by level (drinks, spices,
 *  ketchup), to say how full they are. What someone already answered this week is left off. */
export function cleanoutItems(s: Store, i: number): HouseItem[] {
  const w = s.weeks[i];
  if (!w) return [];
  const seen = new Set(w.cleanout.seen), near = addDays(w.start, 2);
  const left = s.house.filter((h) => !h.gone && !seen.has(h.id));
  const dated = left.filter((h) => h.useBy && h.useBy <= near)
    .sort((a, b) => a.useBy!.localeCompare(b.useBy!) || (a.kind === "leftover" ? -1 : 0) - (b.kind === "leftover" ? -1 : 0) || a.added.at.localeCompare(b.added.at));
  const levels = left.filter((h) => h.how === "level" && !dated.includes(h)).sort((a, b) => a.name.localeCompare(b.name));
  return [...dated, ...levels];
}
/** Every staple the dishes use, and how it stands (fine unless someone said almost out or out). */
export function staples(s: Store): { key: string; name: string; state: "ok" | "almost" | "out" }[] {
  const out = new Map<string, { key: string; name: string; state: "ok" | "almost" | "out" }>();
  for (const d of activeDishes(s)) for (const i of d.ingredients) if (i.staple) { const k = itemKey(i.name); if (k && !out.has(k)) out.set(k, { key: k, name: i.name, state: "ok" }); }
  for (const [k, st] of Object.entries(s.staples)) out.set(k, { key: k, name: st.name, state: st.state });
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// ── dishes: checking what people type ──────────────────
const METHOD_WORDS = new Map<string, Method>(Object.entries(METHODS).flatMap(([id, label]) => [[id, id as Method], [label.toLowerCase(), id as Method], [id.replace(/-/g, " "), id as Method]]));
/** A dish as typed (on the screen or in an import file), checked and tidied. */
export function dishInput(b: any): Pick<Dish, "name" | "cook" | "methods" | "ingredients" | "note"> {
  const name = one(b?.name, MAX.name);
  if (!name) throw bad("Give the dish a name.");
  const methods: Method[] = [];
  for (const m of Array.isArray(b?.methods) ? b.methods : b?.methods ? [b.methods] : []) {
    const id = METHOD_WORDS.get(String(m).toLowerCase().trim());
    if (!id) throw bad(`"${one(m, 30)}" isn't a way of cooking here. Use: ${Object.values(METHODS).join(", ")}.`);
    if (!methods.includes(id)) methods.push(id);
  }
  const raw = Array.isArray(b?.ingredients) ? b.ingredients : [];
  if (raw.length > MAX.ingredients) throw bad(`A dish can have up to ${MAX.ingredients} ingredients.`);
  const ingredients: Ingredient[] = [];
  for (const x of raw) {
    const n = one(typeof x === "string" ? x : x?.name, MAX.ingName);
    if (!n) continue;
    if (ingredients.some((i) => itemKey(i.name) === itemKey(n))) continue;
    ingredients.push({ name: n, amount: one(x?.amount, MAX.amount), store: one(x?.store, MAX.store), price: price(x?.price), staple: x?.staple === true, ...(x?.wic === true ? { wic: true } : {}) });
  }
  return { name, cook: one(b?.cook, MAX.cook), methods, ingredients, note: one(b?.note, MAX.note) };
}
/** Has this dish been on a night (planned or cooked)? Then it can only be retired. */
export const hasHistory = (s: Store, id: string) => Object.values(s.days).some((d) => (d.dinner?.kind === "dish" && d.dinner.dish === id) || d.cooked?.dish === id);

// ── what people do (every change goes through apply) ───
// (`week` is always a week's own name, Week.id)
export type Action =
  | { kind: "dish.add"; dish: unknown }
  // after: on a family copy, the change of this person's that made the dish as they saw it (queued, not taken yet)
  | { kind: "dish.edit"; id: string; rev: number; dish: unknown; after?: string }
  | { kind: "dish.retire"; id: string; back?: boolean }
  | { kind: "dish.delete"; id: string }
  // saw: the night's dinner as the person saw it (the phone's Clear this night: refused when it's since changed)
  | { kind: "day.set"; day: string; dinner: Dinner | null; saw?: Dinner | null }
  // saw: the night's dinner as the person saw it when they pressed Cooked it (refused when it's since changed); rev:
  // that dish's version as they saw it (a recipe changed since uses nothing up), or on a family copy `after`, her own
  // change still on its way that last changed the dish
  | { kind: "day.cooked"; day: string; other?: string; save?: boolean; saw?: Dinner | null; rev?: number; after?: string }
  // saw: the cooked mark the person saw (its id; a mark from before ids were kept, its time)
  | { kind: "day.uncook"; day: string; saw?: string }
  | { kind: "fill"; week?: string }
  | { kind: "quick.pick"; dish: string; day?: string } // day: tonight as the person saw it
  | { kind: "list.add"; week: string; name: string; amount?: string; store?: string; price?: unknown; wic?: boolean }
  // price, wic: the item as the person saw it when they ticked it, which is what's kept (not what the list says by the
  // time the tick is run, a family copy's later)
  // item, rev (or after): a "running low at home" row's house item as the row showed it (an old tick never uses up a
  // replacement)
  // tick: an untick names the tick it takes back (the row's `tick`)
  | { kind: "list.check"; week: string; key: string; done: boolean; price?: number | null; wic?: boolean; item?: string; rev?: number; after?: string; tick?: string }
  | { kind: "list.move"; week: string; key: string; store: string }
  | { kind: "list.have"; week: string; key: string }
  | { kind: "list.remove"; week: string; id: string }
  | { kind: "list.wic"; week: string; key: string; wic: boolean } // "Paid with WIC" / "Not WIC", this trip only
  // list: the list as the person saw it (shop.token, listToken): one that's changed since is refused
  | { kind: "trip.done"; week: string; paid?: unknown; list?: string; saw?: number }
  | { kind: "trip.paid"; week: string; paid: unknown }
  | { kind: "staple"; key: string; name?: string; state: "ok" | "almost" | "out" }
  | { kind: "leftover"; what: string }
  // rev (here and below): the item's version as the person saw it, always sent; a change made on an older look, or
  // with none, is refused. after: on a family copy instead, her own change still on its way that last changed it.
  // batch: round three, a family copy's Pick several sends each of its Used up or Thrown out with the batch's own id
  | { kind: "house.gone"; id: string; how: "used" | "tossed"; rev?: number; after?: string; batch?: string }
  // round two: the house list. useBy: a printed date the person typed (never replaced by a guess)
  // unnamed: naming a scanned barcode that's waiting for a name (refused once it isn't waiting any more)
  | { kind: "house.add"; name: string; place?: Place; how?: How; count?: unknown; level?: Level; most?: boolean; words?: string; useBy?: string | null; days?: unknown; said?: string; sort?: Sort; code?: string; wic?: boolean; unnamed?: boolean; note?: string; wait?: string; look?: Look }
  | { kind: "house.more"; id: string; rev?: number; after?: string } // one more of a counted thing
  // useBy null: "Guess it again" (the person's date taken off); left out: as it is
  // (days: no date on it, but a person says about how many days it's good: a guess, theirs; look: its picture on the
  // shelf, its own cut-out one or the plain stock one, remembered for its barcode)
  | { kind: "house.change"; id: string; rev?: number; after?: string; name?: string; place?: Place; how?: How; count?: unknown; level?: Level; most?: boolean; words?: string; useBy?: string | null; days?: unknown; said?: string; sort?: Sort; note?: string; approve?: boolean; look?: Look }
  | { kind: "house.level"; id: string; level: Level; most?: boolean; rev?: number; after?: string }
  | { kind: "house.move"; id: string; place: Place; rev?: number; after?: string }
  | { kind: "house.back"; id: string; mark?: string } // undo a use-up or a toss (mark: its id, as the person saw it)
  // a barcode scanned or typed: one more of a counted thing the house has, the level of a level one, a new one from
  // what the house remembers, or one it doesn't know (park: kept to be named later, as the phone's camera does;
  // without it nothing is saved and the screen asks for the name). found: the outside lookup's name, set by this
  // OS's server only (server/kitchen.ts scan), never taken from a request
  // format: what the scanner said it read (ean13, ean8, upca, upce). did: on a family copy, what the scan did there;
  // the owner's OS refuses it when it would do something else now
  // when: a family copy's scan time (shown on the waiting row; a round-three copy sends it)
  | { kind: "scan"; code: string; format?: CodeFormat; place?: Place; park?: boolean; found?: string; did?: ScanDid; when?: string }
  // wait: the waiting scan the person let go (its identity, waitOf): one that isn't waiting any more is refused
  | { kind: "unnamed.drop"; code: string; wait?: string }
  // the outside lookup's name for one waiting scan, by its identity: made by the owner's OS's own lookup only (never
  // taken from a request or a copy: not in ACTION_KINDS), checked with the switch inside the step that saves it
  // code: the barcode it was asked for: the name is saved only on that scan of that barcode (final fix pass, A3)
  | { kind: "unnamed.found"; wait: string; code: string; name: string }
  // round three, the owner's OS only (a family copy sends each one as its own change): Pick several, then one press.
  // items: each thing by the version the person saw (rev), or on a copy her own earlier change of it (after)
  | { kind: "house.batch"; do: "move" | "used" | "tossed"; place?: Place; items: { id: string; rev?: number; after?: string }[] }
  // the one Undo of a batch of Used up or Thrown out: its label and each thing with the mark the person saw (100 at most)
  | { kind: "house.unbatch"; batch: string; items?: { id: string; mark: string }[] }
  | { kind: "list.anyway"; week: string; key: string; on: boolean } // the house has it: buy it anyway (or not)
  // put a done trip away: what was ticked off is already in the house; `add` names (by item key) what wasn't ticked
  // but was bought too
  | { kind: "trip.stow"; week: string; add?: string[] }
  // "Might have it": yes, that house item is the ingredient (remembered for that ingredient and that name). saw: the
  // name the person saw on it (one renamed since is refused: Sol, round two)
  | { kind: "list.same"; week: string; key: string; item: string; saw?: string }
  // the clean-out: Still good, Used up, Tossed, or (a level item) how full it is now; rev / after as above
  | { kind: "cleanout"; week: string; id: string; answer: "good" | "used" | "tossed" | "level"; level?: Level; most?: boolean; rev?: number; after?: string }
  | { kind: "cleanout.done"; week: string }
  | { kind: "shop.pick"; week: string; day: string }
  | { kind: "settings"; settings: Partial<Record<keyof Settings, unknown>> };
export const ACTION_KINDS = ["dish.add", "dish.edit", "dish.retire", "dish.delete", "day.set", "day.cooked", "day.uncook", "fill", "quick.pick", "list.add", "list.check", "list.move", "list.have", "list.remove", "list.wic", "trip.done", "trip.paid", "staple", "leftover", "house.gone", "cleanout", "cleanout.done", "shop.pick", "settings",
  "house.add", "house.more", "house.change", "house.level", "house.move", "house.back", "scan", "unnamed.drop", "list.anyway", "trip.stow", "list.same", "house.batch", "house.unbatch"] as const;
/** The changes round two added (an owner's OS older than round two doesn't know them: a family copy refuses them until
 *  that OS is up to date, server/kitchen-copy.ts). */
export const ROUND_TWO_KINDS: readonly Action["kind"][] = ["house.add", "house.more", "house.change", "house.level", "house.move", "house.back", "scan", "unnamed.drop", "list.anyway", "trip.stow", "list.same", "house.batch", "house.unbatch"];
/** What a scan did: one more of that thing, a new one (from what the house remembers: its name, how it's counted, where
 *  it went and its kind, so a copy's scan is refused when the barcode is remembered as something else by then: review
 *  M3), or parked to be named. */
// (again: round four, fix pass 1, S-H1: on her copy the scan only brought up the one already waiting there, `wait`; it
// adds nothing anywhere, and only brings that very scan up while it's still waiting: final pass, S-H1)
type ScanDid = { more: string } | { added: true; name?: string; how?: How; place?: Place; sort?: Sort } | { parked: true; again?: true; wait?: string };
/** once: a family copy's change ("<person>:<change id>"), the same on the copy and on the owner's OS. */
/** owner: the owner's name, for a line that says whose a remembered barcode name is (default "the owner"). madeAt: when
 *  a family copy's change was made there, on the kitchen's own clock (an older copy's scan is kept waiting with it). */
/** older: the rules as an owner's OS from before round four keeps them, for a change that has to land the same way
 *  there (a family copy whose owner's OS hasn't said "names" yet works its changes out by these; the owner's OS runs a
 *  copy's change sent in an older envelope by them): a barcode a person named is the owner's to rename, and a copy's
 *  parked scan that meets a barcode named meanwhile is refused rather than counted. */
/** made: when the change was made, by the clock (not the kitchen's own, which tests may hold still), for the order of
 *  renames (fix pass 1, S-H4); without it, madeAt or now. */
export type Ctx = { today: string; nowMs: number; tz: string; newId: () => string; once?: string; owner?: string; madeAt?: number; older?: boolean; made?: number };

/** The week a change names, by its own name (never its shopping day, which can move: a press left open as the day moved
 *  reaches the same week, or none). */
const weekAt = (s: Store, id: unknown) => {
  const i = s.weeks.findIndex((w) => w.id === id);
  if (i < 0) throw bad("That week isn't there any more. Look again.", 404);
  return i;
};
const dayKey = (v: unknown, ctx: Ctx, back = 14, ahead = 35) => {
  const d = String(v ?? "");
  // (a real day, never one like Nov 31: review M16)
  if (!isDate(d)) throw bad("Pick a day.");
  if (d < addDays(ctx.today, -back) || d > addDays(ctx.today, ahead)) throw bad("That day is too far off to plan here.");
  return d;
};
function dinnerOf(s: Store, v: any): Dinner | null {
  if (v === null || v === undefined) return null;
  if (v.kind === "leftovers" || v.kind === "out") return { kind: v.kind };
  if (v.kind === "words") { const text = one(v.text, MAX.words); if (!text) throw bad("Say what's for dinner."); return { kind: "words", text }; }
  if (v.kind === "dish") {
    const d = dishOf(s, String(v.dish ?? ""));
    if (!d) throw bad("That dish isn't on the list.", 404);
    if (d.retired) throw bad(`${d.name} is retired. Bring it back first.`, 409);
    return { kind: "dish", dish: d.id };
  }
  throw bad("A dinner is a dish, a few words, leftovers or eating out.");
}
const sameDinner = (a: Dinner | null | undefined, b: Dinner | null | undefined) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
/** A night changes: the dishes people took off it stay taken off (Fill won't put them back that week), and a dish this
 *  change takes off is added to them. Every way a night changes goes through here. */
function setNight(s: Store, day: string, next: Partial<Day>) {
  const was = s.days[day];
  const now = { dinner: was?.dinner ?? null, set: was?.set ?? null, cooked: was?.cooked ?? null, ...next };
  const off = was?.dinner?.kind === "dish" && !sameDinner(now.dinner, was.dinner) ? [was.dinner.dish] : [];
  const cleared = [...new Set([...(was?.cleared ?? []), ...off])];
  s.days[day] = { dinner: now.dinner, set: now.set, cooked: now.cooked, ...(cleared.length ? { cleared } : {}) };
}
const DISHES_FULL = () => bad(`There are already ${MAX.dishes} dishes. Retire some first.`, 429);
/** Cooking a dish uses its non-staple ingredients from the house: for each, the counted thing that stands for it and
 *  goes bad soonest (then the oldest) goes down by one, or is used up when it was the last one (a whole box of
 *  spaghetti: gone). Things kept by level or in words (ketchup, freezer meat) and staples aren't changed: they're
 *  asked about at the clean-out. One house item is used once per dinner. */
/** A mark's own id that never depends on what else the change made (Sol, round two: a restock on the owner's OS before
 *  her Cooked it arrived turned a use-up into one less, which moved the next id, so her Undo named a mark the owner's OS
 *  didn't have). On a family copy's change it's worked out from the change itself and `what` (the night, or the house
 *  thing used up), the same on both sides; anyone else's is a fresh one. */
const markId = (ctx: Ctx, what: string) => (ctx.once ? seededIds(`mark:${ctx.once}:${what}`)() : ctx.newId());
function usedBy(s: Store, dish: Dish, who: Who, ctx: Ctx): { used: string[]; less: string[]; revs: Record<string, number> } {
  const used: string[] = [], less: string[] = [], at = new Date(ctx.nowMs).toISOString();
  // (what stands for each ingredient is looked up before anything changes: a name that's only "Might have it" isn't used)
  const idx = houseIndex(s, ctx.today), picks = dish.ingredients.filter((i) => !i.staple).map((ing) => idx.have(ing.name).filter((x) => x.how === "count"));
  for (const options of picks) {
    const h = options.find((x) => !used.includes(x.id) && !less.includes(x.id));
    if (!h) continue;
    bump(h, ctx);
    if (h.count > 1) { h.count--; less.push(h.id); }
    else { h.gone = { how: "used", by: who.name, role: who.role, at, id: markId(ctx, `used:${h.id}`) }; used.push(h.id); }
  }
  const revs: Record<string, number> = {};
  for (const id of [...used, ...less]) revs[id] = s.house.find((h) => h.id === id)!.rev;
  return { used, less, revs };
}
/** A house item changes: its version goes up, and it says whose change on a family copy made it (or none's). */
function bump(h: HouseItem, ctx: Ctx) { h.rev++; h.edit = ctx.once ?? null; }
/** What a new house item may say; everything else is worked out (house.add, a tick, leftovers, a scan). */
type NewHouse = { id?: string; name: string; kind?: "bought" | "leftover"; place?: Place; how?: How; count?: number; level?: Level | null; most?: boolean; words?: string; sort?: Sort; useBy?: string | null; keep?: number | null; since?: string; code?: string | null; from?: string | null; wic?: boolean };
/** A new house item: its kind of food from its name unless said, kept where that kind lives unless said, and its
 *  use-by the printed date when one was typed, else the guess (`keep` days a barcode remembers, else the KEEP table)
 *  counted from today (or from `since`, the day it came home, when the family's copy brought the change late). */
function addHouse(s: Store, n: NewHouse, who: Who, ctx: Ctx) {
  if (s.house.filter((x) => !x.gone).length >= MAX.house) throw FULL();
  const kind = n.kind ?? "bought", sort = n.sort ?? (kind === "leftover" ? "leftovers" : sortOf(n.name)), place = n.place ?? HOME[sort];
  const how: How = n.how ?? (kind === "leftover" ? "words" : "count"), since = n.since ?? ctx.today;
  const guess = n.keep !== undefined && n.keep !== null ? addDays(since, n.keep) : keepUntil(sort, place, since);
  const useBy = n.useBy ?? guess;
  const item: HouseItem = {
    id: n.id ?? ctx.newId(), name: n.name, kind, added: stamp(who, ctx.nowMs), useBy, from: n.from ?? null, gone: null,
    place, how, count: how === "count" ? n.count ?? 1 : 1, level: how === "level" ? n.level ?? "full" : null, words: how === "words" ? n.words ?? "" : "", ...(how === "level" && (n.level ?? "full") === "full" && n.most ? { most: true } : {}),
    sort, dated: n.useBy ? "typed" : useBy ? "guess" : "none", since, code: n.code ?? null, rev: 1, changed: null, ...(n.wic ? { wic: true } : {}), edit: ctx.once ?? null,
  };
  s.house.push(item);
  trimGone(s, ctx.nowMs);
  return item;
}
const FULL = () => bad("The house list is full. Do a clean-out first.", 429);
/** A thing's short note (round three): plain words, MAX.houseNote at most; empty takes it off. */
function setNote(h: HouseItem, v: unknown) { const t = one(v, MAX.houseNote); if (t) h.note = t; else delete h.note; }
/** Its own picture or the plain one, kept with its barcode: refused before anything changes when it can't be. */
function lookOk(look: unknown, code: string | null | undefined, name: string) {
  if (look === undefined) return;
  if (look !== "own" && look !== "plain") throw bad("Pick its own picture or the plain one.");
  if (!code) throw bad(`${name} has no barcode, so it has the plain picture already.`, 409);
}
function setLook(s: Store, h: HouseItem, look: unknown) {
  const known = look !== undefined && h.code ? own(s.codes, h.code) : undefined;
  if (known) { const { look: _was, ...rest } = known; put(s.codes, h.code!, look === "plain" ? { ...rest, look: "plain" } : rest); }
}
/** Was this change made after that name was given (or at the same moment, and second by the key every OS compares)? */
const madeOn = (ctx: Ctx) => ctx.made ?? ctx.madeAt ?? ctx.nowMs;
function madeAfter(ctx: Ctx, n: Named) {
  const made = madeOn(ctx), then = Date.parse(n.at), key = ctx.once ?? "";
  return made > then || (made === then && key >= n.key);
}
/** Remember what a barcode is (a person named it, or the outside lookup did), with how long it kept when a date was
 *  typed for it. The oldest are let go past MAX.codes. */
function remember(s: Store, h: HouseItem, who: Who, ctx: Ctx, from: Code["from"] = "person", set?: { name: boolean; how: boolean; place: boolean; sort: boolean }, learned = false) {
  if (!h.code) return;
  const was = own(s.codes, h.code);
  // round four: whoever names a barcode last sets what the house remembers about
  // it, the name and the usual place, how it's counted and its kind, the owner or the family alike. Before round four
  // (ctx.older) a name a person gave was the owner's to change: the family's rename renamed that one thing only.
  if (was && ctx.older && who.role !== "owner" && was.from !== "lookup") { s.unnamed = s.unnamed.filter((u) => u.code !== h.code); return; }
  // (how long it keeps is learned from a printed date, or from the days a person said: `learned`)
  const keep = (h.dated === "typed" || learned) && h.useBy ? Math.max(0, Math.min(MAX.keep, Math.round((Date.parse(`${h.useBy}T12:00:00Z`) - Date.parse(`${h.since}T12:00:00Z`)) / 86_400_000))) : was?.keep ?? null;
  // a change of one thing (`set`: what it changed) remembers only that: changing just a printed date keeps the
  // remembered name (Astra 1)
  const mine = (k: "name" | "how" | "place" | "sort") => !was || !set || set[k];
  const gone = () => { s.unnamed = s.unnamed.filter((u) => u.code !== h.code); };
  if (was && !ctx.older) {
    // a change that names nothing the house remembers (a note, a printed date): only how long it kept is learned, and
    // the entry is otherwise as it was (fix pass 1, S-M1)
    if (set && !set.name && !set.how && !set.place && !set.sort) { if (keep !== was.keep) put(s.codes, h.code, { ...was, keep }); return gone(); }
    // the last rename is the one made last, not the one that arrived last: a rename made before the name the house has
    // now (a family copy's, on its way meanwhile) renames its own thing only (fix pass 1, S-H4; ties: the same way on
    // every OS)
    if (mine("name") && was.named && !madeAfter(ctx, was.named)) { if (keep !== was.keep) put(s.codes, h.code, { ...was, keep }); return gone(); }
  }
  const named = mine("name") ? { named: { at: new Date(madeOn(ctx)).toISOString(), key: ctx.once ?? "" } } : was?.named ? { named: was.named } : {};
  put(s.codes, h.code, { name: mine("name") ? h.name : was!.name, how: mine("how") ? h.how : was!.how, place: mine("place") ? h.place : was!.place, sort: mine("sort") ? h.sort : was!.sort, keep, by: stamp(who, ctx.nowMs), from: mine("name") ? from : was!.from, ...named, ...(was?.look ? { look: was.look } : {}) });
  const all = Object.entries(s.codes);
  // past the limit the oldest is let go (whoever named it: round four); before round four a family member's new
  // barcode let go of the oldest one that wasn't the owner's (its own, when every other was), never one the owner named
  if (all.length > MAX.codes) {
    const old = all.sort((a, b) => a[1].by.at.localeCompare(b[1].by.at)), drop = !ctx.older || who.role === "owner" ? old[0] : old.find((x) => x[1].by.role !== "owner")!;
    s.codes = Object.fromEntries(old.filter((x) => x !== drop));
  }
  s.unnamed = s.unnamed.filter((u) => u.code !== h.code);
}
// ── what people type about a house item, checked ──
const placeOf = (v: unknown): Place => { if (isPlace(v)) return v as Place; throw bad("Pick where it's kept: the fridge, the freezer, the pantry, or somewhere else."); };
/** Which picture stands on the shelf for a barcode: its own, cut out, or the plain stock one. */
export type Look = "own" | "plain";
/** How full a thing is now; three quarters only ever beside "full" (FILLS). */
function setFill(h: HouseItem, level: unknown, most: unknown) {
  h.level = levelOf(level);
  if (most !== undefined && typeof most !== "boolean") throw bad("Pick how full it is.");
  if (h.level === "full" && most) h.most = true; else delete h.most;
}
/** About how many days a person says something with no date on it is good (0 is today). */
const daysOf = (v: unknown) => { const n = typeof v === "number" ? v : /^\s*\d+\s*$/.test(String(v ?? "")) ? Number(v) : NaN; if (!Number.isInteger(n) || n < 0 || n > MAX.keep) throw bad("About how many days it's good is a whole number."); return n; };
/** The day a number of days was said on: today, or the day a family copy says (`said`), when it took a while to get
 *  here. Never a day to come, nor one from long ago. */
const saidOn = (v: unknown, ctx: Ctx) => (typeof v === "string" && YMD.test(v) && v < ctx.today && v >= addDays(ctx.today, -90) ? v : ctx.today);
const levelOf = (v: unknown): Level => { if (isLevel(v)) return v as Level; throw bad("Pick how full it is: full, half, a quarter, almost empty or empty."); };
const sortIn = (v: unknown): Sort => { if (isSort(v)) return v as Sort; throw bad("Pick what kind of food it is."); };
const howOf = (v: unknown): How => { if (isHow(v)) return v as How; throw bad("Say how it's kept track of: how many, how full, or in your own words."); };
const countOf = (v: unknown) => {
  const n = typeof v === "number" ? v : /^\s*\d+\s*$/.test(String(v ?? "")) ? Number(v) : NaN;
  if (!Number.isInteger(n) || n < 1 || n > MAX.count) throw bad(`How many is a whole number from 1 to ${MAX.count}.`);
  return n;
};
/** A printed date a person typed: a real day, from two months back to ten years ahead. */
const typedDate = (v: unknown, ctx: Ctx) => {
  const d = String(v ?? "");
  if (!YMD.test(d) || Number.isNaN(Date.parse(`${d}T12:00:00Z`)) || new Date(`${d}T12:00:00Z`).toISOString().slice(0, 10) !== d) throw bad("Type the date as it's printed, like Dec 4, or leave it empty.");
  if (d < addDays(ctx.today, -60) || d > addDays(ctx.today, MAX.keep)) throw bad("That date is too far off. Check it and try again.");
  return d;
};
/** When a scan kept to be named was scanned: a copy's own time for it, or an older copy's when her change was made
 *  there (A2); within reason; else now. */
function scanAt(a: { when?: unknown }, ctx: Ctx, now: Stamp) {
  const fair = (t: number) => Number.isFinite(t) && t <= ctx.nowMs + 300_000 && t >= ctx.nowMs - 7 * 86_400_000;
  return typeof a.when === "string" && isTime(a.when) && fair(Date.parse(a.when)) ? new Date(Date.parse(a.when)).toISOString()
    : ctx.once && ctx.madeAt !== undefined && fair(ctx.madeAt) ? new Date(ctx.madeAt).toISOString() : now.at;
}
/** The day a family copy's scan was made, for one that took a while to get here: what it added came home that day. Never
 *  a day to come; not by the older rules, nor for a scan made here (today, as anything added here). */
const scanDay = (a: { when?: unknown }, ctx: Ctx, now: Stamp): { since?: string } => {
  if (!ctx.once || ctx.older) return {};
  const day = dayOf(scanAt(a, ctx, now), ctx.tz);
  return day < ctx.today ? { since: day } : {};
};
/** The house item a change names, as the person saw it: its version (always: a change with none is refused, never
 *  waved through), or on a family copy her own earlier change still on its way that last changed it (`after`, still
 *  the last change of it here: one built on a change that was refused is refused too). */
const houseAt = (s: Store, a: { id?: unknown; rev?: unknown; after?: unknown }, who: Who, ctx: Ctx) => {
  // (round four: on a family copy her scan's thing had its own id; on the owner's OS that scan was taken into the one
  // the waiting row became, which keeps her scan's identity: her change of it by that id finds it, the same version
  // check after it: fix pass 1, S-H2. Not by the older rules: S-M2)
  const h = s.house.find((x) => x.id === a.id && !x.gone)
    ?? (ctx.once && !ctx.older && typeof a.id === "string" ? s.house.find((x) => !x.gone && !!x.waits?.some((w) => itemIdFor(w) === a.id)) : undefined);
  if (!h) throw bad("That isn't in the house list any more.", 404);
  const ok = a.after !== undefined && ctx.once ? h.edit === `${who.name}:${String(a.after)}` : typeof a.rev === "number" || (typeof a.rev === "string" && /^\d+$/.test(a.rev)) ? Number(a.rev) === h.rev : false;
  if (!ok) throw CHANGED(h.name);
  return h;
};
const NOT_WAITING = () => bad("That isn't waiting for a name any more. Look again.", 409);
/** An older copy's name or Let it go that can't be tied to the very scan her copy queued (final fix pass, A2). */
const WHICH_SCAN = () => bad("That couldn't be matched to one scan waiting for a name, so nothing was changed. Open the scans waiting for a name again, then try once more.", 409);
/** The waiting scan a name or Let it go is for. By its identity (`wait`, round three). A change that names none: from a
 *  family copy (an older copy's code), only the very scan that copy itself queued, the one its scan parked or found
 *  waiting (Unnamed.copies), however long it took to get here; anything else from a copy is refused in words that send
 *  the person back to the waiting list (final fix pass, A2: the five minutes two clocks may disagree by is gone). From
 *  this OS's own screen (an older browser tab), what's waiting by that barcode, as before. */
function waitingFor(s: Store, code: string, a: { wait?: unknown }, who: Who, ctx: Ctx): Unnamed | undefined {
  // (or by an identity a family copy gave its own scan of the barcode before it met this row: round four)
  // (not by the older rules: fix pass 1, S-M2)
  if (a.wait !== undefined) return s.unnamed.find((x) => x.code === code && (waitOf(x) === a.wait || (!ctx.older && !!x.aka?.includes(String(a.wait)))));
  const u = s.unnamed.find((x) => x.code === code);
  if (u && ctx.once && !u.copies?.includes(who.name)) throw WHICH_SCAN();
  return u;
}
/** A thing takes in another waiting scan's identity (round four: a copy's scan counted into it). */
function tookIn(h: HouseItem, wait: string) { if (wait && h.id !== itemIdFor(wait) && !h.waits?.includes(wait)) h.waits = [...(h.waits ?? []), wait].slice(-COPIES); }
/** What a waiting scan became, by its identity (round four): the thing made of it (its own id), or the thing it was
 *  counted into or that took it in (`waits`), with that barcode, still in the house. */
function madeOf(s: Store, code: string, wait: string): HouseItem | undefined {
  const own = itemIdFor(wait);
  return s.house.find((x) => !x.gone && x.code === code && x.id === own) ?? s.house.find((x) => !x.gone && x.code === code && !!x.waits?.includes(wait));
}
const CHANGED = (name: string) => bad(`Someone changed ${name} since you opened it. Look again, then make your change.`, 409);
/** The same rule for a dish (Cooked it, as dish edits have it). */
const dishSeen = (x: Dish, a: { rev?: unknown; after?: unknown }, who: Who, ctx: Ctx) =>
  a.after !== undefined && ctx.once ? x.edit === `${who.name}:${String(a.after)}` : (typeof a.rev === "number" || typeof a.rev === "string") && Number(a.rev) === x.rev;
const PLACE_INTO: Record<Place, string> = { fridge: "into the fridge", freezer: "into the freezer", pantry: "into the pantry", other: "somewhere else" };
const PLACE_IN: Record<Place, string> = { fridge: "in the fridge", freezer: "in the freezer", pantry: "in the pantry", other: "put away" };
/** Words for what a scan or a change did, short enough to show over a phone's camera. */
const lineFor = (h: HouseItem, what: string) => `${cap(one(h.name, 40))}, ${what}. ${cap(PLACE_IN[h.place])}.`;
const listKey = (s: Store, i: number, key: unknown, today: string) => {
  const k = String(key ?? "");
  const it = listFor(s, i, today).find((x) => x.key === k);
  if (!it) throw bad("That isn't on the list any more. Look again.", 404);
  return it;
};

/** One change of a house thing, as the person made it (house.change, and a name for a scan the lookup named meanwhile):
 *  only what's given changes. A name counts as the person's (remembered for the barcode) only when it changed, or when
 *  `approve` says the person said a looked-up name is right (fix 1: saving a note or a date never approves a name). */
type ThingEdit = { name?: string; place?: unknown; sort?: unknown; how?: unknown; count?: unknown; level?: unknown; most?: unknown; words?: unknown; useBy?: unknown; days?: unknown; said?: unknown; note?: unknown; approve?: boolean; look?: unknown };
function changeThing(s: Store, h: HouseItem, a: ThingEdit, who: Who, ctx: Ctx, now: Stamp): string {
      const next = { ...h }, was = { ...h };
      if (a.name !== undefined) { next.name = one(a.name, MAX.ingName); if (!next.name) throw bad("Say what it is."); }
      if (a.place !== undefined && a.place !== null && a.place !== "") next.place = placeOf(a.place);
      if (a.sort !== undefined) next.sort = sortIn(a.sort);
      if (a.how !== undefined) next.how = howOf(a.how);
      if (next.how === "count") { next.count = a.count !== undefined ? countOf(a.count) : h.how === "count" ? h.count : 1; next.level = null; next.words = ""; }
      if (next.how === "level") { if (a.level !== undefined) setFill(next, a.level, a.most); else next.level = h.level ?? "full"; next.count = 1; next.words = ""; } else delete next.most;
      if (next.how === "words") { next.words = a.words !== undefined ? one(a.words, MAX.amount) : h.how === "words" ? h.words : ""; next.count = 1; next.level = null; }
      // the date: one typed now is the person's; taken off (null), or a guess when the kind or the place changed, is
      // the table's again; a date a person typed before stays theirs. A move starts a guess again from today, the one
      // rule for a move here and on the phone (review M14); a new kind alone counts from the day it came in.
      // days: no date on it, but the person says about how long: still a guess ("about"), theirs, and what this barcode
      // starts at next time
      const learned = !(a.useBy !== undefined && a.useBy !== null && a.useBy !== "") && a.days !== undefined;
      if (a.useBy !== undefined && a.useBy !== null && a.useBy !== "") { next.useBy = typedDate(a.useBy, ctx); next.dated = "typed"; }
      else if (learned) {
        // (said on a day before the one it's down as coming in, a family copy's add that got here late: it was in the
        // house by then, and what the barcode learns counts from that day)
        const said = saidOn(a.said, ctx);
        next.useBy = addDays(said, daysOf(a.days)); next.dated = "guess";
        if (said < h.since) next.since = said;
      }
      else if (a.useBy !== undefined || (h.dated !== "typed" && (next.sort !== h.sort || next.place !== h.place))) {
        next.useBy = keepUntil(next.sort, next.place, next.place !== h.place ? ctx.today : h.since); next.dated = next.useBy ? "guess" : "none";
      }
      lookOk(a.look, h.code, h.name);
      const renamed = a.name !== undefined && next.name !== h.name;
      Object.assign(h, next, { rev: h.rev + 1, changed: now, edit: ctx.once ?? null });
      if (!next.most) delete h.most;
      if (a.note !== undefined) setNote(h, a.note);
      // round four: a rename (or a looked-up name said to be right) remembers this thing as it is now, its name, place,
      // count and kind together; anything else only what really changed (fix pass 1, S-M1). The older rules as they were.
      const naming = renamed || a.approve === true;
      remember(s, h, who, ctx, "person", ctx.older ? { name: naming, how: a.how !== undefined, place: next.place !== was.place, sort: a.sort !== undefined }
        : naming ? { name: true, how: true, place: true, sort: true } : { name: false, how: next.how !== was.how, place: next.place !== was.place, sort: next.sort !== was.sort }, learned);
      setLook(s, h, a.look);
      // a rename says plainly which name it changed: the barcode's, or this one thing's (round three)
      if (!renamed) return "Saved.";
      const kept = h.code ? own(s.codes, h.code) : undefined;
      if (!kept) return "Renamed.";
      if (kept.name === h.name) return `Renamed. The house will call this barcode ${one(h.name, 40)} from now on.`;
      // (by round four's rule: a rename made after this one meanwhile, fix pass 1, S-H4)
      if (!ctx.older) return `Renamed this one only. This barcode was renamed ${one(kept.name, 40)} after your change, so the house calls it that.`;
      // (only before round four's rule, on a family copy whose owner's OS hasn't had its update: the name is everyone's
      // to change now, so the line says what's missing, never whose it is)
      // (two short sentences, by the configured name: fix 1, Neon N8)
      return `Renamed this one only. The house still calls this barcode ${one(kept.name, 40)} until ${ctx.owner ? `${ctx.owner}'s` : "the owner's"} OS updates.`;
}
/** One person's change, on the store as it is now. Returns what the screen needs back (a message, a new id). */
/** What a change answers: a line to show, the id it made, and for a scan whether the barcode was new (unknown, with
 *  the outside lookup's name for the add form when there was one: found) or belongs to something kept by level (open:
 *  show its level). */
// waiting: a scan of a barcode already waiting for a name brings that one up (round three, A5): that one's identity.
// wait: a scan kept to be named: its identity
export type Applied = { ok: true; note?: string; id?: string; unknown?: true; open?: string; found?: string; did?: ScanDid; waiting?: string; wait?: string };
/** A use-up mark as Undo names it: its own id (a mark from before ids were kept: its time). */
export const markOf = (g: Gone) => g.id ?? `t:${g.at}`;
export function apply(s: Store, a: Action, who: Who, ctx: Ctx): Applied {
  const now = stamp(who, ctx.nowMs);
  switch (a.kind) {
    case "dish.add": {
      const d = dishInput(a.dish);
      if (activeDishes(s).some((x) => x.name.toLowerCase() === d.name.toLowerCase())) throw bad(`${d.name} is already on the list.`, 409);
      if (s.dishes.length >= MAX.dishes) throw DISHES_FULL();
      const id = ctx.newId();
      s.dishes.push({ id, ...d, retired: null, rev: 1, added: now, changed: null, edit: ctx.once ?? null });
      return { ok: true, id, note: `${d.name} added.` };
    }
    case "dish.edit": {
      const x = dishOf(s, a.id);
      if (!x) throw bad("That dish isn't on the list.", 404);
      // made on the dish as it was then: the version number the person saw, or (a family copy's edit queued after
      // their own earlier one) that earlier change still being the dish's last
      const since = a.after !== undefined && ctx.once ? x.edit !== `${who.name}:${a.after}` : Number(a.rev) !== x.rev;
      if (since) throw bad(`Someone changed ${x.name} since you opened it. Look again, then make your change.`, 409);
      const d = dishInput(a.dish);
      if (activeDishes(s).some((y) => y.id !== x.id && y.name.toLowerCase() === d.name.toLowerCase())) throw bad(`${d.name} is already on the list.`, 409);
      Object.assign(x, d, { rev: x.rev + 1, changed: now, edit: ctx.once ?? null });
      return { ok: true, note: "Saved." };
    }
    case "dish.retire": {
      const x = dishOf(s, a.id);
      if (!x) throw bad("That dish isn't on the list.", 404);
      if (a.back) {
        if (activeDishes(s).some((y) => y.name.toLowerCase() === x.name.toLowerCase())) throw bad(`There's already a ${x.name} on the list.`, 409);
        x.retired = null;
      } else x.retired = now.at;
      x.rev++; x.changed = now; x.edit = ctx.once ?? null;
      return { ok: true, note: a.back ? `${x.name} is back.` : `${x.name} retired. Its nights stay in the history.` };
    }
    case "dish.delete": {
      const x = dishOf(s, a.id);
      if (!x) throw bad("That dish isn't on the list.", 404);
      if (hasHistory(s, x.id)) throw bad(`${x.name} has been on the menu, so it can only be retired.`, 409);
      s.dishes = s.dishes.filter((d) => d.id !== x.id);
      return { ok: true, note: `${x.name} deleted.` };
    }
    case "day.set": {
      const day = dayKey(a.day, ctx);
      const dinner = dinnerOf(s, a.dinner);
      if (s.days[day]?.cooked) throw bad("That night is already marked as cooked. Undo that first.", 409);
      if (a.saw !== undefined && !sameDinner(s.days[day]?.dinner, a.saw)) throw bad("That night's dinner changed since you opened it. Look again, then make your change.", 409);
      // a person's choice is locked; clearing a night leaves it empty for "Fill the empty days", which won't put back
      // a dish taken off it
      setNight(s, day, { dinner, set: dinner ? now : null, cooked: null });
      return { ok: true };
    }
    case "day.cooked": {
      const day = dayKey(a.day, ctx, 14, 0);
      const d = s.days[day];
      if (d?.cooked) throw bad("Already marked.", 409);
      const other = a.other === undefined ? "" : one(a.other, MAX.words);
      if (a.other !== undefined && !other) throw bad("Say what you made.");
      let note: string | undefined, id: string | undefined;
      if (other) {
        let made: Dish | undefined;
        if (a.save) {
          made = activeDishes(s).find((x) => x.name.toLowerCase() === other.toLowerCase());
          if (!made) {
            if (s.dishes.length >= MAX.dishes) throw DISHES_FULL();
            id = ctx.newId();
            made = { id, name: cap(other), cook: "", methods: [], ingredients: [], note: "", retired: null, rev: 1, added: now, changed: null, edit: ctx.once ?? null };
            s.dishes.push(made);
            note = `${made.name} saved as a dish. Add its ingredients under Dishes.`;
          }
        }
        // (its own mark too, so its Undo names it: Sol, round one M5)
        setNight(s, day, { cooked: { ...(made ? { dish: made.id } : { words: other }), id: markId(ctx, `night:${day}`), by: who.name, role: who.role, at: now.at } });
        return { ok: true, note, id };
      }
      // Cooked it is for the dinner the person saw planned, always named: one changed since (by someone else, or before
      // a copy's change got here), or none named, isn't marked, and nothing is used up (review M2)
      if (a.saw === undefined || !sameDinner(d?.dinner, a.saw)) throw bad("That night's dinner changed since you opened it. Look again, then mark it.", 409);
      if (!d?.dinner || (d.dinner.kind !== "dish" && d.dinner.kind !== "words")) throw bad("Nothing was planned that night. Use Made something else.", 409);
      if (d.dinner.kind === "words") { d.cooked = { words: d.dinner.text, id: markId(ctx, `night:${day}`), by: who.name, role: who.role, at: now.at }; return { ok: true }; }
      const dish = dishOf(s, d.dinner.dish);
      // and for the recipe the person saw: one edited since (another sign-in, before a copy's change got here) uses
      // nothing up (review M2)
      if (dish && !dishSeen(dish, a, who, ctx)) throw bad(`Someone changed ${dish.name} since you opened it. Look again, then mark it.`, 409);
      const took = dish ? usedBy(s, dish, who, ctx) : { used: [], less: [], revs: {} };
      d.cooked = { dish: d.dinner.dish, used: took.used, ...(took.less.length ? { less: took.less } : {}), revs: took.revs, id: markId(ctx, `night:${day}`), by: who.name, role: who.role, at: now.at };
      return { ok: true };
    }
    case "day.uncook": {
      const day = dayKey(a.day, ctx, 14, 0);
      const d = s.days[day];
      if (!d?.cooked) throw bad("That night isn't marked.", 409);
      // always for the mark the person saw (none named is refused too: review H2)
      if (a.saw === undefined || a.saw !== (d.cooked.id ?? d.cooked.at)) throw bad("That night was marked again since you opened it. Look again, then undo it.", 409);
      const c = d.cooked, revs = c.revs;
      // a mark from the round-one file kept no versions of what it used, so nothing tells whether that's been put back
      // and used again since: the night is unmarked and nothing is put back (review H2, round two)
      if (!revs && (c.used?.length || c.less?.length)) { d.cooked = null; return { ok: true, note: "Unmarked. What it used wasn't put back. Change that under In the house if you need to." }; }
      const used = (c.used ?? []).map((id) => s.house.find((x) => x.id === id)), less = (c.less ?? []).map((id) => s.house.find((x) => x.id === id));
      // put back only what's still exactly as cooking left it: one thing changed since (put back, used up again,
      // counted again) and nothing is undone, the cooked mark stays (review H2)
      if (revs) {
        const same = (h: HouseItem | undefined, id: string) => !!h && h.rev === revs[id];
        if (!(c.used ?? []).every((id, k) => same(used[k], id) && used[k]!.gone?.how === "used") || !(c.less ?? []).every((id, k) => same(less[k], id) && !less[k]!.gone))
          throw bad("Something that dinner used has changed since, so it wasn't undone. Look again, then change what's in the house by hand.", 409);
        if (s.house.filter((x) => !x.gone).length + used.length > MAX.house) throw FULL();
      }
      for (const h of used) if (h?.gone?.how === "used") { h.gone = null; bump(h, ctx); }
      for (const h of less) if (h && !h.gone && h.how === "count" && h.count < MAX.count) { h.count++; bump(h, ctx); }
      d.cooked = null;
      return { ok: true };
    }
    case "fill": {
      const i = a.week ? weekAt(s, a.week) : weekOf(s, ctx.today) >= 0 ? weekOf(s, ctx.today) : upcoming(s, ctx.today);
      if (i < 0) throw bad("There's no week to fill yet.", 409);
      const filled = draft(s, i, ctx.today, ctx.tz);
      return { ok: true, note: filled.length ? `Filled ${filled.length} ${filled.length === 1 ? "night" : "nights"}.` : "No empty nights to fill, or no dishes left that aren't already this week." };
    }
    case "quick.pick": {
      const d = dishOf(s, a.dish);
      if (!d || d.retired) throw bad("That dish isn't on the list.", 404);
      if (a.day !== undefined && a.day !== ctx.today) throw bad("That was for an earlier night's dinner, so it wasn't set. Pick again if it still stands.", 409);
      if (s.days[ctx.today]?.cooked) throw bad("Tonight is already marked as cooked.", 409);
      setNight(s, ctx.today, { dinner: { kind: "dish", dish: d.id }, set: now, cooked: null });
      return { ok: true, note: `Tonight: ${d.name}.` };
    }
    case "list.add": {
      const i = weekAt(s, a.week);
      const w = s.weeks[i];
      if (w.trip) throw bad("That trip is done. Add it to the next list.", 409);
      const name = one(a.name, MAX.ingName);
      if (!name) throw bad("Say what to get.");
      if (w.own.length >= MAX.own) throw bad("That list is long enough already.", 429);
      if (listFor(s, i, ctx.today).some((x) => itemKey(x.name) === itemKey(name) && !x.checked)) throw bad(`${name} is already on the list.`, 409);
      const id = ctx.newId();
      w.own.push({ id, name, amount: one(a.amount, MAX.amount), store: one(a.store, MAX.store), price: price(a.price), added: now, ...(a.wic === true ? { wic: true } : {}) });
      return { ok: true, id };
    }
    case "list.check": {
      const i = weekAt(s, a.week);
      const w = s.weeks[i];
      if (w.trip) throw bad("That trip is done.", 409);
      const it = listKey(s, i, a.key, ctx.today);
      const from = `${w.start}:${it.key}`;
      if (a.done) {
        if (own(w.checked, it.key)) return { ok: true };
        // a tick for a "running low at home" row is for that row only: one that's become a dinner's row since (the
        // same name) isn't bought as something else (review M6)
        if ((a.item !== undefined || a.rev !== undefined || a.after !== undefined) && it.from !== "house") throw CHANGED(it.name);
        const paid = a.price === undefined ? it.price : a.price === null ? null : typeof a.price === "number" && Number.isFinite(a.price) && a.price >= 0 && a.price <= MAX.budget ? Math.round(a.price * 100) / 100 : null;
        if (a.price !== undefined && a.price !== null && paid === null) throw bad("A price is a dollar amount, like 4.50.");
        if (a.wic !== undefined && typeof a.wic !== "boolean") throw bad("Paid with WIC, or not.");
        const wic = a.wic ?? it.wic;
        let staple: Staple | null = null, house: string | undefined, was: string | undefined;
        if (it.from === "staple") { staple = own(s.staples, it.key) ?? null; delete s.staples[it.key]; }
        else if (it.from === "house") {
          // a level item running low: the new one is full, the old one is used up (unticking brings it back). The
          // tick names that one as the row showed it, so an old tick never uses up a replacement (review M6)
          if (a.item !== it.id) throw CHANGED(it.name);
          const old = houseAt(s, { id: a.item, rev: a.rev, after: a.after }, who, ctx);
          old.gone = { how: "used", by: who.name, role: who.role, at: now.at, id: ctx.newId() }; bump(old, ctx); was = old.id;
          house = addHouse(s, { name: it.name, place: old?.place, how: "level", level: "full", sort: old?.sort, code: old?.code ?? null, from, wic }, who, ctx).id;
        } else house = addHouse(s, { name: it.name, from, wic }, who, ctx).id;
        put(w.checked, it.key, { ...now, name: it.name, store: it.store, price: paid, ...(it.from === "staple" ? { staple } : {}), ...(house ? { house } : { id: markId(ctx, `tick:${it.key}`) }), ...(was ? { was } : {}), ...(wic ? { wic: true } : {}) });
      } else {
        const c = own(w.checked, it.key);
        if (!c) return { ok: true };
        // the tick the person saw, by its own identity: one unticked and ticked again since stays (review H4)
        if (a.tick === undefined || a.tick !== tickOf(c)) throw bad(`${it.name} was ticked again since you looked. Look again, then untick it.`, 409);
        // what checking it off put in the house goes back out, found by its own id (the shopping day may have moved
        // since; a tick from before ids were kept is found by where it came from). One that's been changed since (a
        // count, a date, used up) isn't taken back at all: the untick is refused (review H4)
        const made = c.house ? s.house.find((h) => h.id === c.house) : undefined;
        if (made && (made.gone || made.rev !== 1)) throw bad(`${made.name} has been changed in the house since it was ticked, so it can't be unticked. Change it under In the house instead.`, 409);
        const old = c.was ? s.house.find((h) => h.id === c.was) : undefined;
        if (old && !(old.gone?.how === "used" && old.gone.at === c.at)) throw bad(`${old.name} has been changed in the house since it was ticked, so it can't be unticked. Change it under In the house instead.`, 409);
        if (c.staple) put(s.staples, it.key, c.staple);
        s.house = s.house.filter((h) => h.gone || !(c.house ? h.id === c.house : h.from === from));
        if (old) { old.gone = null; bump(old, ctx); }
        delete w.checked[it.key];
      }
      return { ok: true };
    }
    case "list.move": {
      const i = weekAt(s, a.week);
      const it = listKey(s, i, a.key, ctx.today);
      put(s.weeks[i].moved, it.key, one(a.store, MAX.store));
      return { ok: true };
    }
    case "list.have": {
      const i = weekAt(s, a.week);
      const it = listKey(s, i, a.key, ctx.today);
      if (it.from !== "dishes") throw bad("Only the dinners' ingredients can be marked as in the house.", 409);
      if (it.checked) throw bad("It's checked off. Uncheck it first.", 409);
      if (own(s.weeks[i].anyway, it.key)) delete s.weeks[i].anyway![it.key];
      if (!it.have && !it.anyway) addHouse(s, { name: it.name }, who, ctx);
      return { ok: true, note: `${it.name}: in the house, not counted in the total.` };
    }
    case "list.remove": {
      const i = weekAt(s, a.week);
      const w = s.weeks[i];
      const o = w.own.find((x) => x.id === a.id);
      if (!o) throw bad("That isn't on the list any more.", 404);
      if (own(w.checked, `own:${o.id}`)) throw bad("It's checked off. Uncheck it first.", 409);
      w.own = w.own.filter((x) => x.id !== o.id);
      return { ok: true };
    }
    case "list.wic": {
      const i = weekAt(s, a.week);
      const w = s.weeks[i];
      if (w.trip) throw bad("That trip is done.", 409);
      if (typeof a.wic !== "boolean") throw bad("Paid with WIC, or not.");
      const it = listKey(s, i, a.key, ctx.today);
      if (it.checked) throw bad("It's checked off. Uncheck it first.", 409);
      // an item people added carries its own mark (it goes with it to the next list); any other, this trip's
      if (it.from === "own") { const o = w.own.find((x) => x.id === it.id)!; if (a.wic) o.wic = true; else delete o.wic; delete w.wic?.[it.key]; }
      else put(w.wic ??= {}, it.key, a.wic);
      return { ok: true, note: a.wic ? `${it.name}: paid with WIC, not counted in the total.` : `${it.name}: not WIC, counted in the total.` };
    }
    case "trip.done": {
      const i = weekAt(s, a.week);
      if (s.weeks[i].trip) throw bad("That trip is already done.", 409);
      if (s.weeks[i].start > addDays(ctx.today, 1)) throw bad("That shopping day hasn't come yet.", 409);
      // for the list the person saw, as a whole: its rows, ticks, Have it, WIC marks and prices (review M10)
      const list = listFor(s, i, ctx.today);
      if (a.list !== listToken(s.weeks[i].id, list) || (a.saw !== undefined && tripRough(list) !== a.saw)) throw bad("The list changed since you opened it. Look again, then press Trip done.", 409);
      closeTrip(s, i, price(a.paid), who, ctx.today, ctx.nowMs);
      return { ok: true, note: "Trip done." };
    }
    case "trip.paid": {
      const i = weekAt(s, a.week);
      const t = s.weeks[i].trip;
      if (!t) throw bad("That trip isn't done yet.", 409);
      const p = a.paid === null || a.paid === "" ? null : price(a.paid);
      if (p !== null && p > MAX.price) throw bad("That's more than a food trip.");
      t.paid = p;
      return { ok: true };
    }
    case "staple": {
      const key = itemKey(String(a.key ?? ""));
      const known = staples(s).find((x) => x.key === key);
      if (!known) throw bad("That staple isn't on the list.", 404);
      if (a.state === "ok") delete s.staples[key];
      else if (a.state === "almost" || a.state === "out") put(s.staples, key, { name: known.name, state: a.state, by: who.name, role: who.role, at: now.at });
      else throw bad("A staple is fine, almost out, or out.");
      return { ok: true };
    }
    case "leftover": {
      const what = one(a.what, MAX.words);
      if (!what) throw bad("Say what the leftovers are.");
      addHouse(s, { name: what, kind: "leftover", place: "fridge", sort: "leftovers" }, who, ctx);
      return { ok: true, note: `Leftovers saved. Use them by ${dayLabel(addDays(ctx.today, LEFTOVER_DAYS))}.` };
    }
    case "house.gone": {
      const h = houseAt(s, a, who, ctx);
      if (a.how !== "used" && a.how !== "tossed") throw bad("Used up or tossed.");
      // (a batch's label is its maker's own: "<person>:<batch>", so a label never reaches another person's marks: fix 1)
      const batch = typeof a.batch === "string" && /^[a-z0-9]{1,20}$/.test(a.batch) ? { batch: `${who.name}:${a.batch}` } : {};
      h.gone = { how: a.how, by: who.name, role: who.role, at: now.at, id: ctx.newId(), ...batch }; bump(h, ctx);
      return { ok: true, note: a.how === "used" ? `${h.name}: used up.` : `${h.name}: thrown out.` };
    }
    case "house.add": {
      const name = one(a.name, MAX.ingName);
      if (!name) throw bad("Say what it is.");
      const how = a.how === undefined ? "count" : howOf(a.how);
      const code = a.code === undefined || a.code === null || a.code === "" ? null : codeOf(a.code);
      lookOk(a.look, code, name);
      // naming a scanned one that's waiting: only that very scan, while it still waits (fix 1; waitingFor)
      let waitId: string | null = null, waitsFrom: string[] | null = null;
      if (a.unnamed) {
        if (!code) throw NOT_WAITING();
        const u = waitingFor(s, code, a, who, ctx);
        if (!u) {
          if (a.wait === undefined) throw NOT_WAITING();
          if (ctx.older) {
            // the older rules, exactly (fix pass 1, S-M2): only a thing the lookup made of this very scan, still as the
            // lookup left it
            const h = s.house.find((x) => x.id === itemIdFor(String(a.wait)) && x.code === code), kept = own(s.codes, code);
            if (!h || h.gone || kept?.from !== "lookup" || kept.name !== h.name) throw NOT_WAITING();
            if (h.rev !== 1) throw CHANGED(h.name);
            changeThing(s, h, { name, how: a.how, count: a.count, level: a.level, most: a.most, words: a.words, place: a.place, useBy: a.useBy || undefined, days: a.days, said: a.said, sort: a.sort ?? sortOf(name), note: a.note, look: a.look, approve: true }, who, ctx, now);
            return { ok: true, id: h.id, note: `Named. The house will call this barcode ${one(name, 40)} from now on.` };
          }
          // this very scan was counted on the owner's OS meanwhile: the lookup named it, someone named its barcode
          // before it arrived, or someone named the waiting scan it met there (round four). The person's name goes on
          // what it became (the same id on both OSes), and with it the barcode's, as any rename does: last one wins.
          const h = madeOf(s, code, String(a.wait));
          if (!h) throw NOT_WAITING();
          if (h.id !== itemIdFor(String(a.wait))) {
            // (her scan taken into the one row both scans of it waited as: only its name changes, never its amount or
            // place; a note or a printed date she gave goes on it too, never lost: fix pass 1, S-H2)
            const extra = { ...(one(a.note, MAX.houseNote) ? { note: a.note } : {}), ...(a.useBy ? { useBy: a.useBy } : a.days !== undefined ? { days: a.days, said: a.said } : {}), ...(a.look !== undefined ? { look: a.look } : {}) };
            const note = changeThing(s, h, { name, approve: true, ...extra }, who, ctx, now);
            return { ok: true, id: h.id, note: note === "Saved." ? `${one(name, 40)}: that's its name already.` : note };
          }
          if (h.rev !== 1) throw CHANGED(h.name);
          // (the kind of food and the guessed date from the person's name, exactly as the plain waiting path guesses them:
          // "Chicken" in the fridge is meat for two days, whatever the lookup thought it was: final fix pass, Sol 10)
          const note = changeThing(s, h, { name, how: a.how, count: a.count, level: a.level, most: a.most, words: a.words, place: a.place, useBy: a.useBy || undefined, days: a.days, said: a.said, sort: a.sort ?? sortOf(name), note: a.note, look: a.look, approve: true }, who, ctx, now);
          const kept = own(s.codes, code);
          return { ok: true, id: h.id, note: kept?.name === h.name ? `Named. The house will call this barcode ${one(name, 40)} from now on.` : note };
        }
        // (the thing it becomes takes the identity the person named it by: on her copy that's her own scan's, the one
        // her later changes of it name; the row's other identities go with it: round four)
        if (a.wait !== undefined) waitId = itemIdFor(String(a.wait));
        if (waitId && s.house.some((x) => x.id === waitId)) throw bad("That clashed with something already in the house, so it wasn't saved. Scan it again.", 409);
        if (waitId) { const other = [waitOf(u), ...(u.aka ?? [])].filter((w) => w !== a.wait); if (other.length) waitsFrom = other; }
      }
      const words = how === "words" ? one(a.words, MAX.amount) : "", days = a.useBy || a.days === undefined ? null : daysOf(a.days);
      const h = addHouse(s, {
        ...(waitId ? { id: waitId } : {}), name, place: a.place === undefined ? undefined : placeOf(a.place), how, count: how === "count" ? (a.count === undefined ? 1 : countOf(a.count)) : 1,
        level: how === "level" ? (a.level === undefined ? "full" : levelOf(a.level)) : null, most: a.most === true, words, sort: a.sort === undefined ? undefined : sortIn(a.sort),
        useBy: a.useBy === undefined || a.useBy === null || a.useBy === "" ? null : typedDate(a.useBy, ctx), keep: days, ...(days === null ? {} : { since: saidOn(a.said, ctx) }), code, wic: a.wic === true,
      }, who, ctx);
      if (a.note !== undefined) setNote(h, a.note);
      if (waitsFrom) h.waits = waitsFrom.slice(0, COPIES);
      remember(s, h, who, ctx, "person", undefined, days !== null);
      setLook(s, h, a.look);
      return { ok: true, id: h.id, note: `${lineFor(h, "added")}${code ? " The house will know it next time." : ""}` };
    }
    case "house.more": {
      const h = houseAt(s, a, who, ctx);
      if (h.how !== "count") throw bad(h.how === "level" ? `${h.name} is kept by how full it is. Set its level instead.` : `${h.name} is described in words. Change it to say how much is left.`, 409);
      if (h.count >= MAX.count) throw bad(`That's ${MAX.count} already.`, 409);
      h.count++; bump(h, ctx); h.changed = now;
      return { ok: true, note: lineFor(h, `${h.count} now`) };
    }
    case "house.change": {
      const h = houseAt(s, a, who, ctx);
      return { ok: true, note: changeThing(s, h, a, who, ctx, now) };
    }
    case "house.level": {
      const h = houseAt(s, a, who, ctx);
      if (h.how !== "level") throw bad(`${h.name} isn't kept by how full it is.`, 409);
      setFill(h, a.level, a.most); bump(h, ctx); h.changed = now;
      return { ok: true, note: `${h.name}: ${amountWords(h).toLowerCase()}.` };
    }
    case "house.move": {
      const h = houseAt(s, a, who, ctx);
      const place = placeOf(a.place);
      if (place === h.place) return { ok: true };
      h.place = place; bump(h, ctx); h.changed = now;
      // a guessed date starts again from today where it's kept now (thawed meat keeps a couple of days in the fridge);
      // a date a person typed stays theirs
      if (h.dated !== "typed") { h.useBy = keepUntil(h.sort, place, ctx.today); h.dated = h.useBy ? "guess" : "none"; }
      return { ok: true, note: lineFor(h, "moved") };
    }
    case "house.back": {
      // the mark the person saw, by its own id (never its time, which a family copy stamps again as it rebuilds: review
      // M5); Used up and Thrown out alike
      // (her thing from a parked scan, by the id her copy showed, as houseAt finds it: final pass, S-H2)
      const h = s.house.find((x) => x.id === a.id)
        ?? (ctx.once && !ctx.older && typeof a.id === "string" ? s.house.find((x) => !!x.gone && !!x.waits?.some((w) => itemIdFor(w) === a.id)) : undefined);
      if (!h?.gone) throw bad("That's still in the house, so there's nothing to undo.", 409);
      if (a.mark === undefined || a.mark !== markOf(h.gone)) throw bad("That was marked again since you looked. Look again, then undo it.", 409);
      if (s.house.filter((x) => !x.gone).length >= MAX.house) throw FULL();
      h.gone = null; bump(h, ctx); h.changed = now;
      return { ok: true, note: `${h.name} is back in the house.` };
    }
    case "scan": {
      const code = codeOf(a.code, a.format);
      const place = a.place === undefined ? undefined : placeOf(a.place);
      // a scan joins only a lot that's still good and kept where it's being scanned into (the page's place, when it
      // has one); otherwise it's a new entry, with its own date (review M7)
      const here = s.house.filter((h) => !h.gone && h.code === code && h.kind !== "leftover" && !(h.useBy && h.useBy < ctx.today) && (place === undefined || h.place === place))
        .sort((x, y) => x.added.at.localeCompare(y.added.at));
      const counted = here.find((h) => h.how === "count" && h.count < MAX.count);
      const level = counted ? undefined : here.find((h) => h.how === "level");
      const known = own(s.codes, code);
      const found = known || counted || level ? null : one(String(a.found ?? "").replace(/<[^>]*>/g, " "), MAX.ingName);
      // what it will do, worked out before anything changes: a family copy's scan says what it did there and is
      // refused when it would do something else here (the owner named that barcode meanwhile: review M3)
      const plan: ScanDid | { open: string } | null = counted ? { more: counted.id } : level ? { open: level.id }
        : known ? { added: true, name: known.name, how: known.how, place: place ?? known.place, sort: known.sort } : found && a.park ? { added: true } : a.park ? { parked: true } : null;
      // round four: a family copy's scan of a barcode it didn't know, kept there to be named, that's known here by now
      // (someone named it, or scanned it in, before the two OSes met): counted as a scan here counts it, under that
      // scan's own identity, so her name for it later lands on what it became (and, as any rename, sets the barcode's:
      // last one wins). A scan that made a new one from what the house remembers, remembered by another name by now (a
      // rename meanwhile), is the same product: it's added under the name the house has now.
      const herWait = ctx.once ? seededIds(`wait:${ctx.once}`)() : "";
      // (a scan of hers that only brought up the one already waiting there adds nothing, here or anywhere: compared as
      // the scan it was; fix pass 1, S-H1)
      const again = !!(a.did && "parked" in a.did && a.did.again === true);
      const said: ScanDid | undefined = again ? { parked: true } : a.did;
      if (ctx.once && !ctx.older && again) {
        // a re-scan of hers names the scan it brought up there: it brings that one up while it's still waiting here, and
        // otherwise does nothing (let go or named meanwhile): never a new waiting row, never one more in the house
        // (final pass, S-H1)
        const w = a.did && "parked" in a.did && typeof a.did.wait === "string" ? a.did.wait : "";
        const still = w ? s.unnamed.find((u) => u.code === code && (waitOf(u) === w || !!u.aka?.includes(w))) : undefined;
        if (!still) return { ok: true, note: "That one isn't waiting for a name any more." };
        return { ok: true, unknown: true, waiting: waitOf(still), wait: waitOf(still), note: `Already waiting for a name: the one scanned ${still.place ? PLACE_INTO[still.place] : "here"}. Name it on the Kitchen page, or let it go.` };
      }
      if (ctx.once && !ctx.older && plan && said && "parked" in said && !("parked" in plan)) {
        // her scan is a thing of its own here, as it is on her copy (one more box in all): her name for it, its note and
        // date, and her later changes of it by that id land on it (fix pass 1, S-H2; before, it was counted into the
        // owner's and they were lost)
        const like = known ?? counted ?? level!;
        if (s.house.some((x) => x.id === itemIdFor(herWait))) throw bad("That clashed with something already in the house, so it wasn't saved. Scan it again.", 409);
        const h = addHouse(s, { id: itemIdFor(herWait), name: like.name, place: place ?? like.place, how: like.how, sort: like.sort, keep: known && !(place && place !== known.place) ? known.keep : null, code, ...scanDay(a, ctx, now) }, who, ctx);
        return { ok: true, id: h.id, note: lineFor(h, "new") };
      }
      const renamedOnly = ctx.once && !ctx.older && plan && said && "added" in said && "added" in plan && JSON.stringify({ ...said, name: plan.name }) === JSON.stringify(plan);
      if (ctx.once && !renamedOnly && (!plan || "open" in plan || !said || JSON.stringify(said) !== JSON.stringify(plan))) throw bad("That changed meanwhile, so it wasn't counted. Scan it again.", 409);
      const did = plan && !("open" in plan) ? { did: plan } : {};
      if (counted) { counted.count++; bump(counted, ctx); counted.changed = now; return { ok: true, id: counted.id, note: lineFor(counted, "one more"), ...did }; }
      if (level) return { ok: true, id: level.id, open: level.id, note: `${cap(one(level.name, 40))} is here, ${amountWords(level).toLowerCase()}. Set how full it is.` };
      // on the screen, an outside name only fills in the add form: a person says it's right by adding it
      if (!known && found && !a.park) return { ok: true, unknown: true, found, note: `Looks like ${found}. Check the name, then add it.` };
      if (known || found) {
        // (one waiting for a name goes where it was scanned into, unless this scan says where, and becomes the thing its
        // own identity names: a form still open for it finds it: fix 1)
        const waiting = s.unnamed.find((u) => u.code === code), waitingAt = place ?? waiting?.place ?? undefined;
        const asId = !known && waiting && !s.house.some((x) => x.id === itemIdFor(waitOf(waiting))) ? { id: itemIdFor(waitOf(waiting)) } : {};
        const h = known
          ? addHouse(s, { name: known.name, place: place ?? known.place, how: known.how, sort: known.sort, keep: place && place !== known.place ? null : known.keep, code, ...scanDay(a, ctx, now) }, who, ctx)
          : addHouse(s, { ...asId, name: found!, place: waitingAt, code, ...scanDay(a, ctx, now) }, who, ctx);
        if (!known && "id" in asId && waiting?.aka?.length) h.waits = waiting.aka.slice(0, COPIES);
        if (!known) remember(s, h, who, ctx, "lookup");
        return { ok: true, id: h.id, note: known ? lineFor(h, "new") : `${lineFor(h, "new")} Fix the name if it's wrong.`, ...did };
      }
      if (a.park) {
        // a full waiting list says so, and drops nothing (Astra 15)
        // a barcode already waiting brings that one up: never a second waiting row (round three, A5)
        const there = s.unnamed.find((u) => u.code === code);
        // (a copy's scan that found it waiting: her copy's later name or Let it go may name this one: A2)
        if (there && ctx.once && !there.copies?.includes(who.name) && (there.copies?.length ?? 0) < COPIES) there.copies = [...(there.copies ?? []), who.name];
        // (and the identity her copy gave its own scan, when both OSes scanned it before they met: her later name or
        // Let it go for it names this row: round four; with where and when she scanned it, so a Let it go of this row's
        // own scan leaves hers waiting as it was: fix pass 1, S-H3. Never by the older rules, nor for a scan that only
        // brought this one up there: S-M2, S-H1)
        if (there && ctx.once && !ctx.older && !again && herWait !== waitOf(there) && !there.aka?.includes(herWait) && (there.aka?.length ?? 0) < COPIES) {
          there.aka = [...(there.aka ?? []), herWait];
          there.akaAt = { ...there.akaAt, [herWait]: { place: place ?? null, at: scanAt(a, ctx, now), by: who.name, role: who.role } };
        }
        if (there) return { ok: true, unknown: true, waiting: waitOf(there), wait: waitOf(there), note: `Already waiting for a name: the one scanned ${there.place ? PLACE_INTO[there.place] : "here"}. Name it on the Kitchen page, or let it go.`, ...did };
        if (s.unnamed.length >= MAX.unnamed) throw bad(`${MAX.unnamed} things are waiting for a name. Name one on the Kitchen page first.`, 429);
        const digits = String(a.code ?? "").replace(/[\s-]+/g, "");
        const printed = digits !== code && `0${digits}` !== code && /^\d{6,14}$/.test(digits) ? { printed: digits } : {};
        // its identity, the same on a family copy's replay and on the owner's OS (worked out from her change), never one
        // another waiting row has (the next one the same way: A3), and when it was scanned (a copy's own time for it,
        // or an older copy's when her change was made there: A2; within reason; else now)
        const next = ctx.once ? seededIds(`wait:${ctx.once}`) : () => ctx.newId().replace(/[^a-z0-9]/g, "").slice(0, 40) || "w";
        let id = next();
        for (let k = 0; k < 8 && s.unnamed.some((u) => waitOf(u) === id); k++) id = next();
        if (s.unnamed.some((u) => waitOf(u) === id)) throw bad("That clashed with a scan already waiting, so it wasn't saved. Scan it again.", 409);
        const when = scanAt(a, ctx, now);
        s.unnamed = [...s.unnamed, { code, place: place ?? null, by: who.name, role: who.role, at: when, ...printed, id, ...(ctx.once ? { copies: [who.name] } : {}) }];
        return { ok: true, unknown: true, wait: id, note: "New one. Type its name on the Kitchen page and the house will remember it.", ...did };
      }
      return { ok: true, unknown: true, note: "The house hasn't seen this one. Type its name once and it will remember it." };
    }
    case "unnamed.drop": {
      const code = codeOf(a.code);
      // Let it go names the waiting scan the person saw, by its identity (fix 1), or as waitingFor says for an older
      // screen or copy
      const u = waitingFor(s, code, a, who, ctx);
      if (!u) {
        // (one counted here meanwhile: round four)
        if (a.wait !== undefined && madeOf(s, code, String(a.wait))) throw bad("That one was counted already, so there's nothing to let go. Look again.", 409);
        throw NOT_WAITING();
      }
      // a copy's own scan that met this row (its identity is one the row took in): only that scan is let go, and the
      // row stays for whoever else scanned it (round four)
      if (a.wait !== undefined && waitOf(u) !== a.wait) {
        u.aka = u.aka!.filter((w) => w !== a.wait);
        if (u.akaAt) { const { [String(a.wait)]: _drop, ...rest } = u.akaAt; u.akaAt = rest; if (!Object.keys(rest).length) delete u.akaAt; }
        if (!u.aka.length) delete u.aka;
        return { ok: true, note: "Let go. Scan it again any time to add it." };
      }
      // this row's own scan let go while another person's scan of it waits with it: that one waits on, by its own
      // identity, where and when it was scanned (fix pass 1, S-H3)
      const [next, ...rest] = u.aka ?? [];
      if (next) {
        const d = u.akaAt?.[next];
        const akaAt = Object.fromEntries(Object.entries(u.akaAt ?? {}).filter(([k]) => rest.includes(k)));
        const kept: Unnamed = { code: u.code, place: d ? d.place : u.place, by: d ? d.by : u.by, role: d ? d.role : u.role, at: d ? d.at : u.at, ...(u.printed ? { printed: u.printed } : {}), id: next,
          ...(u.copies ? { copies: u.copies } : {}), ...(rest.length ? { aka: rest } : {}), ...(Object.keys(akaAt).length ? { akaAt } : {}) };
        s.unnamed = s.unnamed.map((x) => (x === u ? kept : x));
        return { ok: true, note: "Let go. Scan it again any time to add it." };
      }
      s.unnamed = s.unnamed.filter((x) => x !== u);
      return { ok: true, note: "Let go. Scan it again any time to add it." };
    }
    case "unnamed.found": {
      // the owner's OS's own lookup named one waiting scan: only while the switch is on and that very scan still waits,
      // and nobody has named that barcode meanwhile; it becomes the thing its identity names (fix 1)
      if (!s.settings.lookup) throw bad("The barcode lookup is off.", 409);
      const u = s.unnamed.find((x) => waitOf(x) === a.wait && x.code === a.code);
      if (!u) throw NOT_WAITING();
      if (own(s.codes, u.code)) throw bad("That barcode has a name already.", 409);
      const name = one(String(a.name ?? "").replace(/<[^>]*>/g, " "), MAX.ingName);
      if (!name) throw bad("No name.");
      const id = itemIdFor(waitOf(u));
      if (s.house.some((x) => x.id === id)) throw bad("That clashed with something already in the house.", 409);
      const h = addHouse(s, { id, name, place: u.place ?? undefined, code: u.code }, { name: u.by, role: u.role }, ctx);
      if (u.aka?.length) h.waits = u.aka.slice(0, COPIES);
      remember(s, h, { name: u.by, role: u.role }, ctx, "lookup");
      return { ok: true, id: h.id, note: `${lineFor(h, "new")} Fix the name if it's wrong.` };
    }
    case "house.batch": {
      // Pick several, then one press: each thing by the version the person saw; one that changed since (or isn't in the
      // house any more) is skipped and named, the rest are done, all in this one step (round three)
      const items = Array.isArray(a.items) ? a.items : [];
      if (!items.length) throw bad("Pick something first.");
      if (items.length > MAX.batch) throw bad(`Pick ${MAX.batch} at most, then do the rest.`);
      if (a.do !== "move" && a.do !== "used" && a.do !== "tossed") throw bad("Move, used up or thrown out.");
      const place = a.do === "move" ? placeOf(a.place) : null;
      const batch = a.do === "move" ? "" : `${who.name}:${ctx.newId().replace(/[^a-z0-9]/g, "").slice(0, 20) || "b"}`;
      const done: string[] = [], changed: string[] = [];
      for (const x of items) {
        const h = s.house.find((y) => y.id === x?.id);
        if (!h || done.includes(h.id)) continue;
        let ok: boolean;
        try { houseAt(s, x, who, ctx); ok = true; } catch { ok = false; }
        if (!ok) { changed.push(one(h.name, 40)); continue; }
        if (a.do === "move") {
          if (h.place !== place) {
            h.place = place!; bump(h, ctx); h.changed = now;
            if (h.dated !== "typed") { h.useBy = keepUntil(h.sort, h.place, ctx.today); h.dated = h.useBy ? "guess" : "none"; }
          }
        } else { h.gone = { how: a.do, by: who.name, role: who.role, at: now.at, id: ctx.newId(), batch }; bump(h, ctx); }
        done.push(h.id);
      }
      const note = batchNote(a.do, place, done.length, [...new Set(changed)]);
      if (!done.length) throw bad(`Nothing was changed. ${note}`, 409);
      return { ok: true, note, ...(batch ? { id: batch } : {}) };
    }
    case "house.unbatch": {
      // each thing the Undo showed, by the mark it showed, only while it's still that mark of that batch (fix 1)
      const shown = Array.isArray(a.items) ? a.items.slice(0, MAX.batch + 1) : [];
      if (!shown.length || shown.length > MAX.batch) throw bad("That Undo is out of date. Look again.", 409);
      const items = shown.flatMap((x) => { const h = s.house.find((y) => y.id === x?.id); return h?.gone?.batch && h.gone.batch === a.batch && markOf(h.gone) === x.mark ? [h] : []; });
      const lost = shown.length - items.length;
      if (!items.length) throw bad("Those are back already, so there's nothing to undo.", 409);
      if (s.house.filter((x) => !x.gone).length + items.length > MAX.house) throw FULL();
      for (const h of [...new Set(items)]) { h.gone = null; bump(h, ctx); h.changed = now; }
      return { ok: true, note: unbatchNote(items.length, lost) };
    }
    case "list.anyway": {
      const i = weekAt(s, a.week), w = s.weeks[i];
      if (w.trip) throw bad("That trip is done.", 409);
      const it = listKey(s, i, a.key, ctx.today);
      if (a.on) { if (!it.have && !it.anyway) throw bad("The house doesn't have that, so it's on the list already.", 409); put(w.anyway ??= {}, it.key, now); }
      else if (w.anyway) delete w.anyway[it.key];
      return { ok: true, note: a.on ? `${it.name}: buying it anyway.` : `${it.name}: you have it, not counted.` };
    }
    case "trip.stow": {
      const i = weekAt(s, a.week), w = s.weeks[i], t = w.trip;
      if (!t) throw bad("That trip isn't done yet.", 409);
      if (t.stowed) throw bad("That trip is already put away.", 409);
      // each row by its own key, once (two rows with one name stay two: review M11)
      const add = Array.isArray(a.add) ? [...new Set(a.add.map(String))] : [];
      const rows = t.items.map((x, k) => ({ x, key: tripKey(x, k) }));
      const picked = add.map((k) => rows.find((r) => r.key === k && !r.x.got) ?? (() => { throw bad("That isn't on the trip. Look again.", 404); })());
      if (s.house.filter((x) => !x.gone).length + picked.length > MAX.house) throw FULL();
      const next = s.weeks[i + 1];
      for (const { x, key } of picked) {
        addHouse(s, { name: x.name, from: `${w.start}:${key}`, wic: x.wic === true }, who, ctx);
        x.got = true; delete x.have;
        // something people added that was carried to the next list, and came home after all: off that list while
        // nobody's touched it there, the row itself included (its WIC mark is its own: Sol, round two). A trip saved
        // before rows had keys finds it by what the row says (review M12)
        const was = key.startsWith("own:") ? w.own.find((o) => `own:${o.id}` === key)
          : x.key === undefined ? w.own.find((o) => !own(w.checked, `own:${o.id}`) && o.name === x.name && o.amount === x.amount && o.store === x.store && o.price === x.price) : undefined;
        const k = was ? `own:${was.id}` : "", there = was && next?.own.find((o) => o.id === was.id);
        if (next && was && there && !own(next.checked, k) && own(next.moved, k) === undefined && own(next.wic, k) === undefined
          && there.name === was.name && there.amount === was.amount && there.store === was.store && there.price === was.price && !!there.wic === !!was.wic)
          next.own = next.own.filter((o) => o.id !== was.id);
      }
      // the rough total is what was bought, now that it's known (a typed total is what was paid, and stays)
      t.rough = Math.round(roughTotal(t.items.filter((x) => x.got)) * 100) / 100;
      t.stowed = now;
      const n = t.items.filter((x) => x.got).length;
      return { ok: true, note: n ? `Put away: ${n} ${n === 1 ? "thing" : "things"} in the house. Fix any date that's off.` : "Put away." };
    }
    case "list.same": {
      const i = weekAt(s, a.week);
      const it = listKey(s, i, a.key, ctx.today);
      if (!it.might || it.might.id !== a.item || typeof a.saw !== "string" || itemKey(plainText(a.saw)) !== itemKey(plainText(it.might.name))) throw bad("That changed since you opened it. Look again.", 409);
      const k = itemKey(it.name), same = (s.same ??= {});
      if (!own(same, k) && Object.keys(same).length >= MAX.same) throw bad("That's a lot of names already. Rename the thing in the house to match instead.", 429);
      put(same, k, [...new Set([...(own(same, k) ?? []), itemKey(it.might.name)])].slice(-10));
      return { ok: true, note: `${it.might.name}: you have it, not counted.` };
    }
    case "cleanout": {
      const i = weekAt(s, a.week);
      // the thing as the card showed it, and still one this clean-out asks about (review H3)
      const h = houseAt(s, a, who, ctx);
      // (and not once someone has said the clean-out is done: review H3)
      if (s.weeks[i].cleanout.done) throw bad("That clean-out is done. Change it under In the house instead.", 409);
      if (!cleanoutItems(s, i).some((x) => x.id === h.id)) throw CHANGED(h.name);
      const seen = () => { if (!s.weeks[i].cleanout.seen.includes(h.id)) s.weeks[i].cleanout.seen.push(h.id); };
      if (a.answer === "good") seen();
      else if (a.answer === "used" || a.answer === "tossed") { h.gone = { how: a.answer, by: who.name, role: who.role, at: now.at, id: ctx.newId() }; bump(h, ctx); }
      else if (a.answer === "level") {
        if (h.how !== "level") throw bad(`${h.name} isn't kept by how full it is.`, 409);
        setFill(h, a.level, a.most); bump(h, ctx); h.changed = now; seen();
      } else throw bad("Still good, used up, or tossed.");
      return { ok: true };
    }
    case "cleanout.done": {
      const i = weekAt(s, a.week);
      s.weeks[i].cleanout.done = now;
      return { ok: true, note: "Clean-out done." };
    }
    case "shop.pick": {
      const i = weekAt(s, a.week);
      const w = s.weeks[i];
      const day = String(a.day ?? "");
      if (!isDate(day)) throw bad("Pick a day.");
      if (w.trip) throw bad("That trip is done.", 409);
      if (day < ctx.today) throw bad("Pick today or a day ahead.");
      const prev = s.weeks[i - 1], next = s.weeks[i + 1];
      if (prev && day <= prev.start) throw bad("That's before the last shopping day.");
      if (next && day >= next.start) throw bad("That's on or after the next shopping day. Pick a day before it.");
      if (day > addDays(w.start, 10)) throw bad("Pick a day within ten days.");
      w.start = day; w.picked = now; w.why = "picked";
      return { ok: true, note: "Shopping day set for this week." };
    }
    case "settings": {
      const st = s.settings, b = a.settings ?? {};
      // money to the cent; a day or an hour a whole one, in its range (5.5 isn't a day of the month)
      const dollars = (v: unknown, what: string) => {
        if (v === null || v === "" || v === undefined) return null;
        const n = Number(String(v).replace(/[$,\s]/g, ""));
        if (!Number.isFinite(n) || n < 0 || n > MAX.budget) throw bad(what);
        return Math.round(n * 100) / 100;
      };
      const whole = (k: keyof typeof SETTING_RANGE, v: unknown, what: string) => {
        if (v === null || v === "" || v === undefined) return DEFAULT_SETTINGS[k];
        const n = typeof v === "number" ? v : /^\s*\d+\s*$/.test(String(v)) ? Number(v) : NaN;
        const [lo, hi] = SETTING_RANGE[k];
        if (!Number.isInteger(n) || n < lo || n > hi) throw bad(what);
        return n;
      };
      // everything checked before anything is kept: one wrong number changes nothing
      const next = { ...st };
      if ("budget" in b) next.budget = dollars(b.budget, "The budget is a dollar amount for the month.");
      if ("tight" in b) next.tight = dollars(b.tight, "The tight-week level is a dollar amount.");
      if ("monthStart" in b) next.monthStart = whole("monthStart", b.monthStart, "The budget month starts on a day from 1 to 28.");
      if ("morningFrom" in b) next.morningFrom = whole("morningFrom", b.morningFrom, "Shopping mornings start on the hour, between 5 AM and noon.");
      if ("morningTo" in b) next.morningTo = whole("morningTo", b.morningTo, "Shopping mornings end on the hour, between 7 AM and 3 PM.");
      if (next.morningTo <= next.morningFrom) throw bad("The morning has to end after it starts.");
      if ("remindHour" in b) next.remindHour = whole("remindHour", b.remindHour, "The clean-out reminder goes out on the hour, between noon and 10 PM.");
      // the outside barcode lookup sends something out of the house: only the owner turns it on or off
      if ("lookup" in b) {
        if (who.role !== "owner") throw bad("Only the owner turns the outside barcode lookup on or off.", 403);
        if (typeof b.lookup !== "boolean") throw bad("The barcode lookup is on or off.");
        next.lookup = b.lookup;
      }
      Object.assign(st, next);
      return { ok: true, note: "Saved." };
    }
  }
  throw bad("That isn't something Kitchen does.");
}

// ── import (the owner's starting set of dishes) ────────
/** A starting set of dishes from a JSON file ({ "dishes": [ … ] } or a list): every dish is checked first; one with a
 *  mistake stops the whole import (nothing is added) with what's wrong and where. A dish whose name is already on the
 *  list is left as it is (never overwritten) and said so. */
export function importDishes(s: Store, file: unknown, who: Who, ctx: Ctx): { added: string[]; skipped: string[] } {
  const list = Array.isArray(file) ? file : Array.isArray((file as any)?.dishes) ? (file as any).dishes : null;
  if (!list) throw bad("That file doesn't have a list of dishes. Check the file and try again.");
  if (!list.length) throw bad("The file has no dishes in it.");
  const problems: string[] = [];
  const ok: ReturnType<typeof dishInput>[] = [];
  list.forEach((x: unknown, n: number) => {
    try { ok.push(dishInput(x)); } catch (e: any) { problems.push(`Dish ${n + 1}${(x as any)?.name ? ` (${one((x as any).name, 40)})` : ""}: ${e.message}`); }
  });
  if (problems.length) throw new KitchenError(400, `Nothing was added. ${problems.slice(0, 8).join(" ")}${problems.length > 8 ? ` And ${problems.length - 8} more.` : ""}`);
  const names = new Set(activeDishes(s).map((d) => d.name.toLowerCase()));
  const added: string[] = [], skipped: string[] = [];
  for (const d of ok) {
    if (names.has(d.name.toLowerCase())) { skipped.push(d.name); continue; }
    if (s.dishes.length >= MAX.dishes) throw bad(`That would be more than ${MAX.dishes} dishes.`, 429);
    names.add(d.name.toLowerCase());
    s.dishes.push({ id: ctx.newId(), ...d, retired: null, rev: 1, added: stamp(who, ctx.nowMs), changed: null });
    added.push(d.name);
  }
  return { added, skipped };
}

// ── what the screen gets ───────────────────────────────
export type Night = { day: string; dinner: Dinner | null; locked: boolean; set: Stamp | null; cooked: Cooked | null };
export type WeekView = { id: string; start: string; end: string; picked: Stamp | null; why: ShopWhy; nights: Night[]; trip: Trip | null; drafted: boolean };
export type KitchenView = {
  tz: string; today: string; settings: Settings;
  tonight: Night;
  week: WeekView | null; // the week we're in
  next: WeekView | null; // the week after it
  // the next trip (week: its week's name, day: its shopping day); wic: how many of its items WIC pays for (left out of the
  // total); rough: what Trip done with no amount typed in would count, to the cent (tripRough)
  // token: the list as it shows now (listToken), what Trip done carries
  shop: { week: string; day: string; why: ShopWhy; picked: Stamp | null; items: ListItem[]; total: number; rough: number; wic: number; stores: string[]; token: string } | null;
  lastTrip: { week: string; day: string; trip: Trip } | null;
  cleanout: { week: string; day: string; due: boolean; items: HouseItem[]; done: Stamp | null } | null;
  house: HouseItem[]; staples: { key: string; name: string; state: "ok" | "almost" | "out" }[];
  // round two: what goes bad soonest (in the next three days), the newest thing used up today (its Undo), the barcodes
  // scanned that still need a name, and how many barcodes the house knows
  soon: HouseItem[]; lastUsed: HouseItem | null; unnamed: Unnamed[]; codes: number;
  // round three: the newest batch of Used up or Thrown out today (Pick several), for its one Undo; when it's newer than
  // any single one, lastUsed is null. asked: the owner's OS's last look-up of the barcodes waiting (the last hour)
  lastBatch: { id: string; how: "used" | "tossed"; count: number; names: string[]; items: { id: string; mark: string }[] } | null;
  // family: scans of a family sign-in or copy that wait for the next hour because the family's share of it is used up
  asked?: { at: string; named: number; wait: number; limited: boolean; going?: number; family?: number };
  // the things named by the outside lookup that no person has checked yet (the waiting pile's "check the name")
  looked: string[];
  same: Record<string, string[]>; // the names people said are the same as an ingredient ("Might have it" → yes)
  budget: Budget;
  quick: string[]; // dish ids, best first
  dishes: Dish[]; // retired ones too
  used: Record<string, string>; // each dish's last night, today or before (cooked, or planned and not made otherwise)
  ahead: Record<string, string>; // each dish's next planned night after today
  history: Record<string, boolean>; // which dishes have been on a night (those can only be retired)
  copy?: KitchenCopy; // on a family copy only
  // round four: the product pictures this OS keeps (barcode → its version), for the barcodes on the page; the server
  // adds them (server/kitchen-pics.ts), so the rules and the page's demo never have any. No picture, nothing drawn.
  pics?: Record<string, string>;
  // the same pictures cut out of their background, for the drawn shelves (server/kitchen-cuts.ts): its version, its
  // shape, where the food in it starts and ends (shares of its height, up from the bottom), and its color. A barcode a person gave
  // the plain picture (`plain`) has none
  cuts?: Record<string, Cut>;
  plain: string[];
};
export type Cut = { v: string; w: number; h: number; from: number; to: number; color: string };
function weekView(s: Store, i: number): WeekView | null {
  const w = s.weeks[i];
  if (!w) return null;
  const end = weekEnd(s, i);
  return { id: w.id, start: w.start, end, picked: w.picked, why: w.why, trip: shownTrip(w.trip), drafted: !!w.drafted, nights: days(w.start, end).map((d) => nightOf(s, d)) };
}
const nightOf = (s: Store, day: string): Night => {
  const d = s.days[day];
  return { day, dinner: d?.dinner ?? null, locked: !!(d?.dinner && d.set), set: d?.set ?? null, cooked: d?.cooked ?? null };
};
/** What's shown of a thing someone typed: plain text (an old value from before names were cleaned, too). */
const shownHouse = (h: HouseItem): HouseItem => ({ ...h, name: plainText(h.name), words: plainText(h.words), ...(h.note !== undefined ? { note: plainText(h.note) } : {}) });
/** The newest thing used up or thrown out today, for its Undo; or, when that was part of a batch (Pick several), the
 *  batch, for its one Undo (round three). */
function lastGone(s: Store, today: string, tz: string): Pick<KitchenView, "lastUsed" | "lastBatch"> {
  const all = s.house.filter((h) => h.gone && dayOf(h.gone.at, tz) === today).sort((a, b) => b.gone!.at.localeCompare(a.gone!.at));
  const top = all[0];
  if (!top?.gone?.batch) return { lastUsed: top ? shownHouse(top) : null, lastBatch: null };
  const mine = all.filter((h) => h.gone!.batch === top.gone!.batch);
  return { lastUsed: null, lastBatch: { id: top.gone.batch, how: top.gone.how, count: mine.length, names: mine.slice(0, 3).map((h) => plainText(h.name)), items: mine.slice(0, MAX.batch).map((h) => ({ id: h.id, mark: markOf(h.gone!) })) } };
}
const shownDish = (d: Dish): Dish => ({ ...d, name: plainText(d.name), cook: plainText(d.cook), note: plainText(d.note), ingredients: d.ingredients.map((i) => ({ ...i, name: plainText(i.name), amount: plainText(i.amount), store: plainText(i.store) })) });
const shownTrip = (t: Trip | null): Trip | null => (t ? { ...t, items: t.items.map((x) => ({ ...x, name: plainText(x.name), amount: plainText(x.amount), store: plainText(x.store) })) } : null);
const shownItem = (x: ListItem): ListItem => ({ ...x, name: plainText(x.name), amount: plainText(x.amount), store: plainText(x.store), ...(x.might ? { might: { ...x.might, name: plainText(x.might.name) } } : {}) });
export function view(s: Store, today: string, tz: string): KitchenView {
  const cur = weekOf(s, today);
  const anchor = cur >= 0 ? cur : s.weeks.findIndex((w) => w.start > today);
  const up = upcoming(s, today);
  const items = up >= 0 ? listFor(s, up, today) : [];
  const stores = [...new Set([...s.dishes.flatMap((d) => d.ingredients.map((i) => i.store)), ...items.map((i) => i.store)].filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const lastDone = [...s.weeks.keys()].filter((i) => s.weeks[i].trip).at(-1);
  const coIdx = up >= 0 ? up : -1;
  const history: Record<string, boolean> = {};
  for (const d of s.dishes) history[d.id] = hasHistory(s, d.id);
  return {
    tz, today, settings: s.settings, tonight: nightOf(s, today),
    week: cur >= 0 ? weekView(s, cur) : null,
    next: anchor >= 0 ? weekView(s, cur >= 0 ? cur + 1 : anchor) : null,
    shop: up >= 0 ? { week: s.weeks[up].id, day: s.weeks[up].start, why: s.weeks[up].why, picked: s.weeks[up].picked, items: items.map(shownItem), total: Math.round(roughTotal(items)), rough: tripRough(items), wic: items.filter((x) => x.wic).length, stores, token: listToken(s.weeks[up].id, items) } : null,
    lastTrip: lastDone !== undefined ? { week: s.weeks[lastDone].id, day: s.weeks[lastDone].start, trip: shownTrip(s.weeks[lastDone].trip)! } : null,
    cleanout: coIdx >= 0 ? { week: s.weeks[coIdx].id, day: s.weeks[coIdx].start, due: cleanoutDue(s, coIdx, today), items: cleanoutItems(s, coIdx).map(shownHouse), done: s.weeks[coIdx].cleanout.done } : null,
    house: s.house.filter((h) => !h.gone).map(shownHouse), staples: staples(s).map((x) => ({ ...x, name: plainText(x.name) })),
    // what's past its date first (it never hides: Neon 8), then what goes bad in the next three days
    soon: [...s.house.filter((h) => !h.gone && h.useBy && h.useBy < today).sort((a, b) => a.useBy!.localeCompare(b.useBy!) || a.name.localeCompare(b.name)), ...soonItems(s, today)].map(shownHouse),
    // the newest thing used up or thrown out today, for its Undo
    ...lastGone(s, today, tz),
    unnamed: [...s.unnamed].sort((a, b) => a.at.localeCompare(b.at)), codes: Object.keys(s.codes).length, same: s.same ?? {},
    looked: s.house.filter((h) => { const c = !h.gone && h.code ? own(s.codes, h.code) : undefined; return c?.from === "lookup" && c.name === h.name; }).map((h) => h.id),
    plain: [...new Set(s.house.flatMap((h) => (!h.gone && h.code && own(s.codes, h.code)?.look === "plain" ? [h.code] : [])))],
    budget: budget(s, today, tz),
    quick: quick(s, today).map((d) => d.id),
    dishes: [...s.dishes].sort((a, b) => Number(!!a.retired) - Number(!!b.retired) || a.name.localeCompare(b.name)).map(shownDish),
    used: Object.fromEntries(lastNights(s, addDays(today, 1))),
    ahead: Object.fromEntries(Object.entries(s.days).filter(([d, x]) => d > today && !x.cooked && x.dinner?.kind === "dish").sort(([a], [b]) => b.localeCompare(a)).map(([d, x]) => [(x.dinner as { dish: string }).dish, d])),
    history,
  };
}
// ── the weekly note ────────────────────────────────────
/** The week whose weekly note is due now, or null: the evening before its shopping day, from the hour set (the
 *  owner's OS sends it to the owner, a family copy to its own owner; each keeps whether it went). `key` is the week's
 *  own name, whatever its shopping day is now: moving the day never sends a second note for the same week, and two
 *  weeks never share one. */
export function noteDue(s: Store, today: string, nowMs: number, tz: string): { start: string; key: string } | null {
  const w = s.weeks[upcoming(s, today)];
  return w && today === addDays(w.start, -1) && partsIn(new Date(nowMs), tz).h >= s.settings.remindHour ? { start: w.start, key: w.id } : null;
}
export const NOTE_TITLE = "Fridge clean-out tonight. Next week's dinners and the shopping list are ready.";

// ── a family copy (Kira OS; server/kitchen-copy.ts there, server/family-sync.ts here) ──
/** The store as a family copy is sent it: what the page shows and what a change there needs, and no more history than
 *  that. view(slimStore(s, today), today) is exactly view(s, today): the weeks from the one before the budget month
 *  (or the last trip) on, the last 40 nights whole and, before that, only each dish's last night (so "last made" and
 *  which dishes have a history stay true), what's in the house and what went in the last weeks. Never `copied`. */
export function slimStore(s: Store, today: string, tz: string): Store {
  const b = budget(s, today, tz);
  const cut = [addDays(b.from, -2), addDays(today, -16)].sort()[0];
  const lastDone = [...s.weeks.keys()].filter((i) => s.weeks[i].trip).at(-1) ?? s.weeks.length;
  let first = s.weeks.findIndex((w, i) => i === lastDone || weekEnd(s, i) >= cut || (!!w.trip && dayOf(w.trip.done, tz) >= cut));
  if (first < 0) first = s.weeks.length;
  const recent = addDays(today, -40);
  const days: Record<string, Day> = {};
  const lastMade = new Map<string, string>(), lastTouched = new Map<string, string>();
  for (const [day, d] of Object.entries(s.days)) {
    if (day >= recent) { days[day] = d; continue; }
    const made = dishThatNight(d);
    if (made && (lastMade.get(made) ?? "") < day) lastMade.set(made, day);
    for (const id of [d.dinner?.kind === "dish" ? d.dinner.dish : null, d.cooked?.dish ?? null]) if (id && (lastTouched.get(id) ?? "") < day) lastTouched.set(id, day);
  }
  for (const day of [...lastMade.values(), ...lastTouched.values()]) days[day] = s.days[day];
  return {
    v: 2, dishes: s.dishes, days, weeks: s.weeks.slice(Math.max(0, first - 1)),
    // (what's gone, newest first and no more than a copy takes: kitchen-copy.ts reads up to 5,000 house rows)
    house: [...s.house.filter((h) => !h.gone), ...s.house.filter((h) => h.gone && dayOf(h.gone.at, tz) >= cut).sort((a, b) => b.gone!.at.localeCompare(a.gone!.at)).slice(0, 2000)],
    staples: s.staples, settings: s.settings,
    codes: s.codes, unnamed: s.unnamed, ...(s.same ? { same: s.same } : {}),
  };
}
/** The ids a change makes (a dish, a list item, leftovers), worked out from the change's own id the same way on the
 *  copy (as it shows the change at once) and on the owner's OS (as it runs it), so a later change on the copy that
 *  names one (take that item off) finds it there too. Not secret, only unlikely to repeat: 16 hex characters, two
 *  32-bit hashes of the change id whole. One that's already in use on the owner's OS refuses the change there
 *  (server/kitchen.ts act), so a later change naming it can't land on the wrong thing. */
export function seededIds(seed: string) {
  let n = 0;
  const h = (str: string, x: number) => { for (let i = 0; i < str.length; i++) x = Math.imul(x ^ str.charCodeAt(i), 16777619) >>> 0; return x; };
  // the second hash reads the key backwards, so two keys that collide in one rarely collide in the other
  return () => { const k = `${seed}:${++n}`; return h(k, 2166136261).toString(16).padStart(8, "0") + h([...k].reverse().join(""), 3141592653).toString(16).padStart(8, "0"); };
}
/** Every id in use in a store (a fresh id must not be one of these). */
export const idsIn = (s: Store) => new Set([...s.dishes.map((d) => d.id), ...s.house.map((h) => h.id), ...s.weeks.flatMap((w) => w.own.map((o) => o.id))]);
/** What a change was, in a few words, for a copy's "… didn't go through on <owner>'s OS." line: each one reads as
 *  the start of that sentence. */
export const ACTION_LABEL: Record<Action["kind"], string> = {
  "dish.add": "Adding a dish", "dish.edit": "Editing a dish", "dish.retire": "Retiring or bringing back a dish", "dish.delete": "Deleting a dish",
  "day.set": "Changing a night's dinner", "day.cooked": "Marking a dinner as cooked", "day.uncook": "Undoing a cooked dinner", fill: "Filling the empty days", "quick.pick": "Picking a quick dinner",
  "list.add": "Adding to the list", "list.check": "Ticking off the list", "list.move": "Moving an item to another store", "list.have": "Marking something as already in the house", "list.remove": "Taking an item off the list", "list.wic": "Changing an item's WIC mark",
  "trip.done": "Closing the shopping trip", "trip.paid": "Saving what you paid", staple: "Marking a staple", leftover: "Adding leftovers", "house.gone": "Marking something used up or tossed",
  cleanout: "Answering the clean-out", "cleanout.done": "Finishing the clean-out", "shop.pick": "Picking the shopping day", settings: "Changing the budget settings",
  "house.add": "Adding to the house", "house.more": "Adding one more", "house.change": "Changing something in the house", "house.level": "Setting how full something is",
  "house.move": "Moving something in the house", "house.back": "Putting something back in the house", scan: "Scanning a barcode", "unnamed.drop": "Letting go of a scanned barcode",
  "list.anyway": "Buying something anyway", "trip.stow": "Putting the trip away", "list.same": "Saying you have it",
  "house.batch": "Changing several things at once", "house.unbatch": "Putting several things back", "unnamed.found": "Looking up a barcode",
};
/** What a change is about (a dish, a night, a list item, a house item, a setting), so a later change of the same thing
 *  that went through can stand in for an earlier one that didn't (a copy's refusal then goes away by itself). */
export function aboutOf(a: Partial<Action> & { kind?: string }): string {
  const x = a as any;
  switch (a.kind) {
    case "dish.edit": case "dish.retire": case "dish.delete": return `dish:${x.id}`;
    case "day.set": case "day.cooked": case "day.uncook": return `night:${x.day}`;
    case "quick.pick": return `night:${x.day ?? "tonight"}`;
    case "list.check": case "list.move": case "list.have": return `item:${x.week}:${x.key}`;
    case "list.remove": return `item:${x.week}:own:${x.id}`;
    case "list.wic": return `wic:${x.week}:${x.key}`;
    case "trip.done": case "trip.paid": return `trip:${x.week}`;
    case "staple": return `staple:${itemKey(String(x.key ?? ""))}`;
    case "house.gone": case "cleanout": case "house.more": case "house.change": case "house.level": case "house.move": case "house.back": return `house:${x.id}`;
    case "list.anyway": case "list.same": return `item:${x.week}:${x.key}`;
    case "trip.stow": return `trip:${x.week}`;
    case "scan": case "unnamed.drop": return `code:${String(x.code ?? "").replace(/\D/g, "")}`;
    case "house.batch": return `batch:${JSON.stringify(x.items ?? []).slice(0, 200)}`;
    case "house.unbatch": return `unbatch:${x.batch}`;
    case "shop.pick": case "cleanout.done": return `${a.kind}:${x.week}`;
    case "settings": return "settings";
    default: return `${a.kind}:${JSON.stringify(a).slice(0, 200)}`;
  }
}
/** On a family copy, with the page: whose kitchen it is, who you are there, when it last came over, what's on its way
 *  and what the owner's OS didn't take (the last hour). */
export type KitchenCopy = {
  person: string; owner: string; at: string; stale: boolean;
  pending: number;
  refused: { id: string; what: string; why: string; at: string }[];
  // round three: her scans waiting here that the owner's OS looks up as they arrive (its switch is on)
  asking?: string[];
};

/** Words for how a shopping day was chosen (on screen). */
export const SHOP_WHY: Record<ShopWhy, string> = {
  free: "Suggested: the morning is free on the Family calendar.",
  busy: "Suggested, but every morning that week has something on the Family calendar.",
  "no-calendar": "Tuesday, because the Family calendar couldn't be read.",
  picked: "Picked for this week.",
  restart: "Kitchen hadn't been opened for a while, so a new week started.",
};
/** A dinner in words, for the screen and the notification. */
export function dinnerWords(s: Pick<Store, "dishes">, d: Dinner | null): string {
  if (!d) return "Nothing planned";
  if (d.kind === "leftovers") return "Leftovers";
  if (d.kind === "out") return "Eating out";
  if (d.kind === "words") return d.text;
  return s.dishes.find((x) => x.id === d.dish)?.name ?? "A dish that was taken off";
}
/** One line for a batch (round three): how many it did, and the ones that changed since they were picked, by name. */
export function batchNote(how: "move" | "used" | "tossed", place: Place | null, done: number, changed: string[]): string {
  const did = how === "used" ? "used up" : how === "tossed" ? "thrown out" : `moved to ${place === "other" ? "somewhere else" : `the ${PLACES[place ?? "other"].toLowerCase()}`}`;
  const names = changed.length > 3 ? [...changed.slice(0, 2), `${changed.length - 2} more`] : changed;
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
  return [done ? `${done} ${did}.` : "", changed.length ? `${list} changed since you picked ${changed.length === 1 ? "it" : "them"}. Look again.` : ""].filter(Boolean).join(" ");
}
/** A batch's one Undo, in words: how many came back, and how many stay as they are because they changed since (the same
 *  line here and on a family copy; final fix pass, Neon S1). */
export const unbatchNote = (back: number, lost: number) =>
  `${back} back in the house.${lost === 1 ? " 1 was changed since, so it stays as it is now." : lost > 1 ? ` ${lost} were changed since, so they stay as they are now.` : ""}`;
/** A family copy's change that needs round three's meaning on the owner's OS (a thing's note, a batch's one Undo, a
 *  waiting scan named or let go by its identity, a looked-up name said to be right): it goes in its own envelope
 *  (KV_NEW), which an owner's OS from before round three leaves waiting, with everything after it, rather than run
 *  without that part, even after a rollback (final fix pass, A4). Anything else goes as before (kv 2). */
export const KV_NEW = 3;
/** Round four's envelope (2026-12-09): a family copy's change that lands differently under round four's rules than
 *  under the older ones (a barcode's name set by the family, a parked scan counted after it met one named meanwhile).
 *  An owner's OS from before leaves it waiting, with everything after it; one sent in an older envelope is run by the
 *  older rules (Ctx.older), exactly as the copy that sent it showed it. */
export const KV_R4 = 4;
/** When a family copy's change was made, by the clock, for the order of renames (Ctx.made: the last rename is the one
 *  made last, fix pass 1, S-H4): the time her copy stamped it, a little ahead of this clock included; one more than five
 *  minutes ahead of it counts as made when it arrived (`real`, now). */
export function madeWhen(at: string | undefined, real = Date.now()): number | undefined {
  const t = at === undefined ? NaN : Date.parse(at);
  if (!Number.isFinite(t)) return undefined;
  return t > real + 300_000 ? real : t;
}
/** A change that can land differently by round four's rules than by the older ones on the owner's OS, whatever the copy
 *  that makes it sees (the barcode may be named there meanwhile): a scan, naming a barcode or changing a thing that has
 *  one, a Let it go (her own scan that met one waiting there). Worked out on the kitchen before the change. */
const barcoded = (s: Store, id: unknown) => typeof id === "string" && !!s.house.find((h) => h.id === id)?.code;
export function needsR4(a: Action, s: Store): boolean {
  switch (a.kind) {
    case "scan": case "unnamed.drop": return true;
    case "house.add": return a.code !== undefined && a.code !== null && a.code !== "";
    // (any change of a thing with a barcode, by its id: a thing her copy made of a parked scan has another id on the owner's
    // OS, found there through the scan's identity it keeps, which only round four's rules follow; the version check
    // stays: final pass, S-H2)
    case "house.change": case "house.more": case "house.level": case "house.move": case "house.gone": case "house.back": case "cleanout":
      return barcoded(s, a.id);
    case "list.check": return typeof a.item === "string" && barcoded(s, a.item);
    default: return false;
  }
}
/** The envelope after it (2026-12-29): a change that says three quarters full, about how many days, or the plain picture.
 *  An owner's OS from before (or put back to before) would take it without that part and call it done; it leaves this
 *  one waiting instead, with everything after it. Run by round four's rules. */
export const KV_R5 = 5;
export function needsR5(a: Action): boolean {
  return ("most" in a && a.most === true) || ("days" in a && a.days !== undefined) || ("look" in a && a.look !== undefined);
}
export function needsNew(a: Action): boolean {
  switch (a.kind) {
    case "house.add": return a.note !== undefined || (a.unnamed === true && a.wait !== undefined);
    case "house.change": return a.note !== undefined || a.approve !== undefined;
    case "house.gone": return a.batch !== undefined;
    case "unnamed.drop": return a.wait !== undefined;
    default: return false;
  }
}
/** The last look-up's line about scans of a family sign-in or copy left for the next hour (their share of it used up,
 *  while the owner's went on: final fix pass, Sol 8), with a space in front; nothing when there are none. */
export const familyWaits = (n?: number) => (n ? ` The family's share of this hour's lookups is used up, so ${n === 1 ? "1 of their scans waits" : `${n} of their scans wait`} for the next hour.` : "");
