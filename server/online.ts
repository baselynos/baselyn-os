// What of this OS goes through baselynos.app, Baselyn's own website, and what the site is sent. One place, read by App
// Links (on or off by itself), by Message Privacy (what going online means), and by the agents (health `online`, docs/
// ONLINE.md), so an owner who asks "is this private?" gets the same true answer everywhere.
//
// One yes covers both:
// the screen an owner goes online from says App Links comes too, and the save that carries that yes is kept with the
// mailbox it was given for (messages.ts, `siteYes`). Going Local takes it back. An owner who was online before any screen
// said so hasn't said it: their links stay as they are until they save Message Privacy again, or switch App Links on.
// Nothing here asks the site anything: messages.ts says where the owner stands.
import { join } from "node:path";
import { CARRIER } from "../src/lib/app-link.ts";
import { config, DATA } from "./config.ts";
import * as features from "./features.ts";
import { source } from "./help-pack.ts";
import { readJson, writePrivate } from "./private-json.ts";

export const SITE = new URL(CARRIER).hostname;
/** Is this address the site's own, or under its name (messages.baselynos.app)? A mailbox somebody else runs is not. */
export const onSite = (address: string | null | undefined) => {
  const h = address ? URL.parse(address)?.hostname : undefined;
  return h === SITE || !!h?.endsWith("." + SITE);
};
/** The mailbox this OS is set up for, by the name the world knows it by. An OS that reaches it some other way (a tunnel, or
 *  the same computer) says that name in BWOS_MESSAGES_RELAY_NAME; nothing is ever sent to it there. */
export const mailboxName = () => (process.env.BWOS_MESSAGES_RELAY ? process.env.BWOS_MESSAGES_RELAY_NAME || process.env.BWOS_MESSAGES_RELAY : null);

// ── where the owner stands with Messages ───────────────
/** Online: which mailbox, whether the owner said yes to App Links with it, and whether it answered lately. Null: Local.
 *  Undefined: not known (Messages is off, still starting, or can't read its own file). */
export type Mailbox = { name: string | null; yes: boolean; answering: () => boolean } | null | undefined;
let mailbox: Mailbox;
export function setMailbox(next: Mailbox) {
  const same = mailbox?.name === next?.name && !!mailbox?.yes === !!next?.yes;
  mailbox = next;
  if (!same) features.recount();
}

// ── which paired phones open the links ──────────────────
// An app from before Build 67 sends the links to the browser, so it takes one phone that can open them. What the app says
// it can show at boot tells: "computer-chat" first came in the same build the links did, and no older one says it.
const FILE = join(DATA, "app-line", "link-phones.json");
const OPENS = "computer-chat";
let phones: string[] | null = null;
function linkPhones(): string[] {
  if (phones) return phones;
  try { const v = readJson<unknown>(FILE, []); phones = Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(0, 40) : []; }
  catch { phones = []; } // it's only what phones said: they say it again the next time they connect
  return phones;
}
function keep(next: string[]) {
  phones = next;
  try { writePrivate(FILE, next); } catch (e: any) { console.error(`bwos: which phones open links couldn't be saved (${e?.message ?? e})`); }
  features.recount();
}
/** The phones known to open the links, to compare with a fresh list of what's paired (app-line/index.ts). */
export const knownPhones = (): readonly string[] => [...linkPhones()];
/** A phone connected: does its app open the links? */
export function phoneSays(device: string, platform: string, can: ReadonlySet<string>) {
  const has = linkPhones().includes(device), opens = platform !== "mac" && can.has(OPENS);
  if (has !== opens) keep(opens ? [...linkPhones(), device].slice(-40) : linkPhones().filter((id) => id !== device));
}
export function phoneGone(device: string) { if (linkPhones().includes(device)) keep(linkPhones().filter((id) => id !== device)); }

features.follow("appLinks", () => !!mailbox?.yes && onSite(mailbox.name) && linkPhones().length > 0);

/** The mailbox whose yes brings App Links too, or null where going online doesn't bring it. The screen that says so sends
 *  this name back with its save: a screen left open over a change of mailbox can't say yes to the new one. */
export const bringsLinks = (): string | null => { const name = mailboxName(); return onSite(name) && features.byItself("appLinks") ? name : null; };

// ── what agents are told ────────────────────────────────
export type OnlinePart = { id: "messages" | "links" | "howto"; name: string; on: boolean; why: string; siteSees: string; siteNeverSees: string; ownerChanges: string };
export type OnlineReport = {
  site: string;
  /** Messages to other owners: through this site, through another mailbox, Local, switched off, or not known yet. */
  messages: "online" | "elsewhere" | "local" | "off" | "unknown";
  /** The mailbox answered in the last minute. False while it's online and can't be reached; null when it isn't asked. */
  answering: boolean | null;
  say: string; parts: OnlinePart[];
};

const LINKS_BY_ITSELF: Record<OnlineReport["messages"], string> = {
  off: "Messages is switched off, so links keep the plain address.",
  unknown: "Messages hasn't said where the owner stands yet, so links keep the plain address.",
  local: "The owner isn't online for Messages, so links keep the plain address.",
  elsewhere: "The owner's Messages go through another mailbox, and that isn't a yes to this site. Links keep the plain address.",
  online: "The owner went online before App Links came with it. It comes on when they save Message Privacy once more.",
};
function whyLinks(stand: OnlineReport["messages"], on: boolean): string {
  const by = features.setBy("appLinks"), alone = " They can switch it on alone in Settings.";
  if (!features.on("appLine")) return "Phones is switched off, and App Links needs it.";
  if (by === "config") return on ? "This OS's config has it on." : "This OS's config keeps it off.";
  if (by === "owner") return on ? "The owner switched it on." : "The owner switched it off. It stays off.";
  if (on) return "It came on by itself: the owner said yes to it with Messages, and a paired phone opens the links.";
  if (stand === "online" && mailbox?.yes) return "No paired phone has a Baselyn app that opens the links yet. It comes on by itself when one connects.";
  return LINKS_BY_ITSELF[stand] + alone;
}

/** What goes through the site right now, in words an agent can pass on. Never an address, a username or a contact. */
export function report(): OnlineReport {
  const stand: OnlineReport["messages"] = !features.on("messages") ? "off" : !mailboxName() ? "local"
    : mailbox === undefined ? "unknown" : !mailbox ? "local" : onSite(mailbox.name) ? "online" : "elsewhere";
  const answering = mailbox && (stand === "online" || stand === "elsewhere") ? mailbox.answering() : null;
  const links = features.on("appLinks"), videos = config.help?.standard !== false && onSite(source()?.href);
  const before = " An account made before stays in the mailbox until the owner deletes it, and hiding it, blocking, reporting and deleting still reach it.";
  const parts: OnlinePart[] = [
    {
      id: "messages", name: "Messages", on: stand === "online",
      why: stand === "online" ? "The owner went online in Message Privacy." + (answering ? "" : " The mailbox isn't answering right now.")
        : stand === "elsewhere" ? "The owner is online through another mailbox, not this site."
        : stand === "unknown" ? "Messages is still starting, or can't read its own file. Ask again in a minute."
        : stand === "off" ? "Messages is switched off: nothing is sent or picked up. An account made before stays in the mailbox until the owner deletes it."
        : "Messages is Local: chats don't go through the site." + (mailboxName() ? before : ""),
      siteSees: "The owner's name, username and picture, who their contacts are and who they block, what they type to find someone, when messages and files go and how big they are, whether they're active if they share that, and the internet address they come from.",
      siteNeverSees: "What's in a message, a picture, a file or a locked note. They do pass through, sealed so only the other person's OS opens them. The one exception is words the owner picks and sends in a report.",
      ownerChanges: "Messages → Message Privacy → Use online Messages.",
    },
    {
      id: "links", name: "App Links", on: links, why: whyLinks(stand, links),
      siteSees: "When the app opens a link: nothing, the phone doesn't load the page. When a browser opens it (a computer, a phone without the app, or one that kept it in the browser): that the page was opened, and the internet address it was opened from, as any website is.",
      siteNeverSees: "Which OS a link is for, or what it opens. That's the part after the #: a browser doesn't send it. The page reads it there, in the browser, to show the button, and can remember the OS's address in that browser if the owner asks it to.",
      ownerChanges: "Settings → Features → App Links.",
    },
    {
      id: "howto", name: "How-To Videos", on: videos,
      why: config.help?.standard === false ? "This OS's config switched the standard videos off."
        : !videos ? "This OS doesn't get its standard videos from the site."
        : config.help?.standard === true ? "Help shows the standard videos beside this OS's own. Their list is checked when Help or Training is opened, and a video is fetched the first time it's played."
        : "Help shows the standard videos only while this OS has none of its own. Their list is checked when Help or Training is opened, and a video is fetched the first time it's played.",
      siteSees: "That the list or a video was fetched, and the internet address of this OS. The OS fetches them, not the browser.",
      siteNeverSees: "Whose OS it is, or who watched.",
      ownerChanges: "The config's help.standard.",
    },
  ];
  const linkSay = `Links I send you start at ${SITE} so your phone opens the app, but it isn't sent whose OS they're for or what they open.`;
  const direct = " A chat that began with a direct invite goes straight to the other person's OS.";
  const say = stand === "online" ? `Your online chats go through ${SITE}, sealed so it can't read them.${answering ? "" : " It isn't answering right now."}${direct}`
    : stand === "elsewhere" ? `Your online chats go through another mailbox, not ${SITE}.${direct}`
    : stand === "unknown" ? "I can't tell yet where your Messages stand. Ask me again in a minute."
    : `Chats with other owners don't go through ${SITE} right now.`;
  return { site: SITE, messages: stand, answering, parts, say: links ? `${say} ${linkSay}` : say };
}
