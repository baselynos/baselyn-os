import { api } from "./api";
import { isDemo, onDemoChange } from "./demo-mode";
import { subscribeFeatures } from "./instance";
import { WITHDRAWN } from "./message-undo";
import type { Thread } from "./messages";
import { messagesOff, removalHistory } from "./messages-data";

// The review can turn into a draft in another view. Follow only the selected
// row while the draft exists, even if the owner has switched to another chat.
// Nothing about this watcher is saved or sent to Crew.
export function messageCopy(link: string, msg: string, seq: number) {
  const path = `/os/api/messages/people/${encodeURIComponent(link)}?limit=1&before=${seq + 1}`;
  return (cancel: (words: string) => void) => {
    const controller = new AbortController();
    const { signal } = controller;
    const stop = () => controller.abort();
    const withdraw = (words: string) => {
      if (!signal.aborted) { stop(); cancel(words); }
      return false;
    };
    const unavailable = () => withdraw("Pick the message again before sending this draft.");
    // A check started before a live change cannot release the copy. A new
    // check takes precedence even if the older read is the last to return.
    type Result = "ready" | "removed" | "missing" | "uncertain";
    let checking: Promise<Result> | undefined;
    const read = async (): Promise<Result> => {
      const history = removalHistory(link);
      for (let attempt = 0; attempt < 2; attempt++) {
        if (signal.aborted || messagesOff() || isDemo()) return "missing";
        if (history.has(msg)) return "removed";
        try {
          const generation = history.generation;
          const page = await api<Thread>(path, { signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]) });
          if (signal.aborted) return "missing";
          if (generation !== history.generation ||
              (page.person.undoRevision ?? 0) < Math.max(history.revision, history.minimum)) continue;
          const row = page.items[0];
          if (row?.id === msg && row.removed) history.apply(row);
          if (history.has(msg) || page.undoIds?.includes(msg)) return "removed";
          return row?.id === msg ? "ready" : "missing";
        } catch { return "uncertain"; }
      }
      return "uncertain";
    };
    const check = async (mode: "release" | "background" = "release") => {
      let request = checking = read();
      for (;;) {
        const result = await request;
        if (signal.aborted) return false;
        if (request !== checking) { request = checking; continue; }
        if (result === "removed" || removalHistory(link).has(msg)) return withdraw(WITHDRAWN);
        if (result === "ready") return true;
        if (result === "uncertain" && mode === "background") return false;
        return unavailable();
      }
    };
    const moved = (event: Event) => {
      const who = (event as CustomEvent).detail?.person;
      if (!who || who === link) void check("background");
    };
    addEventListener("messages-live", moved, { signal });
    addEventListener("notify-hello", moved, { signal });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") void check("background");
    }, { signal });
    const offDemo = onDemoChange(unavailable);
    const offFeatures = subscribeFeatures(() => { if (messagesOff()) unavailable(); });
    signal.addEventListener("abort", () => { offDemo(); offFeatures(); }, { once: true });
    return { stop, signal, check };
  };
}

export type MessageCopy = ReturnType<ReturnType<typeof messageCopy>>;
