// Did a request come over a protected connection? One answer for the share link's sign-in cookie
// (server/project-collab.ts) and for locked notes (server/messages.ts, docs/MESSAGES.md "Locked notes").
//
// - An https request: a TLS socket here, or a proxy saying X-Forwarded-Proto https.
// - An https page: the browser's Origin is an https address. A browser sets Origin itself (a page can't), and the
//   proxies in front of an OS may rewrite X-Forwarded-Proto to http on the way in (the owner's: TLS ends on one machine and
//   the hop to the OS's own proxy is plain http), so an https page counts whatever the proxy says.
// - The machine itself: the socket is loopback, the address the browser used is this machine's own (127.0.0.1,
//   localhost, [::1]), and any proxy in between says it came from this machine too. A browser treats such a page as
//   secure as well (window.isSecureContext), so the screen and the server agree.
import type { IncomingMessage } from "node:http";

const LOOPBACK = /^(::1|127\.\d+\.\d+\.\d+|::ffff:127\.\d+\.\d+\.\d+)$/;

/** A TLS socket, or a proxy that says the request came over https. */
export const secureRequest = (req: IncomingMessage) =>
  (req.socket as { encrypted?: boolean }).encrypted === true || String(req.headers["x-forwarded-proto"] ?? "").split(",")[0].trim().toLowerCase() === "https";

/** An https request, or one an https page sent. */
export const securePage = (req: IncomingMessage) => secureRequest(req) || /^https:/i.test(String(req.headers.origin ?? ""));

/** Sent from this machine itself: a loopback socket, a loopback address in Host, and every hop a proxy names loopback. */
export function fromThisMachine(req: IncomingMessage) {
  if (!LOOPBACK.test(req.socket.remoteAddress ?? "")) return false;
  const host = URL.parse(`http://${req.headers.host ?? ""}`)?.hostname ?? "";
  if (!["127.0.0.1", "localhost", "[::1]"].includes(host) && !/^127\.\d+\.\d+\.\d+$/.test(host)) return false;
  if (req.headers.forwarded !== undefined || req.headers["x-real-ip"] !== undefined) return false;
  const hops = String(req.headers["x-forwarded-for"] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return hops.every((h) => LOOPBACK.test(h));
}

/** Over https, or from this machine: where an opened secret may be carried to the browser. */
export const protectedConnection = (req: IncomingMessage) => securePage(req) || fromThisMachine(req);
