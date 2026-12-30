// Web on the phone: the sites directory. Each site with what it is, whether it answered when this OS last checked
// (its own Web screen does the checking), and a link that opens it in the phone's browser. Read-only, and not the
// OS's streamed browser. A phone sees the site's name and where it runs, without the addresses: an
// address in the sites file may carry a sign-in, a query or a key (the OS's own editor refuses those, a file edited
// by hand does not). An address is offered as a link only when it is a plain https one (`plain` below).
//   ""                       every site, by the machine it runs on
//   site/<group>/<name>      one site: what it is, where it lives, a link if the phone can open it
import * as services from "../../services.ts";
import { profileName } from "../../config.ts";
import { plainLabel } from "../phone-words.ts";
import { count, cut, definePage, doc, fail, fields, finder, grouped, lookup, pathTo, row, safeUrl, say, text, to, type PageBlock, type PageCtx, type PageLink } from "./kit.ts";

type Listing = ReturnType<typeof services.saved>;
type Group = Listing["groups"][number];
type Site = Group["services"][number];
type Item = { group: Group; site: Site };

const PART = 60;
const retired = (site: Site) => (site.tags ?? []).includes("retired");
/** Does it answer, as this OS last saw: any answer from either of its addresses counts. Null when it was not checked. */
function answers(site: Site) {
  const checks = [site.lan, site.web].filter((check): check is services.Check => !!check);
  return checks.length ? checks.some((check) => check.up) : null;
}
const groupName = (group: Group) => plainLabel(group.name.replace(/\s*·\s*HTTPS?$/i, "").trim()) || "Sites";
const siteCopy = (text: string) => text.replace(/https?:\/\/\S+/gi, "").trim();
/** An address a phone may be handed as a link: https, with no sign-in, no query and no fragment in it, nothing the
 *  OS's redaction would cover, and no long random part in its path (the shape of a key). */
function plain(address: string | undefined): string | null {
  const safe = safeUrl(address);
  if (!safe) return null;
  const url = new URL(safe);
  return url.search || url.hash || url.pathname.split("/").some((part) => part.length >= 20 && /\d/.test(part) && /[a-z]/i.test(part) && !/[^\w-]/.test(part)) ? null : safe;
}
/** The address a phone can open: the public one first, then any other that is a plain https one. */
const linkOf = (site: Site): PageLink | undefined => [site.public, site.url, site.alt].map((address) => plain(address)).filter((address) => address !== null).map((address) => to.url(address)).find(Boolean);
const dot = (site: Site) => retired(site) ? "quiet" as const : answers(site) === false ? "alert" as const : answers(site) ? "good" as const : "quiet" as const;

/** The directory with each address's last check, as the OS's own Web screen left it. A look from a phone checks
 *  nothing: no request goes to any site from here. */
const read = (): Listing => services.saved();

const siteRow = ({ group, site }: Item): PageBlock => {
  const up = answers(site), link = linkOf(site);
  return row(cut(site.name, 70), {
    id: `${group.id}/${site.name}`.slice(0, 200), lead: { dot: dot(site) }, lines: 2, open: to.path(pathTo("site", group.id, site.name)),
    sub: [site.desc ? cut(siteCopy(site.desc), 120) : "", link ? "" : "Home network only"].filter(Boolean).join(" · ") || undefined,
    ...(retired(site) ? { value: "Retired", tone: "quiet" as const } : up === false ? { value: "Not answering", tone: "alert" as const } : {}),
  });
};

function list(data: Listing, ctx: PageCtx) {
  const find = ctx.q, has = finder(find);
  const all: Item[] = data.groups.flatMap((group) => group.services.map((site) => ({ group, site })))
    .filter(({ group, site }) => has(site.name, siteCopy(site.desc ?? ""), groupName(group), retired(site) ? "Retired" : ""));
  // a machine's heading goes above its first site, wherever in the list that falls
  const { blocks, next } = grouped(all, ctx.cursor, ({ group }) => ({ key: group.id, label: cut(groupName(group), 60) }), siteRow, PART);
  if (ctx.cursor) return doc("Web", blocks, { next });
  const down = all.filter(({ site }) => !retired(site) && answers(site) === false).length;
  return doc("Web", blocks, {
    sub: [count(all.length, "site"), down ? `${down} not answering` : "", data.checkedAt ? `checked ${say.ago(data.checkedAt)}` : ""].filter(Boolean).join(" · "),
    search: { hint: "Find a site" }, next, empty: find ? "No site matches that." : "No sites are listed on this OS yet.",
  });
}

function one(data: Listing, groupId: string, name: string) {
  const group = lookup(data.groups.find((found) => found.id === groupId), "That site is no longer listed.");
  const site = lookup(group.services.find((found) => found.name === name), "That site is no longer listed.");
  const up = answers(site), link = linkOf(site), secure = (address?: string) => plain(address) !== null;
  return doc(cut(site.name, 70), [
    site.desc && siteCopy(site.desc) ? text(siteCopy(site.desc)) : null,
    fields(
      { label: "Runs on", value: [groupName(group), group.host && /\s/.test(group.host) ? siteCopy(group.host) : ""].filter(Boolean).join(" · ") },
      { label: "Last check", value: retired(site) ? "Retired" : up === null ? "Not checked yet" : [up ? "Answered" : "Did not answer", say.ago(data.checkedAt)].filter(Boolean).join(" · ") },
      { label: "Good to know", value: site.hint ? cut(siteCopy(site.hint), 200) : null },
      { label: "Added by", value: site.addedBy ? cut(plainLabel(profileName(site.addedBy)), 40) : null },
    ),
    link ? row(site.public && secure(site.public) ? "Open it" : "Open it on your home network", { open: link,
      sub: site.public && secure(site.public) ? undefined : "Connect to your home network first." }) : null,
    link ? null : text(site.public
      ? "Only secure web pages open on the phone. Open this site from Web on your OS."
      : "This site is on your local network. Open it from Web on your OS.", "quiet"),
  ], { sub: cut(groupName(group), 60) });
}

export default definePage({
  area: "web",
  // (the directory as written: nothing is checked for the OS tab's row)
  fact() {
    const sites = services.agentList().reduce((sum, group) => sum + group.services.length, 0);
    return sites ? { fact: count(sites, "site") } : null;
  },
  page(ctx) {
    const [kind, group, name, extra] = ctx.parts;
    if (kind && (kind !== "site" || !group || !name || extra)) fail("not-found", "That page is no longer there. Go back and open it again.");
    const data = read();
    return kind ? one(data, group, name) : list(data, ctx);
  },
});
