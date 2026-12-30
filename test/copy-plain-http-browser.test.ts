// Copy buttons on an OS opened over plain http (a home address like http://192.168.50.13:3000): the browser gives such a
// page no navigator.clipboard, so everything goes by copyText's own way (src/components/ui.tsx). Two bugs, 2026-12-25:
// inside an open dialog that way copied nothing (everything outside a modal <dialog> is inert, and that's where its text
// was put), so Share Project's Copy failed; and a dozen screens called navigator.clipboard themselves, which isn't there.
// `npm test` runs the browser part when Chrome is there; BWOS_REQUIRE_CHROME=1 makes a missing Chrome a failure.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const NAME = "os.home.test"; // a name of the house over plain http: not localhost, so the browser calls the page not secure

/** Every .ts and .tsx the browser gets: src/, and each add-on's. */
const sources = () => ["src", "addons"].flatMap((top) => (readdirSync(join(REPO, top), { recursive: true }) as string[])
  .filter((f) => /\.tsx?$/.test(f) && !/(^|[\\/])(test|server)[\\/.]/.test(f)).map((f) => join(top, f)));

test("nothing writes to the clipboard by itself: every Copy goes through copyText or copyLater", () => {
  const own = sources().filter((f) => f !== join("src", "components", "ui.tsx") && /clipboard\s*\??\.\s*writeText/.test(readFileSync(join(REPO, f), "utf8")));
  assert.deepEqual(own, [], "navigator.clipboard isn't there on plain http: use copyText from src/components/ui.tsx, which says whether it copied");
});

let dist = "", chrome: Browser | null = null, box: Box, srv: ChildProcess, base = "";
before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-copy-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  chrome = await launch((found as { bin: string }).bin, [`--host-resolver-rules=MAP ${NAME} 127.0.0.1`]);
  box = await sandbox();
  base = `http://${NAME}:${box.port}`;
  const projects = join(box.dir, "Projects");
  mkdirSync(join(projects, "Alpha", "Shared"), { recursive: true });
  writeFileSync(join(projects, "Alpha", "project.json"), JSON.stringify({ name: "Alpha" }));
  configure(box, (c) => { c.projects = { roots: [{ path: projects, kind: "mine" }] }; c.allowedHosts = [`${NAME}:${box.port}`]; });
  srv = await start(box, { BWOS_DIST: dist });
  const api = client(box), id = (await api.get("/os/api/projects")).data.projects.find((p: any) => p.name === "Alpha").id;
  await api.put(`/os/api/projects/${id}/share`, { enabled: true });
});
after(async () => {
  await chrome?.close().catch(() => {});
  if (srv) await stop(srv).catch(() => {});
  if (box) rmSync(box.dir, { recursive: true, force: true });
  if (dist) rmSync(dist, { recursive: true, force: true });
});

const dialog = `document.querySelector('dialog[open][aria-label="Share Project"]')`;
const button = (words: string, inside = "document") => `[...${inside}.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(words)})`;
const open = async (path: string) => {
  const page = await chrome!.newPage();
  await page.cookie({ name: "bwos", value: TOKEN, url: base });
  await page.goto(base + path);
  assert.equal(await page.eval("window.isSecureContext"), false, "this page has to be one the browser gives no clipboard");
  return page;
};
/** The clipboard as someone pasting finds it: into a box of the page's own, with the browser's paste. */
async function pasted(page: Page, inside = "document.body") {
  await page.eval(`(() => { const t = document.createElement("textarea"); t.id = "paste-here"; ${inside}.append(t); t.focus(); })()`);
  await page.pasteKeys();
  return page.eval<string>(`(() => { const t = document.getElementById("paste-here"), v = t.value; t.remove(); return v; })()`);
}

test("Copy inside an open dialog copies, and the dialog keeps the focus", { skip: SKIP }, async () => {
  const page = await open("/?view=projects");
  try {
    const card = `[...document.querySelectorAll(".pj-card-name")].find((n) => n.textContent === "Alpha")`;
    await page.waitFor(card, "Alpha's card", 20_000);
    await page.click(card, "Alpha");
    const share = `[...document.querySelectorAll(".pc-header-actions button")].find((b) => b.textContent.trim().startsWith("Share"))`;
    await page.waitFor(share, "Share", 15_000);
    await page.click(share, "Share");
    const copy = `[...(${dialog}?.querySelectorAll("button") ?? [])].find((b) => /^Copy( Link)?$/i.test(b.textContent.trim()))`;
    await page.waitFor(copy, "Copy in Share Project");
    const link = await page.eval<string>(`[...${dialog}.querySelectorAll("input, code, a")].map((x) => x.value || x.href || x.textContent).find((v) => /\\/share\\/p\\//.test(v))`);
    assert.match(link, /\/share\/p\//);
    await page.front();
    await page.eval(`${copy}.focus()`);
    await page.mouse(copy, "Copy");
    await page.waitFor(`/copied/i.test(document.body.innerText)`, "word that it copied");
    assert.equal(await page.eval(`!!${dialog}`), true, "the dialog stays open");
    assert.equal(await page.eval(`document.activeElement === ${copy}`), true, "the focus is back on Copy");
    assert.equal(await page.eval(`document.querySelectorAll("textarea[readonly][aria-hidden]").length`), 0, "nothing is left behind");
    assert.equal(await pasted(page, dialog), link);
  } finally { await page.close(); }
});

test("Connect a computer's Copy works over plain http", { skip: SKIP }, async () => {
  const page = await open("/?view=settings&section=signins");
  try {
    await page.waitFor(button("Connect a computer"), "Connect a computer", 20_000);
    await page.click(button("Connect a computer"), "Connect a computer");
    await page.waitFor(button("Copy"), "Copy beside the setup line");
    const line = await page.eval<string>(`document.querySelector(".set-copy .code").textContent`);
    await page.front();
    await page.mouse(button("Copy"), "Copy");
    await page.waitFor(`/Copied\\. Paste it into Terminal/.test(document.body.innerText)`, "word that it copied");
    assert.equal(await pasted(page), line);
  } finally { await page.close(); }
});
