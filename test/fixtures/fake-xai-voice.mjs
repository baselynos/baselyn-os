// Stand-in for `python -I -B server/xai-voice.py <hermes root> <command>` (Studio → Voice on the owner's xAI sign-in that
// Hermes holds, never the API key). It answers the way the helper does (checked against xAI on 2026-10-22).
// FAKE_XAI_LOG gets one JSON line per call: the arguments, the command, the input, and whether an xAI key reached it.
// FAKE_XAI_CTRL "signedout" answers like a missing sign-in. Voice "nobody" is refused by xAI (nothing spoken); "mute"
// comes back with no audio (xAI may have spoken it). Any other take writes 2048 bytes to the `out` file it's given: an
// MPEG frame header (0xFF 0xF3 …) and then 7s, so it passes the OS's "is this MP3" check.
// More FAKE_XAI_CTRL moods (voice mode's xAI voices, test/speech-xai.test.ts): "slow" sleeps FAKE_XAI_SLOW_MS (8 s) first
// and then logs slowDone (a helper that was stopped never gets there), "down" answers like xAI couldn't be reached,
// "refuse" like xAI turning the words down (400), "big" writes 5 MB, "odd" lists voices whose ids need mapping.
// "leak" fails with the words it was asked to read in its error and on stderr (a refusal that echoes them back), "junk"
// prints something that isn't JSON (and the words on stderr), "secret-signin" is signed out with the words in its error,
// "empty" says ok and writes an empty file, "notmp3" says ok and writes xAI's JSON as the file. "slow" also holds a
// helper slot for FAKE_XAI_SLOW_MS (the "at most 4 helpers" checks).
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2), cmd = args.at(-1);
const input = await new Promise((r) => { let s = ""; process.stdin.on("data", (d) => (s += d)); process.stdin.on("end", () => r(s)); });
const req = input ? JSON.parse(input) : null;
const ctrl = process.env.FAKE_XAI_CTRL && existsSync(process.env.FAKE_XAI_CTRL) ? readFileSync(process.env.FAKE_XAI_CTRL, "utf8").trim() : "";
if (process.env.FAKE_XAI_LOG) appendFileSync(process.env.FAKE_XAI_LOG, JSON.stringify({ args, cmd, input: req, keyReached: "XAI_API_KEY" in process.env || "XAI_BASE_URL" in process.env }) + "\n");
const MPEG = Buffer.from([0xff, 0xf3, 0x44, 0xc4]);
const out = (d, code = 0) => { process.stdout.write(JSON.stringify(d)); process.exit(code); };
if (ctrl === "slow") {
  await new Promise((r) => setTimeout(r, Number(process.env.FAKE_XAI_SLOW_MS) || 8000));
  if (process.env.FAKE_XAI_LOG) appendFileSync(process.env.FAKE_XAI_LOG, JSON.stringify({ cmd, slowDone: true }) + "\n");
}
const words = req?.text ?? "";
if (ctrl === "leak") { process.stderr.write(`stderr says: ${words}\n`); out({ ok: false, refused: true, status: 400, error: `xAI said 400: refused "${words}"` }, 5); }
if (ctrl === "junk") { process.stderr.write(`Traceback: ${words}\n`); process.stdout.write(`not json ${words}`); process.exit(1); }
if (ctrl === "secret-signin") out({ ok: false, signedIn: false, error: `sign in again: token expired while reading "${words}"` }, 2);
if (ctrl === "down") out({ ok: false, refused: true, error: "couldn't reach xAI (ConnectionRefusedError)" }, 4);
if (ctrl === "signedout") out({ ok: false, signedIn: false, error: "xAI isn't signed in on Hermes (sign in again with: hermes auth add xai-oauth). Voice never falls back to the xAI API key." }, 2);
if (cmd === "voices") out({ ok: true, voices: ctrl === "odd" ? [{ id: "Eve.V2", name: "Eve two" }, { id: "x", name: "Too short" }, { id: "eve_v2", name: "Same once mapped" }] : [{ id: "eve", name: "Eve" }, { id: "rex", name: "Rex" }] });
if (cmd === "speak") {
  if (ctrl === "refuse") out({ ok: false, refused: true, status: 400, error: "xAI said 400: the text was refused" }, 5);
  if (ctrl === "big") { writeFileSync(req.out, Buffer.concat([MPEG, Buffer.alloc(5 * 1024 * 1024, 7)]), { flag: "wx" }); out({ ok: true, bytes: 5 * 1024 * 1024 + 4 }); }
  if (ctrl === "empty") { writeFileSync(req.out, "", { flag: "wx" }); out({ ok: true, bytes: 0 }); }
  if (ctrl === "notmp3") { const j = Buffer.from(JSON.stringify({ error: "rate limited", detail: "x".repeat(400) })); writeFileSync(req.out, j, { flag: "wx" }); out({ ok: true, bytes: j.length }); }
  if (req.voice === "nobody") out({ ok: false, refused: true, status: 404, error: "xAI said 404: TTS synthesis failed: Voice 'nobody' not found" }, 5);
  if (req.voice === "mute") out({ ok: false, refused: false, error: "xAI sent back no audio" }, 5);
  // FAKE_XAI_AUDIO: a real MP3 to hand back (a browser test plays it); else an MPEG frame header and 2044 bytes of 7s
  const audio = process.env.FAKE_XAI_AUDIO ? readFileSync(process.env.FAKE_XAI_AUDIO) : Buffer.concat([MPEG, Buffer.alloc(2044, 7)]);
  writeFileSync(req.out, audio, { flag: "wx" });
  out({ ok: true, bytes: audio.length });
}
out({ ok: false, refused: true, error: `unknown command ${cmd}` }, 64);
