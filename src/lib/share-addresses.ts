// Web addresses for sharing (Settings → Web addresses for sharing; server/share-addresses.ts). An OS can share projects
// on more than one public https name ("projects.example.com" for Bruce Works, "projects.harborlight.example" for Harbor Light).
// Each one is an edge server in front of the OS that passes only share links and the project bridge
// (deploy/bridge-only-caddy). Shared by the server and the browser: the shapes, and how a typed name is read.
import { isLocalHostname, plainLine } from "./project-collab.ts";

/** How a check of an address went. `unchecked`: never checked on this OS. `working`: this OS answered through it, and
 *  only for sharing. `unreachable`: it didn't come back to this OS. `exposed`: it came back, but it also lets the rest of
 *  the OS through (a proxy that forwards everything). `unconfirmed`: it came back for sharing, but the check couldn't tell
 *  for sure that nothing else gets through (no clear "not here" answer). `recheck`: this OS couldn't read how its last check
 *  went (its record on disk is unreadable), so it has to be checked again. Only `unchecked` and `working` addresses are
 *  used for new links and connect codes (usableState). */
export type AddressState = "unchecked" | "working" | "unreachable" | "exposed" | "unconfirmed" | "recheck";
/** Whether an address in this state may be used for new links, connect codes and setup lines. Links already sent keep
 *  working either way. */
export const usableState = (state: AddressState) => state === "unchecked" || state === "working";
export type AddressStatus = { state: AddressState; at: string | null; why: string | null;
  /** Whether ChatGPT and Claude get through it to a shared project (server/project-ai.ts). Absent: not checked for that
   *  yet. It never decides `state`: an address without it still shares projects. */
  ai?: boolean };

/** One address. `origin` is what links start with ("https://projects.harborlight.example"); `host` the bare name.
 *  `setup`: it came with the OS's setup and can't be taken off here (its first sharing address). `default`: the one a
 *  project uses until the owner picks another. `onlySharing`: this OS answers on it for share links and the bridge only. */
export type ShareAddress = {
  origin: string; host: string; label: string; setup: boolean; default: boolean; onlySharing: boolean; status: AddressStatus;
};

/** The edge server someone else runs that an address can point at: what the DNS record says. Null when this OS
 *  wasn't told about one. */
export type ShareEdge = { name: string | null; target: string; record: "A" | "AAAA" | "CNAME" };

/** GET /os/api/share-addresses */
export type ShareAddressList = { addresses: ShareAddress[]; edge: ShareEdge | null; max: number };

/** POST /os/api/share-addresses/check: how the check went, in plain words, and the list as it is now. `checked`: what
 *  the check tried, one plain line each, in order (only what it got to). */
export type ShareCheckResult = ShareAddressList & { host: string; state: AddressState; saved: boolean; message: string; checked: string[] };

/** What a project's Share window offers (server/project-collab.ts overview): every address, by label and name, and
 *  whether it can be used for new links (its last check didn't fail). */
export type ShareChoice = { origin: string; host: string; label: string; usable: boolean; state: AddressState; ai?: boolean };

export const SHARE_ADDRESSES_MAX = 8;
export const SHARE_LABEL_MAX = 40;

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** A typed name read strictly: lower case, international names in their ASCII form (punycode), at least two parts, no
 *  IP address, no port, no path, nothing that can only be this machine or a home network. "https://" in front and one
 *  "/" at the end are let go, since people paste them. Null when it isn't a public name. */
export function readShareName(input: unknown): string | null {
  if (typeof input !== "string") return null;
  let text = input.trim();
  if (!text || text.length > 300) return null;
  text = text.replace(/^https:\/\//i, "").replace(/\/$/, "");
  if (/[\s/?#@\\:%[\]]/.test(text) || /[\x00-\x1f\x7f]/.test(text)) return null;
  const url = URL.parse(`https://${text}`);
  if (!url || url.port || url.pathname !== "/" || url.username || url.password) return null;
  const host = url.hostname;
  if (!host || host.length > 253 || host.endsWith(".")) return null;
  const parts = host.split(".");
  if (parts.length < 2 || !parts.every((part) => LABEL.test(part))) return null;
  if (/^\d+$/.test(parts[parts.length - 1])) return null; // an IPv4 address, written any way the URL parser takes
  if (isLocalHostname(host)) return null;
  return host;
}

/** A label as typed: one plain line, SHARE_LABEL_MAX characters at most; empty: none (the name stands in). */
export const readShareLabel = (input: unknown) => (typeof input === "string" ? plainLine(input).trim().slice(0, SHARE_LABEL_MAX) : "");

/** The words for each state, as Settings shows them. */
export const STATE_WORDS: Record<AddressState, string> = {
  unchecked: "Not checked", working: "Working", unreachable: "Can’t be reached", exposed: "Shows more than sharing", unconfirmed: "Couldn’t confirm",
  recheck: "Check again",
};

/** Said when every web address for sharing failed its last check: no new link, connect code or setup line is made. */
export const NO_USABLE_ADDRESS = "No web address for sharing passed its last check, so no new link or connect code can be made right now. Check the addresses again in Settings → Web addresses for sharing.";

/** The DNS record that points a name at an edge server: an IPv4 address is an A record, IPv6 AAAA, a name CNAME. */
export function recordFor(target: string): ShareEdge["record"] {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(target)) return "A";
  if (target.includes(":")) return "AAAA";
  return "CNAME";
}

/** What Settings' remove confirmation says: the address, what happens to links already sent on it, and which address
 *  projects that used it move to (the first left that passed its last check). An address that's also one of the OS's own
 *  names (in allowedHosts, `onlySharing` false) keeps answering everything after it's removed, links included: removing
 *  it only takes it off new links, and turning a link off (or making a new one) is what stops a link (review round 2). */
export function removeWords(a: ShareAddress, all: ShareAddress[]): string {
  const rest = all.filter((x) => x.host !== a.host);
  const next = rest.find((x) => usableState(x.status.state));
  const moves = next ? `Projects that use it switch to ${next.host}${a.default ? ", which becomes the default" : ", the default"}.`
    : rest.length ? "No other address passed its last check, so no new links or connect codes can be made until one does."
      : "No other address is left, so projects go back to this OS’s own address, which only works on your own network.";
  if (!a.onlySharing) {
    return `Remove ${a.host}? New links and connect codes stop using it. ${moves} It is also one of this OS’s own names, so the OS still answers everything on ${a.host}, and links already sent on it keep working. To stop a link, turn it off or make a new one in the project’s Share window.`;
  }
  return `Remove ${a.host}? Share links and connected OSes that use ${a.host} stop working right away. ${moves}`;
}
