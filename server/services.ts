// Services: the self-hosted app directory (config `sites`, a file of this host's own) plus a live reachability check.
// Probes run from this host (on a home server: on the LAN, resolving the house's own names through its DNS).
// Only catalog URLs are ever probed; nothing from the request is fetched.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { join } from "node:path";
import { config, DATA } from "./config.ts";
import { ContentError } from "./content-files.ts";

type Service = { name: string; desc?: string; url?: string; public?: string; alt?: string; probe?: string; tags?: string[]; hint?: string; addedBy?: string; editedBy?: string };
type Group = { id: string; name: string; host?: string; note?: string; services: Service[] };
export type Check = { up: boolean; code: number | null; ms: number; error?: string };

// config `sites`: this host's own directory file (the owner's is sites/bruce.json on his branch). Without it the directory
// starts empty, and the sites agents add (below) are all there is.
const base = (): { groups: Group[] } => (config.sites ? JSON.parse(readFileSync(config.sites, "utf8")) : { groups: [] });

// ── What agents added (data/sites.json) ──
// Agents add sites and edit entries through /os/api/agent/sites without a code change. Their changes live in this
// overlay, on top of the repo's catalog, in the order they were made: new groups, new entries, then field edits (the
// edit keeps what it replaced). Nothing is ever removed through it; a site that's gone gets a "retired" tag.
type Overlay = {
  groups: { id: string; name: string; host?: string; note?: string; by: string; at: string }[];
  added: { group: string; service: Service; by: string; at: string }[];
  edits: { group: string; name: string; set: Partial<Service>; was: Partial<Service>; by: string; at: string }[];
};
const OVERLAY = join(DATA, "sites.json");
const readOverlay = (): Overlay => {
  if (!existsSync(OVERLAY)) return { groups: [], added: [], edits: [] };
  const o = JSON.parse(readFileSync(OVERLAY, "utf8"));
  return { groups: o.groups ?? [], added: o.added ?? [], edits: o.edits ?? [] };
};
function writeOverlay(o: Overlay) {
  const tmp = `${OVERLAY}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(o, null, 2) + "\n");
  renameSync(tmp, OVERLAY);
}
const catalog = (): { groups: Group[] } => {
  const groups: Group[] = base().groups.map((g) => ({ ...g, services: [...g.services] }));
  const o = readOverlay();
  for (const g of o.groups) if (!groups.some((x) => x.id === g.id)) groups.push({ id: g.id, name: g.name, host: g.host, note: g.note, services: [] });
  for (const a of o.added) groups.find((g) => g.id === a.group)?.services.push({ ...a.service, addedBy: a.by });
  for (const e of o.edits) {
    const g = groups.find((x) => x.id === e.group), i = g?.services.findIndex((s) => same(s.name, e.name)) ?? -1;
    if (g && i >= 0) g.services[i] = { ...g.services[i], ...e.set, editedBy: e.by };
  }
  return { groups };
};
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

const bad = (msg: string, code = 400) => new ContentError(code, msg);
const line = (v: unknown, max: number, what: string) => {
  if (typeof v !== "string") throw bad(`${what} must be text`);
  const t = v.trim();
  if (!t || t.length > max || /[\u0000-\u001f]/.test(t)) throw bad(`${what}: one line, ${max} characters at most`);
  return t;
};
// Only plain web addresses: http(s), no user:password, no query string or #fragment (that's where tokens hide).
function address(v: unknown, what: string) {
  const t = line(v, 300, what);
  let u: URL;
  try { u = new URL(t); } catch { throw bad(`${what} isn't a web address`); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw bad(`${what} must be http:// or https://`);
  if (u.username || u.password) throw bad(`${what} can't carry a username or password`);
  if (u.search || u.hash || t.includes("?") || t.includes("#")) throw bad(`${what} can't have a ?query or #fragment (tokens and secrets never go in the directory)`);
  return t.replace(/\/$/, "");
}
const FIELDS = ["desc", "url", "public", "alt", "tags", "hint"] as const;
function fields(input: any, partial: boolean): Partial<Service> {
  const out: Partial<Service> = {};
  if (input.desc !== undefined) out.desc = line(input.desc, 120, "desc");
  for (const k of ["url", "public", "alt"] as const) if (input[k] !== undefined) out[k] = address(input[k], k);
  if (input.hint !== undefined) out.hint = line(input.hint, 200, "hint");
  if (input.tags !== undefined) {
    if (!Array.isArray(input.tags) || input.tags.length > 4) throw bad("tags: a list of up to 4");
    out.tags = input.tags.map((t: unknown) => { const x = line(t, 24, "a tag").toLowerCase(); if (!/^[a-z0-9 -]+$/.test(x)) throw bad("tags: letters, digits, spaces and dashes"); return x; });
  }
  if (!partial && !out.url && !out.public) throw bad("give the site a url (on the home network) or a public address");
  return out;
}
const addresses = (s: Service) => [s.url, s.public, s.alt].filter(Boolean).map((x) => x!.replace(/\/$/, "").toLowerCase());

/** An agent adds a site to a group (or to a new group it names with `newGroup`). Never replaces one. */
export function addSite(input: any, by: string) {
  input = input && typeof input === "object" ? input : {};
  const name = line(input.name, 60, "name");
  const service: Service = { name, ...fields(input, false) };
  const o = readOverlay(), groups = catalog().groups;
  let group = typeof input.group === "string" ? input.group.trim() : "";
  if (input.newGroup && typeof input.newGroup === "object") {
    const id = line(input.newGroup.id, 30, "newGroup.id").toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{1,29}$/.test(id)) throw bad("newGroup.id: lowercase letters, digits and dashes");
    if (groups.some((g) => g.id === id)) throw bad(`there's already a group "${id}" — add to it with group: "${id}"`, 409);
    const g = { id, name: line(input.newGroup.name, 60, "newGroup.name"), by, at: new Date().toISOString(),
      ...(input.newGroup.host !== undefined ? { host: line(input.newGroup.host, 80, "newGroup.host") } : {}),
      ...(input.newGroup.note !== undefined ? { note: line(input.newGroup.note, 160, "newGroup.note") } : {}) };
    o.groups.push(g);
    groups.push({ id, name: g.name, services: [] });
    group = id;
  }
  const g = groups.find((x) => x.id === group);
  if (!g) throw bad(`no group "${group}" — pick one of ${groups.map((x) => x.id).join(", ")}, or name a newGroup`, 404);
  if (g.services.some((s) => same(s.name, name))) throw bad(`"${name}" is already in ${g.name} — change it with an edit instead`, 409);
  const mine = addresses(service);
  for (const x of groups) for (const s of x.services) if (addresses(s).some((a) => mine.includes(a))) throw bad(`that address is already listed as "${s.name}" in ${x.name}`, 409);
  o.added.push({ group: g.id, service, by, at: new Date().toISOString() });
  writeOverlay(o);
  cache = null;
  return { group: g.id, service: { ...service, addedBy: by } };
}

/** An agent changes fields of an existing entry (desc, url, public, alt, tags, hint). The name stays; nothing is cleared. */
export function editSite(input: any, by: string) {
  input = input && typeof input === "object" ? input : {};
  const group = line(input.group, 30, "group"), name = line(input.name, 60, "name");
  const set = fields(input.set && typeof input.set === "object" ? input.set : {}, true);
  if (!Object.keys(set).length) throw bad(`nothing to change — set one of ${FIELDS.join(", ")}`);
  const g = catalog().groups.find((x) => x.id === group);
  const cur = g?.services.find((s) => same(s.name, name));
  if (!g || !cur) throw bad(`no "${name}" in group "${group}"`, 404);
  const was: Partial<Service> = {};
  for (const k of Object.keys(set) as (keyof Service)[]) (was as any)[k] = cur[k] ?? null;
  const o = readOverlay();
  o.edits.push({ group: g.id, name: cur.name, set, was, by, at: new Date().toISOString() });
  writeOverlay(o);
  cache = null;
  return { group: g.id, service: { ...cur, ...set, editedBy: by }, was };
}

/** The directory as agents see it: groups and entries, no live status. */
export const agentList = () => catalog().groups.map((g) => ({ id: g.id, name: g.name, host: g.host, note: g.note, services: g.services }));

const TTL = 60_000;
let cache: { at: number; checks: Record<string, Check> } | null = null;
let inflight: Promise<Record<string, Check>> | null = null;

// Any HTTP answer (200, 302, 401, a Cloudflare 403…) means the service is there; only no answer is "down".
// Internal consoles use self-signed certs, so this reachability probe doesn't verify TLS; it sends nothing but a GET.
function probe(url: string): Promise<Check> {
  const started = Date.now();
  return new Promise((done) => {
    let settled = false;
    const finish = (c: Omit<Check, "ms">) => { if (!settled) { settled = true; done({ ...c, ms: Date.now() - started }); } };
    try {
      const u = new URL(url);
      const mod = u.protocol === "https:" ? https : http;
      const req = mod.request(u, { method: "GET", timeout: 5000, rejectUnauthorized: false, headers: { "user-agent": "BaselynOS-services-check" } }, (res) => {
        finish({ up: true, code: res.statusCode ?? null });
        res.destroy();
      });
      req.on("timeout", () => { req.destroy(); finish({ up: false, code: null, error: "timed out" }); });
      req.on("error", (e: any) => finish({ up: false, code: null, error: e.code ?? e.message }));
      req.end();
    } catch (e: any) {
      finish({ up: false, code: null, error: e.message });
    }
  });
}

const targets = (groups: Group[]) => {
  const out = new Set<string>();
  for (const g of groups) for (const s of g.services) {
    const lan = s.probe ?? s.url;
    if (lan && /^https?:\/\//.test(lan)) out.add(lan);
    if (s.public) out.add(s.public);
  }
  return [...out];
};

async function checkAll(groups: Group[]) {
  const list = targets(groups);
  const checks: Record<string, Check> = {};
  let i = 0;
  const worker = async () => { while (i < list.length) { const u = list[i++]; checks[u] = await probe(u); } };
  await Promise.all(Array.from({ length: 8 }, worker));
  return checks;
}

export async function list(fresh = false) {
  const { groups } = catalog();
  if (fresh || !cache || Date.now() - cache.at > TTL) {
    inflight ??= checkAll(groups).then((checks) => { cache = { at: Date.now(), checks }; return checks; }).finally(() => { inflight = null; });
    await inflight;
  }
  return shown(groups);
}
/** The directory with each address's last check as this OS already has it, however old, for a caller that must not
 *  send a request anywhere (the phone's pages). `checkedAt` is "" and every check null before the OS's first check. */
export const saved = () => shown(catalog().groups);
function shown(groups: Group[]) {
  const checks = cache?.checks ?? {};
  return {
    checkedAt: cache ? new Date(cache.at).toISOString() : "",
    vps: !!config.vps, // Public · HTTPS shows the Edge VPS's traffic (server/vps-traffic.ts)
    groups: groups.map((g) => ({
      ...g,
      services: g.services.map((s) => ({
        ...s,
        lan: s.url ? checks[s.probe ?? s.url] ?? null : null,
        web: s.public ? checks[s.public] ?? null : null,
      })),
    })),
  };
}
