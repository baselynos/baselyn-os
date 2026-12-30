// Open in ChatGPT or Claude: someone the owner invites opens ONE shared project in their own ChatGPT
// or Claude, with nothing to install. This file keeps who connected what; what they may read and change is decided in
// server/project-collab.ts (aiGuest, aiProject, aiChange), the sign-in is server/project-ai-oauth.ts, the tools are
// server/project-ai-mcp.ts.
//   • The person is a row in the project's own records, so removing them ends every app they connected, at once: each
//     request looks them up again.
//   • The address they paste (https://<sharing address>/ai/p/<id>) is no secret and opens nothing. The invite code does,
//     once: it is for one person on one project, kept only as a hash, good for a week, and gone when an app has
//     connected with it.
//   • What an app holds afterwards works on that one address only, and never on any other door of this OS.
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { DATA, config } from "./config.ts";
import { ContentError } from "./content-files.ts";
import { log } from "./content.ts";
import * as features from "./features.ts";
import * as collab from "./project-collab.ts";
import type { Project } from "./projects.ts";
import * as shareAddresses from "./share-addresses.ts";
import { AI_CODE_DAYS, AI_CODE_LENGTH, AI_CODE_LETTERS, aiInviteMessage, readAiCode, showAiCode, type AiInvite, type AiPerson, type ProjectAi } from "../src/lib/project-ai.ts";

const bad = (message: string, code = 400) => new ContentError(code, message);
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

// ── The store ─────────────────────────────────────────────
// data/project-ai.json (600): the server is the only writer. No code or token is ever in it, only their hashes.
// `projects`: each project's public id (random, made once). `codes`: the live invite codes, one a person. `links`: the
// apps connected.
type Access = { hash: string; until: number; gen: number };
type Link = {
  id: string; person: string; path: string; resource: string; app: string; client: string; at: number; lastUsedAt: number | null;
  /** The refresh token that's good now, the one before it, and older ones: a token that was replaced and turns up again
   *  means someone else has a copy, and ends the connection. */
  refresh: string; until: number; gen: number; seen: boolean; prev: { hash: string; at: number } | null; spent: string[];
  access: Access[];
};
type Code = { person: string; path: string; hash: string; until: number };
type Store = { v: 1; secret: string; projects: { id: string; path: string }[]; codes: Code[]; links: Link[] };
const FILE = join(DATA, "project-ai.json"), TEMP = join(DATA, ".project-ai-tmp");
/** Private files, never opened by a file route (server/index.ts). */
export const STORE_PATHS = [FILE, TEMP];
export const PROJECT_ID = /^[a-f0-9]{20}$/;
const CODE_MS = AI_CODE_DAYS * 86_400_000, ACCESS_MS = 3_600_000, REFRESH_MS = 90 * 86_400_000;
/** (test runs only: a shorter wait) */
const AGAIN_MS = process.env.NODE_ENV === "test" && Number(process.env.BWOS_AI_AGAIN_MS) > 0 ? Number(process.env.BWOS_AI_AGAIN_MS) : 60_000;
export const ACCESS_SECONDS = ACCESS_MS / 1000;
const LINKS_EACH = 10, SPENT_KEPT = 50, ACCESS_KEPT = 5;

let kept: Store | null = null, onDisk = false;
const cannotRead = () => bad("Open in ChatGPT or Claude can’t be read on this OS right now.", 503);
function store(): Store {
  if (kept) return kept;
  let text: string;
  try { text = readFileSync(FILE, "utf8"); } catch (error: any) {
    if (error?.code !== "ENOENT") throw cannotRead();
    onDisk = false;
    return (kept = { v: 1, secret: randomBytes(32).toString("hex"), projects: [], codes: [], links: [] });
  }
  let s: Store;
  try { s = JSON.parse(text); } catch { throw cannotRead(); }
  if (s?.v !== 1 || !/^[a-f0-9]{64}$/.test(s.secret) || ![s.projects, s.codes, s.links].every(Array.isArray)) throw cannotRead();
  onDisk = true;
  return (kept = s);
}
function save() {
  const s = store(), now = Date.now(), temp = join(TEMP, `${randomBytes(8).toString("hex")}.tmp`);
  s.codes = s.codes.filter((c) => c.until > now);
  s.links = s.links.filter((l) => l.until > now);
  try {
    mkdirSync(TEMP, { recursive: true, mode: 0o700 });
    writeFileSync(temp, JSON.stringify(s) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(temp, FILE);
    onDisk = true;
  } catch {
    try { rmSync(temp, { force: true }); } catch { /* keep the save error */ }
    kept = null; // what's in memory may hold the change that wasn't saved
    throw bad("Couldn’t save this change. Try again.", 500);
  }
}
/** Signs what this OS hands an app and reads back later (a client id, a sign-in page's request). The secret is on the
 *  disk before the first thing signed with it goes out, so it still reads after a restart. */
export function sign(what: string, value: string) {
  const s = store();
  if (!onDisk) save();
  return createHmac("sha256", Buffer.from(s.secret, "hex")).update(`${what}\n${value}`).digest("base64url");
}
export const signed = (what: string, value: string, mac: string) => same(sign(what, value), mac);

// ── A project's address ───────────────────────────────────
function idOf(p: Project): string {
  const s = store(), found = s.projects.find((x) => x.path === p.path);
  if (found) return found.id;
  const id = randomBytes(10).toString("hex");
  s.projects.push({ id, path: p.path });
  save();
  return id;
}
/** The project folder behind a public id, or null. */
export const pathOf = (id: string) => store().projects.find((x) => x.id === id)?.path ?? null;
export const resourceFor = (origin: string, id: string) => `${origin}/ai/p/${id}`;
/** The id in an address this OS handed out, on exactly this origin; null for anything else. */
export function idIn(origin: string, resource: unknown): string | null {
  const id = typeof resource === "string" && resource.startsWith(`${origin}/ai/p/`) ? resource.slice(`${origin}/ai/p/`.length) : "";
  return PROJECT_ID.test(id) ? id : null;
}

// ── People, for the owner ─────────────────────────────────
const iso = (at: number) => new Date(at).toISOString();
function people(p: Project): AiPerson[] {
  const s = store(), now = Date.now();
  return collab.aiPeople(p).map((k) => ({
    id: k.id, name: k.label, role: k.role, createdAt: k.createdAt,
    apps: s.links.filter((l) => l.person === k.id && l.path === p.path && l.until > now)
      .map((l) => ({ app: l.app, at: iso(l.at), lastUsedAt: l.lastUsedAt ? iso(l.lastUsedAt) : null })),
    codeUntil: (() => { const c = s.codes.find((x) => x.person === k.id && x.until > now); return c ? iso(c.until) : null; })(),
  }));
}
/** The address someone pastes into their app: the project's sharing address when it's one the internet can reach. */
function addressOf(p: Project): Pick<ProjectAi, "address" | "why" | "warning"> {
  // the share link is the way in for everyone: off or ended, nobody's AI opens the project either (collab.aiGuest)
  if (!collab.shareLinkOf(p)?.live) return { address: null, warning: null, why: "Turn on the share link first. While it’s off, nobody can open this project, in their AI either." };
  const origin = collab.phoneBuildOrigin(p);
  if (!origin) {
    return { address: null, warning: null, why: shareAddresses.blocked()
      ?? "ChatGPT and Claude have to reach this project over the internet. Add a web address for sharing first, in Settings → Web Addresses for Sharing." };
  }
  const passes = shareAddresses.choices().find((a) => a.origin === origin)?.ai;
  return { address: resourceFor(origin, idOf(p)), why: null, warning: passes ? null
    : passes === false ? "Your sharing address doesn’t let ChatGPT or Claude through yet. Whoever runs its server has to add that. Then check it again in Settings → Web Addresses for Sharing."
      : "Check your sharing address in Settings → Web Addresses for Sharing, to see that ChatGPT and Claude can reach it." };
}
export function overview(p: Project): ProjectAi {
  return { people: people(p), ...addressOf(p), parts: collab.aiParts(p) };
}
function freshCode(p: Project, person: string): AiInvite {
  const at = addressOf(p);
  if (!at.address) throw bad(at.why!, 409);
  const s = store(), code = Array.from({ length: AI_CODE_LENGTH }, () => AI_CODE_LETTERS[randomInt(AI_CODE_LETTERS.length)]).join("");
  s.codes = s.codes.filter((c) => c.person !== person);
  s.codes.push({ person, path: p.path, hash: sha(code), until: Date.now() + CODE_MS });
  save();
  const all = overview(p), row = all.people.find((x) => x.id === person)!;
  return { ...all, person: row, code: showAiCode(code),
    message: aiInviteMessage({ name: row.name, project: p.name, owner: config.instance.owner, role: row.role, address: at.address, code: showAiCode(code) }) };
}
export function invite(p: Project, input: unknown, by: string): AiInvite {
  // (no person is added when there's no address to give them)
  const at = addressOf(p);
  if (!at.address) throw bad(at.why!, 409);
  const v = (input ?? {}) as { name?: unknown; role?: unknown };
  const person = collab.addAiPerson(p, { label: v.name, role: v.role });
  log(by, "projects.ai.invite", p.id, `invited “${person.label}” to open it in their own AI`);
  return freshCode(p, person.id);
}
export function newCode(p: Project, id: string, by: string): AiInvite {
  if (!collab.aiPeople(p).some((k) => k.id === id)) throw bad("They’re not on this project any more.", 404);
  log(by, "projects.ai.code", p.id, "made a new invite code");
  return freshCode(p, id);
}
export function remove(p: Project, id: string, by: string): ProjectAi {
  collab.removeAiPerson(p, id);
  forget(id);
  log(by, "projects.ai.remove", p.id, "took someone’s AI access away");
  return overview(p);
}
/** Everything kept for a person who's gone. */
function forget(person: string) {
  const s = store();
  if (!s.codes.some((c) => c.person === person) && !s.links.some((l) => l.person === person)) return;
  s.codes = s.codes.filter((c) => c.person !== person);
  s.links = s.links.filter((l) => l.person !== person);
  save();
}

// ── Invite codes ──────────────────────────────────────────
export type Invited = { person: string; path: string; hash: string };
/** The live invite a typed code is, for the project at this address only. */
export function invited(id: string, typed: unknown): Invited | null {
  const code = readAiCode(typed), path = pathOf(id);
  if (!code || !path) return null;
  const hash = sha(code), now = Date.now();
  const c = store().codes.find((x) => x.until > now && x.path === path && same(x.hash, hash));
  return c ? { person: c.person, path: c.path, hash: c.hash } : null;
}
export const stillInvited = (i: Invited) => store().codes.some((c) => c.until > Date.now() && c.person === i.person && c.path === i.path && same(c.hash, i.hash));

// ── Connections ───────────────────────────────────────────
export type Tokens = { access: string; refresh: string };
const accessFor = (l: Link): string => {
  const access = `bwaa_${randomBytes(32).toString("base64url")}`;
  l.access = [...l.access.filter((a) => a.until > Date.now()), { hash: sha(access), until: Date.now() + ACCESS_MS, gen: l.gen }].slice(-ACCESS_KEPT);
  return access;
};
/** An app connected with an invite: the code is used up in the same save. "gone": it's no longer good. "away": the
 *  project can't be reached just now, and nothing changed. */
export function connect(i: Invited, o: { resource: string; client: string; app: string }): (Tokens & { link: string }) | collab.AiShut {
  if (!stillInvited(i)) return "gone";
  const guest = collab.aiGuest(i.path, i.person);
  if (typeof guest === "string") return guest;
  const s = store(), now = Date.now(), refresh = `bwar_${randomBytes(32).toString("base64url")}`;
  const link: Link = {
    id: randomBytes(8).toString("hex"), person: i.person, path: i.path, resource: o.resource, app: o.app, client: sha(o.client), at: now, lastUsedAt: null,
    refresh: sha(refresh), until: now + REFRESH_MS, gen: 0, seen: false, prev: null, spent: [], access: [],
  };
  const access = accessFor(link);
  s.codes = s.codes.filter((c) => c.person !== i.person);
  s.links.push(link);
  // the oldest of a person's connections makes room for a new one
  const theirs = s.links.filter((l) => l.person === i.person);
  if (theirs.length > LINKS_EACH) { const out = new Set(theirs.slice(0, theirs.length - LINKS_EACH)); s.links = s.links.filter((l) => !out.has(l)); }
  save();
  log(guest.person.label, "projects.ai.connected", guest.p.id, `connected ${o.app}`);
  try { collab.aiConnected(guest.p, guest.person.label, o.app); } catch { /* the owner's line; the connection stands */ }
  return { access, refresh, link: link.id };
}
/** A refresh token traded for new ones. The next one is worked out from the one presented, so an answer that never
 *  reached the app can be given again: within a minute, or for as long as nothing from it has been used. After that a
 *  replaced token coming back means there are two holders, and the connection ends. Given again, the key that went with
 *  the first answer stops: of two holders, only the one asking now goes on. */
export function renew(token: string, client: string, resource: string | null): Tokens | collab.AiShut {
  if (!/^bwar_[A-Za-z0-9_-]{43}$/.test(token)) return "gone";
  const s = store(), hash = sha(token), now = Date.now();
  const l = s.links.find((x) => same(x.refresh, hash) || (!!x.prev && same(x.prev.hash, hash)) || x.spent.some((old) => same(old, hash)));
  if (!l || l.until <= now || !same(l.client, sha(client)) || (resource !== null && resource !== l.resource)) return "gone";
  const guest = collab.aiGuest(l.path, l.person);
  if (typeof guest === "string") return guest;
  const next = `bwar_${sign("refresh", `${l.id}\n${token}`)}`;
  if (same(l.refresh, hash)) {
    if (l.prev) l.spent = [...l.spent, l.prev.hash].slice(-SPENT_KEPT);
    l.prev = { hash, at: now };
    l.refresh = sha(next);
    l.gen++;
    l.seen = false;
    l.until = now + REFRESH_MS;
  } else if (!l.prev || !same(l.prev.hash, hash) || (l.seen && now - l.prev.at > AGAIN_MS)) {
    s.links = s.links.filter((x) => x !== l);
    save();
    return "gone";
  } else l.access = [];
  const access = accessFor(l);
  save();
  return { access, refresh: next };
}
export type Caller = collab.AiGuest & { link: string; app: string; path: string };
/** Whose request this is: the token, on the very address it was made for, and the person as they are right now. */
export function caller(token: string, resource: string): Caller | collab.AiShut {
  if (!/^bwaa_[A-Za-z0-9_-]{43}$/.test(token)) return "gone";
  const hash = sha(token), now = Date.now();
  let hit: Access | undefined;
  const l = store().links.find((x) => (hit = x.access.find((a) => a.until > now && same(a.hash, hash))) !== undefined);
  if (!l || !hit || l.resource !== resource) return "gone";
  const guest = collab.aiGuest(l.path, l.person);
  if (guest === "gone") { forget(l.person); return "gone"; }
  if (typeof guest === "string") return guest;
  if (hit.gen === l.gen && !l.seen) { l.seen = true; l.lastUsedAt = now; save(); }
  else if (!l.lastUsedAt || now - l.lastUsedAt > 5 * 60_000) { l.lastUsedAt = now; save(); }
  return { ...guest, link: l.id, app: l.app, path: l.path };
}
/** A sign-in code used twice: what it opened is closed again. */
export function drop(link: string) {
  const s = store();
  if (!s.links.some((l) => l.id === link)) return;
  s.links = s.links.filter((l) => l.id !== link);
  save();
}
/** An app that signs itself out. */
export function letGo(token: string) {
  const s = store(), hash = sha(token);
  const l = s.links.find((x) => same(x.refresh, hash) || x.access.some((a) => same(a.hash, hash)));
  if (!l) return;
  s.links = s.links.filter((x) => x !== l);
  save();
}

// ── The owner's routes ────────────────────────────────────
type Kit = {
  on: (method: string, pattern: string, h: (req: IncomingMessage, res: ServerResponse, url: URL, params: string[]) => unknown) => void;
  json: (res: ServerResponse, status: number, data: unknown) => void;
  body: (req: IncomingMessage, max: number) => Promise<unknown>;
};
/** The owner's own sign-in only, as for project keys: an agent or a guest never invites anyone. */
export function registerOwner({ on, json, body }: Kit, ownerOf: (req: IncomingMessage) => string | null) {
  const route = (method: string, suffix: string, run: (p: Project, input: unknown, id: string, by: string) => unknown) =>
    on(method, `/os/api/projects/:project/ai${suffix}`, async (req, res, _url, [project, id]) => {
      const by = ownerOf(req);
      if (by === null) throw bad("Only the owner can manage this project here.", 403);
      const input = method === "POST" ? await body(req, 4_000) : undefined;
      // (switched off while this was on its way in)
      if (!features.on("projectAi")) throw bad(features.FEATURE_OFF, 404);
      const p = collab.projectFor(project);
      collab.sameProject(p, input);
      res.setHeader("cache-control", "no-store");
      json(res, 200, await run(p, input, id, by));
    });
  route("GET", "", (p) => overview(p));
  route("POST", "", (p, input, _id, by) => invite(p, input, by));
  route("POST", "/:id/code", (p, _input, id, by) => newCode(p, id, by));
  route("DELETE", "/:id", (p, _input, id, by) => remove(p, id, by));
}

/** For the tests: read the file again, as after a restart. */
export const forgetForTests = () => { if (process.env.NODE_ENV === "test") kept = null; };
