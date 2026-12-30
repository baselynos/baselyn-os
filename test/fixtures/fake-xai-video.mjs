// Stand-in for `python -I -B server/xai-video.py <hermes root> <command>` (Hermes' xAI sign-in, never the API key).
// FAKE_XAI_LOG gets one JSON line per call: the arguments, the command, the input, and whether an xAI key reached it.
// FAKE_XAI_CTRL: "signedout" answers like a missing sign-in; "fail" makes the clip fail at xAI.
// A check for a clip id xAI never gave (Settings → Sign-ins' Test) gets xAI's own answers (2026-10-19): 404 when it took
// the sign-in; with FAKE_XAI_CTRL "badtoken" the 400 a sign-in it doesn't accept gets, "tier" a 403.
// FAKE_XAI_VIDEO is the http URL a finished clip is fetched from (the tests serve it); a clip is pending for one check.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2), cmd = args.at(-1);
const input = await new Promise((r) => { let s = ""; process.stdin.on("data", (d) => (s += d)); process.stdin.on("end", () => r(s)); });
const ctrl = process.env.FAKE_XAI_CTRL && existsSync(process.env.FAKE_XAI_CTRL) ? readFileSync(process.env.FAKE_XAI_CTRL, "utf8").trim() : "";
if (process.env.FAKE_XAI_LOG) appendFileSync(process.env.FAKE_XAI_LOG, JSON.stringify({ args, cmd, input: input ? JSON.parse(input) : null, keyReached: "XAI_API_KEY" in process.env || "XAI_BASE_URL" in process.env }) + "\n");
const out = (d, code = 0) => { process.stdout.write(JSON.stringify(d)); process.exit(code); };
if (ctrl === "signedout") out({ ok: false, signedIn: false, error: "xAI isn't signed in on Hermes (sign in again with: hermes auth add xai-oauth). Video never falls back to the xAI API key." }, 2);
if (cmd === "status") out({ ok: true, signedIn: true, lastRefresh: "2026-10-19T09:24:40.675623Z" });
if (cmd === "submit") out({ ok: true, requestId: `req-${Date.now()}`, model: JSON.parse(input).image ? "grok-imagine-video-1.5" : "grok-imagine-video" });
if (cmd === "check") {
  const seen = process.env.FAKE_XAI_SEEN, id = JSON.parse(input).requestId;
  if (!String(id).startsWith("req-")) {
    if (ctrl === "badtoken") out({ ok: false, error: "xAI said 400: Incorrect API key provided. You can obtain an API key from https://console.x.ai." }, 5);
    if (ctrl === "tier") out({ ok: false, error: "xAI said 403: This account isn't allowed to use this endpoint." }, 5);
    out({ ok: false, error: "xAI said 404: Failed to read static file." }, 5);
  }
  const was = seen && existsSync(seen) ? JSON.parse(readFileSync(seen, "utf8")) : {};
  if (!was[id]) { was[id] = 1; writeFileSync(seen, JSON.stringify(was)); out({ ok: true, state: "pending" }); }
  if (ctrl === "fail") out({ ok: true, state: "failed", error: "xAI said failed: the model couldn't make it" });
  out({ ok: true, state: "done", videoUrl: process.env.FAKE_XAI_VIDEO, seconds: 8, moderated: false });
}
out({ ok: false, error: `unknown command ${cmd}` }, 64);
