// Android app updates on the development line (BWOS_APP_LINE_DEV, the phone talking to the OS's socket itself): an
// update's APK still comes in exact 64 KiB parts and still ends with `{ end: true }`, also when it ends exactly on a
// part, while every other download there keeps that line's own ending (an empty part marked last). The line's own way
// is in app-line-android-update.test.ts.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { phone, type Phone } from "./phone-pages/demo.ts";

const PART = 65_536, APK = "bruce-works-0.1.0-build20-abc1234.apk";
const apk = Buffer.alloc(PART);
for (let at = 0, block = 0; at < PART; at += 32, block++) createHash("sha256").update(`dev:${block}`).digest().copy(apk, at);
const sha = createHash("sha256").update(apk).digest("hex");

let os: Phone;
before(async () => {
  os = await phone({
    seed(box) {
      const folder = join(box.dir, "data", "phone-app", "android");
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, APK), apk);
      writeFileSync(join(folder, APK + ".sha256"), `${sha}  ${APK}\n`);
      writeFileSync(join(folder, "latest.json"), JSON.stringify({ versionCode: 20, versionName: "0.1.0", file: APK, sha256: sha }));
    },
  });
});
after(() => os?.stop());

test("an APK of exactly 64 KiB: one whole part marked last, then { end: true }", { timeout: 60_000 }, async () => {
  const answer = await os.call("app.update", { platform: "android", versionCode: 19, versionName: "0.1.0" });
  assert.ok(answer.ok && answer.r.offer, JSON.stringify(answer));
  const { transfer, size, sha256 } = answer.r.offer;
  assert.deepEqual([size, sha256], [PART, sha]);
  const first = await os.pullFrame(transfer, 0);
  assert.deepEqual([Buffer.from(first.data, "base64").length, first.last], [PART, true]);
  assert.ok(Buffer.from(first.data, "base64").equals(apk));
  for (const seq of [1, 9]) {
    const end = await os.pullFrame(transfer, seq);
    assert.deepEqual(Object.keys(end).sort(), ["device", "end", "id"], JSON.stringify(end));
    assert.equal(end.end, true);
  }
});

test("other downloads on the development line end as they always have", { timeout: 60_000 }, async () => {
  const area = (await os.areas()).find((one) => one.page);
  assert.ok(area, "a place with a phone page");
  const page = await os.call("os.page", { area: area.id });
  assert.ok(page.ok && "transfer" in page.r);
  const transfer = page.r.transfer;
  let seq = 0;
  for (let frame = await os.pullFrame(transfer, seq); !frame.last; frame = await os.pullFrame(transfer, ++seq)) assert.ok(seq < 64);
  const past = await os.pullFrame(transfer, seq + 1);
  assert.deepEqual([past.data, past.last, past.end], ["", true, undefined]);
});
