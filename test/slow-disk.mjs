// Loaded into a test's OS (NODE_OPTIONS=--import) to stand in for a network share: every look at anything under
// SLOW_UNDER takes SLOW_MS. A synchronous one holds the process that long, as a real one on a share does; one that
// isn't lets everything else go on meanwhile. What the disk answers is untouched.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const under = process.env.SLOW_UNDER, ms = Number(process.env.SLOW_MS) || 0.3;
const there = (p) => typeof p === "string" && p.startsWith(under);
const hold = () => { const until = performance.now() + ms; while (performance.now() < until); };
// (a timer is never shorter than a millisecond: this lets everything else run until the time is up)
const wait = async () => { const until = performance.now() + ms; while (performance.now() < until) await new Promise((r) => setImmediate(r)); };
if (under) {
  for (const name of ["readdirSync", "statSync", "lstatSync", "readFileSync", "openSync", "existsSync", "realpathSync", "opendirSync"]) {
    const real = fs[name];
    fs[name] = Object.assign(function (p, ...rest) { if (there(p)) hold(); return real.call(this, p, ...rest); }, real);
  }
  for (const name of ["readdir", "stat", "lstat", "readFile", "open", "realpath", "opendir"]) {
    const real = fs.promises[name];
    fs.promises[name] = async function (p, ...rest) { if (there(p)) await wait(); return real.call(this, p, ...rest); };
  }
  syncBuiltinESMExports();
}
