// Opt-in for a local install only. The ticket travels in a browser fragment, never a request
// URL. A private file holds its digest, signed by the owner so writing a file can't grant access.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";

const lifetime = 600_000;
const digest = (owner: string, ticket: string) =>
  createHmac("sha256", owner)
    .update("first-open\n" + ticket)
    .digest();

export function issue(file: string, owner: string, now = Date.now()) {
  if (!owner) throw new Error("Missing owner sign-in");
  const ticket = now + "." + randomBytes(32).toString("hex");
  const tmp = file + "." + randomBytes(8).toString("hex");
  writeFileSync(tmp, digest(owner, ticket), { mode: 0o600, flag: "wx" });
  renameSync(tmp, file);
  return ticket;
}

export function redeem(file: string, owner: string, ticket: string, now = Date.now()) {
  if (!owner || !/^\d{13}\.\w{64}$/.test(ticket)) return false;
  const age = now - Number(ticket.slice(0, 13));
  if (age < 0 || age >= lifetime) return false;
  // No await between compare and unlink. Of two simultaneous requests only one can unlink.
  try {
    if (!timingSafeEqual(readFileSync(file), digest(owner, ticket))) return false;
    unlinkSync(file);
    return true;
  } catch {
    return false;
  }
}

export function firstOpen(req: IncomingMessage, res: ServerResponse, port: number, owner: string, file: string) {
  const host = "127.0.0.1:" + port;
  const local =
    req.socket.remoteAddress === "127.0.0.1" &&
    req.headers.host === host &&
    !Object.keys(req.headers).some((h) => h === "forwarded" || h.startsWith("x-forwarded-") || h === "x-real-ip");
  res.setHeader("cache-control", "no-store");
  res.setHeader("referrer-policy", "no-referrer");
  res.setHeader(
    "content-security-policy",
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  );
  if (local && req.method === "GET") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    // a used link in a browser that's signed in already just opens the OS
    return res.end(`<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width"><title>Baselyn OS</title>
<style>:root{color-scheme:light dark;font:16px/1.5 system-ui,sans-serif;background:light-dark(#eef2f8,#10141c);color:light-dark(#151a22,#eef1f6)}
body{margin:0;min-height:100vh;display:grid;place-items:center}main{max-width:26rem;padding:2rem;margin:1rem;border-radius:1.25rem;background:light-dark(#fff,#1a202b)}
h1{font-size:1.375rem;margin:0 0 .5rem}p{margin:0}</style>
<main><h1>Opening Baselyn OS…</h1><p></p></main>
<script>
const ticket = location.hash.slice(1), say = (t, p) => { document.querySelector("h1").textContent = t; document.querySelector("p").textContent = p; };
history.replaceState(null, "", location.pathname);
addEventListener("hashchange", () => location.reload()); // a new link pasted into this same tab
fetch(location.pathname, {method:"POST", headers:{"X-Baselyn-Open":ticket}})
  .then(r => r.ok || fetch("/os/api/me").then(m => m.ok))
  .then(ok => ok ? location.replace("/") : say("This Link Was Already Used", "Each link works once, for ten minutes. Run the install command again and it opens a new one. Your work stays as it is."))
  .catch(() => say("Baselyn OS Isn’t Answering", "Run the install command again to start it."));
</script>`);
  }
  if (
    local &&
    req.method === "POST" &&
    req.headers.origin === "http://" + host &&
    (!req.headers["sec-fetch-site"] || req.headers["sec-fetch-site"] === "same-origin") &&
    redeem(file, owner, String(req.headers["x-baselyn-open"] ?? ""))
  ) {
    res.writeHead(204, {
      "set-cookie": `bwos=${encodeURIComponent(owner)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=15552000`,
    });
  } else res.writeHead(403);
  res.end();
}
