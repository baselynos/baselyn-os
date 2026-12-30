// Before the OS loads anything of its own (server/start.ts): put back a Catalog add-on change that was interrupted
// part-way. A removal that stopped after the add-on's folder was put aside, but before its import lists changed, leaves
// lists that name a folder that isn't there; Node resolves every static import before any code runs, so a server that
// loaded first would stop with a missing-module error before it could put anything back. Here nothing has loaded yet:
// only the journal's own code (catalog-txn.ts, catalog-addons.ts and the list reader they share), which never imports an
// add-on, runs first.
//
// The same goes for a Catalog template's change of data alone (its look and switches): one that was stopped at any step,
// "switched" included (no restart or guard follows one, so it was never taken up and kept), is put back here, before
// server/features.ts or server/skin.ts read those files, so what's on disk and what the running OS has never differ.
//
// Takes the change lock (server/catalog-txn.ts) for the put-back, waiting a few seconds for a guard or an update at
// work to finish a step. A switched add-on change waiting on its check is the guard's (server/catalog.ts starts one
// again if it's gone); a settled one needs nothing. If the put-back can't finish (the lock is still held after the wait,
// or the journal doesn't hold together, or a step fails), the OS doesn't load at all: started through server/start.ts or
// server/index.ts (its first import after the seal, server/boot-gate.ts), it stops with a plain line in its log and a
// non-zero exit (systemd starts it again a little later), so it never runs over a change part-way through. The journal,
// the pending marker and whatever the change put aside stay exactly as they were.
// Imports no config: the OS's folder is this file's own (or the tests' BWOS_CATALOG_REPO_ROOT), its data folder the one
// server/config.ts would use.
import { lstatSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { recoverInterrupted, RECOVER_WAIT_MS } from "./catalog-txn.ts";

const OWN_ROOT = resolve(import.meta.dirname, "..");

/** The OS's code folder and data folder, worked out the way the server does (server/config.ts, server/catalog.ts). */
export function startPaths(): { root: string; data: string } {
  const root = process.env.BWOS_CATALOG_REPO_ROOT ? resolve(process.env.BWOS_CATALOG_REPO_ROOT) : OWN_ROOT;
  const raw = process.env.BWOS_DATA;
  const data = raw
    ? raw === "~" || raw.startsWith("~/") ? join(homedir(), raw.slice(2)) : resolve(OWN_ROOT, raw)
    : join(OWN_ROOT, "data");
  return { root, data };
}

let ran = false;
type Outcome = "none" | "recovered" | "waiting" | "busy" | "failed";
let outcome: Outcome | null = null;

/** The data folder, made private (700) if it isn't there yet, before any module of the server makes it. They make it
 *  with no mode of their own, so under a umask of 002 (Ubuntu's and Debian's default) it would be writable by the
 *  user's group, and the Catalog never stages add-on changes under a folder like that (catalog-addons.ts
 *  ensurePrivateDir). A data folder that's there already (a link to one included) is left exactly as it is. */
export function makeDataFolder(data: string): void {
  try { lstatSync(data); return; } catch (e: any) { if (e?.code !== "ENOENT") return; }
  try { mkdirSync(data, { recursive: true, mode: 0o700 }); } catch (e: any) {
    console.warn(`bwos: the data folder couldn't be made: ${String(e?.code ?? e?.message ?? e).slice(0, 80)}`);
  }
}

/** Put back an interrupted add-on change, once per process, before anything else of the OS loads. Never throws: the
 *  outcome says whether the OS may load (stopUnlessPutBack). */
function putBackOnce(): Outcome {
  if (outcome !== null) return outcome;
  const { root, data } = startPaths();
  makeDataFolder(data);
  try {
    outcome = recoverInterrupted(data, root, RECOVER_WAIT_MS);
    if (outcome === "recovered") console.warn("bwos: catalog: an add-on change that was stopped part-way was put back before the OS loaded.");
  } catch (e: any) {
    outcome = "failed";
    console.warn(`bwos: catalog: an interrupted add-on change couldn't be put back before the OS loaded: ${String(e?.message ?? e).replace(/[\r\n]+/g, " ").slice(0, 300)}`);
  }
  return outcome;
}

/** server/start.ts: the put-back, before it loads the server (so this process was started the usual way). */
export function recoverBeforeLoad(): Outcome {
  ran = true;
  return putBackOnce();
}

/** Why the OS didn't start, in its log. */
export const STOPPED_BUSY = "bwos: catalog: your OS didn't start. An add-on change was stopped part-way, and it can't be put back yet because an add-on change or an update is still at work. Nothing was loaded over it; your OS starts again once that's done.";
export const STOPPED_FAILED = "bwos: catalog: your OS didn't start. An add-on change was stopped part-way and couldn't be put back safely, so nothing was loaded over it. Everything it put aside is kept as it was.";

/** Load the OS only once nothing is part-way: the put-back (if server/start.ts hasn't run it already) has finished or
 *  had nothing to do. Otherwise the process stops here, before any module of the server or an add-on runs, with a plain
 *  line in its log and exit code 1. server/start.ts and server/index.ts (server/boot-gate.ts) both call it. */
export function stopUnlessPutBack(): void {
  const o = putBackOnce();
  if (o !== "busy" && o !== "failed") return;
  console.error(o === "busy" ? STOPPED_BUSY : STOPPED_FAILED);
  process.exit(1);
}

/** Did this process start through server/start.ts (so an interrupted change is always put back before it loads)? */
export function startedThroughBoot(): boolean {
  return ran;
}
