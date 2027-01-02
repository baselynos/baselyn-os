// Agent docs (GET /os/api/agent/docs → docs.list, GET /os/api/agent/docs/:slug → docs.get): the docs an agent needs to
// work with this OS, read straight from the checkout that is running, so they always match its version.
//   • `overview` is written live: this OS's product and owner, what's on and off, the agent rules, and how
//     capabilities, health, docs, Projects, the bridge, add-ons and skins fit together.
//   • The rest is a fixed allowlist of repo docs, by slug. Nothing else is ever read: a slug is checked against
//     /^[a-z0-9-]+$/ and then looked up in the list; the file must be a plain file inside the OS's own folder (a
//     symlink that leads outside it is refused) and under 1 MB. A doc that isn't in this checkout (a trimmed core
//     install) is left out of the list and answers 404.
//   • Content is cut at 48,000 characters (`truncated` says so). The giant specs (docs/OFFICE-CLEAN-ROOM.md, the
//     whole AGENTS.md) are not on the list; AGENTS.md's agent API section (§10) is, on its own.
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import type { Action } from "./agent-routes.ts";
import * as capabilities from "./capabilities.ts";
import { ROOT } from "./config.ts";
import { ContentError } from "./content-files.ts";
import { OWNER, PRODUCT } from "./instance.ts";

export const CONTENT_MAX = 48_000;
const FILE_MAX = 1024 * 1024;
const SLUG = /^[a-z0-9-]+$/;

type RepoDoc = {
  slug: string;
  file: string; // relative to the OS's folder, forward slashes
  title: string;
  summary: string;
  section?: { at: RegExp; label: string }; // only this "## …" section of the file (to the next "## " heading)
};

const REPO_DOCS: readonly RepoDoc[] = [
  { slug: "agent-api", file: "AGENTS.md", section: { at: /^## 10\. /m, label: "§10" }, title: "The agent API, the bwos CLI and the MCP server",
    summary: "AGENTS.md §10: how agent keys, the action catalog, the bwos CLI, bwos-mcp, build checks, project handoffs and the project bridge work." },
  { slug: "core-agents", file: "docs/CORE-AGENTS.md", title: "OS Core: operating guide for agents",
    summary: "How an agent works on an owner's own OS Core install: what it may change, where things live, and the owner's local AGENTS.md." },
  { slug: "core-readme", file: "docs/CORE-README.md", title: "OS Core",
    summary: "What OS Core is: built-in areas, skins, add-ons and updates, in one page." },
  { slug: "addons", file: "addons/README.md", title: "Add-ons",
    summary: "How an OS-native area or block is built as addons/<id>/ with its own manifest, routes, actions and pages, so core updates still merge cleanly." },
  { slug: "skins", file: "docs/SKINS.md", title: "Skins",
    summary: "How to change colours, fonts, logo and icons with a skin folder outside the repo, so the look survives updates." },
  { slug: "bridge-only-caddy", file: "deploy/bridge-only-caddy/README.md", title: "Bridge-only public HTTPS",
    summary: "Public https names that expose only the project bridge and share links, while the rest of the OS stays on the home network or tailnet: how to set one up, add a second, and check it from Settings." },
  { slug: "add-an-agent", file: "docs/ADD-AN-AGENT.md", title: "Adding another agent",
    summary: "How an agent sets up another one when the owner asks from Crew → Agents: its own profile and voice, its place in the OS, its key, and how to check it." },
  { slug: "updates", file: "docs/UPDATES.md", title: "Self-service OS updates",
    summary: "How an OS checks for and installs core updates from Settings → Updates, and the Stable and Nightly tracks." },
  { slug: "install", file: "docs/INSTALL.md", title: "Your own OS (install reference)",
    summary: "The reference for every config key: hosts, allowedHosts, projects, sharing, phones, schedules and the rest." },
  { slug: "new-os", file: "docs/NEW-OS.md", title: "Building an OS for someone",
    summary: "The whole job in order, from a fresh machine to someone's own OS with their agent, files, sites and updates." },
  { slug: "online", file: "docs/ONLINE.md", title: "What goes through baselynos.app, and what it can see",
    summary: "Messages, App Links and how-to videos: when each one uses Baselyn's website, what the site sees, what it never sees, and how to answer an owner who asks if something is private." },
  { slug: "desktop-agent-line", file: "docs/DESKTOP-AGENT-LINE.md", title: "Desktop browser for agents",
    summary: "How approved agents get their own tabs in the owner's desktop browser over the desktop line, and the key it needs." },
  { slug: "phone-model-chip", file: "docs/PHONE-MODEL-CHIP.md", title: "The phone's model chip",
    summary: "What the phone app can show and change about each agent's model and effort, and what was built." },
  { slug: "artifacts", file: "docs/ARTIFACTS.md", title: "Artifacts",
    summary: "The shelf for a page made to be played with, tried or picked from: how it runs, what it may do, how what's done in it is kept, and the phone app's side." },
];

export type DocEntry = { slug: string; title: string; summary: string; source: string; sizeBytes: number };
export type Doc = { slug: string; title: string; summary: string; source: string; content: string; truncated: boolean };
export type DocsContext = { actions: readonly Action[]; rules: readonly string[] };

const notFound = () => new ContentError(404, "There's no doc by that name on this OS. docs.list shows the ones there are.");

// ── Repo docs ───────────────────────────────────────────────
let rootReal: string | null = null;
const root = () => (rootReal ??= realpathSync(ROOT));

/** Walk every segment from the OS root down and reject any symlink, open with O_NOFOLLOW, then re-verify parent path + inode on the open FD. */
export function readRepoFile(rel: string, baseDir = ROOT): string | null {
  let fd: number | null = null;
  try {
    const base = baseDir === ROOT ? root() : realpathSync(baseDir);
    const parts = rel.split("/").filter(Boolean);
    if (!parts.length) return null;
    const walkNoSymlinks = () => {
      let cur = base;
      for (const part of parts) {
        cur = join(cur, part);
        if (lstatSync(cur).isSymbolicLink()) return null;
      }
      const real = realpathSync(cur);
      return real.startsWith(base + sep) ? real : null;
    };
    const before = walkNoSymlinks();
    if (!before) return null;
    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
    fd = openSync(before, flags);
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > FILE_MAX) return null;
    // Re-verify parent segments & inode after opening to close any parent-directory symlink swap race.
    const after = walkNoSymlinks();
    if (!after) return null;
    const post = lstatSync(after);
    if (post.dev !== st.dev || post.ino !== st.ino) return null;
    return readFileSync(fd, "utf8");
  } catch {
    return null;
  } finally {
    if (fd !== null) { try { closeSync(fd); } catch { /* ignore */ } }
  }
}

const sourceOf = (d: RepoDoc) => (d.section ? `${d.file} ${d.section.label}` : d.file);

/** The doc's text: the whole file, or its one section. Kept per file mtime and size, so a list doesn't reread the big ones. */
const seen = new Map<string, { stamp: string; text: string | null }>();
function repoText(d: RepoDoc): string | null {
  let stamp: string;
  try {
    const st = lstatSync(join(ROOT, ...d.file.split("/")));
    if (st.isSymbolicLink() || !st.isFile()) return null;
    stamp = `${st.mtimeMs}:${st.size}`;
  } catch { return null; }
  const hit = seen.get(d.slug);
  if (hit?.stamp === stamp) return hit.text;
  const raw = readRepoFile(d.file);
  let text = raw;
  if (raw !== null && d.section) {
    const at = raw.search(d.section.at);
    if (at < 0) text = null;
    else {
      const rest = raw.slice(at);
      const next = rest.slice(3).search(/^## /m);
      text = (next < 0 ? rest : rest.slice(0, next + 3)).trimEnd() + "\n";
    }
  }
  seen.set(d.slug, { stamp, text });
  return text;
}

// ── The live overview ───────────────────────────────────────
function overview(ctx: DocsContext): string {
  const r = capabilities.report(ctx.actions);
  const on = r.areas.filter((a) => a.status === "on").map((a) => a.label);
  const off = r.areas.filter((a) => a.status === "off").map((a) => a.label);
  const has = (name: string) => ctx.actions.some((a) => a.name === name);
  const docs = REPO_DOCS.filter((d) => repoText(d) !== null).map((d) => `- \`${d.slug}\`: ${d.title} (${sourceOf(d)})`);
  return [
    `# ${PRODUCT}: overview for agents`,
    "",
    `This is ${OWNER}'s OS (${PRODUCT}). This page is written live by the running server, so it matches the version and settings that are on right now.`,
    "",
    "## What's here",
    `- ${r.counts.on} areas are on, ${r.counts.off} are built but switched off, ${r.counts.absent} have nothing behind them on this host.`,
    `- On: ${on.join(", ") || "none"}.`,
    off.length ? `- Off (the owner can switch these on in Settings → Features, no code needed): ${off.join(", ")}.` : "- Nothing is switched off.",
    `- ${r.counts.actions} agent actions are open to you, and ${r.counts.addons} add-on${r.counts.addons === 1 ? " is" : "s are"} loaded.`,
    "",
    "## The rules",
    ...ctx.rules.map((rule) => `- ${rule}`),
    ...capabilities.crewLines(r).map((line) => `- ${line}`),
    "",
    "## Where to look first",
    "- `capabilities` (GET /os/api/agent/capabilities, `bwos capabilities`, MCP `bwos_capabilities`): every area, on, off or absent, the actions that belong to it, and how to connect to it. Call it before building anything that might already be here.",
    "- `health` (GET /os/api/agent/health): the OS's live status: the running commit, the share address, connected projects, the phone line, failing schedules and background jobs, and updates. `issues` lists what's wrong in plain words.",
    "- `docs.list` / `docs.get` (GET /os/api/agent/docs, GET /os/api/agent/docs/<slug>): this page and the repo docs below, read from the checkout that's running.",
    "- `actions` (GET /os/api/agent/actions): the full catalog, with each action's parameters.",
    "",
    "## How the pieces fit",
    `- **Projects** are the hub for a client, a venture or the owner's own work: ${has("projects.handoff") ? "`projects.handoff` gives one packet with the brief, tasks, checks, links, decisions and activity; " : ""}tasks, decisions, links, comments and build checks (\`checks.push\`) live there. Start a work session with the handoff and keep it current as you go.`,
    ...(has("projects.posted.add") ? ["- **Every project has a shelf**: log every publish with `projects.posted.add` (it's added to the project's Posted.md too), check `projects.made.list` before making new assets, and hand the owner a file's preview link (`projects.files.latest`, the handoff's Latest Files: it opens formatted, behind the owner's sign-in) instead of a raw `.md` path. `projects.skills.list` and `projects.skills.add` keep the skills the project uses."] : []),
    ...(has("projects.portal") ? ["- **Client portal**: `projects.portal` shows where a project stands (Plan, Design, Build, Review, Live), what it's waiting on the client for and the sign-offs, with the client's answers. When the client owes an answer or a file, suggest it with `projects.waiting.add`: the owner shows it to the client. Only the client answers or signs off, on the share link; never claim they did."] : []),
    ...(has("projects.builds.add") ? ["- **App builds**: when you make an Android build, put the .apk in the project's `Builds/` folder and log it with `projects.builds.add` (version, release notes); an iPhone build is its TestFlight link (`https://testflight.apple.com/join/…`). `projects.builds.list` shows every build with its fingerprint. Only the owner shares a build on the share link."] : []),
    "- **The project bridge** lets another person's OS, or an agent on their computer, reach one shared project here with a project key (the Share panel on the project page). The other OS sees it under Projects → Connected. Public HTTPS sharing goes through one or more web addresses for sharing (`projects.shareBaseUrl`, the default, plus the ones the owner adds in Settings → Web addresses for sharing; see `bridge-only-caddy`). Each project picks the address its links and connect codes use, and a link opens on every address. Only the bridge and share links are public: on a share address that isn't in allowedHosts the OS itself refuses everything else, and the rest stays on the home network. Agents can read the addresses (health) but can't add or remove them.",
    "- **Add-ons** (`addons/<id>/`, see `addons`) are where a new OS-native area or block goes, so core files stay untouched and updates keep merging.",
    "- **Skins** (see `skins`) change the look (colours, fonts, logo, icons) from a folder outside the repo.",
    "- **Standalone apps** connect through Projects, Sites (`sites.add`) and the Library (`library.*`) rather than building their own tracker, portal or upload folder.",
    "",
    "## Repo docs on this OS",
    ...(docs.length ? docs : ["- None in this checkout."]),
    "",
  ].join("\n");
}

const OVERVIEW_TITLE = "Overview for agents";
const OVERVIEW_SUMMARY = "Written live: what's on and off on this OS, the agent rules, and how capabilities, health, docs, Projects, the bridge, add-ons and skins fit together.";

// ── The two calls ───────────────────────────────────────────
export function list(ctx: DocsContext): { docs: DocEntry[] } {
  const docs: DocEntry[] = [{ slug: "overview", title: OVERVIEW_TITLE, summary: OVERVIEW_SUMMARY, source: "live", sizeBytes: Buffer.byteLength(overview(ctx)) }];
  for (const d of REPO_DOCS) {
    const text = repoText(d);
    if (text !== null) docs.push({ slug: d.slug, title: d.title, summary: d.summary, source: sourceOf(d), sizeBytes: Buffer.byteLength(text) });
  }
  return { docs };
}

export function get(rawSlug: string, ctx: DocsContext): Doc {
  const slug = typeof rawSlug === "string" ? rawSlug : "";
  if (!SLUG.test(slug) || slug.length > 64) throw notFound();
  let text: string | null, meta: { title: string; summary: string; source: string };
  if (slug === "overview") {
    text = overview(ctx);
    meta = { title: OVERVIEW_TITLE, summary: OVERVIEW_SUMMARY, source: "live" };
  } else {
    const d = REPO_DOCS.find((x) => x.slug === slug);
    if (!d) throw notFound();
    text = repoText(d);
    meta = { title: d.title, summary: d.summary, source: sourceOf(d) };
  }
  if (text === null) throw notFound();
  const truncated = text.length > CONTENT_MAX;
  return { slug, ...meta, content: truncated ? text.slice(0, CONTENT_MAX) : text, truncated };
}

/** The allowlisted slugs (for tests and the catalog's help text). */
export const SLUGS = ["overview", ...REPO_DOCS.map((d) => d.slug)];
