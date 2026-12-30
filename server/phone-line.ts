import { existsSync } from "node:fs";
import { join } from "node:path";
import { DATA } from "./config.ts";
import * as features from "./features.ts";
import { every } from "./timers.ts";

// Uploads a phone started and never used: every phone's, at start and every hour, with the phone line on or off (build 10
// review, 2026-12-02: a line switched off kept a money export it had taken for good). The line's code is loaded only
// when there are uploads to look at, so an OS that never had the line on loads none of it (app-line-boot-gate.test.ts).
every("phone-uploads", "Phone upload cleanup", 60 * 60_000, async () => {
  if (!existsSync(join(DATA, "app-line", "uploads"))) return undefined;
  const { uploads } = await import("./app-line/upload-store.ts");
  const n = uploads.sweep();
  return n ? `${n} removed` : undefined;
}, { first: 1_000 });

async function start() {
  const [line, settings, { errorOf }, { lineDown }, { listenForLine }, { attach }] = await Promise.all([
    import("./app-line/index.ts"), import("./app-line/recording-settings.ts"), import("./app-line/shared.ts"),
    import("./app-line/directory.ts"), import("./app-line/transport.ts"), import("./app-line/socket.ts"),
  ]);
  if (!features.on("appLine")) return null;
  const stop = await listenForLine(attach);
  if (!features.on("appLine")) { await stop?.(); return null; }
  return { line, settings, errorOf, lineDown, stop };
}

let active: Awaited<ReturnType<typeof start>> = null;
let changing = Promise.resolve();

/** Serialize transitions so an enable waits for the previous listener to finish closing. */
export function switchPhoneLine(on: boolean) {
  changing = changing.then(async () => {
    if (!on) {
      const before = active;
      active = null;
      before?.line.phones.disconnect?.();
      await before?.stop?.();
    } else if (!active && features.on("appLine")) {
      active = await start();
      active?.line.resumeRecordings();
    }
  }).catch(() => { console.error("The phone line could not change state."); });
  return changing;
}

export async function currentPhoneLine() {
  await changing;
  return features.on("appLine") ? active : null;
}
