// The Security Check's checker (server/security-check/checker.py, its own Python tests) and the OS's side of one run
// (server/security-check.ts), with a stand-in for the checker: nothing here reaches the internet.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const home = mkdtempSync(join(tmpdir(), "bwos-security-"));
Object.assign(process.env, { NODE_ENV: "test", HOME: home, BWOS_SECURITY_CHECKER: here("./security-check/stand-in.py"), BWOS_SECURITY_MS: "2500", BWOS_TOKEN: "a-secret-of-the-os" });
const { checkSite, siteName } = await import("../server/security-check.ts");
const { python3 } = await import("../server/python3.ts");
const python = python3();
const skip = python ? false : "no Python 3 here";
after(() => rmSync(home, { recursive: true, force: true }));

test("the checker's own tests", { skip }, async () => {
  const { stderr } = await promisify(execFile)(python!, ["-I", "-B", here("./security-check/test_checker.py")], { timeout: 120_000 });
  assert.match(stderr, /\nOK\b/);
});

test("the checker names no house, and says who it is", () => {
  const text = readFileSync(here("../server/security-check/checker.py"), "utf8");
  assert.match(text, /BaselynSecurityCheck/);
});

test("an address is one public name, however it's typed", () => {
  for (const [typed, name] of [["harborbakery.com", "harborbakery.com"], [" https://www.HarborBakery.com/menu?x=1#top ", "www.harborbakery.com"], ["http://harborbakery.com.", "harborbakery.com"], ["bäckerei.example.de", "xn--bckerei-5wa.example.de"]])
    assert.equal(siteName(typed), name);
  for (const typed of ["", "  ", undefined, 7, "localhost", "192.168.50.4", "http://[::1]/", "0x7f.1", "2130706433", "harborbakery.com:8443", "https://pat:pw@harborbakery.com", "ftp://harborbakery.com", "javascript:alert(1)", "file:///etc/passwd", "a..b.com", "-x.com", "x".repeat(600) + ".com", "printer.7"])
    assert.throws(() => siteName(typed), /Type the website’s address/, String(typed));
});

test("one run: only the checker's own words come back, never the site's", { skip }, async () => {
  const run = await checkSite("harborbakery.test");
  assert.deepEqual([run.site, run.score, run.band, run.items.length, run.fixes.map((f) => f.code)], ["harborbakery.test", 71, "Needs work", 4, ["dmarc", "headers"]]);
  assert.ok(!JSON.stringify(run).includes("WORDS FROM THE SITE"));
  assert.deepEqual(Object.keys(run).sort(), ["at", "band", "fixes", "id", "items", "score", "site"]);
});

test("what doesn't look right is held to shape, or is no answer", { skip }, async () => {
  const odd = await checkSite("odd.test");
  assert.deepEqual([odd.score, odd.band.length, odd.items], [null, 60, [{ code: "https", label: "HTTPS", group: "Website", status: "unknown", fact: "line one" }]]);
  assert.deepEqual(odd.fixes.map((f) => [f.code, f.gain]), [["https", 0]]);
  await assert.rejects(checkSite("refused.test"), /can’t be checked: it isn’t on the public internet\./);
  for (const site of ["crash.test", "other.test", "loud.test"]) await assert.rejects(checkSite(site), /stopped without an answer/, site);
});

test("too slow, or stopped: it goes, and so does anything it started", { skip }, async () => {
  const gone = async () => {
    const pid = Number(readFileSync(join(home, "slow.pid"), "utf8"));
    for (let i = 0; i < 40; i++) { try { process.kill(pid, 0); } catch { return true; } await new Promise((r) => setTimeout(r, 50)); }
    return false;
  };
  await assert.rejects(checkSite("slow.test"), /took too long/);
  assert.ok(await gone());
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 700);
  await assert.rejects(checkSite("slow.test", stop.signal), /was stopped/);
  assert.ok(await gone());
});
