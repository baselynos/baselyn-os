#!/usr/bin/env node
// Set up one person's OS from their OS sheet (docs/NEW-OS.md): the config, the sites directory, the notes every agent on
// the machine reads, the agent's key, and the commands it needs. Run it after install.sh, on the machine the OS runs on.
// Safe to read and to run again: it never overwrites a file that's there (a changed one is written beside it as
// <file>.new), never prints a key, never uses sudo, never starts or restarts anything.
//
//   node deploy/template/setup.mjs --sheet sheet.json [--dir ~/<name>-core] [--hermes-api] [--yes]
//   node deploy/template/setup.mjs --name sam-os          (asks for what it needs, then saves the sheet)
//
//   --sheet       the OS sheet (deploy/template/os-sheet.example.json shows every answer)
//   --dir         where install.sh put the core (default: the core this script is in)
//   --hermes-api  also turn on Hermes' API for the OS in ~/.hermes/.env (backed up first; the gateway needs a restart)
//   --yes         no questions: what the sheet leaves out keeps its default, and a missing name stops it
//   --home        a home folder other than this user's (tests)
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, closeSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, statfsSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { createInterface } from "node:readline/promises";

const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const opt = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
const HOME = resolve(opt("--home") ?? homedir());
const CORE = resolve(opt("--dir")?.replace(/^~(?=\/|$)/, HOME) ?? join(import.meta.dirname, "..", ".."));
const YES = flag("--yes");
const fail = (why) => { console.error(`setup.mjs: ${why}`); process.exit(2); };
if (flag("-h") || flag("--help")) { console.log(readFileSync(new URL(import.meta.url), "utf8").split("\n").slice(1, 15).map((l) => l.replace(/^\/\/ ?/, "")).join("\n")); process.exit(0); }

// ── The sheet ────────────────────────────────────────────
const sheetFile = opt("--sheet");
const sheet = sheetFile ? JSON.parse(readFileSync(resolve(sheetFile), "utf8")) : {};
if (opt("--name")) sheet.name = opt("--name");
const tty = !YES && process.stdin.isTTY;
const rl = tty ? createInterface({ input: process.stdin, output: process.stdout }) : null;
async function ask(key, question, fallback = "") {
  const have = key.split(".").reduce((o, k) => (o && typeof o === "object" ? o[k] : undefined), sheet);
  if (have !== undefined && have !== "") return have;
  if (!rl) return fallback;
  const a = (await rl.question(`${question}${fallback ? ` [${fallback}]` : ""}: `)).trim();
  return a || fallback;
}

const name = String(await ask("name", "Short name for this OS (lowercase, dashes: the service, config and data folders)"));
if (!/^[a-z][a-z0-9-]{1,30}$/.test(name)) fail(`name must be lowercase letters, digits and dashes (got ${JSON.stringify(name)})`);
const product = String(await ask("product", "The OS's name, as it shows on screen", `${name.replace(/-os$/, "").replace(/^./, (c) => c.toUpperCase())} OS`)).trim().slice(0, 40);
const owner = String(await ask("owner", "The owner's first name", product.replace(/ OS$/, ""))).trim().slice(0, 40);
const pronoun = String(await ask("pronoun", "How the OS refers to them where \"you\" won't do (he, she, they)", "they"));
if (!["he", "she", "they"].includes(pronoun)) fail(`pronoun must be he, she or they (got ${JSON.stringify(pronoun)})`);
const timezone = String(await ask("timezone", "Their time zone", "America/Los_Angeles"));
try { new Intl.DateTimeFormat("en-US", { timeZone: timezone }); } catch { fail(`${timezone} isn't a time zone (like America/Los_Angeles)`); }
const port = Number(await ask("port", "Port the OS listens on", "4100"));
if (!Number.isInteger(port) || port < 1024 || port > 65535) fail(`port must be a number from 1024 to 65535 (got ${port})`);
const agentName = String(await ask("agent.name", "Their Hermes agent's name (blank for none yet)", "")).trim().slice(0, 40);
const hermesApi = String(await ask("agent.hermesApi", "Hermes' API on this machine", "http://127.0.0.1:8642"));
const nasRoot = String(await ask("nas.root", "Where their NAS folder is mounted on this machine (blank for none)", ""));
if (nasRoot && !isAbsolute(nasRoot)) fail(`nas.root must be an absolute path (got ${nasRoot})`);
const vault = String(await ask("memory.vault", "Their notes or Obsidian vault folder (blank for none)", ""));
if (vault && !isAbsolute(vault)) fail(`memory.vault must be an absolute path (got ${vault})`);
const about = String(await ask("memory.about", "One or two lines about them for their agents (blank to skip)", "")).replace(/\s+/g, " ").trim().slice(0, 600);
rl?.close();

const addresses = Array.isArray(sheet.addresses) ? sheet.addresses.filter((a) => typeof a === "string" && /^[A-Za-z0-9.:[\]-]+$/.test(a)) : [];
const nas = sheet.nas ?? {};
const sub = (k, d) => (nasRoot ? join(nasRoot, typeof nas[k] === "string" && nas[k] ? nas[k] : d) : "");
const library = nasRoot ? sub("library", "Library") : join(HOME, `${name}-library`);
const projects = nasRoot ? sub("projects", "Projects") : join(HOME, `${name}-projects`);
const agentsDir = nasRoot && nas.agents !== "" ? sub("agents", "AI Agents") : "";
const agentId = agentName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "agent";
const services = sheet.services ?? {};
const url = (v) => (typeof v === "string" && /^https?:\/\/[^\s/@?#]+(\/[^\s?#]*)?$/.test(v) ? v.replace(/\/+$/, "") : "");

// ── What it writes ───────────────────────────────────────
const CONF = join(HOME, ".config", name);
const DATA = join(HOME, ".local", "share", name);
const done = [], kept = [], next = [];
mkdirSync(CONF, { recursive: true, mode: 0o700 });
chmodSync(CONF, 0o700);
const rel = (p) => (p.startsWith(HOME + "/") ? `~/${p.slice(HOME.length + 1)}` : p);

function makeNasLibrary() {
  // Linux filesystem IDs for CIFS, SMB2/3, SMB and NFS. A local mountpoint directory is not the share.
  const networkTypes = new Set([0xff534d42, 0xfe534d42, 0x517b, 0x6969]);
  let fd;
  try {
    const root = realpathSync(nasRoot);
    fd = openSync(dirname(library), constants.O_RDONLY | constants.O_DIRECTORY);
    const mounted = `/proc/self/fd/${fd}`, parent = realpathSync(mounted);
    if ((parent !== root && !parent.startsWith(root + sep)) || !networkTypes.has(statfsSync(mounted).type >>> 0)) return false;
    // Write through the open directory so losing the mount cannot redirect this mkdir to local disk.
    mkdirSync(join(mounted, basename(library)));
    done.push(rel(library));
    return true;
  } catch { return false; }
  finally { if (fd !== undefined) closeSync(fd); }
}
/** Write a file only if it isn't there; one that's there and different gets <file>.new beside it. */
function put(file, text, mode = 0o644) {
  if (existsSync(file)) {
    if (readFileSync(file, "utf8") === text) return kept.push(`${rel(file)} (already as it should be)`);
    writeFileSync(`${file}.new`, text, { mode });
    return kept.push(`${rel(file)} was there and differs: left it alone, wrote ${rel(file)}.new beside it to compare`);
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, { mode, flag: "wx" });
  done.push(rel(file));
}

// the config: the template's, with this person's answers on top
const template = JSON.parse(readFileSync(join(CORE, "deploy", "template", "config.example.json"), "utf8"));
delete template._note;
const config = {
  ...template,
  host: "0.0.0.0", port,
  allowedHosts: [...new Set([...addresses, `127.0.0.1:${port}`, `localhost:${port}`])],
  auth: { token: "" },
  instance: { product, owner, pronoun },
  features: { ...template.features, ...(sheet.features && typeof sheet.features === "object" ? sheet.features : {}) },
  workspaces: [{ name: "Home", path: "~/" }],
  ...(nasRoot ? { nas: { root: nasRoot } } : {}),
  library: { root: library, inboxes: [...new Set(["Studio", owner, ...(agentName ? [agentName] : [])])], sources: [] },
  projects: { roots: [{ path: projects, kind: "mine" }] },
  ...(agentsDir ? { agentFiles: { root: agentsDir } } : {}),
  hermes: { api: agentName ? hermesApi : "", profiles: agentName ? [{ id: "default", name: agentName }] : [] },
  sites: join(CONF, "sites.json"),
  jot: { timezone, remind: { via: "off" } },
  browser: { timezone },
  studio: {
    ...template.studio,
    ...(url(services.imageTools) ? { imageToolsUrl: url(services.imageTools) } : {}),
    ...(url(services.songs) ? { songsUrl: url(services.songs) } : {}),
    ...(typeof services.gpuName === "string" && services.gpuName.trim() ? { gpuName: services.gpuName.trim().slice(0, 40) } : {}),
  },
  ...(url(services.whisper) ? { content: { whisper: { url: url(services.whisper) } } } : {}),
  ...(url(services.speech) ? { speech: { url: url(services.speech) } } : {}),
};
const configFile = join(CONF, "config.json");
if (nasRoot && !existsSync(configFile) && !existsSync(library) && !makeNasLibrary())
  next.push(`The NAS Library at ${library} could not be made. Check that the share is mounted, then create the folder before you start the OS.`);
put(configFile, JSON.stringify(config, null, 2) + "\n");

// the sites directory: one group per machine named on the sheet, the public sites in their own
const SITE_URL = /^https?:\/\/[^\s/@?#]+(\/[^\s?#]*)?$/;
const groups = new Map();
for (const s of Array.isArray(sheet.sites) ? sheet.sites : []) {
  if (!s || typeof s.name !== "string" || !SITE_URL.test(s.url ?? "")) { console.error(`setup.mjs: skipped a site that isn't { name, url } with a plain http(s) address: ${JSON.stringify(s)}`); continue; }
  const machine = s.public ? "Public · HTTPS" : typeof s.machine === "string" && s.machine.trim() ? s.machine.trim() : "Home network";
  const id = machine === "Public · HTTPS" ? "public" : machine.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "home";
  if (!groups.has(id)) groups.set(id, { id, name: machine, services: [] });
  groups.get(id).services.push({ name: s.name.slice(0, 60), ...(s.desc ? { desc: String(s.desc).slice(0, 120) } : {}), url: s.url, ...(s.public ? { public: s.url } : {}) });
}
const os = { id: "os-host", name: "This machine", note: `Where ${product} and its agent run.`, services: [{ name: product, desc: "This command center", url: addresses[0] ? `http://${addresses[0]}` : `http://127.0.0.1:${port}` }] };
put(join(CONF, "sites.json"), JSON.stringify({ _about: "This OS's own sites directory (Web view). Edit it here, or have an agent add one with bwos sites add. No passwords or tokens.", groups: [os, ...groups.values()] }, null, 2) + "\n");

// the notes every agent on this machine reads first (Hermes, Claude Code, Codex), and where each one picks them up
const theirs = { he: "his", she: "hers", they: "theirs" }[pronoun];
const lines = [
  `# ${product}: notes for every agent on this machine`,
  "",
  `This machine runs ${owner}'s own OS, ${product}. Read this before you work here. deploy/template/setup.mjs wrote it from ${owner}'s OS sheet${sheetFile ? "" : " (the answers given at setup)"}; whoever looks after this OS keeps it current.`,
  ...(about ? ["", `About ${owner}: ${about}`] : []),
  "",
  "## Who and where",
  `- Owner: ${owner} (${pronoun}).${agentName ? ` ${owner}'s agent: ${agentName} (Hermes profile \`default\`).` : ""}`,
  `- The OS: http://127.0.0.1:${port} on this machine${addresses.length ? `; ${owner} opens it at ${addresses.map((a) => `\`${a}\``).join(", ")}` : ""}.`,
  `- Its settings: \`~/.config/${name}/config.json\` (edit it, then \`systemctl --user restart ${name}\`). Its secrets: \`~/.config/${name}/env\` (mode 600): never print, paste or send anything from it.`,
  `- Its code: \`${rel(CORE)}\` (local branch \`${name}-main\`). Build custom features in \`addons/<id>/\` (see \`addons/README.md\`) and custom looks in a skin folder outside the repo (\`docs/SKINS.md\`) so core updates via Settings → Updates merge cleanly without touching your work. This install belongs to ${owner}: you do not need upstream permission to add features, adjust skins, or restart \`${name}\` here.`,
  `- Its data: \`${rel(DATA)}/\`. Only the OS writes there.`,
  "",
  "## Files",
  ...(nasRoot ? [
    `- ${owner}'s NAS folder is mounted at \`${nasRoot}\`. If it isn't mounted, stop and say so: never make these folders on the local disk.`,
    `- The Library (pictures, video, audio, documents): \`${library}\`. Save what you make into \`Inbox/${agentName || "<your name>"}/\` there.`,
    `- Projects: \`${projects}\`, one folder per project. Work for a project goes in its folder.`,
    ...(agentsDir ? [`- Your own folder: \`${agentsDir}/${agentName || "<your name>"}/Outputs/\`, for reports and drafts meant for ${owner}.`] : []),
  ] : [`- The Library: \`${library}\`. Projects: \`${projects}\`, one folder per project.`]),
  ...(vault ? [`- ${owner}'s notes (memory): \`${vault}\`. Read them for background; add to them only where ${owner} says.`] : []),
  "",
  "## The OS from an agent",
  `- \`bwos\` (the CLI) and \`bwos-mcp\` (the same tools over MCP${agentName ? `, registered in Hermes as \`${name}\`` : ""}). \`bwos capabilities\` (MCP: \`bwos_capabilities\`) lists everything already built into ${product} and how to connect to it. \`bwos actions\` lists what you may do: add and edit, never delete, publish, pay, or touch secrets.`,
  `- Check \`bwos capabilities\` before building a new tool, dashboard, portal, document flow, or UI so you don't rebuild something ${product} already has. Put custom areas in \`addons/<id>/\` and custom themes/layouts in a skin folder outside the core (\`docs/SKINS.md\`), and upload agent portraits via Settings → Appearance → Agent picture instead of committing multi-MB images into git.`,
  `- **Custom phone app tiles (no app rebuild needed):** To add a tile/page for an add-on inside the companion phone app, export \`phonePlaces\` in \`addons/client.ts\` and \`phonePages\` in \`addons/server.ts\` using \`${rel(CORE)}/server/app-line/pages/README.md\` (and list any private disk paths in \`blockedPaths\` so the phone file fence never exposes them).`,
  `- The Web view's sites directory is \`~/.config/${name}/sites.json\`. Add a site with \`bwos sites add\`; never put a password or token in it.`,
  "",
  "## Rules",
  `1. Never print, paste or send a secret: the OS's env file, Hermes' \`.env\`, any key or password.`,
  `2. Never pass \`process.env\` to child processes in \`server/\` or \`addons/\` — use \`childEnv(...)\` from \`server/child-env.ts\`.`,
  `3. Draft, don't send: nothing goes out (email, posts, messages, payments) without ${owner}'s yes.`,
  `4. Ask ${owner} before deleting or moving anything that's ${theirs}.`,
  "",
];
put(join(CONF, "AGENTS.md"), lines.join("\n"));
const claude = join(HOME, ".claude", "CLAUDE.md"), codex = join(HOME, ".codex", "AGENTS.md");
const importLine = `@~/.config/${name}/AGENTS.md`;
if (!existsSync(claude)) put(claude, `# ${owner}'s machine\n\n${importLine}\n`);
else if (!readFileSync(claude, "utf8").includes(importLine)) next.push(`Add this line to ${rel(claude)} so Claude Code reads the OS's notes: ${importLine}`);
const codexLine = `Read ~/.config/${name}/AGENTS.md before you start: whose machine this is, where the files and the OS are, and the rules.`;
if (!existsSync(codex)) put(codex, `# ${owner}'s machine\n\n${codexLine}\n`);
else if (!readFileSync(codex, "utf8").includes(`~/.config/${name}/AGENTS.md`)) next.push(`Add this line to ${rel(codex)} so Codex reads the OS's notes: ${codexLine}`);

// OS-first skill (`bwos-guide`) so Hermes and Claude Code check what's already built before writing new code
const guideSkill = [
  "---",
  "name: bwos-guide",
  `description: Check what ${product} already has built and choose the right integration path (MCP/CLI, Projects, add-on block, phone tile, or skin) before designing or building a new app, dashboard, portal, document/PDF/invoice tool, media pipeline, or UI.`,
  "---",
  "",
  `# ${product} — Check Before Building`,
  "",
  `${product} already includes 40+ switchable areas built into OS Core (Projects + \`/share/p/\` sharing + build checks, Office + PDF form fill/prepare/signing, Finance + invoices/quotes, Pages & databases, Jot, Content/YouTube/Instagram/X/Boards, Studio images/video/voice/songs/motion/image tools, Library, Crew/Rooms/Approvals/Schedules/Usage, Web + streamed browser, Vault, Terminal, School + Essays, Music + trimmer, Calendar, Family + Kitchen, Settings → Updates & Add-ons/Skins).`,
  "",
  "## Step 1: Check what the OS already has",
  "",
  "Before designing or building any new dashboard, portal, CRUD tracker, note/task store, invoice/quote/PDF tool, media generator, or agent UI:",
  "",
  `1. Call **\`bwos_capabilities\`** (over MCP \`${name}\`), or run \`bwos capabilities\` (or \`BWOS_AGENT=${agentId || "agent"} BWOS_ENV="$HOME/.config/${name}/env" BWOS_URL=http://127.0.0.1:${port} bwos call GET /os/api/agent/capabilities\`), or inspect \`${rel(CORE)}/src/lib/instance-defs.ts\` if offline.`,
  "2. Read the live `areas` list (`on`, `off`, `absent`) and their `actions` + `connect` hints:",
  "   - **`on`**: reuse it via `bwos_*` MCP tools or `bwos` CLI instead of rebuilding it.",
  "   - **`off`**: it is already built — suggest turning it on in **Settings → Features** instead of writing new code.",
  "",
  "## Step 2: Pick the right integration pattern",
  "",
  "- **Use existing OS actions (`bwos_*` / `bwos` CLI):** Projects (`projects.*`, `checks.*`), Jot (`jot.*`), Pages (`pages.*`), Library (`library.*`), PDF forms (`pdf.*`), Invoices & quotes (`invoices.*`, `quotes.*`), Sites (`sites.*`), Content/YouTube (`content.*`, `youtube.*`), Asks (`asks.*`).",
  `- **Connect a standalone app into OS Projects:** Keep the app in its own folder under \`${projects}/<name>\`, then connect it using \`projects.handoff\`, \`projects.tasks.*\`, \`projects.links.*\`, \`sites.add\`, and \`library.*\`.`,
  "- **Every project has a shelf:** log every publish with `projects.posted.add`, check `projects.made.list` before making new assets, and hand the owner a file's preview link (`projects.files.latest`) instead of a raw `.md` path.",
  `- **Add a brand-new OS-native block/area:** Put it inside \`${rel(CORE)}/addons/<id>/\` on branch \`${name}-main\` (see \`${rel(CORE)}/addons/README.md\`) — do **not** patch core files (\`server/index.ts\`, \`src/App.tsx\`, \`src/shell/Chrome.tsx\`, \`src/lib/store.tsx\`) so **Settings → Updates** merges cleanly.`,
  `- **Add a custom phone app tile (no app rebuild needed):** Export \`phonePlaces\` in \`addons/client.ts\` and \`phonePages\` in \`addons/server.ts\` using \`${rel(CORE)}/server/app-line/pages/README.md\` (and list any private disk paths in \`blockedPaths\`).`,
  `- **Customize look, branding, or portraits:** Keep CSS/logos/fonts in ${config.skin ? `\`${rel(config.skin)}/\`` : "an external skin folder"} (\`docs/SKINS.md\`) and upload portraits via **Settings → Appearance → Agent picture** instead of committing multi-MB images into git.`,
  "",
].join("\n");
if (agentName || existsSync(join(HOME, ".hermes"))) put(join(HOME, ".hermes", "skills", "bwos-guide", "SKILL.md"), guideSkill);
put(join(HOME, ".claude", "skills", "bwos-guide", "SKILL.md"), guideSkill);

// the env file (install.sh made it with the login token): the agent's key for bwos / bwos-mcp, and Hermes' API key
const ENV = join(CONF, "env");
const envText = () => (existsSync(ENV) ? readFileSync(ENV, "utf8") : "");
const has = (text, k) => text.split("\n").some((l) => l.startsWith(`${k}=`));
const addEnv = (k, v) => { writeFileSync(ENV, envText().replace(/\n?$/, "\n") + `${k}=${v}\n`, { mode: 0o600 }); chmodSync(ENV, 0o600); done.push(`${rel(ENV)}: ${k} (never printed)`); };
if (!existsSync(ENV)) next.push(`${rel(ENV)} isn't there: run install.sh first (it makes the env file with the login token), then this again`);
else {
  if (agentName && !has(envText(), "BWOS_AGENT_KEYS")) addEnv("BWOS_AGENT_KEYS", `${agentId}:${randomBytes(24).toString("hex")}`);
  const hermesEnv = join(HOME, ".hermes", ".env");
  const hText = existsSync(hermesEnv) ? readFileSync(hermesEnv, "utf8") : "";
  if (agentName && flag("--hermes-api") && existsSync(hermesEnv)) {
    const want = { API_SERVER_ENABLED: "true", API_SERVER_HOST: "127.0.0.1", API_SERVER_PORT: String(new URL(hermesApi).port || 8642), API_SERVER_KEY: randomBytes(32).toString("hex") };
    const missing = Object.keys(want).filter((k) => !has(hText, k));
    if (missing.length) {
      const backup = `${hermesEnv}.before-${name}-${new Date().toISOString().slice(0, 10)}`;
      if (!existsSync(backup)) { copyFileSync(hermesEnv, backup); chmodSync(backup, 0o600); }
      writeFileSync(hermesEnv, hText.replace(/\n?$/, "\n") + missing.map((k) => `${k}=${want[k]}`).join("\n") + "\n", { mode: 0o600 });
      done.push(`~/.hermes/.env: ${missing.join(", ")} (backup ${rel(backup)}; the key never printed)`);
      next.push("Restart the agent's gateway so its API comes up: hermes gateway restart");
    }
  }
  const apiKey = (existsSync(hermesEnv) ? readFileSync(hermesEnv, "utf8") : "").split("\n").find((l) => l.startsWith("API_SERVER_KEY="))?.slice("API_SERVER_KEY=".length).trim().replace(/^["']|["']$/g, "");
  if (agentName && !has(envText(), "HERMES_KEY_DEFAULT")) {
    if (apiKey) addEnv("HERMES_KEY_DEFAULT", apiKey);
    else next.push(`Hermes' API isn't on yet (no API_SERVER_KEY in ~/.hermes/.env): run this again with --hermes-api, or add it by hand (docs/NEW-OS.md step 2), so Crew can talk to ${agentName}`);
  }
}

// the commands agents use, and the one that pulls updates
const bin = join(HOME, ".local", "bin");
mkdirSync(bin, { recursive: true });
for (const [cmd, target] of [["bwos", "scripts/bwos.mjs"], ["bwos-mcp", "scripts/bwos-mcp.mjs"]]) {
  const link = join(bin, cmd);
  let there = false;
  try { lstatSync(link); there = true; } catch {}
  if (!there) { symlinkSync(join(CORE, target), link); done.push(`${rel(link)} → ${rel(join(CORE, target))}`); }
  else kept.push(`${rel(link)} (already there)`);
}
const updater = join(bin, `${name}-update`);
put(updater, [
  "#!/usr/bin/env bash",
  `# Pull the core's latest into ${product}: fetch, merge, rebuild, restart (deploy/template/update.sh). An upstream deploy`,
  "# starts it over SSH with no login shell, so the PATH is set here.",
  "set -euo pipefail",
  `export PATH="$HOME/.local/bin:$HOME/.hermes/node/bin:$(dirname "$(command -v node 2>/dev/null || echo /usr/bin/node)"):/usr/local/bin:/usr/bin:/bin:$PATH"`,
  `exec "${CORE}/deploy/template/update.sh" --dir "${CORE}" --name ${name} "$@"`,
  "",
].join("\n"), 0o755);

// the sheet itself, for the record (no secrets are ever in it)
put(join(CONF, "os-sheet.json"), JSON.stringify({ ...sheet, name, product, owner, pronoun, timezone, port, agent: { name: agentName, hermesApi }, nas: { ...nas, root: nasRoot }, memory: { vault, about } }, null, 2) + "\n");

// ── What's left ─────────────────────────────────────────
if (agentName) next.push(`Give ${agentName} the OS's tools: hermes mcp add ${name} --command ${rel(join(bin, "bwos-mcp"))} && hermes mcp test ${name}`);
if (nasRoot && !existsSync(nasRoot)) next.push(`${nasRoot} isn't mounted yet: mount the NAS folder there (docs/NEW-OS.md step 3) before you start the OS`);
if (vault && !existsSync(vault)) next.push(`${vault} (their notes) isn't there yet: the agents' notes point at it`);
next.push(`Start it: systemctl --user daemon-reload && systemctl --user enable --now ${name}   (and loginctl enable-linger "$USER")`);
next.push(`Updates: open Settings → Updates in ${product} (docs/UPDATES.md), or run ${rel(updater)} on this machine`);

const sha = createHash("sha256").update(JSON.stringify(config)).digest("hex").slice(0, 12);
console.log(`\n== ${product} set up for ${owner} (config ${sha})`);
if (done.length) console.log(`\nWrote:\n${done.map((d) => `  ${d}`).join("\n")}`);
if (kept.length) console.log(`\nLeft as it was:\n${kept.map((d) => `  ${d}`).join("\n")}`);
console.log(`\nNext:\n${next.map((d, i) => `  ${i + 1}. ${d}`).join("\n")}\n`);
