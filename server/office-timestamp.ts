// Office → signing → trusted timestamps: asking a time server (RFC 3161 §3.4, over HTTP) to timestamp a signature.
// server/office-sign.ts makes the signature and checks the token; this file only carries the question and the answer,
// and says in one log line a request which time server was asked and how it went. What it's given and sends is the
// SHA-256 of a signature value and a random nonce: never the PDF, its name, the signer or any key, and the log line
// holds neither the hash nor the nonce. It never throws: a time server that can't be reached, refuses, or answers
// with something that doesn't check out comes back as a plain sentence, and the PDF is signed without a timestamp.
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { randomBytes } from "node:crypto";
import { config } from "./config.ts";

const TSA_DEFAULT = "http://timestamp.digicert.com";
/** How long a time server is waited for, the most its answer may be, and how many same-host redirects are followed
 *  (tests shorten the wait). */
export const tsaLimits = { timeoutMs: 10_000, maxBytes: 64 * 1024, hops: 2 };
/** Why a signature has no trusted timestamp, as the editor says it. */
export const NOTE = {
  silent: "Signed without a trusted timestamp: the time server didn't answer.",
  odd: "Signed without a trusted timestamp: the time server's answer wasn't a timestamp.",
  refused: "Signed without a trusted timestamp: the time server turned the request down.",
  bad: "Signed without a trusted timestamp: the time server's answer didn't check out.",
  big: "Signed without a trusted timestamp: the time server's answer was too big to fit in the signature.",
  address: "Signed without a trusted timestamp: the time server's address in the config isn't a web address.",
};
/** The time server signatures are timestamped by: config office.timestampUrl, DigiCert's by default, null for "off". */
export function timestampUrl(): string | null {
  const v = (config as { office?: { timestampUrl?: unknown } }).office?.timestampUrl;
  if (v === "off" || v === false) return null;
  return typeof v === "string" && v.trim() ? v.trim() : TSA_DEFAULT;
}
/** A token checked against the request (office-sign.ts readReply): the token's DER, its time and the time server's name. */
export type Granted = { token: Buffer; at: Date; by: string };
/** What the time server's PKIStatus said when it wasn't granted (rejection, waiting…). */
export class Refused extends Error {}

const plain = (s: unknown, max: number) => String(s ?? "").replace(/[^\x20-\x7e]/g, " ").slice(0, max);
// one line a request: the time server's host and how it went (never the hash, the nonce or any bytes)
const log = (host: string, outcome: string) => console.log(`office: timestamp from ${plain(host, 120)}: ${plain(outcome, 160)}`);
const der = (tag: number, body: Buffer) => Buffer.concat([Buffer.from(body.length < 0x80 ? [tag, body.length] : [tag, 0x81, body.length]), body]);
const SHA256 = Buffer.from("300d06096086480165030402010500", "hex"); // AlgorithmIdentifier { id-sha256, NULL }

/** A checked timestamp token over `imprint` (the SHA-256 of a signature value) from the time server at `url`, or the
 *  sentence saying why there's none. `read` checks the time server's answer against the nonce sent (and throws, with
 *  what failed, when it doesn't hold); `budget` is the most the token may be to fit the room left in /Contents. */
export async function timestamp(url: string, imprint: Buffer, budget: number, read: (reply: Buffer, nonce: Buffer) => Granted): Promise<Granted | { note: string }> {
  let where: URL;
  try { where = new URL(url); if (!/^https?:$/.test(where.protocol) || where.username || where.password) throw new Error("tsa"); }
  catch { log("(config)", "office.timestampUrl isn't an http(s) address"); return { note: NOTE.address }; }
  const nonce = randomBytes(8);
  nonce[0] = (nonce[0] & 0x7f) | 0x40; // a positive number, always 8 bytes
  // TimeStampReq (§2.4.1): version 1, the message imprint, the nonce, certReq TRUE (the time server's certificate in the token)
  const query = der(0x30, Buffer.concat([Buffer.from([2, 1, 1]), der(0x30, Buffer.concat([SHA256, der(0x04, imprint)])), der(0x02, nonce), Buffer.from([1, 1, 0xff])]));
  let got: Asked;
  try { got = await transport.ask(where, query); }
  catch (e) { got = { why: `the request failed (${(e as Error)?.name ?? "error"})`, note: NOTE.silent }; } // (nothing the transport does stops a signature being saved)
  if ("why" in got) { log(where.host, got.why); return { note: got.note }; }
  try {
    const r = read(got.body, nonce);
    if (r.token.length > budget) { log(where.host, "a token too big to fit"); return { note: NOTE.big }; }
    log(where.host, "granted");
    return r;
  } catch (e) {
    if (e instanceof Refused) { log(where.host, `turned down (${e.message})`); return { note: NOTE.refused }; }
    log(where.host, `an answer that didn't check out (${(e as Error)?.message ?? "unreadable"})`);
    return { note: NOTE.bad };
  }
}

type Asked = { body: Buffer } | { why: string; note: string };
/** (tests) the transport, so a test can make it fail in ways a real server can't. */
export const transport = { ask: (where: URL, query: Buffer): Promise<Asked> => ask(where, query) };
/** POST the query: application/timestamp-query in, application/timestamp-reply out, within the time limit and the
 *  size cap, following a redirect only to the same host. */
async function ask(where: URL, query: Buffer): Promise<Asked> {
  const until = Date.now() + tsaLimits.timeoutMs;
  for (let url = where, hop = 0; ; hop++) {
    const r = await postOnce(url, query, until - Date.now());
    if ("why" in r) return r;
    if ([301, 302, 307, 308].includes(r.status)) {
      let next: URL | null = null;
      try { next = new URL(r.location ?? "", url); } catch {}
      // only to the same host, http(s), with no user name or password in it (one that can't be decoded stops the request)
      if (!next || next.hostname !== where.hostname || !/^https?:$/.test(next.protocol) || next.username || next.password || hop >= tsaLimits.hops) return { why: `a redirect it won't follow (HTTP ${r.status})`, note: NOTE.odd };
      url = next;
      continue;
    }
    if (r.status !== 200) return { why: `HTTP ${r.status}`, note: NOTE.odd };
    const type = r.type.split(";")[0].trim().toLowerCase();
    if (type !== "application/timestamp-reply") return { why: `not a timestamp reply (${plain(type, 60) || "no type"})`, note: NOTE.odd };
    return { body: r.body };
  }
}
function postOnce(url: URL, body: Buffer, ms: number): Promise<{ status: number; type: string; location?: string; body: Buffer } | { why: string; note: string }> {
  return new Promise((done) => {
    if (ms <= 0) return done({ why: "no answer in time", note: NOTE.silent });
    let ended = false, req: ReturnType<typeof httpRequest> | null = null;
    const finish = (r: Parameters<typeof done>[0]) => { if (ended) return; ended = true; clearTimeout(timer); req?.destroy(); done(r); };
    const timer = setTimeout(() => finish({ why: "no answer in time", note: NOTE.silent }), ms);
    const headers = { "content-type": "application/timestamp-query", "content-length": String(body.length), accept: "application/timestamp-reply" };
    try {
      req = (url.protocol === "https:" ? httpsRequest : httpRequest)(url, { method: "POST", headers }, (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => { size += c.length; if (size > tsaLimits.maxBytes) finish({ why: `an answer over ${tsaLimits.maxBytes / 1024} KB`, note: NOTE.odd }); else chunks.push(c); });
        res.on("end", () => finish({ status: res.statusCode ?? 0, type: String(res.headers["content-type"] ?? ""), location: res.headers.location, body: Buffer.concat(chunks) }));
        res.on("error", () => finish({ why: "the answer broke off", note: NOTE.silent }));
      });
      req.on("error", (e: NodeJS.ErrnoException) => finish({ why: `no answer (${plain(e?.code, 30) || "connection failed"})`, note: NOTE.silent }));
      req.end(body);
    } catch (e) { finish({ why: `the request failed (${plain((e as Error)?.name, 30) || "error"})`, note: NOTE.silent }); } // (an address node can't send to)
  });
}
