// The Market on the phone: the same shelves as the Market on the computer, from the list this OS already has.
//   ""  skins  addons  setups  yours     the shelves
//   <skin|addon|setup>/<id>              one thing: its pictures, what it does and can't do, and its button
// A look only reads the saved list; "Look for new" is a press. A picture this OS hasn't got yet is fetched when the phone
// opens it, and has to match its checksum (../../catalog-shop.ts). Skins can be put on from here. A setup or an add-on
// changes more than the look and is looked over piece by piece, so those are installed at the computer.
import * as catalog from "../../catalog.ts";
import type { CatalogResponse } from "../../catalog.ts";
import { ADDON, addonName, madeBy, pieceDoes, SETUP, SKIN, worthNaming } from "../../../src/lib/market-words.ts";
import { buttons, card, count, cut, definePage, doc, fail, finder, lookup, pathTo, pictures, row, say, section, slice, stamped, text, to, type PageAction, type PageBlock, type PageCtx } from "./kit.ts";

type Kind = "skin" | "addon" | "setup";
type Skin = CatalogResponse["skins"][number];
type Thing = { kind: Kind; id: string; name: string; line: string; about: string; by: string; tags: string[]; has: string[]; can: string[]; cant: string[]; checked: string[]; state: string; yours: boolean; shelved: boolean; skin?: Skin };
const SHELVES = [["", "All"], ["skins", "Skins"], ["addons", "Add-ons"], ["setups", "Setups"], ["yours", "Yours"]] as const;
const NAME: Record<Kind, string> = { skin: "Skin", addon: "Add-on", setup: "Setup" };
const HEAD: Record<Kind, string> = { skin: "Skins", addon: "Add-ons", setup: "Setups" };
const gone = () => fail("not-found", "That page is no longer there. Go back and open it again.");

/** Keep paid items out of counts, search, direct links and actions as well as the shelves. */
async function phoneCatalog() {
  const list = await catalog.localCatalog();
  const free = (kind: Kind) => (x: { id: string }) => !list.shop.items[`${kind}:${x.id}`]?.price;
  return { ...list, skins: list.skins.filter(free("skin")), addons: list.addons.filter(free("addon")), templates: list.templates.filter(free("setup")) };
}

function things(list: CatalogResponse): Thing[] {
  const said = (kind: Kind, id: string) => list.shop.items[`${kind}:${id}`];
  const words = (kind: Kind, x: { id: string; description: string }) => { const s = said(kind, x.id); return { line: s?.line || x.description, about: s?.about || s?.line || x.description }; };
  return [
    ...list.skins.map((x): Thing => ({ kind: "skin", id: x.id, name: x.name, ...words("skin", x), by: madeBy(x), tags: x.tags, has: [], can: SKIN.can, cant: SKIN.cant, checked: x.inCatalog ? SKIN.shelved : SKIN.yours,
      state: x.active ? "In Use" : x.installed ? "Yours" : "", yours: x.installed, shelved: x.inCatalog, skin: x })),
    ...list.addons.map((x): Thing => ({ kind: "addon", id: x.id, name: addonName(x), ...words("addon", x), by: madeBy(x), tags: [x.category, ...x.tags], has: [], can: said("addon", x.id)?.can.length ? said("addon", x.id).can : x.permissions.length ? x.permissions : [x.description || "Adds to what your OS can do"], cant: [], checked: ADDON.checked,
      state: x.installed ? "Installed" : "", yours: x.installed, shelved: x.inCatalog })),
    ...list.templates.map((x): Thing => { const has = worthNaming(x.recipe); return { kind: "setup", id: x.id, name: x.name, ...words("setup", x), by: madeBy(x), tags: x.tags, has: has.map((p) => p.name), can: has.map(pieceDoes), cant: SETUP.cant, checked: SETUP.checked, state: "", yours: false, shelved: true }; }),
  ];
}

/** Its pictures, as this phone can open them: each is this OS's own copy, asked for by what it shows. */
function shots(ctx: PageCtx, list: CatalogResponse, x: Thing, place: "shelf" | "pick" | "page") {
  const item = list.shop.items[`${x.kind}:${x.id}`];
  if (!item) return [];
  const shot = (p: { src: string; label: string }, n: string) => ({
    label: p.label,
    file: ctx.ref.media(`shot:${x.kind}:${x.id}:${p.src.split("v=")[1] ?? n}`, `${x.name}${p.label ? `, ${p.label}` : ""}`, `${x.id}-${n}.webp`, 0, () => catalog.shopPicture(x.kind, x.id, n).catch(() => null)),
  });
  if (place === "pick" && item.wide) return [shot(item.wide, "wide")];
  const cover = item.cover, big = place === "page" ? cover?.big : !cover?.small && cover?.big;
  const face = big ? shot(big, "big") : cover?.small ? shot(cover.small, "small") : null;
  const screens = item.pictures.map((p, n) => shot(p, String(n)));
  return face ? [{ ...face, label: "Cover" }, ...screens] : screens;
}

/** A cover is square, and so is the little picture at the head of a row: every app draws that one. A card's picture is
 *  wide (16:9), which would cut the letters off a cover, so only the pick gets one, and only from wide art. */
function shelfCard(ctx: PageCtx, list: CatalogResponse, x: Thing, pick = false): PageBlock {
  const open = to.path(pathTo(x.kind, x.id)), wide = pick && ctx.can("cardpicture") && !!list.shop.items[`${x.kind}:${x.id}`]?.wide;
  const picture = shots(ctx, list, x, wide ? "pick" : "shelf")[0]?.file ?? undefined;
  return wide ? card(cut(x.name, 80), { id: `${x.kind}:${x.id}`, label: [NAME[x.kind], x.state].filter(Boolean).join(" · "), body: cut(x.line, 160) || undefined, picture, open })
    : row(cut(x.name, 80), { id: `${x.kind}:${x.id}`, sub: [cut(x.line, 160), x.by].filter(Boolean).join(" · "), value: x.state || undefined, ...(picture ? { lead: { picture } } : {}), open });
}

/** What there is to do with a skin. The button carries the version on screen, so a press is only ever for that one. */
function skinActions(s: Skin): PageAction[] {
  const pin = [s.id, s.commit ?? "", s.sha256 ?? ""];
  return [
    ...(s.inCatalog && !s.installed ? [{ id: stamped("get", ...pin), label: "Get and Use", look: "yellow" as const, owner: true }] : []),
    ...(s.installed && !s.active ? [{ id: stamped("use", ...pin), label: "Use", look: s.updateAvailable ? "plain" as const : "yellow" as const }] : []),
    ...(s.installed && s.updateAvailable && s.removable ? [{ id: stamped("get", ...pin), label: "Update", look: "yellow" as const, owner: true }] : []),
    ...(s.active ? [{ id: "back", label: "Go Back to the Look It Came With" }] : []),
  ];
}

function one(ctx: PageCtx, list: CatalogResponse, x: Thing) {
  const lines = (label: string, all: string[], start = "") => all.length ? [section(label), ...all.map((w) => text(start + w))] : [];
  return doc(cut(x.name, 80), [
    pictures(shots(ctx, list, x, "page")),
    x.about ? text(x.about) : null,
    x.skin ? buttons(...skinActions(x.skin)) : null,
    x.kind === "skin" ? null : text(x.yours ? "It's on your OS." : x.kind === "setup" ? "To install it, open Market on your computer. You see every piece before anything goes in." : "To install it, open Market on your computer. An add-on runs there, so it's put in there.", "quiet"),
    ...lines("What It Does", x.can),
    ...lines("What It Can't Do", x.cant, "It can't "),
    ...lines("How It's Kept Safe", x.checked),
  ], { sub: [NAME[x.kind], x.by, x.state].filter(Boolean).join(" · ") });
}

/** The skin a press is for, as the list has it now. */
const skinOf = (list: CatalogResponse, ctx: PageCtx) => lookup(ctx.parts[0] === "skin" ? list.skins.find((s) => s.id === ctx.parts[1]) : undefined, "That skin is no longer there.");
const worked = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => r.ok ? r as Extract<T, { ok: true }> : fail("failed", (r as unknown as { error: string }).error);

export default definePage({
  area: "market",
  async fact() {
    const list = await phoneCatalog(), skins = list.skins.filter((s) => s.inCatalog).length;
    return { fact: skins ? [count(skins, "skin"), list.templates.length ? count(list.templates.length, "setup") : ""].filter(Boolean).join(", ") : "Skins, add-ons and setups" };
  },
  actions: {
    async look() {
      const list = await catalog.refresh({ templatePlans: false });
      if (list.error) fail("failed", list.error);
      return { say: "That's everything there is right now." };
    },
    async get(ctx) {
      const s = skinOf(await phoneCatalog(), ctx);
      worked(await catalog.installSkin(s.id, s.commit, s.sha256));
      if (!s.installed) worked(await catalog.activateSkin(s.id));
      return { say: s.installed ? `${s.name} is up to date.` : `${s.name} is on. Your OS shows it the next time a page opens.` };
    },
    async use(ctx) {
      const s = skinOf(await phoneCatalog(), ctx);
      worked(await catalog.activateSkin(s.id));
      return { say: `${s.name} is on. Your OS shows it the next time a page opens.` };
    },
    async back() {
      worked(await catalog.activateSkin(null));
      return { say: "Your OS has its first look again." };
    },
  },
  async page(ctx) {
    const list = await phoneCatalog(), all = things(list), [first = "", id, extra] = ctx.parts;
    if (extra !== undefined) return gone();
    if (id !== undefined) return one(ctx, list, lookup(all.find((x) => x.kind === first && x.id === id), "That's no longer in the Market."));
    if (!SHELVES.some(([path]) => path === first)) return gone();
    const has = finder(ctx.q), look: PageAction = { id: "look", label: "Look for New" };
    const on = all.filter((x) => (first === "yours" ? x.yours : x.shelved && (!first || HEAD[x.kind].toLowerCase().replace("-", "") === first)) && has(x.name, x.line, x.about, x.by, ...x.tags, ...x.has));
    const { rows, next } = slice(on, ctx.cursor, 40);
    const picks = !first && !ctx.q && !ctx.cursor ? list.shop.picks.flatMap((key) => all.find((x) => `${x.kind}:${x.id}` === key) ?? []).slice(0, 1) : [];
    return doc("Market", [
      ...(picks.length ? [section("Picked for You"), ...picks.map((x) => shelfCard(ctx, list, x, true))] : []),
      ...(["skin", "addon", "setup"] as const).flatMap((kind) => { const here = rows.filter((x) => x.kind === kind); return here.length ? [!ctx.cursor && section(HEAD[kind], on.filter((x) => x.kind === kind).length), ...here.map((x) => shelfCard(ctx, list, x))] : []; }),
      !first && !ctx.q && !next && rows.length && list.shop.send ? row("Made Something Good?", { sub: "Send in a skin or a setup. We check it, and a person looks at it, before it goes on the shelf.", open: to.url(list.shop.send) ?? undefined }) : null,
    ], {
      sub: list.fetchedAt ? `Updated ${say.lately(list.fetchedAt).replace(/^(Today|Yesterday)$/, (day) => day.toLowerCase())}` : undefined,
      tabs: SHELVES.map(([path, label]) => ({ label, path, on: path === first })),
      search: { hint: "Search the Market" }, actions: [look], next,
      empty: ctx.q ? "Nothing matches that." : first === "yours" ? "Nothing from the Market yet." : all.some((x) => x.shelved) ? "Nothing on this shelf yet." : "Press Look for New to bring the list in.",
    });
  },
});
