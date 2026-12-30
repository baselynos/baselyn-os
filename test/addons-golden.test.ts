// Golden record of how the OS decides what's on, who may do what, what demo mode and Help show, and what the crew's tools
// are, taken from main before the add-on move (main becomes the standard OS, his own areas move to
// his branch as addons/<id>/). Moving an area into an add-on must change none of it: same switches, same absent areas,
// same routes behind each switch, same sign-in answers, same demo samples, same Help topics, same agent actions.
// Since main let the add-ons go (plan Phase D, 2026-11-17) the record is the standard OS's alone; a branch with add-ons
// has switches of its own, so there it stands aside (below).
// Regenerate only on purpose: BWOS_GOLDEN_WRITE=1 node --test test/addons-golden.test.ts
import "./bruce-page.ts"; // The owner's own OS, as his server writes it into the page: before anything from src/
import { after, mock, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_KEY, TOKEN, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { FEATURE_KEYS, featureOff, resolveFeatures, type Features } from "../src/lib/instance-defs.ts";

// The demo samples are dated around today, some when they're first loaded: the clock is held at one moment before they are.
mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-16T20:00:00Z") });
const { DEMO_SAMPLE_GETS, demoRoute } = await import("../src/lib/demo-api.ts");
const { HELP_TOPICS, LESSON_AREAS } = await import("../src/lib/help-topics.ts");
const { getFeatures, setFeatures } = await import("../src/lib/instance.ts");
mock.timers.reset();

const FILE = join(import.meta.dirname, "fixtures", "addons-golden.json");
const WRITE = process.env.BWOS_GOLDEN_WRITE === "1";
const golden: Record<string, unknown> = WRITE || !existsSync(FILE) ? {} : JSON.parse(readFileSync(FILE, "utf8"));
const got: Record<string, unknown> = {};
const check = (key: string, value: unknown) => {
  got[key] = value;
  if (!WRITE) assert.deepEqual(value, golden[key], `${key} changed from the golden record`);
};
// Pages' sample blocks get fresh random ids (pages-model.ts newId) each load, and some lists are ordered by them: an id
// reads as one placeholder (the samples' own dm… ids stay) and a list is compared as a set
const canon = (v: unknown): unknown =>
  typeof v === "string" ? (/^(?!dm)[a-z0-9]{12}$/.test(v) ? "<id>" : v)
    : Array.isArray(v) ? v.map(canon).map((x) => JSON.stringify(x)).sort()
      : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [/^(?!dm)[a-z0-9]{12}$/.test(k) ? "<id>" : k, canon(x)]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
        : v;
// The record guards main while areas move into add-ons. A branch with switches of its own isn't what
// it recorded, so there it stands aside; a switch MISSING from the record's list still fails, so a move can't lose one.
const recorded = Object.keys((golden["registry.defaults"] ?? {}) as Record<string, boolean>);
const extra = recorded.length && !WRITE ? FEATURE_KEYS.filter((k) => !recorded.includes(k)) : [];
const SKIP = extra.length ? `this branch has switches of its own (${extra.join(", ")}); the golden record guards main` : undefined;
const golden_test = (name: string, fn: () => unknown) => test(name, { skip: SKIP }, fn);
const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(canon(v ?? null))).digest("hex").slice(0, 16);

// One path per kind of route, every area's (the ones leaving main too), the sign-in lists' own, and the core's.
const PATHS = [
  "/os/api/me", "/os/api/health", "/os/api/config", "/os/api/features", "/os/api/notify", "/os/api/notify/stream", "/os/api/notify/settings",
  "/os/api/projects", "/os/api/project-chats", "/os/api/jot", "/os/jot/share", "/os/api/jot/summary",
  "/os/api/finance/overview", "/os/api/finance/plan", "/os/api/finance/sim", "/os/api/invoices", "/os/api/quotes/x",
  "/os/api/finance/invoices/x/file", "/os/api/agent/finance",
  "/os/api/office/recent", "/os/api/signer/x", "/os/api/agent/pdf/fields",
  "/os/api/pages", "/os/api/agent/pages", "/os/api/school", "/os/api/agent/school",
  "/os/api/family/month", "/os/api/family/ideas/x/accept", "/os/api/family/wishes", "/os/api/family/wishes/x/drop", "/os/api/family-sync/x", "/os/api/agent/family",
  "/os/api/spaces", "/os/api/gov", "/os/api/agent/gov", "/os/api/leads", "/os/api/agent/leads/crm", "/os/api/leads/phone", "/os/api/leads/desk/dial",
  "/os/api/team/home", "/os/api/team/desk", "/os/api/team/leads", "/os/api/team/lessons", "/os/api/team/bids", "/os/api/team/times", "/os/api/team/numbers", "/os/api/team/team",
  "/os/api/team/report/x", "/os/api/team/lessons/a/b", "/os/api/team/desk/call", "/os/api/team/desk/call/x/undo", "/os/api/team/desk/book", "/os/api/team/desk/send",
  "/os/api/team/phone", "/os/api/team/phone/dial/x", "/os/api/team/phone/me", "/os/api/team/desk/dial", "/os/api/agent/team-sync/calls", "/os/api/agent/team-sync/phone",
  "/os/api/knowledge/search", "/os/api/signups", "/os/api/signups/summary", "/os/api/signups/export.csv", "/os/api/signups/partners/3/qr.svg", "/os/api/intake",
  "/os/api/youtube/jobs", "/os/api/agent/youtube", "/os/api/music", "/os/api/agent/music", "/os/api/content", "/os/api/agent/content", "/os/api/ig", "/os/api/boards", "/os/api/previews/x", "/os/share/x",
  "/os/api/taskings", "/os/api/missions", "/os/api/fleet", "/os/api/schedules", "/os/api/approvals", "/os/api/usage", "/os/api/spend", "/os/api/agent/usage", "/os/api/rooms", "/os/api/crew/search", "/os/api/crew/complete", "/os/api/channels", "/os/api/agent/channels",
  "/os/api/comms/default/sessions/x/project", "/os/api/comms/profiles", "/os/api/asks", "/os/api/agent/asks", "/os/api/agent/crew",
  "/os/api/agent/images", "/os/api/studio/motion", "/os/api/studio/tools", "/os/api/tts", "/os/api/agent/voice", "/os/api/studio/songs", "/os/api/agent/songs", "/os/api/studio/video", "/os/api/studio",
  "/os/api/files/workspaces", "/os/api/library", "/os/api/agent/library", "/os/api/services", "/os/api/vps-traffic", "/os/api/agent/sites", "/os/browser/ws", "/os/agent-browser/view/x",
  "/os/api/vault/x", "/os/api/pty", "/os/pty", "/os/api/spotify", "/os/api/atlas/calendar",
  "/os/api/signins", "/os/api/connect", "/os/api/agent/actions", "/", "/os/login",
];
const ROLES = ["owner", "caller", "viewer", "family"] as const;

golden_test("which switch each route belongs to", () => {
  const allOff = Object.fromEntries(FEATURE_KEYS.map((k) => [k, false])) as Features;
  check("routes.allOff", Object.fromEntries(PATHS.map((p) => [p, featureOff(p, allOff)])));
  check("routes.defaults", Object.fromEntries(PATHS.map((p) => [p, featureOff(p, resolveFeatures())])));
  check("registry.defaults", resolveFeatures());
});

golden_test("who may make which request", async () => {
  const dir = (await sandbox()).dir; // people.ts reads the config when it's first imported
  process.env.BWOS_CONFIG = join(dir, "config.json");
  process.env.BWOS_DATA = join(dir, "data");
  const people = await import("../server/people.ts");
  const out: Record<string, string> = {};
  for (const role of ROLES) for (const method of ["GET", "POST"]) {
    out[`${role} ${method}`] = PATHS.map((p) => (people.may({ name: role, role } as any, method, p) ? "1" : "0")).join("");
  }
  check("may", out);
});

golden_test("demo mode's samples and Help's topics", () => {
  mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-16T20:00:00Z") });
  const answer = (method: string, p: string) => { try { const a = demoRoute(method, p, method === "GET" ? undefined : {}); return `${a.status} ${hash(a.json ?? a.body)}`; } catch (e: any) { return `throws ${e.name}`; } };
  setFeatures({ ...getFeatures(), school: true, pages: true, music: true, family: true, signups: true, intake: true });
  check("demo.sampleGets", [...DEMO_SAMPLE_GETS].sort()); // a set: an add-on's samples are listed after the core's
  check("demo.answers", Object.fromEntries([...DEMO_SAMPLE_GETS, ...PATHS].map((p) => [p, answer("GET", p)])));
  check("demo.writes", Object.fromEntries(PATHS.map((p) => [p, answer("POST", p)])));
  mock.timers.reset();
  check("help.topics", HELP_TOPICS.map((t: any) => `${t.id} ${t.area} ${(t.needs ?? []).join(",")} ${(t.for ?? []).join(",")}`));
  check("help.lessonAreas", LESSON_AREAS);
});

// Three OSes as they're set up today: the owner's own (no instance block), Robin's (the Atlas layout) and Kira's (a family
// copy, Music and Pages on, Finance, Missions and Schedules off).
const OSES: Record<string, { cfg: (c: any, dir: string) => void; env?: Record<string, string> }> = {
  bruce: {
    cfg: (c, dir) => {
      c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Mira" }, { id: "apollo", name: "Apollo" }] };
      c.agentFiles = { root: join(dir, "agents") };
      c.family = { calendar: "family@test.example", python: join(dir, "no-python-here") };
      c.kb = { command: join(dir, "no-kb-here") };
      c.phone = { number: "(619) 555-0199" };
    },
  },
  calendarOs: {
    cfg: (c) => {
      c.instance = { product: "Sample OS", owner: "Alex", brand: "Sample", short: "OS", pronoun: "they" };
      c.features = { calendar: true, school: true };
      c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Nova" }] };
    },
  },
  kira: {
    cfg: (c) => {
      c.instance = { product: "Kira OS", owner: "Kira", pronoun: "she" };
      c.family = { replica: true };
      c.features = { music: true, pages: true, finance: false, missions: false, schedules: false };
      c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Alix" }] };
    },
    env: { BWOS_FAMILY_SYNC_KEY: "k".repeat(32) },
  },
};
const servers: ChildProcess[] = [];
after(async () => { for (const s of servers) await stop(s); });

for (const [name, os] of Object.entries(OSES)) {
  golden_test(`what ${name}'s OS has on, and what its crew can do`, async () => {
    const box: Box = await sandbox();
    mkdirSync(join(box.dir, "agents"), { recursive: true });
    mkdirSync(join(box.dir, "hermes"), { recursive: true });
    configure(box, (c) => os.cfg(c, box.dir));
    const srv = await start(box, { BWOS_HERMES_HOME: join(box.dir, "hermes"), ...(os.env ?? {}) });
    servers.push(srv);
    const get = async (p: string, agent = false) => {
      const r = await fetch(box.base + p, { headers: agent ? { authorization: `Bearer ${AGENT_KEY}` } : { cookie: `bwos=${TOKEN}` } });
      return r.json() as Promise<any>;
    };
    const f = await get("/os/api/features");
    check(`${name}.features`, { features: f.features, absent: [...f.absent].sort(), locked: f.locked, registry: f.registry.map((d: any) => `${d.id}:${d.group}:${d.default}:${d.needs ?? ""}`) });
    const cfg = await get("/os/api/config");
    check(`${name}.instance`, { instance: cfg.instance, absent: [...(cfg.absent ?? [])].sort(), layout: cfg.layout ?? null });
    check(`${name}.loops`, ((await get("/os/api/health")).loops as string[]).sort());
    check(`${name}.actions`, ((await get("/os/api/agent/actions", true)).actions as any[]).map((a) => a.name).sort());
  });
}

test("write the golden record (BWOS_GOLDEN_WRITE=1 only)", () => {
  if (!WRITE) return;
  mkdirSync(join(import.meta.dirname, "fixtures"), { recursive: true });
  writeFileSync(FILE, JSON.stringify(got, null, 1) + "\n");
});
