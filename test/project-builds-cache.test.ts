// A build's fingerprint (SHA-256) is read from the file once per version of it: kept by the opened file's identity,
// length and times (server/files.ts openReal cacheKey), so a second look reads nothing, and a changed file is read again.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { sandbox, useSandbox } from "./helpers.ts";

const box = await sandbox();
useSandbox(box);
const { openPublicFile } = await import("../server/files.ts");
const builds = await import("../server/project-builds.ts");
after(() => rmSync(box.dir, { recursive: true, force: true }));

test("a file's fingerprint is worked out once per version, from the opened file", async () => {
  const dir = join(box.dir, "Builds");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "app.apk"), one = Buffer.concat([Buffer.from("PK\x03\x04"), randomBytes(300_000)]);
  writeFileSync(path, one);
  const look = async () => { const f = openPublicFile(path, dir, true); try { return await builds.fingerprint(f); } finally { f.close(); } };
  const start = builds.fingerprintReads();
  const [a, b] = await Promise.all([look(), look()]); // two at once: one read
  assert.equal(a, createHash("sha256").update(one).digest("hex"));
  assert.equal(b, a);
  assert.equal(await look(), a);
  assert.equal(builds.fingerprintReads() - start, 1);
  const two = Buffer.concat([Buffer.from("PK\x03\x04"), randomBytes(300_000)]);
  writeFileSync(path, two);
  assert.equal(await look(), createHash("sha256").update(two).digest("hex"));
  assert.equal(builds.fingerprintReads() - start, 2);
});
