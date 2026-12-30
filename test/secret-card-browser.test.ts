// The secret card and the /secret box in a real browser (fix pass 1: C, E5, I, J), on a throwaway OS with a stand-in
// Hermes (its chat database, so the OS's note shows up in the chat's history), a stand-in password-manager hook and a
// stand-in Square. At a desktop's width and a phone's: the card's words and layout, a pasted line break refused (never
// stripped), "taken" with Enter always an ordinary Save and Replace it a choice of its own, a refusal outlining the box
// until it's edited, a key set there after the card opened asking for one more press with the warning showing, a save
// that couldn't be confirmed, the /secret box filing like the card, and one quiet receipt row in the chat, never the
// owner's own bubble. Fix pass 2, J: "couldn't confirm" calm with Try again (J1), the top Save off while the taken
// choices are open and Replace it the risky one set apart (J2), a replace confirmed once in amber with Replace key (J3),
// the box with nothing chosen until a place is picked (J4), no pop-up after a box save in the chat and a quiet row when
// the agent isn't told (J5), the rename box's own id (J6), the box's refusal and choices in view (J7), the readable
// place in its callout (J8). With BWOS_SHOTS=<dir>, a picture of each state at both widths. Every value is made up.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { fakeHermes } from "./fake-hermes-state.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const SHOTS = process.env.BWOS_SHOTS && process.env.BWOS_SHOTS !== "off" ? process.env.BWOS_SHOTS : null;
const SID = "made-up-chat-0001";

let dist = "", chrome: Browser | null = null, box: Box, srv: ChildProcess, square: Server, hermes: Server, filerDir = "", home = "";
let mira: ReturnType<typeof fakeHermes>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const runs = () => existsSync(join(filerDir, "runs.jsonl")) ? readFileSync(join(filerDir, "runs.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]) : [];
const filerDoes = (mode: "ok" | "taken" | "fail") => writeFileSync(join(filerDir, "mode"), mode);
const agentEnv = () => readFileSync(join(home, ".env"), "utf8");
const runsReach = async (n: number) => { for (const end = Date.now() + 15_000; runs().length < n; await sleep(50)) if (Date.now() > end) throw new Error(`the hook ran ${runs().length} times, not ${n}`); };
// The page's own refresh of the waiting cards, which a test can hold (window.__hold): while held it gets the last answer
// again, so a card can't learn of something that changed on the server before the owner presses Save.
const HOLDABLE = `(() => { const f = window.fetch; let last = null; window.fetch = async (u, o) => {
  const poll = String(u).endsWith("/os/api/secrets/asks") && !(o && o.method && o.method !== "GET");
  if (poll && window.__hold && last) return new Response(last, { status: 200, headers: { "content-type": "application/json" } });
  const r = await f(u, o), said = poll && r.ok ? await r.clone().text() : null;
  if (poll && window.__hold && last) return new Response(last, { status: 200, headers: { "content-type": "application/json" } }); // (on its way when the hold began)
  if (said !== null) last = said; return r; }; })();`;
// The page's save of a value, which a test can hold (window.__slow, let go with window.__go): the outside check takes a
// while, and the owner is still at the box.
const SLOW = `(() => { const f = window.fetch; window.fetch = async (u, o) => {
  if (window.__slow && /\\/os\\/api\\/secrets\\/(asks\\/[^/]+\\/)?give$/.test(String(u))) await new Promise((r) => { window.__go = r; });
  return f(u, o); }; })();`;
const ask = async (body: Record<string, unknown>) => {
  const r = await fetch(`${box.base}/os/api/agent/secrets/asks`, { method: "POST", headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const t = await r.text();
  assert.equal(r.status, 200, t);
  return JSON.parse(t) as { id: string };
};

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  cpSync(join(REPO, "public", "bots"), join(dist, "bots"), { recursive: true });
  chrome = await launch((found as { bin: string }).bin);
  box = await sandbox();
  home = join(box.dir, "home", ".hermes");
  mira = fakeHermes(home);
  mira.session(SID, "api_server", "Card payments on invoices");
  mira.say(SID, "user", "Can you get the voice key set up?", Date.now() / 1000 - 300);
  mira.say(SID, "assistant", "I've asked for it in a private card below. Don't paste it here.", Date.now() / 1000 - 290);
  // Hermes: every message the OS sends a chat is written into its database, as Hermes does, and the reply ends at once
  hermes = createServer((req, res) => {
    const url = req.url ?? "";
    const stream = req.method === "POST" ? /^\/api\/sessions\/([^/]+)\/chat\/stream$/.exec(url) : null;
    if (stream) {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => { mira.say(decodeURIComponent(stream[1]), "user", String(JSON.parse(raw || "{}").input ?? "")); setTimeout(() => mira.send("run.completed", {}, true), 50); });
    }
    mira.handle(req, res, url);
  });
  await new Promise<void>((r) => hermes.listen(0, "127.0.0.1", () => r()));
  mkdirSync(join(REPO, ".artifacts"), { recursive: true });
  filerDir = mkdtempSync(join(REPO, ".artifacts", "card-filer-"));
  const filer = join(filerDir, "filer.mjs");
  writeFileSync(filer, `#!${process.execPath}
import fs from "node:fs";
const dir = ${JSON.stringify(filerDir)}, mode = fs.readFileSync(dir + "/mode", "utf8");
process.stdin.resume().on("end", () => {
  fs.appendFileSync(dir + "/runs.jsonl", JSON.stringify(process.argv.slice(2)) + "\\n");
  if (mode === "taken" && !process.argv.includes("--replace")) { process.stdout.write("made-up-item:1\\n"); process.exit(3); } // (with its mark, C4)
  process.exit(mode === "fail" ? 1 : 0);
});
`, { mode: 0o700 });
  chmodSync(filer, 0o700);
  filerDoes("ok");
  square = createServer((req, res) => {
    const ok = req.headers.authorization !== "Bearer refused-made-up-key";
    res.writeHead(ok ? 200 : 401, { "content-type": "application/json" }).end(ok ? '{"payment_links":[]}' : "{}");
  });
  await new Promise<void>((r) => square.listen(0, "127.0.0.1", () => r()));
  configure(box, (cfg) => {
    cfg.hermes = { api: `http://127.0.0.1:${(hermes.address() as any).port}`, profiles: [{ id: "default", name: "Mira" }] };
    cfg.secrets = { filer };
    cfg.finance.squareLocation = "LMADEUP";
  });
  writeFileSync(join(box.dir, "env"), "# made-up\n", { mode: 0o600 });
  srv = await start(box, { BWOS_DIST: dist, HOME: join(box.dir, "home"), HERMES_HOME: home, BWOS_HERMES_HOME: home, HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24),
    BWOS_AGENT_KEYS: `mira:${AGENT_KEY}`, BWOS_SQUARE_URL: `http://127.0.0.1:${(square.address() as any).port}` });
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  await chrome?.close().catch(() => {});
  if (srv) await stop(srv).catch(() => {});
  square?.close();
  for (const s of mira?.streams ?? []) s.destroy();
  hermes?.closeAllConnections?.();
  hermes?.close();
  mira?.close();
  if (filerDir) rmSync(filerDir, { recursive: true, force: true });
  if (dist) rmSync(dist, { recursive: true, force: true });
});

const SIZES = [{ tag: "1440", size: { width: 1440, height: 900 }, mobile: false }, { tag: "390", size: { width: 390, height: 844 }, mobile: true }];
const cardOf = (name: string) => `[...document.querySelectorAll(".secret-card")].find((c) => c.querySelector(".ap-title")?.textContent === ${JSON.stringify(name)})`;
// a refusal brings the card's buttons into view with it, above the floating message box (the owner acts on it there)
const buttonsInView = (card: string, last = ".secret-buttons") => `(() => { const b = ${card}.querySelector(${JSON.stringify(last)}).getBoundingClientRect(), s = ${card}.querySelector(".secret-strip").getBoundingClientRect();
  const m = document.querySelector(".crew-composer").getBoundingClientRect(); return s.top >= 0 && b.bottom <= m.top + 1; })()`;
// (J7) the element sits wholly inside the scrolling box's visible area
const inBox = (box: string, el: string) => `(() => { const b = ${box}.getBoundingClientRect(), e = (${el}).getBoundingClientRect(); return e.top >= b.top - 1 && e.bottom <= b.bottom + 1; })()`;
const style = (el: string, prop: string) => `getComputedStyle(${el})[${JSON.stringify(prop)}]`;
// the card's or box's main button, whatever it reads (Save, Replace key, Try again)
const mainBtn = (scope: string) => `(${scope}).querySelector(".secret-buttons button:last-child")`;
const button = (scope: string, label: string) => `[...(${scope}).querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
const text = (sel: string) => `(${sel})?.textContent ?? null`;

async function chatPage(s: (typeof SIZES)[number]) {
  filerDoes("ok"); // (a test that stopped part way never leaves the stand-in hook failing for the next)
  const page = await chrome!.newPage(s.size, { scale: SHOTS ? 2 : 1, mobile: s.mobile });
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.init(HOLDABLE);
  await page.goto(`${box.base}/?crew=chat&profile=default&session=${SID}`);
  await page.waitFor(`document.querySelector(".composer-bar")`, "the chat", 20_000);
  if (s.mobile) await page.eval(`document.querySelector(".scrim")?.click()`); // (a phone opens on the side panel)
  await page.settle();
  return page;
}
// (a phone's picture of a refusal or a choice keeps the page's own scroll: the card brings it into view itself)
const OWN_SCROLL = new Set(["2-line-break", "3-taken", "4-taken-new-name", "6-refused", "7-replaces", "8-unsure", "12-box-taken"]);
async function shot(page: Page, tag: string, name: string, focus?: string) {
  if (!SHOTS) return;
  if (focus && !(tag === "390" && OWN_SCROLL.has(name))) await page.eval(`(${focus})?.scrollIntoView({ block: ${JSON.stringify(tag === "390" ? "start" : "center")} })`);
  await sleep(400);
  writeFileSync(join(SHOTS, `${name}-${tag}.png`), await page.shot());
}

for (const s of SIZES) {
  test(`the card in an agent's chat, ${s.tag} wide: its words, a pasted line break, taken, Replace it, the receipt row`, { skip: SKIP, timeout: 240_000 }, async () => {
    const name = `Voice key ${s.tag}`;
    const a = await ask({ name, place: "os:voice.xai", why: "for the morning brief", talk: SID });
    const page = await chatPage(s);
    const card = cardOf(name);
    await page.waitFor(card, "the card", 20_000);
    // its words (I3, J5 to J7): who asks and why, private, sealed, Show inside the box, Not now then Save
    assert.equal(await page.eval(text(`${card}.querySelector(".secret-says")`)), "Mira says:");
    assert.match(await page.eval(text(`${card}.querySelector(".secret-why")`)), /^Mira says: for the morning brief$/);
    assert.match(await page.eval(text(`${card}.querySelector(".secret-rules")`)), /^Private · stays out of chat\. Mira never sees what you type\. Never put a bank password /);
    assert.match(await page.eval(text(`${card}.querySelector(".secret-clock")`)), /ago$|^now$|^just now$/);
    // where it goes is known before it's typed: the line sits above the box, on screen, with nothing to open
    assert.equal(await page.eval(text(`${card}.querySelector(".secret-goes")`)), "Saved in Studio → Voice (xAI), with a copy in the password manager.");
    assert.ok(await page.eval(`(() => { const g = ${card}.querySelector(".secret-goes").getBoundingClientRect(), v = ${card}.querySelector(".secret-value").getBoundingClientRect(); return g.height > 0 && g.bottom <= v.top; })()`), "above the value box");
    assert.ok(await page.eval(`!!${card}.querySelector(".secret-value .secret-show")`), "Show sits inside the value box");
    // (the voice key is set once the 1440 run saved it: from then on the main button says it overwrites, J3)
    assert.deepEqual(await page.eval(`[...${card}.querySelectorAll(".secret-buttons button")].map((b) => b.textContent)`), ["Not now", s.tag === "1440" ? "Save" : "Replace key"]);
    await shot(page, s.tag, "1-card", card);

    // a pasted value with a line break: refused as it arrives, never stripped (E5)
    const input = `${card}.querySelector(".secret-value input")`;
    const pasted = await page.eval<string>(`(() => { const i = ${input}; i.focus(); const dt = new DataTransfer(); dt.setData("text", "made-up-first\\nmade-up-second");
      i.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true })); return i.value; })()`);
    assert.equal(pasted, "");
    await page.waitFor(`${card}.querySelector(".secret-strip")`, "the refusal");
    assert.equal(await page.eval(text(`${card}.querySelector(".secret-strip")`)), "Studio → Voice (xAI) takes it on one line. Paste it without line breaks. Nothing was saved.");
    assert.ok(await page.eval(`!!${card}.querySelector(".secret-value.bad")`), "the box is outlined");
    await shot(page, s.tag, "2-line-break", card);
    await page.fill(input, `made-up-voice-${s.tag}`);
    await page.waitFor(`!${card}.querySelector(".secret-value.bad") && !${card}.querySelector(".secret-strip")`, "editing clears it");

    // taken: Enter is an ordinary Save, never a replace (C1); the choices (J2); typing a new name keeps them open (C4)
    filerDoes("taken");
    const before = runs().length;
    await page.press("Enter");
    await page.waitFor(`${card}.querySelector(".secret-taken")`, "the taken choices");
    assert.equal(runs().length, before + 1);
    assert.ok(!runs().at(-1)!.includes("--replace"), "Enter never replaces");
    assert.equal(await page.eval(text(`${card}.querySelector(".secret-strip")`)), `Something is already saved as "${name}". Nothing was saved yet.`);
    assert.ok(await page.eval(`${mainBtn(card)}.disabled`), "the top Save is truly off while the choices are open (J2)");
    assert.equal(await page.eval(text(`${card}.querySelector(".secret-taken-label")`)), "Or save under a new name");
    assert.ok(await page.eval(`${button(card, "Save with new name")}.disabled`));
    assert.ok(await page.eval(`!!${button(card, "Replace it")}`));
    // Replace it looks like the risky choice, set apart from the rename block by a line (J2)
    const risk = `${card}.querySelector(".secret-taken-risk")`;
    assert.deepEqual(await page.eval(`[${style(risk, "borderTopWidth")}, ${style(risk, "borderTopStyle")}, ${style(risk, "paddingTop")}, ${style(risk, "marginTop")}]`), ["1px", "solid", "12px", "8px"]);
    assert.equal(await page.eval(style(button(card, "Replace it"), "backgroundColor")), "rgba(0, 0, 0, 0)");
    assert.equal(await page.eval(style(button(card, "Replace it"), "color")), await page.eval(`(() => { const d = document.createElement("i"); d.style.color = "var(--alert-text)"; document.body.append(d); const c = getComputedStyle(d).color; d.remove(); return c; })()`));
    // (J6) the rename box's label points at its own generated id, not a fixed one
    assert.ok(await page.eval(`(() => { const l = ${card}.querySelector(".secret-taken-label"), i = ${card}.querySelector(".secret-taken-row input"); return !!l.htmlFor && l.htmlFor === i.id && i.id !== "secret-rename"; })()`));
    await page.waitFor(buttonsInView(card, ".secret-replace"), "taken: the strip and its choices in view", 3_000);
    await shot(page, s.tag, "3-taken", card);
    await page.fill(`${card}.querySelector(".secret-taken-row input")`, `${name} two`);
    await sleep(300);
    assert.ok(await page.eval(`!!${card}.querySelector(".secret-taken")`), "typing a new name keeps the choices open");
    assert.ok(await page.eval(`!${button(card, "Save with new name")}.disabled && ${button(card, "Save with new name")}.classList.contains("primary")`));
    await shot(page, s.tag, "4-taken-new-name", card);
    assert.ok(await page.eval(`${mainBtn(card)}.disabled`), "the top Save stays off");
    // Enter in the value box is the top Save: off too while the choices are open, so it never runs anything (J2)
    await page.fill(input, `made-up-voice-${s.tag}`);
    await page.press("Enter");
    await sleep(600);
    assert.equal(runs().length, before + 1, "Enter while the choices are open runs nothing");
    assert.ok(await page.eval(`!!${card}.querySelector(".secret-taken") && !${button(card, "Replace it")}.disabled`), "still taken");
    // Replace it: the one way to replace
    filerDoes("ok");
    await page.click(button(card, "Replace it"));
    await page.waitFor(`!${card}`, "saved: the card goes", 15_000);
    assert.ok(runs().at(-1)!.includes("--replace"));
    // one quiet receipt row in the chat, from the OS's note in its history; never the owner's bubble (J1)
    const fromHistory = `[...document.querySelectorAll(".secret-receipt")].filter((r) => !r.closest(".ap-list") && r.textContent.includes(${JSON.stringify(`"${name}"`)}))`;
    await page.waitFor(`${fromHistory}.length === 1 && !document.querySelector(".ap-list .secret-receipt")`, "the receipt row from the chat's history", 20_000);
    assert.equal(await page.eval(`${fromHistory}[0].querySelector(".secret-receipt-label").textContent`), "Secret saved · Mira told name only");
    assert.equal(await page.eval(`${fromHistory}[0].querySelector(".secret-receipt-say").textContent`),
      `Saved as "${name}". Filed in the password manager. Loaded into Studio → Voice (xAI).`);
    assert.ok(!(await page.eval<boolean>(`document.body.textContent.includes("Secret note") || document.body.textContent.includes(${JSON.stringify(`Request ${a.id}`)})`)), "the note itself is never shown as the owner's words");
    await shot(page, s.tag, "5-receipt", `${fromHistory}[0]`);
    assert.deepEqual(page.errors, []);
    await page.close();
  });

  test(`a refusal, a key set meanwhile, a save it couldn't confirm, ${s.tag} wide`, { skip: SKIP, timeout: 240_000 }, async () => {
    const page = await chatPage(s);
    // Square refuses: the strip under the box, the box outlined until it's edited (J4); then Not now
    const sq = `Square key ${s.tag}`;
    await ask({ name: sq, place: "os:finance.square", why: "Finance makes card links with it", talk: SID });
    const card = cardOf(sq), input = `${card}.querySelector(".secret-value input")`;
    await page.waitFor(card, "the Square card", 20_000);
    assert.equal(await page.eval(text(`${card}.querySelector(".secret-goes")`)), "Saved in Finance (Square), with a copy in the password manager. Square checks it first, and a key it refuses isn't saved.");
    await page.fill(input, "refused-made-up-key");
    await page.click(button(card, "Save"));
    await page.waitFor(`${card}.querySelector(".secret-strip")`, "the refusal", 15_000);
    assert.equal(await page.eval(text(`${card}.querySelector(".secret-strip")`)), "Square refused this key. Nothing was saved. Check the key and try again.");
    assert.ok(await page.eval(`!!${card}.querySelector(".secret-value.bad")`));
    await page.waitFor(buttonsInView(card), "the refusal and the buttons in view", 3_000);
    await shot(page, s.tag, "6-refused", card);
    await page.fill(input, "refused-made-up-key-2");
    await page.waitFor(`!${card}.querySelector(".secret-value.bad")`, "editing takes the outline off");
    await page.click(button(card, "Not now"));
    await page.waitFor(`!${card}`, "set aside", 15_000);

    // a key put there after the card opened: the save asks for one more press, with the warning showing (C5)
    const late = `Late key ${s.tag}`, env = `MADE_UP_LATE_${s.tag}`;
    await ask({ name: late, place: "agent", env, why: "for the weather card", talk: SID });
    const lc = cardOf(late);
    // a new card shows at once (the OS tells the owner's open pages), not at the page's next slow look (20 s)
    await page.waitFor(lc, "the late card, at once", 5_000);
    assert.equal(await page.eval(text(`${lc}.querySelector(".secret-read")`)), "Mira will be able to read this value.");
    // (J8) a light callout, so a readable place looks different from a sealed one at a glance
    assert.deepEqual(await page.eval(`[${style(`${lc}.querySelector(".secret-read")`, "paddingLeft")}, ${style(`${lc}.querySelector(".secret-read")`, "paddingTop")}, ${style(`${lc}.querySelector(".secret-read")`, "borderLeftWidth")}]`), ["12px", "8px", "0px"]);
    // (the page's own refresh of the cards is held while the key appears, so the card can't learn of it first)
    await page.eval(`window.__hold = true`);
    appendFileSync(join(home, ".env"), `${env}=made-up-set-meanwhile\n`);
    await page.fill(`${lc}.querySelector(".secret-value input")`, `made-up-late-${s.tag}`);
    await page.click(button(lc, "Save"));
    await page.waitFor(`${lc}.querySelector(".secret-strip")`, "the one-more-press warning", 15_000);
    assert.equal(await page.eval(text(`${lc}.querySelector(".secret-strip")`)), `This replaces ${env} in Mira's own settings. Nothing was saved yet. Press Replace key to overwrite it.`);
    // (J3) the warning once, in an amber strip, and the main button is Replace key in the danger look
    assert.equal(await page.eval(`${lc}.textContent.split(${JSON.stringify(`This replaces ${env}`)}).length - 1`), 1, "the warning shows once");
    assert.ok(await page.eval(`${lc}.querySelector(".secret-strip").classList.contains("confirm")`));
    assert.deepEqual(await page.eval(`[...${lc}.querySelectorAll(".secret-buttons button")].map((b) => b.textContent)`), ["Not now", "Replace key"]);
    assert.ok(await page.eval(`${button(lc, "Replace key")}.classList.contains("danger") && !${button(lc, "Replace key")}.classList.contains("primary")`));
    assert.match(agentEnv(), new RegExp(`^${env}=made-up-set-meanwhile$`, "m"), "nothing saved yet");
    await shot(page, s.tag, "7-replaces", lc);
    await page.click(button(lc, "Replace key"));
    await page.waitFor(`!${lc}`, "saved on the second press", 15_000);
    assert.match(agentEnv(), new RegExp(`^${env}=made-up-late-${s.tag}$`, "m"));
    await page.eval(`window.__hold = false`);

    // a hook that couldn't say: "couldn't confirm", the name kept, the same words after a reload (B3, B4)
    const unsure = `Unsure key ${s.tag}`;
    await ask({ name: unsure, place: "os:voice.xai", talk: SID });
    const uc = cardOf(unsure);
    await page.waitFor(uc, "the card", 20_000);
    filerDoes("fail");
    await page.fill(`${uc}.querySelector(".secret-value input")`, `made-up-unsure-${s.tag}`);
    await page.click(mainBtn(uc)); // (the voice key is set by now: it reads Replace key)
    const words = `Couldn't confirm it was filed in the password manager. Look there for "${unsure}". Nothing was loaded. Press Try again to finish it under the same name.`;
    await page.waitFor(`(${text(`${uc}.querySelector(".secret-strip")`)}) === ${JSON.stringify(words)}`, "couldn't confirm", 15_000);
    // (J1) not a failure and not a success: a calm strip, its first line bold, and the main button reads Try again
    const ustrip = `${uc}.querySelector(".secret-strip")`;
    assert.ok(await page.eval(`${ustrip}.classList.contains("unsure")`));
    assert.equal(await page.eval(text(`${ustrip}.querySelector("strong")`)), "Couldn't confirm it was filed in the password manager.");
    assert.equal(await page.eval(style(ustrip, "fontWeight")), "400");
    // (the list can say it a moment before this save's own answer lands: until then the button says Saving…)
    await page.waitFor(`${mainBtn(uc)}.textContent === "Try again"`, "Try again", 10_000);
    assert.deepEqual(await page.eval(`[...${uc}.querySelectorAll(".secret-buttons button")].map((b) => b.textContent)`), ["Not now", "Try again"]);
    // (after a reload the card says it itself; while the refusal is showing, the same words aren't said twice)
    assert.equal(await page.eval(`!${uc}.querySelector(".secret-status")`), true, "said once");
    await page.waitFor(buttonsInView(uc), "the longer refusal and the buttons in view", 3_000);
    await shot(page, s.tag, "8-unsure", uc);
    filerDoes("ok");
    await page.fill(`${uc}.querySelector(".secret-value input")`, `made-up-unsure-${s.tag}`);
    await page.click(button(uc, "Try again"));
    await page.waitFor(`!${uc}`, "finished on the retry", 15_000);
    assert.deepEqual(page.errors, []);
    await page.close();
  });

  test(`the /secret box, ${s.tag} wide: the same hand-over as the card, the replace warning, its look`, { skip: SKIP, timeout: 240_000 }, async () => {
    const env = `MADE_UP_BOX_${s.tag}`;
    appendFileSync(join(home, ".env"), `${env}=made-up-old-box\n`); // (Mira has one by that name already)
    const page = await chatPage(s);
    await page.fill(`document.querySelector(".composer textarea")`, `/secret ${env.toLowerCase()}`);
    await page.press("Enter");
    const boxEl = `document.querySelector(".secret-box")`;
    await page.waitFor(`${boxEl} && ${boxEl}.querySelector(".secret-read") && ${boxEl}.querySelector(".secret-replaces")`, "the box, with its warnings", 15_000);
    assert.equal(await page.eval(text(`${boxEl}.querySelector(".secret-box-head")`)), "Save a Secret for Mira");
    assert.equal(await page.eval(`getComputedStyle(${boxEl}.querySelector(".secret-box-head")).textTransform`), "uppercase");
    assert.equal(await page.eval(text(`${boxEl}.querySelector(".secret-private")`)), "Private · stays out of chat");
    assert.deepEqual(await page.eval(`[...${boxEl}.querySelectorAll(".secret-where li")].map((l) => l.textContent)`), ["Filed in the password manager.", "Loaded into Mira's own settings."]);
    assert.equal(await page.eval(text(`${boxEl}.querySelector(".secret-read")`)), "Mira will be able to read this value.");
    assert.equal(await page.eval(text(`${boxEl}.querySelector(".secret-replaces")`)), `This replaces ${env} in Mira's own settings.`);
    // (J4) opened with a name: the agent's own settings is chosen, labelled with who can read it, and last in the list
    const sel = `${boxEl}.querySelector("select")`;
    assert.equal(await page.eval(`${sel}.value`), "agent");
    assert.equal(await page.eval(`[...${sel}.options].at(-1).textContent`), "Mira's own settings (Mira can read it)");
    assert.equal(await page.eval(`${boxEl}.querySelector("input.code").placeholder`), "WEATHER_KEY");
    assert.equal(await page.eval(`${boxEl}.querySelector(".secret-value input").placeholder`), "Type or paste it here");
    assert.ok(await page.eval(`!!${boxEl}.querySelector(".secret-value .secret-show")`));
    assert.equal(await page.eval(text(`${boxEl}.querySelector(".secret-tell")`)), " Tell Mira it was saved (name only)");
    assert.ok(await page.eval(`${boxEl}.querySelector(".secret-tell input").checked`));
    // (J3) a key there already: the main button is Replace key, in the danger look
    assert.deepEqual(await page.eval(`[...${boxEl}.querySelectorAll(".secret-buttons button")].map((b) => b.textContent)`), ["Cancel", "Replace key"]);
    assert.ok(await page.eval(`${button(boxEl, "Replace key")}.classList.contains("danger")`));
    if (s.mobile) {
      const r = await page.eval<{ left: number; right: number; top: number; bottom: number }>(`(() => { const r = ${boxEl}.getBoundingClientRect(); return { left: r.left, right: innerWidth - r.right, top: r.top, bottom: innerHeight - r.bottom }; })()`);
      assert.ok(Math.abs(r.left - r.right) <= 2, `centered across: ${JSON.stringify(r)}`);
      assert.ok(r.top > 0 && r.bottom > 0 && Math.abs(r.top - r.bottom) <= 40, `centered up and down, over the page: ${JSON.stringify(r)}`);
      assert.ok(await page.eval(`(() => {
        const dialog = ${boxEl}, foot = dialog.querySelector(".modal-foot").getBoundingClientRect();
        return dialog.matches(":modal") && !dialog.querySelector(".dlg-grab").offsetHeight &&
          foot.top >= dialog.getBoundingClientRect().top && foot.bottom <= innerHeight + 1;
      })()`), "centered modal with visible actions and no sheet handle");
    }
    await shot(page, s.tag, "9-secret-box");
    const before = runs().length;
    await page.fill(`${boxEl}.querySelector(".secret-value input")`, `made-up-box-${s.tag}`);
    await page.click(button(boxEl, "Replace key"));
    await page.waitFor(`!${boxEl}`, "saved: the box closes", 15_000);
    assert.deepEqual(runs().slice(before).map((r) => r.slice(0, 2)), [["--name", `${env} for Mira`]], "filed like the card");
    assert.match(agentEnv(), new RegExp(`^${env}=made-up-box-${s.tag}$`, "m"));
    await page.waitFor(`[...document.querySelectorAll(".secret-receipt")].some((r) => r.textContent.includes(${JSON.stringify(`${env} for Mira`)}))`, "its receipt row in the chat", 20_000);
    // (J5) the owner is still in this chat, where the row already says it: no pop-up
    await sleep(500);
    assert.ok(await page.eval(`![...document.querySelectorAll(".toast")].some((t) => t.textContent.includes("Saved as"))`), "no pop-up while in the chat");
    await shot(page, s.tag, "10-box-receipt", `[...document.querySelectorAll(".secret-receipt")].at(-1)`);
    assert.deepEqual(page.errors, []);
    await page.close();
  });

  test(`the /secret box with no name, ${s.tag} wide: nothing chosen until a place is picked, taken in view, not told`, { skip: SKIP, timeout: 240_000 }, async () => {
    const page = await chatPage(s);
    await page.fill(`document.querySelector(".composer textarea")`, "/secret");
    await page.press("Enter");
    const boxEl = `document.querySelector(".secret-box")`, sel = `${boxEl}.querySelector("select")`;
    await page.waitFor(boxEl, "the box", 15_000);
    // (J4) nothing preselected: Choose where it goes, and Save stays off until a place is picked, a value or not
    assert.equal(await page.eval(`${sel}.value`), "");
    assert.equal(await page.eval(`${sel}.selectedOptions[0].textContent`), "Choose where it goes");
    await page.fill(`${boxEl}.querySelector(".secret-value input")`, `made-up-nameless-${s.tag}`);
    assert.ok(await page.eval(`${button(boxEl, "Save")}.disabled`), "Save is off until a place is picked");
    assert.equal(await page.eval(`[...${sel}.options].at(-1).textContent`), "Mira's own settings (Mira can read it)");
    await shot(page, s.tag, "9b-secret-box-choose");
    // the password manager only, under a name it already has: the choices come into view in the box (J7)
    await page.waitFor(`[...${sel}.options].some((o) => o.value === "file")`, "the places, read from the OS", 10_000);
    await page.eval(`(() => { const s = ${sel}; s.value = "file"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await page.waitFor(`${sel}.value === "file" && ${boxEl}.querySelector(".secret-field input:not(.code)")`, "the password manager only, picked");
    const name = `Nameless key ${s.tag}`;
    await page.fill(`${boxEl}.querySelector(".secret-field input:not(.code)")`, name);
    await page.eval(`${boxEl}.querySelector(".secret-tell input").click()`); // (J5) untick: the agent isn't told
    assert.equal(await page.eval(`${boxEl}.querySelector(".secret-tell input").checked`), false);
    filerDoes("taken");
    const before = runs().length;
    await page.click(button(boxEl, "Save"));
    await page.waitFor(`${boxEl}.querySelector(".secret-taken")`, "taken, in the box", 15_000);
    assert.equal(runs().length, before + 1);
    assert.ok(await page.eval(`${button(boxEl, "Save")}.disabled`), "the box's top Save is off while the choices are open (J2)");
    await page.waitFor(inBox(boxEl, button(boxEl, "Replace it")), "the taken choices in view in the box (J7)", 3_000);
    await page.waitFor(inBox(boxEl, `${boxEl}.querySelector(".secret-strip")`), "the strip in view in the box (J7)", 3_000);
    await shot(page, s.tag, "12-box-taken", boxEl);
    filerDoes("ok");
    await page.click(button(boxEl, "Replace it"));
    await page.waitFor(`!${boxEl}`, "saved: the box closes", 15_000);
    assert.ok(runs().at(-1)!.includes("--replace"));
    // (J5) not told: the same quiet row, labelled so, no emoji and no pop-up
    const row = `[...document.querySelectorAll(".secret-receipt")].find((r) => r.textContent.includes(${JSON.stringify(`"${name}"`)}))`;
    await page.waitFor(row, "the receipt row", 10_000);
    assert.equal(await page.eval(text(`${row}.querySelector(".secret-receipt-label")`)), "Secret saved · Mira not told");
    assert.ok(await page.eval(`!document.body.textContent.includes("🔒")`), "no emoji");
    assert.ok(await page.eval(`![...document.querySelectorAll(".toast")].some((t) => t.textContent.includes("Saved as"))`), "no pop-up");
    await shot(page, s.tag, "13-box-not-told", row);
    assert.deepEqual(page.errors, []);
    await page.close();
  });
}

test("while a value is being checked its box is closed, so a correction can't go with the receipt for the one before it", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await chrome!.newPage(SIZES[0].size);
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.init(SLOW);
  await page.goto(`${box.base}/?crew=chat&profile=default&session=${SID}`);
  await page.waitFor(`document.querySelector(".composer-bar")`, "the chat", 20_000);
  await ask({ name: "Slow Square key", place: "os:finance.square", why: "Finance makes card links with it", talk: SID });
  const card = cardOf("Slow Square key"), input = `${card}.querySelector(".secret-value input")`;
  await page.waitFor(card, "the card", 20_000);
  // sent with Enter, and Square is slow to answer: nothing typed now lands anywhere
  await page.eval(`window.__slow = true`);
  await page.fill(input, "refused-made-up-key");
  await page.press("Enter");
  await page.waitFor(`window.__go && ${mainBtn(card)}.textContent === "Saving…"`, "on its way");
  assert.equal(await page.eval(`${input}.disabled`), true, "closed until the answer is in");
  await page.type("-corrected");
  assert.equal(await page.eval(`${input}.value`), "refused-made-up-key", "still the value that was sent");
  // refused: open again, with the keyboard back in it, and only now is a correction taken
  await page.eval(`window.__slow = false; window.__go()`);
  await page.waitFor(`${card}.querySelector(".secret-strip")`, "the refusal", 15_000);
  await page.waitFor(`!${input}.disabled && document.activeElement === ${input}`, "the box open, the keyboard in it");
  await page.type("-corrected");
  assert.equal(await page.eval(`${input}.value`), "refused-made-up-key-corrected");
  await page.click(button(card, "Not now"));
  await page.waitFor(`!${card}`, "set aside", 15_000);
  // the /secret box is the same box
  await page.fill(`document.querySelector(".composer textarea")`, "/secret slow_box_key");
  await page.press("Enter");
  const boxEl = `document.querySelector(".secret-box")`, value = `${boxEl}.querySelector(".secret-value input")`;
  await page.waitFor(`${boxEl} && ${value}`, "the box", 15_000);
  await page.eval(`window.__slow = true; window.__go = null`);
  await page.fill(value, "made-up-slow");
  await page.click(mainBtn(boxEl));
  await page.waitFor(`window.__go && ${value}.disabled`, "closed here too");
  await page.eval(`window.__slow = false; window.__go()`);
  await page.waitFor(`!${boxEl} || !${value}.disabled`, "answered", 15_000);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("with no password manager connected, the card says where it goes first, then that it isn't filed anywhere else", { skip: SKIP, timeout: 120_000 }, async () => {
  const bare = await sandbox();
  const bareHome = join(bare.dir, "home", ".hermes");
  mkdirSync(bareHome, { recursive: true });
  configure(bare, (cfg) => { cfg.hermes = { api: `http://127.0.0.1:${(hermes.address() as any).port}`, profiles: [{ id: "default", name: "Mira" }] }; });
  const child = await start(bare, { BWOS_DIST: dist, HOME: join(bare.dir, "home"), HERMES_HOME: bareHome, BWOS_HERMES_HOME: bareHome, BWOS_AGENT_KEYS: `mira:${AGENT_KEY}` });
  try {
    const r = await fetch(`${bare.base}/os/api/agent/secrets/asks`, { method: "POST", headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "Made-up weather API key", place: "agent", env: "MADE_UP_WEATHER_KEY", why: "for the morning brief's forecast" }) });
    assert.equal(r.status, 200);
    for (const s of SIZES) {
      const page = await chrome!.newPage(s.size, { scale: SHOTS ? 2 : 1, mobile: s.mobile });
      await page.cookie({ name: "bwos", value: TOKEN, url: bare.base });
      await page.goto(`${bare.base}/?view=command`);
      const card = `document.querySelector(".secret-card")`;
      await page.waitFor(card, "the card under Needs you", 20_000);
      assert.equal(await page.eval(text(`${card}.querySelector(".secret-goes")`)), "Saved in Mira's own settings only: no password manager is connected.");
      await shot(page, s.tag, "11-no-password-manager", card);
      await page.close();
    }
  } finally { await stop(child); rmSync(bare.dir, { recursive: true, force: true }); }
});
