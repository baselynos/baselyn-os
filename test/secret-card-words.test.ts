// The secret card's own pieces, without a server: the places list (src/lib/secret-card.ts), the words it shows, the
// /secret command's first-word rule, Square's token shapes in redact(), and a loaded key reaching secret() at once
// without ever going into process.env (server/child-env.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { doneSay, frozenSay, holdsSecretLine, interruptedSay, lockedSay, NO_FILER, OS_PLACES, partSay, readSay, receiptLabel, refusedSay, replaceSay, sealedSay, SECRET_NOT_CHAT, secretCommand, secretLineCommand, SEND_WORDS, setAsideSay, takenSay, unknownSay, whereLines } from "../src/lib/secret-card.ts";
import { redact } from "../server/redact.ts";
import { isSealed, keepSecret, secret } from "../server/child-env.ts";
import { blocked } from "../server/blocked.ts";

test("every OS place is a sealed third-party key, never a sign-in, agent, team or family key", () => {
  for (const [id, p] of Object.entries(OS_PLACES)) {
    assert.ok(isSealed(p.env), `${id}: ${p.env} is one of the core's sealed keys`);
    assert.doesNotMatch(p.env, /^(BWOS_|HERMES_|BWAPP_)/, id);
  }
  assert.equal(OS_PLACES["finance.square"].env, "SQUARE_ACCESS_TOKEN");
  assert.equal(OS_PLACES["voice.xai"].env, "XAI_API_KEY");
});

test("the card's words: where it goes (no setting names), who can read it, no password manager, the replace warning", () => {
  assert.deepEqual(whereLines({ place: { kind: "os", id: "finance.square" }, agent: "Otto", filer: true }),
    ["Filed in the password manager.", "Loaded into Finance (Square).", "Square checks it first. A key Square refuses isn't saved."]);
  // with no password manager the load comes first, then the line saying it isn't filed anywhere else
  assert.deepEqual(whereLines({ place: { kind: "agent", env: "MADE_UP_KEY" }, agent: "Mira", filer: false }), ["Loaded into Mira's own settings.", NO_FILER]);
  assert.equal(readSay({ kind: "agent", env: "MADE_UP_KEY" }, "Mira"), "Mira will be able to read this value.");
  assert.equal(readSay({ kind: "os", id: "voice.xai" }, "Mira"), null);
  assert.equal(sealedSay({ kind: "os", id: "voice.xai" }, "Mira"), "Mira never sees what you type.");
  assert.equal(sealedSay({ kind: "agent", env: "MADE_UP_KEY" }, "Mira"), null);
  assert.equal(NO_FILER, "Not filed anywhere else: this OS has no password manager connected.");
  // (fix pass 2, C1: the setting's own name for the agent's place; the service's key for an OS place)
  assert.equal(replaceSay({ kind: "os", id: "finance.square" }, "Otto"), "This replaces the Square key this OS uses now.");
  assert.equal(replaceSay({ kind: "os", id: "voice.xai" }, "Otto"), "This replaces the xAI key this OS uses now.");
  assert.equal(replaceSay({ kind: "agent", env: "MADE_UP_KEY" }, "Mira"), "This replaces MADE_UP_KEY in Mira's own settings.");
  assert.equal(doneSay({ name: "Square production token", place: { kind: "os", id: "finance.square" }, agent: "Otto", filed: true, checked: true }),
    'Saved as "Square production token". Filed in the password manager. Loaded into Finance (Square). Square accepted it.');
  assert.equal(doneSay({ name: "Made up login", place: { kind: "agent", env: "MADE_UP_KEY" }, agent: "Mira", filed: false, checked: false }),
    'Saved as "Made up login". Loaded into Mira\'s own settings.');
  assert.equal(receiptLabel("Mira", "saved"), "Secret saved · Mira told name only");
  assert.equal(receiptLabel("Mira", "saved", false), "Secret saved · Mira not told"); // (a box save with Tell unticked, J5: no emoji)
  assert.equal(unknownSay("Made up"), 'Couldn\'t confirm it was filed in the password manager. Look there for "Made up". Nothing was loaded. Press Try again to finish it under the same name.');
  for (const words of [whereLines({ place: { kind: "agent", env: "MADE_UP_KEY" }, agent: "Mira", filer: true }).join(" "),
    doneSay({ name: "x y z", place: { kind: "agent", env: "MADE_UP_KEY" }, agent: "Mira", filed: true, checked: false })])
    assert.ok(!words.includes("MADE_UP_KEY"), "the owner never needs the setting's name");
});

test("the honest words: taken, can't replace, couldn't confirm, interrupted, filed but not loaded, refused, set aside", () => {
  assert.equal(takenSay("Made up"), 'Something is already saved as "Made up". Nothing was saved yet.');
  assert.match(lockedSay("Made up"), /can't be replaced from here\. Save it under a new name\. Nothing was saved yet\.$/);
  assert.equal(frozenSay("Made up"), 'This may already be in the password manager as "Made up", so it keeps that name.');
  for (const words of [unknownSay("Made up"), interruptedSay("Made up", "unknown"), interruptedSay("Made up", "yes")]) {
    assert.ok(!/Nothing was saved/.test(words), `never "nothing was saved" when it may be there: ${words}`);
    assert.match(words, /Look there for "Made up"\./);
  }
  assert.equal(interruptedSay("Made up", "no"), "A save was interrupted before anything was filed. Try again.");
  assert.equal(partSay("Made up", "Studio → Voice (xAI)"), 'Filed in the password manager as "Made up", but not loaded into Studio → Voice (xAI) yet. Try again to finish it.');
  assert.equal(refusedSay("Square", false), "Square refused this key. Nothing was saved. Check the key and try again.");
  assert.equal(refusedSay("Square", true), "Square refused this key. Nothing was changed this time. Check the key and try again.");
  assert.equal(setAsideSay("Made up", "no"), 'Set aside: "Made up". Nothing was saved.');
  assert.equal(setAsideSay("Made up", "unknown"), 'Set aside: "Made up". Nothing was loaded; it may be in the password manager.');
  for (const w of [takenSay("x"), lockedSay("x"), unknownSay("x"), partSay("x", "y"), refusedSay("Square", false), OS_PLACES["finance.square"].forbidden])
    assert.ok(!/[\u2014\u2013]/.test(w), `no dashes: ${w}`);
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

test("a /secret line anywhere in a box, behind any send word, is held: never chat, never a draft (fix pass 2, A1)", () => {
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

test("Square's token shapes are redacted: bare EAAA access tokens, sq0atp- and sq0csp-", () => {
  const access = "EAAA" + "lMadeUpFakeToken0123456789abcdefABCDEF_-ghijklmnopqrstuvwxyz0123";
  const oauth = "sq0atp-" + "MadeUpFake0123456789ab";
  const app = "sq0csp-" + "MadeUpFakeAppSecret0123456789abcdefghijklmno";
  const text = `token ${access} and ${oauth}, secret ${app}.`;
  const out = redact(text);
  for (const t of [access, oauth, app]) assert.ok(!out.includes(t), t.slice(0, 7));
  assert.equal(out, "token [redacted] and [redacted], secret [redacted].");
  assert.equal(redact("EAAA is a word, and sq0idp-MadeUpAppId0123 is an app id"), "EAAA is a word, and sq0idp-MadeUpAppId0123 is an app id");
});

test("a key loaded while the OS runs: secret() answers it at once, and process.env never has it", () => {
  const value = "made-up-xai-key-for-this-test-only";
  keepSecret("XAI_API_KEY", value);
  assert.equal(secret("XAI_API_KEY"), value);
  assert.equal(process.env.XAI_API_KEY, undefined);
  assert.throws(() => keepSecret("BWOS_TOKEN", "no"), /not one of/);
  assert.throws(() => keepSecret("PATH", "no"), /not one of/);
});

test("an env file's kept copies and a save's temp file never open from a chat or an agent folder", () => {
  for (const name of ["env.bak-bwos-1765300000000", "env.bak-20261209-151000", ".env.tmp-bwos-0a1b2c3d4e5f"]) assert.ok(blocked(`/made/up/.config/sample-os/${name}`), name);
});
