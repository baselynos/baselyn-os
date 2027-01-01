// Today on the owner's clock, for a page that's left open: it changes at midnight, and when the page is looked at again.
import { useSyncExternalStore } from "react";
import { dayKey } from "./when";

const CHECK = 20_000;
function watch(changed: () => void) {
  const every = setInterval(changed, CHECK);
  const back = ["focus", "pageshow"] as const;
  for (const e of back) addEventListener(e, changed);
  return () => { clearInterval(every); for (const e of back) removeEventListener(e, changed); };
}
export const useToday = () => useSyncExternalStore(watch, () => dayKey());
