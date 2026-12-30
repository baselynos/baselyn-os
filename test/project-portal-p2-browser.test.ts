// Share Portal Phase 2 on screen (2026-12-11): in the OS at 1280 / 768 / 390, the Client Portal's Quotes & Invoices card
// and the pinned links' Preview in frame; the site preview with Comment mode (a real click on the page places a note),
// its notes list and the 3D Showcase. On the share link at 1280 and 390, in the dark and the light: the project page
// locked (no quote, no pin) and open (the billing card with its QR codes, the pinned notes and their voice notes); the
// review page flat, in Comment mode with a note placed and the composer open, the voice recorder's states (Chrome's fake
// microphone), and the 3D Showcase (Comment mode flattens it). Nothing slides sideways, phone controls are 44 tall, and
// nothing on screen is a path, a hash or a raw error.
// BWOS_REQUIRE_CHROME=1 makes a missing Chrome a failure; BWOS_SHOTS=<folder> saves pictures.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import sharp from "sharp";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { smallTargets } from "./portal-targets.ts";
import { qrSvg } from "../src/lib/qr-svg.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const SHOTS = process.env.BWOS_SHOTS;
const CODE_TALK = /ENOENT|EACCES|errno|\/var\/|\/tmp\/|\/private\/|\/home\/|[0-9a-f]{20}|Error:|HTTP \d{3}|SHA-?256|undefined|\bnull\b|\[object|sites\.localhost|Shared\/Inbox\//;
const PIN = "harbor-4821";
const LIVE = "shop.harbor-live.test";
const P = "/os/api/projects/harbor";

let dist = "", chrome: Browser | null = null, box: Box, srv: ChildProcess, os = "", token = "", target = "site:harbor-menu";
// the home Whisper, made up: the first voice note finds it busy (its words never come), the rest get words
let whisper: Server | null = null, heard = 0;

/** A second of quiet as a WAV file: a voice note the browser can really play. */
function wav(seconds = 1) {
  const rate = 8000, data = Buffer.alloc(rate * seconds * 2), head = Buffer.alloc(44);
  head.write("RIFF", 0); head.writeUInt32LE(36 + data.length, 4); head.write("WAVE", 8); head.write("fmt ", 12);
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write("data", 36); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-p2-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  chrome = await launch((found as { bin: string }).bin, ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"]);
  whisper = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      heard++;
      if (heard === 1) { res.writeHead(409, { "content-type": "application/json" }); return void res.end(JSON.stringify({ busy: true })); }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ success: true, text: "Can the order button be green like the header?" }));
    });
  });
  await new Promise<void>((r) => whisper!.listen(0, "127.0.0.1", () => r()));
  box = await sandbox();
  os = `http://localhost:${box.port}`;
  // a Document Studio page whose Venmo and Zelle art are real QR codes (made here for the test, as the owner's page has them)
  const art = async (url: string) => (await sharp(Buffer.from(qrSvg(url, "QR"))).resize(220, 220, { kernel: "nearest" }).png().toBuffer()).toString("base64");
  const studio = readFileSync(join(REPO, "test/fixtures/document-studio-test.html"), "utf8")
    .replace(/venmo:\{\s*img:'data:image\/png;base64,[^']+'/, `venmo:{\n      img:'data:image/png;base64,${await art("https://venmo.example/harbor-bakery")}'`)
    .replace(/zelle:\{\s*img:'data:image\/png;base64,[^']+'/, `zelle:{\n      img:'data:image/png;base64,${await art("https://zelle.example/harbor-bakery")}'`);
  writeFileSync(join(box.dir, "studio.html"), studio);

  const harbor = join(box.dir, "Projects", "Harbor"), one = join(harbor, "Web", "harbor-menu");
  for (const dir of [join(one, "assets"), join(harbor, "Shared")]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(harbor, "project.json"), JSON.stringify({ name: "Harbor Bakery", notes: "The new menu site and online orders." }));
  writeFileSync(join(one, "index.html"), `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Harbor Menu</title><link rel="stylesheet" href="/assets/site.css"></head>
<body><header><strong>Harbor Menu</strong><nav><a href="/">Menu</a> <a href="/">Order</a> <a href="/">Visit</a></nav></header><main><h1>Fresh bread, every morning</h1><p>Order by 8 PM for pickup the next day.</p>
<div class="grid"><div class="card">Sourdough<br><b>$9</b></div><div class="card">Rye<br><b>$8</b></div><div class="card">Brioche<br><b>$11</b></div></div><p class="foot">Open Tue–Sun, 7 AM to 3 PM · (555) 010-0199</p></main></body></html>`);
  writeFileSync(join(one, "assets", "site.css"), "body{margin:0;font:16px/1.5 system-ui,sans-serif;background:#f3fbf4;color:#12331b}header{display:flex;justify-content:space-between;gap:12px;padding:16px 20px;background:#1f7a3a;color:#fff}header a{color:#fff;margin-left:12px}main{padding:28px 20px}h1{font-size:clamp(1.6rem,6vw,3rem);margin:0 0 12px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:12px;margin:20px 0}.card{background:#fff;border:1px solid #cfe3d4;border-radius:12px;padding:18px}.foot{color:#45614c}");
  configure(box, (c) => {
    c.projects = { roots: [{ path: join(box.dir, "Projects"), kind: "client" }], siteAddresses: { [`localhost:${box.port}`]: `*.sites.localhost:${box.port}` } };
    c.finance = { ...c.finance, documentStudio: join(box.dir, "studio.html") };
  });
  srv = await start(box, { BWOS_DIST: dist, BWOS_TEST_PUBLIC_HOSTS: LIVE, BWOS_WHISPER_URL: `http://127.0.0.1:${(whisper.address() as { port: number }).port}` });
  // asked on the name sites are set up for (the share address a test run needs is the one the owner opened the OS on)
  const owner = client({ ...box, base: os });
  const ok = (r: { status: number; data: any }) => { assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 300)); return r.data; };
  for (let i = 0; (await owner.get(P + "/collab")).status !== 200; i++) { assert.ok(i < 100, "the project"); await new Promise((r) => setTimeout(r, 100)); }

  // a pinned live site the owner previews in a frame, the share link with a PIN, and the site open for testing
  const live = ok(await owner.post(P + "/links", { title: "Online order page", url: `https://${LIVE}/order`, kind: "preview" }));
  ok(await owner.patch(`${P}/links/${live.id}`, { preview: true }));
  ok(await owner.post(P + "/links", { title: "Menu photos folder", url: "https://photos.example/harbor-menu" }));
  token = ok(await owner.put(P + "/share", { enabled: true, pin: PIN, collaboratorEnabled: true, showFiles: true, showLinks: true, showBilling: true })).token;
  // a new link starts with Billing off whatever the form says; turning it on is its own yes (R-C; Finance has no lock here)
  ok(await owner.put(P + "/share", { enabled: true, showFiles: true, showLinks: true, showBilling: true }));
  ok(await owner.put(P + "/sites/run", { folder: "harbor-menu", hours: 72 }));

  // Finance: an invoice sent and open, a quote accepted, a draft (never shown). Finance opens the first time it's used.
  const first = ok(await owner.get(P + "/billing"));
  const db = new DatabaseSync(join(box.dir, "finance.sqlite")), at = new Date().toISOString();
  const doc = (items: { desc: string; qty: number; rate: number }[], extra = {}) => JSON.stringify({ client: "Harbor Bakery", clientDetail: "", date: "2026-12-01", items, taxRate: 7.75, terms: "Due in 30 days", notes: "", showQr: true, ...extra });
  const row = (table: string, id: string, number: string, status: string, until: string, data: string) => {
    if (table === "business_invoices") db.prepare("insert into business_invoices (id, client_name, invoice_number, amount, status, issued_date, due_date, notes, created_at, updated_at) values (?,?,?,?,?,?,?,?,?,?)").run(id, "Harbor Bakery", number, "0", status, "2026-12-01", until, "ledger only", at, at);
    else db.prepare("insert into bwos_quotes (id, quote_number, client_name, amount, status, issued_date, valid_until, notes, created_at, updated_at) values (?,?,?,?,?,?,?,?,?,?)").run(id, number, "Harbor Bakery", "0", status, "2026-11-20", until, "ledger only", at, at);
    db.prepare("insert into bwos_document_data (ref_id, kind, data, revision, updated_at) values (?,?,?,?,?)").run(id, table === "business_invoices" ? "invoice" : "quote", data, 1, at);
  };
  row("business_invoices", "inv_menu", "BW-INV-2026-051", "sent", "2099-01-10", doc([{ desc: "Menu site build", qty: 1, rate: 1800 }, { desc: "Online order setup", qty: 1, rate: 650 }, { desc: "Photo edits", qty: 6, rate: 35 }], { due: "2099-01-10", payUrl: "https://square.link/u/harbor-menu" }));
  row("bwos_quotes", "qt_menu", "BW-Q-2026-019", "accepted", "2026-12-20", doc([{ desc: "Menu site, three pages", qty: 1, rate: 1800 }, { desc: "Online orders", qty: 1, rate: 650 }], { valid: "2026-12-20" }));
  row("business_invoices", "inv_draft", "BW-INV-2026-052", "draft", "2099-02-01", doc([{ desc: "Next phase", qty: 1, rate: 900 }]));
  // one left in Finance, not attached: the card's attach control is there to use (C5)
  row("bwos_quotes", "qt_later", "BW-Q-2026-020", "sent", "2099-03-01", doc([{ desc: "Catering page", qty: 1, rate: 400 }], { valid: "2099-03-01" }));
  db.close();
  ok(await owner.put(P + "/billing", { docs: [{ kind: "invoice", id: "inv_menu" }, { kind: "quote", id: "qt_menu" }, { kind: "invoice", id: "inv_draft" }], revision: first.revision }));

  // pins the client left before (one with a voice note), and one of the owner's own
  const dana = await signIn();
  for (const [viewport, x, y, body] of [["desktop", "18", "12", "Make the logo bigger in the header."], ["desktop", "64", "58", "Brioche should be $12 now."], ["phone", "50", "30", "The menu wraps oddly here on my phone."]] as const) {
    const r = await fetch(`${os}/share/p/${token}/pins`, { method: "POST", headers: { cookie: dana, "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" }, body: new URLSearchParams({ target, viewport, x, y, body }).toString() });
    assert.equal(r.status, 200, await r.text());
  }
  // two voice notes: the first's words never come (Whisper was busy), the second's do
  for (const [x, y] of [["40", "82"], ["90", "88"]]) {
    const voice = new FormData();
    for (const [k, v] of Object.entries({ target, viewport: "desktop", x, y, body: "" })) voice.append(k, v);
    voice.append("file", new Blob([wav(3)]), "voice.wav");
    const v = await fetch(`${os}/share/p/${token}/pins`, { method: "POST", headers: { cookie: dana, "sec-fetch-site": "same-origin" }, body: voice });
    assert.equal(v.status, 200, await v.text());
  }
  for (let i = 0; heard < 2; i++) { assert.ok(i < 200, "Whisper heard both"); await new Promise((r) => setTimeout(r, 50)); }
  ok(await owner.post(P + "/pins", { target, viewport: "desktop", x: 82, y: 30, body: "Swap this photo for the new storefront one.", task: true }));
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  await chrome?.close().catch(() => {});
  if (srv) await stop(srv).catch(() => {});
  if (box) rmSync(box.dir, { recursive: true, force: true });
  whisper?.close();
  if (dist) rmSync(dist, { recursive: true, force: true });
});

async function signIn(name = "Dana Reyes") {
  const r = await fetch(`${os}/share/p/${token}/sign-in`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" }, body: new URLSearchParams({ name, pin: PIN }).toString() });
  assert.equal(r.status, 303);
  return (r.headers.get("set-cookie") ?? "").split(";")[0];
}
const shot = async (page: Page, name: string, size?: { width: number; height: number }, mobile = false, tall?: number) => {
  if (!SHOTS) return;
  await page.front();
  if (tall && size) await page.resize({ width: size.width, height: tall }, { mobile });
  await page.settle();
  writeFileSync(join(SHOTS, `${name}.png`), await page.shot());
  if (tall && size) await page.resize(size, { mobile });
};
/** A picture of the whole page, top to bottom (the share pages scroll the window). */
const full = async (page: Page, name: string, size: { width: number; height: number }, mobile = false) => {
  if (!SHOTS) return;
  await page.settle();
  const tall = await page.eval<number>(`Math.max(document.documentElement.scrollHeight, document.body.scrollHeight)`);
  await shot(page, name, size, mobile, Math.max(size.height, Math.min(tall, 16_000)));
};
const noSideways = async (page: Page, where: string) =>
  assert.ok(await page.eval<number>(`document.documentElement.scrollWidth - innerWidth`) <= 0, `${where}: no sideways scroll`);
const contrast = (page: Page, selector: string) => page.eval<{ what: string; ratio: number }[]>(`(() => {
  const rgb = (c) => (c.match(/[0-9.]+/g) || []).slice(0, 3).map(Number);
  const lum = (c) => { const [r, g, b] = rgb(c).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const painted = (el) => { for (let e = el; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; const a = (c.match(/[0-9.]+/g) || [])[3]; if (c !== "transparent" && (a === undefined || Number(a) > 0.5)) return c; } return "rgb(255, 255, 255)"; };
  return [...document.querySelectorAll(${JSON.stringify(selector)})].filter((el) => el.getClientRects().length).map((el) => {
    const [hi, lo] = [lum(getComputedStyle(el).color), lum(painted(el))].sort((a, b) => b - a);
    return { what: el.className + " " + el.textContent.trim().slice(0, 30), ratio: Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100 };
  });
})()`);

// ── In the OS ─────────────────────────────────────────────
/** Open one of the page's folded rows ("Links", "Waiting on the Client"); which are open is kept in the browser. */
const unfold = async (page: Page, label: string) => {
  const head = `[...document.querySelectorAll(".pj-fold-head > button")].find((b) => b.querySelector(".fold-label").textContent.trim() === ${JSON.stringify(label)})`;
  await page.waitFor(head, `the ${label} row`, 15_000);
  if (await page.eval<string>(`${head}.getAttribute("aria-expanded")`) === "false") await page.click(head, label);
  await page.waitFor(`${head}.getAttribute("aria-expanded") === "true"`, `${label} open`);
};
/** Pick from a menu: its ⋯ button, then the row that starts with `words`. */
const pick = async (page: Page, menu: string, words: string) => {
  await page.click(menu, "the ⋯ menu");
  const item = `[...document.querySelectorAll('.ctx-menu [role^="menuitem"]')].find((b) => b.textContent.trim().startsWith(${JSON.stringify(words)}))`;
  await page.waitFor(item, words);
  await page.click(item, words);
};

const OS_SIZES = [
  { name: "desktop-1280", size: { width: 1280, height: 900 }, mobile: false, tall: 2200 },
  { name: "ipad-768", size: { width: 768, height: 1024 }, mobile: true, tall: 2800 },
  { name: "phone-390", size: { width: 390, height: 844 }, mobile: true, tall: 4200 },
];
for (const { name, size, mobile, tall } of OS_SIZES) {
  test(`OS ${name}: Quotes & Invoices, Preview in frame, and the site preview's pinned notes`, { skip: SKIP, timeout: 180_000 }, async () => {
    const page = await chrome!.newPage(size, { mobile });
    await page.cookie({ name: "bwos", value: TOKEN, url: os });
    if (name === "ipad-768") await page.smallIpadFit(false);
    if (mobile) await page.touchOnly();
    try {
      await page.goto(`${os}/?project=harbor`);
      await page.waitFor(`document.querySelector(".pp .pj-fold")`, "the Client Portal", 30_000);
      await page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"]').forEach((b) => b.click())`);
      await unfold(page, "Quotes & Invoices");
      await page.waitFor(`document.querySelector(".pp-billing .pp-row")`, "the Billing card", 30_000);
      const card = await page.eval<string>(`document.querySelector(".pp-billing").innerText`);
      assert.match(card, /Invoice BW-INV-2026-051 · Harbor Bakery/);
      assert.match(card, /Quote BW-Q-2026-019/);
      assert.match(card, /Not shown on the link while it’s a draft\./);
      assert.match(card, /On the share link/);
      assert.doesNotMatch(card, CODE_TALK);
      await unfold(page, "Links");
      const linkRow = `[...document.querySelectorAll("li.pc-link")].find((x) => x.textContent.includes("Online order page"))`;
      await pick(page, `${linkRow}.querySelector('[aria-label^="More for"]')`, "Details");
      await page.waitFor(`document.querySelector('.pc-links [role="switch"]')`, "the link's details");
      const links = await page.eval<string>(`document.querySelector(".pc-links").innerText`);
      assert.match(links, /Online order page[\s\S]*Preview/);
      assert.equal(await page.eval<string>(`document.querySelector('.pc-links [role="switch"][aria-label="Preview Online order page in a frame"]').getAttribute("aria-checked")`), "true");
      assert.match(links, /Preview in a frame, here and on the share link, with pinned notes/, "the switch says what it does (C6)");
      assert.match(card, /Attach a Quote or Invoice/i, "the attach control is named (C5)");
      if (name === "phone-390") assert.deepEqual(await smallTargets(page, ".pp-billing button, .pp-billing select"), [], "44 tall on a phone");
      await page.eval(`document.querySelector(".pp-billing").scrollIntoView({ block: "center" })`);
      await shot(page, `os-portal-billing-${name}`);
      await page.eval(`document.querySelector(".pc-links").scrollIntoView({ block: "start" })`);
      await shot(page, `os-links-preview-in-frame-${name}`);
      if (name === "phone-390") {
        // the row's buttons beside its title, over nothing, inside the row, each a finger's size (L6)
        const row = await page.eval<{ title: number; btns: number; right: number }>(`(() => { const li = ${linkRow};
          const t = li.querySelector(".pc-link-title").getBoundingClientRect(), b = li.querySelector(".row-acts").getBoundingClientRect(), r = li.getBoundingClientRect();
          return { title: t.right, btns: b.left, right: b.right - r.right }; })()`);
        assert.ok(row.btns >= row.title - 1, `the buttons clear of the title (${row.btns} vs ${row.title})`);
        assert.ok(row.right <= 1, "inside the row");
        assert.deepEqual(await smallTargets(page, ".pc-links button"), [], "44 tall on a phone");
      }
      // Latest after voice notes were left: none of them there (a recording lives with its note, in the OS's own store:
      // review round 2, T6)
      const list = `document.querySelector('section[aria-label="Latest files"] .shelf-list')`;
      await page.waitFor(`[...${list}?.querySelectorAll(".shelf-row .shelf-name") ?? []].some(el => el.textContent === "index.html")`, "the site's index in Latest files");
      const latest = await page.eval<string>(`(() => {
        const box = ${list};
        box.scrollIntoView({ block: "start" });
        const all = box.closest("section");
        return [all.innerText, ...[...all.querySelectorAll(".shelf-tile")].map(b => b.title)].join(" ");
      })()`);
      assert.match(latest, /index\.html\s+Web/);
      assert.doesNotMatch(latest, /Voice note|\.(weba|wav|webm)\b/i);
      await shot(page, `os-latest-after-voice-note-${name}`);
      await noSideways(page, "the project page");

      // the site preview: its notes on the page, a new one placed by a real click (wide enough for screen sizes)
      await page.click(`[...document.querySelectorAll(".ptabs button")].find((b) => b.textContent.trim().startsWith("Web"))`, "Web");
      await page.waitFor(`document.querySelector(".ps-row")`, "the site", 20_000);
      await page.click(`[...document.querySelectorAll(".ps-row button, .ps-row a.btn")].find((b) => b.textContent.trim().startsWith("Preview"))`, "Preview");
      await page.waitFor(`document.querySelector(".ps-preview iframe")`, "the preview");
      if (name !== "phone-390") {
        await page.click(`[...document.querySelectorAll(".ps-devices button")].find((b) => b.title.startsWith("Desktop"))`, "Desktop");
        await page.click(`[...document.querySelectorAll(".ps-mode")].find((b) => b.textContent.includes("Comment"))`, "Comment");
        await page.waitFor(`document.querySelectorAll(".ps-preview .pin-dot").length >= 4 && document.querySelector(".pin-layer.capturing")`, "the desktop's notes", 20_000);
        const had = await page.eval<number>(`document.querySelectorAll(".ps-preview .pin-dot").length`);
        // (the notes column opens with Comment mode: the frame is measured once it has settled at its new size)
        await page.settle(); await new Promise((r) => setTimeout(r, 300)); await page.settle();
        const box2 = await page.eval<{ x: number; y: number; w: number; h: number }>(`(() => { const r = document.querySelector(".pin-layer").getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
        // (each size places its notes clear of the ones before it: a click on a marker opens that note instead)
        const [a, b] = name === "desktop-1280" ? [[0.3, 0.45], [0.72, 0.2]] : [[0.12, 0.7], [0.88, 0.75]];
        await page.clickAt(box2.x + box2.w * a[0], box2.y + box2.h * a[1]);
        await page.waitFor(`document.querySelector(".pin-compose")`, "the composer");
        const where = await page.eval<string>(`document.querySelector(".pin-where").textContent`);
        const words = name === "desktop-1280" ? "middle left" : "bottom left";
        assert.equal(where, `Pinned at Desktop · ${words}`);
        // the composer's box looks like the OS's own (L9)
        assert.ok(await page.eval<boolean>(`document.querySelector(".pin-compose textarea").classList.contains("textarea")`));
        await page.fill(`document.querySelector(".pin-compose textarea")`, "Order by 8 PM should be bold.");
        await page.click(`document.querySelector(".pin-tick input")`, "Also add to Tasks");
        await page.click(`[...document.querySelectorAll(".pin-compose button")].find((b) => b.textContent.trim() === "Save note")`, "Save Note");
        await page.waitFor(`document.querySelectorAll(".ps-preview .pin-dot:not(.draft)").length === ${had + 1} && !document.querySelector(".pin-compose")`, "the new note", 20_000);
        const listed = await page.eval<string>(`document.querySelector(".ps-notes").innerText`);
        assert.match(listed, /Order by 8 PM should be bold\.[\s\S]*/);
        assert.ok(listed.toLowerCase().includes(`desktop · ${words}`), listed);
        assert.match(listed, /Dana Reyes\s*Client/i, "a client's name with its tag (L10)");
        assert.doesNotMatch(listed, /name typed on the share page/);
        assert.match(listed, /Voice note · 0:03/i, "a voice note's length (L3)");
        assert.match(listed, /Voice note saved\./);
        assert.match(listed, /Can the order button be green like the header\?/, "one whose words have arrived");
        // Turn is off while Comment is on (row 13)
        assert.equal(await page.eval<boolean>(`document.querySelector(".ps-turn").disabled`), true);
        assert.doesNotMatch(listed, CODE_TALK);
        // one more, left open in the composer for the picture
        await page.clickAt(box2.x + box2.w * b[0], box2.y + box2.h * b[1]);
        await page.waitFor(`document.querySelector(".pin-compose")`, "the composer again");
        await page.fill(`document.querySelector(".pin-compose textarea")`, "Add the holiday hours banner here.");
        await shot(page, `os-site-preview-composer-${name}`);
        // the recorder: Record is one start at a time, and a microphone granted after Cancel is let go (row 3)
        await page.eval(`(() => {
          window.__tracks = []; window.__starts = 0;
          const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
          navigator.mediaDevices.getUserMedia = (c) => new Promise((ok) => { window.__grant = () => real(c).then((s) => { window.__tracks.push(...s.getTracks()); ok(s); }); });
          const start = MediaRecorder.prototype.start; MediaRecorder.prototype.start = function (...a) { window.__starts++; return start.apply(this, a); };
        })()`);
        await page.click(`[...document.querySelectorAll(".pin-compose button")].find((b) => b.textContent.includes("Record voice note"))`, "Record");
        await page.waitFor(`[...document.querySelectorAll(".pin-compose button")].find((b) => b.textContent.includes("Record voice note"))?.disabled`, "Record off while asking");
        assert.equal(await page.eval<boolean>(`[...document.querySelectorAll(".pin-compose button")].find((b) => b.textContent.trim() === "Save note").disabled`), true, "Save waits (C2)");
        await page.click(`[...document.querySelectorAll(".pin-compose button")].find((b) => b.textContent.trim() === "Cancel")`, "Cancel");
        await page.eval(`window.__grant()`);
        await page.waitFor(`window.__tracks.length > 0`, "the microphone handed over");
        await new Promise((r) => setTimeout(r, 300));
        assert.deepEqual(await page.eval<string[]>(`window.__tracks.map((t) => t.readyState)`), ["ended"], "let go at once");
        assert.equal(await page.eval<number>(`window.__starts`), 0, "nothing recorded");
        // a recorder that won't start lets the microphone go (review round 2, T8)
        await page.eval(`(() => {
          window.__tracks = []; window.__grant = null;
          const real = MediaDevices.prototype.getUserMedia.bind(navigator.mediaDevices);
          navigator.mediaDevices.getUserMedia = (c) => real(c).then((s) => { window.__tracks.push(...s.getTracks()); return s; });
          MediaRecorder.prototype.start = function () { throw new Error("NotSupportedError"); };
        })()`);
        await page.clickAt(box2.x + box2.w * b[0], box2.y + box2.h * b[1]);
        await page.waitFor(`document.querySelector(".pin-compose")`, "the composer for the start failure");
        await page.click(`[...document.querySelectorAll(".pin-compose button")].find((b) => b.textContent.includes("Record voice note"))`, "Record (won't start)");
        await page.waitFor(`/can’t record here/.test(document.querySelector(".pin-compose")?.innerText ?? "")`, "the plain line");
        await page.waitFor(`window.__tracks.length > 0 && window.__tracks.every((t) => t.readyState === "ended")`, "the microphone let go");
        assert.equal(await page.eval<boolean>(`[...document.querySelectorAll(".pin-compose button")].find((b) => b.textContent.trim() === "Save note").disabled`), false, "Save is back");
        await page.click(`[...document.querySelectorAll(".pin-compose button")].find((b) => b.textContent.trim() === "Cancel")`, "Cancel");
        // the 3D Showcase: the phone in a frame, tilted; Comment mode goes off (flat only while commenting)
        await page.click(`[...document.querySelectorAll(".ps-mode")].find((b) => b.textContent.includes("3D showcase"))`, "3D Showcase");
        await page.waitFor(`document.querySelector(".ps-stage.is-3d .ps-device.showcase")`, "the showcase");
        // the camera sits in a band above the site, never over it (L8)
        assert.ok(await page.eval<boolean>(`(() => { const d = document.querySelector(".ps-device.showcase"), f = d.querySelector(".ps-frame"); return f.getBoundingClientRect().top - d.getBoundingClientRect().top >= 48; })()`));
        assert.equal(await page.eval<string | null>(`document.querySelector(".pin-layer")?.className ?? null`), null, "no pins while tilted");
        assert.equal(await page.eval<string>(`[...document.querySelectorAll(".ps-mode")].find((b) => b.textContent.includes("Comment")).getAttribute("aria-pressed")`), "false");
        const tilt = await page.eval<string>(`getComputedStyle(document.querySelector(".ps-device.showcase")).transform`);
        assert.notEqual(tilt, "none", "tilted");
        await page.click(`[...document.querySelectorAll(".ps-tilt button")].find((b) => b.textContent === "Right")`, "Right");
        if (name === "desktop-1280") await shot(page, `os-site-showcase-${name}`);
        // Comment flattens it again
        await page.click(`[...document.querySelectorAll(".ps-mode")].find((b) => b.textContent.includes("Comment"))`, "Comment");
        await page.waitFor(`!document.querySelector(".ps-stage.is-3d") && document.querySelector(".pin-layer.capturing")`, "flat for commenting");
      } else {
        // a phone: no screen sizes to pretend, so no Comment mode; the notes are there to read and play
        assert.equal(await page.eval<boolean>(`[...document.querySelectorAll(".ps-mode")].some((b) => b.textContent.includes("Comment") && b.getClientRects().length)`), false);
        await page.click(`[...document.querySelectorAll(".ps-mode")].find((b) => b.textContent.startsWith("Notes"))`, "Notes");
        await page.waitFor(`document.querySelectorAll(".pin-row").length >= 5`, "the notes list", 20_000);
        const chips = await page.eval<number[]>(`[...document.querySelectorAll(".ps-notes .pin-chip")].map((c) => c.getBoundingClientRect().height)`);
        assert.ok(chips.length && chips.every((h) => h >= 36), `chips a finger can tap: ${chips.join(", ")}`);
        await shot(page, `os-site-preview-pins-${name}`);
        // Leave a Note: a note with the phone size and no spot (L5)
        const before = await page.eval<number>(`document.querySelectorAll(".pin-row").length`);
        await page.click(`document.querySelector(".ps-leave")`, "Leave a Note");
        await page.waitFor(`document.querySelector(".pin-compose")`, "the composer");
        assert.match(await page.eval<string>(`document.querySelector(".pin-where").textContent`), /^Phone · No spot$/);
        await shot(page, `os-phone-leave-note-empty-${name}`);
        await page.fill(`document.querySelector(".pin-compose textarea")`, "The phone menu covers the logo.");
        await page.click(`[...document.querySelectorAll(".pin-compose button")].find((b) => b.textContent.includes("Record voice note"))`, "Record");
        await page.waitFor(`/Recording 0:0/.test(document.querySelector(".pin-rec-time").textContent)`, "recording", 15_000);
        await new Promise((r) => setTimeout(r, 1300));
        await shot(page, `os-phone-leave-note-recording-${name}`);
        await page.click(`[...document.querySelectorAll(".pin-compose button")].find((b) => b.textContent.trim() === "Stop")`, "Stop");
        await page.waitFor(`document.querySelector(".pin-compose audio")`, "the take", 15_000);
        await page.click(`[...document.querySelectorAll(".pin-compose button")].find((b) => b.textContent.trim() === "Save note")`, "Save Note");
        await page.waitFor(`!document.querySelector(".pin-compose") && document.querySelectorAll(".pin-row").length === ${before + 1}`, "the note saved", 20_000);
        assert.match(await page.eval<string>(`document.querySelector(".ps-notes").innerText`), /Phone · no spot/i);
        await shot(page, `os-phone-leave-note-saved-${name}`);
      }
      await noSideways(page, "the preview");
      assert.doesNotMatch(await page.eval<string>(`document.querySelector(".ps-preview").innerText`), CODE_TALK);
      assert.deepEqual(page.errors, []);
    } finally { await page.close(); }
  });
}

// ── Comment at every width above the phone layout (review round 2, T13) ──
for (const width of [980, 1024]) {
  test(`OS ${width}: Comment keeps its placement layer with the notes column open`, { skip: SKIP, timeout: 120_000 }, async () => {
    const page = await chrome!.newPage({ width, height: 800 }, { mobile: false });
    await page.cookie({ name: "bwos", value: TOKEN, url: os });
    try {
      await page.goto(`${os}/?project=harbor`);
      await page.waitFor(`[...document.querySelectorAll(".ptabs button")].some((b) => b.textContent.trim().startsWith("Web"))`, "the project page", 30_000);
      await page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"]').forEach((b) => b.click())`);
      await page.click(`[...document.querySelectorAll(".ptabs button")].find((b) => b.textContent.trim().startsWith("Web"))`, "Web");
      await page.waitFor(`document.querySelector(".ps-row")`, "the site", 20_000);
      await page.click(`[...document.querySelectorAll(".ps-row button, .ps-row a.btn")].find((b) => b.textContent.trim().startsWith("Preview"))`, "Preview");
      await page.waitFor(`document.querySelector(".ps-preview iframe")`, "the preview");
      await page.click(`[...document.querySelectorAll(".ps-devices button")].find((b) => b.title.startsWith("Desktop"))`, "Desktop");
      await page.click(`[...document.querySelectorAll(".ps-mode")].find((b) => b.textContent.includes("Comment"))`, "Comment");
      await page.waitFor(`document.querySelector(".ps-notes") && document.querySelector(".pin-layer.capturing")`, "the layer with the notes column open", 20_000);
      await page.settle(); await new Promise((r) => setTimeout(r, 300)); await page.settle();
      const stage = await page.eval<number>(`document.querySelector(".ps-stage").getBoundingClientRect().width`);
      assert.ok(stage < 700, `the stage is narrower than a phone's window here (${stage}), and Comment still works`);
      const box = await page.eval<{ x: number; y: number; w: number; h: number }>(`(() => { const r = document.querySelector(".pin-layer").getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
      assert.ok(box.w > 100 && box.h > 50, "the layer covers the frame");
      await page.clickAt(box.x + box.w * 0.62, box.y + box.h * 0.12);
      await page.waitFor(`document.querySelector(".pin-compose")`, "the composer");
      assert.match(await page.eval<string>(`document.querySelector(".pin-where").textContent`), /^Pinned at Desktop · top/);
      await shot(page, `os-site-comment-${width}`);
      await page.click(`[...document.querySelectorAll(".pin-compose button")].find((b) => b.textContent.trim() === "Cancel")`, "Cancel");
      assert.deepEqual(page.errors, []);
    } finally { await page.close(); }
  });
}

// ── On the share link ─────────────────────────────────────
const SHARE_SIZES = [
  { name: "desktop-1280", size: { width: 1280, height: 900 }, mobile: false, tall: 3000 },
  { name: "tablet-768", size: { width: 768, height: 1024 }, mobile: true, tall: 4000 },
  { name: "phone-390", size: { width: 390, height: 844 }, mobile: true, tall: 5600 },
];
for (const { name, size, mobile, tall } of SHARE_SIZES) {
  test(`share link ${name}: locked, then the billing card and pinned notes; the review page and its notes`, { skip: SKIP, timeout: 240_000 }, async () => {
    const page = await chrome!.newPage(size, { mobile });
    try {
      for (const scheme of ["dark", "light"] as const) {
        await page.colorScheme(scheme);
        await page.goto(`${os}/share/p/${token}`);
        await page.waitFor(`document.querySelector("#sites")`, "the share page", 20_000);
        if (await page.eval<boolean>(`!!document.querySelector('#access form[action$="/sign-out"] button')`)) {
          await page.click(`document.querySelector('#access form[action$="/sign-out"] button')`, "Sign Out");
          await page.waitFor(`document.querySelector('#access input[name=pin]')`, "signed out", 20_000);
        }
        const locked = await page.eval<string>(`document.body.innerText`);
        assert.doesNotMatch(locked, /BW-INV|BW-Q-|Quotes & Invoices|Make the logo bigger|Brioche should be|Voice note|Dana Reyes|Swap this photo/i, "nothing of a quote or a pin before the PIN");
        assert.match(locked, /Sites to Test/i);
        assert.match(locked, /A pinned note on a page/i, "the owner's pinned task keeps only its heading, naming no page");
        assert.doesNotMatch(await page.eval<string>(`document.querySelector("#tasks")?.innerText ?? ""`), /Harbor Menu/i, "the task names no page");
        assert.equal(await page.eval<number>(`document.scripts.length`), 0, "the project page runs no script");
        assert.doesNotMatch(locked, CODE_TALK);
        await page.eval(`scrollTo(0, 0)`);
        await full(page, `share-main-locked-${name}-${scheme}`, size, mobile);
        await noSideways(page, "the locked page");

        await page.fill(`document.querySelector('#access input[name=name]')`, "Dana Reyes");
        await page.fill(`document.querySelector('#access input[name=pin]')`, PIN);
        await page.click(`[...document.querySelectorAll("#access button")].find((b) => b.textContent.trim() === "Sign In")`, "Sign In");
        await page.waitFor(`document.querySelector("#billing .bill-card")`, "the billing card", 20_000).catch(async (e) => { throw new Error(`${e.message}\n${(await page.eval<string>(`location.href + "\\n" + document.body.innerText`)).slice(0, 1500)}`); });
        const open = await page.eval<string>(`document.querySelector("#billing").innerText`);
        assert.match(open, /BW-INV-2026-051/i);
        assert.match(open, /BW-Q-2026-019/i);
        assert.doesNotMatch(open, /BW-INV-2026-052|ledger only/i, "never the draft, never the ledger's notes");
        assert.match(open, /Pay by Card/i);
        // the QR codes: the owner's own art, shown wide, folded under "Show QR code" on a phone
        const qrOn = await page.eval<boolean>(`[...document.querySelectorAll("#billing .pay-qr-wide img")].some((i) => i.getClientRects().length && i.naturalWidth > 100)`);
        if (name === "phone-390") {
          assert.equal(qrOn, false, "tucked away on a phone");
          assert.deepEqual(await smallTargets(page, "#billing .btn, #billing summary"), [], "44 tall on a phone");
          await page.click(`document.querySelector("#billing .pay-qr-narrow summary")`, "Show QR code");
          await page.waitFor(`[...document.querySelectorAll("#billing .pay-qr-narrow img")].every((i) => i.complete && i.naturalWidth > 100)`, "the QR codes");
        } else assert.equal(qrOn, true);
        // the badges read at AA in this scheme
        for (const x of await contrast(page, "#billing .badge")) assert.ok(x.ratio >= 4.5, `${scheme}: ${x.what} reads at ${x.ratio}:1`);
        const comments = await page.eval<string>(`document.querySelector("#comments").innerText`);
        assert.match(comments, /Make the logo bigger in the header\./i);
        assert.match(comments, /Desktop · top left/i, "plain words (L4)");
        assert.doesNotMatch(comments, /\d+%/, "no percentages on screen");
        assert.match(comments, /Voice note saved\./i);
        assert.match(comments, /Voice note · 0:03/i);
        assert.match(comments, /Can the order button be green like the header\?/i);
        // the byline is the name and the time (L10); a voice file is never a shared file (R-B)
        assert.doesNotMatch(comments, /name typed on the share page/i);
        assert.doesNotMatch(await page.eval<string>(`document.querySelector("#files")?.innerText ?? ""`), /Voice note \d/i);
        // the page a note is on opens from its comment (C7)
        assert.ok(await page.eval<boolean>(`!!document.querySelector('#comments a[href*="/site/"]')`));
        // every amount on one right edge (L7)
        const edges = await page.eval<number[]>(`[...document.querySelectorAll("#billing .bill-card")].slice(0, 1).flatMap((c) => [...c.querySelectorAll(".bill-lines tr")].map((tr) => [...tr.children].filter((td) => td.getClientRects().length).at(-1).getBoundingClientRect().right))`);
        assert.ok(edges.length > 2 && Math.max(...edges) - Math.min(...edges) <= 1, `one right edge: ${edges.join(", ")}`);
        assert.ok(await page.eval<boolean>(`!!document.querySelector("#comments audio[src*='/pins/']")`), "the voice note plays here");
        assert.doesNotMatch(await page.eval<string>(`document.body.innerText`), CODE_TALK);
        await page.eval(`scrollTo(0, 0)`);
        await full(page, `share-main-unlocked-${name}-${scheme}`, size, mobile);
        if (name === "phone-390") {
          await page.eval(`document.querySelector("#billing").scrollIntoView({ block: "start" })`);
          await shot(page, `share-invoice-quote-tables-${name}-${scheme}`, size, mobile, 2400);
        }
        await noSideways(page, "the open page");

        // the review page: flat, the notes for its size, and (wide) Comment mode with a note placed
        await page.click(`document.querySelector('#sites a.btn[href*="/site/"]')`, "Open Preview");
        await page.waitFor(`document.querySelector("#review") && document.querySelector("#rv-notes:not([hidden]) .pin-row")`, "the review page and its notes", 20_000);
        assert.equal(await page.eval<number>(`document.scripts.length`), 1);
        const notes = await page.eval<string>(`document.querySelector("#rv-notes").innerText`);
        assert.match(notes, /Make the logo bigger in the header\./i);
        assert.match(notes, /Swap this photo for the new storefront one\./i);
        assert.doesNotMatch(notes, CODE_TALK);
        if (name !== "phone-390") {
          await page.waitFor(`document.querySelectorAll("#rv-layer .pin-dot").length >= 4`, "the desktop's notes on the page");
          const dots = await page.eval<number>(`document.querySelectorAll("#rv-layer .pin-dot").length`);
          // the frame at the desktop's true size, shrunk to fit: the same box the OS places notes in (row 13)
          const ratio = await page.eval<number>(`(() => { const b = document.querySelector("#rv-wrap").getBoundingClientRect(); return b.width / b.height; })()`);
          assert.ok(Math.abs(ratio - 1440 / 900) < 0.02, `the desktop's shape: ${ratio}`);
          await page.eval(`document.querySelector("#rv-notes").scrollIntoView({ block: "start" })`);
          await full(page, `share-site-review-notes-${name}-${scheme}`, size, mobile);
          await page.eval(`scrollTo(0, 0)`);
          await page.click(`document.querySelector("#rv-pin")`, "Comment");
          // the keyboard: the layer takes focus, the arrows move a target, Escape leaves Comment (row 13)
          assert.equal(await page.eval<string | null>(`document.querySelector("#rv-layer").getAttribute("tabindex")`), "0");
          const r = await page.eval<{ x: number; y: number; w: number; h: number }>(`(() => { const b = document.querySelector("#rv-layer").getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; })()`);
          // near the top-right corner: the composer opens on the other side, never over the spot (C1)
          await page.clickAt(r.x + r.w * 0.86, r.y + r.h * 0.08);
          await page.waitFor(`!document.querySelector("#rv-compose").hidden`, "the composer");
          assert.equal(await page.eval<boolean>(`document.querySelector("#rv-compose").classList.contains("at-left")`), true);
          assert.match(await page.eval<string>(`document.querySelector("#rv-where").textContent`), /^Pinned at Desktop · top right$/i);
          await shot(page, `share-composer-top-right-${name}-${scheme}`);
          await page.click(`document.querySelector("#rv-cancel")`, "Cancel");
          await page.eval(`document.querySelector("#rv-layer").scrollIntoView({ block: "center" })`);
          await new Promise((res) => setTimeout(res, 300));
          const r2 = await page.eval<{ x: number; y: number; w: number; h: number }>(`(() => { const b = document.querySelector("#rv-layer").getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; })()`);
          // a spot of its own in the middle cell for each size and scheme: an earlier test's note there is a dot, which a tap selects
          const at = 0.38 + 0.04 * (SHARE_SIZES.findIndex((x) => x.name === name) * 2 + (scheme === "dark" ? 0 : 1));
          await page.clickAt(r2.x + r2.w * at, r2.y + r2.h * 0.45);
          await page.waitFor(`!document.querySelector("#rv-compose").hidden`, "the composer");
          assert.match(await page.eval<string>(`document.querySelector("#rv-where").textContent`), /^Pinned at Desktop · middle$/i);
          await page.fill(`document.querySelector("#rv-compose textarea")`, scheme === "dark" ? "Bigger order button, please." : "Can this say Closed Mondays?");
          // the voice recorder: Record, the timer, Stop, then the take to play back, Re-record and Remove
          await page.click(`document.querySelector("#rv-rec-start")`, "Record Voice Note");
          await page.waitFor(`!document.querySelector("#rv-rec-stop").hidden && /Recording 0:0/.test(document.querySelector("#rv-rec-time").textContent)`, "recording", 15_000);
          assert.equal(await page.eval<boolean>(`document.querySelector("#rv-save").disabled`), true, "Save waits for Stop (C2)");
          await new Promise((r) => setTimeout(r, 1300));
          await shot(page, `share-voice-recording-${name}-${scheme}`);
          await page.click(`document.querySelector("#rv-rec-stop")`, "Stop");
          await page.waitFor(`!document.querySelector("#rv-rec-audio").hidden && !document.querySelector("#rv-rec-again").hidden && !document.querySelector("#rv-rec-drop").hidden`, "the take", 15_000);
          assert.match(await page.eval<string>(`document.querySelector("#rv-rec-time").textContent`), /^Voice note · 0:0[1-2]$/);
          await shot(page, `share-site-review-comment-${name}-${scheme}`);
          await page.click(`document.querySelector("#rv-save")`, "Save Note");
          await page.waitFor(`document.querySelector("#rv-compose").hidden && document.querySelectorAll("#rv-layer .pin-dot").length === ${dots + 1}`, "the note saved", 20_000);
          assert.match(await page.eval<string>(`document.querySelector("#rv-notes").innerText`), /Note saved\./i);
          assert.match(await page.eval<string>(`document.querySelector("#rv-notes").innerText`), /Voice note · 0:0[1-3]/i);
          // a recorder that won't start lets the microphone go (review round 2, T8)
          await page.eval(`(() => {
            window.__tracks = []; window.__grant = null;
            const real = MediaDevices.prototype.getUserMedia.bind(navigator.mediaDevices);
            navigator.mediaDevices.getUserMedia = (c) => real(c).then((s) => { window.__tracks.push(...s.getTracks()); return s; });
            MediaRecorder.prototype.start = function () { throw new Error("NotSupportedError"); };
        })()`);
          await page.eval(`document.querySelector("#rv-layer").scrollIntoView({ block: "center" })`);
          await new Promise((res) => setTimeout(res, 300));
          const r3 = await page.eval<{ x: number; y: number; w: number; h: number }>(`(() => { const b = document.querySelector("#rv-layer").getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; })()`);
          await page.clickAt(r3.x + r3.w * 0.2, r3.y + r3.h * 0.9);
          await page.waitFor(`!document.querySelector("#rv-compose").hidden`, "the composer for the start failure");
          await page.click(`document.querySelector("#rv-rec-start")`, "Record (won't start)");
          await page.waitFor(`/can’t record here/.test(document.querySelector("#rv-compose").innerText)`, "the plain line");
          await page.waitFor(`window.__tracks.length > 0 && window.__tracks.every((t) => t.readyState === "ended")`, "the microphone let go");
          assert.equal(await page.eval<boolean>(`document.querySelector("#rv-save").disabled`), false, "Save is back");
          await page.click(`document.querySelector("#rv-cancel")`, "Cancel");
          // the 3D Showcase, then Comment flattens it
          await page.click(`document.querySelector("#rv-showcase")`, "3D Showcase");
          await page.waitFor(`document.querySelector("#rv-stage.is-3d") && document.querySelector("#rv-pin").getAttribute("aria-pressed") === "false"`, "the showcase");
          assert.equal(await page.eval<string>(`document.querySelector("input#dev-phone").checked ? "phone" : "other"`), "phone");
          await page.click(`[...document.querySelectorAll("#rv-tilt button")].find((b) => b.textContent === "Left")`, "Left");
          // the camera sits in a band above the site, never over it (L8)
          assert.ok(await page.eval<boolean>(`(() => { const w = document.querySelector("#rv-wrap"), f = w.querySelector("iframe"); return f.getBoundingClientRect().top - w.getBoundingClientRect().top >= 48; })()`));
          if (scheme === "dark") await shot(page, `share-site-showcase-${name}`);
          await page.click(`document.querySelector("#rv-pin")`, "Comment");
          await page.waitFor(`!document.querySelector("#rv-stage.is-3d") && document.querySelector("#rv-layer.capturing")`, "flat for commenting");
          await page.click(`document.querySelector("#rv-pin")`, "Comment off");
        } else {
          // a phone: the site opens in a tab of its own; the notes are there to read and play, every control 44 tall
          assert.deepEqual(await smallTargets(page, "#review a.btn, #review .site-narrow .btn, #rv-notes button"), [], "44 tall on a phone");
          await full(page, `share-site-review-notes-${name}-${scheme}`, size, mobile);
          // Leave a Note: the phone size, no spot (L5): empty, recording, saved
          const before = await page.eval<number>(`document.querySelectorAll("#rv-list .pin-row").length`);
          await page.click(`document.querySelector("#rv-leave")`, "Leave a Note");
          await page.waitFor(`!document.querySelector("#rv-compose").hidden && document.querySelector("#rv-compose").getClientRects().length`, "the composer");
          assert.match(await page.eval<string>(`document.querySelector("#rv-where").textContent`), /^Phone · No spot$/i);
          // the box at a phone's width: whole, in the page's flow, never a strip over the card (review round 2, T7)
          const tall = await page.eval<{ h: number; pos: string }>(`(() => { const f = document.querySelector("#rv-compose"); return { h: f.getBoundingClientRect().height, pos: getComputedStyle(f).position }; })()`);
          assert.ok(tall.h >= 200, `the composer is ${tall.h}px tall`);
          assert.equal(tall.pos, "static");
          await full(page, `share-phone-leave-note-empty-${name}-${scheme}`, size, mobile);
          await page.fill(`document.querySelector("#rv-compose textarea")`, "The menu covers the logo on my phone.");
          await page.click(`document.querySelector('#rv-compose input[name=task]')`, "Also add to Tasks");
          await full(page, `share-phone-leave-note-typing-${name}-${scheme}`, size, mobile);
          await page.click(`document.querySelector("#rv-rec-start")`, "Record Voice Note");
          await page.waitFor(`!document.querySelector("#rv-rec-stop").hidden && /Recording 0:0/.test(document.querySelector("#rv-rec-time").textContent)`, "recording", 15_000);
          await new Promise((r) => setTimeout(r, 1300));
          await full(page, `share-phone-leave-note-recording-${name}-${scheme}`, size, mobile);
          await page.click(`document.querySelector("#rv-rec-stop")`, "Stop");
          await page.waitFor(`!document.querySelector("#rv-rec-audio").hidden`, "the take", 15_000);
          await page.click(`document.querySelector("#rv-save")`, "Save Note");
          await page.waitFor(`document.querySelector("#rv-compose").hidden && document.querySelectorAll("#rv-list .pin-row").length === ${before + 1}`, "the note saved", 20_000);
          assert.match(await page.eval<string>(`document.querySelector("#rv-notes").innerText`), /Phone · no spot/i);
          await full(page, `share-phone-leave-note-saved-${name}-${scheme}`, size, mobile);
          // the main page: the note with no spot in Comments says "Note on", and so does its task (review round 2, T14)
          await page.goto(`${os}/share/p/${token}`);
          await page.waitFor(`document.querySelector("#comments")`, "the main page");
          const rows = await page.eval<string[]>(`[...document.querySelectorAll("#comments .sheet-row, #comments li")].filter((x) => x.innerText.includes("The menu covers the logo on my phone")).map((x) => x.innerText)`);
          assert.ok(rows.length >= 1, "the note is in Comments");
          for (const row of rows) { assert.match(row, /Note on Harbor menu/); assert.doesNotMatch(row, /Pinned on/); }
          assert.match(await page.eval<string>(`document.querySelector("#tasks").innerText`), /Note on Harbor menu/, "its task");
          await page.eval(`document.querySelector("#tasks").scrollIntoView({ block: "start" })`);
          await full(page, `share-main-no-spot-note-${name}-${scheme}`, size, mobile);
        }
        await noSideways(page, "the review page");
        assert.deepEqual(page.errors, []);
      }
    } finally { await page.close(); }
  });
}
