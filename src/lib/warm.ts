// Getting ready for what's about to be opened. A control that leads somewhere says where in `data-warm` ("view:calendar",
// "tab:page", or a chat's own words: src/lib/chat-ahead.ts); a pointer over it, the focus on it or a finger down on it
// asks for that at once. And once the page is quiet, the rest one at a time, never on a connection that asks for less.
// `sure`: it's being pressed; false while a pointer or the focus is only on it. A press never waits. Everything else is a
// guess: two of those at once at most, all kinds together (guess), one of them at most from the quiet lot, and none on a
// connection that costs.
export type Ready = (what: string, sure: boolean) => (() => void) | void;
const ready = new Map<string, Set<Ready>>();
/** `kind` is the word before the colon; what comes back is run when the pointer or the focus moves on. A kind can have
 *  several (a screen's program and what it asks for first). */
export const onWarm = (kind: string, f: Ready) => { const all = ready.get(kind) ?? new Set(); ready.set(kind, all.add(f)); return () => { all.delete(f); }; };

type Connection = { saveData?: boolean; effectiveType?: string; type?: string };
/** A connection that costs, crawls or asks to be spared: nothing is fetched on a guess. */
export const thrifty = (c: Connection | undefined = (globalThis.navigator as { connection?: Connection } | undefined)?.connection) =>
  !!c && (!!c.saveData || c.type === "cellular" || /(^|-)2g$/.test(c.effectiveType ?? ""));

const GUESSES = 2;
type Guess = { run: () => Promise<unknown>; quiet: boolean };
const waiting: Guess[] = [], running = new Set<Guess>();
function next() {
  while (running.size < GUESSES) {
    let at = waiting.findIndex((g) => !g.quiet); // what's pointed at goes ahead of the quiet lot, which leaves it a place
    if (at < 0 && ![...running].some((g) => g.quiet)) at = waiting.length ? 0 : -1;
    if (at < 0) return;
    const [g] = waiting.splice(at, 1), over = () => { running.delete(g); next(); };
    running.add(g);
    void g.run().then(over, over);
  }
}
/** Fetch this on a guess, when one of the two places is free; what comes back takes it off the list again, if it's still
 *  waiting. (A `run` that was let go of ends its own way: lib/answers.ts ahead.) */
export function guess(run: () => Promise<unknown>, quiet = false): () => void {
  const g = { run, quiet };
  waiting.push(g);
  next();
  return () => { const at = waiting.indexOf(g); if (at >= 0) waiting.splice(at, 1); };
}

/** Get ready for this now; what comes back says it isn't wanted any more. */
export function warm(where: string, sure = true): () => void {
  if (!sure && thrifty()) return () => {};
  const [, kind, what] = /^([a-z]+):(.*)$/s.exec(where) ?? [];
  const stops = [...((kind && ready.get(kind)) || [])].map((f) => f(what, sure));
  return () => stops.forEach((stop) => stop?.());
}

let on: { el: Element; sure: boolean; stop: () => void } | null = null;
const leave = () => { on?.stop(); on = null; };
function reach(e: Event) {
  const el = (e.target as Element | null)?.closest?.("[data-warm]") ?? null, sure = e.type === "pointerdown";
  if (el === (on?.el ?? null) && (!sure || !el || on!.sure)) return;
  const was = on; // (let go of only after the new one is asked: a press takes over what the pointer already started)
  on = el && { el, sure, stop: warm(el.getAttribute("data-warm") ?? "", sure) };
  was?.stop();
}
export function startWarm(root: Pick<Document, "addEventListener" | "removeEventListener"> = document) {
  const kinds = ["pointerover", "pointerdown", "focusin"] as const;
  for (const k of kinds) root.addEventListener(k, reach, { capture: true, passive: true });
  return () => { for (const k of kinds) root.removeEventListener(k, reach, { capture: true }); leave(); };
}

const idle = (): Promise<void> => new Promise((r) => {
  const w = window as { requestIdleCallback?: (f: () => void, o: { timeout: number }) => void };
  if (w.requestIdleCallback) w.requestIdleCallback(() => r(), { timeout: 2000 }); else setTimeout(r, 120);
});
const seen = (): Promise<void> => (document.visibilityState === "visible" ? Promise.resolve() : new Promise((r) => {
  const f = () => { if (document.visibilityState === "visible") { document.removeEventListener("visibilitychange", f); r(); } };
  document.addEventListener("visibilitychange", f);
}));
/** These one after another while the page is quiet and looked at; stops when told to, or when the connection turns thrifty. */
export function quietly(jobs: readonly (() => Promise<unknown>)[]): () => void {
  let stopped = false;
  void (async () => {
    for (const job of jobs) {
      await idle(); await seen();
      if (stopped || thrifty()) return;
      await new Promise<void>((over) => guess(() => job().catch(() => {}).finally(over), true));
    }
  })();
  return () => { stopped = true; };
}
