// A made-up summer for the Year Recap phone page (test/recap-kit.ts): three agents, or one. Nothing here is real.
import "../clock-on.ts";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { count } from "../../server/recap-worker.ts";
import { madeUpLedger, madeUpYear } from "../recap-kit.ts";
import type { Demo } from "./demo.ts";

/** `counted`: the first count is already done, as on any OS that has been on for half an hour. */
export const demoWith = (o: { crew?: boolean; empty?: boolean; counted?: boolean } = {}): Demo => ({
  config(cfg) {
    cfg.hermes = { api: "", profiles: o.crew === false ? [{ id: "default", name: "Juno" }] : [{ id: "default", name: "Juno" }, { id: "tomas", name: "Tomas" }, { id: "priya", name: "Priya" }] };
    cfg.jot = { timezone: "America/Los_Angeles" };
  },
  async seed(box) {
    const home = join(box.dir, "hermes"), kept = join(box.dir, "data", "recap");
    mkdirSync(home, { recursive: true });
    if (o.empty) return;
    madeUpYear(home, o.crew !== false);
    if (o.crew !== false) madeUpLedger(join(box.dir, "data"), { Juno: 6_000_000, Tomas: 3_000_000, Priya: 1_000_000 });
    if (!o.counted) return;
    mkdirSync(kept, { recursive: true });
    await count({ counts: join(kept, "counts.db"), timezone: "America/Los_Angeles", agents: [{ id: "default", file: join(home, "state.db") }, ...["tomas", "priya"].map((id) => ({ id, file: join(home, "profiles", id, "state.db") }))] });
  },
  env: (box) => ({ BWOS_HERMES_HOME: join(box.dir, "hermes"), HOME: join(box.dir, "hermes"), TZ: "UTC", BWOS_SPEND_PY: "false" }),
});
export const demo = demoWith({ counted: true });
