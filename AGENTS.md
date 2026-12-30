# OS Core — Operating Guide for Agents

This machine runs the owner's own self-hosted copy of OS Core. **This install belongs to its owner** — you do not need upstream approval to build add-ons, customize skins, toggle features, or restart the owner's service on this machine.

Read `~/.config/<name>/AGENTS.md` (written at setup) for the owner's name, service name, file paths, and personal rules.

---

## 1. Check what is already built first

Before designing or building a dashboard, portal, document/PDF/invoice tool, media pipeline, note/task store, or agent UI:

- Call **`bwos_capabilities`** (over MCP) or run **`bwos capabilities`** (CLI), or inspect `src/lib/instance-defs.ts`.
- Areas marked **`on`** are already live — call their tools via `bwos-mcp` / `bwos` CLI instead of rebuilding them.
- Areas marked **`off`** are already built — the owner can switch them on in **Settings → Features** with no code changes.
- Standalone apps and projects connect to the OS via **Projects** (`projects.handoff`, `projects.tasks.*`, `projects.links.*`, `projects.decisions.*`, `checks.push`), **Web** (`sites.add`), and **Library** (`library.*`).
- Every project has a shelf: log every publish with `projects.posted.add`, check `projects.made.list` before making new assets, and hand the owner a file's preview link (`projects.files.latest`, the handoff's Latest Files) instead of a raw `.md` path. `projects.skills.list` says which skills the project uses.

---

## 2. How to customize without breaking core updates

This OS follows the same model as a plugin-based agent runtime: keep the core clean so upstream updates merge in cleanly, and keep all personal work in your own branch, add-ons, and skins.

1. **Work on your own local branch (never `main`):**
   - `install.sh` creates a local branch named `<name>-main` (for example `my-os-main`). Commit your custom work there.
   - Leave `origin/main` as the upstream core release track. When the owner clicks **Settings → Updates → Update now** (or runs `deploy/template/update.sh`), the updater fetches `origin/main` and merges it into your local branch cleanly.
2. **Build new features as add-ons (`addons/<id>/`):**
   - Read **`addons/README.md`** for the 4-file contract (`addons/defs.ts`, `addons/client.ts`, `addons/ui.ts`, `addons/server.ts`).
   - Putting custom features in `addons/<id>/` instead of editing core files (`server/index.ts`, `src/App.tsx`, `src/lib/store.tsx`) lets core updates apply with zero merge conflicts.
   - Add-on feature switches and sidebar entries work immediately — nothing in the core locks or restricts custom add-ons.
3. **Customize look and branding with a skin (`docs/SKINS.md`):**
   - Keep custom CSS, logos, fonts, colors, and portraits in a skin folder outside this repo and set `"skin": "/path/to/skin"` in `~/.config/<name>/config.json`.
   - Core updates never touch your config, skin, or data folders.

---

## 2b. UI rules (build every screen from the shared parts)

Every screen, core or add-on, is built from the same parts so buttons, titles, dialogs and lists look and behave the same everywhere and skins reach all of them. Don't redesign, and don't draw your own versions.

- **Components** (`src/components/ui.tsx`): `PageHead` (the top of a page, inside `<div className="page">`), `ToolHead` (the bar on top of a full-height tool), `Sec` (a section heading), `Button` (`kind` default / primary / ghost / danger, `size` sm / md / lg), `IconButton` (its `label` is required), `LinkButton`, `Seg`, `Tabs`, `Switch`, `Field`, `Empty`, `EmptyLine`, `Loading`.
- **Dialogs** (`src/components/Dialog.tsx`): `Dialog`, `Drawer`, and `useConfirm()` / `usePrompt()` instead of `window.confirm`, `prompt` or `alert`. On a phone a dialog is a bottom sheet. **Pictures and video full screen:** `MediaViewer` (`src/components/MediaViewer.tsx`). **Right-click menus:** `openMenu` (`src/components/ContextMenu.tsx`).
- **Classes** (`src/styles.css`): `.panel` / `.panel-body`, `.card`, `.list-row` (`-main`, `-title`, `-meta`, `-acts`), `.empty-line`, `.search-field`, `.chip`, `.label`. Your own CSS lays things out (grid, gap, width); it doesn't restyle a shared control or invent its own button, tab, switch, chip, modal or menu look.
- **Tokens only:** colours from the theme tokens (`--bg-*`, `--text-*`, `--line*`, `--signal*`, `--alert*`, `--ok*`), corners from `--radius-*`, sizes from `--title-size`, `--gutter`, `--ctl-h*` and friends, layers from `--z-*` (the list is in `docs/SKINS.md`). No hex or `rgb()` colours in a view's CSS. One phone breakpoint: 700 px (`usePhone()` in `src/lib/viewport.ts`).
- **The guard:** `node --test test/ui-guard.test.ts` counts hand-made parts in `src/` and in every `addons/<id>/`. Counts may only go down; a new file must be clean, and a failure names the shared part to use. An add-on written before the guard records its starting counts once with `UI_GUARD_SEED=addons/<id> node --test test/ui-guard.test.ts` (into `addons/<id>/ui-guard.baseline.json`). See `addons/README.md` for a copy-paste screen.

---

## 3. Where every piece lives

| Piece | Where | Notes |
|---|---|---|
| Core checkout + your branch | `~/<name>-core` | Work on `<name>-main`; keep core files clean. |
| Config | `~/.config/<name>/config.json` | Outside git. Edit in place, then restart the service. |
| Secrets | `~/.config/<name>/env` (mode 600) | **Never print, paste, or send** any token or key from here. |
| App data | `~/.local/share/<name>/` | Owned by the OS server; updates never touch it. |
| Agent CLI & MCP | `~/.local/bin/bwos`, `~/.local/bin/bwos-mcp` | Uses the owner's local agent key from `~/.config/<name>/env`. |
| Update status & log | `~/.cache/<name>-update.status`, `~/<name>-update.log` | Plain-English status shown in **Settings → Updates**. |

---

## 4. Applying local changes

After building or updating an add-on on your local branch:

```bash
npm run check                        # typecheck + lint (0 errors)
npx vite build --logLevel error      # rebuild UI bundle
git add -A && git commit -m "Describe your change"
systemctl --user restart <name>      # restart the owner's OS service
```

Verify the server came back healthy:

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:<port>/os/login
```

---

## 5. Pulling core updates

The owner can update from **Settings → Updates** (**Check for updates** → **Update now**), or you can run:

```bash
deploy/template/update.sh --dir ~/<name>-core --name <name>
```

- Uncommitted changes pause the update safely without touching anything.
- If a merge conflicts with custom edits, the merge is aborted automatically and the running OS stays untouched.
- **Update Conflict Radar:** on a branch of your own, the OS works out every waiting update's merge in memory first (read-only `git merge-tree`). When the core and your branch change the same files, `health` is degraded (the paths in `updates.conflictFiles`), your MCP session brief carries an `Update conflict:` line with the count, and `updates.status` (`GET /os/api/agent/updates`, MCP `bwos_updates_status`; also `data/update-conflict.json`) lists each file with what the core and your branch each changed. Call it before editing or merging those files. To fix it, merge `origin/<track>` into your branch keeping the core's changes and your add-ons and skin, test, commit, rebuild and restart. Optional for a local Claude Code session: a `SessionStart` hook running `node scripts/check-update-conflict.mjs` (docs/UPDATES.md).
- If a build or restart fails, the updater rolls back code, dependencies, UI build, and service automatically.

---

## 6. Hard safety rules

1. **Never print, log, or send secrets** from `~/.config/<name>/env` or `~/.hermes/.env`.
2. **Never pass `process.env` to child processes** in `server/` or `addons/`. Always pass `env: childEnv(...)` (or `terminalEnv()` for terminals) from `server/child-env.ts` — `test/child-env-guard.test.ts` enforces this.
3. **Draft before sending externally:** never send emails, posts, messages, or payments without the owner's explicit yes.
4. **Add-on boundaries:** core files never import inside `addons/<id>/` directly — only through the four lists in `addons/` (`test/addons.test.ts`).
5. **Plain English on screen:** keep UI labels, notifications, and error messages readable for non-technical users (no raw git hashes or raw stderr).
