// A link into this OS ("https://os.example.com/?crew=approvals"), for someone holding their phone. Two ways into the
// Baselyn app (Settings → Phones):
//   inApp(…)    the same place as the app's own address, for "Open in Baselyn" on the page a phone's browser landed on:
//               the browser's sign-in is not the app's, so that page is often only the sign-in.
//   carried(…)  the link as an agent can send it once the phone's app knows it: a tap anywhere opens the app. A phone ties
//               a web address to an app only when that address is a public site, and an OS at home isn't, so the app's own
//               website carries it, behind the "#": that part never leaves the browser, so the site is not told which OS
//               it is or what was opened. On a computer the site's page goes on to the OS.
// Read by the page (lib/store.tsx) and by the server (the sign-in page, the links agents are given: server/app-link.ts).

/** An add-on's own link the app can open too (lib/addon.ts `links`). */
export type AppPlace = { key: string; feature: string; max: number; phone?: string };
/** The core's areas whose link is one key and an id ("?artifact=<id>"): followed, and opened in the app, as an add-on's. */
export const CORE_LINKS = [{ key: "artifact", view: "artifacts", feature: "artifacts", max: 24, phone: "play/" }] as const;

const APP = "bruceworks://"; // the app's own scheme (its name from before it was called Baselyn)
export const CARRIER = "https://baselynos.app/open/";

const area = (id: string, page = "") => `${APP}area/${id}${page ? `?path=${encodeURIComponent(page)}` : ""}`;

/** Where the app shows what a link names, or null when it has no screen for it: then nothing offers it. The app checks
 *  again what this person's phone may open. */
export function inApp(q: URLSearchParams, places: readonly AppPlace[] = []): string | null {
  for (const p of places) {
    const v = q.get(p.key);
    if (v !== null && p.phone !== undefined) return new RegExp(`^[\\w-]{1,${p.max}}$`).test(v) ? area(p.feature, p.phone + v) : area(p.feature);
  }
  const crew = q.get("crew"), who = q.get("profile") ?? "", agent = /^[\w-]{1,64}$/.test(who);
  if (crew === "chat") return agent ? `${APP}agent/${who}` : area("crew");
  if (crew === "approvals") return area("approvals");
  if (crew === "skills") return area("skills", agent ? `agent/${who}` : "");
  if (crew === "channel") return area("channels", /^ch-[0-9a-f]{8}$/.test(q.get("channel") ?? "") ? q.get("channel")! : "");
  if (crew === "schedules") {
    const job = /^([\w-]{1,40})\/([^\u0000-\u001f\u007f]{1,120})$/.exec(q.get("job") ?? "");
    return area("schedules", job ? `job/${job[1]}/${encodeURIComponent(job[2])}` : "");
  }
  // a project, or a file of it: the project's page, with its files (the app asks before a link from outside brings one down)
  const ref = q.get("ref") ?? "";
  return q.get("project") && /^p_[0-9a-f]{16}$/.test(ref) ? area("projects", `p/${ref}`) : null;
}

/** A link to this OS as the app's website carries it. One that isn't a whole web address is left as it is. */
export function carried(url: string): string {
  const m = /^(https?:\/\/)([^\s/?#]+[^\s#]*)$/i.exec(url);
  return m && !url.startsWith(CARRIER) ? `${CARRIER}#${m[1].toLowerCase() === "https://" ? "" : m[1]}${m[2]}` : url;
}

/** The part of a link the sign-in keeps and goes on to: this OS's own front page and what was asked of it, never another
 *  address or another page. */
export const askedOf = (raw: unknown): string | null => (typeof raw === "string" && raw.length <= 2000 && /^\/\?[\x21\x23-\x5b\x5d-\x7e]+$/.test(raw) ? raw : null);
