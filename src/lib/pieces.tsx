// Screens on demand: each screen is a piece of the program of its own, loaded the first time it's needed (src/screens.ts
// lists them). A piece that's there draws at once; one that isn't leaves its panel empty for WAIT_MS before it says it's
// loading, so a quick load never flashes. A piece that can't load is asked for once more by itself, and then its own
// panel says so and offers a reload: the rest of the OS stays up, and nothing reloads by itself (somebody may be typing).
// React's lazy() isn't used here: it always draws "loading" for a moment, even for a piece fetched ahead of time.
import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ComponentType, type JSX } from "react";
import { Loading } from "../components/ui";
import { PieceMissing } from "../components/piece-missing";
import { hurry } from "./gather";
import { twice } from "./twice";

const WAIT_MS = 150;
/** A screen, or any part of one, that loads when it's first drawn; `preload` fetches it ahead of that. */
export type Piece<P> = ((p: P) => JSX.Element) & { preload: () => Promise<void> };

/** Inside the side panel: the page beside it says "Loading…" for both, so the panel stays empty until its own is there. */
export const Beside = createContext(false);
/** Nothing for a moment, then "Loading…". */
export function Waiting() {
  const [long, setLong] = useState(false), beside = useContext(Beside);
  useEffect(() => { const t = setTimeout(() => setLong(true), WAIT_MS); return () => clearTimeout(t); }, []);
  return long && !beside ? <Loading /> : <span role="status" aria-label="Loading" />;
}

/** `quiet`: a small part of a screen that's there already; it shows when it's come, and nothing when it can't. */
export function piece<P extends object>(load: () => Promise<ComponentType<P>>, { quiet = false } = {}): Piece<P> {
  let state: { Screen: ComponentType<P> | null; error: unknown } = { Screen: null, error: null };
  let going: Promise<void> | null = null;
  const seen = new Set<() => void>();
  const say = (next: typeof state) => { state = next; seen.forEach((f) => f()); };
  const get = (ahead: boolean): Promise<void> => {
    if (state.Screen) return Promise.resolve();
    if (going) hurry(); // (it may be coming quietly, a couple of files at a time)
    // (ahead of time and it failed: nothing to tell anyone, whoever opens it asks again)
    return (going ??= twice(load).then((Screen) => { going = null; say({ Screen, error: null }); }, (error) => { going = null; say({ Screen: null, error: ahead && !seen.size ? null : error ?? "failed" }); }));
  };
  const subscribe = (f: () => void) => { seen.add(f); return () => { seen.delete(f); if (!seen.size && state.error) state = { Screen: null, error: null }; }; };
  function OnDemand(props: P) {
    const { Screen, error } = useSyncExternalStore(subscribe, () => state);
    useEffect(() => { if (!Screen && !error) void get(false); }, [Screen, error]);
    if (Screen) return <Screen {...props} />;
    if (quiet) return <></>;
    if (error) return <PieceMissing again={() => say({ Screen: null, error: null })} />;
    return <Waiting />;
  }
  return Object.assign(OnDemand, { preload: () => get(true) });
}
/** What a screen can do to be there sooner: nothing, for one that isn't a piece (an add-on's own, loaded with the page). */
export const preload = (c: unknown): Promise<void> => (c as { preload?: () => Promise<void> } | null)?.preload?.() ?? Promise.resolve();
