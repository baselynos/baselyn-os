// The links this OS hands to its agents, and the sign-in page's way into the phone app (src/lib/app-link.ts says how both
// work). "App Links" is off until the owner turns it on: an app from before it doesn't know the links, and would send them
// to the browser.
import { ADDON_CLIENTS } from "../addons/client.ts";
import type { AddonClient } from "../src/lib/addon.ts";
import { carried, inApp } from "../src/lib/app-link.ts";
import * as features from "./features.ts";

const PLACES = (ADDON_CLIENTS as readonly AddonClient[]).flatMap((c) => c.links ?? []);

/** A link to this OS, as an agent is given it to pass on. */
export const agentLink = (url: string) => (features.on("appLinks") ? carried(url) : url);

/** The app's address for what a signed-out phone asked for ("/?crew=approvals"), or null. */
export const appFor = (asked: string | null) => (asked && features.on("appLine") ? inApp(new URLSearchParams(asked.slice(2)), PLACES) : null);
