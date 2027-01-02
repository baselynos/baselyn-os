// Two disposable owner pages. Only local peers and artwork, no service outside loopback.
import { after, before, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { envelope, examples } from "../src/studio/skin.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { CLOCK_ENV, runClockAt } from "./clock.ts";
import { start, stop, TOKEN } from "./helpers.ts";
import { call, linkedTo, standIn, side, person, item, until, sleep, yesJoin, type Side } from "./messages-kit.ts";

const found = findChrome();
const skip = "bin" in found ? undefined : found.why;
if (skip && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(skip);
const shots = process.env.BWOS_UNDO_SHOTS;
const root = "/os/api/messages";
let dist = "", chrome: Browser, peerChrome: Browser, a: Side, b: Side, link: string;
const path = () => root + "/people/" + link;

before(async () => {
  if (!("bin" in found)) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-undo-ui-"));
  const { build } = await import("vite");
  await build({ root: join(import.meta.dirname, ".."), logLevel: "error",
    build: { outDir: dist, copyPublicDir: false } });
  chrome = await launch(found.bin, process.env.CHROME_NO_SANDBOX ? ["--no-sandbox"] : []);
  peerChrome = await launch(found.bin, process.env.CHROME_NO_SANDBOX ? ["--no-sandbox"] : []);
  const env = { BWOS_DIST: dist, BWOS_USERS: "", BWOS_MESSAGES_QUIET_MS: "6000" };
  a = await side("Juniper", env);
  b = await side("Cedar", env);
  const invite = await a.api.post(root + "/invites", { url: a.box.base });
  link = (await b.api.post(root + "/join", yesJoin(invite.data.code))).data.person.id;
  await a.api.post(path() + "/accept");
  for (const os of [a, b]) await until(async () => !!(await person(os, link))?.undo, Boolean, "both peers ready");
});
after(async () => {
  await Promise.all([chrome?.close(), peerChrome?.close()]);
  for (const os of [a, b]) if (os) {
    await stop(os.srv);
    rmSync(os.box.dir, { recursive: true, force: true });
  }
  if (dist) rmSync(dist, { recursive: true, force: true });
});

const el = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
const last = ".msg-log > :last-child";
const line = el(".msg-log > .msg-item[role=note]:last-child");
async function open(t: TestContext, os: Side, init = "", id = link) {
  const page = await (os === a ? chrome : peerChrome).newPage({ width: 1280, height: 800 });
  t.after(async () => { await page.close(); assert.deepEqual(page.errors, []); });
  await page.cookie({ name: "bwos", value: TOKEN, url: os.box.base });
  await page.init('addEventListener("notify-hello", () => window.connected = true); try { localStorage.removeItem("bwos.layout.v1"); } catch {}');
  if (init) await page.init(init);
  await page.goto(os.box.base + "/?view=messages&person=" + id);
  await page.waitFor("window.connected && " + el(".msg-log > .msg-item, .msg-log > .msg-gap"), "the connected chat", 20_000);
  await page.settle();
  await page.eval(`document.querySelectorAll('.nb-strip button[aria-label^="Dismiss"], .nb-float button[aria-label="Dismiss"]').forEach(b => b.click())`);
  return page;
}
async function proof(page: Page, name: string, theme = "light") {
  await page.front();
  await page.eval(`document.documentElement.dataset.theme = "${theme}"`);
  await page.settle();
  assert.ok(await page.eval(`[...document.querySelectorAll(".msg-view,.msg-scroll,.msg-composer,.ctx-menu,.msg-gap,.msg-item[role=note],.msg-failed")]
    .every(x => x.scrollWidth <= x.clientWidth + 1)`), name);
  assert.ok(await page.eval(`(() => {
    const probe = document.createElement("span");
    document.body.append(probe);
    const colour = token => { probe.style.color = "var(" + token + ")"; return getComputedStyle(probe).color; };
    const muted = colour("--text-3"), alert = colour("--alert-text");
    probe.remove();
    return [...document.querySelectorAll(".msg-item[role=note]")].every(row => {
      const hint = row.querySelector(".msg-hint"), status = hint?.querySelector("span");
      const failed = status?.textContent === "Their OS hasn’t confirmed it.";
      return hint && getComputedStyle(hint).color === muted &&
        (!row.matches(".me") || getComputedStyle(hint).textAlign === "right") &&
        (!status || getComputedStyle(status).color === (failed ? alert : muted)) &&
        !row.matches("[data-message-row]") && !row.querySelector("button,a,img,.msg-meta,[role]");
    });
  })()`), "one quiet note per removal, only an unconfirmed wait in alert text");
  if (shots) {
    mkdirSync(shots, { recursive: true });
    await sleep(280);
    writeFileSync(join(shots, name + ".png"), await page.shot());
  }
}
async function variants(page: Page, name: string) {
  await proof(page, name);
  await proof(page, name + "-dark", "dark");
  await page.resize({ width: 390, height: 844 }, { mobile: true });
  await page.waitFor(el(".msg-back"), "narrow chat");
  await page.eval('document.querySelector(".side-scrim")?.click()');
  await page.settle();
  await page.eval(`${el(last)}.scrollIntoView({block: "center"})`);
  await proof(page, name + "-narrow");
  await proof(page, name + "-narrow-dark", "dark");
  await page.resize({ width: 1280, height: 800 });
  await page.waitFor("!" + el(".msg-back"), "wide chat");
}
async function seed(text: string) {
  const row = (await a.api.post(path() + "/text", { text })).data.item;
  await until(async () => !!await item(b, link, row.id), Boolean, "text delivery");
  return row.id as string;
}
async function withdraw(msg: string) {
  const r = await a.api.post(path() + "/items/" + msg + "/undo", { operation: randomUUID() });
  assert.equal(r.data.status, "accepted");
}
async function taken(page: Page, who = "You") {
  await page.front();
  await page.waitValue(line + "?.textContent", who + " took back a message", "final line", 20_000);
  assert.equal(await page.eval(line + '.querySelector("button,a,img,.msg-meta,.msg-out")'), null);
  // A contact's own name is set apart, so its letters cannot reorder the sentence. "You" is never a contact's name here.
  assert.equal(await page.eval(line + '.querySelector("bdi")?.textContent ?? null'), who === "You" ? null : who);
}

test("a fresh load replaces the card with a quiet line on both sides", { skip }, async t => {
  const first = await seed("The new prints are ready.");
  await b.api.post(path() + "/read", { ids: [first] });
  const reply = (await b.api.post(path() + "/text", { text: "When can I see them?" })).data.item;
  await until(async () => !!await item(a, link, reply.id), Boolean, "reply");
  await a.api.post(path() + "/read", { ids: [reply.id] });
  const id = await seed("Saturday at the pier?");
  await withdraw(id);
  await until(async () => (await item(a, link, id))?.undo?.state === "taken-back", Boolean, "confirmation");
  for (const os of [a, b]) {
    const page = await open(t, os);
    assert.ok(await page.eval(el(last) + '.matches(".msg-item[role=note]")'), "sender-side note");
    await taken(page, os === a ? "You" : "Juniper");
    assert.ok(!await page.eval(el(".msg-log") + '.innerText.includes("Message taken back")'));
    assert.ok(!await page.eval(el(last) + '.matches("[data-message-row]")'));
    await variants(page, os === a ? "sender-confirmed" : "recipient");
  }
});

/** What the composer's + offers (a picture or file, a locked note, the two asks): open it, then press one. */
const plus = async (page: Page, label: string) => {
  await page.click('document.querySelector(".msg-plus")', "the composer's +");
  await page.click(`[...document.querySelectorAll(".ctx-menu .ctx-item")].find((i) => (i.querySelector(".ctx-two > span") ?? i).textContent.trim() === ${JSON.stringify(label)})`, label);
};
const action = (words: string) => `[...document.querySelectorAll("button")].find(x => x.textContent.trim() === ${JSON.stringify(words)})`;
const undo = action("Undo send");
async function menu(page: Page, offered = true, row = last) {
  await page.front();
  const more = el(row + ' [aria-label="More for this message"]');
  await page.waitFor(more, "message actions");
  // (its time and its two buttons come up under a pointer: over the message first, then the press. A notice that slides
  // in at the top just then moves the message down: over it and press again, the way a person does)
  for (let tries = 1; ; tries++) {
    try {
      await page.hover(el(row + " .msg-content"));
      await page.waitFor(`getComputedStyle(${el(row + " .msg-acts")}).pointerEvents === "auto"`, "its actions under the pointer", 3000);
      await page.mouse(more);
      await page.waitFor(el(".ctx-menu"), "menu open", 3000);
      break;
    } catch (e) { if (tries === 4) throw e; }
  }
  assert.equal(await page.eval(`!!${undo}`), offered);
  if (offered) assert.ok(await page.eval(`${undo}.matches(".ctx-item.danger:last-child")`));
}
async function takeBack(page: Page) {
  await menu(page);
  await page.mouse(undo);
}

test("text disappears from both pages, the chat list and search. An incoming message has no Undo", { skip }, async t => {
  const words = "Try the north footbridge.";
  await seed(words);
  const sender = await open(t, a);
  const recipient = await open(t, b);
  await menu(recipient, false);
  await proof(recipient, "menu-incoming");
  await recipient.press("Escape");
  await menu(sender);
  await proof(sender, "menu-text");
  await sender.mouse(undo);
  for (const page of [sender, recipient]) {
    await taken(page, page === sender ? "You" : "Juniper");
    await page.waitFor(el(".msg-row.selected") + '?.innerText.includes("Message taken back")', "OS summary");
    assert.ok(!await page.eval(`document.body.innerText.includes(${JSON.stringify(words)})`));
    assert.ok(!await page.eval(el(".msg-row.selected .msg-unread")));
    await proof(page, page === sender ? "chat-list" : "recipient-dark", page === sender ? "light" : "dark");
    await page.fill(el(".msg-filter input"), "footbridge");
    await page.waitFor('!document.querySelector(".msg-row") && document.body.innerText.includes("No matching chats")', "no search hit");
  }
});

test("a stopped peer leaves the sender waiting, then confirms on return", { skip, timeout: 60_000 }, async t => {
  const id = await seed("Bring the blue swatches.");
  const page = await open(t, a);
  await menu(page);
  await stop(b.srv);
  try {
    await page.mouse(undo);
    await page.waitFor(line + '?.innerText.includes("Taking back…")', "first attempt");
    await variants(page, "sender-taking-back");
    await page.waitFor(line + '?.innerText.includes("Waiting for their OS")', "waiting", 25_000);
    await variants(page, "sender-waiting");
  } finally { b.srv = await start(b.box, b.env); }
  await taken(page);
  assert.equal((await item(b, link, id)).removed, true);
});

test("the deadline is exclusive even if the menu stayed open. No late request", { skip }, async t => {
  await seed("Meet by the clock.");
  const page = await open(t, a);
  await page.resize({ width: 390, height: 844 }, { mobile: true });
  await page.touchOnly();
  await page.waitFor(el(".msg-back"), "phone layout");
  await page.eval('document.querySelector(".side-scrim")?.click()');
  // a finger held on the message brings up its time and its three buttons (React, Send to agent, More)
  const held = async () => {
    await page.longPress(el(last + " .msg-text"));
    await page.waitFor(el(last + "[data-held]"), "the message held");
    await page.tap(el(last + ' [aria-label="More for this message"]'));
  };
  await held();
  await page.waitFor(undo, "touch menu");
  await proof(page, "menu-narrow");
  assert.ok(await page.eval(`(() => {
    const centres = [...${el(last + " .msg-acts")}.querySelectorAll("time, button")].map(el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const box = el.matches("button") ? el.getBoundingClientRect() : range.getBoundingClientRect();
      return box.top + box.height / 2;
    });
    return centres.length === 4 && Math.max(...centres) - Math.min(...centres) <= 2;
  })()`), "its time and its buttons share a centre line");
  assert.ok(await page.eval(`(() => {
    const step = ${el(last + " .msg-meta .msg-out")}, acts = ${el(last + " .msg-acts")}.getBoundingClientRect(), at = step?.getBoundingClientRect();
    return !!step?.textContent && at.height > 0 && (at.top >= acts.bottom - 1 || at.bottom <= acts.top + 1 || at.left >= acts.right - 1 || at.right <= acts.left + 1);
  })()`), "how far the newest got is on screen too, clear of them");
  await page.eval(`(${runClockAt.toString()})(120001)`);
  await page.tap(undo);
  await page.waitValue(el(last + " .msg-failed") + "?.textContent", "It’s too late to take this back.", "late click");
  assert.ok(await page.eval(el(last) + '.innerText.includes("Meet by the clock.")'));
  await proof(page, "too-late");
  await held();
  await page.waitFor(el(".ctx-menu"), "menu after deadline");
  assert.ok(!await page.eval(undo));
  assert.ok(!page.sent.some(call => call.includes("/undo ")));
});

test("with no buttons on a message, the keyboard still reaches its time and how far it got", { skip }, async t => {
  // Crew off: no Send to agent. Their OS from before reactions: no React. What an answer and a shared skin have left is the skin's own dots, while Undo lasts.
  assert.equal((await a.api.put("/os/api/features", { crew: false })).status, 200);
  try {
    const ask = (await b.api.post(path() + "/ask", { title: "Which pier?", choices: ["North", "South"] })).data.item.id;
    await until(async () => !!await item(a, link, ask), Boolean, "the question");
    assert.equal((await a.api.post(path() + "/asks/" + ask + "/answer", { choice: "North" })).status, 200);
    const skin = await seed(envelope(examples[0]));
    await seed("See you there.");
    const answer = (await a.api.get(path())).data.items.find((x: any) => x.kind === "answer" && x.dir === "out").id;
    await until(async () => (await item(a, link, answer)).out.state, state => state === "delivered", "the answer delivered");
    const page = await open(t, a, `{ const real = window.fetch; window.fetch = async (...x) => { const r = await real(...x); if (!/\\/os\\/api\\/messages/.test(String(x[0]?.url ?? x[0]))) return r;
      return new Response((await r.text()).replaceAll('"reacts":true', '"reacts":false'), { status: r.status, headers: r.headers }); }; }`);
    await page.front();
    const rowOf = (id: string) => el(`[data-message-row="${id}"]`);
    // Tab from the chat's top to its box: what each message's stop beside it says, and whether it can be seen there
    const walk = async () => {
      const stops: Record<string, string[]> = {};
      await page.eval(`(() => { const s = document.createElement("span"); s.id = "walk-from"; s.tabIndex = -1; ${el(".msg-log")}.prepend(s); s.focus(); })()`);
      for (let n = 0; n < 80; n++) {
        await page.press("Tab");
        const at = await page.eval<{ id: string; says: string } | null>(`(() => { const x = document.activeElement, r = x?.closest("[data-message-row]"); return r && x.closest(".msg-acts") ? { id: r.dataset.messageRow, says: x.getAttribute("aria-label") ?? x.innerText.replace(/\\s+/g, " ").trim() } : null; })()`);
        if (at) {
          (stops[at.id] ??= []).push(at.says);
          await page.waitFor(`getComputedStyle(${rowOf(at.id)}.querySelector(".msg-acts")).opacity === "1"`, "shown while the keyboard is on it");
        }
        if (await page.eval(`!!document.activeElement?.closest(".msg-composer")`)) break;
      }
      await page.eval(`document.getElementById("walk-from").remove()`);
      return stops;
    };
    const receipt = /^Delivered \d{1,2}:\d\d/;
    const first = await walk();
    assert.equal(first[answer]?.length, 1, "one stop for the answer");
    assert.match(first[answer][0], receipt, "its delivery and its time");
    assert.match(first[ask]?.[0] ?? "", /^\d{1,2}:\d\d/, "the question's time too");
    assert.deepEqual(first[skin], ["More for this message"], "the skin's dots are its stop while Undo is offered");
    // its Undo runs out, and the dots with it
    await page.eval(`(${runClockAt.toString()})(120001)`);
    await seed("Bring a coat.");
    await page.waitFor(`!${rowOf(skin)}.querySelector(".msg-acts button")`, "no dots left", 20_000);
    const after = await walk();
    assert.equal(after[skin]?.length, 1);
    assert.match(after[skin][0], receipt);
    assert.match(after[answer][0], receipt);
  } finally { assert.equal((await a.api.put("/os/api/features", { crew: true })).status, 200); }
});

test("an older peer allows local cancellation only until handoff", { skip }, async t => {
  const peer = standIn("Aster");
  const { link: other } = await linkedTo(a, peer);
  const send = (text: string) => a.api.post(root + "/people/" + other + "/text", { text });
  await send("Keep this local.");
  const page = await open(t, a, "", other);
  await takeBack(page);
  await taken(page);
  await send("This one was picked up.");
  await call(a.box.base, "/inbox", { link: other, sign: peer.sign }, {});
  await page.goto(a.box.base + "/?view=messages&person=" + other);
  await page.waitFor(el(last) + '?.innerText.includes("picked up")', "legacy delivery");
  await menu(page, false);
});

async function pictures(count: number) {
  const images = await Promise.all(["#126f76", "#8066a3", "#c96d4e"].slice(0, count).map(async (sky, i) => {
    const svg = `<svg width="720" height="480" xmlns="http://www.w3.org/2000/svg">
      <rect width="720" height="480" fill="${sky}"/><circle cx="${153 + i * 133}" cy="160" r="94" fill="#fbd283"/>
      <path fill="#233c56" d="M0 310L260 125L390 240L590 100L720 210V480H0Z"/>
      <path fill="#80cfca" d="M0 300H720V480H0Z"/><path fill="#fae9a4" d="M140 320h300l-230 10h140l-110 22Z"/>
      <path fill="#153a46" d="M0 280L120 350L380 420L720 324V480H0Z"/></svg>`;
    return sharp(Buffer.from(svg)).png().toBuffer();
  }));
  const files = images.map((bytes, i) => ({ name: ["Lake.png", "Meadow.png", "Sunset.png"][i], mime: "image/png", size: bytes.length }));
  const note = "The lake series";
  let id: string;
  if (count === 1) {
    const r = await a.api.post(path() + "/upload", { ...files[0], note, data: images[0].toString("base64"), offset: 0, sendResult: true });
    id = r.data.id;
  } else {
    const operation = randomUUID();
    const send = async (action: string, extra = {}) =>
      (await a.api.post(path() + "/album", { operation, action, files, note, ...extra })).data;
    const { slots } = await send("begin");
    for (const [i, slot] of slots.entries()) {
      const result = await send("part", { transfer: slot.transfer, seq: 0, data: images[i].toString("base64") });
      assert.equal(result.done, true);
    }
    id = (await send("finish")).item.id;
  }
  await until(async () => !!await item(b, link, id), Boolean, "picture delivery");
  return id;
}

const recordUrls = `(() => {
  const revoke = URL.revokeObjectURL.bind(URL);
  window.revoked = new Set();
  URL.revokeObjectURL = url => { window.revoked.add(url); revoke(url); };
})()`;
for (const count of [3, 1]) test(`withdraw ${count} pictures from Shared while the recipient is viewing them`, { skip }, async t => {
  const id = await pictures(count);
  const sender = await open(t, a);
  const recipient = await open(t, b, recordUrls);
  await recipient.mouse(el(".msg-shared"));
  await recipient.waitFor(el(".msg-earlier"), "Shared");
  if (count === 1) {
    // (a picture on its own is a small copy in the chat like the ones in a set, and one press opens it)
    await recipient.waitFor(el(last + ' .ms-shot[aria-label="Lake.png"] img') + "?.naturalWidth", "the picture's small copy");
    await recipient.click(el(last + " .ms-shot"));
  } else {
    const stills = `[...document.querySelectorAll("${last} .ms-shot img")].filter(img => img.naturalWidth).length === 3`;
    for (const page of [sender, recipient]) await page.waitFor(stills, "actual album stills");
    await recipient.click(el(last + ' [aria-label="Picture 2 of 3"]'));
  }
  await recipient.waitFor(el(".mv-item img") + "?.naturalWidth === 720", "open viewer");
  await recipient.eval(`window.shown = [...document.querySelectorAll("${last} img, .mv-item img")].map(i => i.src)`);
  const reads = () => recipient.sent.filter(url => url.includes("/items/" + id + "/") && /\/(album|media)\?/.test(url)).length;
  const loaded = reads();
  assert.ok(loaded >= (count === 1 ? 1 : 4));
  await menu(sender);
  if (count > 1) {
    await proof(sender, "menu-pictures");
    await proof(sender, "menu-pictures-dark", "dark");
  }
  await sender.mouse(undo);
  await taken(sender);
  await recipient.waitFor(`!${el(".media-viewer")} && !document.body.innerText.includes("The lake series")
    && shown.every(url => revoked.has(url))`, "viewer closed, URLs revoked and caption gone");
  await recipient.click(el(".msg-shared"));
  await taken(recipient, "Juniper");
  await recipient.eval('dispatchEvent(new Event("messages-live"))');
  await recipient.settle();
  assert.equal(reads(), loaded);
});

test("an open agent review is withdrawn with its original", { skip }, async t => {
  const id = await seed("The arch is ready.");
   const page = await open(t, b, `(() => {
     const get = window.fetch;
     window.release = [];
     window.fetch = async (url, init) => {
       if (window.hold && url.endsWith("/people/${link}")) await new Promise(resolve => release.push(resolve));
       return get(url, init);
     };
   })()`);
  await page.waitFor(el(last + " .ma-agent"), "review action");
  await page.click(el(last + " .ma-agent"));
  await page.waitFor(el(".ma-dialog blockquote"), "draft review");
   await page.eval("window.hold = true");
   await withdraw(id);
  await page.waitFor(`!${el(".ma-dialog")} && document.body.innerText.includes("That message was taken back.")`, "review withdrawn");
  await page.eval("window.hold = false; release.forEach(resume => resume())");
   await taken(page, "Juniper");
   assert.ok(!await page.eval('document.body.innerText.includes("The arch is ready.")'));
  assert.ok(!page.sent.some(x => x.includes("/stream ") && x.startsWith("POST")));
});

test("withdrawal aborts a file copy before it reaches the agent draft", { skip }, async t => {
  const id = await pictures(1);
  const page = await open(t, b, `(() => {
    const get = window.fetch;
    window.fetch = async (url, init) => {
      if (!url.includes("/items/${id}/media?")) return get(url, init);
      window.reading = true;
      return new Promise((_, reject) => init.signal.addEventListener("abort", () => {
        window.stopped = true;
        reject(init.signal.reason);
      }));
    };
  })()`);
  await page.waitFor(el(last + " .ma-agent"), "review action");
  await page.click(el(last + " .ma-agent"));
  await page.waitFor(el(".ma-dialog select"), "agent list");
  await page.eval(`(() => {const select = ${el(".ma-dialog select")}; select.selectedIndex = 1;
    select.dispatchEvent(new Event("change", { bubbles: true }));})()`);
  await page.click(el('.ma-dialog input[type="checkbox"]'));
  await page.click(el(".ma-dialog .primary"));
  await page.waitFor("window.reading", "copy started");
  await withdraw(id);
  await taken(page, "Juniper");
  await page.waitFor(`window.stopped && !${el(".ma-dialog")} && document.body.innerText.includes("That message was taken back.")`, "copy stopped");
  assert.ok(!page.sent.some(x => x.includes("/upload ") || x.includes("/stream ") && x.startsWith("POST")));
});

test("an unsent copy in Crew follows its source after leaving Messages", { skip }, async t => {
  const id = await seed("Check this sample.");
  const page = await open(t, b);
  await page.waitFor(el(last + " .ma-agent"), "review action");
  await page.click(el(last + " .ma-agent"));
  await page.waitFor(el(".ma-dialog select"), "choose recipient");
  await page.eval(`(() => {const select = ${el(".ma-dialog select")}; select.selectedIndex = 1;
    select.dispatchEvent(new Event("change", { bubbles: true }));})()`);
  await page.click(el(".ma-dialog .primary"));
  const remove = el('[aria-label="Remove forwarded material"]');
  await page.waitFor(remove, "unsent draft");
  await withdraw(id);
  await page.waitFor(`!${remove} && document.body.innerText.includes("That message was taken back.")`, "draft withdrawn");
  assert.ok(!page.sent.some(x => x.includes("/stream ") && x.startsWith("POST")));
});

test("a late preview, mailbox read and thread read cannot bring a withdrawn link back", { skip }, async t => {
  const id = await seed("Route map https://trail.example.test/route");
  const page = await open(t, b, `(() => {
    const get = window.fetch;
    window.release = [];
    window.held = new Set();
    window.fetch = async (url, init) => {
      if (url.endsWith("/preview")) {
        held.add("preview");
        await new Promise(resolve => release.push(resolve));
        window.previewDone = true;
        return Response.json({ error: "That message was taken back, so nothing was kept." }, {status:409});
      }
      const hold = window.hold && (url.endsWith("/messages") || url.endsWith("/people/${link}"));
      const r = await get(url, init);
      if (!hold) return r;
      held.add(url);
      await new Promise(resolve => release.push(resolve));
      return r;
    };
  })()`);
  await page.click(action("Show preview"));
  await page.eval('window.hold = true; dispatchEvent(new Event("messages-live"))');
  await page.waitFor("held.size === 3", "three responses in flight");
  await page.eval("window.hold = false");
  await withdraw(id);
  await taken(page, "Juniper");
  await page.eval("release.forEach(resume => resume())");
  await page.waitFor("previewDone", "late preview completed");
  await page.settle();
  assert.ok(!await page.eval('document.body.innerText.includes("trail.example.test")'));
  assert.ok(!await page.eval('document.body.innerText.includes("nothing was kept")'));
  await page.click(el(".msg-shared"));
  await page.waitFor(el(".msg-earlier"), "filtered thread");
  assert.ok(!await page.eval(el(".msg-card")));
});

test("a lost reply is checked by the same operation, never posted again", { skip }, async t => {
  const id = await seed("Use the smaller folder.");
  const page = await open(t, a, `(() => {
    const get = window.fetch;
    window.requests = [];
    window.release = [];
    window.fetch = async (url, init) => {
      if (url.endsWith("/items/${id}/undo")) {
        const body = JSON.parse(init.body);
        requests.push(body);
        if (body.lookup) {
          const r = await get(url, init);
          window.hold = false;
          return r;
        }
        window.hold = true;
        const r = await get(url, init);
        await r.json();
        throw new Error("Lost answer");
      }
      const hold = window.hold && (url.endsWith("/messages") || url.endsWith("/people/${link}"));
      const r = await get(url, init);
      if (hold) await new Promise(resolve => release.push(resolve));
      return r;
    };
  })()`);
  await takeBack(page);
  const check = action("Check again");
  await page.waitFor(check, "lookup only");
  await page.waitValue(el(last + " .msg-failed span") + "?.textContent",
    "Check the chat to see if this was taken back.", "uncertain words");
  await proof(page, "check-again");
  await proof(page, "check-again-dark", "dark");
  await page.resize({ width: 390, height: 844 }, { mobile: true });
  await page.touchOnly();
  await page.waitFor(el(".msg-back"), "phone layout");
  await page.eval('document.querySelector(".side-scrim")?.click()');
  await page.settle();
   await page.eval(`${check}.scrollIntoView({ block: "center" })`);
   await page.waitFor(`(() => {
     const prompt = ${el(last + " .msg-failed")}.getBoundingClientRect();
     const box = ${el(".msg-scroll")}.getBoundingClientRect();
     return prompt.top >= box.top && prompt.bottom <= box.bottom;
   })()`, "the whole recovery prompt is in view");
  await proof(page, "check-again-narrow");
  await proof(page, "check-again-narrow-dark", "dark");
  await page.tap(check);
  await taken(page);
  await page.eval("release.forEach(resume => resume())");
  await page.settle();
  await taken(page);
  assert.ok(await page.eval(`requests.length === 2 && requests[0].operation === requests[1].operation &&
    /^[a-f0-9-]{36}$/.test(requests[0].operation) && !requests[0].lookup && requests[1].lookup === true`));
  assert.equal(page.sent.filter(call => call.includes("/items/" + id + "/undo ")).length, 2);
  assert.equal((await item(b, link, id)).removed, true);
  await proof(page, "confirmed-narrow", "dark");
});

for (const late of [false, true]) test(`an unknown lookup allows an explicit retry ${late ? "after" : "inside"} the window`, { skip }, async t => {
  const id = await seed("Mark the lower level.");
  const page = await open(t, a, `(() => {
    const get = window.fetch;
    window.requests = [];
    window.fetch = async (url, init) => {
      if (!url.endsWith("/items/${id}/undo")) return get(url, init);
      const body = JSON.parse(init.body);
      requests.push(body);
      if (requests.length === 1) return Response.json({ status: "accepted", item: { removed: true } });
      await new Promise(resolve => window.continueUndo = resolve);
      if (${late} && !body.lookup) return Response.json({ status: "refused", reason: "expired" });
      return get(url, init);
    };
  })()`);
  await takeBack(page);
  const check = action("Check again");
  await page.waitFor(check, "malformed receipt");
  await page.click(el(".msg-shared"));
  await page.waitFor("!" + check, "filtered out");
  await page.click(el(".msg-shared"));
  await page.waitFor(check, "lookup survives remount");
  const run = async (button: string, label: string) => {
    const before = await page.eval(el(last + " .msg-failed span") + ".textContent");
    await page.mouse(button);
    await page.waitFor("window.continueUndo", "request in flight");
    await page.settle();
    assert.equal(await page.eval(el(last + " .msg-failed span") + "?.textContent"), before);
    assert.ok(await page.eval(action(label) + "?.disabled"));
    await page.eval("window.continueUndo(); window.continueUndo = undefined");
  };
  await run(check, "Check again");
  const retry = el(last + " .msg-failed button");
  await page.waitValue(retry + "?.textContent", "Try again", "deliberate retry");
  await page.waitValue(el(last + " .msg-failed span") + "?.textContent", "Your OS didn’t get the take-back.", "missing receipt");
  if (!late) {
    await variants(page, "try-again");
    assert.ok(await page.eval(`(() => {
      const [words, button] = ${el(last + " .msg-failed")}.children;
      return words.getBoundingClientRect().bottom > button.getBoundingClientRect().top;
    })()`), "Try again sits beside the sentence on a wide screen");
  }
  await menu(page, false);
  await page.press("Escape");
  assert.ok(await page.eval('requests.length === 2 && requests[1].lookup === true'));
  if (late) await page.eval(`(${runClockAt.toString()})(120001)`);
  await run(retry, "Try again");
  if (late) {
    await page.waitValue(el(last + " .msg-failed") + "?.textContent", "It’s too late to take this back.", "OS deadline");
    assert.ok(await page.eval(el(last) + '.innerText.includes("Mark the lower level.")'));
  } else await taken(page);
  assert.ok(await page.eval('requests.length === 3 && requests.every(r => r.operation === requests[0].operation) && !requests[2].lookup'));
});

test("a vanished offer reports the current reason or a plain retry sentence", { skip }, async t => {
  const id = await seed("Use the top shelf.");
  const page = await open(t, a, `(() => {
    const get = window.fetch;
    window.fetch = async (url, init) => {
      const r = await get(url, init);
      if (!window.moved || !url.endsWith("/people/${link}")) return r;
      const data = await r.json();
      const row = data.items.find(row => row.id === "${id}");
      row.undo = window.moved === "identity" ? {state:"failed", reason:"identity"} : undefined;
      window.updated = true;
      return Response.json(data);
    };
  })()`);
  for (const reason of ["identity", "gone"]) {
    await menu(page);
    await page.eval(`window.moved = "${reason}"; window.updated = false; dispatchEvent(new Event("messages-live"))`);
    await page.waitFor("window.updated", "the offer changed");
    await page.settle();
    await page.mouse(undo);
    await page.waitValue(el(last + " .msg-failed") + "?.textContent",
      reason === "identity" ? "Check their identity before taking this back." : "Couldn’t take it back. Try again.", "reason on click");
    if (reason === "identity") {
      await page.goto(a.box.base + "/?view=messages&person=" + link);
      await page.waitFor(el(last + " .msg-text"), "restored offer");
    }
  }
  assert.ok(!page.sent.some(call => call.includes("/undo ")));
});

test("a refusal leaves the message intact. No raw failures or additional steps", { skip }, async t => {
  await seed("Leave both samples here.");
  const page = await open(t, a, `(() => {
    const get = window.fetch;
    window.fetch = async (url, init) => {
      if (!url.endsWith("/undo")) return get(url, init);
      if (typeof window.refusal === "number") return Response.json({error:"raw fixture"}, {status:window.refusal});
      return Response.json({ status:"refused", reason:window.refusal });
    };
  })()`);
  for (const [reason, words] of [
    ["identity", "Check their identity before taking this back."],
    ["destination", "This chat can’t take messages back right now."],
    ["wrong-side", "Couldn’t take it back. Try again."],
    ["queue", "Your OS couldn’t take it back right now. Try again in a moment."],
    ["restricted", "Couldn’t take it back. Try again."],
    ["storage", "Your OS couldn’t take it back right now. Try again in a moment."],
    ["send-changed", "Couldn’t take it back. Try again."],
    [401, "Only the owner's own sign-in opens Messages."],
    ["expired", "It’s too late to take this back."],
    [403, "Only the owner's own sign-in opens Messages."],
    ["unsupported", "Cedar’s OS can’t take messages back yet."],
  ] as const) {
    await page.eval(`window.refusal = ${JSON.stringify(reason)}`);
    await takeBack(page);
    await page.waitValue(el(last + " .msg-failed") + "?.textContent", words, "plain refusal");
    assert.equal(await page.eval(el(last + " .msg-text") + ".textContent"), "Leave both samples here.");
    assert.ok(!await page.eval('document.body.innerText.includes("raw fixture")'));
  }
  await proof(page, "refusal");
});

async function separatePair(t: TestContext) {
  const env = { BWOS_DIST: dist, BWOS_USERS: "", BWOS_MESSAGES_AWAY_MS: "500" };
  const host = await side("Spruce", env);
  t.after(async () => { await stop(host.srv); rmSync(host.box.dir, { recursive: true, force: true }); });
  const sender = await side("Birch", env);
  t.after(async () => { await stop(sender.srv); rmSync(sender.box.dir, { recursive: true, force: true }); });
  const invite = await host.api.post(root + "/invites", { url: host.box.base });
  const id = (await sender.api.post(root + "/join", yesJoin(invite.data.code))).data.person.id;
  const chat = root + "/people/" + id;
  await host.api.post(chat + "/accept");
  await until(async () => !!(await person(sender, id))?.undo, Boolean, "Undo offered");
  const send = async (text: string) => {
    const msg = (await sender.api.post(chat + "/text", { text })).data.item.id;
    await until(async () => !!await item(host, id, msg), Boolean, "delivered before disconnect");
    return msg as string;
  };
  return { host, sender, id, chat, send };
}

test("the OS refuses a late click and the refreshed menu drops Undo even with a slow browser clock", { skip }, async t => {
  const { sender, id, chat, send } = await separatePair(t);
  const msg = await send("Drop off the samples.");
  // Keep the old offer on screen until the click, without intercepting any reply.
  const page = await open(t, sender, `window.EventSource = class extends EventSource {
    constructor(...args) { super(...args); this.addEventListener("hello", () => this.close()); }
  }`, id);
  await menu(page);
  await stop(sender.srv);
  sender.srv = await start(sender.box, { ...sender.env, [CLOCK_ENV]: "121000",
    NODE_OPTIONS: "--import=" + new URL("./clock-on.ts", import.meta.url).href });
  assert.equal((await item(sender, id, msg)).undo.reason, "expired");
  await page.mouse(undo);
  await page.waitValue(el(last + " .msg-failed") + "?.textContent", "It’s too late to take this back.", "real late refusal");
  assert.equal(page.sent.filter(call => call.includes(chat + "/items/" + msg + "/undo ")).length, 1);
  await page.goto(sender.box.base + "/?view=messages&person=" + id);
  await page.waitValue(el(last + " .msg-text") + "?.textContent", "Drop off the samples.", "expired message intact");
  await menu(page, false);
});

test("an identity warning from the other OS suppresses Undo and a failed wait stays hidden", { skip }, async t => {
  const { host, sender, id, chat, send } = await separatePair(t);
  const intact = await send("Keep the first sample.");
  const msg = await send("The identity check comes first.");
  const page = await open(t, sender, "", id);
  await stop(host.srv);
  await takeBack(page);
  await page.waitFor(line + '?.innerText.includes("Waiting for their OS")', "waiting for the stopped peer", 20000);
  // A replacement OS at the same address knows this link but has its own
  // identity. Let both OSes detect and report the mismatch themselves.
  const data = join(host.box.dir, "replacement");
  mkdirSync(join(data, "messages"), { recursive: true, mode: 0o700 });
  copyFileSync(join(host.data, "messages", "links.json"), join(data, "messages", "links.json"));
  host.srv = await start(host.box, { ...host.env, BWOS_DATA: data });
  await host.api.post(root + "/invites", { url: host.box.base });
  await until(async () => !!(await person(sender, id))?.mismatch, Boolean, "changed identity");
  assert.deepEqual((await item(sender, id, msg)).undo, {state:"failed", reason:"identity"});
  assert.equal((await sender.api.get(chat)).status, 200);
  await page.waitFor(el(".msg-banner.alert"), "identity warning");
  await page.waitFor(line + '?.innerText.includes("Their OS hasn’t confirmed it.")', "failed wait");
  await menu(page, false, `[data-message-row="${intact}"]`);
  await proof(page, "identity-warning");
  await page.press("Escape");
  await variants(page, "sender-unconfirmed");
  assert.ok(!await page.eval('document.body.innerText.includes("The identity check comes first.")'));
});

for (const fail of [false, true]) test(`a gap and reconnect rebuild in place when the earlier read ${fail ? "fails" : "succeeds"}`, { skip }, async t => {
  await seed("Leave the paint samples on the shelf.");
  const page = await open(t, a, `(() => {
    const get = window.fetch;
    window.calls = 0;
    window.fetch = async (url, init) => {
      const r = await get(url, init);
      if (!url.endsWith("/people/${link}")) return r;
      const data = await r.json();
      if (window.pause && ++window.calls === 1) {
        await new Promise(resolve => window.resume = resolve);
        window.finished = true;
        if (${fail}) throw new TypeError("Dropped connection");
        data.items.at(-1).text = "Obsolete answer";
      }
      if (window.gap) {
        data.person.undoRevision = 300;
        data.undoIds = [];
      }
      window.drawn = (window.drawn || 0) + 1;
      return Response.json(data);
    };
  })()`);
  const field = el(".msg-composer textarea");
  await page.fill(field, "Keep this note.");
  await page.click(el(last + " .ma-agent"));
  await page.waitFor(el(".ma-dialog blockquote"), "review");
  await page.eval(`window.original = ${el(last)}; window.dialog = ${el(".ma-dialog")};
    window.pause = true; window.gap = true; dispatchEvent(new Event("messages-live"))`);
  await page.waitFor("window.calls === 1 && window.resume", "active read");
  await page.eval(`window.before = window.drawn; dispatchEvent(new Event("notify-hello"))`);
  await page.waitFor("window.calls === 2 && window.drawn > window.before", "new read before the old one finishes", 3000);
  assert.ok(await page.eval(`original.isConnected && dialog.open && ${field}.value === "Keep this note."`));
  await page.eval("window.pause = false; window.resume()");
  await page.waitFor("window.finished", "old read finished");
  await page.settle();
  assert.ok(await page.eval(`original.isConnected && dialog.open && ${field}.value === "Keep this note."`));
  assert.ok(!await page.eval('document.body.innerText.includes("Obsolete answer") || !!document.querySelector(".msg-banner.alert")'));
  await page.click(action("Cancel"));
  await plus(page, "Photo or File");
  await page.waitFor(el(".ms-pick input[multiple]"), "album composer");
  const image = (await sharp({ create: { width: 24, height: 16, channels: 3, background: "#126f76" } }).png().toBuffer()).toString("base64");
  await page.eval(`(() => {
    const input = document.querySelector(".ms-pick input"), transfer = new DataTransfer();
    for (const name of ["Lake.png", "Grove.png"]) transfer.items.add(new File([Uint8Array.from(atob("${image}"), c => c.charCodeAt(0))], name, { type: "image/png" }));
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await page.waitFor('document.querySelectorAll(".ms-tray-item").length === 2', "two pending files");
  await page.fill(el(".msg-form textarea"), "Keep this caption.");
  await page.eval(`window.gap = false; window.before = window.drawn; dispatchEvent(new Event("notify-hello"))`);
  await page.waitFor("window.drawn > window.before", "reconnected chat");
  await page.settle();
  assert.ok(await page.eval(`original.isConnected && document.querySelectorAll(".ms-tray-item").length === 2 &&
    ${el(".msg-form textarea")}.value === "Keep this caption."`));
});

test("a withdrawal from an earlier page invalidates that page, including an open menu", { skip, timeout: 90_000 }, async t => {
  const id = await seed("Oldest field note.");
  for (let n = 0; n < 51; n++) {
    const reply = await a.api.post(path() + "/text", { text: "Swatch " + (n + 1) });
    assert.equal(reply.status, 200);
  }
  const revision = (await person(a, link)).undoRevision ?? 0;
   const page = await open(t, a, `(() => {
     const get = window.fetch;
     window.fetch = async (url, init) => {
       const r = await get(url, init);
       if (url.endsWith("/people/${link}")) window.revision = (await r.clone().json()).person.undoRevision ?? 0;
       return r;
     };
   })()`);
   const first = `[data-message-row="${id}"]`;
  assert.ok(!await page.eval(el(first)));
  await page.click(action("Show earlier messages"));
  await page.waitFor(el(first), "earlier row");
  await page.eval(`window.oldest = ${el(first)}; const scroller = ${el(".msg-scroll")};
    scroller.scrollTop = 40; window.topBefore = scroller.scrollTop;
    window.revision = -1; dispatchEvent(new Event("notify-hello"))`);
  await page.waitFor("window.revision >= 0", "reconnected thread");
  await page.settle();
  assert.ok(await page.eval(`oldest.isConnected && Math.abs(${el(".msg-scroll")}.scrollTop - topBefore) <= 1`));
  await menu(page, true, first);
  await withdraw(id);
  await page.waitFor(`!${el(first)} && !${el(".ctx-menu")} && !!${action("Show earlier messages")}`, "old page and stale actions gone");
  // Confirmation is another revision. Wait for it before asking for the older page again.
   await page.waitFor("window.revision >= " + (revision + 2), "confirmation seen by the browser", 20_000);
   await page.settle();
  await page.click(action("Show earlier messages"));
  await page.waitFor(el(".msg-item[role=note]"), "removed line on the new page");
  assert.ok(!await page.eval('document.body.innerText.includes("Oldest field note.")'));
});

test("the first hello keeps a slow mailbox read", { skip }, async t => {
  await seed("Hold the mailbox.");
  const page = await open(t, a, `(() => {
    window.reads = 0;
    const get = window.fetch;
    window.fetch = async (url, init) => {
      if (url.endsWith("/api/messages") && ++window.reads === 1)
        await new Promise(resolve => window.release = resolve);
      return get(url, init);
    };
  })()`);
  await sleep(350);
  assert.equal(await page.eval("window.reads"), 1);
  await page.eval("window.release()");
  await page.waitFor(el(".msg-row"), "first mailbox");
});

test("Messages enabled after the first hello resets on the next connection", { skip }, async t => {
  await seed("Changing connections.");
  const page = await chrome.newPage({ width: 1280, height: 1000 });
  t.after(async () => { await page.close(); assert.deepEqual(page.errors, []); });
  await page.cookie({ name: "bwos", value: TOKEN, url: a.box.base });
  await page.init(`(() => {
    window.EventSource = class extends EventSource {
      constructor(...args) { super(...args); if (args[0].includes("/notify/stream")) window.stream = this; }
    };
    addEventListener("notify-hello", e => { window.connected = true; window.reconnect = e.detail?.reconnect; });
    const get = window.fetch;
    window.fetch = async (url, init) => {
      const r = await get(url, init);
      if (!url.endsWith("/api/messages") || window.reconnect) return r;
      const data = await r.json();
      const person = data.people.find(p => p.id === "${link}");
      person.name = "Before restart";
      person.undoRevision = 800;
      return Response.json(data);
    };
  })()`);
  await a.api.put("/os/api/features", { messages: false });
  try {
    await page.goto(a.box.base + "/?view=command");
    await page.waitFor("window.connected", "stream before Messages");
    assert.ok(!page.sent.some(r => r.includes("/api/messages ")));
  } finally { await a.api.put("/os/api/features", { messages: true }); }
  const messages = el('.act-btn[aria-label="Messages"]');
  await page.waitFor(messages, "Messages switched on");
  await page.click(messages);
  await page.waitFor(el('.msg-row[title^="Before restart"]'), "old summary");
  await page.eval('stream.dispatchEvent(new MessageEvent("hello", {data:"{}"}))');
  assert.equal(await page.eval("window.reconnect"), true);
  await page.waitFor(el('.msg-row[title^="Cedar"]'), "lower revision after restart");
});

test("an older page at the same revision as page one must still meet the newer mailbox minimum", { skip }, async t => {
  await seed("First page of samples.");
  await seed("Next page of samples.");
  const page = await open(t, a, `(() => {
    const get = window.fetch;
    window.fetch = async (url, init) => {
      const r = await get(url, init);
      if (url.includes("/people/${link}?before=") && window.pause) {
        window.pause = false;
        await new Promise(resolve => window.release = resolve);
      }
      if (!url.endsWith("/api/messages") && !url.endsWith("/people/${link}")) return r;
      const data = await r.json();
      if (data.person) {
        data.items = data.items.slice(-1);
        data.more = true;
        if (window.newer) data.items[0].text = "Refreshed page";
      }
      if (window.newer) {
        const person = data.person ?? data.people.find(p => p.id === "${link}");
        person.undoRevision = (person.undoRevision ?? 0) + 1;
        person.name = "Newer summary";
        if (data.person) data.undoIds = ["another-message"];
      }
      return Response.json(data);
    };
  })()`);
  await page.click(action("Show earlier messages"));
  await page.waitFor('document.body.innerText.includes("First page of samples.")', "earlier row");
  await page.eval('window.pause = true; dispatchEvent(new Event("messages-live"))');
  await page.waitFor("window.release", "earlier page in flight");
  await page.eval('window.newer = true; dispatchEvent(new CustomEvent("messages-live", {detail:{person:"other"}}))');
  await page.waitValue(el(".msg-name") + "?.textContent", "Newer summary", "higher mailbox revision");
  await page.eval("window.release()");
  await page.waitValue(el(last + " .msg-text") + "?.textContent", "Refreshed page", "stale pages reread", 3000);
});

test("Copy reports success and failure in the message menu", { skip }, async t => {
  await seed("Bring the samples with you.");
  const page = await open(t, a, `(() => {
    navigator.clipboard.writeText = async text => {
      if (window.blockCopy) throw new Error("Unavailable");
      window.copied = text;
    };
    document.execCommand = () => false;
  })()`);
  await menu(page);
  await page.mouse(action("Copy"));
  await page.waitValue("window.copied", "Bring the samples with you.", "copied words");
  await page.waitFor('document.body.innerText.includes("Copied.")', "success toast", 2000);
  await proof(page, "copied");
  await page.eval("window.blockCopy = true");
  await menu(page);
  await page.mouse(action("Copy"));
  await page.waitFor('document.body.innerText.includes("Couldn’t copy it. Select the text and copy it yourself.")', "failure toast");
});

test("a failed send still has a readable sentence and retry button at both widths", { skip }, async t => {
  const page = await chrome.newPage({ width: 1280, height: 800 });
  t.after(async () => { await page.close(); assert.deepEqual(page.errors, []); });
  await page.cookie({ name: "bwos", value: TOKEN, url: a.box.base });
  await page.goto(a.box.base + "/?demo&view=messages&person=demo-sam-000000001");
  await page.waitFor(el(".msg-item.failed .msg-failed button"), "failed send");
  await page.resize({ width: 390, height: 844 }, { mobile: true });
  await page.waitFor(el(".msg-back"), "narrow failed send");
  await page.settle();
  assert.ok(await page.eval(`(() => {
    const [words, button] = ${el(".msg-item.failed .msg-failed")}.children;
    return words.getBoundingClientRect().bottom > button.getBoundingClientRect().top;
  })()`), "the failed send keeps its button beside the words at 390 px");
  await page.resize({ width: 1280, height: 800 });
  await page.waitFor("!" + el(".msg-back"), "wide failed send");
  await variants(page, "failed-send");
});

// Stop just the final steps into Crew. The source checks still read the loopback OS.
const draftButton = el('[aria-label="Remove forwarded material"]');
const checkForward = `(() => {
  const get = window.fetch;
  window.checks = window.uploads = window.sessions = window.sends = 0;
  addEventListener("messages-live", e => { if (window.disconnected) e.stopImmediatePropagation(); });
  window.fetch = async (url, init) => {
    if (url.includes("/people/") && url.includes("?limit=1&before=")) {
      window.checks++;
      if (window.offline) throw new TypeError("Offline");
      const r = await get(url, init);
      if (window.stale) {
        window.stale = false;
        const data = await r.json();
        data.person.undoRevision--;
        data.items = [];
        return Response.json(data);
      }
      return r;
    }
    if (url.includes("/library/upload?")) {
      window.uploads++;
      return Response.json({error: "Try later."}, {status: 503});
    }
    if (init?.method === "POST" && url.endsWith("/sessions")) {
      window.sessions++;
      if (window.holdSession) await new Promise(resolve => window.resume = resolve);
      return Response.json({id: "new-chat"});
    }
    if (init?.method === "POST" && url.endsWith("/stream")) {
      window.sends++;
      return Response.json({}, {status: 503});
    }
    return get(url, init);
  };
})()`;
async function review(page: Page, file = false) {
  await page.click(el(last + " .ma-agent"));
  await page.waitFor(el(".ma-dialog select"), "review forwarded material");
  await page.eval(`(() => {const select = ${el(".ma-dialog select")}; select.selectedIndex = 1;
    select.dispatchEvent(new Event("change", { bubbles: true }));})()`);
  if (file) await page.click(el('.ma-dialog input[type="checkbox"]'));
}
async function draft(page: Page, file = false) {
  await review(page, file);
  await page.click(el(".ma-dialog .primary"));
  await page.waitFor(draftButton, "forward in Crew");
  await page.waitFor("window.checks > 0", "initial check");
  await page.settle();
}

test("a stale forward check rereads the source before deciding. Offline checks keep the draft and watcher", { skip }, async t => {
  const old = await seed("Yellow paper.");
  await withdraw(old);
  await until(async () => !!(await item(b, link, old))?.removed, Boolean, "first revision");
  const id = await seed("Green paper.");
  const page = await open(t, b, checkForward);
  await draft(page);
  await page.eval('window.stale = true; window.checks = 0; dispatchEvent(new Event("messages-live"))');
  await page.waitFor("window.checks === 2", "stale source read once more", 2000);
  await page.settle();
  assert.ok(await page.eval("!!" + draftButton));
  await page.eval('window.offline = true; window.checks = 0; document.dispatchEvent(new Event("visibilitychange"))');
  await page.waitFor("window.checks > 0", "passive check");
  await page.settle();
  assert.ok(await page.eval("!!" + draftButton));
  await page.eval("window.offline = false");
  await withdraw(id);
  await page.waitFor("!" + draftButton, "watcher still withdraws the copy");
});

test("a failed passive forward check leaves the open review watching", { skip }, async t => {
  const id = await seed("Ivory paper.");
  const page = await open(t, b, checkForward);
  await review(page);
  await page.eval('window.offline = true; dispatchEvent(new Event("messages-live"))');
  await page.waitFor("window.checks > 0", "review offline");
  await page.settle();
  assert.ok(await page.eval("!!" + el(".ma-dialog[open]")));
  await page.eval('window.offline = false; window.checks = 0; dispatchEvent(new Event("messages-live"))');
  await page.waitFor("window.checks > 0", "review still watching", 2000);
  await withdraw(id);
  await page.waitFor("!" + el(".ma-dialog"), "review withdrawn");
});

test("a forward checks before creating a new chat and fails closed when offline", { skip }, async t => {
  await seed("New print.");
  const page = await open(t, b, checkForward);
  await draft(page);
  await page.eval("window.offline = true");
  await page.click(el(".send-split .primary"));
  await page.waitFor("!" + draftButton, "unverified send stopped");
  assert.deepEqual(await page.eval("[sessions, sends]"), [0, 0]);
});

test("a forward withdrawn during session creation cannot be sent", { skip }, async t => {
  const id = await seed("New ink.");
  const page = await open(t, b, checkForward);
  await draft(page);
  await page.eval("window.holdSession = true");
  await page.click(el(".send-split .primary"));
  await page.waitFor("window.resume", "session creation");
  await withdraw(id);
  await page.waitFor("!" + draftButton, "draft withdrawn");
  await page.eval("window.resume()");
  await page.settle();
  assert.deepEqual(await page.eval("[sessions, sends]"), [1, 0]);
});

for (const retry of [false, true]) test(`a forwarded file needs verification before ${retry ? "retry" : "upload"}`, { skip }, async t => {
  await pictures(1);
  const page = await open(t, b, checkForward);
  await review(page, true);
  if (!retry) await page.eval("window.offline = true");
  await page.click(el(".ma-dialog .primary"));
  if (retry) {
    const again = el(".composer-file .link-btn");
    await page.waitFor(again, "failed upload");
    await page.eval("window.offline = true");
    await page.click(again);
  }
  await page.waitFor('document.body.innerText.includes("Pick the message again before sending this draft.")', "unverified upload stopped", 3000);
  assert.equal(await page.eval("uploads"), retry ? 1 : 0);
  assert.ok(!await page.eval(draftButton));
});

test("a forward taken back before Send creates no session even if the live event was missed", { skip }, async t => {
  const id = await seed("Last print.");
  const page = await open(t, b, checkForward);
  await draft(page);
  await page.eval("window.disconnected = true");
  await withdraw(id);
  await until(async () => !!(await item(b, link, id))?.removed, Boolean, "taken back off screen");
  assert.ok(await page.eval("!!" + draftButton));
  await page.click(el(".send-split .primary"));
  await page.waitFor("!" + draftButton, "taken-back forward discarded");
  assert.deepEqual(await page.eval("[sessions, sends]"), [0, 0]);
});

test("a shared skin never offers raw Copy or empty dots, and its outgoing offer still works", { skip }, async t => {
  await seed(envelope(examples[0]));
  const recipient = await open(t, b);
  const more = el(last + ' [aria-label="More for this message"]');
  await recipient.waitFor(action("Preview Sea Glass"), "shared skin");
  assert.equal(await recipient.eval("!!" + more), false);
  const sender = await open(t, a);
  await menu(sender);
  assert.equal(await sender.eval("!!" + action("Copy")), false);
  assert.equal(await sender.eval('document.querySelectorAll(".ctx-menu .ctx-item").length'), 1);
  await sender.mouse(undo);
  await taken(sender);
});

test("an unnamed person has the same fallback in an Undo refusal as the chat header", { skip }, async t => {
  await seed("Check the date.");
  const page = await open(t, a, `(() => {
    const get = window.fetch;
    window.fetch = async (url, init) => {
      if (url.endsWith("/undo")) return Response.json({status:"refused", reason:"unsupported"});
      const r = await get(url, init);
      if (!url.endsWith("/api/messages") && !url.endsWith("/people/${link}")) return r;
      const data = await r.json();
      (data.person ?? data.people.find(p => p.id === "${link}")).name = "";
      return Response.json(data);
    };
  })()`);
  await takeBack(page);
  await page.waitValue(el(last + " .msg-failed") + "?.textContent", "Someone’s OS can’t take messages back yet.", "name fallback", 2000);
});

test("the first hello catches a chat forgotten after its initial read but before the stream opened", { skip }, async t => {
  const { link: other } = await linkedTo(a, standIn("Clover"));
  const chat = root + "/people/" + other;
  await a.api.post(chat + "/text", { text: "Forgotten sample." });
  const page = await chrome.newPage({ width: 1280, height: 800 });
  t.after(async () => { await page.close(); assert.deepEqual(page.errors, []); });
  await page.cookie({ name: "bwos", value: TOKEN, url: a.box.base });
  await page.init(`window.EventSource = class extends EventSource {
    constructor(...args) {
      super(...args);
      if (!args[0].includes("/notify/stream")) return;
      this.addEventListener("hello", event => {
        event.stopImmediatePropagation();
        window.connect = () => this.dispatchEvent(new MessageEvent("hello", { data: event.data }));
      }, { once: true });
      this.addEventListener("messages", event => event.stopImmediatePropagation());
    }
  }`);
  await page.goto(a.box.base + "/?view=messages&person=" + other);
  await page.waitFor(`window.connect && ${el(".msg-text")} && ${el(".msg-row.selected")}`, "initial chat and summary");
  assert.equal((await a.api.del(chat + "?forget=1")).status, 200);
  await page.eval("window.connect()");
  await page.waitFor('!document.querySelector(".msg-text") && !document.body.innerText.includes("Forgotten sample.")', "forgotten chat and summary gone", 3000);
});
