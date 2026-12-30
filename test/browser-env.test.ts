// Web's Chrome on the virtual display must not inherit a desktop's Wayland session (a family VM: the OS ran under the same
// user as its Ubuntu desktop). With WAYLAND_DISPLAY set, Chrome drew on that screen and the stream got no frames.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "bwos-browser-env-"));
writeFileSync(join(dir, "config.json"), JSON.stringify({ host: "127.0.0.1", port: 4199, library: { root: join(dir, "lib") } }));
process.env.BWOS_CONFIG = join(dir, "config.json");
process.env.BWOS_DATA = join(dir, "data");
const { xvfbEnv, chromeEnv } = await import("../server/browser.ts");
const { config } = await import("../server/config.ts");

test("Chrome on the virtual display drops the desktop's Wayland session and uses our display", () => {
  const env = xvfbEnv({ PATH: "/usr/bin", DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-0", XDG_SESSION_TYPE: "wayland", HOME: "/home/k" });
  assert.equal(env.DISPLAY, ":97");
  assert.equal("WAYLAND_DISPLAY" in env, false);
  assert.equal("XDG_SESSION_TYPE" in env, false);
  assert.equal(env.PATH, "/usr/bin");
  assert.equal(env.HOME, "/home/k");
});

test("a host with no desktop session is unchanged apart from DISPLAY", () => {
  assert.deepEqual(xvfbEnv({ PATH: "/usr/bin" }), { PATH: "/usr/bin", DISPLAY: ":97" });
});

// Cloudflare stopped every protected site at "Just a moment…" while Chrome said UTC (Mira's VM clock) and the internet
// address said San Diego; with the owner's zone it let the same Chrome through (2026-11-15).
test("Chrome runs on the owner's time zone, not the server's", () => {
  const env = chromeEnv(true, "America/Los_Angeles", { PATH: "/usr/bin", TZ: "UTC", WAYLAND_DISPLAY: "wayland-0" });
  assert.equal(env.TZ, "America/Los_Angeles");
  assert.equal(env.DISPLAY, ":97");
  assert.equal("WAYLAND_DISPLAY" in env, false);
  assert.equal(chromeEnv(false, "America/Chicago", { PATH: "/usr/bin" }).TZ, "America/Chicago");
  assert.deepEqual(chromeEnv(false, "", { PATH: "/usr/bin" }), { PATH: "/usr/bin" });
});

test("the browser's time zone defaults to the owner's (jot.timezone), else Los Angeles", () => {
  assert.equal(config.browser.timezone, "America/Los_Angeles");
});
