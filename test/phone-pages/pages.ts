// A made-up workspace for the Pages phone page: a welcome page with a page inside it, a reading list (a database with
// two views) whose rows link to a second database, a page filed in a project, and a long run of old notes so the list
// comes in two parts. Nothing here is real: the names and the key-shaped value are invented.
import "../clock-on.ts"; // (first: its made-up times are on the test clock, test/clock.ts)
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Box } from "../helpers.ts";
import type { Demo } from "./demo.ts";
import { clockChild } from "../clock.ts";

export const FAKE_KEY = "sk-ant-api03-MADEUPmadeupMADEUPmadeup0000";
const REPO = join(import.meta.dirname, "..", "..");

// the pages go in through the Pages module itself, in a helper process that reads this sandbox's config and data
const SCRIPT = `
  const pages = await import("./server/pages.ts");
  const key = process.env.SEED_KEY;
  const shelves = pages.create({ kind: "db", title: "Shelves", icon: "🗄️", schema: { props: [{ id: "shelfname001", name: "Name", type: "title" }], views: [{ id: "shelfview001", name: "Table", type: "table" }] } });
  const front = pages.createRow(shelves.id, { title: "Front counter" }), back = pages.createRow(shelves.id, { title: "Back office" });
  const reading = pages.create({ kind: "db", title: "Reading list", icon: "📚", schema: {
    props: [
      { id: "readname0001", name: "Name", type: "title" },
      { id: "readstatus01", name: "Status", type: "status", options: [{ id: "optqueue0001", name: "To read", color: "grey" }, { id: "optreading01", name: "Reading", color: "blue" }, { id: "optdone00001", name: "Done", color: "green" }] },
      { id: "readdue00001", name: "Due", type: "date" },
      { id: "readpages001", name: "Page count", type: "number" },
      { id: "readloved001", name: "Loved it", type: "checkbox" },
      { id: "readlink0001", name: "Where to buy", type: "url" },
      { id: "readnotes001", name: "Notes", type: "text" },
      { id: "readshelf001", name: "Shelf", type: "relation", to: shelves.id },
    ],
    views: [{ id: "readview0001", name: "Everything", type: "table" },
      { id: "readview0002", name: "Reading now", type: "list", filter: [{ prop: "readstatus01", op: "is", values: ["optreading01"] }] }],
  } });
  pages.createRow(reading.id, { title: "Bread at home", values: { readstatus01: "optreading01", readdue00001: "2026-12-04", readpages001: 320, readloved001: true, readlink0001: "https://books.example/bread", readnotes001: "Start at <b>chapter 3</b>. The shop login is token=" + key, readshelf001: [front.id] },
    body: [{ type: "h2", text: "Why read it" }, { type: "text", text: "Nadia swears by the overnight loaf." }] });
  pages.createRow(reading.id, { title: "Running a small shop", values: { readstatus01: "optqueue0001", readpages001: 210, readshelf001: [back.id] } });
  pages.createRow(reading.id, { title: "The sign painter", values: { readstatus01: "optdone00001", readloved001: false } });
  for (let i = 1; i <= 62; i++) pages.createRow(reading.id, { title: "Trade magazine " + String(i).padStart(2, "0"), values: { readstatus01: "optqueue0001" } });
  const start = pages.create({ title: "Start here", icon: "👋" });
  const list = pages.create({ parent: start.id, title: "Opening checklist", body: [{ type: "todo", checked: true, text: "Lights on" }, { type: "todo", text: "Oven to 450" }] });
  pages.update(start.id, { fav: true, body: [
    { type: "h1", text: "Welcome🥐👩‍🍳🇺🇸1️⃣" }, { type: "text", text: "Read <b>this</b> first. The door code is password: " + key },
    { type: "bullet", text: "Mornings start with the checklist" }, { type: "pagelink", page: list.id }, { type: "dbview", db: reading.id },
  ] });
  pages.create({ title: "Menu ideas", project: "harbor-street-bakery", body: [{ type: "text", text: "Three plates for spring." }] });
  pages.create({ title: "" });
  for (let i = 1; i <= 60; i++) pages.create({ title: "Old note " + String(i).padStart(2, "0") });
  process.exit(0);`;
function seedPages(box: Box) {
  const clock = clockChild(); // (its writes are on the test clock too)
  execFileSync(process.execPath, [...clock.args, "--input-type=module", "-e", SCRIPT], { cwd: REPO, stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, ...clock.env, BWOS_CONFIG: join(box.dir, "config.json"), BWOS_DATA: join(box.dir, "data"), NODE_ENV: "test", SEED_KEY: FAKE_KEY } });
}

export const demo: Demo = {
  config(cfg, box) {
    cfg.features.pages = true;
    cfg.projects = { roots: [{ path: join(box.dir, "work", "Clients"), kind: "client" }] };
  },
  seed(box) {
    mkdirSync(join(box.dir, "work", "Clients", "Harbor Street Bakery"), { recursive: true });
    seedPages(box);
  },
  env: () => ({ TZ: "UTC" }),
};
