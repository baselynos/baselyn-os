// Demo mode's Family → Kitchen (GET /os/api/family/kitchen): a made-up family's dishes, stores, last two weeks of
// dinners, a done trip, tomorrow's shopping day (so the fridge clean-out shows), what's in the house by place (the
// freezer described by hand, milk and ketchup by level), leftovers and a staple running low.
// Nothing real: made-up dishes, stores ("Corner Market", "Club Warehouse", "Farm Stand") and made-up family members
// ("alex", "Sam"). Built with the same rules as the real page (lib/kitchen.ts), so it looks exactly like one. Pure, so
// test/demo-guard.test.ts can scan it.
import { addDays, dayOf } from "./family.ts";
import { apply, emptyStore, ensure, view, type Dish, type Ingredient, type KitchenView, type Method, type Store, type Who } from "./kitchen.ts";

const TZ = "America/Los_Angeles";
const OWNER: Who = { name: "owner", role: "owner" };
const ALEX: Who = { name: "alex", role: "family" };
const i = (name: string, amount: string, store: string, price: number | null, staple = false): Ingredient => ({ name, amount, store, price, staple });
/** An ingredient the made-up family gets with WIC (on the list, not in the food budget). */
const wic = (name: string, amount: string, store: string, price: number | null): Ingredient => ({ ...i(name, amount, store, price), wic: true });
const DISHES: [string, string, Method[], Ingredient[]][] = [
  ["Sheet-pan chicken and potatoes", "Alex", ["oven"], [i("Chicken thighs", "2 lb", "Club Warehouse", 9), i("Baby potatoes", "1 bag", "Farm Stand", 4), i("Olive oil", "", "Corner Market", 8, true), i("Garlic powder", "", "Corner Market", 3, true)]],
  ["Turkey tacos", "Alex", ["stove"], [i("Ground turkey", "1 lb", "Corner Market", 6), i("Tortillas", "1 pack", "Corner Market", 3), wic("Shredded cheese", "1 bag", "Club Warehouse", 5), i("Lettuce", "1 head", "Farm Stand", 2), i("Taco seasoning", "", "Corner Market", 2, true)]],
  ["Air fryer salmon bites", "Sam", ["air-fryer"], [i("Salmon fillets", "1 lb", "Club Warehouse", 12), i("Rice", "", "Club Warehouse", 2, true), i("Soy sauce", "", "Corner Market", 3, true), i("Broccoli", "2 heads", "Farm Stand", 3)]],
  ["Griddle smash burgers", "Sam", ["griddle"], [i("Ground beef", "1.5 lb", "Club Warehouse", 8), i("Burger buns", "1 pack", "Corner Market", 3), i("Cheese slices", "1 pack", "Corner Market", 4), i("Onion", "1", "Farm Stand", 1)]],
  ["Slow cooker chili", "Alex", ["slow-cooker"], [i("Ground beef", "1 lb", "Club Warehouse", 6), wic("Kidney beans", "2 cans", "Corner Market", 2), i("Crushed tomatoes", "1 can", "Corner Market", 2), i("Chili powder", "", "Corner Market", 3, true)]],
  ["Veggie fried rice", "Alex", ["rice-cooker", "stove"], [wic("Eggs", "6", "Corner Market", 3), i("Frozen peas and carrots", "1 bag", "Corner Market", 2), i("Green onions", "1 bunch", "Farm Stand", 1), i("Rice", "", "Club Warehouse", 2, true), i("Soy sauce", "", "Corner Market", 3, true)]],
  ["Grilled chicken skewers", "Sam", ["grill"], [i("Chicken breast", "2 lb", "Club Warehouse", 10), i("Bell peppers", "3", "Farm Stand", 3), i("Pita bread", "1 pack", "Corner Market", 3)]],
  ["Breakfast for dinner", "Sam", ["griddle"], [wic("Eggs", "12", "Corner Market", 5), i("Pancake mix", "1 box", "Corner Market", 3), i("Bacon", "1 pack", "Club Warehouse", 6)]],
  ["Pasta with meat sauce", "Alex", ["stove"], [i("Spaghetti", "1 box", "Corner Market", 2), i("Pasta sauce", "1 jar", "Corner Market", 3), i("Ground beef", "1 lb", "Club Warehouse", 6)]],
  ["Teriyaki chicken bowls", "Alex", ["rice-cooker", "stove"], [i("Chicken thighs", "1.5 lb", "Club Warehouse", 7), i("Teriyaki sauce", "", "Corner Market", 4, true), i("Broccoli", "1 head", "Farm Stand", 2), i("Rice", "", "Club Warehouse", 2, true)]],
];

export function demoKitchen(nowMs = Date.now()): KitchenView {
  return view(demoKitchenStore(nowMs), dayOf(nowMs, TZ), TZ);
}
/** The made-up kitchen itself (the phone page's and the family copy's tests start from it too). */
export function demoKitchenStore(nowMs = Date.now()): Store {
  const today = dayOf(nowMs, TZ);
  let n = 0;
  const ctx = (day = today, t = nowMs) => ({ today: day, nowMs: t, tz: TZ, newId: () => `de${String(++n).padStart(8, "0")}` });
  const s: Store = emptyStore();
  s.settings = { ...s.settings, budget: 900, monthStart: 5, tight: 150 };
  for (const [name, cook, methods, ingredients] of DISHES) apply(s, { kind: "dish.add", dish: { name, cook, methods, ingredients } }, OWNER, ctx());
  const id = (name: string) => (s.dishes.find((d) => d.name === name) as Dish).id;
  // two weeks gone: shopping 13 and 6 days ago, tomorrow next (picked by Alex)
  const mk = (start: string) => ({ id: `wk-${start}`, start, picked: null, why: "free" as const, drafted: new Date(nowMs).toISOString(), checked: {}, moved: {}, own: [], trip: null, cleanout: { seen: [], done: null }, reminded: null });
  s.weeks = [mk(addDays(today, -13)), mk(addDays(today, -6)), { ...mk(addDays(today, 1)), drafted: null }];
  s.weeks[2].picked = { by: ALEX.name, role: ALEX.role, at: new Date(nowMs).toISOString() };
  s.weeks[2].why = "picked";
  const past = ["Slow cooker chili", "Breakfast for dinner", "Pasta with meat sauce", "Turkey tacos", "Grilled chicken skewers", "Veggie fried rice", "Sheet-pan chicken and potatoes", "Teriyaki chicken bowls", "Air fryer salmon bites"];
  for (let k = 13, p = 0; k >= 1; k--) {
    const day = addDays(today, -k);
    if (k === 10 || k === 4) { s.days[day] = { dinner: { kind: "out" }, set: { by: "owner", role: "owner", at: new Date(nowMs).toISOString() }, cooked: null }; continue; }
    if (k === 2) { s.days[day] = { dinner: { kind: "leftovers" }, set: { by: "alex", role: "family", at: new Date(nowMs).toISOString() }, cooked: null }; continue; }
    const dish = id(past[p++ % past.length]);
    s.days[day] = { dinner: { kind: "dish", dish }, set: null, cooked: { dish, by: k % 2 ? "alex" : "owner", role: k % 2 ? "family" : "owner", at: new Date(nowMs).toISOString() } };
  }
  // the trips: the last one with what was paid, the one before at its rough price
  const weekAgo = nowMs - 6 * 86_400_000;
  s.weeks[0].trip = { done: new Date(nowMs - 13 * 86_400_000).toISOString(), by: { by: "alex", role: "family", at: new Date(weekAgo).toISOString() }, paid: null, rough: 96, items: [] };
  s.weeks[1].trip = { done: new Date(weekAgo).toISOString(), by: { by: "owner", role: "owner", at: new Date(weekAgo).toISOString() }, paid: 142.5, rough: 128, items: [] };
  // what's in the house: put away on the last trip (6 days ago), the freezer described by hand, drinks and sauces by
  // level, and leftovers
  const wk = addDays(today, -6), wkMs = nowMs - 6 * 86_400_000;
  const put = (a: Record<string, unknown>, who: Who = OWNER, day = wk, t = wkMs) => apply(s, { kind: "house.add", ...a } as never, who, ctx(day, t));
  put({ name: "Ground turkey", place: "freezer", how: "words", words: "1 lb" });
  put({ name: "Tortillas", count: 2 }, OWNER, addDays(today, -1), nowMs - 86_400_000);
  put({ name: "Lettuce" });
  put({ name: "Bell peppers", count: 3 }, ALEX, addDays(today, -3), nowMs - 3 * 86_400_000);
  put({ name: "Salmon fillets", place: "freezer", how: "words", words: "about 1 lb" });
  put({ name: "Broccoli" }, OWNER, addDays(today, -2), nowMs - 2 * 86_400_000);
  put({ name: "Whole milk", how: "level", level: "half", code: "0012345678905" }, ALEX);
  put({ name: "Ketchup", how: "level", level: "low", place: "fridge" });
  put({ name: "Orange juice", how: "level", level: "quarter", place: "fridge", useBy: addDays(today, 2) });
  put({ name: "Spaghetti", place: "pantry", code: "0036000291452" });
  put({ name: "Kidney beans", place: "pantry", count: 4 });
  put({ name: "Ground beef", place: "freezer", how: "words", words: "about 2 lb" });
  apply(s, { kind: "leftover", what: "Chili" }, ALEX, ctx(addDays(today, -2), nowMs - 2 * 86_400_000));
  apply(s, { kind: "leftover", what: "Cooked rice" }, OWNER, ctx(addDays(today, -5), nowMs - 5 * 86_400_000));
  const rice = s.house.find((h) => h.name === "Cooked rice")!;
  apply(s, { kind: "house.gone", id: rice.id, how: "tossed", rev: rice.rev }, OWNER, ctx(addDays(today, -1), nowMs - 86_400_000));
  s.staples["soy sauce"] = { name: "Soy sauce", state: "almost", by: "alex", role: "family", at: new Date(nowMs).toISOString() };
  // tonight: Alex's pick; tomorrow's week drafted by the rules, with one night Alex set
  apply(s, { kind: "day.set", day: today, dinner: { kind: "dish", dish: id("Turkey tacos") } }, ALEX, ctx());
  apply(s, { kind: "day.set", day: addDays(today, 4), dinner: { kind: "out" } }, ALEX, ctx());
  ensure(s, today, nowMs, { busy: [] }, TZ);
  apply(s, { kind: "list.add", week: s.weeks[2].id, name: "Paper towels", store: "Club Warehouse", price: 18 }, ALEX, ctx());
  apply(s, { kind: "list.add", week: s.weeks[2].id, name: "Milk", amount: "1 gallon", store: "Corner Market", price: 4, wic: true }, ALEX, ctx());
  return s;
}
