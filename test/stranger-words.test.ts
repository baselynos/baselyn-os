// Strangers who install Baselyn OS must never read another household's names at run time: no the owner, Mira, Apollo,
// Otto, Jade, Atlas, Helios, Redlyn, Chalklyn or bruceworks in text that can reach a person or an agent.
//   1. TypeScript AST scan over string/template literals and JSX text in server/, src/, scripts/ and deploy/ (minus
//      deploy/vm/core-house-only): every hit must be inside named(...), inside a STOCK-only branch, or on the short
//      allowed list below (each entry exact and reasoned, for internal IDs, routes, storage keys or company attribution).
//   2. Plain line scan over shipping shell, Python, HTML, Swift and systemd files (skipping comments).
//   3. Runtime check of named() and all demo-mode routes under a stranger instance ("Alex Reed", they, Nova & Scout).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { AGENT_KEY, TOKEN, configure, fakeDist, sandbox, start, stop } from "./helpers.ts";
import { OWN_COPY } from "./ships.ts";

const REPO = resolve(import.meta.dirname, "..");
const HOUSE_ONLY = join(REPO, "deploy", "vm", "core-house-only");
const HOUSE_NAME = /\b(bruce|mira|apollo|otto|jade|atlas|helios|redlyn|chalklyn)\b|bruceworks/i;

function housePrefixes(): string[] {
  if (!existsSync(HOUSE_ONLY)) return [];
  return readFileSync(HOUSE_ONLY, "utf8")
    .split("\n")
    .map((l) => l.replace(/#.*$/, "").trim())
    .filter(Boolean)
    .map((p) => p.replace(/\/$/, ""));
}

const HOUSE = housePrefixes();
const SWAPPED = (["AGENTS.md", "README.md"] as const).filter((f) => existsSync(join(REPO, "docs", `CORE-${f}`)));
const isHouse = (f: string) =>
  (SWAPPED as readonly string[]).includes(f) || HOUSE.some((p) => f === p || f.startsWith(p + "/"));

function trackedFiles(): string[] {
  return execFileSync("git", ["ls-files", "-z"], { cwd: REPO, encoding: "utf8" })
    .split("\0")
    .filter(Boolean)
    .filter((f) => !isHouse(f) && !f.startsWith("test/") && !f.startsWith("docs/"));
}

type AllowEntry = { file: string; match: string | RegExp; reason: string };

// Short allowed list for server/, src/, scripts/ and deploy/ TS/JS literals that legitimately contain a house word
// (internal IDs, routes, storage keys, company attribution, legacy compat, or single-house gated features).
const AST_ALLOWED: readonly AllowEntry[] = [
  // Company attribution (Bruce Works is the maker of Baselyn OS and publisher of the official catalog)
  { file: "server/catalog.ts", match: /Bruce Works/, reason: "Bruce Works is the maker/publisher of the official add-on catalog" },
  { file: "src/views/settings-catalog.tsx", match: /official Bruce Works add-on/, reason: "Bruce Works is the maker/publisher of official add-ons" },
  { file: "src/lib/demo-api.ts", match: /^(Bruce Works|Official Bruce Works catalog)$/, reason: "official catalog publisher name in demo catalog entries" },
  { file: "server/notify.ts", match: "mailto:notifications@bruceworks.net", reason: "fallback VAPID contact address for Baselyn OS web push" },

  // Instance naming table, stock product migration, and legacy author/chat-note compatibility
  { file: "server/instance.ts", match: /^(Bruce Works OS|BRUCE WORKS OS|Bruce Works|BRUCE WORKS|Bruce|BRUCE)$/, reason: "named() replacement table and stock product-name check" },
  { file: "src/lib/instance.ts", match: "Bruce Works OS", reason: "stock product-name migration check (Baselyn OS)" },
  { file: "src/lib/office.ts", match: "Bruce Works OS", reason: "legacy OS author name so older Office files still count as ours" },
  { file: "server/chat-blocks.ts", match: /Bruce Works phone app/, reason: "historical chat-note v2 wording kept only so older chats still strip it" },

  // Existing HTTP API routes and CSS class names (never rename)
  { file: "server/atlas-calendar.ts", match: "/os/api/atlas/calendar", reason: "existing calendar API route path" },
  { file: "server/calendar-checkoffs.ts", match: "/os/api/atlas/calendar/checkoffs", reason: "existing calendar checkoffs API route path" },
  { file: "server/index.ts", match: "/os/api/atlas/calendar", reason: "existing calendar API route path" },
  { file: "src/views/calendar.tsx", match: /^\/os\/api\/atlas\/calendar/, reason: "existing calendar API route path" },
  { file: "src/shell/CalendarNavIcon.tsx", match: "atlas-calendar-glyph", reason: "existing CSS class name" },
  { file: "src/shell/Chrome.tsx", match: /^.*atlas-(theme-toggle|build-mark)$/, reason: "existing CSS class name" },
  { file: "src/views/comms.tsx", match: "atlas-composer-modes", reason: "existing CSS class name" },

  // Existing on-disk config paths, systemd units, keychain/LaunchAgent IDs, MCP serverInfo, audit/provenance IDs
  { file: "server/config.ts", match: "bruce-works-os", reason: "default systemd unit name" },
  { file: "server/files.ts", match: "bruce-works-os", reason: "protected config folder and systemd unit name" },
  { file: "server/mcp-http.ts", match: "bruce-works-os", reason: "MCP serverInfo identifier" },
  { file: "server/preview-host.ts", match: "bruce-works-os", reason: "preview-host HTTP user-agent identifier" },
  { file: "server/boards.ts", match: "bruce-works-os", reason: "Excalidraw file source identifier" },
  { file: "server/finance.ts", match: /^bruce-works-os(:bruce|:)?$/, reason: "existing finance audit-log actor identifier" },
  { file: "server/usage-ledger.ts", match: /^source: agent:bruce-works-os\b/, reason: "existing .prov.yml provenance identifier on disk" },
  { file: "scripts/bwos-lib.mjs", match: /^(bruce-works-os-agent|bruce-works-os|mira)$/, reason: "existing keychain service, VM env path, and compat default agent lookup" },
  { file: "scripts/bwos-mcp.mjs", match: "bruce-works-os", reason: "MCP serverInfo identifier" },
  { file: "scripts/bwos-usage.mjs", match: "com.bruceworks.bwos-usage", reason: "existing macOS LaunchAgent label" },
  { file: "scripts/bwos-worker.mjs", match: /^(bruce-works-os-agent|com\.bruceworks\.bwos-worker)$/, reason: "existing keychain service and macOS LaunchAgent label" },

  // Internal brand/asset/tag/voice keys and stock-only brand helpers
  { file: "server/project-share.ts", match: "bruce-works", reason: "internal logo union discriminant" },
  { file: "server/share-brand.ts", match: /^(bruce-works|Bruce Works)$/, reason: "internal logo discriminant and stock-only bruceWorks() share brand" },
  { file: "server/instagram.ts", match: "bruceworks", reason: "internal brand key for Field Manual Instagram panels" },
  { file: "src/views/content/instagram.tsx", match: "bruceworks", reason: "internal brand key for Field Manual Instagram panels" },
  { file: "server/slide-import.ts", match: /^\/brand\/bruce-(full|poses)\.jpg$/, reason: "legacy slide-import asset path map" },
  { file: "src/lib/slides.ts", match: /^(bruce(|-explain|-think|-point)|Bruce — (standing|explaining|thinking|pointing)|\/brand\/bruce-(full|poses)\.jpg|mira|Mira|\/bots\/mira\.png|apollo|Apollo|\/bots\/apollo\.png|jade|Jade|\/bots\/jade\.png|otto|Otto|\/bots\/otto\.png)$/, reason: "stock-only BRAND_ART catalog (rendered only when STOCK is true)" },
  { file: "src/lib/ideas.ts", match: "jade-digest", reason: "existing digest tag ID stored in SQLite" },
  { file: "src/lib/device/pack.ts", match: /^(atlas|mira)$/, reason: "internal voice preset default mapping by agent ID" },
  { file: "src/lib/check-words.ts", match: /\bjade\b/, reason: "common English word (gemstone) in verification wordlist" },

  // Internal SQL/JSON owner actor ID "bruce" (stored on disk; UI shows "You" or OWNER)
  { file: "server/content.ts", match: /^bruce$|default 'bruce'|owner = 'bruce'|'bruce'/, reason: "existing SQLite owner actor ID on disk" },
  { file: "server/jot.ts", match: /^bruce$|default 'bruce'|by != 'bruce'/, reason: "existing SQLite owner actor ID on disk" },
  { file: "server/boards.ts", match: "bruce", reason: "existing internal owner actor ID" },
  { file: "server/decks.ts", match: "bruce", reason: "existing internal owner actor ID" },
  { file: "server/finance.ts", match: "bruce", reason: "existing internal owner actor ID" },
  { file: "server/ideas.ts", match: "bruce", reason: "existing internal owner actor ID" },
  { file: "server/index.ts", match: "bruce", reason: "existing internal owner actor ID" },
  { file: "server/instagram.ts", match: "bruce", reason: "existing internal owner actor ID" },
  { file: "server/music.ts", match: "bruce", reason: "existing internal owner actor ID" },
  { file: "server/office-aicheck.ts", match: "bruce", reason: "existing internal owner actor ID" },
  { file: "server/office-helper.ts", match: "bruce", reason: "existing internal owner actor ID" },
  { file: "server/office-pdf-helper.ts", match: "bruce", reason: "existing internal owner actor ID" },
  { file: "server/office-sheet-helper.ts", match: "bruce", reason: "existing internal owner actor ID" },
  { file: "server/rooms.ts", match: "bruce", reason: "existing internal owner actor ID in room messages" },
  { file: "server/slide-import.ts", match: "bruce", reason: "existing internal owner actor ID" },
  { file: "server/talk.ts", match: "bruce", reason: "existing internal owner actor ID" },
  { file: "server/watch-for-me.ts", match: "bruce", reason: "existing internal owner actor ID" },
  { file: "server/x.ts", match: "bruce", reason: "existing internal owner actor ID" },
  { file: "server/youtube.ts", match: "bruce", reason: "existing internal owner actor ID" },
  { file: "server/app-line/talks.ts", match: "bruce", reason: "existing internal owner actor ID in room messages" },
  { file: "server/crew-search.ts", match: "bruce", reason: "existing internal owner actor ID in room index" },
  { file: "src/views/content/common.tsx", match: "bruce", reason: "maps internal owner actor ID to 'You'" },
  { file: "src/views/content/ideas.tsx", match: "bruce", reason: "checks internal owner actor ID" },
  { file: "src/lib/saved-links.ts", match: "bruce", reason: "checks internal owner actor ID" },
  { file: "src/views/crew/saved.tsx", match: "bruce", reason: "checks internal owner actor ID" },
  { file: "src/views/content/ig-grid.tsx", match: "bruce", reason: "checks internal owner actor ID" },
  { file: "src/views/content/instagram.tsx", match: "bruce", reason: "checks internal owner actor ID" },
  { file: "src/views/content/needs.tsx", match: "bruce", reason: "existing internal owner actor ID" },
  { file: "src/views/content/slides.tsx", match: "bruce", reason: "checks internal owner actor ID" },
  { file: "src/views/content/x.tsx", match: /^(bruce|apollo)$/, reason: "internal owner actor ID and optional social-voice sort preference" },
  { file: "src/views/jot.tsx", match: "bruce", reason: "checks internal owner actor ID" },
  { file: "src/views/library.tsx", match: "bruce", reason: "checks internal owner actor ID" },
  { file: "src/views/rooms.tsx", match: "bruce", reason: "checks internal owner actor ID" },
  { file: "src/lib/demo-crew.ts", match: "bruce", reason: "internal room message sender ID (rendered as OWNER)" },
  { file: "src/lib/demo-content.ts", match: /^(bruce|bruceworks|jade-digest)$/, reason: "internal demo actor/brand/tag IDs" },

  // Internal Hermes profile compatibility and single-house gated features
  { file: "server/ai-spend.ts", match: /^(otto|mira\/default)$/, reason: "legacy Hermes usage-scripts path and report profile-key normalization" },
  { file: "server/app-line/pages/usage.ts", match: "mira/default", reason: "legacy usage-report profile-key normalization" },
  { file: "src/views/usage.tsx", match: "mira/default", reason: "legacy usage-report profile-key normalization" },
  { file: "server/approvals.ts", match: /^(otto|mira)$/, reason: "internal Hermes approvals-plugin profile ID compatibility" },
  { file: "server/app-line/today.ts", match: "mira", reason: "internal approvals profile ID compatibility" },
  { file: "server/family.ts", match: "otto", reason: "default family-agent profile ID preference when an otto profile exists" },
  { file: "server/app-line/index.ts", match: "mira", reason: "privateHeart pilot profile check (single-house Mira pilot; error message is STOCK-gated)" },
  { file: "server/motion.ts", match: /^(public\/bots\/otto\.png|otto\.png|apollo, jade, mira, otto, vulcan)$/, reason: "Field Manual starter asset path and stock-only CREW constant" },
  { file: "server/realtime-voice.ts", match: /Redlyn/, reason: "optional Redlyn location tool, included only when Redlyn is explicitly configured" },

  // Demo library fixtures rewritten at runtime by ownPath()/ownWho() when !STOCK
  { file: "src/lib/demo-library.ts", match: /^(Inbox\/|Projects\/|apollo|jade|mira|otto|bruce|Bruce|From Bruce)/, reason: "demo library fixtures rewritten by ownPath()/ownWho() when !STOCK" },
];

// Short allowed list for shipping shell, Python, HTML, Swift and systemd files (non-comment lines).
const LINE_ALLOWED: readonly AllowEntry[] = [
  { file: "deploy/gate.sh", match: /\.config\/bruce-works-os\/gate-skip-tests/, reason: "existing gate skip marker path on disk" },
  { file: "deploy/mac-signer/build.sh", match: /net\.bruceworks\.os-signer/, reason: "existing macOS signing identifier" },
  { file: "deploy/mac-signer/install.sh", match: /net\.bruceworks\.os-signer/, reason: "existing macOS LaunchAgent label" },
  { file: "deploy/mac-signer/uninstall.sh", match: /net\.bruceworks\.os-signer/, reason: "existing macOS LaunchAgent label" },
  { file: "deploy/mac-signer/Sources/Keychain.swift", match: /net\.bruceworks\.os-signer/, reason: "existing macOS Keychain service name" },
  { file: "deploy/helios-acestep/helios-acestep.service", match: /services\/helios-acestep/, reason: "existing systemd WorkingDirectory / ExecStart path" },
  { file: "deploy/helios-imagetools/helios-imagetools.service", match: /services\/helios-imagetools/, reason: "existing systemd WorkingDirectory / ExecStart path" },
  { file: "deploy/helios-imagetools/app.py", match: /logging\.getLogger\("helios-imagetools"\)|Small LAN-only image service for Helios|Used by Bruce Works OS/, reason: "internal logger name and developer module docstring" },
  { file: "deploy/voice-tts/app.py", match: /bruce_pick|Bruce's 21/, reason: "existing JSON key for compatibility and developer docstring" },
  { file: "scripts/ai-spend.py", match: /profiles\/otto\/scripts|mira\/default|AI spend for Bruce Works OS|Another person's OS has none of Mira's scripts|source.*Mira's|report's profile key|return \("Agent" if own else "Mira"\)|machine = MACHINE or \("This machine" if own else "Mira"\)/, reason: "legacy Hermes usage-report path, developer docstrings, and report-mode defaults (own mode uses neutral defaults)" },
  { file: "scripts/ai_spend_own.py", match: /isn't Bruce's|Mira's own usage scripts/, reason: "developer module docstring" },
  { file: "scripts/bw-invoice", match: /~\/\.config\/bruce-works-os\/env|"mira" in keys/, reason: "existing env file path and compat default agent lookup" },
  { file: "server/xai-video.py", match: /NEVER the xAI API key \(Bruce/, reason: "developer module docstring" },
  { file: "server/xai-voice.py", match: /NEVER the xAI API key \(Bruce/, reason: "developer module docstring" },
];

function isStockExpr(expr: ts.Expression): boolean {
  const txt = expr.getText().trim();
  return txt === "STOCK" || txt === "stock" || txt === "config.instance.stock" || txt === "INSTANCE.stock" || txt === "instance.stock";
}

function isNotStockExpr(expr: ts.Expression): boolean {
  return ts.isPrefixUnaryExpression(expr) && expr.operator === ts.SyntaxKind.ExclamationToken && isStockExpr(expr.operand);
}

/** True when `node` is only evaluated when STOCK is true (e.g. `stock(his, plain)` arg 0, `STOCK ? his : plain`, `if (STOCK) ...`). */
function insideStockOnly(node: ts.Node): boolean {
  let cur: ts.Node = node;
  while (cur.parent) {
    const p = cur.parent;
    if (ts.isCallExpression(p)) {
      const fn = p.expression;
      if (ts.isIdentifier(fn) && fn.text === "stock" && p.arguments[0] === cur) return true;
    } else if (ts.isConditionalExpression(p)) {
      if (isStockExpr(p.condition) && p.whenTrue === cur) return true;
      if (isNotStockExpr(p.condition) && p.whenFalse === cur) return true;
    } else if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
      if (isStockExpr(p.left) && p.right === cur) return true;
    } else if (ts.isIfStatement(p)) {
      if (isStockExpr(p.expression) && p.thenStatement === cur) return true;
      if (isNotStockExpr(p.expression) && p.elseStatement === cur) return true;
    }
    cur = p;
  }
  return false;
}

/** True when `node` is inside a `named(...)` call (or `worded(...)` in server/motion.ts, which calls `named`). */
function insideNamedCall(node: ts.Node, file: string): boolean {
  let cur: ts.Node | undefined = node.parent;
  while (cur) {
    if (ts.isCallExpression(cur)) {
      const fn = cur.expression;
      if (ts.isIdentifier(fn) && fn.text === "named" && file !== "server/family.ts") return true;
      if (ts.isPropertyAccessExpression(fn) && fn.name.text === "named") return true;
      if (file === "server/motion.ts" && ts.isIdentifier(fn) && fn.text === "worded") return true;
    }
    cur = cur.parent;
  }
  return false;
}

function matchesEntry(e: AllowEntry, file: string, text: string): boolean {
  if (e.file !== file) return false;
  return typeof e.match === "string" ? text === e.match : e.match.test(text);
}

test("server/, src/, scripts/ and deploy/ TypeScript/JS literals and JSX text contain no unguarded house names", { skip: OWN_COPY }, () => {
  const files = trackedFiles().filter((f) =>
    /^(server|src|scripts|deploy)\//.test(f) && [".ts", ".tsx", ".js", ".mjs", ".cjs", ".jsx"].includes(extname(f).toLowerCase()),
  );
  const violations: string[] = [];

  for (const f of files) {
    const abs = join(REPO, f);
    if (!statSync(abs).isFile()) continue;
    const text = readFileSync(abs, "utf8");
    if (!HOUSE_NAME.test(text)) continue;
    const ext = extname(f).toLowerCase();
    const kind = ext === ".tsx" ? ts.ScriptKind.TSX : ext === ".jsx" ? ts.ScriptKind.JSX : ext === ".ts" ? ts.ScriptKind.TS : ts.ScriptKind.JS;
    const sf = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true, kind);

    const visit = (node: ts.Node) => {
      let val: string | null = null;
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
        // Module import/export paths are file names, not runtime text.
        if (ts.isImportDeclaration(node.parent) || ts.isExportDeclaration(node.parent)) return;
        val = node.text;
      } else if (ts.isJsxText(node)) {
        val = node.getText(sf);
      }
      if (val !== null && HOUSE_NAME.test(val)) {
        const cleaned = val.trim();
        if (!insideNamedCall(node, f) && !insideStockOnly(node) && !AST_ALLOWED.some((e) => matchesEntry(e, f, cleaned) || matchesEntry(e, f, val!))) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          violations.push(`${f}:${line}: ${JSON.stringify(cleaned.replace(/\s+/g, " ").slice(0, 120))}`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }

  assert.deepEqual(violations, [], `unguarded house names in runtime code:\n${violations.join("\n")}`);
});

function stripInlineComment(line: string, ext: string): string {
  if (ext !== ".sh" && ext !== ".py" && ext !== "") return line;
  let q = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === "\\" && q !== "'") { i++; continue; }
      if (c === q) q = "";
    } else if (c === "'" || c === '"') {
      q = c;
    } else if (c === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i).trimEnd();
    }
  }
  return line;
}

test("shipping shell, Python, HTML, Swift and systemd files contain no unguarded house names", { skip: OWN_COPY }, () => {
  const files = trackedFiles().filter((f) => {
    const ext = extname(f).toLowerCase();
    if ([".sh", ".py", ".html", ".htm", ".swift", ".service"].includes(ext)) return true;
    if (/^deploy\/voice-tts\/samples-script.*\.txt$/.test(f)) return true;
    if (ext === "" && (f.startsWith("scripts/") || f.startsWith("deploy/"))) {
      const abs = join(REPO, f);
      if (!statSync(abs).isFile()) return false;
      const head = readFileSync(abs, "utf8").slice(0, 80);
      return /^#!.*\b(python|sh|bash)\b/.test(head);
    }
    return false;
  });

  const violations: string[] = [];
  for (const f of files) {
    const abs = join(REPO, f);
    if (!statSync(abs).isFile()) continue;
    const ext = extname(f).toLowerCase();
    const lines = readFileSync(abs, "utf8").split("\n");
    lines.forEach((raw, i) => {
      const trimmed = raw.trim();
      if (!trimmed) return;
      // Skip pure comment lines
      if ((ext === ".sh" || ext === ".py" || ext === ".service" || ext === "") && trimmed.startsWith("#")) return;
      if (ext === ".swift" && trimmed.startsWith("//")) return;
      if ((ext === ".html" || ext === ".htm") && /^<!--.*-->$/.test(trimmed)) return;
      const codePart = stripInlineComment(trimmed, ext);
      if (!HOUSE_NAME.test(codePart)) return;
      if (LINE_ALLOWED.some((e) => matchesEntry(e, f, trimmed))) return;
      violations.push(`${f}:${i + 1}: ${trimmed.slice(0, 120)}`);
    });
  }

  assert.deepEqual(violations, [], `unguarded house names in shipping scripts/HTML:\n${violations.join("\n")}`);
});

test("named() swaps Bruce, BRUCE, Bruce Works, Bruce Works OS and pronouns for a stranger while keeping STOCK unchanged", () => {
  const run = (instance: object) => {
    const dir = mkdtempSync(join(tmpdir(), "bwos-stranger-named-"));
    try {
      writeFileSync(join(dir, "config.json"), JSON.stringify({ host: "127.0.0.1", port: 1, library: { root: join(dir, "library") }, instance }));
      const script = `const { named } = await import("./server/instance.ts");
        console.log(JSON.stringify([
          named("BRUCE'S FOCUS RIGHT NOW (he wrote this):"),
          named("BRUCE WORKS // EDIT HANDOFF"),
          named("Turn Bruce's idea into a prompt for Bruce Works OS. He decides for himself."),
        ]));`;
      return JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], {
        cwd: REPO, encoding: "utf8", env: { ...process.env, BWOS_CONFIG: join(dir, "config.json"), BWOS_DATA: join(dir, "data") },
      }).trim()) as string[];
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const stranger = run({ product: "Baselyn OS", owner: "Alex Reed", brand: "Northwind", pronoun: "they" });
  assert.deepEqual(stranger, [
    "ALEX REED'S FOCUS RIGHT NOW (they wrote this):",
    "NORTHWIND // EDIT HANDOFF",
    "Turn Alex Reed's idea into a prompt for Baselyn OS. They decide for themself.",
  ]);
  for (const s of stranger) assert.doesNotMatch(s, HOUSE_NAME);

  const stock = run({ product: "Bruce Works OS", owner: "Bruce", brand: "Bruce Works", pronoun: "he", stock: true });
  assert.deepEqual(stock, [
    "BRUCE'S FOCUS RIGHT NOW (he wrote this):",
    "BRUCE WORKS // EDIT HANDOFF",
    "Turn Bruce's idea into a prompt for Baselyn OS. He decides for himself.",
  ]);
});

test("demo mode on a stranger's OS emits no house names on any route", { skip: OWN_COPY }, () => {
  const script = `
    globalThis.window = { __BWOS_INSTANCE__: { instance: {
      product: "Alex OS", owner: "Alex Reed", brand: "Northwind", short: "OS",
      agent: "Nova", agentProfile: "default", agentId: "nova", pronoun: "they",
      profiles: [{ id: "default", name: "Nova" }, { id: "scout", name: "Scout" }],
      nav: [], stock: false,
    } } };
    const { DEMO_SAMPLE_GETS, demoConfig, demoRoute } = await import("./src/lib/demo-api.ts");
    const { demoDevices, demoNotices } = await import("./src/lib/demo.ts");
    const { DEMO_PROJECT_CHATS, DEMO_PROJECTS } = await import("./src/lib/demo-projects.ts");
    const { demoChart } = await import("./src/lib/usage-chart.ts");
    const { HELP_TOPICS } = await import("./src/lib/help-topics.ts");
    const { getFeatures, setFeatures } = await import("./src/lib/instance.ts");
    setFeatures({ ...getFeatures(), school: true, pages: true, music: true, family: true, appLine: true, projectRepoInvites: true, messages: true });
    const RE = /\\b(bruce|mira|apollo|otto|jade|atlas|helios|redlyn|chalklyn|vulcan)\\b|bruceworks/i;
    const ID_KEYS = new Set(["id", "rootId", "brand", "session", "key", "tags", "members", "lead", "profile", "store"]);
    const OWNER_ACTOR_KEYS = new Set(["author", "createdBy", "addedBy", "owner", "owners", "actor", "by", "from"]);
    const hits = [];
    const scan = (where, v, key = "") => {
      if (typeof v === "string") {
        if (ID_KEYS.has(key)) return;
        if (OWNER_ACTOR_KEYS.has(key) && v === "bruce") return;
        if (where.includes("/catalog") && (v === "Bruce Works" || v === "Official Bruce Works catalog")) return;
        if (RE.test(v)) hits.push(where + (key ? "." + key : "") + ": " + v.slice(0, 100));
      } else if (Array.isArray(v)) {
        v.forEach((x, i) => scan(where + "[" + i + "]", x, key));
      } else if (v && typeof v === "object") {
        for (const [k, x] of Object.entries(v)) {
          if (RE.test(k)) hits.push(where + "[key:" + k + "]");
          scan(where, x, k);
        }
      }
    };
    for (const path of DEMO_SAMPLE_GETS) {
      const r = demoRoute("GET", path);
      if (r.status === 200) scan(path, r.json ?? r.body);
    }
    scan("config", demoConfig());
    scan("notices", demoNotices);
    scan("devices", demoDevices);
    scan("projects", DEMO_PROJECTS);
    scan("projectChats", DEMO_PROJECT_CHATS);
    scan("usageChart", demoChart());
    scan("helpTopics", HELP_TOPICS);
    console.log(JSON.stringify(hits));
  `;
  const hits = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: REPO, encoding: "utf8",
  }).trim()) as string[];
  assert.deepEqual(hits, [], `house names in stranger demo mode:\n${hits.join("\n")}`);
});

test("a live OS configured as a stranger serves no house names on pages or the agent API", { skip: OWN_COPY }, async () => {
  const box = await sandbox();
  const fakeBin = join(box.dir, "bin");
  mkdirSync(fakeBin, { recursive: true });
  writeFileSync(join(fakeBin, "hermes"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const dist = fakeDist(box);
  mkdirSync(join(box.dir, "hermes"), { recursive: true });
  const projRoot = join(box.dir, "nas", "channels", "northwind", "projects");
  mkdirSync(projRoot, { recursive: true });
  mkdirSync(join(box.dir, "library", "Inbox", "Alex Reed"), { recursive: true });

  configure(box, (c) => {
    c.instance = { product: "Alex OS", owner: "Alex Reed", brand: "Northwind", short: "OS", pronoun: "they", stock: false };
    c.sites = "";
    c.library = { root: join(box.dir, "library"), inboxes: ["Alex Reed"], projects: [], sources: [] };
    c.finance = { db: join(box.dir, "finance.sqlite"), invoiceDir: join(box.dir, "invoices"), invoicePrefix: "INV", quotePrefix: "Q" };
    c.content = { roots: [{ id: "yt", name: "YouTube · Northwind", path: projRoot }], maxUploadGB: 1, digest: { dir: join(box.dir, "digest") } };
    c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Nova" }, { id: "scout", name: "Scout" }] };
    c.features = { pages: true, school: true, music: true, family: true, messages: true, appLine: true };
    c.family = { calendar: "family@northwind.example", python: join(box.dir, "no-python") };
  });

  const srv = await start(box, {
    PATH: `${fakeBin}:${process.env.PATH ?? ""}`,
    BWOS_DIST: dist,
    BWOS_UNIT: "alex-os",
    BWOS_HERMES_HOME: join(box.dir, "hermes"),
    BWOS_AGENT_KEYS: `nova:${AGENT_KEY}`,
    BWOS_CLAUDE_BIN: join(box.dir, "no-claude"),
    BWOS_CODEX_BIN: join(box.dir, "no-codex"),
  });

  const hits: string[] = [];
  const ACTOR_KEYS = new Set(["owners", "actor", "author", "createdBy", "addedBy", "owner", "by", "from"]);
  const cleanPath = (s: string) => s.replaceAll(box.dir, "<sandbox>").replaceAll(tmpdir(), "<tmp>");
  const checkText = (label: string, txt: string) => {
    for (const line of txt.split("\n")) if (HOUSE_NAME.test(cleanPath(line))) hits.push(`${label}: ${line.trim().slice(0, 140)}`);
  };
  const checkJson = (label: string, v: unknown, key = "") => {
    if (typeof v === "string") {
      if (ACTOR_KEYS.has(key) && v === "bruce") return;
      if (label.includes("/catalog") && (v === "Bruce Works" || v === "Official Bruce Works catalog")) return;
      if (HOUSE_NAME.test(cleanPath(v))) hits.push(`${label}${key ? "." + key : ""}: ${v.slice(0, 140)}`);
    } else if (Array.isArray(v)) {
      v.forEach((x, i) => checkJson(`${label}[${i}]`, x, key));
    } else if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) {
        if (HOUSE_NAME.test(k)) hits.push(`${label}[key:${k}]`);
        checkJson(label, x, k);
      }
    }
  };

  try {
    for (const [path, auth] of [["/os/login", false], ["/", true], ["/manifest.webmanifest", true]] as const) {
      const r = await fetch(box.base + path, auth ? { headers: { cookie: `bwos=${TOKEN}` } } : {});
      assert.equal(r.status, 200, `${path} status`);
      const txt = await r.text();
      assert.ok(txt.includes("Alex OS"), `${path} uses stranger product name`);
      checkText(`PAGE ${path}`, txt);
    }
    for (const path of ["/os/api/config", "/os/api/content", "/os/api/content/talk/status", "/os/api/content/digest", "/os/api/schedules", "/os/api/comms/profiles", "/os/api/services", "/os/api/signins"]) {
      const r = await fetch(box.base + path, { headers: { cookie: `bwos=${TOKEN}` } });
      assert.equal(r.status, 200, `${path} status`);
      checkJson(`GET ${path}`, await r.json());
    }
    for (const path of ["/os/api/agent/whoami", "/os/api/agent/actions", "/os/api/agent/capabilities", "/os/api/agent/health", "/os/api/agent/docs/overview"]) {
      const r = await fetch(box.base + path, { headers: { authorization: `Bearer ${AGENT_KEY}` } });
      assert.equal(r.status, 200, `${path} status`);
      const data = await r.json();
      if (path === "/os/api/agent/actions") {
        assert.equal((data as any).product, "Alex OS");
        assert.equal((data as any).owner, "Alex Reed");
        assert.ok(Array.isArray((data as any).actions) && (data as any).actions.length > 50);
      }
      checkJson(`AGENT ${path}`, data);
    }
    const cliEnv = { ...process.env, HOME: box.dir, BWOS_URL: box.base, BWOS_AGENT: "nova", BWOS_AGENT_KEY: AGENT_KEY, PATH: `${fakeBin}:${process.env.PATH ?? ""}` };
    checkText("bwos --help", execFileSync(process.execPath, ["scripts/bwos.mjs", "--help"], { cwd: REPO, env: cliEnv, encoding: "utf8" }));
    checkText("bwos", execFileSync(process.execPath, ["scripts/bwos.mjs"], { cwd: REPO, env: cliEnv, encoding: "utf8" }));
    const mcpOut = execFileSync(process.execPath, ["scripts/bwos-mcp.mjs"], {
      cwd: REPO, env: cliEnv, encoding: "utf8",
      input: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) + "\n" +
             JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\n",
    });
    for (const line of mcpOut.trim().split("\n")) {
      const msg = JSON.parse(line);
      if (msg.result?.instructions) checkText("mcp.instructions", msg.result.instructions);
      if (msg.result?.tools) checkJson("mcp.tools", msg.result.tools);
    }
    assert.deepEqual(hits, [], `house names in live stranger OS:\n${hits.join("\n")}`);
  } finally {
    await stop(srv);
    rmSync(box.dir, { recursive: true, force: true });
  }
});
