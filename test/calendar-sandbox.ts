import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, realpathSync, chmodSync } from "node:fs";
import { join, resolve } from "node:path";
import { sandbox, configure, TOKEN, AGENT_KEY, stop, client } from "./helpers.ts";
import { FEATURE_KEYS } from "../src/lib/instance-defs.ts";

const root = resolve(import.meta.dirname, "..");
const NET = process.allowedNodeEnvironmentFlags.has("--allow-net") ? ["--allow-net"] : [];

export async function calendarSandbox(skin?: string, options: { calendar?: boolean; authOff?: boolean; imports?: string } = {}) {
  const box = await sandbox();
  const home = join(box.dir, "home");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  mkdirSync(join(box.dir, "data"), { mode: 0o700 });
  configure(box, (c) => {
    c.instance = { product: "Sample OS", owner: "Alex", brand: "Sample", short: "OS", agent: "Helper", agentProfile: "default", agentId: "helper", pronoun: "they", profiles: [{ id: "default", name: "Helper" }], nav: ["command", "agents", "school", "office", "files", "browser"] };
    c.mira = { exec: "local", ledger: join(box.dir, "ledger"), ssh: "", missionControl: "http://127.0.0.1:9", financeOS: "" };
    c.jot = { timezone: "America/Los_Angeles", remind: { enabled: false }, discord: { enabled: false } };
    c.hermes = { api: "", profiles: [] };
    c.features = { ...Object.fromEntries(FEATURE_KEYS.map((k) => [k, false])), calendar: options.calendar ?? true, crew: true, jot: true, spaces: true, office: true, files: true, web: true };
    c.featuresLocked = [];
    c.spaces = true;
    c.calendar = { google: { personal: "owner@example.invalid", work: "work@example.invalid" } };
    c.services = [];
    if (skin) c.skin = skin;
  });
  const realBox = realpathSync(box.dir);
  const env: Record<string, string> = {
    PATH: process.env.PATH!, SHELL: "/bin/bash", HOME: join(realBox, "home"), TMPDIR: realBox, NODE_ENV: "test",
    BWOS_CONFIG: join(realBox, "config.json"), BWOS_DATA: join(realBox, "data"),
    BWOS_TOKEN: options.authOff ? "" : TOKEN,
    BWOS_USERS: options.authOff ? "" : "viewer:viewer:fixture-viewer-00000000000000000000,caller:caller:fixture-caller-00000000000000000000,family:family:fixture-family-00000000000000000000",
    BWOS_AGENT_KEYS: `mira:${AGENT_KEY}`, BWOS_HERMES_HOME: join(realBox, "home", ".hermes"),
    BWOS_BOOKING_URL: "http://127.0.0.1:9", BWOS_SHAZAM: "off", BWOS_DEEZER: "http://127.0.0.1:9",
    BWOS_DIST: join(root, "dist"), BWOS_SERVE_UI: "1",
  };
  if (options.imports) env.BWOS_CALENDAR_IMPORTS = options.imports;
  const allow = [...new Set([root, realpathSync(join(root, "node_modules")), box.dir, realBox, ...(options.imports ? [resolve(options.imports, ".."), options.imports] : []), "/bin/bash", "/usr/bin/bash", "/usr/share", "/etc/ssl", "/proc/self"])];
  if (skin) allow.push(skin);
  const writeAllow = [...new Set([box.dir, realBox])];
  const args = ["--permission", ...allow.sort((a, b) => a.length - b.length).map((p) => "--allow-fs-read=" + p), ...writeAllow.map((p) => "--allow-fs-write=" + p), ...NET, "--allow-addons", "--allow-worker", "--import", join(root, "test/calendar-fence.ts"), "server/index.ts"];
  const child = spawn(process.execPath, args, { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  child.stdout!.on("data", (d) => log += d);
  child.stderr!.on("data", (d) => log += d);
  (child as any).bwosLog = () => log;
  for (let i = 0; i < 600; i++) {
    if (child.exitCode !== null) throw Error(log);
    try {
      const r = await fetch(box.base + "/os/api/health", { headers: { cookie: `bwos=${TOKEN}` } });
      if (r.ok) return { box, child, home, log: () => log, client: client(box) };
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  await stop(child);
  throw Error("Fixture server did not become ready: " + log);
}

export function importedFixture(title = "Fixture reference term date") {
  return {
    version: 1,
    generatedAt: "2026-11-06T17:00:00Z",
    sources: [
      { id: "term-upload", label: "Academic calendar · fixture", kind: "school-upload", status: "uploaded", detail: "Synthetic isolated fixture." },
      { id: "email-personal", label: "Personal date snapshot · fixture", kind: "email", status: "uploaded", detail: "Synthetic bounded review snapshot." },
    ],
    events: [
      { id: "fixture-ref", sourceId: "term-upload", title, start: "2026-11-06", end: "2026-11-08", allDay: true, category: "confirmed", busy: true },
      { id: "fixture-mail", sourceId: "email-personal", title: "Fixture proposed appointment", start: "2026-11-06T14:00:00-08:00", end: "2026-11-06T14:30:00-08:00", allDay: false, category: "confirmed", busy: true, description: "Proposal only; nothing booked." },
    ],
  };
}

export function installFixture(box: Awaited<ReturnType<typeof sandbox>>, data: any = importedFixture()) {
  const p = join(box.dir, "data/calendar-imports.json");
  writeFileSync(p, JSON.stringify(data), { mode: 0o600 });
  chmodSync(p, 0o600);
}

export { TOKEN, AGENT_KEY, stop };
