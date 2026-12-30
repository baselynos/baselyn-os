// Real owner pages on two disposable, directly linked OSes. Only the browser replies
// named in each test are interrupted. Nobody outside loopback serves a picture.
import { after, before, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { stop, TOKEN } from "./helpers.ts";
import { side, person, thread, until, sleep, yesJoin, type Side } from "./messages-kit.ts";

const found = findChrome();
const skip = "bin" in found ? undefined : found.why;
if (skip && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(skip);
const shots = process.env.BWOS_ALBUM_SHOTS;
const root = "/os/api/messages";
const title = "../<em>Harbor</em>?.png";
const plans = ["Cove.png", title, "Headland.png", "Bay.png", "Dunes.png"];
let dist = "", chrome: Browser, a: Side, b: Side, link: string;
const images: Buffer[] = [];

before(async () => {
  if (!("bin" in found)) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-album-ui-"));
  const { build } = await import("vite");
  await build({ root: join(import.meta.dirname, ".."), logLevel: "error",
    build: { outDir: dist, copyPublicDir: false } });
  chrome = await launch(found.bin, process.env.CHROME_NO_SANDBOX ? ["--no-sandbox"] : []);
  const env = { BWOS_DIST: dist, BWOS_ALBUM_DELAY: "80", BWOS_USERS: "" };
  a = await side("River", env);
  b = await side("Maple", env);
  const invite = await a.api.post(root + "/invites", { url: a.box.base });
  link = (await b.api.post(root + "/join", yesJoin(invite.data.code))).data.person.id;
  await a.api.post(root + "/people/" + link + "/accept");
  for (const os of [a, b]) await until(async () => !!(await person(os, link))?.albums, Boolean, "album support");
  // Five little coastal prints. The second original takes more than one range.
  for (const [i, sky] of ["#d36950", "#216884", "#9070bb", "#f3ac5e", "#537e72"].entries()) {
    const art = `<svg width="720" height="480" xmlns="http://www.w3.org/2000/svg">
      <rect width="720" height="480" fill="${sky}"/><circle fill="#ffe1a3" cx="${180 + i * 85}" cy="178" r="95"/>
      <path fill="#353b53" d="M0 155L${210 + i * 80} 270L570 190L720 130V480H0Z"/>
      <path fill="#91d6cd" d="M0 271H720V480H0Z"/><path fill="#fcf4c1" d="M200 292h280l-200 12h180l-100 15z"/>
      <path fill="#18313d" d="M0 267L${340 - i * 65} 411L510 380L720 306V480H0Z"/></svg>`;
    const png = await sharp(Buffer.from(art)).png().toBuffer();
    images.push(i === 1 ? Buffer.concat([png, Buffer.alloc(105000)]) : png);
  }
});
after(async () => {
  await chrome?.close();
  for (const os of [a, b]) if (os) {
    await stop(os.srv);
    rmSync(os.box.dir, { recursive: true, force: true });
  }
  if (dist) rmSync(dist, { recursive: true, force: true });
});

async function open(t: TestContext, os: Side, init = "") {
  const page = await chrome.newPage({ width: 1280, height: 800 });
  t.after(() => page.close());
  await page.cookie({ name: "bwos", value: TOKEN, url: os.box.base });
  // Tabs on this throwaway origin share the saved layout, including demo mode.
  await page.init('try { localStorage.removeItem("bwos.layout.v1"); } catch {}');
  if (init) await page.init(init);
  await page.goto(os.box.base + "/?view=messages&person=" + link);
  await page.waitFor('document.querySelector(".msg-plus")', "active chat", 20_000);
  return page;
}
const el = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
const button = (words: string) => `[...document.querySelectorAll("button")].find(x => x.textContent.trim() === ${JSON.stringify(words)})`;
async function proof(page: Page, name: string, theme = "light") {
  await page.front();
  await page.eval(`document.querySelectorAll('.nb-banner [aria-label="Dismiss"]').forEach(b => b.click())`);
  await page.eval(`document.documentElement.dataset.theme = "${theme}"`);
  await page.settle();
  assert.equal(await page.eval(`[...document.querySelectorAll(".msg-view,.msg-scroll,.msg-composer,.msg-form-body,.ms-photos")].every(x => x.scrollWidth <= x.clientWidth + 1)`), true, name);
  if (shots) {
    mkdirSync(shots, { recursive: true });
    await sleep(280);
    writeFileSync(join(shots, name + ".png"), await page.shot());
  }
}

async function narrow(page: Page) {
  await page.resize({ width: 390, height: 844 }, { mobile: true });
  await page.touchOnly();
  await page.waitFor(el(".msg-back"), "phone layout");
  await page.eval('document.querySelector(".side-scrim")?.click()');
  await page.settle();
}

async function seed(count: number, note: string) {
  const files = images.slice(0, count).map((bytes, i) => ({ name: plans[i], mime: "image/png", size: bytes.length }));
  const input = { operation: randomUUID(), files, note };
  const send = async (action: string, extra = {}) =>
    (await a.api.post(root + "/people/" + link + "/album", { ...input, action, ...extra })).data;
  const { slots } = await send("begin");
  for (const [i, slot] of slots.entries()) {
    for (let offset = 0; offset < files[i].size; offset += 65498) {
      const r = await send("part", { transfer: slot.transfer, seq: offset / 65498,
        data: images[i].subarray(offset, offset + 65498).toString("base64") });
      assert.equal(r.next, offset / 65498 + 1);
    }
  }
  const r = await send("finish");
  assert.equal(r.status, "accepted");
  await until(async () => (await thread(b, link)).items.some((x: any) => x.id === r.item.id), Boolean, "the row to arrive");
}

const last = ".msg-item:last-child";
const stills = (n: number) => `[...document.querySelectorAll("${last} .ms-shot img")].filter(img => img.naturalWidth).length === ${n}`;
const viewer = (n: number) => `${el(".lb-count")}?.textContent.startsWith("Picture ${n} of ") && ${el(".mv-item img")}?.naturalWidth === 720`;

test("ordered stills, only the requested original, safe save, keyboard, buttons and focus", { skip, timeout: 90_000 }, async t => {
  const page = await open(t, b);
  for (const n of [2, 5]) {
    await seed(n, n === 2 ? "Which print do you like?" : "The five for the front room.");
    await page.waitFor(stills(n), "decoded stills", 20_000);
    await proof(page, "received-" + n);
  }
  assert.equal(page.sent.filter(x => x.includes("/album?") && !x.includes("preview=1")).length, 0);
  const tile = el('[aria-label="Picture 2 of 5"]');
  await page.eval(`${tile}.focus()`);
  const scroll = await page.eval(el(".msg-scroll") + ".scrollTop");
  await page.press("Enter");
  await page.waitFor(viewer(2), "second picture");
  assert.equal(await page.eval(el(".ms-filename") + ".textContent"), title);
  assert.equal(await page.eval(el(".ms-filename em") + " === null"), true);
  assert.equal(await page.eval(el(".media-viewer a[download]") + ".download"), "emHarborem.png");
  assert.ok(page.sent.some(x => x.includes("/album?") && x.includes("offset=96000")));
  assert.equal(await page.eval(`getComputedStyle(${el(".media-viewer a[download]")}).textDecorationLine`), "none");
  await proof(page, "viewer-2-of-5");
  await proof(page, "fix1-viewer-dark", "dark");
  await page.press("ArrowLeft");
  await page.waitFor(viewer(1), "left");
  await page.click(el('[aria-label="Next picture"]'));
  await page.waitFor(viewer(2), "next");
  await page.press("ArrowRight");
  await page.waitFor(viewer(3), "right");
  await page.click(el('[aria-label="Previous picture"]'));
  await page.waitFor(viewer(2), "previous");
  await page.press("Escape");
  await page.waitFor(`document.activeElement === ${tile}`, "focus returned to thumbnail");
  assert.equal(await page.eval(el(".msg-scroll") + ".scrollTop"), scroll);
  await narrow(page);
  await page.waitFor(el(".msg-plus"), "regular chat composer");
  await page.waitFor(stills(5), "received pictures in the chat");
  await proof(page, "fix1-received-narrow");
  await page.tap(el(".msg-shared"));
  await page.waitFor(el(".msg-log > .msg-earlier"), "Shared filter");
  await page.waitFor(stills(5), "narrow group");
  await proof(page, "narrow-dark", "dark");
  await page.tap(tile);
  await page.waitFor(viewer(2), "tapped the second picture");
  await proof(page, "fix1-viewer-narrow");
  await page.swipe([290, 240], [90, 240]);
  await page.waitFor(viewer(3), "swiped forward");
  await page.swipe([90, 240], [290, 240]);
  await page.waitFor(viewer(2), "swiped back");
  await page.swipe([140, 180], [140, 400]);
  await page.waitFor(`!${el(".media-viewer")}`, "swiped down to close");
  await page.eval(el(".msg-shared") + ".focus()");
  await page.press("Enter");
  await page.waitFor(el(".msg-plus"), "return to chat with keyboard");
  assert.ok(!page.sent.some(x => x.includes("/seen ")));
  assert.ok((await thread(b, link)).items.every((x: any) => !x.mine?.openedAt));
  assert.deepEqual(page.errors, []);
});

test("blur, the chat menu and Send to Agent leave the same stills in place", { skip }, async t => {
  await seed(2, "Keep these in view");
  const page = await open(t, b);
  await page.waitFor(stills(2), "decoded stills");
  const reads = () => page.sent.filter(x => x.includes("preview=1")).length;
  const loaded = reads();
  const sources = () => page.eval(`[...document.querySelectorAll("${last} .ms-shot img")].map(img => img.src)`);
  const initial = await sources();
  const unchanged = async () => {
    await page.settle();
    assert.deepEqual(await sources(), initial);
    assert.equal(reads(), loaded);
  };
  await page.eval('document.hasFocus = () => false; window.dispatchEvent(new Event("blur"))');
  await unchanged();
  await page.eval('document.hasFocus = () => true; window.dispatchEvent(new Event("focus"))');
  for (const [trigger, overlay] of [['button[title="More"]', ".ctx-menu"], [last + " .ma-agent", ".ma-dialog"]]) {
    await page.click(el(trigger));
    await page.waitFor(el(overlay), "overlay opened");
    await unchanged();
    await page.press("Escape");
    await page.waitFor(`!${el(overlay)}`, "overlay closed");
    await unchanged();
  }
  await page.eval('window.dispatchEvent(new KeyboardEvent("keydown", {key:"k", ctrlKey:true}))');
  await page.waitFor(el(".palette-scrim"), "command palette");
  await unchanged();
  await page.press("Escape");
  await page.waitFor(`!${el(".palette-scrim")}`, "palette closed");
  await unchanged();
  assert.deepEqual(page.errors, []);
});

test("a photo held for its actions opens on the very next tap, and never on letting go", { skip, timeout: 60_000 }, async t => {
  await seed(2, "Hold one of these");
  const page = await open(t, b);
  await narrow(page);
  await page.waitFor(stills(2), "decoded stills");
  const tile = el(last + " .ms-shot"), heldRow = el(last + "[data-held]");
  // 450 ms: Chrome still makes a click of letting go, the one that isn't a press. 700 ms: it makes none.
  for (const ms of [450, 700]) {
    await page.longPress(tile, ms);
    assert.equal(await page.eval(`!!${heldRow} && !${el(".media-viewer")}`), true, `held ${ms} ms: its actions, not the picture`);
    await page.tap(tile);
    await page.waitFor(viewer(1), `the tap right after a ${ms} ms hold opens it`, 5000);
    await page.press("Escape");
    await page.waitFor(`!${el(".media-viewer")}`, "closed");
  }
  assert.deepEqual(page.errors, []);
});

test("a warning suppresses all reads, a missing preview leaves a tile and a failed range can retry", { skip }, async t => {
  await seed(2, "Two more");
  const page = await open(t, b, `(() => {
    const get = window.fetch;
    window.warning = true;
    window.fetch = async (url, init) => {
      if (String(url).includes("/album?")) {
        if (url.includes("preview=1")) { window.failedPreview = true; return Response.json({}, {status:404}); }
        if (!window.failed) { window.failed = true; return Response.json({error:"fixture"}, {status:503}); }
      }
      const r = await get(url, init);
      if (window.warning && (url.endsWith("/messages") || url.endsWith("/people/${link}"))) {
        const data = await r.json();
        (data.person ?? data.people[0]).unconfirmed = Date.now();
        return Response.json(data);
      }
      return r;
    };
  })()`);
  await page.waitFor(el(".msg-banner"), "identity warning");
  await page.settle();
  assert.equal(await page.eval(`!!${el(".ms-photos")} && !${el(".ms-photos button")}`), true);
  assert.equal(page.sent.some(x => x.includes("/album?")), false);
  const refresh = (warning: boolean) => page.eval(`window.warning = ${warning}; window.dispatchEvent(new Event("messages-live"))`);
  await refresh(false);
  await page.waitFor(`window.failedPreview && ${el(last + " .ms-actions button")}`, "missing preview fallback");
  await page.waitFor(`!!${el(last + " .ms-actions bdi")}`, "plain file name");
  await proof(page, "no-preview");
  await proof(page, "fix1-no-preview-dark", "dark");
  await page.click(el(last + " .ms-actions button"));
  await page.waitFor(button("Try again"), "plain retry");
  assert.equal(await page.eval('document.body.innerText.includes("fixture")'), false);
  await page.click(button("Try again"));
  await page.waitFor(viewer(1), "original after retry");
  await refresh(true);
  await page.waitFor(`!${el(".media-viewer")} && !${el(".ms-photos button")}`, "warning clears viewer");
  assert.deepEqual(page.errors, []);
});

test("a GIF without a still names its action and an unreadable picture stays downloadable", { skip }, async t => {
  await seed(2, "Two sketches");
  const page = await open(t, b, `(() => {
    const get = window.fetch;
    window.fetch = async (url, init) => {
      if (url.includes("/album?") && !url.includes("preview=1"))
        return Response.json({mime:"image/gif", size:1, offset:1, data:"YQ=="});
      const r = await get(url, init);
      if (!url.endsWith("/people/${link}")) return r;
      const data = await r.json();
      Object.assign(data.items.at(-1).attachments[0], {mime:"image/gif", size:1, preview:false});
      return Response.json(data);
    };
  })()`);
  const view = el(last + " .ms-actions button");
  await page.waitFor(`${view}?.textContent.startsWith("View GIF")`, "GIF action");
  await page.click(view);
  await page.waitFor(`${el('.media-viewer [role="alert"]')}?.textContent === "This browser can’t show this picture. Save it to open in another app."`, "picture error");
  assert.ok(await page.eval(`!!${el(".media-viewer a[download]")}`));
});

type Pick = { i: number; name?: string; type?: string; size?: number };
async function choose(page: Page, picks: Pick[]) {
  const files = picks.map(({ i, name, type, size }) => ({
    name: name ?? plans[i], type: type ?? "image/png", size,
    data: size === undefined ? images[i].toString("base64") : "",
  }));
  await page.eval(`(() => {
    const input = document.querySelector(".ms-pick input"), transfer = new DataTransfer();
    for (const file of ${JSON.stringify(files)}) {
      const bytes = file.data ? Uint8Array.from(atob(file.data), c => c.charCodeAt(0)) : new Uint8Array(file.size);
      transfer.items.add(new File([bytes], file.name, { type: file.type }));
    }
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
}
const picks = (n: number) => Array.from({ length: n }, (_, i) => ({ i: i % 5 }));
const send = el(".msg-form .composer-bar .primary");
const note = el(".msg-form textarea");
/** What the composer's + offers (a picture or file, a locked note, the two asks): open it, then press one. */
const plus = async (page: Page, label: string) => {
  await page.click('document.querySelector(".msg-plus")', "the composer's +");
  await page.click(`[...document.querySelectorAll(".ctx-menu .ctx-item")].find((i) => (i.querySelector(".ctx-two > span") ?? i).textContent.trim() === ${JSON.stringify(label)})`, label);
};
async function compose(page: Page) {
  await page.front();
  await plus(page, "Photo or File");
  await page.waitFor(el(".ms-pick input[multiple]"), "multi-file picker");
}
async function refuses(page: Page, words: string) {
  await page.waitFor(`${el('.msg-form [role="alert"]')}?.textContent === ${JSON.stringify(words)} && ${send}.disabled`, words);
}

test("validate before sending, add and remove picks in order, one caption", { skip }, async t => {
  const page = await open(t, a);
  await compose(page);
  const limits = "Choose up to five files, 24 MB in all.";
  await choose(page, picks(6));
  await refuses(page, limits);
  for (const [file, words] of [
    [{ i: 0, size: 0 }, "Choose a supported picture, audio file or video up to 24 MB."],
    [{ i: 0, type: "image/svg+xml" }, "Choose a supported picture, audio file or video up to 24 MB."],
    [{ i: 0, name: "x".repeat(181) }, "Give the file a shorter name and try again."],
    [{ i: 0, size: 24 * 1024 * 1024 + 1 }, limits],
  ] as const) {
    await choose(page, [file]);
    await refuses(page, words);
    await page.click(el(".ms-tray-item button"));
  }
  await choose(page, picks(3));
  await choose(page, picks(3));
  await page.waitFor(`${el('.msg-form [role="alert"]')}?.textContent === "${limits}"`, "notice for rejected add");
  assert.equal(await page.eval('document.querySelectorAll(".ms-tray-item").length'), 3);
  assert.equal(await page.eval(send + ".disabled"), false);
  await page.click(el('[aria-label="Remove picture 2"]'));
  await choose(page, [{ i: 1 }, { i: 3 }, { i: 4 }]);
  await page.waitFor('[...document.querySelectorAll(".ms-tray-item img")].filter(i => i.naturalWidth).length === 5', "all five local images");
  assert.deepEqual(await page.eval('[...document.querySelectorAll(".ms-tray-item")].map(x => x.title)'),
    [plans[0], plans[2], plans[1], plans[3], plans[4]]);
  await page.fill(note, "a".repeat(2001));
  await refuses(page, "Shorten the message and try again.");
  await page.fill(note, "Five new prints for the gallery.");
  assert.ok((await page.ax()).includes("Picture 2 of 5"));
  await page.waitFor(`!${send}.disabled`, "valid selection");
  await proof(page, "tray-five");
  await proof(page, "fix1-tray-dark", "dark");
  await narrow(page);
  await proof(page, "fix1-tray-narrow");
  assert.equal(page.sent.some(x => /\/(album|upload) /.test(x)), false);
});

test("an older connection refuses a set without splitting and still sends one file", { skip }, async t => {
  const page = await open(t, a, `(() => {
    const get = window.fetch;
    window.fetch = async (url, init) => {
      const r = await get(url, init);
      if (!url.endsWith("/messages") && !url.endsWith("/people/${link}")) return r;
      const data = await r.json();
      delete (data.person ?? data.people[0]).albums;
      return Response.json(data);
    };
  })()`);
  await compose(page);
  assert.ok(await page.eval(`!!${button("Choose file")}`));
  await choose(page, picks(6));
  await refuses(page, "This connection can send one file at a time.");
  await choose(page, [{ i: 0, size: 24 * 1024 * 1024 + 1 }]);
  await refuses(page, "Choose a supported picture, audio file or video up to 24 MB.");
  await choose(page, [{ i: 0, name: "  Morning  \u202e view.png " }, { i: 1 }]);
  await refuses(page, "This connection can send one file at a time.");
  await proof(page, "one-at-a-time");
  assert.equal(page.sent.some(x => /\/(album|upload) /.test(x)), false);
  await page.click(el('[aria-label="Remove picture 2"]'));
  await page.fill(note, "  Just one.  ");
  await page.click(send);
  await page.waitFor(`${el(last + " .ms-photos > .msg-text")}?.textContent === "Just one."`, "single sent");
  assert.ok(page.sent.some(x => x.includes("/upload ")));
  assert.equal(page.sent.some(x => x.includes("/album ")), false);
  // its name is on the small copy, and one press opens the whole picture
  await page.waitFor(stills(1), "one picture inline");
  assert.equal(await page.eval(el(last + " .ms-shot") + `.getAttribute("aria-label")`), "Morning view.png");
  await proof(page, "one-picture");
  await page.click(el(last + " .ms-shot"));
  await page.waitFor(el(".mv-item img") + "?.naturalWidth === 720", "the whole picture");
  assert.deepEqual(page.errors, []);
});

const countRows = async (os: Side) => (await thread(os, link)).items.length;
const done = (page: Page) => page.waitFor(el(".msg-plus"), "back in chat", 20_000);
const calls = (page: Page) => page.eval<string[]>("window.steps");
const monitor = `window.steps = []; window.sameInput = true;
  const fetchIt = window.fetch;
  window.fetch = async (url, init) => {
    if (!String(url).endsWith("/album")) return fetchIt(url, init);
    const {action, operation, note, files, seq, transfer} = JSON.parse(init.body);
    const input = JSON.stringify({ operation, note, files });
    window.input ??= input;
    window.sameInput &&= input === window.input && new TextEncoder().encode(init.body).length <= 100000;
    window.steps.push(action === "part" ? "part " + seq : action);
    return window.interrupt({action, seq, transfer, signal:init.signal, real:() => fetchIt(url, init)});
  };`;
async function intercept(page: Page, code: string) {
  await page.eval(`(() => { ${monitor} window.interrupt = async ({action, seq, transfer, signal, real}) => {
    ${code}
    return real();
  }; })()`);
}

test("two browsers, one group of three after losing a middle part and finish, one caption and mark", { skip, timeout: 90_000 }, async t => {
  const recipient = await open(t, b);
  const sender = await open(t, a);
  const n = await countRows(a);
  await until(() => countRows(b), count => count === n, "previous deliveries");
  await intercept(sender, `
    const r = await real();
    if (action === "begin") window.second = (await r.clone().json()).slots[1].transfer;
    if ((action === "part" && transfer === window.second && !seq) || action === "finish") {
      await r.json();
      throw new Error("Lost reply");
    }
    return r;`);
  await compose(sender);
  await choose(sender, [{ i: 0 }, { i: 1, name: " Beach  \u202e scene.png " }, { i: 2 }]);
  await sender.fill(note, "  Blue\u00a0water\u202e\nThree studies.  ");
  await sender.click(send);
  await done(sender);
  assert.deepEqual(await calls(sender), ["begin", "part 0", "part 0", "begin", "part 1", "part 0", "finish", "result"]);
  assert.equal(await sender.eval("window.sameInput"), true);
  assert.equal(await countRows(a), n + 1);
  assert.equal(await sender.eval(`document.querySelectorAll("${last} .msg-out").length`), 1);
  await recipient.front();
  await recipient.waitFor(stills(3), "three received pictures", 30_000);
  await proof(recipient, "received-3");
  const rows = (await thread(b, link)).items;
  assert.equal(rows.length, n + 1);
  assert.deepEqual(rows.at(-1).attachments.map((f: any) => f.name), ["Cove.png", "Beach scene.png", "Headland.png"]);
  assert.equal(rows.at(-1).share.note, "Blue water\nThree studies.");
  assert.equal(await recipient.eval(el(last + " .ms-photos > .msg-text") + ".textContent"), rows.at(-1).share.note);
  await recipient.click(el('[aria-label="Picture 2 of 3"]'));
  await recipient.waitFor(viewer(2), "viewer opens on two");
  await recipient.press("ArrowRight");
  await recipient.waitFor(viewer(3), "last picture");
  await recipient.press("ArrowLeft");
  await recipient.waitFor(viewer(2), "previous picture");
  await recipient.press("Escape");
  await until(async () => !!(await thread(b, link)).items.at(-1).mine?.readAt, Boolean, "ordinary read mark");
  assert.ok(!recipient.sent.some(x => x.includes("/seen ")));
  assert.deepEqual([...recipient.errors, ...sender.errors], []);
});

test("Cancel during the third file releases the upload without a row", { skip }, async t => {
  const page = await open(t, a);
  const n = await countRows(a);
  await intercept(page, `
    if (action === "begin") {
      const r = await real();
      window.third = (await r.clone().json()).slots[2].transfer;
      return r;
    }
    if (action === "part" && transfer === window.third)
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))); `);
  await compose(page);
  await choose(page, picks(5));
  await page.fill(note, "Five new prints for the gallery.");
  await page.click(send);
  await page.waitFor(`${el('.msg-form [role="status"]')}?.textContent === "Sending 3 of 5" && window.steps.length === 5`, "third slot in progress");
  assert.ok(await page.eval(closeShare + ".disabled"));
  await proof(page, "sending", "dark");
  await page.click(button("Cancel"));
  await done(page);
  assert.equal((await calls(page)).at(-1), "cancel");
  assert.ok(await page.eval("window.sameInput"));
  assert.equal(await countRows(a), n);
  await compose(page);
  assert.equal(await page.eval(el(".ms-tray-item") + " === null"), true);
  assert.deepEqual(page.errors, []);
});

const checkAgain = button("Check again");
const resume = button("Resume");
const discard = button("Don’t send it");
const closeShare = el('[aria-label="Close sharing"]');
async function held(page: Page, unfinished = false) {
  await page.waitFor(unfinished ? resume : checkAgain, "owner's next action");
  assert.equal(await page.eval(el('.msg-form [role="alert"]') + ".textContent"),
    unfinished ? "This send didn’t finish." : "Check the chat to see if this went through.");
  assert.deepEqual(await page.eval('[...document.querySelectorAll(".msg-form .composer-bar button")].map(x => x.textContent)'),
    unfinished ? ["Resume", "Don’t send it"] : ["Check again"]);
  assert.ok(await page.eval(`${note}.disabled && ${closeShare}.disabled`));
  await page.eval(`${closeShare}.click()`);
  assert.ok(await page.eval(`!!${note}`));
}

test("a lost finish checks the saved row without a second send", { skip }, async t => {
  const page = await open(t, a);
  const n = await countRows(a);
  await intercept(page, `
    if (action === "finish") { await (await real()).json(); throw new Error("lost"); }
    if (action === "result" && !window.once) { window.once = true; return Response.json({status:"unknown"}); }`);
  await compose(page);
  await choose(page, picks(2));
  await page.fill(note, "One pair.");
  await page.click(send);
  await held(page);
  assert.deepEqual((await calls(page)).slice(-2), ["finish", "result"]);
  await page.click(checkAgain);
  await done(page);
  assert.deepEqual((await calls(page)).slice(-3), ["finish", "result", "result"]);
  assert.ok(await page.eval("window.sameInput"));
  assert.equal(await countRows(a), n + 1);
  assert.equal(await page.eval(el(last + " .ms-photos > .msg-text") + ".textContent"), "One pair.");
  assert.deepEqual(page.errors, []);
});

test("Check again only looks up a stopped send, Resume uses the same remaining parts", { skip }, async t => {
  const page = await open(t, a);
  const n = await countRows(a);
  await intercept(page, `
    if (action === "part" && seq === 1 && !window.once) {
      window.once = true;
      return Response.json({error:"fixture"}, {status:503});
    }`);
  await compose(page);
  await choose(page, picks(2));
  await page.fill(note, "Prints for the gallery.");
  await page.click(send);
  await held(page);
  await narrow(page);
  await proof(page, "fix1-unknown-light");
  await proof(page, "fix1-unknown-dark", "dark");
  assert.deepEqual(await calls(page), ["begin", "part 0", "part 0", "part 1"]);
  await page.click(checkAgain);
  await held(page, true);
  await proof(page, "fix1-unfinished-light");
  await proof(page, "fix1-unfinished-dark", "dark");
  assert.deepEqual((await calls(page)).slice(-2), ["part 1", "result"]);
  assert.equal(await countRows(a), n);
  await page.click(resume);
  await done(page);
  assert.deepEqual((await calls(page)).slice(-3), ["begin", "part 1", "finish"]);
  assert.ok(await page.eval("window.sameInput"));
  assert.equal(await countRows(a), n + 1);
});

test("an unsaved finish can be declined, a lost cancel leaves only Check again", { skip }, async t => {
  const page = await open(t, a);
  const n = await countRows(a);
  await intercept(page, `
    if (action === "finish") return Response.json({status:"uncertain"});
    if (action === "cancel" && !window.once) { window.once = true; await real(); throw new Error("lost"); }`);
  await compose(page);
  await choose(page, picks(2));
  await page.click(send);
  await held(page);
  await page.click(checkAgain);
  await held(page, true);
  await page.click(discard);
  await held(page);
  await page.click(checkAgain);
  await done(page);
  assert.deepEqual((await calls(page)).slice(-6), ["finish", "result", "result", "cancel", "result", "cancel"]);
  assert.ok(await page.eval("window.sameInput"));
  assert.equal(await countRows(a), n);
});

test("each dropped part reply gets its own recovery, including consecutive parts of one file", { skip }, async t => {
  const page = await open(t, a);
  await intercept(page, `
    if (action === "part") { await (await real()).json(); throw new Error("lost"); }`);
  await compose(page);
  await choose(page, picks(2));
  await page.click(send);
  await page.waitFor(`${el(".msg-plus")} || ${checkAgain}`, "send finished or stopped");
  assert.deepEqual(await calls(page), ["begin", "part 0", "begin", "part 0", "begin", "part 1", "begin", "finish"]);
  assert.ok(await page.eval("window.sameInput"));
  await done(page);
});

test("access failures use the owner sign-in line, including when checking a receipt", { skip }, async t => {
  const page = await open(t, a);
  const open0 = openUploads();
  await intercept(page, `
    if (window.steps.length < 3) return Response.json({error:"fixture"}, {status: action === "begin" ? 401 : 403});`);
  await compose(page);
  await choose(page, picks(2));
  await page.click(send);
  for (const action of ["begin", "result"]) {
    await page.waitFor(checkAgain, "held for access");
    assert.equal((await calls(page)).at(-1), action);
    assert.equal(await page.eval(el('.msg-form [role="alert"]') + ".textContent"), "Only the owner's own sign-in opens Messages.");
    await page.click(checkAgain);
  }
  await held(page, true);
  // The first begin never reached the OS. Checking must not reserve room for it.
  assert.deepEqual(await calls(page), ["begin", "result", "result"]);
  assert.equal(openUploads(), open0);
  await page.click(discard);
  await done(page);
  assert.ok(await page.eval("window.sameInput"));
});

test("Check again after an unsaved finish only looks, even while sending is off", { skip }, async t => {
  const page = await open(t, a, `(() => {
    const get = window.fetch;
    window.fetch = async (url, init) => {
      const r = await get(url, init);
      if (!window.local || (!url.endsWith("/messages") && !url.endsWith("/people/${link}"))) return r;
      const data = await r.json();
      (data.person ?? data.people[0]).handle = "maple";
      data.network = {...data.network, mode:"local"};
      window.localSeen = true;
      return Response.json(data);
    };
  })()`);
  const n = await countRows(a);
  await intercept(page, `
    if (action === "finish" && !window.once) { window.once = true; return Response.json({status:"uncertain"}); }`);
  await compose(page);
  await choose(page, picks(2));
  await page.fill(note, "Hold these two.");
  await page.click(send);
  await held(page);
  await page.eval('window.local = true; window.dispatchEvent(new Event("messages-live"))');
  await page.waitFor("window.localSeen", "Local mode on the page");
  await page.settle();
  await page.click(checkAgain);
  await held(page, true);
  assert.ok(await page.eval(`${resume}.disabled && !${discard}.disabled`));
  assert.deepEqual((await calls(page)).slice(-3), ["finish", "result", "result"]);
  assert.equal(await page.eval('document.querySelectorAll(".ms-tray-item").length'), 2);
  await page.eval('window.local = false; window.dispatchEvent(new Event("messages-live"))');
  await page.waitFor(`${resume} && !${resume}.disabled`, "sending back on");
  await page.click(resume);
  await done(page);
  assert.deepEqual((await calls(page)).slice(-2), ["begin", "finish"]);
  assert.ok(await page.eval("window.sameInput"));
  assert.equal(await countRows(a), n + 1);
  assert.equal(await page.eval(el(last + " .ms-photos > .msg-text") + ".textContent"), "Hold these two.");
  assert.deepEqual(page.errors, []);
});

test("a lost part that never lands stops after one retry, then waits for the owner", { skip }, async t => {
  const page = await open(t, a);
  await intercept(page, `if (action === "part") throw new Error("lost");`);
  await compose(page);
  await choose(page, picks(2));
  await page.click(send);
  await held(page);
  assert.deepEqual(await calls(page), ["begin", "part 0", "begin", "part 0"]);
  await page.click(checkAgain);
  await held(page, true);
  await page.click(discard);
  await done(page);
  assert.ok(await page.eval("window.sameInput"));
});

test("a relay chat in Local mode and a demo chat explain why sending is off", { skip }, async t => {
  const page = await open(t, a, `(() => {
    const get = window.fetch;
    window.fetch = async (url, init) => {
      const r = await get(url, init);
      if (!url.endsWith("/messages") && !url.endsWith("/people/${link}")) return r;
      const data = await r.json();
      (data.person ?? data.people[0]).handle = "maple";
      data.network = {...data.network, mode:"local"};
      return Response.json(data);
    };
  })()`);
  await compose(page);
  await choose(page, picks(1));
  await refuses(page, "Choose Private or Public in Messages to use the relay.");
  await page.goto(a.box.base + "/?demo&view=messages&person=demo-robin-0000001");
  await done(page);
  await compose(page);
  await choose(page, picks(1));
  await refuses(page, "Demo mode — nothing was saved or sent");
  assert.equal(page.sent.some(x => /\/(album|upload) /.test(x)), false);
});

test("a refusal keeps every pick, then a saved receipt wins a late cancel", { skip }, async t => {
  const page = await open(t, a);
  const n = await countRows(a);
  await intercept(page, `
    if (window.steps.length === 1) return Response.json({status:"refused", reason:"upload-busy"});
    if (action === "finish") {
      await (await real()).json();
      window.saved = true;
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    }`);
  await compose(page);
  await choose(page, picks(2));
  await page.fill(note, "Keep these two");
  await page.click(send);
  await page.waitFor(`${el('.msg-form [role="alert"]')}?.textContent === "Try again after your OS finishes the other uploads."`, "exact refusal");
  assert.equal(await page.eval('document.querySelectorAll(".ms-tray-item").length'), 2);
  assert.equal(await page.eval(note + ".value"), "Keep these two");
  await page.click(send);
  await page.waitFor("window.saved", "saved before cancel");
  await page.click(button("Cancel"));
  await done(page);
  assert.deepEqual((await calls(page)).slice(-2), ["finish", "cancel"]);
  assert.ok(await page.eval("window.sameInput"));
  assert.equal(await countRows(a), n + 1);
  assert.equal(await page.eval(el(last + " .ms-photos > .msg-text") + ".textContent"), "Keep these two");
});

test("a mixed set groups pictures before the audio tile and pages only through pictures", { skip }, async t => {
  const page = await open(t, a);
  await compose(page);
  await choose(page, picks(1));
  await page.eval(`(() => {
    const transfer = new DataTransfer(), input = document.querySelector(".ms-pick input");
    const wav = new Uint8Array(8044).fill(128), view = new DataView(wav.buffer);
    for (const [at, text] of [[0,"RIFF"], [8,"WAVEfmt "], [36,"data"]]) wav.set(new TextEncoder().encode(text), at);
    for (const [p, v] of [[4,8036],[16,16],[24,8000],[28,8000],[40,8000]]) view.setUint32(p, v, true);
    for (const [p, v] of [[20,1],[22,1],[32,1],[34,8]]) view.setUint16(p, v, true);
    transfer.items.add(new File([wav], "Waves.wav", {type:"audio/wav"}));
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", {bubbles:true}));
  })()`);
  await choose(page, [{ i: 3 }]);
  await page.fill(note, "Listen to the waves.");
  await page.click(send);
  await done(page);
  await page.waitFor(stills(2), "both pictures in the mixed set");
  assert.equal(await page.eval(el(last + " bdi") + ".textContent"), "Waves.wav");
  assert.equal(await page.eval(el(last + " audio") + " === null"), true);
  assert.deepEqual(await page.eval(`[...${el(last + " .ms-photos")}.querySelectorAll(".ms-shot, .ms-actions")].map(x => !!x.querySelector("img"))`), [true, true, false]);
  assert.ok(await page.eval(`!!${el(last + " .ms-actions .ms-tile-name svg")} && !!${el(last + " .ms-actions button.sm")}`));
  await proof(page, "audio-tile");
  await proof(page, "fix1-audio-dark", "dark");
  await page.click(el(last + ' [aria-label="Picture 1 of 2"]'));
  await page.waitFor(viewer(1), "first picture");
  await page.press("ArrowRight");
  await page.waitFor(viewer(2), "last picture");
  assert.equal(await page.eval(el(".ms-filename") + ".textContent"), "Bay.png");
  await page.press("Escape");
  await page.click(el(last + " .ms-photos .ms-actions button"));
  await page.waitFor(el(last + " audio") + "?.duration === 1", "selected audio played");
  assert.deepEqual(page.errors, []);
});

const openUploads = () => !existsSync(join(a.data, "messages/albums.json")) ? 0 :
  JSON.parse(readFileSync(join(a.data, "messages/albums.json"), "utf8"))
    .filter((job: { stage: string }) => job.stage === "upload").length;

test("abandoning a refused part returns the reservation, permanent refusals release it immediately", { skip }, async t => {
  const page = await open(t, a);
  await intercept(page, `
    if (action === "part" && seq === 1) return Response.json({status:"refused", reason:window.reason});`);
  for (const edit of ["note", "remove", "add", "kind", "close", "file-read", "file-type", "file-name", "single-only"]) {
    const permanent = edit.startsWith("file-") || edit === "single-only";
    await page.eval(`window.steps = []; window.input = null; window.reason = "${permanent ? edit : "storage"}"`);
    await compose(page);
    await choose(page, picks(2));
    await page.click(send);
    await page.waitFor(el('.msg-form [role="alert"]'), "part refused");
    if (!permanent) {
      assert.equal(openUploads(), 1);
      if (edit === "note") await page.fill(note, "A different caption");
      if (edit === "remove") await page.click(el(".ms-tray-item button"));
      if (edit === "add") await choose(page, [{ i: 3 }]);
      if (edit === "kind") await page.eval(`(() => {
        const kind = document.querySelector(".ms-pick select");
        kind.value = "song"; kind.dispatchEvent(new Event("change", {bubbles:true}));
      })()`);
      if (edit === "close") await page.click(closeShare);
    }
    await until(openUploads, n => n === 0, "no unfinished upload after " + edit, 3000);
    assert.deepEqual(await calls(page), ["begin", "part 0", "part 0", "part 1", "cancel"]);
    assert.ok(await page.eval("window.sameInput"));
    if (edit !== "close") await page.click(closeShare);
    await done(page);
  }
  assert.deepEqual(page.errors, []);
});

test("reload drops the tray during a part and never finishes in the background", { skip }, async t => {
  const page = await open(t, a);
  const n = await countRows(a);
  await intercept(page, `
    if (action === "part") {
      await (await real()).json();
      window.partial = true;
      return new Promise(() => {});
    }`);
  await compose(page);
  await choose(page, picks(2));
  await page.fill(note, "Unfinished selection");
  await page.click(send);
  await page.waitFor("window.partial", "first part has landed");
  await page.goto(a.box.base + "/?view=messages&person=" + link);
  await done(page);
  await compose(page);
  assert.equal(await page.eval(el(".ms-tray-item") + " === null"), true);
  assert.equal(await page.eval('JSON.stringify([Object.entries(localStorage),Object.entries(sessionStorage)]).includes("Unfinished selection")'), false);
  assert.equal(await countRows(a), n);
  assert.equal(page.sent.filter(x => x.includes("/album ")).length, 2);
});

test("a full slot without its done flag repeats only the last nonempty chunk", { skip }, async t => {
  const page = await open(t, a);
  await intercept(page, `
    if (action === "begin") {
      const files = JSON.parse(window.input).files;
      return Response.json({status:"ready", slots:files.map((f, i) => ({
        offset:f.size, done:!i, transfer:"fixture-transfer-" + i
      }))});
    }
    if (action === "part") return Response.json({next:2, done:true});
    return Response.json({status:"refused", reason:"file-read"});`);
  await compose(page);
  await choose(page, picks(2));
  await page.click(send);
  await page.waitFor(el('.msg-form [role="alert"]'), "plain refusal");
  assert.deepEqual(await calls(page), ["begin", "part 1", "finish"]);
  assert.equal(await page.eval(el('.msg-form [role="alert"]') + ".textContent"), "Choose the file again to try reading it.");
  assert.equal(await page.eval('document.querySelectorAll(".ms-tray-item").length'), 2);
});

test("stills follow the viewport and data saving keeps them off", { skip }, async t => {
  await seed(2, "Top of the wall");
  const page = await open(t, b, `(() => {
    const connection = new EventTarget();
    connection.saveData = true;
    Object.defineProperty(navigator, "connection", { value:connection });
    const get = window.fetch;
    window.fetch = async (url, init) => {
      const r = await get(url, init);
      if (!url.endsWith("/people/${link}")) return r;
      const data = await r.json(), first = data.items.at(-1);
      data.items = [first, ...Array.from({length:40}, (_, i) =>
        ({kind:"text", dir:"out", id:"row-" + i, seq:first.seq + i + 1, at:first.at, text:"Filler row"}))];
      return Response.json(data);
    };
  })()`);
  await page.waitFor(el(".ms-photos .ms-actions"), "manual tile");
  await page.settle();
  assert.equal(page.sent.some(x => x.includes("/album?")), false);
  await page.eval('navigator.connection.saveData = false; navigator.connection.dispatchEvent(new Event("change"))');
  await page.waitFor(el(".ms-photos .ms-shot"), "row reserves its space");
  await page.settle();
  assert.equal(page.sent.some(x => x.includes("/album?")), false);
  await page.eval(el(".msg-scroll") + ".scrollTop = 0");
  await page.waitFor(el(".ms-shot img") + "?.naturalWidth", "preview after scrolling up");
  await page.eval('navigator.connection.saveData = true; navigator.connection.dispatchEvent(new Event("change"))');
  await page.waitFor(`!${el(".ms-shot img")} && ${el(".ms-photos .ms-actions")}`, "local previews released");
  assert.deepEqual(page.errors, []);
});
