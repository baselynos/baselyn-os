import { isIP } from "node:net";

/** Audio stays on loopback or goes to an explicitly approved private IP. Literal addresses avoid DNS changes. */
export function audioService(value: unknown, allowed: readonly string[]) {
  if (typeof value !== "string" || value.length > 240) return null;
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
    if (url.hostname === "localhost") url.hostname = "127.0.0.1";
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const privateIP = (ip: string) => {
      if (isIP(ip) === 6) return /^f[cd]/i.test(ip);
      if (isIP(ip) !== 4) return false;
      const [a, b] = ip.split(".").map(Number);
      return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
    };
    const loopback = host === "::1" || (isIP(host) === 4 && host.startsWith("127."));
    const approved = privateIP(host) && allowed.some((entry) => {
      if (typeof entry !== "string" || !isIP(entry)) return false;
      const literal = isIP(entry) === 6 ? `[${entry}]` : entry;
      return new URL("http://" + literal).hostname === url.hostname;
    });
    return loopback || approved ? url.href.replace(/\/+$/, "") : null;
  } catch { return null; }
}
