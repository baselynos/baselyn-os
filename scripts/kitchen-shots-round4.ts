// Screenshots of Kitchen round four with made-up data (test/phone-pages/kitchen.ts) and made-up product pictures drawn
// here (plain coloured packages with generic words: nobody's real product): the OS's own In the house with the
// product pictures on its rows, a waiting scan with its picture, and the add form after a scan the lookup knew (a fake
// Open Food Facts on this machine: nothing reaches the network), at desktop and phone width, dark and light; then the
// phone pages a paired phone is sent (the house rows, the waiting pile, one thing's page, the form after a scan for an
// app that says "details", and the form for a barcode still waiting for a name), drawn by a plain stand-in for the app from the JSON the OS sends, so the order and the
// pictures can be looked at; the app draws them in its own look.
//   CHROME_PATH=<a Chrome> [CHROME_NO_SANDBOX=1] node scripts/kitchen-shots-round4.ts [out folder]
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import sharp from "sharp";
import { configure, sandbox, start, stop, TOKEN, type Box } from "../test/helpers.ts";
import { findChrome, launch } from "../test/cdp.ts";
import { phone, type Phone } from "../test/phone-pages/demo.ts";
import { demo } from "../test/phone-pages/kitchen.ts";
import type { FileRef, PageDoc } from "../server/app-line/protocol/messages.ts";

const REPO = resolve(import.meta.dirname, "..");
const out = resolve(process.argv[2] ?? mkdtempSync(join(tmpdir(), "kitchen-r4-shots-")));
mkdirSync(out, { recursive: true });
const found = findChrome();
if (!("bin" in found)) throw new Error(found.why);
const dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
const { build } = await import("vite");
await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true } });
const chrome = await launch(found.bin, process.env.CHROME_NO_SANDBOX ? ["--no-sandbox"] : []);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PHONE = { width: 390, height: 1500 }, DESK = { width: 1440, height: 1400 };
const call = async (base: string, path: string, body?: unknown) => {
  const r = await fetch(base + path, { method: body === undefined ? "GET" : "POST", headers: { cookie: `bwos=${TOKEN}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return r.json();
};

// ---- made-up products and their made-up pictures ----
const MILK = "0012345678905", PASTA = "0036000291452", OATS = "4006381333931", BUTTER = "0041196910759", CEREAL = "5012345678900";
const LOOKED = { [CEREAL]: "Honey crunch cereal" } as Record<string, string>;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
/** A plain made-up package: a carton, a box, a jar, a bag, with generic words on it. */
function pkg(shape: "carton" | "box" | "jar" | "bag", colour: string, words: string, small: string) {
  const body = shape === "carton" ? `<path d="M90 120 L150 60 L210 120 L210 360 L90 360 Z" fill="${colour}"/><path d="M90 120 L210 120" stroke="#0002" stroke-width="4"/>`
    : shape === "box" ? `<rect x="70" y="60" width="160" height="300" rx="6" fill="${colour}"/>`
    : shape === "jar" ? `<rect x="85" y="70" width="130" height="34" rx="8" fill="#5b4636"/><rect x="70" y="100" width="160" height="250" rx="40" fill="${colour}"/>`
    : `<path d="M80 80 Q150 50 220 80 L235 350 Q150 375 65 350 Z" fill="${colour}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400" viewBox="0 0 300 400"><rect width="300" height="400" fill="#f3efe6"/>${body}
    <rect x="95" y="180" width="110" height="90" rx="10" fill="#fff" opacity="0.92"/>
    <text x="150" y="222" font-family="sans-serif" font-size="22" font-weight="700" text-anchor="middle" fill="#222">${esc(words)}</text>
    <text x="150" y="250" font-family="sans-serif" font-size="13" text-anchor="middle" fill="#555">${esc(small)}</text></svg>`;
}
const PICS: Record<string, string> = {
  [MILK]: pkg("carton", "#4f8fd8", "MILK", "whole"),
  [PASTA]: pkg("box", "#2f7d4f", "PASTA", "spaghetti"),
  [OATS]: pkg("bag", "#c9a46a", "OATS", "rolled"),
  [BUTTER]: pkg("jar", "#b5793b", "PEANUT", "butter"),
  [CEREAL]: pkg("box", "#e0a21b", "HONEY", "crunch"),
};
const jpeg = (code: string) => sharp(Buffer.from(PICS[code])).jpeg({ quality: 88 }).toBuffer();
/** A made-up package as the OS keeps it: made by the OS's own remake() (server/kitchen-pics.ts), so the shots show
 *  what a real picture becomes (its shape and ground), not this script's idea of it. */
const webp = async (code: string) => {
  const { remake } = await import("../server/kitchen-pics.ts");
  const made = await remake(await jpeg(code));
  if (!made) throw new Error(`the OS wouldn't keep the made-up picture for ${code}`);
  return made;
};
/** The pictures the OS keeps (data/kitchen-pics/<barcode>.webp, as server/kitchen-pics.ts keeps them). */
async function keep(box: Box, codes: string[]) {
  mkdirSync(join(box.dir, "data", "kitchen-pics"), { recursive: true, mode: 0o700 });
  for (const c of codes) writeFileSync(join(box.dir, "data", "kitchen-pics", `${c}.webp`), await webp(c), { mode: 0o600 });
}

// ---- the phone stand-in ----
/** A plain stand-in for the app: each block as a box, a row's picture on its left, a form as a card on top. */
function draw(page: PageDoc, pic: (f: FileRef | undefined) => string) {
  const btn = (a: any) => `<span class="b ${a.look ?? ""}">${esc(a.label)}${a.ask ? " …" : ""}</span>`;
  const blocks = page.blocks.map((b: any) => {
    if (b.kind === "section") return `<h3>${esc(b.label)}${b.count ? ` <small>${esc(b.count)}</small>` : ""}</h3>`;
    if (b.kind === "row") return `<div class="row ${b.tone ?? ""}">${b.lead && "picture" in b.lead ? `<img class="lead" src="${pic(b.lead.picture)}">` : ""}<div class="t"><b>${esc(b.title)}</b>${b.sub ? `<p>${esc(b.sub)}</p>` : ""}</div>${b.value ? `<em>${esc(b.value)}</em>` : ""}</div>`;
    if (b.kind === "card") return `<div class="card"><small>${esc(b.label)}</small><b>${esc(b.title)}</b>${b.body ? `<p>${esc(b.body)}</p>` : ""}<div>${(b.actions ?? []).map(btn).join("")}</div></div>`;
    if (b.kind === "buttons") return `<div class="btns">${b.actions.map(btn).join("")}</div>`;
    if (b.kind === "text") return `<p class="txt">${esc(b.text)}</p>`;
    if (b.kind === "scan") return `<div class="scan">${esc(b.label)}</div>`;
    if (b.kind === "pictures") return `<div class="pics">${b.items.map((x: any) => `<img src="${pic(x.file)}">`).join("")}</div>`;
    if (b.kind === "fields") return `<dl>${b.items.map((x: any) => `<dt>${esc(x.label)}</dt><dd>${esc(x.value)}</dd>`).join("")}</dl>`;
    return "";
  }).join("");
  const f: any = page.form;
  const form = f ? `<div class="form"><small>Over the camera</small><div class="fhead">${f.picture ? `<img src="${pic(f.picture)}">` : ""}<div><b>${esc(f.title)}</b><p>${esc(f.note)}</p></div></div>${f.fields.map((x: any) => `<label>${esc(x.label)}<span>${x.kind === "choice" ? x.options.map((o: any) => `<i class="${o.value === x.value ? "on" : ""}">${esc(o.label)}</i>`).join("") : x.kind === "count" ? `− ${x.value} +` : esc(x.value ?? x.guess ?? x.hint ?? "")}</span></label>`).join("")}<div class="btns"><span class="b yellow">${esc(f.confirm)}</span><span class="b">${esc(f.skip)}</span></div></div>` : "";
  return `<!doctype html><meta charset="utf-8"><style>
body{font:15px system-ui;margin:0;background:#111;color:#eee}header{padding:14px 16px;background:#1c1c1c}header b{font-size:20px}header p{margin:2px 0 0;color:#aaa;font-size:13px}
.say{margin:8px 12px;padding:8px 10px;background:#2a3b2a;border-radius:8px;font-size:13px}h3{margin:14px 16px 4px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#f2c200}h3 small{color:#aaa;float:right}
.row{display:flex;gap:12px;align-items:center;padding:10px 16px;border-top:1px solid #262626;min-height:44px}.row .t{flex:1}.row p{margin:2px 0 0;color:#aaa;font-size:12.5px}.row em{color:#ccc;font-style:normal}.row.alert b{color:#ff6b5e}
.lead{width:44px;height:44px;object-fit:cover;border-radius:8px;background:#222}
.card{margin:8px 12px;padding:12px;background:#1d1d1d;border-radius:10px}.card small{color:#aaa;display:block}.card p{color:#bbb;font-size:13px}
.btns{display:flex;flex-wrap:wrap;gap:6px;margin:8px 12px}.b{padding:7px 10px;border-radius:8px;background:#2b2b2b;font-size:13px}.b.yellow{background:#f2c200;color:#111}.b.red{color:#ff6b5e}
.txt{margin:6px 16px;color:#aaa;font-size:13px}.scan{margin:8px 12px;padding:10px;border:1px dashed #f2c200;border-radius:10px;color:#f2c200}dl{margin:8px 16px}dt{color:#aaa;font-size:12px}dd{margin:0 0 6px}
.pics{display:flex;gap:8px;margin:10px 16px}.pics img{width:140px;height:140px;object-fit:cover;border-radius:10px}
.form{position:fixed;left:10px;right:10px;top:70px;padding:14px;background:#262626;border:2px solid #f2c200;border-radius:14px}.fhead{display:flex;gap:12px;align-items:center}.fhead img{width:72px;height:72px;object-fit:cover;border-radius:10px}.fhead p{margin:2px 0 0;color:#bbb;font-size:13px}.form label{display:block;margin:8px 0;font-size:13px;color:#ccc}.form label span{display:flex;gap:4px;flex-wrap:wrap;margin-top:4px;color:#eee}.form i{font-style:normal;padding:4px 7px;background:#333;border-radius:6px}.form i.on{background:#f2c200;color:#111}
.stand{position:fixed;bottom:0;left:0;right:0;padding:4px 8px;background:#300;color:#fbb;font-size:11px}
</style><header><b>${esc(page.title)}</b>${page.sub ? `<p>${esc(page.sub)}</p>` : ""}</header>${page.say ? `<div class="say">${esc(page.say)}</div>` : ""}${blocks}${form}<div class="stand">Drawn by a stand-in from what the OS sends, not by the app</div>`;
}
/** Every picture a page offers, opened as the phone opens it, as data the stand-in can draw. */
async function pictures(os: Phone, page: PageDoc) {
  const refs: FileRef[] = [];
  for (const b of page.blocks as any[]) {
    if (b.kind === "row" && b.lead && "picture" in b.lead) refs.push(b.lead.picture);
    if (b.kind === "pictures") for (const x of b.items) refs.push(x.file);
  }
  if ((page.form as any)?.picture) refs.push((page.form as any).picture);
  const got = new Map<string, string>();
  for (const f of refs) {
    const r = await os.open(f);
    if (!r.ok) continue;
    const bytes = await os.pull((r.r.view as { transfer: string }).transfer);
    got.set(f.ref, `data:image/webp;base64,${bytes.toString("base64")}`);
  }
  return (f: FileRef | undefined) => (f && got.get(f.ref)) || "";
}
async function shotHtml(file: string, html: string, size = PHONE) {
  const page = await chrome.newPage(size, { scale: 2, mobile: true });
  await page.goto(`data:text/html;base64,${Buffer.from(html).toString("base64")}`);
  await pause(300);
  writeFileSync(join(out, file), await page.shot());
  await page.close();
}

// a fake Open Food Facts on this machine (only for the add form's looked-up name and picture)
const fake = createServer(async (req, res) => {
  const code = /\/product\/(\d+)\.json/.exec(req.url ?? "")?.[1];
  if (code) {
    const name = LOOKED[code];
    res.writeHead(name ? 200 : 404, { "content-type": "application/json" });
    res.end(name ? JSON.stringify({ status: 1, product: { product_name: name, image_front_url: `${origin}/images/products/501/234/567/8900/front_en.1.400.jpg` } }) : "");
    return;
  }
  if (req.url === "/images/products/501/234/567/8900/front_en.1.400.jpg") { res.writeHead(200, { "content-type": "image/jpeg" }); res.end(await jpeg(CEREAL)); return; }
  res.writeHead(404); res.end();
});
await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${(fake.address() as { port: number }).port}`;

try {
  // ---- the phone pages (a throwaway OS with the made-up kitchen, its pictures, and a paired test phone) ----
  const withPics = { ...demo, async seed(box: Box) { await demo.seed!(box); await keep(box, [MILK, PASTA, OATS, BUTTER]); } };
  const os = await phone(withPics);
  try {
    const B9 = ["scan"], NEXT = ["scan", "details", "slide"];
    for (const code of [OATS, "0074312345678"]) await os.page("kitchen", { path: "house/pantry", can: B9, act: { id: "scan", text: code } });
    const shoot = async (file: string, page: PageDoc) => shotHtml(file, draw(page, await pictures(os, page)));
    await shoot("phone-house-rows-fridge.png", await os.page("kitchen", { path: "house/fridge", can: B9 }));
    await shoot("phone-house-rows-pantry.png", await os.page("kitchen", { path: "house/pantry", can: B9 }));
    await shoot("phone-house-page.png", await os.page("kitchen", { path: "house", can: B9 }));
    await shoot("phone-waiting-pile.png", await os.page("kitchen", { path: "house/waiting", can: B9 }));
    const fridge = await os.page("kitchen", { path: "house/fridge", can: B9 });
    const milk = (fridge.blocks as any[]).find((b) => b.kind === "row" && b.title === "Whole milk");
    await shoot("phone-one-thing.png", await os.page("kitchen", { path: `house/item/${milk.id.split("|")[1]}`, can: B9 }));
    await shoot("phone-details-card-known.png", await os.page("kitchen", { path: "house/fridge", can: NEXT, act: { id: "scan", text: MILK } }));
    await shoot("phone-details-card-pantry.png", await os.page("kitchen", { path: "house/pantry", can: NEXT, act: { id: "scan", text: PASTA } }));
    // the form for a barcode still waiting for a name, with its picture (fix 1, Neon N10): the oats, scanned again
    await shoot("phone-waiting-form.png", await os.page("kitchen", { path: "house/pantry", can: NEXT, act: { id: "scan", text: OATS } }));
  } finally { await os.stop(); }

  // ---- the OS's own screen ----
  const box = await sandbox();
  configure(box, (c) => { demo.config!(c, box); c.instance = { product: "Sample OS", owner: "Nadia", pronoun: "she" }; });
  await demo.seed!(box);
  await keep(box, [MILK, PASTA, OATS, BUTTER]);
  const srv = await start(box, { BWOS_DIST: dist, ...(demo.env!(box) as NodeJS.ProcessEnv), BWOS_KITCHEN_LOOKUP_URL: origin, BWOS_KITCHEN_PIC_WAIT_MS: "4000" });
  try {
    const doIt = (a: unknown) => call(box.base, "/os/api/family/kitchen/do", a);
    await doIt({ kind: "house.add", name: "Peanut butter", code: BUTTER, place: "pantry", how: "level", level: "half" });
    await doIt({ kind: "scan", code: OATS, park: true, place: "pantry" });
    await doIt({ kind: "settings", settings: { lookup: true } });
    for (const [file, size] of [["os-desktop", DESK], ["os-phone-width", { width: 390, height: 1700 }]] as const) {
      for (const [mode, theme] of [["house", "dark"], ["house", "light"], ["add-form", "dark"], ["add-form", "light"]] as const) {
        const page = await chrome.newPage(size, size.width < 700 ? { scale: 2, mobile: true } : {});
        await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
        await page.goto(`${box.base}/os/api/health`);
        await page.eval(`localStorage.setItem("bwos.prefs.v1", JSON.stringify({ theme: ${JSON.stringify(theme)} }))`);
        await page.goto(`${box.base}/?family=kitchen`);
        await page.waitFor(`document.querySelector("#kit-house")`, "the house", 20_000);
        await page.eval(`document.querySelectorAll(".kit-place-head[aria-expanded='false']").forEach((b) => b.click())`);
        if (mode === "add-form") {
          // (the barcode box, as a handheld scanner types it: a barcode the house hasn't seen, which the lookup knows)
          await page.eval(`(() => { const i = document.querySelector(".kit-scan input"); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(i, ${JSON.stringify(CEREAL)}); i.dispatchEvent(new Event("input", { bubbles: true })); i.form.requestSubmit(); })()`);
          await page.waitFor(`document.querySelector(".kit-add .kit-pic-big")?.complete`, "the add form's picture", 20_000);
        }
        await pause(800);
        await page.eval(`document.querySelectorAll(".nb-banner").forEach((b) => b.remove())`);
        // (the page scrolls inside the OS's own frame, not the window: bring the part being looked at to the top)
        await page.eval(`document.querySelector(${JSON.stringify(mode === "add-form" ? ".kit-add" : "#kit-house")}).scrollIntoView({ block: "start" })`);
        await pause(300);
        writeFileSync(join(out, `${file}-${mode}${theme === "light" ? "-light" : ""}.png`), await page.shot());
        await page.close();
      }
    }
  } finally { await stop(srv); rmSync(box.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  console.log(out);
} finally {
  await chrome.close();
  fake.close();
  rmSync(dist, { recursive: true, force: true });
}
