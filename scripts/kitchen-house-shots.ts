// Screenshots of Family → Kitchen's round two (In the house) with made-up data (test/phone-pages/kitchen.ts), for a
// hand-over or a looks review: day one's "Walk the kitchen once", the walk itself, the house by place, Use soon, the
// level control, the shopping list with Have it, the clean-out with a level thing, at desktop and phone width, in the
// dark and light themes and a soft skin (skins/example-soft); at 375 px (the final pass): a "Might have it" row and one
// the house has part of, where the Week button lands, and a Use soon tap; and the Kitchen phone page's house as its data
// (PageDoc JSON) with a plain drawing of it (the app draws it in its own look; this only shows what's on it).
//   CHROME_PATH=<a Chrome> [CHROME_NO_SANDBOX=1] node scripts/kitchen-house-shots.ts [out folder]
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { configure, sandbox, start, stop, TOKEN, type Box } from "../test/helpers.ts";
import { findChrome, launch } from "../test/cdp.ts";
import { demo } from "../test/phone-pages/kitchen.ts";
import { phone, type Demo } from "../test/phone-pages/demo.ts";
import { addDays, dayOf } from "../src/lib/family.ts";
import { apply } from "../src/lib/kitchen.ts";

const REPO = resolve(import.meta.dirname, "..");
const out = resolve(process.argv[2] ?? mkdtempSync(join(tmpdir(), "kitchen-house-shots-")));
mkdirSync(out, { recursive: true });
const found = findChrome();
if (!("bin" in found)) throw new Error(found.why);
const dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
const { build } = await import("vite");
await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true } });
const chrome = await launch(found.bin, process.env.CHROME_NO_SANDBOX ? ["--no-sandbox"] : []);

type Size = { width: number; height: number };
const PHONE = { width: 390, height: 844 }, DESK = { width: 1440, height: 1000 }, NARROW = { width: 375, height: 812 };
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const card = (label: string) => `document.querySelector('.kit-card[aria-label="${label}"]')`;
const click = (inside: string, words: string) => `[...(${inside})?.querySelectorAll("button") ?? []].find((b) => b.textContent.trim() === ${JSON.stringify(words)})?.click()`;
/** One shot: where to scroll (an element brought to the top), what to do first (page scripts, in order). */
type Shot = { file: string; size: Size; theme?: "light" | "dark"; at: string; steps?: string[] };

async function os(name: string, setup: (box: Box) => void | Promise<void>, shots: Shot[]) {
  const box = await sandbox();
  await setup(box);
  const srv = await start(box, { BWOS_DIST: dist, ...(demo.env!(box) as NodeJS.ProcessEnv) });
  try {
    for (const s of shots) {
      const page = await chrome.newPage(s.size, s.size.width < 700 ? { scale: 2, mobile: true } : {});
      await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
      if (s.theme) { await page.goto(`${box.base}/os/api/health`); await page.eval(`localStorage.setItem("bwos.prefs.v1", JSON.stringify({ theme: ${JSON.stringify(s.theme)} }))`); }
      await page.goto(`${box.base}/?family=kitchen`);
      await page.waitFor(`document.querySelector(".kit-tonight")`, "the kitchen page", 20_000);
      for (const step of s.steps ?? []) { await page.eval(step); await pause(500); }
      await pause(700);
      await page.eval(`document.querySelectorAll(".nb-banner, .toast").forEach((b) => b.remove())`);
      await page.eval(`(() => { const el = ${s.at}; if (el) el.scrollIntoView({ block: "start" }); window.scrollBy(0, -8); document.querySelectorAll("*").forEach((x) => { if (x.scrollHeight > x.clientHeight && getComputedStyle(x).overflowY !== "visible" && x.contains(el)) { x.scrollTop = Math.max(0, x.scrollTop - 8); } }); })()`);
      await pause(300);
      writeFileSync(join(out, `${name}-${s.file}.png`), await page.shot());
      await page.close();
    }
  } finally {
    await stop(srv);
    rmSync(box.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
const named = (c: any) => { c.instance = { product: "Sample OS", owner: "Nadia", pronoun: "she" }; };
/** The made-up kitchen with the trip's first two nights pasta (one box of spaghetti for two: part of it) and a jar the
 *  house "might" have: a "Might have it" row and a row the house has part of. */
const pastaSeed = async (box: Box) => {
  await demo.seed!(box);
  const f = join(box.dir, "data", "kitchen.json"), s = JSON.parse(readFileSync(f, "utf8")), nowMs = Date.now(), today = dayOf(nowMs, "America/Los_Angeles");
  let n = 0;
  const ctx = { today, nowMs, tz: "America/Los_Angeles", newId: () => `p${String(++n).padStart(9, "0")}` }, who = { name: "owner", role: "owner" as const };
  const shop = s.weeks.find((w: any) => !w.trip && w.start >= today), pasta = s.dishes.find((d: any) => d.name === "Pasta with meat sauce").id;
  for (const day of [shop.start, addDays(shop.start, 1)]) apply(s, { kind: "day.set", day, dinner: { kind: "dish", dish: pasta } }, who, ctx);
  apply(s, { kind: "house.add", name: "Pasta sauce jar", place: "pantry" }, who, ctx);
  writeFileSync(f, JSON.stringify(s), { mode: 0o600 });
};
const pastaDemo: Demo = { ...demo, seed: pastaSeed };
const owner = (more: (c: any) => void = () => {}) => (box: Box) => { configure(box, (c) => { demo.config!(c, box); named(c); more(c); }); return demo.seed!(box); };
const dayOne = (box: Box) => { configure(box, (c) => { demo.config!(c, box); named(c); }); writeFileSync(join(box.dir, "sample-calendar.json"), JSON.stringify({ calendars: { "sample-family": [] } })); };
const house = card("In the house");
const fill = (sel: string, text: string) => `(() => { const el = ${sel}; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event("input", { bubbles: true })); })()`;
const form = `document.querySelector("form.kit-add")`;
// (day one says "Walk the kitchen once"; once something's in, the button is "Walk the kitchen")
const walk = [`(${click(house, "Walk the kitchen once")}) ?? (${click(house, "Walk the kitchen")})`, fill(`${form}.querySelector('input[aria-label="What it is"]')`, "Greek yogurt"), click(form, "Add, then the next"),
  fill(`${form}.querySelector('input[aria-label="What it is"]')`, "Orange juice"), click(form, "How full"), click(form, "Half")];
const milk = `[...document.querySelectorAll(".kit-hitem")].find((r) => r.querySelector("b")?.textContent === "Whole milk")`;
// (on a phone each place starts folded: open the fridge first)
const openFridge = `document.querySelector('.kit-place-head[aria-expanded="false"]')?.click()`;
const lettuce = `[...document.querySelectorAll(".kit-hitem")].find((r) => r.querySelector("b")?.textContent === "Lettuce")`;
const tossLettuce = `[...(${lettuce})?.querySelectorAll("button") ?? []].find((b) => b.textContent.trim() === "Thrown out")?.click()`;

try {
  for (const [theme, tag] of [["dark", "dark"], ["light", "light"]] as const) {
    await os(`day-one-${tag}`, dayOne, [
      { file: "desktop-empty", size: DESK, theme, at: house },
      { file: "phone-empty", size: PHONE, theme, at: house },
      { file: "desktop-walk", size: DESK, theme, at: house, steps: walk },
    ]);
    await os(`day-one-${tag}`, dayOne, [{ file: "phone-walk", size: PHONE, theme, at: form, steps: walk }]);
    await os(`house-${tag}`, owner(), [
      { file: "desktop-by-place", size: DESK, theme, at: `${house}.querySelector(".kit-place")` },
      { file: "phone-by-place", size: PHONE, theme, at: `${house}.querySelector(".kit-place")` },
      { file: "phone-by-place-open", size: PHONE, theme, at: `${house}.querySelector(".kit-place")`, steps: [openFridge] },
      { file: "desktop-use-soon", size: DESK, theme, at: house },
      { file: "phone-top", size: PHONE, theme, at: `document.querySelector(".kit")` },
      { file: "phone-use-soon", size: PHONE, theme, at: `document.querySelector(".kit-soon-top")` },
      { file: "phone-level", size: PHONE, theme, at: milk, steps: [openFridge] },
      { file: "desktop-shopping-have-it", size: DESK, theme, at: card("Shopping list") },
      { file: "phone-shopping-have-it", size: PHONE, theme, at: `[...document.querySelectorAll(".kit-item.have")][0]?.closest(".kit-store") ?? ${card("Shopping list")}` },
      { file: "desktop-cleanout", size: DESK, theme, at: card("Fridge clean-out") },
      { file: "phone-cleanout", size: PHONE, theme, at: card("Fridge clean-out"), steps: [click(card("Fridge clean-out"), "Open")] },
      { file: "phone-dishes-folded", size: PHONE, theme, at: card("Dishes") },
    ]);
    // (pressing Thrown out changes the kitchen: a throwaway OS of its own)
    await os(`house-${tag}`, owner(), [
      { file: "desktop-thrown-out-undo", size: DESK, theme, at: house, steps: [tossLettuce] },
      { file: "phone-thrown-out-undo", size: PHONE, theme, at: `document.querySelector(".kit-undo")`, steps: [openFridge, tossLettuce] },
    ]);
  }
  // the final pass, at 375 px: the rows Neon measured, where Week lands, a Use soon tap
  const pasta = (box: Box) => { configure(box, (c) => { demo.config!(c, box); named(c); }); return pastaSeed(box); };
  const sauce = `[...document.querySelectorAll(".kit-item")].find((r) => r.querySelector(".kit-item-name")?.textContent === "Pasta sauce")`;
  const lettuceSoon = `[...document.querySelectorAll(".kit-soon-top .kit-soon-line")].find((l) => l.querySelector("b")?.textContent === "Lettuce")?.click()`;
  for (const [theme, tag] of [["dark", "dark"], ["light", "light"]] as const) {
    await os(`final-${tag}`, pasta, [
      { file: "375-might-have-it", size: NARROW, theme, at: `${sauce}?.closest(".kit-store") ?? ${card("Shopping list")}` },
      { file: "375-week-jump", size: NARROW, theme, at: `document.getElementById("kit-week")`, steps: [`[...document.querySelectorAll(".kit-jump button")].find((b) => b.textContent.trim() === "Week")?.click()`] },
      { file: "375-use-soon-tap", size: NARROW, theme, at: `document.querySelector(".kit-hitem.opened")`, steps: [lettuceSoon] },
      { file: "375-add-form", size: NARROW, theme, at: `document.querySelector("form.kit-add")`, steps: [click(house, "Add")] },
    ]);
  }
  await os("final-soft-skin", (box: Box) => { configure(box, (c) => { demo.config!(c, box); named(c); c.skin = join(REPO, "skins/example-soft"); }); return pastaSeed(box); }, [
    { file: "375-might-have-it", size: NARROW, at: `${sauce}?.closest(".kit-store") ?? ${card("Shopping list")}` },
    { file: "375-use-soon-tap", size: NARROW, at: `document.querySelector(".kit-hitem.opened")`, steps: [lettuceSoon] },
  ]);
  await os("house-soft-skin", owner((c) => { c.skin = join(REPO, "skins/example-soft"); }), [
    { file: "desktop-by-place", size: DESK, at: house },
    { file: "phone-level", size: PHONE, at: milk, steps: [openFridge] },
  ]);

  // the phone page: what the Kitchen page sends an app that draws the scan button, and a plain drawing of it
  // (the made-up kitchen with the pasta nights: a "Might have it" row and a part one on the phone's list too)
  const p = await phone(pastaDemo);
  try {
    for (const [path, file] of [["house", "house"], ["house/fridge", "fridge"], ["list", "list"], ["list/day", "shopping-day"]] as const) {
      const doc = await p.page("kitchen", { path, can: ["scan"] });
      writeFileSync(join(out, `phone-page-${file}.json`), JSON.stringify(doc, null, 2));
      const milkRow = doc.blocks.find((b: any) => b.kind === "row" && b.title === "Whole milk") as any;
      if (file === "fridge" && milkRow?.open?.path) writeFileSync(join(out, "phone-page-item-milk.json"), JSON.stringify(await p.page("kitchen", { path: milkRow.open.path }), null, 2));
    }
  } finally { await p.stop(); }
  for (const file of ["house", "fridge", "item-milk", "list", "shopping-day"]) {
    const doc = JSON.parse((await import("node:fs")).readFileSync(join(out, `phone-page-${file}.json`), "utf8"));
    const page = await chrome.newPage({ width: 390, height: 1400 }, { scale: 2, mobile: true });
    await page.goto(`data:text/html;charset=utf-8,${encodeURIComponent(drawing(doc))}`);
    await pause(300);
    writeFileSync(join(out, `phone-page-${file}.png`), await page.shot());
    await page.close();
  }
  console.log(out);
} finally {
  await chrome.close();
  rmSync(dist, { recursive: true, force: true });
}

/** A plain drawing of a PageDoc (not the app's look): sections, rows, cards, buttons, the scan button, in order. */
function drawing(doc: any): string {
  const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  const btns = (a: any[] = []) => a.map((x) => `<span class="b ${x.look ?? ""}">${esc(x.label)}</span>`).join("");
  const part = (b: any) => {
    if (b.kind === "section") return `<h3>${esc(b.label)}${b.count ? ` <i>${esc(b.count)}</i>` : ""}</h3>`;
    if (b.kind === "row") return `<div class="r ${b.tone ?? ""}"><div><b>${esc(b.title)}</b>${b.sub ? `<small>${esc(b.sub)}</small>` : ""}</div>${b.value ? `<em>${esc(b.value)}</em>` : ""}${b.open ? "<span class=chev>›</span>" : ""}</div>${b.actions ? `<div class="hold">Press and hold: ${b.actions.map((a: any) => esc(a.label)).join(", ")}</div>` : ""}`;
    if (b.kind === "card") return `<div class="c">${b.label ? `<small>${esc(b.label)}</small>` : ""}<b>${esc(b.title)}</b>${b.body ? `<p>${esc(b.body)}</p>` : ""}<div>${btns(b.actions)}</div></div>`;
    if (b.kind === "buttons") return `<div class="bs">${btns(b.actions)}</div>`;
    if (b.kind === "scan") return `<div class="scan">▣ ${esc(b.label)}</div>`;
    if (b.kind === "text") return `<p class="t ${b.look ?? ""}">${esc(b.text)}</p>`;
    if (b.kind === "fields") return `<dl>${b.items.map((i: any) => `<dt>${esc(i.label)}</dt><dd>${esc(i.value)}</dd>`).join("")}</dl>`;
    return "";
  };
  return `<!doctype html><meta name=viewport content="width=device-width"><style>
    body{margin:0;background:#15171a;color:#e8e6e1;font:15px/1.35 -apple-system,system-ui,sans-serif;padding:14px 16px 40px}
    .note{font-size:11px;color:#8a8f98;border:1px dashed #3a3f47;padding:6px 8px;border-radius:6px;margin-bottom:12px}
    h1{font-size:26px;margin:4px 0 2px} .sub{color:#9aa0a8;font-size:13px;margin-bottom:10px}
    .tabs span{display:inline-block;padding:4px 10px;margin-right:4px;border-radius:14px;background:#22262b;font-size:13px} .tabs .on{background:#f2c94c;color:#15171a}
    h3{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#9aa0a8;margin:16px 0 4px;border-bottom:1px solid #2a2e34;padding-bottom:3px} h3 i{float:right;font-style:normal}
    .r{display:flex;gap:8px;align-items:center;padding:9px 0;border-bottom:1px solid #23272c} .r>div{flex:1} .r small{display:block;color:#9aa0a8;font-size:12.5px} .r em{font-style:normal;color:#c9ccd1;font-size:13px} .r.alert b{color:#ff7b72} .chev{color:#6b717a}
    .hold{font-size:11px;color:#6b717a;margin:-4px 0 4px}
    .c{border:1px solid #2f343b;border-radius:10px;padding:10px;margin:8px 0} .c small{display:block;color:#9aa0a8;font-size:12px} .c p{margin:4px 0;color:#c9ccd1}
    .bs{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0} .b{display:inline-block;border:1px solid #3a3f47;border-radius:8px;padding:7px 10px;font-size:13.5px;margin:2px 4px 2px 0} .b.yellow{background:#f2c94c;color:#15171a;border-color:#f2c94c} .b.red{color:#ff7b72;border-color:#ff7b72}
    .scan{background:#f2c94c;color:#15171a;border-radius:10px;padding:12px;text-align:center;font-weight:600;margin:8px 0}
    .t{color:#c9ccd1} .t.quiet{color:#8a8f98;font-size:13px} dl{display:grid;grid-template-columns:auto 1fr;gap:4px 12px;margin:8px 0} dt{color:#9aa0a8} dd{margin:0}
    .foot{margin-top:14px}</style>
    <div class=note>A plain drawing of the page's data for review. The phone app draws it in its own look.</div>
    <h1>${esc(doc.title)}</h1>${doc.sub ? `<div class=sub>${esc(doc.sub)}</div>` : ""}
    ${doc.tabs ? `<div class=tabs>${doc.tabs.map((t: any) => `<span class="${t.on ? "on" : ""}">${esc(t.label)}</span>`).join("")}</div>` : ""}
    ${doc.blocks.map(part).join("")}${doc.actions ? `<div class="bs foot">${btns(doc.actions)}</div>` : ""}`;
}
