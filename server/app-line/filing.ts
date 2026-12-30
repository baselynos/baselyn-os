import { closeSync, existsSync, openSync } from "node:fs";
import { createHash } from "node:crypto";
import { lstat, opendir, readFile, rm } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { blocked } from "../blocked.ts";
import { config, DATA } from "../config.ts";
import * as features from "../features.ts";
import * as library from "../library.ts";
import * as projects from "../projects.ts";
import { every } from "../timers.ts";
import { HANDOFF, openSource } from "./handoff.ts";
import { checkDiskSpace, noDiskSpace } from "./uploads.ts";
import { errorOf, fail, LineFailure, readJson, requireOn, writePrivate } from "./shared.ts";
import type { LineError } from "./protocol/messages.ts";
import { roster } from "./talks.ts";

const libraryDown = "Your Library isn't available right now. The file is still waiting to be saved.";
const uploadMissing = "That upload isn't available to save.";
const shorterName = "Use a shorter file name.";
const badFolder = "Choose a file name and a folder on your OS.";
const badProject = "That project isn't available.";
const missingSource = new Set(["ENOENT", "ENOTDIR", "ELOOP", "EHANDOFF", "ENAMETOOLONG"]);
const part = (name: string) => name && name !== "." && name !== ".." && !/[\\/\p{Cc}]/u.test(name);
const codeOf = (error: unknown) => (error as { code?: string | number } | null)?.code;

class FilingRefusal extends LineFailure {}
function refuse(kind: LineError["kind"], say: string): never {
  throw new FilingRefusal(kind, say);
}

function reportProjectError(error: unknown): never {
  const code = codeOf(error);
  if (code === 404) refuse("not-found", badProject);
  if (code === 503) fail("busy", "Your project folder isn't available right now. Try again.");
  throw error;
}

export function filingErrorOf(error: unknown): LineError & { permanent: boolean } {
  const detail = error instanceof LineFailure || codeOf(error) === "ENOSPC"
    ? errorOf(error)
    : { kind: "busy" as const, say: "Your OS couldn't save the file right now. Try again." };
  return { ...detail, permanent: error instanceof FilingRefusal };
}

type Input = { source?: unknown; name?: unknown; agent?: unknown; project?: unknown; key?: unknown };
type Filed = { path: string; libraryPath: string; size: number };
type Receipt = { fingerprint: string; pending?: library.UploadCandidate; filed?: Filed; staged?: string; size?: number };
const receipts = join(DATA, "app-line", "file-receipts");
const archive = join(receipts, "filed.sqlite");
let ledger: DatabaseSync | undefined;
const active = new Set<string>();

function archivedReceipts() {
  if (ledger) return ledger;
  try { closeSync(openSync(archive, "wx", 0o600)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  const db = new DatabaseSync(archive);
  db.exec("create table if not exists filed (k blob primary key, hash text not null, result text not null) without rowid");
  return ledger = db;
}

// Compact old completed journals into one private database while preserving their retry results.
export async function cleanFiling() {
  const dir = await opendir(receipts).catch(() => null);
  if (!dir) return;
  for await (const entry of dir) {
    if (!features.on("appLine")) break;
    if (!entry.isFile() || !/^[a-f0-9]{64}\.json$/.test(entry.name)) continue;
    const token = entry.name.slice(0, 64), file = join(receipts, entry.name);
    if (active.has(token)) continue;
    active.add(token);
    try {
      const info = await lstat(file);
      const row = JSON.parse(await readFile(file, "utf8")) as Receipt;
      if (row.staged && basename(row.staged) === ".phone-upload-" + token) {
        await rm(row.staged, { force: true });
      }
      const part = row.pending;
      if (part?.mode === "copy" && row.size !== undefined) {
        const saved = await lstat(part.path, { bigint: true }).catch(() => null);
        if (saved?.isFile() && saved.dev.toString() === part.dev && saved.ino.toString() === part.ino && saved.size < BigInt(row.size))
          await rm(part.path, { force: true });
      }
      if (row.filed && Date.now() - info.mtimeMs > 30 * 86_400_000) {
        archivedReceipts().prepare("insert or ignore into filed values (?, ?, ?)").run(Buffer.from(token, "hex"), row.fingerprint, JSON.stringify(row.filed));
        await rm(file, { force: true });
      }
    } catch { /* An offline mount or interrupted cleanup can be checked on the next pass. */ }
    finally { active.delete(token); }
  }
}
if (config.appLine.uploadSpool)
  every("phone-filing", "Phone file cleanup", 60 * 60_000, cleanFiling, { first: 250, on: () => features.on("appLine") });

export async function fileUpload(device: string, input: Input, signal: AbortSignal) {
  requireOn(features.on("files") && features.on("library"), "Your Library is turned off.");
  const { key } = input;
  if (key === undefined) return file(device, input, signal);
  if (typeof key !== "string" || !key || key.length > 160 || /[\p{C}]/u.test(key)) refuse("failed", "Send the file again.");
  const token = createHash("sha256").update(key).digest("hex");
  const path = join(receipts, token + ".json");
  const fingerprint = createHash("sha256").update(JSON.stringify([device, input.source, input.name, input.agent, input.project])).digest("hex");
  const prior = readJson<Receipt | null>(path, null);
  if (prior && prior.fingerprint !== fingerprint) refuse("not-found", uploadMissing);
  if (prior?.filed) return prior.filed;
  if (!prior && existsSync(archive)) {
    const saved = archivedReceipts().prepare("select hash, result from filed where k = ?").get(Buffer.from(token, "hex"));
    if (saved) {
      if (saved.hash !== fingerprint) refuse("not-found", uploadMissing);
      return JSON.parse(String(saved.result)) as Filed;
    }
  }
  if (active.has(token)) fail("busy", "This file is still being saved.");
  active.add(token);
  try {
    return await file(device, input, signal, (size) => {
      let staged = prior?.staged;
      return {
        token, pending: prior?.pending,
        stage: (value) => { staged = value; writePrivate(path, { fingerprint, staged, size }); },
        reserve: (pending) => writePrivate(path, { fingerprint, staged, pending, size }),
        commit: ({ path: libraryPath, abs }) => writePrivate(path, { fingerprint, filed: { path: abs, libraryPath, size } }),
      };
    });
  } finally { active.delete(token); }
}

async function file(device: string, input: Input, signal: AbortSignal, journal?: (size: number) => library.UploadJournal) {
  if (!existsSync(config.library.root)) fail("busy", libraryDown);
  const { source, project, name: rawName } = input;
  if (typeof rawName !== "string" || !rawName.trim() || rawName.length > 255 || rawName.includes("\0")) refuse("failed", shorterName);
  const name = rawName.replace(/\p{Bidi_Control}/gu, "").trim();
  if (Buffer.byteLength(name) > 255) refuse("failed", shorterName);
  const agent = roster().find((profile) => profile.id === input.agent);
  if (!agent) refuse("not-found", "Choose an agent on your OS.");
  let folder = `Inbox/${agent.name}/${library.SENT_DIR}`;
  if (project !== undefined) {
    requireOn(features.on("projects"));
    if (typeof project !== "string" || !projects.ID.test(project)) refuse("not-found", "Choose a project on your OS.");
    try { folder = "~" + projects.get(project).id; }
    catch (error) { reportProjectError(error); }
  }
  if (!part(agent.name) || !part(library.SENT_DIR) || !part(name)) refuse("failed", badFolder);
  const spool = config.appLine.uploadSpool;
  if (!spool || !HANDOFF) fail("off", "Saving phone files to the Library isn't set up.");
  if (typeof source !== "string" || !isAbsolute(source) || source.includes("\0") || blocked(source))
    refuse("not-found", uploadMissing);

  // Opened once, down from the hand-off's own handle (handoff.ts). From here on only that handle is used, never the path.
  const { handle, info } = await openSource(spool, source).catch((error) => {
    if (missingSource.has(String(codeOf(error)))) refuse("not-found", uploadMissing);
    fail("busy", "Your OS couldn't read the upload right now. Try again.");
  });
  try {
    signal.throwIfAborted();
    // The authenticated line supplies the initial owner. Bind the canonical spool path to that device across retries.
    const binding = join(DATA, "app-line", "filing-owners", createHash("sha256").update(source).digest("hex") + ".json");
    const prior = readJson<{ device: string } | null>(binding, null);
    if (prior && prior.device !== device) refuse("not-found", uploadMissing);
    if (!prior) writePrivate(binding, { device });
    const result = await library.fileOwnerUpload(folder, name, handle, info.size, signal, checkDiskSpace, journal?.(info.size));
    return { path: result.abs, libraryPath: result.path, size: info.size };
  } catch (error) {
    if (error instanceof FilingRefusal) throw error;
    if (!existsSync(config.library.root)) fail("busy", libraryDown);
    const code = codeOf(error);
    if (code === "ENOSPC") fail("too-big", noDiskSpace);
    if (code === "ENAMETOOLONG") refuse("failed", shorterName);
    if (code === "EFILECOLLISIONS") refuse("failed", "Too many files have this name. Give it a different name.");
    if (code === 400 || error instanceof library.LibraryPathError) refuse("failed", badFolder);
    reportProjectError(error);
  } finally { await handle.close(); }
}
