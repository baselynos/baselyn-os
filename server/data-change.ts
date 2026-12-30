// The OS's feature switches (data/features.json), its chosen look (data/active-skin.json) and its looks
// (data/skins/<id>) are also switched by a Catalog template, as one journaled change made with the change lock held,
// and put back by the guard or the next start when it doesn't take (server/catalog.ts, server/catalog-txn.ts). Every
// other writer of them (Settings → Features, the first-run walkthrough, Add-ons & Skins' look installs, switches and
// removals) writes only with the same lock held and no change pending, and is refused (409) otherwise, so a save that
// was answered "saved" is never switched over or put back underneath by a template's change.
import { startPaths } from "./catalog-boot.ts";
import { changeLockHeld, changePending, takeChangeLock } from "./catalog-txn.ts";
import { DATA } from "./config.ts";

export const DATA_BUSY = "Your OS is putting in or checking a change right now, like a setup from the catalog, an add-on or an update, so this wasn't saved. Try again in a minute.";

/** Thrown when a change holds the OS's data: an HTTP 409 in plain words. */
export class DataBusy extends Error {
  readonly code = 409;
  readonly plain = true;
  constructor() { super(DATA_BUSY); }
}

/** Would a write be refused right now: a change pending, or the change lock held (by another process, or a look that
 *  can't tell)? A look only, for a writer to stop before slow work it would throw away (a download); the write itself
 *  checks again inside the lock (withDataWrite). */
export function dataBusy(): boolean {
  return changePending(DATA) || changeLockHeld(startPaths().root);
}

/** Run `work` (synchronous: it writes and returns) holding the change lock, with no change pending; throws DataBusy
 *  otherwise, at once: the lock is only tried, never waited on (a wait would hold up the server's one thread for
 *  every other request, and a writer turned away just tries again). */
export function withDataWrite<T>(work: () => T): T {
  if (changePending(DATA)) throw new DataBusy();
  let release: (() => void) | null = null;
  try { release = takeChangeLock(startPaths().root); } catch {}
  if (!release) throw new DataBusy();
  try {
    if (changePending(DATA)) throw new DataBusy();
    return work();
  } finally {
    release();
  }
}
