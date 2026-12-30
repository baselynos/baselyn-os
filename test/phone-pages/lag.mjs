// Loaded into a throwaway test OS (NODE_OPTIONS=--import, see ./load.ts) to write down every time its one thread was
// held: a timer due every 2 ms notes how late it ran. A line is "<clock ms when it ended> <ms held>". Only the OS
// server itself is watched, never a helper process it starts. Nothing here runs in a real OS.
import { appendFileSync } from "node:fs";

const out = process.env.BWOS_LAG_FILE;
if (out && /server[\\/]index\.ts$/.test(process.argv[1] ?? "")) {
  const BEAT = 2;
  let last = performance.now();
  setInterval(() => {
    const now = performance.now(), held = now - last - BEAT;
    last = now;
    if (held >= 3) appendFileSync(out, `${Date.now()} ${held.toFixed(1)}\n`);
  }, BEAT).unref();
}
