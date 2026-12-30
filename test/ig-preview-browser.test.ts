// Content → Instagram, a post's page: the preview shows the post as Instagram shows it. A Reel is a 9:16 video, muted with tap for sound, the handle and picture, the
// caption cut with "more", the right rail and the bottom bar; its Profile grid and Reels tab tiles; a carousel is a
// feed card with its counter. No Instagram logo anywhere in it. A Reel's cover can be a frame of its own video, picked
// on a slider and saved. It fits a phone's width, and it shows in demo mode. Built UI, real OS server, headless Chrome.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { linkFor } from "../src/lib/ig-live.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const ffmpeg = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();
const SKIP = !("bin" in found) ? `browser tests skipped: ${found.why}` : !ffmpeg ? "browser tests skipped: ffmpeg isn't installed (it makes the test video)" : undefined;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1" && !("bin" in found)) throw new Error(SKIP);

const KEEP_DIST = process.env.BWOS_TEST_DIST ?? "";
let box: Box, srv: ChildProcess, dist = "", chrome: Browser | null = null, api: ReturnType<typeof client>;
const pages: Page[] = [];
const ids: Record<string, string> = {};
const CAPTION = "Five agents started work at 7 a.m. Here's what they got done before I finished my coffee and the rest of it. #aiagents";

before(async () => {
  if (SKIP) return;
  // BWOS_TEST_DIST=<a folder vite built from this checkout>: use it (kept) instead of building again, as in ipad-layout-browser
  if (KEEP_DIST) dist = KEEP_DIST;
  else {
    dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
    const { build } = await import("vite");
    await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  }
  box = await sandbox();
  const ig = join(box.dir, "nas", "instagram", "bruceworks");
  mkdirSync(ig, { recursive: true });
  configure(box, (c) => { c.content.roots.push({ id: "ig-bw", name: "Instagram · Bruce Works", path: ig, platform: "instagram", brand: "bruceworks" }); });
  srv = await start(box, { BWOS_DIST: dist });
  api = client(box);
  const mp4 = join(box.dir, "reel.mp4");
  execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=360x640:rate=30:duration=6", "-f", "lavfi", "-i", "sine=frequency=440:duration=6",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", "-movflags", "+faststart", mp4]);
  assert.equal((await api.put("/os/api/ig/profile", { rootId: "ig-bw", profile: { name: "Bruce Works", handle: "@samplebrand" } })).status, 200);
  const reel = await api.post("/os/api/ig", { title: "Day one reel", format: "reel", rootId: "ig-bw" });
  ids.reel = reel.data.id;
  const up = await fetch(`${box.base}/os/api/ig/${ids.reel}/upload?name=reel.mp4`, { method: "POST", body: new Uint8Array(readFileSync(mp4)), headers: { cookie: `bwos=${TOKEN}` } }).then((r) => r.json());
  assert.ok(up.rel, JSON.stringify(up));
  assert.equal((await api.put(`/os/api/ig/${ids.reel}`, { panels: [{ kind: "video", file: up.rel }], caption: CAPTION, details: { firstComment: "Which job would you hand off first?" } })).status, 200);
  // a Reel with a cover picture and a file it doesn't use: what the phone layout has to fit
  const png = join(box.dir, "cover.png");
  execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=0x334455:s=1080x1920", "-frames:v", "1", png]);
  const upload = async (id: string, file: string, name: string) => {
    const r = await fetch(`${box.base}/os/api/ig/${id}/upload?name=${name}`, { method: "POST", body: new Uint8Array(readFileSync(file)), headers: { cookie: `bwos=${TOKEN}` } }).then((x) => x.json());
    assert.ok(r.rel, JSON.stringify(r));
    return r.rel as string;
  };
  ids.phone = (await api.post("/os/api/ig", { title: "Phone reel", format: "reel", rootId: "ig-bw" })).data.id;
  const pv = await upload(ids.phone, mp4, "phone-reel.mp4"), pc = await upload(ids.phone, png, "phone-cover.png");
  await upload(ids.phone, png, "not-used-yet.png");
  assert.equal((await api.put(`/os/api/ig/${ids.phone}`, { panels: [{ kind: "video", file: pv }, { kind: "image", file: pc }], caption: CAPTION })).status, 200);
  // three posts already up: two newer ones, and an older Reel whose cover is a frame of its video (B1, B2)
  const day = 86_400_000, link = (daysAgo: number) => linkFor(Date.now() - daysAgo * day).replace("https://instagram.example/", "https://www.instagram.com/");
  for (const [title, ago] of [["Newest up", 1], ["Second up", 2]] as const) {
    const id = (await api.post("/os/api/ig", { title, format: "carousel", rootId: "ig-bw" })).data.id;
    ids[title] = id;
    assert.equal((await api.put(`/os/api/ig/${id}`, { postedUrl: link(ago) })).status, 200);
  }
  ids.old = (await api.post("/os/api/ig", { title: "Old reel up", format: "reel", rootId: "ig-bw" })).data.id;
  const ov = await upload(ids.old, mp4, "old-reel.mp4"), oc = await upload(ids.old, png, "old-cover.png");
  assert.equal((await api.put(`/os/api/ig/${ids.old}`, { panels: [{ kind: "video", file: ov }, { kind: "image", file: oc }], coverMs: 2500, caption: "An older one." })).status, 200);
  assert.equal((await api.put(`/os/api/ig/${ids.old}`, { postedUrl: link(5) })).status, 200);
  const car = await api.post("/os/api/ig", { title: "Crew carousel", format: "carousel", rootId: "ig-bw" });
  ids.car = car.data.id;
  const slide = (id: string, title: string) => ({ id, kind: "slide", slide: { id: `s${id}`, layout: "statement", ground: "night", label: "RULE", title } });
  assert.equal((await api.put(`/os/api/ig/${ids.car}`, { caption: "Nobody grades their own homework.", panels: [slide("a", "ONE"), slide("b", "TWO"), slide("c", "THREE")] })).status, 200);
  chrome = await launch((found as { bin: string }).bin);
});
after(async () => {
  const failed: unknown[] = [];
  const step = async (f: () => unknown) => { try { await f(); } catch (e) { failed.push(e); } };
  for (const p of pages) await step(() => p.close());
  await step(() => chrome?.close());
  await step(async () => { if (srv && srv.exitCode === null && srv.signalCode === null) await stop(srv); });
  const rm = (dir: string) => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await step(() => dist && !KEEP_DIST && rm(dist));
  await step(() => box && rm(box.dir));
  if (failed.length) throw new AggregateError(failed, `Cleanup ran every step, and these failed: ${failed.map((e) => (e as Error)?.message ?? String(e)).join("; ")}`);
});

const q = JSON.stringify;
const button = (text: string) => `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === ${q(text)})`;
const card = (title: string) => `[...document.querySelectorAll(".ig-card")].find((c) => c.textContent.includes(${q(title)}))`;
/** A page signed in, on one post's page. */
async function openPost(title: string, size = { width: 1440, height: 1000 }, opts: { mobile?: boolean; demo?: boolean } = {}) {
  // each page holds a notifications stream open, and Chrome gives a host six connections: close the earlier pages first
  for (const old of pages.splice(0)) await old.close().catch(() => {});
  const page = await chrome!.newPage(size, { mobile: !!opts.mobile });
  pages.push(page);
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?view=content${opts.demo ? "&demo" : ""}`);
  await page.waitFor(button("Instagram"), "Content's side panel", 30_000);
  await page.click(button("Instagram"), "Instagram");
  await page.waitFor(title ? card(title) : `document.querySelector(".ig-card")`, "the post's card");
  await page.click(title ? card(title) : `document.querySelector(".ig-card")`, "the post's card");
  await page.waitFor(`document.querySelector(".igp-phone")`, "the preview", 20_000);
  return page;
}
/** Nothing in the preview names or shows Instagram's own mark (no logo, no word mark). */
const noLogo = `(() => { const ph = document.querySelector(".igp-phone"); if (!ph) return "no preview";
  if ([...ph.querySelectorAll("img")].some((i) => /instagram/i.test(i.src + i.alt))) return "an Instagram picture";
  if (/instagram/i.test(ph.textContent)) return "the word Instagram"; return "none"; })()`;

test("a Reel: 9:16 video, muted with tap for sound, handle, caption with more, rail and bar; grid and Reels tab tiles", { skip: SKIP }, async () => {
  const page = await openPost("Day one reel");
  // the handle comes from the account's profile, read beside the post: wait for it rather than race it
  await page.waitFor(`document.querySelector("[data-testid=igp-reel]")?.textContent.includes("samplebrand")`, "the account's handle");
  const reel = await page.eval<any>(`(() => { const r = document.querySelector("[data-testid=igp-reel]"); const v = r?.querySelector("video"); const b = r?.getBoundingClientRect();
    return r && { ratio: b.height / b.width, muted: v?.muted, src: !!v?.getAttribute("src"), text: r.textContent, sound: r.querySelector(".igp-sound")?.getAttribute("aria-label"),
      rail: r.querySelectorAll(".igp-rail svg").length, more: !!r.querySelector(".igp-more") }; })()`);
  assert.ok(reel, "the Reel screen");
  assert.ok(reel.ratio > 1.7 && reel.ratio < 2.3, `a phone screen around 9:16: ${reel.ratio}`);
  assert.equal(reel.muted, true, "it starts muted");
  assert.ok(reel.src, "the Reel's own video");
  assert.equal(reel.sound, "Turn the sound on");
  assert.ok(reel.text.includes("samplebrand"), "the handle");
  assert.ok(reel.more, "a long caption is cut with more");
  assert.ok(!reel.text.includes("rest of it"), "only the start of the caption shows");
  assert.ok(reel.rail >= 4, `the right rail's buttons: ${reel.rail}`);
  assert.equal(await page.eval(noLogo), "none");
  await page.click(`document.querySelector("[data-testid=igp-reel] .igp-sound")`, "the sound button");
  await page.waitValue(`document.querySelector("[data-testid=igp-reel] video")?.muted`, false, "sound on after a tap");
  assert.ok((await page.eval<string>(`document.body.textContent`)).includes("Which job would you hand off first?"), "the first comment shows under it");

  await page.click(button("Profile grid"), "Profile grid");
  await page.waitFor(`document.querySelector("[data-testid=igp-grid]")`, "the profile grid");
  assert.ok(await page.eval(`!!document.querySelector("[data-testid=igp-grid]") && document.querySelector("[data-testid=igp-grid]").textContent.includes("This post")`), "this post is marked on the grid");
  assert.equal(await page.eval(noLogo), "none");
  await page.click(button("Reels tab"), "Reels tab");
  await page.waitFor(`document.querySelector("[data-testid=igp-reels-tab]")`, "the Reels tab");
  assert.equal(await page.eval(noLogo), "none");
  assert.deepEqual(page.errors, [], "no error in the page");
});

test("a Reel's cover is a frame of its own video, picked on the slider and saved", { skip: SKIP }, async () => {
  const page = await openPost("Day one reel");
  await page.click(button("Pick the cover from the video"), "Pick the cover from the video");
  await page.waitFor(`document.querySelector("input[aria-label='Cover frame']")`, "the cover slider");
  // until the video's length is read the slider ends at 1 s, and a frame past its end is cut back to it: on a busy
  // machine (Mira, 2026-12-05) the length came after the pick and the cover was saved at 0:01
  await page.waitFor(`Number(document.querySelector("input[aria-label='Cover frame']")?.max) >= 2500`, "the video's length on the slider", 20_000);
  await page.eval(`(() => { const r = document.querySelector("input[aria-label='Cover frame']");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(r, "2500");
    r.dispatchEvent(new Event("input", { bubbles: true })); r.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true })); })()`);
  let ms: unknown = null;
  for (let i = 0; i < 50 && ms !== 2500; i++) { ms = (await api.get(`/os/api/ig/${ids.reel}`)).data.post?.coverMs; if (ms !== 2500) await new Promise((r) => setTimeout(r, 100)); }
  assert.equal(ms, 2500, "the frame at 0:02.5 is saved as the cover");
});

test("a carousel is a feed card with its counter; no Post box while the switch is off", { skip: SKIP }, async () => {
  const page = await openPost("Crew carousel");
  await page.waitFor(`document.querySelector("[data-testid=igp-feed]")`, "the feed card");
  // B7: the handle comes with the profile, a moment after the card: wait for it rather than read it at once
  await page.waitFor(`document.querySelector("[data-testid=igp-feed]").textContent.includes("samplebrand")`, "the handle on the feed card");
  const feed = await page.eval<string>(`document.querySelector("[data-testid=igp-feed]").textContent`);
  assert.match(feed, /1\/3/, "the counter");
  assert.match(feed, /samplebrand/);
  assert.equal(await page.eval(noLogo), "none");
  assert.equal(await page.eval(`!!document.querySelector("[data-testid=ig-post-box]")`), false, "Post to Instagram isn't on this OS");
});

// A carousel's title on an upright iPad (Neon's iPad review, pass 2): the title box shared its row with the status and the
// format switch and cut the typed title ("…THAT LAS"). Narrow, the title takes a row of its own; a desktop keeps one row.
test("a post's title shows whole on an upright iPad (its own row), and shares its row with the status on a desktop", { skip: SKIP }, async () => {
  const TITLE = "Three rules for a shed that lasts";
  assert.equal((await api.put(`/os/api/ig/${ids.car}`, { title: TITLE })).status, 200);
  try {
    const head = `(() => { const t = document.querySelector(".ig-post .page-title .ig-title"), st = document.querySelector(".ig-head .ig-status");
      return { cut: t.scrollWidth > t.clientWidth + 1, value: t.value, shown: t.clientWidth, needs: t.scrollWidth, sameRow: Math.abs(t.getBoundingClientRect().top - st.getBoundingClientRect().top) < 12 }; })()`;
    for (const size of [{ width: 1032, height: 1376 }, { width: 820, height: 1180 }]) {
      const page = await openPost(TITLE, size, { mobile: true });
      await page.settle();
      const h = await page.eval<{ cut: boolean; value: string; shown: number; needs: number; sameRow: boolean }>(head);
      assert.equal(h.value, TITLE);
      assert.equal(h.cut, false, `${size.width}: the title is cut (${h.shown} of ${h.needs}px)`);
      assert.equal(h.sameRow, false, `${size.width}: the title on a row of its own, not beside the status`);
    }
    const desk = await openPost(TITLE, { width: 1440, height: 1000 });
    await desk.settle();
    const h = await desk.eval<{ cut: boolean; sameRow: boolean }>(head);
    assert.equal(h.cut, false, "desktop: the title whole");
    assert.equal(h.sameRow, true, "desktop: the status beside the title, as before");
  } finally { assert.equal((await api.put(`/os/api/ig/${ids.car}`, { title: "Crew carousel" })).status, 200); }
});

test("it fits a phone's width with nothing pushed sideways", { skip: SKIP }, async () => {
  const page = await openPost("Day one reel", { width: 390, height: 844 }, { mobile: true });
  const fit = await page.eval<any>(`(() => { const ph = document.querySelector(".igp-phone").getBoundingClientRect();
    return { page: document.documentElement.scrollWidth, win: window.innerWidth, left: ph.left, right: ph.right }; })()`);
  assert.ok(fit.page <= fit.win, `the page doesn't slide sideways: ${fit.page} > ${fit.win}`);
  assert.ok(fit.left >= 0 && fit.right <= fit.win, `the preview is on screen: ${fit.left}–${fit.right} of ${fit.win}`);
});

test("at 760px with a mouse, all three preview tabs and both cover choices are at least 36px tall", { skip: SKIP }, async () => {
  const page = await openPost("Phone reel", { width: 760, height: 844 });
  assert.ok(await page.eval('innerWidth === 760 && matchMedia("(pointer: fine)").matches'), "a narrow mouse window");
  await page.click(button("Profile grid"));
  await page.waitFor('document.querySelector(".igp-cover-h .seg")', "the cover choices");
  const heights = await page.eval<number[]>(`[...document.querySelectorAll(".igp-tabs > button, .igp-cover-h .seg > button")].map(b => b.getBoundingClientRect().height)`);
  assert.equal(heights.length, 5);
  assert.ok(heights.every(h => h >= 36), `tabs and cover choices at least 36px: ${heights}`);
});

test("C1: on a phone, the preview comes first, then the files (label on its own row, wrapping), then the caption; nothing slides sideways", { skip: SKIP }, async () => {
  const page = await openPost("Phone reel", { width: 390, height: 844 }, { mobile: true });
  await page.waitFor(`document.querySelectorAll(".ig-unused-grid button").length > 0`, "the unused file");
  const lay = await page.eval<any>(`(() => { const top = (s) => document.querySelector(s)?.getBoundingClientRect().top ?? null;
    const label = document.querySelector(".ig-panels-h").getBoundingClientRect(), thumbs = [...document.querySelectorAll(".ig-thumb")].map((t) => t.getBoundingClientRect());
    const wide = [...document.querySelectorAll(".ig-post *")].filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && (b.right > innerWidth + 1 || b.left < -1); }).map((e) => e.className).slice(0, 5);
    return { page: document.documentElement.scrollWidth, win: innerWidth, preview: top(".igp-phone"), panels: top(".ig-panels"), side: top(".ig-side"),
      labelBottom: label.bottom, thumbTop: Math.min(...thumbs.map((t) => t.top)), wide }; })()`);
  assert.ok(lay.page <= lay.win, `no sideways scroll at 390: ${lay.page} > ${lay.win}`);
  assert.deepEqual(lay.wide, [], "nothing on the post's page runs past the screen");
  assert.ok(lay.preview < lay.panels && lay.panels < lay.side, `preview, then the files, then the caption: ${JSON.stringify(lay)}`);
  assert.ok(lay.thumbTop >= lay.labelBottom - 1, "the label sits on its own row above the files");
  // C2: the preview tabs are a comfortable tap
  const taps = await page.eval<number[]>(`[...document.querySelectorAll(".igp-tabs > button")].map((b) => b.getBoundingClientRect().height)`);
  assert.equal(taps.length, 3);
  assert.ok(taps.every((h) => h >= 36), `tabs at least 36 px: ${taps}`);
  // C3: no file path on a Reel's video, and its remove button says what it removes
  assert.equal(await page.eval(`document.querySelector(".ig-post").textContent.includes("01-source")`), false, "no file path on the page");
  assert.equal(await page.eval(`document.querySelector(".ig-panels .ig-remove")?.textContent.trim()`), "Remove video");
  // C6: "… more" stays on the caption's first line at phone width
  const more = await page.eval<any>(`(() => { const c = document.querySelector("[data-testid=igp-reel] .igp-cap"), m = c.querySelector(".igp-more"); const r = c.getClientRects()[0], mr = m.getClientRects();
    return { capTop: c.getBoundingClientRect().top, moreTop: mr[mr.length - 1].top, lines: Math.round(c.getBoundingClientRect().height / parseFloat(getComputedStyle(c).lineHeight || "17")) }; })()`);
  assert.ok(more.moreTop - more.capTop < 8, `"more" on the first line: ${JSON.stringify(more)}`);
  assert.deepEqual(page.errors, [], "no error in the page");
});

test("C6, C8: the tab bar is Home, Reels, Messages, Search, Profile; the rail sits low; the profile's words run under its picture", { skip: SKIP }, async () => {
  const page = await openPost("Day one reel");
  assert.deepEqual(await page.eval(`[...document.querySelectorAll("[data-testid=igp-nav] [data-tab]")].map((x) => x.dataset.tab)`), ["home", "reels", "messages", "search", "profile"]);
  const rail = await page.eval<any>(`(() => { const r = document.querySelector("[data-testid=igp-reel] .igp-reel").getBoundingClientRect(), a = document.querySelector(".igp-audio").getBoundingClientRect(); return { gap: r.bottom - a.bottom }; })()`);
  assert.ok(rail.gap >= 8 && rail.gap <= 20, `the audio square ~14 px off the bottom: ${rail.gap}`);
  await page.click(button("Profile grid"), "Profile grid");
  await page.waitFor(`document.querySelector("[data-testid=igp-grid]")`, "the profile grid");
  const prof = await page.eval<any>(`(() => { const g = document.querySelector("[data-testid=igp-grid]"), av = g.querySelector(".igp-prof .igp-av").getBoundingClientRect(), t = g.querySelector(".igp-prof-t").getBoundingClientRect(), ph = g.getBoundingClientRect(), on = g.querySelector(".igp-ptabs > .on").getBoundingClientRect();
    return { below: t.top >= av.bottom - 1, wide: t.width / ph.width, tab: on.width / ph.width }; })()`);
  assert.ok(prof.below, "name and bio under the picture");
  assert.ok(prof.wide > 0.85, `across the width: ${prof.wide}`);
  assert.ok(Math.abs(prof.tab - 1 / 3) < 0.03, `the open tab's line spans its third: ${prof.tab}`);
});

test("B1: a Reel's chosen frame is its cover on the profile grid, the Feed grid and its card; the export's cover.jpg is that frame", { skip: SKIP }, async () => {
  const page = await openPost("Day one reel");
  await page.click(button("Profile grid"), "Profile grid");
  await page.waitFor(`[...document.querySelectorAll("[data-testid=igp-grid] img")].some((i) => i.src.includes(${q(ids.old)}) && i.src.includes("t=2500"))`, "the older Reel's frame at 2.5 s on the profile grid");
  // its card in the list, and its tile on the Feed grid
  const list = await chrome!.newPage({ width: 1440, height: 1000 });
  pages.push(list);
  await list.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await list.goto(`${box.base}/?view=content`);
  await list.waitFor(button("Instagram"), "Content's side panel", 30_000);
  await list.click(button("Instagram"), "Instagram");
  await list.waitFor(`${card("Old reel up")}?.querySelector("img")?.src.includes("t=2500")`, "the card shows the frame");
  await list.click(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Feed grid")`, "Feed grid");
  await list.waitFor(`document.querySelector("img[data-cover-ms='2500']")`, "the Feed grid tile shows the frame");
  // the server draws that frame, not the opening second
  const at = async (t: number) => Buffer.from(await (await fetch(`${box.base}/os/api/ig/${ids.old}/thumb?rel=${encodeURIComponent((await api.get(`/os/api/ig/${ids.old}`)).data.post.panels[0].file)}&w=120&t=${t}`, { headers: { cookie: `bwos=${TOKEN}` } })).arrayBuffer());
  assert.notDeepEqual(await at(2500), await at(0), "a different moment, a different picture");
  // the export: cover.jpg is the frame, at the Reel's size
  const ex = await api.post(`/os/api/ig/${ids.old}/export`);
  assert.equal(ex.status, 200, JSON.stringify(ex.data));
  assert.ok(ex.data.files.includes("cover.jpg"), JSON.stringify(ex.data.files));
  const cover = (await api.get(`/os/api/ig/${ids.old}`)).data.exports?.find?.((e: any) => e.name === "cover.jpg");
  assert.ok(cover, "cover.jpg is in the export");
  // B8: which frame: cover.jpg is nearest the video's frame at 2.5 s, not the opening, a later one or the cover picture
  const jpg = Buffer.from(await (await fetch(`${box.base}/os/api/ig/${ids.old}/file?rel=${encodeURIComponent(cover.rel)}`, { headers: { cookie: `bwos=${TOKEN}` } })).arrayBuffer());
  const { default: sharp } = await import("sharp");
  const meta = await sharp(jpg).metadata();
  assert.deepEqual([meta.width, meta.height], [1080, 1920], "at the Reel's size");
  const raw = (b: Buffer) => sharp(b).resize(108, 192, { fit: "cover" }).removeAlpha().raw().toBuffer();
  const mine = await raw(jpg);
  const frameAt = (ms: number) => execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-ss", (ms / 1000).toFixed(3), "-i", join(box.dir, "reel.mp4"), "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-"]);
  const diff = async (b: Buffer) => { const o = await raw(b); let d = 0; for (let i = 0; i < o.length; i++) d += Math.abs(o[i] - mine[i]); return d / o.length; };
  const d = { at: await diff(frameAt(2500)), open: await diff(frameAt(0)), late: await diff(frameAt(4500)), picture: await diff(readFileSync(join(box.dir, "cover.png"))) };
  assert.ok(d.at < 4 && d.at < d.open / 2 && d.at < d.late / 2 && d.at < d.picture / 2, `the frame at 2.5 s: ${JSON.stringify(d)}`);
});

test("B2: the profile preview of a post that's already up keeps its place among the others and its pin", { skip: SKIP }, async () => {
  const order = async () => {
    const page = await openPost("Old reel up");
    await page.click(button("Profile grid"), "Profile grid");
    await page.waitFor(`document.querySelectorAll("[data-testid=igp-grid] .igp-tile").length >= 3`, "the tiles");
    return page.eval<any>(`(() => { const ts = [...document.querySelectorAll("[data-testid=igp-grid] .igp-tile")]; const i = ts.findIndex((t) => t.classList.contains("mine")); return { mine: i, pin: !!ts[i]?.querySelector(".igp-pin"), n: ts.length }; })()`);
  };
  const before = await order();
  assert.equal(before.mine, 2, `oldest of the three, so third, not moved to the front: ${JSON.stringify(before)}`);
  const grid = (await api.get("/os/api/ig/grid?root=ig-bw")).data.posts.map((p: any) => p.id);
  assert.equal((await api.put("/os/api/ig/grid", { rootId: "ig-bw", order: grid, pinned: [ids.old] })).status, 200);
  const pinned = await order();
  assert.equal(pinned.mine, 0, "pinned, it's first");
  assert.equal(pinned.pin, true, "and keeps its pin");
  // B2: two pins, this one second: it stays second, in place, never moved ahead of the other pin
  assert.equal((await api.put("/os/api/ig/grid", { rootId: "ig-bw", order: grid, pinned: [ids["Second up"], ids.old] })).status, 200);
  const two = await order();
  assert.equal(two.mine, 1, `second of the two pins: ${JSON.stringify(two)}`);
  assert.equal(two.pin, true);
  await api.put("/os/api/ig/grid", { rootId: "ig-bw", order: grid, pinned: [] });
});

test("B3, C10: the caption stops at 2,200 characters and says so; the status menu is as wide as its words", { skip: SKIP }, async () => {
  const page = await openPost("Phone reel");
  await page.fill(`document.querySelector(".ig-side textarea")`, "x".repeat(2300), "the caption");
  assert.equal(await page.eval(`document.querySelector(".ig-side textarea").value.length`), 2200, "no more than Instagram takes");
  assert.match(await page.eval<string>(`document.querySelector("[data-testid=ig-caption-count]").textContent`), /^2,200 of 2,200\. That's Instagram's limit\.$/);
  assert.ok(await page.eval<number>(`document.querySelector(".ig-head > .ig-status").getBoundingClientRect().width`) < 200, "the status menu sizes to its content");
  await page.fill(`document.querySelector(".ig-side textarea")`, CAPTION, "the caption back");
});

test("demo mode shows a sample post in the same preview", { skip: SKIP }, async () => {
  const page = await openPost("", { width: 1440, height: 1000 }, { demo: true });
  assert.equal(await page.eval(noLogo), "none");
  assert.ok(await page.eval(`!!document.querySelector("[data-testid=igp-reel], [data-testid=igp-feed]")`), "a Reel or feed card");
});
