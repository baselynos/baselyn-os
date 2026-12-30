import { appendUpload } from "../upload-append.ts";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statfsSync, statSync, utimesSync, writeFileSync, writeSync } from "node:fs";
import { basename, join } from "node:path";
import { CHUNK } from "./files.ts";
import { lastProjectUpload, onFilmPage } from "./project-upload-offer.ts";
import { PROJECT_FILE_MAX, projectUploadName } from "./project-upload-rules.ts";
import type { Placement } from "./project-write.ts";
import { fail, lookup, readJson, words, writePrivate } from "./shared.ts";
import type { Methods } from "./protocol/messages.ts";
import type { Roll } from "../../src/lib/ideas.ts";

export const transferId = () => randomBytes(16).toString("hex");
const ID = /^[a-f0-9]{32}$/;
const PURPOSES = new Set(["talk", "text", "hear", "voice", "finance", "inbox", "project"]);
type Purpose = Methods["upload.begin"]["p"]["for"];
export type ProjectPlacement = Placement & { target: string };
/** Where a take filmed for a video is going (take.ts): the video, its roll, and the file under the content root. */
export type TakePlace = { video: string; roll: Roll; rel: string };
type Upload = { owner: string; use: Purpose; inboxPlacing?: true; takeAt?: TakePlace; name: string; mime: string; size: number; done: boolean; next?: number; written?: number; lastSize?: number; placement?: ProjectPlacement; projectOffer?: string };
type Progress = { next: number; bytes: number };
export const noDiskSpace = "There isn't enough space on your OS for this file.";
export function checkDiskSpace(dir: string, size: number) {
  const { bavail, bsize } = statfsSync(dir, { bigint: true });
  if (BigInt(size) > bavail * bsize) fail("too-big", noDiskSpace);
}

/** How long an upload lasts after it was last used (a part sent, finished, or read): a money export an hour, since it
 *  waits only for the preview and Import a moment later; a voice typing clip an hour too (it's heard right away, and one
 *  the phone gave up on is a recording nobody asks for again); anything else a day. A sweep at start and every hour
 *  (`sweep`, the "phone-uploads" loop, which runs with the Phones switch on or off) clears every phone's, and an expired
 *  one is refused when it's used. */
export const uploadLife = (use: Purpose) => use === "finance" || use === "hear" ? 60 * 60_000 : 86_400_000;

/** `retained`: a phone's uploads its send journal still names; `held`: the same for an upload whose record is damaged,
 *  so its phone isn't known. */
export function makeUploads(dir: string, retained: (owner: string) => Set<string>, ceiling: number | null, held: (id: string) => boolean = () => false) {
  const root = join(dir, "uploads"), progress = new Map<string, Progress>();
  const folder = (id: string) => join(root, id);
  const meta = (id: string) => join(folder(id), "upload.json");
  const piece = (id: string, index: number) => join(folder(id), String(index));
  const output = (id: string, row: Upload) => join(folder(id), "upload-" + row.name);
  const partial = (id: string) => join(folder(id), "partial");
  const remove = (id: string) => { rmSync(folder(id), { recursive: true, force: true }); progress.delete(id); };
  /** Past its life and not held by a talk message that's still being sent. */
  function expired(id: string, row: Upload) {
    const used = statSync(meta(id), { throwIfNoEntry: false })?.mtimeMs;
    if (used === undefined || Date.now() - used <= uploadLife(row.use)) return false;
    return !(row.use === "talk" && retained(row.owner).has(id));
  }

  /** An upload's record: null when there's none, "damaged" when it can't be read or isn't an upload's. */
  function record(id: string): Upload | null | "damaged" {
    let row: unknown;
    try { row = readJson<unknown>(meta(id), null); } catch { return "damaged"; }
    if (row === null) return null;
    const r = row as Partial<Upload>;
    return r && typeof r === "object" && !Array.isArray(r) && typeof r.owner === "string" && PURPOSES.has(r.use as string)
      && typeof r.name === "string" && typeof r.size === "number" && typeof r.done === "boolean" ? r as Upload : "damaged";
  }
  function get(owner: string, id: string) {
    if (typeof id !== "string" || !ID.test(id)) fail("not-found", "Start the upload again.");
    const found = record(id);
    const row = lookup(found === "damaged" ? null : found, "Start the upload again.");
    if (row.owner !== owner) fail("not-found", "Start the upload again on this phone.");
    if (expired(id, row)) {
      remove(id);
      fail("not-found", "Start the upload again.");
    }
    return row;
  }
  function offset(id: string) {
    const cached = progress.get(id);
    if (cached) return cached;
    const files = readdirSync(folder(id)).filter((file) => /^(0|[1-9]\d*)$/.test(file)).map(Number).sort((a, b) => a - b);
    if (files.some((seq, index) => seq !== index)) fail("failed", "This upload has a missing part.");
    const state = { next: files.length, bytes: files.reduce((size, seq) => size + statSync(piece(id, seq)).size, 0) };
    progress.set(id, state);
    return state;
  }
  function clearChunks(id: string) {
    for (const name of readdirSync(folder(id))) if (/^(0|[1-9]\d*)(\.tmp)?$/.test(name)) rmSync(join(folder(id), name), { force: true });
    progress.delete(id);
  }
  function finish(owner: string, id: string) {
    const row = get(owner, id);
    if (row.written !== undefined) {
      if (row.done) return { next: row.next!, done: true };
      if (row.written !== row.size) fail("failed", "Finish sending the file first.");
      const abs = output(id, row);
      if (existsSync(partial(id))) renameSync(partial(id), abs);
      if (!existsSync(abs)) fail("not-found", "Start the upload again.");
      writePrivate(meta(id), { ...row, done: true });
      return { next: row.next!, done: true };
    }
    if (row.done) {
      const next = row.next ?? offset(id).next;
      if (row.next === undefined) writePrivate(meta(id), { ...row, next });
      clearChunks(id);
      return { next, done: true };
    }
    const state = offset(id);
    if (state.bytes !== row.size) fail("failed", "Finish sending the file first.");
    const abs = output(id, row), temporary = abs + ".tmp";
    const fd = openSync(temporary, "w", 0o600);
    try {
      for (let seq = 0; seq < state.next; seq++) {
        const bytes = readFileSync(piece(id, seq));
        let pos = 0;
        while (pos < bytes.length) pos += writeSync(fd, bytes, pos);
      }
      fsyncSync(fd);
    } finally { closeSync(fd); }
    renameSync(temporary, abs);
    writePrivate(meta(id), { ...row, done: true, next: state.next });
    clearChunks(id);
    return { next: state.next, done: true };
  }
  function append(id: string, row: Upload & { written: number }, seq: number, bytes: Buffer) {
    const next = row.next!;
    const duplicate = seq === next - 1 && bytes.length === row.lastSize;
    if (!duplicate && (seq !== next || row.written + bytes.length > row.size)) fail("failed", "Resume from the last saved file part.");
    const fd = openSync(partial(id), "r+");
    try {
      const result = appendUpload(fd, row.written, bytes, duplicate);
      if (result === "repeat") return next;
      if (result === "changed") fail("failed", "This file changed. Start the upload again.");
    } finally { closeSync(fd); }
    writePrivate(meta(id), { ...row, next: next + 1, written: row.written + bytes.length, lastSize: bytes.length });
    return next + 1;
  }
  return {
    discard(owner: string, id: string, use: "voice" | "text" | "hear" | "finance" | "inbox" | "project") {
      const row = get(owner, id);
      if (row.use !== use) return;
      rmSync(folder(id), { recursive: true, force: true });
      progress.delete(id);
    },
    begin(owner: string, p: Methods["upload.begin"]["p"]) {
      if (!PURPOSES.has(p.for)) fail("failed", "Choose what this upload is for.");
      if (!Number.isSafeInteger(p.size) || p.size < 0) fail("failed", "Check the file size and try again.");
      if (ceiling !== null && p.size > ceiling) fail("too-big", "This file is larger than the upload limit set on your OS.");
      if (p.for === "project" && p.size > PROJECT_FILE_MAX) fail("too-big", "Project files can be up to 2 GB each.");
      const name = p.for === "project" ? projectUploadName(p.name) : basename(words(p.name, 255, "Use a shorter file name.").replace(/[\\/\r\n\t]/g, "-").replace(/\p{Bidi_Control}/gu, ""));
      if (!name || Buffer.byteLength(name) > 255) fail("failed", "Use a shorter file name.");
      const projectOffer = p.for === "project" ? lastProjectUpload(owner) : undefined;
      if (p.for === "project" && !projectOffer && !onFilmPage(owner)) fail("failed", "Pull down to refresh this page, then send the file again.");
      const mime = typeof p.mime === "string" && p.mime.length <= 120 && !/[\p{Cc}\p{Cf}]/u.test(p.mime) && p.mime.trim() || "application/octet-stream";
      const bound = retained(owner);
      if (existsSync(root)) for (const id of readdirSync(root)) {
        if (!ID.test(id)) continue;
        const row = record(id);
        if (!row || row === "damaged" || row.owner !== owner) continue; // a damaged one is the sweep's
        if (row.use === "talk" && bound.has(id)) {
          if (row.done) finish(owner, id); // Also cleans chunks left by a restart or an older OS build.
          continue;
        }
        if (expired(id, row)) remove(id);
        else if (row.done && row.written === undefined) finish(owner, id);
      }
      mkdirSync(root, { recursive: true, mode: 0o700 });
      checkDiskSpace(root, p.size);
      const transfer = transferId();
      mkdirSync(folder(transfer), { mode: 0o700 });
      try {
        writeFileSync(partial(transfer), "", { mode: 0o600, flag: "wx" });
        writePrivate(meta(transfer), { owner, use: p.for, name, mime, size: p.size, done: false, next: 0, written: 0,
          ...(projectOffer && { projectOffer }) } satisfies Upload);
      } catch (error) { rmSync(folder(transfer), { recursive: true, force: true }); throw error; }
      return { transfer };
    },
    owns(id: string) { return typeof id === "string" && ID.test(id) && existsSync(meta(id)); },
    chunk(owner: string, id: string, seq: number, bytes: Buffer) {
      const row = get(owner, id);
      if (row.done) fail("failed", "This upload is already finished.");
      if (!Number.isSafeInteger(seq) || seq < 0 || bytes.length < 1 || bytes.length > CHUNK) fail("failed", "Send this file part again.");
      if (row.written !== undefined) return append(id, { ...row, written: row.written }, seq, bytes);
      const state = offset(id);
      if (seq < state.next) {
        if (readFileSync(piece(id, seq)).equals(bytes)) return state.next;
        fail("failed", "This file changed. Start the upload again.");
      }
      if (seq !== state.next || state.bytes + bytes.length > row.size) fail("failed", "Resume from the last saved file part.");
      const path = piece(id, seq), temporary = path + ".tmp";
      mkdirSync(folder(id), { recursive: true, mode: 0o700 });
      writeFileSync(temporary, bytes, { mode: 0o600, flush: true });
      renameSync(temporary, path);
      state.next++;
      state.bytes += bytes.length;
      // A part taken is use (the newer path writes its record with each part): an upload still arriving never expires.
      try { const now = new Date(); utimesSync(meta(id), now, now); } catch { /* the part is kept all the same */ }
      return state.next;
    },
    offset(owner: string, id: string) {
      const row = get(owner, id);
      return { next: row.next ?? offset(id).next, done: row.done };
    },
    finish,
    /** Asked by the Inbox for a transfer it has no receipt for. "missing": this phone's own finished, current upload
     *  whose bytes are gone before any placement began, so the phone may send that one file again. "unsure": it can't be
     *  told apart from one already put in (placing it removes its record, and a receipt lasts six hours; a record that is
     *  damaged, past its life, or marked as being put in). null: anything else (another phone's, unfinished, another
     *  use, a bad id), which `file` turns away as before. */
    inboxCheck(owner: string, id: string): "missing" | "unsure" | null {
      if (typeof id !== "string" || !ID.test(id)) return null;
      const row = record(id);
      if (!row || row === "damaged") return "unsure";
      if (row.owner !== owner || row.use !== "inbox" || !row.done) return null;
      if (row.inboxPlacing || expired(id, row)) return "unsure";
      return lstatSync(output(id, row), { throwIfNoEntry: false }) ? null : "missing";
    },
    /** The app sends every page's files up as "project". One pressed into a clip to film (take.ts) that goes to the Inbox
     *  is put away as the Inbox's are: its receipts are what make a repeat safe. Not one already going somewhere. */
    asTake(owner: string, id: string) {
      const row = ID.test(id) ? record(id) : null;
      if (row && row !== "damaged" && row.owner === owner && row.use === "project" && row.done && !row.placement)
        writePrivate(meta(id), { ...row, use: "inbox", projectOffer: undefined, takeAt: undefined });
    },
    /** What this phone's finished upload is for now; null when it has none by that id. */
    useOf(owner: string, id: string): Purpose | null {
      const row = ID.test(id) ? record(id) : null;
      return row && row !== "damaged" && row.owner === owner && row.done ? row.use : null;
    },
    /** Where a take is going in a video's folder, written down right before it shows there: when the OS stops in between,
     *  the next try finds that file and finishes it instead of putting in a second one. */
    takePlace(owner: string, id: string, at?: TakePlace) {
      const row = get(owner, id);
      if (row.use !== "project" || !row.done || row.placement) fail("failed", "Finish the upload before using this file.");
      if (at) writePrivate(meta(id), { ...row, takeAt: at } satisfies Upload);
      return at ?? row.takeAt ?? null;
    },
    /** Marks an Inbox upload as being put in, before the Inbox shows its copy: if its folder then outlives the receipt
     *  (it couldn't be removed, or the OS stopped in between), the bytes left behind are never put in a second time.
     *  False when it isn't a finished Inbox upload, or was marked already. */
    markInboxPlacing(owner: string, id: string) {
      const row = get(owner, id);
      if (row.use !== "inbox" || !row.done || row.inboxPlacing) return false;
      writePrivate(meta(id), { ...row, inboxPlacing: true } satisfies Upload);
      return true;
    },
    /** Marked as being put in, and nothing says how that ended. */
    inboxPlacing(owner: string, id: string) { return get(owner, id).inboxPlacing === true; },
    clearInboxPlacing(owner: string, id: string) {
      const row = get(owner, id);
      if (row.use !== "inbox" || !row.inboxPlacing) return;
      delete row.inboxPlacing;
      writePrivate(meta(id), row);
    },
    file(owner: string, id: string, use: Purpose) {
      const row = get(owner, id);
      if (row.use !== use || !row.done) fail("failed", "Finish the upload before using this file.");
      // Reading it is use: a money export previewed now still commits within the hour.
      try { const now = new Date(); utimesSync(meta(id), now, now); } catch { /* it still opens */ }
      return { abs: output(id, row), name: row.name, mime: row.mime, size: row.size, projectOffer: row.projectOffer };
    },
    projectPlacement(owner: string, id: string, placement?: ProjectPlacement) {
      const row = get(owner, id);
      if (row.use !== "project" || !row.done) fail("failed", "Finish the project upload before adding it.");
      if (placement) {
        writePrivate(meta(id), { ...row, placement });
        if (placement.done) {
          // Keep the receipt for retries without keeping a second copy of the file.
          try { rmSync(output(id, row), { force: true }); } catch { /* the upload sweep will clear it */ }
        }
      }
      return placement ?? row.placement;
    },
    /** Remove every phone's expired uploads, and a folder whose record is missing or damaged a day after the folder was
     *  last touched, unless a send journal still names it. One folder's trouble never stops the others. */
    sweep() {
      if (!existsSync(root)) return 0;
      let removed = 0;
      for (const id of readdirSync(root)) {
        if (!ID.test(id)) continue;
        try {
          const row = record(id);
          const gone = row && row !== "damaged" ? expired(id, row)
            : Date.now() - statSync(folder(id)).mtimeMs > 86_400_000 && !held(id);
          if (gone) { remove(id); removed++; }
        } catch { /* can't be looked at now: the next pass looks again */ }
      }
      return removed;
    },
  };
}
export type LineUploads = ReturnType<typeof makeUploads>;
