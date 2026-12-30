// The one door to Family → Kitchen for anything that isn't Kitchen's own screen (the phone page,
// server/app-line/pages/kitchen.ts), so the same code works on the owner's OS and on a family copy:
// - On the owner's OS: read is server/kitchen.ts peek() (no calendar read, nothing written), act is its act() as the
//   owner (the phone is the owner's).
// - On a family copy (config family.replica): read is the kitchen that came over with this person's changes still on
//   their way shown, act queues a change for the owner's OS (server/kitchen-copy.ts), as this copy's family member.
// Either way: `you` is the person a stamp means by "you" there, and `copy` is set on a copy.
import { config } from "./config.ts";
import * as own from "./kitchen.ts";
import * as copySide from "./kitchen-copy.ts";
import type { Action, KitchenView, Stamp } from "../src/lib/kitchen.ts";
/** What a scan did, for the phone page's line and its form after a scan (round three): the thing it counted, added or
 *  opened (`id`), what it did (`did`), a barcode already waiting (`waiting`: when it was scanned), and the page after. */
export type Scanned = { note?: string; pending?: boolean; id?: string; open?: string; unknown?: boolean; waiting?: string; wait?: string; did?: { more: string } | { added: true } | { parked: true }; view?: KitchenView };

export type KitchenSide = {
  /** The page as it stands, or null when there's none yet (a copy that hasn't been sent one). Reads only. */
  read(): KitchenView | null;
  /** One change, by the person this OS's phone belongs to. Throws a KitchenError in plain words when it can't. */
  act(a: Action): Promise<{ note?: string; pending?: boolean }>;
  /** Is this stamp the phone's own person ("your pick"). */
  mine(s: Pick<Stamp, "by" | "role">, v: KitchenView): boolean;
  /** A barcode the phone's camera read (or typed on the phone): on this OS through scan() (the house's memory, then the
   *  outside lookup when the owner has it on); on a copy queued like any change (never looked up there). One that
   *  isn't known is kept to be named on the OS (park). */
  scan(code: string, place?: string, format?: string): Promise<Scanned>;
  /** The owner's "Look up the ones waiting" (round three): on the owner's OS only; null on a copy. */
  lookupWaiting(): string | null;
};
const scanOut = (r: { note?: string; id?: string; open?: string; unknown?: true; waiting?: string; wait?: string; did?: unknown; view?: KitchenView }): Scanned =>
  ({ ...(r.wait ? { wait: r.wait } : {}), ...(r.note ? { note: r.note } : {}), ...(r.id ? { id: r.id } : {}), ...(r.open ? { open: r.open } : {}), ...(r.unknown ? { unknown: true } : {}), ...(r.waiting ? { waiting: r.waiting } : {}),
    ...(r.did ? { did: r.did as Scanned["did"] } : {}), ...(r.view ? { view: r.view } : {}) });

const ownSide: KitchenSide = {
  read: () => own.peek(),
  act: async (a) => { const r = await own.act(a, own.OWNER_WHO); return r.note ? { note: r.note } : {}; },
  mine: (s) => s.role === "owner",
  scan: async (code, place, format) => scanOut(await own.scan({ code, park: true, ...(place ? { place } : {}), ...(format ? { format } : {}) }, own.OWNER_WHO)),
  lookupWaiting: () => own.lookupWaiting(),
};
const copy: KitchenSide = {
  read: () => { try { return copySide.page(); } catch { return null; } },
  act: async (a) => { const r = copySide.act(a); return { ...(r.note ? { note: r.note } : {}), pending: true }; },
  mine: (s, v) => s.role === "family" && s.by === v.copy?.person,
  scan: async (code, place, format) => ({ ...scanOut(copySide.act({ kind: "scan", code, park: true, ...(place ? { place } : {}), ...(format ? { format } : {}) })), pending: true }),
  lookupWaiting: () => null,
};
export const side = (): KitchenSide => (config.family.replica ? copy : ownSide);
