// Feature switches, live. The registry (src/lib/instance-defs.ts) says what can be switched; config `features` is this
// install's defaults; data/features.json holds what the owner changed in Settings → Features. A key in config
// `featuresLocked` stays at its config value and can't be changed from the UI. Everything that depends on a switch asks
// on() at the moment it matters (a request, a loop's tick), so a change takes hold at once, without a restart.
// Turning an area off never touches its data.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config, DATA, expand } from "./config.ts";
import * as timers from "./timers.ts";
import { desktopAgentKeys } from "./desktop-line-keys.ts";
import {
  ABSENT_WHY, cleanChoices, effective, FEATURE_KEYS, FEATURE_OFF, FEATURE_REGISTRY, featureOff, featureSettings, isStock, isFeatureKey, present,
  type FeatureChoices, type FeatureKey, type Features, type FeaturesState,
} from "../src/lib/instance-defs.ts";
import type { AddonDef } from "../src/lib/addon.ts";
import { ADDON_DEFS } from "../addons/defs.ts";
import { secret } from "./child-env.ts";
import { withDataWrite } from "./data-change.ts";
import { python3 } from "./python3.ts";

const FILE = join(DATA, "features.json");
const fail = (code: number, message: string) => Object.assign(new Error(message), { code });
const locked = FEATURE_REGISTRY.filter((f) => f.locked || config.featuresLocked.includes(f.id)).map((f) => f.id);
const defaults = featureSettings(config.featureDefaults);

function load(): FeatureChoices {
  if (!existsSync(FILE)) return {};
  try { return cleanChoices(JSON.parse(readFileSync(FILE, "utf8"))); }
  catch (e: any) { console.error(`bwos: data/features.json couldn't be read (${e.message}) — using the config's feature defaults`); return {}; }
}
let saved = load();

// What this host has nothing behind, whatever the switches say: another person's OS with
// a single agent (Rooms), no Secure Intake portal (Intake) or no class signup
// service (Class signups) or no song service (Songs). Those areas stay off and Settings doesn't offer them. The owner's own OS has all three, so
// nothing is ever absent there, except Family, which needs a Family calendar in the config on every OS (family.calendar,
// or family.replica: a copy of another OS's Family, kept in step by that OS),
// and Google images, which need the Antigravity CLI set up (studio.google).
// The Government bid board is the owner's: another person's OS has it only with a gov block in its config. So are Leads (leads).
function absentHere(): FeatureKey[] {
  // Family needs a Family calendar on every OS; Spaces (Work, Family, School) are laid out for the owner's own, and anyone
  // else's opts in with config "spaces": true
  const tail: FeatureKey[] = config.family.calendar || config.family.replica ? [] : ["family"];
  // Studio's Google engine needs the Antigravity CLI set up on every OS too (studio.google)
  if (!config.studio.google) tail.push("googleImages");
  // Family → Kitchen is on only where the config says so (family.kitchen) and Family has its own calendar, or on a
  // family copy (family.replica), where it shows once the owner's OS has sent a kitchen (server/kitchen-copy.ts)
  if (!config.family.kitchen && !config.family.replica) tail.push("kitchen");
  if (!desktopAgentKeys.length) tail.push("desktopLine");
  // chat autocomplete needs a completion model in the config on every OS (crew.complete), and a sign-in: on an OS that
  // asks nobody to sign in (a loopback-only install with no BWOS_TOKEN or BWOS_USERS), any process on the machine would
  // be "the owner", and could send drafts to the model or spend the fallback's quota (server/chat-complete.ts)
  if (!config.crew.complete || !(config.auth.token || config.users.size > 0)) tail.push("chatComplete");
  // Messages needs a sign-in too: with nobody asked to sign in, any program on this machine would be the owner, and could
  // read and send the owner's messages and open their locked notes (server/messages.ts)
  if (!(config.auth.token || config.users.size > 0)) tail.push("messages");
  // a project's Security Check runs on Python 3 (server/security-check.ts)
  if (!python3()) tail.push("securityCheck");
  if (isStock(config.instance)) return tail;
  if (!config.spaces) tail.push("spaces");
  const out: FeatureKey[] = [];
  // Rooms needs two members or more: the Hermes agents, plus Claude and Codex where they're installed, plus each AI the
  // owner connected in Settings → Connect an AI (Robin's agent and Claude make a room: seats.members(), set by
  // server/index.ts), each one counted once (an agent whose profile id is "claude" and Claude installed are one member,
  // as the roster shows them). An OS that already has rooms keeps them, readable and stoppable, whatever the count drops
  // to (seats.keep: removing the last connected AI mustn't strand a room that's working).
  const members = new Set([...config.hermes.profiles.filter((p) => !config.fleet.hide.includes(p.id.toLowerCase())).map((p) => p.id), ...seats.members()]);
  if (members.size < 2 && !seats.keep()) out.push("rooms");
  if (!config.studio.songsUrl && !process.env.BWOS_SONGS_URL) out.push("songs");
  // Video needs ComfyUI on Helios, the xAI sign-in through Hermes (studio.video.xai) or a Higgsfield key
  if (!config.studio.video?.comfyUrl && !config.studio.video?.xai && !process.env.BWOS_COMFY_URL && !secret("HIGGSFIELD_KEY") && !(secret("HIGGSFIELD_KEY_ID") && secret("HIGGSFIELD_KEY_SECRET"))) out.push("video");
  return [...out, ...tail];
}
// an add-on says itself which of its switches have nothing behind them here (src/lib/addon.ts AbsentCtx: whether this is
// the owner's own OS, which has its own areas without a config block, and the config)
const addonAbsent = (): FeatureKey[] => (ADDON_DEFS as readonly AddonDef[]).flatMap((a) => (a.absent?.({ stock: isStock(config.instance), config, exists: existsSync, expand }) ?? []) as FeatureKey[]);
// Room members beyond the Hermes agents (server/index.ts gives them once the modules it needs are loaded: the CLIs
// installed here and the connected AIs, by their member ids), and whether rooms already exist. Until then none, and a
// recount() follows at once.
type Seats = { members: () => string[]; keep: () => boolean };
let seats: Seats = { members: () => [], keep: () => false };
let absent = [...absentHere(), ...addonAbsent()];
// A switch that decides for itself until the owner (or the config) says: App Links comes on when the owner goes online for
// Messages (server/online.ts). The owner's own choice always wins, on or off, and is kept even where it's the default.
const follows = new Map<FeatureKey, () => boolean>();
const undecided = (k: FeatureKey, choices: FeatureChoices) => follows.has(k) && !(k in choices) && !(k in config.featureDefaults) && !locked.includes(k);
function settingsOf(choices: FeatureChoices): Features {
  const s = featureSettings(config.featureDefaults, choices, locked);
  for (const [k, wanted] of follows) if (undecided(k, choices)) s[k] = wanted();
  return s;
}
export function follow(k: FeatureKey, wanted: () => boolean) { follows.set(k, wanted); recount(); }
/** Is this switch deciding for itself right now (nobody has set it)? */
export const byItself = (k: FeatureKey) => undecided(k, saved);
/** Who settled this switch: the config (or a lock), the owner in Settings, nobody (`itself`, or where it starts). */
export const setBy = (k: FeatureKey): "config" | "owner" | "itself" | "default" =>
  locked.includes(k) ? "config" : k in saved ? "owner" : k in config.featureDefaults ? "config" : follows.has(k) ? "itself" : "default";
let now = present(effective(settingsOf(saved)), absent);

/** What's absent, worked out again: after a connected AI is added or removed (server/connectors.ts onChange) or a room
 *  archived, and once at start with `next`: the room members beyond the Hermes agents (their ids) and whether rooms
 *  already exist. Only Rooms can change this way; nothing's data is touched, and a page shows the change on its next
 *  load. */
export function recount(next?: Seats) {
  if (next) seats = next;
  absent = [...absentHere(), ...addonAbsent()];
  now = present(effective(settingsOf(saved)), absent);
  changed();
}

// Told every time what's on may have changed (Settings → Features, a recount): what's running for an area that just went
// off stops at once (server/chat-complete.ts stops every request on its way to a model).
const listeners = new Set<() => void>();
export function onChange(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; }
function changed() { for (const fn of listeners) { try { fn(); } catch (e: any) { console.error(`bwos: a feature switch listener failed: ${e?.message ?? e}`); } } }

/** Is this area on right now? */
export const on = (k: FeatureKey) => now[k];
/** What's on right now (a fresh copy). */
export const all = (): Features => ({ ...now });
/** The areas this host has nothing behind (they're off and not offered). */
export const absentAreas = (): FeatureKey[] => [...absent];
/** The switched-off area a request path belongs to, or null. */
export const off = (pathname: string) => featureOff(pathname, now);
export { FEATURE_OFF };

export function state(): FeaturesState {
  return { features: all(), settings: settingsOf(saved), byItself: FEATURE_KEYS.filter(byItself), defaults, locked, absent: [...absent], registry: FEATURE_REGISTRY };
}

/** What set(input) would keep, without keeping it: the next choices and data/features.json's text, changed from `base`
 *  (what's saved; set() and a catalog template pass what's on disk, read inside the change lock). Refuses what set()
 *  refuses. (A catalog template switches the file in with its add-ons, server/catalog.ts.) */
export function planSet(input: unknown, base: FeatureChoices = saved): { next: FeatureChoices; text: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw fail(400, "send the switches to change: { \"finance\": false }");
  const entries = Object.entries(input as Record<string, unknown>);
  if (!entries.length) throw fail(400, "nothing to change");
  const next = { ...base };
  for (const [k, v] of entries) {
    if (!isFeatureKey(k)) throw fail(400, `"${k}" isn't a feature`);
    if (typeof v !== "boolean") throw fail(400, `${k} must be true or false`);
    if (locked.includes(k)) throw fail(409, `${FEATURE_REGISTRY.find((f) => f.id === k)!.label} is locked on this OS. It can be changed in the server settings.`);
    if (absent.includes(k) && v) throw fail(409, `${FEATURE_REGISTRY.find((f) => f.id === k)!.label} isn't on this OS: ${ABSENT_WHY[k] ?? "nothing here runs it"}`);
    if (v === defaults[k] && !follows.has(k)) delete next[k]; else next[k] = v;
  }
  return { next, text: JSON.stringify(Object.fromEntries(FEATURE_KEYS.filter((k) => k in next).map((k) => [k, next[k]])), null, 2) + "\n" };
}

/** data/features.json, where set() keeps the owner's switches. */
export const choicesFile = () => FILE;

/** The owner's switches as data/features.json has them right now (read again, nothing kept): what a change made
 *  inside the change lock starts from, so a save made outside this process is never written over. */
export const onDisk = (): FeatureChoices => load();

/** data/features.json read again, writing nothing: after a Catalog template switched it in (or put it back), so the
 *  running OS has what's on disk. */
export function reload(): FeaturesState {
  saved = load();
  now = present(effective(settingsOf(saved)), absent);
  timers.wake();
  changed();
  return state();
}

/** What would really be on with `next` as the saved choices (nothing is changed): a parent switched on brings back
 *  every area under it that was left on. */
export function wouldBe(next: FeatureChoices): Features {
  return present(effective(settingsOf(next)), absent);
}

/** Settings → Features: { "<key>": true | false, … }. Only what differs from this install's defaults is kept. Saved
 *  only with the change lock held and no Catalog change pending (server/data-change.ts: a 409 otherwise), changed from
 *  what's on disk then (read again inside the lock: a save made outside this process stays), written whole to a file
 *  only this call made and renamed into place. */
export function set(input: unknown): FeaturesState {
  planSet(input); // what it refuses, it refuses first
  saved = withDataWrite(() => {
    const { next, text } = planSet(input, load());
    mkdirSync(DATA, { recursive: true, mode: 0o700 }); // private when it's made here (see catalog-boot.ts makeDataFolder)
    const tmp = `${FILE}.${process.pid}-${randomUUID().slice(0, 8)}.tmp`;
    writeFileSync(tmp, text, { mode: 0o600, flag: "wx" });
    renameSync(tmp, FILE);
    return next;
  });
  now = present(effective(settingsOf(saved)), absent);
  timers.wake(); // a loop whose area just came on runs now; one whose area went off stops at its next tick
  changed();
  return state();
}
