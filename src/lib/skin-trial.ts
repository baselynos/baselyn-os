// A trial lives in the shell of this window, so you can leave the Market to see the rest of your OS in it.
// Only the values checked by plainSkinPreview reach here. Never change the saved preferences.
import { createContext } from "react";

export type Trial = { id: string; name: string; theme: "light" | "dark" | "system"; dark: Record<string, string>; light: Record<string, string> };
export const SkinTrial = createContext<{ trial: Trial | null; wear: (look: Trial | null) => void }>({ trial: null, wear: () => {} });

export function applyTrial(colors: Record<string, string>) {
  const style = document.documentElement.style;
  // the skin you have on comes off while you try another, or what only it says would show through
  const own = [...document.querySelectorAll<HTMLLinkElement | HTMLStyleElement>("#bwos-skin, #bwos-skin-vars")].filter((el) => !el.disabled);
  for (const el of own) el.disabled = true;
  const previous = new Map<string, string>();
  for (const [token, value] of Object.entries(colors)) {
    const name = `--${token}`;
    previous.set(name, style.getPropertyValue(name));
    style.setProperty(name, value);
  }
  return () => {
    for (const [name, value] of previous) style.setProperty(name, value);
    for (const el of own) el.disabled = false;
  };
}
