// In the desktop app, a site from the OS's own lists opens in the app's browser on the person's computer, except an
// address on the OS's own machine (an agent's dev server at localhost:3000): the app's browser would reach the
// computer itself there, so those always open in the server's streamed Chrome. The address is worked out once
// (siteAddress) and that one result decides the browser and is the address opened.
import { test } from "node:test";
import assert from "node:assert/strict";
const { isServerLocal, siteAddress, siteTarget } = await import("../src/lib/desktopPane.ts");

const BASE = "https://os.example.com/";

test("a site-list entry's real address: this machine's names over http, never a path on the OS", () => {
  for (const [raw, want] of [
    ["localhost", "http://localhost/"],
    ["localhost:3000", "http://localhost:3000/"],
    ["localhost:3000/app?x=1", "http://localhost:3000/app?x=1"],
    ["127.0.0.1", "http://127.0.0.1/"],
    ["127.0.0.1:8080", "http://127.0.0.1:8080/"],
    ["[::1]:5173", "http://[::1]:5173/"],
    ["192.168.50.13:3000", "http://192.168.50.13:3000/"],
    ["http://localhost:3000", "http://localhost:3000/"],
    ["https://github.com/x", "https://github.com/x"],
    ["example.com", "https://example.com/"],
    ["/os/login", "https://os.example.com/os/login"],
  ]) assert.equal(siteAddress(raw, BASE), want, raw);
  for (const raw of ["", "javascript:alert(1)", "file:///etc/passwd"]) assert.equal(siteAddress(raw, BASE), null, raw);
});

test("addresses on the server's own machine are server-local", () => {
  for (const u of ["http://localhost:3000", "http://localhost", "localhost:3000", "http://127.0.0.1:8080/app", "http://127.9.9.9", "http://[::1]:5173", "http://app.localhost:3000", "http://0.0.0.0:4100"])
    assert.equal(isServerLocal(u, BASE), true, u);
  for (const u of ["https://github.com", "http://192.168.50.13:3000", "https://os.example.com", "http://localhost.evil.com", "http://127.0.0.1.nip.io", "https://example.com/localhost", "/os/login"])
    assert.equal(isServerLocal(u, BASE), false, u);
});

test("in the desktop app: the server's own addresses go to the stream with their real address, everything else to the app's browser", () => {
  assert.deepEqual(siteTarget("localhost", true, BASE), { where: "server", url: "http://localhost/" });
  assert.deepEqual(siteTarget("localhost:3000", true, BASE), { where: "server", url: "http://localhost:3000/" });
  assert.deepEqual(siteTarget("http://127.0.0.1:9/comfy", true, BASE), { where: "server", url: "http://127.0.0.1:9/comfy" });
  assert.deepEqual(siteTarget("[::1]:8000", true, BASE), { where: "server", url: "http://[::1]:8000/" });
  assert.deepEqual(siteTarget("https://example.com", true, BASE), { where: "here", url: "https://example.com/" });
  assert.deepEqual(siteTarget("192.168.50.13:3000", true, BASE), { where: "here", url: "http://192.168.50.13:3000/" });
  assert.equal(siteTarget("javascript:alert(1)", true, BASE), null);
});

test("without the desktop app, everything goes to the stream", () => {
  for (const u of ["http://localhost:3000", "https://example.com", "http://192.168.50.13:3000"]) assert.equal(siteTarget(u, false, BASE)?.where, "server", u);
});
