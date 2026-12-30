// A request that spells out a web-service call ("PATCH /zones/…") can be answered from the phone: the route is not a
// file to open first. A real path, a link or a named file still sends the owner to the OS.
import assert from "node:assert/strict";
import { test } from "node:test";
import { reviewElsewhere } from "../server/app-line/today.ts";

test("a web-service route is not a file to look at first; paths, links and named files still are", () => {
  const ask = "Tap Go to add the sender.\n\nExact request (no credentials):\nPATCH /zones/0123456789abcdef0123456789abcdef/dns_records/fedcba9876543210fedcba9876543210\n{\"content\":\"v=spf1 include:_spf.example.net ~all\"}";
  assert.equal(reviewElsewhere(ask), false);
  assert.equal(reviewElsewhere("POST /accounts/abc/email/routing/addresses"), false);
  for (const still of [
    "Send /home/sample/flyer-notes to the printer", "PATCH /zones/abc then read ~/notes", "GET /files/flyer.pdf",
    "POST https://example.net/hook", "PATCH //example.net/zones", "patch /etc/hosts with the new line",
    "PATCH /zones/abc and /srv/site too", "DELETE /", "See ./plan", "MEDIA:1", "[redacted token]"])
    assert.equal(reviewElsewhere(still), true, still);
});
