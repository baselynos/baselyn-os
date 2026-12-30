// Messages in a real browser (src/views/messages.tsx, server/messages.ts): two throwaway OSes on loopback, Robin's (the
// host) and Sam's (the caller), linked through the screen itself, then everything a thread shows: texts, link cards (a
// preview only when asked; a YouTube card from the address alone), locked notes (sent and received, opened with a
// deliberate press, the value hidden, then Show and Copy, then "Opened and cleared"), an ask and its answer, the check
// words, the unchecked nudge, Remove, and their OS being away. Then demo mode's Robin and Sam (a message that couldn't be
// delivered, one waiting for their OS, the one-line gap). A computer (1440) and a phone (390, a finger) see each state.
// The secret typed into a locked note is checked to be nowhere in the page's storage, and the box it's typed in to be
// one no browser saves or fills. A view-only sign-in never sees the view. All names, addresses and secrets are made up.
// `npm test` runs it when Chrome is there and skips it, saying why, when it isn't. It keeps pictures in BWOS_SHOTS
// (`<width>-<nn>-<state>-<theme>.png`), or /tmp/bwos-messages-proof when that isn't set; BWOS_SHOTS=off takes none.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { start, stop, TOKEN } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { call, linkedTo, person, sealFrom, side, standIn, thread, until, sleep, CALLER, FAMILY, VIEWER, type Side, type StandIn } from "./messages-kit.ts";
import * as mc from "../server/messages-crypto.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const SHOTS = process.env.BWOS_SHOTS === "off" ? "" : process.env.BWOS_SHOTS || "/tmp/bwos-messages-proof";
const SECRET = "made-up-Secret-7Q2x!"; // never a real one: it's typed into the screen and looked for everywhere after
// a family sign-in only: viewer and caller sign-ins would make these OSes a team space, whose sign-out chip the pictures
// would show (an owner's own OS, like the ones Messages links, has none)
const ENV = { BWOS_MESSAGES_AWAY_MS: "1500", BWOS_MESSAGES_QUIET_MS: "4000", BWOS_USERS: `kin:family:${FAMILY}` };

let dist = "", chrome: Browser | null = null, robin: Side, sam: Side;
const WIDTHS = [{ w: 1440, h: 900, phone: false }, { w: 390, h: 844, phone: true }] as const;
const pages: { sam: Page[]; robin: Page[] } = { sam: [], robin: [] };
let nn = 0;

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  cpSync(join(REPO, "public", "bots"), join(dist, "bots"), { recursive: true });
  chrome = await launch((found as { bin: string }).bin, process.env.CHROME_NO_SANDBOX ? ["--no-sandbox"] : []); // (a box whose kernel keeps Chrome's sandbox from starting)
  [robin, sam] = await Promise.all([side("Robin", { BWOS_DIST: dist, ...ENV }), side("Sam", { BWOS_DIST: dist, ...ENV })]);
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  await chrome?.close().catch(() => {});
  await Promise.all([robin?.srv && stop(robin.srv).catch(() => {}), sam?.srv && stop(sam.srv).catch(() => {})]);
  for (const s of [robin, sam]) if (s?.box?.dir) rmSync(s.box.dir, { recursive: true, force: true });
  if (dist) rmSync(dist, { recursive: true, force: true });
});

async function open(s: Side, link: string, size: { w: number; h: number; phone: boolean }, token = TOKEN) {
  const page = await chrome!.newPage({ width: size.w, height: size.h }, { scale: SHOTS ? 2 : 1, mobile: size.phone });
  if (size.phone) await page.touchOnly();
  await page.cookie({ name: "bwos", value: token, url: s.box.base });
  await page.init(`try { localStorage.removeItem("bwos.layout.v1"); } catch {}`);
  await page.goto(`${s.box.base}/${link}`);
  await page.waitFor(`document.querySelector(".app .activity .act-btn") || document.querySelector(".app")`, "the OS on screen", 20_000);
  return page;
}
const go = async (page: Page, s: Side, link: string) => { await page.front(); await page.goto(`${s.box.base}/${link}`); await page.waitFor(`document.querySelector(".app")`, "the OS on screen", 20_000); };
/** A visible button whose words are exactly these (inside a part of the page, when given). */
const btn = (words: string, inside = "document") => `[...${inside}.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(words)} && b.offsetParent !== null)`;
// (innerText is as drawn: a title the skin writes in capitals reads in capitals)
const seen = async (page: Page, words: string, ms = 10_000) => (await page.front(), page.waitFor(`document.body.innerText.toLowerCase().includes(${JSON.stringify(words.toLowerCase())})`, `“${words}” on screen`, ms));
const view = (page: Page) => page.eval<string>(`document.querySelector(".app").dataset.view`);
/** What the composer's + offers (a picture, stickers, a voice note, a locked note, the two asks): open it, then press one. */
const plus = async (page: Page, label: string) => {
  await page.click('document.querySelector(".msg-plus")', "the composer's +");
  await page.click(`[...document.querySelectorAll(".ctx-menu .ctx-item")].find((i) => (i.querySelector(".ctx-two > span") ?? i).textContent.trim() === ${JSON.stringify(label)})`, label);
};
const SEND = 'document.querySelector(".msg-composer .msg-send")'; // (there once something's typed)

/** A picture of each page as it is, dark then light. `prep`: run on a page each time it's brought to the front (a menu
 *  closes when its window loses focus, so it's opened again there). */
// a toast in an open thread sits just under its header (8px below it): clear of the composer's buttons and of the newest
// message's line, as far as either is in view
async function toastClear(p: Page) {
  const where = await p.eval<{ gap: number; covers: string[] }>(`(() => {
    const t = document.querySelector(".toast").getBoundingClientRect(), top = document.querySelector(".msg-top").getBoundingClientRect(), sc = document.querySelector(".msg-scroll").getBoundingClientRect();
    const over = (r) => r.width > 0 && r.bottom > r.top && r.left < t.right && r.right > t.left && r.top < t.bottom && r.bottom > t.top;
    const seen = (r) => ({ left: r.left, right: r.right, width: r.width, top: Math.max(r.top, sc.top), bottom: Math.min(r.bottom, sc.bottom) });
    const metas = [...document.querySelectorAll(".msg-scroll .msg-meta")], last = metas[metas.length - 1];
    return { gap: Math.round(t.top - top.bottom), covers: [...[...document.querySelectorAll(".msg-composer button")].filter((b) => over(b.getBoundingClientRect())).map((b) => "button " + b.textContent), ...(last && over(seen(last.getBoundingClientRect())) ? ["the newest message's line"] : [])] };
  })()`);
  assert.ok(where.gap >= 6 && where.gap <= 10, `the toast is just under the thread's header (${where.gap}px below it)`);
  assert.deepEqual(where.covers, [], "nothing the toast covers");
}

async function shoot(state: string, list: Page[], prep?: (page: Page) => Promise<void>) {
  nn++;
  console.log(`picture ${nn}: ${state}`);
  // nothing in Messages slides sideways, at either width (a too-wide field did on a phone)
  for (const page of list) {
    await page.front(); await page.settle();
    const wide = await page.eval<string[]>(`[...document.querySelectorAll(".msg-page, .msg-view, .msg-scroll, .msg-composer, .msg-pane")].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className + " " + e.scrollWidth + ">" + e.clientWidth)`);
    assert.deepEqual(wide, [], `${state}: nothing wider than its place`);
  }
  if (!SHOTS) return;
  for (const page of list) for (const theme of ["dark", "light"] as const) {
    await page.front();
    await page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"], .nb-float button[aria-label="Dismiss"], .nb-strip button[aria-label^="Dismiss"]').forEach((b) => b.click()); document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
    if (prep) await prep(page);
    // a tab just brought to the front draws its layers over a few frames: a first picture is thrown away (taken at once,
    // it showed a phone with no message box and an empty bottom bar while the page itself was whole)
    await page.settle(); await sleep(300); await page.shot(); await page.settle();
    const w = await page.eval<number>(`innerWidth`);
    writeFileSync(join(SHOTS, `${w}-${String(nn).padStart(2, "0")}-${state}-${theme}.png`), await page.shot());
  }
  for (const page of list) { await page.front(); await page.eval(`document.documentElement.dataset.theme = "dark"`); }
}

let link = ""; // the link's id: the same on both OSes

test("two OSes link through the screen, then a whole thread, on a computer and a phone", { skip: SKIP, timeout: 600_000 }, async () => {
  for (const size of WIDTHS) {
    pages.sam.push(await open(sam, "?view=messages", size));
    pages.robin.push(await open(robin, "?view=messages", size));
  }
  const [samDesk, samPhone] = pages.sam, [robinDesk, robinPhone] = pages.robin;

  // ── nobody yet ──
  for (const p of pages.sam) { assert.equal(await view(p), "messages"); await seen(p, "No one yet"); }
  await shoot("start", pages.sam);

  // ── Robin makes an invite on the screen (no address set: the screen asks for one, plainly) ──
  for (const p of pages.robin) { await p.click(btn("Add a person"), "Add a person"); await seen(p, "doesn't have an address set"); }
  await shoot("add-person", pages.robin);
  await robinDesk.fill(`document.querySelector('input[placeholder="https://os.example.com"]')`, robin.box.base, "the address");
  await robinDesk.click(btn("Make an invite"), "Make an invite");
  await robinDesk.waitFor(`document.querySelector('textarea[aria-label="Your invite"]')?.value.startsWith("bwos-people:v1:")`, "the invite");
  const code = await robinDesk.eval<string>(`document.querySelector('textarea[aria-label="Your invite"]').value`);
  await seen(robinDesk, "It works once, and only for 24 hours");
  // the phone makes one too, for its picture (the box as tall as the invite), then it's cancelled: Sam uses the desk's
  const before = new Set(((await robin.api.get("/os/api/messages")).data.invites as { id: string }[]).map((i) => i.id));
  await robinPhone.fill(`document.querySelector('input[placeholder="https://os.example.com"]')`, robin.box.base, "the address");
  await robinPhone.click(btn("Make an invite"), "Make an invite");
  await robinPhone.waitFor(`document.querySelector('textarea[aria-label="Your invite"]')?.value.startsWith("bwos-people:v1:")`, "the invite");
  await shoot("invite-made", pages.robin);
  const extra = ((await robin.api.get("/os/api/messages")).data.invites as { id: string }[]).filter((i) => !before.has(i.id));
  assert.equal(extra.length, 1, "the phone made one invite");
  assert.equal((await robin.api.del(`/os/api/messages/invites/${extra[0].id}`)).status, 200);

  // ── Sam pastes it: an address on the owner's own network asks first, naming the host ──
  for (const p of [samPhone, samDesk]) {
    await go(p, sam, "?view=messages&person=new");
    await p.fill(`document.querySelector('textarea[aria-label="Paste an invite"]')`, code, "the paste box");
    await p.click(btn("Use this invite"), "Use this invite");
    await seen(p, "This invite points at an address on your own network");
    assert.ok(await p.eval(`document.querySelector(".msg-confirm").innerText.includes(${JSON.stringify(new URL(robin.box.base).host)})`), "the confirm names the host");
    // the question is about what's in the box: the box is locked until it's answered
    assert.equal(await p.eval(`document.querySelector('textarea[aria-label="Paste an invite"]').readOnly`), true, "the paste box is locked while the question is out");
  }
  await shoot("invite-local-confirm", pages.sam);
  await samPhone.click(btn("Cancel"), "Cancel on the phone");
  assert.equal(await samPhone.eval(`document.querySelector('textarea[aria-label="Paste an invite"]').readOnly`), false, "and free again once it's answered");
  await samDesk.click(btn("Continue"), "Continue");
  await samDesk.waitFor(`document.querySelector(".msg-view")`, "the thread");
  link = ((await sam.api.get("/os/api/messages")).data.people[0]).id;
  await seen(samDesk, "Waiting for Robin to accept. Once they do, you can write here.");
  await go(samPhone, sam, `?view=messages&person=${link}`);
  await seen(samPhone, "Waiting for Robin to accept. Once they do, you can write here.");
  await shoot("waiting-for-yes", pages.sam);

  // ── Robin: Sam wants to connect (Accept / Not now) ──
  for (const p of pages.robin) { await go(p, robin, `?view=messages&person=${link}`); await seen(p, "wants to connect"); }
  await shoot("wants-to-connect", pages.robin);
  await robinDesk.click(btn("Accept"), "Accept");
  await until(() => sam.api.get("/os/api/messages").then((r) => r.data.people[0].state), (s) => s === "active", "Sam's side to hear the yes");

  // ── Sam writes on the screen; Robin answers through the API with links, notes and an ask ──
  for (const p of pages.sam) await seen(p, "Nothing here yet");
  await shoot("linked-empty", pages.sam);
  await samDesk.fill(`document.querySelector('.msg-composer textarea')`, "Hi Robin! Testing the new Messages.", "the message box");
  await samDesk.press("Enter");
  await until(() => robin.api.get(`/os/api/messages/people/${link}`).then((r) => r.data.items.length), (n) => n === 1, "Robin to get it");
  const say = async (path: string, body: object) => { const r = await robin.api.post(`/os/api/messages/people/${link}/${path}`, body); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data.item; };
  await say("text", { text: "Got it! The plan is at https://plans.example/kitchen and the walkthrough: https://www.youtube.com/watch?v=aaaaaaaaaaa" });
  await say("locked", { label: "The shop's Wi-Fi", username: "guest", secret: SECRET, url: "https://wifi.example/login", note: "Second floor router.", opens: 3, expires: "24h", anyway: true });
  await say("locked", { label: "Alarm code", secret: "0000-made-up", opens: 1, expires: "1h", anyway: true });
  await say("ask", { title: "OK to order the oak shelves?", detail: "Two at 36 inches. Delivery Thursday." });
  for (const p of pages.sam) await seen(p, "OK to order the oak shelves?", 15_000);
  // nothing about the link was fetched on open: the card shows the address and a Show preview button
  assert.ok(await samDesk.eval(`!!${btn("Show preview")}`), "Show preview, not a fetched card");
  assert.ok(await samDesk.eval(`document.querySelector(".msg-video") && document.querySelector(".msg-video").innerText.includes("YouTube")`), "the YouTube card from the address alone");
  await shoot("thread", pages.sam);

  // ── a preview only when asked (previews are off on these OSes: the card says so plainly) ──
  for (const p of pages.sam) { await p.click(btn("Show preview"), "Show preview"); await seen(p, "Link previews are off on this OS."); }
  // the YouTube card has the same choice: nothing fetched until it's pressed
  for (const p of pages.sam) {
    assert.equal(await p.eval(`document.querySelector(".msg-video").innerText.includes("Link previews are off")`), false, "the video card fetched nothing yet");
    await p.click(btn("Show preview", `document.querySelector(".msg-video")`), "Show preview on the YouTube card");
    await p.waitFor(`document.querySelector(".msg-video").innerText.includes("Link previews are off on this OS.")`, "the video card's answer");
  }
  await shoot("preview-asked", pages.sam);

  // ── a received locked note: a deliberate press, then the value hidden, then Show ──
  for (const p of pages.sam) {
    // what's left, never "n of m": three opens left, and the question says what pressing uses
    await seen(p, "3 opens left · runs out");
    await p.click(btn("Open (3 left)", `document.querySelector('[data-kind="locked"]')`), "Open (3 left)");
    await seen(p, "This uses 1 of your 3 opens. Open now?");
  }
  await shoot("locked-confirm", pages.sam);
  for (const p of pages.sam) { await p.click(btn("Open now"), "Open now"); await p.waitFor(`document.querySelector(".msg-opened")`, "the opened note"); }
  for (const p of pages.sam) assert.ok(!(await p.eval<string>(`document.querySelector(".msg-opened").innerText`)).includes(SECRET), "the value shows hidden first");
  await shoot("locked-open-hidden", pages.sam);
  for (const p of pages.sam) { await p.click(btn("Show", `document.querySelector(".msg-opened")`), "Show"); await p.waitFor(`document.querySelector(".msg-opened").innerText.includes(${JSON.stringify(SECRET)})`, "the value shown"); }
  await shoot("locked-open-shown", pages.sam);
  // copying it raises a toast, under the thread's header at both widths (raised again for each picture: it lasts 3 seconds)
  const copied = async (p: Page) => {
    if (await p.eval<boolean>(`!!document.querySelector(".toast")`)) return;
    await p.click(btn("Copy", `document.querySelector(".msg-opened")`), "Copy");
    await p.waitFor(`document.querySelector(".toast")?.textContent.includes("copied.")`, "the copied toast");
  };
  for (const p of pages.sam) { await p.front(); await copied(p); await toastClear(p); }
  await shoot("value-copied", pages.sam, copied);
  // (opened once on each page: two opens left after the computer's, one after the phone's)
  await seen(samDesk, "2 opens left after this.");
  await seen(samPhone, "1 open left after this.");
  for (const p of pages.sam) await p.click(btn("Done", `document.querySelector(".msg-opened")`), "Done");
  for (const p of pages.sam) { await seen(p, "1 open left, then it clears"); await p.waitFor(`!!${btn("Open (last open)")}`, "Open (last open)"); }
  // the one that opens once: opened on the computer, then "Opened and cleared" on both
  const alarm = `[...document.querySelectorAll('[data-kind="locked"]')].find((e) => e.innerText.includes("Alarm code"))`;
  await samDesk.waitFor(`${alarm}?.innerText.includes("Opens once, then it clears")`, "Opens once, then it clears");
  await samDesk.click(btn("Open once", alarm), "Open the alarm code");
  await seen(samDesk, "This is the last open. Closing it clears the note. Open now?");
  await samDesk.click(btn("Open now"), "Open now");
  await seen(samDesk, "Last open. Closing clears this note.");
  await samDesk.click(btn("Done and clear", `document.querySelector(".msg-opened")`), "Done and clear");
  for (const p of pages.sam) await p.waitFor(`${alarm}?.innerText.includes("Opened and cleared")`, "Opened and cleared");

  // ── the ask: a button and a line ──
  await samDesk.fill(`document.querySelector('input[aria-label^="Add a note"]')`, "Thursday works.", "the line");
  await samDesk.click(btn("Approve"), "Approve");
  for (const p of pages.sam) await seen(p, "You answered");
  await until(() => robin.api.get(`/os/api/messages/people/${link}`).then((r) => r.data.items.find((i: any) => i.kind === "ask")?.ask?.answer?.choice), (c) => c === "Approve", "Robin to get the answer");
  await shoot("opened-and-answered", pages.sam);

  // ── a locked note to someone whose words weren't compared: the nudge, Send anyway ──
  for (const p of pages.sam) {
    await plus(p, "Locked Note");
    await seen(p, "You haven't compared check words with Robin yet");
    await p.fill(`document.querySelector('.msg-form input[placeholder="e.g. The shop\\'s Wi-Fi"]')`, "Door code for Saturday", "what it's for");
    if (p === samDesk) {
      // nothing pasted is cut or changed to fit: too long is said and Send stays off; a paste the box would change
      // (a line break in a one-line box, a Windows line break in the secret) isn't put in, and that's said
      const secretBox = `document.querySelector('.msg-secret')`, userBox = `document.querySelector('.msg-form input.msg-username')`;
      await p.paste(secretBox, "L".repeat(4010), "the secret");
      assert.equal(await p.eval<number>(`${secretBox}.value.length`), 4010, "a long paste isn't cut");
      await seen(p, "10 characters too long. It can be up to 4,000.");
      assert.equal(await p.eval(`${btn("Send anyway")}.disabled`), true, "and Send stays off");
      await p.fill(secretBox, "", "the secret");
      await p.paste(secretBox, "made-up\r\nkey", "the secret");
      assert.equal(await p.eval(`${secretBox}.value`), "", "a paste the box would change isn't put in");
      await seen(p, "line breaks this box can't keep exactly");
      await p.paste(userBox, "made-up\nuser", "the user name");
      assert.equal(await p.eval(`${userBox}.value`), "", "nor one with line breaks into the one-line user name");
      await seen(p, "A user name is one line, and what you pasted has more than one");
      await shoot("locked-compose-refused-paste", [p]);
      await p.paste(userBox, "made-up-user", "the user name");
      assert.equal(await p.eval(`${userBox}.value`), "made-up-user", "a paste it can keep goes in as it is");
    }
    await p.fill(`document.querySelector('.msg-secret')`, SECRET, "the secret");
    // no browser keeps it: a box that isn't a password field, with autofill off, and nothing in the page's storage
    const box = await p.eval<{ tag: string; type: string | null; auto: string | null; masked: boolean }>(`(() => { const e = document.querySelector(".msg-secret"); return { tag: e.tagName, type: e.getAttribute("type"), auto: e.getAttribute("autocomplete"), masked: getComputedStyle(e).webkitTextSecurity === "disc" }; })()`);
    assert.deepEqual(box, { tag: "TEXTAREA", type: null, auto: "off", masked: true });
    const stored = await p.eval<string>(`JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)])`);
    assert.ok(!stored.includes(SECRET), "the secret is in no storage");
  }
  // the form is a column: its head and its foot stay, only the middle scrolls, between them; scrolled to the top the
  // warning is whole under the head, and scrolled to the end the last row is whole above the foot (sticky parts once
  // covered both)
  // (the part that scrolls is found by what scrolls, so the check measures any layout of the form)
  const scroller = `(() => { for (let e = document.querySelector(".msg-nudge").parentElement; e; e = e.parentElement) if (/auto|scroll/.test(getComputedStyle(e).overflowY)) return e; return document.scrollingElement; })()`;
  const formTop = async (p: Page) => { await p.eval(`${scroller}.scrollTop = 0`); };
  for (const p of pages.sam) {
    const fit = await p.eval<{ between: boolean; nudge: boolean; last: boolean; top: boolean }>(`(() => {
      const body = ${scroller}, form = document.querySelector(".msg-form"), head = form.querySelector(".msg-form-head").getBoundingClientRect(), bar = form.querySelector(".composer-bar").getBoundingClientRect();
      const whole = (r) => r.top >= head.bottom - 1 && r.bottom <= bar.top + 1;
      // what scrolls lies between the head and the foot, so nothing ever scrolls under either
      const between = whole(body.getBoundingClientRect());
      body.scrollTop = 0;
      const nudge = whole(document.querySelector(".msg-nudge").getBoundingClientRect());
      body.scrollTop = body.scrollHeight;
      const rows = [...form.querySelectorAll(".msg-form-grid, .msg-form-opts, .msg-choices")], last = whole(rows[rows.length - 1].getBoundingClientRect());
      body.scrollTop = 0;
      // the thread's own header (Back, the name, the check) is still whole on screen, above the form: on a phone the
      // form once took the whole pane and pushed it off
      const view = document.querySelector(".msg-view").getBoundingClientRect(), bar0 = document.querySelector(".msg-top").getBoundingClientRect(), box = document.querySelector(".msg-composer").getBoundingClientRect();
      const top = bar0.height > 0 && bar0.top >= view.top - 1 && bar0.bottom <= box.top + 1 && box.bottom <= view.bottom + 1;
      return { between, nudge, last, top };
    })()`);
    assert.deepEqual(fit, { between: true, nudge: true, last: true, top: true }, "only the middle scrolls, the warning and the last row are each whole between the form's head and foot, and the thread's header stays on screen above the form");
  }
  await shoot("locked-compose-nudge", pages.sam, formTop);
  await samPhone.click(`document.querySelector('[aria-label="Close the locked note"]')`, "close on the phone");
  await samDesk.click(btn("Send anyway"), "Send anyway");
  await seen(samDesk, "Locked note sent to Robin.");
  await toastClear(samDesk);
  // (innerText is as drawn: the card's label is in capitals)
  await samPhone.waitFor(`[...document.querySelectorAll(".msg-item")].some((e) => e.innerText.toLowerCase().includes("door code for saturday"))`, "the sent note on the phone");
  await shoot("locked-note-sent", pages.sam);
  assert.equal(await samDesk.eval(`!!document.querySelector(".msg-secret")`), false, "the form is gone, and its value with it");
  assert.ok(!(await samDesk.eval<string>(`JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)])`)).includes(SECRET), "still in no storage after sending");
  await until(() => robin.api.get(`/os/api/messages/people/${link}`).then((r) => r.data.items.filter((i: any) => i.kind === "locked" && i.dir === "in").length), (n) => n === 1, "Robin to get the locked note");

  // ── ask for an OK ──
  for (const p of pages.sam) { await plus(p, "Ask for an OK"); await p.fill(`document.querySelector('.msg-form input[placeholder^="e.g. OK to order"]')`, "Can you take the Saturday pickup?", "the question"); }
  await shoot("ask-compose", pages.sam);
  await samPhone.click(`document.querySelector('[aria-label="Close the question"]')`, "close on the phone");
  await samDesk.click(btn("Ask Robin"), "Ask Robin");
  await until(() => robin.api.get(`/os/api/messages/people/${link}`).then((r) => r.data.items.filter((i: any) => i.kind === "ask" && i.dir === "in").length), (n) => n === 1, "Robin to get the ask");
  await robin.api.post(`/os/api/messages/people/${link}/asks/${(await robin.api.get(`/os/api/messages/people/${link}`)).data.items.find((i: any) => i.kind === "ask" && i.dir === "in").id}/answer`, { choice: "Approve", line: "I'll be there by 10." });
  for (const p of pages.sam) await seen(p, "I'll be there by 10.", 15_000);

  // ── check words: twelve, three rows of four on a computer ──
  for (const p of pages.sam) {
    await p.click(`document.querySelector('[aria-label="More for Robin"]')`, "More");
    await p.click(`[...document.querySelectorAll(".ctx-menu .ctx-item")].find((e) => e.textContent.trim() === "Check words")`, "Check words");
    await p.waitFor(`document.querySelectorAll(".msg-word").length === 12`, "twelve words"); }
  const rows = await samDesk.eval<number[]>(`[...document.querySelectorAll(".msg-words-row")].map((r) => new Set([...r.querySelectorAll(".msg-word")].map((w) => Math.round(w.getBoundingClientRect().top))).size)`);
  assert.deepEqual(rows, [1, 1, 1], "three rows, four words each on one line");
  const mine = await samDesk.eval<string[]>(`[...document.querySelectorAll(".msg-word")].map((w) => w.textContent)`);
  const theirs = (await robin.api.get(`/os/api/messages/people/${link}/check`)).data.words;
  assert.deepEqual(mine, theirs, "both OSes show the same twelve words in the same order");
  await shoot("check-words", pages.sam);
  await samDesk.click(btn("They match"), "They match");
  // (the pages are opened again only once Sam's OS has it as checked: the wait goes by that, not by how long it takes)
  await until(() => person(sam, link), (x) => x?.checked === true, "Sam's OS to keep the link as checked");
  // the phone's own list of people (nobody picked yet): Robin in it, to tap
  await go(samPhone, sam, `?view=messages&person=${link}`);
  await samPhone.waitFor(`document.querySelector('[aria-label="Back to the list"]')`, "the thread on the phone");
  await samPhone.click(`document.querySelector('[aria-label="Back to the list"]')`, "Back to the list");
  await samPhone.waitFor(`document.querySelector(".msg-phone-list .msg-row")`, "the people list on the phone");
  await shoot("phone-people-list", [samPhone]);
  // an invite not used yet shows on the phone's list under the people, and is cancelled there (no side drawer)
  assert.equal((await robin.api.post("/os/api/messages/invites", { url: robin.box.base })).status, 200);
  await go(robinPhone, robin, "?view=messages");
  await robinPhone.waitFor(`document.querySelector(".msg-phone-list .msg-row") && document.querySelector(".msg-phone-list .msg-invite")`, "the unused invite under the people on the phone");
  await shoot("phone-list-invite", [robinPhone]);
  await robinPhone.click(`document.querySelector('.msg-phone-list [aria-label="Cancel this invite"]')`, "Cancel this invite");
  await seen(robinPhone, "Invite cancelled. It can't be used now.");
  await robinPhone.waitFor(`!document.querySelector(".msg-phone-list .msg-invite")`, "the invite gone from the list");
  for (const p of pages.sam) { await go(p, sam, `?view=messages&person=${link}`); await p.waitFor(`document.querySelector(".msg-top .msg-checked")`, "Checked", 20_000); }
  await shoot("checked-thread", pages.sam);

  // ── the person menu and Remove (said for both sides, then Cancel) ──
  await samDesk.click(`document.querySelector('[aria-label="More for Robin"]')`, "More");
  await seen(samDesk, "Let them see when I've read and opened things");
  // a menu closes when its window loses focus: each page opens it again when it's in front for its picture
  const menu = async (p: Page) => {
    if (await p.eval<boolean>(`document.body.innerText.includes("Let them see when I've read and opened things")`)) return;
    await p.click(`document.querySelector('[aria-label="More for Robin"]')`, "More");
    await p.waitFor(`document.body.innerText.includes("Let them see when I've read and opened things")`, "the person menu");
  };
  await shoot("person-menu", pages.sam, menu);
  for (const p of pages.sam) { await p.front(); await p.press("Escape"); }
  for (const p of pages.sam) {
    await p.click(`document.querySelector('[aria-label="More for Robin"]')`, "More");
    await p.click(`[...document.querySelectorAll(".ctx-item, [role=menuitem]")].find((e) => e.textContent.includes("Remove this person"))`, "Remove this person");
    await seen(p, "On their OS:");
  }
  await shoot("remove-confirm", pages.sam);
  for (const p of pages.sam) await p.click(btn("Cancel"), "Cancel");

  // ── their OS away: said above the thread; what's sent waits ──
  await stop(robin.srv);
  await samDesk.fill(`document.querySelector('.msg-composer textarea')`, "See you Saturday.", "the message box");
  await samDesk.press("Enter");
  for (const p of pages.sam) await seen(p, "Can't reach their OS right now", 20_000);
  // the banner took room above the thread: what the owner just sent is still in view
  for (const p of pages.sam) {
    await p.front(); await p.settle();
    await p.waitFor(`(() => { const sc = document.querySelector(".msg-scroll"), last = [...document.querySelectorAll(".msg-item")].at(-1); return !!sc && !!last && last.textContent.includes("See you Saturday.") && last.getBoundingClientRect().bottom <= sc.getBoundingClientRect().bottom + 2; })()`, "the message just sent in view under the banner", 5_000);
  }
  await shoot("their-os-away", pages.sam);
  robin.srv = await start(robin.box, robin.env);

  assert.deepEqual([...samDesk.errors, ...samPhone.errors, ...robinDesk.errors, ...robinPhone.errors], [], "no errors in any page");
});

test("demo mode: Robin and Sam, made up; something that couldn't be delivered, one waiting, and the gap line", { skip: SKIP, timeout: 120_000 }, async () => {
  for (const p of pages.sam) { await go(p, sam, "?demo&view=messages&person=demo-robin-0000001"); await seen(p, "No rush on the shelves"); }
  await shoot("demo-robin", pages.sam);
  for (const p of pages.sam) { await go(p, sam, "?demo&view=messages&person=demo-sam-000000001"); await seen(p, "Couldn't be delivered. Their OS was away too long."); }
  for (const p of pages.sam) { await seen(p, "Try again"); await seen(p, "Waiting for their OS to come back"); await seen(p, "went back to an older backup"); }
  await shoot("demo-sam", pages.sam);
  // nothing is sent in demo mode
  await pages.sam[0].click(btn("Try again"), "Try again");
  await seen(pages.sam[0], "nothing was saved or sent");
  assert.deepEqual(pages.sam.flatMap((p) => p.errors), [], "no errors in demo mode");
});

// The browser says a scroll happened a frame later. A banner that took room in between made the page's own jump to the end
// read as the owner scrolling up, and the message just sent stayed out of view (the suite, 2026-12-23, some runs only).
test("a banner landing right as the thread goes to its end keeps the end in view; a scroll up by the owner stays put", { skip: SKIP, timeout: 60_000 }, async () => {
  const page = await holdable(WIDTHS[0]);
  try {
    await go(page, sam, "?demo&view=messages&person=demo-robin-0000001");
    await seen(page, "No rush on the shelves");
    const after = (step: string) => page.eval<number>(`(async () => {
      const sc = document.querySelector(".msg-scroll"), frames = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => requestAnimationFrame(r)); };
      const tall = (px) => { sc.style.flex = "none"; sc.style.height = px + "px"; };
      tall(360); await frames(); sc.scrollTop = sc.scrollHeight; await frames();
      // between two frames, as a message and a banner land: the scroll is then told only after the room has changed
      const task = () => new Promise((r) => setTimeout(r, 0));
      await task();
      ${step}
      await frames();
      return Math.round(sc.scrollHeight - sc.scrollTop - sc.clientHeight);
    })()`);
    assert.ok(await page.eval(`document.querySelector(".msg-scroll").scrollHeight > 700`), "a thread long enough to scroll");
    assert.ok(await after(`sc.scrollTop -= 40; await frames(); await task(); sc.scrollTop = sc.scrollHeight; tall(220);`) <= 2, "the end is still in view under the banner");
    assert.ok(await after(`sc.scrollTop -= 200; await frames(); tall(220);`) >= 200, "the owner reading further up isn't pulled down");
    assert.ok(await after(`sc.scrollTop -= 200; await frames(); sc.scrollTop = sc.scrollHeight; await frames(); tall(220);`) <= 2, "back at the end, it's kept in view again");
  } finally { await page.close().catch(() => {}); }
});

test("a view-only sign-in never sees Messages, and no other sign-in gets its data", { skip: SKIP, timeout: 90_000 }, async () => {
  const viewed = await side("Lee", { BWOS_DIST: dist }); // the kit's own sign-ins: a viewer among them
  try {
    const page = await chrome!.newPage({ width: 1440, height: 900 });
    await page.cookie({ name: "bwos", value: VIEWER, url: viewed.box.base });
    await page.goto(`${viewed.box.base}/?view=messages&person=${link}`);
    await page.waitFor(`document.querySelector("#root")?.children.length`, "the page", 20_000);
    await sleep(1500);
    assert.notEqual(await page.eval(`document.querySelector(".app")?.dataset.view ?? ""`), "messages");
    assert.equal(await page.eval(`!!document.querySelector(".msg-view, .msg-page, .msg-row")`), false, "no part of Messages on screen");
    assert.equal(await page.eval(`[...document.querySelectorAll(".act-btn")].some((b) => [b.getAttribute("aria-label"), b.getAttribute("title"), b.getAttribute("data-tip"), b.textContent].join(" ").includes("Messages"))`), false, "no Messages in the bar");
    for (const who of [VIEWER, FAMILY, CALLER]) {
      const r = await fetch(`${viewed.box.base}/os/api/messages`, { headers: { cookie: `bwos=${who}` } });
      assert.equal(r.status, 403, "no one but the owner gets Messages' data");
    }
  } finally {
    await stop(viewed.srv).catch(() => {});
    rmSync(viewed.box.dir, { recursive: true, force: true });
  }
});

// ── review round 2 (C6): an opened value, and a thread, never outlive their reason ──
test("an opened value goes when Messages is switched off, the link stops or the note runs out; a late answer is dropped; a forgotten thread shows nothing", { skip: SKIP, timeout: 240_000 }, async () => {
  const S1 = "made-up-Gate-" + randomBytes(5).toString("hex"), S2 = "made-up-Shed-" + randomBytes(5).toString("hex"), S3 = "made-up-Safe-" + randomBytes(5).toString("hex");
  // two stand-in OSes link with Sam (Sam's OS is their host), each sending a locked note
  const note = async (kit: StandIn, label: string, secret: string, o: { opens: number; ms: number }) => {
    const { link: l, pin, hostBox } = await linkedTo(sam, kit);
    const sealed = sealFrom(kit, { link: l, toFp: mc.fp(pin), toBox: hostBox, n: 1, fields: { kind: "locked", label, secret, opens: o.opens, expiresAt: Date.now() + o.ms } });
    const sent = await call(sam.box.base, "/send", { sign: kit.sign, link: l }, { envs: [sealed] });
    assert.equal(sent.status, 200);
    assert.deepEqual(sent.data.results.map((r: any) => r.ok), [true], `${label}: ${JSON.stringify(sent.data.results)}`);
    return l;
  };
  const lee = standIn("Lee"), max = standIn("Max"), ida = standIn("Ida");
  const ll = await note(lee, "Gate", S1, { opens: 3, ms: 3_600_000 }), lm = await note(max, "Shed", S2, { opens: 3, ms: 3_600_000 }), li = await note(ida, "Safe", S3, { opens: 1, ms: 25_000 });
  // (the earlier tests' tabs go first: Sam's are in demo mode, and tabs on one address share what the layout keeps)
  for (const p of [...pages.sam, ...pages.robin]) await p.close();
  pages.sam.length = 0; pages.robin.length = 0;
  // a page whose answers to opening a locked note can be held back (to come after its reason is gone)
  const page = await chrome!.newPage({ width: 1440, height: 900 }, { scale: 1 });
  await page.cookie({ name: "bwos", value: TOKEN, url: sam.box.base });
  await page.init(`try { localStorage.removeItem("bwos.layout.v1"); } catch {}`); // (not in demo mode, whatever the test before left)
  await page.init(`(() => { const f = window.fetch; window.fetch = async (...a) => { const r = await f(...a); if (window.__slowOpen && /\\/locked\\/[^/]+\\/open$/.test(String(a[0]))) await new Promise((res) => setTimeout(res, window.__slowOpen)); return r; }; })();`);
  const thread = async (l: string) => { await go(page, sam, `?view=messages&person=${l}`); await page.waitFor(`document.querySelector(".msg-locked.in")`, "the locked note"); };
  const openIt = async () => { await page.click(`[...document.querySelectorAll(".msg-locked.in button")].find((b) => /^Open (\\(|once)/.test(b.textContent.trim()))`, "Open"); await page.click(btn("Open now"), "Open now"); };
  const shows = (s: string) => page.eval<boolean>(`document.body.innerText.includes(${JSON.stringify(s)})`);
  const showIt = async (s: string) => { await page.waitFor(`document.querySelector(".msg-opened")`, "the opened value"); await page.click(`[...document.querySelectorAll(".msg-opened button")].find((b) => b.textContent.trim() === "Show")`, "Show"); await page.waitFor(`document.body.innerText.includes(${JSON.stringify(s)})`, "the value on screen"); };
  try {
    // shown, then Messages is switched off (from elsewhere): it's gone from the screen at once
    await thread(ll); await openIt(); await showIt(S1);
    assert.equal((await sam.api.put("/os/api/features", { messages: false })).status, 200);
    await page.waitFor(`!document.body.innerText.includes(${JSON.stringify(S1)}) && !document.querySelector(".msg-opened, .msg-locked")`, "the value and the thread to go when Messages is switched off");
    assert.equal((await sam.api.put("/os/api/features", { messages: true })).status, 200);
    // an open whose answer comes after the link stopped: dropped
    await thread(ll);
    await page.eval(`window.__slowOpen = 3000`);
    await openIt();
    await sleep(300);
    assert.equal((await call(sam.box.base, "/remove", { sign: lee.sign, link: ll }, { n: 9 })).status, 200);
    await page.waitFor(`document.body.innerText.includes("Wiped") || document.body.innerText.includes("Can't be opened now")`, "the card to say the link stopped");
    await sleep(3500);
    assert.equal(await shows(S1), false, "the late answer is thrown away");
    assert.equal(await page.eval(`!!document.querySelector(".msg-opened")`), false);
    await page.eval(`window.__slowOpen = 0`);
    // shown, then the link stops: gone
    await thread(lm); await openIt(); await showIt(S2);
    assert.equal((await call(sam.box.base, "/remove", { sign: max.sign, link: lm }, { n: 9 })).status, 200);
    await page.waitFor(`!document.body.innerText.includes(${JSON.stringify(S2)}) && !document.querySelector(".msg-opened")`, "the value to go when the link stops");
    // shown, then the note runs out: gone
    await thread(li); await openIt(); await showIt(S3);
    await page.waitFor(`!document.body.innerText.includes(${JSON.stringify(S3)}) && !document.querySelector(".msg-opened")`, "the value to go when the note runs out", 40_000);
    // a thread forgotten elsewhere: the page that had it open shows nothing of it
    await thread(lm);
    assert.equal((await sam.api.del(`/os/api/messages/people/${lm}?forget=1`)).status, 200);
    await page.waitFor(`!document.querySelector(".msg-locked") && !document.body.innerText.includes("Shed")`, "the forgotten thread to leave the screen");
    assert.deepEqual(page.errors, [], "no errors in the page");
  } finally { await page.close().catch(() => {}); }
});

test("over plain http on the home network, locked notes say to open the https address and offer nothing to type a secret into", { skip: SKIP, timeout: 180_000 }, async () => {
  const noa = standIn("Noa");
  const { link: l, pin, hostBox } = await linkedTo(sam, noa);
  const sealed = sealFrom(noa, { link: l, toFp: mc.fp(pin), toBox: hostBox, n: 1, fields: { kind: "locked", label: "Alarm code", secret: "made-up-Alarm-" + randomBytes(5).toString("hex"), opens: 3, expiresAt: Date.now() + 3_600_000 } });
  assert.deepEqual((await call(sam.box.base, "/send", { sign: noa.sign, link: l }, { envs: [sealed] })).data.results.map((r: any) => r.ok), [true]);
  for (const p of [...pages.sam, ...pages.robin]) await p.close();
  pages.sam.length = 0; pages.robin.length = 0;
  const list: Page[] = [];
  try {
    for (const size of WIDTHS) {
      const page = await chrome!.newPage({ width: size.w, height: size.h }, { scale: SHOTS ? 2 : 1, mobile: size.phone });
      if (size.phone) await page.touchOnly();
      await page.cookie({ name: "bwos", value: TOKEN, url: sam.box.base });
      await page.init(`try { localStorage.removeItem("bwos.layout.v1"); } catch {}`);
      // the page as a browser has it on a plain http address of the home network (this one is 127.0.0.1, which a browser
      // counts as secure), with the OS's https address known (made up)
      await page.init(`Object.defineProperty(window, "isSecureContext", { get: () => false, configurable: true });
        (() => { const f = window.fetch; window.fetch = async (...a) => { const r = await f(...a); if (String(a[0]) === "/os/api/config" && r.ok) { const c = await r.clone().json(); return new Response(JSON.stringify({ ...c, httpsUrl: "https://os.home.example/" }), { headers: { "content-type": "application/json" } }); } return r; }; })();`);
      list.push(page);
      await go(page, sam, `?view=messages&person=${l}`);
      await page.waitFor(`document.querySelector(".msg-locked.in .msg-https")`, "the note on the locked note");
      assert.equal(await page.eval(`[...document.querySelectorAll(".msg-locked.in button")].some((b) => /Open \\(|Open once|Save to Vault/.test(b.textContent))`), false, "no Open or Save to Vault over plain http");
      await seen(page, "Open your OS by its https address to use locked notes.");
      await page.waitFor(`[...document.querySelectorAll(".msg-https a")].some((a) => a.getAttribute("href") === "https://os.home.example/" && a.textContent.trim() === "Open os.home.example")`, "the https address offered");
    }
    await shoot("plain-http-locked-note", list);
    for (const page of list) {
      await plus(page, "Locked Note");
      await page.waitFor(`document.querySelector(".msg-form .msg-https")`, "the note in the locked note form");
      assert.equal(await page.eval(`!!document.querySelector(".msg-form .msg-secret, .msg-form input")`), false, "nothing to type a secret into");
    }
    await shoot("plain-http-locked-compose", list);
    for (const page of list) assert.deepEqual(page.errors, [], "no errors in the page");
  } finally { for (const p of list) await p.close().catch(() => {}); }
});

// ── review round 2 (H2, H3): the thread keeps up ──
/** A page on Sam's OS whose fetches of a thread's newest page can be held back (window.__hold) until let go. */
async function holdable(size: { w: number; h: number; phone: boolean }) {
  const page = await chrome!.newPage({ width: size.w, height: size.h }, { scale: 1, mobile: size.phone });
  if (size.phone) await page.touchOnly();
  await page.cookie({ name: "bwos", value: TOKEN, url: sam.box.base });
  await page.init(`try { localStorage.removeItem("bwos.layout.v1"); } catch {}`);
  await page.init(`(() => { const f = window.fetch; window.fetch = async (...a) => { if (window.__hold && /\\/os\\/api\\/messages\\/people\\/[^/?]+$/.test(String(a[0]))) await new Promise((r) => { const t = setInterval(() => { if (!window.__hold) { clearInterval(t); r(); } }, 50); }); return f(...a); }; })();`);
  return page;
}
/** A stand-in linked to Sam's OS, sending texts (and receipts) through Sam's door as its peer would. */
async function talker(name: string) {
  const kit = standIn(name);
  const { link: l, pin, hostBox } = await linkedTo(sam, kit);
  let n = 0;
  const sendAll = async (fields: Record<string, unknown>[]) => {
    for (let i = 0; i < fields.length; i += 32) {
      const envs = fields.slice(i, i + 32).map((f) => sealFrom(kit, { link: l, toFp: mc.fp(pin), toBox: hostBox, n: ++n, fields: f }));
      const r = await call(sam.box.base, "/send", { sign: kit.sign, link: l }, { envs });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.deepEqual(r.data.results.map((x: any) => x.ok), envs.map(() => true), JSON.stringify(r.data.results));
    }
  };
  return { link: l, sendAll, texts: (t: string[]) => sendAll(t.map((text) => ({ kind: "text", text }))) };
}
const lineNo = (i: number) => `Kai line ${String(i).padStart(3, "0")}.`;

test("a reload joins the pages by their place: nothing missing between the newest page and an earlier one, and the earlier ones' states fresh", { skip: SKIP, timeout: 240_000 }, async () => {
  for (const p of [...pages.sam, ...pages.robin]) await p.close();
  pages.sam.length = 0; pages.robin.length = 0;
  const kai = await talker("Kai");
  // Sam writes first (Kai's stand-in never picks it up: it waits), then Kai sends a long run
  const out = await sam.api.post(`/os/api/messages/people/${kai.link}/text`, { text: "Opening line from Sam." });
  assert.equal(out.status, 200, JSON.stringify(out.data));
  await kai.texts(Array.from({ length: 110 }, (_, i) => lineNo(i + 1)));
  const page = await holdable(WIDTHS[0]);
  const shown = () => page.eval<string[]>(`[...document.querySelectorAll(".msg-item")].map((e) => e.innerText)`);
  try {
    await go(page, sam, `?view=messages&person=${kai.link}`);
    await page.waitFor(`[...document.querySelectorAll(".msg-item")].some((e) => e.innerText.includes(${JSON.stringify(lineNo(110))}))`, "the thread");
    // the earlier pages, down to the first message, pressed at once (a press isn't lost to an update landing meanwhile:
    // Kai's OS going quiet comes a few seconds in)
    for (let i = 0; i < 6 && await page.eval<boolean>(`!!${btn("Show earlier messages")}`); i++) {
      const first = (await shown())[0];
      await page.click(btn("Show earlier messages"), "Show earlier messages");
      await page.waitFor(`document.querySelector(".msg-item")?.innerText !== ${JSON.stringify(first)}`, "an earlier page");
    }
    await seen(page, "Opening line from Sam.");
    // more than a page comes in while the page can't ask (and Kai reads what Sam wrote): one reload then has it all
    await page.eval(`window.__hold = true`);
    const outId = out.data.item.id as string;
    await kai.texts(Array.from({ length: 70 }, (_, i) => lineNo(111 + i)));
    await kai.sendAll([{ kind: "receipt", what: "read", ids: [outId] }]);
    await until(() => sam.api.get(`/os/api/messages/people/${kai.link}`).then((r) => r.data.items.at(-1)?.text), (t) => t === lineNo(180), "Sam's OS to have them all");
    await sleep(500);
    await page.eval(`window.__hold = false`);
    // (in the thread itself: the people list beside it shows the newest line too)
    await page.waitFor(`[...document.querySelectorAll(".msg-item")].some((e) => e.innerText.includes(${JSON.stringify(lineNo(180))}))`, "the newest in the thread", 15_000);
    const lines = (await shown()).flatMap((s) => /Kai line (\d{3})\./.exec(s)?.[1] ?? []).map(Number);
    assert.deepEqual(lines, Array.from({ length: 180 }, (_, i) => i + 1), "every message from the first to the newest, none missing between");
    const sams = (await shown()).find((s) => s.includes("Opening line from Sam."))!;
    assert.match(sams, /\bRead\b/, "the earlier page's state is fresh: Kai read it");
    assert.deepEqual(page.errors, [], "no errors in the page");
  } finally { await page.close().catch(() => {}); }
});

test("what comes in is marked read only while the thread is really on screen: not under a phone's side panel, not while the window is behind another", { skip: SKIP, timeout: 240_000 }, async () => {
  const uma = await talker("Uma");
  const readAt = () => sam.api.get(`/os/api/messages/people/${uma.link}`).then((r) => ({ read: r.data.read as number, newest: r.data.items.at(-1)?.seq as number }));
  const phone = await holdable(WIDTHS[1]), desk = await holdable(WIDTHS[0]);
  try {
    // on the phone: the thread in front reads what comes in
    await uma.texts(["Uma one."]);
    await go(phone, sam, `?view=messages&person=${uma.link}`);
    await seen(phone, "Uma one.");
    await until(readAt, (x) => x.read >= x.newest, "the first one read while the thread is in front");
    // the side panel over it: what comes in waits, unread, until the panel is put away
    await phone.click(`document.querySelector('button[title$="side panel (⌘B)"]')`, "the side panel");
    await phone.waitFor(`getComputedStyle(document.querySelector(".side")).display !== "none"`, "the side panel open");
    await uma.texts(["Uma two."]);
    await phone.waitFor(`[...document.querySelectorAll(".msg-item")].some((e) => e.textContent.includes("Uma two."))`, "the message in the page under the panel");
    await sleep(1500);
    let x = await readAt();
    assert.ok(x.read < x.newest, `not read while the side panel covers the thread (${JSON.stringify(x)})`);
    await phone.click(`document.querySelector(".side-scrim")`, "put the panel away");
    await until(readAt, (v) => v.read >= v.newest, "read once the thread is in front again");
    await phone.close();
    // on a computer: the window behind another one (its page doesn't have the focus) reads nothing until it's back
    await go(desk, sam, `?view=messages&person=${uma.link}`);
    await seen(desk, "Uma two.");
    await desk.eval(`document.hasFocus = () => false; window.dispatchEvent(new Event("blur"))`);
    await uma.texts(["Uma three."]);
    await seen(desk, "Uma three.");
    await sleep(1500);
    x = await readAt();
    assert.ok(x.read < x.newest, `not read while the window doesn't have the focus (${JSON.stringify(x)})`);
    await desk.eval(`document.hasFocus = () => true; window.dispatchEvent(new Event("focus"))`);
    await until(readAt, (v) => v.read >= v.newest, "read once the window has the focus again");
    assert.deepEqual([...phone.errors, ...desk.errors], [], "no errors in the pages");
  } finally { await phone.close().catch(() => {}); await desk.close().catch(() => {}); }
});

test("shared project cards, request filters and privacy on a computer and a phone", { skip: SKIP, timeout: 120_000 }, async () => {
  const views: Page[] = [];
  try {
    for (const size of WIDTHS) {
      const page = await open(sam, "?demo&view=messages&person=demo-robin-0000001", size);
      views.push(page);
      await seen(page, "Sunset Kitchen");
      await page.waitFor('document.querySelector(".ms-card .ms-print")', "local project cover");
    }
    await shoot("project-invitation", views);
    for (const page of views) {
      await page.front();
      assert.ok(await page.eval('document.querySelector(".ms-project").getBoundingClientRect().width <= 420'), "Crew photo width");
      assert.equal(await page.eval('document.querySelector(".ms-details").open'), false);
      await page.click('document.querySelector(".ms-details summary")', "show full project details");
      await seen(page, "Hosted at");
      await page.click('document.querySelector(".ms-details summary")', "hide full project details");
      assert.equal(await page.eval('!!document.querySelector(".msg-item[data-kind=locked] .ma-agent")'), false);
      await page.click(btn("Collaborate"), "Collaborate");
      await seen(page, "Connect your OS to https://os.robin.example");
      await page.click(btn("Cancel"), "Cancel");
      await page.click('document.querySelector(".msg-shared")', "Shared");
      assert.equal(await page.eval('!!document.querySelector(".msg-locked,.msg-ask,.msg-composer")'), false);
      assert.equal(await page.eval('!!document.querySelector(".ms-card")'), true);
      await page.click('document.querySelector(".msg-shared")', "Show all");
      await page.waitFor('document.querySelector(".msg-composer")', "composer again");
    }
    const phone = views[1];
    await plus(phone, "Stickers");
    await phone.waitFor('document.querySelector(".ma-grid img")?.naturalWidth', "phone GIF library");
    await shoot("phone-gif-picker", [phone]);
    await phone.click(btn("Faces", 'document.querySelector(".ma-chips")'), "filter faces");
    await phone.waitFor('document.querySelector(".ma-tile[data-gif=smile]") && !document.querySelector(".ma-tile[data-gif=love]")', "only faces");
    await phone.click(btn("Cancel", 'document.querySelector(".ma-media")'), "close phone picker");
    await phone.click('document.querySelector(".msg-back")', "back to conversations");
    await phone.waitFor('document.querySelector(".msg-phone-list .msg-row")', "recents");
    await shoot("recent-conversations", [phone]);
    const list = 'document.querySelector(".msg-phone-list")';
    assert.equal(await phone.eval(`${list}.querySelectorAll(".msg-row").length`), 2);
    assert.equal(await phone.eval(`${list}.querySelectorAll(".msg-mini-cover svg").length`), 1);
    await phone.click(`${list}.querySelector(".msg-tabs button:nth-child(2)")`, "unread only");
    assert.equal(await phone.eval(`${list}.querySelectorAll(".msg-row").length`), 1);
    assert.match(await phone.eval<string>(`${list}.querySelector(".msg-row").textContent`), /Sunset Kitchen/);
    await phone.click(btn("Requests"), "requests");
    await seen(phone, "No requests yet");
    await phone.click(btn("Recent"), "recent");
    await phone.fill('document.querySelector(".msg-phone-list .msg-filter input")', "@robin", "search by username");
    assert.equal(await phone.eval('document.querySelectorAll(".msg-phone-list .msg-row").length'), 1);
    await phone.click('document.querySelector(".msg-phone-list .msg-privacy-row")', "privacy");
    await seen(phone, "Show when I’m online");
    await shoot("message-privacy", [phone]);
    assert.deepEqual(views.flatMap((page) => page.errors), []);
  } finally { for (const page of views) await page.close(); }
});

test("username requests on a local relay and a project preview from Projects", { skip: SKIP, timeout: 120_000 }, async () => {
  const { createRelay } = await import("../server/message-relay.ts");
  const relay = createRelay(":memory:");
  await new Promise<void>((resolve) => relay.listen(0, "127.0.0.1", resolve));
  const address = relay.address();
  assert.ok(address && typeof address !== "string");
  const env = { BWOS_DIST: dist, ...ENV, BWOS_MESSAGES_RELAY: `http://127.0.0.1:${address.port}`, BWOS_MESSAGES_POLL_MS: "500" };
  const boxes: Side[] = [], views: Page[] = [];
  const projects = mkdtempSync(join(tmpdir(), "bwos-invitation-"));
  try {
    mkdirSync(join(projects, "Sunset Kitchen"));
    writeFileSync(join(projects, "Sunset Kitchen", "project.json"), JSON.stringify({ name: "Sunset Kitchen" }));
    const host = await side("Riley", env, (c) => { c.projects = { roots: [{ path: projects, kind: "mine" }] }; });
    boxes.push(host);
    const guest = await side("Jess", env);
    boxes.push(guest);
    const { default: sharp } = await import("sharp");
    for (const [os, handle, mode] of [[host, "rileyhome", "private"], [guest, "jessstudio", "public"]] as const) {
      const image = await sharp({ create: { width: 128, height: 128, channels: 3, background: os === host ? "#136354" : "#f7a542" } }).jpeg().toBuffer();
      const photo = "data:image/jpeg;base64," + image.toString("base64");
      const setup = await os.api.put("/os/api/messages/network", { handle, mode, presence: true, lastSeen: false, photo });
      assert.equal(setup.status, 200, JSON.stringify(setup.data));
    }
    const desktop = await open(host, "?view=messages&person=new", WIDTHS[0]);
    views.push(desktop);
    await desktop.waitFor('document.querySelector(".msg-search input")', "username search");
    await desktop.fill('document.querySelector(\'input[aria-label="Find by name or username"]\')', "@jess", "username");
    await desktop.click(btn("Search", 'document.querySelector(".msg-search")'), "Search");
    await seen(desktop, "jessstudio");
    await desktop.waitFor('document.querySelector(".msg-match img")?.naturalWidth === 96', "public profile photo in search");
    await shoot("username-search", [desktop]);
    await desktop.click(btn("Send request"), "Send request");
    await seen(desktop, "Waiting for");
    const phone = await open(guest, "?view=messages", WIDTHS[1]);
    views.push(phone);
    await phone.waitFor('document.querySelector(".msg-phone-list .msg-tabs button:last-child span")', "pending request", 20_000);
    assert.equal(await phone.eval('document.querySelectorAll(".msg-phone-list .msg-row").length'), 0);
    await phone.click('document.querySelector(".msg-phone-list .msg-tabs button:last-child")', "open requests");
    await phone.waitFor('document.querySelector(".msg-phone-list .msg-row")', "request row", 20_000);
    await phone.click('document.querySelector(".msg-phone-list .msg-row")', "Request from Riley");
    await phone.waitFor(btn("Accept"), "accept button");
    assert.equal(await phone.eval('!!document.querySelector(".msg-top .msg-avatar img")'), false, "a private picture stays hidden before acceptance");
    await shoot("message-request", [phone]);
    await phone.click(btn("Accept"), "Accept");
    await seen(desktop, "Nothing here yet", 20_000);
    await phone.waitFor('document.querySelector(".msg-top .msg-avatar img")?.naturalWidth === 96', "private photo after acceptance", 20_000);
    await desktop.front();
    await desktop.waitFor('document.querySelector(".msg-recents .msg-avatar img")?.naturalWidth === 96', "picture in recents", 20_000);
    // A two-part local upload. The recipient doesn't fetch it until they ask.
    await plus(desktop, "Photo or File");
    await desktop.waitFor('document.querySelector(".ms-pick input")', "file picker");
    await desktop.eval(`(() => {
      const input = document.querySelector(".ms-pick input"), transfer = new DataTransfer();
      const canvas = document.createElement("canvas");
      canvas.width = 128; canvas.height = 64;
      const bytes = Uint8Array.from(atob(canvas.toDataURL().split(",")[1]), c => c.charCodeAt(0));
      transfer.items.add(new File([bytes, new Uint8Array(96000)], "proof.png", {type:"image/png"}));
      input.files = transfer.files;
      input.dispatchEvent(new Event("change", {bubbles:true}));
    })()`);
    await desktop.waitFor('document.querySelector(".ms-preview")', "file preview");
    await desktop.click(btn("Send", 'document.querySelector(".msg-form")'), "send local fixture");
    // (the picture itself in the chat, small, as in a set; the whole file isn't fetched until it's pressed)
    const picture = `[...document.querySelectorAll(".ms-photos button")].find((b) => b.getAttribute("aria-label") === "proof.png" || b.textContent.includes("proof.png"))`;
    await phone.front();
    await phone.waitFor('document.querySelector(".msg-covered")', "first picture covered", 20_000);
    assert.equal(await phone.eval("!!document.querySelector('.ms-photos')"), false);
    await phone.click(btn("Show", 'document.querySelector(".msg-covered")'), "trust pictures from this person");
    await phone.waitFor(picture, "the picture in the chat", 20_000);
    const whole = () => phone.sent.filter((x) => /\/items\/[^/]+\/(album|media)\?/.test(x) && !x.includes("preview=1")).length;
    assert.equal(whole(), 0, "the file itself waits to be asked for");
    await phone.click(picture, "open the shared picture");
    await phone.waitFor('document.querySelector(".media-viewer .mv-item img")?.naturalWidth === 128', "image decoded on the phone");
    assert.ok(whole() > 0);
    await phone.press("Escape");
    await phone.waitFor('!document.querySelector(".media-viewer")', "the picture closed");
    await desktop.front();
    await plus(desktop, "Photo or File");
    await desktop.waitFor('document.querySelector(".ms-pick input")', "audio picker");
    // A short, silent PCM wave generated for this test. No external media requests.
    await desktop.eval(`(() => {
      const input = document.querySelector(".ms-pick input"), transfer = new DataTransfer();
      const wav = new Uint8Array(8044).fill(128), view = new DataView(wav.buffer);
      const word = (p, s) => wav.set(new TextEncoder().encode(s), p);
      word(0,"RIFF"); word(8,"WAVEfmt "); word(36,"data");
      for (const [p, v] of [[4,8036],[16,16],[24,8000],[28,8000],[40,8000]]) view.setUint32(p, v, true);
      for (const [p, v] of [[20,1],[22,1],[32,1],[34,8]]) view.setUint16(p, v, true);
      transfer.items.add(new File([wav], "Kitchen sketch.wav", {type:"audio/wav"}));
      input.files = transfer.files;
      input.dispatchEvent(new Event("change", {bubbles:true}));
    })()`);
    await desktop.waitFor('document.querySelector(".ms-preview")', "audio preview");
    await desktop.click(btn("Send", 'document.querySelector(".msg-form")'), "send local audio");
    await seen(phone, "Kitchen sketch.wav", 20_000);
    assert.equal(await phone.eval('!!document.querySelector(".ms-card audio")'), false);
    await phone.click(btn("Play here"), "play audio");
    await phone.waitFor('document.querySelector(".ms-card audio")?.duration === 1', "one second of playable audio");
    await shoot("audio-player", [phone]);
    await desktop.front();
    await go(desktop, host, "?view=projects");
    await desktop.waitFor('document.querySelector(".pj-card-name")', "project cards");
    await desktop.click('[...document.querySelectorAll(".pj-card-name")].find((n) => n.textContent === "Sunset Kitchen")', "Sunset Kitchen");
    await desktop.waitFor(btn("Share", 'document.querySelector(".pc-header-actions")'), "project actions");
    await desktop.click(btn("Share", 'document.querySelector(".pc-header-actions")'), "Share");
    await desktop.waitFor(btn("Share in Messages"), "project share options");
    await desktop.click(btn("Share in Messages"), "Messages");
    await desktop.waitFor('document.querySelector(".ms-inline .ms-preview") && document.querySelector(".ms-inline select")?.options.length === 2', "project and recipient");
    const send = 'document.querySelector(".ms-inline .btn.primary")';
    assert.equal(await desktop.eval(send + ".disabled"), true);
    await desktop.eval('const recipient = document.querySelector(".ms-inline select"); recipient.selectedIndex = 1; recipient.dispatchEvent(new Event("change", { bubbles: true }))');
    await desktop.waitFor(`!${send}.disabled`, "recipient chosen");
    await shoot("project-preview", [desktop]);
    assert.deepEqual(views.flatMap((page) => page.errors), []);
  } finally {
    for (const page of views) await page.close().catch(() => {});
    for (const box of boxes) { await stop(box.srv); rmSync(box.box.dir, { recursive: true, force: true }); }
    relay.close();
    rmSync(projects, { recursive: true, force: true });
  }
});

test("the profile picture editor previews a local crop, saves it, and restores initials on removal", { skip: SKIP, timeout: 90_000 }, async () => {
  const local = await side("Avery", { BWOS_DIST: dist });
  try {
    const page = await open(local, "?view=messages&person=new", WIDTHS[0]);
    const editor = 'document.querySelector("dialog.msg-privacy")', row = 'document.querySelector(".msg-add .msg-privacy-row")';
    await page.waitFor(row, "profile settings");
    await page.click(row, "Message Privacy");
    await seen(page, "Add photo");
    const toggle = (key: string) => editor + `.querySelector('[role=switch][aria-label="${key}"]')`;
    const online = toggle("Use online Messages"), search = toggle("Show me in search");
    const preview = editor + '.querySelector(".ma-preview")';
    assert.ok(await page.eval(search + ".disabled"));
    await page.click(online, "go online");
    await page.waitFor(preview + '.dataset.mode === "private"', "default to contacts only");
    await page.click(search, "show profile in search");
    await page.waitFor(preview + '.dataset.mode === "public"', "preview a searchable profile");
    assert.equal((await local.api.get("/os/api/messages")).data.network.mode, "local");
    await page.click(online, "go local");
    await page.waitFor(search + ".disabled && " + search + ".getAttribute(\"aria-checked\") !== \"true\"", "offline also removes search");
    await page.click(online, "reconnect");
    await page.waitFor(preview + '.dataset.mode === "private"', "search must be opted into again");
    await page.click(online, "keep this photo local");
    const input = 'document.querySelector(".msg-privacy .ma-preview input[type=file]")';
    const img = 'document.querySelector(".msg-privacy .msg-edit-photo img")';
    await page.eval(`(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 350; canvas.height = 240;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "orange"; ctx.fillRect(0, 0, 350, 240);
      const png = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
      const transfer = new DataTransfer();
      transfer.items.add(new File([png], "photo.png", { type: "image/png" }));
      const input = ${input};
      input.files = transfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await page.waitFor(`${img}?.naturalWidth === 128 && ${img}?.naturalHeight === 128`, "local square preview");
    const photo = async () => (await local.api.get("/os/api/messages")).data.network.photo;
    assert.equal(await photo(), undefined, "selection alone doesn't publish");
    const save = btn("Save privacy settings", editor);
    await page.click(save, "save the picture");
    await page.waitFor(`${img}?.naturalWidth === 96`, "saved thumbnail");
    assert.match(await photo(), /^data:image\/jpeg;base64,/);
    await page.waitFor(`${btn("Remove", editor)}?.disabled === false`, "the form is ready again after the save");
    await page.click(btn("Remove", editor), "remove the picture");
    await page.click(save, "save initials");
    await until(photo, p => !p, "no stored picture");
    assert.equal(await page.eval('document.querySelector(".msg-privacy .msg-edit-photo .msg-avatar").textContent'), "A");
    assert.deepEqual(page.errors, []);
    await page.close();
  } finally {
    await stop(local.srv).catch(() => {});
    rmSync(local.box.dir, { recursive: true, force: true });
  }
});

test("a change made right after saving the privacy settings is not thrown away by the refresh", { skip: SKIP, timeout: 90_000 }, async () => {
  const local = await side("Avery", { BWOS_DIST: dist });
  try {
    const page = await open(local, "?view=messages&person=new", WIDTHS[0]);
    const editor = 'document.querySelector("dialog.msg-privacy")', row = 'document.querySelector(".msg-add .msg-privacy-row")';
    await page.waitFor(row, "profile settings");
    await page.click(row, "Message Privacy");
    await seen(page, "Add photo");
    const img = 'document.querySelector(".msg-privacy .msg-edit-photo img")';
    await page.eval(`(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 350; canvas.height = 240;
      canvas.getContext("2d").fillRect(0, 0, 350, 240);
      const png = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
      const transfer = new DataTransfer();
      transfer.items.add(new File([png], "photo.png", { type: "image/png" }));
      const input = document.querySelector(".msg-privacy .ma-preview input[type=file]");
      input.files = transfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await page.waitFor(`${img}?.naturalWidth === 128`, "local square preview");
    // a slow link: the overview the page asks for after the save is held back until the test lets it through
    await page.eval(`(() => {
      const real = window.fetch;
      window.held = 0; window.landed = 0;
      window.gate = new Promise(resolve => { window.letThrough = resolve; });
      window.fetch = (input, init) => {
        const url = typeof input === "string" ? input : input.url ?? String(input);
        if (!window.gate || (init?.method ?? "GET") !== "GET" || !/\\/os\\/api\\/messages(\\?|$)/.test(url)) return real(input, init);
        window.held++;
        return window.gate.then(() => real(input, init)).finally(() => { window.landed++; });
      };
    })()`);
    const photo = async () => (await local.api.get("/os/api/messages")).data.network.photo;
    const save = btn("Save privacy settings", editor), remove = btn("Remove", editor);
    await page.click(save, "save the picture");
    await until(photo, p => /^data:image\/jpeg;base64,/.test(p ?? ""), "the picture is stored");
    await page.waitFor(`${img}?.naturalWidth === 96 && window.held > 0`, "saved thumbnail, with the refresh still on its way");
    // the person presses Remove before the refresh lands; a press the form took must still stand afterwards
    const took = await page.eval<boolean>(`(() => { const b = ${remove}; if (!b || b.disabled) return false; b.click(); return true; })()`);
    await page.eval("(() => { const open = window.letThrough; window.gate = null; open(); })()");
    await page.waitFor(`window.landed >= window.held && ${save}?.disabled === false`, "the refresh landed");
    await new Promise(resolve => setTimeout(resolve, 300));
    if (took) assert.equal(await page.eval(`!!${img}`), false, "the form took Remove, then put the picture back by itself");
    else {
      await page.waitFor(`${remove}?.disabled === false`, "Remove is ready once the refresh landed");
      await page.click(remove, "remove the picture");
    }
    await page.click(save, "save initials");
    await until(photo, p => !p, "no stored picture");
    assert.deepEqual(page.errors, []);
    await page.close();
  } finally {
    await stop(local.srv).catch(() => {});
    rmSync(local.box.dir, { recursive: true, force: true });
  }
});

test("a profile the directory couldn't be told to hide is said from the save's own answer, until an answer says it's gone", { skip: SKIP, timeout: 90_000 }, async () => {
  const { createRelay } = await import("../server/message-relay.ts");
  let relay = createRelay(":memory:"), port = 0;
  const listen = () => new Promise<void>((resolve) => relay.listen(port, "127.0.0.1", resolve));
  const shut = () => new Promise<void>((resolve) => { relay.close(() => resolve()); relay.closeAllConnections(); });
  await listen();
  port = (relay.address() as { port: number }).port;
  const local = await side("Avery", { BWOS_DIST: dist, ...ENV, BWOS_MESSAGES_RELAY: `http://127.0.0.1:${port}`, BWOS_MESSAGES_POLL_MS: "500" });
  let up = true;
  try {
    const setup = await local.api.put("/os/api/messages/network", { handle: "averyhome", mode: "public", offlineSearch: true, presence: true, lastSeen: false });
    assert.equal(setup.status, 200, JSON.stringify(setup.data));
    const page = await open(local, "?view=messages&person=new", WIDTHS[0]);
    const editor = 'document.querySelector("dialog.msg-privacy")', row = 'document.querySelector(".msg-add .msg-privacy-row")';
    const save = btn("Save privacy settings", editor), warning = `[...${editor}.querySelectorAll("[role=alert]")].some((x) => /^Your profile may still be visible\\./.test(x.textContent))`;
    const elsewhere = `[...document.querySelectorAll(".msg-recents [role=alert]")].some((x) => /^Your profile may still appear in search\\./.test(x.textContent))`;
    await page.waitFor(row, "profile settings");
    await page.click(row, "Message Privacy");
    await page.waitFor(`${editor}?.querySelector(".ma-preview").dataset.mode === "public"`, "a searchable profile");
    // the directory goes, and every overview after the save fails too: the save's own answer is all there is to go by
    await shut(); up = false;
    await page.eval(`(() => {
      const real = window.fetch;
      window.lost = 0; window.cut = true;
      window.fetch = (input, init) => {
        const url = typeof input === "string" ? input : input.url ?? String(input);
        if (!window.cut || (init?.method ?? "GET") !== "GET" || !/\\/os\\/api\\/messages(\\?|$)/.test(url)) return real(input, init);
        window.lost++;
        return Promise.reject(new TypeError("Failed to fetch"));
      };
    })()`);
    await page.click(editor + `.querySelector('[role=switch][aria-label="Use online Messages"]')`, "go local");
    await page.waitFor(`${editor}.querySelector(".ma-preview").dataset.mode === "local"`, "on this OS only");
    await page.click(save, "Save");
    await page.waitFor(warning, "the warning, from the answer", 20_000);
    await page.waitFor(`window.lost > 0 && ${save}?.disabled === false`, "the refresh failed");
    await page.settle();
    assert.equal(await page.eval(warning), true, "still said once the refresh failed");
    assert.equal(await page.eval(`!!${editor}.querySelector(".msg-saved")`), false, "and never called saved");
    // closed and opened again, it's still said: here, and on the list
    await page.press("Escape");
    await page.waitFor(`!${editor}`, "closed");
    assert.equal(await page.eval(elsewhere), true, "the list says it too");
    await page.click(row, "Message Privacy again");
    await page.waitFor(`${editor} && ${warning}`, "said again");
    // back in reach: an overview that still has it pending keeps it, and a save that gets through takes it away
    await page.eval(`window.cut = false; dispatchEvent(new Event("messages-live"))`);
    await page.waitFor(`performance.getEntriesByType("resource").some((e) => /\\/os\\/api\\/messages$/.test(e.name) && e.startTime > 0)`, "an overview");
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.equal(await page.eval(warning), true, "an overview that says it's pending keeps it");
    relay = createRelay(":memory:"); await listen(); up = true;
    await page.click(save, "Save again");
    await page.waitFor(`!(${warning}) && !(${elsewhere})`, "gone once the directory took it", 20_000);
    assert.equal((await local.api.get("/os/api/messages")).data.network.hidePending ?? false, false);
    assert.deepEqual(page.errors, []);
    await page.close();
  } finally {
    await stop(local.srv).catch(() => {});
    if (up) await shut();
    rmSync(local.box.dir, { recursive: true, force: true });
  }
});

test("voice notes, local GIFs and selected-message review require explicit actions", { skip: SKIP, timeout: 90_000 }, async () => {
  const pat = await talker("Pat");
  await pat.texts(["Leave this one private.", "Review the orange cover."]);
  const page = await open(sam, `?view=messages&person=${pat.link}`, WIDTHS[0]);
  const items = async () => (await sam.api.get("/os/api/messages/people/" + pat.link)).data.items;
  try {
    await seen(page, "Review the orange cover.");
    await page.click('document.querySelectorAll(".ma-agent")[1]', "Send to agent");
    await page.waitFor('document.querySelector(".ma-dialog[open]")', "review selection");
    assert.equal(await page.eval('document.querySelector(".ma-dialog blockquote").textContent'), "Review the orange cover.");
    assert.equal(await page.eval('document.querySelector(".ma-dialog .primary").disabled'), true);
    await shoot("agent-selection", [page]);
    await page.click(btn("Cancel", 'document.querySelector(".ma-dialog")'), "cancel agent handoff");
    await page.waitFor('!document.querySelector(".ma-dialog")', "agent dialog closed");

    // Record silence from Web Audio without opening a physical microphone.
    await page.eval(`(async () => {
      const context = window.__silent = new AudioContext();
      await context.resume();
      const audio = context.createConstantSource();
      audio.offset.value = 0;
      audio.start();
      navigator.mediaDevices.getUserMedia = async () => {
        const target = context.createMediaStreamDestination();
        audio.connect(target);
        window.__track = target.stream.getAudioTracks()[0];
        return target.stream;
      };
    })()`);
    await page.click('document.querySelector(".ma-voice")', "voice note");
    await page.click(btn("Start recording"), "start");
    await page.waitFor(btn("Stop", 'document.querySelector(".ma-record")'), "recording");
    await sleep(500);
    await page.click(btn("Stop", 'document.querySelector(".ma-record")'), "stop");
    await page.waitFor('document.querySelector(".ma-review audio")?.readyState >= 1', "recording preview");
    assert.equal(await page.eval("window.__track.readyState"), "ended");
    await shoot("voice-note-preview", [page]);
    await page.click(btn("Cancel", 'document.querySelector(".ma-media")'), "discard recording");
    await page.eval("window.__silent.close()");
    assert.equal((await items()).length, 2);
    await plus(page, "Stickers");
    await page.waitFor('[...document.querySelectorAll(".ma-grid img")].filter(img => img.naturalWidth).length === 36', "built-in GIFs");
    await shoot("gif-picker", [page]);
    assert.equal(await page.eval('document.querySelector(".ma-find input[type=file]")?.accept'), "image/gif");
    await page.eval(`(async () => {
      const input = document.querySelector(".ma-find input[type=file]");
      const blob = await (await fetch(document.querySelector(".ma-grid img").src)).blob();
      const transfer = new DataTransfer();
      transfer.items.add(new File([blob], "my-own.gif", {type: "image/gif"}));
      input.files = transfer.files;
      input.dispatchEvent(new Event("change", {bubbles: true}));
    })()`);
    await page.waitFor('document.querySelector(".ma-review img")?.alt === "my-own.gif"', "preview a personal GIF");
    await page.click(btn("Choose another", 'document.querySelector(".ma-media")'), "discard personal GIF");
    await page.fill('document.querySelector(".ma-search input")', "REd HeArt", "search GIF keywords");
    await page.waitFor('document.querySelector(".ma-tile[data-gif=love]") && !document.querySelector(".ma-tile[data-gif=smile]")', "matching GIFs");
    await page.click('document.querySelector(".ma-tile[data-gif=love] .ma-star")', "favorite reaction");
    await page.waitFor('localStorage.getItem("bwos.messages.gifFavorites.v1") === JSON.stringify(["love"])', "save only a built-in ID");
    await page.click(btn("Cancel", 'document.querySelector(".ma-media")'), "cancel picker");
    await plus(page, "Stickers");
    await page.click(btn("Favorites", 'document.querySelector(".ma-chips")'), "favorite GIFs");
    await page.waitFor('document.querySelectorAll(".ma-tile").length === 1 && document.querySelector(".ma-tile[data-gif=love]")', "saved favorite");
    await page.click('document.querySelector(".ma-tile[data-gif=love] .ma-pick")', "choose reaction");
    await page.waitFor('document.querySelector(".ma-review img")?.naturalWidth === 224', "GIF preview");
    assert.equal((await items()).length, 2, "nothing shared by picking a GIF");
    await page.click(btn("Send", 'document.querySelector(".ma-media")'), "send local GIF");
    const gif = `[...document.querySelectorAll(".ms-photos button")].at(-1)`;
    await page.waitFor(gif, "GIF in thread");
    assert.match(await page.eval<string>(`${gif}.textContent`), /GIF/, "it says it's a GIF");
    await page.click(gif, "open the GIF");
    await page.waitFor('document.querySelector(".media-viewer .mv-item img")?.naturalWidth === 224', "GIF decoded");
    await page.press("Escape");
    await page.waitFor('!document.querySelector(".media-viewer")', "the GIF closed");
    assert.equal((await items()).at(-1).share.mime, "image/gif");
    assert.deepEqual(page.errors, []);
  } finally { await page.close().catch(() => {}); }
});

test("a full browser store sends nothing across reload and a lost reply checks the original while edits survive",
  { skip: SKIP, timeout: 45_000 }, async () => {
    const { link: chat } = await linkedTo(robin, standIn("Juniper"));
    const page = await open(robin, "?view=messages&person=" + chat, WIDTHS[0]);
    const field = 'document.querySelector(".msg-composer textarea")';
    const send = SEND;
    const original = "A browser fixture text", edit = "My separate browser edit";
    try {
      await page.waitFor(field, "the editable chat draft");
      await page.fill(field, original, "the fixture draft");
      await page.eval(`(() => {
        const write = Storage.prototype.setItem;
        Storage.prototype.setItem = function(key, value) {
          if (this === sessionStorage && key.endsWith(":send")) {
            write.call(this, key, value);
            throw new DOMException("Fixture storage rejected a partial write", "QuotaExceededError");
          }
          return write.call(this, key, value);
        };
      })()`);
      await page.click(send, "submit with storage full");
      await seen(page, "Couldn’t save this draft. Nothing was sent.");
      assert.deepEqual((await thread(robin, chat)).items, []);
      await go(page, robin, "?view=messages&person=" + chat);
      await page.waitFor(`${field}?.value === ${JSON.stringify(original)}`, "the original draft after reload");
      assert.deepEqual((await thread(robin, chat)).items, []);
      await page.eval(`(() => {
        const fetchIt = window.fetch;
        window.fetch = async (url, init) => {
          if (String(url).endsWith("/text-once")) {
            await fetchIt(url, init);
            throw new Error("Fixture dropped reply");
          }
          if (String(url).endsWith("/text-result")) throw new Error("Fixture lookup interrupted");
          return fetchIt(url, init);
        };
      })()`);
      await page.click(send, "send the fixture once");
      await seen(page, "Couldn’t confirm it sent.");
      assert.equal(await page.eval('document.body.innerText.includes("Checking whether it sent")'), false);
      await page.fill(field, edit, "a separate edit while the original is pending");
      assert.ok(await page.eval(`(() => {
        const box = document.querySelector(".msg-composer");
        const notice = box.querySelector(".msg-field-bad").getBoundingClientRect();
        const original = box.querySelector(".msg-kept").getBoundingClientRect();
        return original.top >= notice.bottom;
      })()`), "the notice and original words have distinct lines");
      await go(page, robin, "?view=messages&person=" + chat);
      await seen(page, original);
      await page.waitFor(`${field}?.value === ${JSON.stringify(edit)} && !(document.body.innerText.includes("Check again"))`, "the checked result and later edit");
      assert.deepEqual((await thread(robin, chat)).items.map((row: any) => row.text), [original]);
    } finally { await page.close(); }
  });

test("an unconfirmed browser chat disables Send and replaces its away promise", { skip: SKIP, timeout: 45_000 }, async () => {
  const { link: chat } = await linkedTo(robin, standIn("Maple"));
  const page = await open(robin, "?view=messages&person=" + chat, WIDTHS[0]);
  const field = 'document.querySelector(".msg-composer textarea")';
  try {
    await page.waitFor(field, "the editable chat draft");
    await page.eval(`(() => {
      const fetchIt = window.fetch;
      window.fetch = async (url, init) => {
        const result = await fetchIt(url, init);
        const address = String(url), id = ${JSON.stringify(chat)};
        if (!address.endsWith("/people/" + id) && !address.endsWith("/os/api/messages")) return result;
        const data = await result.json();
        const person = data.person ?? data.people?.find(item => item.id === id);
        if (person) person.unconfirmed = person.away = Date.now();
        return Response.json(data);
      };
      window.dispatchEvent(new CustomEvent("messages-live", { detail: { person: null } }));
    })()`);
    await seen(page, "Your OS is still trying to confirm this connection.");
    await page.fill(field, "A chat waiting for confirmation", "the draft");
    assert.equal(await page.eval(`${SEND}.disabled`), true);
    assert.equal(await page.eval('document.body.innerText.includes("Waits here until their OS is back.")'), false);
    assert.deepEqual((await thread(robin, chat)).items, []);
  } finally { await page.close(); }
});

test("the browser distinguishes a lost first media reply, a lost final reply, and a long name",
  { skip: SKIP, timeout: 45_000 }, async () => {
    const { link: chat } = await linkedTo(robin, standIn("Cypress"));
    const page = await open(robin, "?view=messages&person=" + chat, WIDTHS[0]);
    try {
      await page.waitFor('document.querySelector(".msg-plus")', "the media control");
      await plus(page, "Photo or File");
      await page.waitFor('document.querySelector(".ms-pick input")', "the file picker");
      await page.eval(`(() => {
        const original = window.fetch;
        let attempts = 0;
        window.fixtureUploads = () => attempts;
        window.fetch = async (url, init) => {
          if (!String(url).endsWith("/upload")) return original(url, init);
          attempts++;
          const part = JSON.parse(init.body);
          if (window.fixtureLost === Number(part.offset > 0)) throw new Error("Fixture dropped media reply");
          return Response.json({ upload: "fixture-upload", offset: 96000 });
        };
      })()`);
      async function choose(name: string, lost: number) {
        await page.eval(`(() => {
          window.fixtureLost = ${lost};
          const input = document.querySelector(".ms-pick input"), transfer = new DataTransfer();
          transfer.items.add(new File([new Uint8Array(96001)], ${JSON.stringify(name)}, {type:"image/png"}));
          input.files = transfer.files;
          input.dispatchEvent(new Event("change", {bubbles:true}));
        })()`);
        await page.click(btn("Send", 'document.querySelector(".msg-form")'), "send fixture media");
      }
      await choose("First.png", 0);
      await seen(page, "Choose the file again to restart the upload.");
      assert.equal(await page.eval("window.fixtureUploads()"), 1);
      await choose("Final.png", 1);
      await seen(page, "Couldn’t confirm it sent.");
      assert.equal(await page.eval("window.fixtureUploads()"), 3);
      await choose("x".repeat(181), 0);
      await seen(page, "Give the file a shorter name and try again.");
      assert.equal(await page.eval("window.fixtureUploads()"), 3);
    } finally { await page.close(); }
  });

for (const cover of ["dialog", "More sheet"]) test(`a ${cover} covering a browser chat pauses reading and closing it starts the full delay`,
  { skip: SKIP, timeout: 45_000 }, async () => {
    const peer = standIn("Spruce"), { link: chat, pin, hostBox } = await linkedTo(robin, peer);
    const page = await open(robin, "?view=messages&person=" + chat, WIDTHS[cover === "dialog" ? 0 : 1]);
    try {
      await page.waitFor('document.querySelector(".msg-scroll")', "the chat viewport");
      if (cover === "More sheet") await page.click('document.querySelector("button[title=More]")', "More for this chat");
      else await page.eval(`(() => {
        const dialog = document.createElement("dialog");
        dialog.textContent = "Synthetic cover";
        dialog.id = "synthetic-cover";
        document.body.append(dialog);
        dialog.showModal();
      })()`);
      const env = sealFrom(peer, { link: chat, toFp: mc.fp(pin), toBox: hostBox, n: 1,
        fields: { kind: "text", text: "An arrival behind a cover" } });
      assert.equal((await call(robin.box.base, "/send", { sign: peer.sign, link: chat }, { box: peer.boxKey, envs: [env] })).status, 200);
      await seen(page, "An arrival behind a cover");
      await sleep(500);
      assert.equal((await thread(robin, chat)).person.unread, 1);
      if (cover === "More sheet") {
        assert.equal(await page.eval('!!document.querySelector(".ctx-menu")'), true);
        await page.eval('document.querySelector(".ctx-scrim").click()');
      } else await page.eval('document.getElementById("synthetic-cover").remove()');
      await sleep(230);
      assert.equal((await thread(robin, chat)).person.unread, 1);
      await until(() => thread(robin, chat), value => value.person.unread === 0, "the uncovered row to be read");
    } finally { await page.close(); }
  });

test("browser recovery sets aside an unknown or unsupported send across reload and resets only the damaged copy",
  { skip: SKIP, timeout: 120_000 }, async () => {
    const { link: chat } = await linkedTo(robin, standIn("Fennel"));
    const url = "?view=messages&person=" + chat;
    const page = await open(robin, url, WIDTHS[1]);
    const field = 'document.querySelector(".msg-composer textarea")';
    const send = SEND;
    const edit = "Separate browser edit";
    try {
      for (const unsupported of [false, true]) {
        await page.waitFor(field, "the editable chat draft");
        await page.fill(field, "A message I no longer want to send", "original words");
        await page.eval(`(() => {
          const request = window.fetch;
          window.fetch = async (url, init) => {
            if (String(url).endsWith("/text-once")) throw new Error("Fixture disconnected before send");
            return request(url, init);
          };
        })()`);
        await page.click(send, "submit original");
        await seen(page, "Your OS has no record of this message.");
        await page.fill(field, edit, "a separate edit");
        await go(page, robin, url);
        await seen(page, "Your OS has no record of this message.");
        if (unsupported) {
          await page.eval(`(() => {
            const request = window.fetch;
            window.fetch = async (url, init) => String(url).endsWith("/text-result")
              ? Response.json({}, { status: 404 }) : request(url, init);
          })()`);
          await page.click(btn("Check again"), "check on an older connection");
          await seen(page, "This connection can’t check whether the message sent.");
          assert.equal(await page.eval(`!!${btn("Send original message")}`), false);
        } else await shoot("recovery-original", [page]);
        await page.click(btn("Don’t send it"), "set aside the original");
        await seen(page, "Set aside. If the first try was already on its way, it may still arrive.");
        assert.deepEqual((await thread(robin, chat)).items, []);
        await page.waitFor(`${field}?.value === ${JSON.stringify(edit)} && !${send}.disabled`, "the editable draft unlocked");
        await go(page, robin, url);
        await page.waitFor(`${field}?.value === ${JSON.stringify(edit)} && !${send}.disabled`, "no held operation after reload");
      }
      await page.eval(`window.fixtureSendKey = Object.keys(sessionStorage).find(key => key.includes(${JSON.stringify(chat)})) + ":send";
        sessionStorage.setItem(window.fixtureSendKey, "{broken");`);
      await go(page, robin, url);
      await seen(page, "Couldn’t read a message you were sending.");
      await page.eval(`(() => {
        const drop = Storage.prototype.removeItem;
        window.restoreRemoval = () => { Storage.prototype.removeItem = drop; };
        Storage.prototype.removeItem = function(key) { if (!key.endsWith(":send")) drop.call(this, key); };
      })()`);
      await page.click(btn("Start fresh"), "reset with a storage failure");
      await seen(page, "Couldn’t clear the saved copy of this message.");
      assert.equal(await page.eval(`${send}.disabled`), true);
      await page.eval("window.restoreRemoval()");
      await page.click(btn("Start fresh"), "reset this chat’s damaged copy");
      await go(page, robin, url);
      await page.waitFor(`${field}?.value === ${JSON.stringify(edit)} && !${send}.disabled`, "the saved edit after reset and reload");
      await shoot("recovery-fresh", [page]);
      assert.deepEqual((await thread(robin, chat)).items, []);
      await page.click(send, "send the edit as its own message");
      await until(() => thread(robin, chat), v => v.items.length === 1, "only the explicit new send");
      assert.deepEqual((await thread(robin, chat)).items.map((row: any) => row.text), [edit]);
    } finally { await page.close(); }
  });

test("browser send and lookup time out during the body read while holding the same operation",
  { skip: SKIP, timeout: 45_000 }, async () => {
    const { link: chat } = await linkedTo(robin, standIn("Sorrel"));
    const page = await open(robin, "?view=messages&person=" + chat, WIDTHS[0]);
    const field = 'document.querySelector(".msg-composer textarea")';
    try {
      await page.waitFor(field, "the editable chat draft");
      await page.fill(field, "A text with a stalled reply body", "original words");
      await page.eval(`(() => {
        const request = window.fetch, timeout = AbortSignal.timeout;
        AbortSignal.timeout = ms => timeout(ms === 12000 ? 500 : ms);
        window.fixtureCalls = [];
        window.fetch = async (url, init) => {
          if (!/\\/text-(once|result)$/.test(String(url))) return request(url, init);
          window.fixtureCalls.push({ url: String(url), body: init.body });
          const reply = await request(url, init);
          await reply.body.cancel();
          return new Response(new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("{"));
              init.signal.addEventListener("abort", () => controller.error(init.signal.reason), { once: true });
            }
          }));
        };
      })()`);
      await page.click(SEND, "send before the reply body stalls");
      await page.waitFor(btn("Check again"), "the idle check button after send timeout");
      await page.click(btn("Check again"), "lookup before its reply body stalls");
      await page.waitFor(`window.fixtureCalls.length === 2 && ${btn("Check again")}`, "the idle check button after lookup timeout");
      const calls = await page.eval<{ url: string; body: string }[]>("window.fixtureCalls");
      assert.deepEqual(calls.map(c => c.url.split("/").at(-1)), ["text-once", "text-result"]);
      assert.equal(calls[0].body, calls[1].body);
      assert.equal((await thread(robin, chat)).items.length, 1);
    } finally { await page.close(); }
  });
