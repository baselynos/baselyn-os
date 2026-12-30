// Whether a new OS still offers its first steps on Command (views/start-here.tsx). The setup walkthrough's host asks the
// server once as the page loads (shell/Onboarding.tsx) and says so here, so Command makes no request of its own.
import { useSyncExternalStore } from "react";

let on = false;
const watchers = new Set<() => void>();
export function setStartHere(next: boolean) {
  if (next === on) return;
  on = next;
  watchers.forEach((f) => f());
}
export const useStartHere = () => useSyncExternalStore((f) => { watchers.add(f); return () => watchers.delete(f); }, () => on);
