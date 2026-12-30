/** One run of `start` at a time, shared by everyone who asks while it's going. It's let go when it ends, however soon:
 *  cleared by what follows the promise, never from inside the work, which may be over before its promise has been put
 *  down here (a finished one left standing would mean nothing is ever read again). `going()`: the run on its way, or null. */
export function oneRun<T>(start: () => Promise<T>) {
  let on: Promise<T> | null = null;
  const run = () => {
    if (on) return on;
    const mine = start(), clear = () => { if (on === mine) on = null; };
    on = mine;
    mine.then(clear, clear);
    return mine;
  };
  return Object.assign(run, { going: () => on });
}
