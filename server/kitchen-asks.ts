// Family → Kitchen, the shopping list by asking: when a person of this
// household asks its own agent to put something on the shopping list or take it off, the agent does just that here, under
// that person's name. It's the one narrow exception to "no agent changes anything in Kitchen" (AGENTS.md §6t,
// docs/FAMILY-KITCHEN.md "Asking for the shopping list"). Nothing here touches a dinner, a dish, the house, a tick, a
// store, the trip or the budget, and there's no way to: the only changes it can make are `list.add` and `list.remove`.
// - Off unless the config says so (family.listAsks) on an OS with a Kitchen of its own. Off: no route, no action offered.
// - Who: only the household's own agent by its own env key (family.kitchenAllowed), as for the look
//   (server/kitchen-agent.ts, which still imports no writer). `for` is the person who asked: the owner, or a family
//   member this OS knows (a family sign-in, a family copy). Each item is saved as that person's, by the same rules and
//   with the same refusals as a press on the screen.
// - One ask is one change (kitchen.ts changeList()): read, worked out and saved in one step, so nobody else's press lands
//   in the middle and the answer is what the list really is. It's saved whole or not at all; one that changes nothing
//   writes nothing.
// - What comes off is only what a person added by hand and hasn't ticked off. A dinner's ingredient or a staple that's
//   run out isn't the agent's to take off.
// - Kitchen tells names apart by their a to z and numbers (itemKey), so two names in another alphabet look the same to
//   it. One like that is refused by name (tellsApart), never matched to something else.
// - A family copy (family.replica) has no such route: there the list is changed on the screen.
import type { IncomingMessage, ServerResponse } from "node:http";
import { config } from "./config.ts";
import { envAgent, kitchenAllowed, ownerNote } from "./family.ts";
import { changeList, OWNER_WHO } from "./kitchen.ts";
import { publicError } from "./kitchen-errors.ts";
import { itemKey, KitchenError, MAX, plainText, type Who } from "../src/lib/kitchen.ts";

type Handler = (req: IncomingMessage, res: ServerResponse, url: URL, params: string[]) => unknown;
type Kit = { on: (method: string, pattern: string, h: Handler) => void; json: (res: ServerResponse, code: number, body: unknown) => void; body: (req: IncomingMessage) => Promise<any> };
export type Asked = { ok: true; for: string; added: string[]; already: string[]; removed: string[]; refused: { name: string; why: string }[] };

export const PATH = "/os/api/agent/family/kitchen/list";
/** How many things one ask may add, and take off. */
export const MOST = 12;
const NOT_YOURS = { error: "Only this household's own agent may change the shopping list, when a person here asks it to." };

/** The people whose list it is, by the name an agent uses for them: the owner, and each family member this OS knows. */
export function peopleHere(): Map<string, Who> {
  const all = new Map<string, Who>();
  for (const p of config.users.values()) if (p.role === "family") all.set(p.name.toLowerCase(), { name: p.name, role: "family" });
  for (const r of config.family.remotes) all.set(r.name.toLowerCase(), { name: r.name, role: "family" });
  return all.set("owner", OWNER_WHO).set(ownerNote(), OWNER_WHO);
}

const text = (v: unknown, most: number, what: string) => {
  if (typeof v !== "string") throw new KitchenError(400, `${what} is words.`);
  const t = plainText(v).trim();
  if (t.length > most) throw new KitchenError(400, `${what} is ${most} characters at most.`);
  return t;
};
function rows(v: unknown, what: string): unknown[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new KitchenError(400, `${what} is a list.`);
  if (v.length > MOST) throw new KitchenError(400, `${what}: ${MOST} at a time at most.`);
  return v;
}

/** Can Kitchen tell this name from another? Not when it has letters itemKey lets go ("牛奶" and "米" are both nothing). */
const tellsApart = (name: string) => !!itemKey(name) && ![...name.toLowerCase().normalize("NFKD")].some((c) => /\p{L}/u.test(c) && !/[a-z]/.test(c));
const NOT_APART = "Kitchen can't tell that name from another one, so it's changed on the Kitchen page.";

/** One ask. All of it is read and checked before anything is changed; then what goes comes off first and what's new goes
 *  on, in one step and one save. One that can't be made is said by name, with why, and the others still are. */
export async function asked(b: any): Promise<Asked> {
  const who = typeof b?.for === "string" ? peopleHere().get(b.for.trim().toLowerCase()) : undefined;
  if (!who) throw new KitchenError(400, `for is the person who asked: ${[...peopleHere().keys()].filter((n) => n !== "owner").join(" or ")}.`);
  const named = (v: unknown) => {
    const name = text(v, MAX.ingName, "An item's name");
    if (!name) throw new KitchenError(400, "Say each thing by name.");
    return name;
  };
  const add = rows(b.add, "add").map((r: any) => {
    const x = typeof r === "string" ? { name: r } : r ?? {};
    return { name: named(x.name), amount: text(x.amount ?? "", MAX.amount, "An amount"), store: text(x.store ?? "", MAX.store, "A store") };
  });
  const remove = rows(b.remove, "remove").map(named).filter((n, i, all) => all.findIndex((x) => x === n || (tellsApart(n) && tellsApart(x) && itemKey(x) === itemKey(n))) === i);
  if (!add.length && !remove.length) throw new KitchenError(400, "Say what to add or take off.");
  return changeList(who, (page, make) => {
    const out: Asked = { ok: true, for: b.for.trim().toLowerCase(), added: [], already: [], removed: [], refused: [] };
    const no = (name: string, why: string) => void out.refused.push({ name, why });
    const change = (name: string, a: Parameters<typeof make>[0], done: string[]) => {
      try { make(a); done.push(name); }
      catch (e) { if (!(e instanceof KitchenError)) throw e; no(name, e.message); }
    };
    // what the list has under this name, and whether that's surely what was meant
    const under = (name: string) => {
      const shop = page().shop, there = tellsApart(name) ? shop?.items.filter((x) => itemKey(x.name) === itemKey(name)) ?? [] : [];
      return { shop, there, open: there.filter((x) => !x.checked), sure: tellsApart(name) && there.every((x) => tellsApart(x.name)) };
    };
    for (const name of remove) {
      const { shop, there, open, sure } = under(name), one = open.length === 1 && open[0].from === "own" ? open[0] : null;
      if (!sure) no(name, NOT_APART);
      else if (one?.id) change(one.name, { kind: "list.remove", week: shop!.week, id: one.id }, out.removed);
      // (added by hand and needed for a dinner too: taking off the one would leave the other, so it isn't "off")
      else no(name, open.some((x) => x.from !== "own") ? "It's there for a dinner or because it ran out, so it comes off on the Kitchen page."
        : open.length ? "It's there more than once, so it comes off on the Kitchen page."
        : there.length ? "It's already checked off." : "It isn't on the list.");
    }
    for (const x of add) {
      const { shop, open, sure } = under(x.name);
      if (!sure) no(x.name, NOT_APART);
      else if (!shop) no(x.name, "There's no shopping list right now.");
      else if (open.length) out.already.push(open[0].name);
      else change(x.name, { kind: "list.add", week: shop.week, ...x }, out.added);
    }
    return out;
  });
}

export function register({ on, json, body }: Kit) {
  if (!config.family.listAsks) return;
  on("POST", PATH, async (req, res) => {
    const agent = envAgent(req);
    if (!kitchenAllowed(agent)) return json(res, 403, NOT_YOURS);
    try {
      const out = await asked(await body(req));
      console.log(`kitchen: ${agent} changed the shopping list for ${out.for} (${out.added.length} on, ${out.removed.length} off)`);
      json(res, 200, out);
    } catch (e) {
      if (res.headersSent) return;
      const p = publicError(e);
      json(res, p.code, { error: p.error, kitchen: true });
    }
  });
}
