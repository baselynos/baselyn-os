// server/xai-voice.py (Studio → Voice and voice mode's xAI voices) given an xAI 200 that isn't audio: it writes nothing.
// The real helper runs in this machine's Python against a stand-in Hermes (a made-up sign-in) with urllib's opener
// replaced, so nothing is sent anywhere and no real credential is read.
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sandbox, type Box } from "./helpers.ts";

const REPO = join(import.meta.dirname, "..");
let box: Box;
before(async () => { box = await sandbox(); });

const MP3 = Buffer.concat([Buffer.from([0xff, 0xf3, 0x44, 0xc4]), Buffer.alloc(2044, 7)]);
let root = "", driver = "";
function helper(answer: { status: number; ctype: string; body: Buffer }) {
  if (!root) {
    root = join(box.dir, "hermes-agent");
    mkdirSync(join(root, "hermes_cli"), { recursive: true });
    writeFileSync(join(root, "hermes_cli", "__init__.py"), "");
    // a made-up sign-in: the helper asks Hermes for it exactly as it does on the real host
    writeFileSync(join(root, "hermes_cli", "auth_xai.py"),
      "def resolve_xai_oauth_runtime_credentials(force_refresh=False):\n    return {'provider': 'xai-oauth', 'api_key': 'stand-in-not-a-token', 'base_url': 'https://api.x.ai/v1'}\n");
    driver = join(box.dir, "drive-xai-voice.py");
    // xAI's answer comes from the test: urllib's opener is replaced before the helper runs, so nothing leaves this machine
    writeFileSync(driver, `import base64, json, os, runpy, sys, urllib.request
answer = json.loads(os.environ["FAKE_ANSWER"])
class Answer:
    status = answer["status"]
    headers = {"Content-Type": answer["ctype"]}
    def __enter__(self): return self
    def __exit__(self, *a): return False
    def read(self): return base64.b64decode(answer["body"])
def urlopen(req, timeout=None):
    assert req.full_url.startswith("https://api.x.ai/v1/tts"), req.full_url
    return Answer()
urllib.request.urlopen = urlopen
helper = sys.argv[1]
sys.argv = [helper] + sys.argv[2:]
runpy.run_path(helper, run_name="__main__")
`);
  }
  const out = join(box.dir, `take-${Math.random().toString(36).slice(2)}.mp3`);
  const r = spawnSync("python3", ["-I", "-B", driver, join(REPO, "server", "xai-voice.py"), root, "speak"], {
    input: JSON.stringify({ text: "Hello there.", voice: "eve", out }), timeout: 20_000,
    env: { PATH: process.env.PATH, HOME: box.dir, LANG: "C.UTF-8", FAKE_ANSWER: JSON.stringify({ ...answer, body: answer.body.toString("base64") }) },
  });
  assert.equal(r.error, undefined, String(r.error));
  return { code: r.status, d: JSON.parse(r.stdout.toString() || "{}"), out, stderr: r.stderr.toString() };
}

test("xai-voice.py: real audio is written as before (Studio → Voice unchanged)", () => {
  const r = helper({ status: 200, ctype: "audio/mpeg", body: MP3 });
  assert.deepEqual([r.code, r.d], [0, { ok: true, bytes: MP3.length }], r.stderr);
  assert.ok(readFileSync(r.out).equals(MP3));
});

test("xai-voice.py: a 200 whose body is JSON or text, or empty, writes nothing and says xAI may have spoken it", () => {
  const json = Buffer.from(JSON.stringify({ code: "rate_limited", error: "Too many requests for this sign-in, try again later" }));
  for (const [ctype, body] of [["application/json", json], ["application/json; charset=utf-8", json], ["text/plain", Buffer.from("upstream error ".repeat(10))],
    ["text/html", Buffer.from("<html><body>bad gateway</body></html>".repeat(3))], ["audio/mpeg", Buffer.alloc(0)]] as const) {
    const r = helper({ status: 200, ctype, body });
    assert.equal(r.code, 5, `${ctype}: ${r.stderr}`);
    assert.deepEqual([r.d.ok, r.d.refused], [false, false], ctype);
    assert.ok(!existsSync(r.out), `${ctype}: nothing written`);
  }
});
