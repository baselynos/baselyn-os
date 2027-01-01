// High-urgency notices never sit over a page's controls (Codex's review of the gate branch, 2026-12-05; the owner said fix
// it). When Claude Code or Codex is signed out, two "… is signed out" notices come up and stay until dismissed. On a
// 390 px phone they sat over the open tabs (Command, Music, their close buttons) and took the taps. Now they sit in a
// band of their own between the title bar and the tabs, folded to one line ("2 notices") that opens to show each.
// The second review (2026-12-05) added: a full-height page (the terminal, Crew's chat box, an Office editor) still ends
// on screen under the band; the band stays reachable with a phone's side panel open; a reminder's words show on a
// phone; a floating banner never sits over the band; the count keeps keyboard focus when a notice comes in.
// Every other UI test runs with the sign-in stand-in signed in (test/helpers.ts start), so this is the one that sees them.
// Each case gets an OS of its own that starts signed in: the page opens, its notification stream connects, and only
// then are the stand-ins signed out and checked, so the notices come exactly once, to a page that's listening (the
// app's own sign-in poll can't raise them first). Reminders (a stand-in `hermes send`, as in the Jot tests) are the
// third notice where a case needs one.
// BWOS_REQUIRE_CHROME=1 makes a missing Chrome a failure; BWOS_SHOTS=<folder> saves the pictures.
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { fakeHermes } from "./fake-hermes-state.ts";

const REPO = join(import.meta.dirname, "..");
const FAKE_HERMES = resolve(import.meta.dirname, "fixtures/fake-hermes.mjs");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const SHOTS = process.env.BWOS_SHOTS;

type OS = { box: Box; srv?: ChildProcess; clock: string; hermes?: ReturnType<typeof fakeHermes> };
let dist = "", chrome: Browser | null = null;
const pages: Page[] = [], oses: OS[] = [];
before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  chrome = await launch((found as { bin: string }).bin, process.env.CHROME_NO_SANDBOX ? ["--no-sandbox"] : []);
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
// every step runs, whatever failed before it: an OS whose start failed still has its stand-in Hermes listening, and a
// listener left open keeps the test process alive until the deploy gate's watchdog
const tidy = async (last: boolean) => {
  const failed: unknown[] = [];
  const step = async (f: () => unknown) => { try { await f(); } catch (e) { failed.push(e); } };
  for (const page of pages.splice(0)) await step(() => page.close());
  if (last) await step(() => chrome?.close());
  const done = oses.splice(0);
  for (const os of done) {
    await step(async () => { if (os.srv) await stop(os.srv); });
    await step(() => os.hermes?.close());
  }
  for (const dir of [last && dist, ...done.map((o) => o.box.dir)]) if (dir) await step(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  if (failed.length) throw new AggregateError(failed, `Cleanup ran every step, and these failed: ${failed.map((e) => (e as Error)?.message ?? String(e)).join("; ")}`);
};
// each test closes what it opened: twenty tabs and their OSes left open took over 6 GB (2027-01-01)
afterEach(() => tidy(false));
after(() => tidy(true));

/** A throwaway OS, both sign-ins in (test/fixtures/fake-signin-cli.mjs), reminders going to the stand-in Discord, and a
 *  stand-in Hermes for Crew's chat (test/fake-hermes-state.ts). */
async function newOS(): Promise<OS & { srv: ChildProcess; hermes: ReturnType<typeof fakeHermes> }> {
  // each piece is handed to after() as soon as it exists, before the next step that can fail
  const box = await sandbox();
  const hermesHome = join(box.dir, "fake-hermes-home"), clock = join(box.dir, "jot-clock"), home = join(box.dir, "home", ".hermes");
  const os: OS = { box, clock };
  oses.push(os);
  mkdirSync(hermesHome, { recursive: true });
  writeFileSync(clock, "0");
  const hermes = (os.hermes = fakeHermes(home)), api = await hermes.listen();
  configure(box, (c) => {
    c.hermes = { api, profiles: [{ id: "default", name: "Mira" }] };
    c.features = { ...c.features, music: true };
    c.terminals = true;
    c.jot = { remind: { via: "hermes", hermes: FAKE_HERMES, hermesHome, to: "discord", everySeconds: 1, retrySeconds: 1, maxAttempts: 3 } };
  });
  mkdirSync(join(box.dir, "fake-signin"), { recursive: true });
  for (const cli of ["claude", "codex"]) writeFileSync(join(box.dir, "fake-signin", `${cli}.state`), "in");
  const srv = (os.srv = await start(box, { BWOS_DIST: dist, BWOS_JOT_CLOCK: clock, HOME: join(box.dir, "home"), HERMES_HOME: home, BWOS_HERMES_HOME: home, HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24) }));
  // seen signed in once: a tool that never was is "not signed in yet", and raises nothing (helper-pickers.test.ts)
  await client(box).get("/os/api/signins?fresh=1");
  return { ...os, srv, hermes };
}

const SIZES = [
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
  { name: "ipad-11-upright", width: 834, height: 1194, touch: true, mobile: false },
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
] as const;
type Size = { name: string; width: number; height: number; touch: boolean; mobile: boolean };
const PHONE = SIZES[0], DESK = SIZES[2];

/** A page on this OS at this size, open on `path`, its notification stream connected (the "hello" it gets). */
async function openPage(os: OS, size: Size, path = "/?view=command", init = "") {
  const page = await chrome!.newPage({ width: size.width, height: size.height }, { mobile: size.mobile });
  pages.push(page);
  if (size.touch) await page.touchOnly();
  await page.smallIpadFit(false); // the natural iPad size: the small-iPad fit has its own test (ipad-fit-browser)
  await page.cookie({ name: "bwos", value: TOKEN, url: os.box.base });
  await page.init(`window.__hello = 0; addEventListener("notify-hello", () => { window.__hello++; });`);
  if (init) await page.init(init);
  await page.goto(`${os.box.base}${path}`);
  await page.waitFor(`document.querySelector(".titlebar") && document.querySelector(".activity .act-btn")`, `the OS on screen (${size.name})`, 20_000);
  await page.waitFor(`window.__hello > 0`, `the notification stream connected (${size.name})`, 20_000);
  return page;
}

const drawn = (page: Page) => page.eval<number>(`document.querySelectorAll(".nb-banner").length`);
/** How many notices the band holds: the count it shows when folded, else the rows. */
const held = (page: Page) => page.eval<number>(`Number((document.querySelector(".nb-strip")?.innerText.match(/(\\d+) notices/i) ?? [])[1]) || document.querySelectorAll(".nb-strip .nb-banner").length`);

/** Both stand-ins signed out, then the check that raises the two notices; the page shows both. */
async function signOut(os: OS, page: Page, then = 2) {
  for (const cli of ["claude", "codex"]) writeFileSync(join(os.box.dir, "fake-signin", `${cli}.state`), "out");
  const signins = (await client(os.box).get("/os/api/signins?fresh=1")).data;
  assert.deepEqual(["claude", "codex"].map((id) => signins.items.find((x: { id: string }) => x.id === id)?.state), ["down", "down"]);
  await page.waitFor(`(${countExpr}) === ${then}`, `${then} notices`, 20_000);
  await page.settle();
}
const countExpr = `Number((document.querySelector(".nb-strip")?.innerText.match(/(\\d+) notices/i) ?? [])[1]) || document.querySelectorAll(".nb-strip .nb-banner").length`;

/** A Jot reminder due now: the OS raises it (high urgency, title "Reminder", its words as the body). */
async function remind(os: OS, page: Page, text: string, then: number) {
  const r = await client(os.box).post("/os/api/jot", { kind: "remind", text, dueAt: new Date(Date.now() + 300).toISOString() });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  await page.waitFor(`(${countExpr}) === ${then}`, `${then} notices, the reminder among them`, 20_000);
  await page.settle();
}

/** Open the folded band (the count), by finger or mouse. */
async function openList(page: Page, size: Size) {
  const more = `document.querySelector(".nb-strip .nb-more")`;
  if (size.touch) await page.tap(more, "the notices' count"); else await page.mouse(more, "the notices' count");
  await page.waitFor(`${more}?.getAttribute("aria-expanded") === "true"`, "the notices opened");
  await new Promise((r) => setTimeout(r, 250)); // the chevron's turn
  await page.settle();
}

const key = (page: Page, k: string, opts = "") => page.eval(`dispatchEvent(new KeyboardEvent("keydown", { key: "${k}", metaKey: true, bubbles: true${opts} })), true`);

/** What a finger or the mouse can't reach on the page: a button, link or tab whose middle is under a notice. */
const COVERED = `[...document.querySelectorAll("button, a[href], [role=tab], input, select, textarea")].filter((b) => !b.closest(".nb-banners") && b.offsetParent !== null).flatMap((b) => {
  const r = b.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
  if (r.width === 0 || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return [];
  return document.elementFromPoint(x, y)?.closest(".nb-banners") ? [b.getAttribute("aria-label") || b.textContent.trim().slice(0, 30) || b.tagName] : [];
})`;
/** The notices are on screen: each drawn one is inside the window, at full size, and on top where it's drawn. */
const SEEN = `[...document.querySelectorAll(".nb-banner")].map((b) => {
  const r = b.getBoundingClientRect();
  const inside = r.width > 200 && r.height >= 36 && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth;
  return inside && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest(".nb-banner") === b;
})`;
/** A full-height thing in the page column ends on screen: above the status bar (a computer) or the tab bar (a phone),
 *  and its lowest control is on top where it's drawn, so it can be tapped. Answers what's wrong, or []. */
const FITS = (sel: string) => `(() => {
  const el = document.querySelector(${JSON.stringify(sel)});
  if (!el) return ["${sel} isn't there"];
  const sb = document.querySelector(".statusbar")?.getBoundingClientRect() ?? { height: 0, top: innerHeight };
  const floor = Math.min(innerHeight, sb.height > 0 ? sb.top : innerWidth <= 700 ? document.querySelector(".activity").getBoundingClientRect().top : innerHeight);
  const r = el.getBoundingClientRect(), out = [];
  if (r.bottom > floor + 0.5) out.push("${sel} ends at " + Math.round(r.bottom) + ", under the bar at " + Math.round(floor));
  if (r.height < 60) out.push("${sel} is only " + Math.round(r.height) + " px tall");
  const controls = [...el.querySelectorAll("button, textarea, input, select, [contenteditable=true]")].map((c) => [c, c.getBoundingClientRect()]).filter(([, b]) => b.width > 0 && b.height > 0);
  if (!controls.length) out.push("${sel} has no control");
  else {
    const [c, b] = controls.reduce((a, x) => (x[1].bottom > a[1].bottom ? x : a));
    const name = c.getAttribute("aria-label") || c.getAttribute("title") || c.textContent.trim().slice(0, 30) || c.tagName;
    if (b.bottom > floor + 0.5) out.push("its lowest control (" + name + ") ends at " + Math.round(b.bottom) + ", under the bar at " + Math.round(floor));
    const y = Math.min(b.top + b.height / 2, floor - 2), hit = document.elementFromPoint(b.left + b.width / 2, y);
    if (!(hit === c || c.contains(hit))) out.push("its lowest control (" + name + ") is covered by " + (hit?.className || hit?.tagName));
  }
  return out;
})()`;

test("the signed-out notices never cover a page's tabs, on a phone, an iPad or a computer, and stay seen", { skip: SKIP, timeout: 150_000 }, async () => {
  const covered: string[] = [];
  for (const size of SIZES) {
    const os = await newOS();
    const page = await openPage(os, size);
    await signOut(os, page);
    for (const [view, label] of [["command", "Command"], ["music", "Music"]] as const) {
      if (view === "music") await goTo(page, view, label, size.touch);
      if (SHOTS) writeFileSync(join(SHOTS, `${size.name}-${size.width}x${size.height}-${view}.png`), await page.shot());
      covered.push(...(await page.eval<string[]>(COVERED)).map((x) => `${size.name} ${view}: ${x}`));
      assert.ok(await drawn(page) >= 1, `a notice is drawn (${size.name} ${view})`);
      assert.ok((await page.eval<boolean[]>(SEEN)).every(Boolean), `the notices are on screen and on top (${size.name} ${view})`);
    }
    assert.deepEqual(page.errors, []);
    await page.close();
  }
  assert.deepEqual(covered, [], "nothing on the page is under a notice");
});

async function goTo(page: Page, view: "files" | "music", label: string, touch: boolean) {
  const act = (el: string, what: string) => (touch ? page.tap(el, what) : page.mouse(el, what));
  const direct = `document.querySelector('.activity [aria-label="${label}"]')`;
  if (await page.eval<boolean>(`!!${direct}`)) await act(direct, label);
  else { // behind More (a 390 px phone's Music)
    await act(`document.querySelector('.activity [aria-label="More"]')`, "More");
    const item = `[...document.querySelectorAll(".ctx-menu .ctx-item")].find((b) => b.textContent.trim() === "${label}")`;
    await page.waitFor(item, `${label} in More`);
    await act(item, label);
  }
  await page.waitFor(`document.querySelector(".app").dataset.view === "${view}"`, `${label} on screen`);
  await page.settle();
}

test("on a phone the area's tabs take a finger's taps with the notices up, and each notice still opens and dismisses", { skip: SKIP, timeout: 90_000 }, async () => {
  const os = await newOS();
  const phone = await openPage(os, PHONE);
  await signOut(os, phone);
  await goTo(phone, "music", "Music", true);
  await goTo(phone, "files", "Files", true);
  const tabOf = (name: string) => `[...document.querySelectorAll(".area-tabs button")].find((t) => t.textContent.includes("${name}"))`;
  await phone.tap(tabOf("Library"), "the Library tab");
  await phone.waitFor(`document.querySelector(".app").dataset.view === "library"`, "Library, from its tab");
  await phone.tap(tabOf("Files"), "the Files tab");
  await phone.waitFor(`document.querySelector(".app").dataset.view === "files"`, "Files again, from its tab");
  await goTo(phone, "music", "Music", true);

  // folded: the newest is shown whole and the count says there are two; the count opens the rest, which cover nothing
  assert.equal(await drawn(phone), 1, "a phone shows one line for the two");
  assert.match(await phone.eval<string>(`document.querySelector(".nb-strip").innerText`), /2 notices/i);
  await openList(phone, PHONE);
  assert.equal(await drawn(phone), 2, "both notices, opened");
  if (SHOTS) writeFileSync(join(SHOTS, "phone-390x844-music-opened.png"), await phone.shot());
  assert.deepEqual(await phone.eval<string[]>(COVERED), [], "opened, they still cover nothing");
  assert.ok((await phone.eval<boolean[]>(SEEN)).every(Boolean), "opened, both are on screen");
  const titles = await phone.eval<string[]>(`[...document.querySelectorAll(".nb-banner .nb-title")].map((t) => t.textContent)`);
  assert.deepEqual([...titles].sort(), ["Claude Code is signed out", "Codex is signed out"]);

  // Dismiss takes one away (a real tap on its button), and the other is still there, with no count for one
  await phone.tap(`document.querySelector('.nb-banner button[aria-label="Dismiss"]')`, "Dismiss");
  await phone.waitFor(`document.querySelectorAll(".nb-banner").length === 1`, "one notice left");
  assert.doesNotMatch(await phone.eval<string>(`document.querySelector(".nb-strip").innerText`), /notices/i, "no count for one");
  // a tap on the notice opens what it links to (Settings → Sign-ins) and puts it away
  await phone.tap(`document.querySelector(".nb-banner .nb-main")`, "the notice");
  await phone.waitFor(`document.querySelector(".app").dataset.view === "settings"`, "Settings, from the notice");
  await phone.waitFor(`!document.querySelector(".nb-banner")`, "the notice put away");
  assert.deepEqual(phone.errors, []);
});

test("on a computer the notices still dismiss and open by mouse", { skip: SKIP, timeout: 90_000 }, async () => {
  const os = await newOS();
  const desk = await openPage(os, DESK);
  await signOut(os, desk);
  await desk.mouse(`document.querySelector('.nb-banner button[aria-label="Dismiss"]')`, "Dismiss");
  await desk.waitFor(`document.querySelectorAll(".nb-banner").length === 1 && !/notices/i.test(document.querySelector(".nb-strip").innerText)`, "one notice left");
  await desk.mouse(`document.querySelector(".nb-banner .nb-main")`, "the notice");
  await desk.waitFor(`document.querySelector(".app").dataset.view === "settings"`, "Settings, from the notice");
  await desk.waitFor(`!document.querySelector(".nb-banner")`, "the notice put away");
  assert.deepEqual(desk.errors, []);
});

// ── the second review (2026-12-05) ─────────────────────────────────────────────────────────────────────────────────

/** The terminal on a phone (a screen of its own), or maximized on a computer. */
async function openTerminal(page: Page, size: Size) {
  if (!(await page.eval<boolean>(`!!document.querySelector(".bottom")`))) await key(page, "j");
  await page.waitFor(`document.querySelector(".bottom")`, "the terminal");
  if (!size.mobile && !(await page.eval<boolean>(`!!document.querySelector(".bottom.max")`))) {
    await page.click(`document.querySelector('.bottom-actions [title="Maximize"]')`, "Maximize");
    await page.waitFor(`document.querySelector(".bottom.max")`, "the terminal maximized");
  }
  await page.settle();
}
/** The terminal put away again (the browser remembers it open, and the next page shouldn't start with it). */
async function closeTerminal(page: Page) {
  if (await page.eval<boolean>(`!!document.querySelector(".bottom.max")`)) await page.click(`document.querySelector('.bottom-actions [title="Restore"]')`, "back from maximized");
  await key(page, "j");
  await page.waitFor(`!document.querySelector(".bottom")`, "the terminal put away");
}

test("with notices up, the full-height pages end on screen: the terminal, Crew's chat box, an Office document", { skip: SKIP, timeout: 400_000 }, async () => {
  const wrong: string[] = [];
  const PAGES = [
    { name: "terminal", path: "/?view=command", sel: ".bottom", prep: (page: Page, size: Size) => openTerminal(page, size) },
    { name: "crew", path: "/?crew=chat&profile=default", sel: ".composer", prep: (page: Page) => page.waitFor(`document.querySelector(".composer textarea")`, "Crew's chat box", 20_000) },
    { name: "office", path: "/?view=office", sel: ".editor", prep: async (page: Page) => {
      const button = `[...document.querySelectorAll(".of-new-tile")].find((b) => b.querySelector("b")?.textContent.trim() === "New document")`;
      await page.waitFor(button, "Office", 20_000);
      await page.click(button, "New document");
      const make = `document.querySelector('dialog[open]:has(.dlg-prompt) button[type="submit"]')`;
      await page.waitFor(`${make}?.textContent.trim() === "Make document"`, "the new document name prompt");
      await page.click(make, "Make document");
      await page.waitFor(`document.querySelector(".editor.flush [contenteditable=true]")`, "the document editor", 20_000);
    } },
  ];
  for (const size of [PHONE, DESK]) {
    const os = await newOS();
    for (const many of [false, true]) {
      for (const p of PAGES) {
        const page = await openPage(os, size, p.path);
        await p.prep(page, size);
        // the notices come in with the page open (a banner is the tab's own: a new page starts with none)
        for (let n = 1; n <= (many ? 3 : 1); n++) await remind(os, page, `Call the dentist about Thursday (${n})`, n);
        if (many) await openList(page, size);
        await page.settle();
        const what = `${size.name}, ${many ? "three notices opened" : "one notice"}, ${p.name}`;
        if (SHOTS) writeFileSync(join(SHOTS, `fullheight-${size.name}-${many ? "three" : "one"}-${p.name}.png`), await page.shot());
        wrong.push(...(await page.eval<string[]>(FITS(p.sel))).map((x) => `${what}: ${x}`));
        wrong.push(...(await page.eval<string[]>(COVERED)).map((x) => `${what}: ${x} is under a notice`));
        assert.ok((await page.eval<boolean[]>(SEEN)).every(Boolean), `${what}: the notices are on screen`);
        assert.deepEqual(page.errors, [], what);
        if (p.name === "terminal") await closeTerminal(page);
        await page.close();
      }
    }
  }
  assert.deepEqual(wrong, [], "every full-height page ends on screen with its last control reachable");
});

test("a phone with its side panel open: a notice that comes in is in front, reachable, and dismisses by tap", { skip: SKIP, timeout: 90_000 }, async () => {
  const os = await newOS();
  const phone = await openPage(os, PHONE);
  await key(phone, "b");
  await phone.waitFor(`document.querySelector(".main > .side")?.offsetParent && document.querySelector(".side-scrim")`, "the side panel open");
  await remind(os, phone, "Move the car before 9", 1);
  if (SHOTS) writeFileSync(join(SHOTS, "phone-390x844-side-panel-notice.png"), await phone.shot());
  const state = await phone.eval<{ seen: boolean[]; inert: boolean; side: number; scrim: number; band: number }>(`(() => {
    const strip = document.querySelector(".nb-strip");
    return { seen: ${SEEN}, inert: !!strip?.closest("[inert]"), band: strip.getBoundingClientRect().bottom,
      side: document.querySelector(".main > .side").getBoundingClientRect().top, scrim: document.querySelector(".side-scrim").getBoundingClientRect().top };
  })()`);
  assert.deepEqual(state.seen, [true], "the notice is on screen and on top");
  assert.equal(state.inert, false, "the band isn't in the part the side panel makes unreachable");
  assert.ok(state.side >= state.band - 0.5 && state.scrim >= state.band - 0.5, `the panel and its scrim start under the band (${JSON.stringify(state)})`);
  assert.ok(await phone.eval(`!!document.querySelector(".main > .side")?.offsetParent`), "the side panel is still open");
  await phone.tap(`document.querySelector('.nb-banner button[aria-label="Dismiss"]')`, "Dismiss");
  await phone.waitFor(`!document.querySelector(".nb-banner")`, "the notice dismissed");
  assert.deepEqual(phone.errors, []);
});

test("a reminder's words are on a phone's screen and read out, alone or among others; a signed-out notice stays compact", { skip: SKIP, timeout: 120_000 }, async () => {
  const os = await newOS();
  const phone = await openPage(os, PHONE);
  const words = "Call the dentist to move Thursday's cleaning";
  await remind(os, phone, words, 1);
  if (SHOTS) writeFileSync(join(SHOTS, "phone-390x844-reminder.png"), await phone.shot());
  const shown = () => phone.eval<{ visible: boolean; onTop: boolean; inside: boolean; lines: number }>(`(() => {
    const body = [...document.querySelectorAll(".nb-strip .nb-body")].find((b) => b.textContent.includes(${JSON.stringify(words)}));
    if (!body) return { visible: false, onTop: false, inside: false, lines: 0 };
    const r = body.getBoundingClientRect(), lh = parseFloat(getComputedStyle(body).lineHeight) || 16;
    const hit = document.elementFromPoint(r.left + Math.min(20, r.width / 2), r.top + Math.min(lh / 2, r.height / 2));
    return { visible: body.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && r.width > 100 && r.height >= lh - 1,
      onTop: !!hit && body.contains(hit), inside: r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth, lines: Math.round(r.height / lh) };
  })()`);
  const alone = await shown();
  assert.deepEqual([alone.visible, alone.onTop, alone.inside], [true, true, true], `the reminder's words are on screen (${JSON.stringify(alone)})`);
  assert.ok((await phone.ax()).some((n) => n.includes(words)), "a screen reader hears the reminder's words");

  await signOut(os, phone, 3);
  // folded, the newest (a signed-out notice) is its title and at most two lines of body: compact
  const folded = await phone.eval<{ text: string; h: number; body: number; lh: number }>(`(() => {
    const b = document.querySelector(".nb-strip .nb-banner"), body = b.querySelector(".nb-body");
    return { text: b.innerText, h: b.getBoundingClientRect().height, body: body.getBoundingClientRect().height, lh: parseFloat(getComputedStyle(body).lineHeight) };
  })()`);
  assert.match(folded.text, /signed out/);
  assert.ok(folded.body >= folded.lh - 1 && folded.body <= 2 * folded.lh + 1, `its body shows, in two lines at most (${JSON.stringify(folded)})`);
  assert.ok(folded.h <= 84, `a signed-out row stays compact (${folded.h} px)`);
  await openList(phone, PHONE);
  if (SHOTS) writeFileSync(join(SHOTS, "phone-390x844-reminder-three-opened.png"), await phone.shot());
  const among = await shown();
  assert.deepEqual([among.visible, among.onTop, among.inside], [true, true, true], `opened among others, still on screen (${JSON.stringify(among)})`);
  assert.ok((await phone.ax()).some((n) => n.includes(words)), "opened, a screen reader still hears them");
  // opened, every row's whole text is there to read
  const cut = await phone.eval<string[]>(`[...document.querySelectorAll(".nb-strip .nb-body")].filter((b) => b.scrollHeight > b.clientHeight + 1).map((b) => b.textContent)`);
  assert.deepEqual(cut, [], "opened, no body is cut short");
  assert.deepEqual(phone.errors, []);
});

test("on a computer a floating banner comes in under the band, never over its link", { skip: SKIP, timeout: 90_000 }, async () => {
  const os = await newOS();
  // a don't-forget's ping is a normal one (it floats for 6 s): the Jot clock stands at 9:50 AM, then 10:01
  const at = (iso: string) => writeFileSync(os.clock, String(Date.parse(iso) - Date.now()));
  at("2026-10-05T09:50:00-07:00");
  // a floating banner's animations are paused the moment it's put in, so the test can step through its coming-in
  const desk = await openPage(os, DESK, "/?view=command", `window.__floatAnims = null; new MutationObserver(() => {
    const f = document.querySelector(".nb-float .nb-banner");
    if (!f || window.__floatAnims) return;
    const anims = f.getAnimations();
    if (!anims.length) return;
    for (const a of anims) { a.pause(); a.currentTime = 0; }
    window.__floatAnims = anims;
  }).observe(document, { childList: true, subtree: true });`);
  await signOut(os, desk);
  const r = await client(os.box).post("/os/api/jot", { kind: "dont-forget", text: "Vitamins", time: "10:00" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  at("2026-10-05T10:01:00-07:00");
  await desk.waitFor(`document.querySelector(".nb-float .nb-banner") && window.__floatAnims?.length`, "the floating banner, its animation held at its start", 20_000);
  // while it comes in (the third review, 2026-12-05: it started 10 px up from an 8 px gap and crossed the band by 2 px):
  // the animation is held at its start (the page's own observer paused it as it arrived) and stepped through
  const during = await desk.eval<{ t: number; band: number; float: number }[]>(`(() => {
    const anims = window.__floatAnims, f = document.querySelector(".nb-float .nb-banner"), out = [];
    const end = Math.max(...anims.map((a) => a.effect.getComputedTiming().endTime));
    for (let t = 0; t <= end; t += end / 10) {
      for (const a of anims) a.currentTime = t;
      out.push({ t: Math.round(t), band: document.querySelector(".nb-strip").getBoundingClientRect().bottom, float: f.getBoundingClientRect().top });
    }
    for (const a of anims) a.finish();
    return out;
  })()`);
  assert.ok(during.length >= 10, `the animation was sampled (${JSON.stringify(during)})`);
  assert.deepEqual(during.filter((x) => x.float < x.band), [], "the float stays under the band all the way in");
  await desk.settle();
  if (SHOTS) writeFileSync(join(SHOTS, "desktop-1440x900-float-under-band.png"), await desk.shot());
  const where = await desk.eval<{ band: number; float: number; covered: boolean }>(`(() => {
    const band = document.querySelector(".nb-strip").getBoundingClientRect(), f = document.querySelector(".nb-float .nb-banner").getBoundingClientRect();
    const main = document.querySelector(".nb-strip .nb-main").getBoundingClientRect();
    let covered = false;
    for (let x = main.left + 4; x < main.right; x += 20) if (!document.elementFromPoint(x, main.top + main.height / 2)?.closest(".nb-strip")) covered = true;
    return { band: band.bottom, float: f.top, covered };
  })()`);
  assert.ok(where.float >= where.band, `the float starts under the band (${JSON.stringify(where)})`);
  assert.equal(where.covered, false, "nothing covers the band's link");
  writeFileSync(os.clock, "0");
  assert.deepEqual(desk.errors, []);
});

test("the count keeps keyboard focus when another notice comes in, with its label and aria-expanded", { skip: SKIP, timeout: 90_000 }, async () => {
  const os = await newOS();
  const desk = await openPage(os, DESK);
  await signOut(os, desk);
  const more = `document.querySelector(".nb-strip .nb-more")`;
  await desk.eval(`(() => { const b = ${more}; b.focus(); b.dataset.mark = "kept"; return document.activeElement === b; })()`);
  await remind(os, desk, "Stretch", 3);
  const now = await desk.eval<{ kept: boolean; expanded: string | null; label: string | null }>(`(() => {
    const a = document.activeElement;
    return { kept: a?.dataset?.mark === "kept" && a === ${more}, expanded: a?.getAttribute("aria-expanded") ?? null, label: a?.getAttribute("aria-label") ?? null };
  })()`);
  assert.equal(now.kept, true, `focus stays on the same count (${JSON.stringify(now)})`);
  assert.equal(now.expanded, "false");
  assert.match(now.label ?? "", /3 notices/);
  // Enter opens it from the keyboard, and the count says so
  await desk.press("Enter");
  await desk.waitFor(`${more}.getAttribute("aria-expanded") === "true" && document.querySelectorAll(".nb-strip .nb-banner").length === 3`, "opened by keyboard");
  assert.deepEqual(desk.errors, []);
});

// ── the third review (2026-12-05) ──────────────────────────────────────────────────────────────────────────────────

/** Everything that has to hold with a long notice in the band: the toggle whole, inside the window and on top; the tabs
 *  between the band and the bottom bar (the status bar, or a phone's tab bar); the page keeping its room; every Dismiss
 *  reached by scrolling the list (with the toggle still on screen after); nothing wider than the window. Answers what's
 *  wrong, or []. */
const LONG_FITS = `(() => {
  const out = [], r = (el) => el.getBoundingClientRect();
  const on = (el) => { const b = r(el), hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return !!hit && (hit === el || el.contains(hit)); };
  const whole = (b) => b.top >= -0.5 && b.bottom <= innerHeight + 0.5 && b.left >= -0.5 && b.right <= innerWidth + 0.5;
  const strip = document.querySelector(".nb-strip"), more = strip?.querySelector(".nb-more"), tabs = document.querySelector(".center-body > :is(.area-tabs, .open-bar)");
  if (!strip) return ["no band"];
  const toggle = (when) => {
    if (!more) return out.push(when + ": no toggle");
    if (!whole(r(more))) out.push(when + ": the toggle is outside the window (" + JSON.stringify(r(more)) + ")");
    else if (!on(more)) out.push(when + ": the toggle is covered by " + document.elementFromPoint(r(more).left + 4, r(more).top + 4)?.className);
  };
  toggle("as drawn");
  const sb = document.querySelector(".statusbar") ? r(document.querySelector(".statusbar")) : { height: 0, top: innerHeight };
  const floor = Math.min(innerHeight, sb.height > 0 ? sb.top : innerWidth <= 700 ? r(document.querySelector(".activity")).top : innerHeight);
  const band = r(strip), t = r(tabs), center = r(document.querySelector(".center")), editor = r(document.querySelector(".editor"));
  if (t.top < band.bottom - 0.5 || t.bottom > floor + 0.5 || t.height < 30) out.push("the tabs aren't between the band (" + Math.round(band.bottom) + ") and the bottom bar (" + Math.round(floor) + "): " + Math.round(t.top) + "–" + Math.round(t.bottom));
  const room = Math.min(120, center.height - t.height - 84);
  if (editor.height < room - 1) out.push("the page has " + Math.round(editor.height) + " px, wanted " + Math.round(room) + " (band " + Math.round(band.height) + ")");
  [...strip.querySelectorAll('.nb-banner button[aria-label="Dismiss"]')].forEach((x, i) => {
    x.scrollIntoView({ block: "nearest" });
    const b = r(x), s = r(strip);
    if (!(on(x) && whole(b) && b.top >= s.top - 0.5 && b.bottom <= s.bottom + 0.5)) out.push("row " + (i + 1) + "'s Dismiss can't be reached (" + Math.round(b.top) + "–" + Math.round(b.bottom) + ", band " + Math.round(s.top) + "–" + Math.round(s.bottom) + ")");
  });
  toggle("after scrolling to each Dismiss");
  const de = document.documentElement;
  if (de.scrollWidth > innerWidth || document.body.scrollWidth > innerWidth) out.push("the document scrolls sideways (" + de.scrollWidth + " / " + document.body.scrollWidth + " in " + innerWidth + ")");
  if (de.scrollHeight > innerHeight) out.push("the document scrolls down (" + de.scrollHeight + " in " + innerHeight + ")");
  if (strip.scrollWidth > strip.clientWidth + 1) out.push("the band is wider than the window (" + strip.scrollWidth + " in " + strip.clientWidth + ")");
  for (const body of strip.querySelectorAll(".nb-body")) if (r(body).right > band.right + 0.5) out.push("a body runs past the band (" + Math.round(r(body).right) + ")");
  return out;
})()`;

test("a reminder at the longest a notice may carry, one unbroken word: the toggle stays on screen, the tabs and the page keep their room, and it scrolls inside the band", { skip: SKIP, timeout: 240_000 }, async () => {
  const LONG = "W".repeat(300); // §6h: a notice's body is 300 characters at most
  const wrong: string[] = [];
  const SMALL: Size[] = [{ name: "touch", width: 320, height: 320, touch: true, mobile: true }, { name: "short", width: 1280, height: 200, touch: false, mobile: false }];
  for (const size of SMALL) {
    const os = await newOS();
    for (const three of [false, true]) {
      const page = await openPage(os, size, "/?view=files"); // an area with tabs of its own, which need their room too
      if (three) { await remind(os, page, "Stretch", 1); await remind(os, page, "Water the plants", 2); }
      await remind(os, page, LONG, three ? 3 : 1);
      assert.ok(await page.eval<boolean>(`[...document.querySelectorAll(".nb-strip .nb-body")].some((b) => b.textContent === ${JSON.stringify(LONG)})`), "the long reminder's body is the 300 characters");
      const name = `${size.name}-${size.width}x${size.height}-long-${three ? "third-of-three" : "alone"}`;
      const check = async (state: string) => {
        await page.settle();
        if (SHOTS) writeFileSync(join(SHOTS, `${name}-${state}.png`), await page.shot());
        wrong.push(...(await page.eval<string[]>(LONG_FITS)).map((x) => `${name}, ${state}: ${x}`));
        await page.eval(`document.querySelector(".nb-strip .nb-list")?.scrollTo(0, 0), true`);
      };
      await check("folded");
      // "More" (alone) or the count (three): the whole of every body, scrolling inside the list
      await openList(page, size);
      await check(three ? "opened" : "more");
      assert.deepEqual(page.errors, [], name);
      await page.close();
    }
  }
  assert.deepEqual(wrong, [], "a long notice never pushes the toggle, the tabs or the page off screen");
});

test("Dismiss by keyboard moves focus to the next notice's Dismiss, the previous one when it was last, and the bell when none are left", { skip: SKIP, timeout: 90_000 }, async () => {
  const os = await newOS();
  const desk = await openPage(os, DESK);
  await signOut(os, desk);
  await remind(os, desk, "Stretch", 3);
  await openList(desk, DESK);
  const rows = () => desk.eval<string[]>(`[...document.querySelectorAll(".nb-strip .nb-banner .nb-title")].map((t) => t.textContent)`);
  const focused = () => desk.eval<string>(`(() => { const a = document.activeElement; if (a?.matches(".nb-bell")) return "bell";
    if (a?.matches('.nb-strip .nb-banner button[aria-label="Dismiss"]')) return "Dismiss: " + a.closest(".nb-banner").querySelector(".nb-title").textContent;
    return a?.tagName + "." + a?.className; })()`);
  const dismissBy = async (i: number, left: number) => {
    await desk.eval(`document.querySelectorAll('.nb-strip .nb-banner button[aria-label="Dismiss"]')[${i}].focus(), true`);
    await desk.press("Enter");
    await desk.waitFor(`document.querySelectorAll(".nb-strip .nb-banner").length === ${left}`, `${left} left`);
    await desk.settle();
  };
  const [first, second, third] = await rows();
  await dismissBy(0, 2); // the first of three: focus on what was the second
  assert.equal(await focused(), `Dismiss: ${second}`, "after the first, the next row's Dismiss");
  await dismissBy(1, 1); // the last of two: focus on the one before it
  assert.equal(await focused(), `Dismiss: ${second}`, "after the last, the previous row's Dismiss");
  assert.ok(third && first);
  await dismissBy(0, 0); // none left: the bell
  assert.equal(await focused(), "bell", "with the band empty, the bell");
  assert.deepEqual(desk.errors, []);
});

test("a phone's side panel closes when a notice's link is followed, even to the tab that's already open", { skip: SKIP, timeout: 90_000 }, async () => {
  const os = await newOS();
  const phone = await openPage(os, PHONE, "/?view=settings");
  await key(phone, "b");
  await phone.waitFor(`document.querySelector(".main > .side")?.offsetParent && document.querySelector(".side-scrim")`, "the side panel open");
  await signOut(os, phone);
  await phone.tap(`document.querySelector(".nb-strip .nb-banner .nb-main")`, "the notice");
  await phone.waitFor(`document.querySelector(".set-stack.signins")`, "Sign-ins, from the notice");
  await phone.waitFor(`!document.querySelector(".main > .side")?.offsetParent && !document.querySelector(".side-scrim")`, "the side panel closed", 5_000);
  assert.equal(await phone.eval<boolean>(`!!document.querySelector(".center-body[inert]")`), false, "the page isn't inert");
  assert.deepEqual(phone.errors, []);
});
