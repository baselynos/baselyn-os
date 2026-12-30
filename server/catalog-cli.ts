// The Catalog add-on checks that run outside the server (server/catalog-addons.ts, server/catalog-txn.ts):
//
//   node server/catalog-cli.ts smoke --stage <dir> --present a,b --absent c
//       Loads the staged copy the way the server does (its config first, which brings in the add-on list of switches
//       and their parts, then the three lists the server reads), then checks each listed add-on's parts (defs, client,
//       server: never its screens, which the interface build checks) say they're that add-on; in this process only, with
//       the throwaway config, data and home the caller set. Exit 0, or 1 with "addon=<id>" for the add-on at fault.
//   node server/catalog-cli.ts guard --data <dir> --root <the OS's code folder> --txn <id>
//       Watches add-on change <id> of the OS at <root> (as the server resolved it: a journal written for any other
//       folder is refused) through its switch and the OS's restart: keeps it, or puts everything back (catalog-txn.ts).
//   node server/catalog-cli.ts hold-lock --dir <clone> --reply <file>
//       For deploy/template/update.sh: takes the change lock of the OS at <clone> (catalog-txn.ts takeChangeLock, the
//       lock catalog changes and their guard take), writes "held <pid>" (or "busy") to <file>, and holds it until its
//       input closes or the script that started it is gone, then writes "free". The operating system drops it if this
//       process dies.
//   node server/catalog-cli.ts changes --dir <clone>
//       For deploy/template/update.sh: "wiring" (exit 0) when the add-on lists differ from the committed ones only by
//       the catalog add-ons' own lines, "none" (exit 3) with no catalog add-ons, "other" (exit 1) otherwise (including
//       edits to the lists staged in git's index).
//   node server/catalog-cli.ts preflight --dir <clone> --ref <commit or tree> [--stage-parent <private folder>]
//       For deploy/template/update.sh, before a core update touches anything: the release plus the installed catalog
//       add-ons in a staged copy (made only in a private folder inside the home folder, followed from it with no link on
//       the way: ~/.cache/bwos-catalog-stage unless given), type-checked, built and smoke-tested. An installed add-ons
//       list with an entry that can't be read is inconclusive, never read around. Exit 0 when it all passed (or there are no catalog add-ons); 4 with "addon=<id>" and
//       "check=collision" when the release ships an add-on of its own under an installed add-on's name, or "check=addon"
//       when an installed add-on doesn't work with the release; 5 with "check=inconclusive" for anything else (the
//       release itself didn't pass, or the check couldn't be made). update.sh stops on anything but 0.
// Imports no config. Output is for the update log and the server's log, never shown to the owner as it is.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readAddonManifest } from "../scripts/sync-addons.mjs";
import { childEnv } from "./child-env.ts";
import {
  checkStage, committedLists, exportGitIntoStage, linkModules, listChanges, makeStageDir, readAddonList, releaseAddonNames, removeStage,
  stagedListEdits, within, wireStage,
} from "./catalog-addons.ts";
import { superviseTxn, takeChangeLock } from "./catalog-txn.ts";

const SELF = resolve(import.meta.filename);

function arg(name: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && i + 1 < process.argv.length ? process.argv[i + 1] : "";
}
const ids = (raw: string) => raw.split(",").map((s) => s.trim()).filter((s) => /^[a-z][a-z0-9-]{0,39}$/.test(s));

function fail(addon: string | null, why: string): never {
  if (addon) console.log(`addon=${addon}`);
  console.log(`reason=${why}`);
  process.exit(1);
}

const LISTS = [["defs", "defs.ts", "ADDON_DEFS"], ["client", "client.ts", "ADDON_CLIENTS"], ["server", "server.ts", "SERVER_ADDONS"]] as const;

/** Load one file of the staged copy: the smoke test's only way in (test/child-env-guard.test.ts allows exactly this
 *  one computed import, and only inside this function). */
async function loadStaged(file: string): Promise<any> {
  return await import(pathToFileURL(file).href);
}

/** The add-on a load failure points at (a path under addons/<id>/ in its stack), if any. */
const culprit = (e: any, among: readonly string[]) => {
  const text = String(e?.stack ?? e);
  return among.find((id) => text.includes(`/addons/${id}/`)) ?? null;
};

async function smoke(): Promise<never> {
  const stage = resolve(arg("stage"));
  const present = ids(arg("present"));
  const absent = ids(arg("absent"));
  const addonsDir = join(stage, "addons");
  const entries = new Map<string, Partial<Record<"defs" | "client" | "server", string>>>();
  // 1. the core's config first, as the server loads it: it brings in the add-on switches (addons/defs.ts) and their
  //    parts in the same order, so an add-on that reads the config or the data folder loads here as it would there
  const core = join(stage, "server", "config.ts");
  if (existsSync(core)) {
    try { await loadStaged(core); } catch (e) { fail(culprit(e, [...present, ...absent]), "the core's config didn't load with it"); }
  }
  // 2. the lists load, in the server's order, have every add-on that should be there, and none that shouldn't
  const lists = new Map<string, Set<string>>();
  let defs: unknown[] = [];
  for (const [kind, file, name] of LISTS) {
    let mod: any;
    try {
      mod = await loadStaged(join(addonsDir, file));
    } catch (e: any) {
      fail(culprit(e, [...present, ...absent]), `the ${kind} list didn't load`);
    }
    const list = mod?.[name];
    if (!Array.isArray(list)) fail(null, `the ${kind} list isn't a list`);
    lists.set(kind, new Set(list.map((a: any) => (a && typeof a.id === "string" ? a.id : ""))));
    if (kind === "defs") defs = list;
  }
  // 3. each add-on's own parts load and say they're that add-on
  for (const id of present) {
    let m;
    try { m = readAddonManifest(addonsDir, id); } catch { fail(id, "its addon.json doesn't hold together"); }
    if (!m) fail(id, "it has no addon.json");
    entries.set(id, m.entry ?? {});
    for (const [kind] of LISTS) {
      const spec = m.entry?.[kind];
      if (!spec) continue;
      let file = "";
      try { file = realpathSync(resolve(addonsDir, spec)); } catch { fail(id, `its ${kind} part is missing`); }
      if (!within(realpathSync(join(addonsDir, id)), file)) fail(id, `its ${kind} part is outside its folder`);
      let mod: any;
      try { mod = await loadStaged(file); } catch { fail(id, `its ${kind} part didn't load`); }
      const value = mod?.default;
      if (!value || typeof value !== "object" || value.id !== id) fail(id, `its ${kind} part doesn't name it`);
    }
  }
  for (const [kind] of LISTS) {
    const have = lists.get(kind)!;
    for (const id of present) if (entries.get(id)?.[kind] && !have.has(id)) fail(id, `it isn't in the ${kind} list`);
    for (const id of absent) if (have.has(id)) fail(id, `it's still in the ${kind} list`);
  }
  // 4. the switches the staged add-ons bring (each one's id, default, parent and place), for a catalog template to work
  //    out what would really be on with them (server/catalog.ts): the last "switches=" line is the check's own
  const switches = defs.flatMap((a: any) => (Array.isArray(a?.features) ? a.features : [])).map((f: any) => ({
    id: f?.id, default: f?.default, ...(f?.needs !== undefined ? { needs: f.needs } : {}), ...(f?.locked !== undefined ? { locked: f.locked } : {}),
    ...(f?.after !== undefined ? { after: f.after } : {}),
  }));
  console.log(`switches=${JSON.stringify(switches)}`);
  console.log("ok");
  process.exit(0); // an add-on's server part may have started a timer as it loaded
}

async function guard(): Promise<never> {
  const data = arg("data");
  const root = arg("root");
  const txn = arg("txn");
  if (!data || !root || !/^\d{14}-[0-9a-f]{8}$/.test(txn)) fail(null, "no data folder, OS folder or change");
  const result = await superviseTxn(resolve(data), resolve(root), undefined, txn);
  console.log(result);
  process.exit(0);
}

/** Hold the change lock for update.sh (see the top of this file). */
async function holdLock(): Promise<never> {
  const dir = arg("dir");
  const reply = arg("reply");
  if (!dir || !reply) { console.error("usage: node server/catalog-cli.ts hold-lock --dir <clone> --reply <file>"); process.exit(2); }
  const say = (text: string) => {
    const tmp = `${reply}.${process.pid}.tmp`;
    writeFileSync(tmp, `${text}\n`, { mode: 0o600 });
    renameSync(tmp, reply);
  };
  let release: (() => void) | null = null;
  try { release = takeChangeLock(resolve(dir), 2_000); } catch {}
  if (!release) { say("busy"); process.exit(1); }
  const parent = process.ppid;
  say(`held ${process.pid}`);
  await new Promise<void>((done) => {
    process.stdin.on("end", done);
    process.stdin.on("close", done);
    process.stdin.on("error", done);
    process.stdin.resume();
    setInterval(() => { if (process.ppid !== parent) done(); }, 500);
  });
  release();
  // update.sh waits for this before it ends; a script that's gone leaves nothing behind
  try { if (process.ppid === parent) say("free"); else rmSync(reply, { force: true }); } catch {}
  process.exit(0);
}

function changes(): never {
  const dir = resolve(arg("dir") || ".");
  const committed = committedLists(dir);
  if (!committed) { console.log("other"); process.exit(1); }
  let staged: string[] = [];
  try { staged = stagedListEdits(dir); } catch { console.log("other"); process.exit(1); }
  if (staged.length) { console.log("other"); process.exit(1); }
  const r = listChanges(dir, committed);
  console.log(r);
  process.exit(r === "wiring" ? 0 : r === "none" ? 3 : 1);
}

const INCONCLUSIVE = 5;

function inconclusive(why: string): number {
  console.log("check=inconclusive");
  console.log(`reason=${why}`);
  return INCONCLUSIVE;
}

async function preflightCode(): Promise<number> {
  const dir = resolve(arg("dir") || ".");
  const ref = arg("ref");
  let list;
  try { list = readAddonList(dir); } catch { return inconclusive("the installed add-ons list couldn't be read"); }
  if (!list.addons.length) { console.log("nothing to check"); return 0; }
  if (!ref) return inconclusive("no release to check");
  // a release that ships an add-on of its own under an installed add-on's name can't take both: refused, named
  let shipped: Set<string>;
  try { shipped = new Set(releaseAddonNames(dir, ref)); } catch { return inconclusive("the release's add-ons couldn't be listed"); }
  const clash = list.addons.find((a) => shipped.has(a.id));
  if (clash) {
    console.log(`addon=${clash.id}`);
    console.log("check=collision");
    return 4;
  }
  const present = list.addons.map((a) => a.id);
  let stage: string | null = null;
  try {
    const home = homedir();
    const rel = relative(home, resolve(arg("stage-parent") || join(home, ".cache", "bwos-catalog-stage")));
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) return inconclusive("the staging folder has to be inside the home folder");
    stage = makeStageDir(home, rel.split(/[\\/]/).join("/"), "update");
    exportGitIntoStage(dir, ref, stage);
    let sameModules = false;
    try { sameModules = readFileSync(join(dir, "package-lock.json")).equals(readFileSync(join(stage, "package-lock.json"))); } catch {}
    if (sameModules) linkModules(dir, stage);
    else {
      const r = spawnSync("npm", ["ci", "--no-audit", "--no-fund"], { cwd: stage, stdio: "ignore", timeout: 15 * 60_000, env: childEnv({ groups: ["npm", "network"] }) });
      if (r.status !== 0) return inconclusive("the release's packages couldn't be installed for the check");
    }
    wireStage(stage);
    const r = await checkStage(stage, { steps: ["typecheck", "build", "smoke"], present, cli: SELF, log: (l) => console.error(l) });
    if (r.ok) { console.log("ok"); return 0; }
    console.log(`step=${r.step}`);
    if (r.addon) {
      console.log(`addon=${r.addon}`);
      console.log("check=addon");
      return 4;
    }
    return inconclusive(r.timedOut ? "the check ran out of time" : "the release itself didn't pass with the add-ons in place");
  } catch (e: any) {
    console.error(`catalog preflight: ${String(e?.message ?? e).replace(/[\x00-\x1f\x7f]+/g, " ").slice(0, 300)}`);
    return inconclusive("a staged copy couldn't be made");
  } finally {
    removeStage(stage);
  }
}

async function preflight(): Promise<never> {
  const code = await preflightCode();
  process.exit(code);
}

const cmd = process.argv[2];
if (cmd === "smoke") await smoke();
else if (cmd === "guard") await guard();
else if (cmd === "changes") changes();
else if (cmd === "preflight") await preflight();
else if (cmd === "hold-lock") await holdLock();
else {
  console.error("usage: node server/catalog-cli.ts smoke|guard|hold-lock|changes|preflight …");
  process.exit(2);
}
