import type { AddonManifest } from "../src/lib/addon.ts";

export type SyncAddonsResult = {
  manifests: AddonManifest[];
  manifestIds: string[];
  changed: string[];
};

export type PlanAddonsResult = {
  manifests: AddonManifest[];
  /** each list's name ("defs.ts", "client.ts", "ui.ts", "server.ts") to the text it should hold */
  files: Record<string, string>;
};

export const ADDON_LIST_FILES: readonly string[];
export function readAddonManifest(addonsDir: string, folder: string): AddonManifest | null;
/** strict: a hand-wired entry whose file is missing throws (an Error with `orphan`: its folder) instead of being dropped.
 *  Always: a list line this script doesn't know throws (an Error with `unsupported`: the list's name), and so does
 *  addons/ or a list that's a link (an Error with `linked`). */
export function planAddons(rootDir: string, options?: { baseTexts?: Record<string, string>; strict?: boolean }): PlanAddonsResult;
export function syncAddons(rootDir: string, options?: { check?: boolean; strict?: boolean }): SyncAddonsResult;
