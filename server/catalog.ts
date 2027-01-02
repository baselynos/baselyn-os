// Zero-hosting Add-ons & Skins Catalog (the Market).
//
// Security model:
//   - Every catalog entry MUST pin an exact 40-char git commit SHA (never a branch name or "latest") plus per-file
//     SHA-256 checksums and an overall bundle SHA-256 digest. Duplicate IDs and case-folded path collisions are refused.
//   - Every downloaded file is verified in memory against its SHA-256 (and the bundle digest) BEFORE a single byte is
//     written to disk.
//   - Skins are additionally scanned in memory before writing to refuse external addresses in CSS/SVG (tokenized string +
//     comment pass blocking url(), src(), image-set(), image(), @import, @font-face, external SVG href/src/SMIL, scripts,
//     event handlers). Validated skins install into `data/skins/<id>/` and switch live with zero server restart.
//   - Custom catalog URLs require https://, enforce a public-internet destination fence (blocking loopback, LAN,
//     Tailscale/CGNAT, ULA, and cloud metadata IPs at URL parse and socket connect time), refuse redirects, and NEVER
//     receive BWOS_CATALOG_TOKEN (which is sent strictly to https://api.github.com with redirect: "error").
//   - Add-ons execute code as the OS Unix user. Catalog add-on installs are OFF by default behind
//     `catalog.allowAddonInstalls`. Even when enabled, v1 restricts catalog add-ons to official first-party Bruce Works
//     add-ons from `baselynos/os-catalog`, binds owner consent to the exact commit SHA + bundle SHA-256 reviewed, takes
//     an exclusive lock before the first await, and runs a best-effort static lint in memory.
//   - Every add-on install and removal is staged, checked, switched and watched (changeAddon below;
//     server/catalog-addons.ts, server/catalog-txn.ts): the change is made in a throwaway copy of the OS's code (in a
//     folder private to this OS), which must pass the type check, the interface build and a smoke test before the running
//     OS is touched; the switch puts every replaced path aside beside it and journals each step; a guard running outside
//     the OS's service keeps the change only when the OS comes back healthy with the right add-ons in time, and
//     otherwise puts everything back and restarts on it. One lock covers catalog changes and core updates.
//   - Installed catalog add-ons are listed in addons/.catalog.json (with each file's SHA-256), so self-service core
//     updates keep them, check them against the new core in a staged copy first, and refuse an update that breaks one
//     (server/updates.ts, deploy/template/update.sh).
//   - Templates (setup recipes) are pinned too: each names its look, layout, add-ons and feature switches by exact
//     commit + SHA-256, and the recipe itself carries a SHA-256 over all of them (computeTemplateSha256), so one edited
//     piece invalidates it. A recipe never carries settings, data, keys, folders, code or links (anything else is
//     refused). Its pieces are only the catalog's own entries at those exact pins; install consent is bound to the
//     recipe's pin; every piece is downloaded and verified in memory first; and the whole recipe is applied as ONE
//     journaled switch (installTemplate): its add-ons staged and checked like any catalog add-on (and listed in
//     addons/.catalog.json, so updates keep them), its look and switches switched with them in the same journal (each
//     swapped beside itself in the data folder), under the shared change lock, from the private staging folder and
//     never through a link, so a failed check changes nothing and a failed restart or a stop part-way puts all of it
//     back. It never starts over a pending or interrupted change. Add-on pieces stay off by default.
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from "node:dns";
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { AddonClient, AddonDef } from "../src/lib/addon.ts";
import {
  effective, FEATURE_KEYS, FEATURE_REGISTRY, isFeatureKey, onOver, present, registryWith, type FeatureChoices, type FeatureKey, type FeaturesState,
} from "../src/lib/instance-defs.ts";
import { isLayoutId, layoutOf } from "../src/lib/layouts.ts";
import { ADDON_CLIENTS } from "../addons/client.ts";
import { ADDON_DEFS } from "../addons/defs.ts";
import { readAddonManifest } from "../scripts/sync-addons.mjs";
import {
  checkInstalled, checkStage, copyCodeIntoStage, dropAddonFromStage, LIST_FILES, LIST_NAME, listEntryFromStage, listPath,
  makeStageDir, PlainRefusal, putAddonInStage, readAddonList, readAddonListQuiet, removeStage, safeJoin, wireStage, writeAddonListFile,
  type AddonList, type AddonSwitch, type CheckFailure, type StepName,
} from "./catalog-addons.ts";
import {
  applyTxn, changeLockHeld, changePending, commitTxn, DATA_STAGE, guardRunning, healthUrlFor, MAX_FOLDERS, noteBoot, prepareTxn, readLast,
  readTxn, recoverLocked, rollbackTxn, STAGE_REL, takeChangeLock, tidyAfterChanges, writeLast,
} from "./catalog-txn.ts";
import { startedThroughBoot, startPaths } from "./catalog-boot.ts";
import { NO_SHOP, parseShop, picture, shopPrice, shopView, type Shop, type ShopView } from "./catalog-shop.ts";
import { childEnv, secret } from "./child-env.ts";
import { config, DATA, ROOT, UNIT } from "./config.ts";
import { DATA_BUSY, DataBusy, dataBusy, withDataWrite } from "./data-change.ts";
import * as features from "./features.ts";
import * as layout from "./layout.ts";
import { blockedPublicIp, FenceError, LOCAL_HOST_RE } from "./remote-fence.ts";
import * as skin from "./skin.ts";
import * as updates from "./updates.ts";

export const DEFAULT_CATALOG_REPO = "baselynos/os-catalog";
// Where the official catalog lived before it moved to the baselynos org (2026-12-09). GitHub answers the old address
// with a redirect, which the fetch refuses, so an install still set to it reads the new one; and what was installed from
// it keeps its official mark.
// Match legacy installs without shipping the original personal account name.
const formerCatalog = (repo: string) => createHash("sha256").update(repo).digest("hex") === "ed129f749251b48bb6d5d29090fa09b7dae29c7c2b69d6c825307d88e28abf40";
const isOfficialRepo = (repo: unknown) => repo === DEFAULT_CATALOG_REPO || (typeof repo === "string" && formerCatalog(repo));
const REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const BRANCH_RE = /^[A-Za-z0-9._/-]{1,80}$/;
export const COMMIT_RE = /^[0-9a-f]{40}$/;
export const SHA256_RE = /^[0-9a-f]{64}$/;
const SKIN_EXTS = new Set([".json", ".css", ".svg", ".png", ".jpg", ".jpeg", ".webp", ".woff2"]);
const ADDON_EXTS = new Set([".json", ".ts", ".tsx", ".css", ".svg", ".md"]);
const HEX_COLOR = /^#[0-9a-f]{3}([0-9a-f]{3})?$/i;

const MAX_CATALOG_BYTES = 1_000_000;
const MAX_SKIN_FILE_BYTES = 2_000_000;
const MAX_SKIN_TOTAL_BYTES = 10_000_000;
const MAX_ADDON_FILE_BYTES = 512_000;
const MAX_ADDON_TOTAL_BYTES = 5_000_000;
const FETCH_TIMEOUT_MS = 12_000;
const FETCH_DEADLINE_MS = 30_000;
const CACHE_FRESH_MS = 5 * 60_000;
const MAX_INSTALL_CACHE_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_CATALOG_ENTRIES = 200;

export type PinnedFile = {
  path: string;
  sha256: string;
};

export type CatalogSkinEntry = {
  id: string;
  name: string;
  description: string;
  author?: string;
  version: string;
  official: boolean;
  commit: string;
  sha256: string;
  defaultTheme?: "dark" | "light" | "system";
  swatches?: string[];
  tags?: string[];
  path: string;
  files: PinnedFile[];
};

export type CatalogAddonEntry = {
  id: string;
  name: string;
  description: string;
  author?: string;
  version: string;
  category?: string;
  official: boolean;
  commit: string;
  sha256: string;
  permissions?: string[];
  tags?: string[];
  path: string;
  files: PinnedFile[];
};

/** A piece a template names: a catalog skin or add-on, at the exact commit + bundle SHA-256 the catalog lists it at. */
export type TemplatePieceRef = {
  id: string;
  commit: string;
  sha256: string;
};

/** A template's layout: one of the OS's built-in layouts, or a layout add-on from the catalog (pinned like any add-on). */
export type TemplateLayoutRef =
  | { kind: "core"; id: string }
  | { kind: "addon"; id: string; commit: string; sha256: string };

/** A setup recipe: which look, layout, add-ons and feature switches to put together, each pinned, and the recipe's own
 *  SHA-256 over all of them (computeTemplateSha256). Never settings, data, keys, folders, code or links. */
export type CatalogTemplateEntry = {
  id: string;
  name: string;
  description: string;
  author: string;
  version: string;
  official: boolean;
  commit: string;
  sha256: string;
  tags: string[];
  skin?: TemplatePieceRef;
  layout?: TemplateLayoutRef;
  addons: TemplatePieceRef[];
  features: FeatureKey[];
};

export type CatalogDocument = {
  version: 1;
  updatedAt?: string;
  skins: CatalogSkinEntry[];
  addons: CatalogAddonEntry[];
  templates: CatalogTemplateEntry[];
  /** the Market's words and pictures (server/catalog-shop.ts): prices may restrict an install */
  shop: Shop;
};

export type CatalogSkinItem = {
  preview?: string;
  catalogUrl?: string;
  id: string;
  name: string;
  description: string;
  author: string;
  version: string;
  official: boolean;
  commit?: string;
  sha256?: string;
  defaultTheme: "dark" | "light" | "system" | null;
  swatches: string[];
  tags: string[];
  installed: boolean;
  active: boolean;
  inCatalog: boolean;
  updateAvailable: boolean;
  removable: boolean;
  installedVersion?: string;
  installedAt?: string;
};

export type CatalogAddonItem = {
  catalogUrl?: string;
  id: string;
  name: string;
  description: string;
  author: string;
  version: string;
  category: string;
  official: boolean;
  commit?: string;
  sha256?: string;
  permissions: string[];
  tags: string[];
  sourceLabel: string;
  installed: boolean;
  installedBy: "catalog" | "manual" | null;
  inCatalog: boolean;
  updateAvailable: boolean;
  installedVersion?: string;
  removable: boolean;
  /** what's wrong with an installed catalog add-on's files, in plain words (null when nothing is) */
  problem: string | null;
};

/** One piece of a template's plan, in plain words (no pins, checksums or paths: those stay on the server). */
export type TemplatePlanPiece = {
  kind: "skin" | "layout" | "addon" | "feature";
  id: string;
  name: string;
  author: string;
  status: "install" | "update" | "activate" | "enable" | "already_installed" | "already_on" | "unavailable";
  /** what it changes on the OS */
  touches: string;
  runsCode: boolean;
  /** why it's skipped, or a note on what's already there */
  note?: string;
};

/** Everything a template would do on this OS, piece by piece, before the owner says yes. */
export type TemplatePlan = {
  id: string;
  name: string;
  description: string;
  author: string;
  official: boolean;
  pieces: TemplatePlanPiece[];
  installCount: number;
  unavailableCount: number;
  runsCode: boolean;
  canInstall: boolean;
};

export type CatalogTemplateItem = {
  id: string;
  name: string;
  description: string;
  author: string;
  version: string;
  official: boolean;
  tags: string[];
  /** the recipe's pin, sent back with the install so consent is bound to the exact recipe reviewed (never shown) */
  commit: string;
  sha256: string;
  /** what's in it, by name only, worked out from the catalog alone (nothing on this OS is looked at) */
  recipe: { kind: TemplatePlanPiece["kind"]; name: string }[];
  /** what it would do on this OS, piece by piece: only for the owner's own sign-in on an OS with sign-in on (the only
   *  one that can look a setup over or install it); null otherwise, with `whyNoPlan` in plain words */
  plan: TemplatePlan | null;
  whyNoPlan: string | null;
};

/** Why a template card carries no plan: setups are looked over and installed from the owner's own sign-in only. */
export const TEMPLATE_SIGN_IN = "Setups can only be looked over or installed on an OS with sign-in turned on, from the owner's own sign-in.";

/** The last add-on install or removal: being checked after its restart, done, put back, or refused before anything
 *  changed. */
export type AddonChange = {
  state: "ok" | "checking" | "rolled_back" | "refused";
  action: "install" | "remove";
  name: string;
  at: string;
  message: string;
};

export type CatalogResponse = {
  source: string;
  fetchedAt: string | null;
  offline: boolean;
  error: string | null;
  activeSkin: string | null;
  hostSkin: ReturnType<typeof skin.hostSkinInfo>;
  skins: CatalogSkinItem[];
  addons: CatalogAddonItem[];
  templates: CatalogTemplateItem[];
  shop: ShopView;
  canInstallAddons: boolean;
  whyNoAddons: string | null;
  lastAddonChange: AddonChange | null;
};

type CachedCatalog = {
  source: string;
  fetchedAt: string;
  doc: CatalogDocument;
};

type SourceSpec =
  | { kind: "local"; dir: string; label: string }
  | { kind: "http"; baseUrl: string; catalogUrl: string; label: string }
  | { kind: "github"; repo: string; branch: string; label: string };

let memoryCache: CachedCatalog | null = null;
let addonOpRunning = false;
const skinOpsInFlight = new Set<string>();

const cacheFile = () => join(DATA, "catalog-cache.json");
/** The OS's code folder, as the start-up put-back resolved it (server/catalog-boot.ts): the server's own (tests: theirs). */
const repoRoot = () => startPaths().root;

/** Deterministic SHA-256 digest of a sorted pinned file manifest (server/skin.ts bundleSha256: the same one checks an
 *  installed look's files again). */
export function computeBundleSha256(files: readonly PinnedFile[]): string {
  return skin.bundleSha256(files);
}

/** Deterministic SHA-256 of a template recipe: its id and its pinned pieces and switches only (order of add-ons and
 *  switches doesn't matter; names, words and tags aren't covered). */
export function computeTemplateSha256(t: {
  id: string;
  skin?: TemplatePieceRef | null;
  layout?: TemplateLayoutRef | null;
  addons: readonly TemplatePieceRef[];
  features: readonly string[];
}): string {
  const canonical = {
    id: t.id,
    skin: t.skin ? { id: t.skin.id, commit: t.skin.commit, sha256: t.skin.sha256 } : null,
    layout: t.layout
      ? t.layout.kind === "core"
        ? { kind: "core", id: t.layout.id }
        : { kind: "addon", id: t.layout.id, commit: t.layout.commit, sha256: t.layout.sha256 }
      : null,
    addons: [...t.addons]
      .map((a) => ({ id: a.id, commit: a.commit, sha256: a.sha256 }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    features: [...new Set(t.features)].sort(),
  };
  return createHash("sha256").update(JSON.stringify(canonical), "utf8").digest("hex");
}

function sha256Hex(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function hashesEqual(a: string, b: string): boolean {
  if (!SHA256_RE.test(a) || !SHA256_RE.test(b)) return false;
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

/** Public-internet IP fence for custom catalog HTTPS endpoints (server/remote-fence.ts blockedPublicIp, shared with the
 *  connected AIs in server/connectors.ts): blocks everything blockedRemoteIp blocks PLUS IPv4 private/loopback/Tailscale/
 *  TEST-NET ranges, and for IPv6 allows ONLY public global unicast (2000::/3) minus special/documentation/tunneling ranges. */
export const blockedCatalogIp = (ip: string): boolean => blockedPublicIp(ip);

function isTestLoopbackAllowed(u: URL): boolean {
  if (process.env.NODE_ENV !== "test" || process.env.BWOS_CATALOG_STRICT_FENCE === "1") return false;
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  if (u.username || u.password) return false;
  const host = u.hostname.replace(/^\[|\]$/g, "");
  return host === "127.0.0.1" || host === "::1";
}

/** Validate a custom HTTP(S) catalog URL: https:// only, no credentials, no loopback/LAN/metadata targets. */
export function validateCustomCatalogUrl(raw: string): URL {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2_048 || /[\x00-\x20\x7f-\x9f\\]/.test(trimmed)) {
    throw new FenceError("Catalog URL is not a valid address.");
  }
  const u = URL.parse(trimmed);
  if (!u || (u.protocol !== "http:" && u.protocol !== "https:")) {
    throw new FenceError("Custom catalog URLs must use https://.");
  }
  if (u.username || u.password) {
    throw new FenceError("Catalog URL must not include a user name or password.");
  }
  if (isTestLoopbackAllowed(u)) return u;
  if (u.protocol !== "https:") {
    throw new FenceError("Custom catalog URLs must use https://.");
  }
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (!host || host === "." || LOCAL_HOST_RE.test(host)) {
    throw new FenceError("Catalog URL cannot point at localhost, local network names, or metadata services.");
  }
  if (isIP(host) && blockedCatalogIp(host)) {
    throw new FenceError("Catalog URL cannot point at loopback, private network, or reserved IP addresses.");
  }
  if (!isIP(host) && !/^[a-z0-9.-]+$/i.test(host)) {
    throw new FenceError("Catalog URL has an invalid host name.");
  }
  return u;
}

function catalogDnsLookup(host: string, options: LookupOptions | number | undefined, callback: (...args: any[]) => void) {
  const opts = typeof options === "object" && options ? options : {};
  if (LOCAL_HOST_RE.test(host)) return callback(new FenceError("Catalog URL cannot point at localhost, local network names, or metadata services."));
  dnsLookup(host, { ...opts, all: true }, (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => {
    if (error) return callback(error);
    const list = Array.isArray(addresses) ? addresses : [];
    if (!list.length || list.some((a) => blockedCatalogIp(a.address))) {
      return callback(new FenceError("Catalog URL cannot connect to loopback, private network, or reserved IP addresses."));
    }
    if (opts.all) callback(null, list);
    else callback(null, list[0].address, list[0].family);
  });
}

function resolveSource(): SourceSpec {
  const rawUrl = (process.env.BWOS_CATALOG_URL ?? config.catalog.url ?? "").trim();
  if (rawUrl) {
    if (rawUrl.startsWith("file://")) {
      const dir = resolve(fileURLToPath(rawUrl));
      return { kind: "local", dir, label: "Local catalog" };
    }
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(rawUrl)) {
      const u = validateCustomCatalogUrl(rawUrl);
      // Show only the origin in labels and disk cache (never paths, query strings, fragments, or credentials).
      const cleanPath = u.pathname.replace(/\/+$/, "");
      const cleanBase = `${u.origin}${cleanPath}`;
      if (cleanPath.endsWith(".json")) {
        const idx = cleanPath.lastIndexOf("/");
        const baseUrl = `${u.origin}${idx > 0 ? cleanPath.slice(0, idx) : ""}`;
        return { kind: "http", baseUrl, catalogUrl: cleanBase, label: u.origin };
      }
      return { kind: "http", baseUrl: cleanBase, catalogUrl: `${cleanBase}/catalog.json`, label: u.origin };
    }
    const dir = resolve(rawUrl);
    return { kind: "local", dir, label: "Local catalog" };
  }
  const rawRepo = (process.env.BWOS_CATALOG_REPO ?? config.catalog.repo ?? DEFAULT_CATALOG_REPO).trim();
  const repo = REPO_RE.test(rawRepo) && !formerCatalog(rawRepo) ? rawRepo : DEFAULT_CATALOG_REPO;
  const rawBranch = (process.env.BWOS_CATALOG_BRANCH ?? config.catalog.branch ?? "main").trim();
  const branch = BRANCH_RE.test(rawBranch) && !rawBranch.includes("..") ? rawBranch : "main";
  return { kind: "github", repo, branch, label: `${repo}@${branch}` };
}

function isOfficialCatalogSource(src: SourceSpec): boolean {
  if (src.kind === "github" && src.repo === DEFAULT_CATALOG_REPO && src.branch === "main") return true;
  if (process.env.NODE_ENV === "test" && process.env.BWOS_CATALOG_ALLOW_TEST_SOURCE === "1") return true;
  return false;
}

function addonsFlagEnabled(): boolean {
  if (config.catalog.allowAddonInstalls) return true;
  if (process.env.NODE_ENV === "test" && process.env.BWOS_CATALOG_ALLOW_ADDONS === "1") return true;
  return false;
}

function isCacheTooOldForInstall(fetchedAt: string | null): boolean {
  if (!fetchedAt) return true;
  const ts = Date.parse(fetchedAt);
  if (!Number.isFinite(ts)) return true;
  return Date.now() - ts > MAX_INSTALL_CACHE_AGE_MS;
}

function safeRelPath(rel: string, allowExts: Set<string>, jsonOnlyName?: string): string | null {
  if (typeof rel !== "string" || !rel || rel.length > 200 || rel.includes("\0") || rel.includes("\\") || rel.startsWith("/")) return null;
  const parts = rel.split("/");
  if (parts.some((p) => !p || p === "." || p === ".." || p.startsWith(".") || !/^[\w .()@+-]+$/.test(p))) return null;
  const ext = extname(rel).toLowerCase();
  if (!allowExts.has(ext)) return null;
  if (ext === ".json" && jsonOnlyName && rel !== jsonOnlyName) return null;
  return parts.join("/");
}

function safeFolderPath(p: string): string | null {
  if (typeof p !== "string" || !p || p.length > 160 || p.includes("\0") || p.includes("\\") || p.startsWith("/")) return null;
  const parts = p.split("/");
  if (parts.some((seg) => !seg || seg === "." || seg === ".." || seg.startsWith(".") || !/^[A-Za-z0-9._-]+$/.test(seg))) return null;
  return parts.join("/");
}

function parsePinnedFiles(rawFiles: unknown, allowExts: Set<string>, requiredJson: string, maxFiles: number): PinnedFile[] | null {
  if (!Array.isArray(rawFiles) || !rawFiles.length || rawFiles.length > maxFiles) return null;
  const seen = new Set<string>();
  const seenLowerFiles = new Set<string>();
  const seenLowerDirs = new Set<string>();
  const out: PinnedFile[] = [];
  for (const item of rawFiles) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const obj = item as Record<string, unknown>;
    const safe = safeRelPath(String(obj.path ?? ""), allowExts, requiredJson);
    const hash = typeof obj.sha256 === "string" ? obj.sha256.trim().toLowerCase() : "";
    if (!safe || !SHA256_RE.test(hash)) return null;
    const lower = safe.toLowerCase();
    // Catch both whole-path case collisions (Logo.svg vs logo.svg) and file-vs-folder prefix collisions (a/b.svg vs A).
    if (seen.has(safe) || seenLowerFiles.has(lower) || seenLowerDirs.has(lower)) return null;
    const parts = lower.split("/");
    let prefix = "";
    for (let i = 0; i < parts.length - 1; i++) {
      prefix = prefix ? `${prefix}/${parts[i]}` : parts[i];
      if (seenLowerFiles.has(prefix)) return null;
      seenLowerDirs.add(prefix);
    }
    seen.add(safe);
    seenLowerFiles.add(lower);
    out.push({ path: safe, sha256: hash });
  }
  if (!seen.has(requiredJson)) return null;
  return out;
}

// A template is a recipe only: an entry with any other key (settings, personal data, keys, folders, inline code or
// styles, links) is refused whole.
const TEMPLATE_KEYS = new Set(["id", "name", "description", "author", "version", "official", "commit", "sha256", "tags", "skin", "layout", "addons", "features"]);
// No links of any kind in a template's words (they're shown to the owner as plain text, never as a link).
const LINK_RE = /[a-z][a-z0-9+.-]*:\/\/|\bwww\.|\b(?:mailto|javascript|tel):/i;
/** The most add-on folders a template may put in, its layout add-on counted: the same cap the change itself has
 *  (server/catalog-txn.ts), so a recipe over it is dropped here, before anything is downloaded or staged. */
const MAX_TEMPLATE_ADDONS = MAX_FOLDERS;
const MAX_TEMPLATE_FEATURES = 30;

function parsePieceRef(raw: unknown): TemplatePieceRef | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (Object.keys(o).some((k) => k !== "id" && k !== "commit" && k !== "sha256")) return null;
  const id = typeof o.id === "string" ? o.id.trim() : "";
  const commit = typeof o.commit === "string" ? o.commit.trim().toLowerCase() : "";
  const hash = typeof o.sha256 === "string" ? o.sha256.trim().toLowerCase() : "";
  if (!skin.SKIN_ID_RE.test(id) || !COMMIT_RE.test(commit) || !SHA256_RE.test(hash)) return null;
  return { id, commit, sha256: hash };
}

function parseLayoutRef(raw: unknown): TemplateLayoutRef | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (o.kind === "core") {
    if (Object.keys(o).some((k) => k !== "kind" && k !== "id")) return null;
    return isLayoutId(o.id) ? { kind: "core", id: o.id } : null;
  }
  if (o.kind === "addon") {
    const { kind: _kind, ...rest } = o;
    const ref = parsePieceRef(rest);
    return ref ? { kind: "addon", ...ref } : null;
  }
  return null;
}

const cleanText = (v: unknown, max: number): string => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** One template entry, or null when any part of it isn't a pinned, recipe-only entry whose SHA-256 matches. */
function parseTemplate(t: unknown): CatalogTemplateEntry | null {
  if (!t || typeof t !== "object" || Array.isArray(t)) return null;
  const o = t as Record<string, any>;
  if (Object.keys(o).some((k) => !TEMPLATE_KEYS.has(k))) return null;
  if (typeof o.id !== "string" || !skin.SKIN_ID_RE.test(o.id)) return null;
  const name = cleanText(o.name, 60);
  const author = cleanText(o.author, 60);
  const description = cleanText(o.description, 240);
  if (!name || !author) return null;
  const commit = typeof o.commit === "string" ? o.commit.trim().toLowerCase() : "";
  const recipeHash = typeof o.sha256 === "string" ? o.sha256.trim().toLowerCase() : "";
  if (!COMMIT_RE.test(commit) || !SHA256_RE.test(recipeHash)) return null;
  if (o.tags !== undefined && (!Array.isArray(o.tags) || o.tags.some((x: unknown) => typeof x !== "string"))) return null;
  const tags: string[] = (o.tags ?? []).map((x: string) => x.trim().slice(0, 24)).filter(Boolean).slice(0, 6);
  if ([name, author, description, ...tags].some((x) => LINK_RE.test(x))) return null;
  let skinRef: TemplatePieceRef | undefined;
  if (o.skin !== undefined && o.skin !== null) {
    const parsed = parsePieceRef(o.skin);
    if (!parsed || !skin.isCatalogSkinId(parsed.id)) return null;
    skinRef = parsed;
  }
  let layoutRef: TemplateLayoutRef | undefined;
  if (o.layout !== undefined && o.layout !== null) {
    const parsed = parseLayoutRef(o.layout);
    if (!parsed) return null;
    layoutRef = parsed;
  }
  const rawAddons: unknown[] | null = o.addons === undefined ? [] : Array.isArray(o.addons) ? o.addons : null;
  if (!rawAddons || rawAddons.length + (layoutRef?.kind === "addon" ? 1 : 0) > MAX_TEMPLATE_ADDONS) return null;
  const addonRefs: TemplatePieceRef[] = [];
  const seen = new Set<string>(layoutRef?.kind === "addon" ? [layoutRef.id] : []);
  for (const a of rawAddons) {
    const ref = parsePieceRef(a);
    if (!ref || seen.has(ref.id)) return null;
    seen.add(ref.id);
    addonRefs.push(ref);
  }
  const rawFeatures: unknown[] | null = o.features === undefined ? [] : Array.isArray(o.features) ? o.features : null;
  if (!rawFeatures || rawFeatures.length > MAX_TEMPLATE_FEATURES || rawFeatures.some((f) => !isFeatureKey(f))) return null;
  const featureIds = [...new Set(rawFeatures as FeatureKey[])];
  if (!skinRef && !layoutRef && !addonRefs.length && !featureIds.length) return null;
  const computed = computeTemplateSha256({ id: o.id, skin: skinRef, layout: layoutRef, addons: addonRefs, features: featureIds });
  if (!hashesEqual(computed, recipeHash)) return null;
  return {
    id: o.id,
    name,
    description,
    author,
    version: cleanText(o.version, 32) || "1.0.0",
    official: o.official === true,
    commit,
    sha256: recipeHash,
    tags,
    ...(skinRef ? { skin: skinRef } : {}),
    ...(layoutRef ? { layout: layoutRef } : {}),
    addons: addonRefs,
    features: featureIds,
  };
}

/** Parse and validate catalog.json: every entry MUST have an exact 40-char commit SHA, per-file SHA-256s, and a
 *  matching bundle SHA-256 (a template: pinned pieces and a matching recipe SHA-256). Refuses oversized lists (>200),
 *  duplicate skin/add-on/template IDs, and reserved skin IDs. */
export function parseCatalogDocument(raw: unknown): CatalogDocument {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Catalog JSON must be an object.");
  const obj = raw as Record<string, any>;
  if (obj.version !== 1) throw new Error("Unsupported catalog version.");
  const skins: CatalogSkinEntry[] = [];
  const seenSkinIds = new Set<string>();
  if (Array.isArray(obj.skins)) {
    if (obj.skins.length > MAX_CATALOG_ENTRIES) throw new Error("Catalog skin list exceeds maximum allowed length.");
    for (const s of obj.skins) {
      if (!s || typeof s !== "object") continue;
      if (typeof s.id === "string" && s.id.trim()) {
        const cleanId = s.id.trim();
        if (seenSkinIds.has(cleanId)) throw new Error(`Duplicate skin id "${cleanId}" in catalog.`);
        seenSkinIds.add(cleanId);
      }
      if (!skin.isCatalogSkinId(s.id) || shopPrice(obj.shop, `skin:${s.id}`) === null) continue;
      const folder = safeFolderPath(s.path);
      if (!folder || typeof s.name !== "string" || !s.name.trim()) continue;
      const commit = typeof s.commit === "string" ? s.commit.trim().toLowerCase() : "";
      const bundleHash = typeof s.sha256 === "string" ? s.sha256.trim().toLowerCase() : "";
      if (!COMMIT_RE.test(commit) || !SHA256_RE.test(bundleHash)) continue;
      const files = parsePinnedFiles(s.files, SKIN_EXTS, "skin.json", 40);
      if (!files) continue;
      if (!hashesEqual(computeBundleSha256(files), bundleHash)) continue;
      skins.push({
        id: s.id,
        name: s.name.trim().slice(0, 60),
        description: typeof s.description === "string" ? s.description.trim().slice(0, 240) : "",
        author: typeof s.author === "string" ? s.author.trim().slice(0, 60) : "",
        version: typeof s.version === "string" && s.version.trim() ? s.version.trim().slice(0, 32) : "1.0.0",
        official: s.official === true,
        commit,
        sha256: bundleHash,
        defaultTheme: s.defaultTheme === "dark" || s.defaultTheme === "light" || s.defaultTheme === "system" ? s.defaultTheme : undefined,
        swatches: Array.isArray(s.swatches) ? s.swatches.filter((c: unknown): c is string => typeof c === "string" && HEX_COLOR.test(c)).slice(0, 6) : [],
        tags: Array.isArray(s.tags) ? s.tags.filter((t: unknown): t is string => typeof t === "string" && !!t.trim()).map((t: string) => t.trim().slice(0, 24)).slice(0, 6) : [],
        path: folder,
        files,
      });
    }
  }
  const addons: CatalogAddonEntry[] = [];
  const seenAddonIds = new Set<string>();
  if (Array.isArray(obj.addons)) {
    if (obj.addons.length > MAX_CATALOG_ENTRIES) throw new Error("Catalog add-on list exceeds maximum allowed length.");
    for (const a of obj.addons) {
      if (!a || typeof a !== "object") continue;
      if (typeof a.id === "string" && a.id.trim()) {
        const cleanId = a.id.trim();
        if (seenAddonIds.has(cleanId)) throw new Error(`Duplicate add-on id "${cleanId}" in catalog.`);
        seenAddonIds.add(cleanId);
      }
      if (typeof a.id !== "string" || !skin.SKIN_ID_RE.test(a.id) || shopPrice(obj.shop, `addon:${a.id}`) === null) continue;
      const folder = safeFolderPath(a.path);
      if (!folder || typeof a.name !== "string" || !a.name.trim()) continue;
      const commit = typeof a.commit === "string" ? a.commit.trim().toLowerCase() : "";
      const bundleHash = typeof a.sha256 === "string" ? a.sha256.trim().toLowerCase() : "";
      if (!COMMIT_RE.test(commit) || !SHA256_RE.test(bundleHash)) continue;
      const files = parsePinnedFiles(a.files, ADDON_EXTS, "addon.json", 60);
      if (!files) continue;
      if (!hashesEqual(computeBundleSha256(files), bundleHash)) continue;
      addons.push({
        id: a.id,
        name: a.name.trim().slice(0, 60),
        description: typeof a.description === "string" ? a.description.trim().slice(0, 240) : "",
        author: typeof a.author === "string" ? a.author.trim().slice(0, 60) : "",
        version: typeof a.version === "string" && a.version.trim() ? a.version.trim().slice(0, 32) : "1.0.0",
        category: typeof a.category === "string" && a.category.trim() ? a.category.trim().slice(0, 40) : "General",
        official: a.official === true,
        commit,
        sha256: bundleHash,
        permissions: Array.isArray(a.permissions) ? a.permissions.filter((p: unknown): p is string => typeof p === "string" && !!p.trim()).map((p: string) => p.trim().slice(0, 60)).slice(0, 12) : [],
        tags: Array.isArray(a.tags) ? a.tags.filter((t: unknown): t is string => typeof t === "string" && !!t.trim()).map((t: string) => t.trim().slice(0, 24)).slice(0, 6) : [],
        path: folder,
        files,
      });
    }
  }
  const templates: CatalogTemplateEntry[] = [];
  const seenTemplateIds = new Set<string>();
  if (Array.isArray(obj.templates)) {
    if (obj.templates.length > MAX_CATALOG_ENTRIES) throw new Error("Catalog template list exceeds maximum allowed length.");
    for (const t of obj.templates) {
      if (t && typeof t === "object" && typeof t.id === "string" && t.id.trim()) {
        const cleanId = t.id.trim();
        if (seenTemplateIds.has(cleanId)) throw new Error(`Duplicate template id "${cleanId}" in catalog.`);
        seenTemplateIds.add(cleanId);
      }
      const parsed = parseTemplate(t);
      if (parsed && shopPrice(obj.shop, `setup:${parsed.id}`) !== null) templates.push(parsed);
    }
  }
  return {
    version: 1,
    ...(typeof obj.updatedAt === "string" ? { updatedAt: obj.updatedAt } : {}),
    skins,
    addons,
    templates,
    shop: parseShop(obj.shop, (kind, id) => (kind === "skin" ? skins : kind === "addon" ? addons : templates).some((x) => x.id === id)),
  };
}

/** Fetch a custom catalog HTTPS URL with an unpooled socket (agent: false so catalogDnsLookup ALWAYS runs),
 *  overall deadline (30 s), idle timeout (12 s), NO redirects, and NEVER any catalog token. */
function fetchFencedCustomBytes(url: string, maxBytes: number): Promise<Buffer> {
  const u = validateCustomCatalogUrl(url);
  const testLoopback = isTestLoopbackAllowed(u);
  const reqFn = testLoopback && u.protocol === "http:" ? httpRequest : httpsRequest;
  return new Promise((resolvePromise, reject) => {
    let settled = false;
    let deadline: ReturnType<typeof setTimeout> | null = null;
    // a refused or cut-off answer closes its socket at once (never drained: a server could keep sending)
    const finish = (err: Error | null, buf?: Buffer) => {
      if (settled) return;
      settled = true;
      if (deadline) clearTimeout(deadline);
      if (err) { req.destroy(); reject(err); }
      else resolvePromise(buf!);
    };
    const req = reqFn(
      u,
      {
        method: "GET",
        agent: false,
        headers: { "user-agent": "bwos-catalog" },
        timeout: FETCH_TIMEOUT_MS,
        ...(testLoopback ? {} : { lookup: catalogDnsLookup }),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          res.destroy();
          return finish(new Error("Catalog fetch refused redirect."));
        }
        if (status < 200 || status >= 300) {
          res.destroy();
          return finish(new Error(`HTTP ${status}`));
        }
        const len = Number(res.headers["content-length"] ?? 0);
        if (len > maxBytes) {
          res.destroy();
          return finish(new Error("File exceeds maximum allowed size."));
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (chunk: Buffer | string) => {
          const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          total += b.byteLength;
          if (total > maxBytes) {
            res.destroy();
            finish(new Error("File exceeds maximum allowed size."));
            return;
          }
          chunks.push(b);
        });
        res.on("end", () => finish(null, Buffer.concat(chunks, total)));
        res.on("error", (err) => finish(err));
        res.on("close", () => { if (!res.complete) finish(new Error("Catalog answer was cut off.")); });
      },
    );
    deadline = setTimeout(() => {
      req.destroy(new Error("Catalog request exceeded overall time limit."));
    }, FETCH_DEADLINE_MS);
    req.on("timeout", () => {
      req.destroy(new Error("Catalog request timed out."));
    });
    req.on("error", (err) => finish(err));
    req.on("close", () => setImmediate(() => finish(new Error("Catalog answer was cut off."))));
    req.end();
  });
}

/** Fetch from GitHub only: redirect: "error", and BWOS_CATALOG_TOKEN is sent strictly to https://api.github.com. */
async function fetchGithubBytes(url: string, maxBytes: number, withToken: boolean): Promise<Buffer> {
  const u = new URL(url);
  const headers: Record<string, string> = { "user-agent": "bwos-catalog" };
  if (withToken) {
    if (u.origin !== "https://api.github.com") {
      throw new Error("Catalog token may only be sent to https://api.github.com.");
    }
    const token = secret("BWOS_CATALOG_TOKEN");
    if (!token) throw new Error("Missing GitHub catalog token.");
    headers.accept = "application/vnd.github.raw+json";
    headers.authorization = `Bearer ${token}`;
  } else if (u.origin !== "https://raw.githubusercontent.com") {
    throw new Error("Unexpected GitHub catalog host.");
  }
  const res = await fetch(u.href, {
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > maxBytes) throw new Error("File exceeds maximum allowed size.");
  const reader = res.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error("File exceeds maximum allowed size.");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total);
}

function ghRawFile(repo: string, ref: string, rel: string, maxBytes: number): Promise<Buffer> {
  const apiPath = `repos/${repo}/contents/${rel.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(ref)}`;
  return new Promise((resolvePromise, reject) => {
    execFile(
      "gh",
      ["api", "-H", "Accept: application/vnd.github.raw+json", apiPath],
      {
        encoding: "buffer",
        timeout: 15_000,
        maxBuffer: maxBytes + 65_536,
        env: childEnv({ groups: ["network"], extra: { GH_HOST: "github.com" } }),
      },
      (err, stdout) => {
        if (err) return reject(new Error("Could not read from GitHub catalog."));
        const buf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout ?? "");
        if (buf.byteLength > maxBytes) return reject(new Error("File exceeds maximum allowed size."));
        resolvePromise(buf);
      },
    );
  });
}

async function fetchSourceFile(src: SourceSpec, rel: string, maxBytes: number, pinnedCommit?: string): Promise<Buffer> {
  if (pinnedCommit !== undefined && !COMMIT_RE.test(pinnedCommit)) {
    throw new Error("Catalog asset fetch requires an exact 40-character commit SHA.");
  }
  if (src.kind === "local") {
    const realRoot = realpathSync(src.dir);
    const abs = resolve(realRoot, rel);
    if (!abs.startsWith(realRoot + sep)) throw new Error("Path escapes catalog directory.");
    const lstat = lstatSync(abs);
    if (lstat.isSymbolicLink() || !lstat.isFile()) throw new Error("Catalog file must be a regular file.");
    const realAbs = realpathSync(abs);
    if (!realAbs.startsWith(realRoot + sep)) throw new Error("Path escapes catalog directory.");
    if (lstat.size > maxBytes) throw new Error("File exceeds maximum allowed size.");
    return readFileSync(realAbs);
  }
  if (src.kind === "http") {
    const encoded = rel.split("/").map(encodeURIComponent).join("/");
    const url = rel === "catalog.json"
      ? src.catalogUrl
      : `${src.baseUrl}/${encoded}${pinnedCommit ? `?ref=${encodeURIComponent(pinnedCommit)}` : ""}`;
    // Custom HTTP(S) sources NEVER receive BWOS_CATALOG_TOKEN and are always fenced & redirect-blocked.
    return fetchFencedCustomBytes(url, maxBytes);
  }
  // GitHub source: index uses branch; ALL installable files MUST use pinnedCommit (exact 40-char SHA).
  const ref = rel === "catalog.json" ? src.branch : pinnedCommit;
  if (!ref) throw new Error("Catalog asset fetch requires an exact commit SHA.");
  const token = secret("BWOS_CATALOG_TOKEN");
  const encoded = rel.split("/").map(encodeURIComponent).join("/");
  if (token) {
    const apiUrl = `https://api.github.com/repos/${src.repo}/contents/${encoded}?ref=${encodeURIComponent(ref)}`;
    return fetchGithubBytes(apiUrl, maxBytes, true);
  }
  try {
    const rawUrl = `https://raw.githubusercontent.com/${src.repo}/${encodeURIComponent(ref)}/${encoded}`;
    return await fetchGithubBytes(rawUrl, maxBytes, false);
  } catch {
    return ghRawFile(src.repo, ref, rel, maxBytes);
  }
}

function readDiskCache(): CachedCatalog | null {
  try {
    const parsed = JSON.parse(readFileSync(cacheFile(), "utf8"));
    if (parsed && typeof parsed.source === "string" && typeof parsed.fetchedAt === "string" && parsed.doc) {
      return { source: parsed.source, fetchedAt: parsed.fetchedAt, doc: parseCatalogDocument(parsed.doc) };
    }
  } catch {}
  return null;
}

/** Saves the catalog for next time: through a fresh temp file of its own, never one that's already there (a name no
 *  one can guess, made new with `wx`, so a file or link planted in its place is never written through), renamed over
 *  the cache whole. The cache only saves a fetch, so a write that fails is cleaned up and the catalog just fetched is
 *  still shown. */
function writeDiskCache(entry: CachedCatalog): void {
  const file = cacheFile();
  const tmp = `${file}.${process.pid}-${randomUUID()}.tmp`;
  try {
    // private when it's made here (a umask of 002 would leave it writable by the group; see catalog-boot.ts)
    mkdirSync(DATA, { recursive: true, mode: 0o700 });
    writeFileSync(tmp, JSON.stringify(entry, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(tmp, file);
  } catch (e: any) {
    try { rmSync(tmp, { force: true }); } catch {}
    console.warn(`bwos: catalog: the catalog couldn't be saved for next time (${String(e?.code ?? "write failed").slice(0, 40)}).`);
  }
}

async function loadCatalog(refresh: boolean, localOnly = false): Promise<{ src: SourceSpec | null; sourceLabel: string; doc: CatalogDocument; fetchedAt: string | null; offline: boolean; error: string | null }> {
  let src: SourceSpec;
  try {
    src = resolveSource();
  } catch (e: any) {
    return {
      src: null,
      sourceLabel: "Invalid catalog address",
      doc: { version: 1, skins: [], addons: [], templates: [], shop: NO_SHOP },
      fetchedAt: null,
      offline: true,
      error: e instanceof FenceError ? e.message : "Catalog address is invalid.",
    };
  }
  const cached = memoryCache?.source === src.label ? memoryCache : readDiskCache();
  const cacheUsable = cached && cached.source === src.label ? cached : null;
  if (localOnly && src.kind !== "local")
    return { src, sourceLabel: src.label, doc: cacheUsable?.doc ?? { version: 1, skins: [], addons: [], templates: [], shop: NO_SHOP }, fetchedAt: cacheUsable?.fetchedAt ?? null, offline: true, error: null };
  if (!refresh && src.kind !== "local" && cacheUsable && Date.now() - Date.parse(cacheUsable.fetchedAt) < CACHE_FRESH_MS) {
    return { src, sourceLabel: src.label, doc: cacheUsable.doc, fetchedAt: cacheUsable.fetchedAt, offline: false, error: null };
  }
  try {
    const bytes = await fetchSourceFile(src, "catalog.json", MAX_CATALOG_BYTES);
    const doc = parseCatalogDocument(JSON.parse(bytes.toString("utf8")));
    const entry: CachedCatalog = { source: src.label, fetchedAt: new Date().toISOString(), doc };
    if (!localOnly) { memoryCache = entry; writeDiskCache(entry); }
    return { src, sourceLabel: src.label, doc, fetchedAt: entry.fetchedAt, offline: false, error: null };
  } catch (e: any) {
    const fenceMsg = e instanceof FenceError ? e.message : null;
    if (cacheUsable && !fenceMsg) {
      return {
        src,
        sourceLabel: src.label,
        doc: cacheUsable.doc,
        fetchedAt: cacheUsable.fetchedAt,
        offline: true,
        error: "Could not reach the online catalog just now — showing the last saved catalog.",
      };
    }
    return {
      src,
      sourceLabel: src.label,
      doc: { version: 1, skins: [], addons: [], templates: [], shop: NO_SHOP },
      fetchedAt: null,
      offline: true,
      error: fenceMsg ?? "Could not load the online catalog. Check this OS's internet connection, or ask whoever runs it to check its catalog settings.",
    };
  }
}

/** Download every pinned file into memory and verify EVERY file SHA-256 + bundle SHA-256 before writing anything to disk. */
async function downloadAndVerifyBundle(
  src: SourceSpec,
  entry: { path: string; commit: string; sha256: string; files: readonly PinnedFile[] },
  allowExts: Set<string>,
  requiredJson: string,
  maxFileBytes: number,
  maxTotalBytes: number,
  extMaxBytes?: Readonly<Record<string, number>>,
): Promise<Map<string, Buffer>> {
  if (!COMMIT_RE.test(entry.commit)) throw new Error("Catalog entry is not pinned to an exact 40-character commit SHA.");
  if (!SHA256_RE.test(entry.sha256)) throw new Error("Catalog entry is missing a valid bundle SHA-256 checksum.");

  const buffers = new Map<string, Buffer>();
  const actualManifest: PinnedFile[] = [];
  let totalBytes = 0;

  for (const spec of entry.files) {
    const safe = safeRelPath(spec.path, allowExts, requiredJson);
    if (!safe) throw new Error(`Disallowed catalog file "${spec.path}".`);
    if (!SHA256_RE.test(spec.sha256)) throw new Error(`Missing SHA-256 checksum for "${safe}".`);
    const ext = extname(safe).toLowerCase();
    const limit = extMaxBytes?.[ext] !== undefined ? Math.min(maxFileBytes, extMaxBytes[ext]) : maxFileBytes;
    const bytes = await fetchSourceFile(src, `${entry.path}/${safe}`, limit, entry.commit);
    totalBytes += bytes.byteLength;
    if (totalBytes > maxTotalBytes) throw new Error("Package exceeds total size limit.");
    const actualHash = sha256Hex(bytes);
    if (!hashesEqual(actualHash, spec.sha256)) {
      throw new Error(`Checksum mismatch for "${safe}" — nothing was written to disk.`);
    }
    buffers.set(safe, bytes);
    actualManifest.push({ path: safe, sha256: actualHash });
  }

  const computedBundle = computeBundleSha256(actualManifest);
  if (!hashesEqual(computedBundle, entry.sha256)) {
    throw new Error("Bundle checksum mismatch — nothing was written to disk.");
  }
  return buffers;
}

type LocalAddonMeta = {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  category: string;
  official: boolean;
  permissions: string[];
  installedBy: "catalog" | "manual";
  problem: string | null;
  sha256?: string;
};

/** An add-on that came with the branch has no card of its own: it goes by its first area's name and line. */
function branchWords(id: string, plain: string) {
  const area = (ADDON_DEFS as readonly AddonDef[]).find((d) => d.id === id)?.features?.[0];
  return { name: area?.label ?? id, description: area?.description ?? plain };
}

function scanLocalAddons(): Map<string, LocalAddonMeta> {
  const map = new Map<string, LocalAddonMeta>();
  const root = repoRoot();
  const addonsDir = join(root, "addons");
  const listed = readAddonListQuiet(root);
  const problems = new Map(checkInstalled(root, listed).map((p) => [p.id, p.problem]));
  if (existsSync(addonsDir)) {
    for (const entry of readdirSync(addonsDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || !skin.SKIN_ID_RE.test(entry.name)) continue;
      try {
        const m = readAddonManifest(addonsDir, entry.name);
        if (m) {
          const srcMeta = m.source && typeof m.source === "object" ? (m.source as Record<string, unknown>) : null;
          const sha256 = typeof srcMeta?.sha256 === "string" ? srcMeta.sha256 : undefined;
          const installedByCatalog = catalogOwns(root, m.id, listed);
          map.set(m.id, {
            id: m.id,
            name: m.name,
            version: m.version,
            description: m.description,
            author: m.author || "",
            category: m.category || "General",
            // Derive installed-only official badge strictly from recorded catalog provenance, never a self-asserted field.
            official: installedByCatalog && isOfficialRepo(srcMeta?.repo) && srcMeta?.official === true,
            permissions: m.permissions ?? [],
            installedBy: installedByCatalog ? "catalog" : "manual",
            problem: problems.get(m.id) ?? null,
            ...(sha256 ? { sha256 } : {}),
          });
          continue;
        }
      } catch {
        // Non-manifest branch add-on
      }
      map.set(entry.name, {
        id: entry.name,
        ...branchWords(entry.name, "Installed on this OS branch."),
        version: "branch",
        author: "",
        category: "Branch",
        official: false,
        permissions: [],
        installedBy: "manual",
        problem: null,
      });
    }
  }
  const defs: readonly AddonDef[] = ADDON_DEFS;
  for (const def of defs) {
    if (!map.has(def.id)) {
      map.set(def.id, {
        id: def.id,
        ...branchWords(def.id, "Loaded on this OS branch."),
        version: "branch",
        author: "",
        category: "Branch",
        official: false,
        permissions: [],
        installedBy: "manual",
        problem: null,
      });
    }
  }
  return map;
}

/** Add-on changes need the start-up step that puts an interrupted one back before anything loads (server/start.ts). */
const NOT_BOOTED = "Your OS was started in a way that skips its add-on safety step, so add-ons can't be installed or removed until it's started the usual way. Skins can be installed and switched live here anytime.";
/** Why an add-on from anywhere but the official catalog is refused (shown as it is). */
const OFFICIAL_ONLY = "Only official Bruce Works add-ons from the official catalog can be installed in this version. Community add-ons are turned off until they can run walled off from the rest of your OS.";

/** Why catalog add-on installs are refused here (shown as it is), when they are. */
const ADDONS_OFF = "Installing add-ons from the catalog is turned off on this OS. It's off by default; whoever runs this OS can turn it on in its server settings. Skins can be installed and switched live here anytime.";

async function addonInstallCapability(src: SourceSpec | null): Promise<{ canInstallAddons: boolean; whyNoAddons: string | null }> {
  if (!addonsFlagEnabled()) {
    return { canInstallAddons: false, whyNoAddons: ADDONS_OFF };
  }
  if (!src || !isOfficialCatalogSource(src)) {
    return { canInstallAddons: false, whyNoAddons: OFFICIAL_ONLY };
  }
  const up = await updates.status(false, false);
  if (up.mode === "managed") {
    return {
      canInstallAddons: false,
      whyNoAddons: "This OS is push-deployed from git. Install add-ons on its git branch (or install Skins right here anytime).",
    };
  }
  if (up.mode === "disabled") {
    return {
      canInstallAddons: false,
      whyNoAddons: "Self-service updates and add-on installs are disabled in server settings.",
    };
  }
  if (up.running) return { canInstallAddons: false, whyNoAddons: "An OS update is running. Add-ons can be installed or removed again when it's finished." };
  if (changePending(DATA)) return { canInstallAddons: false, whyNoAddons: CHANGE_PENDING };
  if (!startedThroughBoot()) return { canInstallAddons: false, whyNoAddons: NOT_BOOTED };
  return { canInstallAddons: true, whyNoAddons: null };
}

/** Refused while a change is being switched, checked after its restart, or put back. */
const CHANGE_PENDING = "Your last add-on change is still being checked or put back. Try again in a minute.";

/** The last add-on change for the Add-ons & Skins screen. */
function lastAddonChange(): AddonChange | null {
  const txn = readTxn(DATA);
  if (txn?.state === "prepared" || txn?.state === "rolling_back") {
    return { state: "checking", action: txn.action, name: txn.addon.name, at: txn.at, message: `Your change to ${txn.addon.name} is being made. If it doesn't finish, everything is put back on its own.` };
  }
  if (txn?.state === "switched") {
    return {
      state: "checking", action: txn.action, name: txn.addon.name, at: txn.at,
      message: `Checking that your OS started cleanly ${txn.action === "install" ? `with ${txn.addon.name}` : `without ${txn.addon.name}`}. If it didn't, everything is put back on its own.`,
    };
  }
  const last = readLast(DATA);
  if (!last || typeof last.message !== "string") return null;
  return { state: last.state === "checking" ? "ok" : last.state, action: last.action, name: last.addon?.name ?? "", at: last.at, message: last.state === "checking" ? `${last.addon?.name ?? "The add-on"} change finished.` : last.message };
}

async function buildCatalogView(forceRefresh: boolean, templatePlans = true, localOnly = false): Promise<CatalogResponse> {
  const loaded = await loadCatalog(forceRefresh, localOnly);
  const { src, sourceLabel, doc, fetchedAt, offline, error } = loaded;
  const sourceOfficial = !!src && isOfficialCatalogSource(src);
  // Only links to a verified, pinned folder in the official public catalog may leave this OS.
  const linkFor = (entry: CatalogSkinEntry | CatalogAddonEntry) => localOnly && sourceOfficial && entry.official
    ? { catalogUrl: `https://github.com/${DEFAULT_CATALOG_REPO}/tree/${entry.commit}/${entry.path}` } : {};
  const cap = localOnly ? { canInstallAddons: false, whyNoAddons: null } : await addonInstallCapability(src);
  const activeSkinId = skin.activeId();
  const hostSkin = skin.hostSkinInfo();
  const installedSkinsMap = new Map(skin.installedSkins().map((s) => [s.id, s]));
  const seenSkins = new Set<string>();
  const skins: CatalogSkinItem[] = [];

  for (const entry of doc.skins) {
    seenSkins.add(entry.id);
    const local = installedSkinsMap.get(entry.id);
    const updateAvailable = !!local && local.catalogManaged && (
      !!local.modified
      || (local.sha256 ? local.sha256 !== entry.sha256 : false)
      || (!!local.version && local.version !== entry.version)
    );
    skins.push({
      ...linkFor(entry),
      id: entry.id,
      name: entry.name,
      description: entry.description,
      author: entry.author ?? "",
      version: entry.version,
      official: sourceOfficial && entry.official === true,
      commit: entry.commit,
      sha256: entry.sha256,
      preview: `/os/api/catalog/skins/${entry.id}/preview?v=${entry.sha256}`,
      defaultTheme: entry.defaultTheme ?? local?.defaultTheme ?? null,
      swatches: entry.swatches ?? local?.swatches ?? [],
      tags: entry.tags ?? [],
      installed: !!local,
      active: activeSkinId === entry.id,
      inCatalog: true,
      updateAvailable,
      removable: local?.catalogManaged ?? false,
      ...(local?.version ? { installedVersion: local.version } : {}),
      ...(local?.installedAt ? { installedAt: local.installedAt } : {}),
    });
  }
  for (const local of installedSkinsMap.values()) {
    if (seenSkins.has(local.id)) continue;
    skins.push({
      id: local.id,
      name: local.name,
      description: local.description ?? "Installed skin.",
      author: local.author ?? "",
      version: local.version ?? "local",
      official: local.catalogManaged && local.official === true,
      ...(local.commit ? { commit: local.commit } : {}),
      ...(local.sha256 ? { sha256: local.sha256 } : {}),
      defaultTheme: local.defaultTheme,
      swatches: local.swatches ?? [],
      tags: [],
      installed: true,
      active: activeSkinId === local.id,
      inCatalog: false,
      updateAvailable: false,
      removable: local.catalogManaged,
      ...(local.version ? { installedVersion: local.version } : {}),
      ...(local.installedAt ? { installedAt: local.installedAt } : {}),
    });
  }

  const localAddons = scanLocalAddons();
  const seenAddons = new Set<string>();
  const addons: CatalogAddonItem[] = [];
  // v1 policy: only official Bruce Works add-ons from the verified official catalog appear here.
  for (const entry of doc.addons) {
    if (!sourceOfficial || !entry.official) continue;
    seenAddons.add(entry.id);
    const local = localAddons.get(entry.id);
    const updateAvailable = !!local && local.installedBy === "catalog" && (
      (local.sha256 ? local.sha256 !== entry.sha256 : false)
      || local.version !== entry.version
    );
    addons.push({
      ...linkFor(entry),
      id: entry.id,
      name: entry.name,
      description: entry.description,
      author: entry.author ?? "",
      version: entry.version,
      category: entry.category ?? "General",
      official: true,
      commit: entry.commit,
      sha256: entry.sha256,
      permissions: entry.permissions ?? [],
      tags: entry.tags ?? [],
      sourceLabel: "Official Bruce Works catalog",
      installed: !!local,
      installedBy: local?.installedBy ?? null,
      inCatalog: true,
      updateAvailable,
      ...(local ? { installedVersion: local.version } : {}),
      removable: local?.installedBy === "catalog",
      problem: local?.problem ?? null,
    });
  }
  for (const local of localAddons.values()) {
    if (seenAddons.has(local.id)) continue;
    addons.push({
      id: local.id,
      name: local.name,
      description: local.description,
      author: local.author,
      version: local.version,
      category: local.category,
      official: local.official,
      permissions: local.permissions,
      tags: [],
      sourceLabel: local.installedBy === "catalog" ? "Installed from catalog" : "Installed on this OS branch",
      installed: true,
      installedBy: local.installedBy,
      inCatalog: false,
      updateAvailable: false,
      installedVersion: local.version,
      removable: local.installedBy === "catalog",
      problem: local.problem,
    });
  }

  // each template's plan is worked out against this OS only for a caller who can look it over (templatePlans)
  const ctx: PlanContext | null = templatePlans
    ? { src, doc, cap, installedSkins: installedSkinsMap, activeSkinId, localAddons, feat: features.state(), layoutId: layout.current() }
    : null;
  const templates: CatalogTemplateItem[] = doc.templates.map((t) => ({
    id: t.id,
    name: t.name,
    description: t.description,
    author: t.author,
    version: t.version,
    official: sourceOfficial && t.official,
    tags: t.tags,
    commit: t.commit,
    sha256: t.sha256,
    recipe: recipeOf(t, doc),
    plan: ctx ? buildTemplatePlan(t, ctx) : null,
    whyNoPlan: ctx ? null : TEMPLATE_SIGN_IN,
  }));

  return {
    source: sourceLabel,
    fetchedAt,
    offline,
    error,
    activeSkin: activeSkinId,
    hostSkin,
    skins,
    addons,
    templates,
    shop: shopView(doc.shop),
    canInstallAddons: cap.canInstallAddons,
    whyNoAddons: cap.whyNoAddons,
    lastAddonChange: lastAddonChange(),
  };
}

/** What a view's caller may see of the templates: `templatePlans` false (anyone but the owner's own sign-in on an OS
 *  with sign-in on, server/index.ts) gives each template's card from the catalog alone, with no plan worked out
 *  against this OS. */
export type ViewFor = { templatePlans?: boolean };

/** Messages reads only installed items and the local catalog snapshot, without contacting the catalog or checking updates. */
export const localCatalog = () => buildCatalogView(false, false, true);

/** GET /os/api/catalog: merged view of catalog (using fresh cache when available) + locally installed skins and add-ons. */
export function list(viewFor: ViewFor = {}): Promise<CatalogResponse> {
  return buildCatalogView(false, viewFor.templatePlans !== false);
}

/** POST /os/api/catalog/refresh: explicitly refresh the catalog cache from the remote source (owner + CSRF protected). */
export function refresh(viewFor: ViewFor = {}): Promise<CatalogResponse> {
  return buildCatalogView(true, viewFor.templatePlans !== false);
}

/** One of the Market's pictures (GET /os/api/catalog/picture/…), by what it shows and its place in the row. Null: no such picture. */
export async function shopPicture(kind: string, id: string, n: string): Promise<Buffer | null> {
  const { src, doc } = await loadCatalog(false);
  return src ? picture(doc.shop, kind, id, n, join(DATA, "catalog-pictures"), (path, max, commit) => fetchSourceFile(src, path, max, commit)) : null;
}

/** A read-only preview of the version on the card. Verify it in memory, without staging or activating it. */
export async function previewSkin(id: string, sha256: string | null) {
  const { src, doc } = await loadCatalog(false, true);
  const entry = doc.skins.find((x) => x.id === id && x.sha256 === sha256);
  if (!src || !entry) return null;
  const checked = await verifySkinDownload(src, entry);
  return checked.ok ? skin.plainSkinPreview(checked.buffers) : null;
}

/** A view without the templates' plans (for a caller who can't look a setup over; see list). */
export function withoutPlans(view: CatalogResponse): CatalogResponse {
  return { ...view, templates: view.templates.map((t) => ({ ...t, plan: null, whyNoPlan: TEMPLATE_SIGN_IN })) };
}

/** What a template holds, by name, from the catalog alone. */
function recipeOf(t: CatalogTemplateEntry, doc: CatalogDocument): CatalogTemplateItem["recipe"] {
  const out: CatalogTemplateItem["recipe"] = [];
  if (t.skin) out.push({ kind: "skin", name: doc.skins.find((s) => s.id === t.skin!.id)?.name ?? prettySlug(t.skin.id) });
  if (t.layout?.kind === "core") out.push({ kind: "layout", name: `${layoutOf(t.layout.id).label} layout` });
  else if (t.layout?.kind === "addon") out.push({ kind: "layout", name: doc.addons.find((a) => a.id === t.layout!.id)?.name ?? prettySlug(t.layout.id) });
  for (const a of t.addons) out.push({ kind: "addon", name: doc.addons.find((x) => x.id === a.id)?.name ?? prettySlug(a.id) });
  for (const f of t.features) out.push({ kind: "feature", name: featureDef(f)?.label ?? prettySlug(f) });
  return out;
}

/** Validate downloaded skin files completely in memory (strict BOM-free UTF-8 + CSS/SVG rules) BEFORE writing anything to disk. */
function validateSkinBuffersInMemory(buffers: Map<string, Buffer>): string[] {
  const errors: string[] = [];
  const allowedFiles = new Set(buffers.keys());
  const rawJson = buffers.get("skin.json");
  if (!rawJson) return ["skin.json is missing"];
  if (rawJson.byteLength > skin.MAX_SKIN_TEXT_BYTES) {
    errors.push("skin.json exceeds 256 KB limit");
  } else {
    const decodedJson = skin.decodeStrictUtf8(rawJson, "skin.json");
    if (!decodedJson.ok) {
      errors.push(decodedJson.error);
    } else {
      try {
        const parsed = JSON.parse(decodedJson.text);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) errors.push("skin.json must be an object");
      } catch (e: any) {
        errors.push(`skin.json isn't valid JSON: ${e?.message ?? "invalid"}`);
      }
    }
  }
  for (const [rel, buf] of buffers) {
    const ext = extname(rel).toLowerCase();
    if (ext === ".css" || ext === ".svg") {
      if (buf.byteLength > skin.MAX_SKIN_TEXT_BYTES) {
        errors.push(`${rel}: ${ext.slice(1).toUpperCase()} file exceeds 256 KB limit`);
        continue;
      }
      const decoded = skin.decodeStrictUtf8(buf, rel);
      if (!decoded.ok) {
        errors.push(decoded.error);
        continue;
      }
      errors.push(...(ext === ".css" ? skin.validateSkinCss(decoded.text, { allowedFiles, file: rel }) : skin.validateSkinSvg(decoded.text, rel)));
    }
  }
  return [...new Set(errors)];
}

function sweepStaleSkinTemps(root: string): void {
  if (!existsSync(root)) return;
  const cutoff = Date.now() - 60 * 60 * 1000;
  try {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.name.startsWith(".stage-") && !entry.name.startsWith(".bak-")) continue;
      const p = join(root, entry.name);
      try {
        const st = lstatSync(p);
        if (st.mtimeMs < cutoff) rmSync(p, { recursive: true, force: true });
      } catch {}
    }
  } catch {}
}

/** Why a downloaded skin or add-on was refused (the detail goes to the server's log only). */
type Refusal = "mismatch" | "size" | "textSize" | "unsafe" | "plain" | "download" | "lint" | "manifest";

const SKIN_REFUSED: Record<Refusal, string> = {
  mismatch: "This skin's download did not match its verified checksum, so nothing was installed.",
  size: "This skin was refused because one of its files is too large.",
  textSize: "This skin was refused because one of its style or icon files is too large.",
  plain: "This skin was refused because it changes more than colors, corners and lettering.",
  unsafe: "This skin was refused because it tries to load something from outside its own folder or contains disallowed markup.",
  download: "This skin could not be downloaded and verified, so nothing was installed.",
  lint: "This skin could not be downloaded and verified, so nothing was installed.",
  manifest: "This skin could not be downloaded and verified, so nothing was installed.",
};

/** What was wrong with a template's piece, said after its name. */
const PIECE_REFUSED: Record<Refusal, string> = {
  mismatch: "didn't match its verified checksum when it was downloaded",
  size: "has a file that's too large",
  textSize: "has a style or icon file that's too large",
  plain: "changes more than colors, corners and lettering",
  unsafe: "tries to load something from outside your OS or holds markup a look may not have",
  download: "couldn't be downloaded and checked",
  lint: "has code that reads your OS's settings or starts programs in a way add-ons may not",
  manifest: "doesn't describe itself the way an add-on has to",
};

function downloadRefusal(what: string, e: unknown): Refusal {
  const detail = String((e as any)?.message ?? e ?? "");
  console.warn(`bwos: catalog: ${skin.sanitizeLogText(what)} download refused: ${skin.sanitizeLogText(detail)}`);
  if (/checksum mismatch/i.test(detail)) return "mismatch";
  if (/size limit|exceeds maximum allowed size/i.test(detail)) return "size";
  return "download";
}

/** A pinned skin downloaded and checked in memory: every file's SHA-256 and the bundle's, then strict UTF-8 and the
 *  CSS/SVG rules (nothing from outside its own folder). Nothing is written. */
async function verifySkinDownload(src: SourceSpec, entry: CatalogSkinEntry): Promise<{ ok: true; buffers: Map<string, Buffer> } | { ok: false; reason: Refusal }> {
  let buffers: Map<string, Buffer>;
  try {
    buffers = await downloadAndVerifyBundle(
      src,
      entry,
      SKIN_EXTS,
      "skin.json",
      MAX_SKIN_FILE_BYTES,
      MAX_SKIN_TOTAL_BYTES,
      { ".css": skin.MAX_SKIN_TEXT_BYTES, ".svg": skin.MAX_SKIN_TEXT_BYTES },
    );
  } catch (e) {
    return { ok: false, reason: downloadRefusal(`skin "${entry.id}"`, e) };
  }
  const memErrors = validateSkinBuffersInMemory(buffers);
  if (memErrors.length) {
    console.warn(`bwos: catalog skin "${entry.id}" refused: ${skin.sanitizeLogText(memErrors.join("; "))}`);
    return { ok: false, reason: memErrors.some((m) => /exceeds 256 KB limit/i.test(m)) ? "textSize" : "unsafe" };
  }
  // One that somebody else made, off the official list: colors, corners and lettering only. (Your own list is your own say.)
  const more = isOfficialCatalogSource(src) && !entry.official ? skin.plainSkinErrors(buffers) : [];
  if (more.length) {
    console.warn(`bwos: catalog skin "${entry.id}" refused: ${skin.sanitizeLogText(more.join("; "))}`);
    return { ok: false, reason: "plain" };
  }
  return { ok: true, buffers };
}

/** A pinned add-on downloaded and checked in memory: every file's SHA-256 and the bundle's, the best-effort lint, and
 *  its addon.json (an object naming this add-on), marked as the catalog's with what it was pinned to. Nothing is
 *  written. */
async function verifyAddonDownload(
  src: SourceSpec,
  entry: CatalogAddonEntry,
): Promise<{ ok: true; files: Map<string, Buffer> } | { ok: false; reason: Refusal; error: string }> {
  const refuse = (reason: Refusal) => ({
    ok: false as const,
    reason,
    // the single add-on install's fixed sentences (a template names the piece itself: PIECE_REFUSED)
    error: reason === "lint"
      ? "This add-on was refused by the safety check: it starts programs or reads settings in a way add-ons may not."
      : reason === "manifest"
        ? "This add-on's settings file (addon.json) isn't readable, so nothing was installed."
        : reason === "mismatch"
          ? "This add-on's download did not match its verified checksum, so nothing was installed."
          : reason === "size"
            ? "This add-on was refused because one of its files is too large."
            : "This add-on could not be downloaded and verified, so nothing was installed.",
  });
  let buffers: Map<string, Buffer>;
  try {
    buffers = await downloadAndVerifyBundle(src, entry, ADDON_EXTS, "addon.json", MAX_ADDON_FILE_BYTES, MAX_ADDON_TOTAL_BYTES);
  } catch (e) {
    return refuse(downloadRefusal(`add-on "${entry.id}"`, e));
  }
  for (const [safe, bytes] of buffers) {
    const textErr = scanAddonSource(safe, bytes.toString("utf8"));
    if (textErr) {
      console.warn(`bwos: catalog add-on "${entry.id}" refused by the lint: ${skin.sanitizeLogText(textErr)}`);
      return refuse("lint");
    }
  }
  let rawManifest: Record<string, any>;
  try {
    rawManifest = JSON.parse(buffers.get("addon.json")!.toString("utf8"));
    if (!rawManifest || typeof rawManifest !== "object" || Array.isArray(rawManifest)) throw new Error("addon.json must be an object");
    if (rawManifest.id !== entry.id) throw new Error("addon.json names another add-on");
  } catch (e: any) {
    console.warn(`bwos: catalog add-on "${entry.id}" refused: ${skin.sanitizeLogText(String(e?.message ?? e))}`);
    return refuse("manifest");
  }
  rawManifest.installedBy = "catalog";
  rawManifest.source = {
    repo: src.kind === "github" ? src.repo : src.label,
    official: isOfficialCatalogSource(src) && entry.official === true,
    ref: entry.commit,
    sha256: entry.sha256,
    path: entry.path,
  };
  const files = new Map(buffers);
  files.set("addon.json", Buffer.from(JSON.stringify(rawManifest, null, 2) + "\n", "utf8"));
  return { ok: true, files };
}

/** What addons/.catalog.json keeps for a catalog add-on besides its files (so core updates keep it). */
function listMeta(src: SourceSpec, pinned: CatalogAddonEntry) {
  return {
    commit: pinned.commit,
    sha256: pinned.sha256,
    source: isOfficialCatalogSource(src) && src.kind === "github" ? `${src.repo}@${src.branch}` : "Official Bruce Works catalog",
    installedAt: new Date().toISOString(),
  };
}

/** May the catalog put add-on `id` in place (nothing there yet, or a plain folder the catalog installed)? */
function addonTargetOwned(root: string, id: string): boolean {
  let target: string;
  try { target = safeJoin(root, `addons/${id}`); } catch { return false; } // a link on the way: never the catalog's
  try {
    const st = lstatSync(target);
    if (st.isSymbolicLink() || !st.isDirectory()) return false;
  } catch {
    return true; // does not exist yet
  }
  return catalogOwns(root, id, readAddonListQuiet(root));
}

/** POST /os/api/catalog/skins/install: requires exact commit + SHA-256 from the card, verifies BOM-free UTF-8 + CSS/SVG
 *  rules in memory BEFORE writing to disk, locks per skin id, and protects manual/symlinked skin folders. */
export async function installSkin(
  id: unknown,
  expectedCommit?: unknown,
  expectedSha256?: unknown,
): Promise<{ ok: true; id: string; catalog: CatalogResponse } | { ok: false; status: number; error: string }> {
  if (!skin.isCatalogSkinId(id)) return { ok: false, status: 400, error: "Invalid skin id." };
  const cleanCommit = typeof expectedCommit === "string" ? expectedCommit.trim().toLowerCase() : "";
  const cleanSha256 = typeof expectedSha256 === "string" ? expectedSha256.trim().toLowerCase() : "";
  if (!COMMIT_RE.test(cleanCommit) || !SHA256_RE.test(cleanSha256)) {
    return { ok: false, status: 400, error: "Skin install requires the version pin from the catalog." };
  }
  if (skinOpsInFlight.has(id)) {
    return { ok: false, status: 409, error: "This skin is already being installed or removed." };
  }
  // nothing is downloaded or tidied while a change holds the looks or one is pending (the write would be refused)
  if (dataBusy()) return { ok: false, status: 409, error: DATA_BUSY };
  skinOpsInFlight.add(id);

  try {
    const root = skin.skinsDir();
    const finalDir = join(root, id);
    const checkSkinTargetOwned = (): boolean => {
      try {
        lstatSync(finalDir);
      } catch {
        return true; // does not exist yet
      }
      return skin.hasCatalogMeta(finalDir);
    };
    if (!checkSkinTargetOwned()) {
      return { ok: false, status: 409, error: `Skin "${id}" was added manually and cannot be replaced from the catalog.` };
    }

    let loaded = await loadCatalog(false);
    let entry = loaded.doc.skins.find((s) => s.id === id);
    if (!entry && loaded.src) {
      loaded = await loadCatalog(true);
      entry = loaded.doc.skins.find((s) => s.id === id);
    }
    if (!loaded.src) return { ok: false, status: 400, error: loaded.error ?? "Catalog address is invalid." };
    if (loaded.offline && isCacheTooOldForInstall(loaded.fetchedAt)) {
      return { ok: false, status: 503, error: "The saved catalog copy is more than 24 hours old. Refresh the Market while online before installing." };
    }
    if (!entry) return { ok: false, status: 404, error: `Skin "${id}" was not found in the catalog.` };
    if (loaded.doc.shop.items[`skin:${id}`]?.price) return { ok: false, status: 409, error: "Selling isn't open yet." };
    if (entry.commit !== cleanCommit || !hashesEqual(entry.sha256, cleanSha256)) {
      return { ok: false, status: 409, error: "This skin changed in the catalog since you opened it. Refresh the Market and try again." };
    }

    const src = loaded.src;
    // Download + verify every file, then strict UTF-8 + CSS/SVG security rules, in memory BEFORE touching disk!
    const verified = await verifySkinDownload(src, entry);
    if (!verified.ok) return { ok: false, status: 400, error: SKIN_REFUSED[verified.reason] };
    const buffers = verified.buffers;

    if (!checkSkinTargetOwned()) {
      return { ok: false, status: 409, error: `Skin "${id}" was added manually and cannot be replaced from the catalog.` };
    }

    // the looks folder is written only with the change lock held and no Catalog change pending (server/data-change.ts),
    // so a template's change never switches over it or puts it back underneath
    let stage = "";
    try {
      withDataWrite(() => {
        // an earlier install's leftovers (an hour old) are tidied only here, inside the lock, with no change pending
        sweepStaleSkinTemps(root);
        mkdirSync(root, { recursive: true, mode: 0o700 });
        stage = join(root, `.stage-${id}-${randomUUID().slice(0, 8)}`);
        mkdirSync(stage, { recursive: true, mode: 0o700 });
        for (const [safe, bytes] of buffers) {
          const dest = join(stage, safe);
          mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
          writeFileSync(dest, bytes, { mode: 0o600 });
        }
        const check = skin.validateSkinDir(stage, { strictAssets: true });
        if (!check.skin) {
          console.warn(`bwos: catalog skin "${id}" failed validation: ${skin.sanitizeLogText(check.errors.join("; "))}`);
          throw new Error("This skin was refused because its settings or files did not pass validation.");
        }
        writeFileSync(join(stage, ".catalog-meta.json"), JSON.stringify({
          id: entry.id,
          version: entry.version,
          author: entry.author ?? "",
          description: entry.description,
          official: isOfficialCatalogSource(src) && entry.official === true,
          commit: entry.commit,
          sha256: entry.sha256,
          swatches: entry.swatches ?? [],
          installedAt: new Date().toISOString(),
          source: src.label,
        }, null, 2) + "\n", { mode: 0o600 });

        if (!checkSkinTargetOwned()) {
          throw new Error(`Skin "${id}" was added manually and cannot be replaced from the catalog.`);
        }
        const backup = existsSync(finalDir) ? join(root, `.bak-${id}-${randomUUID().slice(0, 8)}`) : null;
        if (backup) renameSync(finalDir, backup);
        try {
          renameSync(stage, finalDir);
          if (backup) rmSync(backup, { recursive: true, force: true });
        } catch (e) {
          if (backup && existsSync(backup) && !existsSync(finalDir)) renameSync(backup, finalDir);
          throw e;
        }
        if (skin.activeId() === id) skin.reload(true);
      });
    } catch (e: any) {
      if (stage) try { rmSync(stage, { recursive: true, force: true }); } catch {}
      if (e instanceof DataBusy) return { ok: false, status: 409, error: e.message };
      const msg = String(e?.message ?? "");
      console.warn(`bwos: catalog skin "${id}" install stopped: ${skin.sanitizeLogText(msg)}`);
      if (/added manually/i.test(msg)) return { ok: false, status: 409, error: `Skin "${id}" was added manually and cannot be replaced from the catalog.` };
      if (/did not pass validation/i.test(msg)) return { ok: false, status: 400, error: "This skin was refused because its settings or files did not pass validation." };
      return { ok: false, status: 500, error: "This skin couldn't be saved on this OS, so nothing was changed." };
    }
    return { ok: true, id, catalog: await list() };
  } finally {
    skinOpsInFlight.delete(id);
  }
}

/** POST /os/api/catalog/skins/activate: zero-restart active skin switch. */
export async function activateSkin(id: unknown): Promise<{ ok: true; activeSkin: string | null; skin: ReturnType<typeof skin.info>; catalog: CatalogResponse } | { ok: false; status: number; error: string }> {
  if (id !== null && typeof id !== "string") return { ok: false, status: 400, error: "Skin id must be a string or null." };
  let res: ReturnType<typeof skin.activate>;
  try {
    res = withDataWrite(() => skin.activate(id)); // never while a Catalog change holds the chosen look
  } catch (e) {
    if (e instanceof DataBusy) return { ok: false, status: 409, error: e.message };
    throw e;
  }
  if (!res.ok) return res;
  return { ok: true, activeSkin: res.activeId, skin: res.skin, catalog: await list() };
}

/** DELETE /os/api/catalog/skins/:id: remove a catalog-installed skin (never touches config.skin or manual folders). */
export async function removeSkin(id: string): Promise<{ ok: true; id: string; catalog: CatalogResponse } | { ok: false; status: number; error: string }> {
  if (!skin.isCatalogSkinId(id)) return { ok: false, status: 400, error: "Invalid skin id." };
  if (skinOpsInFlight.has(id)) return { ok: false, status: 409, error: "This skin is already being installed or removed." };
  skinOpsInFlight.add(id);
  try {
    const dir = join(skin.skinsDir(), id);
    if (!existsSync(dir)) return { ok: false, status: 404, error: `Skin "${id}" is not installed.` };
    if (!skin.hasCatalogMeta(dir)) {
      return { ok: false, status: 409, error: `Skin "${id}" was added manually and cannot be removed from the catalog.` };
    }
    try {
      withDataWrite(() => { // never while a Catalog change holds the looks
        rmSync(dir, { recursive: true, force: true });
        // the chosen look as it's on disk now, read inside the lock (never this process's memory of it): cleared only
        // when it's the one removed; any other choice is kept, and the running OS takes it up
        if (skin.readSavedChoice() === id) skin.activate(null);
        else skin.reload(true);
      });
    } catch (e) {
      if (e instanceof DataBusy) return { ok: false, status: 409, error: e.message };
      throw e;
    }
    return { ok: true, id, catalog: await list() };
  } finally {
    skinOpsInFlight.delete(id);
  }
}

/** Static guard for catalog add-on TypeScript sources before syncing into the repo. */
function scanAddonSource(rel: string, content: string): string | null {
  if (!/\.(?:ts|tsx)$/.test(rel)) return null;
  if (/\bfrom\s+["'](?:node:)?child_process["']/.test(content) && !content.includes("childEnv")) {
    return `${rel} uses child_process without childEnv().`;
  }
  if (/\b(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|fork)\s*\(/.test(content) && !content.includes("childEnv")) {
    return `${rel} runs a subprocess without childEnv().`;
  }
  if (/\bprocess\.env\b/.test(content)) {
    return `${rel} reads process.env directly (use server/config.ts secret() or childEnv()).`;
  }
  return null;
}

const noBuild = () => process.env.BWOS_CATALOG_NO_BUILD === "1";
const CATALOG_CLI = join(ROOT, "server", "catalog-cli.ts");
const HEALTH_DEADLINE_MS = 150_000;
const HEALTH_SETTLE_MS = 5_000;

/** The checks a change runs before it's switched: all three (tests may ask for the smoke test only). */
function checkSteps(restart: boolean): StepName[] {
  if (!restart) return ["smoke"];
  if (process.env.BWOS_CATALOG_TEST_STEPS === "smoke") return ["smoke"];
  return ["typecheck", "build", "smoke"];
}

/** Where the guard asks whether the restarted server answers (any answer under 500 is the server itself). */
function healthUrl(): string {
  return healthUrlFor(config.host, config.port);
}

function scheduleRestart(): boolean {
  if (noBuild()) return false;
  setTimeout(() => {
    if (process.platform === "linux") {
      try {
        const child = spawn("systemctl", ["--user", "restart", UNIT], {
          detached: true,
          stdio: "ignore",
          env: childEnv({ groups: ["desktop"] }),
        });
        child.unref();
        return;
      } catch {}
    }
    process.exit(0);
  }, 600);
  return true;
}

/** Start the guard for change `txnId` (server/catalog-cli.ts guard) outside the OS's service, so restarting the service
 *  can't stop it. Under systemd that's its own short-lived unit, and nothing else will do: a guard that can't start that
 *  way means the change isn't made. A detached process is only for hosts without systemd (a Mac, the tests). True once
 *  the guard is running (it has taken its lock). */
async function startGuard(txnId: string): Promise<boolean> {
  if (process.env.BWOS_CATALOG_GUARD_START === "fail") return false; // tests: a guard that can't start
  const args = [CATALOG_CLI, "guard", "--data", DATA, "--root", repoRoot(), "--txn", txnId];
  const systemd = process.platform === "linux" && process.env.BWOS_UPDATES_NO_SYSTEMD !== "1";
  if (systemd) {
    const started = await new Promise<boolean>((resolvePromise) => {
      execFile(
        "systemd-run",
        ["--user", `--unit=${UNIT}-catalog-guard-${txnId}`, "--collect", "--quiet", "--", process.execPath, ...args],
        { timeout: 15_000, env: childEnv({ groups: ["desktop"] }) },
        (err) => resolvePromise(!err),
      );
    });
    if (!started) return false;
  } else {
    try {
      const child = spawn(process.execPath, args, { detached: true, stdio: "ignore", env: childEnv({ groups: ["desktop"] }) });
      child.unref();
    } catch {
      return false;
    }
  }
  // running once it holds the guard's lock and says it's watching this change
  for (let i = 0; i < 100; i++) {
    if (guardRunning(DATA, txnId)) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

// As a server loads. Started through server/start.ts (every launcher) or server/index.ts (server/boot-gate.ts), an
// interrupted change was already put back before anything loaded, or the OS didn't start. Should one still be pending
// here anyway when it wasn't started through server/start.ts (interrupted before its switch finished, or part-way
// through being put back), it is put back now, holding the change lock until the restart that
// follows (this process may have loaded part of it), so nothing else starts on the OS's code in between. Then, with a
// switched change waiting on its check, it says which add-ons it has, for the guard; and if the guard that should be
// watching is gone (the machine restarted part-way), it starts another (only one ever acts, and its time still runs
// from the switch).
const heldToRestart: (() => void)[] = []; // the change lock, kept by this process until its restart
{
  const loaded = [...(ADDON_DEFS as readonly AddonDef[]).map((a) => a.id), ...(ADDON_CLIENTS as readonly AddonClient[]).map((c) => c.id)];
  if (!startedThroughBoot() && changePending(DATA)) {
    let release: (() => void) | null = null;
    try {
      release = takeChangeLock(repoRoot());
      if (release && recoverLocked(DATA, repoRoot()) === "recovered") {
        // the looks and switches already loaded (this file imports them): they read what was put back
        skin.reload(true);
        features.reload();
        if (scheduleRestart()) { heldToRestart.push(release); release = null; }
      }
    } catch (e: any) {
      console.warn(`bwos: catalog: an interrupted add-on change couldn't be put back: ${skin.sanitizeLogText(String(e?.message ?? e))}`);
    } finally {
      release?.();
    }
  }
  try {
    noteBoot(DATA, loaded);
    tidyAfterChanges(repoRoot(), DATA);
    const pending = readTxn(DATA);
    if (pending && (pending.state === "switched" || pending.state === "prepared") && !noBuild()) {
      setTimeout(() => { void startGuard(pending.id); }, 20_000).unref();
    }
  } catch {}
}

/** Why the add-on change was refused, in plain words (the check's own output goes to the server's log only). */
function refusedMessage(action: "install" | "remove", name: string, r: CheckFailure): string {
  const what = action === "install" ? `${name} wasn't installed` : `${name} wasn't removed`;
  const why = r.timedOut
    ? "checking it took too long"
    : r.step === "typecheck"
      ? r.addon ? (action === "install" ? "its code doesn't fit this version of your OS" : "another add-on still needs it") : "your OS's code didn't pass its check with this change"
      : r.step === "build"
        ? "your OS's screens didn't build with this change"
        : r.addon === null
          ? "your OS's add-ons didn't load cleanly in a test copy"
          : action === "install" ? "it didn't load cleanly in a test copy of your OS" : "your OS's add-ons didn't load cleanly without it in a test copy";
  return `${what} because ${why}. Nothing on your OS was changed.`;
}

type AddonChangeResult = { ok: true; restarting: boolean } | { ok: false; status: number; error: string };

const LOCK_BUSY = "An OS update or another add-on change is running. Try again when it's finished.";

/** The one lock for changes to the OS's code (core updates take it too), held for `work`: null while someone else
 *  holds it. */
async function withChangeLock<T>(work: () => Promise<T>): Promise<T | null> {
  let release: (() => void) | null = null;
  try { release = takeChangeLock(repoRoot()); } catch {}
  if (!release) return null;
  try {
    return await work();
  } finally {
    release();
  }
}

/** A file or folder in the OS's data folder that a template switches in with its add-ons: `live` is relative to the
 *  data folder (skins/<id>, active-skin.json or features.json), and its checked replacement is staged at
 *  <stage>/.catalog-data/<live> (DATA_STAGE). */
type DataPart = { live: string; kind: "dir" | "file" };

type AddonChangeSpec = {
  action: "install" | "remove";
  /** what the owner sees named: an add-on, or a template */
  label: { id: string; name: string };
  /** the add-on folders the change puts in (install) or takes out (remove) */
  ids: string[];
  prepare: (stage: string) => void;
  nextList: (stage: string, list: AddonList) => AddonList;
  /** why a failed check refused the change, in plain words (`list`: the add-ons the staged copy had) */
  refused: (r: CheckFailure, list: AddonList) => string;
  /** a template's look and switches, staged under `from`/.catalog-data, switched in with the add-ons as one change */
  data?: { parts: DataPart[]; from: string };
  /** once the checks pass, with the switches the staged add-ons bring (as the smoke check said; undefined if it didn't):
   *  a template settles its switches against them, staging more data parts if it has to; a throw (PlainRefusal)
   *  refuses the change with nothing switched */
  afterCheck?: (switches: AddonSwitch[] | undefined) => void;
  /** right before anything is written down or switched (after the add-ons' checks): a throw (PlainRefusal) refuses the
   *  change with nothing switched (a template's look and switches changed on disk while it was checked) */
  beforeSwitch?: () => void;
  /** without a restart, the running server takes the change up; a throw puts the change back (then `restore`) */
  takeUp?: () => void;
  restore?: () => void;
};

/** A change's journal items for a template's look and switches, staged at <stage>/.catalog-data. */
const dataItems = (stage: string, parts: readonly DataPart[]) =>
  parts.map((d) => ({ live: d.live, kind: d.kind, next: join(stage, DATA_STAGE, ...d.live.split("/")), area: "data" as const }));

/** Make an add-on change the safe way (the caller holds the change lock: changeAddon, installTemplate): (1) a staged
 *  copy of the OS's code with the change made in it, in the OS's private staging folder, (2) the checks run there
 *  (type check, interface build, smoke test), (3) the guard started outside the OS's service, (4) only then the
 *  crash-safe switch, every replaced path (and a template's look and switches) put aside beside itself, (5) a restart
 *  watched by the guard, which puts it all back if the OS doesn't come up healthy with the right add-ons in time. A
 *  refused change never touches the running OS. */
async function changeAddonsLocked(spec: AddonChangeSpec): Promise<AddonChangeResult> {
  const { action, label } = spec;
  const root = repoRoot();
  const restart = !noBuild();
  const steps = checkSteps(restart);
  let stage: string | null = null;
  try {
    stage = makeStageDir(DATA, STAGE_REL, `${action}-${label.id}`);
    copyCodeIntoStage(root, stage);
    spec.prepare(stage);
    wireStage(stage);
    const list = spec.nextList(stage, readAddonList(root));
    writeAddonListFile(listPath(stage), list);
    const absent = action === "remove" ? [...spec.ids] : [];
    const check = await checkStage(stage, {
      steps,
      present: list.addons.map((a) => a.id),
      absent,
      cli: CATALOG_CLI,
      log: (line) => console.warn(`bwos: ${skin.sanitizeLogText(line)}`),
    });
    if (!check.ok) {
      const message = spec.refused(check, list);
      writeLast(DATA, { state: "refused", action, addon: label, at: new Date().toISOString(), message });
      return { ok: false, status: 422, error: message };
    }
    spec.afterCheck?.(check.switches);
    // the new server has to have loaded each add-on put in (one with a switch or a sidebar part, which every server
    // loads), or not have the ones taken out any more
    const present: string[] = [];
    if (action === "install") {
      for (const id of spec.ids) {
        const m = readAddonManifest(join(stage, "addons"), id);
        if (m?.entry?.defs || m?.entry?.client) present.push(id);
      }
    }
    // a template's look and switches join the checked copy only now (the checks ran on the code alone)
    const parts = spec.data?.parts ?? [];
    if (parts.length) {
      const into = join(stage, DATA_STAGE);
      rmSync(into, { recursive: true, force: true });
      cpSync(join(spec.data!.from, DATA_STAGE), into, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
    }
    const codeStage = stage;
    spec.beforeSwitch?.();
    const txn = prepareTxn(DATA, {
      action,
      addon: label,
      ...(spec.ids.length !== 1 || spec.ids[0] !== label.id ? { addons: [...spec.ids] } : {}),
      root,
      stage,
      oldPid: process.pid,
      health: { url: restart ? healthUrl() : null, unit: restart ? UNIT : null, deadlineMs: HEALTH_DEADLINE_MS, settleMs: HEALTH_SETTLE_MS },
      expect: { present, absent },
      items: [
        ...spec.ids.map((id) => ({ live: `addons/${id}`, kind: "dir" as const, next: action === "install" ? join(codeStage, "addons", id) : null })),
        ...LIST_FILES.map((f) => ({ live: `addons/${f}`, kind: "file" as const, next: join(codeStage, "addons", f) })),
        { live: `addons/${LIST_NAME}`, kind: "file", next: listPath(codeStage) },
        ...(steps.includes("build") ? [{ live: "dist", kind: "dir" as const, next: join(codeStage, "dist") }] : []),
        ...dataItems(codeStage, parts),
      ],
    });
    // the guard starts before anything moves, outside the OS's service; a change it can't watch isn't made
    if (restart && !(await startGuard(txn.id))) {
      rollbackTxn(DATA, root, txn);
      stage = null; // the put-back took it
      const message = `${label.name} ${action === "install" ? "wasn't installed" : "wasn't removed"} because the check that watches the restart couldn't be started. Nothing on your OS was changed.`;
      writeLast(DATA, { state: "refused", action, addon: label, at: new Date().toISOString(), message });
      return { ok: false, status: 503, error: message };
    }
    // right before the switch, still holding the change lock, after the wait for the guard: a template's switches and
    // chosen look on disk checked once more; changed, the change is settled as put back (nothing has moved yet) and
    // refused, and what was saved stays
    try {
      spec.beforeSwitch?.();
    } catch (e) {
      rollbackTxn(DATA, root, txn);
      stage = null; // the put-back took it
      throw e;
    }
    applyTxn(DATA, root, txn);
    if (!restart) {
      try {
        spec.takeUp?.();
      } catch (e: any) {
        rollbackTxn(DATA, root, txn);
        stage = null; // the put-back took it
        try { spec.restore?.(); } catch {}
        console.warn(`bwos: catalog: ${action} of "${label.id}" put back: ${skin.sanitizeLogText(String(e?.message ?? e))}`);
        const message = `${label.name} ${action === "install" ? "was undone" : "was put back"} because your OS couldn't take it up right after the switch. Everything was put back the way it was.`;
        writeLast(DATA, { state: "rolled_back", action, addon: label, at: new Date().toISOString(), message });
        return { ok: false, status: 422, error: message };
      }
      commitTxn(DATA, root, txn);
      stage = null;
      writeLast(DATA, {
        state: "ok", action, addon: label, at: new Date().toISOString(),
        message: action === "install" ? `${label.name} is installed.` : `${label.name} was removed.`,
      });
      return { ok: true, restarting: false };
    }
    stage = null; // the change owns the staged copy now (kept until it's settled)
    writeLast(DATA, {
      state: "checking", action, addon: label, at: new Date().toISOString(),
      message: `Restarting your OS ${action === "install" ? `with ${label.name}` : `without ${label.name}`}. If it doesn't start cleanly, everything is put back on its own.`,
    });
    scheduleRestart();
    return { ok: true, restarting: true };
  } catch (e: any) {
    console.warn(`bwos: catalog: ${action} of "${label.id}" stopped: ${skin.sanitizeLogText(String(e?.message ?? e))}`);
    const head = `${label.name} ${action === "install" ? "wasn't installed" : "wasn't removed"}`;
    const message = e instanceof PlainRefusal
      ? `${head}. ${e.message}`
      : `${head} because the change couldn't be made safely. Everything on your OS was left or put back the way it was.`;
    try { writeLast(DATA, { state: "refused", action, addon: label, at: new Date().toISOString(), message }); } catch {}
    return { ok: false, status: e instanceof PlainRefusal ? 409 : 500, error: message };
  } finally {
    removeStage(stage);
  }
}

/** One add-on's change (installAddon, removeAddon), holding the change lock throughout. */
async function changeAddon(
  action: "install" | "remove",
  addon: { id: string; name: string },
  prepare: (stage: string) => void,
  nextList: (stage: string, list: AddonList) => AddonList,
): Promise<AddonChangeResult> {
  const r = await withChangeLock(() => changeAddonsLocked({ action, label: addon, ids: [addon.id], prepare, nextList, refused: (c) => refusedMessage(action, addon.name, c) }));
  return r ?? { ok: false, status: 409, error: LOCK_BUSY };
}

/** Is add-on `id` the catalog's to replace or remove (on the list of installed add-ons, or installed by an older
 *  version of this catalog that marked its addon.json)? */
function catalogOwns(root: string, id: string, list: AddonList): boolean {
  if (list.addons.some((a) => a.id === id)) return true;
  try {
    return readAddonManifest(join(root, "addons"), id)?.installedBy === "catalog";
  } catch {
    return false;
  }
}

/** Refused while an OS update runs, another change holds the lock, or the last add-on change is still pending. */
async function addonBusy(): Promise<string | null> {
  if (changePending(DATA)) return CHANGE_PENDING;
  if (changeLockHeld(repoRoot())) return "An OS update or another add-on change is running. Try again when it's finished.";
  const up = await updates.status(false, false);
  if (up.running) return "An OS update is running. Try again when it's finished.";
  return null;
}

/** POST /os/api/catalog/addons/install: off by default behind catalog.allowAddonInstalls; official Bruce Works add-ons
 *  only, consent bound to exact commit + SHA-256, lock acquired before first await, verify-before-write, then the safe
 *  change (changeAddon): staged, checked, switched crash-safe, restarted under the guard. */
export async function installAddon(
  id: unknown,
  confirmedCodeExecution: unknown,
  expectedCommit?: unknown,
  expectedSha256?: unknown,
): Promise<{ ok: true; id: string; rebuilt: boolean; restarting: boolean; catalog: CatalogResponse } | { ok: false; status: number; error: string }> {
  if (typeof id !== "string" || !skin.SKIN_ID_RE.test(id)) return { ok: false, status: 400, error: "Invalid add-on id." };
  if (confirmedCodeExecution !== true) {
    return { ok: false, status: 400, error: "Explicit confirmation is required before installing an add-on that runs code on this OS." };
  }
  const cleanCommit = typeof expectedCommit === "string" ? expectedCommit.trim().toLowerCase() : "";
  const cleanSha256 = typeof expectedSha256 === "string" ? expectedSha256.trim().toLowerCase() : "";
  if (!COMMIT_RE.test(cleanCommit) || !SHA256_RE.test(cleanSha256)) {
    return { ok: false, status: 400, error: "Approval must name the exact commit and checksum you reviewed." };
  }

  // Acquire exclusive lock synchronously BEFORE the first await so concurrent requests cannot race.
  if (addonOpRunning) return { ok: false, status: 409, error: "Another add-on install or removal is already running." };
  addonOpRunning = true;

  try {
    if (!addonsFlagEnabled()) {
      return { ok: false, status: 409, error: ADDONS_OFF };
    }

    let loaded = await loadCatalog(false);
    let entry = loaded.doc.addons.find((a) => a.id === id);
    if (!entry && loaded.src) {
      loaded = await loadCatalog(true);
      entry = loaded.doc.addons.find((a) => a.id === id);
    }
    const src = loaded.src;
    // First-party owner-only add-ons gate (v1): refuse non-official/community add-ons and unofficial sources.
    if (!src || !isOfficialCatalogSource(src)) {
      return { ok: false, status: 403, error: OFFICIAL_ONLY };
    }
    if (loaded.offline && isCacheTooOldForInstall(loaded.fetchedAt)) {
      return { ok: false, status: 503, error: "The saved catalog copy is more than 24 hours old. Refresh the Market while online before installing." };
    }
    if (!entry) return { ok: false, status: 404, error: "That add-on isn't in the catalog. Refresh the Market and try again." };
    if (loaded.doc.shop.items[`addon:${id}`]?.price) return { ok: false, status: 409, error: "Selling isn't open yet." };
    if (!entry.official) {
      return { ok: false, status: 403, error: OFFICIAL_ONLY };
    }
    // Bind consent to the exact commit + bundle SHA-256 the owner reviewed.
    if (entry.commit !== cleanCommit || !hashesEqual(entry.sha256, cleanSha256)) {
      return {
        ok: false,
        status: 409,
        error: "This add-on changed in the catalog since you opened it. Refresh the Market and review it again before installing.",
      };
    }

    const cap = await addonInstallCapability(src);
    if (!cap.canInstallAddons) return { ok: false, status: 409, error: cap.whyNoAddons ?? "Add-on installation is unavailable on this host." };

    const root = repoRoot();
    const checkAddonTargetOwned = () => addonTargetOwned(root, id);
    if (!checkAddonTargetOwned()) {
      return { ok: false, status: 409, error: `Add-on "${id}" is managed on this git branch and cannot be overwritten from the catalog.` };
    }

    // Download + verify every file SHA-256 and bundle SHA-256 in memory, lint it and read its manifest, BEFORE
    // touching disk (the lint is best-effort, not a security boundary).
    const verified = await verifyAddonDownload(src, entry);
    if (!verified.ok) return { ok: false, status: 400, error: verified.error };
    const files = verified.files;

    const busy = await addonBusy();
    if (busy) return { ok: false, status: 409, error: busy };
    if (!checkAddonTargetOwned()) {
      return { ok: false, status: 409, error: `Add-on "${id}" is managed on this git branch and cannot be overwritten from the catalog.` };
    }

    const pinned = entry;
    const result = await changeAddon(
      "install",
      { id, name: entry.name },
      (stage) => putAddonInStage(stage, id, files),
      (stage, list) => ({
        version: 1,
        addons: [
          ...list.addons.filter((a) => a.id !== id),
          listEntryFromStage(stage, id, listMeta(src, pinned)),
        ],
      }),
    );
    if (!result.ok) return result;
    return { ok: true, id, rebuilt: !noBuild(), restarting: result.restarting, catalog: await list() };
  } finally {
    addonOpRunning = false;
  }
}

/** DELETE /os/api/catalog/addons/:id: remove a catalog-installed add-on (never touches branch add-ons), the same safe
 *  way it was installed: staged without it, checked, switched crash-safe, restarted under the guard. */
export async function removeAddon(id: string): Promise<{ ok: true; id: string; rebuilt: boolean; restarting: boolean; catalog: CatalogResponse } | { ok: false; status: number; error: string }> {
  if (!skin.SKIN_ID_RE.test(id)) return { ok: false, status: 400, error: "Invalid add-on id." };
  // Acquire exclusive lock synchronously BEFORE the first await so concurrent requests cannot race.
  if (addonOpRunning) return { ok: false, status: 409, error: "Another add-on install or removal is already running." };
  addonOpRunning = true;

  try {
    let src: SourceSpec | null = null;
    try { src = resolveSource(); } catch {}
    const cap = await addonInstallCapability(src);
    if (!cap.canInstallAddons) return { ok: false, status: 409, error: cap.whyNoAddons ?? "Add-on removal is unavailable on this host." };

    const root = repoRoot();
    const targetDir = join(root, "addons", id);
    const listed = readAddonListQuiet(root);
    const onList = listed.addons.find((a) => a.id === id);
    if (!existsSync(targetDir) && !onList) return { ok: false, status: 404, error: `Add-on "${id}" is not installed.` };
    if (!catalogOwns(root, id, listed)) {
      return { ok: false, status: 409, error: `Add-on "${id}" is managed on this git branch and cannot be removed from the catalog.` };
    }
    let name = onList?.name ?? id;
    try { name = readAddonManifest(join(root, "addons"), id)?.name ?? name; } catch {}

    const result = await changeAddon(
      "remove",
      { id, name },
      (stage) => dropAddonFromStage(stage, id),
      (_stage, list) => ({ version: 1, addons: list.addons.filter((a) => a.id !== id) }),
    );
    if (!result.ok) return result;
    return { ok: true, id, rebuilt: !noBuild(), restarting: result.restarting, catalog: await list() };
  } finally {
    addonOpRunning = false;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Templates (setup recipes): a look, a layout, add-ons and feature switches put together in one pinned recipe.

type PlanContext = {
  src: SourceSpec | null;
  doc: CatalogDocument;
  cap: { canInstallAddons: boolean; whyNoAddons: string | null };
  installedSkins: Map<string, skin.InstalledSkinRecord>;
  activeSkinId: string | null;
  localAddons: Map<string, LocalAddonMeta>;
  feat: FeaturesState;
  layoutId: string;
};

const NOT_LISTED = "This piece isn't in the catalog the way this setup names it, so it's skipped.";
const NOT_OFFICIAL_ADDON = "This add-on isn't an official Bruce Works add-on from the official catalog, so it's skipped.";
const RUNS_CODE = "Runs code inside your OS's server and screens.";
const LOOK_TOUCHES = "Changes colors, type and the look only. Checked so it can't load anything from outside your OS.";
const TEMPLATE_GONE = "That setup isn't in the catalog any more. Refresh the Market and try again.";
const TEMPLATE_NOT_BOOTED = "Your OS was started in a way that skips its safety step for changes, so setups can't be installed until it's started the usual way. Nothing on your OS was changed.";
const LOOK_CHANGED_UNDERNEATH = "The look it uses changed on your OS while it was being checked, so nothing was changed. Look it over again and install it.";
const CHANGED_UNDERNEATH = "Your feature switches or chosen look changed while it was being checked, so nothing was changed. Look it over again and install it.";
/** The only switches a template may turn on: the OS's everyday areas. Every other one (the vault, the terminal, files,
 *  the web, the calendar, phones, repo invites, demo mode, an add-on's own switches) is only ever switched on by hand in
 *  Settings → Features, and a template is never let turn one on by the back door either: the plan works out what would
 *  really be on afterwards (an area switched on brings back every area under it that was left on) and refuses any
 *  piece that would bring one of those on. */
export const TEMPLATE_SWITCHES: ReadonlySet<string> = new Set([
  "projects", "jot", "finance", "office", "pages", "school", "family", "kitchen",
  "crew", "rooms", "channels", "sendModes", "skills", "crewSearch", "approvals", "usage", "schedules",
  "content", "youtube", "music", "studio", "googleImages", "imageTools", "motion", "voice", "songs", "video", "library",
  "spotify", "review", "notifications", "spaces",
]);
const BY_HAND = "is only switched on by hand in Settings → Features";
/** The switches that would go from off to on if `switching` were switched on, given what's set and on now. */
function turnedOn(feat: FeaturesState, switching: Iterable<string>): FeatureKey[] {
  const settings = { ...feat.settings };
  for (const k of switching) settings[k as FeatureKey] = true;
  const after = present(effective(settings), feat.absent);
  return FEATURE_KEYS.filter((k) => after[k] && !feat.features[k]);
}

const prettySlug = (id: string) => id.split("-").filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
const authorOf = (author: string | undefined, official: boolean) => author?.trim() || (official ? "Bruce Works" : "Author not given");
const featureDef = (k: string) => FEATURE_REGISTRY.find((f) => f.id === k);

function pathExists(p: string): boolean {
  try { lstatSync(p); return true; } catch { return false; }
}

async function planContext(src: SourceSpec | null, doc: CatalogDocument): Promise<PlanContext> {
  return {
    src,
    doc,
    cap: await addonInstallCapability(src),
    installedSkins: new Map(skin.installedSkins().map((s) => [s.id, s])),
    activeSkinId: skin.activeId(),
    localAddons: scanLocalAddons(),
    feat: features.state(),
    layoutId: layout.current(),
  };
}

/** The switches `key` needs on before it can be on (outermost first). */
function featureParents(key: FeatureKey): FeatureKey[] {
  const out: FeatureKey[] = [];
  for (let cur = featureDef(key)?.needs; cur && !out.includes(cur) && cur !== key; cur = featureDef(cur)?.needs) out.unshift(cur);
  return out;
}

/** What a template would do on this OS, piece by piece, in plain words. Each piece is checked on its own: a look or
 *  add-on only from the catalog's own entry at the exact pin the recipe names, an add-on only when it's official and
 *  add-on installs are on here, a switch only when this OS has the area and lets it be changed. */
function buildTemplatePlan(t: CatalogTemplateEntry, ctx: PlanContext): TemplatePlan {
  const pieces: TemplatePlanPiece[] = [];
  const sourceOfficial = !!ctx.src && isOfficialCatalogSource(ctx.src);

  // 1. the look (appearance only, never code)
  if (t.skin) {
    const ref = t.skin;
    const listed = ctx.doc.skins.find((s) => s.id === ref.id);
    const base = { kind: "skin" as const, id: ref.id, name: listed?.name ?? prettySlug(ref.id), author: authorOf(listed?.author, sourceOfficial && listed?.official === true), touches: LOOK_TOUCHES, runsCode: false };
    const dir = join(skin.skinsDir(), ref.id);
    if (!listed || ctx.doc.shop.items[`skin:${ref.id}`]?.price || listed.commit !== ref.commit || !hashesEqual(listed.sha256, ref.sha256)) {
      pieces.push({ ...base, status: "unavailable", note: NOT_LISTED });
    } else if (pathExists(dir) && !skin.hasCatalogMeta(dir)) {
      pieces.push({ ...base, status: "unavailable", note: "A look with this name was added by hand on this OS, so the setup leaves it as it is." });
    } else {
      // reused as it is only when its files, worked out again from what's really in its folder (server/skin.ts), are
      // the pinned bundle byte for byte, with nothing added and no link, at the pinned commit; otherwise the verified
      // bundle is put in again
      const local = ctx.installedSkins.get(ref.id);
      if (local && !local.modified && local.commit === ref.commit && local.sha256 && hashesEqual(local.sha256, ref.sha256)) {
        pieces.push({ ...base, status: ctx.activeSkinId === ref.id ? "already_on" : "activate" });
      } else {
        pieces.push({ ...base, status: pathExists(dir) ? "update" : "install" });
      }
    }
  }

  // 2. the layout: one of the OS's own (set in its server settings, never changed by a setup), or a layout add-on
  const addonRefs: { ref: TemplatePieceRef; kind: "layout" | "addon" }[] = [];
  if (t.layout?.kind === "core") {
    const l = layoutOf(t.layout.id);
    const base = { kind: "layout" as const, id: l.id, name: `${l.label} layout`, author: "Built-in OS", touches: "Uses one of the OS's own layouts.", runsCode: false };
    pieces.push(t.layout.id === ctx.layoutId
      ? { ...base, status: "already_on" }
      : { ...base, status: "unavailable", note: "This OS uses another layout, set in its server settings. A setup doesn't change it." });
  } else if (t.layout?.kind === "addon") {
    addonRefs.push({ ref: t.layout, kind: "layout" });
  }
  for (const a of t.addons) addonRefs.push({ ref: a, kind: "addon" });

  // 3. add-ons: each under its own author, only an official one at the recipe's exact pin, only where installs are on
  for (const { ref, kind } of addonRefs) {
    const listed = ctx.doc.addons.find((a) => a.id === ref.id);
    const pinned = !!listed && listed.commit === ref.commit && hashesEqual(listed.sha256, ref.sha256);
    const official = !!listed && listed.official && sourceOfficial;
    const base = {
      kind, id: ref.id, name: listed?.name ?? prettySlug(ref.id), author: authorOf(listed?.author, official),
      touches: listed?.permissions?.length ? listed.permissions.join("; ") : RUNS_CODE, runsCode: false,
    };
    if (!listed || !pinned || ctx.doc.shop.items[`addon:${ref.id}`]?.price) { pieces.push({ ...base, status: "unavailable", note: NOT_LISTED }); continue; }
    if (!official) { pieces.push({ ...base, status: "unavailable", note: NOT_OFFICIAL_ADDON }); continue; }
    const local = ctx.localAddons.get(ref.id);
    if (local && local.installedBy !== "catalog") { pieces.push({ ...base, status: "already_installed", note: "Already part of this OS." }); continue; }
    if (local?.problem) {
      pieces.push({ ...base, status: "already_installed", note: "Already installed. Its files were changed after it was installed, so the setup leaves it as it is." });
      continue;
    }
    if (local?.sha256 && hashesEqual(local.sha256, ref.sha256)) { pieces.push({ ...base, status: "already_installed", note: "Already installed." }); continue; }
    if (!ctx.cap.canInstallAddons) {
      pieces.push({ ...base, status: "unavailable", note: ctx.cap.whyNoAddons ?? "Add-ons can't be installed on this OS right now." });
      continue;
    }
    pieces.push({ ...base, status: local ? "update" : "install", runsCode: true });
  }

  // 4. feature switches: built-in areas only (never settings, data or keys), with the areas they need
  const switching = new Set<string>();
  for (const key of t.features) {
    if (switching.has(key)) continue;
    const def = featureDef(key);
    const base = { kind: "feature" as const, id: key, name: def?.label ?? prettySlug(key), author: "Built-in OS", touches: def?.description ?? "A built-in area of the OS.", runsCode: false };
    if (ctx.feat.features[key]) { pieces.push({ ...base, status: "already_on" }); continue; }
    const chain = [...featureParents(key), key].filter((k) => !ctx.feat.features[k]);
    const blocked = chain.find((k) => ctx.feat.absent.includes(k) || ctx.feat.locked.includes(k) || !TEMPLATE_SWITCHES.has(k));
    if (blocked) {
      const why = ctx.feat.absent.includes(blocked)
        ? "isn't available on this OS"
        : ctx.feat.locked.includes(blocked) ? "is set in this OS's server settings, so a setup can't change it" : BY_HAND;
      pieces.push({ ...base, status: "unavailable", note: blocked === key ? `This area ${why}.` : `It needs ${featureDef(blocked)?.label ?? prettySlug(blocked)}, which ${why}.` });
      continue;
    }
    // what would really be on afterwards, with everything this setup switches on so far: never an area a setup can't
    // switch on, brought back with one it can
    const brought = turnedOn(ctx.feat, [...switching, ...chain]).find((k) => !TEMPLATE_SWITCHES.has(k));
    if (brought) {
      pieces.push({ ...base, status: "unavailable", note: `Switching it on would also turn on ${featureDef(brought)?.label ?? prettySlug(brought)}, which ${BY_HAND}.` });
      continue;
    }
    for (const k of chain) {
      if (switching.has(k)) continue;
      switching.add(k);
      if (k === key) { pieces.push({ ...base, status: "enable" }); continue; }
      const pd = featureDef(k);
      pieces.push({
        kind: "feature", id: k, name: pd?.label ?? prettySlug(k), author: "Built-in OS", touches: pd?.description ?? "A built-in area of the OS.",
        runsCode: false, status: "enable", note: `Switched on because ${base.name} needs it.`,
      });
    }
  }

  const actionable = pieces.filter((p) => p.status === "install" || p.status === "update" || p.status === "activate" || p.status === "enable");
  return {
    id: t.id,
    name: t.name,
    description: t.description,
    author: t.author,
    official: sourceOfficial && t.official,
    pieces,
    installCount: actionable.length,
    unavailableCount: pieces.filter((p) => p.status === "unavailable").length,
    runsCode: actionable.some((p) => p.runsCode),
    canInstall: actionable.length > 0,
  };
}

/** The catalog's entry for template `id` (asking the catalog again when the saved copy doesn't have it). */
async function findTemplate(id: string) {
  let loaded = await loadCatalog(false);
  let entry = loaded.doc.templates.find((t) => t.id === id);
  if (!entry && loaded.src) {
    loaded = await loadCatalog(true);
    entry = loaded.doc.templates.find((t) => t.id === id);
  }
  return { loaded, entry: loaded.doc.shop.items[`setup:${id}`]?.price ? undefined : entry };
}

/** GET /os/api/catalog/templates/:id/plan: a read-only look at every piece a template would install or switch on, who
 *  made each, and what it touches, with the recipe's pin (sent back with the install, never shown). */
export async function planTemplate(id: string): Promise<{ ok: true; plan: TemplatePlan; commit: string; sha256: string } | { ok: false; status: number; error: string }> {
  if (!skin.SKIN_ID_RE.test(id)) return { ok: false, status: 400, error: "That isn't a setup from the catalog." };
  const { loaded, entry } = await findTemplate(id);
  if (!entry) return { ok: false, status: 404, error: TEMPLATE_GONE };
  return { ok: true, plan: buildTemplatePlan(entry, await planContext(loaded.src, loaded.doc)), commit: entry.commit, sha256: entry.sha256 };
}

export type TemplateInstallResult = {
  ok: true;
  id: string;
  /** what was put in or switched on, by name */
  installed: { skin: string | null; addons: string[]; features: string[] };
  /** what was left out, by name, and why */
  skipped: { kind: TemplatePlanPiece["kind"]; name: string; note: string }[];
  restarting: boolean;
  /** the look changed without a restart (the page reloads to show it) */
  skinActivated: boolean;
  catalog: CatalogResponse;
};

/** Where a template's piece of the data folder is staged: <stage>/.catalog-data/<live> (the change switches it in from
 *  there, server/catalog-txn.ts). */
function stagedDataPath(stage: string, live: string): string {
  const base = join(realpathSync(stage), DATA_STAGE);
  mkdirSync(base, { recursive: true, mode: 0o700 });
  const p = join(base, ...live.split("/"));
  if (!p.startsWith(base + sep)) throw new Error("A template's piece would land outside its staged copy.");
  mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
  return p;
}

/** A template's switches, settled against the registry the OS will have with its add-ons (the staged copy's: the
 *  core's switches and every add-on's, the ones it puts in too, as the staged check reported them). What would really
 *  be on afterwards is worked out over that registry: an add-on's own switch the OS doesn't have yet that would come
 *  on by itself (on by default, or brought on by its parent) is written into the switches as off, so it's only ever
 *  switched on by hand in Settings → Features (a choice the owner already saved for it, or one set in the server's
 *  settings, stays as it is); any other area it would turn on that a setup can't switch on refuses the change. The
 *  switches are staged (again) as they'll be switched in, and their file joins the change if it wasn't part of it. */
function settleAddonSwitches(
  brought: AddonSwitch[] | undefined,
  stage: string,
  parts: DataPart[],
  seen: Map<string, string | null>,
  onDisk: (live: string) => string | null,
  plannedNext: FeatureChoices | null,
): void {
  if (!brought) throw new PlainRefusal("Its add-ons' own feature switches couldn't be checked, so nothing was changed.");
  const live = dataLive(features.choicesFile());
  if (!seen.has(live)) seen.set(live, onDisk(live));
  let own: Record<string, unknown> = {};
  try {
    const raw = JSON.parse(seen.get(live) ?? "{}");
    if (raw && typeof raw === "object" && !Array.isArray(raw)) own = raw;
  } catch {}
  const registry = registryWith(brought);
  const here = new Set<string>(FEATURE_KEYS);
  const locked: readonly string[] = config.featuresLocked;
  const saved = features.onDisk();
  const before = onOver(registry, config.featureDefaults, saved, locked);
  const next: Record<string, boolean> = { ...(plannedNext ?? saved) };
  for (const f of registry) if (!here.has(f.id) && typeof own[f.id] === "boolean") next[f.id] = own[f.id] as boolean;
  let pinned = false;
  const after = () => onOver(registry, config.featureDefaults, next, locked);
  for (const f of registry) {
    if (!after()[f.id] || TEMPLATE_SWITCHES.has(f.id)) continue;
    if (here.has(f.id) ? before[f.id] : f.id in next || f.locked || locked.includes(f.id)) continue; // on already, or the owner's or the settings' own
    if (here.has(f.id)) throw new PlainRefusal("Its feature switches would turn on an area that's only switched on by hand, so nothing was changed.");
    next[f.id] = false;
    pinned = true;
  }
  if (!pinned && !plannedNext) return;
  const text = JSON.stringify(Object.fromEntries(registry.filter((f) => f.id in next).map((f) => [f.id, next[f.id]])), null, 2) + "\n";
  const file = stagedDataPath(stage, live);
  rmSync(file, { force: true });
  writeFileSync(file, text, { mode: 0o600, flag: "wx" });
  if (!parts.some((p) => p.live === live)) parts.push({ live, kind: "file" });
}

/** `file` in the data folder as a change names it (skins/<id>, active-skin.json, features.json): relative, with "/". */
const dataLive = (file: string) => relative(DATA, file).split(sep).join("/");

/** A template's look, written and checked in its staged copy, with the catalog's marker. */
function stageTemplateSkin(stage: string, entry: CatalogSkinEntry, buffers: Map<string, Buffer>, src: SourceSpec): string {
  const dir = stagedDataPath(stage, dataLive(join(skin.skinsDir(), entry.id)));
  mkdirSync(dir, { mode: 0o700 });
  for (const [safe, bytes] of buffers) {
    const dest = resolve(dir, safe);
    if (!dest.startsWith(dir + sep)) throw new Error("A look's file would land outside its folder.");
    mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
    writeFileSync(dest, bytes, { mode: 0o600, flag: "wx" });
  }
  const check = skin.validateSkinDir(dir, { strictAssets: true });
  if (!check.skin) {
    console.warn(`bwos: catalog template look "${entry.id}" failed validation: ${skin.sanitizeLogText(check.errors.join("; "))}`);
    throw Object.assign(new Error("look invalid"), { refusal: "unsafe" as Refusal });
  }
  writeFileSync(join(dir, ".catalog-meta.json"), JSON.stringify({
    id: entry.id,
    version: entry.version,
    author: entry.author ?? "",
    description: entry.description,
    official: isOfficialCatalogSource(src) && entry.official === true,
    commit: entry.commit,
    sha256: entry.sha256,
    swatches: entry.swatches ?? [],
    installedAt: new Date().toISOString(),
    source: src.label,
  }, null, 2) + "\n", { mode: 0o600 });
  return dir;
}

/** Why a template's add-ons were refused by their staged check, in plain words. */
function templateRefusedMessage(name: string, r: CheckFailure, list: AddonList): string {
  const at = r.addon ? (list.addons.find((a) => a.id === r.addon)?.name ?? prettySlug(r.addon)) : null;
  const why = r.timedOut
    ? "checking it took too long"
    : at
      ? r.step === "typecheck" ? `its add-on ${at} doesn't fit this version of your OS`
        : r.step === "build" ? `your OS's screens didn't build with its add-on ${at}`
        : `its add-on ${at} didn't load cleanly in a test copy of your OS`
      : r.step === "typecheck" ? "your OS's code didn't pass its check with this setup"
        : r.step === "build" ? "your OS's screens didn't build with this setup"
        : "your OS's add-ons didn't load cleanly in a test copy with this setup";
  return `${name} wasn't installed because ${why}. Nothing on your OS was changed.`;
}

/** POST /os/api/catalog/templates/install: one confirm installs every piece of a template that's available here, as one
 *  change. Consent is bound to the recipe's exact pin (which covers every piece's pin); a recipe whose plan runs code
 *  needs the code-execution consent too; and add-on pieces need catalog add-on installs to be on (off by default).
 *  Nothing starts while another change is pending (or an interrupted one hasn't been put back), an OS update runs, or
 *  another change holds the change lock; the lock is held from the first staged piece through the switch. Every piece
 *  is downloaded and checked in memory, then staged in the OS's private staging folder, before anything live is
 *  touched. Then it's switched as one journaled, crash-safe change: with add-ons, the add-ons' staged check (type
 *  check, build, smoke) has to pass first and the guard watches the restart, with the look and switches in the same
 *  change, so a failed check changes nothing and a restart that doesn't come up healthy puts everything back; without
 *  add-ons, the look and switches are switched the same way and put back if the running OS can't take them up. Pieces
 *  that aren't available are skipped and named. */
export async function installTemplate(
  id: unknown,
  confirmed: unknown,
  confirmedCodeExecution: unknown,
  expectedCommit?: unknown,
  expectedSha256?: unknown,
): Promise<TemplateInstallResult | { ok: false; status: number; error: string }> {
  if (typeof id !== "string" || !skin.SKIN_ID_RE.test(id)) return { ok: false, status: 400, error: "That isn't a setup from the catalog." };
  if (confirmed !== true) return { ok: false, status: 400, error: "Look over the list of pieces and confirm it before installing this setup." };
  const cleanCommit = typeof expectedCommit === "string" ? expectedCommit.trim().toLowerCase() : "";
  const cleanSha256 = typeof expectedSha256 === "string" ? expectedSha256.trim().toLowerCase() : "";
  if (!COMMIT_RE.test(cleanCommit) || !SHA256_RE.test(cleanSha256)) {
    return { ok: false, status: 400, error: "Open this setup from the catalog again and confirm it before installing." };
  }
  // every setup (its look and switches alone too) only on an OS started the usual way (server/start.ts), which puts
  // back one stopped part-way before the switches or the looks are read; its plan can be looked at either way
  if (!startedThroughBoot()) return { ok: false, status: 409, error: TEMPLATE_NOT_BOOTED };
  // one add-on or template change at a time in this server: taken before the first await
  if (addonOpRunning) return { ok: false, status: 409, error: "Another add-on or setup change is already running." };
  addonOpRunning = true;
  let skinLock: string | null = null;
  let tplStage: string | null = null;
  let release: (() => void) | null = null;
  let name = "This setup";
  try {
    const { loaded, entry } = await findTemplate(id);
    if (!loaded.src) return { ok: false, status: 400, error: loaded.error ?? "Catalog address is invalid." };
    if (loaded.offline && isCacheTooOldForInstall(loaded.fetchedAt)) {
      return { ok: false, status: 503, error: "The saved catalog copy is more than 24 hours old. Refresh the Market while online before installing." };
    }
    if (!entry) return { ok: false, status: 404, error: TEMPLATE_GONE };
    if (entry.commit !== cleanCommit || !hashesEqual(entry.sha256, cleanSha256)) {
      return { ok: false, status: 409, error: "This setup changed in the catalog since you opened it. Refresh the Market and look it over again before installing." };
    }
    name = entry.name;
    const src = loaded.src;
    const doc = loaded.doc;
    // nothing starts over a change that's pending or was interrupted (put back first), an OS update, or another change
    if (changePending(DATA)) return { ok: false, status: 409, error: CHANGE_PENDING };
    const busy = await addonBusy();
    if (busy) return { ok: false, status: 409, error: busy };
    const plan = buildTemplatePlan(entry, await planContext(src, doc));
    if (!plan.canInstall) return { ok: false, status: 409, error: "Everything in this setup is already on your OS, or isn't available here." };
    if (plan.runsCode && confirmedCodeExecution !== true) {
      return { ok: false, status: 400, error: "This setup includes an add-on that runs code on your OS. Confirm that before installing it." };
    }
    const refuse = (status: number, why: string) => ({ ok: false as const, status, error: `${entry.name} wasn't installed because ${why}. Nothing on your OS was changed.` });

    const skinPiece = plan.pieces.find((p) => p.kind === "skin");
    const addonPieces = plan.pieces.filter((p) => (p.kind === "addon" || p.kind === "layout") && (p.status === "install" || p.status === "update"));
    const featurePieces = plan.pieces.filter((p) => p.kind === "feature" && p.status === "enable");
    const root = repoRoot();
    if (skinPiece && (skinPiece.status === "install" || skinPiece.status === "update")) {
      if (skinOpsInFlight.has(skinPiece.id)) return { ok: false, status: 409, error: "This setup's look is already being installed or removed." };
      skinOpsInFlight.add(skinPiece.id);
      skinLock = skinPiece.id;
    }
    // the one lock for changes to the OS (core updates take it too), from the first staged piece through the switch
    try { release = takeChangeLock(root); } catch {}
    if (!release) return { ok: false, status: 409, error: LOCK_BUSY };

    // A. every piece downloaded and checked in memory, then staged in the private staging folder, before anything
    //    live is touched
    tplStage = makeStageDir(DATA, STAGE_REL, `template-${entry.id}`);
    const parts: DataPart[] = [];
    let lookName: string | null = null;
    // what's on disk in each data file it switches, as it's staged: the same again right before the switch, or nothing
    // is switched (a save made around the change lock while the add-ons were checked is never written over)
    const seen = new Map<string, string | null>();
    const onDisk = (live: string): string | null => {
      try { return readFileSync(join(DATA, ...live.split("/")), "utf8"); } catch (e: any) { return e?.code === "ENOENT" ? null : "\0unreadable"; }
    };
    // a look already installed that the setup reuses as it is (the plan hashed its folder): hashed again right before
    // the switch, after the add-ons' downloads and checks, and switched to only if it's still the pinned bundle
    const reused = skinPiece?.status === "activate" && entry.skin ? { id: entry.skin.id, commit: entry.skin.commit, sha256: entry.skin.sha256 } : null;
    const beforeSwitch = () => {
      for (const [live, bytes] of seen) if (onDisk(live) !== bytes) throw new PlainRefusal(CHANGED_UNDERNEATH);
      if (reused) {
        const local = skin.installedSkins().find((s) => s.id === reused.id);
        if (!local || !local.catalogManaged || local.modified || local.commit !== reused.commit || !local.sha256 || !hashesEqual(local.sha256, reused.sha256)) {
          throw new PlainRefusal(LOOK_CHANGED_UNDERNEATH);
        }
      }
    };
    if (skinPiece && (skinPiece.status === "install" || skinPiece.status === "update")) {
      const skinEntry = doc.skins.find((s) => s.id === skinPiece.id)!;
      const v = await verifySkinDownload(src, skinEntry);
      if (!v.ok) return refuse(400, `its look ${skinEntry.name} ${PIECE_REFUSED[v.reason]}`);
      try {
        stageTemplateSkin(tplStage, skinEntry, v.buffers, src);
      } catch (e: any) {
        if (!e?.refusal) throw e;
        return refuse(400, `its look ${skinEntry.name} ${PIECE_REFUSED[e.refusal as Refusal]}`);
      }
      if (pathExists(join(skin.skinsDir(), skinEntry.id)) && !skin.hasCatalogMeta(join(skin.skinsDir(), skinEntry.id))) {
        return refuse(409, `a look with the same name was added by hand on this OS`);
      }
      parts.push({ live: dataLive(join(skin.skinsDir(), skinEntry.id)), kind: "dir" });
      lookName = skinEntry.name;
    }
    const activateLook = skinPiece && (skinPiece.status === "install" || skinPiece.status === "update" || skinPiece.status === "activate") ? skinPiece.id : null;
    if (activateLook) {
      const live = dataLive(skin.activeSkinFile());
      seen.set(live, onDisk(live));
      writeFileSync(stagedDataPath(tplStage, live), JSON.stringify({ id: activateLook }, null, 2) + "\n", { mode: 0o600, flag: "wx" });
      parts.push({ live, kind: "file" });
      lookName ??= skinPiece!.name;
    }
    let switches: Record<string, boolean> | null = null;
    let plannedNext: FeatureChoices | null = null;
    if (featurePieces.length) {
      switches = Object.fromEntries(featurePieces.map((p) => [p.id, true]));
      const live = dataLive(features.choicesFile());
      seen.set(live, onDisk(live));
      // changed from the switches as they're on disk now (read inside the change lock), never this process's memory
      // of them: a save made outside it stays; and the switch itself is refused should they change again before it
      const saved = features.onDisk();
      let planned: ReturnType<typeof features.planSet>;
      try {
        planned = features.planSet(switches, saved);
      } catch (e: any) {
        console.warn(`bwos: catalog template "${entry.id}" switches refused: ${skin.sanitizeLogText(String(e?.message ?? e))}`);
        return refuse(409, "its feature switches can't be changed on this OS right now");
      }
      // what would really be on afterwards, checked again against what's on now: never an area a setup can't switch on
      const now = features.wouldBe(saved);
      const after = features.wouldBe(planned.next);
      if (FEATURE_KEYS.some((k) => after[k] && !now[k] && !TEMPLATE_SWITCHES.has(k))) {
        return refuse(409, "its feature switches would turn on an area that's only switched on by hand");
      }
      writeFileSync(stagedDataPath(tplStage, live), planned.text, { mode: 0o600, flag: "wx" });
      parts.push({ live, kind: "file" });
      plannedNext = planned.next;
    }

    const addons: { entry: CatalogAddonEntry; files: Map<string, Buffer> }[] = [];
    for (const piece of addonPieces) {
      const addonEntry = doc.addons.find((a) => a.id === piece.id)!;
      if (!addonTargetOwned(root, addonEntry.id)) return refuse(409, `its add-on ${addonEntry.name} is part of this OS's own code and can't be replaced from the catalog`);
      const v = await verifyAddonDownload(src, addonEntry);
      if (!v.ok) return refuse(400, `its add-on ${addonEntry.name} ${PIECE_REFUSED[v.reason]}`);
      addons.push({ entry: addonEntry, files: v.files });
    }

    // B. one crash-safe change
    const label = { id: entry.id, name: entry.name };
    // the running OS reads again what was switched in (nothing is written here: the switch put every file in place)
    const takeUp = () => {
      skin.reload(true);
      if (activateLook && skin.activeId() !== activateLook) throw new Error("the look didn't load after the switch");
      if (switches) {
        const st = features.reload();
        if (Object.keys(switches).some((k) => !st.features[k as FeatureKey])) throw new Error("the switches didn't take after the switch");
      }
    };
    const restore = () => { skin.reload(true); if (switches) features.reload(); };
    let result: AddonChangeResult;
    if (addons.length) {
      for (const a of addons) if (!addonTargetOwned(root, a.entry.id)) return refuse(409, `its add-on ${a.entry.name} is part of this OS's own code and can't be replaced from the catalog`);
      const ids = addons.map((a) => a.entry.id);
      result = await changeAddonsLocked({
        action: "install",
        label,
        ids,
        prepare: (stage) => { for (const a of addons) putAddonInStage(stage, a.entry.id, a.files); },
        nextList: (stage, list) => ({
          version: 1,
          addons: [...list.addons.filter((x) => !ids.includes(x.id)), ...addons.map((a) => listEntryFromStage(stage, a.entry.id, listMeta(src, a.entry)))],
        }),
        refused: (r, list) => templateRefusedMessage(entry.name, r, list),
        data: { parts, from: tplStage },
        afterCheck: (brought) => settleAddonSwitches(brought, tplStage!, parts, seen, onDisk, plannedNext),
        beforeSwitch,
        takeUp,
        restore,
      });
    } else {
      result = changeTemplateData(label, tplStage, parts, beforeSwitch, takeUp, restore);
      tplStage = null; // settled by the change (kept, or put back and removed)
    }
    if (!result.ok) return result;

    const skipped = plan.pieces
      .filter((p) => p.status === "unavailable")
      .map((p) => ({ kind: p.kind, name: p.name, note: p.note ?? "This piece isn't available." }));
    return {
      ok: true,
      id: entry.id,
      installed: {
        skin: lookName,
        addons: addons.map((a) => a.entry.name),
        features: featurePieces.map((p) => p.name),
      },
      skipped,
      restarting: result.restarting,
      skinActivated: !!activateLook && !result.restarting,
      catalog: await list(),
    };
  } catch (e: any) {
    console.warn(`bwos: catalog: template "${typeof id === "string" ? id : "?"}" stopped: ${skin.sanitizeLogText(String(e?.message ?? e))}`);
    if (e instanceof PlainRefusal) return { ok: false, status: 409, error: `${name} wasn't installed. ${e.message}` };
    return { ok: false, status: 500, error: `${name} wasn't installed because the change couldn't be prepared safely. Nothing on your OS was changed.` };
  } finally {
    removeStage(tplStage);
    release?.();
    if (skinLock) skinOpsInFlight.delete(skinLock);
    addonOpRunning = false;
  }
}

/** A template without add-ons (the caller holds the change lock): its look and switches switched in from `stage`
 *  (<stage>/.catalog-data) as one journaled, crash-safe change (no restart, no change to the OS's code), then taken up
 *  by the running server; put back if it can't take them up. A server that stops part-way puts it back as it starts. */
function changeTemplateData(label: { id: string; name: string }, stage: string, parts: DataPart[], beforeSwitch: () => void, takeUp: () => void, restore: () => void): AddonChangeResult {
  const root = repoRoot();
  try {
    beforeSwitch();
    const txn = prepareTxn(DATA, {
      action: "install",
      addon: label,
      root,
      stage,
      oldPid: process.pid,
      health: { url: null, unit: null, deadlineMs: HEALTH_DEADLINE_MS, settleMs: 0 },
      expect: { present: [], absent: [] },
      items: dataItems(stage, parts),
    });
    applyTxn(DATA, root, txn);
    try {
      takeUp();
    } catch (e: any) {
      rollbackTxn(DATA, root, txn);
      try { restore(); } catch {}
      console.warn(`bwos: catalog: template "${label.id}" put back: ${skin.sanitizeLogText(String(e?.message ?? e))}`);
      const message = `${label.name} was undone because your OS couldn't take it up right after the switch. Everything was put back the way it was.`;
      writeLast(DATA, { state: "rolled_back", action: "install", addon: label, at: new Date().toISOString(), message });
      return { ok: false, status: 422, error: message };
    }
    commitTxn(DATA, root, txn);
    writeLast(DATA, { state: "ok", action: "install", addon: label, at: new Date().toISOString(), message: `${label.name} is installed.` });
    return { ok: true, restarting: false };
  } catch (e: any) {
    console.warn(`bwos: catalog: template "${label.id}" stopped: ${skin.sanitizeLogText(String(e?.message ?? e))}`);
    const message = e instanceof PlainRefusal
      ? `${label.name} wasn't installed. ${e.message}`
      : `${label.name} wasn't installed because the change couldn't be made safely. Everything on your OS was left or put back the way it was.`;
    try { writeLast(DATA, { state: "refused", action: "install", addon: label, at: new Date().toISOString(), message }); } catch {}
    return { ok: false, status: e instanceof PlainRefusal ? 409 : 500, error: message };
  } finally {
    removeStage(stage);
  }
}

/** Clear in-memory catalog cache (used in tests). */
export function clearCache(): void {
  memoryCache = null;
}
