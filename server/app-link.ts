// The links this OS hands to its agents, and the sign-in page's way into the phone app (src/lib/app-link.ts says how both
// work). "App Links" comes on by itself when the owner is online for Messages and a paired phone's app opens the links
// (server/online.ts). Until then, or switched off, a link keeps this OS's own address.
import { ADDON_CLIENTS } from "../addons/client.ts";
import type { AddonClient } from "../src/lib/addon.ts";
import { carried, CORE_LINKS, inApp } from "../src/lib/app-link.ts";
import { config } from "./config.ts";
import * as features from "./features.ts";
import "./online.ts"; // what App Links goes by until the owner says

const PLACES = [...CORE_LINKS, ...(ADDON_CLIENTS as readonly AddonClient[]).flatMap((c) => c.links ?? [])];

// An OS with no web name (the install command's, one opened at an IP) gives links with no address ("/?project=…"), which
// nothing outside it can open. Carried, one needs an address of the shape the app reads. The phone doesn't go by it (it
// asks the OS it is paired with); a computer does, so it's one this OS answers at.
const HERE = `http://${config.allowedHosts.find((h) => /^[a-z0-9.-]+(:\d{1,5})?$/i.test(h)) ?? `127.0.0.1:${config.port}`}`;

/** A link to this OS, as an agent is given it to pass on. */
export const agentLink = (url: string) => (features.on("appLinks") ? carried(url.startsWith("/?") ? HERE + url : url) : url);

/** The app's address for what a signed-out phone asked for ("/?crew=approvals"), or null. */
export const appFor = (asked: string | null) => (asked && features.on("appLine") ? inApp(new URLSearchParams(asked.slice(2)), PLACES) : null);
