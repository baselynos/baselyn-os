// Link previews (server/unfurl.ts) and the address check they share with Kitchen's product pictures (server/public-ip.ts):
// an address on this machine or the home network written in one of IPv6's other spellings (an IPv4-mapped address in
// hex or in full, the old IPv4-compatible form, NAT64) is still refused, at the link and where the connection is made.
// Failed before Kitchen round four's fix pass 1 (Astra A-H1): those spellings passed as public. Made-up addresses only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sandbox, useSandbox } from "./helpers.ts";

const box = await sandbox();
useSandbox(box);
const U = await import("../server/unfurl.ts");

test("A-H1: link previews refuse the home network and this machine in every IPv6 spelling", async () => {
  // 192.168.50.13 and 127.0.0.1 as ::ffff: in hex, in full, the IPv4-compatible form and NAT64
  const inside = ["::ffff:c0a8:320d", "0:0:0:0:0:ffff:c0a8:320d", "::ffff:7f00:1", "::c0a8:320d", "64:ff9b::c0a8:320d", "64:ff9b::7f00:1", "fe80::1"];
  for (const ip of inside) assert.equal(U.blockedIp(ip), true, ip);
  for (const ip of ["8.8.8.8", "2607:f8b0:4005:80a::200e"]) assert.equal(U.blockedIp(ip), false, ip);
  for (const ip of ["::ffff:7f00:1", "::ffff:c0a8:320d", "64:ff9b::7f00:1"]) {
    await assert.rejects(U.fencedGet(`http://[${ip}]/`, { timeoutMs: 2000 }), /private address/, ip);
  }
});

// Messages' fix list G4: the same strict check for every address a name resolves to, on the page's own fetch and on the
// picture fetches (a preview's thumbnail, and the small picture Messages keeps for itself). The resolver is a stand-in, so
// nothing is looked up or reached.
test("G4: a name that resolves into this machine or the home network, in any IPv6 spelling, is refused for pages and pictures", async () => {
  const { createRequire, syncBuiltinESMExports } = await import("node:module");
  const dns = createRequire(import.meta.url)("node:dns");
  const real = dns.lookup;
  let answer = "::ffff:7f00:1", asked = 0;
  (dns as any).lookup = (_host: string, opts: any, cb: any) => {
    asked++;
    const list = [{ address: answer, family: answer.includes(":") ? 6 : 4 }];
    if (typeof opts === "function") return opts(null, list[0].address, list[0].family);
    return opts?.all ? cb(null, list) : cb(null, list[0].address, list[0].family);
  };
  syncBuiltinESMExports();
  try {
    for (const ip of ["::ffff:7f00:1", "::ffff:c0a8:320d", "0:0:0:0:0:ffff:c0a8:320d", "::c0a8:320d", "64:ff9b::c0a8:320d", "fe80::1", "192.168.50.13"]) {
      answer = ip;
      // (each one really asks the resolver: the refusal is at its answer, not before)
      let was = asked;
      await assert.rejects(U.fencedGet("https://pictures.example/a.png", { timeoutMs: 2000 }), /private address/, ip);
      assert.ok(asked > was, `the page's name was resolved, ${ip}`);
      was = asked;
      assert.equal(await U.imageData("https://pictures.example/a.png", "https://pictures.example/"), null, `Messages' picture, ${ip}`);
      assert.ok(asked > was, `the picture's name was resolved, ${ip}`);
      was = asked;
      assert.equal(await U.youtubeThumb(`abcdefghij${ip.length % 10}`), null, `a video's thumbnail, ${ip}`);
      assert.ok(asked > was, `the thumbnail's name was resolved, ${ip}`);
    }
  } finally {
    (dns as any).lookup = real;
    syncBuiltinESMExports();
  }
});
