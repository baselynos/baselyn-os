// Joining an invite-only line by hand: Message Privacy asks for the code when it's needed, and the host makes one in Join
// Codes, on a computer and at phone width. BWOS_SHOTS=<folder> keeps pictures.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { moderate } from "../server/message-moderation.ts";
import { createRelay } from "../server/message-relay.ts";
import { findChrome, launch, type Page } from "./cdp.ts";
import { stop, TOKEN } from "./helpers.ts";
import { listen, overview, side, sleep, until } from "./messages-kit.ts";

const found = findChrome(), skip = "bin" in found ? undefined : found.why, shots = process.env.BWOS_SHOTS;
if (skip && process.env.BWOS_REQUIRE_CHROME === "1") throw Error(skip);
const button = (text: string) => `[...document.querySelectorAll('button')].reverse().find(b => b.offsetParent && !b.disabled && b.textContent.trim() === ${JSON.stringify(text)})`;
const field = (label: string) => `[...document.querySelectorAll('dialog[open] label')].find(l => l.textContent.startsWith(${JSON.stringify(label)}))?.querySelector('input')`;
async function picture(page: Page, name: string) {
  await page.settle();
  assert.deepEqual(await page.eval(`[...document.querySelectorAll("dialog[open], dialog[open] .modal-body, dialog[open] .msg-stack")].filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.className)`), [], `${name}: nothing runs off the side`);
  if (!shots || shots === "off") return;
  mkdirSync(shots, { recursive: true });
  for (const theme of ["light", "dark"]) {
    await page.eval(`document.documentElement.dataset.theme = "${theme}"`); await sleep(250);
    writeFileSync(join(shots, `join-${name}-${await page.eval("innerWidth")}-${theme}.png`), await page.shot());
  }
}
async function write(page: Page, label: string, text: string) {
  await page.waitFor(field(label), label);
  await page.eval(`(() => { const i = ${field(label)}; i.focus(); i.select(); })()`);
  await page.type(text);
}

test("the host makes a code, and a new person gets in with it", { skip, timeout: 240_000 }, async (t) => {
  const root = join(import.meta.dirname, ".."), dir = mkdtempSync(join(tmpdir(), "bwos-join-ui-")), dist = join(dir, "dist");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { build } = await import("vite");
  await build({ root, configFile: join(root, "vite.config.ts"), logLevel: "error", build: { outDir: dist, copyPublicDir: false } });
  const chrome = await launch((found as { bin: string }).bin, process.env.CHROME_NO_SANDBOX ? ["--no-sandbox"] : []);
  t.after(() => chrome.close());
  const relay = createRelay(join(dir, "line.db"), Date.now, { inviteOnly: true }), db = new DatabaseSync(join(dir, "line.db"));
  t.after(() => { db.close(); relay.closeAllConnections(); relay.close(); });
  let lost = false;
  relay.prependListener("request", (req, res) => { if (lost && req.url === "/v1/profile") res.end = (() => res.destroy()) as typeof res.end; });
  const env = { BWOS_MESSAGES_RELAY: `http://127.0.0.1:${await listen(relay)}`, BWOS_MESSAGES_POLL_MS: "500", BWOS_DIST: dist, BWOS_USERS: "" };
  const host = await side("Robin", env); t.after(() => stop(host.srv));
  const guests = [await side("Juno Vale", env), await side("Quill", env)]; t.after(() => Promise.all(guests.map((g) => stop(g.srv))));
  const own = moderate(db, "make-code", "Robin") as any;
  assert.equal((await host.api.put("/os/api/messages/network", { handle: "robin", mode: "private", presence: false, lastSeen: false, joinCode: own.code })).status, 200);
  moderate(db, "host", "robin");
  await until(() => overview(host), (o) => o.network.lineHost, "host");

  for (const [i, [width, height]] of [[1280, 900], [390, 844]].entries()) {
    const open = async (os: typeof host) => {
      const page = await chrome.newPage({ width, height }, { mobile: width < 600 });
      await page.cookie({ name: "bwos", value: TOKEN, url: os.box.base });
      await page.goto(`${os.box.base}/?view=messages`);
      await page.waitFor(button("Message Privacy"), "Message Privacy");
      await page.click(button("Message Privacy"));
      await page.waitFor("document.querySelector('dialog[open].msg-privacy')", "the settings");
      return page;
    };
    // the host, in Join Codes
    const page = await open(host), name = guests[i].name;
    await page.click(button("Join Codes"));
    await write(page, "Who is it for?", name);
    await picture(page, "codes");
    await page.click(button("Make a code"));
    await page.waitFor("document.querySelector('.msg-join-code')", "the code");
    const code = await page.eval<string>("document.querySelector('.msg-join-code').textContent");
    await picture(page, "made");
    // the guest: nothing about codes until the line asks, then the code box, and what was typed is still there
    let them = await open(guests[i]); const handle = name.split(" ")[0].toLowerCase();
    await them.click(`document.querySelector('dialog[open] [aria-label="Use online Messages"]')`);
    await write(them, "Username", handle);
    assert.equal(await them.eval(`!!${field("Join code")}`), false);
    await them.click(button("Save privacy settings"));
    await them.waitFor(field("Join code"), "the code box");
    assert.match(await them.eval(`${field("Join code")}.closest('label').textContent`), /This line is invite only\. Enter the join code you were given\./, "said at the box, not at the bottom");
    assert.equal(await them.eval(`${field("Username")}.value`), handle);
    await picture(them, "asked");
    await write(them, "Join code", code);
    if (i) { // the line takes the code, and its answer never arrives: they open the settings again and just save, the code already spent
      lost = true;
      await them.click(button("Save privacy settings"));
      await until(async () => db.prepare("SELECT 1 FROM members WHERE handle=?").get(handle), Boolean, "the line has them");
      await until(() => overview(guests[i]), (o) => o.network.mode === "local", "and their OS doesn't know it");
      lost = false;
      them = await open(guests[i]);
      await them.click(`document.querySelector('dialog[open] [aria-label="Use online Messages"]')`);
      await write(them, "Username", handle);
      assert.equal(await them.eval(`${field("Join code")}.value`), "");
    }
    await them.click(button("Save privacy settings"));
    await until(() => overview(guests[i]), (o) => o.network.handle === handle && o.network.mode === "private", "on the line");
    await them.waitFor(`!${field("Join code")}`, "the box goes");
    assert.equal(await them.eval(`!!${button("Join Codes")}`), false, "a guest makes no codes");
    // one more, for a name typed with a gap in it: it says when it runs out, and cancelling it takes it off the screen
    await page.click(button("Make another"));
    await write(page, "Who is it for?", "Sam   Reyes");
    await page.click(button("Make a code"));
    await page.waitFor("document.querySelector('.msg-join-code')", "the second code");
    assert.match(await page.eval("document.querySelector('.msg-join').textContent"), /Send it to Sam Reyes now/);
    await page.click(`document.querySelector('dialog[open] [aria-label="Cancel the code for Sam Reyes"]')`);
    await page.waitFor("!document.querySelector('.msg-join-code')", "the cancelled code goes");
    await page.waitFor(field("Who is it for?"), "and another can be made");
    // and the host sees the first was used
    const again = await open(host);
    await again.click(button("Join Codes"));
    await again.waitFor(`[...document.querySelectorAll('dialog[open] .list-row')].some(r => r.textContent.includes(${JSON.stringify(name)}) && r.textContent.includes('Joined'))`, "it says who joined");
  }
});
