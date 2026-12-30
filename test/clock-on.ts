// Import first (`import "./clock-on.ts"`) in a test process whose made-up data has a "today" in it, and given to a
// test OS with --import by start(): this process's clock is the test clock (test/clock.ts).
import { open } from "node:fs/promises";
import { setClock } from "./clock.ts";

// (a FileHandle's prototype, so its stat and utimes read on the clock too)
const one = await open(process.execPath);
const handle = Object.getPrototypeOf(one);
await one.close();
setClock(process.env, handle);
