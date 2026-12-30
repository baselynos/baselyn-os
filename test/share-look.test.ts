// The share page's look (server/project-share.ts, server/share-brand.ts, server/share-previews.ts): the sharing OS's
// brand, file cards with previews made in the background, and everything the page loads served under the link itself,
// checked like the link's files (alive, not expired or replaced, only what it shares). No script anywhere.
import assert from "node:assert/strict";
import { execFileSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import sharp from "sharp";
import { client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import * as S from "../server/skin.ts";

const OWNER = "/os/api/projects/alpha";
const servers: ChildProcess[] = [];
const boxes: Box[] = [];
const hasFfmpeg = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();

/** A sandbox with one project, Alpha, sharing a picture, a video, a PDF and a note; Docs holds a picture it doesn't share. */
async function osWith(change: (cfg: any, dir: string) => void = () => {}) {
  const box = await sandbox();
  boxes.push(box);
  const alpha = join(box.dir, "Projects", "Alpha");
  for (const f of ["Shared", "Chats", "Docs"]) mkdirSync(join(alpha, f), { recursive: true });
  writeFileSync(join(alpha, "project.json"), JSON.stringify({ name: "Corner Bakery Refresh", notes: "Signage and the spring menu." }));
  const picture = await sharp({ create: { width: 1600, height: 1000, channels: 3, background: "#d0a040" } }).png().toBuffer();
  writeFileSync(join(alpha, "Shared", "flyer.png"), picture);
  writeFileSync(join(alpha, "Docs", "private.png"), picture);
  writeFileSync(join(alpha, "Chats", "private.png"), picture);
  writeFileSync(join(alpha, "Shared", "spec.pdf"), "%PDF-1.4 test");
  writeFileSync(join(alpha, "Shared", "notes.txt"), "plain words");
  symlinkSync(join(alpha, "Docs", "private.png"), join(alpha, "Shared", "alias.png"));
  if (hasFfmpeg) {
    execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc=duration=3:size=320x240:rate=10", "-pix_fmt", "yuv420p", join(alpha, "Shared", "walkthrough.mp4")]);
  }
  configure(box, (c) => { c.projects = { roots: [{ path: join(box.dir, "Projects"), kind: "client" }] }; change(c, box.dir); });
  const srv = await start(box);
  servers.push(srv);
  const owner = client(box);
  const share = (await owner.put(OWNER + "/share", { enabled: true, showFiles: true, showTasks: true, showChecks: true, showLinks: true })).data;
  return { box, owner, path: "/share/p/" + share.token, token: share.token as string };
}
const get = async (box: Box, path: string) => {
  const res = await fetch(box.base + path, { redirect: "manual" });
  return { status: res.status, headers: res.headers, body: Buffer.from(await res.arrayBuffer()) };
};
const text = async (box: Box, path: string) => { const r = await get(box, path); return { ...r, html: r.body.toString("utf8") }; };
async function until(box: Box, path: string, ms = 20_000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 150))) {
    const r = await get(box, path);
    if (r.status === 200) return r;
  }
  throw new Error(`never made: ${path}`);
}
/** No script, no inline style attribute, and a policy whose one hash is this page's one <style>. */
function wellMade(html: string, policy: string, view = false) {
  assert.ok(!/<script/i.test(html), "no script");
  assert.ok(!/\sstyle=/i.test(html), "no inline style attribute");
  assert.ok(!/\son[a-z]+=/i.test(html), "no event handler");
  const styles = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)];
  assert.equal(styles.length, 1);
  const hash = `'sha256-${createHash("sha256").update(styles[0][1]).digest("base64")}'`;
  assert.equal(policy, view
    ? `default-src 'none'; style-src ${hash}; img-src 'self'; font-src 'self'; media-src 'self'; frame-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`
    : `default-src 'none'; style-src ${hash}; img-src 'self'; font-src 'self'; media-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`);
}

let bw: Awaited<ReturnType<typeof osWith>>;
before(async () => { bw = await osWith(); });
after(async () => {
  for (const s of servers) await stop(s);
  for (const b of boxes) rmSync(b.dir, { recursive: true, force: true });
});

test("the page shows plain cards before any preview is made, then the previews, and loads only from its own link", async () => {
  const first = await text(bw.box, bw.path);
  assert.equal(first.status, 200);
  wellMade(first.html, first.headers.get("content-security-policy")!);
  // nothing made yet: an icon card for the picture, the PDF's spec card, no <img> on the page
  assert.ok(!first.html.includes("<img"), "no previews yet");
  assert.match(first.html, /<article class="deliverable"><a class="deliv-stage plain" href="[^"]+\/view\/flyer\.png" aria-label="View flyer\.png"><svg class="glyph"/);
  // a friendly title, the exact name under it, and the size once
  assert.match(first.html, /<h3 class="deliv-title">Flyer<\/h3><p class="file-exact">flyer\.png<\/p>\s*<div class="deliv-foot"><span class="meta-mono">[\d.]+ KB<\/span>/);
  assert.ok(!/Image · [\d.]+ KB/.test(first.html), "the size isn't said twice");
  assert.match(first.html, /class="deliv-stage doc-mat"[\s\S]*?<span class="doc-preview-name">Spec<\/span>/);
  // a file with nothing to show is a compact row under the cards, not an empty picture box
  assert.match(first.html, /<ul class="files"><li><span class="badge">File<\/span><span class="file-row-name"><span>Notes<\/span><span class="file-exact">notes\.txt<\/span><\/span>/);
  assert.ok(first.html.indexOf('class="gallery-grid"') < first.html.indexOf('<ul class="files">'));
  assert.ok(!/deliv-stage plain"><svg class="glyph"[^]*?notes\.txt/.test(first.html.slice(0, first.html.indexOf('<ul class="files">'))));
  assert.ok(!first.html.includes("alias.png") && !first.html.includes("private.png"));
  // the order the owner picked: brand bar, title and note, jump chips, files, access and tasks, then the rest
  const at = (s: string) => first.html.indexOf(s);
  assert.ok(at('class="topbar"') < at("<h1>") && at("<h1>") < at('class="pill-nav"') && at('class="pill-nav"') < at('id="files"')
    && at('id="files"') < at('id="tasks"') && at('id="files"') < at('id="links"'));

  // the page asked for the previews; they come under the link, only for what it shares
  const flyer = await until(bw.box, bw.path + "/preview/flyer.png");
  assert.equal(flyer.headers.get("content-type"), "image/webp");
  assert.equal(flyer.headers.get("content-security-policy"), "sandbox; default-src 'none'");
  assert.equal(flyer.headers.get("x-content-type-options"), "nosniff");
  const meta = await sharp(flyer.body).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height], ["webp", 800, 500]);
  const later = await text(bw.box, bw.path);
  assert.match(later.html, new RegExp(`<a class="deliv-stage mat" href="[^"]+/view/flyer\\.png" aria-label="View flyer\\.png"><img src="${bw.path}/preview/flyer\\.png\\?v=[a-f0-9]{12}" alt="">`));
  for (const src of later.html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    if (src[1].startsWith("#") || src[1].startsWith("https://")) continue;
    assert.ok(src[1].startsWith(bw.path + "/"), `loads from its own link: ${src[1]}`);
  }
  for (const url of later.html.matchAll(/url\('([^']+)'\)/g)) assert.ok(url[1].startsWith(bw.path + "/fonts/"), url[1]);
});

test("a video gets a still and its length; its view page keeps the player under the view policy", { skip: !hasFfmpeg && "no ffmpeg here" }, async () => {
  await text(bw.box, bw.path); // asks for it
  const still = await until(bw.box, bw.path + "/preview/walkthrough.mp4");
  assert.equal((await sharp(still.body).metadata()).width, 320);
  const page = await text(bw.box, bw.path);
  assert.match(page.html, /<a class="deliv-stage dark" href="[^"]+\/view\/walkthrough\.mp4" aria-label="Watch walkthrough\.mp4"><img src="[^"]+\/preview\/walkthrough\.mp4\?v=[a-f0-9]{12}" alt=""><span class="corner-chip">Video · 0:03<\/span><span class="play-badge">/);
  const view = await text(bw.box, bw.path + "/view/walkthrough.mp4");
  assert.equal(view.status, 200);
  wellMade(view.html, view.headers.get("content-security-policy")!, true);
  // the card's still is the player's first frame; the header fits one row; the footer names the brand and the owner
  assert.match(view.html, /<video controls preload="metadata" playsinline poster="[^"]+\/preview\/walkthrough\.mp4\?v=[a-f0-9]{12}" src="[^"]+\/raw\/walkthrough\.mp4"><\/video>/);
  assert.match(view.html, /Video · [\d.]+ KB · 0:03/);
  assert.match(view.html, /<a class="who-pill back" href="[^"]+#files">&larr; Project<\/a>/);
  assert.match(view.html, /<h1 class="file-name">Walkthrough<\/h1><p class="file-exact">walkthrough\.mp4<\/p>/);
  assert.match(view.html, /<span>Shared by Bruce Works<\/span><span>Questions\? Ask Bruce\.<\/span>/);
  assert.ok(!view.html.includes("A file shared with you"));
});

test("previews, faces and the logo are refused for anything the link doesn't share, and once the link ends", async () => {
  const { box, path } = bw;
  for (const p of ["/preview/notes.txt", "/preview/spec.pdf", "/preview/alias.png", "/preview/Docs%2Fprivate.png", "/preview/Chats%2Fprivate.png",
    "/preview/..%2FDocs%2Fprivate.png", "/preview/%2E%2E%2FChats%2Fprivate.png", "/preview/.hidden.png", "/fonts/nope.woff2", "/fonts/..%2Fx.woff2",
    "/brand/logo", "/brand/logo-dark", "/preview/missing.png"]) {
    const r = await get(box, path + p);
    assert.ok(r.status === 404 || r.status === 400, `${p}: ${r.status}`);
    assert.notEqual(r.headers.get("content-type"), "image/webp", p);
  }
  // a font the brand uses is served, from the link, as a font
  const font = await get(box, path + "/fonts/body-400.woff2");
  assert.equal(font.status, 200);
  assert.equal(font.headers.get("content-type"), "font/woff2");
  assert.equal(font.body.subarray(0, 4).toString("latin1"), "wOF2");
  assert.equal((await get(box, "/share/p/" + "0".repeat(32) + "/fonts/body-400.woff2")).status, 404);
  assert.equal((await get(box, "/share/p/" + "0".repeat(32) + "/preview/flyer.png")).status, 404);
  for (const method of ["POST", "PUT", "DELETE"]) assert.equal((await fetch(box.base + path + "/fonts/body-400.woff2", { method })).status, 405, method);
  // files off: no previews at all
  await bw.owner.put(OWNER + "/share", { enabled: true, showFiles: false });
  assert.equal((await get(box, path + "/preview/flyer.png")).status, 404);
  await bw.owner.put(OWNER + "/share", { enabled: true, showFiles: true });
  assert.equal((await get(box, path + "/preview/flyer.png")).status, 200);
  // expired
  const file = join(box.dir, "data", "project-collab.json"), store = JSON.parse(readFileSync(file, "utf8"));
  store.scopes.find((s: any) => s.share?.token === bw.token).share.expiresAt = new Date(Date.now() - 1_000).toISOString();
  writeFileSync(file, JSON.stringify(store));
  for (const p of ["/preview/flyer.png", "/fonts/body-400.woff2", "/brand/logo"]) assert.equal((await get(box, path + p)).status, 410, p);
  const gone = await text(box, path);
  assert.equal(gone.status, 410);
  wellMade(gone.html, gone.headers.get("content-security-policy")!);
  store.scopes.find((s: any) => s.share?.token === bw.token).share.expiresAt = null;
  writeFileSync(file, JSON.stringify(store));
  assert.equal((await get(box, path + "/preview/flyer.png")).status, 200);
  // replaced: the old link's assets are gone with it
  const fresh = (await bw.owner.put(OWNER + "/share", { enabled: true, rotate: true })).data;
  for (const p of ["/preview/flyer.png", "/fonts/body-400.woff2"]) assert.equal((await get(box, path + p)).status, 410, p);
  bw.path = "/share/p/" + fresh.token;
  bw.token = fresh.token;
  assert.equal((await until(box, bw.path + "/preview/flyer.png")).status, 200);
});

test("Bruce's own OS with no skin wears Bruce Works: the mark drawn inline, Field Manual colours and faces", async () => {
  const page = await text(bw.box, bw.path);
  assert.match(page.html, /<span class="brand-name">Bruce Works<\/span>/);
  assert.match(page.html, /<span class="brand-mark"><svg aria-hidden="true" focusable="false" xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 335 287">/);
  assert.ok(page.html.includes("--accent:#feb019") && page.html.includes("--page-bg:#e8e4da") && page.html.includes("--radius:0px"));
  assert.ok(page.html.includes("--link:#15181c"), "no yellow text on Bone");
  assert.ok(page.html.includes(`url('${bw.path}/fonts/display-800.woff2')`));
  // signed out on a link with a PIN: the sign-in card is open, with the PIN form
  await bw.owner.put(OWNER + "/share", { enabled: true, collaboratorEnabled: true, pin: "harbor-4821" });
  const gate = await text(bw.box, bw.path);
  wellMade(gate.html, gate.headers.get("content-security-policy")!);
  assert.match(gate.html, /<a class="who-pill cta" href="#access">Sign in with PIN &darr;<\/a>/);
  assert.match(gate.html, /<section class="access-card signin pin-open" id="access" aria-label="Collaborator Sign-In">[\s\S]*?<form method="post" action="[^"]+\/sign-in#access">[\s\S]*?name="pin" type="password"/);
  // a wrong PIN says so beside the PIN form, not at the top of the page
  const wrong = await fetch(bw.box.base + bw.path + "/sign-in", {
    method: "POST", redirect: "manual", body: new URLSearchParams({ name: "Dana", pin: "wrong-pin-1" }).toString(),
    headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" },
  });
  assert.equal(wrong.status, 401);
  const wrongHtml = await wrong.text();
  assert.match(wrongHtml, /<section class="access-card signin pin-open" id="access"[^>]*>[\s\S]*?<p class="pin-error" role="alert">That PIN didn’t match\. Check it with the project owner\.<\/p><form/);
  assert.ok(!wrongHtml.includes('class="flash'), "no message at the top");
  // signed in: the upload strip under the files, and the page still runs nothing
  const res = await fetch(bw.box.base + bw.path + "/sign-in", {
    method: "POST", redirect: "manual", body: new URLSearchParams({ name: "Dana", pin: "harbor-4821" }).toString(),
    headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" },
  });
  assert.equal(res.status, 303);
  const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
  const mine = await fetch(bw.box.base + bw.path, { headers: { cookie } });
  const html = await mine.text();
  wellMade(html, mine.headers.get("content-security-policy")!);
  assert.match(html, /<span class="who-pill">Dana<\/span>/);
  assert.match(html, /<form class="upload-strip" method="post" action="[^"]+\/upload" enctype="multipart\/form-data">/);
  assert.ok(html.indexOf('id="files"') < html.indexOf('class="upload-strip"') && html.indexOf('class="upload-strip"') < html.indexOf('id="access"'));
});

test("a skin's share block sets the page's colours, faces, corners, name and logo; a wrong one keeps the skin from loading", async () => {
  const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>`;
  const skinned = await osWith((c, dir) => {
    const skin = join(dir, "harbor-light");
    mkdirSync(join(skin, "fonts"), { recursive: true });
    writeFileSync(join(skin, "logo.svg"), SVG);
    writeFileSync(join(skin, "logo-dark.svg"), SVG.replace("circle", "rect"));
    writeFileSync(join(skin, "fonts", "harbor.woff2"), Buffer.from("wOF2harbor"));
    writeFileSync(join(skin, "skin.json"), JSON.stringify({
      name: "Harbor Light", logo: "logo.svg", logoDark: "logo-dark.svg", fonts: [{ family: "Harbor Sans", file: "fonts/harbor.woff2", weight: "400 800" }],
      radius: { md: "12px" },
      share: { name: "Harbor Light", light: { accent: "#1f6f8b", accentInk: "#ffffff", page: "#f2f5f7" }, dark: { accent: "#7cc4dd" },
        fonts: { display: "Harbor Sans", body: "Harbor Sans", mono: "mono" }, radius: { control: "6px" }, displayCase: "none", band: "solid" },
    }));
    c.skin = skin;
    c.instance = { product: "Harbor Light OS", owner: "Robin", brand: "Harbor Light" };
  });
  const page = await text(skinned.box, skinned.path);
  wellMade(page.html, page.headers.get("content-security-policy")!);
  assert.match(page.html, /<span class="brand-name">Harbor Light<\/span>/);
  assert.ok(page.html.includes("--accent:#1f6f8b") && page.html.includes("--page-bg:#f2f5f7") && page.html.includes("--accent:#7cc4dd"));
  assert.ok(page.html.includes("--radius:12px") && page.html.includes("--radius-sm:6px") && page.html.includes("--display-case:none"));
  assert.ok(page.html.includes("--font-display:'Harbor Sans'") && page.html.includes(`url('${skinned.path}/fonts/skin-0.woff2')`));
  assert.ok(!page.html.includes("Bruce Works") && !page.html.includes("viewBox=\"0 0 335 287\""), "nobody else's brand");
  assert.match(page.html, new RegExp(`<img class="logo-light has-dark" src="${skinned.path}/brand/logo" alt=""><img class="logo-dark" src="${skinned.path}/brand/logo-dark" alt="">`));
  const logo = await get(skinned.box, skinned.path + "/brand/logo");
  assert.equal(logo.status, 200);
  assert.match(logo.headers.get("content-type") ?? "", /^image\/svg\+xml/);
  assert.equal(logo.headers.get("content-security-policy"), "sandbox; default-src 'none'");
  assert.equal((await get(skinned.box, skinned.path + "/fonts/skin-0.woff2")).body.toString(), "wOF2harbor");
  assert.equal((await get(skinned.box, skinned.path + "/fonts/body-400.woff2")).status, 404, "only this brand's own faces");

  // checked strictly: a colour that isn't hex, a family the skin doesn't ship, an unknown colour name
  for (const share of [{ light: { accent: "red; background:url(x)" } }, { fonts: { body: "Nope Sans" } }, { dark: { glow: "#fff" } }, { radius: { card: "calc(1px)" } }, { band: "rainbow" }, { name: "<b>x</b>" }]) {
    const { skin, errors } = S.parseSkin(join(skinned.box.dir, "harbor-light"), { name: "x", share });
    assert.equal(skin, null, JSON.stringify(share));
    assert.ok(errors.some((e) => e.startsWith("share.")), errors.join("; "));
  }
  // the example skin's block is valid
  const ex = join(import.meta.dirname, "..", "skins", "example-soft");
  assert.ok(S.parseSkin(ex, JSON.parse(readFileSync(join(ex, "skin.json"), "utf8"))).skin?.share?.light.accent);
});

test("another person's OS with no skin gets the neutral look: its own name, a letter for a mark, system faces", async () => {
  const plain = await osWith((c) => { c.instance = { product: "Kira OS", owner: "Kira", brand: "Kira" }; });
  const page = await text(plain.box, plain.path);
  wellMade(page.html, page.headers.get("content-security-policy")!);
  assert.match(page.html, /<span class="monogram" aria-hidden="true">K<\/span><div class="brand-meta"><span class="brand-name">Kira<\/span>/);
  assert.ok(!page.html.includes("Bruce Works") && !page.html.includes("@font-face") && page.html.includes("--accent:#2f5bd3"));
  assert.equal((await get(plain.box, plain.path + "/fonts/body-400.woff2")).status, 404);
  const missing = await text(plain.box, "/share/p/" + "0".repeat(32));
  assert.equal(missing.status, 404);
  wellMade(missing.html, missing.headers.get("content-security-policy")!);
  // a link that isn't one, or has ended: a plain page naming no OS, no brand and nobody
  assert.ok(!/Kira|class="(?:brand-name|monogram|topbar|site-footer)/.test(missing.html), "nothing about whose OS it is");
  assert.match(missing.html, /<h1 class="file-name">Project link not found<\/h1>/);
});

test("the owner's static bundle wears the brand with no previews, no faces and no forms", async () => {
  const bundle = (await bw.owner.get(OWNER + "/share-bundle")).data;
  wellMade(bundle.html, bundle.headers["content-security-policy"]);
  assert.ok(!bundle.html.includes("<img") && !bundle.html.includes("@font-face") && !bundle.html.includes("<form"));
  assert.match(bundle.html, /<div class="deliv-stage plain"><svg class="glyph"[\s\S]*?href="\.\/files\/flyer\.png" download>Download/);
});
