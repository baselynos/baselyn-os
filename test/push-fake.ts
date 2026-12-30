// A FAKE Web Push service on loopback, plus a browser's side of a subscription (its key pair + auth secret) and an
// RFC 8291 decrypt written separately from server/notify.ts's encrypt(). Nothing here reaches a real push service.
import assert from "node:assert/strict";
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify, type ECDH } from "node:crypto";
import { createServer, type IncomingHttpHeaders } from "node:http";

export type Got = { path: string; headers: IncomingHttpHeaders; body: Buffer };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function fakePush() {
  const state = { got: [] as Got[], status: {} as Record<string, number> };
  const srv = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    state.got.push({ path: req.url ?? "", headers: req.headers, body: Buffer.concat(chunks) });
    res.writeHead(state.status[req.url ?? ""] ?? 201).end();
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as any).port}`;
  return {
    base, state,
    /** Wait for `n` pushes (then a moment more, so a stray extra one shows), and hand them over. */
    async take(n: number, settle = 250) {
      for (let i = 0; i < 150 && state.got.length < n; i++) await sleep(30);
      await sleep(settle);
      const out = state.got;
      state.got = [];
      return out;
    },
    close: () => new Promise<void>((r) => srv.close(() => r())),
  };
}

export function browser(base: string, name: string) {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return { ecdh, auth, sub: { endpoint: `${base}/push/${name}`, keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: auth.toString("base64url") } } };
}

// RFC 8291 §3, the receiving side
export function decrypt(body: Buffer, ecdh: ECDH, auth: Buffer) {
  const salt = body.subarray(0, 16), rs = body.readUInt32BE(16), idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen);
  assert.equal(rs, 4096);
  assert.equal(idlen, 65);
  const uaPublic = ecdh.getPublicKey();
  const ikm = Buffer.from(hkdfSync("sha256", ecdh.computeSecret(asPublic), auth, Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]), 32));
  const key = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const d = createDecipheriv("aes-128-gcm", key, nonce);
  d.setAuthTag(ct.subarray(-16));
  const plain = Buffer.concat([d.update(ct.subarray(0, -16)), d.final()]);
  let i = plain.length - 1;
  while (plain[i] === 0) i--;
  assert.equal(plain[i], 2, "a single, last record ends in the 0x02 delimiter");
  return JSON.parse(plain.subarray(0, i).toString("utf8"));
}

/** The VAPID header (RFC 8292): an ES256 JWT for the endpoint's origin, signed by the key in k (the server's public key). */
export function checkVapid(h: IncomingHttpHeaders, endpoint: string, publicKey: string) {
  const m = String(h.authorization).match(/^vapid t=([\w-]+\.[\w-]+)\.([\w-]+), k=([\w-]+)$/);
  assert.ok(m, `vapid authorization: ${h.authorization}`);
  assert.equal(m![3], publicKey, "k is the server's public key");
  const k = Buffer.from(m![3], "base64url");
  const pub = createPublicKey({ key: { kty: "EC", crv: "P-256", x: k.subarray(1, 33).toString("base64url"), y: k.subarray(33).toString("base64url") }, format: "jwk" });
  assert.ok(verify("sha256", Buffer.from(m![1]), { key: pub, dsaEncoding: "ieee-p1363" }, Buffer.from(m![2], "base64url")), "the JWT is signed with that key (ES256)");
  const claims = JSON.parse(Buffer.from(m![1].split(".")[1], "base64url").toString());
  assert.equal(claims.aud, new URL(endpoint).origin);
  assert.ok(claims.exp * 1000 > Date.now() && claims.exp * 1000 <= Date.now() + 24 * 3_600_000, "exp within 24 h");
  assert.match(claims.sub, /^(mailto:|https:\/\/)/);
}

/** A tab's live channel: collects every event the server sends. */
export async function sse(url: string, headers: Record<string, string>) {
  const ctrl = new AbortController();
  const r = await fetch(url, { headers, signal: ctrl.signal });
  const events: { event: string; data: any }[] = [];
  if (r.ok && r.body) (async () => {
    const dec = new TextDecoder();
    let buf = "";
    try {
      for await (const c of r.body as any) {
        buf += dec.decode(c, { stream: true });
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const ev = block.match(/^event: (.*)$/m)?.[1], data = block.match(/^data: (.*)$/m)?.[1];
          if (ev && data) events.push({ event: ev, data: JSON.parse(data) });
        }
      }
    } catch {}
  })();
  return { status: r.status, type: r.headers.get("content-type"), events, close: () => ctrl.abort() };
}
