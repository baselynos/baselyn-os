// A made-up sites directory for the Web phone page: a small shop's sites on two machines. Every address is this
// computer's own (the throwaway OS itself, which answers, and closed ports, which do not), so the OS's check of each
// address never leaves the machine. Nothing here is real.
import "../clock-on.ts"; // (first: its made-up times are on the test clock, test/clock.ts)
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Demo } from "./demo.ts";

/** `sites`: how many extra sample sites the second machine has (for the long list); -1 = an OS with no directory. */
export const demoWith = (sites = 0): Demo => ({
  config(cfg, box) { if (sites < 0) delete cfg.sites; else cfg.sites = join(box.dir, "sites.json"); },
  seed(box) {
    mkdirSync(join(box.dir, "hermes"), { recursive: true });
    mkdirSync(join(box.dir, "data"), { recursive: true });
    if (sites < 0) return;
    writeFileSync(join(box.dir, "sites.json"), JSON.stringify({ groups: [
      { id: "shop", name: "Shop computer", host: "Back office", note: "Runs the OS.", services: [
        { name: "Sample OS", desc: "This command center", url: `http://127.0.0.1:${box.port}`, public: "https://os.localhost:9", tags: ["os"], hint: "Sign in with your own account." },
        { name: "Order board", desc: "Today's orders on the kitchen screen", url: "http://127.0.0.1:9/orders" },
        { name: "Old price page", desc: "The price list before the new menu", url: "https://prices.localhost:9", tags: ["retired"] },
      ] },
      { id: "public", name: "Public", services: [
        { name: "Harbor Street Bakery", desc: "The public website", public: "https://bakery.localhost:9" },
        ...Array.from({ length: sites }, (_, i) => ({ name: `Sample site ${String(i + 1).padStart(2, "0")}`, desc: "A sample", public: `https://sample${i + 1}.localhost:9` })),
      ] },
    ] }));
    // one site an agent added later, kept the way the OS keeps those
    writeFileSync(join(box.dir, "data", "sites.json"), JSON.stringify({ groups: [], edits: [],
      added: [{ group: "shop", by: "tomas", at: new Date().toISOString(), service: { name: "Label printer", desc: "The label printer's own page", url: "http://127.0.0.1:9/labels" } }] }));
  },
  env: (box) => ({ BWOS_HERMES_HOME: join(box.dir, "hermes"), HOME: join(box.dir, "hermes"), TZ: "UTC", OPENROUTER_API_KEY: "", BWOS_SPEND_PY: "false" }),
});
export const demo = demoWith();
