// Android app updates through the phone line (the app's docs/ANDROID-UPDATES.md, bw-app d4babda): the OS offers only
// a newer build that is in <OS data>/phone-app/android/, read through no link, the exact size it says and matching its
// .sha256 file and latest.json's `sha256`, its three files read as one release; the APK comes down in exact 64 KiB parts to the phone it was
// offered to, each from the very file that was hashed, ending with `{ end: true }`; and the transfer ends with that
// phone's session (and nothing still being worked out is handed over once the phone boots again). The first half drives the module itself with made-up APKs (and, to change a file part-way, a
// wrapped open); the second drives a real OS over its private socket, as the line does. Development mode's ending is in
// app-line-android-update-dev.test.ts (its phone fixture runs this process on the test clock).
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { request } from "node:http";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { connectLocal } from "../server/app-line/local.ts";
import { configure, sandbox, start, stop, useSandbox } from "./helpers.ts";

const box = await sandbox();
useSandbox(box);
after(() => rmSync(box.dir, { recursive: true, force: true }));
// The module's one-ask wait is a timer that doesn't hold the process open (`ref: false`: right for a server, which has its
// socket). A test here that holds a read back on a promise of its own leaves nothing else to wait on, and Node 22 (what
// the OS runs) then ends the process mid-test: "Promise resolution is still pending but the event loop has already
// resolved" for that test and every one after it (2026-12-10; newer Node keeps a test process open by itself).
const awake = setInterval(() => {}, 1_000);
after(() => clearInterval(awake));
const { APP_UPDATE_MOST_BYTES, MAX_BUILD, UPDATE_CHECKS, UPDATE_CHECKS_PER_PHONE, UPDATE_HASHING, UPDATE_IDLE_MS, UPDATE_KEPT, UPDATE_PART,
  UPDATE_PER_PHONE, digestOf, latestOf, makeAppUpdates } =
  await import("../server/app-line/app-update.ts");
const { openChecked } = await import("../server/app-line/fence.ts");
const { LineFailure } = await import("../server/app-line/shared.ts");

const ask = { platform: "android", versionCode: 19, versionName: "0.1.0" };
const APK = "bruce-works-0.1.0-build20-abc1234.apk";
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
/** Made-up APK bytes that never repeat: every 32 bytes are a SHA-256 of the seed and their own place, so a part read
 *  from the wrong offset (part 0 twice, say) can never pass for the right one. */
function apkBytes(n: number, seed = 7) {
  const out = Buffer.alloc(n);
  for (let at = 0, block = 0; at < n; at += 32, block++) createHash("sha256").update(`${seed}:${block}`).digest().copy(out, at);
  return out;
}

/** latest.json for a build of these bytes (build 20 unless `latest` says otherwise). */
const latestFor = (bytes: Buffer, latest: Record<string, unknown> = {}) =>
  JSON.stringify({ versionCode: 20, versionName: "0.1.0", file: APK, sha256: sha(bytes), notes: "Sample notes for a made-up build.", ...latest });
/** A made-up OS data folder with an Android build in it, as the owner leaves one. */
function shelf(bytes = apkBytes(3 * UPDATE_PART + 1234), latest: Record<string, unknown> = {}) {
  const data = mkdtempSync(join(box.dir, "data-")), folder = join(data, "phone-app", "android");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, APK), bytes);
  writeFileSync(join(folder, APK + ".sha256"), `${sha(bytes)}  ${APK}\n`);
  writeFileSync(join(folder, "latest.json"), latestFor(bytes, latest));
  return { data, folder, bytes, write: (name: string, value: string | Buffer) => writeFileSync(join(folder, name), value) };
}
/** Puts a file in place in one step (a new file renamed over it), as a careful copy does. */
function replace(path: string, value: string | Buffer) {
  writeFileSync(path + ".new", value);
  renameSync(path + ".new", path);
}
/** Writes over a file where it is (the same file, new bytes), with a modified time of its own, so its stamp changes
 *  however coarse the disk's clock is. */
function overwrite(path: string, value: Buffer) {
  writeFileSync(path, value);
  const at = Date.now() / 1000 + 7 + Math.random();
  utimesSync(path, at, at);
}
/** An open the module can be given: the real one (fence.ts), with `before` told of each file about to be opened (to
 *  hold it up, or change files first) and `after` of each one opened (it may hand back a handle of its own, `gated`). */
type Hooks = { before?: (at: string) => unknown; after?: (at: string, handle: FileHandle) => FileHandle | void };
const hooked = ({ before, after }: Hooks) => (async (at: string, also?: (at: string) => boolean | Promise<boolean>) => {
  await before?.(at);
  const opened = await openChecked(at, also);
  const handle = after?.(at, opened.handle);
  return handle ? { ...opened, handle } : opened;
}) as typeof openChecked;
/** A file handle whose reads run `before` first and `after` once each read is done. */
const gated = (handle: FileHandle, before: () => unknown, after: () => unknown = () => {}) => ({
  read: async (...args: unknown[]) => { await before(); const read = await (handle.read as (...a: unknown[]) => unknown)(...args); await after(); return read; },
  stat: handle.stat.bind(handle), close: handle.close.bind(handle),
}) as unknown as FileHandle;
/** A promise a test lets go of when it's ready. */
function gate() {
  let open!: () => void;
  const shut = new Promise<void>((done) => { open = done; });
  return { shut, open: () => open() };
}
const until = async (check: () => boolean, ms = 30_000) => {
  for (const end = Date.now() + ms; !check(); await new Promise((done) => setTimeout(done, 10))) if (Date.now() > end) throw new Error("Timed out");
};
/** A paired phone's session, as index.ts hands one to a request: its device, and a signal that ends with its session. */
function phone(device = "phone-a") {
  const session = new AbortController();
  return { device, signal: session.signal, end: () => session.abort(new Error("The session ended.")) };
}
type AppOfferAnswer = Awaited<ReturnType<ReturnType<typeof makeAppUpdates>["offer"]>>;
const refused = (kind: string, say?: RegExp) => (error: unknown) =>
  error instanceof LineFailure && error.kind === kind && (!say || say.test(error.message)) && !!lineError({ kind, say: error.message });

// The line service's own checks, where a checkout of it is at hand that knows `app.update` (BWOS_TEST_LINE_SOURCE, or the
// bw-app checkout beside this one): every answer here is put through them too. Without one, the copy below stands in.
const lineSource = process.env.BWOS_TEST_LINE_SOURCE ?? resolve(import.meta.dirname, "..", "..", "bw-app");
const shapesFile = join(lineSource, "home", "src", "os-shapes.ts");
type LineShapes = { resultIs: (method: string, value: unknown) => boolean; errorIs: (value: unknown) => boolean };
const shapes: LineShapes | null = existsSync(shapesFile) ? await import(pathToFileURL(shapesFile).href) : null;
const lineShapes = shapes?.resultIs("app.update", { offer: null }) ? shapes : null;
test("the line service's own check is at hand", (t) => { if (!lineShapes) t.skip("no line checkout with app.update: the copy of its offer check stands in"); });

/** An `app.update` answer as the line takes it: exactly `{ offer }`, the offer null or one it takes. */
function lineAnswer(r: { offer: unknown }) {
  assert.ok(Object.keys(r).length === 1 && (r.offer === null || lineTakes(r.offer as Record<string, unknown>)), JSON.stringify(r));
  if (lineShapes) assert.equal(lineShapes.resultIs("app.update", r), true, "the line service's own check refused this answer");
  return r;
}
/** A refusal as the line passes it on: a kind it knows and plain words. */
function lineError(error: { kind: string; say: string }) {
  if (lineShapes) assert.equal(lineShapes.errorIs(error), true, "the line service's own check refused this error");
  assert.doesNotMatch(error.say, /[0-9a-f]{16}|E[A-Z]{3,}|Error|undefined/, "plain words only");
  return error;
}

/** The line's own check of an offer (bw-app home/src/appupdate.ts appOfferIs): anything else it refuses. */
function lineTakes(o: Record<string, unknown>) {
  const plain = (v: unknown) => typeof v === "string" && v.trim().length > 0 && v.length <= 500 && !/[\p{C}]/u.test(v.replace(/\n/g, " "));
  const int = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
  return int(o.versionCode) && o.versionCode >= 1 && o.versionCode <= MAX_BUILD
    && typeof o.versionName === "string" && /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,39}$/.test(o.versionName)
    && int(o.size) && o.size > 0 && o.size <= APP_UPDATE_MOST_BYTES
    && typeof o.sha256 === "string" && /^[0-9a-f]{64}$/.test(o.sha256)
    && typeof o.transfer === "string" && /^[a-f0-9]{32}$/.test(o.transfer)
    && (o.notes === undefined || plain(o.notes))
    && Object.keys(o).every((key) => ["versionCode", "versionName", "size", "sha256", "transfer", "notes"].includes(key));
}

/** Every part of a transfer, as the line pulls them: until `last`, then one more past the end. */
async function pullAll(updates: ReturnType<typeof makeAppUpdates>, who: ReturnType<typeof phone>, transfer: string) {
  const parts: Buffer[] = [];
  for (let seq = 0; ; seq++) {
    const part = await updates.chunk(who, transfer, seq);
    if (!part.bytes.length) { assert.equal(part.end, true); break; }
    assert.equal(part.end, undefined);
    parts.push(part.bytes);
    if (part.last) {
      const past = await updates.chunk(who, transfer, seq + 1);
      assert.deepEqual([past.bytes.length, past.end], [0, true], "a part past the end is `end` (the socket sends `{ end: true }`)");
      break;
    }
    assert.ok(seq < 5000);
  }
  return parts;
}

test("a newer build is offered with its exact size, its SHA-256 and a transfer, and only what the line takes", async () => {
  const { data, bytes } = shelf(), updates = makeAppUpdates(data), a = phone();
  const { offer } = lineAnswer(await updates.offer(ask, a)) as Awaited<ReturnType<typeof updates.offer>>;
  assert.ok(offer);
  assert.deepEqual({ ...offer, transfer: "x" }, { versionCode: 20, versionName: "0.1.0", size: bytes.length, sha256: sha(bytes),
    transfer: "x", notes: "Sample notes for a made-up build." });
  assert.match(offer.transfer, /^[0-9a-f]{32}$/);
  assert.ok(lineTakes(offer), "the line's own check takes it");
  assert.equal(updates.owns(offer.transfer), true);

  // without notes, the key isn't there at all
  const bare = shelf(undefined, { notes: undefined });
  const second = lineAnswer(await makeAppUpdates(bare.data).offer(ask, a)).offer as NonNullable<AppOfferAnswer["offer"]>;
  assert.equal(Object.hasOwn(second, "notes"), false);
  assert.ok(lineTakes(second));
});

test("a phone already on that build or a newer one is up to date", async () => {
  const { data } = shelf(), updates = makeAppUpdates(data), a = phone();
  for (const versionCode of [20, 21, MAX_BUILD]) assert.deepEqual(lineAnswer(await updates.offer({ ...ask, versionCode }, a)), { offer: null });
  assert.equal(updates.held(), 0, "no transfer is made for no offer");
});

test("a missing folder or file is no offer, never an error", async () => {
  const nothing = mkdtempSync(join(box.dir, "data-"));
  assert.deepEqual(await makeAppUpdates(nothing).offer(ask, phone()), { offer: null }, "no phone-app folder");
  mkdirSync(join(nothing, "phone-app"));
  assert.deepEqual(await makeAppUpdates(nothing).offer(ask, phone()), { offer: null }, "no android folder");
  assert.deepEqual(await makeAppUpdates(join(box.dir, "no-such-data")).offer(ask, phone()), { offer: null }, "no data folder");
  for (const gone of ["latest.json", APK, APK + ".sha256"]) {
    const s = shelf();
    rmSync(join(s.folder, gone));
    assert.deepEqual(await makeAppUpdates(s.data).offer(ask, phone()), { offer: null }, gone);
  }
});

test("latest.json must be whole, and every field one the phone would take", async () => {
  const bad: (string | Record<string, unknown>)[] = ["{not json", "[]", "null", '"text"', "7", "﻿{}",
    { versionCode: 0 }, { versionCode: 20.5 }, { versionCode: "20" }, { versionCode: MAX_BUILD + 1 }, { versionCode: -20 },
    { versionName: "" }, { versionName: "0.1.0\u0000" }, { versionName: "../x" }, { versionName: "x".repeat(41) }, { versionName: 1 },
    { notes: "" }, { notes: "   " }, { notes: "x".repeat(501) }, { notes: "bell \u0007" }, { notes: "tab\there" }, { notes: 5 },
    { file: "../outside.apk" }, { file: "sub/app.apk" }, { file: ".hidden.apk" }, { file: "app.zip" }, { file: "" }, { file: null },
    { file: "app.apk\u0000" },
    { sha256: undefined }, { sha256: null }, { sha256: "" }, { sha256: 5 }, { sha256: "ab".repeat(31) }, { sha256: "ab".repeat(33) },
    { sha256: "g".repeat(64) }, { sha256: ` ${"ab".repeat(32)}` }];
  for (const value of bad) {
    const s = shelf();
    assert.ok((await makeAppUpdates(s.data).offer(ask, phone())).offer, "the same build with a good latest.json is offered");
    s.write("latest.json", typeof value === "string" ? value : latestFor(s.bytes, value));
    assert.deepEqual(await makeAppUpdates(s.data).offer(ask, phone()), { offer: null }, JSON.stringify(value));
  }
  const huge = shelf();
  huge.write("latest.json", latestFor(huge.bytes, { pad: "x".repeat(20_000) }));
  assert.deepEqual(await makeAppUpdates(huge.data).offer(ask, phone()), { offer: null }, "a latest.json over 16 KB isn't read");
  // its own rules, apart from the folder
  const hex = "ab".repeat(32);
  assert.deepEqual(latestOf({ versionCode: 20, versionName: "0.1.0", file: APK, sha256: hex.toUpperCase(), extra: 1 }),
    { versionCode: 20, versionName: "0.1.0", file: APK, sha256: hex });
  assert.equal(latestOf({ versionCode: 20, versionName: "0.1.0", file: APK, sha256: hex, notes: "Line one\nLine two" })?.notes, "Line one\nLine two");
  assert.equal(latestOf({ versionCode: 20, versionName: "0.1.0", file: APK }), null, "no sha256");
});

test("latest.json's sha256 must be the .sha256 file's and the APK's: a new build put in under the same name before its latest.json isn't offered", async () => {
  const s = shelf(), next = apkBytes(s.bytes.length + 7, 95);
  // the next build's APK and .sha256 are in, under the same file name; its latest.json isn't yet
  replace(join(s.folder, APK), next);
  replace(join(s.folder, APK + ".sha256"), `${sha(next)}  ${APK}\n`);
  const updates = makeAppUpdates(s.data), a = phone();
  assert.deepEqual(lineAnswer(await updates.offer(ask, a)), { offer: null }, "never build 20's numbers and notes with the next build's bytes");
  assert.equal(updates.held(), 0);
  // a latest.json that names the APK's digest but not the .sha256 file's isn't offered either
  const odd = shelf();
  odd.write(APK + ".sha256", `${sha(next)}  ${APK}\n`);
  assert.deepEqual(await makeAppUpdates(odd.data).offer(ask, a), { offer: null });
  // once its latest.json is in too, the new build is offered (its digest in any case)
  replace(join(s.folder, "latest.json"), latestFor(next, { versionCode: 21, versionName: "0.1.1", sha256: sha(next).toUpperCase() }));
  const { offer } = lineAnswer(await updates.offer(ask, a)) as AppOfferAnswer;
  assert.deepEqual([offer?.versionCode, offer?.sha256, offer?.size], [21, sha(next), next.length]);
  assert.ok(Buffer.concat(await pullAll(updates, a, offer!.transfer)).equals(next));
});

test("an APK that isn't what its .sha256 says, or isn't a size the phone takes, is never offered", async () => {
  const tampered = shelf();
  const changed = Buffer.from(tampered.bytes);
  changed[1000] ^= 0xff;
  tampered.write(APK, changed);
  assert.deepEqual(await makeAppUpdates(tampered.data).offer(ask, phone()), { offer: null }, "a changed byte");
  const longer = shelf();
  longer.write(APK, Buffer.concat([longer.bytes, Buffer.from([0])]));
  assert.deepEqual(await makeAppUpdates(longer.data).offer(ask, phone()), { offer: null }, "a byte added");

  const s = shelf(), name = (text: string) => { s.write(APK + ".sha256", text); return makeAppUpdates(s.data).offer(ask, phone()); };
  assert.deepEqual(await name(`${"0".repeat(64)}  ${APK}\n`), { offer: null }, "another digest");
  assert.deepEqual(await name(`${sha(s.bytes)}  another.apk\n`), { offer: null }, "a digest of another file");
  assert.deepEqual(await name(`${sha(s.bytes)}  ${APK}\n${sha(s.bytes)}  ${APK}\n`), { offer: null }, "two lines");
  assert.deepEqual(await name(`${sha(s.bytes).slice(1)}  ${APK}\n`), { offer: null }, "a short digest");
  assert.deepEqual(await name(""), { offer: null }, "an empty .sha256");
  for (const fine of [`${sha(s.bytes).toUpperCase()}  ${APK}`, `${sha(s.bytes)} *${APK}\r\n`, sha(s.bytes), `${sha(s.bytes)}  out/${APK}\n`]) {
    const { offer } = await name(fine);
    assert.equal(offer?.sha256, sha(s.bytes), JSON.stringify(fine));
  }
  assert.equal(digestOf(`${"AB".repeat(32)}  ${APK}`, APK), "ab".repeat(32));
  assert.equal(digestOf(`${"ab".repeat(32)}  x${APK}`, APK), null);

  const empty = shelf(Buffer.alloc(0));
  assert.deepEqual(await makeAppUpdates(empty.data).offer(ask, phone()), { offer: null }, "an empty APK, digest and all");
  const big = shelf(Buffer.from("x"));
  truncateSync(join(big.folder, APK), APP_UPDATE_MOST_BYTES + 1); // (a sparse file: never read, it's too big before that)
  assert.deepEqual(await makeAppUpdates(big.data).offer(ask, phone()), { offer: null }, "over 250 MB");
});

test("nothing is read through a link, a second name or out of the folder", async () => {
  const outside = shelf(); // a good build in another folder, for a link to lead to
  for (const name of [APK, APK + ".sha256", "latest.json"]) {
    const s = shelf();
    rmSync(join(s.folder, name));
    symlinkSync(join(outside.folder, name), join(s.folder, name));
    assert.deepEqual(await makeAppUpdates(s.data).offer(ask, phone()), { offer: null }, `${name} as a link`);
  }
  const hard = shelf();
  linkSync(join(hard.folder, APK), join(box.dir, `second-name-${randomBytes(4).toString("hex")}.apk`));
  assert.deepEqual(await makeAppUpdates(hard.data).offer(ask, phone()), { offer: null }, "an APK with a second name");

  const folderLink = mkdtempSync(join(box.dir, "data-"));
  mkdirSync(join(folderLink, "phone-app"));
  symlinkSync(outside.folder, join(folderLink, "phone-app", "android"));
  assert.deepEqual(await makeAppUpdates(folderLink).offer(ask, phone()), { offer: null }, "the android folder as a link");
  const parentLink = mkdtempSync(join(box.dir, "data-"));
  symlinkSync(join(outside.data, "phone-app"), join(parentLink, "phone-app"));
  assert.deepEqual(await makeAppUpdates(parentLink).offer(ask, phone()), { offer: null }, "the phone-app folder as a link");

  const notFile = shelf();
  rmSync(join(notFile.folder, APK));
  mkdirSync(join(notFile.folder, APK));
  assert.deepEqual(await makeAppUpdates(notFile.data).offer(ask, phone()), { offer: null }, "a folder where the APK should be");

  // the OS's data folder itself may be a link (a bigger disk): what's in it is still read
  const real = shelf(), linked = join(box.dir, `linked-data-${randomBytes(4).toString("hex")}`);
  symlinkSync(real.data, linked);
  assert.ok((await makeAppUpdates(linked).offer(ask, phone())).offer);
});

test("the phone's question is checked before anything is read", async () => {
  const { data } = shelf(), updates = makeAppUpdates(data), a = phone();
  await assert.rejects(updates.offer({ ...ask, platform: "ios" }, a), refused("off", /Android/));
  await assert.rejects(updates.offer(null, a), refused("off"));
  for (const bad of [{ versionCode: -1 }, { versionCode: 0 }, { versionCode: 1.5 }, { versionCode: MAX_BUILD + 1 }, { versionCode: "19" },
    { versionCode: undefined }, { versionName: "" }, { versionName: "../../x" }, { versionName: "x".repeat(41) }, { versionName: 19 }])
    await assert.rejects(updates.offer({ ...ask, ...bad }, a), refused("failed", /which build/), JSON.stringify(bad));
  assert.equal(updates.held(), 0);
  const { offer } = await updates.offer({ ...ask, versionCode: 1 }, a);
  for (const seq of [-1, 1.5, "0", null, Number.MAX_SAFE_INTEGER + 1, Infinity])
    await assert.rejects(updates.chunk(a, offer!.transfer, seq), refused("failed", /Start the download again/), String(seq));
});

test("a file that doesn't end on a part: exact 64 KiB parts, a short last one marked last, then nothing", async () => {
  const { data, bytes } = shelf(apkBytes(3 * UPDATE_PART + 1234)), updates = makeAppUpdates(data), a = phone();
  const { offer } = await updates.offer(ask, a);
  const parts = await pullAll(updates, a, offer!.transfer);
  assert.deepEqual(parts.map((part) => part.length), [UPDATE_PART, UPDATE_PART, UPDATE_PART, 1234]);
  assert.equal((await updates.chunk(a, offer!.transfer, 2)).last, false);
  assert.equal((await updates.chunk(a, offer!.transfer, 3)).last, true);
  assert.equal((await updates.chunk(a, offer!.transfer, 400)).end, true, "far past the end too");
  const whole = Buffer.concat(parts);
  assert.equal(whole.length, offer!.size);
  assert.equal(sha(whole), offer!.sha256);
  assert.ok(whole.equals(bytes));
});

test("a file that ends exactly on a part: the last whole part, then nothing for the part after it", async () => {
  const { data, bytes } = shelf(apkBytes(2 * UPDATE_PART, 11)), updates = makeAppUpdates(data), a = phone();
  const { offer } = await updates.offer(ask, a);
  const first = await updates.chunk(a, offer!.transfer, 0), second = await updates.chunk(a, offer!.transfer, 1);
  assert.deepEqual([first.bytes.length, first.last, second.bytes.length, second.last], [UPDATE_PART, false, UPDATE_PART, true]);
  const past = await updates.chunk(a, offer!.transfer, 2);
  assert.deepEqual([past.bytes.length, past.last, past.end], [0, true, true]);
  assert.ok(Buffer.concat([first.bytes, second.bytes]).equals(bytes));
  const single = shelf(apkBytes(UPDATE_PART, 3)), one = makeAppUpdates(single.data);
  const only = (await one.offer(ask, a)).offer!;
  assert.deepEqual((await pullAll(one, a, only.transfer)).map((part) => part.length), [UPDATE_PART]);
});

test("a transfer is for the phone it was offered to", async () => {
  const { data } = shelf(), updates = makeAppUpdates(data), a = phone("phone-a"), b = phone("phone-b");
  const { offer } = await updates.offer(ask, a);
  await assert.rejects(updates.chunk(b, offer!.transfer, 0), refused("not-found", /no longer available/));
  await assert.rejects(updates.chunk(a, "ab".repeat(16), 0), refused("not-found"), "a made-up id");
  assert.equal((await updates.chunk(a, offer!.transfer, 0)).bytes.length, UPDATE_PART, "the right phone still can");
});

test("a transfer ends with its phone's session, and after a while with no pulls", async (t) => {
  const { data } = shelf(), updates = makeAppUpdates(data), a = phone("phone-a"), b = phone("phone-b");
  const mine = (await updates.offer(ask, a)).offer!.transfer, theirs = (await updates.offer(ask, b)).offer!.transfer;
  await updates.chunk(a, mine, 0);
  a.end();
  assert.equal(updates.owns(mine), false, "gone the moment the session ends");
  assert.equal(updates.held(), 1);
  await assert.rejects(updates.chunk(a, mine, 1), refused("not-found"));
  assert.equal((await updates.chunk(b, theirs, 1)).bytes.length, UPDATE_PART, "another phone's session goes on");
  await assert.rejects(updates.offer(ask, a), /The session ended/, "nothing is made for a session that has ended");
  assert.equal(updates.held(), 1);

  const c = phone("phone-c"), idle = (await updates.offer(ask, c)).offer!.transfer;
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  t.mock.timers.tick(UPDATE_IDLE_MS - 60_000);
  assert.equal((await updates.chunk(c, idle, 0)).bytes.length, UPDATE_PART, "a pull keeps it");
  t.mock.timers.tick(UPDATE_IDLE_MS - 60_000);
  assert.equal((await updates.chunk(c, idle, 1)).bytes.length, UPDATE_PART);
  t.mock.timers.tick(UPDATE_IDLE_MS + 1);
  await assert.rejects(updates.chunk(c, idle, 2), refused("not-found"));
  assert.equal(updates.owns(idle), false);
});

test("each phone keeps its two newest offers", async () => {
  const { data } = shelf(), updates = makeAppUpdates(data), a = phone(), b = phone("phone-b");
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push((await updates.offer(ask, a)).offer!.transfer);
  const other = (await updates.offer(ask, b)).offer!.transfer;
  assert.deepEqual(ids.map(updates.owns), [false, true, true]);
  assert.equal(updates.owns(other), true);
  assert.equal(new Set(ids).size, 3, "a fresh transfer for each answer");
});

test("an APK changed after it was offered is never sent", async () => {
  const s = shelf(), updates = makeAppUpdates(s.data), a = phone();
  const { offer } = await updates.offer(ask, a);
  await updates.chunk(a, offer!.transfer, 0);
  const changed = Buffer.from(s.bytes);
  changed[5] ^= 1;
  rmSync(join(s.folder, APK));
  s.write(APK, changed);
  await assert.rejects(updates.chunk(a, offer!.transfer, 1), refused("not-found", /changed on your OS/));
  assert.equal(updates.owns(offer!.transfer), false);
  const gone = shelf(), later = makeAppUpdates(gone.data);
  const second = (await later.offer(ask, a)).offer!;
  rmSync(join(gone.folder, APK));
  await assert.rejects(later.chunk(a, second.transfer, 0), refused("not-found", /changed on your OS/));
});

test("a first look at an APK that takes too long says to try again, and the next ask has the answer", { timeout: 20_000 }, async () => {
  const s = shelf(), slow = gate();
  let reads = 0;
  const updates = makeAppUpdates(s.data, { waitMs: 150, open: hooked({ after: (at, handle) => at.endsWith(".apk")
    ? gated(handle, async () => { reads++; await slow.shut; }) : undefined }) });
  const a = phone();
  await assert.rejects(updates.offer(ask, a), refused("busy", /still checking the update/));
  assert.deepEqual([updates.held(), updates.hashing()], [0, 1], "the read goes on");
  slow.open();
  await until(() => updates.hashing() === 0);
  const before = reads, { offer } = await updates.offer(ask, a);
  assert.equal(offer?.sha256, sha(s.bytes));
  assert.equal(reads, before, "kept from the read that went on: not read again");
});

test("every part is the bytes at its own offset, and no two parts are alike", async () => {
  const { data, bytes } = shelf(apkBytes(5 * UPDATE_PART + 17, 23)), updates = makeAppUpdates(data), a = phone();
  const { offer } = await updates.offer(ask, a), parts: Buffer[] = [];
  for (const seq of [3, 0, 5, 1, 4, 2]) {
    const part = await updates.chunk(a, offer!.transfer, seq);
    assert.ok(part.bytes.equals(bytes.subarray(seq * UPDATE_PART, (seq + 1) * UPDATE_PART)), `part ${seq} is its own bytes`);
    parts[seq] = part.bytes;
  }
  assert.equal(new Set(parts.map(sha)).size, parts.length, "no part is another's");
  assert.ok(Buffer.concat(parts).equals(bytes));
  assert.notDeepEqual(apkBytes(UPDATE_PART * 2).subarray(0, UPDATE_PART), apkBytes(UPDATE_PART * 2).subarray(UPDATE_PART), "the made-up bytes don't repeat");
});

test("a file written over between its open and its first read is offered as what was read, and sent as that", async () => {
  const s = shelf(), next = apkBytes(s.bytes.length, 99);
  s.write(APK + ".sha256", `${sha(next)}  ${APK}\n`); // the new build's digest is already there
  s.write("latest.json", latestFor(next));
  let once = true;
  const updates = makeAppUpdates(s.data, { open: hooked({ after: (at) => { if (once && at.endsWith(".apk")) { once = false; overwrite(at, next); } } }) });
  const a = phone(), { offer } = lineAnswer(await updates.offer(ask, a)) as AppOfferAnswer;
  assert.deepEqual([offer?.sha256, offer?.size], [sha(next), next.length]);
  assert.ok(Buffer.concat(await pullAll(updates, a, offer!.transfer)).equals(next), "the bytes sent are the bytes that were hashed");
});

test("an APK written over while it is being hashed isn't offered, and isn't remembered as read", { timeout: 20_000 }, async () => {
  // (over 1 MB, the size of one read: the hash takes the first MB of one build and the rest of the other)
  const s = shelf(apkBytes(1024 * 1024 + 5, 41)), next = apkBytes(s.bytes.length, 98);
  let armed = true;
  const updates = makeAppUpdates(s.data, { open: hooked({ after: (at, handle) => armed && at.endsWith(".apk")
    ? gated(handle, () => {}, () => { if (armed) { armed = false; overwrite(at, next); } }) : undefined }) });
  const a = phone();
  await assert.rejects(updates.offer(ask, a), refused("busy", /changed while it was being checked/));
  assert.deepEqual([updates.held(), updates.hashing()], [0, 0]);
  s.write(APK + ".sha256", `${sha(next)}  ${APK}\n`);
  s.write("latest.json", latestFor(next));
  const { offer } = await updates.offer(ask, a);
  assert.equal(offer?.sha256, sha(next), "read again from the start, as the file it is now");
  assert.ok(Buffer.concat(await pullAll(updates, a, offer!.transfer)).equals(next));
});

test("an APK written over while a part is read is never sent", async () => {
  const s = shelf();
  let armed = false;
  const updates = makeAppUpdates(s.data, { open: hooked({ after: (at, handle) => armed && at.endsWith(".apk")
    ? gated(handle, () => {}, () => { armed = false; overwrite(at, apkBytes(s.bytes.length, 97)); }) : undefined }) });
  const a = phone(), { offer } = await updates.offer(ask, a);
  assert.ok((await updates.chunk(a, offer!.transfer, 0)).bytes.equals(s.bytes.subarray(0, UPDATE_PART)));
  armed = true;
  await assert.rejects(updates.chunk(a, offer!.transfer, 1), refused("not-found", /changed on your OS while it was downloading/));
  assert.equal(updates.owns(offer!.transfer), false, "and the transfer ends");
});

test("a release put in place while one is being read is never mixed with it", async () => {
  // the next release (a new build under the same file name) lands right after latest.json was read, or right after
  // the APK was: either way build 20's numbers and notes never go out with build 21's bytes
  for (const moment of ["after latest.json", "after the APK"] as const) {
    const s = shelf(), next = apkBytes(s.bytes.length + 99, 96);
    let swap = true, lists = 0;
    const updates = makeAppUpdates(s.data, { open: hooked({ before: (at) => {
      if (at.endsWith("latest.json")) lists++;
      if (!swap || !(moment === "after latest.json" ? at.endsWith(".sha256") : at.endsWith("latest.json") && lists === 2)) return;
      swap = false;
      replace(join(s.folder, APK), next);
      replace(join(s.folder, APK + ".sha256"), `${sha(next)}  ${APK}\n`);
      replace(join(s.folder, "latest.json"), latestFor(next, { versionCode: 21, versionName: "0.1.1", notes: "The newer build's notes." }));
    } }) });
    const a = phone();
    if (moment === "after latest.json") // (its .sha256 already names build 21, latest.json build 20)
      assert.deepEqual(lineAnswer(await updates.offer(ask, a)), { offer: null }, moment);
    else await assert.rejects(updates.offer(ask, a), refused("busy", /changed while it was being checked/), moment);
    assert.equal(swap, false, `${moment}: the release was put in place part-way`);
    assert.equal(updates.held(), 0);
    const { offer } = lineAnswer(await updates.offer(ask, a)) as AppOfferAnswer;
    assert.deepEqual({ ...offer, transfer: "x" }, { versionCode: 21, versionName: "0.1.1", size: next.length, sha256: sha(next), transfer: "x",
      notes: "The newer build's notes." }, moment);
    assert.ok(Buffer.concat(await pullAll(updates, a, offer!.transfer)).equals(next));
  }
});

test("one ask waits at most its time, start to finish: a slow latest.json or .sha256 counts too", { timeout: 20_000 }, async () => {
  for (const slow of ["latest.json", APK + ".sha256"]) {
    const s = shelf(), held = gate();
    let first = true;
    const updates = makeAppUpdates(s.data, { waitMs: 150, open: hooked({ before: async (at) => { if (first && at.endsWith(slow)) { first = false; await held.shut; } } }) });
    const a = phone(), began = Date.now();
    await assert.rejects(updates.offer(ask, a), refused("busy", /still checking the update/), slow);
    assert.ok(Date.now() - began < 2_000, `${slow}: answered in ${Date.now() - began} ms, not when the read ended`);
    held.open(); // the slow read ends; the ask that gave up on it makes nothing
    const { offer } = await updates.offer(ask, a);
    assert.equal(offer?.sha256, sha(s.bytes));
    await new Promise((done) => setTimeout(done, 50));
    assert.equal(updates.held(), 1, `${slow}: only the answered ask holds a transfer`);
  }
});

test(`at most ${UPDATE_HASHING} APKs are read at once, and a second ask for one being read waits on it`, { timeout: 20_000 }, async () => {
  const s = shelf(), held = gate();
  let reading = 0;
  const updates = makeAppUpdates(s.data, { waitMs: 50, open: hooked({ after: (at, handle) => at.endsWith(".apk")
    ? gated(handle, async () => { reading++; await held.shut; }) : undefined }) });
  // (each ask from a phone of its own, so the cap on one phone's asks doesn't come first)
  const a = phone(), release = (seed: number) => {
    const bytes = apkBytes(s.bytes.length, seed);
    replace(join(s.folder, APK), bytes);
    replace(join(s.folder, APK + ".sha256"), `${sha(bytes)}  ${APK}\n`);
    replace(join(s.folder, "latest.json"), latestFor(bytes));
    return bytes;
  };
  await assert.rejects(updates.offer(ask, a), refused("busy", /still checking/));
  await assert.rejects(updates.offer(ask, phone("phone-b")), refused("busy", /still checking/));
  assert.deepEqual([updates.hashing(), reading], [1, 1], "the same file is read once, however many ask");
  release(201);
  await assert.rejects(updates.offer(ask, phone("phone-c")), refused("busy", /still checking/));
  assert.deepEqual([updates.hashing(), reading], [2, 2]);
  const last = release(202);
  await assert.rejects(updates.offer(ask, phone("phone-d")), refused("busy", /still checking/));
  assert.deepEqual([updates.hashing(), reading], [2, 2], "a third file isn't started while two are being read");
  held.open();
  await until(() => updates.hashing() === 0);
  // (the third file is read now, and a busy machine may need more than this ask's 50 ms: then the phone asks again)
  const again = async (): ReturnType<typeof updates.offer> => {
    try { return await updates.offer(ask, a); } catch (e) { if ((e as { kind?: string }).kind !== "busy") throw e; await until(() => updates.hashing() === 0); return again(); }
  };
  const { offer } = await again();
  assert.equal(offer?.sha256, sha(last));
  assert.ok(Buffer.concat(await pullAll(updates, a, offer!.transfer)).equals(last));
});

test("a full table never ends another phone's download: the asking phone is told to try again", async (t) => {
  const { data } = shelf(), updates = makeAppUpdates(data);
  const phones = Array.from({ length: UPDATE_KEPT / UPDATE_PER_PHONE }, (_, i) => phone(`phone-${i}`)), all: string[] = [];
  for (const one of phones) for (let i = 0; i < UPDATE_PER_PHONE; i++) all.push((await updates.offer(ask, one)).offer!.transfer);
  assert.equal(updates.held(), UPDATE_KEPT);
  const late = phone("phone-late");
  await assert.rejects(updates.offer(ask, late), refused("busy", /as many updates as it can/));
  assert.ok(all.every(updates.owns), "every phone's download goes on");
  const again = (await updates.offer(ask, phones[0])).offer!.transfer;
  assert.deepEqual([updates.owns(all[0]), updates.owns(all[1]), updates.owns(again)], [false, true, true], "a phone at its two gives up its own oldest");
  assert.ok(all.slice(2).every(updates.owns));
  phones[1].end();
  assert.ok((await updates.offer(ask, late)).offer, "a phone whose session ended made room");
  assert.equal(updates.held(), UPDATE_KEPT - 1);
  // what nobody has pulled from in a while goes before anyone is told to wait
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  t.mock.timers.tick(UPDATE_IDLE_MS + 1);
  assert.ok((await updates.offer(ask, phone("phone-later"))).offer);
  assert.equal(updates.held(), 1);
});

test("a phone that boots again starts over: what it was offered before is gone, another phone's isn't", async () => {
  const { data } = shelf(), updates = makeAppUpdates(data), a = phone("phone-a"), b = phone("phone-b");
  const mine = (await updates.offer(ask, a)).offer!.transfer, theirs = (await updates.offer(ask, b)).offer!.transfer;
  updates.startOver("phone-a");
  assert.equal(updates.owns(mine), false);
  await assert.rejects(updates.chunk(a, mine, 0), refused("not-found", /no longer available/));
  assert.equal((await updates.chunk(b, theirs, 0)).bytes.length, UPDATE_PART);
  assert.ok((await updates.offer(ask, a)).offer, "and asks again for a fresh one");
});

test(`at most ${UPDATE_CHECKS} asks are worked out at once, ${UPDATE_CHECKS_PER_PHONE} from one phone, each until its reads really end`, { timeout: 20_000 }, async () => {
  const s = shelf(), held = gate();
  let looks = 0; // asks that got as far as reading latest.json
  const updates = makeAppUpdates(s.data, { waitMs: 300, open: hooked({ before: async (at) => { if (at.endsWith("latest.json")) { looks++; await held.shut; } } }) });
  const [a, b, c] = ["phone-a", "phone-b", "phone-c"].map(phone);
  const busy = refused("busy", /still checking the update/);
  for (let i = 0; i < UPDATE_CHECKS_PER_PHONE; i++) await assert.rejects(updates.offer(ask, a), busy); // each gives up waiting; its read goes on
  assert.deepEqual([looks, updates.checks()], [UPDATE_CHECKS_PER_PHONE, UPDATE_CHECKS_PER_PHONE]);
  await assert.rejects(updates.offer(ask, a), busy);
  assert.equal(looks, UPDATE_CHECKS_PER_PHONE, "one phone asking again and again doesn't start more reads");
  for (let i = 0; i < UPDATE_CHECKS - UPDATE_CHECKS_PER_PHONE; i++) await assert.rejects(updates.offer(ask, b), busy);
  assert.deepEqual([looks, updates.checks()], [UPDATE_CHECKS, UPDATE_CHECKS]);
  const began = Date.now();
  await assert.rejects(updates.offer(ask, c), busy);
  assert.ok(Date.now() - began < 150, "told at once, not after waiting");
  assert.equal(looks, UPDATE_CHECKS, "nor do all the phones together");
  held.open();
  await until(() => updates.checks() === 0);
  assert.ok((await updates.offer(ask, c)).offer, "once the reads end, the next ask is answered");
  assert.ok((await updates.offer(ask, a)).offer);
  assert.equal(updates.checks(), 0);
});

test("an offer still being worked out when its phone boots again, or a session of its ends, makes nothing", { timeout: 20_000 }, async () => {
  for (const how of ["boots again", "a session ends", "this session ends"] as const) {
    const s = shelf(), held = gate(), inside = gate();
    let armed = true;
    const updates = makeAppUpdates(s.data, { open: hooked({ before: async (at) => {
      if (armed && at.endsWith(".apk")) { armed = false; inside.open(); await held.shut; }
    } }) });
    const a = phone("phone-a"), b = phone("phone-b");
    const asked = updates.offer(ask, a);
    await inside.shut; // reading the release
    if (how === "boots again") updates.startOver("phone-a");
    else if (how === "a session ends") updates.ended("phone-a");
    else a.end();
    held.open();
    await assert.rejects(asked, how === "this session ends" ? /The session ended/ : refused("busy", /connected again/), how);
    assert.equal(updates.held(), 0, `${how}: no transfer is made`);
    assert.ok((await updates.offer(ask, b)).offer, `${how}: another phone is offered it`);
    if (how !== "this session ends") assert.ok((await updates.offer(ask, a)).offer, `${how}: the phone's next ask is`);
  }
});

test("a part being read when its phone boots again, or its session ends, is never handed over", { timeout: 20_000 }, async () => {
  for (const how of ["boots again", "a session ends", "this session ends"] as const) {
    const s = shelf(), held = gate(), inside = gate();
    let armed = false;
    const updates = makeAppUpdates(s.data, { open: hooked({ after: (at, handle) => armed && at.endsWith(".apk")
      ? gated(handle, async () => { armed = false; inside.open(); await held.shut; }) : undefined }) });
    const a = phone("phone-a"), b = phone("phone-b");
    const mine = (await updates.offer(ask, a)).offer!.transfer, theirs = (await updates.offer(ask, b)).offer!.transfer;
    armed = true;
    const part = updates.chunk(a, mine, 1);
    await inside.shut; // the part is being read
    if (how === "boots again") updates.startOver("phone-a");
    else if (how === "a session ends") updates.ended("phone-a");
    else a.end();
    held.open();
    await assert.rejects(part, how === "this session ends" ? /The session ended/ : refused("not-found", /no longer available/), how);
    assert.equal((await updates.chunk(b, theirs, 1)).bytes.length, UPDATE_PART, `${how}: another phone's download goes on`);
  }
});

// ── over the OS's private socket, as the line does ─────────

const LOCAL_KEY = "47".repeat(32), RESOURCE = "/os/api/app-line/local";

test("over the line: the word in boot, the offer, exact parts ending in { end: true }, one phone's transfer, and a session's end", { timeout: 120_000 }, async (t) => {
  const os = await sandbox();
  const socket = join(os.dir, "line", "sockets", "os.sock");
  if (Buffer.byteLength(socket) > 100) throw new Error("The phone test socket path is too long. Use a shorter TMPDIR (see the test's header).");
  const folder = join(os.dir, "data", "phone-app", "android");
  mkdirSync(folder, { recursive: true });
  const put = (bytes: Buffer, versionCode: number) => {
    writeFileSync(join(folder, APK), bytes);
    writeFileSync(join(folder, APK + ".sha256"), `${sha(bytes)}  ${APK}\n`);
    writeFileSync(join(folder, "latest.json"), latestFor(bytes, { versionCode }));
  };
  const uneven = apkBytes(3 * UPDATE_PART + 1234), even = apkBytes(2 * UPDATE_PART, 11);
  put(uneven, 20);
  const projectRoot = join(os.dir, "work"), builds = join(projectRoot, "Lantern", "Builds");
  mkdirSync(builds, { recursive: true });
  writeFileSync(join(builds, "Lantern sample.apk"), Buffer.from("PK\x03\x04made-up APK"));
  configure(os, (cfg) => {
    cfg.instance = { product: "Sample OS", owner: "Alex" };
    cfg.features = { appLine: true };
    cfg.appLine = { osSocket: socket };
    cfg.projects = { roots: [{ path: projectRoot, kind: "mine" }], shareBaseUrl: "https://projects.example.test" };
  });
  const server = await start(os, { BWOS_APP_LINE_LOCAL_KEY: LOCAL_KEY, BWOS_APP_LINE_DEV: "0" });
  let line: Awaited<ReturnType<typeof link>> | undefined;
  t.after(async () => { line?.ws.terminate(); await stop(server); rmSync(os.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

  async function link() {
    let ws!: Awaited<ReturnType<typeof connectLocal>>;
    for (let tries = 0; ; tries++) {
      try { ws = await connectLocal(socket, RESOURCE, "os", LOCAL_KEY); break; }
      catch (error) { if (tries >= 40) throw error; await new Promise((done) => setTimeout(done, 50)); }
    }
    const frames: any[] = [], waiting = new Set<() => void>();
    ws.on("message", (raw) => { frames.push(JSON.parse(raw.toString())); for (const check of waiting) check(); });
    let count = 0;
    const wait = (match: (frame: any) => boolean) => new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => { waiting.delete(check); reject(new Error("The test OS did not answer in time")); }, 15_000);
      function check() {
        const at = frames.findIndex(match);
        if (at < 0) return;
        clearTimeout(timer); waiting.delete(check); resolve(frames.splice(at, 1)[0]);
      }
      waiting.add(check); check();
    });
    const next = () => "f" + ++count;
    return {
      ws,
      async call(device: string, m: string, p: unknown) {
        const id = next();
        ws.send(JSON.stringify({ id, device, route: "home", req: { t: "req", id, m, p } }));
        return (await wait((f) => f.res?.id === id)).res;
      },
      async pull(device: string, transfer: string, seq: number) {
        const id = next();
        ws.send(JSON.stringify({ id, device, pull: { transfer, seq } }));
        return wait((f) => f.id === id);
      },
      send: (frame: unknown) => ws.send(JSON.stringify(frame)),
    };
  }
  const boot = (device: string) => line!.call(device, "boot", { protocol: 0, platform: "android", app: "test" });
  const update = async (device: string, p: unknown = ask) => line!.call(device, "app.update", p);
  async function projectInstall(device: string) {
    const page = await line!.call(device, "os.page", { area: "projects", path: "p/lantern/shelf/builds", can: ["buildcard"] });
    assert.equal(page.ok, true);
    const buildPage = await line!.pull(device, page.r.transfer, 0);
    assert.equal(buildPage.last, true);
    const card = JSON.parse(Buffer.from(buildPage.data, "base64").toString("utf8")).blocks.find((block: { kind: string }) => block.kind === "build");
    assert.ok(card?.file && card.open?.url.startsWith("https://projects.example.test/share/p/"));
    return new URL(card.open.url);
  }
  const installStatus = (url: URL) => new Promise<number | undefined>((resolve, reject) => {
    const req = request(os.base + url.pathname, { method: "HEAD", headers: { host: url.host }, signal: AbortSignal.timeout(10_000) }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on("error", reject);
    req.end();
  });

  line = await link();
  const booted = await boot("phone-a");
  assert.equal(booted.ok, true);
  assert.ok(booted.r.has.includes("appUpdate"), "the word is in boot's has");

  // Boot runs on a per-request copy of the production session. An Android page asked afterward still knows its platform.
  await projectInstall("phone-a");

  const first = await update("phone-a");
  assert.equal(first.ok, true);
  const offer = lineAnswer(first.r).offer as any;
  assert.ok(offer, "a newer build is offered");
  assert.deepEqual([offer.versionCode, offer.size, offer.sha256], [20, uneven.length, sha(uneven)]);

  // the line pulls 64 KiB parts until `last`, then asks past the end and is told `{ end: true }`
  const parts: Buffer[] = [];
  for (let seq = 0; seq < 4; seq++) {
    const frame = await line.pull("phone-a", offer.transfer, seq);
    assert.equal(frame.device, "phone-a");
    assert.equal(frame.error, undefined, JSON.stringify(frame.error));
    parts.push(Buffer.from(frame.data, "base64"));
    assert.equal(frame.last, seq === 3);
  }
  assert.deepEqual(parts.map((part) => part.length), [UPDATE_PART, UPDATE_PART, UPDATE_PART, 1234]);
  assert.ok(Buffer.concat(parts).equals(uneven));
  for (const seq of [4, 50]) {
    const end = await line.pull("phone-a", offer.transfer, seq);
    assert.deepEqual(Object.keys(end).sort(), ["device", "end", "id"]);
    assert.equal(end.end, true);
  }

  // one that ends exactly on a part: the second part is the last, and the third is `{ end: true }`
  put(even, 21);
  const exact = lineAnswer((await update("phone-a")).r).offer as any;
  assert.deepEqual([exact.versionCode, exact.size, exact.sha256], [21, even.length, sha(even)]);
  const zero = await line.pull("phone-a", exact.transfer, 0), one = await line.pull("phone-a", exact.transfer, 1);
  assert.deepEqual([Buffer.from(zero.data, "base64").length, zero.last, Buffer.from(one.data, "base64").length, one.last], [UPDATE_PART, false, UPDATE_PART, true]);
  assert.ok(Buffer.concat([Buffer.from(zero.data, "base64"), Buffer.from(one.data, "base64")]).equals(even));
  const two = await line.pull("phone-a", exact.transfer, 2);
  assert.equal(two.end, true);
  assert.equal(two.data, undefined);

  // up to date, and questions the OS refuses in plain words
  assert.deepEqual(lineAnswer((await update("phone-a", { ...ask, versionCode: 21 })).r), { offer: null });
  const ios = await update("phone-a", { ...ask, platform: "ios" });
  assert.deepEqual([ios.ok, lineError(ios.error).kind], [false, "off"]);
  const wrong = await update("phone-a", { ...ask, versionCode: 1.5 });
  assert.deepEqual(lineError(wrong.error), { kind: "failed", say: "This phone could not say which build it has." });

  // another phone can't pull it
  assert.equal((await boot("phone-b")).ok, true);
  const stolen = await line.pull("phone-b", exact.transfer, 0);
  assert.equal(lineError(stolen.error).kind, "not-found");
  assert.equal(stolen.data, undefined);

  // a phone that disconnects and connects again boots again, over the same OS socket: what it was offered before is
  // gone (the line lets no phone pull before its session's boot, bw-app packages/line-protocol host.ts), another's isn't
  const theirs = lineAnswer((await update("phone-b")).r).offer as any;
  const before = lineAnswer((await update("phone-a", { ...ask, versionCode: 20 })).r).offer as any;
  assert.equal(Buffer.from((await line.pull("phone-a", before.transfer, 0)).data, "base64").length, UPDATE_PART);
  assert.equal((await boot("phone-a")).ok, true);
  const replay = await line.pull("phone-a", before.transfer, 1);
  assert.equal(lineError(replay.error).kind, "not-found");
  assert.equal(replay.data, undefined);
  assert.equal(Buffer.from((await line.pull("phone-b", theirs.transfer, 1)).data, "base64").length, UPDATE_PART);

  // the line ends one phone's session: the other phone's transfer goes on
  line.send({ t: "cancel", device: "phone-a" });
  const kept = await line.pull("phone-b", theirs.transfer, 0);
  assert.equal(Buffer.from(kept.data, "base64").length, UPDATE_PART);

  // the line hangs up and connects again: the phones' sessions ended with it, and so did their transfers
  const install = await projectInstall("phone-b");
  assert.equal(await installStatus(install), 200);
  line.ws.terminate();
  line = await link();
  assert.equal(await installStatus(install), 410, "a revoked phone may have been removed while the OS could not hear the line");
  assert.equal((await boot("phone-b")).ok, true);
  const after = await line.pull("phone-b", theirs.transfer, 1);
  assert.equal(lineError(after.error).kind, "not-found");
  assert.equal(after.data, undefined);
  const fresh = lineAnswer((await update("phone-b", { ...ask, versionCode: 20 })).r).offer as any;
  assert.notEqual(fresh.transfer, theirs.transfer, "a fresh offer after asking again");
  assert.equal(Buffer.from((await line.pull("phone-b", fresh.transfer, 0)).data, "base64").length, UPDATE_PART);
});
