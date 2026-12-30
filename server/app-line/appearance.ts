import { readFileSync } from "node:fs";
import { join } from "node:path";
import { config, hermesKey, ROOT } from "../config.ts";
import * as skin from "../skin.ts";
import * as layout from "../layout.ts";
import type { LineFiles } from "./files.ts";
import * as features from "../features.ts";
import * as speech from "../speech.ts";
import type { Agent, Theme } from "./protocol/messages.ts";
import { roster } from "./talks.ts";
import { redact } from "../redact.ts";
import { stockPortrait } from "./stock-portrait.ts";
import { closeupOf } from "../../src/lib/crew-closeup.ts";

const appTokens: Record<string, string> = {
  "bg-0": "app-bar", "bg-1": "surface-page", "bg-2": "surface-panel", "bg-3": "app-card", "bg-4": "app-selected",
  "line": "app-hairline", "line-2": "border", "text": "text", "text-2": "text-body", "text-3": "text-muted",
  "text-4": "app-faint", "signal": "accent", "alert": "danger",
};
function section(css: string, selector: RegExp) {
  const values: Record<string, string> = {};
  for (const match of css.matchAll(selector)) {
    for (const p of match[1].matchAll(/--([\w-]+)\s*:\s*([^;{}]+)\s*;?/g)) values[p[1]] = p[2].trim();
  }
  return values;
}
function resolveTokens(values: Record<string, string>) {
  function value(name: string, parents: Set<string>): string {
    if (parents.has(name)) return "";
    const next = new Set(parents).add(name);
    return (values[name] ?? "").replace(/var\(\s*--([\w-]+)(?:,\s*([^()]+))?\s*\)/g,
      (_, ref: string, fallback?: string) => value(ref, next) || fallback?.trim() || "");
  }
  return Object.fromEntries(Object.keys(values).map((name) => [name, value(name, new Set())]));
}
function colors(values: Record<string, string>) {
  return Object.fromEntries(Object.entries(appTokens).flatMap(([css, token]) => /^#[0-9a-f]{3,8}$/i.test(values[css] ?? "") ? [[token, values[css]]] : []));
}
const font = (value: string | undefined, fallback: string) => value?.split(",")[0].trim().replace(/^["']|["']$/g, "") || fallback;

export function theme(): Theme {
  const current = skin.skin;
  if (!current) return { mode: "auto", skin: null };
  let css = "";
  if (current.css) {
    try { css = readFileSync(join(current.dir, "skin.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, ""); }
    catch { /* The skin's remaining settings still apply. */ }
  }
  const shared = section(css, /:root\s*\{([^{}]*)\}/g);
  const dark = resolveTokens({ ...shared, ...section(css, /:root\[data-theme=["']?dark["']?\]\s*\{([^{}]*)\}/g) });
  const light = resolveTokens({ ...shared, ...section(css, /:root\[data-theme=["']?light["']?\]\s*\{([^{}]*)\}/g) });
  const radius = current.radius.md ?? dark["radius-md"] ?? "0";
  return {
    mode: current.defaultTheme === "dark" || current.defaultTheme === "light" ? current.defaultTheme : "auto",
    skin: { name: current.name, dark: colors(dark), light: colors(light),
      fonts: { display: font(dark.display, "Big Shoulders Display"), text: font(dark.ui, "Barlow"), mono: font(dark.mono, "IBM Plex Mono") },
      radius: /^(?:\d+(?:\.\d+)?px|0)$/.test(radius) ? Number.parseFloat(radius) : 0, caps: dark["label-case"] !== "none" },
  };
}

export function voicePerson(profile: string) {
  return `phone:${config.instance.owner}:${profile}`;
}

/** An agent's picture: the owner's own upload (the main agent), a skin's own portrait, or on the owner's OS the stock crew
 *  picture, which goes with its head-and-shoulders closeup (src/lib/crew-closeup.ts). */
function face(profile: string) {
  const agent = roster().find((row) => row.id === profile);
  if (!agent) return null;
  const id = agent.name.toLowerCase().replace(/[^a-z0-9-]+/g, "-");
  if (agent === roster()[0]) {
    const picture = layout.picture();
    if (picture) return { abs: picture, closeup: null };
  }
  const rel = skin.skin?.portraits[profile] ?? skin.skin?.portraits[id];
  if (rel) {
    const abs = skin.fileFor(rel)?.abs;
    return abs ? { abs, closeup: null } : null;
  }
  const bundled = config.instance.stock && stockPortrait(ROOT, id);
  return bundled ? { ...bundled, closeup: closeupOf(id) } : null;
}

export function portrait(profile: string) {
  return face(profile)?.abs ?? null;
}

/** The closeup the phone is sent in place of the whole stock crew picture (the same cut the OS draws), or null when the
 *  agent's picture is drawn as given (an owner upload, a skin's portrait, a picture with no closeup). */
export function portraitCloseup(profile: string) {
  const found = face(profile);
  return found?.closeup ? { ...found, closeup: found.closeup } : null;
}

export function agents(files: LineFiles, device: string): Agent[] {
  if (!features.on("crew")) return [];
  return roster().map((agent, i) => ({
    id: agent.id, name: redact(agent.name), role: redact(agent.role ?? ""), browsing: false, main: i === 0, avatar: features.on("files") ? files.reference({ portrait: agent.id }, device) : null,
    status: config.hermes.api && hermesKey(agent.id) ? "ready" : "away",
    voice: speech.speechOn() ? speech.pickOf(voicePerson(agent.id))?.voice ?? (config.speech.voice || null) : null,
  }));
}
