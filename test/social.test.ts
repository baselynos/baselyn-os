// Content → X (draft queue), Slides and Instagram, against the real server and a temp "NAS".
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { AGENT_KEY, TOKEN, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { xIntentUrl, xLength, xStatusId } from "../src/lib/x-text.ts";
import { linkFor, linkTime, liveGrid, postedTime, shortcodeOf } from "../src/lib/ig-live.ts";
import { codeAt } from "./ig-codes.ts";
import { demoIgPosts } from "../src/lib/demo-content.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
const png = (w: number, h: number, color = "#FEB019") => sharp({ create: { width: w, height: h, channels: 3, background: color } }).png().toBuffer();
let igBw = "", igAcme = "", lib = "", clients = "";
const DECK = `<!DOCTYPE html><html><head><script src="./deck-stage.js"></script></head><body><x-dc>
<section data-label="Title" data-speaker-notes="COLD OPEN &mdash; say &ldquo;hi&rdquo; &amp; smile" style="background:#15181C;overflow:hidden">
  <h1 style="position:absolute;left:100px;top:290px;color:#E8E4DA">DECK <span style="color:#FEB019">IMPORT</span></h1>
  <div style="position:absolute;right:120px;top:200px;width:480px;height:620px;background:#fff"><img src="assets/bruce-full.png" alt="Bruce" style="height:620px"></div>
  <img src="https://tracker.example/pixel.png"><button onclick="alert(1)">x</button><script>alert(2)</script>
</section>
<section data-label="Proof" data-speaker-notes="Walk it" style="background:#E8E4DA;background-image:url(https://evil.example/bg.png)"><h2 onmouseover="steal()" style="color:#15181C">PROOF</h2><img src="assets/bots/mira.png"></section>
<section data-label="CTA" data-speaker-notes="Subscribe" style="background:#15181C"><h2>NEXT</h2></section>
</x-dc></body></html>`;
before(async () => {
  box = await sandbox();
  // two Instagram brands, to prove one can't reach the other's files
  igBw = join(box.dir, "nas", "instagram", "bruceworks"); igAcme = join(box.dir, "nas", "instagram", "acme");
  mkdirSync(igBw, { recursive: true }); mkdirSync(igAcme, { recursive: true });
  const cfgPath = join(box.dir, "config.json"), cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
  cfg.content.roots.push({ id: "ig-bw", name: "Instagram · Bruce Works", path: igBw, platform: "instagram", brand: "bruceworks" });
  cfg.content.roots.push({ id: "ig-acme", name: "Instagram · Acme", path: igAcme, platform: "instagram", brand: "acme", project: "acme-co" });
  // project folders: every project gets its own Instagram account in its own folder, unless a configured brand names it
  clients = join(box.dir, "nas", "clients");
  for (const f of ["Acme Co", "Client Co", "Linked Co", "Elsewhere", "Bruce Works", "Bruceworks", "Swap Co"]) mkdirSync(join(clients, f), { recursive: true });
  symlinkSync(join(clients, "Elsewhere"), join(clients, "Linked Co", "Instagram")); // a link out is never an account's folder
  cfg.projects = { roots: [{ path: clients, kind: "client" }] };
  // a read-only slide library with a class deck shaped like the real ones (Content Studio / brand kit)
  lib = join(box.dir, "nas", "content-studio");
  mkdirSync(join(lib, "Class Deck Inputs - 2026-07-10"), { recursive: true });
  writeFileSync(join(lib, "Class Deck Inputs - 2026-07-10", "Class Deck - Deck Import Test.html"), DECK);
  writeFileSync(join(lib, "hero.png"), await png(1600, 900, "#3A4139"));
  writeFileSync(join(box.dir, "secret.txt"), "not yours");
  cfg.content.slideLibrary = [{ name: "Content Studio", path: lib }];
  writeFileSync(cfgPath, JSON.stringify(cfg));
  srv = await start(box); api = client(box);
});
after(async () => { if (srv) await stop(srv); });
const agent = (path: string, init: RequestInit = {}) =>
  fetch(box.base + path, { ...init, headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json", ...(init.headers ?? {}) } })
    .then(async (r) => ({ status: r.status, data: await r.json().catch(() => null) }));

test("X counting follows X's rules: links are 23, emoji weigh 2", () => {
  assert.equal(xLength("hello"), 5);
  assert.equal(xLength("see https://example.com/a/very/long/path/that/is/way/more/than/twenty/three"), 4 + 23);
  assert.equal(xLength("ok 👍"), 3 + 2);
  assert.equal(xLength("👨‍👩‍👧"), 2, "a ZWJ family is one emoji");
  assert.equal(xStatusId("https://x.com/bruce/status/1234567890"), "1234567890");
  assert.equal(xStatusId("https://twitter.com/bruce/status/1234567890?s=20"), "1234567890");
  assert.equal(xStatusId("https://x.com/bruce"), null);
  const u = new URL(xIntentUrl({ kind: "reply", body: "Good point", targetUrl: "https://x.com/a/status/99999" }));
  assert.equal(u.origin + u.pathname, "https://x.com/intent/post");
  assert.equal(u.searchParams.get("text"), "Good point");
  assert.equal(u.searchParams.get("in_reply_to"), "99999");
  const q = new URL(xIntentUrl({ kind: "quote", body: "This.", targetUrl: "https://x.com/a/status/99999" }));
  assert.equal(q.searchParams.get("text"), "This.\nhttps://x.com/a/status/99999");
  assert.equal(q.searchParams.get("in_reply_to"), null);
});

test("X: Bruce drafts and approves; a reply needs a real post link; batch review; posted with its link", async () => {
  const d = await api.post("/os/api/content/x", { body: "Shipping OP-01 this week." });
  assert.equal(d.status, 200, JSON.stringify(d.data));
  assert.equal(d.data.state, "draft");
  assert.equal(d.data.author, "bruce");
  const noTarget = await api.post("/os/api/content/x", { kind: "reply", body: "Agreed" });
  assert.equal(noTarget.status, 400);
  const notAPost = await api.post("/os/api/content/x", { kind: "reply", body: "Agreed", targetUrl: "https://example.com/x" });
  assert.equal(notAPost.status, 400);
  assert.match(notAPost.data.error, /isn't a link to a post on X/);
  const reply = await api.post("/os/api/content/x", { kind: "reply", body: "Agreed", targetUrl: "https://x.com/someone/status/1800000000000000000" });
  assert.equal(reply.status, 200, JSON.stringify(reply.data));

  const ap = await api.patch(`/os/api/content/x/${d.data.id}`, { state: "approved", day: "2026-10-01" });
  assert.equal(ap.data.state, "approved");
  assert.equal(ap.data.day, "2026-10-01");
  const empty = await api.post("/os/api/content/x", { body: "" });
  assert.equal((await api.patch(`/os/api/content/x/${empty.data.id}`, { state: "approved" })).status, 400, "can't approve an empty post");

  // approving with no day takes the next open one (2026-10-01 is taken now)
  const d2 = await api.post("/os/api/content/x", { body: "Second post" });
  const ap2 = await api.patch(`/os/api/content/x/${d2.data.id}`, { state: "approved" });
  assert.ok(ap2.data.day && ap2.data.day !== "2026-10-01", `got ${ap2.data.day}`);
  // the bulk buttons act on suggestions still waiting: one kept as a draft or planned meanwhile stays as it is, the rest go
  const crew = async (body: string) => (await agent("/os/api/agent/content/x", { method: "POST", body: JSON.stringify({ body }) })).data.id as string;
  const [kept, planned, one, two, yes] = [await crew("Kept"), await crew("Planned"), await crew("One"), await crew("Two"), await crew("Yes")];
  await api.patch(`/os/api/content/x/${kept}`, { state: "draft" });
  await api.patch(`/os/api/content/x/${planned}`, { state: "approved" });
  const stateOf = async (id: string) => (await api.get("/os/api/content/x?dismissed=1")).data.drafts.find((x: any) => x.id === id)?.state;
  const b = await api.post("/os/api/content/x/batch", { ids: [kept, one, planned, two, d.data.id], action: "dismiss" });
  assert.equal(b.data.changed, 2);
  assert.deepEqual(await Promise.all([kept, planned, one, two, d.data.id].map(stateOf)), ["draft", "approved", "dismissed", "dismissed", "approved"]);
  assert.equal((await api.post("/os/api/content/x/batch", { ids: [kept, one, yes], action: "approve" })).data.changed, 1);
  assert.deepEqual(await Promise.all([kept, one, yes].map(stateOf)), ["draft", "dismissed", "approved"]);
  const l = await api.get("/os/api/content/x");
  assert.ok(!l.data.drafts.some((x: any) => x.id === one), "dismissed suggestions leave the queue");
  assert.equal((await api.post("/os/api/content/x/batch", { ids: [one, kept], action: "restore" })).data.changed, 1);
  assert.deepEqual(await Promise.all([one, kept].map(stateOf)), ["suggested", "draft"]);
  for (const id of [kept, planned, one, two, yes]) await api.del(`/os/api/content/x/${id}`);

  const p = await api.patch(`/os/api/content/x/${d.data.id}`, { postedUrl: "https://x.com/bruceworks/status/1900000000000000000" });
  assert.equal(p.data.state, "posted");
  assert.ok(p.data.postedAt);
  assert.equal((await api.patch(`/os/api/content/x/${d.data.id}`, { postedUrl: "not a link" })).status, 400);
});

test("X agent API: agents suggest (never draft, approve or post) and see the queue", async () => {
  const s = await agent("/os/api/agent/content/x", { method: "POST", body: JSON.stringify({ body: "Context beats tools.", why: "from the digest" }) });
  assert.equal(s.status, 200, JSON.stringify(s.data));
  assert.equal(s.data.state, "suggested");
  assert.equal(s.data.author, "mira");
  const forced = await agent("/os/api/agent/content/x", { method: "POST", body: JSON.stringify({ body: "Approve me", state: "approved" }) });
  assert.equal(forced.data.state, "suggested", "an agent can't skip review");
  assert.equal((await agent("/os/api/agent/content/x", { method: "POST", body: JSON.stringify({ body: "  " }) })).status, 400);
  // the owner-only routes refuse the agent key
  assert.equal((await agent(`/os/api/content/x/${s.data.id}`, { method: "PATCH", body: JSON.stringify({ state: "approved" }) })).status, 403);
  const q = await agent("/os/api/agent/content/x");
  assert.ok(q.data.some((x: any) => x.id === s.data.id && x.state === "suggested"));
  const l = await api.get("/os/api/content/x");
  assert.equal(l.data.counts.suggested, 2);
});

const raw = (method: string, path: string, body: Buffer, headers: Record<string, string> = {}) =>
  api.raw(method, path, new Uint8Array(body), headers);

test("Slides: decks are cleaned, PNG export lands in 02-creative/slides/<deck>/ and never writes into a folder it doesn't own", async () => {
  const p = await api.post("/os/api/content", { title: "Deck test", folder: { mode: "create", rootId: "yt" } });
  const pid = p.data.id;
  const d = await api.post(`/os/api/content/${pid}/decks`, { title: "Launch deck", slides: [
    { layout: "title", title: "HELLO ==WORLD==", image: { src: "https://evil.example/x.png" } },
    { layout: "nope" },
    { layout: "cards", items: [{ head: "A", text: "a" }] },
    { layout: "statement", title: "X", notes: "say this" },
  ] });
  assert.equal(d.status, 200, JSON.stringify(d.data));
  assert.equal(d.data.slides.length, 3, "unknown layouts are dropped");
  assert.equal(d.data.slides[0].image, null, "remote images are never allowed on a slide");
  assert.equal((await api.get(`/os/api/content/${pid}`)).data.deletable, false, "a project with slides isn't deleted, only archived");

  // a folder with the deck's name that the deck didn't make is left alone
  const slidesDir = join(box.yt, p.data.folder, "02-creative", "slides");
  mkdirSync(join(slidesDir, "Launch deck"), { recursive: true });
  writeFileSync(join(slidesDir, "Launch deck", "bruce.txt"), "mine");
  assert.equal((await raw("PUT", `/os/api/content/decks/${d.data.id}/png/1`, Buffer.from("not a png"))).status, 400);
  for (let n = 1; n <= 3; n++) {
    const r = await raw("PUT", `/os/api/content/decks/${d.data.id}/png/${n}`, await png(1920, 1080), { "content-type": "image/png" });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.match(r.data.path, /^02-creative\/slides\/Launch deck \(2\)\/0\d\.png$/);
  }
  assert.equal((await raw("PUT", `/os/api/content/decks/${d.data.id}/png/9`, await png(10, 10))).status, 400, "no slide 9");
  const ex = await api.post(`/os/api/content/decks/${d.data.id}/export`);
  assert.equal(ex.data.dir, "02-creative/slides/Launch deck (2)");
  const out = join(slidesDir, "Launch deck (2)");
  assert.deepEqual(readdirSync(out).sort(), [".bwos-deck", "01.png", "02.png", "03.png", "speaker-notes.md"]);
  assert.match(readFileSync(join(out, "speaker-notes.md"), "utf8"), /say this/);
  assert.equal(readFileSync(join(slidesDir, "Launch deck", "bruce.txt"), "utf8"), "mine", "the other folder is untouched");
  // a shorter deck drops its extra PNGs on the next export
  await api.put(`/os/api/content/decks/${d.data.id}`, { slides: d.data.slides.slice(0, 2) });
  await api.post(`/os/api/content/decks/${d.data.id}/export`);
  assert.ok(!existsSync(join(out, "03.png")));
  // agents can propose a deck (the owner sees who made it)
  const a = await agent(`/os/api/agent/content/${pid}/decks`, { method: "POST", body: JSON.stringify({ title: "From Mira", slides: [{ layout: "statement", title: "HI" }] }) });
  assert.equal(a.data.author, "mira");
});

test("Instagram: brand folders stay out of video projects; posts get their own folder, uploads never overwrite, splits and exports are exact", async () => {
  const c = await api.get("/os/api/content");
  assert.ok(!c.data.roots.some((r: any) => r.id.startsWith("ig-")), "video pickers never see Instagram roots");
  const vp = await api.post("/os/api/content", { title: "Not here" });
  assert.equal((await api.post(`/os/api/content/${vp.data.id}/folder`, { mode: "create", rootId: "ig-bw" })).status, 400);

  const p = await api.post("/os/api/ig", { title: "Seamless test", format: "carousel", aspect: "4:5", rootId: "ig-bw" });
  assert.equal(p.status, 200, JSON.stringify(p.data));
  assert.equal(p.data.code, "IG-01");
  const dir = join(igBw, p.data.folder);
  assert.deepEqual(readdirSync(dir).sort(), ["01-source", "02-panels", "03-export", "README.md"]);

  const wide = await png(3000, 1250, "#3A4139");
  const u1 = await raw("POST", `/os/api/ig/${p.data.id}/upload?name=pano.png`, wide);
  assert.equal(u1.status, 200, JSON.stringify(u1.data));
  assert.deepEqual([u1.data.rel, u1.data.w, u1.data.h], ["01-source/pano.png", 3000, 1250]);
  const u2 = await raw("POST", `/os/api/ig/${p.data.id}/upload?name=pano.png`, await png(10, 10));
  assert.equal(u2.data.rel, "01-source/pano (2).png", "a clash gets a new name, never an overwrite");
  assert.equal((await raw("POST", `/os/api/ig/${p.data.id}/upload?name=notes.txt`, Buffer.from("hi"))).status, 400);
  assert.equal((await raw("POST", `/os/api/ig/${p.data.id}/upload?name=../../escape.png`, await png(10, 10))).data.rel, "01-source/escape.png", "names can't climb out");

  const sp = await api.post(`/os/api/ig/${p.data.id}/split`, { rel: "01-source/pano.png", count: 3 });
  assert.equal(sp.data.panels.length, 3);
  for (const x of sp.data.panels) {
    const m = await sharp(join(dir, x.file)).metadata();
    assert.deepEqual([m.width, m.height], [1080, 1350]);
  }

  // panel files must stay inside this post; another brand's art / another post's files are stripped from panels
  assert.equal((await api.put(`/os/api/ig/${p.data.id}`, { panels: [{ kind: "image", file: "../../acme/x.png" }] })).status, 400);
  assert.equal((await api.put(`/os/api/ig/${p.data.id}`, { panels: [{ kind: "image", file: "README.md" }] })).status, 400);
  const other = await api.post("/os/api/ig", { title: "Acme launch", rootId: "ig-acme" });
  const cross = await api.put(`/os/api/ig/${other.data.id}`, { panels: [
    { kind: "slide", slide: { layout: "title", title: "X", image: { src: "/brand/bruce-full.jpg" } } },
    { kind: "slide", slide: { layout: "image", title: "Y", image: { src: `/os/api/ig/${p.data.id}/file?rel=01-source%2Fpano.png` } } },
  ] });
  assert.equal(cross.data.panels[0].slide.image, null, "Bruce Works art never lands in another brand's post");
  assert.equal(cross.data.panels[1].slide.image, null, "and neither does another post's file");
  assert.equal((await api.get(`/os/api/ig/${other.data.id}/file?rel=${encodeURIComponent("../[1] Seamless test/01-source/pano.png")}`)).status, 400);

  // export: numbered JPGs at the exact size, caption.txt; a shorter carousel removes the stale ones
  const own = await api.put(`/os/api/ig/${p.data.id}`, { caption: "Line one #ai #tools", panels: [
    ...sp.data.panels, { kind: "image", file: "01-source/pano (2).png", fit: "contain", bg: "bone" },
  ] });
  assert.equal(own.data.panels.length, 4);
  const ex = await api.post(`/os/api/ig/${p.data.id}/export`);
  assert.equal(ex.status, 200, JSON.stringify(ex.data));
  assert.deepEqual(ex.data.files, ["01.jpg", "02.jpg", "03.jpg", "04.jpg", "caption.txt"]);
  for (const f of ["01.jpg", "04.jpg"]) { const m = await sharp(join(dir, "03-export", f)).metadata(); assert.deepEqual([m.width, m.height, m.format], [1080, 1350, "jpeg"]); }
  assert.equal(readFileSync(join(dir, "03-export", "caption.txt"), "utf8"), "Line one #ai #tools\n");
  await api.put(`/os/api/ig/${p.data.id}`, { panels: own.data.panels.slice(0, 2) });
  await api.post(`/os/api/ig/${p.data.id}/export`);
  assert.deepEqual(readdirSync(join(dir, "03-export")).sort(), ["01.jpg", "02.jpg", "caption.txt"]);
  // a carousel may open on a video: it's copied as-is in its place, the images around it are still exact JPGs
  const clip = Buffer.from("not really a video, but bytes to copy");
  const uv = await raw("POST", `/os/api/ig/${p.data.id}/upload?name=clip.mp4`, clip);
  assert.equal(uv.status, 200, JSON.stringify(uv.data));
  await api.put(`/os/api/ig/${p.data.id}`, { panels: [{ kind: "video", file: uv.data.rel }, own.data.panels[0]] });
  const exv = await api.post(`/os/api/ig/${p.data.id}/export`);
  assert.equal(exv.status, 200, JSON.stringify(exv.data));
  assert.deepEqual(exv.data.files, ["01.mp4", "02.jpg", "caption.txt"]);
  assert.deepEqual(readFileSync(join(dir, "03-export", "01.mp4")), clip);
  assert.deepEqual(readdirSync(join(dir, "03-export")).sort(), ["01.mp4", "02.jpg", "caption.txt"], "the old 01.jpg is gone");
  await api.put(`/os/api/ig/${p.data.id}`, { panels: own.data.panels.slice(0, 2) });
  await api.post(`/os/api/ig/${p.data.id}/export`);
  assert.deepEqual(readdirSync(join(dir, "03-export")).sort(), ["01.jpg", "02.jpg", "caption.txt"], "and the video goes when it's no longer a panel");
  const z = await fetch(`${box.base}/os/api/ig/${p.data.id}/export.zip`, { headers: { cookie: `bwos=${(await import("./helpers.ts")).TOKEN}` } });
  assert.equal(z.headers.get("content-type"), "application/zip");
  assert.equal(Buffer.from(await z.arrayBuffer()).readUInt32LE(0), 0x04034b50);

  // a carousel of one isn't a carousel; a post with files is archived, not deleted
  await api.put(`/os/api/ig/${p.data.id}`, { panels: own.data.panels.slice(0, 1) });
  assert.equal((await api.post(`/os/api/ig/${p.data.id}/export`)).status, 400);
  assert.equal((await api.del(`/os/api/ig/${p.data.id}`)).status, 409);
  assert.ok((await api.put(`/os/api/ig/${p.data.id}`, { archived: true })).data.archivedAt);
  // no files either, but a caption or a growth detail: kept too; with neither it's empty and can go
  for (const words of [{ caption: "Words with no picture yet." }, { details: { cta: "Book the audit" } }]) {
    const w = (await api.post("/os/api/ig", { title: "Only words", rootId: "ig-bw" })).data;
    await api.put(`/os/api/ig/${w.id}`, words);
    const no = await api.del(`/os/api/ig/${w.id}`);
    assert.equal(no.status, 409, JSON.stringify(words));
    assert.match(no.data.error, /archive it instead/);
    await api.put(`/os/api/ig/${w.id}`, { caption: "", details: { cta: "" } });
    assert.equal((await api.del(`/os/api/ig/${w.id}`)).status, 200);
  }
  assert.equal((await api.put(`/os/api/ig/${p.data.id}`, { postedUrl: "https://example.com/p/1" })).status, 400, "posted link must be instagram.com");
  const ag = await agent("/os/api/agent/ig", { method: "POST", body: JSON.stringify({ title: "Crew idea", rootId: "ig-bw" }) });
  assert.deepEqual([ag.data.status, ag.data.author], ["idea", "mira"]);
});

test("Instagram brands: each is its own account (posts, grid, profile, picture); agents pick one by its brand id, the first is the default", async () => {
  const send = (path: string, method: string, body: unknown) => agent(path, { method, body: JSON.stringify(body) });
  const upload = (path: string, buf: Buffer) => fetch(box.base + path, { method: "POST", body: buf, headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/octet-stream" } })
    .then(async (r) => ({ status: r.status, data: await r.json().catch(() => null) }));
  // agents name the brand; the folder lands under that brand's root
  const a = await send("/os/api/agent/ig", "POST", { title: "Client reel", format: "reel", brand: "acme" });
  assert.equal(a.status, 200, JSON.stringify(a.data));
  assert.deepEqual([a.data.brand, a.data.rootId], ["acme", "ig-acme"]);
  assert.match(a.data.code, /^ACME-\d{2}$/, "each account numbers its own posts, with its own prefix");
  assert.ok(existsSync(join(igAcme, a.data.folder, "01-source")), "the post's folder is in the client's Instagram folder");
  const b = await send("/os/api/agent/ig", "POST", { title: "Our own reel", format: "reel" });
  assert.equal(b.data.brand, "bruceworks", "no brand = the first one, as before");
  assert.match(b.data.code, /^IG-\d{2}$/, "the OS's own account keeps IG-");
  assert.equal((await send("/os/api/agent/ig", "POST", { title: "Nobody's", brand: "nope" })).status, 400);
  assert.equal((await send("/os/api/agent/ig", "POST", { title: "Nobody's", brand: ["acme"] })).status, 400, "a brand that isn't text is refused, not the first brand");
  assert.equal((await send("/os/api/agent/ig/profile", "PATCH", { brand: ["acme"], name: "Acme" })).status, 400);
  assert.equal((await api.put("/os/api/ig/profile", { rootId: 7, profile: { name: "x" } })).status, 400);
  assert.equal((await api.put("/os/api/ig/profile", { rootId: false, profile: { name: "x" } })).status, 400, "false isn't a brand either");
  assert.equal((await send("/os/api/agent/ig", "POST", { title: "Blank root", rootId: " ", brand: "acme" })).data.brand, "acme", "a blank rootId doesn't hide the brand");
  assert.equal((await send("/os/api/agent/ig", "POST", { title: "Both", rootId: "ig-bw", brand: "acme" })).status, 400, "two that disagree are refused");
  assert.equal((await api.post("/os/api/ig", { title: "By root id", rootId: "ig-acme" })).data.brand, "acme", "a root id still picks its brand");
  // the list says which brands there are, and filters to one
  const all = await agent("/os/api/agent/ig");
  assert.deepEqual(all.data.brands.map((x: any) => x.brand), ["bruceworks", "acme"]);
  const only = await agent("/os/api/agent/ig?brand=acme");
  assert.ok(only.data.posts.length >= 1 && only.data.posts.every((p: any) => p.brand === "acme"));
  // each grid holds only its own posts
  const ga = await agent("/os/api/agent/ig/grid?brand=acme");
  assert.ok(ga.data.posts.some((p: any) => p.code === a.data.code) && !ga.data.posts.some((p: any) => p.code === b.data.code));
  const gb = await agent("/os/api/agent/ig/grid");
  assert.ok(gb.data.posts.some((p: any) => p.code === b.data.code) && !gb.data.posts.some((p: any) => p.code === a.data.code));
  const owner = await api.get("/os/api/ig/grid?brand=acme");
  assert.equal(owner.data.rootId, "ig-acme");
  // the owner's writes take the brand id too, and never fall through to the first brand
  const ob = await api.put("/os/api/ig/profile", { brand: "acme", profile: { category: "Client account" } });
  assert.equal(ob.status, 200, JSON.stringify(ob.data));
  assert.equal((await api.get("/os/api/ig/grid?root=ig-acme")).data.profile.category, "Client account");
  assert.notEqual((await api.get("/os/api/ig/grid")).data.profile.category, "Client account");
  const og = await api.put("/os/api/ig/grid", { brand: "acme", order: [a.data.id], pinned: [a.data.id] });
  assert.equal(og.status, 200, JSON.stringify(og.data));
  assert.equal(og.data.posts[0].id, a.data.id);
  assert.equal((await api.put("/os/api/ig/grid", { brand: "acme", order: [b.data.id] })).status, 400, "a post from another brand isn't on this grid");
  // each profile is its own; the brand id never lands in the profile as a field
  const pa = await send("/os/api/agent/ig/profile", "PATCH", { brand: "acme", name: "Acme", handle: "acme.co" });
  assert.equal(pa.status, 200, JSON.stringify(pa.data));
  assert.equal(pa.data.profile.brand, undefined);
  assert.equal((await api.get("/os/api/ig/grid?root=ig-acme")).data.profile.handle, "@acme.co");
  assert.notEqual((await api.get("/os/api/ig/grid")).data.profile.handle, "@acme.co", "the first brand's profile is untouched");
  // the profile picture is a picture in that brand's own _profile/ folder
  const pic = await upload("/os/api/agent/ig/profile/upload?brand=acme&name=logo.png", await png(400, 400, "#3fa5e8"));
  assert.equal(pic.status, 200, JSON.stringify(pic.data));
  assert.ok(existsSync(join(igAcme, pic.data.rel)));
  assert.equal((await send("/os/api/agent/ig/profile", "PATCH", { brand: "acme", picture: "_profile/missing.png" })).status, 404);
  assert.equal((await send("/os/api/agent/ig/profile", "PATCH", { brand: "acme", picture: "../x.png" })).status, 400);
  const pp = await send("/os/api/agent/ig/profile", "PATCH", { brand: "acme", picture: pic.data.rel });
  assert.equal(pp.data.profile.picture, pic.data.rel);
  assert.equal((await send("/os/api/agent/ig/profile", "PATCH", { picture: pic.data.rel })).status, 404, "another brand can't use it: it isn't in that brand's folder");
  assert.equal((await fetch(`${box.base}/os/api/ig/profile/file?root=ig-acme&rel=${encodeURIComponent(pic.data.rel)}&w=120`, { headers: { cookie: `bwos=${(await import("./helpers.ts")).TOKEN}` } })).status, 200);
});

test("Instagram per project folder: a project's own account lives in <project>/Instagram, made with its first post; a configured brand that names the project wins", async () => {
  const send = (path: string, method: string, body: unknown) => agent(path, { method, body: JSON.stringify(body) });
  const brands = (await api.get("/os/api/ig")).data.brands;
  const cc = brands.find((b: any) => b.project === "client-co");
  assert.match(cc.rootId, /^pf-[0-9a-f]{12}$/, "a project account's id comes from its folder");
  assert.deepEqual([cc.brand, cc.derived, cc.started, cc.mounted], ["client-co", true, false, true]);
  assert.equal(brands.filter((b: any) => b.project === "acme-co").map((b: any) => b.rootId).join(), "ig-acme", "the configured brand is that project's account");
  assert.equal(brands.filter((b: any) => b.project === "bruce-works").map((b: any) => b.rootId).join(), "ig-bw", "the OS's own account is the project named like the OS's brand");
  assert.ok(!existsSync(join(clients, "Client Co", "Instagram")), "nothing is made until there's something to keep");
  assert.ok(!(await agent("/os/api/agent/ig")).data.brands.some((b: any) => b.brand === "client-co"), "an account that hasn't started isn't listed");
  // the first post makes the folder, inside the project's own folder
  const p = await send("/os/api/agent/ig", "POST", { title: "Client launch", format: "reel", brand: "client-co" });
  assert.equal(p.status, 200, JSON.stringify(p.data));
  assert.equal(p.data.rootId, cc.rootId);
  assert.equal(p.data.code, "CC-01", "a project's account starts at 01, its prefix from the project's initials");
  assert.ok(existsSync(join(clients, "Client Co", "Instagram", p.data.folder, "01-source")));
  assert.ok((await agent("/os/api/agent/ig")).data.brands.some((b: any) => b.brand === "client-co"));
  // its grid is its own; a project id names the configured brand too
  const g = await agent("/os/api/agent/ig/grid?brand=client-co");
  assert.deepEqual(g.data.posts.map((x: any) => x.code), [p.data.code]);
  assert.equal((await send("/os/api/agent/ig", "POST", { title: "By project id", brand: "acme-co" })).data.rootId, "ig-acme");
  // its files stay inside its folder; its profile picture too
  assert.equal((await api.put(`/os/api/ig/${p.data.id}`, { panels: [{ kind: "image", file: "../../../Acme Co/x.png" }] })).status, 400);
  const pic = await fetch(`${box.base}/os/api/agent/ig/profile/upload?brand=client-co&name=logo.png`, { method: "POST", body: await png(200, 200), headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/octet-stream" } }).then((r) => r.json());
  assert.ok(existsSync(join(clients, "Client Co", "Instagram", pic.rel)));
  // an Instagram folder that's a link out is never used
  const linked = brands.find((b: any) => b.project === "linked-co");
  assert.equal(linked.mounted, false);
  assert.equal((await send("/os/api/agent/ig", "POST", { title: "Through a link", brand: "linked-co" })).status, 503);
  assert.deepEqual(readdirSync(join(clients, "Elsewhere")), [], "nothing was written through the link");
  // swapped for a link after the first post: refused on every use, not only when the project was found
  const ig = join(clients, "Client Co", "Instagram");
  renameSync(ig, ig + ".real"); symlinkSync(ig + ".real", ig);
  assert.equal((await api.get(`/os/api/ig/${p.data.id}/file?rel=${encodeURIComponent("01-source/x.png")}`)).status, 503);
  assert.equal((await fetch(`${box.base}/os/api/agent/ig/${p.data.code}/upload?name=x.png`, { method: "POST", body: await png(10, 10), headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/octet-stream" } })).status, 503);
  rmSync(ig); renameSync(ig + ".real", ig);
  // a project folder swapped for a link (inside discovery's short cache) is refused too
  await api.get("/os/api/ig");
  renameSync(join(clients, "Swap Co"), join(clients, "Swap Co.real")); symlinkSync(join(clients, "Elsewhere"), join(clients, "Swap Co"));
  assert.equal((await send("/os/api/agent/ig", "POST", { title: "Swapped", brand: "swap-co" })).status, 503);
  assert.deepEqual(readdirSync(join(clients, "Elsewhere")), []);
  rmSync(join(clients, "Swap Co")); renameSync(join(clients, "Swap Co.real"), join(clients, "Swap Co"));
  // a name two accounts answer to is refused, with their root ids; the root id reaches each
  const amb = await send("/os/api/agent/ig", "POST", { title: "Which one", brand: "bruceworks" }); // the OS's brand, and a project folder "Bruceworks"
  assert.equal(amb.status, 400);
  assert.match(amb.data.error, /more than one/);
  const twin = (await api.get("/os/api/ig")).data.brands.find((b: any) => b.project === "bruceworks");
  assert.equal((await send("/os/api/agent/ig", "POST", { title: "The folder's own", brand: twin.rootId })).data.rootId, twin.rootId);
});

test("Instagram: only the OS's own brand (the first) is linked to the project named like the OS, never a client's", async () => {
  const b3 = await sandbox();
  const biz = join(b3.dir, "nas", "business");
  for (const f of ["Bruce Works", "Operation You"]) mkdirSync(join(biz, f), { recursive: true });
  for (const f of ["own", "client"]) mkdirSync(join(b3.dir, "nas", "ig", f), { recursive: true });
  const cfgPath = join(b3.dir, "config.json"), cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
  cfg.projects = { roots: [{ path: biz, kind: "mine" }] };
  cfg.content.roots.push({ id: "ig-own", name: "Instagram · Own", path: join(b3.dir, "nas", "ig", "own"), platform: "instagram", brand: "own", project: "operation-you" });
  cfg.content.roots.push({ id: "ig-client", name: "Instagram · Client", path: join(b3.dir, "nas", "ig", "client"), platform: "instagram", brand: "client" });
  writeFileSync(cfgPath, JSON.stringify(cfg));
  const s3 = await start(b3);
  try {
    const brands = await fetch(b3.base + "/os/api/ig", { headers: { cookie: `bwos=${TOKEN}` } }).then((r) => r.json()).then((j) => j.brands);
    assert.equal(brands.find((b: any) => b.rootId === "ig-client").project, null, "a client's brand is never the owner's project");
    assert.match(brands.find((b: any) => b.project === "bruce-works").rootId, /^pf-/, "the owner's project keeps its own account");
  } finally { await stop(s3); }
});

test("Instagram codes: posts numbered across every account before are renumbered per account, oldest first; old codes stay theirs", async () => {
  const b4 = await sandbox();
  const own = join(b4.dir, "nas", "ig", "own"), cl = join(b4.dir, "nas", "ig", "client"), projs = join(b4.dir, "nas", "clients");
  for (const d of [own, cl, join(projs, "Client Co")]) mkdirSync(d, { recursive: true });
  const cfgPath = join(b4.dir, "config.json"), cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
  cfg.projects = { roots: [{ path: projs, kind: "client" }] };
  cfg.content.roots.push({ id: "ig-own", name: "Instagram · Own", path: own, platform: "instagram", brand: "own" });
  cfg.content.roots.push({ id: "ig-client", name: "Instagram · Simple Client", path: cl, platform: "instagram", brand: "nws" });
  writeFileSync(cfgPath, JSON.stringify(cfg));
  const call = (path: string, init: RequestInit = {}) => fetch(b4.base + path, { ...init, headers: { cookie: `bwos=${TOKEN}`, "content-type": "application/json" } }).then(async (r) => ({ status: r.status, data: await r.json().catch(() => null) }));
  const ag = (path: string) => fetch(b4.base + path, { headers: { authorization: `Bearer ${AGENT_KEY}` } }).then(async (r) => ({ status: r.status, data: await r.json().catch(() => null) }));
  let s4 = await start(b4);
  const made: string[] = [];
  try {
    for (const [title, sel] of [["Own 1", { rootId: "ig-own" }], ["Client 1", { rootId: "ig-client" }], ["Own 2", { rootId: "ig-own" }], ["Client 2", { rootId: "ig-client" }], ["Project 1", { brand: "client-co" }]] as const) {
      const r = await call("/os/api/ig", { method: "POST", body: JSON.stringify({ title, ...sel }) });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      made.push(r.data.id);
      await new Promise((r) => setTimeout(r, 5));
    }
  } finally { await stop(s4); }
  // put the database back the way the old numbering left it (one count across every account), with the project's
  // folder away, as if the NAS were offline at the next start
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(b4.dir, "data", "content.sqlite"));
  made.forEach((id, i) => db.prepare("update ig_posts set code = ? where id = ?").run(`IG-${String(i + 1).padStart(2, "0")}`, id));
  db.exec("delete from ig_prefixes; delete from ig_code_aliases;");
  db.close();
  renameSync(join(projs, "Client Co"), join(projs, "Client Co.away"));
  s4 = await start(b4);
  try {
    const codes = async () => { const posts = (await call("/os/api/ig")).data.posts; return made.map((id) => posts.find((p: any) => p.id === id).code); };
    assert.deepEqual(await codes(), ["IG-01", "NWS-01", "IG-03", "NWS-02", "IG-05"], "the client's posts start at 01; the OS's own keep theirs; the offline project's wait");
    // an old code still reaches the post it named, never a new one
    assert.equal((await ag("/os/api/agent/ig/IG-02")).data.post.id, made[1]);
    assert.equal((await call("/os/api/ig", { method: "POST", body: JSON.stringify({ title: "Client 3", rootId: "ig-client" }) })).data.code, "NWS-03");
    assert.equal((await call("/os/api/ig", { method: "POST", body: JSON.stringify({ title: "Own 3", rootId: "ig-own" }) })).data.code, "IG-06", "the OS's own skips the codes its old neighbours had (IG-04, IG-05)");
    // the project comes back: it's numbered on its own the first time it's reached
    renameSync(join(projs, "Client Co.away"), join(projs, "Client Co"));
    await new Promise((r) => setTimeout(r, 3100)); // project discovery's short cache
    const next = await call("/os/api/ig", { method: "POST", body: JSON.stringify({ title: "Project 2", brand: "client-co" }) });
    assert.equal(next.data.code, "CC-02");
    assert.equal((await codes())[4], "CC-01");
    assert.equal((await ag("/os/api/agent/ig/IG-05")).data.post.id, made[4]);
  } finally { await stop(s4); }
});

test("Instagram on an OS with project folders but no account of its own: nothing defaults to a client's account", async () => {
  const b2 = await sandbox();
  const cl = join(b2.dir, "nas", "clients");
  mkdirSync(join(cl, "Some Client"), { recursive: true });
  const cfgPath = join(b2.dir, "config.json"), cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
  cfg.projects = { roots: [{ path: cl, kind: "client" }] };
  writeFileSync(cfgPath, JSON.stringify(cfg));
  const s2 = await start(b2);
  try {
    const call = (path: string, init: RequestInit = {}) => fetch(b2.base + path, { ...init, headers: { cookie: `bwos=${TOKEN}`, "content-type": "application/json" } }).then(async (r) => ({ status: r.status, data: await r.json().catch(() => null) }));
    assert.equal((await call("/os/api/ig", { method: "POST", body: JSON.stringify({ title: "No brand named" }) })).status, 409);
    assert.ok(!existsSync(join(cl, "Some Client", "Instagram")), "nothing was made in the client's folder");
    const ok = await call("/os/api/ig", { method: "POST", body: JSON.stringify({ title: "For the client", brand: "some-client" }) });
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    assert.ok(existsSync(join(cl, "Some Client", "Instagram", ok.data.folder)));
  } finally { await stop(s2); }
});

test("Slides import: a class deck comes in exactly (notes, mapped art, nothing active), into a new deck or after a slide; library images are copied, never moved", async () => {
  const p = await api.post("/os/api/content", { title: "Deck Import Test", folder: { mode: "create", rootId: "yt" } });
  const pid = p.data.id;
  writeFileSync(join(box.yt, p.data.folder, "02-creative", "talking-points.md"), "# What I want to say\n\nShort.");
  const src = await api.get(`/os/api/content/${pid}/slide-sources`);
  assert.equal(src.status, 200, JSON.stringify(src.data));
  const first = src.data.sources[0];
  assert.deepEqual([first.name, first.where, first.kind], ["Class Deck - Deck Import Test.html", "Content Studio", "deck"], "the deck matching the video's title comes first");
  assert.ok(src.data.sources.some((x: any) => x.src === "project" && x.rel === "02-creative/talking-points.md"));
  const pk = await api.get(`/os/api/content/${pid}/slide-sources/peek?src=${first.src}&rel=${encodeURIComponent(first.rel)}`);
  assert.deepEqual([pk.data.slides, pk.data.labels], [3, ["Title", "Proof", "CTA"]]);

  const d = await api.post(`/os/api/content/${pid}/decks/import`, { src: first.src, rel: first.rel, mode: "exact" });
  assert.equal(d.status, 200, JSON.stringify(d.data));
  assert.equal(d.data.title, "Class Deck - Deck Import Test");
  assert.deepEqual(d.data.slides.map((x: any) => [x.layout, x.title]), [["html", "Title"], ["html", "Proof"], ["html", "CTA"]]);
  const [s1, s2] = d.data.slides;
  assert.equal(s1.notes, "COLD OPEN — say “hi” & smile", "speaker notes come across, entities decoded");
  assert.match(s1.html, /src="\/brand\/bruce-full\.jpg"/, "the deck's art maps to the bundled copy");
  assert.match(s2.html, /src="\/bots\/mira\.png"/);
  assert.doesNotMatch(s1.html + s2.html, /<script|onclick|onmouseover/i, "nothing active survives");
  assert.doesNotMatch(s2.frame, /evil\.example/, "no remote backgrounds");
  assert.equal(s1.from, "Class Deck - Deck Import Test.html");

  // into an existing deck, after slide 1
  const e = await api.post(`/os/api/content/${pid}/decks`, { title: "Mine", slides: [{ layout: "statement", title: "A" }, { layout: "statement", title: "B" }] });
  const e2 = await api.post(`/os/api/content/${pid}/decks/import`, { src: first.src, rel: first.rel, mode: "exact", deckId: e.data.id, after: 0 });
  assert.deepEqual(e2.data.slides.map((x: any) => x.title), ["A", "Title", "Proof", "CTA", "B"]);

  // a library image becomes a picture slide from a copy in the video's folder; the library file stays put
  const img = await api.post(`/os/api/content/${pid}/decks/import`, { src: "lib:0", rel: "hero.png", mode: "picture", deckId: e.data.id });
  const pic = img.data.slides.at(-1);
  assert.equal(pic.layout, "picture");
  assert.match(pic.image.src, /^\/os\/api\/content\/assets\/\w+\/file$/);
  assert.ok(existsSync(join(box.yt, p.data.folder, "02-creative", "slides", "imported", "hero.png")));
  assert.ok(existsSync(join(lib, "hero.png")));

  // nothing outside the folder / library / this video's assets
  assert.equal((await api.post(`/os/api/content/${pid}/decks/import`, { src: "lib:0", rel: "../secret.txt", mode: "draft" })).status, 400);
  assert.equal((await api.post(`/os/api/content/${pid}/decks/import`, { src: "lib:7", rel: "hero.png" })).status, 400);
  assert.equal((await api.post(`/os/api/content/${pid}/decks/import`, { src: "asset", rel: "nope", mode: "picture" })).status, 404);
  assert.equal((await api.post(`/os/api/content/${pid}/decks/import`, { src: "project", rel: "02-creative/talking-points.md", mode: "draft" })).status, 400, "too little to draft from");
});

// ── Feed grid, Live: only what's up, in Instagram's order ──
test("Instagram Live grid: a post's link says when it went up; pins first, then newest; anything it can't place goes last", () => {
  // an independent check of the whole reading (alphabet, epoch, shift): a real public post. Bruce Works' first reel,
  // IG-01, posted 2026-10-03 from the owner's Chrome; its link was recorded in the OS at 16:56:28 UTC that day
  const first = linkTime("https://www.instagram.com/reel/DeCNKs6Ox9t/");
  assert.ok(first != null && new Date(first).toISOString().startsWith("2026-10-03T") && first < Date.parse("2026-10-03T16:56:28.634Z"),
    `IG-01 reads as ${first && new Date(first).toISOString()}, on 2026-10-03 before its link was recorded`);
  const code = codeAt("2026-03-14T15:09:26.535Z");
  assert.equal(code.length, 11, "a 2026 post's code is 11 characters, as Instagram's are");
  // every spelling of a post or Reel link gives its code; anything else gives none
  for (const u of [`https://www.instagram.com/reel/${code}/`, `https://instagram.com/p/${code}?igsh=abc`, `https://www.instagram.com/someone/reel/${code}/`, `https://www.instagram.com/reel/reel/${code}/`,
    `https://m.instagram.com/tv/${code}`, `https://www.instagram.com/reels/${code}/`, `https://www.instagram.com/someone/p/${code}/?img_index=2`,
    `https://instagram.example/p/${code}/`]) assert.equal(shortcodeOf(u), code, u); // the last: demo mode's reserved stand-in
  for (const u of [`https://www.instagram.com/share/reel/${code}/`, `http://www.instagram.com/p/${code}`, `https://instagram.example.com/p/${code}`, `https://notinstagram.example/p/${code}`,
    `https://evil.example/instagram.com/p/${code}`, "https://www.instagram.com/p/", `https://www.instagram.com/p/${code}${"x".repeat(28)}`, "https://www.instagram.com/samplebrand/",
    "javascript:alert(1)", "not a link", "", null])
    assert.equal(shortcodeOf(u), null, String(u));
  // the code is the moment, to the millisecond
  assert.equal(linkTime(`https://www.instagram.com/reel/${code}/`), Date.parse("2026-03-14T15:09:26.535Z"));
  assert.equal(linkTime(`https://www.instagram.com/p/${codeAt("2026-07-04T21:17:02.118Z", 7n)}/`), Date.parse("2026-07-04T21:17:02.118Z"));
  const now = Date.parse("2026-11-15T12:00:00Z");
  assert.equal(linkTime(`https://www.instagram.com/p/${codeAt("2026-12-25T00:00:00Z")}/`, now), null, "a code from the future isn't a real post");
  assert.equal(linkTime("https://www.instagram.com/p/A/", now), null, "nor is one from before Instagram's time-based ids");
  assert.equal(linkTime("https://www.instagram.com/p/___________/", now), null, "nor is one past 64 bits");
  // demo mode's made-up links are on instagram.example (AGENTS.md 6k) and read back as the moment they were made for
  assert.equal(new URL(linkFor(now, 5n)).hostname, "instagram.example");
  assert.equal(linkTime(linkFor(Date.parse("2026-11-14T16:00:00Z"), 5n), now), Date.parse("2026-11-14T16:00:00Z"));
  assert.notEqual(linkFor(now - 1000, 1n), linkFor(now - 1000, 2n));
  const demo = demoIgPosts().filter((p) => p.status === "posted");
  assert.ok(demo.length >= 3, "the sample grid has posts to show in Live");
  for (const p of demo) {
    assert.equal(new URL(p.postedUrl!).hostname, "instagram.example", `${p.code}'s sample link stays on .example`);
    assert.ok(Math.abs(linkTime(p.postedUrl)! - Date.parse(p.postedAt!)) < 1000, `${p.code}'s sample link names when it went up`);
  }
  // the "posted 3 days ago" line: the link's time, else when the link was added; no link, nothing
  assert.equal(postedTime({ postedUrl: "https://www.instagram.com/share/reel/BAx9z/", postedAt: "2026-11-01T10:00:00.000Z" }, now), Date.parse("2026-11-01T10:00:00.000Z"));
  assert.equal(postedTime({ postedUrl: `https://www.instagram.com/reel/${code}/`, postedAt: "2026-11-01T10:00:00.000Z" }, now), Date.parse("2026-03-14T15:09:26.535Z"));
  assert.equal(postedTime({ postedUrl: null, postedAt: "2026-11-01T10:00:00.000Z" }, now), null, "a cleared link leaves a date behind; it isn't the post's");
  assert.equal(postedTime({ postedUrl: null, postedAt: null }, now), null);

  type P = { id: string; status: string; pinned: number; postedUrl: string | null; postedAt: string | null };
  const post = (id: string, status: string, at: string | null, x: { pinned?: number; url?: string; low?: bigint; addedAt?: string } = {}): P => ({
    id, status, pinned: x.pinned ?? 0, postedAt: x.addedAt ?? (at ? "2026-11-15T00:00:00.000Z" : null),
    postedUrl: x.url ?? (at ? `https://www.instagram.com/reel/${codeAt(at, x.low)}/` : null),
  });
  // the plan (top-left first) puts things where the owner wants them; Live only follows Instagram
  const plan = [
    post("draft", "draft", null), post("old", "posted", "2026-10-01T09:00:00Z"), post("nolink", "posted", null), post("mid", "posted", "2026-10-20T09:00:00Z"),
    // a share link added just now, for an October post: never read as the newest
    post("shared", "posted", null, { url: "https://www.instagram.com/share/p/BQxyz/", addedAt: "2026-11-15T11:00:00.000Z" }),
    post("new", "posted", "2026-11-14T09:00:00Z"), post("ready", "ready", null, { pinned: 1 }),
    // two pins whose numbers are stale (Plan moved them, the server renumbers on save): the plan's order wins
    post("pinned", "posted", "2026-09-01T09:00:00Z", { pinned: 2 }), post("pinB", "posted", "2026-08-01T09:00:00Z", { pinned: 1 }),
    post("nolink2", "posted", null), post("twin", "posted", "2026-10-20T09:00:00Z", { low: 0x7fffffn }), // another post made in the same millisecond as mid, with a higher id
    post("nolinkAt", "posted", null, { addedAt: "2026-11-15T11:30:00.000Z" }), // its link was cleared; posted_at stayed
  ];
  const g = liveGrid(plan, now);
  assert.deepEqual(g.posts.map((p) => p.id), ["pinned", "pinB", "new", "mid", "twin", "old", "nolink", "shared", "nolink2", "nolinkAt"],
    "pins first in the plan's order; then newest first by each link (a tie keeps the plan's order); then what can't be placed, in the plan's order; nothing that isn't up");
  assert.deepEqual(g.unplaced.map((p) => p.id), ["nolink", "shared", "nolink2", "nolinkAt"]);
  assert.deepEqual(g.placed.map((x) => x.why), [null, null, null, null, null, null, "no-link", "unreadable", "no-link", "no-link"]);
  assert.deepEqual(g.placed.map((x) => x.at != null), [true, true, true, true, true, true, false, false, false, false]);
  assert.deepEqual(liveGrid([], now), { posts: [], placed: [], unplaced: [] });
  // one that went only to another account isn't on this one's profile, pinned here or not
  const away = [{ ...post("new", "posted", "2026-11-14T09:00:00Z", { pinned: 1 }), postedTo: "@another" }, post("old", "posted", "2026-10-01T09:00:00Z")];
  assert.deepEqual(liveGrid(away, now).posts.map((p) => p.id), ["old"]);
});

test("Instagram Live grid against the server: the grid hands over every posted post's link and time, and Live orders them as Instagram does", async () => {
  const mk = async (title: string) => { const r = await api.post("/os/api/ig", { title, format: "reel", rootId: "ig-bw" }); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data.id as string; };
  const [old, mid, collab, nolink, shared, draft, pinned] = await Promise.all(["Live old", "Live mid", "Live collab", "Live no link", "Live share link", "Live draft", "Live pinned"].map(mk));
  const links: Record<string, string> = {
    [old]: `https://www.instagram.com/reel/${codeAt("2026-10-01T09:00:00Z")}/`,
    [mid]: `https://www.instagram.com/p/${codeAt("2026-10-20T09:00:00Z")}/?igsh=xyz`,
    [collab]: `https://www.instagram.com/someone/reel/${codeAt("2026-11-14T09:00:00Z")}/`, // posted from another account, Bruce Works as Collab
    [shared]: "https://www.instagram.com/share/reel/BAx9zQ/",
    [pinned]: `https://www.instagram.com/reel/${codeAt("2026-09-01T09:00:00Z")}/`,
  };
  for (const [id, url] of Object.entries(links)) assert.equal((await api.put(`/os/api/ig/${id}`, { postedUrl: url })).status, 200);
  assert.equal((await api.put(`/os/api/ig/${nolink}`, { status: "posted" })).data.postedUrl, null, "marked Posted with no link");
  assert.ok(!("postedTo" in (await api.put(`/os/api/ig/${old}`, { postedTo: "@another" })).data), "only the OS itself says a post went to another account");
  // a plan that isn't Instagram's order, with one pin
  const set = await api.put("/os/api/ig/grid", { rootId: "ig-bw", order: [pinned, draft, old, nolink, mid, shared, collab], pinned: [pinned] });
  assert.equal(set.status, 200, JSON.stringify(set.data));
  const grid = await api.get("/os/api/ig/grid?root=ig-bw");
  const mine = new Set([old, mid, collab, nolink, shared, draft, pinned]);
  const plan = grid.data.posts.filter((p: any) => mine.has(p.id));
  assert.deepEqual(plan.map((p: any) => p.id), [pinned, draft, old, nolink, mid, shared, collab], "the plan is untouched by Live");
  for (const p of plan) if (links[p.id]) assert.equal(p.postedUrl, links[p.id], "the tile's side box gets the post's own link to open");
  const live = liveGrid(grid.data.posts).posts.filter((p: any) => mine.has(p.id)).map((p: any) => p.id);
  assert.deepEqual(live, [pinned, collab, mid, old, nolink, shared], "pinned, then newest first by each link; no link and a link that doesn't name the post last, in the plan's order; the draft isn't up");
});

test("Instagram: a Reel's cover can be a frame from its own video (the preview's cover picker), kept in ms and cleared back to the cover picture", async () => {
  const r = await api.post("/os/api/ig", { title: "Cover frame", format: "reel", rootId: "ig-bw" });
  assert.equal(r.data.coverMs, null, "a new post has no frame picked");
  assert.equal((await api.put(`/os/api/ig/${r.data.id}`, { coverMs: 2345.6 })).data.coverMs, 2346);
  assert.equal((await api.get(`/os/api/ig/${r.data.id}`)).data.post.coverMs, 2346, "kept");
  assert.equal((await api.put(`/os/api/ig/${r.data.id}`, { coverMs: -5 })).data.coverMs, 0, "never before the start");
  assert.equal((await api.put(`/os/api/ig/${r.data.id}`, { coverMs: 99 * 60_000 })).data.coverMs, 15 * 60_000, "never past Instagram's longest Reel");
  assert.equal((await api.put(`/os/api/ig/${r.data.id}`, { coverMs: "soon" })).data.coverMs, 15 * 60_000, "anything that isn't a number or null is ignored");
  assert.equal((await api.put(`/os/api/ig/${r.data.id}`, { coverMs: null })).data.coverMs, null, "back to the cover picture");
});

test("A6: a Reel's frame thumbnail is drawn only for its saved cover frame; any other frame time gets the usual one, and asks at once share one run", async () => {
  const real = execFileSync("sh", ["-c", "command -v ffmpeg"]).toString().trim();
  const b = await sandbox();
  const bin = join(b.dir, "bin"), runs = join(b.dir, "ffmpeg-runs");
  mkdirSync(bin, { recursive: true });
  writeFileSync(runs, "");
  // ffmpeg as the server finds it on PATH: counts each run, then is the real one
  writeFileSync(join(bin, "ffmpeg"), `#!/bin/sh\necho run >> '${runs}'\nexec '${real}' "$@"\n`);
  chmodSync(join(bin, "ffmpeg"), 0o755);
  const ig = join(b.dir, "nas", "instagram", "bruceworks");
  mkdirSync(ig, { recursive: true });
  configure(b, (cfg) => { cfg.content.roots.push({ id: "ig-bw", name: "Instagram · Bruce Works", path: ig, platform: "instagram", brand: "bruceworks" }); });
  const mp4 = join(b.dir, "reel.mp4");
  execFileSync(real, ["-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=270x480:rate=30:duration=4", "-c:v", "libx264", "-pix_fmt", "yuv420p", mp4]);
  const s = await start(b, { PATH: `${bin}:${process.env.PATH}` });
  try {
    const a = client(b);
    const id = (await a.post("/os/api/ig", { title: "Thumbs", format: "reel", rootId: "ig-bw" })).data.id;
    const up = await fetch(`${b.base}/os/api/ig/${id}/upload?name=reel.mp4`, { method: "POST", body: new Uint8Array(readFileSync(mp4)), headers: { cookie: `bwos=${TOKEN}` } }).then((r) => r.json());
    const pic = await fetch(`${b.base}/os/api/ig/${id}/upload?name=cover.png`, { method: "POST", body: new Uint8Array(await png(270, 480, "#334455")), headers: { cookie: `bwos=${TOKEN}` } }).then((r) => r.json());
    assert.equal((await a.put(`/os/api/ig/${id}`, { panels: [{ kind: "video", file: up.rel }, { kind: "image", file: pic.rel }], coverMs: 1500 })).status, 200);
    const count = () => readFileSync(runs, "utf8").split("\n").filter(Boolean).length;
    const thumb = async (rel: string, w: number, t?: number) => {
      const r = await fetch(`${b.base}/os/api/ig/${id}/thumb?rel=${encodeURIComponent(rel)}&w=${w}${t === undefined ? "" : `&t=${t}`}`, { headers: { cookie: `bwos=${TOKEN}` } });
      assert.equal(r.status, 200);
      return Buffer.from(await r.arrayBuffer());
    };
    const usual = await thumb(up.rel, 120);
    const n0 = count();
    // frame times that aren't the saved cover: the usual picture, and no new run at all
    for (const t of [0, 1, 999, 1499, 1501, 2000, 3000, 3999, 60_000, 900_000]) assert.deepEqual(await thumb(up.rel, 120, t), usual, `t=${t} is the usual thumbnail`);
    assert.equal(count(), n0, "ten frame times, no ffmpeg run");
    // a picture never takes a frame time
    const p0 = await thumb(pic.rel, 120);
    assert.deepEqual(await thumb(pic.rel, 120, 1500), p0, "a picture ignores it");
    // the saved cover frame, asked for five times at once: one run
    const n1 = count();
    const five = await Promise.all([1, 2, 3, 4, 5].map(() => thumb(up.rel, 200, 1500)));
    assert.equal(count() - n1, 1, "five asks at once share one run");
    for (const x of five) assert.deepEqual(x, five[0]);
    assert.notDeepEqual(five[0], await thumb(up.rel, 200), "the cover frame isn't the usual one");
  } finally { await stop(s); rmSync(b.dir, { recursive: true, force: true }); }
});
