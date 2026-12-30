// Slow things, read without holding the OS. The OS is one process with one thread: a page that walks a big folder on a
// network share in one go freezes every screen and every phone until it is done. So a page reads such a thing in
// slices (`pacer`), in the background, and answers from what was last read (`kept`). While there is no reading yet it
// says LOADING in its `empty` line; an area's row in the OS tab simply has no fact until there is one.

import { READS } from "../limits.ts";
import { fail } from "../shared.ts";

/** Give the OS's thread to whatever else is waiting, then carry on. */
export const turn = () => new Promise<void>((done) => { setImmediate(done); });

/** For a long loop: `const breathe = pacer(); for (…) { await breathe(); … }` gives the thread back whenever the loop
 *  has held it for `ms`, and costs next to nothing the rest of the time. */
export function pacer(ms = 8) {
  let since = performance.now();
  return async () => {
    if (performance.now() - since < ms) return;
    await turn();
    since = performance.now();
  };
}

// ---- a slow read, under the limits (../limits.ts READS) ----

/** What a slow read is handed. Call `step()` once for every entry it looks at (a name in a folder, a file read).
 *  It gives the OS's thread back when the read has held it a while. It answers false once the read has used up its
 *  time or its entries: stop there and answer with what was read (`cut` then says so). It throws when the request
 *  that wanted the read was cancelled or its phone went away, which ends the read. */
export type Work = { step(): Promise<boolean>; readonly cut: boolean; signal?: AbortSignal };

export const BUSY = "Your OS is busy reading for your phone. Try again in a moment.";
let running = 0;
const mine = new Map<string, number>(), queue: (() => void)[] = [];

/** One slow read at a time per slot: at most `READS.atOnce` run at once in all, and `READS.perDevice` for one phone.
 *  A phone over its share is told so at once. A read the OS makes for everyone (`who` is null: the Library's walk,
 *  the list of projects) waits its turn instead, since nobody waits on it (see `kept`). */
export async function reading<T>(who: string | null, request: AbortSignal | undefined, run: (work: Work) => Promise<T>, deadline = false): Promise<T> {
  const timeout = deadline ? AbortSignal.timeout(READS.ms) : undefined;
  const signal = timeout && request ? AbortSignal.any([timeout, request]) : timeout ?? request;
  signal?.throwIfAborted();
  if (who !== null && (running >= READS.atOnce || (mine.get(who) ?? 0) >= READS.perDevice)) fail("busy", BUSY);
  // (a read that waited is handed the slot of the one that just ended)
  if (who === null && running >= READS.atOnce) await new Promise<void>((turn) => { queue.push(turn); });
  else running++;
  if (who !== null) mine.set(who, (mine.get(who) ?? 0) + 1);
  const until = Date.now() + READS.ms, breathe = pacer();
  let looked = 0, cut = false;
  try {
    const task = run({
      get cut() { return cut; },
      signal,
      async step() {
        signal?.throwIfAborted();
        if (cut || ++looked > READS.entries || Date.now() > until) return !(cut = true);
        await breathe();
        signal?.throwIfAborted();
        return true;
      },
    });
    if (!deadline || !signal) return await task;
    let abort = () => {};
    try {
      return await Promise.race([task, new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason);
        if (signal.aborted) abort();
        else signal.addEventListener("abort", abort, { once: true });
      })]);
    } catch (error) {
      if (timeout?.aborted && error === timeout.reason) fail("busy", BUSY);
      throw error;
    } finally { signal.removeEventListener("abort", abort); }
  } finally {
    if (who !== null) { const left = (mine.get(who) ?? 1) - 1; if (left > 0) mine.set(who, left); else mine.delete(who); }
    const next = queue.shift();
    if (next) next(); else running--;
  }
}

/** What a page says in its `empty` line while its first reading is still being made. */
export const LOADING = "Still loading. Pull down in a moment.";

/** A reading that takes long to make, made in the background and kept for everyone who asks. One reading of it at a
 *  time, however many ask; a failed one keeps the last good one. It is made under the limits every slow read keeps
 *  (`reading` above, for the OS itself): `read` gets a `Work` and calls `work.step()` for every entry it looks at. A
 *  phone that stops waiting (its request timed out, or it went away) never stops the reading: it is everyone's, and
 *  it ends by itself, at the latest when it has used up its time or its entries. */
export function kept<T>(read: (work: Work) => Promise<T>, fresh: number) {
  let last: { at: number; value: T } | null = null, going: Promise<void> | null = null, failed: unknown = null;
  const age = () => last ? Date.now() - last.at : Infinity;
  const start = () => going ??= reading(null, undefined, read).then((value) => { last = { at: Date.now(), value }; failed = null; }, (error) => { failed = error ?? new Error("unreadable"); }).finally(() => { going = null; });
  const wait = (ms: number) => { let timer: NodeJS.Timeout; return Promise.race([start(), new Promise<void>((done) => { timer = setTimeout(done, ms); })]).finally(() => clearTimeout(timer)); };
  return {
    /** For an area's row in the OS tab: what was last read, at once, however old up to `tooOld`; null when there is
     *  none. It never waits. With `refresh`, a reading older than that many ms is made again afterwards, for next time. */
    last(tooOld = Infinity, refresh = Infinity): T | null {
      if (refresh !== Infinity && age() >= refresh) void start();
      return last && age() <= tooOld ? last.value : null;
    },
    /** For a page: the reading, made again when it is older than `fresh`. A first reading is waited for up to
     *  `first` ms (then null: say LOADING); a newer one up to `again` ms (then the one already here). When there
     *  is no reading because making one failed, it throws that failure rather than say LOADING for ever. */
    async now(first = 1500, again = 400): Promise<T | null> {
      if (age() >= fresh) await wait(last ? again : first);
      if (!last && failed && !going) throw failed;
      return last ? last.value : null;
    },
    /** After a change this OS made itself: the next ask reads again. */
    stale() { if (last) last.at = 0; },
  };
}
