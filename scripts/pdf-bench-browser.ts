// The editor half of scripts/pdf-bench.ts: the built UI on a real OS server (throwaway config and data folder), each
// big file opened, scrolled through, filled and saved in headless Chrome over the DevTools protocol (test/cdp.ts).
// Measured: how long until the first page is drawn and the form is ready, the longest the tab was busy at a stretch
// (long tasks, PerformanceObserver) while opening, scrolling and saving, how long a save takes, and the page's JS heap.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sandbox, start, stop, TOKEN } from "../test/helpers.ts";
import { findChrome, launch } from "../test/cdp.ts";

type Row = { file: string; step: string; ms: number; peakMB: number; note?: string };
/** Chrome's memory: the resident size of the browser and every process under it (tabs, workers, the GPU), in MB. */
function chromeMB(pid: number): number {
  const rows = execFileSync("ps", ["-A", "-o", "pid=,ppid=,rss="], { encoding: "utf8" }).trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number));
  const kids = new Map<number, number[]>(); for (const [p, pp] of rows) kids.set(pp, [...(kids.get(pp) ?? []), p]);
  const rss = new Map(rows.map(([p, , r]) => [p, r])), seen = new Set<number>(), stack = [pid];
  let kb = 0; while (stack.length) { const p = stack.pop()!; if (seen.has(p)) continue; seen.add(p); kb += rss.get(p) ?? 0; stack.push(...(kids.get(p) ?? [])); }
  return Math.round(kb / 1024);
}
/** Sample Chrome's memory every 100 ms while `f` runs; its peak. */
async function peakWhile<T>(pid: number, f: () => Promise<T>): Promise<{ v: T; peak: number }> {
  let peak = chromeMB(pid); const t = setInterval(() => { try { peak = Math.max(peak, chromeMB(pid)); } catch { /* (ps busy) */ } }, 100);
  try { const v = await f(); peak = Math.max(peak, chromeMB(pid)); return { v, peak }; } finally { clearInterval(t); }
}
const REPO = join(import.meta.dirname, "..");
const q = JSON.stringify;

export async function browserBench(files: { name: string; bytes: Uint8Array; field: string }[]): Promise<Row[]> {
  const found = findChrome();
  if (!("bin" in found)) return [{ file: "-", step: "browser", ms: 0, peakMB: 0, note: `skipped: ${found.why}` }];
  const rows: Row[] = [], dist = mkdtempSync(join(tmpdir(), "bwos-bench-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  const box = await sandbox();
  mkdirSync(join(box.library, "Documents"), { recursive: true });
  for (const f of files) writeFileSync(join(box.library, "Documents", f.name), f.bytes);
  const srv = await start(box, { BWOS_DIST: dist }), chrome = await launch(found.bin), pid = chrome.pid!;
  try {
    for (const f of files) {
      const page = await chrome.newPage({ width: 1400, height: 900 });
      try {
        await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
        await page.init(`(() => { window.__long = []; try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__long.push([e.startTime, e.duration]); }).observe({ type: "longtask", buffered: true }); } catch {} })();`);
        await page.goto(`${box.base}/?view=office`);
        await page.eval(`fetch("/os/api/office/open?loc=" + encodeURIComponent(${q(`l/Documents/${f.name}`)})).then((r) => r.status)`);
        await page.goto(`${box.base}/?view=office`);
        const item = `[...document.querySelectorAll("button")].find((b) => b.textContent.includes(${q(f.name)}))`;
        await page.waitFor(item, `${f.name} in Recent`, 30_000);
        const heap = async () => Math.round((await page.eval<number>("performance.memory?.usedJSHeapSize ?? 0")) / 1048576);
        // what the tab did since `from` (ms on the page's clock): its longest busy stretch and the total
        const busy = async (from: number) => { const l = await page.eval<[number, number][]>("window.__long"); const mine = l.filter(([s]) => s >= from); return { max: Math.round(Math.max(0, ...mine.map(([, d]) => d))), sum: Math.round(mine.reduce((t, [, d]) => t + d, 0)), n: mine.length }; };
        const now = () => page.eval<number>("performance.now()");
        // open: until the first page is drawn, then until the form is ready (or the editor says it's read-only)
        let t0 = await now(), first = 0;
        const o = await peakWhile(pid, async () => {
          await page.click(item, f.name);
          await page.waitFor(`document.querySelector(".pdf-page canvas")`, "the first page drawn", 180_000);
          first = (await now()) - t0;
          return page.waitFor<string>(`document.querySelector('[data-field=${q(f.field)}]') ? "fields" : [...document.querySelectorAll(".banner")].map((b) => b.textContent).find((t) => /read|not edited|can't be/i.test(t ?? "")) ?? null`, "the form ready, or a read-only note", 180_000);
        });
        const ready = o.v, opened = (await now()) - t0, b1 = await busy(t0);
        rows.push({ file: f.name, step: "editor: first page drawn", ms: Math.round(first), peakMB: await heap(), note: "page JS heap (MB)" });
        rows.push({ file: f.name, step: "editor: open (form ready)", ms: Math.round(opened), peakMB: o.peak, note: `${ready === "fields" ? "editable" : `read-only: ${String(ready).slice(0, 90)}`}; longest busy ${b1.max} ms (${b1.n} long tasks, ${b1.sum} ms); Chrome's peak memory` });
        // scroll from the top to the bottom, a screen at a time, as a person paging down does
        t0 = await now();
        const sc = await peakWhile(pid, async () => {
          const n = await page.eval<number>(`(async () => { const s = document.querySelector(".pdf-scroll"); let n = 0; while (s.scrollTop + s.clientHeight < s.scrollHeight - 2 && n < 2000) { s.scrollTop += s.clientHeight * 0.9; n++; await new Promise((r) => setTimeout(r, 60)); } return n; })()`);
          await page.waitFor(`(() => { const ps = [...document.querySelectorAll(".pdf-page")]; return ps.length && ps[ps.length - 1].querySelector("canvas"); })()`, "the last page drawn", 120_000);
          return n;
        });
        const scrolled = (await now()) - t0, b2 = await busy(t0);
        rows.push({ file: f.name, step: "editor: scroll to the end", ms: Math.round(scrolled), peakMB: sc.peak, note: `${sc.v} screens; longest busy ${b2.max} ms (${b2.n} long tasks, ${b2.sum} ms)` });
        if (ready === "fields") {
          // fill the field and save: typed, then Save
          await page.eval(`document.querySelector(".pdf-scroll").scrollTop = 0`);
          await page.fill(`document.querySelector('[data-field=${q(f.field)}]')`, "Pat Sample", f.field);
          t0 = await now();
          const sv = await peakWhile(pid, async () => {
            await page.click(`[...document.querySelectorAll(".of-bar button")].find((b) => b.textContent.includes("Save"))`, "Save");
            await page.waitFor(`document.querySelector(".of-state")?.textContent.includes("Saved") || document.querySelector(".banner.alert")?.textContent`, "saved", 300_000);
          });
          const saved = (await now()) - t0, b3 = await busy(t0), err = await page.eval<string | null>(`document.querySelector(".banner.alert")?.textContent ?? null`);
          const back = readFileSync(join(box.library, "Documents", f.name));
          rows.push({ file: f.name, step: "editor: fill and save", ms: Math.round(saved), peakMB: sv.peak, note: err ? `failed: ${err.slice(0, 120)}` : `${(back.length / 1048576).toFixed(1)} MB written; longest busy ${b3.max} ms (${b3.n} long tasks, ${b3.sum} ms)` });
          // redact one box on page 1: the Redact tool, a box dragged over the top of the page, Apply and save
          await page.eval(`document.querySelector(".pdf-scroll").scrollTop = 0`);
          await page.settle();
          for (let k = 0; k < 5 && !(await page.eval<boolean>(`!!document.querySelector(".pdf-redact-panel")`)); k++) { // (the editor may still be settling after the save)
            await page.click(`document.querySelector('button[aria-label="Redact"]:not([aria-pressed="true"])')`, "Redact");
            await new Promise((r) => setTimeout(r, 1000));
          }
          await page.waitFor(`document.querySelector(".pdf-redact-panel")`, "the Redact panel", 10_000);
          const r = await page.eval<[number, number, number, number]>(`(() => { const p = document.querySelector(".pdf-page").getBoundingClientRect(); return [p.left, p.top, p.width, p.height]; })()`);
          await page.drag([r[0] + r[2] * 0.08, r[1] + r[3] * 0.05], [r[0] + r[2] * 0.45, r[1] + r[3] * 0.09]);
          await page.waitFor(`document.querySelectorAll(".pdf-redact-item").length > 0`, "a mark", 10_000);
          t0 = await now();
          const rd = await peakWhile(pid, async () => {
            await page.click(`[...document.querySelectorAll(".pdf-redact-panel button")].find((b) => b.textContent.includes("Apply"))`, "Apply");
            await page.waitFor(`document.querySelector('[aria-label="Redacted copy saved"]') || document.querySelector(".banner.alert")?.textContent`, "the redacted copy saved", 600_000);
          });
          const red = (await now()) - t0, b4 = await busy(t0), rerr = await page.eval<string | null>(`document.querySelector('[aria-label="Redacted copy saved"]') ? null : document.querySelector(".banner.alert")?.textContent ?? null`);
          const out = readdirSync(join(box.library, "Documents")).find((n) => n.startsWith(f.name.replace(/\.pdf$/, "")) && /redacted/.test(n));
          rows.push({ file: f.name, step: "editor: redact one box on page 1", ms: Math.round(red), peakMB: rd.peak, note: rerr ? `failed: ${rerr.slice(0, 120)}` : `${out ? `${(readFileSync(join(box.library, "Documents", out)).length / 1048576).toFixed(1)} MB written` : "?"}; longest busy ${b4.max} ms (${b4.n} long tasks, ${b4.sum} ms); Chrome's peak memory` });
        }
        const errors = page.errors.splice(0);
        if (errors.length) rows.push({ file: f.name, step: "editor: page errors", ms: 0, peakMB: 0, note: errors.slice(0, 3).join(" | ").slice(0, 200) });
      } catch (e: any) {
        const seen = await page.eval<string>(`JSON.stringify({ redact: [...document.querySelectorAll('button[aria-label="Redact"]')].map((b) => [b.disabled, b.getAttribute("aria-pressed"), b.closest("[class]")?.className]), panels: [...document.querySelectorAll("aside")].map((a) => a.getAttribute("aria-label")), dialogs: [...document.querySelectorAll('[role=dialog], .banner')].map((d) => d.textContent?.slice(0, 120)) })`).catch(() => "");
        rows.push({ file: f.name, step: "editor", ms: 0, peakMB: 0, note: `failed: ${String(e?.message ?? e).slice(0, 100)} ${seen} errors: ${page.errors.slice(0, 2).join(" | ").slice(0, 300)}` });
      } finally { await page.close(); }
    }
  } finally {
    await chrome.close();
    await stop(srv);
    rmSync(dist, { recursive: true, force: true });
    rmSync(box.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
  return rows;
}
