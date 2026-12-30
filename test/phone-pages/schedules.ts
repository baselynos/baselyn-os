// Made-up schedules for the Schedules phone page: a small crew's jobs in a fake Hermes home. One failed three times,
// one is paused, one has runs on file. Nothing here is real: the names, the key-shaped value and the channel are invented.
import "../clock-on.ts"; // (first: its made-up times are on the test clock, test/clock.ts)
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Demo } from "./demo.ts";

export const FAKE_KEY = "sk-ant-api03-MADEUPmadeupMADEUPmadeup0000";
const NOW = Date.now(), MIN = 60_000, H = 60 * MIN;
const at = (ms: number) => new Date(ms).toISOString().replace("Z", "+00:00");
const base = { skills: [], skill: null, model: null, provider: null, base_url: null, script: null, no_agent: false, context_from: null, repeat: { times: null, completed: 0 },
  enabled: true, state: "scheduled", paused_at: null, paused_reason: null, created_at: "2026-06-01T21:40:04+00:00", last_status: "ok", last_error: null,
  last_delivery_error: null, deliver: "local", origin: null, enabled_toolsets: null, workdir: null, failure_streak: 0, prompt: "" };
const every = (minutes: number) => ({ schedule: { kind: "interval", minutes, display: `every ${minutes}m` }, schedule_display: `every ${minutes}m` });

export const JOBS = [
  { ...base, id: "aaaaaaaaaaa1", name: "Morning bakery digest", ...every(24 * 60), deliver: "discord:111",
    prompt: `Read the Harbor Street Bakery inbox and write the morning digest. The scraper key is ${FAKE_KEY}.`,
    next_run_at: at(NOW + 5 * H), last_run_at: at(NOW - 19 * H), repeat: { times: null, completed: 66 } },
  { ...base, id: "bbbbbbbbbbb2", name: "Lantern order sweep", profile: "tomas", ...every(60),
    last_status: "error", last_error: `Traceback: push failed with token=${FAKE_KEY}`, failure_streak: 3,
    next_run_at: at(NOW + 20 * MIN), last_run_at: at(NOW - 40 * MIN) },
  { ...base, id: "ccccccccccc3", name: "Millbrook invoice labels", no_agent: true, script: "label_invoices.py", ...every(30),
    state: "paused", enabled: false, paused_at: at(NOW - 48 * H), paused_reason: "waiting on a new sign-in", next_run_at: null, last_run_at: at(NOW - 48 * H) },
  { ...base, id: "ddddddddddd4", name: "Flyer print check", profile: "tomas", ...every(120), next_run_at: at(NOW + 90 * MIN), last_run_at: null, last_status: null },
];

export const demo: Demo = {
  config(cfg) {
    cfg.hermes = { api: "", profiles: [{ id: "default", name: "Juno" }, { id: "tomas", name: "Tomas" }] };
  },
  seed(box) {
    const home = join(box.dir, "hermes"), out = join(home, "cron", "output", "aaaaaaaaaaa1");
    mkdirSync(out, { recursive: true });
    // stand-ins that list nothing, so this computer's own timers and crontab never show in the made-up OS
    mkdirSync(join(box.dir, "bin"));
    for (const tool of ["systemctl", "crontab"]) { writeFileSync(join(box.dir, "bin", tool), "#!/bin/sh\nexit 1\n"); chmodSync(join(box.dir, "bin", tool), 0o755); }
    writeFileSync(join(home, "cron", "jobs.json"), JSON.stringify({ jobs: JOBS, updated_at: at(NOW) }));
    writeFileSync(join(home, "config.yaml"), "timezone: ''\n");
    writeFileSync(join(home, "channel_directory.json"), JSON.stringify({ updated_at: at(NOW), platforms: { discord: [{ id: "111", name: "daily-digest", guild: "Sample crew", type: "channel" }] } }));
    const head = (t: string) => `# Cron Job: Morning bakery digest\n\n**Job ID:** aaaaaaaaaaa1\n**Run Time:** ${t}\n\n## Prompt\n\nWrite the digest.\n\n`;
    writeFileSync(join(out, "2026-11-24_15-01-11.md"), head("2026-11-24 15:01:11") + "## Response\n\n[SILENT]\n");
    writeFileSync(join(out, "2026-11-25_15-03-20.md"), head("2026-11-25 15:03:20") + `## Response\n\n[CRON_FAILURE] the inbox refused the key ${FAKE_KEY}\n`);
    writeFileSync(join(out, "2026-11-26_15-04-05.md"), head("2026-11-26 15:04:05") + "## Response\n\n# Morning digest\n\n1. **Nadia** asked about the Friday order.\n2. Priya confirmed the flyer proof.\n");
  },
  env: (box) => ({ BWOS_HERMES_HOME: join(box.dir, "hermes"), TZ: "UTC", PATH: `${join(box.dir, "bin")}:${process.env.PATH}` }),
};
