// The share link's own limits (/share/p/…; server/project-collab.ts serveShare). Cheap, in memory, and run before
// anything costly (share page review round 2, 2026-12-09):
//   - every request counts against its visitor, before the link's token is even looked up (a HEAD, a font, a logo, a
//     preview asked for by a version that doesn't match: all of them);
//   - every request on a real link counts against that link, before any file is opened;
//   - files the page loads beside itself (previews, the brand's faces, a skin's logo) stream a limited number at once.
//
// A visitor is the address the nearest proxy NOT in the trusted list saw. Every share visitor reaches the OS through a
// relay (an edge server, then Tailscale, then a bridge-only Caddy on this machine, then the OS on 127.0.0.1), so the
// connection always comes from this machine: X-Forwarded-For is read only when the connection comes from a trusted
// proxy (this machine itself, always, plus config `trustedProxies`), and the visitor is the right-most address in it
// that isn't a trusted proxy. Each hop must pass the visitor on: deploy/bridge-only-caddy/README.md.
//
// The sizes are for a real project viewed again and again: the page asks for up to 36 previews, a few faces and a logo
// each time it's opened (no-store: a browser keeps none of them), about 45 requests a view. A visitor may make 1,000
// requests at once and 25 a second after that, so about 22 views of a big project back to back, then one every two
// seconds for as long as they like, never answered "too many". A link may have 4,000 at once and 100 a second: four
// such visitors at full tilt. Normal use never meets them even if every visitor still looks like one (a relay that
// doesn't pass the visitor on).
import type { IncomingMessage, ServerResponse } from "node:http";
import { BlockList, isIP } from "node:net";
import { config } from "./config.ts";

export type Rate = { burst: number; perSecond: number };
export const VISITOR: Rate = Object.freeze({ burst: 1000, perSecond: 25 });
export const LINK: Rate = Object.freeze({ burst: 4000, perSecond: 100 });
/** Previews, faces and logos streaming at once, across every link: about nine views of a big project opening at the
 *  same moment (each asks for about 45 at once over one connection). Each is a small file sent in milliseconds; the cap
 *  is for visitors who open many and read slowly, so they can't hold the OS's files open without end. */
export const STREAMS = 400;

// test knobs, read only in a test run: smaller limits, to see them work
const testing = () => process.env.NODE_ENV === "test";
const knob = (name: string, fallback: number) => (testing() && Number(process.env[name]) > 0 ? Number(process.env[name]) : fallback);
const visitorRate = (): Rate => ({ burst: knob("BWOS_SHARE_VISITOR_BURST", VISITOR.burst), perSecond: knob("BWOS_SHARE_VISITOR_RATE", VISITOR.perSecond) });
const linkRate = (): Rate => ({ burst: knob("BWOS_SHARE_LINK_BURST", LINK.burst), perSecond: knob("BWOS_SHARE_LINK_RATE", LINK.perSecond) });

/** Token buckets by key: each starts full (`burst`), takes one a request and fills again at `perSecond`. At most `most`
 *  keys are kept: past that, every bucket that has filled up again goes (it behaves exactly like a new one), then the
 *  oldest. */
export class Buckets {
  private readonly kept = new Map<string, { tokens: number; at: number }>();
  private readonly rate: () => Rate;
  private readonly most: number;
  constructor(rate: () => Rate, most = 20_000) { this.rate = rate; this.most = most; }
  take(key: string, now = Date.now()): boolean {
    const r = this.rate();
    let b = this.kept.get(key);
    if (b) {
      b.tokens = Math.min(r.burst, b.tokens + ((now - b.at) / 1000) * r.perSecond);
      b.at = now;
    } else {
      if (this.kept.size >= this.most) this.prune(now, r);
      b = { tokens: r.burst, at: now };
      this.kept.set(key, b);
    }
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }
  private prune(now: number, r: Rate) {
    for (const [k, b] of this.kept) if (b.tokens + ((now - b.at) / 1000) * r.perSecond >= r.burst) this.kept.delete(k);
    for (const k of this.kept.keys()) { if (this.kept.size < this.most) break; this.kept.delete(k); }
  }
  get size() { return this.kept.size; }
}

const visitors = new Buckets(visitorRate), links = new Buckets(linkRate);
/** One request from this visitor; false when they've had their share for now. */
export const visitorMay = (visitor: string) => visitors.take(visitor);
/** One request on this link; false when it has had its share for now. */
export const linkMay = (token: string) => links.take(token);

let streaming = 0;
/** How many places are held right now (tests). */
export const streamsInUse = () => streaming;
/** A place for one file the page loads to stream, held until the answer finishes, closes or fails (let go once, whichever
 *  comes first); false when every place is taken, or when the visitor is already gone (an answer that has closed never
 *  says so again, so a place taken for it would never be let go). */
export function streamSlot(res: ServerResponse): boolean {
  if (res.destroyed || res.writableEnded || res.closed || res.socket?.destroyed) return false;
  if (streaming >= knob("BWOS_SHARE_STREAMS", STREAMS)) return false;
  streaming++;
  let held = true;
  const release = () => { if (held) { held = false; streaming--; } };
  res.once("close", release);
  res.once("finish", release);
  res.once("error", release);
  return true;
}

// ── who the visitor is ──
/** An IPv4 address written as IPv6 (::ffff:1.2.3.4) read as the IPv4 address it is. */
const plainIp = (text: string) => (/^::ffff:/i.test(text) && isIP(text.slice(7)) === 4 ? text.slice(7) : text);
let trustedList: BlockList | null = null;
function trustedProxies(): BlockList {
  if (trustedList) return trustedList;
  const list = new BlockList();
  list.addSubnet("127.0.0.0", 8, "ipv4");
  list.addAddress("::1", "ipv6");
  for (const entry of config.trustedProxies) {
    const [ip, bits] = entry.split("/");
    const type = isIP(ip) === 4 ? "ipv4" : "ipv6";
    if (bits === undefined) list.addAddress(ip, type);
    else list.addSubnet(ip, Number(bits), type);
  }
  return (trustedList = list);
}
/** Is this address one of the proxies whose X-Forwarded-For the OS believes (this machine, or config trustedProxies)? */
export function trustedProxy(address: string): boolean {
  const ip = plainIp(address.trim());
  const v = isIP(ip);
  return !!v && trustedProxies().check(ip, v === 4 ? "ipv4" : "ipv6");
}
/** The visitor behind a request: the connection's own address, unless that's a trusted proxy; then the right-most
 *  address in X-Forwarded-For that isn't a trusted proxy (the left-most when every one is). */
export function visitorOf(req: Pick<IncomingMessage, "headers" | "socket">): string {
  const socket = plainIp(req.socket?.remoteAddress ?? "");
  if (!trustedProxy(socket)) return socket || "unknown";
  const header = req.headers["x-forwarded-for"];
  const hops = (Array.isArray(header) ? header.join(",") : String(header ?? "")).split(",").map((s) => plainIp(s.trim())).filter(Boolean);
  for (let i = hops.length - 1; i >= 0; i--) {
    if (trustedProxy(hops[i])) continue;
    return isIP(hops[i]) ? hops[i] : "unreadable";
  }
  return hops[0] ?? socket;
}
/** For the tests: read config trustedProxies again. */
export const resetForTests = () => { if (testing()) trustedList = null; };
