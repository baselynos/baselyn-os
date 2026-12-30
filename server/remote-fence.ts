// The fence around this OS's calls to another person's OS (server/connected-projects.ts). Unlike link previews
// (server/unfurl.ts), the other OS is usually on the home network or the tailnet, so LAN, Tailscale (100.64/10) and
// loopback addresses are allowed. What's refused: anything that isn't plain http(s), an address with a user name or
// password in it, the unspecified address, link-local (169.254/16 and fe80::/10, where every cloud's metadata service
// answers), multicast and reserved ranges, and the other clouds' metadata addresses. A name is checked again on the
// addresses it resolves to when the socket connects, so it can't be checked one way and connect another.
// No config is read here: the tests load it on its own.
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { isIP } from "node:net";

export class FenceError extends Error {
  code = "EFENCE";
}

const v4 = (ip: string) => ip.split(".").map(Number);
function blocked4(ip: string) {
  const [a, b, c, d] = v4(ip);
  return a === 0 // this network, 0.0.0.0
    || (a === 169 && b === 254) // link-local: 169.254.169.254, 169.254.170.2 …
    || (a === 192 && b === 0 && c === 0) // IETF protocol assignments (192.0.0.192: a cloud metadata address)
    || (a === 100 && b === 100 && c === 100 && d === 200) // a cloud metadata address inside 100.64/10
    || a >= 224; // multicast, reserved, broadcast
}

/** Eight 16-bit groups, or null when it isn't an IPv6 address. */
function groups6(ip: string): number[] | null {
  let text = ip.toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (dotted) {
    if (isIP(dotted[1]) !== 4) return null;
    const [a, b, c, d] = v4(dotted[1]);
    text = text.slice(0, -dotted[1].length) + ((a << 8) | b).toString(16) + ":" + ((c << 8) | d).toString(16);
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const part = (s: string) => (s ? s.split(":") : []);
  const head = part(halves[0]), tail = halves.length === 2 ? part(halves[1]) : [];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 1 ? head.length !== 8 : fill < 1) return null;
  const all = [...head, ...Array(halves.length === 2 ? fill : 0).fill("0"), ...tail];
  if (all.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return all.map((g) => parseInt(g, 16));
}
const embedded4 = (g: number[]) => `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`;

/** Is this address one the fence refuses? (loopback, private and tailnet addresses are allowed) */
export function blockedRemoteIp(ip: string): boolean {
  if (isIP(ip) === 4) return blocked4(ip);
  const g = groups6(ip);
  if (!g) return true;
  const zeroHead = (n: number) => g.slice(0, n).every((x) => x === 0);
  if (g.every((x) => x === 0)) return true; // ::
  if (zeroHead(7) && g[7] === 1) return false; // ::1
  if (zeroHead(5) && g[5] === 0xffff) return blocked4(embedded4(g)); // ::ffff:a.b.c.d
  if (zeroHead(6)) return blocked4(embedded4(g)); // ::a.b.c.d (the old IPv4-compatible form)
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return blocked4(embedded4(g)); // NAT64
  if ((g[0] & 0xffc0) === 0xfe80) return true; // link-local
  if ((g[0] & 0xff00) === 0xff00) return true; // multicast
  if (g[0] === 0xfd00 && g[1] === 0x0ec2 && g.slice(2, 7).every((x) => x === 0) && g[7] === 0x254) return true; // AWS metadata
  return false;
}

// ── the public internet only (custom catalogs, server/catalog.ts; connected AIs, server/connectors.ts) ──
function privateIpv4(ip: string): boolean {
  const [a, b, c] = v4(ip);
  return a === 10
    || a === 127
    || (a === 100 && b >= 64 && b <= 127) // CGNAT / Tailscale 100.64/10
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 192 && b === 0 && c === 2)
    || (a === 198 && (b === 18 || b === 19))
    || (a === 198 && b === 51 && c === 100)
    || (a === 203 && b === 0 && c === 113);
}

/** Is this address anything but the public internet? Everything blockedRemoteIp refuses, plus IPv4 private, loopback,
 *  Tailscale and TEST-NET ranges; for IPv6 only global unicast (2000::/3) passes, less the documentation, benchmarking,
 *  ORCHID and tunnelling ranges (2001:db8::/32, 2001:2::/48, Teredo, 6to4, 3fff::/20). */
export function blockedPublicIp(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, "");
  if (blockedRemoteIp(clean)) return true;
  if (isIP(clean) === 4) return privateIpv4(clean);
  const g = groups6(clean);
  if (!g) return true;
  if ((g[0] & 0xe000) !== 0x2000) return true; // not global unicast: ::, ::1, ::ffff:*, fc00::/7, fe80::/10, ff00::/8, NAT64…
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // 2001:db8::/32 documentation
  if (g[0] === 0x2001 && g[1] === 0x0002 && g[2] === 0x0000) return true; // 2001:2::/48 benchmarking
  if (g[0] === 0x2001 && ((g[1] & 0xfff0) === 0x0010 || (g[1] & 0xfff0) === 0x0020)) return true; // ORCHID / ORCHIDv2
  if (g[0] === 0x2001 && g[1] === 0x0000) return true; // 2001::/32 Teredo (tunnels IPv4)
  if (g[0] === 0x2002) return true; // 2002::/16 6to4 (embeds IPv4)
  if (g[0] === 0x3fff && (g[1] & 0xf000) === 0x0000) return true; // 3fff::/20 documentation (RFC 9637)
  return false;
}

/** Is this one of the owner's own network's addresses: loopback, a private IPv4 range, Tailscale (100.64/10), IPv6
 *  loopback or a unique local address (fc00::/7)? Never one blockedRemoteIp refuses (metadata, link-local…). For an AI the
 *  owner runs at home (Ollama on this computer or the LAN), server/connectors.ts. */
export function ownNetworkIp(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, "");
  if (blockedRemoteIp(clean)) return false;
  if (isIP(clean) === 4) {
    const [a, b] = v4(clean);
    return a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  const g = groups6(clean);
  if (!g) return false;
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return ownNetworkIp(embedded4(g)); // ::ffff:a.b.c.d
  return (g[0] & 0xfe00) === 0xfc00; // fc00::/7
}

/** Names that mean this machine, the local network or a cloud's metadata service: never the public internet. */
export const LOCAL_HOST_RE = /^(?:localhost|.*\.localhost|.*\.local|.*\.internal|.*\.lan|.*\.home\.arpa|metadata|metadata\.google\.internal|metadata\.goog|instance-data|instance-data\.ec2\.internal|metadata\.azure\.com)\.?$/i;

// Names the clouds give their metadata service. Refused by name too, whatever they resolve to.
const METADATA_NAMES = /^(metadata|metadata\.google\.internal|metadata\.goog|instance-data|instance-data\.ec2\.internal|metadata\.azure\.com)\.?$/i;

/** The other OS's address as an origin ("http://192.168.50.13:3000"). Without http:// or https://, an IP address, a
 *  localhost name or an address with a port is taken as http, any other name as https. Throws FenceError, in plain words. */
export function remoteOrigin(input: unknown): URL {
  if (typeof input !== "string") throw new FenceError("Enter the other OS’s address.");
  const text = input.trim();
  if (!text) throw new FenceError("Enter the other OS’s address.");
  if (text.length > 2_048 || /[\x00-\x20\x7f-\x9f\\]/.test(text)) throw new FenceError("That address has spaces or symbols an OS address can’t have.");
  let full = text;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text)) throw new FenceError("Use an address starting with http:// or https://.");
    const bare = text.split(/[/?#]/)[0];
    const host = bare.replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
    const plain = isIP(host) || /^localhost$/i.test(host) || /:\d+$/.test(bare);
    full = (plain ? "http://" : "https://") + text;
  }
  const url = URL.parse(full);
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) throw new FenceError("Use an address starting with http:// or https://.");
  if (url.username || url.password) throw new FenceError("Take the user name and password out of the address. The project key is all it needs.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host || host === ".") throw new FenceError("That address has no computer name in it.");
  if (METADATA_NAMES.test(host)) throw new FenceError("That address can’t be used for a connected project.");
  if (isIP(host) && blockedRemoteIp(host)) throw new FenceError("That address can’t be used for a connected project.");
  if (!isIP(host) && !/^[a-z0-9.-]+$/i.test(host)) throw new FenceError("That address has a computer name an OS address can’t have.");
  return new URL(url.origin);
}

type Resolve = (host: string, options: { all: true }, callback: (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void) => void;
/** A `lookup` for net.connect: the name's addresses, refusing the connection when any of them is fenced off.
 *  With `privateOnly: true` (plain http connections), every resolved address must also be on the owner's own network
 *  (loopback, private LAN, or Tailscale) at socket-connect time so a project key never crosses public HTTP.
 *  With `publicOnly: true` (the web address check, server/share-addresses.ts, and Messages' link previews,
 *  server/messages.ts), every resolved address must be on the public internet (blockedPublicIp: a private IPv4 inside an
 *  IPv6 form refused too), so a check can never call into this machine or the home network. */
export function fencedLookup(resolve: Resolve = dnsLookup as unknown as Resolve, { privateOnly = false, publicOnly = false }: { privateOnly?: boolean; publicOnly?: boolean } = {}) {
  return (host: string, options: { all?: boolean; family?: number } | number | undefined, callback: (...args: any[]) => void) => {
    const opts = typeof options === "object" && options ? options : {};
    if (METADATA_NAMES.test(host)) return callback(new FenceError("That address can’t be used for a connected project."));
    resolve(host, { ...opts, all: true } as { all: true }, (error, addresses) => {
      if (error) return callback(error);
      const list = Array.isArray(addresses) ? addresses : [];
      if (!list.length || list.some((a) => blockedRemoteIp(a.address))) return callback(new FenceError("That address can’t be used for a connected project."));
      if (privateOnly && list.some((a) => !ownNetworkIp(a.address))) return callback(new FenceError("Plain http connections are only allowed on your own network or tailnet."));
      if (publicOnly && list.some((a) => blockedPublicIp(a.address))) return callback(new FenceError("That name points at an address that isn’t on the public internet."));
      if (opts.all) callback(null, list);
      else callback(null, list[0].address, list[0].family);
    });
  };
}
