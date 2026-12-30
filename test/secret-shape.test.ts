// A key pasted into a chat by accident, seen before it goes (src/lib/secret-shape.ts): each service's own key shape is
// caught wherever it sits in a message, and nothing people really write is. Every value is made up here, put together
// from parts so no scanner takes this file for a leak.
import { test } from "node:test";
import assert from "node:assert/strict";
import { findKey, keyIn, keyWarning, keyWarningTwice } from "../src/lib/secret-shape.ts";

const r = (n: number, from = "aB3dE6gH9") => from.repeat(Math.ceil(n / from.length)).slice(0, n), hex = (n: number) => r(n, "0a1b2c3d");
const KEYS: [string, string][] = [
  ["Anthropic key", "sk-" + "ant-api03-" + r(60)], ["OpenRouter key", "sk-" + "or-v1-" + hex(64)], ["OpenAI key", "sk-" + "proj-" + r(80)], ["OpenAI key", "sk-" + r(48)],
  ["xAI key", "xai-" + r(80)], ["Stripe key", "sk_" + "live_" + r(24)], ["webhook secret", "whsec_" + r(32)], ["Square key", "EAAA" + r(60)], ["Square key", "sq0csp-" + r(43)],
  ["GitHub token", "ghp_" + r(36)], ["GitHub token", "github_" + "pat_" + r(82)], ["Slack token", "xoxb-" + "123456789012-" + r(24)], ["Amazon key", "AKIA" + r(16, "A2B3C4D5")],
  ["Google key", "AIza" + r(35)], ["Hugging Face token", "hf_" + r(34)], ["Resend key", "re_" + r(8) + "_" + r(24)], ["Tailscale key", "tskey-" + "auth-" + r(17) + "-" + r(32)],
  ["Discord bot token", "M" + r(25) + "." + r(6) + "." + r(38)],
];
test("each service's key is caught: alone, in a sentence, quoted, on a later line and as a setting", () => {
  for (const [what, key] of KEYS) for (const text of [key, `here's the key: ${key} thanks`, `"${key}"`, `first line\n${key}\nlast`, `Use ${key}.`, `(${key})`, `${key},`]) {
    assert.deepEqual(findKey(text), { what, value: key }, `${what}: ${text.replace(key, "<key>")}`);
  }
  for (const [what, key] of KEYS) assert.equal(keyIn(`API_KEY=${key}`), what, `${what} as a setting`);
  assert.equal(keyIn(KEYS[0][1].slice(0, 20) + "\u200b" + KEYS[0][1].slice(20)), "Anthropic key", "an unseen character in the middle hides nothing");
  assert.deepEqual(findKey("-----BEGIN " + "OPENSSH PRIVATE KEY-----\nabc\n-----END"), { what: "private key", value: null });
});
test("what people really write isn't stopped", () => {
  for (const text of ["", "hi", null, 7, "The skeleton key is under the mat", "sk-8 boards are 40% off", "https://os.example.com/?view=messages&person=" + r(24), "93b478bb" + hex(32), "sha256-" + r(43) + "=",
    "data:image/png;base64," + r(900), "pk_live_" + r(24), "-----BEGIN PUBLIC KEY-----", "-----BEGIN CERTIFICATE-----", "555-0142, gate code 4417", "test key sk_test_" + r(24), "x".repeat(4000), "my password is hunter2", "re_read_the_whole_thing_please",
    "AIza", "ghp_short", r(20) + KEYS[9][1] + r(20)]) assert.equal(keyIn(text), null, String(text).slice(0, 40));
});
test("the words say whose key, plainly, and never the key", () => {
  assert.equal(keyWarning("OpenAI key"), "That looks like an OpenAI key. Chat keeps what you send, so it wasn't sent.");
  assert.match(keyWarning("GitHub token"), /^That looks like a GitHub token\./);
  assert.match(keyWarningTwice("xAI key"), /an xAI key.*press Send again to send it anyway\.$/);
});
