// Is an address one a fetch for something on the public internet must never reach: this network, loopback, the home
// network's private ranges, link-local (where cloud metadata answers), CGNAT (Tailscale), benchmarking, multicast and
// reserved, in every spelling an address can take. Shared by link previews (server/unfurl.ts) and Kitchen's product
// pictures and names (server/kitchen-lookup.ts). No config is read here.
// The address itself is read by remote-fence.ts's blockedPublicIp (it parses IPv6 into its groups, so the home network
// written as an IPv4-mapped address in hex or in full, the old IPv4-compatible form or NAT64 is the home network still,
// and only global IPv6 passes: Kitchen round four fix pass 1, Astra A-H1; before it, `::ffff:c0a8:101` passed as
// public). This file keeps its own IPv4 ranges on top, which are stricter in places (all of 192.0/16, not only its
// documentation and protocol parts).
import { isIP } from "node:net";
import { blockedPublicIp } from "./remote-fence.ts";

function blocked4(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number);
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
}

export function blockedIp(ip: string): boolean {
  const clean = String(ip).replace(/^\[|\]$/g, "").split("%")[0];
  if (isIP(clean) === 4 && blocked4(clean)) return true;
  return blockedPublicIp(clean);
}
