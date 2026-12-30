// A wait that ends early when its signal stops, and lets go of its listener whichever way it ends: Messages' carry
// loop (server/messages.ts) waits thousands of times on one link's signal over that link's life.
export function nap(ms: number, signal: AbortSignal) {
  return new Promise<void>((done) => {
    if (signal.aborted) return done();
    const early = () => { clearTimeout(t); done(); };
    const t = setTimeout(() => { signal.removeEventListener("abort", early); done(); }, ms);
    signal.addEventListener("abort", early, { once: true });
  });
}
