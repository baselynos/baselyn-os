// Only the throwaway child. Advance the minute timers synchronously without
// shifting the clock used to sign HTTP requests to the loopback relay.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { list } from "../../server/timers.ts";
import { messageChanges } from "../../server/message-changes.ts";

const data = process.env.BWOS_DATA;
if (process.env.NODE_ENV === "test" && data) {
  const note = (s: string) => fs.appendFileSync(join(data, "probe"), s);
  const open = fs.openSync;
  fs.openSync = (...args) => {
    if (String(args[0]).endsWith(".index.json")) note("i");
    return open(...args);
  };
  const rename = fs.renameSync;
  fs.renameSync = (from,to) => {
    if (String(to).endsWith("/journal.json")) note("j");
    return rename(from,to);
  };
  syncBuiltinESMExports();
  messageChanges.on("changed", () => note("c"));
  const interval = globalThis.setInterval, minutes: (() => void)[] = [];
  globalThis.setInterval = new Proxy(interval, {
    apply(target, self, args) {
      if (args[1] === 60000) minutes.push(args[0]);
      return Reflect.apply(target, self, args);
    },
  });
  process.on("SIGUSR2", () => {
    const now = Date.now, at = Number(fs.readFileSync(join(data, "tick"), "utf8"));
    Date.now = () => at;
    try { for (const tick of minutes) tick(); }
    finally {
      Date.now = now;
      queueMicrotask(() => {
        const status = list().find(loop => loop.id === "messages-sweep")?.status;
        fs.writeFileSync(join(data, "ticked"), JSON.stringify({ at, status }));
      });
    }
  });
}
