// Android app updates through the phone line (feature `appUpdate`, method `app.update`; the app's
// docs/ANDROID-UPDATES.md is the contract). The OS only ever offers what the owner put in one folder:
//
//   <OS data>/phone-app/android/
//     latest.json                    { "versionCode": 20, "versionName": "0.1.0", "file": "<name>.apk",
//                                      "sha256": "<64 hex>", "notes": "..." }
//     <name>.apk
//     <name>.apk.sha256              a `sha256sum` line: "<64 hex>  <name>.apk"
//
// Nothing is read through a link or from anywhere else: the folder must be exactly that folder (neither it nor
// `phone-app` a link), and each file is opened by the same checked, no-link open as every phone read (fence.ts), a
// plain file with one name, right in that folder. The APK is offered only when its own bytes, read to the end, are its
// exact size (1 byte to 250 MB) and match both its .sha256 file and latest.json's `sha256`, and the three files are
// still exactly the ones that were read when the offer is made; anything missing, damaged, not agreeing or not newer
// than the phone's build is `{ offer: null }`.
// The bytes then come down as a pull transfer made for the asking phone only, 64 KiB a part, every part read from a
// file that is still exactly the one that was hashed. It ends with that phone's session on this OS (index.ts `boot`
// starts the phone over; the line cancelling the phone or hanging up ends it) and after 30 minutes without a pull. An
// offer or a part still being worked out when its phone boots again, or a session of its ends, is never handed over.
import { createHash, randomBytes } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { openChecked, type Opened } from "./fence.ts";
import { fail, LineFailure } from "./shared.ts";
import type { AppOffer, Methods } from "./protocol/messages.ts";

/** The biggest APK the phone takes (250 MB); the phone keeps the same ceiling. */
export const APP_UPDATE_MOST_BYTES = 250 * 1024 * 1024;
/** Android's own limit for a build number. */
export const MAX_BUILD = 2_147_483_647;
/** Every part but the last is exactly this long; part `seq` starts at `seq * UPDATE_PART`. */
export const UPDATE_PART = 65_536;
/** An offer nobody pulls from goes after this long, even while its phone stays connected. */
export const UPDATE_IDLE_MS = 30 * 60_000;
/** Offers held for the whole OS, and for one phone. */
export const UPDATE_KEPT = 32, UPDATE_PER_PHONE = 2;
/** APKs read at once (each a different file, or the same file changed): a second ask for one being read waits on it. */
export const UPDATE_HASHING = 2;
/** Asks being worked out at once, for the whole OS and for one phone, each counted until its reads really end (an
 *  ask told to try again may still be reading): past these, a new ask is told to try again before anything is read. */
export const UPDATE_CHECKS = 4, UPDATE_CHECKS_PER_PHONE = 2;
/** The line gives `app.update` 5 seconds. One ask, start to finish (the small files too), waits at most this long:
 *  past it, a first read of a big APK on a slow disk goes on, the phone is told to try again, and the next ask has
 *  the answer at once. */
const WAIT_MS = 4_000;
const LATEST_BYTES = 16 * 1024, DIGEST_BYTES = 4 * 1024, CHECKED = 8;

const build = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= MAX_BUILD;
const NAME = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,39}$/;
const APK = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,195}\.apk$/;
const plain = (value: unknown, most: number): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= most && !/[\p{C}]/u.test(value.replace(/\n/g, " "));

const GONE = "This update is no longer available. Check for the update again.";
const CHANGED = "The update changed on your OS while it was downloading. Check for the update again.";
const CHECKING = "Your OS is still checking the update. Try again in a moment.";
const MOVED = "The update on your OS changed while it was being checked. Check for the update again.";
const FULL = "Your OS is sending as many updates as it can right now. Try again in a moment.";
const AGAIN = "Your phone connected again while the update was being checked. Check for the update again.";

type Latest = { versionCode: number; versionName: string; file: string; sha256: string; notes?: string };
/** A file exactly as one open descriptor saw it: which file it is, its size and its change times. Null for a file
 *  with a second name. Any write, replacement or rename onto it changes this. */
type Stamp = string;
type Held = { device: string; file: string; stamp: Stamp; size: number; expires: number; signal: AbortSignal; drop: () => void };
/** One release as it was read: latest.json's fields and the APK's SHA-256 and size, with each file's stamp. */
type Release = { latest: Latest; sha256: string; size: number; apk: Stamp };
type Digest = { sha256: string } | { changed: true } | { unreadable: true };
/** What `offer` and `chunk` need of the phone's session (index.ts `Session`). */
type Asker = { readonly device: string; signal: AbortSignal };
type Open = typeof openChecked;

const stampOf = (info: BigIntStats): Stamp | null =>
  info.nlink === 1n ? `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}` : null;
const stampNow = async (file: Opened) => stampOf(await file.handle.stat({ bigint: true }));

/** latest.json's own fields, or null when any of them is not one the phone would take. `sha256` (64 hex, any case;
 *  lowercased) is the build's own: the APK and its .sha256 file must both agree with it. Other fields are ignored. */
export function latestOf(value: unknown): Latest | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { versionCode, versionName, file, sha256, notes } = value as Record<string, unknown>;
  if (!build(versionCode) || typeof versionName !== "string" || !NAME.test(versionName)) return null;
  if (typeof file !== "string" || !APK.test(file)) return null;
  if (typeof sha256 !== "string" || !/^[0-9a-fA-F]{64}$/.test(sha256)) return null;
  if (notes !== undefined && notes !== null && !plain(notes, 500)) return null;
  return { versionCode, versionName, file, sha256: sha256.toLowerCase(), ...(typeof notes === "string" ? { notes } : {}) };
}

/** The SHA-256 a `sha256sum` line gives for `file` (lowercased), or null when it isn't one line naming that file. */
export function digestOf(text: string, file: string): string | null {
  const lines = text.split("\n").map((line) => line.replace(/\r$/, "").trim()).filter(Boolean);
  if (lines.length !== 1) return null;
  const found = /^([0-9a-fA-F]{64})(?:[ \t]+\*?(\S.*))?$/.exec(lines[0]);
  if (!found) return null;
  const named = found[2];
  if (named !== undefined && named !== file && !named.endsWith("/" + file)) return null;
  return found[1].toLowerCase();
}

/** The phone's question, checked: Android and a build it could have. */
function asked(p: unknown): Methods["app.update"]["p"] {
  const q = (typeof p === "object" && p !== null ? p : {}) as Record<string, unknown>;
  if (q.platform !== "android") fail("off", "App updates from your OS are for Android phones.");
  if (!build(q.versionCode) || typeof q.versionName !== "string" || !NAME.test(q.versionName))
    fail("failed", "This phone could not say which build it has.");
  return { platform: "android", versionCode: q.versionCode, versionName: q.versionName };
}

const quiet = (error: unknown) => ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException)?.code ?? "");
const decoder = new TextDecoder("utf-8", { fatal: true });

/** `data`: the OS's data folder. `waitMs`: the most one ask waits (tests make it short). `open`: how a file is
 *  opened (fence.ts `openChecked`; a test wraps it to slow a read down or change a file part-way). */
export function makeAppUpdates(data: string, { waitMs = WAIT_MS, open: openFile = openChecked as Open } = {}) {
  const transfers = new Map<string, Held>();
  // An APK's SHA-256 by its stamp, so a check of a file already read is instant; a file changed in any way has a new
  // stamp and is read again. `checking`: the reads going on, at most UPDATE_HASHING.
  const checked = new Map<Stamp, string>(), checking = new Map<Stamp, Promise<Digest>>();
  // The asks being worked out, for the whole OS and by phone, each until its `check` really ends.
  const asking = new Map<string, number>();
  let askingAll = 0;
  // Each phone's boot count: up by one when it boots again (`startOver`) or a session of its ends (`ended`). An offer
  // or a part worked out across a change of it is never handed over.
  const boots = new Map<string, number>();
  const bootOf = (device: string) => boots.get(device) ?? 0;
  const nextBoot = (device: string) => { boots.set(device, bootOf(device) + 1); };

  /** The folder as it really is: exactly `<data>/phone-app/android`, a real folder, no link on the way below the data. */
  async function folder() {
    const base = await realpath(data), want = join(base, "phone-app", "android");
    const real = await realpath(want);
    if (real !== want || !(await lstat(real)).isDirectory()) throw new Error("The Android updates folder is not a plain folder.");
    return real;
  }
  /** A file right in that folder, opened without following a link and checked on the descriptor. */
  const open = (root: string, name: string) => openFile(join(root, name), (at) => dirname(at) === root);

  /** A small file's text and stamp, read from one descriptor: the text is null when it is bigger than `most` or not
   *  UTF-8. A file that changes while it is read is a release being changed: the phone is told to ask again. */
  async function small(root: string, name: string, most: number) {
    const file = await open(root, name);
    try {
      const stamp = await stampNow(file), bytes = Buffer.alloc(most + 1), { bytesRead } = await file.handle.read(bytes, 0, most + 1, 0);
      if (!stamp || stamp !== await stampNow(file)) fail("busy", MOVED);
      if (bytesRead > most) return { stamp, text: null };
      try { return { stamp, text: decoder.decode(bytes.subarray(0, bytesRead)) }; } catch { return { stamp, text: null } }
    } finally { await file.handle.close(); }
  }
  /** Is this file still exactly the one that was read (opened again, with every check)? */
  async function still(root: string, name: string, stamp: Stamp) {
    let file: Opened;
    try { file = await open(root, name); } catch { return false; }
    try { return await stampNow(file) === stamp; } finally { await file.handle.close(); }
  }

  /** The APK's SHA-256, read from its own descriptor to the end: the descriptor's stamp right before the first byte is
   *  read must be its stamp after the last, and exactly `size` bytes must have been read. */
  async function sha256Of(file: Opened, stamp: Stamp, size: number): Promise<Digest> {
    const hash = createHash("sha256"), part = Buffer.alloc(1 << 20);
    let at = 0;
    for (;;) {
      const { bytesRead } = await file.handle.read(part, 0, part.length, at);
      if (!bytesRead) break;
      hash.update(part.subarray(0, bytesRead));
      at += bytesRead;
      if (at > size) return { changed: true };
    }
    if (at !== size || await stampNow(file) !== stamp) return { changed: true };
    return { sha256: hash.digest("hex") };
  }
  /** The SHA-256 of the APK as `stamp` saw it: known, being read (shared by everyone who asks), or read now if fewer
   *  than UPDATE_HASHING reads are going on. It owns the open file from here on and closes it. Only a whole, unchanged
   *  read is kept. */
  function digest(file: Opened, stamp: Stamp, size: number): Promise<Digest> {
    const known = checked.get(stamp), running = checking.get(stamp);
    if (known || running || checking.size >= UPDATE_HASHING) void file.handle.close();
    if (known) return Promise.resolve({ sha256: known });
    if (running) return running;
    if (checking.size >= UPDATE_HASHING) fail("busy", CHECKING);
    const job = sha256Of(file, stamp, size).then((found) => {
      if ("sha256" in found) {
        checked.set(stamp, found.sha256);
        while (checked.size > CHECKED) checked.delete(checked.keys().next().value!);
      }
      return found;
    }, (): Digest => ({ unreadable: true })).finally(() => { checking.delete(stamp); void file.handle.close(); });
    checking.set(stamp, job);
    return job;
  }

  /** Reads one release: `{ offer: null }` when there is nothing newer to offer, the release when there is. */
  async function check(phone: Methods["app.update"]["p"]): Promise<{ offer: null } | { release: Release }> {
    try {
      const root = await folder(), list = await small(root, "latest.json", LATEST_BYTES);
      let latest: Latest | null = null;
      try { latest = list.text === null ? null : latestOf(JSON.parse(list.text)); } catch { /* not whole JSON: no offer */ }
      if (!latest || latest.versionCode <= phone.versionCode) return { offer: null };
      const sumsName = latest.file + ".sha256", sums = await small(root, sumsName, DIGEST_BYTES);
      const expected = sums.text === null ? null : digestOf(sums.text, latest.file);
      if (!expected) return { offer: null };
      // latest.json names its build's SHA-256 too: a new APK and .sha256 put in under the same name before its
      // latest.json is never offered with the older build's numbers and notes.
      if (expected !== latest.sha256) {
        console.warn("[app-line] The Android update's latest.json and .sha256 file name different builds, so it isn't offered.");
        return { offer: null };
      }
      const apk = await open(root, latest.file);
      let stamp: Stamp | null, size: number;
      try {
        const info = await apk.handle.stat({ bigint: true });
        stamp = stampOf(info);
        size = Number(info.size);
      } catch (error) { await apk.handle.close(); throw error; }
      if (!stamp || size < 1 || size > APP_UPDATE_MOST_BYTES) { await apk.handle.close(); return { offer: null }; }
      const found = await digest(apk, stamp, size);
      if ("changed" in found) fail("busy", MOVED);
      if ("unreadable" in found) throw new Error("The Android update could not be read.");
      if (found.sha256 !== latest.sha256) {
        console.warn("[app-line] The Android update doesn't match its .sha256 file, so it isn't offered.");
        return { offer: null };
      }
      // One release, as one: latest.json, the .sha256 and the APK must each still be exactly the file that was read,
      // or a release put in place part-way through could pair one build's numbers and notes with another's bytes.
      if (!(await still(root, "latest.json", list.stamp) && await still(root, sumsName, sums.stamp) && await still(root, latest.file, stamp)))
        fail("busy", MOVED);
      return { release: { latest, sha256: found.sha256, size, apk: stamp } };
    } catch (error) {
      if (error instanceof LineFailure) throw error;
      if (!quiet(error)) console.warn("[app-line] The Android update folder couldn't be read, so no update was offered.");
      return { offer: null };
    }
  }

  function forget(id: string) {
    const held = transfers.get(id);
    if (!held) return;
    held.signal.removeEventListener("abort", held.drop);
    transfers.delete(id);
  }
  /** A pull transfer for this phone only, gone with its session. A phone at its two gives up its oldest; another
   *  phone's download is never given up for it: with every place taken, the phone is told to try again. Nothing is
   *  made for a phone that booted again, or whose session ended, since its ask came in (boot count `epoch`). */
  function hold(asker: Asker, release: Release, epoch: number) {
    asker.signal.throwIfAborted();
    if (bootOf(asker.device) !== epoch) fail("busy", AGAIN);
    for (const [id, held] of transfers) if (held.expires <= Date.now() || held.signal.aborted) forget(id);
    const mine = [...transfers].filter(([, held]) => held.device === asker.device).map(([id]) => id);
    while (mine.length >= UPDATE_PER_PHONE) forget(mine.shift()!);
    if (transfers.size >= UPDATE_KEPT) fail("busy", FULL);
    const id = randomBytes(16).toString("hex"), drop = () => forget(id);
    asker.signal.addEventListener("abort", drop, { once: true });
    transfers.set(id, { device: asker.device, file: release.latest.file, stamp: release.apk, size: release.size,
      expires: Date.now() + UPDATE_IDLE_MS, signal: asker.signal, drop });
    return id;
  }

  /** What the folder offers a phone that has build `versionCode`: one newer, checked build, or null. The whole ask
   *  has `waitMs`, from here; with UPDATE_CHECKS asks (UPDATE_CHECKS_PER_PHONE from this phone) still reading, it is
   *  told to try again before anything is read. */
  async function offer(p: unknown, asker: Asker): Promise<Methods["app.update"]["r"]> {
    const phone = asked(p), device = asker.device, epoch = bootOf(device);
    if (askingAll >= UPDATE_CHECKS || (asking.get(device) ?? 0) >= UPDATE_CHECKS_PER_PHONE) fail("busy", CHECKING);
    askingAll++;
    asking.set(device, (asking.get(device) ?? 0) + 1);
    const timer = new AbortController(), job = check(phone).finally(() => {
      askingAll--;
      const left = (asking.get(device) ?? 1) - 1;
      if (left > 0) asking.set(device, left); else asking.delete(device);
    });
    let outcome: Awaited<typeof job> | "late";
    try {
      outcome = await Promise.race([job, sleep(waitMs, "late" as const, { signal: timer.signal, ref: false }).catch(() => "late" as const)]);
    } finally { timer.abort(); }
    if (outcome === "late") {
      void job.catch(() => {}); // (it goes on: its file is closed and its SHA-256 kept when it ends)
      return fail("busy", CHECKING);
    }
    asker.signal.throwIfAborted();
    if (!("release" in outcome)) return outcome;
    const { latest, sha256, size } = outcome.release, transfer = hold(asker, outcome.release, epoch);
    const made: AppOffer = { versionCode: latest.versionCode, versionName: latest.versionName, size, sha256, transfer };
    if (latest.notes !== undefined) made.notes = latest.notes;
    return { offer: made };
  }

  /** Part `seq` of an offer's APK, for the phone it was made for: exactly 64 KiB (less for the last), `last` on the
   *  final part, and `end` (no bytes) for any part at or past the end. The file is opened and checked again for every
   *  part, and its descriptor must show exactly the hashed file before the part is read and after. A part read while
   *  its phone booted again, or its session ended, isn't handed over. */
  async function chunk(asker: Asker, id: string, seq: unknown): Promise<{ bytes: Buffer; last: boolean; end?: true }> {
    const epoch = bootOf(asker.device), held = transfers.get(id);
    if (!held || held.device !== asker.device) return fail("not-found", GONE);
    if (held.signal.aborted || held.expires <= Date.now()) { forget(id); return fail("not-found", GONE); }
    if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0) return fail("failed", "Start the download again.");
    const from = seq * UPDATE_PART;
    held.expires = Date.now() + UPDATE_IDLE_MS;
    if (from >= held.size) return { bytes: Buffer.alloc(0), last: true, end: true };
    const changed = (): never => { forget(id); return fail("not-found", CHANGED); };
    let file: Opened;
    try { file = await open(await folder(), held.file); }
    catch { return changed(); }
    try {
      if (await stampNow(file) !== held.stamp) return changed();
      const want = Math.min(UPDATE_PART, held.size - from), bytes = Buffer.alloc(want);
      let got = 0;
      while (got < want) {
        const { bytesRead } = await file.handle.read(bytes, got, want - got, from + got);
        if (!bytesRead) break;
        got += bytesRead;
      }
      if (got !== want || await stampNow(file) !== held.stamp) return changed();
      asker.signal.throwIfAborted();
      if (bootOf(asker.device) !== epoch) return fail("not-found", GONE);
      return { bytes, last: from + want >= held.size };
    } finally { await file.handle.close(); }
  }

  return {
    offer, chunk,
    /** Is this one of the update's transfers (whichever phone it was made for)? */
    owns: (id: unknown) => typeof id === "string" && transfers.has(id),
    /** A phone starting over (index.ts `boot`): every transfer it was offered before ends, and an offer or a part
     *  still being worked out for it isn't handed over. */
    startOver(device: string) {
      nextBoot(device);
      for (const [id, held] of transfers) if (held.device === device) forget(id);
    },
    /** A session of this phone's ended (index.ts `sessionFor`): an offer or a part still being worked out for it isn't
     *  handed over. (Its transfers end with their own session's signal.) */
    ended: (device: string) => nextBoot(device),
    /** How many offers are held, APKs being read and asks being worked out, right now (for tests). */
    held: () => transfers.size,
    hashing: () => checking.size,
    checks: () => askingAll,
  };
}
