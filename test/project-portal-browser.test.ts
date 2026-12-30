// The client portal on screen (Share Portal Phase 1, 2026-12-11): the project page's Client Portal at a desktop (1280),
// an iPad (768) and a phone (390), with the steps set, Waiting on the client open, answered and suggested, and sign-offs
// waiting, approved and with changes asked for; then the share page at 1280 and 390, locked before the collaborator PIN,
// open after it, and after the client answers and approves through the page's own forms (no script), each size on a
// project of its own (the same set-up), in the dark and the light. Nothing on screen shows a path, a key or a raw
// error, nothing slides sideways, and the waiting badge and the Approve button read at AA in both.
// BWOS_REQUIRE_CHROME=1 makes a missing Chrome a failure; BWOS_SHOTS=<folder> saves pictures.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { smallTargets } from "./portal-targets.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const SHOTS = process.env.BWOS_SHOTS;
const CODE_TALK = /ENOENT|EACCES|errno|\/var\/|\/tmp\/|\/private\/|\/home\/|[0-9a-f]{32}|Error:|HTTP \d{3}|SHA-?256|sha256|undefined|null|\[object/;
const PIN = "harbor-4821";

let dist = "", chrome: Browser | null = null, box: Box, srv: ChildProcess;
/** The project each share-page size has to itself (desktop and phone never see each other's answers). */
const OWN: Record<string, string> = { "desktop-1280": "Bravo", "phone-390": "Charlie" };

async function form(path: string, fields: Record<string, string>, cookie = "") {
  const res = await fetch(box.base + path, {
    method: "POST", redirect: "manual", body: new URLSearchParams(fields).toString(),
    headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin", ...(cookie && { cookie }) },
  });
  assert.equal(res.status, 303, (await res.text()).slice(0, 200));
  return (res.headers.get("set-cookie") ?? "").split(";")[0];
}
async function sendFile(path: string, name: string, data: string, cookie: string, round: string) {
  const body = new FormData();
  body.append("round", round);
  body.append("file", new Blob([data]), name);
  const res = await fetch(box.base + path, { method: "POST", redirect: "manual", headers: { cookie, "sec-fetch-site": "same-origin" }, body });
  assert.equal(res.status, 303, (await res.text()).slice(0, 200));
}

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-portal-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  chrome = await launch((found as { bin: string }).bin);
  box = await sandbox();
  configure(box, (c) => { c.projects = { roots: [{ path: join(box.dir, "Projects"), kind: "client" }] }; c.allowedHosts = ["os.example.test"]; });
  srv = await start(box, { BWOS_DIST: dist });
  await seed("Alpha");
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
/** Harbor Light's portal, as a client left it: steps at Review, Waiting on the client with two answered (one typed, one a
 *  file), two open and one an agent suggested; a shared Android build and a milestone waiting for sign-off, the staging
 *  site approved, the service area map with changes asked for. Returns the project's share link. */
async function seed(folder: string) {
  // one project for the OS's own page, then one for each size of the share page as it starts (so the OS's pictures show
  // one Harbor Light): the same client, set up the same way
  const dir = join(box.dir, "Projects", folder), id = folder.toLowerCase();
  for (const sub of ["Assets", "Docs", "Shared", "Builds"]) mkdirSync(join(dir, sub), { recursive: true });
  writeFileSync(join(dir, "project.json"), JSON.stringify({ name: "Harbor Light", notes: "The booking app and site for Harbor Light Plumbing." }));
  writeFileSync(join(dir, "Builds", "harbor-light-1.0.12.apk"), Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), randomBytes(64 * 1024)]));
  const P = `/os/api/projects/${id}`, owner = client(box);
  // the OS finds a new folder within its few seconds' cache of the projects list
  for (let i = 0; (await owner.get(P + "/collab")).status !== 200; i++) {
    assert.ok(i < 100, `the OS didn't find ${folder}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  const ok = (r: { status: number; data: any }) => { assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 300)); return r.data; };
  const agent = (path: string, body: unknown) => fetch(box.base + `/os/api/agent/projects/${id}` + path, {
    method: "POST", headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" }, body: JSON.stringify(body),
  }).then(async (r) => { assert.equal(r.status, 200, await r.clone().text()); return r.json(); });

  const apkBuild = await agent("/builds", { platform: "android", file: "Builds/harbor-light-1.0.12.apk", label: "1.0 (Build 12)", notes: "Book a visit in two taps." });
  // the owner puts it on the link (an agent can't): a sign-off on a build is on the copy testers get
  ok(await owner.patch(`${P}/builds/${apkBuild.id}`, { shared: true }));
  const link = ok(await owner.post(P + "/links", { title: "Staging site", url: "https://staging.harbor-light.example/", kind: "preview" }));
  ok(await owner.put(P + "/portal/stage", { stage: "review", line: "Your look at the booking app and the new site" }));
  const share = ok(await owner.put(P + "/share", { enabled: true, pin: PIN, collaboratorEnabled: true, showFiles: true, showLinks: true }));
  const page = `/share/p/${share.token}`;

  const split = ok(await owner.post(P + "/waiting", { title: "Which service areas go on the booking page?", detail: "Just the cities you cover this year." }));
  const logo = ok(await owner.post(P + "/waiting", { title: "Your logo files", detail: "The SVG or the largest PNG you have.", kind: "file" }));
  ok(await owner.post(P + "/waiting", { title: "Business hours for the booking calendar", detail: "Weekdays and Saturdays, and any holidays." }));
  ok(await owner.post(P + "/waiting", { title: "Photos of the team", detail: "Two or three, for the About page.", kind: "either" }));
  await agent("/waiting", { title: "Do you want text reminders the day before?", detail: "A yes or no is enough.", model: "Opus 5.5", effort: "high" });

  ok(await owner.post(P + "/signoffs", { targetType: "build", targetId: apkBuild.id, title: "Booking app, Android Build 12", note: "Install it, book a visit, cancel it, book again." }));
  ok(await owner.post(P + "/signoffs", { title: "Price list wording", version: "v2", note: "Read the three price tiers." }));
  const site = ok(await owner.post(P + "/signoffs", { targetType: "link", targetId: link.id, title: "Staging site home page", note: "Check the phone number and the hours." }));
  const prices = ok(await owner.post(P + "/signoffs", { title: "Service area map", version: "v1", note: "Does it cover the right towns?" }));

  const dana = await form(page + "/sign-in", { name: "Dana Reyes", pin: PIN });
  await form(`${page}/waiting/${split.id}/answer`, { round: split.roundId, answer: "Oceanside, Vista, Carlsbad and San Marcos. Escondido starts in March." }, dana);
  await sendFile(`${page}/waiting/${logo.id}/file`, "harbor-light-logo.svg", "<svg xmlns=\"http://www.w3.org/2000/svg\"/>", dana, logo.roundId);
  await form(`${page}/signoffs/${site.id}/approve`, { round: site.roundId, note: "Looks great. Phone number is right." }, dana);
  await form(`${page}/signoffs/${prices.id}/changes`, { round: prices.roundId, note: "Take Fallbrook off the map, we stopped going there." }, dana);
  return share.token as string;
}
/** The text and background of each element against WCAG's contrast ratio (the background the nearest painted one). */
const contrast = (page: Page, selector: string) => page.eval<{ what: string; ratio: number }[]>(`(() => {
  const rgb = (c) => (c.match(/[0-9.]+/g) || []).slice(0, 3).map(Number);
  const lum = (c) => { const [r, g, b] = rgb(c).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const painted = (el) => { for (let e = el; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; const a = (c.match(/[0-9.]+/g) || [])[3]; if (c !== "transparent" && (a === undefined || Number(a) > 0.5)) return c; } return "rgb(255, 255, 255)"; };
  return [...document.querySelectorAll(${JSON.stringify(selector)})].filter((el) => el.getClientRects().length).map((el) => {
    const [hi, lo] = [lum(getComputedStyle(el).color), lum(painted(el))].sort((a, b) => b - a);
    return { what: el.className + " " + el.textContent.trim().slice(0, 30) + " (" + getComputedStyle(el).color + " on " + painted(el) + ")", ratio: Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100 };
  });
})()`);
async function readsAtAA(page: Page, scheme: string) {
  const seen = await contrast(page, "button.approve, .badge.wait");
  assert.ok(seen.some((x) => x.what.startsWith("approve")) && seen.some((x) => x.what.startsWith("badge wait")), `${scheme}: both on the page`);
  for (const x of seen) assert.ok(x.ratio >= 4.5, `${scheme}: ${x.what} reads at ${x.ratio}:1`);
}

after(async () => {
  await chrome?.close().catch(() => {});
  if (srv) await stop(srv).catch(() => {});
  if (box) rmSync(box.dir, { recursive: true, force: true });
  if (dist) rmSync(dist, { recursive: true, force: true });
});

const shot = async (page: Page, name: string, size: { width: number; height: number }, mobile: boolean, height = size.height) => {
  if (!SHOTS) return;
  if (height !== size.height) await page.resize({ width: size.width, height }, { mobile });
  await page.settle();
  writeFileSync(join(SHOTS, `${name}.png`), await page.shot());
  if (height !== size.height) await page.resize(size, { mobile });
};
const noSideways = async (page: Page, where: string) =>
  assert.ok(await page.eval<number>(`document.documentElement.scrollWidth - innerWidth`) <= 0, `${where}: no sideways scroll`);
const insideWidth = async (page: Page, sel: string, where: string) => {
  const over = await page.eval<string[]>(`[...document.querySelectorAll(${JSON.stringify(sel)})].filter((el) => el.offsetParent).map((el) => {
    const r = el.getBoundingClientRect(); return r.right > innerWidth + 1 || r.left < -1 ? (el.className + ": " + Math.round(r.left) + "–" + Math.round(r.right)) : null; }).filter(Boolean)`);
  assert.deepEqual(over, [], `${where}: everything inside the screen`);
};

/** Open one of the page's folded rows ("Links", "Waiting on the Client"); which are open is kept in the browser. */
const unfold = async (page: Page, label: string) => {
  const head = `[...document.querySelectorAll(".pj-fold-head > button")].find((b) => b.querySelector(".fold-label").textContent.trim() === ${JSON.stringify(label)})`;
  await page.waitFor(head, `the ${label} row`, 15_000);
  if (await page.eval<string>(`${head}.getAttribute("aria-expanded")`) === "false") await page.click(head, label);
  await page.waitFor(`${head}.getAttribute("aria-expanded") === "true"`, `${label} open`);
};

const OS_SIZES = [
  { name: "desktop-1280", size: { width: 1280, height: 900 }, mobile: false, tall: 2000 },
  { name: "ipad-768", size: { width: 768, height: 1024 }, mobile: true, tall: 2600 },
  { name: "phone-390", size: { width: 390, height: 844 }, mobile: true, tall: 3800 },
];
for (const { name, size, mobile, tall } of OS_SIZES) {
  test(`OS ${name}: Client Portal with steps, Waiting on the client and sign-offs`, { skip: SKIP, timeout: 120_000 }, async () => {
    const page = await chrome!.newPage(size, { mobile });
    await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
    if (name === "ipad-768") await page.smallIpadFit(false);
    if (mobile) await page.touchOnly();
    try {
      // straight to its page: the share-page sizes have projects of the same name
      await page.goto(`${box.base}/?project=alpha`);
      await page.waitFor(`document.querySelector(".pp")`, "the project page", 20_000);
      await page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"]').forEach((b) => b.click())`);
      // each part is a row that says how it stands, and opens in place
      const stands = await page.waitFor<string>(`document.querySelectorAll(".pp .pj-fold-head").length >= 3 && [...document.querySelectorAll(".pp .pj-fold-head")].map((h) => h.innerText.replace(/\\s+/g, " ").trim()).join(" / ")`, "the Client Portal's rows", 20_000);
      assert.match(stands, /Progress Review/);
      assert.match(stands, /Waiting on the Client \d answered · 2 open/);
      assert.match(stands, /Sign-Offs 1 needs changes · 2 waiting/);
      // what waits for the owner is at the top of the page too: the suggestion, and what the client answered
      const needs = await page.eval<string>(`document.querySelector('[aria-label="Needs you"]').innerText`);
      assert.match(needs, /Do you want text reminders the day before\?[\s\S]*won’t see it until you show it\.[\s\S]*Suggested/);
      assert.match(needs, /Which service areas go on the booking page\?[\s\S]*Answered/);
      for (const part of ["Progress", "Waiting on the Client", "Sign-Offs"]) await unfold(page, part);
      await page.waitFor(`document.querySelector(".pp .pp-steps") && document.querySelectorAll(".pp .pp-row").length >= 8`, "the Client Portal", 20_000);
      const text = await page.eval<string>(`document.querySelector(".pp").innerText`);
      assert.equal(await page.eval(`document.querySelector(".pp > .sec h2 .label").firstChild.textContent.trim()`), "Client Portal");
      // the steps: Review is where it stands, Plan to Build done
      const steps = await page.eval<string[]>(`[...document.querySelectorAll(".pp-steps button")].map((b) => b.getAttribute("aria-pressed") + ":" + b.textContent.trim())`);
      assert.equal(steps.length, 5);
      assert.ok(steps[3].startsWith("true:"), steps.join(" "));
      // Every step must own its full dot. A connector painted by the next list item used to cross the
      // number or tick and catch a press on the right half, even though all five buttons were on screen.
      await page.eval(`document.querySelector(".pp-steps").scrollIntoView({ block: "center" })`);
      await page.settle();
      const problems = await page.eval<string[]>(`[...document.querySelectorAll(".pp-steps button")].flatMap((button, i, buttons) => {
        const dot = button.querySelector(".pp-dot").getBoundingClientRect(), cy = dot.top + dot.height / 2;
        const errors = [];
        for (const x of [0.25, 0.5, 0.75]) {
          if (!button.contains(document.elementFromPoint(dot.left + dot.width * x, cy))) errors.push("tap missed step " + (i + 1));
        }
        if (i > 0) {
          const prev = buttons[i - 1].querySelector(".pp-dot").getBoundingClientRect();
          const item = button.parentElement, box = item.getBoundingClientRect(), line = getComputedStyle(item, "::before");
          const start = box.left + parseFloat(line.left), end = start + parseFloat(line.width);
          const y = box.top + parseFloat(line.top) + parseFloat(line.height) / 2;
          if (!(Math.abs(start - prev.right) < 1 && Math.abs(end - dot.left) < 1 && Math.abs(y - cy) < 1)) {
            errors.push("line between steps " + i + " and " + (i + 1) + " misses the circle edges");
          }
        }
        return errors;
      })`);
      assert.deepEqual(problems, [], "the lines join the edges and every dot takes the tap");
      assert.equal(await page.eval<string>(`document.querySelector(".pp-line .field :is(input, textarea)")?.value ?? ""`), "Your look at the booking app and the new site");
      // A wide sidebar leaves a narrow project column, even on a tablet. Check content, not just panel edges.
      if (name === "ipad-768") {
        const clipped = await page.eval<string[]>(`(() => {
          const pane = document.querySelector(".pj-page");
          pane.style.maxWidth = "230px";
          const fields = [...pane.querySelectorAll(".need .title, .need .meta, .pp-banner, .pp-steps button, .pp-line .field :is(input, textarea)")];
          const bad = fields.filter(el => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1);
          pane.style.removeProperty("max-width");
          return bad.map(el => el.value || el.textContent.trim());
        })()`);
        assert.deepEqual(clipped, [], "the notices and full status fit a narrow project folder");
      }
      // Waiting on the client: the answer, the file, the suggestion held back
      assert.match(text, /Oceanside, Vista, Carlsbad and San Marcos/);
      assert.match(text, /harbor-light-logo\.svg/);
      assert.match(text, /Dana Reyes \(name typed on the share page\)/);
      assert.match(text, /suggested this\. Your client won’t see it until you show it\./);
      // a suggestion looks unlike the rest (a mark of its own, in its own colour, and the way to show it) and sits after what's shown
      const marks = await page.eval<{ suggested: string; waiting: string; show: boolean }>(`(() => { const rows = [...document.querySelector(".pp-list").children], of = (w) => rows.find((li) => li.querySelector(".pp-row-top > .chip")?.textContent.trim() === w);
        return { suggested: getComputedStyle(of("Suggested").querySelector(".chip")).color, waiting: getComputedStyle(of("Waiting").querySelector(".chip")).color, show: [...of("Suggested").querySelectorAll("button")].some((b) => b.textContent.trim() === "Show to client") }; })()`);
      assert.notEqual(marks.suggested, marks.waiting);
      assert.ok(marks.show, "Show to client on the suggestion itself");
      const order = await page.eval<string[]>(`[...document.querySelector(".pp-list").children].map((li) => li.querySelector(".pp-row-title").textContent)`);
      assert.ok(order.indexOf("Business hours for the booking calendar") < order.indexOf("Do you want text reminders the day before?"), order.join(" / "));
      assert.ok(order.indexOf("Do you want text reminders the day before?") < order.indexOf("Which service areas go on the booking page?"), "answered last");
      // sign-offs: waiting first, then changes asked for, then approved
      const signs = await page.eval<{ label: string; colour: string }[]>(`[...document.querySelectorAll(".pp-list")[1].children].map((li) => {
        const chip = li.querySelector(".pp-row-top > .chip");
        return { label: chip.textContent.trim(), colour: getComputedStyle(chip).color };
      })`);
      assert.deepEqual(signs.map((s) => s.label), ["Waiting", "Waiting", "Needs changes", "Approved"]);
      assert.match(await page.eval<string>(`document.querySelector(".pp-file")?.getAttribute("href") ?? ""`), /shared-file\?path=Shared%2FInbox%2Fharbor-light-logo\.svg&inline=1$/);
      // sign-offs: waiting, approved, changes, each its own colour
      assert.match(text, /Booking app, Android Build 12/);
      assert.match(text, /Android 1\.0 \(Build 12\)/);
      assert.match(text, /Looks great\. Phone number is right\./);
      assert.match(text, /Take Fallbrook off the map/);
      assert.match(text, /Logged as a decision\./);
      assert.match(text, /Their notes are a high-priority task now\./);
      const colours = signs.map((s) => s.colour);
      assert.equal(colours[0], colours[1], "both pending sign-offs have the same colour");
      assert.equal(new Set(colours).size, 3, `three different chips: ${colours.join(" / ")}`);
      assert.doesNotMatch(text, CODE_TALK, "no paths, keys, codes or raw errors on screen");
      if (name === "phone-390") {
        const switches = ".pp .pp-onlink .switch";
        assert.ok(await page.eval(`document.querySelectorAll("${switches}").length >= 3`));
        const small = await smallTargets(page, ".pp button, .pp summary");
        assert.deepEqual(small, [], "every control 44 tall on a phone");
        await page.eval(`document.querySelector("${switches}").style.setProperty("--ctl-touch", "43px")`);
        assert.equal((await smallTargets(page, switches)).length, 1, "a 43px hit area fails even with a full-height label");
        await page.eval(`document.querySelector("${switches}").style.removeProperty("--ctl-touch")`);
      }
      await page.eval(`document.querySelector(".pp")?.scrollIntoView({ block: "start" })`);
      await shot(page, `os-portal-${name}`, size, mobile, tall);
      await noSideways(page, "Client Portal");
      await insideWidth(page, ".pp .pj-fold, .pp-row, .pp-steps, .pp-actions .btn, .pp-answer, .pp-stamp", "Client Portal");

      // the two add forms open
      await page.click(`[...document.querySelectorAll(".pp-adder button")].find((b) => b.textContent.includes("Ask the client"))`, "Ask the client");
      await page.click(`[...document.querySelectorAll(".pp-adder button")].find((b) => b.textContent.includes("Ask for sign-off"))`, "Ask for sign-off");
      await page.waitFor(`document.querySelectorAll(".pp-form").length === 2`, "both forms");
      const placeholders = await page.eval<string>(`[...document.querySelectorAll(".pp input[placeholder]")].map((i) => i.placeholder).join(" | ")`);
      assert.match(placeholders, /Confirm the business hours/);
      if (name === "phone-390") {
        const short = await page.eval<number[]>(`[...document.querySelectorAll(".pp-form .input, .pp-form .select")].map((el) => el.getBoundingClientRect().height).filter((h) => h < 44)`);
        assert.deepEqual(short, [], "inputs 44 tall on a phone");
      }
      const options = await page.eval<string>(`document.querySelectorAll(".pp-form select")[document.querySelectorAll(".pp-form select").length - 1].innerText`);
      assert.match(options, /1\.0 \(Build 12\)/);
      assert.match(options, /Staging site/);
      await page.eval(`document.querySelector(".pp-form")?.scrollIntoView({ block: "start" })`);
      await shot(page, `os-portal-${name}-forms`, size, mobile, tall);
      await noSideways(page, "the add forms");
      await insideWidth(page, ".pp-form, .pp-form .select, .pp-form .input, .pp-form .textarea", "the add forms");
      if (name === "phone-390") {
        const status = "Please check the booking form on your phone and send your preferred wording for the new site before we go live.";
        await page.fill(`document.querySelector(".pp-line textarea")`, status);
        assert.ok(await page.eval<boolean>(`(() => {
          const box = document.querySelector(".pp-line textarea");
          return box.scrollWidth <= box.clientWidth + 1 && box.scrollHeight <= box.clientHeight + 1;
        })()`), "the status grows to show the whole sentence");
        await page.press("Enter");
        await page.waitFor(`!document.querySelector(".pp-line button[type=submit]") && !document.querySelector(".pp-steps button").disabled`, "Enter saved the line");
        assert.equal((await client(box).get("/os/api/projects/alpha/collab")).data.portal.stage.line, status);
      }
      assert.deepEqual(page.errors, []);
    } finally { await page.close(); }
  });
}

const SHARE_SIZES = [
  { name: "desktop-1280", size: { width: 1280, height: 900 }, mobile: false, tall: 2600 },
  { name: "phone-390", size: { width: 390, height: 844 }, mobile: true, tall: 5200 },
];
for (const { name, size, mobile, tall } of SHARE_SIZES) {
  test(`share page ${name}: the steps, Waiting on You and sign-offs, locked before the PIN, answerable after it`, { skip: SKIP, timeout: 120_000 }, async () => {
    const page = await chrome!.newPage(size, { mobile });
    const token = await seed(OWN[name]);
    try {
      // the default pictures in the dark (as Round 1's were); two more in the light below
      await page.colorScheme("dark");
      await page.goto(`${box.base}/share/p/${token}`);
      await page.waitFor(`document.querySelector(".stage-strip") && document.querySelector("#waiting") && document.querySelector("#signoff")`, "the portal", 20_000);
      if (await page.eval<boolean>(`!!document.querySelector('#access form[action$="/sign-out"] button')`)) {
        await page.click(`document.querySelector('#access form[action$="/sign-out"] button')`, "Sign Out");
        await page.waitFor(`document.querySelector('#access input[name=pin]')`, "signed out", 20_000);
      }
      const steps = await page.eval<string>(`document.querySelector(".stage-strip").innerText`);
      assert.match(steps, /Plan[\s\S]*Design[\s\S]*Build[\s\S]*Review[\s\S]*Live/i);
      assert.match(await page.eval<string>(`document.querySelector('.stage-strip [aria-current="step"]').textContent`), /^4Review, where it is now$/);
      const locked = await page.eval<string>(`document.querySelector("#waiting").innerText + "\\n" + document.querySelector("#signoff").innerText`);
      assert.match(locked, /Sign in with the collaborator PIN to reply or send files/);
      assert.match(locked, /Business hours for the booking calendar/);
      assert.doesNotMatch(locked, /text reminders/, "the agent's suggestion stays with the owner");
      assert.match(locked, /Approved/i);
      assert.match(locked, /Needs changes/i);
      assert.ok(locked.indexOf("Booking app, Android Build 12") < locked.indexOf("Service area map"), "what waits on the client comes first");
      assert.ok(!(await page.eval<boolean>(`!!document.querySelector("#waiting form, #signoff form")`)), "no forms before the PIN");
      assert.doesNotMatch(locked, CODE_TALK);
      assert.equal(await page.eval<number>(`document.scripts.length`), 0, "no script on the share page");
      await page.eval(`scrollTo(0, 0)`);
      await shot(page, `share-portal-${name}-locked`, size, mobile, tall);
      await noSideways(page, "the locked share page");
      await insideWidth(page, ".stage-strip, .portal-card, .portal-row, .lock-note, .stamp", "the locked portal");
      // nothing the client sent before signing in: no answer, file or name (the stamps say only when)
      assert.doesNotMatch(locked, /Oceanside|harbor-light-logo|Dana Reyes|Phone number is right|Fallbrook/);
      if (name === "phone-390") {
        await page.colorScheme("light");
        await page.eval(`scrollTo(0, 0)`);
        await shot(page, `share-portal-${name}-light-locked`, size, mobile, tall);
        await page.colorScheme("dark");
      }

      // sign in with the PIN, as the client does
      await page.fill(`document.querySelector('#access input[name=name]')`, "Dana Reyes");
      await page.fill(`document.querySelector('#access input[name=pin]')`, PIN);
      await page.click(`[...document.querySelectorAll("#access button")].find((b) => b.textContent.trim() === "Sign In")`, "Sign In");
      await page.waitFor(`document.querySelector('#waiting form textarea[name=answer]') && document.querySelector('#signoff button.approve')`, "the forms", 20_000);
      const open = await page.eval<string>(`document.querySelector("#waiting").innerText + "\\n" + document.querySelector("#signoff").innerText`);
      assert.doesNotMatch(open, /Sign in with the collaborator PIN/);
      assert.match(open, /Send Answer/);
      assert.match(open, /Send File/);
      assert.match(open, /Approve/);
      if (name === "phone-390") {
        const small = await page.eval<string[]>(`[...document.querySelectorAll("#waiting button, #signoff button, #signoff summary")].filter((el) => el.getClientRects().length)
          .filter((el) => el.getBoundingClientRect().height < 44).map((el) => el.textContent.trim())`);
        assert.deepEqual(small, [], "every control 44 tall on a phone");
      }
      // the build's exact file comes after the note and the buttons, folded
      const build = `[...document.querySelectorAll("#signoff .portal-row")].find((r) => r.textContent.includes("Booking app, Android Build 12"))`;
      assert.ok(await page.eval<boolean>(`(() => { const r = ${build}; const fp = r.querySelector("details.fp"), d = r.querySelector(".decide"); return !!fp && !fp.open && !!(d.compareDocumentPosition(fp) & Node.DOCUMENT_POSITION_FOLLOWING); })()`), "Exact file under the buttons");
      // the waiting badge and Approve read at AA in the light and the dark
      await readsAtAA(page, "dark");
      await page.colorScheme("light");
      await readsAtAA(page, "light");
      if (name === "desktop-1280") {
        await page.eval(`scrollTo(0, 0)`);
        await shot(page, `share-portal-${name}-light-unlocked`, size, mobile, tall);
      }
      await page.colorScheme("dark");
      await page.eval(`scrollTo(0, 0)`);
      await shot(page, `share-portal-${name}-unlocked`, size, mobile, tall);
      await noSideways(page, "the open share page");
      await insideWidth(page, ".portal-card, .portal-row, .portal-forms textarea, .decide, .decide button", "the open portal");

      // answer one and approve one through the page's own forms (each size on its own project)
      {
        const row = `[...document.querySelectorAll("#waiting .portal-row")].find((r) => r.textContent.includes("Business hours"))`;
        await page.fill(`${row}.querySelector("textarea[name=answer]")`, "Mon to Fri 7 to 5, Sat 8 to 12. Closed Christmas week.");
        await page.click(`${row}.querySelector("button")`, "Send Answer");
        await page.waitFor(`document.querySelector(".flash")?.textContent.length > 0 && ${row}.textContent.includes("Answered")`, "the answer kept", 20_000);
        const sign = `[...document.querySelectorAll("#signoff .portal-row")].find((r) => r.textContent.includes("Price list wording"))`;
        await page.fill(`${sign}.querySelector("textarea[name=note]")`, "All three tiers read right.");
        await page.click(`${sign}.querySelector("button.approve")`, "Approve");
        await page.waitFor(`${sign}.querySelector(".stamp")`, "the green stamp", 20_000);
      }
      const after = await page.eval<string>(`document.querySelector("#waiting").innerText + "\\n" + document.querySelector("#signoff").innerText`);
      assert.match(after, /Mon to Fri 7 to 5/);
      assert.match(after, /All three tiers read right\./);
      assert.doesNotMatch(after, CODE_TALK);
      await page.eval(`document.querySelector("#waiting").scrollIntoView({ block: "start" })`);
      await shot(page, `share-portal-${name}-answered`, size, mobile, tall);
      await noSideways(page, "after answering");
      assert.deepEqual(page.errors, []);
    } finally { await page.close(); }
  });
}
