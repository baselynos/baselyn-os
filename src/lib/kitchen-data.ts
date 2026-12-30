// What Family → Kitchen shows (views/kitchen.tsx; server/kitchen.ts): one shared copy of the page, read when it opens,
// every minute while it's open (so Kira's and the owner's changes meet), and replaced by what the server sends back after
// every change. Demo mode gets the sample (lib/demo-kitchen.ts, through the demo router); the two never mix: an answer
// to a request made in one mode is never kept once the mode has changed (a save still on its way when DEMO is pressed
// lands on the server, and its answer, the real kitchen, is dropped here).
// On a family copy (server/kitchen-copy.ts) a change shows at once and goes to the owner's OS; while any is on its way the
// page is read every 10 seconds, so what the owner's OS made of it shows soon after.
import { useEffect, useSyncExternalStore } from "react";
import { api, ApiError, post } from "./api";
import { isDemoMessage, onDemoChange } from "./demo-mode";
import { has } from "./instance";
import { codeOf, type Action, type KitchenView } from "./kitchen";

let snap: { data: KitchenView | null; error: string | null; at: number } = { data: null, error: null, at: 0 };
let flight: Promise<void> | null = null;
let mode = 0; // goes up every time demo mode is switched on or off
const subs = new Set<() => void>();
const set = (v: typeof snap) => { snap = v; subs.forEach((f) => f()); };
onDemoChange(() => { mode++; flight = null; set({ data: null, error: null, at: 0 }); });
/** What a person is told when a request didn't go through: Kitchen's own refusal (the server marks it `kitchen`) and
 *  demo mode's as they are, anything else (the browser's "Failed to fetch", "HTTP 502", a proxy's page) one plain line. */
const OFFLINE = "Couldn't reach the OS just now. Try again in a moment.";
const plain = (e: unknown, other = OFFLINE) =>
  e instanceof ApiError && e.data?.kitchen === true && e.message ? e.message : e instanceof Error && isDemoMessage(e.message) ? e.message : other;
/** What the page has now (the page reads it through useKitchen; the tests read it here). */
export const kitchenSnapshot = () => snap;

export function reloadKitchen(): Promise<void> {
  if (!has("kitchen")) return Promise.resolve();
  if (flight) return flight;
  const mine: Promise<void> = api<KitchenView>("/os/api/family/kitchen")
    .then((data) => { if (flight === mine) set({ data, error: null, at: Date.now() }); })
    .catch((e: Error) => { if (flight === mine) set({ ...snap, error: plain(e), at: Date.now() }); })
    .finally(() => { if (flight === mine) flight = null; });
  flight = mine;
  return mine;
}
/** One change. The page shows what the server says afterwards; a refusal comes back as an error in plain words.
 *  `gone`: demo mode was switched on or off while it was on its way, so nothing of its answer is kept or said. */
/** The barcode as the house keeps it (a 12-digit UPC-A with its 0 in front, spaces and dashes out), for finding its
 *  picture; null when the digits aren't a barcode (round four, fix 1: Neon N2). */
export function picCodeOf(raw: unknown): string | null {
  try { return codeOf(raw); } catch { return null; }
}
export type KitchenDone = { note?: string; id?: string; gone?: true; unknown?: true; open?: string; found?: string; pic?: string };
export async function kitchenDo(a: Action): Promise<KitchenDone> {
  const was = mode;
  let r: { note?: string; id?: string; unknown?: true; open?: string; found?: string; view: KitchenView };
  try { r = await post("/os/api/family/kitchen/do", a); }
  catch (e) { if (mode !== was) return { gone: true }; throw new Error(plain(e)); }
  if (mode !== was) return { gone: true };
  flight = null;
  set({ data: r.view, error: null, at: Date.now() });
  // (a scan says whether the barcode was new, and the outside lookup's name for the add form, or which level to open)
  return { ...(r.note ? { note: r.note } : {}), ...(r.id ? { id: r.id } : {}), ...(r.unknown ? { unknown: true as const } : {}), ...(r.open ? { open: r.open } : {}), ...(typeof r.found === "string" ? { found: r.found } : {}),
    // (the product's own picture for a scanned barcode the house didn't know: the add form shows it: round four)
    ...(() => { const c = a.kind === "scan" ? picCodeOf(a.code) : null; return c && r.view.pics?.[c] ? { pic: r.view.pics[c] } : {}; })() };
}
export async function kitchenImport(file: unknown): Promise<{ added: string[]; skipped: string[]; gone?: true }> {
  const was = mode;
  let r: { added: string[]; skipped: string[]; view: KitchenView };
  try { r = await post("/os/api/family/kitchen/import", file); }
  catch (e) { if (mode !== was) return { added: [], skipped: [], gone: true }; throw new Error(plain(e, "That file couldn't be loaded just now. Try again in a moment.")); }
  if (mode !== was) return { added: [], skipped: [], gone: true };
  set({ data: r.view, error: null, at: Date.now() });
  return { added: r.added, skipped: r.skipped };
}

const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export function useKitchen() {
  const s = useSyncExternalStore(subscribe, () => snap);
  const on = has("kitchen");
  const waiting = !!s.data?.copy?.pending;
  useEffect(() => {
    if (!on) return;
    if (!flight && Date.now() - snap.at > 15_000) void reloadKitchen();
    const t = setInterval(() => { if (document.visibilityState === "visible") void reloadKitchen(); }, waiting ? 10_000 : 60_000);
    return () => clearInterval(t);
  }, [on, waiting]);
  return { data: on ? s.data : null, error: on ? s.error : null, reload: reloadKitchen };
}
