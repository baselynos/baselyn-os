#!/usr/bin/env node
// This machine's AI use for Bruce Works OS (Crew → AI usage): counts Claude Code's, Codex's and Antigravity's own
// session logs (~/.claude/projects, ~/.codex/sessions, ~/.gemini + T3 Antigravity conversation DBs) into tokens per
// Pacific day and model, and sends only those counts to the OS under this machine's agent key (server/usage-devices.ts).
// Never prompts, file names, paths or session ids.
// Counting matches Mira's numbers: Claude Code as ccusage counts it (each message once, by message id + request id),
// Codex as scripts/ai-spend.py codex_cli_by_day does (token_count deltas; cached input is cache read, the rest input),
// and Antigravity as T3 Code counts its conversation SQLite DBs (deduped across steps and generations by usage id).
//   bwos-usage                 count and send
//   bwos-usage --dry-run       count and print what would be sent
//   bwos-usage --install       send every 30 minutes (a LaunchAgent) and once now
//   bwos-usage --uninstall     stop that
//   --device macbook --label MacBook   how the OS names this machine (those are the defaults)
import { readFileSync, createReadStream, existsSync, mkdirSync, readdirSync, realpathSync, statSync, copyFileSync, writeFileSync, rmSync } from "node:fs";
import { createInterface } from "node:readline";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { errorText, request } from "./bwos-lib.mjs";

const TZ = "America/Los_Angeles";
const DAYS = 30; // the OS charts 30 days (BWOS_SPEND_DAYS)
const FIELDS = ["input", "output", "cache_read", "cache_write"];
const HOME = homedir();
// A computer connected to another person's OS (Settings → Sign-ins → Connect a computer) names that OS's key store in
// BWOS_KEYCHAIN ("<its os>-agent"): its sender gets a name and a log of its own, and carries where to send and whose key.
const OTHER = process.env.BWOS_KEYCHAIN && /^[a-z0-9][a-z0-9-]{1,60}$/.test(process.env.BWOS_KEYCHAIN) ? process.env.BWOS_KEYCHAIN : "";
const LABEL_ID = OTHER ? `com.bwos.usage.${OTHER}` : "com.bruceworks.bwos-usage";
const LOG = join(HOME, "Library", "Logs", OTHER ? `bwos-usage-${OTHER}.log` : "bwos-usage.log");
const PLIST = join(HOME, "Library", "LaunchAgents", `${LABEL_ID}.plist`);
const INSTALL_DIR = join(HOME, ".local", "share", "bwos", "usage");

const args = process.argv.slice(2);
const flag = (name, dflt) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : dflt; };
const device = flag("--device", "macbook"), label = flag("--label", "MacBook");

const dayOf = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
const pacificDay = (d) => dayOf.format(d);
const zero = () => Object.fromEntries(FIELDS.map((f) => [f, 0]));
const int = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0);

function* files(root, since, ext = ".jsonl") {
  if (!existsSync(root)) return;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.name.endsWith(ext)) {
        try {
          let mtime = statSync(p).mtimeMs;
          if (ext === ".db") { try { mtime = Math.max(mtime, statSync(`${p}-wal`).mtimeMs); } catch {} }
          if (mtime >= since) yield p;
        } catch {}
      }
    }
  }
}
async function* lines(path, needle) {
  const rl = createInterface({ input: createReadStream(path, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const line of rl) if (needle.some((n) => line.includes(n))) yield line;
}

// ── Antigravity conversation SQLite + protobuf decoder (same layout as T3 Code) ──
const AGY_MODEL_IDS = {
  246: "gemini-2.5-pro", 312: "gemini-2.5-flash", 313: "gemini-2.5-flash-thinking", 329: "gemini-2.5-flash-thinking", 330: "gemini-2.5-flash-lite",
  281: "claude-sonnet-4", 282: "claude-sonnet-4", 290: "claude-opus-4", 291: "claude-opus-4",
  333: "claude-sonnet-4-5", 334: "claude-sonnet-4-5", 340: "claude-haiku-4-5", 341: "claude-haiku-4-5", 342: "gpt-oss-120b-medium",
  1026: "claude-opus-4-6", 1035: "claude-sonnet-4-6",
  1016: "gemini-3.1-pro", 1036: "gemini-3.1-pro", 1037: "gemini-3.1-pro",
  1018: "gemini-3-flash-preview", 1084: "gemini-3-flash-preview", 1047: "gemini-3-flash-preview",
  1020: "gemini-3.5-flash-medium", 1021: "gemini-3.1-flash-image", 1050: "gemini-3.1-flash-lite",
  1071: "gemini-3.6-flash-high", 1072: "gemini-3.6-flash-medium", 1073: "gemini-3.6-flash-low",
  1132: "gemini-3.5-flash-high", 1133: "gemini-3.5-flash-high", 1187: "gemini-3.5-flash-extra-low",
  1196: "gemini-3.6-flash", 1266: "gemini-3.6-flash",
  1298: "gemini-3.7-flash-high", 1299: "gemini-3.7-flash-medium", 1300: "gemini-3.7-flash-low", 1301: "gemini-3.7-flash-tiered",
  1318: "gemini-3.8-flash-high", 1319: "gemini-3.8-flash-medium", 1320: "gemini-3.8-flash-low", 1322: "gemini-3.8-flash-tiered",
  1402: "claude-opus-5-5",
  1417: "gemini-4-argon", 1418: "gemini-4-argon", 1419: "gemini-4-argon",
  1427: "gemini-4-carbon", 1437: "gemini-4-carbon",
  1525: "gemini-4-hydrogen", 1526: "gemini-4-hydrogen", 1527: "gemini-4-hydrogen",
  1532: "gemini-4-neon", 1533: "gemini-4-neon", 1537: "gemini-pro-orchestrator-neon",
  1667: "gemini-pro-orchestrator", 1669: "gemini-4-hydrogen-orchestrator", 1681: "gemini-pro-orchestrator-argon",
};
const UTF8 = new TextDecoder("utf-8", { fatal: true });

function pbFields(bytes) {
  let offset = 0;
  const result = new Map();
  const varint = () => {
    let value = 0n;
    for (let shift = 0n; shift < 70n; shift += 7n) {
      const byte = bytes[offset++];
      if (byte === undefined || (shift === 63n && byte > 1)) throw new Error("bad varint");
      value |= BigInt(byte & 127) << shift;
      if (byte < 128) return value > BigInt(Number.MAX_SAFE_INTEGER) ? value : Number(value);
    }
    throw new Error("bad varint");
  };
  while (offset < bytes.length) {
    const tag = varint();
    if (typeof tag !== "number") throw new Error("bad tag");
    const number = Math.floor(tag / 8), wire = tag % 8;
    if (number === 0) throw new Error("bad field");
    let value;
    if (wire === 0) value = varint();
    else if (wire === 1 || wire === 5 || wire === 2) {
      const length = wire === 2 ? varint() : wire === 1 ? 8 : 4;
      if (typeof length !== "number" || length > bytes.length - offset) throw new Error("bad length");
      value = bytes.subarray(offset, offset + length);
      offset += length;
      if (wire !== 2) continue;
    } else throw new Error("bad wire");
    let entries = result.get(number);
    if (!entries) { entries = []; result.set(number, entries); }
    entries.push(value);
  }
  return result;
}
const pbNum = (m, k) => { const v = m.get(k)?.[0]; return typeof v === "number" ? v : 0; };
const pbBytes = (m, k) => { const v = m.get(k)?.[0]; return v instanceof Uint8Array ? v : undefined; };
const pbNested = (m, k) => { const b = pbBytes(m, k); return b === undefined ? new Map() : pbFields(b); };
const pbText = (m, k) => { const b = pbBytes(m, k); return b === undefined ? "" : UTF8.decode(b).trim(); };
const pbTimestamp = (m) => { const s = pbNum(m, 1); return s > 0 ? s * 1000 + Math.floor(pbNum(m, 2) / 1e6) : null; };

function agyModelName(name) {
  if (!name) return "";
  const normalized = name.toLowerCase().replace(/\s*\(([^)]*)\)\s*$/, "-$1").replace(/\s+/g, "-");
  if (normalized.startsWith("claude-")) return normalized.replace(/^claude-(\d+(?:\.\d+)?)-(sonnet|opus|haiku)/, "claude-$2-$1").replaceAll(".", "-");
  return normalized;
}
const agyIsConcrete = (m) => /^(?:gemini-\d|claude-(?:sonnet|opus|haiku)-\d|gpt-)/.test(m) && !/^gemini-3-flash-(?:agent(?:-[ab])?|[ab])$/.test(m);
function agyNormalizeModel(model) {
  const base = model.replace(/-(?:extra-low|xhigh|low|medium|high|tiered|control|thinking|agent|orchestrator|trial|n|r)$/, "");
  if (/^gemini-3-flash-(?:agent(?:-[ab])?|[ab])$/.test(model)) return "gemini-3.5-flash";
  if (model === "gemini-3.7-flash-safety-le") return "gemini-3.7-flash";
  if (model === "gemini-pro-orchestrator-neon") return "gemini-4-neon";
  if (model === "gemini-pro-orchestrator-argon" || model === "gemini-pro-orchestrator-g1-pro") return "gemini-4-argon";
  if (model === "gemini-pro-orchestrator") return "gemini-4-carbon";
  const out = base === "gemini-3-flash" ? "gemini-3-flash-preview" : base;
  return out.replace(/[^\w.:/@+-]/g, "-").slice(0, 100) || "antigravity-unknown";
}
function agyRememberModel(models, id, model) {
  const prev = models.get(id);
  if (prev === undefined) models.set(id, model);
  else if (prev !== model && (prev === null || model === null || agyNormalizeModel(prev) !== agyNormalizeModel(model))) models.set(id, null);
}
function agyMetadata(bytes, step) {
  const root = pbFields(bytes);
  if (!step && pbBytes(root, 1) === undefined) throw new Error("missing gen metadata");
  const data = step ? root : pbNested(root, 1);
  const modelMsg = step ? pbNested(data, 24) : data;
  const usageBytes = pbBytes(data, step ? 9 : 4);
  const primary = usageBytes === undefined ? undefined : pbFields(usageBytes);
  const usages = primary === undefined ? [] : [primary];
  for (const retry of data.get(step ? 28 : 17) ?? []) {
    if (!(retry instanceof Uint8Array)) continue;
    const retryUsage = pbBytes(pbFields(retry), 2);
    if (retryUsage !== undefined) usages.push(pbFields(retryUsage));
  }
  const names = [pbText(modelMsg, step ? 12 : 19), pbText(modelMsg, step ? 8 : 21)].map(agyModelName);
  return {
    model: names.find(agyIsConcrete) ?? names.find((n) => n && !/^model[_-]/.test(n)) ?? "",
    modelId: pbNum(modelMsg, step ? 1 : 3) || (primary === undefined ? 0 : pbNum(primary, 1)),
    timestampMs: step ? pbTimestamp(pbNested(data, 8)) ?? pbTimestamp(pbNested(data, 1)) : pbTimestamp(pbNested(pbNested(data, 9), 4)),
    usages,
  };
}
function agyReadDb(DatabaseSync, filePath, sessionId, fallbackMs) {
  const db = new DatabaseSync(filePath, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 100");
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
    if (!tables.has("gen_metadata") && !tables.has("steps")) return null;
    const readRows = (sql, step) => {
      const entries = [];
      for (const row of db.prepare(sql).iterate()) {
        if (step && row.data == null) continue;
        if (typeof row.idx !== "number" || !(row.data instanceof Uint8Array)) continue;
        try { entries.push({ idx: row.idx, entry: agyMetadata(row.data, step) }); } catch {}
      }
      return entries.sort((a, b) => a.idx - b.idx);
    };
    const generations = tables.has("gen_metadata") ? readRows("SELECT idx, data FROM gen_metadata ORDER BY rowid", false) : [];
    let trajectoryMs = null;
    if (tables.has("trajectory_metadata_blob")) {
      for (const row of db.prepare("SELECT data FROM trajectory_metadata_blob").iterate()) {
        if (trajectoryMs !== null || !(row.data instanceof Uint8Array)) continue;
        try { trajectoryMs = pbTimestamp(pbNested(pbFields(row.data), 2)); } catch {}
      }
    }
    const steps = tables.has("steps") ? readRows("SELECT idx, metadata AS data FROM steps ORDER BY rowid", true) : [];
    const models = new Map();
    for (const { entry } of [...generations, ...steps]) if (entry.modelId > 0 && agyIsConcrete(entry.model)) agyRememberModel(models, entry.modelId, entry.model);
    const genMap = new Map(generations.map(({ idx, entry }) => [idx, entry]));
    const candidates = [];
    for (const [source, entries] of [["step", steps], ["generation", generations]]) {
      for (const { idx, entry } of entries) {
        for (const usage of entry.usages) {
          const modelId = pbNum(usage, 1) || entry.modelId;
          const gen = source === "step" ? genMap.get(idx) : undefined;
          const matches = (m) => modelId === 0 || m.modelId === modelId;
          const model = (matches(entry) && entry.model) || (gen && matches(gen) && gen.model) || "";
          const output = Math.max(int(pbNum(usage, 3)), int(pbNum(usage, 9)) + int(pbNum(usage, 10)));
          const totals = { input: int(pbNum(usage, 2)), output, cache_read: int(pbNum(usage, 5)), cache_write: int(pbNum(usage, 4)) };
          if (totals.input + totals.output + totals.cache_read + totals.cache_write === 0) continue;
          const keys = [11, 12, 7].flatMap((k) => { const id = pbText(usage, k); return id ? [`${k}:${id}`] : []; });
          candidates.push({
            sessionId, model, modelId,
            modelQuality: agyIsConcrete(model) ? 4 : model ? 1 : 0,
            timestampMs: entry.timestampMs ?? trajectoryMs ?? fallbackMs,
            timestampQuality: entry.timestampMs !== null ? 2 : trajectoryMs !== null ? 1 : 0,
            totals, keys,
          });
        }
      }
    }
    return { candidates, models };
  } finally {
    db.close();
  }
}
function antigravityDirs() {
  if (process.env.BWOS_ANTIGRAVITY_DIRS !== undefined) {
    return process.env.BWOS_ANTIGRAVITY_DIRS.split(delimiter).filter(Boolean);
  }
  const geminiHome = process.env.GEMINI_HOME || join(HOME, ".gemini");
  const t3UserData = process.env.T3_USERDATA_DIR || join(HOME, ".t3", "userdata");
  const dirs = [
    join(geminiHome, "antigravity-cli", "conversations"),
    join(geminiHome, "antigravity-acp", "conversations"),
    join(geminiHome, "antigravity-ide", "conversations"),
    join(geminiHome, "antigravity", "conversations"),
  ];
  const t3AgyRoot = join(t3UserData, "providers", "antigravity");
  if (existsSync(t3AgyRoot)) {
    let entries = [];
    try { entries = readdirSync(t3AgyRoot, { withFileTypes: true }); } catch {}
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      for (const sub of ["antigravity-acp", "antigravity-cli", "antigravity"]) {
        dirs.push(join(t3AgyRoot, e.name, sub, "conversations"));
      }
    }
  }
  return dirs;
}

// T3 also indexes general CLI logs for its Usage screen. Only the per-turn projections below
// establish that a turn ran in T3. Never add this separate view to the CLI counts above or below.
// Cost is an estimate at the cached base rates, not a bill or a historical price.
function estimatedCost(rates, model, provider, counts) {
  if (!Object.values(counts).some(Boolean)) return 0;
  if (typeof model !== "string" || !model) return null;
  const rate = rates?.[model] ?? (provider === "antigravity" ? rates?.["gemini/" + agyNormalizeModel(model)] : null);
  const keys = { input: "input_cost_per_token", output: "output_cost_per_token",
    cache_write: "cache_creation_input_token_cost", cache_read: "cache_read_input_token_cost" };
  let cost = 0;
  for (const field of FIELDS) {
    if (!counts[field]) continue;
    const price = rate?.[keys[field]];
    if (!Number.isFinite(price) || price < 0 || price > 1) return null;
    cost += price * counts[field];
  }
  return cost;
}

const T3_DIR = process.env.T3_USERDATA_DIR || join(HOME, ".t3", "userdata");
const hour = 3_600_000;
function rateCatalog(dir) {
  const file = join(dir, "usage-model-rates.json");
  try {
    if (statSync(file).size <= 32 * 1024 * 1024) return JSON.parse(readFileSync(file, "utf8")).document;
  } catch { /* Counts still stand when there is no local price catalog. */ }
  return null;
}

// One latest snapshot per provider turn. The SQL only returns timestamp, fixed provider category,
// model for local pricing, and usage counters. Native dedup keys never leave SQLite.
export async function collectT3(now = new Date(), dir = T3_DIR, rates = rateCatalog(dir)) {
  const path = join(dir, "statev2.sqlite");
  if (!existsSync(path)) return undefined;
  const firstHour = Math.floor(+now / hour) * hour - 23 * hour;
  const firstDay = new Date(Date.parse(pacificDay(now)) - 364 * 24 * hour).toISOString().slice(0, 10);
  let db;
  try {
    const { DatabaseSync } = await import("node:sqlite");
    db = new DatabaseSync(path, { readOnly: true });
    db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF");
    const turns = db.prepare(`
      WITH records AS (
        SELECT CASE WHEN p.driver IN ('claudeAgent','codex','antigravity') THEN p.driver ELSE 'other' END AS provider,
          t.started_at AS stamp, json_extract(t.payload_json,'$.turnTokenUsage') AS u,
          json_extract(t.payload_json,'$.model') AS model,
          ROW_NUMBER() OVER (PARTITION BY p.driver,
            COALESCE(NULLIF(json_extract(t.payload_json,'$.nativeTurnRef.nativeId'),''),t.provider_turn_id)
            ORDER BY CASE json_extract(t.payload_json,'$.turnTokenUsage.usageStatus')
              WHEN 'complete' THEN 0 WHEN 'partial' THEN 1 ELSE 2 END, t.started_at DESC, t.provider_turn_id) AS rn
        FROM orchestration_v2_projection_provider_turns t
        JOIN orchestration_v2_projection_provider_threads p USING(provider_thread_id)
        WHERE t.started_at >= ? AND t.status <> 'running' AND json_valid(t.payload_json)
      )
      SELECT stamp, provider, json_extract(u,'$.usageStatus') AS status,
        CASE WHEN json_array_length(u,'$.models') > 1 THEN NULL
             ELSE COALESCE(json_extract(u,'$.models[0]'),model) END AS model,
        json_extract(u,'$.inputTokens') AS total_input, json_extract(u,'$.outputTokens') AS output,
        COALESCE(json_extract(u,'$.cachedInputTokens'),0) AS cache_read,
        COALESCE(json_extract(u,'$.cacheCreationTokens'),0) AS cache_write
      FROM records WHERE rn=1 AND (u IS NULL OR json_extract(u,'$.usageScope')='main_agent')`);
    const days = {}, hours = {};
    for (const row of turns.iterate(firstDay)) {
      const ms = Date.parse(row.stamp);
      if (!Number.isFinite(ms) || ms > +now) continue;
      const day = pacificDay(ms);
      if (day < firstDay) continue;
      const { provider, total_input, output, cache_read, cache_write } = row;
      // T3's input includes cache reads and writes; reasoning is already in output.
      const counts = { input: total_input - cache_read - cache_write, output, cache_read, cache_write };
      const measured = ["complete", "partial"].includes(row.status) && Number.isSafeInteger(total_input)
        && Object.values(counts).every((v) => Number.isSafeInteger(v) && v >= 0 && v <= 1e13);
      const cost = measured ? estimatedCost(rates, row.model, provider, counts) : null;
      const addTurn = (series, stamp) => {
        const bucket = series[stamp] ??= {};
        const t = bucket[provider] ??= { ...zero(), turns: 0, partial: 0, unavailable: 0, cost: 0 };
        if (!measured) { t.unavailable++; return; }
        t.turns++;
        if (row.status === "partial") t.partial++;
        for (const f of FIELDS) t[f] += counts[f];
        t.cost = cost === null || t.cost === null ? null : t.cost + cost;
      };
      addTurn(days, day);
      if (ms >= firstHour) addTurn(hours, new Date(Math.floor(ms / hour) * hour).toISOString());
    }
    for (const series of [days, hours]) for (const bucket of Object.values(series))
      for (const t of Object.values(bucket)) t.cost = t.turns && t.cost !== null ? Number(t.cost.toFixed(9)) : null;
    return { days, hours };
  } catch { return undefined; } // Missing, busy or incompatible T3 must not block the ordinary device report.
  finally { db?.close(); }
}

export async function collect(now = new Date()) {
  const since = new Date(now.getTime() - DAYS * 86_400_000);
  const cutoff = now.getTime() - 7 * 86_400_000;
  const tools = {
    claudeCode: { window: {}, days: {}, sessions: new Set() },
    codexCli: { window: {}, days: {}, sessions: new Set() },
    antigravity: { window: {}, days: {}, sessions: new Set() },
  };
  // At most 24 UTC hours × three tools. Reuse the very same deltas as daily totals.
  // A file modification time is not an hour of use. Never replace missing hours with zeroes.
  const rates = rateCatalog(T3_DIR), hours = {};
  const firstHour = Math.floor(+now / hour) * hour - 23 * hour;
  const add = (tool, when, model, t, session, timed = true) => {
    if (timed && +when >= firstHour && +when <= +now) {
      const key = new Date(Math.floor(+when / hour) * hour).toISOString();
      const bucket = hours[key] ??= {};
      const point = bucket[tool] ??= [0, 0];
      point[0] += t.input + t.output + t.cache_read + t.cache_write;
      const cost = estimatedCost(rates, model, tool, t);
      point[1] = cost === null || point[1] === null ? null : point[1] + cost;
    }
    const day = pacificDay(when), T = tools[tool];
    const d = ((T.days[day] ??= {})[model] ??= zero());
    for (const f of FIELDS) d[f] += t[f];
    if (when.getTime() >= cutoff) {
      const w = (T.window[model] ??= zero());
      for (const f of FIELDS) w[f] += t[f];
      T.sessions.add(session);
    }
  };

  // Claude Code: one line per message part, each repeating the message's usage; resumed sessions copy earlier lines
  const seen = new Set();
  for (const path of files(join(process.env.CLAUDE_CONFIG_DIR || join(HOME, ".claude"), "projects"), since.getTime())) {
    try {
      for await (const line of lines(path, ['"usage"'])) {
        let j; try { j = JSON.parse(line); } catch { continue; }
        const m = j.message, u = m?.usage;
        if (!u || !j.timestamp || !m.model || m.model === "<synthetic>") continue;
        if (m.id && j.requestId) { const k = `${m.id}:${j.requestId}`; if (seen.has(k)) continue; seen.add(k); }
        const when = new Date(j.timestamp);
        if (isNaN(+when) || when < since) continue;
        const t = { input: int(u.input_tokens), output: int(u.output_tokens), cache_read: int(u.cache_read_input_tokens), cache_write: int(u.cache_creation_input_tokens) };
        if (t.input + t.output + t.cache_read + t.cache_write) add("claudeCode", when, m.model, t, j.sessionId ?? path);
      }
    } catch {}
  }

  // Codex: each token_count event carries the session's running total; count what changed since the last one
  for (const path of files(join(process.env.CODEX_HOME || join(HOME, ".codex"), "sessions"), since.getTime())) {
    let model = "unknown", prev = zero();
    try {
      for await (const line of lines(path, ['"token_count"', '"turn_context"'])) {
        let e; try { e = JSON.parse(line); } catch { continue; }
        const p = e.payload ?? {};
        if (e.type === "turn_context" && p.model) model = p.model;
        if (e.type !== "event_msg" || p.type !== "token_count") continue;
        const u = p.info?.total_token_usage;
        if (!u) continue;
        const cur = { input: int(u.input_tokens), output: int(u.output_tokens), cache_read: int(u.cached_input_tokens), cache_write: 0 };
        const d = Object.fromEntries(FIELDS.map((f) => [f, Math.max(0, cur[f] - prev[f])]));
        prev = cur;
        const when = new Date(e.timestamp ?? "");
        if (isNaN(+when) || when < since) continue;
        const t = { input: Math.max(0, d.input - d.cache_read), output: d.output, cache_read: d.cache_read, cache_write: 0 };
        if (t.input + t.output + t.cache_read) add("codexCli", when, model, t, path);
      }
    } catch {}
  }

  // Antigravity: local conversation SQLite DBs (~/.gemini and T3 provider profiles), deduped by usage key across tables/files
  let DatabaseSync = null;
  try { ({ DatabaseSync } = await import("node:sqlite")); } catch {}
  if (DatabaseSync) {
    const visited = new Set(), models = new Map(), pending = [];
    for (const root of antigravityDirs()) {
      for (const path of files(root, since.getTime(), ".db")) {
        let canonical = path, fallbackMs = now.getTime();
        try { canonical = realpathSync(path); fallbackMs = statSync(path).mtimeMs; } catch { continue; }
        if (visited.has(canonical)) continue;
        visited.add(canonical);
        try {
          const data = agyReadDb(DatabaseSync, path, basename(path, ".db"), fallbackMs);
          if (!data) continue;
          for (const [id, m] of data.models) agyRememberModel(models, id, m);
          pending.push(data);
        } catch {}
      }
    }
    const identities = new Map(), groups = [];
    const find = (i) => {
      let r = i;
      while (groups[r].parent !== r) r = groups[r].parent;
      while (i !== r) { const p = groups[i].parent; groups[i].parent = r; i = p; }
      return r;
    };
    const merge = (l, r) => {
      let a = find(l), b = find(r);
      if (a === b) return a;
      if (groups[a].size < groups[b].size) [a, b] = [b, a];
      const t = groups[a], s = groups[b];
      const first = t.owner < s.owner ? t : s;
      const bestModel = s.modelQuality === t.modelQuality ? first : s.modelQuality > t.modelQuality ? s : t;
      const bestTime = s.timestampQuality > t.timestampQuality || (s.timestampQuality === t.timestampQuality && s.timestampMs < t.timestampMs) ? s : t;
      t.model = bestModel.model;
      t.modelQuality = bestModel.modelQuality;
      t.timestampMs = bestTime.timestampMs;
      t.timestampQuality = bestTime.timestampQuality;
      t.sessionId = first.sessionId;
      t.owner = first.owner;
      for (const f of FIELDS) t.totals[f] = Math.max(t.totals[f], s.totals[f]);
      t.size += s.size;
      s.parent = a;
      return a;
    };
    for (const data of pending) {
      for (const c of data.candidates) {
        const learned = models.get(c.modelId);
        const fallback = learned === null ? undefined : AGY_MODEL_IDS[c.modelId];
        const model = (c.modelQuality === 4 ? c.model : "") || learned || fallback || c.model || (c.modelId > 0 ? `antigravity-model-${c.modelId}` : "antigravity-unknown");
        const idx = groups.length;
        groups.push({
          ...c, model,
          modelQuality: c.modelQuality === 4 ? 4 : learned ? 3 : fallback ? 2 : c.modelQuality,
          totals: { ...c.totals }, parent: idx, size: 1, owner: idx,
        });
        for (const k of c.keys) {
          const existing = identities.get(k);
          if (existing !== undefined) merge(idx, existing);
          identities.set(k, idx);
        }
      }
    }
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      if (g.parent !== i || g.timestampMs < since.getTime()) continue;
      const when = new Date(g.timestampMs);
      if (isNaN(+when) || when < since) continue;
      add("antigravity", when, agyNormalizeModel(g.model), g.totals, g.sessionId, g.timestampQuality === 2);
    }
  }

  for (const bucket of Object.values(hours)) for (const point of Object.values(bucket))
    if (point[1] !== null) point[1] = Number(point[1].toFixed(9));
  const t3 = await collectT3(now, T3_DIR, rates);
  const days = {};
  for (const [tool, T] of Object.entries(tools)) for (const [day, models] of Object.entries(T.days)) (days[day] ??= {})[tool] = models;
  return {
    device, label, generatedAt: now.toISOString(), tz: TZ, ...(t3 && { t3 }), ...(Object.keys(hours).length && { hours }),
    window: { claudeCode: tools.claudeCode.window, codexCli: tools.codexCli.window, antigravity: tools.antigravity.window },
    days,
    sessions: { claudeCode: tools.claudeCode.sessions.size, codexCli: tools.codexCli.sessions.size, antigravity: tools.antigravity.sessions.size },
  };
}

const total = (byModel) => Object.values(byModel ?? {}).reduce((a, t) => a + FIELDS.reduce((s, f) => s + t[f], 0), 0);
const short = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1e3)}K`);
const describe = (r) => {
  const base = `Claude Code ${short(total(r.window.claudeCode))} tokens in ${r.sessions.claudeCode} sessions, Codex ${short(total(r.window.codexCli))} in ${r.sessions.codexCli}`;
  const agy = total(r.window.antigravity) > 0 || (r.sessions.antigravity ?? 0) > 0 ? `, Antigravity ${short(total(r.window.antigravity))} in ${r.sessions.antigravity}` : "";
  return `${base}${agy} (7 days)`;
};

function install() {
  mkdirSync(INSTALL_DIR, { recursive: true });
  for (const f of ["bwos-usage.mjs", "bwos-lib.mjs"]) copyFileSync(join(import.meta.dirname, f), join(INSTALL_DIR, f));
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const argv = [process.execPath, join(INSTALL_DIR, "bwos-usage.mjs"), "--device", device, "--label", label];
  // where to send and whose key, for an OS that isn't the default one (launchd starts it with none of the shell's variables)
  const env = ["BWOS_URL", "BWOS_KEYCHAIN", "BWOS_AGENT"].filter((k) => OTHER && process.env[k]).map((k) => `<key>${k}</key><string>${esc(process.env[k])}</string>`).join("");
  mkdirSync(join(HOME, "Library", "LaunchAgents"), { recursive: true });
  mkdirSync(join(HOME, "Library", "Logs"), { recursive: true });
  writeFileSync(PLIST, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL_ID}</string>
  <key>ProgramArguments</key><array>${argv.map((a) => `<string>${esc(a)}</string>`).join("")}</array>${env ? `
  <key>EnvironmentVariables</key><dict>${env}</dict>` : ""}
  <key>StartInterval</key><integer>1800</integer>
  <key>RunAtLoad</key><true/>
  <key>LowPriorityIO</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>${esc(LOG)}</string>
  <key>StandardErrorPath</key><string>${esc(LOG)}</string>
</dict></plist>
`);
  const gui = `gui/${process.getuid()}`;
  try { execFileSync("launchctl", ["bootout", gui, PLIST], { stdio: "ignore" }); } catch {}
  execFileSync("launchctl", ["bootstrap", gui, PLIST]);
  console.log(`✓ Sends this Mac's AI usage to the OS every 30 minutes (${PLIST}); log: ${LOG.replace(HOME, "~")}`);
}
function uninstall() {
  try { execFileSync("launchctl", ["bootout", `gui/${process.getuid()}`, PLIST], { stdio: "ignore" }); } catch {}
  rmSync(PLIST, { force: true });
  console.log("✓ Stopped sending this Mac's AI usage");
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("bwos-usage.mjs")) {
  if (args.includes("--uninstall")) uninstall();
  else if (args.includes("--install")) install();
  else {
    const t0 = Date.now();
    const report = await collect();
    if (args.includes("--dry-run")) {
      console.log(JSON.stringify({ ...report, days: `${Object.keys(report.days).length} days` }, null, 2));
      console.log(`${describe(report)} · counted in ${((Date.now() - t0) / 1000).toFixed(1)} s · not sent (dry run)`);
    } else {
      // Away from home without Tailscale the OS can't be reached: say so in one line and stop. Nothing is lost, since every
      // run counts the whole 30 days again and the OS keeps only the newest report, so the next send that gets through
      // catches up.
      let r;
      try { r = await request("POST", "/os/api/agent/usage", { body: report, timeoutMs: 60_000 }); }
      catch (e) { console.error(`${new Date().toISOString()} not sent, will try again in 30 minutes: ${e.message}`); process.exit(0); }
      if (r.status !== 200) { console.error(`${new Date().toISOString()} not sent: ${errorText(r)}`); process.exit(1); }
      console.log(`${new Date().toISOString()} sent: ${describe(report)} · ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    }
  }
}
