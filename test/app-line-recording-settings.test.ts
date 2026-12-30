// Recording settings fail closed for the cloud (build 10 review, 2026-12-02): a recording-settings.json that can't be read
// or doesn't hold the settings' shape never sends a recording to xAI. "If home can't listen, use xAI" reads as off and the
// transcript source as Home, with a plain warning; only a file that isn't there keeps the defaults (the switch on).
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { configure, sandbox, useSandbox } from "./helpers.ts";

const box = await sandbox();
configure(box, (cfg) => { cfg.appLine = { recordingTranscript: "xai" }; });
useSandbox(box);
after(() => rmSync(box.dir, { recursive: true, force: true }));
const file = join(box.dir, "data", "app-line", "recording-settings.json");
mkdirSync(join(box.dir, "data", "app-line"), { recursive: true });
let n = 0;
const fresh = () => import(`../server/app-line/recording-settings.ts?load=${++n}`) as Promise<typeof import("../server/app-line/recording-settings.ts")>;

test("no settings file: the defaults, the xAI fallback on and the install's own source", async () => {
  rmSync(file, { force: true });
  const settings = await fresh();
  assert.equal(settings.xaiWhenHomeDown(), true);
  assert.equal(settings.transcriptSource(), "xai");
});

test("a settings file that can't be read or isn't the settings' shape keeps recordings at home, and says so", async (t) => {
  const warned = t.mock.method(console, "warn", () => {});
  const broken = ["{not json", "null", "[]", "7", JSON.stringify({ xaiWhenHomeDown: "yes" }), JSON.stringify({ transcriptSource: "cloud" }),
    JSON.stringify({ summaries: 1 })];
  for (const text of broken) {
    writeFileSync(file, text, { mode: 0o600 });
    const settings = await fresh();
    assert.equal(settings.xaiWhenHomeDown(), false, text);
    assert.equal(settings.transcriptSource(), "home", text);
    assert.equal(settings.summariesEnabled(), false, text);
  }
  if (process.getuid?.() !== 0) {
    writeFileSync(file, JSON.stringify({ xaiWhenHomeDown: true, transcriptSource: "xai" }), { mode: 0o600 });
    chmodSync(file, 0o000);
    try {
      const settings = await fresh();
      assert.equal(settings.xaiWhenHomeDown(), false, "unreadable");
      assert.equal(settings.transcriptSource(), "home", "unreadable");
    } finally { chmodSync(file, 0o600); }
  }
  assert.ok(warned.mock.calls.length >= broken.length);
  assert.ok(warned.mock.calls.every((call) => /recording settings/i.test(String(call.arguments[0])) && !/\{|\/|json/i.test(String(call.arguments[0]))),
    "a plain warning, no file contents or paths");
});

test("a good settings file is read as written", async () => {
  writeFileSync(file, JSON.stringify({ xaiWhenHomeDown: false, transcriptSource: "home", summaries: true, helper: null }), { mode: 0o600 });
  let settings = await fresh();
  assert.equal(settings.xaiWhenHomeDown(), false);
  assert.equal(settings.transcriptSource(), "home");
  assert.equal(settings.summariesEnabled(), true);
  writeFileSync(file, JSON.stringify({ xaiWhenHomeDown: true, transcriptSource: "xai" }), { mode: 0o600 });
  settings = await fresh();
  assert.equal(settings.xaiWhenHomeDown(), true);
  assert.equal(settings.transcriptSource(), "xai");
});

// A settings object with none of the settings in it (build 10 review, 2026-12-02, Astra: `{"schema":2}` read as "nothing
// set", so the xAI fallback was on) is a file this OS doesn't understand: it fails closed like a broken one. A file with
// some of the settings (the owner's: the source and the notes switches, written before the fallback switch existed) keeps
// today's meaning, the switch on.
test("a settings object with no setting this OS knows keeps recordings at home", async (t) => {
  t.mock.method(console, "warn", () => {});
  for (const text of [JSON.stringify({ schema: 2 }), "{}", JSON.stringify({ xaiFallback: true, source: "xai" })]) {
    writeFileSync(file, text, { mode: 0o600 });
    const settings = await fresh();
    assert.equal(settings.xaiWhenHomeDown(), false, text);
    assert.equal(settings.transcriptSource(), "home", text);
  }
});

test("a file with some of the settings keeps the rest at their defaults: the fallback on", async () => {
  writeFileSync(file, JSON.stringify({ transcriptSource: "home", summaries: true, helper: null }), { mode: 0o600 });
  const settings = await fresh();
  assert.equal(settings.xaiWhenHomeDown(), true);
  assert.equal(settings.transcriptSource(), "home");
  assert.equal(settings.summariesEnabled(), true);
});
