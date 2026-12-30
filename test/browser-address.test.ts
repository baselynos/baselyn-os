// The streamed browser's address bar: what was typed becomes an address (server/browser.ts addressFor). An address
// on the OS's own machine (an agent's dev server) or a bare IP with a port opens over http instead of being searched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "bwos-browser-address-"));
writeFileSync(join(dir, "config.json"), JSON.stringify({ host: "127.0.0.1", port: 4199, library: { root: join(dir, "lib") } }));
process.env.BWOS_CONFIG = join(dir, "config.json");
process.env.BWOS_DATA = join(dir, "data");
const { addressFor } = await import("../server/browser.ts");

test("this machine and private-network addresses, with or without a port, open over http", () => {
  for (const [typed, want] of [
    ["localhost:3000", "http://localhost:3000"],
    ["localhost", "http://localhost"],
    ["localhost:5173/app?x=1", "http://localhost:5173/app?x=1"],
    ["127.0.0.1:8080", "http://127.0.0.1:8080"],
    ["192.168.50.13:4100", "http://192.168.50.13:4100"],
    ["10.0.0.5", "http://10.0.0.5"],
    ["[::1]:3000", "http://[::1]:3000"],
    [" localhost:3000 ", "http://localhost:3000"],
    ["172.16.0.9:9000", "http://172.16.0.9:9000"],
    ["100.101.102.103:3000", "http://100.101.102.103:3000"],
    ["169.254.1.1", "http://169.254.1.1"],
  ]) assert.equal(addressFor(typed), want, typed);
});

test("a public IP address typed without a scheme goes to https, exactly as before", () => {
  assert.equal(addressFor("8.8.8.8"), "https://8.8.8.8");
  assert.equal(addressFor("8.8.8.8:8443"), "https://8.8.8.8:8443");
  assert.equal(addressFor("1.2.3.4/path"), "https://1.2.3.4/path");
  assert.equal(addressFor("172.32.0.1"), "https://172.32.0.1");
  assert.equal(addressFor("100.128.0.1"), "https://100.128.0.1");
});

test("everything else is as it was: a scheme kept, a dotted name over https, the rest searched", () => {
  assert.equal(addressFor("https://github.com/x"), "https://github.com/x");
  assert.equal(addressFor("http://localhost:3000"), "http://localhost:3000");
  assert.equal(addressFor("github.com"), "https://github.com");
  assert.equal(addressFor("os.example.com"), "https://os.example.com");
  assert.equal(addressFor("cat videos"), "https://www.google.com/search?q=cat%20videos");
  assert.equal(addressFor("weather"), "https://www.google.com/search?q=weather");
  assert.equal(addressFor("localhost is down"), "https://www.google.com/search?q=localhost%20is%20down");
  assert.equal(addressFor("localhost.evil.com"), "https://localhost.evil.com");
});
