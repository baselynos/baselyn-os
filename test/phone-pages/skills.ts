// Made-up skills for the Skills phone page: two agents' skills folders in a fake Hermes home, as Hermes keeps them
// (a SKILL.md per skill, the usage file, the list of skills Hermes ships, its curator's state). Nothing here is real.
import "../clock-on.ts"; // (first: its made-up times are on the test clock, test/clock.ts)
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Demo } from "./demo.ts";

export const FAKE_KEY = "sk-ant-api03-MADEUPmadeupMADEUPmadeup0000";
const NOW = Date.now(), DAY = 86_400_000;
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
type Made = { name: string; kind: string; what: string; uses?: number; views?: number; last?: number; made?: number; state?: string; pinned?: boolean; gone?: boolean };

const JUNO: Made[] = [
  { name: "morning-digest", kind: "writing", what: "Read the bakery inbox and write the morning digest, shortest first.", uses: 212, views: 240, last: 0.1, made: 200, pinned: true },
  { name: "order-recap", kind: "orders", what: `Add up the week's orders by customer. Uses the sheet key ${FAKE_KEY}.`, uses: 64, views: 70, last: 2, made: 120 },
  { name: "flyer-proof", kind: "print", what: "Check a flyer proof against the brief before it goes to print.", uses: 9, views: 15, last: 45, made: 150 },
  { name: "label-print", kind: "print", what: "Lay out invoice labels for the label printer.", uses: 3, views: 4, last: 80, made: 160, state: "stale" },
  { name: "web-search", kind: "research", what: "Search the web and read the pages that matter.", uses: 31, views: 31, last: 1, made: 300 },
  { name: "new-idea", kind: "writing", what: "A skill made this week and not used yet.", made: 3 },
  { name: "old-menu-photos", kind: "photos", what: "Sort the old menu photos.", uses: 2, last: 200, made: 400, state: "archived", gone: true },
  ...Array.from({ length: 66 }, (_, i): Made => ({ name: `sample-skill-${String(i + 1).padStart(2, "0")}`, kind: "samples", what: `Sample skill number ${i + 1}.`, uses: 1, last: 5 + i, made: 100 })),
];
const TOMAS: Made[] = [{ name: "site-walk-notes", kind: "notes", what: "Turn a site walk recording into a punch list.", uses: 18, last: 3, made: 90 }];

function write(home: string, list: Made[], curator: object | null) {
  const root = join(home, "skills");
  mkdirSync(root, { recursive: true });
  for (const skill of list.filter((made) => !made.gone)) {
    mkdirSync(join(root, skill.kind, skill.name), { recursive: true });
    writeFileSync(join(root, skill.kind, skill.name, "SKILL.md"), `---\nname: ${skill.name}\ndescription: ${skill.what}\n---\n\n# ${skill.name}\n\nThe steps are kept on the OS.\n`);
  }
  writeFileSync(join(root, ".usage.json"), JSON.stringify(Object.fromEntries(list.map((skill) => [skill.name, { use_count: skill.uses ?? 0, view_count: skill.views ?? 0,
    last_used_at: skill.last === undefined ? null : ago(skill.last), created_at: skill.made === undefined ? null : ago(skill.made), state: skill.state ?? "active", pinned: !!skill.pinned,
    ...(skill.state === "archived" ? { archived_at: ago(10) } : {}) }]))));
  writeFileSync(join(root, ".bundled_manifest"), "web-search:1\n");
  if (curator) writeFileSync(join(root, ".curator_state"), JSON.stringify(curator));
}

/** `crew`: how many agents have skills (2 by default; 1 = an OS with one agent; 0 = no skills anywhere). */
export const demoWith = (crew = 2): Demo => ({
  config(cfg) { cfg.hermes = { api: "", profiles: [{ id: "default", name: "Juno" }, ...(crew === 1 ? [] : [{ id: "tomas", name: "Tomas" }, { id: "priya", name: "Priya" }])] }; },
  seed(box) {
    const home = join(box.dir, "hermes");
    mkdirSync(home, { recursive: true });
    if (crew >= 1) write(home, JUNO, { last_run_at: ago(3), last_run_summary: "Marked 1 skill stale and archived 1.", paused: false, run_count: 12 });
    if (crew >= 2) write(join(home, "profiles", "tomas"), TOMAS, null);
  },
  env: (box) => ({ BWOS_HERMES_HOME: join(box.dir, "hermes"), HOME: join(box.dir, "hermes"), TZ: "UTC", OPENROUTER_API_KEY: "", BWOS_SPEND_PY: "false" }),
});
export const demo = demoWith();
