# Updating Baselyn OS

On an installation that pulls its own updates, open **Settings → Updates** as the owner. Choose **Stable** for promoted releases or **Nightly** for more recent changes when both tracks are available. **Check for updates** fetches the latest list from the configured Git remote. Read the release notes, then choose **Update now**.

The badge beside the OS's name says which track you follow (`src/shell/TrackBadge.tsx`), and the map under **Update track** shows where both tracks and this OS stand (`src/lib/track-map.ts` works it out, `src/views/track-map.tsx` draws it). The track you follow and the version you run are separate facts: choosing a track moves nothing until an update runs, and going back to Stable from a newer Nightly leaves the OS as it is until Stable catches up. The status carries `tracks` (each track's newest version's day, and how many of its updates this OS doesn't have) and `nightlyAhead`, both read from the last check with no download of their own. With one published track, or an OS that's sent its updates, there's no map; the badge shows on any OS that updates itself, on a computer.

The updater runs as a separate user service so it can restart Baselyn. Save and commit local work first. It fast-forwards a checkout on the selected branch or merges changes into your own branch. A conflict stops the update. If a build or restart fails, it tries to restore the previous code, dependencies and UI and restart the service. Back up your settings and data separately.

A window that was open during an update keeps its old screens and shows **Refresh to update** (two arrows in a circle) at the top until it's refreshed. Nothing reloads by itself; words typed and not sent are copied first.

The status file is at `~/.cache/<name>-update.status`. The updater writes its log to `~/.cache/<name>-update.log`. If another machine manages your updates, ask its operator which track you follow.

## Update by itself

An install that pulls its own updates can take each new one without anyone pressing **Update now**. `deploy/template/auto-update.sh` (`test/auto-update.test.ts`) looks for something new on the track chosen in **Settings → Updates** (`--branch` while nothing is chosen there) and, when there is, runs `update.sh` with all its checks: a conflict stops it, and a failed build or restart puts the old version back. It's off until you put it on a timer, as the OS's own user (Linux, systemd):

```ini
# ~/.config/systemd/user/<name>-auto-update.service
[Unit]
Description=Bring <name> up to date by itself

[Service]
Type=oneshot
Environment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=%h/<name>-core/deploy/template/auto-update.sh --dir %h/<name>-core --name <name> --data %h/.local/share/<name>

# ~/.config/systemd/user/<name>-auto-update.timer
[Timer]
OnCalendar=*:20,50
RandomizedDelaySec=120
Persistent=true

[Install]
WantedBy=timers.target
```

Then `systemctl --user enable --now <name>-auto-update.timer` (and `loginctl enable-linger` so it runs while nobody is signed in). `node` and `npm` have to be on that `PATH`.

- **A version that failed or collided isn't tried again by itself**, so a bad build can't take the OS down every half hour. The next version is tried, and so is the same one once the code here has changed (a collision merged by hand). **Update now** always tries.
- **Is it still looking?** Every look that reached the remote writes `~/.cache/<name>-auto-update.seen` (`at`, `track`, `core`, `result=current|started|held`). Its age is how an operator tells "nothing new" from "stopped looking".
- **Turn it off:** `systemctl --user disable --now <name>-auto-update.timer`. Updates then wait for **Update now**, as before.

## Claude Code and Codex come along

After a good OS update, `update.sh` also brings Claude Code and Codex up to date on that machine (`deploy/template/agent-tools.sh`, `test/agent-tools.test.ts`).

- **Which version:** an install that follows a main server gets the versions that server runs itself (the deploy hook and `followers-check` send them as `BWOS_AGENT_TOOLS`), so a new release has run there first. A self-service install gets the ones in `deploy/template/agent-tools.versions`: raise them with a release.
- **What it touches:** only a tool that's already installed, the way it was installed (npm, Claude Code's own installer, or a Codex release folder with its checksum checked). Homebrew and system installs are left alone. It never goes back a version and never touches a sign-in.
- **A working agent comes first:** an npm update swaps files in place, so it waits up to 10 minutes for an agent that's working, then leaves the tool for next time. The other two keep versions side by side.
- **A bad release:** the new version has to start and say its own number, or the old one is put back. The OS update is already live by then and is never undone or marked failed for it.
- **Reading the result:** one line per tool at the end of the update's log. By hand: `deploy/template/agent-tools.sh versions`, or `update "claude=latest codex=latest" --dry-run`.
- An install picks this up from its second update on: the first one still runs the older `update.sh`.

## Update Conflict Radar (an install on a branch of its own)

An install that keeps its own work on a branch (for example `my-os-main`) merges every core update into it. When the core and that branch change the same lines, the update can't go in until someone merges it. The radar finds that **before** anyone presses Update now, and tells both the owner and every agent which files collide.

- **How it looks:** whenever the update status is read (Settings → Updates, the title-bar pill, agent health, `updates.status`, the overnight review) and an update is waiting on a branch of its own, the OS works the merge out in memory with `git merge-tree --write-tree -z` (the same check `update.sh` makes first; an install on any branch other than the one it updates from counts, as in `update.sh`, so a checkout on `stable` with the track switched to Nightly is checked too). It writes its new objects into a throwaway folder, so the install's working tree, index and object store are never changed, and every read passes `--no-optional-locks`. Nothing configured outside the repository is read (`GIT_CONFIG_NOSYSTEM`, `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_ATTR_NOSYSTEM`), every merge driver the repository configures is emptied for the look (`-c merge.<name>.driver=`: git can't run an empty command, so such a file counts as colliding) and renormalizing is off, so working out a merge never runs a command from the checkout. Git's exit 1 is a collision whatever it names: one with no file that can be shown still counts (and blocks Update now). A directory/file collision is shown by its real path (not git's `foo~<commit>`), a rename/delete by both names, and names are kept exactly (spaces, backslashes). The answer is kept per HEAD and update commit, so polling doesn't run git again.
- **What it keeps:** `data/update-conflict.json` (mode 600, written whole): the track, the branch, the update's ref, how many files collide, and for up to 40 of them up to 6 plain commit lines each from the core's side and from the branch's own side. Repo-relative paths only; commit lines without control or direction characters, secrets redacted. Read back only from a plain file (no link, 256 KB at most), written through an exclusive temp file; it counts only while the checkout's HEAD is the one it was worked out on (a merge made by hand silences it at once), and only the newest status look may write it. It's removed once the update would merge cleanly, or there's nothing to update. On git older than 2.38 (no `--write-tree`), or where a merge driver couldn't be turned off, it falls back to the files the last `update.sh` run named, only while that run was about this same branch, HEAD and core commit.
- **The owner sees:** the pill says **Update needs merge**, and Settings → Updates says the update overlaps their custom changes in N files and that the OS stays as it is until their agent merges it, with **Ask <agent> to fix** and **Copy note**. Update now isn't offered (it would stop before changing anything). One notification per new conflict, the owner's alone (remembered as sent only once it was really kept).
- **Agents see:** file names, branch names and commit lines are the repository's own text, so they're data in JSON fields only, never in a sentence an agent reads as an instruction. The note handed to them, the MCP start-up brief's `Update conflict:` line (read from the file only: no git at start-up), the health issue, the review's draft and the hook's output are fixed words with the count and "call `updates.status`". `updates.status` (`GET /os/api/agent/updates`, `bwos updates status`, MCP `bwos_updates_status`) gives the whole report, read-only, from the same look it settled on (release notes capped at 10, titles 120 characters, 12 notes of 160; cleaned and redacted). `health` (`bwos_health`) is degraded, with up to 15 paths in `updates.conflictFiles`. The overnight review lists it as something to fix, from a fresh look (a conflict merged since never comes back from an older run's file).
- **A local Claude Code session** (optional): `scripts/check-update-conflict.mjs` prints a short warning when there's a conflict and nothing when there isn't (no git, no network, always exits 0). In the install's checkout, `.claude/settings.json`:
  ```json
  { "hooks": { "SessionStart": [{ "hooks": [{ "type": "command", "command": "node scripts/check-update-conflict.mjs" }] }] } }
  ```
  It reads `--data`, else `BWOS_DATA`, else `~/.local/share/<unit>`, else the checkout's `data/`, and falls back to `~/.cache/<unit>-update.status` only for a known unit (`--unit`, `BWOS_UNIT`, a `~/<unit>-core` checkout), never another install's file. Either counts only while it's about the checkout's HEAD (`--repo`, else `BWOS_UPDATES_DIR`, else its own checkout; read from `.git`, not by running git).
- **Fixing it:** merge the core's branch into the install's branch keeping the core's changes and the install's own add-ons and skin (move colliding custom work into `addons/<id>/` or a skin where it can live), test, commit, rebuild and restart. The next status look clears the report.
