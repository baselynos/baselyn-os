// Whose OS this is, which areas are on and which skin it wears, as the server wrote them into the page before any
// script ran (server/instance.ts → window.__BWOS_INSTANCE__). Nothing there = a plain OS with everything on, which is
// also what the tests and a bare `vite` without the server get (DEFAULT_INSTANCE: nobody's names, not the owner's). No React and no DOM at import, so demo-api can use it.
// The names and the skin are fixed for the page's life; the feature switches can change under it (Settings →
// Features, another tab, another device): has() always answers for now, and subscribeFeatures() says when it changed.
import {
  DEFAULT_INSTANCE, effective, FEATURE_REGISTRY, isStock, present, resolveFeatures,
  type FeatureKey, type Features, type FeaturesState, type Instance, type InstancePayload, type Me, type SkinInfo,
} from "./instance-defs.ts";
import { setSpaceViews } from "./spaces.ts";

const given: Partial<InstancePayload> = (typeof window !== "undefined" && (window as any).__BWOS_INSTANCE__) || {};
// Settings → Spaces as the server had it when the page loaded (lib/spaces.ts; Settings sends changes back with setSpaceViews)
setSpaceViews(given.spaces ?? null);
const str = (v: unknown, d: string) => (typeof v === "string" && v ? v : d);
const gi: Partial<Instance> = given.instance ?? {};

export const INSTANCE: Instance = {
  product: str(gi.product, DEFAULT_INSTANCE.product), owner: str(gi.owner, DEFAULT_INSTANCE.owner), brand: str(gi.brand, DEFAULT_INSTANCE.brand),
  short: str(gi.short, DEFAULT_INSTANCE.short), agent: str(gi.agent, DEFAULT_INSTANCE.agent), agentProfile: str(gi.agentProfile, DEFAULT_INSTANCE.agentProfile),
  agentId: str(gi.agentId, DEFAULT_INSTANCE.agentId), pronoun: gi.pronoun === "he" || gi.pronoun === "she" || gi.pronoun === "they" ? gi.pronoun : DEFAULT_INSTANCE.pronoun,
  profiles: Array.isArray(gi.profiles) ? gi.profiles.filter((p) => p && typeof p.id === "string" && typeof p.name === "string") : DEFAULT_INSTANCE.profiles,
  nav: Array.isArray(gi.nav) ? gi.nav.filter((v) => typeof v === "string") : [],
  ...(gi.navSort === "alphabetical" || gi.navSort === "custom" ? { navSort: gi.navSort } : {}),
  stock: gi.stock === true,
};
/** "Mira, Apollo and Jade": the crew by name, for sentences about all of them. */
export const CREW_NAMES = INSTANCE.profiles.length ? INSTANCE.profiles.map((p) => p.name).join(", ").replace(/, ([^,]*)$/, " and $1") : "your agents";
export const SKIN: SkinInfo | null = given.skin && typeof given.skin === "object" ? given.skin : null;

export const PRODUCT = INSTANCE.stock && INSTANCE.product === "Bruce Works OS" ? "Baselyn OS" : INSTANCE.product, OWNER = INSTANCE.owner, BRAND = INSTANCE.brand;
/** Who's signed in (server/people.ts): on a team space a person, owner or viewer; anywhere else, the owner. */
export const ME: Me = {
  name: str(given.me?.name, "owner"), role: given.me?.role === "viewer" || given.me?.role === "caller" || given.me?.role === "family" ? given.me.role : "owner",
  team: given.me?.team === true, ...(Array.isArray(given.me?.shared) ? { shared: given.me.shared.filter((a) => a === "finance") } : {}),
};
/** A view-only sign-in: it sees and never changes anything. The server refuses every write either way. */
export const VIEW_ONLY = ME.role === "viewer";
/** A caller's sign-in (Robin): their own screen only, today's calls, my leads and learn (src/views/portal.tsx). */
export const CALLER = ME.role === "caller";
/** A family sign-in (Kira, on the owner's own OS): the Family month and the family agent's ideas, Accept or Pass, and
 *  nothing else (src/views/family-screen.tsx). */
export const FAMILY = ME.role === "family";
/** This OS's Family is a copy of another OS's (Kira OS keeping the owner's; config family.replica): the owner here answers
 *  as the family member that OS sends it to, with that sign-in's controls only (src/views/family.tsx). */
export const FAMILY_COPY = given.familyCopy === true;
/** Finance shared with this family sign-in, to look at only (config family.signin.finance "view"). */
export const FAMILY_FINANCE = FAMILY && !!ME.shared?.includes("finance");
/** The layout template (server/layout.ts). Fixed for the page's life. */
export const LAYOUT_ID = str(given.layout, "standard");
/** The machine Studio's songs and free clips are made on, by its name (config studio.gpuName): "Helios" on the owner's OS,
 *  "the GPU server" anywhere else. Demo mode never names it (gpuShown). */
export const GPU = str(given.gpu, "the GPU server");
/** The same, as shown right now: in demo mode, never a machine's own name. */
export const gpuShown = (demo: boolean) => (demo ? "the GPU server" : GPU);
/** The owner's picture of their agent, by version ("" = the built-in picture). */
export const AGENT_PICTURE = str(given.agentPicture, "");
/** "Robin": the signed-in person's name, for the screen. */
export const ME_NAME = ME.name.charAt(0).toUpperCase() + ME.name.slice(1);
/** The agent the OS means by "your agent" (the first Hermes profile): "Mira", or "your agent" on a host with none. */
export const AGENT = INSTANCE.agent;
/** The same at the start of a sentence. */
export const Agent = AGENT.charAt(0).toUpperCase() + AGENT.slice(1);
/** The owner's own OS (config instance.stock): his wording stays word for word (a few lines talk about his VM, his crew, his channel). */
export const STOCK = isStock(INSTANCE);
/** The owner's line on his OS, the plain one anywhere else. */
export const stock = <T,>(his: T, plain: T): T => (STOCK ? his : plain);
/** The Hermes profile → the id the roster knows that agent by ("default" is Mira on the owner's host). */
export const agentId = (profile: string) => (profile === "default" ? INSTANCE.agentId : profile);
/** The name under the home-screen icon and in the share sheet ("Baselyn" on the owner's). */
export const APP_NAME = stock("Baselyn", PRODUCT);
/** Where files the owner drops land: Library → Inbox/<Owner>. */
export const OWNER_INBOX = `Inbox/${OWNER}`;

// ── feature switches ─────────────────────────────────────
/** Areas this host has nothing behind (no approvals plugin, one agent): off, and not offered. */
export const ABSENT: FeatureKey[] = Array.isArray(given.absent) ? given.absent.filter((k) => FEATURE_REGISTRY.some((f) => f.id === k)) : [];
/** One agent on this OS (a crew of one): the OS talks about it by name instead of a fleet. */
export const SOLO = INSTANCE.profiles.length === 1;
let features: Features = present(resolveFeatures(given.features), ABSENT);
let rev = 0;
const subs = new Set<() => void>();

/** Is this area on right now? Call it while rendering (or in an effect that depends on useFeatureRev()). */
export const has = (k: FeatureKey) => features[k];
export const getFeatures = () => features;
export const featureRev = () => rev;
export function subscribeFeatures(f: () => void) { subs.add(f); return () => { subs.delete(f); }; }
/** The server's word on what's on (or, in demo mode, the sample state): everything that asked has() is told. */
export function setFeatures(next: Features) {
  next = present(next, ABSENT);
  if (FEATURE_REGISTRY.every((f) => features[f.id] === !!next[f.id])) return;
  features = Object.fromEntries(FEATURE_REGISTRY.map((f) => [f.id, !!next[f.id]])) as Features;
  rev++;
  subs.forEach((f) => f());
}

// Demo mode: Settings → Features shows the switches as they are and flips them on screen only. Nothing is sent, and
// turning demo mode off puts the real ones back (lib/features-sync).
let demoSettings: Features | null = null;
const allOn = Object.fromEntries(FEATURE_REGISTRY.map((f) => [f.id, true])) as Features;
export function demoFeatures(change?: Partial<Features>): FeaturesState {
  demoSettings = { ...(demoSettings ?? features), ...(change ?? {}) };
  if (change) setFeatures(effective(demoSettings));
  return { features: present(effective(demoSettings), ABSENT), settings: demoSettings, defaults: allOn, locked: [], absent: ABSENT, registry: FEATURE_REGISTRY };
}
export const endDemoFeatures = () => { demoSettings = null; };
