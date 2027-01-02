# Add-ons

An area that isn't part of the standard OS lives here, in a folder of its own: `addons/<id>/`. Main keeps the four lists in this folder **empty**. A branch that carries add-ons adds its folders and **one line per list**, and changes nothing else in main's files. So main's updates merge into that branch cleanly, the way a Hermes plugin survives a Hermes update and a patch doesn't.

## The four lists

| List | What an add-on hands it | Who reads it |
|---|---|---|
| `defs.ts` (`AddonDef`) | its switches (Settings → Features, each `after` the core switch it sits next to), the routes behind each, why one is absent, and `absent({ stock, config })`: its switches with nothing behind them on this host | the server and the UI (`src/lib/instance-defs.ts`, `server/features.ts`) |
| `client.ts` (`AddonClient`) | its views (sidebar entry, place, `after`, the spaces it's in), its tab kinds, its Help answers and videos, its demo samples (and demo mode's made-up how-to videos, `demo.helpLessons`, made with `demoLesson` from `src/lib/demo-lesson.ts`) | the UI and the Node tests (no React here) |
| `ui.ts` (`AddonUi`) | each view's `Main`, `Side` and icon, each tab kind's body and icon; screens as pieces loaded on demand (below) | the UI only (Vite) |
| `server.ts` (`ServerAddon`) | `register(kit)` (its routes and loops, after the core's), its agent `actions`, its dates for the Calendar (`calendar`: a list of them; `calendarFeed`: a calendar it reads for itself), its `blockedPaths` (private data paths hidden from Files/Preview/Linked/Zip), `afterListen` | the server only (`server/index.ts`, `server/agent-routes.ts`) |

Additional UI seams: `AddonClient.schoolTabs` + `AddonUi.schoolTabs` add tabs inside School alongside Assignments and Essays, `AddonClient.familyTabs` + `AddonUi.familyTabs` add tabs inside Family after Month and Kitchen (each with its own switch; a family sign-in never gets one; the phone lists its place beside Family), and `AddonUi.commsMessageActions` adds action buttons below assistant replies in Crew chat. `AddonUi.crew.tabs` gives one of the add-on's Crew pages (an id of its `crewModes`, drawn by `crew.panels`) a tab of its own on Crew's bar on a computer, with its name, a 16px icon and, if it has one, a count of what wants a look; a Crew page without one is a tab under Agents. On a phone it's in Crew's side panel through `crew.Side`, as before.

**Tell the crew it's there.** A switch can carry an `agents` line: one or two plain sentences on when an agent should use the area and with which action (`agents: "Anything the owner should play, try or pick from … goes on the Artifacts shelf with artifacts.make, never as a loose HTML file …"`, Artifacts, `src/lib/instance-defs.ts`). While the switch is on it's added to the brief every agent gets as it connects and to the `overview` doc, and it's the area's `connect` hint in `bwos_capabilities` (`server/capabilities.ts`). Without one an agent only sees the area's name and goes on doing it the old way. The full rules stay in the area's own answers (artifacts: `how` in `artifacts.list`), never in this line.

**Screens load on demand.** `ui.ts` comes with the page, on every open, for everyone. So it names its screens as pieces: `Main: piece(() => import("./view.tsx").then((m) => m.Main))`, with `piece` from `src/lib/pieces.tsx`. The OS then fetches the screen as the pointer, the focus or a finger gets to its button, and quietly once the first screen is up; it keeps the panel's frame meanwhile, asks once more when a load fails, and then says so in that panel. This goes for `views`, `tabs`, `screen.Screen`, `crew.Side` and `crew.panels`, `financeTabs`, `schoolTabs`, `familyTabs`, and the small parts (`AgentSection`, `CommandStats`, `Status`, `Live`, `IgPostBox`, `commsMessageActions`: give those `{ quiet: true }`, so nothing shows until they're there). An ordinary import still works, and so does React's `lazy()`. What every screen needs stays an ordinary import: icons, hooks (`needs.use`, `calendar.useItems`, `palette.use`), `pick`, words, and `Provider` (keep what those import small: what they poll, not a screen).

The contract is `src/lib/addon.ts` (shared), `src/lib/addon-ui.ts` (screens) and `server/addon-kit.ts` (the server's `Kit`, the same one every core area registers with).

## Manifest (`addon.json`) & auto-loader

An add-on folder can include an `addon.json` manifest (required for Catalog add-ons):

```json
{
  "id": "hello",
  "name": "Hello",
  "version": "1.0.0",
  "description": "A practice add-on.",
  "author": "Bruce Works",
  "category": "Work",
  "permissions": ["Reads local data only"],
  "entry": {
    "defs": "addon.ts",
    "client": "client.ts",
    "ui": "ui.tsx",
    "server": "server.ts"
  }
}
```

Run `node scripts/sync-addons.mjs` to deterministically update `addons/{defs,client,ui,server}.ts` from every `addons/*/addon.json` while preserving any manually registered add-ons.

## A whole add-on, small

This is the practice add-on used to prove the lists on 2026-11-16 (a switch after Jot, a route, a view in Work after Jot, a demo sample, an agent action). It isn't on main.

```ts
// addons/hello/addon.ts
export default defineAddon({ id: "hello",
  features: [{ id: "hello", label: "Hello", description: "A practice add-on.", group: "Work", default: true, after: "jot" }],
  routes: [[/^\/os\/api\/(agent\/)?hello(\/|$)/, "hello"]],
  absentWhy: { hello: "this host has hello.off set" },
  absent: ({ config }) => (config.hello?.off ? ["hello"] : []) });
// addons/hello/client.ts
export default defineClient({ id: "hello",
  views: [{ id: "hello", label: "Hello", place: "top", feature: "hello", after: "jot", spaces: [{ space: "work", after: "jot" }] }],
  demo: { routes: [["/os/api/hello", () => ({ hi: "demo" })]], sampleGets: ["/os/api/hello"] } });
// addons/hello/server.ts
export default defineServerAddon({ id: "hello",
  register({ on, json }) { on("GET", "/os/api/hello", (_q, res) => json(res, 200, { hi: "there" })); },
  actions: [{ name: "hello.get", method: "GET", path: "/os/api/agent/hello", summary: "Say hello" }] });
// addons/hello/ui.tsx (Main and Side are in addons/hello/view.tsx)
const view = () => import("./view.tsx");
export default defineUi({ id: "hello", views: { hello: { Main: piece(() => view().then((m) => m.Main)), Side: piece(() => view().then((m) => m.Side)), Icon: Smile } } });
```

Then one import and one entry in each list, for example in `addons/defs.ts`:

```ts
import hello from "./hello/addon.ts";
export const ADDON_DEFS = [
  hello,
] as const satisfies readonly AddonDef[];
```

## Rules

- The core never imports a file inside `addons/<id>/`, only the four lists, each from its own side (`test/addons.test.ts`).
- An add-on's ids are its own: no switch or view id the core already has. Its folder name is its id.
- An add-on may import anything from the core. Its client part has no React; its screens go in its UI part.
- Its screens use the shared parts (below) and pass `test/ui-guard.test.ts`.
- Its tests live in `addons/<id>/test/*.test.ts` (`npm test` runs them) and its agent notes in `addons/<id>/AGENTS.md`.
- Main never adds an add-on. A push to main that adds `addons/<id>/` is refused once the deploy hook is in.

## Screens: build them from the shared parts

An add-on's screens look and behave like the core's because they're made of the same parts. Use them; don't draw your own.

- **Page top:** `PageHead` (kicker, title, sub, actions; `compact` inside a panel) inside `<div className="page">` (`page narrow` for reading width). A full-height tool uses `ToolHead` (`sub` for one quiet line under its title).
- **Sections:** `Sec` (a heading; `num` is optional; `open` + `onToggle` to fold it), `FoldButton` for any other fold. **Lists:** a `.panel` of `.list-row`s (`list-row-main`, `-title`, `-meta`, `-acts`; `list-row flush` inside a card or a panel body). **Cards:** `.card`.
- **Buttons:** `Button` (`kind="primary"` for the one main action, `kind="danger"` for a delete, `kind="ghost"` for a quiet one; `size="sm" | "lg"`), `IconButton` with a `label` (its name for a screen reader and its tooltip; `tone="danger"`, `size="lg"`), `LinkButton`. A button that opens a list of actions: `Menu`; a box beside a button: `Popover`.
- **Choices:** `Seg` (a small either/or), `Tabs` (switching panes; `count` per tab), `Switch` (on/off), `Field` (label + control + hint; `error` when it's wrong). **Tags:** `Chip` (`tone` alert / signal / ok / quiet), `CheckMark` for a result.
- **Nothing yet / waiting:** `Empty` (with an optional action), `EmptyLine`, `Loading`.
- **Asking:** `useConfirm()` / `usePrompt()` from `src/components/Dialog.tsx`, never `window.confirm`, `prompt` or `alert`. A bigger form goes in `Dialog` or `Drawer`; a panel beside the page that doesn't block it is `SidePanel`. A picture or video full screen: `MediaViewer` (it goes over an open Dialog too).
- **Your CSS** lays out (grid, gap, width, order). It doesn't change a shared control's height, padding, font, border, corners or colours, and it uses tokens, not hex or `rgb()`: `--bg-*`, `--text-*`, `--line*`, `--signal*`, `--alert*`, `--ok*`, `--radius-*`, `--gutter`, `--ctl-h*`, and `--paper` / `--on-scrim` / `--on-data` for paper, words on a dark scrim and ink on a data colour (docs/SKINS.md). The phone breakpoint is 700 px (`usePhone()` in `src/lib/viewport.ts`).
- **The guard:** `node --test test/ui-guard.test.ts` reads your add-on's files (not its `test/` folder) too. A new add-on must be clean; each failure names the part to use instead. An add-on written before the guard records its starting counts once with `UI_GUARD_SEED=addons/<id> node --test test/ui-guard.test.ts` (it writes `addons/<id>/ui-guard.baseline.json`, which only goes down from there: `UI_GUARD_UPDATE=1` after a fix).

A whole screen with a page header, a section, a list, a primary button, a danger button that asks first, and an empty state (it typechecks and passes the guard as it is):

```tsx
// addons/hello/ui.tsx: a whole screen from the shared parts only (no CSS file needed).
import { Plus, Smile, Trash2 } from "lucide-react";
import { useState } from "react";
import { useConfirm } from "../../src/components/Dialog.tsx";
import { Button, Empty, IconButton, PageHead, Sec } from "../../src/components/ui.tsx";
import { defineUi } from "../../src/lib/addon-ui.ts";

type Note = { id: string; title: string; when: string };

function Main() {
  const [notes, setNotes] = useState<Note[]>([]);
  const confirm = useConfirm();
  const add = () => setNotes((n) => [...n, { id: crypto.randomUUID(), title: `Note ${n.length + 1}`, when: "just now" }]);
  const clear = async () => {
    if (await confirm({ title: "Delete every note?", body: "This can't be undone.", yes: "Delete", danger: true })) setNotes([]);
  };
  return (
    <div className="page narrow">
      <PageHead kicker="Work // Hello" title="Hello" sub="A practice add-on built from the shared parts."
        actions={<>
          <Button kind="primary" icon={<Plus size={14} />} onClick={add}>New note</Button>
          <Button kind="danger" disabled={!notes.length} onClick={clear}>Delete all</Button>
        </>} />
      <Sec num="01" label="Notes" right={<span className="label">{notes.length}</span>} />
      {notes.length ? (
        <div className="panel">
          {notes.map((n) => (
            <div key={n.id} className="list-row">
              <div className="list-row-main">
                <div className="list-row-title">{n.title}</div>
                <div className="list-row-meta">{n.when}</div>
              </div>
              <div className="list-row-acts">
                <IconButton label={`Delete ${n.title}`} tone="danger" icon={<Trash2 size={14} />}
                  onClick={() => setNotes((all) => all.filter((x) => x.id !== n.id))} />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <Empty title="No notes yet" action={<Button kind="primary" onClick={add}>New note</Button>}>
          Notes you add show up here.
        </Empty>
      )}
    </div>
  );
}

function Side() {
  return <div className="side-body"><span className="label">Hello</span></div>;
}

export default defineUi({ id: "hello", views: { hello: { Main, Side, Icon: Smile } } });
```

## Security model (Catalog add-ons)

- An add-on runs server code as the same Unix user as the OS, so it can read the OS's keys and data. Never treat an add-on as sandboxed.
- Because of that, catalog add-on installs are **switched off by default** (`catalog.allowAddonInstalls: false`). Whoever runs the OS turns them on in its server settings. Even when turned on, v1 allows only official Bruce Works add-ons from `baselynos/os-catalog`, never community add-ons.
- The static scan in `server/catalog.ts` (`scanAddonSource`) is a **lint**, not a security boundary.
- Commit pins and SHA-256 digests ensure what gets installed matches what `catalog.json` names, so they are only as trustworthy as whoever can write to `baselynos/os-catalog@main`.

## How a catalog install or removal runs

1. **Staged first.** The OS takes the change lock (`.bwos-change.lock` in its folder: an exclusive lock the operating system holds for the process that took it and lets go of the moment that process ends, however it ends, so there's never a stale lock to take over. The catalog, the guard, the start-up put-back and `update.sh` (through a small helper, `catalog-cli.ts hold-lock`) all take this one lock, so a catalog change, a put-back and a core update never overlap), copies its code into a throwaway folder in a private staging area (`data/catalog-addons/stage/`: owned by the OS's user, mode 700, reached from the data folder one folder at a time with no link on the way and no folder on it that its group or anyone else can write to, never a shared folder like `/tmp`. The OS's own start, `install.sh` and `update.sh` make the data folder and `~/.cache` private (700) when they make them, so Ubuntu's default umask (002) doesn't leave them group-writable; a data folder that's already group-writable is left as it is, and add-on changes are refused until whoever runs the OS closes it up (`chmod 700`)), adds or drops the add-on there, rewires the four lists, and runs the typecheck, the interface build and a smoke run (`server/catalog-cli.ts smoke`: the core's config loads first, as on the server, then the lists, then each add-on's parts) on that copy. Paths are followed one folder at a time with no link allowed on the way (`addons/` and `addons/.catalog.json` included), and nothing the add-on ships can overwrite another file. An add-on folder that's a link, or an add-on wired in by hand whose files are gone, stops the change in plain words instead of being dropped. If any step fails, the stage is thrown away and the live OS isn't touched; the screen says which add-on and step stopped it.
2. **Switched, crash-safe.** The guard that will watch the restart is started first, outside the OS's service (its own systemd unit; without one the change isn't made). Then the add-on folder, the four lists, `addons/.catalog.json` and `dist/` are swapped in (`server/catalog-txn.ts`): each new copy is copied in beside the live one (a hidden `.catalog-swap-…` name in the same folder), the live one is put aside beside it, and the new one is renamed into place, every step written in the journal (`data/catalog-addons/txn.json`) first. Every rename stays in one folder, so nothing crosses disks mid-switch, and a stop at any step is put back exactly (a fresh install's folder never stays behind), by the guard or the next start. While a change is pending (`.bwos-catalog-pending` in the OS's folder) no other add-on change or core update starts. One check (`journalProblem` in `server/catalog-txn.ts`) reads every journal for everyone who acts on it (the start-up put-back, the guard, the server that settles a change, the pending check and the tidy-up after a settled change, which reads it again inside the change lock): every field this OS writes, of the right kind (the health check and the add-ons to expect included), and each item's step where the change's state says it can be (kept or switched: every item switched; put back: every item restored; being switched: switched first to last; being put back: restored last to first). A journal counts as settled only when it passes and says kept or put back; anything else in its place (unreadable, an unknown state, a field missing, a step out of place) counts as pending and is never acted on, written over or tidied after: its pending marker and everything it put aside stay. The journal is never trusted to say which OS it's for: whoever acts on it (the server, the guard, the start-up put-back) works out the OS's folder itself and refuses a journal that names any other, and the staged copy must be the one folder named for that change in the private staging area. Every path is checked before the first thing is moved or deleted: only the add-on's own folder, the lists, the catalog list and `dist/`, each one where it should be and of the kind it should be, with no link standing in for one.
   **The put-back runs before the OS loads anything of its own.** The OS starts through `server/start.ts` (npm start, the systemd unit): the core's secrets are sealed away first, then an interrupted change is put back (`server/catalog-boot.ts`), and only then is the server, with its add-on imports, loaded. A removal stopped after the add-on's folder was put aside leaves lists that name a folder that isn't there, and a server loaded first would stop on the missing import before it could put anything back. It waits a few seconds for the change lock if a guard or an update is finishing a step. If the put-back can't finish (the lock still held, a journal that doesn't hold together, a step that fails), the OS doesn't start at all: the process stops before any module of the server or an add-on runs, with a plain line in its log and exit code 1 (systemd starts it again a little later), and everything stays as it was. A server started straight from `server/index.ts` runs the same put-back first (`server/boot-gate.ts`, its first import after the seal) and stops the same way, but refuses add-on changes until it's started the usual way.
3. **Health-checked after the restart.** The guard takes its own lock, then the change lock, before it reads the journal (and reads it again each time it waits for the lock), and acts only on the change it was started for. It never puts anything back without holding the change lock; if it can't get it within the apply window (10 minutes), it leaves the change for the next start. It waits for the new server to write its boot stamp with the expected add-ons loaded and to answer on `/os/login` (on the host and address the OS listens on, `::1` included), then waits a few seconds and checks again. Its time runs from the switch: about two and a half minutes, never restarted by a replacement guard, and nothing is kept past it. Otherwise it puts every item back, restarts the OS on the old version and records what happened in plain words (`last.json`), which the Add-ons & Skins screen shows. The pending marker and the change lock are kept until that restart has finished, so an update can't start on a half-restarted OS. A server that starts with a change still pending starts the guard again.
4. **Kept across updates.** `addons/.catalog.json` (ignored by git, like each catalog add-on's folder) lists every add-on the catalog installed with its version, commit, digest and file hashes. The add-ons' lines in the four lists don't count as unsaved changes (an edit staged in git's index always does). Before an update changes anything, `update.sh` checks the new core with the add-ons in a throwaway copy in a private folder (`~/.cache/<name>-catalog-stage`; `catalog-cli.ts preflight`: typecheck, build, smoke). Anything but a clean pass stops the update with nothing changed: a core that ships its own add-on under an installed one's name, or breaks one, is refused with that add-on's name, and a check that can't finish is refused too, as is an installed add-ons list with an entry it can't read (never skipped), and a candidate core with a link in its add-on folder or lists. `update.sh` checks and merges the exact commit it fetched, never the branch name (which can move meanwhile). On a branch of its own it works the merge out first (`git merge-tree`); a merge that collides, or one git can't work out (an older git, any error), stops the update before anything changes, and a merge that doesn't come out as the tree that was checked is put back. After a merge, and after a rollback (including a restart that fails outright), it wires the add-ons in again; if they can't be wired into the new core, the update is put back and reported as failed, never as done. Every write to `addons/defs.ts`, `addons/server.ts` and `addons/ui.ts` goes through the same no-link check, and a line wired in by hand (either quote style) is kept as it is, or the change is refused in plain words, never dropped.

## Catalog templates (setup recipes)

A template in `catalog.json` (`templates: [...]`) is a recipe, never code of its own: a look (`skin`), a layout (`layout`: one of the OS's own, `{ "kind": "core", "id": "standard" }`, or a layout add-on), add-ons (`addons`) and built-in feature switches (`features`). Each look and add-on is named with the exact `commit` and `sha256` its own catalog entry has, and the template carries its own 40-character `commit` and a recipe `sha256` (`computeTemplateSha256` in `server/catalog.ts`: the id plus every piece's pin and the switches, order-free). The catalog drops a template that isn't pinned, whose recipe checksum doesn't match, that names a piece unpinned, that carries anything else (settings, keys, styles, scripts, links in its words), or that names more than 20 add-ons, its layout add-on counted (the same cap a single change has).

- **Sign-in.** Both template routes take the owner's own browser sign-in on an OS with sign-in turned on (the Calendar's gate). An OS with sign-in off, where every request stands in for the owner, can't look over or install a setup.
- **The plan** (`GET /os/api/catalog/templates/<id>/plan`, owner only) lists every piece, who made it, what it touches and whether it runs code, in plain words. A piece is installed only from the catalog's own entry at the pin the recipe names. Add-on pieces need catalog add-on installs to be on (they're off by default) and must be official; otherwise they're skipped and named, and the rest of the template still applies. A look added by hand, a switch set in the server settings and an area the OS doesn't have are skipped too. A setup only ever switches on the OS's everyday areas (`TEMPLATE_SWITCHES` in `server/catalog.ts`); the vault, the terminal, files, the web, the calendar, phones, the desktop line, GitHub repo invites, Demo mode and add-ons' own switches are only switched on by hand. A switch's own parents are turned on with it, and the plan works out what would really be on afterwards: a switch that would bring back a hand-only area left on under it (Projects with repo invites saved on) is skipped and says why. With add-ons, what would really be on is worked out again over the registry the OS will have with them (the staged copy's switches, as its check reports them), add-on-only setups too: an add-on's own switch that would come on by itself (on by default, or brought on by its parent) is put in switched off, so it's only ever switched on by hand in Settings → Features (a choice already saved for it, or one set in the server settings, stays as it is). An installed look is reused only when its files, hashed again from what's on disk, are the pinned bundle byte for byte (nothing added, no link) at the pinned commit; otherwise the verified bundle is put in again.
- **One confirm** (`POST /os/api/catalog/templates/install`) is bound to the recipe's commit and checksum from the plan, plus the code-execution consent when an add-on in it runs code. Every piece is downloaded and checked in memory first (the same per-file and bundle checksums and the same CSS/SVG rules as single installs); any refusal changes nothing.
- **Started the usual way.** A setup (its look and switches alone too) installs only on an OS started through `server/start.ts`, which puts back a change stopped part-way, a template's change of data alone even after its switch, before `server/features.ts` or `server/skin.ts` read anything, or doesn't start the OS at all if it can't. Its plan can be looked at either way.
- **Cards for everyone, plans for the owner.** The catalog (`GET /os/api/catalog` and every route that answers with it) gives each template's plan, worked out against this OS, only to the owner's own browser sign-in on an OS with sign-in on; anyone else it shows (an OS with sign-in off) gets each template's card from the catalog alone, its pieces by name, with no plan and why. On the screen, a setup is looked over whenever something in it isn't on yet, even when none of its pieces can be put in here (its Install stays off, and each piece says why); only one whose every piece is already on says "Already set up". The review is a modal: focus moves into it, Tab and Shift+Tab stay inside it, and Escape or Cancel closes it and puts focus back on the button that opened it.
- **Nothing written underneath it.** Every other writer of the switches, the chosen look and the looks (Settings → Features, the first-run walkthrough, look installs, switches and removals) takes the same change lock for its write and answers 409 while a change holds it or one is pending, so a save answered "saved" is never switched over or put back. Every change of them starts from what's on disk, read inside the lock (Settings → Features, the first-run walkthrough and a setup merge into the switches as saved there, never the server's memory of them; removing a look clears the chosen look only when the file names that look). The lock is only tried, never waited on: a save turned away answers 409 at once. A look install checks for a held lock or a pending change before it downloads anything or tidies an earlier install's leftovers, and tidies them only inside the lock. With add-ons, the switches and chosen look on disk are checked again right before the change is written down (after the add-ons' checks) and once more right before the switch (after the wait for the guard); changed, nothing is switched and the change is settled as put back. A look already installed that the setup reuses is hashed again at both points, and its pinned commit read again; changed, nothing is switched. The running OS reads the switched-in files again rather than writing them a second time, and a staged look is copied file by file (a link, a hidden name or anything that isn't a plain file or folder in it stops the change before anything moves).
- **One change, the same safe way.** A template takes the same change lock as an add-on change or a core update (held from its first staged piece through the switch), and doesn't start while another change is pending or an interrupted one hasn't been put back yet. Its pieces are staged in the same private staging area, in the one folder named for its change. Its look and switches are put back like everything else: by the guard, or before the OS loads anything on the next start (`server/start.ts`). The journal is never trusted to say which data folder it's for either: whoever acts on it uses the data folder the journal sits in and refuses one that names another. With add-ons, it goes through the same staged check, guard and crash-safe switch as a single add-on install (any number of add-on folders in one change), and its look, chosen look and switches (`data/skins/<id>/`, `data/active-skin.json`, `data/features.json`, only those) ride in the same journal as data items, swapped beside themselves in the data folder, so a failed check, a stop part-way or a restart that doesn't come up healthy puts all of it back together. Without add-ons, the look and switches are switched the same crash-safe way and put back if the running OS can't take them up. Add-ons a template installs land on `addons/.catalog.json` with their own pins, so updates keep them like any other catalog add-on.
