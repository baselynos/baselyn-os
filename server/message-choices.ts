// The owner chooses a local id. Only the server looks up what that id may share.
// The connect code and grant bookkeeping stay separate from the card shown by either OS.
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { sep } from "node:path";
import type { Choice, MessageShare } from "../src/lib/messages.ts";
import { makeConnectCode, parseConnectCode } from "../src/lib/connected-projects.ts";
import { isLocalHostname, plainLine } from "../src/lib/project-collab.ts";
import { openChecked } from "./app-line/fence.ts";
import { blocked } from "./blocked.ts";
import { localCatalog } from "./catalog.ts";
import { config } from "./config.ts";
import { addConnection } from "./connected-projects.ts";
import { ContentError } from "./content-files.ts";
import * as features from "./features.ts";
import { assertWorkspacePathPublic } from "./files.ts";
import * as music from "./music.ts";
import { makeMessageKey, publicOrigin, revokeMessageKey } from "./project-collab.ts";
import * as projects from "./projects.ts";
import { blockedPublicIp, LOCAL_HOST_RE, remoteOrigin } from "./remote-fence.ts";

type Grant = { project: string; keyId: string };
type Prepared = { share: MessageShare; code?: string; grant?: Grant; bytes?: Buffer };
const unavailable = () => new ContentError(409, "That item isn’t available to share. Choose another one.");
const badAddress = () => new ContentError(400, "This project needs a public HTTPS address for sharing.");
const projectsOn = () => features.on("messages") && features.on("projects");
const songOn = (folder: boolean) => features.on("messages") && features.on("music") && features.on(folder ? "files" : "library");
const titleOf = (s: string) => plainLine(s).slice(0, 180).trim();
const detailOf = (...parts: string[]) => plainLine(parts.filter(Boolean).join(" · ")).slice(0, 1000).trim();

function publicHost(origin: unknown) {
  let url: URL;
  try { url = remoteOrigin(origin); } catch { throw badAddress(); }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (url.protocol !== "https:" || url.origin !== origin || LOCAL_HOST_RE.test(host) || isLocalHostname(host)
    || (isIP(host) ? blockedPublicIp(host) : !host.includes("."))) throw badAddress();
  return host;
}

async function resolvesPublicly(origin: string) {
  const addresses = await lookup(publicHost(origin), { all: true }).catch(() => []);
  return addresses.length > 0 && addresses.every(({ address }) => !blockedPublicIp(address));
}

async function recommendPlugin(name: unknown, link: unknown): Promise<Prepared> {
  const title = typeof name === "string" ? plainLine(name) : "";
  if (!title || title.length > 180) throw new ContentError(400, "Give the plugin a name up to 180 characters.");
  const raw = typeof link === "string" ? link.trim() : "";
  const url = URL.parse(raw);
  if (!url || !/^https:\/\//i.test(raw) || /[\s\\?#@]/.test(raw) || raw.length > 2048 || url.href.length > 2048
    || !await resolvesPublicly(url.origin).catch(() => false))
    throw new ContentError(400, "Use a public HTTPS link to the plugin without sign-in details, a query or a fragment.");
  if (!features.on("messages")) throw unavailable();
  return { share: { kind: "plugin", title, detail: url.host, url: url.href } };
}

function projectChoice(p: projects.Project) {
  return { kind: "project" as const, id: projects.projectRef(p.path), projectId: p.id, title: titleOf(p.name),
    detail: "Project tasks, links, decisions, comments, checks and shared files" };
}

function songChoice(t: music.Track, list: string) {
  return { kind: "song" as const, id: list + ":" + t.id, title: titleOf(t.title || t.videoTitle || "Song"),
    detail: detailOf(t.artist, t.album, "MP3") };
}

async function catalogChoices() {
  const { skins, addons } = await localCatalog();
  return [...skins.map((entry) => ({ kind: "skin" as const, entry })), ...addons.map((entry) => ({ kind: "addon" as const, entry }))]
    .map(({ kind, entry }) => {
      const { name, id, author, version, description, inCatalog } = entry;
      const item: Choice = { kind, id, title: titleOf(name), detail: detailOf(description, author, version,
        inCatalog ? "Find it in the OS Catalog" : "Installed locally") };
      return { item, url: entry.catalogUrl };
    });
}

export async function choices(): Promise<{ items: Choice[] }> {
  if (!features.on("messages")) throw unavailable();
  const items: Choice[] = [];
  try { for (const { item } of await catalogChoices()) items.push(item); }
  catch { /* An unreadable local catalog needn't hide songs or projects. */ }
  if (!features.on("messages")) throw unavailable();
  if (projectsOn()) for (const p of projects.list()) items.push(projectChoice(p));
  if (features.on("music")) for (const t of music.allTracks()) {
    if (songOn(t.inFolder) && t.state === "done" && t.file && /\.mp3$/i.test(t.file)) items.push(songChoice(t, t.list));
  }
  return { items };
}

async function prepareSong(id: string): Promise<Prepared> {
  const [list, track] = id.split(":");
  if (!features.on("music") || !list || !track || id !== list + ":" + track) throw unavailable();
  try {
    const l = music.get(list), t = l.tracks.find((row) => row.id === track);
    if (!songOn(!!l.source) || !t?.file || !/\.mp3$/i.test(t.file)) throw unavailable();
    const { title, detail } = songChoice(t, list);
    const { abs, root } = await music.songFile(list, track);
    assertWorkspacePathPublic(abs);
    if (blocked(abs) || !abs.startsWith(root + sep) || !/\.mp3$/i.test(abs)) throw unavailable();
    const { handle, size } = await openChecked(abs);
    try {
      if (!size) throw unavailable();
      if (size > 24 * 1024 ** 2) throw new ContentError(413, "Choose a song up to 24 MB.");
      const bytes = Buffer.alloc(size);
      let offset = 0;
      while (offset < size) {
        const { bytesRead } = await handle.read(bytes, offset, size - offset, offset);
        if (!bytesRead) throw unavailable();
        offset += bytesRead;
      }
      if ((await handle.stat()).size !== size || !songOn(!!l.source)) throw unavailable();
      return { share: { kind: "song", title, detail, size, mime: "audio/mpeg" }, bytes };
    } finally { await handle.close(); }
  } catch (e) {
    if (e instanceof ContentError && e.code === 413) throw e;
    throw unavailable();
  }
}

export async function prepareChoice(input: { kind: string; id: string; role?: string; title?: string; url?: string }, recipient: string): Promise<Prepared> {
  if (!features.on("messages") || !input || typeof input.id !== "string") throw unavailable();
  const { kind, id, role } = input;
  if (kind === "song") return prepareSong(id);
  if (kind === "plugin" && id === "link") return recommendPlugin(input.title, input.url);
  if (kind === "addon" || kind === "skin") {
    const found = (await catalogChoices()).find(({ item }) => item.kind === kind && item.id === id);
    if (!found || !features.on("messages")) throw unavailable();
    const { title, detail } = found.item;
    return { share: { kind, title, detail, ...(found.url && { url: found.url }) } };
  }
  if (kind !== "project" || !projectsOn() || (role !== "viewer" && role !== "collaborator")) throw unavailable();
  const p = projects.list().find((row) => projects.projectRef(row.path) === id);
  if (!p || !recipient?.trim()) throw unavailable();
  const { origin } = publicOrigin(p);
  if (!origin) throw badAddress();
  if (!await resolvesPublicly(origin)) throw badAddress();
  if (!projectsOn() || !projects.boundProject(p.id, p.path) || publicOrigin(p).origin !== origin) throw unavailable();
  const { title, detail } = projectChoice(p);
  if (!title) throw unavailable();
  const { record, key } = makeMessageKey(p, plainLine(recipient).slice(0, 100), role);
  const code = makeConnectCode({ url: origin, key, projectName: title, ownerLabel: config.instance.owner });
  return { share: { kind, title, detail, origin, role, state: "offered" }, code, grant: { project: id, keyId: record.id } };
}

export async function joinProject(code: string, share: MessageShare, stillAllowed: () => boolean): Promise<string> {
  const parsed = typeof code === "string" && code.length <= 4000 && parseConnectCode(code);
  if (!projectsOn() || !parsed || !share || share.kind !== "project" || share.state !== "offered"
    || (share.role !== "viewer" && share.role !== "collaborator") || !share.title
    || parsed.url !== share.origin || parsed.projectName !== share.title || !stillAllowed()) throw unavailable();
  publicHost(parsed.url);
  // The bridge performs public-only DNS resolution on the actual socket and rechecks
  // the displayed project, role and local consent after the host answers, before saving.
  const { connection } = await addConnection({ code }, {
    title: share.title, role: share.role, stillAllowed: () => projectsOn() && stillAllowed(),
  });
  return connection.id;
}

export function revokeProject(grant: Grant): void {
  revokeMessageKey(grant.project, grant.keyId);
}
