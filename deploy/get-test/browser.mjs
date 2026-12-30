// Run inside the guest only. No fixture cookie or login token. Follow the opening file exactly as a desktop would.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { pair } from "./phone.mjs";
import { launch } from "../../test/cdp.ts";
assert.ok(existsSync("/.dockerenv") && process.env.HOME === "/home/tester");
const folder = process.env.HOME + "/.config/baselyn-os/";
const cfg = JSON.parse(readFileSync(folder + "config.json"));
const browser = await launch("/opt/chrome/chrome-headless-shell", ["--disable-dev-shm-usage", "--no-sandbox"]);
try {
  const page = await browser.newPage();
  await page.goto(pathToFileURL(folder + "Open Baselyn.html").href);
  await page.waitFor(
    'window.__BWOS_INSTANCE__?.skin?.name === "Baselyn Liquid Glass" && document.querySelector(".titlebar")',
    "signed-in screen",
    30000,
  );
  console.log("Paste to signed-in browser:", (Date.now() - Number(process.argv[2])) / 1000, "seconds");
  await page.goto("http://127.0.0.1:" + cfg.port + "/?crew=chat&profile=default");
  const box = 'document.querySelector(".composer textarea")';
  await page.waitFor(box, "Crew chat", 30000);
  await page.fill(box, "Hello there");
  await page.press("Enter");
  await page.waitFor(
    'document.body.innerText.includes("Welcome from the local model.")',
    "the first reply inside Crew",
    90000,
  );
  console.log("The first reply appeared in Crew.");
  await pair((path, body) =>
    page.eval(
      `fetch(${JSON.stringify(path)}, ${JSON.stringify({
        method: body ? "POST" : "GET",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })}).then(r => r.ok ? r.json() : { failed: r.status })`,
    ),
  );
} finally {
  await browser.close();
}
