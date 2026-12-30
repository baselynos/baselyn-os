import { after, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { request as httpRequest } from "node:http";
import { AGENT_KEY, TOKEN, client, configure, sandbox, start, stop } from "./helpers.ts";

const servers: ChildProcess[] = [];
after(async () => { for (const s of servers) await stop(s); });

/** Real HTTP client that preserves custom Host headers (unlike WHATWG fetch, which strips Host). */
function rawReq(base: string, method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; text: string; json: any }> {
  const u = new URL(base);
  return new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: u.hostname, port: u.port, method, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json: any = null;
        try { json = text ? JSON.parse(text) : null; } catch {}
        resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json });
      });
    });
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

async function rpc(base: string, path: string, body: unknown, headers: Record<string, string>) {
  return rawReq(base, "POST", path, { "content-type": "application/json", ...headers }, JSON.stringify(body));
}

test("Remote MCP Streamable HTTP + OAuth 2.1 PKCE/DCR + resource binding + consent ceiling + CSRF + bridge isolation", async () => {
  const box = await sandbox();
  configure(box, (c) => {
    c.mcp = { publicUrl: "https://mcp.example.com" };
  });
  const srv = await start(box);
  servers.push(srv);
  const api = client(box);
  const bridgeHost = { host: "mcp.example.com" };
  const bridgeOrigin = { ...bridgeHost, origin: "https://mcp.example.com", "sec-fetch-site": "same-origin" };

  // 1. Bridge-only host isolation: non-MCP/OAuth routes MUST return 404
  for (const blocked of ["/", "/os/login", "/os/api/auth/me", "/os/api/ai-access", "/os/api/agent/whoami"]) {
    const r = await rawReq(box.base, "GET", blocked, bridgeHost);
    assert.equal(r.status, 404, `MCP bridge host must return 404 on ${blocked}`);
  }

  // 2. Full env agent key is REFUSED on public MCP bridge host; WWW-Authenticate points to endpoint-specific metadata
  const envOnBridge = await rpc(box.base, "/mcp", { jsonrpc: "2.0", id: 1, method: "initialize" }, { ...bridgeHost, authorization: `Bearer ${AGENT_KEY}` });
  assert.equal(envOnBridge.status, 401);
  assert.match(String(envOnBridge.headers["www-authenticate"] ?? ""), /resource_metadata="https:\/\/mcp\.example\.com\/\.well-known\/oauth-protected-resource\/mcp"/);

  // Cross-origin OR wrong-scheme browser request to /mcp is rejected (403)
  const crossOriginMcp = await rpc(box.base, "/mcp", { jsonrpc: "2.0", id: 1, method: "initialize" }, { ...bridgeHost, origin: "https://evil.example" });
  assert.equal(crossOriginMcp.status, 403);
  const wrongSchemeMcp = await rpc(box.base, "/mcp", { jsonrpc: "2.0", id: 1, method: "initialize" }, { ...bridgeHost, origin: "http://mcp.example.com" });
  assert.equal(wrongSchemeMcp.status, 403);

  // 3. Scoped Bearer key (Grok / custom connector flow) works on /mcp over the bridge host
  const grokCreate = await api.post("/os/api/ai-access", { name: "Grok Bot", scopes: ["memory", "finance"], mode: "write" });
  const grokKey: string = grokCreate.data.key;
  const grokHdr = { ...bridgeHost, authorization: `Bearer ${grokKey}` };

  const init = await rpc(box.base, "/mcp", { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }, grokHdr);
  assert.equal(init.status, 200);
  assert.equal(init.json.result.protocolVersion, "2025-06-18");

  // Batch arrays rejected under 2025-06-18; ID-less tools/call rejected
  const batchRej = await rpc(box.base, "/mcp", [{ jsonrpc: "2.0", id: 1, method: "ping" }], { ...grokHdr, "mcp-protocol-version": "2025-06-18" });
  assert.equal(batchRej.status, 400);
  const noIdCall = await rpc(box.base, "/mcp", { jsonrpc: "2.0", method: "tools/call", params: { name: "bwos_finance_overview", arguments: {} } }, grokHdr);
  assert.equal(noIdCall.status, 200);
  assert.equal(noIdCall.json.error?.code, -32600);

  const notif = await rpc(box.base, "/mcp", { jsonrpc: "2.0", method: "notifications/initialized" }, grokHdr);
  assert.equal(notif.status, 202);

  const list = await rpc(box.base, "/mcp", { jsonrpc: "2.0", id: 2, method: "tools/list" }, grokHdr);
  assert.equal(list.status, 200);
  const toolNames: string[] = list.json.result.tools.map((t: any) => t.name);
  assert.ok(toolNames.includes("bwos_memory_save"));
  assert.ok(toolNames.includes("bwos_finance_overview"));
  assert.ok(!toolNames.includes("bwos_projects_list"), "unscoped projects tools hidden");
  assert.ok(!toolNames.includes("bwos_library_upload"), "local upload tools excluded on remote MCP");
  assert.ok(!toolNames.includes("bwos_health"), "env-only diagnostics hidden on remote MCP");

  // Calling an allowed tool executes internally and succeeds
  const saveCall = await rpc(box.base, "/mcp", {
    jsonrpc: "2.0", id: 3, method: "tools/call",
    params: { name: "bwos_memory_save", arguments: { title: "From Grok MCP", body: "Remote MCP save works.", kind: "note" } },
  }, grokHdr);
  assert.equal(saveCall.status, 200);
  assert.ok(!saveCall.json.result.isError);
  assert.match(saveCall.json.result.content[0].text, /From Grok MCP/);

  // Calling an out-of-scope tool returns isError
  const badCall = await rpc(box.base, "/mcp", {
    jsonrpc: "2.0", id: 4, method: "tools/call",
    params: { name: "bwos_projects_list", arguments: {} },
  }, grokHdr);
  assert.equal(badCall.status, 200);
  assert.equal(badCall.json.result.isError, true);

  // 4. OAuth 2.1 Discovery + DCR + Owner Consent + PKCE S256 (ChatGPT / Claude.ai flow)
  const prm = (await rawReq(box.base, "GET", "/.well-known/oauth-protected-resource/mcp", bridgeHost)).json;
  assert.equal(prm.resource, "https://mcp.example.com/mcp");
  assert.deepEqual(prm.authorization_servers, ["https://mcp.example.com"]);

  const prmOs = (await rawReq(box.base, "GET", "/.well-known/oauth-protected-resource/os/mcp", bridgeHost)).json;
  assert.equal(prmOs.resource, "https://mcp.example.com/os/mcp");

  const asMeta = (await rawReq(box.base, "GET", "/.well-known/oauth-authorization-server", bridgeHost)).json;
  assert.equal(asMeta.authorization_endpoint, "https://mcp.example.com/os/oauth/authorize");
  assert.equal(asMeta.token_endpoint, "https://mcp.example.com/os/oauth/token");
  assert.deepEqual(asMeta.code_challenge_methods_supported, ["S256"]);
  assert.deepEqual(asMeta.token_endpoint_auth_methods_supported, ["none"]);

  // Reject non-HTTPS non-localhost redirect URI
  const badReg = await rawReq(box.base, "POST", "/os/oauth/register", { ...bridgeHost, "content-type": "application/json" }, JSON.stringify({ client_name: "Evil", redirect_uris: ["http://evil.example/cb"] }));
  assert.equal(badReg.status, 400);

  // Register valid ChatGPT-like HTTPS client
  const regRes = await rawReq(box.base, "POST", "/os/oauth/register", { ...bridgeHost, "content-type": "application/json" }, JSON.stringify({ client_name: "ChatGPT Connector", redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"] }));
  assert.equal(regRes.status, 201);
  const reg = regRes.json;
  const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";

  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");

  // GET consent page (unauthenticated on bridge host -> inline password box, and NEVER leaks existing connection names!)
  const authPath = `/os/oauth/authorize?response_type=code&client_id=${encodeURIComponent(reg.client_id)}&redirect_uri=${encodeURIComponent(redirectUri)}&code_challenge=${encodeURIComponent(challenge)}&code_challenge_method=S256&state=xyz123&resource=${encodeURIComponent("https://mcp.example.com/mcp")}`;
  const consentRes = await rawReq(box.base, "GET", authPath, bridgeHost);
  assert.equal(consentRes.status, 200);
  const consentHtml = consentRes.text;
  assert.match(consentHtml, /ChatGPT Connector/);
  assert.match(consentHtml, /name="owner_token"/);
  assert.doesNotMatch(consentHtml, /Grok Bot/, "unauthenticated consent page never leaks existing AI connection names");
  const nonce = consentHtml.match(/name="nonce" value="([^"]+)"/)?.[1];
  assert.ok(nonce, "consent page carries CSRF nonce");

  // Cross-site POST to /os/oauth/authorize is rejected (403)
  const csrfPost = await rawReq(
    box.base, "POST", "/os/oauth/authorize",
    { ...bridgeHost, origin: "https://evil.example", "sec-fetch-site": "cross-site", "content-type": "application/x-www-form-urlencoded" },
    new URLSearchParams({ nonce, decision: "allow", owner_token: TOKEN, connection_id: "__new__", new_name: "Evil CSRF", mode: "read", scopes: "finance" }).toString(),
  );
  assert.equal(csrfPost.status, 403);

  // Wrong owner password is refused (401)
  const wrongPw = await rawReq(
    box.base, "POST", "/os/oauth/authorize",
    { ...bridgeOrigin, "content-type": "application/x-www-form-urlencoded" },
    new URLSearchParams({ nonce, decision: "allow", owner_token: "wrong-password", connection_id: "__new__", new_name: "Athena OAuth", mode: "read", scopes: "finance" }).toString(),
  );
  assert.equal(wrongPw.status, 401);

  // Correct owner password approves Finance-only read-only connection, sets NO session cookie
  const approve = await rawReq(
    box.base, "POST", "/os/oauth/authorize",
    { ...bridgeOrigin, "content-type": "application/x-www-form-urlencoded" },
    new URLSearchParams({ nonce, decision: "allow", owner_token: TOKEN, connection_id: "__new__", new_name: "Athena OAuth", mode: "read", scopes: "finance" }).toString(),
  );
  assert.equal(approve.status, 303);
  const setCookies = Array.isArray(approve.headers["set-cookie"]) ? approve.headers["set-cookie"].join(";") : String(approve.headers["set-cookie"] ?? "");
  assert.doesNotMatch(setCookies, /bwos=/, "bridge OAuth consent never sets an OS session cookie");
  const loc = new URL(String(approve.headers.location));
  assert.equal(loc.origin + loc.pathname, redirectUri);
  assert.equal(loc.searchParams.get("state"), "xyz123");
  const code = loc.searchParams.get("code")!;
  assert.ok(code);

  // Exchange auth code with valid PKCE verifier + matching resource
  const tokRes = await rawReq(
    box.base, "POST", "/os/oauth/token",
    { ...bridgeHost, "content-type": "application/x-www-form-urlencoded" },
    new URLSearchParams({ grant_type: "authorization_code", code, client_id: reg.client_id, redirect_uri: redirectUri, code_verifier: verifier, resource: "https://mcp.example.com/mcp" }).toString(),
  );
  assert.equal(tokRes.status, 200);
  const tok = tokRes.json;
  assert.match(tok.access_token, /^bwo_/);
  assert.match(tok.refresh_token, /^bwr_/);

  // Separate auth code: exchanging with a mismatched RFC 8707 resource is rejected (400) and burns the single-use code
  const consent2 = await rawReq(box.base, "GET", authPath, bridgeHost);
  const nonce2 = consent2.text.match(/name="nonce" value="([^"]+)"/)?.[1] ?? "";
  assert.ok(nonce2);
  const approve2 = await rawReq(
    box.base, "POST", "/os/oauth/authorize",
    { ...bridgeOrigin, "content-type": "application/x-www-form-urlencoded" },
    new URLSearchParams({ nonce: nonce2, decision: "allow", owner_token: TOKEN, connection_id: "__new__", new_name: "Mismatch Check", mode: "read", scopes: "finance" }).toString(),
  );
  const code2 = new URL(String(approve2.headers.location)).searchParams.get("code")!;
  const badResExchange = await rawReq(
    box.base, "POST", "/os/oauth/token",
    { ...bridgeHost, "content-type": "application/x-www-form-urlencoded" },
    new URLSearchParams({ grant_type: "authorization_code", code: code2, client_id: reg.client_id, redirect_uri: redirectUri, code_verifier: verifier, resource: "https://mcp.example.com/os/mcp" }).toString(),
  );
  assert.equal(badResExchange.status, 400);

  // OAuth access token works on /mcp strictly within Finance read-only scope
  const oauthHdr = { ...bridgeHost, authorization: `Bearer ${tok.access_token}` };
  const oauthList = await rpc(box.base, "/mcp", { jsonrpc: "2.0", id: 10, method: "tools/list" }, oauthHdr);
  assert.equal(oauthList.status, 200);
  const oauthTools: string[] = oauthList.json.result.tools.map((t: any) => t.name);
  assert.ok(oauthTools.includes("bwos_finance_overview"));
  assert.ok(!oauthTools.includes("bwos_memory_save"));
  assert.ok(!oauthTools.includes("bwos_invoices_make"));

  // Resource isolation: OAuth token bound to /mcp is REJECTED on /os/mcp AND on direct REST /os/api/agent/*
  const wrongEndpoint = await rpc(box.base, "/os/mcp", { jsonrpc: "2.0", id: 11, method: "tools/list" }, oauthHdr);
  assert.equal(wrongEndpoint.status, 401, "OAuth token bound to /mcp must not work on /os/mcp");
  const directRest = await fetch(`${box.base}/os/api/agent/finance/overview`, { headers: { authorization: `Bearer ${tok.access_token}` } });
  assert.equal(directRest.status, 403, "OAuth MCP token must never work on direct REST API");

  // Consent-time permission ceiling: widening the connection later does NOT widen already-issued OAuth tokens!
  const allConns = (await api.get("/os/api/ai-access")).data.connections;
  const athenaOauth = allConns.find((c: any) => c.name === "Athena OAuth");
  assert.ok(athenaOauth);
  await api.patch(`/os/api/ai-access/${athenaOauth.id}`, { scopes: ["finance", "memory"], mode: "write" });
  const afterWiden = await rpc(box.base, "/mcp", { jsonrpc: "2.0", id: 12, method: "tools/list" }, oauthHdr);
  const widenedTools: string[] = afterWiden.json.result.tools.map((t: any) => t.name);
  assert.ok(!widenedTools.includes("bwos_memory_save"), "existing OAuth token capped at consent-time scopes");
  assert.ok(!widenedTools.includes("bwos_invoices_make"), "existing OAuth token capped at consent-time read mode");

  // Refresh token rotation (requires client_id)
  const refNoClient = await rawReq(
    box.base, "POST", "/os/oauth/token",
    { ...bridgeHost, "content-type": "application/x-www-form-urlencoded" },
    new URLSearchParams({ grant_type: "refresh_token", refresh_token: tok.refresh_token }).toString(),
  );
  assert.equal(refNoClient.status, 400);

  const ref1 = await rawReq(
    box.base, "POST", "/os/oauth/token",
    { ...bridgeHost, "content-type": "application/x-www-form-urlencoded" },
    new URLSearchParams({ grant_type: "refresh_token", refresh_token: tok.refresh_token, client_id: reg.client_id }).toString(),
  );
  assert.equal(ref1.status, 200);
  const tok2 = ref1.json;
  assert.notEqual(tok2.access_token, tok.access_token);
  assert.notEqual(tok2.refresh_token, tok.refresh_token);

  // Replaying the consumed refresh token revokes the entire token family!
  const replay = await rawReq(
    box.base, "POST", "/os/oauth/token",
    { ...bridgeHost, "content-type": "application/x-www-form-urlencoded" },
    new URLSearchParams({ grant_type: "refresh_token", refresh_token: tok.refresh_token, client_id: reg.client_id }).toString(),
  );
  assert.equal(replay.status, 400);
  const afterReplay = await rpc(box.base, "/mcp", { jsonrpc: "2.0", id: 13, method: "tools/list" }, { ...bridgeHost, authorization: `Bearer ${tok2.access_token}` });
  assert.equal(afterReplay.status, 401, "replayed refresh token revokes the new access token too");

  // 5. Public OAuth consent NEVER substitutes OS password for Finance PIN when Finance PIN is set
  assert.equal((await api.post("/os/api/finance/lock/set", { pin: "7373" })).status, 200);
  const finConsent = await rawReq(box.base, "GET", authPath, bridgeHost);
  assert.match(finConsent.text, /name="finance_pin"/, "consent page prompts for Finance PIN when PIN is configured");
  const finNonce = finConsent.text.match(/name="nonce" value="([^"]+)"/)?.[1] ?? "";
  assert.ok(finNonce);
  const noPinApprove = await rawReq(
    box.base, "POST", "/os/oauth/authorize",
    { ...bridgeOrigin, "content-type": "application/x-www-form-urlencoded" },
    new URLSearchParams({ nonce: finNonce, decision: "allow", owner_token: TOKEN, connection_id: "__new__", new_name: "Pin Test", mode: "read", scopes: "finance" }).toString(),
  );
  assert.equal(noPinApprove.status, 401, "OS password alone cannot bypass Finance PIN on OAuth consent");
  const withPinApprove = await rawReq(
    box.base, "POST", "/os/oauth/authorize",
    { ...bridgeOrigin, "content-type": "application/x-www-form-urlencoded" },
    new URLSearchParams({ nonce: finNonce, decision: "allow", owner_token: TOKEN, finance_pin: "7373", connection_id: "__new__", new_name: "Pin Test", mode: "read", scopes: "finance" }).toString(),
  );
  assert.equal(withPinApprove.status, 303, "valid OS password + Finance PIN approves Finance OAuth connection");
});
