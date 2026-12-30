// A chat's messages asked for before it's opened, so they're there at the press: as the pointer or the focus rests on its
// row, or it's pressed (data-warm="chat:…", "room:…", "channel:…", "person:…"; lib/warm.ts), and quietly for
// the newest unread ones when Crew opens. It's the same read the open makes, and the open joins it (lib/answers.ts), so
// nothing is asked twice. A read only: nothing is marked read by it (that takes the messages drawn on a screen that's
// looked at, views/crew-chats.tsx useSeenOnScreen), no agent starts, and nobody is told the owner is there.
import { ahead, drop, older } from "./answers.ts";
import { guess, onWarm, quietly } from "./warm.ts";

const enc = encodeURIComponent;
export const chatUrl = (profile: string, session: string) => `/os/api/comms/${profile}/sessions/${enc(session)}/messages`;
/** Which agents can be chatted with here: Crew asks it first, and an agent's row leads to its chats once it's known. */
export const PROFILES = "/os/api/comms/profiles";
export const sessionsUrl = (profile: string) => `/os/api/comms/${profile}/sessions`;
export const roomUrl = (id: string) => `/os/api/rooms/${id}`;
export const channelUrl = (id: string) => `/os/api/channels/${id}`;
export const personUrl = (id: string) => `/os/api/messages/people/${enc(id)}`;
/** What a chat's row says in data-warm. */
export const warmChat = (profile: string, session: string) => `chat:${profile}/${session}`;

/** A pointer on its way across a list passes a row in less than this: only one that rests on it asks. */
const REST_MS = 60;
const soon = (path: string, sure: boolean) => {
  if (sure) return ahead(path).stop;
  let stop: (() => void) | undefined, off: (() => void) | undefined;
  const t = setTimeout(() => { off = guess(() => { const a = ahead(path); stop = a.stop; return a.done; }); }, REST_MS);
  return () => { clearTimeout(t); off?.(); stop?.(); };
};
const chatOf = (what: string) => { const at = what.indexOf("/"); return chatUrl(what.slice(0, at), what.slice(at + 1)); };
const KINDS: Record<string, (what: string) => string> = { chat: chatOf, agent: sessionsUrl, room: roomUrl, channel: channelUrl, person: personUrl };

const UNREAD = 3;
/** The newest unread chats of the list on screen, one after another while the page is quiet; never on a thrifty connection. */
export const unreadAhead = (chats: { profile: string; session: string }[]) =>
  quietly(chats.slice(0, UNREAD).map((c) => () => ahead(chatUrl(c.profile, c.session)).done));

/** Who can be chatted with, asked quietly once Crew's own screen is here: it opens on that answer. */
export const crewAhead = () => ahead(PROFILES).done;

/** Started once with the page (App.tsx). The live line says what moved: a chat an agent wrote on in is asked again when
 *  it's opened; a channel's or a person's messages can be taken back, so those aren't shown again. */
export function startChatAhead(): () => void {
  const off = Object.entries(KINDS).map(([kind, url]) => onWarm(kind, (what, sure) => soon(url(what), sure)));
  off.push(onWarm("view", (view, sure) => { if (view === "agents") return soon(PROFILES, sure); }));
  const hear = (name: string, f: (detail: any) => void) => {
    const on = (e: Event) => f((e as CustomEvent).detail ?? {});
    addEventListener(name, on);
    off.push(() => removeEventListener(name, on));
  };
  hear("crew-live", (x) => older((p) => (x.session ? p === chatUrl(x.profile, x.session) : p.startsWith("/os/api/comms/"))));
  hear("crew-sessions-live", (x) => older((p) => p === sessionsUrl(x.profile)));
  hear("channels-live", () => drop((p) => p.startsWith("/os/api/channels")));
  hear("messages-live", () => drop((p) => p.startsWith("/os/api/messages")));
  // the line was down: whatever was taken back or written meanwhile was never heard
  hear("notify-hello", () => { drop((p) => /^\/os\/api\/(messages|channels)\b/.test(p)); older(() => true); });
  return () => off.forEach((f) => f());
}
