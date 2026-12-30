// The screens' side of the add-on lists that are hooks or wrappers (src/lib/addon-ui.ts): what waits on the owner, the
// palette's entries, and the providers an add-on keeps its data in. Each add-on's hook runs on every render, in the
// lists' fixed order, so React's rules of hooks hold.
import type { ReactNode } from "react";
import type { Need, PaletteItem } from "./addon-ui";
import { ADDON_UIS } from "../../addons/ui";

const NEEDS = ADDON_UIS.flatMap((u) => (u.needs ? [u.needs] : []));
const PALETTE = ADDON_UIS.flatMap((u) => (u.palette ? [u.palette] : []));
const PROVIDERS = ADDON_UIS.flatMap((u) => (u.Provider ? [u.Provider] : []));

/** Everything the add-ons have waiting on the owner. */
export const useAddonNeeds = (): Need[] => NEEDS.flatMap((n) => n.use());
/** What's wrong with what an add-on polls (the first that says), for Command's "link degraded" banner. */
const ERRORS = NEEDS.flatMap((n) => (n.useError ? [n.useError] : []));
export const useAddonError = (): string | null => ERRORS.map((u) => u()).find(Boolean) ?? null;
/** The add-ons' palette entries. */
export const useAddonPalette = (): PaletteItem[] => PALETTE.flatMap((p) => p.use());
/** Where the add-ons keep what they poll: around the shell. */
export function AddonProviders({ children }: { children: ReactNode }) {
  return <>{PROVIDERS.reduceRight<ReactNode>((inner, P) => <P>{inner}</P>, children)}</>;
}
/** The first add-on link to everything waiting that's on now, for Command's Needs you and the status bar. */
export const needsAll = () => NEEDS.map((n) => n.all).find((a) => a?.on()) ?? null;
/** What Command says when nothing waits (an add-on's words, else the core's). */
export const needsClear = () => NEEDS.map((n) => n.clear?.()).find(Boolean) ?? null;
/** The words the palette's placeholder names the add-ons' entries by. */
export const paletteWords = () => PALETTE.flatMap((p) => { const w = p.word?.(); return w ? [w] : []; });
