// Made-up approvals for the Approvals phone page: a fake Hermes home with a stand-in for the approvals plugin
// (test/fixtures/oac-routing.py), its store seeded the way the plugin writes it, and a few asks from a made-up crew.
// Two requests wait (their "agent" is a small process holding each request's lock, as a waiting agent does; it ends
// by itself when the throwaway OS is cleaned up). Nothing here is real: names, commands and the key are invented.
import "../clock-on.ts"; // (first: its made-up times are on the test clock, test/clock.ts)
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Demo } from "./demo.ts";

export const FAKE_KEY = "sk-ant-api03-MADEUPmadeupMADEUPmadeup0000";
const REPO = resolve(import.meta.dirname, "..", ".."), NOW = Date.now() / 1000;
const iso = (secondsAgo: number) => new Date((NOW - secondsAgo) * 1000).toISOString();
const oa = (n: number) => "OA-" + n.toString(16).toUpperCase().padStart(24, "A");
export const IDS = { bakery: oa(1), key: oa(2), left: oa(3), allowed: oa(4), declined: oa(5), ranOut: oa(6), closed: oa(7) };
const primary = (action: string, why: string, impact: string, command: string) =>
  `Approval requested\nAction: ${action}\nImpact: ${impact}\nWhy this paused: ${why}\nExact command (secrets redacted):\n    ${command}\nApprove once: use the agent's /approve\nDeny: use the agent's /deny`;
const details = (action: string, why: string, impact: string, command: string) =>
  `Approval details\nRequested operations: ${action}\nImpact: ${impact}\nWhy this paused: ${why}\nExact command (secrets redacted):\n    ${command.split("\n").join("\n    ")}\nRecovery/backup: unknown unless the command itself makes one.\n`;

type Seed = { id: string; ago: number; left: number; status?: string; resolver?: string; action: string; why: string; impact: string; command: string; discord?: string | null; imessage?: string | null; answered?: [surface: string, choice: string, ago: number]; consumed?: number };
const REQUESTS: Seed[] = [
  { id: IDS.bakery, ago: 120, left: 480, action: "Restart the Harbor Street Bakery order sync.", why: "Juno wants the new price list loaded", impact: "the order sync stops for a few seconds", command: "systemctl --user restart bakery-sync" },
  { id: IDS.key, ago: 400, left: 200, imessage: "sent", action: "Upload the Lantern flyer proofs.", why: "the upload needs a sign-in", impact: "files leave this computer",
    command: `curl -H 'Authorization: Bearer ${FAKE_KEY}' -T proofs.zip https://files.example.test/lantern` },
  { id: IDS.left, ago: 30, left: 570, action: "Clear the Millbrook scratch folder.", why: "it is over its size limit", impact: "files are deleted", command: "rm -r scratch/millbrook" },
  { id: IDS.allowed, ago: 3600, left: -3000, status: "consumed_approved", resolver: "discord", answered: ["discord", "once", 3560], consumed: 3555,
    action: "Install the label printer driver.", why: "the invoice labels need it", impact: "a new program is installed", command: "apt-get install -y label-driver" },
  { id: IDS.declined, ago: 7200, left: -6600, status: "denied", resolver: "os", answered: ["os", "deny", 7100],
    action: "Send the Friday order to the supplier.", why: "it sends a message outside", impact: "an email goes out", command: "send-order --to supplier --week friday" },
  { id: IDS.ranOut, ago: 90_000, left: -89_400, status: "expired", action: "Rotate the backup drive.", why: "it runs as an administrator", impact: "backups pause", command: "backup rotate" },
  { id: IDS.closed, ago: 100_000, left: -99_400, status: "cancelled", action: "Rebuild the photo index.", why: "it uses a lot of memory", impact: "the computer slows down", command: "photo-index --rebuild" },
];
const ASKS = [
  { id: "ASK-0000000A", agent: "tomas", profile: "tomas", kind: "question", title: "Which flyer size goes to print?", detail: "The proof came back in two sizes. The small one is cheaper by the hundred.",
    choices: ["Half sheet", "Full sheet"], created_at: iso(900), status: "waiting", discord: "https://discord.com/channels/111/222/333" },
  { id: "ASK-0000000B", agent: "priya", profile: "priya", kind: "go", title: "Go on the Millbrook invoice run?", detail: "Twelve invoices are drafted and checked. " + "Each one was matched to its order. ".repeat(60),
    created_at: iso(5000), status: "answered", answer: "go", answered_at: iso(4800) },
  { id: "ASK-0000000C", agent: "tomas", profile: "tomas", kind: "question", title: "What do I call the new sign-up sheet?", detail: "", created_at: iso(20_000), status: "answered",
    answer: "Harbor Street tasting night", answered_at: iso(19_000) },
  { id: "ASK-0000000D", agent: "priya", profile: "priya", kind: "go", title: "Go on the old menu clean-up?", detail: "", created_at: iso(200_000), status: "closed", note: "settled on Discord", closed_at: iso(190_000) },
];
/** More answered requests, for the long list (the OS keeps the last 50 requests and the last 30 asks). */
const MANY: Seed[] = Array.from({ length: 60 }, (_, i) => ({ id: oa(100 + i), ago: 300_000 + i * 600, left: -(299_400 + i * 600), status: "consumed_approved", resolver: "discord",
  answered: ["discord", "once", 299_900 + i * 600] as [string, string, number], action: `Sample request ${String(i + 1).padStart(2, "0")}.`, why: "a sample", impact: "nothing", command: "true" }));

const CONFIG = (store: string, mode: string) => `model:\n  default: sample\napprovals:\n  mode: ${mode}\n  timeout: 600\nsecurity:\n  approval:\n    transport: owner-action-center\nplugins:\n  enabled:\n  - owner-action-center\nowner_action_center:\n  store: ${store}\n`;

/** `more.none`: an OS whose agent asks through this OS but has asked nothing yet. `more.off`: approvals switched off for the agent. */
export const demoWith = (more: { none?: boolean; off?: boolean; many?: boolean } = {}): Demo => ({
  config(cfg) { cfg.hermes = { api: "", profiles: [{ id: "default", name: "Juno" }, { id: "tomas", name: "Tomas" }, { id: "priya", name: "Priya" }] }; },
  seed(box) {
    const home = join(box.dir, "hermes"), store = join(home, "owner_action_center_v2"), plugin = join(home, "plugins", "owner-action-center");
    const python = execFileSync("python3", ["-c", "import sys; print(sys.executable)"], { encoding: "utf8" }).trim();
    mkdirSync(plugin, { recursive: true });
    mkdirSync(join(home, "hermes-agent", "venv", "bin"), { recursive: true });
    copyFileSync(join(REPO, "test", "fixtures", "oac-routing.py"), join(plugin, "routing.py"));
    symlinkSync(python, join(home, "hermes-agent", "venv", "bin", "python"));
    writeFileSync(join(home, "config.yaml"), CONFIG(store, more.off ? "off" : "smart"));
    // the store as the plugin itself makes it
    execFileSync(python, ["-I", "-B", "-c", `import importlib.util as u; s=u.spec_from_file_location("r", ${JSON.stringify(join(plugin, "routing.py"))}); m=u.module_from_spec(s); s.loader.exec_module(m); m.Store(${JSON.stringify(store)})`]);
    if (more.none || more.off) return;
    const db = new DatabaseSync(join(store, "routing.sqlite3"));
    for (const [n, r] of [...REQUESTS, ...(more.many ? MANY : [])].entries()) {
      db.prepare("insert into routing_requests (id, request_id, digest, created, expires, status, primary_text, details, discord, imessage, resolver, consumed, presented) values (?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(r.id, `request-${n}`, `digest-${n}`, NOW - r.ago, NOW + r.left, r.status ?? "pending", primary(r.action, r.why, r.impact, r.command), details(r.action, r.why, r.impact, r.command),
          r.discord === undefined ? "sent:1" : r.discord, r.imessage ?? null, r.resolver ?? null, r.consumed ? NOW - r.consumed : null, NOW - r.ago + 1);
      if (r.answered) db.prepare("insert into routing_events values (?,?,?,?,?)").run(r.answered[0], `event-${n}`, r.id, r.answered[1], NOW - r.answered[2]);
    }
    db.close();
    // two agents still wait (they hold their request's lock); the third request's agent has gone
    writeFileSync(join(store, `${IDS.left}.lock`), "");
    const holder = "import fcntl,os,sys,time\nfs=[open(p,'wb') for p in sys.argv[2:]]\nfor f in fs: fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)\nt=time.time()\nwhile os.path.isdir(sys.argv[1]) and time.time()-t<900: time.sleep(0.5)";
    spawn(python, ["-c", holder, store, join(store, `${IDS.bakery}.lock`), join(store, `${IDS.key}.lock`)], { stdio: "ignore", detached: true }).unref();
    // the crew's asks, in the table the OS itself keeps them in
    mkdirSync(join(box.dir, "data"), { recursive: true });
    const asks = new DatabaseSync(join(box.dir, "data", "asks.sqlite"));
    asks.exec(`create table asks (id text primary key, agent text not null, profile text, kind text not null, title text not null, detail text not null default '',
      task text, choices text not null default '[]', discord text, created_at text not null, status text not null default 'waiting', answer text, answered_at text, note text, closed_at text)`);
    const more20 = more.many ? Array.from({ length: 20 }, (_, i) => ({ id: "ASK-" + (0x100 + i).toString(16).toUpperCase().padStart(8, "0"), agent: "tomas", profile: "tomas", kind: "go",
      title: `Sample ask ${String(i + 1).padStart(2, "0")}`, detail: "", created_at: iso(400_000 + i * 600), status: "answered", answer: "not now", answered_at: iso(399_000 + i * 600) })) : [];
    for (const a of [...ASKS, ...more20] as Record<string, any>[]) asks.prepare("insert into asks (id, agent, profile, kind, title, detail, choices, discord, created_at, status, answer, answered_at, note, closed_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(a.id, a.agent, a.profile, a.kind, a.title, a.detail, JSON.stringify(a.choices ?? []), a.discord ?? null, a.created_at, a.status, a.answer ?? null, a.answered_at ?? null, a.note ?? null, a.closed_at ?? null);
    asks.close();
  },
  env: (box) => ({ BWOS_HERMES_HOME: join(box.dir, "hermes"), HOME: join(box.dir, "hermes"), TZ: "UTC", OPENROUTER_API_KEY: "", BWOS_SPEND_PY: "false" }),
});
export const demo = demoWith();
