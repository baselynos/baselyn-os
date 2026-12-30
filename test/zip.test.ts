import { test } from "node:test";
import assert from "node:assert/strict";
import { createWriteStream, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { finished } from "node:stream/promises";
import { fileCrc32, writeZip, zipLength, type ZipEntry } from "../server/zip.ts";

// the archive is checked with the unzip command; a machine without it (Mira's VM) skips these two, saying why
const UNZIP = (() => { try { execFileSync("unzip", ["-v"], { stdio: "ignore" }); return false; } catch { return "unzip isn't installed on this machine"; } })();

async function build(forceZip64: boolean) {
  const dir = mkdtempSync(join(tmpdir(), "bwos-zip-"));
  const big = randomBytes(3 * 1024 * 1024 + 17);
  writeFileSync(join(dir, "clip.bin"), big);
  writeFileSync(join(dir, "empty.txt"), "");
  const entries: ZipEntry[] = [
    { name: "script.md", data: Buffer.from("# Script — AI Didn’t Replace Me\n", "utf8") },
    { name: "media/05-video-clips/raw/b-roll/clip.bin", abs: join(dir, "clip.bin"), size: big.length, crc: await fileCrc32(join(dir, "clip.bin")) },
    { name: "media/empty.txt", abs: join(dir, "empty.txt"), size: 0, crc: 0 },
  ];
  const out = join(dir, forceZip64 ? "z64.zip" : "plain.zip");
  const ws = createWriteStream(out);
  const n = await writeZip(ws, entries, { forceZip64 });
  ws.end();
  await finished(ws);
  return { dir, out, n, entries, big };
}

for (const force of [false, true]) {
  test(`zip ${force ? "(forced ZIP64)" : ""} — exact length, valid for unzip and Python, bytes intact`, { skip: UNZIP }, async () => {
    const { dir, out, n, entries, big } = await build(force);
    assert.equal(n, zipLength(entries, force), "streamed bytes = predicted Content-Length");
    assert.equal(statSync(out).size, n);
    execFileSync("unzip", ["-tq", out]); // throws on a bad archive/CRC
    const py = execFileSync("python3", ["-c", `import zipfile,sys,hashlib
z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None
print("|".join(n.filename for n in z.infolist())); print(hashlib.sha256(z.read("media/05-video-clips/raw/b-roll/clip.bin")).hexdigest())`, out]).toString().trim().split("\n");
    assert.equal(py[0], "script.md|media/05-video-clips/raw/b-roll/clip.bin|media/empty.txt");
    assert.equal(py[1], createHash("sha256").update(big).digest("hex"));
    execFileSync("unzip", ["-q", out, "script.md", "-d", join(dir, "x")]);
    assert.equal(readFileSync(join(dir, "x", "script.md"), "utf8"), "# Script — AI Didn’t Replace Me\n");
    if (process.platform === "darwin") { // what Finder's Archive Utility uses — strict about ZIP64
      execFileSync("ditto", ["-x", "-k", out, join(dir, "d")]);
      assert.equal(createHash("sha256").update(readFileSync(join(dir, "d", "media/05-video-clips/raw/b-roll/clip.bin"))).digest("hex"), createHash("sha256").update(big).digest("hex"));
    }
  });
}

test("zip refuses a file that changed size mid-stream (no silently-corrupt archive)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bwos-zip-"));
  writeFileSync(join(dir, "a.bin"), randomBytes(1000));
  const ws = createWriteStream(join(dir, "bad.zip")).on("error", () => {});
  await assert.rejects(writeZip(ws, [{ name: "a.bin", abs: join(dir, "a.bin"), size: 2000, crc: 0 }]), /changed size/);
  ws.destroy();
  const ws2 = createWriteStream(join(dir, "bad2.zip")).on("error", () => {});
  await assert.rejects(writeZip(ws2, [{ name: "a.bin", abs: join(dir, "a.bin"), size: 1000, crc: 12345 }]), /checksum/);
  ws2.destroy();
});
