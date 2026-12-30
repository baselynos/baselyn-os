// Made-up projects for the Projects phone page: two clients and a venture of the owner's own, with what is jotted for
// them, their talks and their files, plus a long run of finished jobs so the list comes in two parts. Nothing here is
// real: the names, the phone number and the key-shaped value are invented.
import "../clock-on.ts"; // (first: its made-up times are on the test clock, test/clock.ts)
import { execFileSync } from "node:child_process";
import { mkdirSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Box } from "../helpers.ts";
import type { Demo } from "./demo.ts";
import { clockChild } from "../clock.ts";

export const FAKE_KEY = "sk-ant-api03-MADEUPmadeupMADEUPmadeup0000";
const REPO = join(import.meta.dirname, "..", "..");
const NOW = Date.now(), H = 3_600_000, DAY = 24 * H;
const ago = (ms: number) => new Date(NOW - ms).toISOString();

type Seed = { id: string; make: "owner" | "agent"; input: Record<string, unknown>; done?: boolean };
/** What is jotted, newest last. `id` is only a name for the test to find the jot by its words. */
export const JOTS: Seed[] = [
  { id: "plates", make: "owner", input: { kind: "task", text: "Shoot the three new plates", project: "harbor-street-bakery" } },
  { id: "link", make: "owner", input: { kind: "task", text: "Check the ordering link on a phone", project: "harbor-street-bakery" }, done: true },
  { id: "hours", make: "owner", input: { kind: "note", text: "Nadia wants the holiday hours on the front page by the 20th.", project: "harbor-street-bakery" } },
  { id: "call", make: "owner", input: { kind: "remind", text: "Call Nadia about the print run", when: "tomorrow 9am", project: "harbor-street-bakery" } },
  { id: "menu", make: "agent", input: { kind: "task", project: "harbor-street-bakery",
    text: `Send the new menu page for a look\nThe draft is in Docs. Steps: 1. open the page on a phone 2. check the three prices against the sheet 3. reply to Nadia.\nThe preview password is token=${FAKE_KEY}` } },
  { id: "bid", make: "owner", input: { kind: "task", text: "Price the Millbrook sign bid", project: "millbrook-signage" } },
  { id: "loose", make: "owner", input: { kind: "task", text: "Buy printer paper" } },
  ...Array.from({ length: 62 }, (_, i): Seed => ({ id: `step-${i + 1}`, make: "owner", input: { kind: "task", text: `Lantern checklist step ${i + 1}`, project: "lantern" } })),
];

function folder(root: string, name: string, json: object | null) {
  const dir = join(root, name);
  for (const sub of ["Assets/Images", "Chats", "Docs", "Web", "Files"]) mkdirSync(join(dir, sub), { recursive: true });
  if (json) writeFileSync(join(dir, "project.json"), JSON.stringify(json));
  return dir;
}
function put(file: string, words: string, age = 0) {
  writeFileSync(file, words);
  if (age) utimesSync(file, new Date(NOW - age), new Date(NOW - age));
}

// the jots go in through the Jot module itself, in a helper process that reads this sandbox's config and data
function jot(box: Box) {
  const script = `
    const jot = await import("./server/jot.ts");
    for (const seed of JSON.parse(process.env.SEED_JOTS)) {
      const made = seed.make === "agent" ? jot.agentCreate(seed.input, "juno") : jot.create({ ...seed.input, source: "typed" }, "Alex");
      if (seed.done) jot.update(made.id, { done: true });
    }
    process.exit(0);`;
  const clock = clockChild(); // (its writes are on the test clock too)
  execFileSync(process.execPath, [...clock.args, "--input-type=module", "-e", script], { cwd: REPO, stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, ...clock.env, BWOS_CONFIG: join(box.dir, "config.json"), BWOS_DATA: join(box.dir, "data"), NODE_ENV: "test", SEED_JOTS: JSON.stringify(JOTS) } });
}

export const demo: Demo = {
  config(cfg, box) {
    cfg.projects = { roots: [{ path: join(box.dir, "work", "Clients"), kind: "client" }, { path: join(box.dir, "work", "Ventures"), kind: "mine" },
      { path: join(box.dir, "work", "Not mounted"), kind: "client" }] };
    cfg.hermes = { api: "", profiles: [{ id: "default", name: "Juno" }, { id: "tomas", name: "Tomas" }, { id: "quiet", name: "Priya" }] };
    cfg.fleet = { hide: ["quiet"] };
  },
  seed(box) {
    const clients = join(box.dir, "work", "Clients"), mine = join(box.dir, "work", "Ventures");
    const harbor = folder(clients, "Harbor Street Bakery", { name: "Harbor Street Bakery", kind: "client", contact: "Nadia · (555) 010-0142", color: "#feb019", status: "active",
      notes: "Where it stands: the page is built and the copy is approved.\n\n" + "Photos of the three plates are the last piece. ".repeat(20).trim(), created: ago(24 * DAY), updated: ago(2 * H) });
    folder(clients, "Millbrook Signage", { name: "Millbrook Signage", kind: "client", contact: "Tomas", color: "#5b7bd6", status: "active", created: ago(40 * DAY), updated: ago(3 * DAY) });
    folder(clients, "Priya Care Plan", { name: "Care plan for Priya", kind: "client", color: "#3fa37a", status: "paused", created: ago(60 * DAY), updated: ago(20 * DAY) });
    folder(mine, "Lantern", null); // a folder nobody has saved yet: it shows as it is
    for (let i = 1; i <= 64; i++) {
      const name = `Old job ${String(i).padStart(2, "0")}`;
      mkdirSync(join(i <= 40 ? clients : mine, name), { recursive: true });
      writeFileSync(join(i <= 40 ? clients : mine, name, "project.json"), JSON.stringify({ name, kind: i <= 40 ? "client" : "mine", color: "#b8a04a", status: "done" }));
    }

    put(join(harbor, "Docs", "site-walk-notes.md"), `# Site walk\n\nThe oven stays on overnight. Door code is password: ${FAKE_KEY}\n`, 2 * H);
    put(join(harbor, "Docs", "menu-draft-v2.pdf"), "%PDF-1.4 made-up\n", 26 * H);
    mkdirSync(join(harbor, "Docs", "Paperwork"));
    put(join(harbor, "Docs", "Paperwork", "plate-prices.csv"), "plate,price\nhoney loaf,6\n", 3 * DAY);
    put(join(harbor, "Docs", "credentials.json"), `{"key":"${FAKE_KEY}"}`, H);
    writeFileSync(join(box.dir, "outside.md"), "not a project file\n");
    symlinkSync(join(box.dir, "outside.md"), join(harbor, "Docs", "linked-out.md"));
    put(join(harbor, "Web", "menu.html"), "<h1>Menu</h1>", 5 * H);
    put(join(harbor, "Assets", "Images", "2026-11-20_plate-one__studio.png"), "png", 4 * DAY);
    put(join(harbor, "Chats", "2026-11-20 Juno — Menu page copy.md"), "# Menu page copy\n\n**Alex:** Tighten the first line.\n\n**Juno:** Done. Three plates, one price each.\n", 2 * DAY);
    put(join(harbor, "Chats", "2026-11-18 Priya — Print run.md"), "# Print run\n\n**Priya:** The printer needs the file by Thursday.\n", 6 * DAY);
    const lantern = join(mine, "Lantern");
    for (let i = 1; i <= 45; i++) put(join(lantern, "Docs", `build-note-${String(i).padStart(2, "0")}.md`), `Build note ${i}\n`, i * H);

    const chat = (profile: string, session: string, title: string, file: string | null, last: number) => ({ project: "harbor-street-bakery", profile, session, createdAt: ago(last + H),
      briefedAt: ago(last + H), lastTurnAt: ago(last), title, file, titled: true, exportedAt: ago(last), exportError: null });
    mkdirSync(join(box.dir, "data"), { recursive: true });
    writeFileSync(join(box.dir, "data", "project-chats.json"), JSON.stringify({
      "default/20261120_101500_ab12cd": chat("default", "20261120_101500_ab12cd", "Menu page copy", "2026-11-20 Juno — Menu page copy.md", 2 * DAY),
      "quiet/20261118_090000_ef34ab": chat("quiet", "20261118_090000_ef34ab", "Print run", "2026-11-18 Priya — Print run.md", 6 * DAY),
    }));
    jot(box);
  },
  env: () => ({ TZ: "UTC" }),
};
