// Screenshots of Kitchen round three with made-up data (test/phone-pages/kitchen.ts): the OS's own In the house at
// desktop and phone width (two scans waiting from the same minute, told apart by the number under their barcodes; Pick
// several with three ticked and the one action bar; a batch's one Undo), and the phone pages a paired phone is sent
// (the hold menu, Pick several, the waiting pile, the form after a scan for an app that says "details"). The phone
// pages are drawn here by a plain stand-in for the app from the JSON the OS sends, so the words and the order can be
// looked at; the app draws them in its own look.
//   CHROME_PATH=<a Chrome> [CHROME_NO_SANDBOX=1] node scripts/kitchen-shots-round3.ts [out folder]
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { configure, sandbox, start, stop, TOKEN } from "../test/helpers.ts";
import { findChrome, launch } from "../test/cdp.ts";
import { phone } from "../test/phone-pages/demo.ts";
import { demo } from "../test/phone-pages/kitchen.ts";
import type { PageDoc } from "../server/app-line/protocol/messages.ts";

const REPO = resolve(import.meta.dirname, "..");
const out = resolve(process.argv[2] ?? mkdtempSync(join(tmpdir(), "kitchen-r3-shots-")));
mkdirSync(out, { recursive: true });
const found = findChrome();
if (!("bin" in found)) throw new Error(found.why);
const dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
const { build } = await import("vite");
await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true } });
const chrome = await launch(found.bin, process.env.CHROME_NO_SANDBOX ? ["--no-sandbox"] : []);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PHONE = { width: 390, height: 1500 }, DESK = { width: 1440, height: 2600 };
const call = async (base: string, path: string, body?: unknown) => {
  const r = await fetch(base + path, { method: body === undefined ? "GET" : "POST", headers: { cookie: `bwos=${TOKEN}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return r.json();
};

/** A plain stand-in for the app: each block as a box, a row's hold menu listed under it, a form as a card on top. */
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
function draw(page: PageDoc, menuFor?: string) {
  const btn = (a: any) => `<span class="b ${a.look ?? ""}">${esc(a.label)}${a.ask ? " …" : ""}</span>`;
  const blocks = page.blocks.map((b: any) => {
    if (b.kind === "section") return `<h3>${esc(b.label)}${b.count ? ` <small>${esc(b.count)}</small>` : ""}</h3>`;
    if (b.kind === "row") return `<div class="row ${b.tone ?? ""}">${b.lead && "check" in b.lead ? `<i class="tick ${b.lead.check ? "on" : ""}"></i>` : ""}<div class="t"><b>${esc(b.title)}</b>${b.sub ? `<p>${esc(b.sub)}</p>` : ""}</div>${b.value ? `<em>${esc(b.value)}</em>` : ""}${b.slide ? `<span class="slide">slide: ${esc(b.actions.find((a: any) => a.id === b.slide)?.label)}</span>` : ""}</div>`
      + (menuFor && b.title === menuFor && b.actions ? `<div class="menu"><small>Press and hold</small>${b.actions.map((a: any) => `<div>${esc(a.label)}</div>`).join("")}</div>` : "");
    if (b.kind === "card") return `<div class="card"><small>${esc(b.label)}</small><b>${esc(b.title)}</b>${b.body ? `<p>${esc(b.body)}</p>` : ""}<div>${(b.actions ?? []).map(btn).join("")}</div></div>`;
    if (b.kind === "buttons") return `<div class="btns">${b.actions.map(btn).join("")}</div>`;
    if (b.kind === "text") return `<p class="txt">${esc(b.text)}</p>`;
    if (b.kind === "scan") return `<div class="scan">${esc(b.label)}</div>`;
    if (b.kind === "fields") return `<dl>${b.items.map((x: any) => `<dt>${esc(x.label)}</dt><dd>${esc(x.value)}</dd>`).join("")}</dl>`;
    return "";
  }).join("");
  const f: any = page.form;
  const form = f ? `<div class="form"><small>Over the camera</small><b>${esc(f.title)}</b><p>${esc(f.note)}</p>${f.fields.map((x: any) => `<label>${esc(x.label)}${x.show ? ` <small>(shown only for the choice above that matches)</small>` : ""}<span>${x.kind === "choice" ? x.options.map((o: any) => `<i class="${o.value === x.value ? "on" : ""}">${esc(o.label)}</i>`).join("") : x.kind === "count" ? `− ${x.value} +` : esc(x.value ?? x.guess ?? x.hint ?? "")}</span></label>`).join("")}<div class="btns"><span class="b yellow">${esc(f.confirm)}</span><span class="b">${esc(f.skip)}</span></div></div>` : "";
  return `<!doctype html><meta charset="utf-8"><style>
body{font:15px system-ui;margin:0;background:#111;color:#eee}header{padding:14px 16px;background:#1c1c1c}header b{font-size:20px}header p{margin:2px 0 0;color:#aaa;font-size:13px}
.say{margin:8px 12px;padding:8px 10px;background:#2a3b2a;border-radius:8px;font-size:13px}h3{margin:14px 16px 4px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#f2c200}h3 small{color:#aaa;float:right}
.row{display:flex;gap:10px;align-items:center;padding:10px 16px;border-top:1px solid #262626}.row .t{flex:1}.row p{margin:2px 0 0;color:#aaa;font-size:12.5px}.row em{color:#ccc;font-style:normal}.row.alert b{color:#ff6b5e}
.tick{width:20px;height:20px;border:2px solid #777;border-radius:4px}.tick.on{background:#f2c200;border-color:#f2c200}.slide{font-size:11px;color:#ff6b5e}
.menu{margin:0 16px 8px 40px;background:#222;border-radius:10px;padding:6px 12px}.menu div{padding:6px 0;border-top:1px solid #333}.menu small{color:#aaa}
.card{margin:8px 12px;padding:12px;background:#1d1d1d;border-radius:10px}.card small{color:#aaa;display:block}.card p{color:#bbb;font-size:13px}
.btns{display:flex;flex-wrap:wrap;gap:6px;margin:8px 12px}.b{padding:7px 10px;border-radius:8px;background:#2b2b2b;font-size:13px}.b.yellow{background:#f2c200;color:#111}.b.red{color:#ff6b5e}
.txt{margin:6px 16px;color:#aaa;font-size:13px}.scan{margin:8px 12px;padding:10px;border:1px dashed #f2c200;border-radius:10px;color:#f2c200}dl{margin:8px 16px}dt{color:#aaa;font-size:12px}dd{margin:0 0 6px}
.form{position:fixed;left:10px;right:10px;top:70px;padding:14px;background:#262626;border:2px solid #f2c200;border-radius:14px}.form label{display:block;margin:8px 0;font-size:13px;color:#ccc}.form label span{display:flex;gap:4px;flex-wrap:wrap;margin-top:4px;color:#eee}.form i{font-style:normal;padding:4px 7px;background:#333;border-radius:6px}.form i.on{background:#f2c200;color:#111}
.stand{position:fixed;bottom:0;left:0;right:0;padding:4px 8px;background:#300;color:#fbb;font-size:11px}
</style><header><b>${esc(page.title)}</b>${page.sub ? `<p>${esc(page.sub)}</p>` : ""}</header>${page.say ? `<div class="say">${esc(page.say)}</div>` : ""}${blocks}${form}<div class="stand">Drawn by a stand-in from what the OS sends, not by the app</div>`;
}
async function shotHtml(file: string, html: string, size = PHONE) {
  const page = await chrome.newPage(size, { scale: 2, mobile: true });
  await page.goto(`data:text/html;base64,${Buffer.from(html).toString("base64")}`);
  await pause(300);
  writeFileSync(join(out, file), await page.shot());
  await page.close();
}

try {
  // ---- the phone pages (a throwaway OS with the made-up kitchen and a paired test phone) ----
  const os = await phone(demo);
  try {
    const B9 = ["scan"], NEXT = ["scan", "details", "slide"];
    // two scans in the same minute the house doesn't know, and a looked-up one
    for (const code of ["4006381333931", "0041196910759"]) await os.page("kitchen", { path: "house/fridge", can: B9, act: { id: "scan", text: code } });
    const pantry = await os.page("kitchen", { path: "house/pantry", can: B9 });
    await shotHtml("phone-place-hold-menu.png", draw(pantry, "Kidney beans"));
    await shotHtml("phone-house-waiting.png", draw(await os.page("kitchen", { path: "house", can: B9 })));
    let pick = await os.page("kitchen", { path: "house/fridge/pick", can: B9 });
    for (const name of ["Lettuce", "Broccoli", "Ketchup"]) {
      const r = pick.blocks.find((b: any) => b.kind === "row" && b.title === name) as any;
      pick = await os.page("kitchen", { path: "house/fridge/pick", act: { id: "choose", row: r.id, on: true } });
    }
    await shotHtml("phone-pick-several.png", draw(pick));
    await shotHtml("phone-waiting-pile.png", draw(await os.page("kitchen", { path: "house/waiting", can: B9 })));
    await shotHtml("phone-next-build-scan-form.png", draw(await os.page("kitchen", { path: "house/pantry", can: NEXT, act: { id: "scan", text: "0074312345678" } })));
    await shotHtml("phone-next-build-known-form.png", draw(await os.page("kitchen", { path: "house/fridge", can: NEXT, act: { id: "scan", text: "0012345678905" } })));
    await shotHtml("phone-next-build-slide.png", draw(await os.page("kitchen", { path: "house/fridge", can: NEXT })));
  } finally { await os.stop(); }

  // ---- the OS's own screen ----
  const box = await sandbox();
  configure(box, (c) => { demo.config!(c, box); c.instance = { product: "Sample OS", owner: "Nadia", pronoun: "she" }; });
  await demo.seed!(box);
  const srv = await start(box, { BWOS_DIST: dist, ...(demo.env!(box) as NodeJS.ProcessEnv) });
  try {
    const doIt = (a: unknown) => call(box.base, "/os/api/family/kitchen/do", a);
    for (const code of ["4006381333931", "0041196910759"]) await doIt({ kind: "scan", code, park: true, place: "fridge" });
    const v = await call(box.base, "/os/api/family/kitchen");
    const pick = ["Tortillas", "Bell peppers"].map((n) => v.house.find((h: any) => h.name === n));
    await doIt({ kind: "house.batch", do: "used", items: pick.map((h: any) => ({ id: h.id, rev: h.rev })) });
    for (const [file, size] of [["os-desktop", DESK], ["os-phone-width", { width: 390, height: 5200 }]] as const) {
      for (const [mode, theme] of [["house", "dark"], ["picking", "dark"], ["house", "light"], ["picking", "light"]] as const) {
        const page = await chrome.newPage(size, size.width < 700 ? { scale: 2, mobile: true } : {});
        await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
        // (the theme this browser picked, set before the OS's own page loads)
        await page.goto(`${box.base}/os/api/health`);
        await page.eval(`localStorage.setItem("bwos.prefs.v1", JSON.stringify({ theme: ${JSON.stringify(theme)} }))`);
        await page.goto(`${box.base}/?family=kitchen`);
        await page.waitFor(`document.querySelector("#kit-house")`, "the house", 20_000);
        // (on a phone the places start folded: open them)
        await page.eval(`document.querySelectorAll(".kit-place-head[aria-expanded='false']").forEach((b) => b.click())`);
        if (mode === "picking") {
          await page.eval(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Pick several")?.click()`);
          await pause(300);
          await page.eval(`[...document.querySelectorAll("input.kit-pick")].slice(0, 3).forEach((b) => b.click())`);
        }
        await pause(700);
        await page.eval(`document.querySelectorAll(".nb-banner").forEach((b) => b.remove()); document.querySelector("#kit-house").scrollIntoView()`);
        await page.eval(`(() => { const r = document.querySelector("#kit-house").getBoundingClientRect(); window.scrollTo(0, window.scrollY + r.top - 8); })()`);
        await pause(300);
        writeFileSync(join(out, `${file}-${mode}${theme === "light" ? "-light" : ""}.png`), await page.shot());
        await page.close();
      }
    }
  } finally { await stop(srv); rmSync(box.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  console.log(out);
} finally {
  await chrome.close();
  rmSync(dist, { recursive: true, force: true });
}
