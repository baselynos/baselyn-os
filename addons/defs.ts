// The add-ons on this branch: switches, the routes behind each, why one is absent (src/lib/addon.ts AddonDef).
// Main keeps this list EMPTY. A branch that carries add-ons adds one import and one entry per add-on, and nothing else
// in main's files, so main's updates merge into it cleanly (addons/README.md).
import type { AddonDef } from "../src/lib/addon.ts";

export const ADDON_DEFS = [
] as const satisfies readonly AddonDef[];
