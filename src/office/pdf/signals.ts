// Errors that steer where work runs (round 20, class B). They're never caught and passed over: a catch in the PDF
// worker's code that turns a failure into "nothing found here" or "draw it another way" hands these on first.
//  - "main-thread": pdf.js can't start inside the PDF worker in this browser (it can't start workers of its own), so
//    runOps (run.ts) does the whole operation again on the page's own thread. Swallowed, a scanned form would find
//    nothing and a redaction would take a worse path, with nobody told.
export const MAIN_THREAD = "main-thread";
const SIGNALS = new Set<unknown>([MAIN_THREAD]);
export const isSignal = (e: unknown): boolean => !!e && typeof e === "object" && SIGNALS.has((e as { code?: unknown }).code);
/** In a catch that passes over what fails: a signal goes on up, anything else is the catch's to handle. */
export function passOn(e: unknown): void { if (isSignal(e)) throw e; }
