// What hides keys and passwords (server/redact.ts) reads a line once, however long it is and whatever it's made of. Until
// 2026-12-30 a 400 KB line of "passwordis-" held the whole OS for 12 seconds, and anyone who may put a file on a shared
// project could have made one.
import assert from "node:assert/strict";
import { test } from "node:test";
import { redact } from "../server/redact.ts";

test("a long line with nothing to end it is read once", () => {
  for (const bit of ["passwordis-", "password:", "authorization:", "-eyJaaaaaaaa", "a://b:", "a://b:c@", "key:", "key=\"", "-u a:", "Basic ", "data:a", "-----BEGIN "]) {
    const text = bit.repeat(Math.ceil(400_000 / bit.length)), at = performance.now();
    redact(text);
    const ms = performance.now() - at;
    assert.ok(ms < 1_000, `${bit}: ${Math.round(ms)} ms`);
  }
});

test("and still hides what it hid", () => {
  const jwt = "eyJhbGciOiJI.eyJzdWIiOiI.c2lnbmF0dXJl", gone = "[redacted]";
  for (const [text, said] of [
    [`a ${jwt} b`, `a ${gone} b`], [`x-${jwt}`, `x-${gone}`], [`${jwt}.${jwt}`, `${gone}.${gone}`], ["eyJshort.eyJzdWIiOiI.c2lnbmF0dXJl", "eyJshort.eyJzdWIiOiI.c2lnbmF0dXJl"],
    ["see https://pat:hunter2@host.test/a?b=c@d now", "see [redacted address] now"], ["(ftp://a:b@c)", "([redacted address])"], ["mail pat@host.test or a://b:c", "mail pat@host.test or a://b:c"],
    ["https://pat:pa/ss?w#1@host.test, then", "[redacted address] then"],
    ["Authorization: Bearer abc", `Authorization: Bearer ${gone}`], ["authorization:abcdefghijk1", `authorization:${gone}`], ["authorization: whateverthatmeans", "authorization: whateverthatmeans"],
    ["authorization:x-authorization: basic zz", `authorization:x-authorization: basic ${gone}`],
    ["The password is hunter2.", `The password is ${gone}`], ["the passphrase is a long one", "the passphrase is a long one"], ["passcode:1234", `passcode:${gone}`], ["password is a1", "password is a1"],
  ]) assert.equal(redact(text), said, text);
});
