// Who's signed in (server/index.ts asks on every request).
// - the owner's own OS has one owner token, BWOS_TOKEN, and works exactly as it always has.
// - A shared OS, a team space, lists its people in BWOS_USERS instead: "bruce:owner:<token>,robin:caller:<token>" (config.ts).
//   Each person's token is their login, and the bwos cookie carries it.
// - A viewer sees and never changes anything. Every write is refused, and of the API only the reads in VIEWER_READS answer.
//   Everything else is 403 whatever the area, so a route stays closed to viewers until it's listed here on purpose.
// - A caller (Robin) works the call lists the owner gave them, and nothing else: their own screen's routes in CALLER_ROUTES
//   (server/team.ts: today's calls, logging a call, their leads, the lessons), each answering for that person only. No
//   settings, no other area, no export, no config. Deny by default, the same as a viewer.
// - Family (Kira, beside the owner's own BWOS_TOKEN: "kira:family:<token>"): the Family month and the family agent's
//   ideas, Accept or Pass on them, and How was it? once an outing is over, nothing else: FAMILY_ROUTES (server/family.ts
//   answers for that person: Bruce Works meetings show only as busy, and the answer is kept under that person's name).
//   The screen is src/views/family-screen.tsx. Deny by default, the same as a caller. A family sign-in doesn't make the
//   owner's OS a team space (server/index.ts meOf).
// - No token at all (loopback-only, the default): the one person at the keyboard is the owner.
import type { IncomingMessage } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { config, type Person } from "./config.ts";
import type { AddonDef } from "../src/lib/addon.ts";
import { ADDON_DEFS } from "../addons/defs.ts";

const OWNER: Person = { name: "owner", role: "owner" };

/** A viewer's view-only refusal, in the words the UI shows. */
export const VIEW_ONLY = "View only. This sign-in can look, not change anything.";
/** A caller's refusal: anything that isn't their own screen. */
export const CALLER_ONLY = `Not on your screen. This sign-in works your call list; ask ${config.instance.owner} for anything else.`;
/** A family sign-in's refusal: anything that isn't the Family month and its ideas. */
export const FAMILY_ONLY = `Not on your screen. This sign-in is for the Family calendar; ask ${config.instance.owner} for anything else.`;

// What a viewer may read. The app shell and its assets aren't API calls and always load.
const VIEWER_READS: RegExp[] = [
  /^\/os\/api\/(health|config|features|me)$/,
  /^\/os\/api\/notify(\/stream|\/settings)?$/, // notifications come only from the areas that are on
];

VIEWER_READS.push(...(ADDON_DEFS as readonly AddonDef[]).flatMap((a) => a.viewerReads ?? [])); // an add-on's own, where it lists them

// What a caller may do: their own screen (server/team.ts), which answers for the signed-in person only.
const CALLER_ROUTES: [string, RegExp][] = [
  ["GET", /^\/os\/api\/me$/],
];

CALLER_ROUTES.push(...(ADDON_DEFS as readonly AddonDef[]).flatMap((a) => (a.roles?.caller ?? []) as [string, RegExp][])); // an add-on's own

// What a family sign-in may do: read the Family month, Accept or Pass on an idea (bringing back only one she passed on,
// server/family.ts), and add to the want-to-do list (taking off only what she added). Not the owner's own events, moving
// an idea, Undo, asking the agent again or its chat. Kitchen (when it's on): all of it but the import.
const FAMILY_ROUTES: [string, RegExp][] = [
  ["GET", /^\/os\/api\/me$/],
  ["GET", /^\/os\/api\/family\/month$/],
  ["POST", /^\/os\/api\/family\/ideas\/[^/]+\/(accept|pass|feedback)$/],
  ["POST", /^\/os\/api\/family\/wishes$/],
  ["POST", /^\/os\/api\/family\/wishes\/[^/]+\/drop$/],
  // Family → Kitchen (server/kitchen.ts): everything the owner does there, except loading dishes from a file
  ["GET", /^\/os\/api\/family\/kitchen$/],
  ["POST", /^\/os\/api\/family\/kitchen\/do$/],
  // round four: a product picture, by barcode
  ["GET", /^\/os\/api\/family\/kitchen\/pic\/\d{8,14}$/],
];
// Finance, once the owner shares it with a family sign-in (config family.signin.finance "view"): its reads only. All of it
// to look at (accounts, transactions, bills, the invoices and their files); no import, no account or invoice changes.
const FAMILY_FINANCE_READS: [string, RegExp][] = [
  ["GET", /^\/os\/api\/finance\/(plan|overview|accounts|transactions|bills|invoices|quotes)$/],
  ["GET", /^\/os\/api\/finance\/(invoices|quotes)\/[^/]+(\/file)?$/],
];
/** The areas the owner shares with a family sign-in beyond the Family month (config family.signin; read at start). */
export const familyShares = (): "finance"[] => (config.family.signin.finance === "view" ? ["finance"] : []);

const same = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** Does this OS ask anyone to sign in? */
export const authOn = () => !!config.auth.token || config.users.size > 0;

/** Whose login token this is, or null. */
export function byToken(token: string): Person | null {
  if (!token || /^bwp_/i.test(token)) return null;
  let found: Person | null = null;
  if (config.auth.token && same(token, config.auth.token)) found = OWNER;
  for (const [t, person] of config.users) if (same(token, t)) found = person;
  return found;
}

/** The person a request comes from, by their cookie, or null if nobody is signed in. */
export function personOf(req: IncomingMessage): Person | null {
  if (!authOn()) return OWNER;
  // Every cookie called bwos is tried: a page on a neighbouring address (a site preview under the OS's own domain,
  // server/project-sites.ts) can plant a cookie of that name for the whole domain, in front of the real one. One that
  // is nobody's sign-in is passed over (it can't sign the owner out), and the owner's own sign-in counts before anyone
  // else's (a planted cookie holding another person's real sign-in can't turn the owner's browser into theirs).
  let first: Person | null = null;
  for (const m of (req.headers.cookie ?? "").matchAll(/(?:^|;\s*)bwos=([^;]*)/g)) {
    try {
      const who = byToken(decodeURIComponent(m[1]));
      if (who?.role === "owner") return who;
      first ??= who;
    } catch { /* not a value this OS wrote */ }
  }
  return first;
}

/** May a viewer make this request? Reads only: the app itself, and the API reads listed above. */
export function viewerMay(method: string, pathname: string): boolean {
  if (method !== "GET" && method !== "HEAD") return false;
  if (!pathname.startsWith("/os/")) return true;
  return VIEWER_READS.some((re) => re.test(pathname));
}

/** The app itself (GET), and the routes listed for one role. */
function listedMay(list: [string, RegExp][], method: string, pathname: string): boolean {
  if (!pathname.startsWith("/os/")) return method === "GET" || method === "HEAD";
  const m = method === "HEAD" ? "GET" : method;
  return list.some(([want, re]) => want === m && re.test(pathname));
}
/** May a caller make this request? The app itself (GET), and their own screen's routes listed above. */
export const callerMay = (method: string, pathname: string) => listedMay(CALLER_ROUTES, method, pathname);
/** May a family sign-in make this request? The app itself (GET), and the Family routes listed above. */
export const familyMay = (method: string, pathname: string) =>
  listedMay(familyShares().includes("finance") ? [...FAMILY_ROUTES, ...FAMILY_FINANCE_READS] : FAMILY_ROUTES, method, pathname);

/** May this person make this request? The owner may do anything; the others only what's listed for their role. */
export function may(who: Person, method: string, pathname: string): boolean {
  if (who.role === "owner") return true;
  if (who.role === "caller") return callerMay(method, pathname);
  if (who.role === "family") return familyMay(method, pathname);
  return viewerMay(method, pathname);
}

/** The refusal a signed-in person who isn't the owner gets, in their own words. */
export const refusal = (who: Person) =>
  who.role === "caller" ? { error: CALLER_ONLY, callerOnly: true }
    : who.role === "family" ? { error: FAMILY_ONLY, familyOnly: true }
      : { error: VIEW_ONLY, viewOnly: true };

/** Is this OS a team space (Robin's, a viewer's)? Not when the only other people are family on the owner's own OS. */
export const teamSpace = () => [...config.users.values()].some((p) => p.role !== "family");
