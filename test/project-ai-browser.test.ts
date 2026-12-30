// Open in ChatGPT or Claude, on screen, both ends (server/project-ai*.ts, src/views/project-ai.tsx): the owner invites
// someone in the Share window, copies the message and later removes them; the person opens the sign-in page their AI app
// sends them to, on the sharing address over https, types the code, sees what the app will read, presses Allow and lands
// back in the app (a stand-in for it: a sign-in page's own policy can stop that last step, and only a browser shows it).
// Then the Security Check (src/views/project-security.tsx): the owner runs one on the project's page, a fix becomes a
// task, the report is saved and opened, and the client sees it on the share page once it's ticked and they've signed in.
// Every name is made up; the only names Chrome can reach are this machine. BWOS_SHOTS=<folder> saves the pictures.
import assert from "node:assert/strict";
import { execFileSync, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { python3 } from "../server/python3.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const SHOTS = process.env.BWOS_SHOTS;
const HOST = "projects.harborlight.test", ORIGIN = `https://${HOST}`, CLAUDE = "https://claude.ai/api/mcp/auth_callback";
const NAME = "Harbor Street Bakery", PIN = "harbor-4821", SITE = "harborbakery.test";
const CODE_TALK = /bw[a-z]{1,2}_|ENOENT|errno|\/private\/|[0-9a-f]{32}|Error:|HTTP \d{3}|undefined|null/;

let dir = "", chrome: Browser | null = null, box: Box, srv: ChildProcess, edge: Server, id = "", token = "";
const landed: string[] = [];

before(async () => {
  if (SKIP) return;
  dir = mkdtempSync(join(tmpdir(), "bwos-ai-browser-"));
  const { build } = await import("vite");
  box = await sandbox();
  const folder = join(box.dir, "Projects", NAME);
  mkdirSync(join(folder, "Shared"), { recursive: true });
  writeFileSync(join(folder, "project.json"), JSON.stringify({ name: NAME, notes: "A new website and online cake orders for the bakery." }));
  writeFileSync(join(folder, "Shared", "Launch plan.md"), "# Launch plan\n\nOpen the online shop on Friday.\n");
  configure(box, (c) => {
    c.projects = { roots: [{ path: join(box.dir, "Projects"), kind: "client" }], shareBaseUrl: ORIGIN };
    c.instance = { product: "Harbor OS", owner: "Avery", brand: "Harbor Light Studio" };
  });
  // the edge: https in front of the OS, by its public name; and the app someone comes back to
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", `/CN=${HOST}`, "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")], { stdio: "ignore" });
  edge = createServer({ key: readFileSync(join(dir, "key.pem")), cert: readFileSync(join(dir, "cert.pem")) }, (req, res) => {
    if (req.headers.host === "claude.ai") {
      // the browser also asks for the page's icon
      if (req.url?.startsWith(new URL(CLAUDE).pathname)) landed.push(req.url);
      res.writeHead(200, { "content-type": "text/html" });
      return void res.end("<!doctype html><title>App</title><p id=back>Back in the app</p>");
    }
    const { cookie: _none, ...headers } = req.headers;
    const on = request({ host: "127.0.0.1", port: box.port, path: req.url, method: req.method, headers: { ...headers, "x-forwarded-proto": "https" } }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    on.on("error", () => res.destroy());
    req.pipe(on);
  });
  await Promise.all([
    build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: join(dir, "dist"), emptyOutDir: true, copyPublicDir: false } }),
    new Promise<void>((r) => edge.listen(0, "127.0.0.1", r)),
  ]);
  const port = (edge.address() as AddressInfo).port;
  [chrome, srv] = await Promise.all([
    launch((found as { bin: string }).bin, ["--ignore-certificate-errors", `--host-resolver-rules=MAP ${HOST}:443 127.0.0.1:${port}, MAP claude.ai:443 127.0.0.1:${port}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`]),
    start(box, { BWOS_DIST: join(dir, "dist"), BWOS_SECURITY_CHECKER: join(import.meta.dirname, "security-check", "made-up-site.py") }),
  ]);
  const owner = client(box);
  assert.equal((await owner.put("/os/api/features", { projectAi: true, ...(python3() && { securityCheck: true }) })).status, 200);
  id = (await owner.get("/os/api/projects")).data.projects[0].id;
  for (const title of ["Pick the cake photos", "Send the opening hours"]) assert.equal((await owner.post(`/os/api/projects/${id}/tasks`, { title })).status, 200, title);
  // an invite needs the share link on
  const on = await owner.put(`/os/api/projects/${id}/share`, { enabled: true, pin: PIN, collaboratorEnabled: true, showTasks: true });
  assert.equal(on.status, 200);
  token = on.data.token;
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  await chrome?.close().catch(() => {});
  if (srv) await stop(srv).catch(() => {});
  edge?.close();
  edge?.closeAllConnections();
  if (box) rmSync(box.dir, { recursive: true, force: true });
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  // without the banner and the "Added" line that come and go over the page
  await page.eval(`document.querySelectorAll('.nb-float button[aria-label^="Dismiss"], .nb-strip button[aria-label^="Dismiss"]').forEach((b) => b.click())`);
  await page.waitFor(`!document.querySelector(".toast")`, "the page on its own", 15_000);
  await page.settle();
  writeFileSync(join(SHOTS, `${name}.png`), await page.shot());
};
const dialog = `document.querySelector("dialog.pc-dialog[open]")`, ai = `${dialog}.querySelector(".pc-ai")`;
const button = (words: string, inside = ai) => `[...${inside}.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(words)})`;
/** With a finger, every button in there is at least 44 tall. A switch is drawn smaller and borrows its tap area (its ::before). */
const fingers = async (page: Page, where: string, inside: string) => assert.deepEqual(await page.eval<string[]>(`[...${inside}.querySelectorAll("button, input:not([type=checkbox])")]
  .filter((b) => b.offsetParent && !b.classList.contains("fold-btn") && !b.classList.contains("help-tip"))
  .map((b) => [b, b.classList.contains("switch") ? parseFloat(getComputedStyle(b, "::before").height) : b.getBoundingClientRect().height])
  .filter(([, tall]) => !(tall >= 43.5)).map(([b, tall]) => (b.getAttribute("aria-label") ?? b.textContent) + " " + tall)`), [], where);
const plain = async (page: Page, where: string, inside = "document.body") => {
  assert.doesNotMatch(await page.eval<string>(`${inside}.innerText`), CODE_TALK, `${where}: plain words only`);
  assert.ok(await page.eval<number>(`document.documentElement.scrollWidth - innerWidth`) <= 0, `${where}: no sideways scroll`);
};
/** What the app's own servers ask of the sharing address. */
const app = (path: string, type: string, body: string) => new Promise<any>((resolve, reject) => {
  const req = request({ host: "127.0.0.1", port: box.port, path, method: "POST", headers: { "content-type": type, host: HOST } }, (res) => {
    let text = "";
    res.on("data", (c) => (text += c));
    res.on("end", () => resolve(JSON.parse(text)));
  });
  req.on("error", reject);
  req.end(body);
});
/** Where the app sends the person (the sign-in page, for the address they pasted), and what it does once they're back. */
async function signIn(address: string) {
  const { client_id } = await app("/ai/oauth/register", "application/json", JSON.stringify({ client_name: "Claude", redirect_uris: [CLAUDE] }));
  const code_verifier = randomBytes(32).toString("base64url");
  return {
    page: `${ORIGIN}/ai/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id, redirect_uri: CLAUDE, state: "st-9",
      code_challenge: createHash("sha256").update(code_verifier).digest("base64url"), code_challenge_method: "S256", resource: address })}`,
    finish: (code: string) => app("/ai/oauth/token", "application/x-www-form-urlencoded",
      new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: CLAUDE, client_id, code_verifier, resource: address }).toString()),
  };
}

const SIZES = [
  { name: "desktop", size: { width: 1440, height: 900 }, mobile: false, person: "Robin Vale", role: "Can Look" },
  { name: "phone", size: { width: 390, height: 844 }, mobile: true, person: "Sam Ortiz", role: "Can Add" },
];
for (const { name, size, mobile, person, role } of SIZES) {
  test(`${name}: the owner invites, the person signs in with the code, the owner removes them`, { skip: SKIP }, async () => {
    const page = await chrome!.newPage(size, { mobile });
    if (mobile) await page.touchOnly();
    await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
    try {
      await page.goto(`${box.base}/?view=projects`);
      const card = `[...document.querySelectorAll(".pj-card-name")].find((n) => n.textContent === ${JSON.stringify(NAME)})`;
      await page.waitFor(card, "the project card", 20_000);
      await page.click(card, NAME);
      const share = `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Share")`;
      await page.waitFor(share, "Share", 15_000);
      await page.click(share, "Share");
      await page.waitFor(`${dialog} && ${ai} && ${button("Invite Someone")}`, "the section");
      assert.match(await page.eval<string>(`${ai}.innerText`), /Nobody’s invited yet/);

      await page.click(button("Invite Someone"), "Invite Someone");
      await page.waitFor(`${ai}.querySelector("form input")`, "the form");
      await page.fill(`${ai}.querySelector("form input")`, person, "their name");
      await page.click(`[...${ai}.querySelectorAll('[role="radio"]')].find((b) => b.textContent.trim() === ${JSON.stringify(role)})`, role);
      await page.waitFor(`${ai}.innerText.includes(${JSON.stringify(role === "Can Look" ? "Changes nothing" : "Adds and updates tasks")})`, "what that means");
      assert.match(await page.eval<string>(`${ai}.innerText`), /never quotes or invoices/);
      await page.eval(`${ai}.scrollIntoView({ block: "center" })`);
      if (mobile) await fingers(page, "the form", ai);
      await shot(page, `${name}-1-invite`);
      await page.click(button("Make Invite"), "Make Invite");
      await page.waitFor(`${ai}.querySelector(".pc-ai-facts code")`, "the invite");
      const [address, code] = await page.eval<string[]>(`[...${ai}.querySelectorAll(".pc-ai-facts code")].map((c) => c.textContent)`);
      assert.match(address, new RegExp(`^${ORIGIN}/ai/p/[a-f0-9]{20}$`));
      assert.match(code, /^[2-9A-Z]{4}-[2-9A-Z]{4}-[2-9A-Z]{4}$/);
      await page.eval(`${ai}.querySelector(".pc-ai-fresh").scrollIntoView({ block: "center" })`);
      await plain(page, "the invite", ai);
      await page.click(`${ai}.querySelector(".pc-ai-fresh .fold-btn, .pc-ai-fresh [aria-expanded]")`, "Read the message");
      await page.waitFor(`${ai}.innerText.includes("claude.ai/customize/connectors")`, "the message");
      await page.click(`${ai}.querySelector(".pc-ai-fresh .fold-btn, .pc-ai-fresh [aria-expanded]")`, "Read the message");
      if (mobile) await fingers(page, "the invite", ai);
      await shot(page, `${name}-2-message`);
      await page.click(button("Done"), "Done");
      await page.waitFor(`!${ai}.querySelector(".pc-ai-fresh")`, "the invite put away");
      assert.ok(!(await page.eval<string>(`${ai}.innerText`)).includes(code), "the code is shown once");
      assert.match(await page.eval<string>(`${ai}.querySelector(".pc-key-row").innerText`), /Invite waiting, good until/);

      // the other end: the page their app opens
      const guest = await chrome!.newPage(size, { mobile });
      try {
        const claude = await signIn(address);
        await guest.goto(claude.page);
        const field = `document.querySelector('input[name="code"]')`, go = `document.querySelector('button[value="go"]')`;
        await guest.waitFor(field, "the code page");
        await plain(guest, "the code page");
        await shot(guest, `${name}-3-code`);
        await guest.fill(field, "AAAA-AAAA-AAAA", "a wrong code");
        await guest.click(go, "Continue");
        await guest.waitFor(`document.readyState === "complete" && document.querySelector('[role="alert"]')`, "what was wrong");
        await plain(guest, "a wrong code");
        await guest.fill(field, code.toLowerCase().replaceAll("-", " "), "the code");
        await guest.click(go, "Continue");
        const allow = `document.querySelector('button[value="allow"]')`;
        await guest.waitFor(allow, "the allow page");
        const words = await guest.eval<string>("document.body.innerText");
        for (const want of [NAME, "Claude", person.split(" ")[0]]) assert.ok(words.toLowerCase().includes(want.toLowerCase()), `the allow page names ${want}`);
        await plain(guest, "the allow page");
        await shot(guest, `${name}-4-allow`);
        await guest.click(allow, "Allow");
        await guest.waitFor(`document.querySelector("#back")`, "back in the app");
        const back = new URL(landed.at(-1)!, "https://claude.ai");
        assert.equal(back.searchParams.get("state"), "st-9");
        assert.equal(back.searchParams.get("iss"), `${ORIGIN}/ai`);
        assert.ok((await claude.finish(back.searchParams.get("code")!)).access_token);
      } finally { await guest.close(); }

      // the owner's window, back in front: the app is on their line, and the invite is used up
      await page.front();
      await page.waitFor(`document.visibilityState === "visible"`, "the window in front");
      await page.eval(`window.dispatchEvent(new Event("focus"))`);
      await page.waitFor(`${ai}.querySelector(".pc-key-row").innerText.includes("Claude, connected")`, "their app on the list");
      assert.ok(!(await page.eval<string>(`${ai}.innerText`)).includes("Invite waiting"));
      await page.eval(`${ai}.scrollIntoView({ block: "center" })`);
      if (mobile) await fingers(page, "the list", ai);
      await shot(page, `${name}-5-connected`);
      await page.click(`${ai}.querySelector('[aria-label="Remove ${person}"]')`, "Remove");
      const yes = `[...document.querySelectorAll("dialog[open] button")].find((b) => b.textContent.trim() === "Remove" && !b.closest(".pc-ai"))`;
      await page.waitFor(yes, "the question");
      await page.click(yes, "Remove");
      await page.waitFor(`!${ai}.querySelector(".pc-key-row")`, "gone from the list");
    } finally { await page.close(); }
  });
}

for (const { name, size, mobile, person } of SIZES) {
  test(`${name}: the owner runs the Security Check, and the client reads it on the share page`, { skip: SKIP ?? (python3() ? false : "no Python 3 here") }, async () => {
    const page = await chrome!.newPage(size, { mobile }), owner = client(box);
    if (mobile) await page.touchOnly();
    await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
    // each size starts with the client's part switched off
    await owner.put(`/os/api/projects/${id}/share`, { enabled: true, showSecurity: false });
    try {
      await page.goto(`${box.base}/?view=projects`);
      const card = `[...document.querySelectorAll(".pj-card-name")].find((n) => n.textContent === ${JSON.stringify(NAME)})`;
      await page.waitFor(card, "the project card", 20_000);
      await page.click(card, NAME);
      const fold = `[...document.querySelectorAll("button[aria-expanded]")].find((b) => b.textContent.includes("Security Check"))`, box1 = `document.querySelector(".psc")`;
      await page.waitFor(fold, "Security Check", 15_000);
      if (!(await page.eval<boolean>(`!!${box1}`))) await page.click(fold, "Security Check");
      const run = `${box1}?.querySelector('button[type="submit"]')`;
      await page.waitFor(run, "the form");
      if (!mobile) {
        await page.fill(`${box1}.querySelector("input")`, SITE, "the website");
        await page.eval(`${box1}.scrollIntoView({ block: "center" })`);
        await shot(page, `${name}-6-security-start`);
      }
      // the button stands on the field's own line, where there's room for both
      const lines = await page.eval<number[]>(`[${box1}.querySelector("input"), ${run}].map((e) => Math.round(e.getBoundingClientRect().bottom))`);
      if (!mobile) assert.ok(Math.abs(lines[0] - lines[1]) <= 1, `the field ends at ${lines[0]}, its button at ${lines[1]}`);
      await page.click(run, "Run");
      await page.waitFor(`${box1}.querySelector(".psc-score") && ${run}.textContent.trim() === "Check Again"`, "the result", 30_000);
      if (mobile) await page.waitFor(`/Up \\d+ since last time/.test(${box1}.innerText)`, "what changed", 30_000);
      const make = `[...${box1}.querySelectorAll("button")].find((b) => b.textContent.trim() === "Make Task")`;
      await page.click(make, "Make Task");
      await page.waitFor(`${box1}.innerText.includes("In Tasks")`, "the task");
      await plain(page, "the result", box1);
      await page.click(`${box1}.querySelector(".psc-fix button[aria-expanded]")`, "the first fix");
      await page.waitFor(`${box1}.querySelector(".psc-fix-more")`, "what's wrong and what to do");
      await page.eval(`${box1}.scrollIntoView({ block: "start" })`);
      if (mobile) await fingers(page, "the result", box1);
      await shot(page, `${name}-7-security-result`);
      await page.click(`[...${box1}.querySelectorAll("button")].find((b) => b.textContent.includes("Everything that was checked"))`, "Everything");
      await page.waitFor(`${box1}.querySelector(".psc-all")`, "everything");
      await page.eval(`${box1}.querySelector(".psc-all").scrollIntoView({ block: "start" })`);
      await shot(page, `${name}-8-security-everything`);
      const tick = `${box1}.querySelector('[role="switch"], input[type="checkbox"]')`;
      await page.eval(`${tick}.scrollIntoView({ block: "center" })`);
      await page.click(tick, "On the share link");
      for (let i = 0; i < 100 && !(await owner.get(`/os/api/projects/${id}/collab`)).data.share.showSecurity; i++) await new Promise((r) => setTimeout(r, 50));
      await shot(page, `${name}-9-security-shared`);
      await page.click(`[...${box1}.querySelectorAll("button")].find((b) => /^(Save|Open) Report$/.test(b.textContent.trim()))`, "Save Report");
      await page.waitFor(`document.querySelector("iframe")`, "the report", 15_000);
      if (SHOTS) await new Promise((r) => setTimeout(r, 1_500)); // (the report is drawn in a frame of its own)
      await shot(page, `${name}-10-security-report`);
    } finally { await page.close(); }

    const signed = await fetch(`${box.base}/share/p/${token}/sign-in`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" }, body: new URLSearchParams({ name: person, pin: PIN }).toString() });
    const [key, ...value] = signed.headers.get("set-cookie")!.split(";")[0].split("=");
    const guest = await chrome!.newPage(size, { mobile });
    try {
      await guest.cookie({ name: key, value: value.join("="), url: box.base });
      await guest.goto(`${box.base}/share/p/${token}`);
      const section = `document.querySelector("#security")`;
      await guest.waitFor(section, "the check on the share page");
      assert.match(await guest.eval<string>(`${section}.innerText`), /of 100/);
      await plain(guest, "the share page", section);
      await guest.click(`${section}.querySelector("details > summary")`, "the first fix");
      await guest.eval(`${section}.scrollIntoView({ block: "start" })`);
      await shot(guest, `${name}-11-security-client`);
    } finally { await guest.close(); }
  });
}
