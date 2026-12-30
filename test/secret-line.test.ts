// A /secret line never becomes chat (src/lib/secret-line.ts): the rule every web box and server entry uses, and the
// /secret command's first-word name (nothing after it is kept).
import { test } from "node:test";
import assert from "node:assert/strict";
import { holdsPrivateReplyLine, holdsSecretLine, SECRET_NOT_CHAT, secretCommand, secretLineCommand, SEND_WORDS } from "../src/lib/secret-line.ts";

test("read-aloud and Jot hold private commands inside quotes, lists and code", () => {
  for (const separator of ["\v", "\f", "\u0085", "\r\n", "\u2028", "\u2029"]) {
    assert.ok(holdsPrivateReplyLine("Sample prose." + separator + "\u200b\u00a0＞\u3000| 1. + **/secret** SAMPLE"));
  }
  for (const text of ["`/secret` SAMPLE", "> @Sample /queue /secret SAMPLE", "2) /secret SAMPLE", "# /secret"]) {
    assert.ok(holdsPrivateReplyLine(text));
  }
  for (const text of ["Sample prose about `/secret`.", "> /api/secret", "1. /secrets", "2) /secretary", "+ /secret-file", "/secret_path"]) {
    assert.equal(holdsPrivateReplyLine(text), false);
  }
});

test("/secret NAME extra: only the first word is the name; the rest is noticed, never kept", () => {
  const pasted = "/secret stripe key EAAAmadeupvalue-0123456789";
  const c = secretCommand(pasted)!;
  assert.equal(c.name, "STRIPE");
  assert.equal(c.extra, true);
  assert.ok(!JSON.stringify(c).includes("EAAA"), "the extra words aren't in what comes back");
  assert.deepEqual(secretCommand("/secret MADE_UP_KEY"), { name: "MADE_UP_KEY", extra: false });
  assert.deepEqual(secretCommand("/secret"), { name: "", extra: false });
  assert.equal(secretCommand("/steer go on"), null);
});

test("a /secret line anywhere in a box, behind any send word, is held: never chat, never a draft", () => {
  // the composer's own send words, taken from the code (src/views/comms.tsx runCommand uses this list)
  assert.deepEqual([...SEND_WORDS], ["/steer", "/interrupt", "/now", "/queue"]);
  const hits = [
    "/secret", "/secret MADE_UP_KEY", "/SECRET made up value", "/Secret\tX", "   /secret X v", "\u00a0/secret X",
    // wrapped once, wrapped twice, every send word, any case, any spacing
    "/queue /secret X made-up-value", "/steer /secret X", "/interrupt /secret X", "/now /secret X", "/QUEUE   /Secret X",
    "/queue /steer /secret X v", "/now /queue /interrupt /secret", "/queue/secret X",
    // a slash word the composer doesn't know goes out as plain text, so it wraps a /secret line just the same
    "/btw /secret X v", "/made-up-word /secret X",
    // an @name in front only says who it goes to (Channels, Rooms)
    "@Mira /secret X v", "@Mira @Otto /queue /secret X", "@Mira/secret X",
    // on a second or later line, whatever line break
    "hello\n/secret X v", "hello\r\n  /queue /secret X", "a\rb\n\n/secret", "a\u2028/secret x", "a\u2029/secret", "a\v/secret", "a\f/secret", "a\u0085/secret",
    "line one\nline two\n/steer /secret X v\nline four",
    // a character with no width in front (a pasted line can start with one) hides nothing
    "\u200b/secret X v", "\ufeff/queue \u200d/secret X", "hello\n\u2060/secret X",
  ];
  const misses = [
    "", "secret", "/secretary", "/secrets X", "/secret_key X", "/secret-key", "a /secret x", "say /secret X", "/queue /secretary",
    "/queue tell me the /secret", "hello\nsay /secret X", "`/secret X`", "> /secret X", "/secret\u200bX", "@Mira hello /secret X", "a@b /secret",
    // a path is not a line of slash words: ordinary chat about one is never taken for a secret
    "/api/secret returns 404", "/usr/bin/secret", "/etc/secret", "see\n/os/api/secret broke again", "/made-up-word/secret X",
  ];
  for (const t of hits) assert.equal(holdsSecretLine(t), true, `held: ${JSON.stringify(t)}`);
  for (const t of misses) assert.equal(holdsSecretLine(t), false, `not held: ${JSON.stringify(t)}`);
  assert.equal(holdsSecretLine(undefined as unknown as string), false);
  // the private box opens for the name on the line that holds it; nothing after the name is kept, and other words
  // anywhere in the box count as more than the name
  assert.deepEqual(secretLineCommand("/queue /secret made_up_key ZQXmade-up"), { name: "MADE_UP_KEY", extra: true });
  assert.deepEqual(secretLineCommand("/steer /now /secret MADE_UP_KEY"), { name: "MADE_UP_KEY", extra: false });
  assert.deepEqual(secretLineCommand("@Mira /secret MADE_UP_KEY"), { name: "MADE_UP_KEY", extra: false });
  assert.deepEqual(secretLineCommand("hello there\n/secret MADE_UP_KEY"), { name: "MADE_UP_KEY", extra: true });
  assert.deepEqual(secretLineCommand("/secret"), { name: "", extra: false });
  assert.equal(secretLineCommand("/secretary x"), null);
  assert.ok(!JSON.stringify(secretLineCommand("/queue /secret K ZQXmade-up")).includes("ZQX"));
  // the fixed words, with no dash or emoji
  assert.equal(SECRET_NOT_CHAT, "A secret doesn't go in chat. Nothing was sent. Open the agent's own chat and type /secret to use the private box.");
  // a long line of slash words never takes long (the server checks up to 100 KB)
  const t0 = performance.now();
  assert.equal(holdsSecretLine("/a".repeat(50_000) + " x"), false);
  assert.equal(holdsSecretLine("/a ".repeat(30_000) + "/secret"), true);
  assert.equal(holdsSecretLine("@a".repeat(50_000) + " x"), false);
  assert.ok(performance.now() - t0 < 500, "linear");
});
