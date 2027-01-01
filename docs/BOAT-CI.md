# The whole suite on rented machines (boat.dev)

`scripts/check-suite-boat.mjs` checks one commit on several throwaway [boat.dev](https://boat.dev) machines at once, for when your own test machines are busy or you have none. Each machine runs `deploy/gate.sh` on its share of the test files, and every machine is deleted when the check ends.

It uploads your code to another company. Read **What leaves your computer** first.

## Set it up

1. Get a boat.dev plan. These machines are made for CI and need the $20 a month plan or higher; the free trial doesn't include them.
2. Make an API key that can only make, use and delete machines: `boat api-key create bwos-ci --preset ci --ttl 90d`, or in their dashboard. Without `--ttl` a key stops working after 30 days.
3. Save it where only you can read it. This asks for the key without showing it:

   ```bash
   mkdir -p ~/.config/bruce-works-os
   (umask 077; read -rs KEY; printf '%s\n' "$KEY" > ~/.config/bruce-works-os/boat-api-key)
   ```

   `BOAT_API_KEY` in the environment works too, and wins. The script never prints the key and sends it only to the boat.dev API.
4. See what a check would do. This sends nothing and needs no key: `scripts/check-suite-boat.mjs --dry-run`

## Run it

```bash
scripts/check-suite-boat.mjs
```

Commit first: only the commit is sent and checked. The last line is `== suite check: PASSED …` (exit 0) or `== suite check: FAILED …` (exit 1).

| Option | What it does |
| - | - |
| `--dry-run` | Shows the commit, whether it may be sent, and the split. Calls nothing. |
| `--shards <n>` | How many machines, 1 to 12. Default 4. |
| `--files-from <path>` | Runs only the test files in this list, one per line. Each must be in the commit. |
| `--passed-out <path>` | Adds each test file that passed to this list, also when the check fails, so a later run can skip them. |
| `--allow-dirty` | Starts with uncommitted changes around. They are neither sent nor checked. |
| `--from-check-suite` | For `scripts/check-suite.sh`: no invoice-print files and no last line, only the result of each machine and the exit code. |
| `--setup-template` | Saves a ready-made machine. Optional, see below. |

A test file that fails gets one more try by itself, and the result names every file that needed it. The files in `BWOS_SUITE_EXCEPT` (the two invoice-print ones) don't run there: on a Mac with packages installed they run on the Mac, and anywhere else the last line says they weren't run.

## Settings

Put them in the environment or in `~/.config/bruce-works-os/boat.env`, one `NAME=value` per line. The environment wins.

| Setting | Default | What it is |
| - | - | - |
| `BWOS_BOAT_SHARDS` | `4` | Machines per check |
| `BWOS_BOAT_SIZE` | `default` | `small`, `default`, `large` or `xlarge`. The last two need a bigger plan. |
| `BWOS_BOAT_JOBS` | the gate's own (4) | Test files at once on each machine |
| `BWOS_BOAT_MINUTES` | `45` | Time limit for the tests on each machine. Never more than the next one less 10 minutes. |
| `BWOS_BOAT_TTL` | `3600` | Seconds until a machine stops by itself, 900 to 21600 |
| `BWOS_BOAT_TEMPLATE` | what `--setup-template` saved | The saved machine to start from. Empty: a plain one. |
| `BWOS_BOAT_ALLOW_PRIVATE` | off | `1`: send a commit with private add-ons. Covers the next one too. |
| `BWOS_BOAT_ALLOW_HOUSE` | off | `1`: send a commit that carries the house files |

## What leaves your computer

Everything git tracks in the commit, packed with `git archive`, and nothing else: no `.env`, no `data/`, no untracked file, no history. The machine gets none of the secrets saved in your boat.dev account either (`noEnv`).

Two kinds of commit are refused before anything is sent:

- **Private add-ons.** A commit with any folder under `addons/` is somebody's own OS, not the core. Check it on your own machines, or set `BWOS_BOAT_ALLOW_PRIVATE=1`.
- **House files.** A commit with `deploy/vm/core-house-only` is the maker's own repo. It has no private add-ons, but it does have the files that list keeps out of the public release, such as family pages. Set `BWOS_BOAT_ALLOW_HOUSE=1` if you're fine with sending those.

A list given with `--files-from` doesn't change this: the whole commit is sent whatever is run.

**Real network addresses and names are swapped for made-up ones before the commit is sent.** List yours in `~/.config/bruce-works-os/boat-swaps`, one `real = made-up` per line, each side the same length:

```
# my network
192.168.50. = 192.168.70.
198.51.100.7 = 203.0.113.44
# my family
Marisol = Theresa
marisol = theresa
```

The swap is made in the packed copy only, in every file, docs and tests alike. Your repo doesn't change. The list stays on your computer: never commit it. A commit with `deploy/vm/core-house-only` isn't sent without the list, nor when an address from `deploy/vm/core-leak-patterns` is still in the copy. In new docs and tests, write made-up addresses (`192.168.50.x`) to begin with.

**What should never go at all stays home.** List it in `~/.config/bruce-works-os/boat-keep-home`, a file or a folder ending in `/` per line. With ` = <file>` a stand-in goes in its place, such as a plain picture for a portrait (a file beside the list, or a full path):

```
addons/our-money/
docs/FAMILY.md
public/brand/owner.jpg = plain.jpg
```

An add-on on the list comes off the add-on lists in the copy, so the rest still builds, and its tests run on your computer as part of the same check. That needs this folder to be on the commit being checked, with its packages installed; otherwise the check says which files were NOT run.

boat.dev runs its machines in Europe. It says it erases a deleted machine's files in the background, aims to keep command output for 24 hours, and keeps billing and machine records longer. Their page: [data retention](https://docs.boat.dev/data-retention).

## What it costs

boat.dev bills by the second, from making a machine to deleting it. In December 2026 a CI machine of the `default` size was $0.0035 a minute, so four of them for 10 minutes is $0.14, out of the time the plan includes. The $20 plan allows 12 starts a minute, 60 an hour and 200 a day, and each machine is one start. Current numbers: [pricing](https://docs.boat.dev/pricing.md).

Machines are deleted however the check ends: passed, failed, or stopped with Ctrl-C or a `kill`. If this computer loses power or the script is killed with `kill -9`, they stop by themselves after `BWOS_BOAT_TTL`. If one can't be deleted, the output says `COULDN'T DELETE` with its id; delete that one in the dashboard.

## The ready-made machine (optional)

A plain boat.dev machine already has Chrome and ffmpeg. Each check adds Node 26 itself, so you can skip this.

`scripts/check-suite-boat.mjs --setup-template`, run once, makes one normal machine, puts Node 26 and Playwright's Chromium on it, saves it under the name `bwos-ci`, writes that name to `~/.config/bruce-works-os/boat-template-id` and deletes the machine. It sends no code. Later checks start from the saved one.

Saving a machine needs the $100 a month plan. If the `ci` key isn't allowed to save, use a key with more rights for this one command. To go back to plain machines, delete `boat-template-id`.

## When it goes wrong

| It says | Do this |
| - | - |
| `no boat.dev API key` | Step 3 above |
| `403 ci_needs_plan` | The account has no paid plan yet |
| `429 rate_limited` or `limit_reached` | Too many starts or machines at once. Use fewer shards, or wait. |
| `401 unauthorized` | The key is wrong or has run out. Make a new one. |
| `sandbox … wasn't ready after 300s` | Try again. `BWOS_BOAT_READY_SECONDS` waits longer. |
| `Chrome doesn't start here` | The lines above it say why. The browser tests need it, so the check fails rather than skip them. |

`test/check-suite-boat.test.ts` runs the script against a stand-in for the boat.dev API.
