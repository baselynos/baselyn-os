// Studio → Voice (xAI TTS) and the Spotify remote, against fake xAI / Spotify servers.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, fake: Server, base = "";
const X = { last: null as any };
const S = { tokenCalls: [] as any[], apiCalls: [] as string[], fail401: 0 };
const b64url = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
let challenge = "";

before(async () => {
  fake = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => {
      const u = new URL(req.url!, "http://x");
      // xAI
      if (u.pathname === "/xai/tts/voices") { res.end(JSON.stringify({ voices: [{ voice_id: "eve", name: "Eve" }, { voice_id: "rex", name: "Rex" }] })); return; }
      if (u.pathname === "/xai/tts") { X.last = { auth: req.headers.authorization, ...JSON.parse(body) }; res.setHeader("content-type", "audio/mpeg"); res.end(Buffer.alloc(2048, 7)); return; }
      // Spotify accounts
      if (u.pathname === "/accounts/api/token") {
        const p = Object.fromEntries(new URLSearchParams(body));
        S.tokenCalls.push(p);
        if (p.grant_type === "authorization_code") {
          const ok = b64url(createHash("sha256").update(p.code_verifier).digest()) === challenge && p.code === "the-code";
          if (!ok) { res.writeHead(400); res.end(JSON.stringify({ error: "invalid_grant" })); return; }
          res.end(JSON.stringify({ access_token: "at-1", refresh_token: "rt-1", expires_in: 3600, scope: "x" })); return;
        }
        if (p.grant_type === "refresh_token") { res.end(JSON.stringify({ access_token: "at-2", expires_in: 3600 })); return; }
      }
      // Spotify Web API
      if (u.pathname.startsWith("/api/")) {
        S.apiCalls.push(`${req.method} ${u.pathname}${u.search} ${req.headers.authorization}`);
        if (S.fail401 > 0) { S.fail401--; res.writeHead(401); res.end(JSON.stringify({ error: { message: "expired" } })); return; }
        if (u.pathname === "/api/me") { res.end(JSON.stringify({ display_name: "Bruce", product: "premium" })); return; }
        if (u.pathname === "/api/me/player" && req.method === "GET") {
          res.end(JSON.stringify({ is_playing: true, progress_ms: 1000, shuffle_state: false, repeat_state: "off", device: { id: "dev123456", name: "iPhone", type: "Smartphone", volume_percent: 40 },
            item: { uri: "spotify:track:abcdefghij1234567890", name: "Song", duration_ms: 200000, artists: [{ name: "Artist" }], album: { name: "Album", images: [{ url: "https://i/64", width: 64 }] }, external_urls: { spotify: "https://open.spotify.com/track/x" } } }));
          return;
        }
        res.writeHead(204); res.end(); return;
      }
      res.writeHead(404); res.end("{}");
    });
  });
  await new Promise<void>((r) => fake.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(fake.address() as any).port}`;
  box = await sandbox();
  srv = await start(box, { XAI_API_KEY: "xai-test-key-000", BWOS_XAI_API: `${base}/xai`, BWOS_SPOTIFY_ACCOUNTS: `${base}/accounts`, BWOS_SPOTIFY_API: `${base}/api` });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); fake?.close(); });

test("Voice: xAI voices listed; speaking saves the audio into the Library; the key never reaches the browser", async () => {
  const st = await api.get("/os/api/tts");
  assert.equal(st.data.ok, true);
  assert.deepEqual(st.data.voices.map((v: any) => v.id), ["eve", "rex"]);
  assert.doesNotMatch(JSON.stringify(st.data), /xai-test-key/);
  const r = await api.post("/os/api/tts", { text: "Here's the mission. [pause] Execute.", voice: "rex", language: "en", speed: 9, format: "mp3" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.path, /^Inbox\/Studio\/Voice\/\d{4}-\d{2}-\d{2}_here-s-the-mission-execute__voice\.mp3$/);
  assert.ok(existsSync(join(box.library, r.data.path)));
  assert.equal(statSync(join(box.library, r.data.path)).size, 2048);
  assert.equal(X.last.auth, "Bearer xai-test-key-000");
  assert.deepEqual([X.last.voice_id, X.last.language, X.last.speed, X.last.output_format.codec], ["rex", "en", 1.5, "mp3"], "speed is clamped to xAI's 0.7–1.5");
  assert.equal(X.last.text, "Here's the mission. [pause] Execute.", "speech tags pass through");
  assert.equal((await api.post("/os/api/tts", { text: "x".repeat(20_001) })).status, 413);
  assert.equal((await api.post("/os/api/tts", { text: "  " })).status, 400);
  assert.equal((await api.post("/os/api/tts", { text: "hi", voice: "../../etc" })).status, 200, "a bad voice id falls back to the default");
  assert.equal(X.last.voice_id, "eve");
});

test("Spotify: client id checked; PKCE sign-in; tokens stay server-side (0600); now playing; controls checked; refresh on 401", async () => {
  assert.equal((await api.get("/os/api/spotify")).data.configured, false);
  assert.equal((await api.put("/os/api/spotify/config", { clientId: "nope" })).status, 400);
  assert.equal((await api.put("/os/api/spotify/config", { clientId: "0123456789abcdef0123456789abcdef" })).status, 200);
  const login = await fetch(`${box.base}/os/spotify/login`, { headers: { cookie: `bwos=${TOKEN}` }, redirect: "manual" });
  assert.equal(login.status, 302);
  const to = new URL(login.headers.get("location")!);
  assert.equal(to.origin + to.pathname, `${base}/accounts/authorize`);
  assert.equal(to.searchParams.get("code_challenge_method"), "S256");
  assert.equal(to.searchParams.get("redirect_uri"), `${box.base}/os/spotify/callback`, "loopback is allowed; anything else must be HTTPS");
  assert.match(to.searchParams.get("scope")!, /user-modify-playback-state/);
  challenge = to.searchParams.get("code_challenge")!;
  const bad = await fetch(`${box.base}/os/spotify/callback?code=the-code&state=wrong`, { headers: { cookie: `bwos=${TOKEN}` }, redirect: "manual" });
  assert.match(decodeURIComponent(bad.headers.get("location")!), /expired/);
  const cb = await fetch(`${box.base}/os/spotify/callback?code=the-code&state=${to.searchParams.get("state")}`, { headers: { cookie: `bwos=${TOKEN}` }, redirect: "manual" });
  assert.equal(cb.headers.get("location"), "/?spotify=connected");
  const st = await api.get("/os/api/spotify");
  assert.deepEqual([st.data.connected, st.data.user.name], [true, "Bruce"]);
  assert.doesNotMatch(JSON.stringify(st.data), /at-1|rt-1/, "tokens are never sent to the browser");
  const file = join(box.dir, "data", "spotify.json");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.match(readFileSync(file, "utf8"), /rt-1/);

  const now = await api.get("/os/api/spotify/now");
  assert.deepEqual([now.data.isPlaying, now.data.item.name, now.data.item.artists, now.data.device.name], [true, "Song", "Artist", "iPhone"]);
  assert.equal((await api.post("/os/api/spotify/control", { action: "pause" })).status, 200);
  assert.equal((await api.post("/os/api/spotify/control", { action: "volume", value: 55, deviceId: "dev123456" })).status, 200);
  assert.ok(S.apiCalls.some((c) => c.startsWith("PUT /api/me/player/volume?volume_percent=55&device_id=dev123456")));
  assert.equal((await api.post("/os/api/spotify/control", { action: "play", uri: "javascript:alert(1)" })).status, 200, "a bad uri is ignored, not forwarded");
  assert.ok(!S.apiCalls.some((c) => c.includes("javascript")));
  assert.equal((await api.post("/os/api/spotify/control", { action: "rm -rf" })).status, 400);
  // an expired access token is refreshed once and the call retried
  S.fail401 = 1;
  assert.equal((await api.get("/os/api/spotify/now")).status, 200);
  assert.ok(S.tokenCalls.some((p) => p.grant_type === "refresh_token" && p.refresh_token === "rt-1"));
  assert.match(S.apiCalls.at(-1)!, /Bearer at-2$/);
  assert.equal((await api.post("/os/api/spotify/disconnect")).status, 200);
  assert.equal((await api.get("/os/api/spotify")).data.connected, false);
});
