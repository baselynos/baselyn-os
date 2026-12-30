// Project dialogs (src/views/project-collab.tsx Modal): on desktop 1440 and phone 390, Share project keeps its header
// and Close button pinned while the body scrolls, closes on a backdrop click/tap (never on a drag from inside out onto
// the backdrop), and a nested FilePreview dialog closes only itself on backdrop click/tap.
// `npm test` runs it when Chrome is there; BWOS_REQUIRE_CHROME=1 makes a missing Chrome a failure.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const SHOTS = process.env.BWOS_SHOTS;

let dist = "", chrome: Browser | null = null, box: Box, srv: ChildProcess;

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-modal-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  chrome = await launch((found as { bin: string }).bin);
  box = await sandbox();
  const projects = join(box.dir, "Projects"), alpha = join(projects, "Alpha");
  for (const folder of ["Shared", "Docs", "Assets"]) mkdirSync(join(alpha, folder), { recursive: true });
  writeFileSync(join(alpha, "project.json"), JSON.stringify({ name: "Alpha", notes: "Test project." }));
  writeFileSync(join(alpha, "Shared", "proof.html"), "<!doctype html><title>Proof</title><body><h1>Proof</h1></body>");
  writeFileSync(join(alpha, "Shared", "notes.txt"), "Notes.");
  writeFileSync(join(alpha, "Docs", "Brief.md"), "# Brief\n");
  configure(box, (c) => {
    c.projects = { roots: [{ path: projects, kind: "mine" }] };
  });
  srv = await start(box, { BWOS_DIST: dist });
  const api = client(box);
  const project = (await api.get("/os/api/projects")).data.projects.find((p: any) => p.name === "Alpha").id;
  const base = `/os/api/projects/${project}`;
  await api.put(base + "/share", { enabled: true, showNote: true, folders: ["Docs"] });
  for (const who of ["Robin", "Kira", "Devon", "Sam"]) {
    await api.post(base + "/bridge-keys", { label: who, role: "collaborator" });
  }
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  await chrome?.close().catch(() => {});
  if (srv) await stop(srv).catch(() => {});
  if (box) rmSync(box.dir, { recursive: true, force: true });
  if (dist) rmSync(dist, { recursive: true, force: true });
});

const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  await page.settle();
  writeFileSync(join(SHOTS, `${name}.png`), await page.shot());
};
const button = (words: string, inside = "document") => `[...${inside}.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith(${JSON.stringify(words)}))`;
const shareDialog = `document.querySelector('dialog[open][aria-label="Share Project"]')`;
const topDialog = `[...document.querySelectorAll("dialog[open]")].at(-1)`;

const SIZES = [
  { name: "desktop", size: { width: 1440, height: 900 }, mobile: false },
  { name: "phone", size: { width: 390, height: 844 }, mobile: true },
];

for (const { name, size, mobile } of SIZES) {
  test(`${name}: Share project keeps Close pinned while scrolling and closes on backdrop`, { skip: SKIP }, async () => {
    const page = await chrome!.newPage(size, { mobile });
    if (mobile) await page.touchOnly();
    await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
    try {
      await page.goto(`${box.base}/?view=projects`);
      await page.waitFor(`[...document.querySelectorAll(".pj-card-name")].find((n) => n.textContent === "Alpha")`, "Alpha card", 20_000);
      await page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"]').forEach((b) => b.click())`);
      await page.click(`[...document.querySelectorAll(".pj-card-name")].find((n) => n.textContent === "Alpha")`, "Alpha");
      await page.waitFor(button("Share", `document.querySelector(".pc-header-actions")`), "Share button", 15_000);

      const openShare = async () => {
        await page.click(button("Share", `document.querySelector(".pc-header-actions")`), "Share");
        await page.waitFor(`${shareDialog}?.querySelector(".pc-bridge")`, "Share project dialog", 15_000);
        await page.settle();
      };
      const hitBackdrop = async () => {
        const pt = await page.eval<[number, number]>(`(() => {
          const r = (${topDialog}).getBoundingClientRect();
          if (r.top >= 12) return [Math.round(r.left + r.width / 2), Math.round(r.top / 2)];
          if (r.left >= 12) return [Math.round(r.left / 2), Math.round(r.top + r.height / 2)];
          return [4, 4];
        })()`);
        if (mobile) await page.tapAt(pt[0], pt[1]);
        else await page.clickAt(pt[0], pt[1]);
      };

      // 1. Scroll Share project to the bottom: header + Close button stay pinned and clickable
      await openShare();
      const scrollState = await page.eval<{ maxScroll: number; topScroll: number; closeInView: boolean; hitClose: boolean; closeH: number }>(`(() => {
        const d = ${shareDialog};
        const body = d.querySelector(".pc-dialog-body");
        const scroller = body.scrollHeight > body.clientHeight ? body : d;
        scroller.scrollTop = scroller.scrollHeight;
        const dr = d.getBoundingClientRect();
        const close = d.querySelector('.modal-head [aria-label^="Close"]');
        const cr = close.getBoundingClientRect();
        const hit = document.elementFromPoint(cr.left + cr.width / 2, cr.top + cr.height / 2);
        return {
          maxScroll: scroller.scrollHeight - scroller.clientHeight,
          topScroll: scroller.scrollTop,
          closeInView: cr.top >= dr.top - 1 && cr.bottom <= dr.bottom + 1 && cr.top >= 0 && cr.bottom <= innerHeight,
          hitClose: !!hit && (hit === close || close.contains(hit)),
          closeH: Math.round(cr.height),
        };
      })()`);
      assert.ok(scrollState.maxScroll > 40, `dialog overflows and scrolls (${scrollState.maxScroll})`);
      assert.ok(scrollState.topScroll > 40, `scrolled down (${scrollState.topScroll})`);
      await shot(page, `${name}-share-scrolled`);
      assert.equal(scrollState.closeInView, true, "Close button stays pinned inside the dialog when scrolled to the bottom");
      assert.equal(scrollState.hitClose, true, "Close button is directly hittable when scrolled to the bottom");
      if (mobile) assert.ok(scrollState.closeH >= 44, `touch close target is at least 44px (saw ${scrollState.closeH})`);

      // Click Close while still scrolled at the bottom
      const closePt = await page.eval<[number, number]>(`(() => { const r = ${shareDialog}.querySelector('.modal-head [aria-label^="Close"]').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
      if (mobile) await page.tapAt(closePt[0], closePt[1]);
      else await page.clickAt(closePt[0], closePt[1]);
      await page.waitFor(`!${shareDialog}`, "Share dialog closed via pinned Close");

      // 2. Dragging from inside the dialog out onto the backdrop (e.g. text selection) must NOT close it
      await openShare();
      const dragPts = await page.eval<{ from: [number, number]; to: [number, number] }>(`(() => {
        const d = ${shareDialog};
        const r = d.getBoundingClientRect();
        const outside = r.top >= 12 ? [Math.round(r.left + r.width / 2), Math.round(r.top / 2)] : [4, 4];
        return { from: [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)], to: outside };
      })()`);
      await page.drag(dragPts.from, dragPts.to);
      await page.settle();
      assert.equal(await page.eval<boolean>(`!!${shareDialog}`), true, "dragging from inside onto the backdrop leaves the dialog open");

      // 3. Clicking/tapping the backdrop closes Share project
      await hitBackdrop();
      await page.waitFor(`!${shareDialog}`, "Share dialog closed via backdrop");

      // 4. Nested FilePreview dialog: backdrop click/tap closes ONLY FilePreview, keeping Share project open
      await openShare();
      await page.click(`[...${shareDialog}.querySelectorAll(".pc-fold > button")].find((b) => / shared files?$/.test(b.querySelector(".fold-label").textContent.trim()))`, "the shared files");
      await page.click(`${shareDialog}.querySelector('[aria-label="View proof.html"]')`, "View proof.html");
      await page.waitFor(`document.querySelectorAll("dialog[open]").length === 2`, "nested preview dialog open");
      await page.settle();
      await hitBackdrop();
      await page.waitFor(`document.querySelectorAll("dialog[open]").length === 1 && !!${shareDialog}`, "only the nested preview closed");

      // 5. Escape still closes Share project
      await page.press("Escape");
      await page.waitFor(`!${shareDialog}`, "Share dialog closed via Escape");

      assert.ok(await page.eval<number>(`document.documentElement.scrollWidth - innerWidth`) <= 0, "no sideways scroll");
      assert.deepEqual(page.errors, [], "no errors in the page");
    } finally {
      await page.close();
    }
  });
}
