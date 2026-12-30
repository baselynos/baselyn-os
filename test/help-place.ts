// Where Help says an area's button is (lib/help.ts HelpCtx.place), for the browser tests: worked out from the page's bar
// and switches with the sidebar's own groups (src/lib/nav-groups.ts), the way views/help.tsx does it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ADDON_CLIENTS } from "../addons/client.ts";
import type { AddonClient } from "../src/lib/addon.ts";
import type { HelpCtx, HelpFormat } from "../src/lib/help.ts";
import type { FeatureKey } from "../src/lib/instance-defs.ts";
import { NAV_GROUPS } from "../src/lib/nav-groups.ts";
import { spaceDef, spaceForView, viewInSpace } from "../src/lib/spaces.ts";

const STORE = readFileSync(join(import.meta.dirname, "../src/lib/store.tsx"), "utf8");
const NEEDS = Object.fromEntries([...STORE.match(/const VIEW_FEATURE[^=]*= \{([^}]+)\}/)![1].matchAll(/(\w+): "(\w+)"/g)].map((m) => [m[1], m[2]])) as Record<string, FeatureKey>;
const LABEL = Object.fromEntries([...STORE.matchAll(/\{ id: "(\w+)", label: "([^"]+)"/g)].map((m) => [m[1], m[2]])) as Record<string, string>;
for (const c of ADDON_CLIENTS as readonly AddonClient[]) for (const v of c.views ?? []) { LABEL[v.id] = v.label; if (v.feature) NEEDS[v.id] = v.feature as FeatureKey; }
// what a phone keeps behind More
const LOW = new Set<string>([...STORE.match(/const BOTTOM[^=]*= \[(.*)\];/)![1].matchAll(/id: "(\w+)"/g)].map((m) => m[1]));
for (const c of ADDON_CLIENTS as readonly AddonClient[]) for (const v of c.views ?? []) if (v.place === "bottom") LOW.add(v.id);

export function placeOf(format: HelpFormat, bar: Set<string>, has: (k: FeatureKey) => boolean): HelpCtx["place"] {
  const on = (v: string) => !!LABEL[v] && (!NEEDS[v] || has(NEEDS[v])) && (!has("spaces" as FeatureKey) || viewInSpace(v, "work"));
  return (v) => {
    // an area that lives in another space (an add-on's in Family): the space picker first; a fresh load is in Work
    if (has("spaces" as FeatureKey) && !viewInSpace(v, "work")) {
      const to = spaceForView(v, "work");
      return { at: "space", from: spaceDef("work").name, to: spaceDef(to).name, then: format === "phone" && LOW.has(v) ? "more" : "bar" };
    }
    const g = NAV_GROUPS.find((x) => x.views.includes(v));
    if (g?.id === "more") return { at: "more" };
    const shared = (g?.views.filter(on).length ?? 0) > 1, button = shared ? g!.label : LABEL[v];
    return { at: format === "phone" && !bar.has(button) ? "more" : "bar", group: shared ? g!.label : undefined };
  };
}
