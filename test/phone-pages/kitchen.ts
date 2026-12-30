// A made-up family's kitchen for the Kitchen phone page: the same made-up dishes, stores and two weeks of dinners as
// demo mode (src/lib/demo-kitchen.ts), counted from today in the OS's zone, so the page always has a tonight and a
// shopping trip tomorrow (and so the fridge clean-out). Two ways in: `demo` is the owner's OS with the kitchen itself;
// `copyDemo` is a family copy (Kira OS's kind) that was sent the same kitchen by the owner's OS. Nothing here is real.
import "../clock-on.ts"; // (first: its made-up times are on the test clock, test/clock.ts)
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dayOf } from "../../src/lib/family.ts";
import { demoKitchenStore } from "../../src/lib/demo-kitchen.ts";
import { slimStore } from "../../src/lib/kitchen.ts";
import type { Demo } from "./demo.ts";

export const TZ = "America/Los_Angeles";
export const SYNC_KEY = "made-up-family-sync-key-" + "m".repeat(24);
const seed = (dir: string, file: string, data: unknown) => { mkdirSync(join(dir, "data"), { recursive: true }); writeFileSync(join(dir, "data", file), JSON.stringify(data), { mode: 0o600 }); };

export const demo: Demo = {
  config(cfg) {
    cfg.family = { calendar: "sample-family", kitchen: true };
    cfg.jot = { timezone: TZ };
    cfg.hermes = { api: "", profiles: [{ id: "default", name: "Juno" }] };
  },
  seed(box) {
    writeFileSync(join(box.dir, "sample-calendar.json"), JSON.stringify({ calendars: { "sample-family": [] } }));
    seed(box.dir, "kitchen.json", demoKitchenStore(Date.now()));
  },
  env: (box) => ({ BWOS_FAMILY_PYTHON: "python3", BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py", BWOS_FAMILY_TOKEN: join(box.dir, "sample-calendar.json"), TZ: "UTC" }),
};

/** A family copy: Nadia's OS keeps Priya's copy of the family's kitchen (as it last came over, a minute ago). */
export const copyDemo: Demo = {
  config(cfg) {
    cfg.family = { replica: true };
    cfg.jot = { timezone: TZ };
    cfg.hermes = { api: "", profiles: [{ id: "default", name: "Juno" }] };
  },
  seed(box) {
    const now = Date.now(), at = new Date(now - 60_000).toISOString(), today = dayOf(now, TZ);
    seed(box.dir, "family-feed.json", { v: 1, at, person: "priya", owner: "Nadia", from: today, to: today, cursor: 0, results: [],
      month: { tz: TZ, bufferMinutes: 60, agent: { profile: "default", name: "Juno" }, events: [], ideas: [], comingUp: [], wishes: [], errors: [] } });
    // (an owner's OS of round three: it keeps notes, a batch's one Undo, and a waiting scan by its identity)
    seed(box.dir, "kitchen-feed.json", { v: 1, at, person: "priya", owner: "Nadia", cursor: 0, tz: TZ, kv: 2, has: ["notes", "batch", "wait"], store: slimStore(demoKitchenStore(now), today, TZ) });
  },
  env: () => ({ BWOS_FAMILY_SYNC_KEY: SYNC_KEY, TZ: "UTC" }),
};
