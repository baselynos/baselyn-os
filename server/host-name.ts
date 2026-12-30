// How the OS reads the name a request came in on (its Host header), in one place: the allowedHosts guard, the
// sharing-only rule for web addresses for sharing (server/share-addresses.ts), the address check, WebSocket upgrades.
// No imports from the rest of the server, so the tests can ask it directly.
//
// The name is lower case, one trailing dot is let go ("projects.example.com." is "projects.example.com"), and a port stays
// as written, so an allowedHosts entry like "192.168.50.13:3000" still means that port only. A request with no Host
// header, an empty one, two of them, or one that isn't a plain name, IPv4 or bracketed IPv6 address (with an optional
// port) has no name at all: nothing answers it but the refusal.
import type { IncomingMessage } from "node:http";

const NAME = /^(?:[a-z0-9_-]+(?:\.[a-z0-9_-]+)*\.?|\[[0-9a-f:.]+\])$/;

/** One host as written (a Host header's value, an allowedHosts entry), read the one way; null when it isn't one. */
export function hostText(value: unknown): string | null {
  if (typeof value !== "string" || !value || value.length > 300) return null;
  const text = value.toLowerCase();
  const m = /^(.*?)(?::(\d{1,5}))?$/.exec(text);
  if (!m) return null;
  let name = m[1];
  const port = m[2];
  if (!name || !NAME.test(name)) return null;
  if (port !== undefined) {
    const n = Number(port);
    if (!Number.isInteger(n) || n < 1 || n > 65535) return null;
  }
  if (!name.startsWith("[")) name = name.replace(/\.$/, "");
  if (!name) return null;
  return port === undefined ? name : `${name}:${Number(port)}`;
}

/** The name a request came in on: its one Host header, read by hostText; null for none, an empty one, two of them, or a
 *  malformed one. (Node keeps only the first of two Host headers in req.headers, so they're counted in rawHeaders.) */
export function hostOf(req: Pick<IncomingMessage, "headers" | "rawHeaders">): string | null {
  const raw = req.rawHeaders ?? [];
  let seen = 0, value: string | undefined;
  for (let i = 0; i < raw.length; i += 2) {
    if (raw[i].toLowerCase() === "host") { seen++; value = raw[i + 1]; }
  }
  if (!raw.length && typeof req.headers?.host === "string") { value = req.headers.host; seen = 1; }
  if (seen !== 1) return null;
  return hostText(value);
}
