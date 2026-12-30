// Family → Kitchen drawn as the real places (docs/FAMILY-KITCHEN.md "The places, drawn"): the kitchen itself, then the
// fridge, the freezer, the cabinets and under the sink, with what's in the house standing on the shelves. This file only
// says which stock picture stands for a thing (by its name, else its kind of food) and which shelf it stands on. The OS's
// own screen (views/kitchen-places.tsx) and the phone (server/app-line/pages/kitchen.ts sends it as the page's `data`)
// both draw from it, so a thing is in the same spot on both. It never changes the kitchen, and never reads a picture:
// the pictures are public/kitchen/<art>.webp here and the same files in the phone's app.
import { fillOf, PLACES, wordKeys, type Fill, type HouseItem, type Place, type Sort } from "./kitchen.ts";

/** What a stock picture is of, for the shelf it goes on. */
type Group = "left" | "dairy" | "drink" | "protein" | "sauce" | "veg" | "fruit" | "bread" | "snack" | "grain" | "can" | "baking" | "sweet" | "frozen" | "clean" | "paper" | "baby" | "pet" | "misc";
/** Every stock picture: its group, the words in a name that mean it, how tall it stands (1 = the whole gap between two
 *  shelves; its name tag hangs under it, so nothing goes past .75) and how wide (the same measure). Looked at in this order, so the ones that would
 *  be taken for something else come first ("orange juice" before oranges, "peanut butter" before butter). */
const ART = {
  // said by two words or by what it's kept in, before the plain foods below
  catfood: ["pet", "cat food|canned cat|wet cat", .46, .34], petfood: ["pet", "dog food|dry cat|kibble|pet food|cat treat|dog treat", .72, .52], litter: ["pet", "litter", .62, .59],
  wipes: ["baby", "wipe", .26, .64], diapers: ["baby", "diaper|pull up|pampers|huggies", .46, .68],
  papertowels: ["paper", "paper towel", .66, .63], toiletpaper: ["paper", "toilet paper|tissue", .56, .54], trashbags: ["paper", "trash bag|garbage bag|trash", .24, .60],
  dishsoap: ["clean", "dish soap|hand soap|dishwasher|soap", .60, .27], laundry: ["clean", "laundry|detergent|bleach|fabric softener", .72, .46], sponges: ["clean", "sponge|scrubber", .40, .41],
  spray: ["clean", "spray|cleaner|windex|disinfectant", .74, .32],
  icecream: ["sweet", "ice cream|gelato|sherbet", .50, .51], popsicles: ["sweet", "popsicle|ice pop|paleta", .52, .40], frozenpizza: ["frozen", "pizza", .60, .61], nuggets: ["frozen", "nugget|chicken tender|fish stick", .60, .56],
  fries: ["frozen", "fries|tater tot|hash brown", .60, .53],
  juice: ["drink", "juice|lemonade|smoothie", .74, .39], pb: ["sauce", "peanut butter|almond butter|nutella", .50, .32], mayo: ["sauce", "mayo|mayonnaise|ranch|dressing", .48, .32],
  broth: ["can", "broth|stock", .68, .34], chips: ["snack", "chip|pretzel|popcorn|cheeto|dorito|takis", .66, .53], tortillas: ["bread", "tortilla|wrap|pita", .40, .57], bread: ["bread", "bread|bun|bagel|roll|toast|muffin|waffle", .44, .68],
  hotdogs: ["protein", "hot dog|sausage|chorizo|bratwurst", .48, .48],
  sauce: ["sauce", "pasta sauce|spaghetti sauce|tomato sauce|marinara|alfredo sauce|jam|jelly", .54, .31], salsa: ["sauce", "salsa", .48, .31], ketchup: ["sauce", "ketchup|bbq sauce|barbecue sauce|hot sauce|sriracha", .62, .29], mustard: ["sauce", "mustard", .58, .23],
  bottle: ["sauce", "sauce|syrup|vinegar", .60, .17], oil: ["baking", "oil", .74, .19], honey: ["baking", "honey", .54, .28],
  spices: ["baking", "spice|seasoning|black pepper|garlic powder|salt|cinnamon|cumin|paprika|chili powder", .34, .51], flour: ["baking", "flour|pancake mix|baking soda|baking powder", .62, .41], sugar: ["baking", "sugar", .56, .38],
  oats: ["snack", "oat|oatmeal", .56, .38], cereal: ["snack", "cereal|granola|cheerio", .74, .51], crackers: ["snack", "cracker|cookie|goldfish", .62, .44], noodles: ["grain", "ramen|noodle", .50, .46],
  spaghetti: ["grain", "spaghetti|pasta|macaroni|penne|lasagna", .70, .22], rice: ["grain", "rice|quinoa", .64, .42],
  cans: ["can", "can|canned|soup|tuna", .64, .30], frozenveg: ["frozen", "frozen vegetable|green bean|pea|frozen corn|frozen broccoli|edamame", .58, .51], beans: ["grain", "bean|lentil|chickpea", .52, .42],
  coffee: ["drink", "coffee|creamer", .60, .38], tea: ["drink", "tea", .36, .49], soda: ["drink", "soda|coke|pepsi|sprite|dr pepper|root beer|ginger ale|beer|seltzer", .42, .23], water: ["drink", "water|gatorade|sports drink", .62, .65],
  yogurt: ["dairy", "yogurt|sour cream|cottage cheese", .42, .44], butter: ["dairy", "butter|margarine", .32, .49], cheese: ["dairy", "cheese|queso", .28, .52], milk: ["drink", "milk|half and half|cream|kefir", .74, .33], eggs: ["drink", "egg", .50, .68],
  bacon: ["protein", "bacon", .50, .42], ham: ["protein", "ham|lunch meat|deli|salami|pepperoni|bologna", .48, .45], salmon: ["protein", "salmon|fish|shrimp|tilapia|cod", .40, .53],
  chicken: ["protein", "chicken|wing|thigh|breast", .44, .56], beef: ["protein", "beef|hamburger|steak|pork|turkey|lamb|rib|carne|meat", .40, .52],
  spinach: ["veg", "spinach|kale|arugula|salad", .54, .47], lettuce: ["veg", "lettuce|cabbage|romaine", .60, .38], broccoli: ["veg", "broccoli|cauliflower", .52, .51], carrots: ["veg", "carrot", .40, .68], celery: ["veg", "celery|asparagus|green onion", .62, .40],
  cucumber: ["veg", "cucumber|zucchini|squash", .56, .32], peppers: ["veg", "pepper|jalapeno", .48, .52], tomatoes: ["veg", "tomato", .42, .56], cilantro: ["veg", "cilantro|parsley|basil|herb", .54, .41], corn: ["veg", "corn", .56, .37],
  onions: ["veg", "onion|garlic|shallot", .42, .59], potatoes: ["veg", "potato|yam", .40, .68], avocado: ["fruit", "avocado|guacamole", .42, .45], berries: ["fruit", "berry|berries|strawberries|blueberries|raspberries|strawberry|blueberry|raspberry|cherry", .40, .68],
  bananas: ["fruit", "banana|plantain", .46, .57], grapes: ["fruit", "grape", .48, .43], lemons: ["fruit", "lemon|lime", .40, .50], oranges: ["fruit", "orange|clementine|mandarin|cutie", .44, .52], mango: ["fruit", "mango|peach|papaya|pineapple|melon|watermelon", .42, .51],
  apples: ["fruit", "apple|pear|fruit", .44, .61], chili: ["left", "", .38, .58], leftovers: ["left", "leftover", .38, .66],
  // nothing in the name says: by its kind of food (ANY, below)
  bag: ["veg", "vegetable", .62, .49], jar: ["sauce", "jar|pickle|olive|caper|kimchi|sauerkraut|pesto", .54, .33], box: ["misc", "box", .46, .62], tub: ["misc", "formula|protein powder|hummus|dip", .44, .53],
} as const satisfies Record<string, readonly [Group, string, number, number]>;
export type Art = keyof typeof ART;
export const ARTS = Object.keys(ART) as Art[];
export const tallOf = (art: Art): number => ART[art][2];
export const wideOf = (art: Art): number => ART[art][3];
const MEANS = ARTS.map((art) => ({ art, words: ART[art][1].split("|").filter(Boolean).map((w) => ` ${wordKeys(w).join(" ")} `) }));
/** How tall and wide a product's own cut-out stands (its shape `w` by `h`), in the same measure: as big as the stock
 *  picture it stands in for, in its own shape. */
export function cutSize(art: Art, cut: { w: number; h: number }): { tall: number; wide: number } {
  const lean = cut.w / cut.h, tall = Math.min(0.74, 0.68 / lean, Math.max(0.3, Math.sqrt((tallOf(art) * wideOf(art)) / lean) * 1.08));
  return { tall: Math.round(tall * 1000) / 1000, wide: Math.round(tall * lean * 1000) / 1000 };
}
/** The picture for a kind of food when no word in the name says which. */
const ANY: Record<Sort, Art> = {
  meat: "beef", fish: "salmon", milk: "milk", eggs: "eggs", cheese: "cheese", produce: "bag", bread: "bread", leftovers: "leftovers", drink: "bottle", sauce: "jar", cans: "cans", frozen: "frozenveg", other: "box",
};
/** What the drawing needs to know of a thing. */
type Drawn = Pick<HouseItem, "name" | "sort" | "kind" | "place">;
/** The stock picture that stands for a thing in the house. Leftovers are always a tub of leftovers, whatever's in it. */
export function artOf(h: Drawn): Art {
  const said = ` ${wordKeys(h.name).join(" ")} `;
  if (h.kind === "leftover" || h.sort === "leftovers" || said.includes(" leftover ")) return /\b(chili|soup|stew|bean)\b/.test(said) ? "chili" : "leftovers";
  if (/ (oat|almond|soy|cashew|rice) milk /.test(said)) return "milk"; // (not a box of oats)
  const art = MEANS.find((m) => m.words.some((w) => said.includes(w)))?.art ?? ANY[h.sort] ?? "box";
  return art === "box" && (h.place === "fridge" || h.place === "freezer") ? "tub" : art; // (nobody keeps a cardboard box cold)
}

/** Dinner's plate on the counter, by the words in tonight's dinner; a pot with its lid on when none says. */
const PLATES = [
  ["tacos", "taco|tostada|nacho"], ["pizza", "pizza"], ["burger", "burger|sandwich|hot dog|slider"], ["burritos", "burrito|enchilada|quesadilla|wrap|fajita"],
  ["pasta", "spaghetti|pasta|lasagna|alfredo|macaroni|mac and cheese|ravioli|noodle"], ["pancakes", "pancake|waffle|french toast|breakfast"], ["chilibowl", "chili|soup|stew|pozole|ramen|gumbo"],
  ["fishplate", "salmon|fish|shrimp|tilapia|cod"], ["salad", "salad"], ["ricebowl", "rice|stir fry|bowl|teriyaki|curry|adobo"], ["roast", "chicken|roast|pork|steak|meatloaf|turkey|rib|wing|beef"], ["pot", ""],
] as const;
export type Plate = (typeof PLATES)[number][0];
export const PLATE_ARTS = PLATES.map(([plate]) => plate);
const PLATE_MEANS = PLATES.map(([plate, words]) => ({ plate, words: words.split("|").filter(Boolean).map((w) => ` ${wordKeys(w).join(" ")} `) }));
export function plateOf(dinner: string): Plate {
  const said = ` ${wordKeys(dinner).join(" ")} `;
  return PLATE_MEANS.find((m) => m.words.some((w) => said.includes(w)))?.plate ?? "pot";
}

/** The places as the drawing names them. "Other" is where the cleaning things and the diapers end up: under the sink. */
export const SCENE_NAMES: Record<Place, string> = { ...PLACES, pantry: "Cabinets", other: "Under the Sink" };
/** Each place's shelves, top to bottom (the fridge's last two are its drawers, side by side), and the shelf each group
 *  goes on; `rest` takes everything else. The fridge's top shelf is Eat First: whatever goes bad within three days,
 *  whatever it is, and nothing else. */
export const SHELF_NAMES: Record<Place, readonly string[]> = {
  fridge: ["Eat First", "Drinks & Dairy", "Meat & Leftovers", "Veggies", "Fruit"],
  freezer: ["Ice Cream & Treats", "Veggies & Frozen Meals", "Bread & Leftovers", "Meat & Fish", "Everything Else"],
  pantry: ["Snacks & Cereal", "Pasta & Rice", "Cans & Sauces", "Baking & Spices", "Everything Else"],
  other: ["Cleaning", "Paper Goods", "Baby Things", "Pet Things"],
};
const SHELVES: Record<Place, { on: Partial<Record<Group, number>>; rest: number }> = {
  fridge: { on: { dairy: 1, drink: 1, protein: 2, left: 2, veg: 3, fruit: 4 }, rest: 2 },
  freezer: { on: { sweet: 0, frozen: 1, veg: 1, fruit: 1, bread: 2, left: 2, protein: 3 }, rest: 4 },
  pantry: { on: { snack: 0, grain: 1, can: 2, sauce: 2, baking: 3 }, rest: 4 },
  other: { on: { clean: 0, paper: 1, baby: 2, pet: 3 }, rest: 2 },
};
/** The fridge's door: its four bins, top to bottom, the words that send a sauce to one, and, when none does, its
 *  picture's own. Only what comes in a bottle, a jar or a tub of dip goes in the door. */
export const DOOR_NAMES = ["Dressings & Dips", "Ketchup & Mustard", "Hot & Soy Sauces", "Jars"] as const;
const BINS: readonly (readonly [number, RegExp])[] = [
  [0, /\b(ranch|dressing|mayo|mayonnaise|aioli|tartar|hummus|dip|vinaigrette|caesar)\b/], [2, /\b(hot sauce|sriracha|soy|teriyaki|oyster|worcestershire|vinegar|syrup|chili|chile|buffalo|wing|steak)\b/], [1, /\b(ketchup|mustard|bbq|barbecue|barbeque|relish)\b/],
];
const BIN_ART: Partial<Record<Art, number>> = { mayo: 0, tub: 0, ketchup: 1, mustard: 1, bottle: 2, oil: 2 };
/** The bin of the door it goes in, or null when it stands on a shelf. */
export function binOf(h: Drawn, art: Art): number | null {
  const said = wordKeys(h.name).join(" ");
  if (h.place !== "fridge" || !(ART[art][0] === "sauce" || art === "oil" || art === "honey" || (art === "tub" && BINS[0][1].test(said)))) return null;
  return BINS.find(([, words]) => words.test(said))?.[0] ?? BIN_ART[art] ?? 3;
}

/** Things used up a bit at a time: where the food in their pictures starts and ends (shares of the picture's height, up
 *  from the bottom) and its color. How full it is shows by the food going down inside the picture itself, in its own
 *  color, never by anything drawn over it (Kira, 2026-12-29: not white on everything). So a white carton's bar is the
 *  color printed on it, and an all-white tub's is cream. */
const DRAINS: Partial<Record<Art, readonly [number, number, string]>> = {
  juice: [.02, .77, "#fdb201"], milk: [.02, .8, "#0e5ac3"], ketchup: [.02, .84, "#aa1003"], mustard: [.02, .76, "#f6c804"],
  mayo: [.03, .84, "#ebdaa9"], sauce: [.04, .88, "#9f2407"], salsa: [.04, .88, "#9e2b0c"], jar: [.05, .84, "#c7995d"], bottle: [.02, .76, "#e6d3a0"],
  oil: [.03, .76, "#b08c01"], honey: [.02, .82, "#ce690d"], pb: [.03, .82, "#c58542"], dishsoap: [.02, .74, "#019ddd"],
  laundry: [.02, .82, "#f26a0d"], spray: [.02, .74, "#074fab"], broth: [.02, .92, "#157e26"], icecream: [.02, .76, "#e6d3a0"],
  yogurt: [.02, .8, "#126db7"], tub: [.02, .76, "#e6d3a0"], coffee: [.02, .86, "#66463b"], spices: [.03, .78, "#c88b19"], rice: [.02, .86, "#dcc8ad"],
  flour: [.02, .88, "#d9c39a"], sugar: [.02, .88, "#e79ca4"], oats: [.02, .86, "#c9a272"], cereal: [.02, .9, "#f6ce14"],
};
export type Food = { from: number; to: number; color: string };
export const foodIn = (art: Art): Food => { const [from, to, color] = DRAINS[art] ?? [.02, .86, "#c9a36a"]; return { from, to, color }; };
/** How full it is, for a thing that shows it: one kept by how full, or one single bottle, jar or carton of something used
 *  a bit at a time (it's full until someone says so). Null for everything else: six yogurts are six. */
export function fullness(h: Pick<HouseItem, "how" | "count" | "level" | "most" | "kind">, art: Art): Fill | null {
  if (h.how === "level") return fillOf(h);
  return h.how === "count" && h.count === 1 && h.kind !== "leftover" && Object.hasOwn(DRAINS, art) ? "full" : null;
}
/** How much of the picture's food is there at each step. */
export const FILL_AT: Record<Fill, number> = { full: 1, most: .75, half: .5, quarter: .25, low: .1, empty: 0 };

// ---- how long it's good: a sticker on what goes bad within a week, and words for everything ----
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const noon = (d: string) => Date.parse(`${d}T12:00:00Z`);
export const daysTo = (d: string, today: string) => Math.round((noon(d) - noon(today)) / 86_400_000);
/** A printed date, short: "Jan 4", and "Mar 2028" for one a long way off. */
const shortDate = (d: string, today: string) => (daysTo(d, today) > 300 ? `${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}` : `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}`);
type Dates = Pick<HouseItem, "useBy" | "dated">;
export type Tone = "red" | "amber" | "green";
/** The day sticker (Kira's pick, 2026-12-29): the package's own date when it has one, else about how many days are left;
 *  only for what goes bad within a week, so a full shelf stays quiet. Red is today or tomorrow, amber the next two days. */
export function stickerOf(h: Dates, today: string): { say: string; tone: Tone } | null {
  if (!h.useBy) return null;
  const n = daysTo(h.useBy, today);
  if (n > 7) return null;
  return { say: n === 0 ? "Today" : h.dated === "typed" ? shortDate(h.useBy, today) : n < 0 ? "Check It" : String(n), tone: n <= 1 ? "red" : n <= 3 ? "amber" : "green" };
}
/** About how long, in words: "1 day", "6 days", "3 weeks", "2 months", "1 year". */
export function spanWords(n: number): string {
  const of = (x: number, one: string) => `${x} ${one}${x === 1 ? "" : "s"}`;
  return n < 14 ? of(n, "day") : n < 60 ? of(Math.round(n / 7), "week") : n < 345 ? of(Math.round(n / 30), "month") : of(Math.max(1, Math.round(n / 365)), "year");
}
/** How long it's good, for its tag: "Until Jan 4" off the package, "About 6 days" for a guess, "Past Dec 20", "Today". */
export function goodFor(h: Dates, today: string): string {
  if (!h.useBy) return "";
  const n = daysTo(h.useBy, today);
  if (n === 0) return "Today";
  if (h.dated === "typed") return `${n < 0 ? "Past" : "Until"} ${shortDate(h.useBy, today)}`;
  return n < 0 ? "Check it" : `About ${spanWords(n)}`;
}
/** The steps of the No Date slider, in days. */
export const DAY_STEPS = [0, 1, 2, 3, 4, 5, 6, 7, 10, 14, 21, 30, 60, 90, 180, 365] as const;

// ---- who stands where ----
/** One thing in its place: the door or the shelves, which one, how many it stands for (its own count), and, when the
 *  same thing is there more than once, the one in front of it (`like`): a stack is drawn once, as its front one. */
export type Standing<T = HouseItem> = { item: T; art: Art; door: boolean; shelf: number; n: number; like: string | null };
/** What makes two things one stack: the same name, however it's written (Egg, eggs). A name in letters the words don't
 *  read (Кефир, 牛奶) is itself, its vowel signs too (চাল and চিলি are two things); one with no letters at all is only
 *  ever its own. */
const sameKey = (x: Pick<HouseItem, "id" | "name">) => {
  const whole = x.name.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, " ").trim();
  return (/[^\x00-\x7f]/.test(whole.normalize("NFD").replace(/\p{M}/gu, "")) ? whole : wordKeys(x.name).join(" ")) || whole || `#${x.id}`;
};
/** Where each thing in one place stands, in the order given (the page's own: soonest to go bad first, so it's at the
 *  left). `soon`: the ids to eat within three days, for the fridge's Eat First. Every thing is on a shelf by its kind,
 *  always the same one; a shelf with more than fits says how many more, and opens on its own page. */
export function shelve<T extends Drawn & Pick<HouseItem, "id" | "how" | "count">>(place: Place, items: readonly T[], soon: ReadonlySet<string>): Standing<T>[] {
  const fronts = new Map<string, string>();
  return items.map((item): Standing<T> => {
    const art = artOf(item), eat = place === "fridge" && soon.has(item.id), bin = eat ? null : binOf(item, art);
    const shelf = eat ? 0 : bin ?? SHELVES[place].on[ART[art][0] as Group] ?? SHELVES[place].rest;
    const same = `${bin === null ? "s" : "d"}${shelf} ${sameKey(item)}`, front = fronts.get(same);
    if (front === undefined) fronts.set(same, item.id);
    return { item, art, door: bin !== null, shelf, n: item.how === "count" ? Math.max(1, item.count) : 1, like: front ?? null };
  });
}
/** About how wide a name's paper tag is, in px at its 13 px letters (never narrower than it comes out). */
export const tagWide = (name: string) => [...name].reduce((n, c) => n + (/[mwMW@%&]/.test(c) ? 11.5 : /[iljtfrI.,'’!:;|() -]/.test(c) ? 4.6 : /[A-Z0-9]/.test(c) ? 9 : 7.4), 14);
/** How many of these widths fit side by side in `wide`, leaving `chip` for the "+3" when they don't all fit. At least
 *  one always does. */
export function fitAcross(widths: readonly number[], wide: number, chip: number): number {
  if (widths.reduce((a, w) => a + w, 0) <= wide) return widths.length;
  let used = 0, n = 0;
  for (const w of widths) { if (used + w > wide - chip && n) break; used += w; n++; }
  return n;
}
/** One thing on a shelf as it's drawn: a stack is its front one, with how many there are in all. */
export type Front<T = HouseItem> = { front: Standing<T>; n: number };
/** The things on one shelf (or in one bin), each stack once, its front one first. */
export function frontsOf<T extends Pick<HouseItem, "id">>(here: readonly Standing<T>[]): Front<T>[] {
  const out = new Map<string, Front<T>>();
  for (const x of here) { const f = out.get(x.like ?? x.item.id); if (f) f.n += x.n; else out.set(x.item.id, { front: x, n: x.n }); }
  return [...out.values()];
}
/** How one shelf is drawn, `wide` across: every thing with its name under it while there's room for a readable one (its
 *  width at most `name`), else packed: the shelf says what it is and how much is on it, the first `show` stand there,
 *  and the rest are on its own page. `pics`: how wide each picture is; `names`: how wide each name would be. */
export function planShelf(pics: readonly number[], names: readonly number[], stacks: readonly number[], wide: number): { name: number; show: number } {
  const across = (most: number) => pics.reduce((sum, w, i) => sum + Math.max(48, w + 6, Math.min(names[i], most)), 0);
  for (const most of [150, 120, 100, 86, 74]) if (across(most) <= wide) return { name: most, show: pics.length };
  return { name: 0, show: fitAcross(pics.map((w, i) => w + 8 + (stacks[i] > 2 ? 14 : stacks[i] > 1 ? 7 : 0)), wide, 48) };
}

// ---- where things go on each picture: every number a share of it (2 wide by 3 tall). The phone's app keeps the same
// numbers (its src/ui/kitchenscene.ts): a new picture of a place changes both. ----
/** The empty places' own pictures. */
export const PLACE_ART: Record<Place | "kitchen" | "door", string> = { kitchen: "place-room", door: "place-door", fridge: "place-fridge", freezer: "place-freezer", pantry: "place-cabinet", other: "place-sink" };
/** One shelf: the line things stand on, how much room is over it, and its two ends (a drawer is half as wide). */
export type ShelfAt = { line: number; gap: number; left: number; right: number };
const across = (line: number, gap: number): ShelfAt => ({ line, gap, left: 0.05, right: 0.95 });
export const SHELF_AT: Record<Place, ShelfAt[]> = {
  fridge: [across(0.27, 0.215), across(0.489, 0.205), across(0.72, 0.205), { line: 0.93, gap: 0.185, left: 0.05, right: 0.495 }, { line: 0.93, gap: 0.185, left: 0.505, right: 0.95 }],
  freezer: [across(0.215, 0.18), across(0.392, 0.17), across(0.563, 0.165), across(0.743, 0.17), across(0.945, 0.18)],
  pantry: [across(0.209, 0.185), across(0.408, 0.185), across(0.605, 0.185), across(0.791, 0.175), across(0.955, 0.155)],
  other: [across(0.298, 0.2), across(0.523, 0.205), across(0.735, 0.195), across(0.945, 0.195)],
};
/** The fridge door's four bins. A bin has a lip in front: `from` to `to` is drawn again, see-through, over what stands in it. */
export const DOOR_AT: ShelfAt[] = [.269, .488, .704, .927].map((line) => ({ line, gap: 0.2, left: 0.05, right: 0.95 }));
export const DOOR_LIPS = [[.233, .29], [.451, .509], [.665, .725], [.887, .948]] as const;
/** The spots to press in the kitchen itself, and the part of its picture that is shown (not the wall over the cabinets
 *  or most of the floor). */
export type Spot = { x: number; y: number; w: number; h: number };
export const SPOTS: Record<Place | "dinner", Spot> = {
  fridge: { x: 0.027, y: 0.3, w: 0.236, h: 0.31 }, freezer: { x: 0.027, y: 0.617, w: 0.236, h: 0.18 }, pantry: { x: 0.265, y: 0.3, w: 0.705, h: 0.162 },
  other: { x: 0.64, y: 0.61, w: 0.34, h: 0.17 }, dinner: { x: 0.4, y: 0.475, w: 0.26, h: 0.12 },
};
export const ROOM_CROP = { top: 0.22, bottom: 0.84 };

/** Every place with how much it holds and how much of that to eat soon. */
export type RoomSpot = { place: Place; name: string; count: number; soon: number };
export function roomSpots(v: { house: readonly { id: string; place: Place }[]; soon: readonly { id: string }[] }): RoomSpot[] {
  const soon = new Set(v.soon.map((h) => h.id));
  return (["fridge", "freezer", "pantry", "other"] as const).map((place) => { const here = v.house.filter((h) => h.place === place); return { place, name: SCENE_NAMES[place], count: here.length, soon: here.filter((h) => soon.has(h.id)).length }; });
}
/** What a place's tag says under its name: what needs eating first, else how much is there. */
export const spotSays = (s: Pick<RoomSpot, "count" | "soon">): string => (s.soon ? `Eat ${s.soon} soon` : s.count ? `${s.count} ${s.count === 1 ? "thing" : "things"}` : "Empty");
/** What's in one place, what goes bad first in front (no date last): the order both screens stand things in. */
export const soonestFirst = (a: Pick<HouseItem, "useBy" | "name">, b: Pick<HouseItem, "useBy" | "name">) => (a.useBy ?? "~").localeCompare(b.useBy ?? "~") || a.name.localeCompare(b.name);
