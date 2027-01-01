// What goes to the core-release mirror (baselynos/os-core) carries no house details: no home address, machine, login or family name from deploy/vm/core-leak-patterns, in any file
// deploy/vm/publish-core-release.sh would publish. The same check runs there and refuses the publish; this one fails
// first, before a push, and names the file and line. Both lists live in deploy/vm/, which is never published, so this
// test skips itself inside the mirror.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

const REPO = resolve(import.meta.dirname, "..");
const PATTERNS = join(REPO, "deploy", "vm", "core-leak-patterns");
const HOUSE_ONLY = join(REPO, "deploy", "vm", "core-house-only");
const LICENSE_LINE = join(REPO, "deploy", "vm", "core-license-line");

const lines = (file: string) =>
  readFileSync(file, "utf8").split("\n").map((l) => l.replace(/#.*$/, "").trim()).filter(Boolean);

test("nothing bound for the core release names a house address, machine or person", {
  skip: (!existsSync(PATTERNS) || !existsSync(join(REPO, ".git"))) && "the house lists aren't in this checkout (the core mirror)",
}, () => {
  // grep -E patterns; the ones in the file use only what JavaScript reads the same way ([], (), |, \.).
  const patterns = readFileSync(PATTERNS, "utf8").split("\n").filter((l) => l.trim() && !/^\s*#/.test(l)).map((p) => new RegExp(p));
  assert.ok(patterns.length >= 5, "the leak patterns file has its patterns");
  const house = lines(HOUSE_ONLY).map((p) => p.replace(/\/$/, ""));
  // The publish swaps in docs/CORE-AGENTS.md and docs/CORE-README.md for the house AGENTS.md and README.md.
  const swapped = (["AGENTS.md", "README.md"] as const).filter((f) => existsSync(join(REPO, "docs", `CORE-${f}`)));
  const isHouse = (f: string) => (swapped as readonly string[]).includes(f) || house.some((p) => f === p || f.startsWith(p + "/"));
  const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: REPO, encoding: "utf8" }).split("\0").filter(Boolean);
  const hits: string[] = [];
  for (const f of files) {
    if (isHouse(f)) continue;
    if (patterns.some((p) => p.test(f))) { hits.push("private file name"); continue; }
    const abs = join(REPO, f);
    let buf: Buffer;
    try { if (!statSync(abs).isFile()) continue; buf = readFileSync(abs); } catch { continue; }
    if (buf.subarray(0, 8000).includes(0)) continue; // binary, as grep -I
    const text = buf.toString("utf8").split("\n");
    const own = f === "LICENSE" ? text.indexOf(lines(LICENSE_LINE)[0]) : -1; // (the license names its owner, in these words and once)
    text.forEach((line, i) => { if (i !== own) for (const re of patterns) if (re.test(line)) hits.push(`${f}:${i + 1}`); });
  }
  assert.deepEqual(hits, [], "house details in files the core release publishes: move them to a house-only file (deploy/vm/core-house-only) or use a placeholder");
});

test("the house-only list names only paths inside the repo, and deploy/vm/ is on it", { skip: !existsSync(HOUSE_ONLY) && "the house lists aren't in this checkout (the core mirror)" }, () => {
  const house = lines(HOUSE_ONLY);
  assert.ok(house.includes("deploy/vm/"));
  for (const p of house) assert.ok(!p.startsWith("/") && !p.includes(".."), p);
});

test("release excludes operator screenshots and portraits", {
  skip: !existsSync(PATTERNS) && "private release policy is outside the mirror",
}, () => {
  const house = lines(HOUSE_ONLY);
  for (const dir of ["docs/screens/", "off/", "public/brand/"]) assert.ok(house.includes(dir), dir);
});
