// A made-up student's term for the School phone page: two classes added by hand, with late, due-today, coming and
// finished assignments, one with instructions, a handout and work in its folder, and a long run of readings so the list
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

// the classes go in through the School module itself, in a helper process that reads this sandbox's config and data
const SCRIPT = `
  import { mkdirSync, writeFileSync } from "node:fs";
  import { join } from "node:path";
  const school = await import("./server/school.ts");
  const H = 3_600_000, at = (hours) => new Date(Date.now() + hours * H).toISOString(), key = process.env.SEED_KEY;
  const bio = school.createCourse({ name: "Intro to Biology", code: "BIO 110", term: "Fall" }), art = school.createCourse({ name: "Drawing One", code: "ART 101", term: "Fall" });
  const add = (course, name, hours, more = {}) => school.createAssignment({ courseId: course.id, name, dueAt: hours === null ? null : at(hours), ...more }).assignment;
  const lab = add(bio, "Lab report: yeast and sugar", 30, { points: 50, instructions: "Write up the yeast lab.\\n\\nUse the template from class. The portal password is password: " + key });
  add(bio, "Chapter 4 quiz", -50, { points: 10 });
  add(art, "Still life in charcoal", 3, { points: 100 });
  add(art, "Sketchbook check", null);
  const done = add(bio, "Syllabus scavenger hunt", -200, { points: 5 });
  school.patchAssignment(done.id, { done: true });
  school.patchAssignment(lab.id, { notes: "Ask Priya for the photos." });
  for (let i = 1; i <= 62; i++) add(bio, "Reading " + String(i).padStart(2, "0"), 24 * (10 + i));
  const folder = school.detail(lab.id).folderAbs;
  mkdirSync(join(folder, "From class"), { recursive: true }); mkdirSync(join(folder, "My work"), { recursive: true });
  writeFileSync(join(folder, "From class", "Lab template.md"), "# Lab template\\n\\nHypothesis, method, results. The answer key is token=" + key + "\\n");
  writeFileSync(join(folder, "My work", "Yeast lab draft.md"), "# Yeast lab\\n\\nThe warm jar rose fastest.\\n");
  writeFileSync(join(folder, "My work", "credentials.json"), "{}");
  process.exit(0);`;
function seedSchool(box: Box) {
  const clock = clockChild(); // (its writes are on the test clock too)
  execFileSync(process.execPath, [...clock.args, "--input-type=module", "-e", SCRIPT], { cwd: REPO, stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, ...clock.env, BWOS_CONFIG: join(box.dir, "config.json"), BWOS_DATA: join(box.dir, "data"), NODE_ENV: "test", SEED_KEY: FAKE_KEY } });
}

/** `inFiles`: the School folder sits inside a Files workspace, so a phone can be handed its files. */
export const demoWith = (inFiles: boolean): Demo => ({
  config(cfg, box) {
    cfg.features.school = true;
    cfg.jot = { timezone: "America/Los_Angeles" };
    cfg.workspaces = [{ name: "Study", path: join(box.dir, "study") }];
    cfg.school = { root: inFiles ? join(box.dir, "study", "School") : join(box.dir, "elsewhere", "School") };
  },
  seed(box) {
    mkdirSync(join(box.dir, "study", "School"), { recursive: true });
    mkdirSync(join(box.dir, "elsewhere", "School"), { recursive: true });
    seedSchool(box);
  },
  env: () => ({ TZ: "UTC" }),
});
export const demo = demoWith(true);
