// Spotify remote for the title bar: what's playing, play/pause/skip/volume, which device, search to play.
// The owner's own Spotify developer app (free; he makes it once) + Authorization Code with PKCE — no client secret.
// Tokens live only on this server in data/spotify.json (0600); the browser never sees them. Playback control
// needs Premium (Spotify's rule); reading what's playing works on Free.
// Redirect URI must be HTTPS (Spotify, since Nov 2025), so connect from the OS's https:// address.
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { IncomingMessage } from "node:http";
import { config, DATA } from "./config.ts";
import { secret } from "./child-env.ts";

export class SpotifyError extends Error { code: number; constructor(code: number, m: string) { super(m); this.code = code; } }
const FILE = join(DATA, "spotify.json");
const SCOPES = "user-read-playback-state user-modify-playback-state user-read-currently-playing user-read-recently-played playlist-read-private user-library-read";
const ACCOUNTS = process.env.BWOS_SPOTIFY_ACCOUNTS ?? "https://accounts.spotify.com";
const API = process.env.BWOS_SPOTIFY_API ?? "https://api.spotify.com/v1";

type Store = { clientId?: string; refreshToken?: string; accessToken?: string; expiresAt?: number; scope?: string; redirectUri?: string; connectedAt?: string; user?: { name: string; product: string } | null };
const load = (): Store => { try { return existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {}; } catch { return {}; } };
const save = (s: Store) => { writeFileSync(FILE, JSON.stringify(s, null, 2), { mode: 0o600 }); try { chmodSync(FILE, 0o600); } catch {} };
let store = load();

/** The redirect Spotify sends the owner back to — the address he's using, which must be HTTPS (or loopback). */
export function redirectFor(req: IncomingMessage) {
  const host = String(req.headers.host ?? "");
  const loopback = /^(127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);
  const https = !loopback && !/^\d+\.\d+\.\d+\.\d+(:\d+)?$/.test(host) && !/^localhost(:\d+)?$/.test(host);
  return { uri: `${https ? "https" : "http"}://${host}/os/spotify/callback`, ok: https || loopback };
}

export function status(req: IncomingMessage) {
  const r = redirectFor(req);
  return { configured: !!store.clientId, connected: !!store.refreshToken, user: store.user ?? null, redirectUri: r.uri, redirectOk: r.ok, connectedAt: store.connectedAt ?? null };
}
export function setClientId(v: unknown) {
  const id = String(v ?? "").trim();
  if (!/^[0-9a-f]{32}$/i.test(id)) throw new SpotifyError(400, "that doesn't look like a Spotify Client ID (32 letters and numbers)");
  store = { ...store, clientId: id };
  save(store);
  return { ok: true };
}
export function disconnect() {
  store = { clientId: store.clientId };
  save(store);
  return { ok: true };
}

// ── PKCE login ──
// where to send someone who opened the OS over plain http: the first real domain it answers on
const httpsDomain = config.allowedHosts.find((h) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(h) && !/^\d+(\.\d+){3}$/.test(h));
const HTTPS_AT = httpsDomain ? `https://${httpsDomain}` : "its https:// address";
const pending = new Map<string, { verifier: string; redirectUri: string; at: number }>();
const b64url = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export function loginUrl(req: IncomingMessage) {
  if (!store.clientId) throw new SpotifyError(409, "add your Spotify Client ID first");
  const r = redirectFor(req);
  if (!r.ok) throw new SpotifyError(400, `Spotify only accepts an HTTPS return address — open the OS at ${HTTPS_AT} to connect (this page is ${String(req.headers.host)})`);
  for (const [k, v] of pending) if (Date.now() - v.at > 10 * 60_000) pending.delete(k);
  const state = b64url(randomBytes(16)), verifier = b64url(randomBytes(48));
  pending.set(state, { verifier, redirectUri: r.uri, at: Date.now() });
  const q = new URLSearchParams({
    client_id: store.clientId, response_type: "code", redirect_uri: r.uri, scope: SCOPES, state,
    code_challenge_method: "S256", code_challenge: b64url(createHash("sha256").update(verifier).digest()),
  });
  return `${ACCOUNTS}/authorize?${q}`;
}
async function tokenCall(params: Record<string, string>) {
  const r = await fetch(`${ACCOUNTS}/api/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(params), signal: AbortSignal.timeout(15_000) });
  const d: any = await r.json().catch(() => null);
  if (!r.ok || !d?.access_token) throw new SpotifyError(r.status === 400 ? 401 : 502, `Spotify sign-in failed: ${d?.error_description ?? d?.error ?? r.status}`);
  return d;
}
export async function callback(code: string, state: string) {
  const p = pending.get(state);
  pending.delete(state);
  if (!p || !code) throw new SpotifyError(400, "that Spotify sign-in link expired — try Connect again");
  const d = await tokenCall({ grant_type: "authorization_code", code, redirect_uri: p.redirectUri, client_id: store.clientId!, code_verifier: p.verifier });
  store = { ...store, accessToken: d.access_token, refreshToken: d.refresh_token, expiresAt: Date.now() + (d.expires_in ?? 3600) * 1000, scope: d.scope, redirectUri: p.redirectUri, connectedAt: new Date().toISOString() };
  save(store);
  try { const me = await sp("/me"); store.user = { name: String(me?.display_name ?? me?.id ?? "Spotify"), product: String(me?.product ?? "") }; save(store); } catch {}
}

// ── Web API with automatic refresh ──
let refreshing: Promise<void> | null = null;
async function token() {
  if (!store.refreshToken) throw new SpotifyError(409, "Spotify isn't connected");
  if (store.accessToken && (store.expiresAt ?? 0) - Date.now() > 60_000) return store.accessToken;
  refreshing ??= tokenCall({ grant_type: "refresh_token", refresh_token: store.refreshToken, client_id: store.clientId! }).then((d) => {
    store = { ...store, accessToken: d.access_token, refreshToken: d.refresh_token ?? store.refreshToken, expiresAt: Date.now() + (d.expires_in ?? 3600) * 1000 };
    save(store);
  }).finally(() => { refreshing = null; });
  await refreshing;
  return store.accessToken!;
}
async function sp(path: string, init: RequestInit = {}, retry = true): Promise<any> {
  const r = await fetch(`${API}${path}`, { ...init, headers: { authorization: `Bearer ${await token()}`, ...(init.body ? { "content-type": "application/json" } : {}), ...(init.headers ?? {}) }, signal: AbortSignal.timeout(12_000) });
  if (r.status === 401 && retry) { store.expiresAt = 0; return sp(path, init, false); }
  if (r.status === 204 || r.status === 202) return null;
  const d: any = await r.json().catch(() => null);
  if (!r.ok) {
    const why = d?.error?.message ?? `Spotify answered ${r.status}`;
    if (r.status === 403 && /premium/i.test(why + (d?.error?.reason ?? ""))) throw new SpotifyError(403, "Controlling playback needs Spotify Premium");
    if (r.status === 404 && /device/i.test(why)) throw new SpotifyError(404, "No active device — open Spotify on your phone or Mac, or pick a device");
    if (r.status === 429) throw new SpotifyError(429, "Spotify says slow down — try again in a moment");
    throw new SpotifyError(r.status >= 500 ? 502 : r.status, why);
  }
  return d;
}

// ── the catalog (tracks, albums, artists): Music's album details (server/music-albums.ts). The owner's own connection
// when there is one; otherwise the app's client credentials from the env file (SPOTIFY_CLIENT_ID, or the Client ID set
// in Settings, plus SPOTIFY_CLIENT_SECRET): no sign-in, the catalog only, nothing of anyone's account.
let app: { token: string; until: number } | null = null;
const appId = () => process.env.SPOTIFY_CLIENT_ID || store.clientId || "";
export const catalogReady = () => !!store.refreshToken || !!(appId() && secret("SPOTIFY_CLIENT_SECRET"));
async function appToken() {
  if (app && app.until - Date.now() > 60_000) return app.token;
  const basic = Buffer.from(`${appId()}:${secret("SPOTIFY_CLIENT_SECRET")}`).toString("base64");
  const r = await fetch(`${ACCOUNTS}/api/token`, { method: "POST", headers: { authorization: `Basic ${basic}`, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "client_credentials" }), signal: AbortSignal.timeout(15_000) });
  const d: any = await r.json().catch(() => null);
  if (!r.ok || !d?.access_token) throw new SpotifyError(r.status === 400 || r.status === 401 ? 401 : 502, `Spotify didn't take the app's client ID and secret: ${d?.error_description ?? d?.error ?? r.status}`);
  app = { token: d.access_token, until: Date.now() + (d.expires_in ?? 3600) * 1000 };
  return app.token;
}
/** Spotify asked us to wait: how long, in seconds (its Retry-After). */
export class SlowDown extends Error { seconds: number; constructor(seconds: number) { super(`Spotify asked us to wait ${seconds} s`); this.seconds = seconds; } }
// one call at a time, a quarter second apart: Spotify's limit is a rolling 30-second window (no number published for
// apps in development mode), and since February 2026 those apps fetch tracks and artists one at a time
let lastCall = 0;
async function catalog(path: string, retry = true): Promise<any> {
  if (!catalogReady()) throw new SpotifyError(409, "Spotify isn't connected here, and there's no app client secret (SPOTIFY_CLIENT_SECRET)");
  const wait = lastCall + 250 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCall = Date.now();
  // the app's own token when it has a secret (no user, so no country for Spotify to relink a track to), else the owner's
  const auth = appId() && secret("SPOTIFY_CLIENT_SECRET") ? await appToken() : await token();
  const r = await fetch(`${API}${path}`, { headers: { authorization: `Bearer ${auth}` }, signal: AbortSignal.timeout(20_000) });
  if (r.status === 401 && retry) { app = null; if (store.refreshToken) store.expiresAt = 0; return catalog(path, false); }
  if (r.status === 429) throw new SlowDown(Math.min(Math.max(Number(r.headers.get("retry-after")) || 60, 1), 7 * 86400));
  if (r.status === 404) return null;
  const d: any = await r.json().catch(() => null);
  if (!r.ok) throw new SpotifyError(r.status >= 500 ? 502 : r.status, d?.error?.message ?? `Spotify answered ${r.status}`);
  return d;
}
/** One track by its Spotify id (null when Spotify has none). Batch lookups are gone for apps in development mode. */
export async function trackById(id: string): Promise<any | null> { return /^[A-Za-z0-9]{22}$/.test(id) ? catalog(`/tracks/${id}`) : null; }
/** One artist by its Spotify id (their genres). */
export async function artistById(id: string): Promise<any | null> { return /^[A-Za-z0-9]{22}$/.test(id) ? catalog(`/artists/${id}`) : null; }

const pickImage = (imgs: any[] | undefined, want = 64) => (imgs ?? []).slice().sort((a, b) => Math.abs((a.width ?? 0) - want) - Math.abs((b.width ?? 0) - want))[0]?.url ?? null;

export async function now() {
  const d = await sp("/me/player?additional_types=track,episode");
  if (!d) return { idle: true };
  const it = d.item;
  return {
    idle: false, isPlaying: !!d.is_playing, progressMs: d.progress_ms ?? 0, shuffle: !!d.shuffle_state, repeat: d.repeat_state ?? "off",
    device: d.device ? { id: d.device.id, name: d.device.name, type: d.device.type, volume: d.device.volume_percent, canVolume: d.device.supports_volume !== false } : null,
    item: it ? {
      uri: it.uri, name: it.name, durationMs: it.duration_ms,
      artists: it.artists ? it.artists.map((a: any) => a.name).join(", ") : it.show?.name ?? "",
      album: it.album?.name ?? it.show?.name ?? "", image: pickImage(it.album?.images ?? it.images ?? it.show?.images),
      url: it.external_urls?.spotify ?? null,
    } : null,
  };
}
export async function devices() {
  const d = await sp("/me/player/devices");
  return (d?.devices ?? []).map((x: any) => ({ id: x.id, name: x.name, type: x.type, active: !!x.is_active, volume: x.volume_percent, restricted: !!x.is_restricted }));
}
export async function search(q: string) {
  const term = q.trim().slice(0, 200);
  if (!term) return { tracks: [], playlists: [], albums: [] };
  const d = await sp(`/search?${new URLSearchParams({ q: term, type: "track,playlist,album", limit: "6" })}`);
  return {
    tracks: (d?.tracks?.items ?? []).filter(Boolean).map((t: any) => ({ uri: t.uri, name: t.name, sub: t.artists.map((a: any) => a.name).join(", "), image: pickImage(t.album?.images) })),
    playlists: (d?.playlists?.items ?? []).filter(Boolean).map((p: any) => ({ uri: p.uri, name: p.name, sub: p.owner?.display_name ?? "", image: pickImage(p.images) })),
    albums: (d?.albums?.items ?? []).filter(Boolean).map((a: any) => ({ uri: a.uri, name: a.name, sub: a.artists.map((x: any) => x.name).join(", "), image: pickImage(a.images) })),
  };
}
export async function playlists() {
  const d = await sp("/me/playlists?limit=30");
  return (d?.items ?? []).filter(Boolean).map((p: any) => ({ uri: p.uri, name: p.name, sub: `${p.tracks?.total ?? 0} songs`, image: pickImage(p.images) }));
}

/** One control action. Only these, with checked values — nothing else reaches the Spotify API. */
export async function control(b: any) {
  const dev = typeof b?.deviceId === "string" && /^[\w-]{6,80}$/.test(b.deviceId) ? `?device_id=${encodeURIComponent(b.deviceId)}` : "";
  const uri = typeof b?.uri === "string" && /^spotify:(track|playlist|album|artist|episode|show):[A-Za-z0-9]{10,40}$/.test(b.uri) ? b.uri : null;
  switch (b?.action) {
    case "play":
      if (uri) return sp(`/me/player/play${dev}`, { method: "PUT", body: JSON.stringify(/:track:|:episode:/.test(uri) ? { uris: [uri] } : { context_uri: uri }) });
      return sp(`/me/player/play${dev}`, { method: "PUT" });
    case "pause": return sp(`/me/player/pause${dev}`, { method: "PUT" });
    case "next": return sp(`/me/player/next${dev}`, { method: "POST" });
    case "previous": return sp(`/me/player/previous${dev}`, { method: "POST" });
    case "volume": { const v = Math.round(Number(b.value)); if (!(v >= 0 && v <= 100)) throw new SpotifyError(400, "volume is 0–100"); return sp(`/me/player/volume?volume_percent=${v}${dev ? `&${dev.slice(1)}` : ""}`, { method: "PUT" }); }
    case "seek": { const ms = Math.round(Number(b.value)); if (!(ms >= 0)) throw new SpotifyError(400, "bad position"); return sp(`/me/player/seek?position_ms=${ms}`, { method: "PUT" }); }
    case "shuffle": return sp(`/me/player/shuffle?state=${b.value ? "true" : "false"}`, { method: "PUT" });
    case "repeat": { const m = ["off", "context", "track"].includes(b.value) ? b.value : "off"; return sp(`/me/player/repeat?state=${m}`, { method: "PUT" }); }
    case "transfer": if (!dev) throw new SpotifyError(400, "pick a device"); return sp("/me/player", { method: "PUT", body: JSON.stringify({ device_ids: [b.deviceId], play: b.play !== false }) });
    case "queue": if (!uri) throw new SpotifyError(400, "nothing to queue"); return sp(`/me/player/queue?uri=${encodeURIComponent(uri)}`, { method: "POST" });
    default: throw new SpotifyError(400, "unknown action");
  }
}
