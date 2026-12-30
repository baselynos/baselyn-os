// Signing in to one shared project from ChatGPT or Claude (server/project-ai.ts): the OAuth 2.1 those apps speak, for a
// person with an invite code. No account, no password, no cookie.
//   1. The app asks the project's address and is told where to sign in (metadata), then registers itself. Only ChatGPT's
//      and Claude's own return addresses are taken, and a program on the person's own computer (localhost).
//   2. The person's browser opens our page: they type the code, see exactly what they're opening and who will read it,
//      and press Allow. The page carries its own signed copy of what the app asked for, so nothing is kept for a visitor
//      without a code.
//   3. The app trades the one-use answer (PKCE) for its keys. Only then is the invite code used up.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { config } from "./config.ts";
import { ContentError } from "./content-files.ts";
import * as features from "./features.ts";
import { hostOf } from "./host-name.ts";
import * as ai from "./project-ai.ts";
import * as collab from "./project-collab.ts";
import { SHARE_HEADERS, renderAiAllow, renderAiCode, renderAiMessage, type SharePage } from "./project-share.ts";
import { secureRequest } from "./secure-page.ts";
import { brandFont, brandLogo } from "./share-brand.ts";
import { Buckets, visitorOf } from "./share-limits.ts";

const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const SCOPES = ["project", "offline_access"];

/** The address this request came in on, as an app would write it: https, except on this machine itself. */
export function originOf(req: IncomingMessage): string {
  const host = (hostOf(req) ?? "").replace(/:443$/, "");
  return `${!secureRequest(req) && /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host) ? "http" : "https"}://${host}`;
}
export const issuerOf = (origin: string) => `${origin}/ai`;
export const metadataUrl = (origin: string, id: string) => `${origin}/.well-known/oauth-protected-resource/ai/p/${id}`;

// ── Which apps ────────────────────────────────────────────
/** The app behind a return address, by the address alone (what an app says its name is counts for nothing). */
export function appFor(raw: unknown): { app: string; uri: string; local: boolean } | null {
  if (typeof raw !== "string" || raw.length > 400) return null;
  if (raw === "https://claude.ai/api/mcp/auth_callback" || raw === "https://claude.com/api/mcp/auth_callback") return { app: "Claude", uri: raw, local: false };
  if (raw === "https://chatgpt.com/connector_platform_oauth_redirect" || /^https:\/\/chatgpt\.com\/connector\/oauth\/[A-Za-z0-9_-]{1,200}$/.test(raw)) return { app: "ChatGPT", uri: raw, local: false };
  if (/^http:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?(\/[A-Za-z0-9._~/-]{0,200})?$/.test(raw)) {
    const url = URL.parse(raw);
    return url && url.href.replace(/\/$/, "") === raw.replace(/\/$/, "") ? { app: "AI app", uri: raw, local: true } : null;
  }
  return null;
}
/** A program on the person's computer picks a new port each time; everything else is letter for letter. */
const portless = (uri: string) => uri.replace(/^(http:\/\/(?:127\.0\.0\.1|localhost)):\d+/, "$1");
const URIS_MAX = 5;
function clientId(uris: string[]) {
  const said = Buffer.from(JSON.stringify(uris)).toString("base64url");
  return `bwai_${said}.${ai.sign("client", said)}`;
}
/** The return addresses a client id was given for; null when this OS never made it. */
function clientUris(id: unknown): string[] | null {
  const m = typeof id === "string" && id.length <= 4_000 ? /^bwai_([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/.exec(id) : null;
  if (!m || !ai.signed("client", m[1], m[2])) return null;
  try { return JSON.parse(Buffer.from(m[1], "base64url").toString("utf8")) as string[]; } catch { return null; }
}
const registered = (uris: string[], uri: string) => uris.some((u) => u === uri || (appFor(u)?.local && portless(u) === portless(uri)));

// ── What's under way ──────────────────────────────────────
/** What an app asked for, carried by the page itself, signed. */
type Asked = { client: string; uri: string; state: string | null; challenge: string; resource: string; origin: string; at: number };
type Ticket = { asked: Asked; invited: ai.Invited; until: number };
type Answer = { asked: Asked; invited: ai.Invited; until: number; link: string | null };
const PAGE_MS = 30 * 60_000, TICKET_MS = 10 * 60_000, ANSWER_MS = 2 * 60_000, HELD = 500;
const tickets = new Map<string, Ticket>(), answers = new Map<string, Answer>();
function hold<T extends { until: number }>(map: Map<string, T>, key: string, value: T) {
  const now = Date.now();
  for (const [k, v] of map) if (v.until <= now) map.delete(k);
  while (map.size >= HELD) map.delete(map.keys().next().value!);
  map.set(key, value);
}
const pack = (asked: Asked) => { const said = Buffer.from(JSON.stringify(asked)).toString("base64url"); return `${said}.${ai.sign("asked", said)}`; };
function unpack(value: string | null, origin: string): Asked | null {
  const m = /^([A-Za-z0-9_-]{1,16000})\.([A-Za-z0-9_-]{43})$/.exec(value ?? "");
  if (!m || !ai.signed("asked", m[1], m[2])) return null;
  const asked = JSON.parse(Buffer.from(m[1], "base64url").toString("utf8")) as Asked;
  return asked.origin === origin && Date.now() - asked.at < PAGE_MS ? asked : null;
}
// codes tried by one visitor: twenty, then one every 45 seconds (a code is 12 characters, far past guessing)
const tries = new Buckets(() => ({ burst: 20, perSecond: 1 / 45 }));
// and on one project, from everywhere: far more than the people invited to it could need
const projectTries = new Buckets(() => ({ burst: 500, perSecond: 1 }));

// ── Answers ───────────────────────────────────────────────
const NO_STORE = { "cache-control": "no-store", pragma: "no-cache", "x-content-type-options": "nosniff" };
function data(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { ...NO_STORE, "content-type": "application/json" });
  res.end(JSON.stringify(body));
}
const refuse = (res: ServerResponse, status: number, error: string, words: string) => data(res, status, { error, error_description: words });
function page(req: IncomingMessage, res: ServerResponse, status: number, p: SharePage) {
  if (req.method === "POST") collab.letGoAfterAnswer(req, res);
  res.writeHead(status, { ...p.headers, "content-type": "text/html; charset=utf-8" });
  res.end(req.method === "HEAD" ? undefined : p.html);
}
/** Back to the app, with the answer and who it's from. Only ever to a return address checked above. */
function back(req: IncomingMessage, res: ServerResponse, to: Pick<Asked, "uri" | "state" | "origin">, say: Record<string, string>) {
  const url = new URL(to.uri);
  for (const [k, v] of Object.entries(say)) url.searchParams.set(k, v);
  if (to.state !== null) url.searchParams.set("state", to.state);
  url.searchParams.set("iss", issuerOf(to.origin));
  if (req.method === "POST") collab.letGoAfterAnswer(req, res);
  res.writeHead(303, { ...NO_STORE, location: url.href, "referrer-policy": "no-referrer", "content-length": 0 });
  res.end();
}

function metadata(origin: string) {
  const issuer = issuerOf(origin);
  return {
    issuer, authorization_endpoint: `${issuer}/oauth/authorize`, token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`, revocation_endpoint: `${issuer}/oauth/revoke`,
    response_types_supported: ["code"], response_modes_supported: ["query"], grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none"], revocation_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"], scopes_supported: SCOPES, authorization_response_iss_parameter_supported: true,
  };
}

// ── The steps ─────────────────────────────────────────────
/** What was sent. Switched off while it was on its way in, nothing is done with it. */
async function sent(req: IncomingMessage, max: number) {
  const raw = await collab.readRaw(req, max);
  if (!features.on("projectAi")) throw new ContentError(404, features.FEATURE_OFF);
  return raw.toString("utf8");
}
async function register(req: IncomingMessage, res: ServerResponse) {
  const raw = await sent(req, 16_000);
  let input: any;
  try { input = JSON.parse(raw); } catch { return refuse(res, 400, "invalid_client_metadata", "Send the app’s details as JSON."); }
  const uris = input?.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > URIS_MAX || !uris.every((u) => appFor(u)))
    return refuse(res, 400, "invalid_redirect_uri", "This project opens in ChatGPT, in Claude, or in an AI app on your own computer.");
  data(res, 201, {
    client_id: clientId(uris), client_id_issued_at: Math.floor(Date.now() / 1000), client_name: appFor(uris[0])!.app, redirect_uris: uris,
    token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], scope: SCOPES.join(" "),
  });
}

const START_AGAIN = "Go back to your AI app and press Connect again.";
function begin(req: IncomingMessage, res: ServerResponse, url: URL) {
  const q = url.searchParams, origin = originOf(req), one = (k: string) => (q.getAll(k).length === 1 ? q.get(k) : null);
  const uris = clientUris(one("client_id")), app = appFor(one("redirect_uri"));
  // an app this OS never met, or a return address it didn't give: nothing is ever sent there
  if (!uris || !app || !registered(uris, app.uri)) return page(req, res, 400, renderAiMessage("This sign-in didn’t come from your AI app", START_AGAIN));
  const state = one("state"), to = { uri: app.uri, state, origin };
  if (state !== null && state.length > 4_096) return back(req, res, { ...to, state: null }, { error: "invalid_request" });
  if (one("response_type") !== "code") return back(req, res, to, { error: "unsupported_response_type" });
  const challenge = one("code_challenge") ?? "";
  if (one("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return back(req, res, to, { error: "invalid_request", error_description: "PKCE with S256 is needed." });
  const resource = one("resource");
  if (!ai.idIn(origin, resource)) return back(req, res, to, { error: "invalid_target", error_description: "Use the project address exactly as it was sent." });
  const asked: Asked = { client: sha(one("client_id")!), uri: app.uri, state, challenge, resource: resource!, origin, at: Date.now() };
  page(req, res, 200, renderAiCode({ request: pack(asked), app: app.app, local: app.local, to: app.uri, owner: config.instance.owner, error: null }));
}

async function press(req: IncomingMessage, res: ServerResponse) {
  const stop = (status: number, title: string, words = START_AGAIN) => page(req, res, status, renderAiMessage(title, words));
  if (!collab.sameOrigin(req) || !/^application\/x-www-form-urlencoded\b/i.test(String(req.headers["content-type"] ?? ""))) return stop(403, "Use the buttons on the sign-in page");
  const form = new URLSearchParams(await sent(req, 24_000)), origin = originOf(req);
  const ticketId = form.get("ticket");
  if (ticketId === null) {
    // the first page: the code
    const asked = unpack(form.get("request"), origin);
    if (!asked) return stop(400, "This sign-in page is too old");
    if (form.get("answer") === "cancel") return back(req, res, asked, { error: "access_denied" });
    const app = appFor(asked.uri)!;
    const again = (status: number, error: string) => page(req, res, status, renderAiCode({ request: form.get("request")!, app: app.app, local: app.local, to: asked.uri, owner: config.instance.owner, error }));
    const id = ai.idIn(origin, asked.resource)!;
    if (!tries.take(visitorOf(req)) || !projectTries.take(id)) return again(429, "That’s a lot of tries. Wait a few minutes, then type the code again.");
    const invited = ai.invited(id, form.get("code"));
    const guest = invited && collab.aiGuest(invited.path, invited.person);
    if (guest === "paused") return again(403, collab.aiPaused());
    if (guest === "away") return again(503, "This project can’t be reached right now. Try again in a few minutes.");
    // one answer for a wrong code, a used one, an old one and one for another project
    if (!invited || !guest || guest === "gone") return again(400, `That code doesn’t open this project. Check it, or ask ${config.instance.owner} for a new one.`);
    const ticket = randomBytes(24).toString("base64url");
    hold(tickets, sha(ticket), { asked, invited, until: Date.now() + TICKET_MS });
    return page(req, res, 200, renderAiAllow({
      ticket, app: app.app, local: app.local, to: asked.uri, owner: config.instance.owner, project: guest.p.name, person: guest.person.label,
      role: guest.person.role, parts: collab.aiParts(guest.p),
    }));
  }
  // the second page: Allow or Cancel, once
  const held = tickets.get(sha(ticketId));
  tickets.delete(sha(ticketId));
  if (!held || held.until <= Date.now() || held.asked.origin !== origin) return stop(400, "This sign-in page is too old");
  if (form.get("answer") !== "allow") return back(req, res, held.asked, { error: "access_denied" });
  const guest = collab.aiGuest(held.invited.path, held.invited.person);
  if (guest === "paused") return stop(403, "Sharing is off on this project", "Ask the person who invited you to turn it back on.");
  if (guest === "away") return stop(503, "This project can’t be reached right now", "Try again in a few minutes.");
  if (typeof guest === "string" || !ai.stillInvited(held.invited)) return stop(400, "That code doesn’t open this project any more", `Ask ${config.instance.owner} for a new one.`);
  const code = `bwac_${randomBytes(32).toString("base64url")}`;
  hold(answers, sha(code), { asked: held.asked, invited: held.invited, until: Date.now() + ANSWER_MS, link: null });
  back(req, res, held.asked, { code });
}

async function token(req: IncomingMessage, res: ServerResponse) {
  if (!/^application\/x-www-form-urlencoded\b/i.test(String(req.headers["content-type"] ?? ""))) return refuse(res, 400, "invalid_request", "Send this as a form.");
  const form = new URLSearchParams(await sent(req, 24_000)), origin = originOf(req);
  const client = form.get("client_id") ?? "", resource = form.get("resource");
  if (!clientUris(client)) return refuse(res, 401, "invalid_client", "Register again.");
  if (resource !== null && !ai.idIn(origin, resource)) return refuse(res, 400, "invalid_target", "Use the project address exactly as it was sent.");
  const give = (t: ai.Tokens | collab.AiShut) => {
    // (what they hold stays good: the app asks again later)
    if (t === "away" || t === "paused") { res.setHeader("retry-after", "60"); return refuse(res, 503, "temporarily_unavailable", t === "paused" ? collab.aiPaused() : "This project can’t be reached right now."); }
    if (t === "gone") return refuse(res, 400, "invalid_grant", "Sign in again.");
    data(res, 200, { access_token: t.access, token_type: "Bearer", expires_in: ai.ACCESS_SECONDS, refresh_token: t.refresh, scope: SCOPES.join(" ") });
  };
  if (form.get("grant_type") === "refresh_token") return give(ai.renew(form.get("refresh_token") ?? "", client, resource));
  if (form.get("grant_type") !== "authorization_code") return refuse(res, 400, "unsupported_grant_type", "Use authorization_code or refresh_token.");
  const a = answers.get(sha(form.get("code") ?? ""));
  if (!a || a.until <= Date.now()) return give("gone");
  // used twice: someone has a copy, so what it opened is closed too
  if (a.link !== null) { ai.drop(a.link); return give("gone"); }
  const verifier = form.get("code_verifier") ?? "", proof = createHash("sha256").update(verifier).digest("base64url");
  if (!same(a.asked.client, sha(client)) || form.get("redirect_uri") !== a.asked.uri || a.asked.origin !== origin
    || (resource !== null && resource !== a.asked.resource) || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || !same(proof, a.asked.challenge)) return give("gone");
  const made = ai.connect(a.invited, { resource: a.asked.resource, client, app: appFor(a.asked.uri)!.app });
  if (typeof made !== "string") a.link = made.link;
  give(made);
}

/** Everything under /ai/oauth/, the metadata, and what the sign-in page loads. True when it was one of those. */
export async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const path = url.pathname, method = req.method ?? "GET", get = method === "GET" || method === "HEAD", origin = originOf(req);
  const only = (allow: string) => { res.setHeader("allow", allow); refuse(res, 405, "invalid_request", "Not that way."); return true; };
  const about = /^\/\.well-known\/oauth-protected-resource\/ai\/p\/([a-f0-9]{20})$/.exec(path);
  if (about) {
    if (!get) return only("GET");
    // the same for any id: whether there's a project behind it is for someone with a code to find out
    data(res, 200, { resource: ai.resourceFor(origin, about[1]), resource_name: "Shared project", authorization_servers: [issuerOf(origin)], scopes_supported: ["project"], bearer_methods_supported: ["header"] });
    return true;
  }
  if (/^\/\.well-known\/(oauth-authorization-server|openid-configuration)\/ai$|^\/ai\/\.well-known\/(oauth-authorization-server|openid-configuration)$/.test(path)) {
    if (!get) return only("GET");
    data(res, 200, metadata(origin));
    return true;
  }
  const asset = /^\/ai\/(?:fonts\/([a-z0-9-]{1,24})\.woff2|brand\/(logo|logo-dark))$/.exec(path);
  if (asset) {
    if (!get) return only("GET");
    const file = asset[1] ? brandFont(asset[1]) : null, logo = asset[2] ? brandLogo(asset[2] as "logo" | "logo-dark") : null, abs = file ?? logo?.abs;
    let bytes: Buffer | null = null;
    try { bytes = abs ? readFileSync(abs) : null; } catch { /* not there */ }
    res.writeHead(bytes ? 200 : 404, { ...SHARE_HEADERS, "content-security-policy": "sandbox; default-src 'none'", "cross-origin-resource-policy": "same-origin",
      "content-type": bytes ? (file ? "font/woff2" : logo!.type) : "text/plain; charset=utf-8", "content-length": bytes?.length ?? 0 });
    res.end(method === "HEAD" ? undefined : bytes ?? undefined);
    return true;
  }
  if (path === "/ai/oauth/authorize") {
    if (get) begin(req, res, url);
    else if (method === "POST") await press(req, res);
    else return only("GET, POST");
    return true;
  }
  if (path !== "/ai/oauth/register" && path !== "/ai/oauth/token" && path !== "/ai/oauth/revoke") return false;
  if (method !== "POST") return only("POST");
  if (path === "/ai/oauth/register") await register(req, res);
  else if (path === "/ai/oauth/token") await token(req, res);
  else {
    ai.letGo(new URLSearchParams(await sent(req, 24_000)).get("token") ?? "");
    data(res, 200, {});
  }
  return true;
}
