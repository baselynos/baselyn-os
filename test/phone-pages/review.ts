// A made-up overnight review for the Overnight review phone page, in the file the OS itself keeps it in
// (data/review.json): two things to fix, one waiting on the owner, three worth a look, one put away. Nothing here is
// real: the jobs, the error text and the key-shaped value are invented, and no check is run (the next one is "at 23:59").
import "../clock-on.ts"; // (first: its made-up times are on the test clock, test/clock.ts)
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dayOf } from "../../src/lib/family.ts";
import type { Demo } from "./demo.ts";
import { demo as schedules } from "./schedules.ts";
import { demo as skills } from "./skills.ts";

export const FAKE_KEY = "sk-ant-api03-MADEUPmadeupMADEUPmadeup0000";
export const TZ = "America/Los_Angeles";
const NOW = Date.now();
const note = (title: string) => ({ profile: "tomas", text: `From this morning's overnight review: ${title}.` });

export const FINDINGS = [
  { id: "job:hermes/default.bbbbbbbbbbb2", area: "jobs", level: "fix", title: "Lantern order sweep failed 3 times in a row", detail: `Traceback: push failed with token=${FAKE_KEY}`,
    link: "/?crew=schedules&job=hermes%2Fdefault.bbbbbbbbbbb2", ask: note("Lantern order sweep failed 3 times in a row") },
  { id: "signin:codex", area: "signins", level: "fix", title: "Codex is signed out", detail: "Signed out. Studio images and anything set to Codex fail until it's signed in again.", link: "/?view=settings&section=signins", ask: null },
  { id: "approvals:waiting", area: "approvals", level: "look", title: "2 approvals waiting", detail: "An agent is waiting on your OK before it goes on.", link: "/?crew=approvals", ask: null },
  { id: "skills:tomas", area: "skills", level: "look", title: "Tomas has 7 skills nobody has used in 30 days", detail: "Of 31. The longest unused: flyer-proof, label-print, order-recap, menu-photo.",
    link: "/?crew=skills&profile=tomas", ask: note("Tomas has 7 skills nobody has used in 30 days") },
  { id: "spend:week", area: "spend", level: "look", title: "AI use is up 62% this week", detail: "About $352 at API prices, against $217 the week before; most of the rise is lantern-large.", link: "/?crew=usage", ask: note("AI use is up 62% this week") },
  { id: "storage:disk", area: "storage", level: "look", title: "This machine's disk is nearly full", detail: "11.4 GB free of 240 GB.", link: null, ask: note("This machine's disk is nearly full") },
  { id: "storage:library", area: "storage", level: "look", title: "A finding that was put away", detail: "It is not shown.", link: null, ask: null },
];
const CHECKED = [...["jobs", "asks", "approvals", "skills", "spend", "storage", "updates", "agent"].map((area) => ({ area, ok: true, note: "clear" })), { area: "signins", ok: false, note: `spawn ENOENT ${FAKE_KEY}` }];

/** `findings`: what the morning found (`null` = an OS that has not made a review yet). */
export const demoWith = (findings: object[] | null = FINDINGS): Demo => ({
  config(cfg) {
    cfg.hermes = { api: "", profiles: [{ id: "default", name: "Juno" }, { id: "tomas", name: "Tomas" }] };
    cfg.jot = { timezone: TZ };
    cfg.review = { at: "23:59" };
  },
  seed(box) {
    mkdirSync(join(box.dir, "data"), { recursive: true });
    mkdirSync(join(box.dir, "hermes", "plugins", "owner-action-center"), { recursive: true }); // (so this OS has Approvals to link to)
    // the job and the agent's skills the findings name are really there, so the links a finding carries lead somewhere
    schedules.seed!(box);
    skills.seed!(box);
    if (!findings) return;
    const made = { day: dayOf(NOW, TZ), at: new Date(NOW - 20 * 60_000).toISOString(), findings, checked: CHECKED };
    const last = (findings as { level: string; title: string; detail: string }[]).at(-1);
    writeFileSync(join(box.dir, "data", "review.json"), JSON.stringify({ latest: made, history: [made],
      away: findings === FINDINGS && last ? { "storage:library": { until: NOW + 86_400_000, sig: `${last.level}|${last.title}|${last.detail}` } } : {} }));
  },
  env: (box) => ({ ...schedules.env!(box), BWOS_HERMES_HOME: join(box.dir, "hermes"), HOME: join(box.dir, "hermes"), TZ: "UTC", OPENROUTER_API_KEY: "", BWOS_SPEND_PY: "false" }),
});
export const demo = demoWith();
