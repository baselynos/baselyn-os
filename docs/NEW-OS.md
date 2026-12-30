# Install Baselyn OS with Hermes Agent

```bash
curl -fsSL https://baselynos.app/install.sh | bash
```

The line runs [`deploy/get.sh`](../deploy/get.sh), which you can read first. It gets the code from
[github.com/baselynos/baselyn-os](https://github.com/baselynos/baselyn-os). To use your own copy, give it a Git repository
or bundle with a `main` branch:

```bash
bash deploy/get.sh --repo "/path/to/baselyn-os"
```

You need [Hermes Agent](https://hermes-agent.nousresearch.com/) on Linux, Mac or [Windows 11](#windows-11), a working model
in Hermes, and Git. On Linux you also need make, a C++ compiler and Python 3
(`sudo apt install build-essential python3` on Ubuntu or Debian). Run the command as the person who uses Hermes. Press Return to accept
the OS name and your first name. Without a terminal both defaults are automatic. Allow a few minutes for the build.
The installer checks for Node 22.18 or newer with npm, including in Hermes. If necessary it verifies and unpacks
its own copy under `~/.local/opt/baselyn-os`. It leaves your system tools alone.

- **First opening.** Your browser opens a private file with a ten-minute link. It signs you in once. If the browser
  doesn't open, open the file named in Terminal. Run the same install command again for a fresh link.
  After that, open it any time at the address setup printed, usually `http://127.0.0.1:4100`.
- **No screen.** Follow the line printed at the end from a computer on the same network with SSH access.
  It copies the private opening file and makes an encrypted connection to this computer. Keep that Terminal
  open while using the OS. Don't share the file. Both the OS and Hermes listen on this computer only.
- **Your agents.** The installer uses `HERMES_HOME` or your usual Hermes folder, discovers the profiles and connects
  Crew through the local gateway. It backs up changed settings in `~/.config/baselyn-os/backups` first.
  Existing API keys stay in place. Each agent also gets the OS's tools (`mcp_servers.baselyn` in its Hermes
  settings), so it can add a task, save a note or a file, and ask for your go. Its key to the OS stays in the OS's
  own env file. An agent sees the tools of the areas you have on, and can't delete, publish or pay with them. You'll see a message before a gateway restart. If Hermes wasn't running and has no
  service, Baselyn starts one for you. A gateway you started by hand is restarted in the background and stays yours.
  If an agent is in the middle of something, setup leaves Hermes alone and says to run the command again later.
  Run the command yourself in a Terminal window: an agent can't finish it from a chat, because Hermes restarts.
- **Your phone (Mac and Linux).** Connect both devices to the same private network. Open Settings → Phones and Alerts →
  Phones, choose Add a phone and scan the code with the Baselyn app. Compare the numbers on both screens before approving the phone.
  The phone service starts with the OS. It listens only on one private address of this computer. When the router
  gives the computer another address, the service moves to it by itself. On a Mac (and on Linux with Avahi) the
  phone also knows the computer by name and finds it again. Otherwise pair the phone once more, or give the
  computer a fixed address in your router.
  If setup can't find a private address or your Hermes version doesn't work with the bundled phone plug-in,
  you can still use Crew. Run setup again after reconnecting or updating. Each profile gets its own plug-in
  and key. Your existing streaming and cursor choices stay in place. You may see answers all at once.
- **Approvals.** A standard Hermes install uses its own approval rules: it asks in the chat before a command it finds
  risky. An agent can also put up a step or a question for you with the OS's tools. It waits under Needs You on Command
  and on your phone until you answer. Pairing a phone does not add a review step to outgoing messages. The OS Approvals page requires the separate `owner-action-center`
  plug-in, its request store and its approval transport. See `server/approvals.ts` for the integration.
- **Your settings.** The first install starts with Liquid Glass. Change the look and turn on other areas in Settings.
  The OS keeps settings in `~/.config/baselyn-os`, data in `~/.local/share/baselyn-os` and your files in
  `~/Baselyn Library` and `~/Baselyn Projects`. The OS starts with your Mac login or your Linux user services.
- **Updates.** Use Settings → Updates. Repeating the install command checks and repairs the local setup.
  The repository for the first download can also be set with `BASELYN_REPO`. For updates it must stay accessible.
- **Checks and removal.** Run `bash deploy/get.sh --check` to check without changing anything.
  `bash deploy/get.sh --uninstall` stops the installed services, restores the Hermes settings it changed and
  removes the downloaded code and the installed phone plug-in copies. The phone identity and pairings stay
  with your OS data. Add `--delete-data` to remove the OS data folder too. Settings, backups, Library
  and Projects stay in place. For a piped command use `bash -s -- --check` or `bash -s -- --uninstall` after the pipe.
  If setup stops, see `~/.local/opt/baselyn-os/install.log` and run the command again.

## Windows 11

1. Open PowerShell as administrator, run `wsl --install -d Ubuntu --web-download` and restart Windows if asked.
   Open Ubuntu from Start and choose a Linux username and password. If Ubuntu is missing after the restart,
   run the same command again. New installs use [WSL 2](https://learn.microsoft.com/windows/wsl/install).
2. In Ubuntu, run `sudo apt update && sudo apt install build-essential python3 git curl`. Follow the Linux instructions for
   [Hermes Agent](https://hermes-agent.nousresearch.com/) and check that your agent answers.
3. Paste the Baselyn install command above into Ubuntu. Keep an Ubuntu window open while using Baselyn OS.
   After a Windows restart, open Ubuntu again before visiting the address in your Windows browser.
   Phones can’t connect to Baselyn OS on Windows yet.

If setup asks for systemd, run `sudo nano /etc/wsl.conf` in Ubuntu. Under `[boot]`, put `systemd=true`
on its own line. Add the heading if missing. Save the file and your work in all Linux windows.
Run `wsl --shutdown` in PowerShell, then reopen Ubuntu and try again.

## Build an OS by hand

**If the command above worked, you're done.** This part is for building an OS without it, or for someone else.

The whole job, start to finish: from a fresh machine to someone's own OS, with their agent, their files, their sites and
their notes connected, and updates arriving from the core on their own. Each step says what to check before moving on.
`docs/INSTALL.md` is the reference for every config key; this is the order to do things in.

The pieces, and where each one lives on their machine:

```
Hermes (their agent)           ~/.hermes/                   the agent, its memory, its API on 127.0.0.1:8642
The OS (the shared core)       ~/<name>-core/               never edited there: updates overwrite it
Their settings and secrets     ~/.config/<name>/            config.json, env (600), sites.json, AGENTS.md, os-sheet.json
The OS's own data              ~/.local/share/<name>/       notes, settings, indexes (only the OS writes it)
Their files                    their NAS folder, mounted    Library, Projects, AI Agents, their notes
What their agents read first   ~/.config/<name>/AGENTS.md   pulled in by ~/.claude/CLAUDE.md and ~/.codex/AGENTS.md
```

Nothing of anyone else's goes onto their machine: no other person's keys, sign-ins, files or notes. Their accounts
(model plans, Google, Canvas, Spotify) are theirs to sign in to, with them there.

## 0. Fill in their OS sheet

Copy `deploy/template/os-sheet.example.json` and fill it in with them. It's the only place the answers live; the setup
in step 4 turns it into everything else. No passwords or keys go in it.

| Answer | What it is | Example |
|---|---|---|
| `name` | The short name: the service, the config folder, the data folder. Lowercase and dashes. | `sam-os` |
| `product`, `owner`, `pronoun` | The OS's name, their first name, and he / she / they. | `Sam OS`, `Sam`, `they` |
| `timezone` | Where they are: what "tomorrow at 9" means. | `America/Los_Angeles` |
| `port`, `addresses` | The port (4100) and every address they'll open it at, with the port unless it's 80 / 443. | `192.168.1.20:4100`, `samos.home.example` |
| `agent.name` | Their Hermes agent's name (its profile `default`). | `Nova` |
| `nas.root` | Where their NAS folder is mounted on the OS's machine. `library`, `projects`, `agents` are folders in it (defaults `Library`, `Projects`, `AI Agents`). | `/mnt/sam` |
| `memory.vault`, `memory.about` | Their notes (an Obsidian vault, a folder of Markdown) and a line or two about them for their agents. | `/mnt/sam/Notes` |
| `sites` | Their public sites (`"public": true`) and the machines at home (`"machine": "NAS"`): `{ name, url }` each. | `https://bakery.example` |
| `features` | Areas to start off or on (`docs/INSTALL.md`, "What's on"). Everything else starts as the core has it. | `{ "finance": false }` |
| `services` | Shared services on the home network, if they use them: Whisper (`whisper`), voice (`speech`), image tools, songs, and `gpuName`, what to call the GPU machine. Blank: that area is off or says what's missing. People, places and products voice typing should spell right are theirs to add later, in Settings → Voice → Names to Spell Right (`content.whisper.names` in `config.json` is only what that list starts as). | `http://192.168.1.30:8765` |

## 1. The machine

A Linux box or VM that stays on: Ubuntu 24.04 LTS, 4 cores, 8 GB of memory and 64 GB of disk is plenty. Make a user for
it (`sam-bot`), give it SSH with a key, and install what the OS needs:

```bash
sudo apt install -y git curl ffmpeg cifs-utils
# Node 22.18 or newer (24 LTS): from nodejs.org, or the one Hermes brings (~/.hermes/node/bin) after step 2
```

Optional, for the areas that use them: Google Chrome (the streamed browser in Web, PDFs of invoices), `yt-dlp` (YouTube
downloads), the `codex` and `claude` CLIs (Studio's helpers: they sign in with **their** plans, never anyone else's).

Check: `node --version` says 22.18 or newer; `git --version` answers.

## 2. Hermes: their agent

```bash
curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash
source ~/.bashrc
hermes setup          # their model and plan (their sign-in), the agent's name, the messaging they want
hermes gateway install && hermes gateway start
```

Then turn on its API for the OS, on this machine only. `setup.mjs --hermes-api` (step 4) does it for you: it adds these
four lines to `~/.hermes/.env` (backing the file up first) with a fresh key, and copies the key into the OS's env file.
By hand it's:

```
API_SERVER_ENABLED=true
API_SERVER_HOST=127.0.0.1
API_SERVER_PORT=8642
API_SERVER_KEY=<a long random key: openssl rand -hex 32>
```

then `hermes gateway restart`.

Check: `hermes gateway status` says it's running; `hermes` answers a "hello" as their agent.

## 3. Their NAS folder

Their files live on the NAS, in a folder of their own, mounted on the OS's machine. One folder, not the whole share,
and never anyone else's folder.

```bash
sudo mkdir -p /mnt/sam
sudo install -m 600 /dev/null /root/.smb-sam        # username=… and password=… lines: their NAS account
# /etc/fstab (one line):
//192.168.1.10/data-share/Sam  /mnt/sam  cifs  credentials=/root/.smb-sam,uid=1000,gid=1000,dir_mode=0700,file_mode=0600,iocharset=utf8,vers=3.0,nosuid,nodev,nofail,x-systemd.automount,_netdev  0  0
sudo systemctl daemon-reload && sudo mount /mnt/sam
mkdir -p "/mnt/sam/Library" "/mnt/sam/Projects" "/mnt/sam/AI Agents"
```

Write the share as `//<nas>/<share>/<Their folder>`: a `prefixpath=` option can mount the share's root instead (it did
once), so read the mount back before going on.

(`uid`/`gid` are the OS user's: `id -u`, `id -g`.) So the OS never starts while the NAS is away (it would see an empty
Library), give its service a guard once step 7 has made it: `~/.config/systemd/user/sam-os.service.d/nas.conf` with

```
[Unit]
After=network-online.target
[Service]
ExecStartPre=/usr/bin/mountpoint -q /mnt/sam
```

Check: `ls /mnt/sam` shows their folders, not the share's root; `touch /mnt/sam/.probe && rm /mnt/sam/.probe` works as
the OS's user.

## 4. The OS

First the core comes to their machine, the way its updates will (step 8): a bare repo there, and the deploying machine
pushes the core's tested main into it. Its public key goes in their `~/.ssh/authorized_keys` first.

```bash
# on their machine
git init --bare ~/git/bruce-works-os.git
# on the deploying machine (where the core's repo is)
git -C ~/git/bruce-works-os.git push sam-bot@192.168.1.20:git/bruce-works-os.git refs/deploy/main-ok:refs/heads/main
# on their machine
git clone ~/git/bruce-works-os.git ~/sam-os-core-tmp
~/sam-os-core-tmp/deploy/template/install.sh --repo ~/git/bruce-works-os.git --dir ~/sam-os-core --name sam-os --port 4100
rm -rf ~/sam-os-core-tmp
node ~/sam-os-core/deploy/template/setup.mjs --sheet ~/sam-sheet.json --dir ~/sam-os-core --hermes-api
```

`install.sh` gets the core, builds it, and makes `~/.config/sam-os/` with an env file holding a fresh login token.
`setup.mjs` reads the sheet and writes, never over a file that's there (a changed one goes beside it as `<file>.new`):

- `config.json`: their names, addresses, NAS folders, agent, time zone, sites file and switches;
- `sites.json`: the Web view's directory (step 5);
- `AGENTS.md`: the notes every agent on the machine reads first (step 6), and `~/.claude/CLAUDE.md` and
  `~/.codex/AGENTS.md` that point at it, if they aren't there yet;
- in the env file: the agent's key for the OS's tools (`BWOS_AGENT_KEYS`) and Hermes' API key (`HERMES_KEY_DEFAULT`),
  never printed;
- `~/.local/bin/bwos` and `bwos-mcp`, the OS's tools for agents, and `~/.local/bin/sam-os-update` (step 8);
- `os-sheet.json`, the sheet as used.

It ends with a numbered list of what's left. Run it again any time: it only fills in what's missing. Without `--sheet`
it asks the questions itself and saves the answers.

## 5. Their sites

`~/.config/sam-os/sites.json` is the Web view's directory: one group per machine, plus **Public · HTTPS** for what's on
the internet. The setup starts it from the sheet; add the rest there (`deploy/template/sites.example.json` shows every
field) or have their agent add them with `bwos sites add`. The OS checks every address about once a minute from its
machine. No passwords, tokens or secret paths: everyone signed in sees the file, and agents read it.

## 6. Their notes, and what their agents read

Agents do well when they know whose machine they're on and where things are. Three things carry that:

1. **`~/.config/sam-os/AGENTS.md`**, written by the setup: whose OS it is, the addresses, where the NAS folders and
   their notes are, how to use the OS's tools, and the rules (no secrets printed, nothing sent without their yes,
   ask before deleting). Edit it as their setup grows; it's theirs, and updates never touch it.
2. **Claude Code and Codex** on the machine read it through `~/.claude/CLAUDE.md` (`@~/.config/sam-os/AGENTS.md`) and
   `~/.codex/AGENTS.md`. If those files were already there, the setup says which line to add.
3. **Their Hermes agent**:
   - gets the OS's tools: `hermes mcp add sam-os --command ~/.local/bin/bwos-mcp`, then `hermes mcp test sam-os`
     should list the tools;
   - gets its own picture of them through `hermes setup` (which can import from `~/.claude` and `~/.codex`) and its
     `SOUL.md`: their name, what they do, the notes folder, the same rules.

Their notes folder (`memory.vault`) is theirs: agents read it for background and add to it only where they say.

## 7. Start it, and give it a name

```bash
systemctl --user daemon-reload && systemctl --user enable --now sam-os
loginctl enable-linger "$USER"
journalctl --user -u sam-os -n 50      # its log: "server on http://…"
```

Open `http://<the machine>:4100` and sign in with `BWOS_TOKEN` from `~/.config/sam-os/env`. Save that login in the
household's password manager, never in a note or a chat.

For the microphone, push notifications and "install as an app" it needs HTTPS: a local DNS name for it (Pi-hole, the
router) pointing at a reverse proxy (Caddy, Tailscale Serve) that forwards to the machine's port 4100 with a trusted
certificate. Add that name to `allowedHosts` in the config and restart.

Check: the login page shows their OS's name; Crew lists their agent, and a "hello" in a chat gets an answer; Files
shows "NAS · Sam"; Web lists their sites.

## 8. Updates from the core

Their OS follows the core: when the core's `main` passes its build, the machine that deploys it pushes main to theirs
and starts `~/.local/bin/sam-os-update` there (`deploy/template/update.sh`: fetch, merge, build, restart, and put
everything back if the build fails or the server doesn't come back).

The bare repo and the key are already there from step 4. What's left is one line in the deploying machine's followers
file (`~/.config/bruce-works-os/followers`):

```
sam-bot@192.168.1.20 git/bruce-works-os.git ~/.local/bin/sam-os-update
```

The next push to the core's main reaches them; the push output says `== follower … updating`.

The result of each update is `~/.cache/sam-os-update.status` on their machine (`state=ok`, or what stopped it); the
followers check reads it and says when one needs a hand. Their own settings, skin and data are outside the core, so an
update never touches them. If they get a branch of their own (their agent building on their OS), it gets main merged in
the same way.

## 9. Hand it over

- They sign in, on each of their devices, and add it to the Home Screen.
- They sign in to their own accounts where the OS asks (Settings → Sign-ins): the model plans for Studio's helpers,
  Spotify, Canvas. Never with anyone else's.
- Switch off what they won't use (Settings → Features).
- Their own Mac or PC: Settings → Sign-ins → Connect a computer, so their Claude there can use the OS too.
- Write down what's theirs and where: the machine, the NAS folder, the OS's address, who to ask.

## Remove an OS you built by hand

Use your installation's short name in place of `my-os`. To stop the service and keep your files, run

```sh
systemctl --user disable --now my-os.service
```

1. Back up `~/.config/my-os/`, `~/.local/share/my-os/`, your checkout and your project files. Protect the backup like a password.
2. If you registered the tools, run `hermes mcp remove my-os`. Remove only this install's entries from your agent instructions, its guide in `~/.hermes/skills/bwos-guide` and its shortcuts under `~/.local/bin` (`my-os-update`, `bwos`, `bwos-mcp`). Check for another install using them first.
3. Remove `~/.config/systemd/user/my-os.service`, then run `systemctl --user daemon-reload`. You can now remove the checkout. Remove the backed-up config and app data folders only if you also want to erase local settings and records. Keep Hermes and your original files.
4. Disconnect any remote integrations separately. Removing the local app doesn't recall shared copies or remove online accounts.
