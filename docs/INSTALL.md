# Your own OS

> Building an OS for someone else, start to finish (Hermes, their NAS, their sites, their agents' notes, updates):
> **docs/NEW-OS.md**. This page is the reference for what each setting does.
>
> Running Hermes already? The install command in the README does all of this for you. The steps here are for doing it by
> hand, with or without Hermes.

This repo is one core that more than one person can run. Each install has its own **name**, its own **look** and its own
**set of features**, and all three live outside the repo — in a config file and a skin folder — so pulling the core's
updates never conflicts with what's yours.

```
the core (this repo)              yours (outside it)
  server/  src/  docs/              ~/.config/<name>/config.json   who it is, what's on, where things are
  deploy/template/                  ~/.config/<name>/env           the login token and agent keys (mode 600)
  skins/example-soft/               ~/.local/share/<name>/         its data (notes, settings, indexes)
                                    <your skin folder>/            the look (docs/SKINS.md)
```

## What you need

- **A machine that stays on**: a Linux box or VM (systemd for running it as a service). A Mac works for trying it out.
- **Node 22.18 or newer** (24 LTS is a good choice) with npm, and **git**. The server runs TypeScript directly; there's
  no server build step.
- **A folder for the library**: where images, video, audio and documents live. A NAS share is ideal; a local folder is
  fine. Optionally one more folder whose subfolders are your projects.
- **Optional — a Hermes agent.** Crew (chat with your agent, rooms, search, approvals) talks to a Hermes API server on
  the same machine. Without one the OS still works; Crew just has nobody in it.
- **Optional**: `codex` / `claude` on the PATH (Studio image generation, prompt help, Motion), `ffmpeg`, Chrome (the
  streamed browser in Web), `yt-dlp` (YouTube downloads), a Whisper service (voice notes). Each area says what it's
  missing when you open it; switch off what you won't use (below).

## Install

```bash
git clone <the core repo> ~/bwos-core-tmp && ~/bwos-core-tmp/deploy/template/install.sh --repo <the core repo> --dir ~/bwos --name bwos --port 4100
# or, from a clone you already have:
deploy/template/install.sh --repo /path/to/the/core --dir ~/bwos --name bwos
```

`install.sh` is short; read it first. It checks the tools, clones (or fast-forwards) the core into `--dir`, runs
`npm ci`, the typecheck and the UI build, creates `~/.config/<name>/config.json` and `~/.config/<name>/env` **only if
they don't exist**, and writes a systemd user unit. It never uses sudo, never starts anything and never prints the
token. Run it again any time; it only repairs what's missing.

Then edit the config (next section) and start it:

```bash
systemctl --user daemon-reload && systemctl --user enable --now bwos
loginctl enable-linger "$USER"     # optional: keep it running while you're logged out
journalctl --user -u bwos -n 50    # its log
```

Open `http://<the machine>:4100` and log in with `BWOS_TOKEN` from `~/.config/bwos/env`.

By hand, with no service: `cd ~/bwos && set -a && . ~/.config/bwos/env && set +a && node server/index.ts`.

## The config

`~/.config/<name>/config.json`. The server reads it once at start, so restart after an edit. Start from
`deploy/template/config.example.json`. Only `host`, `port` and `library.root` are required.

### Who it is: `instance`

```json
"instance": { "product": "Kira OS", "owner": "Kira", "pronoun": "she" }
```

| Key | What it is | Without it |
|---|---|---|
| `product` | The OS's name: page title, login page, app name, notifications. | `My OS` |
| `owner` | Your first name: the greeting, your side of a chat, what agents are told. | the brand (`Owner` with no `instance` at all) |
| `brand` | The word in the title bar, and the name of the "everything" scope. | `product` without its last word (`Kira OS` → `Kira`) |
| `short` | The small tag after the brand in the title bar. | `OS` |
| `pronoun` | `he`, `she` or `they`: how the OS refers to you in what it tells agents. | `they` |
| `nav` | The sidebar's starting order, as view ids: `command`, `projects`, `agents` (Crew), `content`, `studio`, `library`, `files`, `office`, `finance`, `jot`, `school`, `pages`, `music`, `browser` (Web), `vault`, `settings`. The ones you list come first; the rest follow as usual. It's only where a new browser starts: dragging the icons (or Settings → Sidebar) changes it from there. On a phone the bar shows as many tabs as fit and **More** holds the rest, so put what you use most first. | the built-in order |

With no `instance` block at all it's a plain OS ("My OS", nobody's names). The owner's own OS sets one too, with
`"stock": true`, the flag for the lines written for his setup; never set it on anyone else's. Your agent's name comes
from `hermes.profiles`: the first one is "your agent" wherever the OS talks about it.

### What's on: `features` and `featuresLocked`

Every view and major area has a switch. `features` sets this install's defaults (everything is on unless you say
`false`, except School, which is off unless you say `true`); the owner changes them any time in **Settings → Features**, with no restart. A key listed in `featuresLocked`
stays what the config says and shows as locked.

```json
"features": { "finance": false, "content": false, "schedules": false },
"featuresLocked": ["vault"]
```

| Key | Area | Goes off with |
|---|---|---|
| `projects` | Projects and the scope picker | |
| `jot` | Jot: notes, tasks, reminders, clipboard | |
| `finance` | Finance and invoices | |
| `office` | Office: documents, spreadsheets, presentations and PDFs (fill and sign) | |
| `school` | School: classes and assignments from Canvas (**off** unless switched on) | |
| `pages` | Pages: Notion-style pages and databases, Import from Notion (**off** unless switched on) | |
| `music` | Music: songs from YouTube as tagged MP3s (for an iPod or Jellyfin): import a list, Download all (**off** unless switched on) | `youtube` |
| `crew` | Crew: the roster and agent chats | |
| `rooms` | Group chats | `crew` |
| `crewSearch` | Search across conversations | `crew` |
| `sendModes` | Send modes in the list beside a chat's Send button: Queue, Steer and Interrupt, Queue first, so a message sent while the agent is busy waits its turn | `crew` |
| `skills` | Crew → Skills: each agent's skills, how often each is used, which nobody has used in a month (read-only) | `crew` |
| `approvals` | Approvals | `crew` |
| `usage` | AI usage: what your agent's AI use would cost at API prices, against the plan its sign-in is on (the plan, its weekly limit) and what you pay. Needs your Hermes agent on this machine | `crew` |
| `schedules` | Schedules and cron alerts; New schedule, Pause, Resume and Run now on an agent's jobs | `crew` |
| `content` | Content studio | |
| `youtube` | YouTube downloads (they live in Content → Ideas) | `content` |
| `studio` | Studio: image generation | |
| `imageTools` | Studio → Image tools | `studio` |
| `motion` | Studio → Motion | `studio` |
| `voice` | Studio → Voice | `studio` |
| `library` | Library | |
| `files` | Files | |
| `web` | Web: sites and the streamed browser | |
| `vault` | Vault | |
| `terminal` | Terminals | |
| `spotify` | The Spotify bar | |
| `notifications` | The bell, banners and push | |
| `appLine` | Phones: the Baselyn app, connected to this OS (**off** unless switched on) | |
| `appLinks` | App Links: links your agents send open in the Baselyn app when tapped on a phone, in any app. Set to neither, it comes on **by itself** when the owner goes online for Messages through baselynos.app (Message Privacy says so) and a paired phone's app opens the links, and goes off again with Local; `true` or `false` here, or the owner's own choice in Settings, settles it ([ONLINE.md](ONLINE.md)) | `appLine` |
| `demo` | The demo-mode switch | |
| `review` | The overnight review on Command: each morning at `review.at` (default `"05:30"`), what's broken or wants a look | |

Command and Settings are always there. An area that's off isn't anywhere: no sidebar icon, no tab, no palette entry,
no link into it; its server routes answer 404 (`this feature is off on this OS`) and its background loops don't run.
Its data isn't touched, so switching it back on brings everything back. Saved choices live in the data folder
(`features.json`).

### How it looks: `skin`

```json
"skin": "~/Projects/kira-os/skin"
```

A folder with `skin.json`, `skin.css` and art: see **docs/SKINS.md**. Leave it out for the built-in look.

### Motion style: `studio.motion`

Studio → Motion has a model write a Remotion or HyperFrames composition and the OS render it. **How it designs** comes
from a *motion skill* per engine: a folder, outside the repo, that you name in the config.

```json
"studio": { "motion": { "skills": "~/kira-os/motion", "remotion": "remotion-midnight-plush", "hyperframes": "hyperframes-midnight-plush" } }
```

| Key | What it is | Without it |
|---|---|---|
| `skills` | The folder your motion skills are in. | `~/.hermes/skills/media` |
| `remotion` | The Remotion skill's folder name inside it. | `remotion-field-manual` |
| `hyperframes` | The HyperFrames skill's folder name inside it. | `hyperframes-field-manual` |
| `hyperframesBin` | The `hyperframes` CLI, if it isn't on the PATH. | `hyperframes` |

An engine whose skill isn't there is greyed out in Motion and says why. A skill folder holds:

```
remotion-my-style/
  SKILL.md       the style guide: the model gets all of it and is told to follow it exactly
  motion.json    what the OS needs to know about the style (below)
  reference/     the starter project every job begins as, with one worked example the model replaces
    src/index.ts  src/Root.tsx  …     Remotion: registers ONE composition "Main"; the server writes src/job.ts
    public/                           art the compositions can use
hyperframes-my-style/
  SKILL.md  motion.json
  reference/index.html                HyperFrames: root data-composition-id="main", timeline window.__timelines["main"]
  reference/vendor/gsap.min.js  reference/fonts/  reference/assets/
```

`motion.json`:

```json
{
  "name": "Midnight Plush",
  "short": ["Aubergine ground, cream text.", "Moves: POP, FLOAT, SQUISH — nothing else."],
  "contract": ["Build with src/brand.ts and src/components/Plush.tsx; keep the font imports in brand.ts."],
  "art": [{ "path": "brand/mascot.svg", "note": "The mascot — at most once per piece" }]
}
```

| Key | Required | What it is |
|---|---|---|
| `name` | yes | The style's name. The model is told "SKILL.md is the *name* style guide". One line, 60 characters at most. |
| `short` | yes | The style in 1–12 one-line bullets. They go into every job's brief, under "*name*, short". |
| `contract` | no | Up to 8 lines about *your* starter project: which files hold the tokens and components, which font imports to keep. The lines the server itself depends on are always added. |
| `art` | no | Up to 12 images that ship in `reference/public/` (Remotion) or `reference/assets/` (HyperFrames), each with a note saying what it is. The path is relative to that folder. |

It's checked strictly — a wrong type, an unknown key (except ones starting with `_`), a line over 400 characters or an
art path that isn't an image inside the skill makes that engine unavailable, with the reason shown in Motion. It's read
fresh for every job, so an edit needs no restart. A skill **without** a `motion.json` is treated as one of the owner's
Field Manual skills and gets his wording and the built-in art.

Only `remotion`, `@remotion/google-fonts` and `react` can be imported in a Remotion skill (that's the one shared
install, `server/motion-base/`); a HyperFrames skill carries its own `vendor/gsap.min.js` and font files, because
nothing is fetched at render time.

### Where things are

| Key | What it is |
|---|---|
| `host`, `port` | Where the server listens. `127.0.0.1` for this machine only (or behind a reverse proxy); `0.0.0.0` to reach it on your network. |
| `allowedHosts` | Every address you open it at, exactly as the browser sends it, with the port unless it's 80 / 443: `"my-vm:4100"`, `"192.168.1.20:4100"`, `"os.example.net"`. Anything else gets `403` (it's the DNS-rebinding guard). |
| auth token | `BWOS_TOKEN` in the env file, never in the config. The server refuses to start without one when it's reachable beyond this machine. |
| `library` | `root` (the folder), `inboxes` (names of `Inbox/<name>` folders to make: yours and each agent's), `sources` (folders to watch or capture from). |
| `projects.roots` | `[{ "path": "~/os-projects", "kind": "mine" }, { "path": "…", "kind": "client" }]`: each subfolder is a project. |
| `hermes` | `api` (the Hermes API server, e.g. `http://127.0.0.1:8642`) and `profiles`: `[{ "id": "default", "name": "Alix" }]`. Each profile's API key goes in the env file as `HERMES_KEY_<ID>` (`HERMES_KEY_DEFAULT`). One profile is a roster of one. |
| `workspaces` | Folders the Files view and the terminals can open. |
| `terminals` | `true` to allow real shells in the browser. They run as the server's user: treat them like SSH. |
| `sites` | A JSON file listing your own machines and sites for the Web view (start from `deploy/template/sites.example.json`). Without it the directory is empty. |
| `nas` | Your NAS share as this machine mounts it: `{ "root": "/mnt/kira" }`. Files offers it as a workspace while it's mounted; `protected` lists top-level folders Files never writes. |
| `studio.presets` | Your own Studio presets: `[{ "id": "sticker", "label": "Sticker", "prefix": "Die-cut sticker, thick white outline," }]`. The prefix goes in front of the prompt. |
| `office.saveTo` | The Library folder a new document, spreadsheet or presentation goes to when no project is in scope (default `Documents`). Saved signatures and the PDF signing certificate are this install's own: they live in the data folder (`office/`), never in the repo. |
| `studio.motion` | Where Motion's style comes from: see **Motion style** above. |
| `studio`, `jot`, `notify`, `content`, `youtube`, `finance`, `approvals`, `links` | Per-area settings; see `AGENTS.md` §4 for each. |

### School: `school`

For a student. Switch it on (`"features": { "school": true }`, or Settings → Features), then link Canvas in
**Settings → School**: an access token for everything, or only the calendar feed link for due dates. The Canvas address,
the token and the feed link are typed there, never put in the config.

```json
"features": { "school": true },
"school": { "root": "/mnt/nas/Kira/School" }
```

| Key | What it is | Without it |
|---|---|---|
| `root` | The folder the class folders live in: a path on the server (a NAS share is ideal). It has to exist already; if it isn't there (the share isn't mounted) School makes nothing anywhere until it's back. | The owner picks a folder inside one of the `workspaces` or a project folder, in Settings → School. |
| `fileHosts` | Extra hosts Canvas may hand file downloads and uploads to, e.g. `["files.myschool.edu", "*.s3.amazonaws.com"]`. | Canvas's own: the Canvas address itself, `*.instructure.com`, `*.inscloudgate.net`. |
| `syncMinutes` | How often to ask Canvas what's new. The owner can change it in Settings. | `30` |
| `maxFileMB` / `maxSyncMB` | The biggest file to download, and how much one sync may download before the rest waits for the next. | `50` / `500` |

Week folders are counted from the term's first day, Monday to Sunday, in `jot.timezone`: set that to where the student
is. What School keeps is in the data folder: `school.sqlite`, `school.json`, and `school-secrets.json` (the token and the
feed link; mode 600, never printed or sent back to the browser). The folder layout and the rules for agents are in
`AGENTS.md` §6l.

### Pages: `pages`

Notion-style pages and databases. Switch it on (`"features": { "pages": true }`, or Settings → Features); there's nothing
else to set. To move from Notion: Notion → Settings → Export → **Markdown & CSV**, include subpages, then **Import from
Notion** in Pages and pick the zip. With School on too, **Bring School into Pages** on the Pages start page makes Classes
and Assignments databases that stay in step with School. Everything is in the data folder (`pages.sqlite`). What agents
may read and write is in `AGENTS.md` §6o: only pages the owner shares with them.

### The env file

`~/.config/<name>/env`, mode 600. Never commit it, paste it or print it.

```
NODE_ENV=production
BWOS_CONFIG=/home/you/.config/bwos/config.json
BWOS_DATA=/home/you/.local/share/bwos
BWOS_UNIT=bwos
BWOS_TOKEN=<the login token>
HERMES_KEY_DEFAULT=<your agent's Hermes API key, if you have one>
```

## Updating

```bash
~/bwos/deploy/template/update.sh --dir ~/bwos --name bwos
```

Pull the core, rebuild, restart. Your skin and config are outside the repo, so nothing conflicts. It only ever
fast-forwards: if the clone has local changes it stops and says so. The new UI is built beside the running one and
swapped in only when the build succeeds.

By hand it's the same four steps:

```bash
cd ~/bwos && git pull --ff-only && npm ci && npx tsc --noEmit -p . && npx vite build && systemctl --user restart bwos
```

New features arrive switched on (unless your config says otherwise). Turn off the ones you don't want in
Settings → Features.

## Claude on your own computer

Once the OS is running, your own Mac's Claude can use its tools (add a task, file something, draft a post; it can add and edit, never delete, publish or pay):

1. In the OS: Settings → Sign-ins → Claude on your computer → **Connect a computer**.
2. Copy the line it shows, paste it into Terminal on the Mac, press Return. It works once, for 10 minutes. The Mac needs Node.js (nodejs.org).
3. When Terminal says Connected, start a new Claude session.

The Mac gets a key of its own, kept in its Keychain; the OS keeps only a fingerprint of it and lists the Mac under Connect a computer, where you can take it off. The Mac's own Claude Code and Codex use then shows under Crew → AI usage, as token counts only.

## Putting it on HTTPS

Browsers only allow the microphone, push notifications and "install as an app" on HTTPS. Put any reverse proxy in front
(Caddy, Tailscale Serve, nginx), keep the OS on `127.0.0.1`, and add the public name to `allowedHosts`. Every OS route
is under `/os/`, plus `/`, `/assets/`, `/icons/`, `/manifest.webmanifest` and `/sw.js`.

## Troubleshooting

- **It won't start: "this config exposes the app beyond this machine"** — `BWOS_TOKEN` is missing from the env file.
- **`403 forbidden` in the browser** — the address you typed isn't in `allowedHosts` (include the port).
- **"skin not loaded (…)" in the log** — the line says why; the OS runs with the built-in look meanwhile.
- **Crew shows nobody** — `hermes.api` is empty or not answering, or the profile's `HERMES_KEY_<ID>` is missing.
- **Something you don't use shows an error state** — switch that area off in Settings → Features.
- **School says "Canvas pointed to another address"** — Canvas sent a file download or upload to a host that isn't its own. If that host is your school's file storage, add it to `school.fileHosts`.
