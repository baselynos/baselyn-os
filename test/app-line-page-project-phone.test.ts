import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout } from "node:timers/promises";
import type { PageAct, PageCan, PageDoc, PageLink } from "../server/app-line/protocol/messages.ts";
import { blocksOf, phone, type Phone } from "./phone-pages/demo.ts";

// The capabilities sent by Build 30's Projects screen and share extension.
const PROJECT_CAN: PageCan[] = ["scan", "details", "slide", "choose", "icons", "docpics", "steps", "doors", "checkline", "buildcard", "upload"];
const HOST = "projects.example.test.", ORIGIN = `https://${HOST}`;
const API = "/os/api/projects/harbor-street-bakery";
const TESTFLIGHT = "https://testflight.apple.com/join/Ab12Cd";
const APK = "Harbor sample.apk", APK_BYTES = Buffer.from("PK\x03\x04sample app");
const EXPIRED = "This link has run out. Open the build on your phone again.";
let os: Phone, folder: string, clock: string;

before(async () => {
  os = await phone({
    config(cfg, box) {
      cfg.projects = {
        roots: [{ path: join(box.dir, "work"), kind: "client" }],
        shareBaseUrl: "https://projects.lan", shareAddresses: [{ url: ORIGIN }],
      };
    },
    seed(box) {
      const project = join(box.dir, "work", "Harbor Street Bakery");
      mkdirSync(join(project, "Assets", "Images"), { recursive: true });
      mkdirSync(join(project, "Docs"));
    },
    env(box) {
      clock = join(box.dir, "clock-offset");
      const preload = join(box.dir, "install-clock.cjs");
      writeFileSync(clock, "0");
      writeFileSync(preload, `const fs = require("node:fs"); const now = Date.now; Date.now = () => now() + Number(fs.readFileSync(${JSON.stringify(clock)}, "utf8"));`);
      return { NODE_OPTIONS: `--require=${preload}` };
    },
  });
  folder = (await os.owner.get(API)).data.project.path;
  mkdirSync(join(folder, "Builds"));
  writeFileSync(join(folder, "Builds", APK), APK_BYTES);
});
after(async () => { await os?.stop(); });

function pathOf(link: PageLink | undefined) {
  assert.ok(link && "path" in link);
  return link.path;
}
function row(page: PageDoc, title: string) {
  const found = blocksOf(page, "row").find((item) => item.title === title);
  assert.ok(found, title);
  return found;
}
const page = (path: string, act?: PageAct) => os.page("projects", { path, can: PROJECT_CAN, ...(act && { act }) });
async function openProject() {
  const path = pathOf(row(await page(""), "Harbor Street Bakery").open);
  return { path, front: await page(path) };
}
function addFiles(doc: PageDoc) {
  const add = doc.actions?.find((a) => a.id === "add_files");
  assert.ok(add?.upload && add.owner);
  return add;
}
async function send(name: string, mime: string, bytes: Buffer) {
  const begun = await os.call("upload.begin", { for: "project", name, mime, size: bytes.length });
  assert.ok(begun.ok, begun.ok ? undefined : begun.error.say);
  const { transfer } = begun.r;
  assert.equal((await os.frame({ chunk: { transfer, seq: 0, data: bytes.toString("base64") } })).next, 1);
  assert.equal((await os.frame({ finish: transfer })).done, true);
  return transfer;
}

test("share to a project follows the offered path, refreshes before filing, and gets the same answer on a repeat", async () => {
  const { path, front } = await openProject();
  const option = addFiles(front).upload!.choose?.find((pick) => pick.label === "Add to its photos");
  assert.ok(option);
  const name = "Shared counter photo.png", bytes = Buffer.from("made-up picture");
  const transfer = await send(name, "image/png", bytes);
  const add = addFiles(await page(path));
  assert.ok(add.upload?.choose?.some((pick) => pick.value === option.value));
  const act = { id: add.id, files: [transfer], text: option.value };
  const first = await page(path, act);
  assert.equal(first.say, "Added 1 file.");
  assert.equal((await page(path, act)).say, first.say);
  const images = join(folder, "Assets", "Images");
  assert.deepEqual(readdirSync(images).filter((file) => file.startsWith("Shared counter photo")), [name]);
  assert.deepEqual(readFileSync(join(images, name)), bytes);
});

test("in-app Add files can read into notes from the project front page", async () => {
  const { path, front } = await openProject();
  const option = addFiles(front).upload!.choose?.find((pick) => pick.label === "Read it into notes");
  assert.ok(option);
  const words = "The counter sign needs blue trim.";
  const transfer = await send("Phone front.txt", "text/plain", Buffer.from(words));
  const add = addFiles(await page(path));
  const result = await page(path, { id: add.id, files: [transfer], text: option.value });
  assert.equal(result.say, "Reading it now.");
  const docs = join(folder, "Docs");
  let note: string | undefined;
  for (let i = 0; i < 80 && !note; i++) {
    note = readdirSync(docs).find((name) => name.endsWith("_phone-front-notes__os.md"));
    if (!note) await setTimeout(50);
  }
  assert.ok(note);
  assert.match(readFileSync(join(docs, note), "utf8"), /The counter sign needs blue trim/);
});

test("in-app Add files in a folder files it there without a text option", async () => {
  const { front } = await openProject();
  const path = pathOf(row(front, "Docs").open);
  assert.equal(addFiles(await page(path)).upload?.choose, undefined);
  const transfer = await send("Folder pick.txt", "text/plain", Buffer.from("For the Docs folder."));
  const add = addFiles(await page(path));
  assert.equal((await page(path, { id: add.id, files: [transfer] })).say, "Added 1 file.");
  assert.equal(readFileSync(join(folder, "Docs", "Folder pick.txt"), "utf8"), "For the Docs folder.");
});

test("Android build cards offer a fenced browser download as well as Send the file", async () => {
  const ios = await os.owner.post(API + "/builds", { platform: "ios", label: "Harbor iPhone", testflight: TESTFLIGHT });
  const android = await os.owner.post(API + "/builds", { platform: "android", label: "Harbor Android", file: APK });
  assert.equal(ios.status, 200);
  assert.equal(android.status, 200);
  const { front } = await openProject();
  const shelf = blocksOf(front, "doors")[0].items.find((item) => item.id === "shelf");
  const path = pathOf(row(await page(pathOf(shelf?.open)), "App builds").open);
  const phone = await os.another("Android test phone", "android");
  const draw = () => phone.page("projects", { path, can: PROJECT_CAN });
  const androidCard = (doc: PageDoc) => {
    const card = blocksOf(doc, "build").find((item) => item.platform === "android");
    assert.ok(card);
    return card;
  };
  const install = (doc: PageDoc) => {
    const card = androidCard(doc);
    assert.ok(card.file, "Send the file is still available");
    assert.ok(card.open && "url" in card.open, "Android gets a browser download");
    const url = new URL(card.open.url);
    assert.equal(url.origin, ORIGIN);
    return url.pathname;
  };
  // Hit the same HTTP route the public proxy forwards, with no OS sign-in or collaborator cookie.
  const download = (path: string, method = "GET", extra: Record<string, string> = {}) =>
    new Promise<Response>((resolve, reject) => {
      const req = request(os.box.base + path, { method, signal: AbortSignal.timeout(10_000), headers: { host: HOST, "x-forwarded-proto": "https", ...extra } }, async (incoming) => {
        try {
          const parts: Buffer[] = [];
          for await (const part of incoming) parts.push(part);
          const headers = new Headers();
          for (const [name, value] of Object.entries(incoming.headers)) if (value !== undefined) headers.set(name, String(value));
          resolve(new Response(Buffer.concat(parts), { status: incoming.statusCode, headers }));
        } catch (error) { reject(error); }
      });
      req.on("error", reject);
      req.end();
    });
  const expired = async (path: string, headers?: Record<string, string>) => {
    const result = await download(path, "GET", headers);
    assert.equal(result.status, 410);
    assert.equal((await result.text()).trim(), EXPIRED);
  };

  const screen = await draw();
  assert.deepEqual(blocksOf(screen, "build").find((item) => item.platform === "ios")?.open, { url: TESTFLIGHT });
  const iphone = androidCard(await page(path));
  assert.ok(iphone.file);
  assert.equal(iphone.open, undefined);
  const old = await phone.page("projects", { path, can: ["scan", "details", "slide"] });
  assert.equal(blocksOf(old, "build").length, 0);
  assert.ok(blocksOf(old, "card").some((card) => card.files?.length));

  const url = install(screen);
  assert.ok(url !== install(await draw()), "each page gets a new link");
  assert.equal(androidCard(screen).share?.on, false);
  const meta = await download(url, "HEAD");
  assert.equal(meta.status, 200);
  assert.equal(meta.headers.get("content-length"), String(APK_BYTES.length));
  assert.equal(meta.headers.get("content-type"), "application/vnd.android.package-archive");
  assert.equal(meta.headers.get("cache-control"), "private, no-store");
  assert.equal(meta.headers.get("referrer-policy"), "no-referrer");
  assert.match(meta.headers.get("x-robots-tag") ?? "", /\bnoindex\b/);
  assert.match(meta.headers.get("content-disposition") ?? "", /^attachment;.*Harbor sample\.apk/);
  assert.equal(await meta.text(), "");
  const range = await download(url, "GET", { range: "bytes=4-9" });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get("content-range"), `bytes 4-9/${APK_BYTES.length}`);
  assert.deepEqual(Buffer.from(await range.arrayBuffer()), APK_BYTES.subarray(4, 10));
  const whole = await download(url);
  assert.equal(whole.status, 200);
  assert.deepEqual(Buffer.from(await whole.arrayBuffer()), APK_BYTES);

  const id = androidCard(screen).id;
  const share = await os.owner.put(API + "/share", { enabled: true });
  assert.equal(share.status, 200);
  assert.equal((await os.owner.patch(API + "/builds/" + id, { shared: true })).status, 200);
  const shared = await draw(), sharedInstall = install(shared);
  assert.equal(androidCard(shared).share?.on, true);
  assert.equal((await download(sharedInstall, "HEAD")).status, 200);
  const clientPath = "/share/p/" + share.data.token;
  const client = await download(clientPath);
  assert.equal(client.status, 200);
  assert.ok(!(await client.text()).includes(sharedInstall), "the client page has no owner link");
  await expired(clientPath + "/build/install");
  await expired(sharedInstall, { host: new URL(os.box.base).host });

  await os.feature("files", false);
  try {
    await expired(sharedInstall);
    const blocked = androidCard(await draw());
    assert.equal(blocked.file, undefined);
    assert.equal(blocked.open, undefined);
  } finally { await os.feature("files", true); }

  writeFileSync(join(folder, "Builds", APK), Buffer.from("PK\x03\x04changed app"));
  await expired(sharedInstall);
  const current = install(await draw());
  writeFileSync(clock, String(30 * 60_000 + 1));
  try {
    await expired(current);
    const beforeRemoval = install(await draw());
    assert.equal((await download(beforeRemoval, "HEAD")).status, 200);
    assert.equal((await os.owner.del("/os/api/app-line/devices/" + phone.device)).status, 200);
    await expired(beforeRemoval);
  } finally { writeFileSync(clock, "0"); }
});
