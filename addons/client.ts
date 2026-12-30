// The add-ons on this branch: sidebar entries, tab kinds, Help topics, demo samples (src/lib/addon.ts AddonClient).
// No React here: the server and the tests read it too. Main keeps this list EMPTY (addons/README.md).
import type { AddonClient } from "../src/lib/addon.ts";

export const ADDON_CLIENTS = [
] as const satisfies readonly AddonClient[];
