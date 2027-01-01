// How a message goes out while the agent is still on the last one: it waits its turn (queue), joins what the agent is
// doing (steer), or stops it (interrupt). The choice is remembered in this browser (Settings → Crew and AI too).
export const SEND_MODES = ["queue", "steer", "interrupt"] as const;
export type SendMode = (typeof SEND_MODES)[number];
export const SEND_MODE_KEY = "bwos.comms.enterMode";

/** The one picked before, or `first` when there's none this page knows (or the browser keeps nothing). */
export function savedSendMode(first: SendMode): SendMode {
  let was: string | null = null;
  try { was = localStorage.getItem(SEND_MODE_KEY); } catch { /* storage is off: the first one, every time */ }
  return SEND_MODES.find((m) => m === was) ?? first;
}
export function keepSendMode(mode: SendMode) { try { localStorage.setItem(SEND_MODE_KEY, mode); } catch { /* it holds for this page */ } }

/** Whether a message can go out that way right now. `here`: this page is running the reply. `elsewhere`: a reply is going
 *  that this page isn't following yet; steering or stopping it from here would start a second one, so it can only wait
 *  its turn. `loading`: the chat isn't known yet, so nothing can. */
export const canGoOut = (mode: SendMode, { here, elsewhere, loading }: { here: boolean; elsewhere: boolean; loading: boolean }) =>
  !loading && (mode === "queue" || here || !elsewhere);
