// The crew's browser in Web (server/agent-browser.ts): Camofox and its viewer have no key of their own, so this
// server is their only door. These hold what that door lets through.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IncomingMessage } from "node:http";

const dir = mkdtempSync(join(tmpdir(), "bwos-agent-browser-"));
writeFileSync(join(dir, "config.json"), JSON.stringify({
  host: "127.0.0.1", port: 4198, library: { root: join(dir, "lib") },
  hermes: { api: "", profiles: [{ id: "default", name: "Mira" }] },
  agentBrowser: { userId: "hermes_0a1b2c3d4e" },
}));
process.env.BWOS_CONFIG = join(dir, "config.json");
process.env.BWOS_DATA = join(dir, "data");
const ab = await import("../server/agent-browser.ts");
const { config } = await import("../server/config.ts");

test("on with a user id: Camofox and its viewer on this machine, named after the first agent", () => {
  const s = ab.settings()!;
  assert.equal(s.camofox.href, "http://127.0.0.1:9377/");
  assert.equal(s.view.href, "http://127.0.0.1:6080/");
  assert.equal(s.userId, "hermes_0a1b2c3d4e");
  assert.equal(s.name, "Mira");
});

test("never proxied off this machine, and a user id is a plain word", () => {
  const was = { ...config.agentBrowser! };
  try {
    for (const bad of [{ view: "http://192.168.50.13:6080" }, { camofox: "https://127.0.0.1:9377" }, { view: "http://example.com" }, { userId: "a/b" }, { userId: "" }]) {
      Object.assign(config.agentBrowser!, was, bad);
      assert.equal(ab.settings(), null, JSON.stringify(bad));
    }
  } finally { Object.assign(config.agentBrowser!, was); }
});

test("only the viewer's own files: plain relative paths of known kinds", () => {
  for (const ok of ["vnc.html", "app/ui.js", "core/rfb.js", "vendor/pako/lib/zlib/inflate.js", "app/styles/base.css", "app/locale/en.json", "app/sounds/bell.oga", "app/images/icons/novnc-192x192.png"])
    assert.equal(ab.viewFileOk(ok), true, ok);
  for (const bad of ["../etc/passwd", "app/../../x.js", ".git/config", "app/.hidden.js", "vnc", "run.sh", "app//ui.js", "/vnc.html", "websockify", "app/ui.js?x=1", "%2e%2e/x.js"])
    assert.equal(ab.viewFileOk(bad), false, bad);
});

test("the viewer's socket gets its own path and host and the handshake only: never the OS cookie", () => {
  const req = { headers: {
    host: "os.example.com", cookie: "bwos=secret-token", authorization: "Bearer x", origin: "https://os.example.com",
    upgrade: "websocket", connection: "Upgrade", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-version": "13", "sec-websocket-protocol": "binary",
  } } as unknown as IncomingMessage;
  const text = ab.upstreamRequest(req, new URL("http://127.0.0.1:6080"));
  assert.match(text, /^GET \/websockify HTTP\/1\.1\r\nHost: 127\.0\.0\.1:6080\r\n/);
  for (const keep of ["upgrade: websocket", "connection: Upgrade", "sec-websocket-key: dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-version: 13", "sec-websocket-protocol: binary"]) assert.ok(text.includes(keep), keep);
  for (const drop of ["secret-token", "Bearer", "origin", "os.example.com"]) assert.equal(text.includes(drop), false, drop);
  assert.ok(text.endsWith("\r\n\r\n"));
});

test("what's typed opens as Web's Chrome would: an address, a name, or a search; nothing but web addresses", () => {
  assert.equal(ab.addressFor("https://discord.com/login"), "https://discord.com/login");
  assert.equal(ab.addressFor("instagram.com"), "https://instagram.com");
  assert.equal(ab.addressFor("bruce works os"), "https://www.google.com/search?q=bruce%20works%20os");
  assert.equal(ab.addressFor(""), "https://www.google.com");
  for (const bad of ["javascript:alert(1)", "file:///etc/passwd", "chrome://settings", "about:config"]) assert.throws(() => ab.addressFor(bad), /Only web addresses/, bad);
});
