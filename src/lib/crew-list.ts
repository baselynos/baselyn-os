// Every agent's chats for the Crew page's list (server/crew-list.ts), asked again when the live channel says a chat
// moved, when a reply this page streamed ends, and when the tab comes back to the front. A burst of news is one ask.
import { useEffect, useRef } from "react";
import { usePoll } from "./data";
import { has } from "./instance";
import type { ChatList } from "./crew-sections";

const NONE: ChatList = { chats: [], away: [] };
const MOVED = ["crew-chats-live", "crew-sessions-live", "comms-sessions", "notify-hello"];

export function useCrewList() {
  const { data, error, reload } = usePoll<ChatList>("/os/api/comms/all", 120_000, has("crew"));
  const again = useRef(reload);
  again.current = reload;
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const soon = () => { clearTimeout(t); t = setTimeout(() => void again.current(), 400); };
    const back = () => { if (document.visibilityState === "visible") soon(); };
    for (const name of MOVED) addEventListener(name, soon);
    document.addEventListener("visibilitychange", back);
    return () => { clearTimeout(t); for (const name of MOVED) removeEventListener(name, soon); document.removeEventListener("visibilitychange", back); };
  }, []);
  return { ...(data ?? NONE), loaded: !!data, error, reload };
}
