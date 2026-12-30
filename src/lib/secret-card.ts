// The secret card (Lane E, docs/SECRET-CARD.md): where a value can be loaded, and the words the owner and the agent see
// about it. One copy for the server (server/secret-asks.ts), the web card and the phone's Need, so they never differ.

/** This OS's own service keys a value can be loaded into: a fixed list, never the agent's choice. Each `env` is one of
 *  the core's sealed third-party keys (server/child-env.ts SEALED): never a sign-in, agent, team or family key, nothing
 *  BWOS_ or HERMES_. `checks`: the service is asked about the key first (server/square.ts checkKey). */
export const OS_PLACES = {
  "finance.square": { env: "SQUARE_ACCESS_TOKEN", label: "Finance (Square)", uses: "Finance", key: "Square key", checks: "Square",
    forbidden: "This key can't make payment links, which Finance needs. Nothing was saved." },
  "voice.xai": { env: "XAI_API_KEY", label: "Studio → Voice (xAI)", uses: "Studio → Voice", key: "xAI key" },
} as const;
export type OsPlaceId = keyof typeof OS_PLACES;
type OsPlace = { env: string; label: string; uses: string; key: string; checks?: string; forbidden?: string };
export const osPlace = (id: OsPlaceId): OsPlace => OS_PLACES[id];
/** Where a value goes besides the password manager: nowhere, the asking agent's own Hermes settings, or one of the above. */
export type Place = { kind: "none" } | { kind: "agent"; env: string } | { kind: "os"; id: OsPlaceId };
export const isOsPlace = (id: string): id is OsPlaceId => Object.hasOwn(OS_PLACES, id);
/** The place as stored and sent: "", "agent" or "os:<id>". */
export const placeKey = (p: Place) => (p.kind === "none" ? "" : p.kind === "agent" ? "agent" : `os:${p.id}`);

export const NEVER_HERE = "Never put a bank password or your password manager's own password here.";
export const NO_FILER = "Not filed anywhere else: this OS has no password manager connected.";
export const PRIVATE_LINE = "Private · stays out of chat";
export const PM_REFUSED = "The password manager refused it. Nothing was saved.";
export const REPLACE_ONLY = "Replace it only works right after the password manager says the name is taken. Nothing was saved.";
export const FILE_ONLY_NO_FILER = "This only goes into the password manager, and this OS has none connected. Nothing was saved.";
export const FILER_GONE = "This may already be in the password manager, and this OS has none connected now. Nothing was loaded.";
export const UNDER_WAY = "A save is already under way. Wait for it to finish.";
export const takenSay = (name: string) => `Something is already saved as "${name}". Nothing was saved yet.`;
export const lockedSay = (name: string) => `Something is already saved as "${name}", and it can't be replaced from here. Save it under a new name. Nothing was saved yet.`;
export const frozenSay = (name: string) => `This may already be in the password manager as "${name}", so it keeps that name.`;
/** A hook that ran and couldn't say how it went (it failed, timed out or was killed): the item may be there. */
export const unknownSay = (name: string) =>
  `Couldn't confirm it was filed in the password manager. Look there for "${name}". Nothing was loaded. Press Try again to finish it under the same name.`;
/** A save that stopped half way (the OS restarted while it ran). */
export const interruptedSay = (name: string, filed: string) => filed === "no"
  ? "A save was interrupted before anything was filed. Try again."
  : `A save was interrupted. Couldn't confirm it was filed in the password manager. Look there for "${name}". Try again to finish it under the same name.`;
/** A save that stopped while it loaded the value (the OS restarted mid-write): the value may be there or not. */
export const loadStartedSay = (into: string) =>
  `A save was interrupted while loading it into ${into}. Couldn't confirm it was loaded. Try again to finish it under the same name.`;
/** What stands from an earlier try, for an answer that changed nothing this time (fix pass 2, B5). */
export const soFarSay = (filed: string) => filed === "yes" ? "Filed in the password manager. Not loaded yet."
  : filed === "unknown" ? "It may already be in the password manager. Not loaded yet." : "Nothing was saved yet.";
/** A reply that never came back (the connection dropped): the save may have happened in full, in part or not at all. */
export const lostSay = (name: string) =>
  `Couldn't confirm the save finished. Look for "${name}" before using it. Try again to finish it under the same name.`;
/** Filed, not loaded yet: the retry files it again under the same name (the hook updates its own item) and then loads. */
export const partSay = (name: string, into: string) => `Filed in the password manager as "${name}", but not loaded into ${into} yet. Try again to finish it.`;
export const refusedSay = (checks: string, before: boolean) => `${checks} refused this key. Nothing was ${before ? "changed this time" : "saved"}. Check the key and try again.`;
const where = (p: Place, agent: string) => (p.kind === "os" ? osPlace(p.id).label : `${agent}'s own settings`);
export const placeLabel = where;
/** A retry with other choices than the save it repeats (fix pass 2, B2): another place, agent or setting name. */
export function boundSay(p: Place, agent: string): string {
  const was = p.kind === "os" ? osPlace(p.id).label : p.kind === "agent" ? `${p.env} in ${agent}'s own settings` : "the password manager only";
  return `This save was started for ${was}. It may already be filed there. Finish it there, or press Not now and start again.`;
}

/** What the card says will happen, one line per step, before anything is saved. No setting names: the agent's own place
 *  is "Mira's own settings" (the agent is told the name it went under; the owner never needs it). */
export function whereLines(o: { place: Place; agent: string; filer: boolean }): string[] {
  const load: string[] = [];
  if (o.place.kind === "agent") load.push(`Loaded into ${o.agent}'s own settings.`);
  if (o.place.kind === "os") {
    const p = osPlace(o.place.id);
    load.push(`Loaded into ${p.label}.`);
    if (p.checks) load.push(`${p.checks} checks it first. A key ${p.checks} refuses isn't saved.`);
  }
  return o.filer ? ["Filed in the password manager.", ...load] : [...load, NO_FILER];
}
/** The warning line of its own: "Mira will be able to read this value." (the agent's own place), or null. */
export const readSay = (p: Place, agent: string) => (p.kind === "agent" ? `${agent} will be able to read this value.` : null);
/** For an OS place the agent never sees the value: "Mira never sees what you type." */
export const sealedSay = (p: Place, agent: string) => (p.kind === "os" ? `${agent} never sees what you type.` : null);
/** The warning before saving over a key that's set (fix pass 2, C1): "This replaces MADE_UP_API_KEY in Mira's own
 *  settings." for the agent's own place (its setting's own name), "This replaces the Square key this OS uses now." */
export function replaceSay(p: Place, agent: string): string {
  return p.kind === "os" ? `This replaces the ${osPlace(p.id).key} this OS uses now.` : p.kind === "agent" ? `This replaces ${p.env} in ${agent}'s own settings.` : "";
}
/** Why a value can't go where it's meant to (server/env-file.ts envLineProblem), in plain words. */
export function lineSay(p: Place, agent: string, problem: "line" | "char") {
  const into = p.kind === "none" ? "The password manager" : where(p, agent);
  return problem === "line" ? `${into} takes it on one line. Paste it without line breaks. Nothing was saved.`
    : `${into} can't hold one of the characters in it. Nothing was saved.`;
}
/** After saving: what was done, for the receipt row. */
export function doneSay(o: { name: string; place: Place; agent: string; filed: boolean; checked: boolean }): string {
  const out = [`Saved as "${o.name}".`];
  if (o.filed) out.push("Filed in the password manager.");
  if (o.place.kind !== "none") out.push(`Loaded into ${where(o.place, o.agent)}.`);
  if (o.place.kind === "os" && o.checked) out.push(`${osPlace(o.place.id).checks} accepted it.`);
  return out.join(" ");
}
/** The receipt row's label: "Secret saved · Mira told name only" (set in small caps on screen). */
/** `told: false`: saved from the /secret box with "Tell <Agent>" unticked (fix pass 2, J5). */
export const receiptLabel = (agent: string, kind: "saved" | "set aside", told = true) =>
  kind === "saved" ? (told ? `Secret saved · ${agent} told name only` : `Secret saved · ${agent} not told`) : `Secret set aside · ${agent} told`;
export const setAsideSay = (name: string, filed: string) =>
  `Set aside: "${name}". ${filed === "no" ? "Nothing was saved." : "Nothing was loaded; it may be in the password manager."}`;

// The /secret line itself (what counts as one, the words a box says when it holds one) lives in secret-line.ts, the one
// copy for every box and every server entry; passed on here so the card's own code and tests keep one import.
export { holdsSecretLine, ON_THE_BOX, SECRET_NOT_CHAT, secretCommand, secretLineCommand, SEND_WORDS } from "./secret-line.ts";
