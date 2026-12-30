// AI Usage in demo mode. Sample values only. No usage collector or live agent is needed.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { demoChart, formatUsage, usageSummary, usageView, type UsagePeriod, type UsageSort, type UsageScope } from "../src/lib/usage-chart.ts";

const root = join(import.meta.dirname, "..");
const found = findChrome();
const skip = "bin" in found ? undefined : found.why;
if (skip && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(skip);
const shots = process.env.BWOS_SHOTS === "off" ? "" : process.env.BWOS_SHOTS;
let dist = "", chrome: Browser | undefined, box: Box, server: ChildProcess;

before(async () => {
  if (!("bin" in found)) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-usage-view-"));
  const { build } = await import("vite");
  await build({ root, configFile: join(root, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  cpSync(join(root, "public", "bots"), join(dist, "bots"), { recursive: true });
  box = await sandbox();
  server = await start(box, { BWOS_DIST: dist });
  chrome = await launch(found.bin, process.env.CHROME_NO_SANDBOX ? ["--no-sandbox"] : []);
  if (shots) mkdirSync(shots, { recursive: true });
});
after(async () => {
  await chrome?.close().catch(() => {});
  if (server) await stop(server).catch(() => {});
  for (const dir of [box?.dir, dist]) if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

const el = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
const button = (selector: string, name: string) => `[...document.querySelectorAll(${JSON.stringify(selector + " button")})].find(b => b.textContent.trim() === ${JSON.stringify(name)})`;
const capture = async (page: Page, width: number, state: string) => {
  await page.settle();
  const overflow = await page.eval(`[...document.querySelectorAll(".au-page,.au-overview,.au-layout,.au-chart,.au-controls,.au-breakdown,.au-limit-list")].filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.className)`);
  assert.deepEqual(overflow, [], "fits the available pane");
  if (!shots) return;
  await page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"], .nb-float button[aria-label="Dismiss"]').forEach(b => b.click())`);
  for (const theme of ["dark", "light"]) {
    await page.eval(`document.documentElement.dataset.theme = "${theme}"`);
    await page.settle();
    writeFileSync(join(shots, `usage-${width}-${state}-${theme}.png`), await page.shot());
  }
};

for (const width of [1440, 390]) {
  test(`AI Usage at ${width}px: periods, filters, selected month, limits and plans`, { skip, timeout: 120_000 }, async () => {
    const page = await chrome!.newPage({ width, height: width === 390 ? 844 : 960 }, { mobile: width === 390, scale: shots ? 2 : 1 });
    try {
      if (width === 390) await page.touchOnly();
      await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
      await page.init("try { localStorage.removeItem('bwos.layout.v1'); } catch {}");
      await page.goto(box.base + "/?demo&crew=usage");
      const demo = demoChart();
      const amount = el(".au-total") + ".textContent";
      const total = async (expected: string) => page.waitValue(amount, expected, "selected usage total");
      const lifetime = demo.lifetime!.tokens.toLocaleString("en-US");
      const all = usageView(demo, "All");
      const series = (order: UsageSort) => usageSummary(all, "7d", "Tokens", order, []);
      const periods = '[aria-label="Usage period"]';
      const metrics = '[aria-label="Usage metric"]';
      await page.waitFor(el(".au-column"), "usage chart", 20_000);
      await total(formatUsage(series("Highest").total, "Tokens"));
      assert.equal(await page.eval(el(".au-lifetime b") + ".textContent"), lifetime);
      await capture(page, width, "tokens");
      for (const order of ["Lowest", "Name", "Highest"] as const) {
        await page.eval(`(() => { const s = document.querySelector(".au-sort select"); s.value = "${order}"; s.dispatchEvent(new Event("change", {bubbles: true})); })()`);
        await page.waitValue('[...document.querySelectorAll(".au-row")].map(e => e.dataset.source)', series(order).rows.map((r) => r.id), order + " sorting");
        const team = [...demo.team].sort((a, b) => (order === "Name" ? 0 : order === "Highest" ? b.tokens - a.tokens : a.tokens - b.tokens) || a.name.localeCompare(b.name));
        await page.waitValue('[...document.querySelectorAll(".au-remote > span:first-child")].map(e => e.textContent)', team.map((r) => r.name), "separate team comparison");
        assert.equal(await page.eval('document.querySelectorAll(".au-remote .au-meter i").length'), team.length);
      }
      await page.click(el(".au-column"), "select a day");
      await page.click(el(".au-legend button"), "hide a source");
      for (const scope of ["Only me", "Hermes", "T3", "All"] as UsageScope[]) {
        await page.click(button(".au-filters", scope), scope);
        const summary = usageSummary(usageView(demo, scope), "7d", "Tokens", "Highest", []);
        await total(formatUsage(summary.total, "Tokens"));
        await page.waitValue('document.querySelector(".au-filters [aria-pressed=true]").textContent', scope, "active scope");
        await page.waitValue('[...document.querySelectorAll(".au-row[aria-pressed=true]")].map(e => e.dataset.source)', summary.rows.map((r) => r.id), "visible sources");
        assert.equal(await page.eval('document.querySelectorAll(".au-column[aria-pressed=true]").length'), 0);
        assert.equal(await page.eval('document.querySelectorAll(".au-remote").length'), scope === "All" ? demo.team.length : 0);
        if (scope === "T3") {
          assert.equal(await page.eval('document.querySelectorAll(".au-parts b").length'), 4);
          assert.match(await page.eval<string>('document.querySelector(".au-lifetime").textContent'), /T3 All-Time Tokens/);
          await page.click(button(".au-controls .au-choices:nth-child(2)", "All"), "T3 all time");
          await total(formatUsage(demo.t3Lifetime!.tokens, "Tokens"));
          await capture(page, width, "t3");
          await page.click(button(".au-controls .au-choices:nth-child(2)", "7d"), "T3 week");
        }
        if (scope === "Only me") {
          assert.deepEqual(summary.rows.map((r) => r.id).sort(), demo.series.filter((s) => s.mine).map((s) => s.id).sort());
          await capture(page, width, "only-me");
        }
      }
      const first = series("Highest").rows[0];
      await page.click(button(".au-legend", first.name), "hide one series");
      await total(formatUsage(usageSummary(all, "7d", "Tokens", "Highest", [first.id]).total, "Tokens"));
      await page.click(button(".au-legend", first.name), "restore series");
      await total(formatUsage(series("Highest").total, "Tokens"));
      await page.click(el(".au-toggle"), "hide chart");
      await page.waitFor('!document.querySelector(".au-plot")', "hidden chart");
      await page.click(el(".au-toggle"), "show chart");
      for (const period of ["24h", "7d", "30d", "90d", "All"] as UsagePeriod[]) {
        await page.click(button(periods, period), period);
        const summary = usageSummary(all, period, "Tokens", "Highest", []);
        await total(formatUsage(summary.total, "Tokens"));
        await page.waitValue('document.querySelectorAll(".au-column").length', summary.labels.length, "bucket count");
        assert.equal(await page.eval('document.querySelectorAll(".au-remote").length'), period === "7d" ? demo.team.length : 0);
      }
      const firstMonth = all.series.reduce((n, s) => n + (s.monthly[0]?.[0] ?? 0), 0);
      await page.click(el(".au-column"), "first month");
      await total(formatUsage(firstMonth, "Tokens"));
      await capture(page, width, "month");
      await page.click(button(metrics, "Cost"), "cost");
      await total(formatUsage(usageSummary(all, "All", "Cost", "Highest", []).total, "Cost"));
      await page.waitFor('document.querySelector(".au-chart").textContent.includes("Estimated API cost")', "estimate label");
      await page.click(button(metrics, "Limits"), "limits");
      await page.waitFor(el(".au-limits"), "current limits");
      assert.equal(await page.eval('!!document.querySelector(".au-plot, .au-filters, [aria-label=\\\"Usage period\\\"]")'), false);
      assert.equal(await page.eval(el(".au-lifetime b") + ".textContent"), lifetime);
      assert.deepEqual(await page.eval('[...document.querySelectorAll(".au-limits [role=meter]")].map(m => Number(m.getAttribute("aria-valuenow")))'), demo.limits.map((l) => 100 - l.used));
      await capture(page, width, "limits");
      await page.click(el(".au-plans > summary"), "plans");
      await page.waitFor('document.querySelector(".au-plans .plan-actions")?.offsetHeight > 0', "existing plan controls");
      await page.click(el(".au-reports > summary"), "detailed reports");
      await page.waitFor('document.querySelector(".au-reports .stats")?.offsetHeight > 0', "original report");
      assert.deepEqual(page.errors, []);
    } finally { await page.close(); }
  });
}
