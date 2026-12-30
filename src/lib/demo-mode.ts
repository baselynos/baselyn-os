// Demo mode's two switches (the toggle itself is s.demo in store.tsx; App.tsx drives these from it).
// - view: what gets drawn. URL helpers hand out sample art instead of server files, and every "bwos.*" setting a view
//   keeps in localStorage (a draft, a picked folder…) reads from a separate demo copy. Flipped before the new tree renders.
// - net: every /os/* request is answered by the sample router (lib/demo-api.ts) and nothing that would change real data
//   leaves the browser. Flipped after the old tree's clean-ups ran, so a save still in flight when the owner presses DEMO
//   lands where it belongs.
// Nothing here imports React or touches the DOM at import time, so the guard test can import it.
let view = false, net = false;
const subs = new Set<(on: boolean) => void>();

export const isDemo = () => view;
export const demoNet = () => net;
export function setDemoView(on: boolean) {
  if (on === view) return;
  view = on;
  subs.forEach((f) => f(on));
}
export const setDemoNet = (on: boolean) => { net = on; };
/** Module-level caches holding one mode's data clear themselves here, before the other mode's first render. */
export function onDemoChange(f: (on: boolean) => void) { subs.add(f); return () => { subs.delete(f); }; }

export const DEMO_BLOCKED = "Demo mode — nothing was saved or sent";
export const DEMO_HIDDEN = "Hidden in demo mode";
export const isDemoMessage = (text: string) => text.includes(DEMO_BLOCKED) || text.includes(DEMO_HIDDEN);
/** For places with no toast of their own (upload queues, the streamed browser): App shows the demo toast. */
export const demoBlocked = () => { try { window.dispatchEvent(new Event("bwos:demo-blocked")); } catch {} };
