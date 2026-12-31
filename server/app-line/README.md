# Phone requests in Bruce Works OS

The owner enables **Phones** in Settings → Features. The switch starts off.
Settings → Phones shows the line's status and uses it to create a code,
approve or refuse a waiting phone, and disconnect a paired phone.

## Connect a line service

Use the line release's `home/README.md` to provision its identity, state,
Hermes profiles and transport. These steps are for an approved installation
using the repo's systemd user units.

1. Prepare both compatible releases under the same Unix account. Keep the
   existing `features.appLine` off while setting up. Back up the OS config
   named by `BWOS_CONFIG` in `~/.config/bruce-works-os/env` (the VM uses
   `~/.config/bruce-works-os/config.json`). If updating an existing line, back
   up its config and use the line's SQLite backup instructions. Keep its
   identity, keys and database with the installation.
2. Create a private sockets directory, for example
   `install -d -m 0700 "$HOME/.local/state/bwapp-line/sockets"`. Use the
   expanded absolute path in both JSON configs, with `os.sock` and
   `admin.sock` under that directory. The listeners create the mode-0600 socket
   files. Keep both sockets and the hand-off outside `/tmp`; the line unit uses
   a private `/tmp`. Set `appLine.osSocket` / `appLine.adminSocket` in the OS
   config to the same paths as `osSocket` / `adminSocket` in
   `~/.config/bwapp-line/config.json`. Set `appLine.uploadSpool` to that
   config's absolute `handoff` path and each Hermes profile's
   `BWAPP_LINE_HANDOFF` to the same path. Keep them on the same local volume.
   The line creates its hand-off directory mode 0700. Leave
   `appLine.maxUploadBytes` unset or `0` for no per-file ceiling. Set
   `appLine.transcript` to the optional transcript service's base URL.
3. Put the same two independent 32-byte lowercase hex keys in the OS env
   file `~/.config/bruce-works-os/env` and the line env file
   `~/.config/bwapp-line/keys.env`, both mode 0600. Generate each value with
   a secure generator such as `openssl rand -hex 32`. `BWAPP_ADMIN_KEY`
   authenticates the Settings client to `/internal/os/v1`.
   `BWOS_APP_LINE_LOCAL_KEY` authenticates the line to `/os/api/app-line/local`.
   Use distinct values from the other line, Hermes and OS login keys. Keep
   them out of JSON, command arguments, logs and shell history.
4. Install the Hermes adapter and configure its profiles using
   `hermes-plugin/INSTALL.md` in the same bw-app release. Set each profile's
   `BWAPP_LINE_URL`, `BWAPP_LINE_KEY`, `BWAPP_ALLOWED_USERS` and
   `BWAPP_LINE_HANDOFF` as described there, then restart the configured
   profiles after authorization.
5. Point the OS unit at the prepared OS release. Its VM template uses
   `~/bruce-works-os` as the working directory. For the line, point
   `~/.local/share/bwapp-line/current` at the prepared release and place the
   line's `home/deploy/bwapp-line.service` in `~/.config/systemd/user/`.
   Make sure Node 22.18 or newer is on the line unit's PATH. Run
   `systemctl --user daemon-reload` if a unit changed. Then run
   `systemctl --user restart bruce-works-os.service` so the OS reads the new
   config and key, followed by `systemctl --user enable --now bwapp-line.service`
   (or `systemctl --user restart bwapp-line.service` if already running). Turn on **Phones**
   in Settings → Features. If this install sets it administratively, enable
   `features.appLine` in the OS config and restart only the OS. Check Settings
   → Phones for “The phone line is running.” From the line release's `home/`
   directory, run the health check below. Check OS reachability and the
   expected number of Hermes profiles. Pair and
   approve a test phone, then check Today and a talk before pairing the owner.
6. Turning **Phones** off in Settings → Features stops access to OS features.
   Phones can still reach agents. To stop phones reaching agents, stop the
   phone line with `systemctl --user disable --now bwapp-line.service`.
   To keep OS access off across restarts, set `features.appLine` to `false`,
   add `appLine` to `featuresLocked`, and restart the OS. Keep the database,
   hand-off and keys for later use. For full removal, follow the Hermes
   adapter's removal and restart steps in `hermes-plugin/INSTALL.md`.
7. The OS deploys from main. To roll back the OS code, revert the phone
   integration on main and ship the revert through the normal authorized
   main deployment. Leave Phones off during rollback. Keep the line's
   identity, state and hand-off if talks must remain available.

```sh
BWAPP_CONFIG_PATH="$HOME/.config/bwapp-line/config.json" \
  BWAPP_ENV_PATH="$HOME/.config/bwapp-line/keys.env" npm run health
```

Each peer proves possession with a fresh challenge and HMAC before exchanging
requests. The exchange follows the `bwapp-local-v1` contract in the line's
`home/README.md`. The shared secrets stay with the two processes. The OS's TCP
listener has no phone link upgrade.

The line handles its own Noise sessions, devices, talks, `boot.osState`, and
`os.state`. The OS accepts one authenticated Unix socket caller and trusts the
device IDs it supplies. A device must boot on each new socket. Removal aborts
that device's work. Cancellation of one request leaves the socket available
for other work. Closing the socket aborts all of its remaining work. OS
actions that already committed remain saved.
General OS downloads use 65,536-byte chunks and reply with `end: true` when no
bytes remain. The line repacks the bytes into the phone's smaller frames.

For the OS link, give the line service access to only the shared private
socket directory and its two sockets, and read/write access to the dedicated
hand-off directory and its children, including `exports/`. The line also
needs its own release, config and private env, its own SQLite state directory,
and read-only access to the configured Hermes `profiles[].state` DB files
and their SQLite WAL/SHM siblings. The OS writes the Library through its own
process. The line needs no access to the OS config/env, NAS Library, OS data
directory, or other parts of the Hermes home. Hermes reads attachments from
the shared hand-off and keeps its own approved access to any Library paths.

Empty `appLine.adminSocket` and `appLine.osSocket` values select the in-process directory and Hermes
talk fallback. `appLine.routes` and `appLine.relay` belong to that fallback.
A configured line that fails to answer shows “The phone line isn't running.
Phones can't connect right now.” in Settings. The directory stays with the
line when it is unreachable.

### Agent cards

With Crew on and an agent on the roster, boot includes `agentCards`. On
`agents.card`, the OS reads that profile's description, saved agent notes,
skill descriptions, and default model. The description and notes keep the
agent's wording, Markdown, code blocks, links, and paths. The OS normalizes
line endings, removes bidirectional marks and other controls, and redacts
secret-shaped values.
Long text starts with up to 8 KiB inline. The OS reads up to 1 MiB of each
description or notes file and 8 KiB of each skill file. If the description
or notes exceed that limit, the card and its file tell the owner that the
rest is on the OS. The file reference opens the cleaned text up to that
limit for that device through `files.open`, even when Files is off.
If the profile text changes, opening the card again refreshes the reference.

The card's `brain` feeds the phone's model chip (`brain.ts`). It is read
from the profile's own settings file each time the card is asked for: the
model in plain words with its maker's tag, and the effort when the file
sets one (the model's own level first, then the profile's). With no model
on file there is no `brain` and the phone shows no chip. It is read only.
`models` and `efforts` list just what is in use, and `agents.card` with
`set` is refused in plain words unless it names what is already on. A
phone message reaches Hermes as plain words, never as a command, and some
hosts keep that settings file under a lock of their own, so the OS has no
safe way to change either yet. `talk` is accepted and not used: an app
talk has no model of its own.

Install the line release that supports `agentCards` before deploying this
OS branch. That release accepts `agentCards` in boot, forwards `agents.card`
to the OS, and validates the card response. The contract requires peers to
ignore unknown features. Older line releases may reject the boot response.

Rooms save completed messages and the current speaker. They have no step
history tied to a reply. The direct talk fallback has coarse counts and
labels, with no retained timeline of step starts, finishes and outcomes.
The OS leaves `steps`, `Talk.work`, `Steps.now`, and `Steps.open` unset.

### File a received attachment

Set `appLine.uploadSpool` to the absolute path of the line's dedicated
received-file directory. After all bytes are on disk, the authenticated line
socket can send `{id, device, fileUpload:{key,source,name,agent,project?}}`. Use an
absolute `source` inside that spool, a file `name`, the agent's profile ID, and
the OS project ID when the talk is scoped to a project. Keep the source file
unchanged while waiting. The OS opens it once, walking down from the hand-off
one folder at a time without following a link, and from then on reads only
that open file, never past the size it had when opened. Every folder on the
way and the file must belong to the OS's account with no access for anyone
else and no setuid, setgid or sticky bit (the line makes folders 0700 and
files 0600), and the file must be a regular file with one link. A link
anywhere, a second hard link, a FIFO or a device is refused as not
available. A file that grows during the copy can be retried once it settles.
The OS streams the upload into the agent's `From <owner>`
Library inbox or the project's `Assets` folder. The OS publishes an assembled
file with a hard link when the mount supports it. Otherwise it exclusively
opens a free name and streams the copy there. A reply `{id,device,path,libraryPath,size}`
supplies the lasting absolute path for the agent. On failure, the reply is
`{id,device,error:{kind,say,permanent}}` and the original stays in the spool.
`permanent: true` means the file cannot be saved as requested, such as a
missing upload, an unacceptable name or folder, or too many files with that
name. `permanent: false` means the line can retry with the same key and
source, such as when the Library is offline or full, or a read fails
temporarily. Once filed, retries return the original path, even after an OS
restart.
After 30 days, a compact record still prevents duplicates. An interrupted
exclusive copy can briefly appear in the Library. Cleanup removes incomplete
copies it can identify and keeps completed copies for retry.

For the authorized installer, set `LIBRARY_ROOT` to the live mounted Library,
then run this check. It touches only its own scratch folder. A refused link
means that mount will use the exclusive-copy path.

```sh
test -d "$LIBRARY_ROOT" && ( d=$(mktemp -d "$LIBRARY_ROOT/.bwos-line-check.XXXXXX") && trap 'rm -f -- "$d/source" "$d/link"; rmdir -- "$d"' EXIT && : > "$d/source" && ln -- "$d/source" "$d/link" )
```

### Send from the OS to an agent

Today answers with words and recordings sent to an agent use `agent.say`.
The owner-authenticated `POST /os/api/app-line/agent/say` also accepts
`{agent,text,key,talk?,files?}`. Use the same key and content to retry the
same message. The line saves the turn before the OS gets its receipt, and
can deliver it to Hermes while the OS is offline. The line can ask the OS to
stage any supplied OS file references under `handoff/exports/`. The OS clears
that copy after the receipt and prunes abandoned exports after 24 hours.

### What an agent stops to ask in a phone talk

An agent can stop before a step for the owner's yes. The line sends the OS the
whole list of what waits each time it changes, and once on every link:
`{t:"agent.asks",asks:[{agent,id,talk,command,description,at,expires,whole}]}`.
`line-asks.ts` hands it to `server/chat-approvals.ts`, which holds these beside
the questions asked in the OS's own chats, so Today, Approvals, Needs You and
the notice are the same for both. One that leaves the list is over. A dropped
link changes nothing: the agent still waits, and the next link tells the list.
The owner's answer goes back as
`{t:"agent.answer",id,agent,talk,ask,choice}` with `once` or `deny`, and the
line says `{t:"agent.answer.result",id,ok,taken}`. `taken:false` means that
question wasn't waiting any more. Only the line's own link carries these, never
a phone's frames. `whole:false` is a step the line or the agent couldn't give in
full, or one with nothing in it to read: it can only be told no. The line may
give the rest of that step on a later list, and it is filled in then with no
second notice. `more:true` beside the list says more wait than it had room for:
then none that's missing is over. All of it needs Approvals switched on. An older line never sends
the list.

### Folders the line can also write

The line can create, rename and replace anything in the hand-off and in the
private sockets folder at any time. So the OS never uses a name there twice.
It opens the configured folder, checks that open folder (a 0700 folder of
this account at exactly the configured path, with no link on the way), and
reaches everything below it one name at a time from an open folder, never
following a link (`handoff.ts`; `/proc/self/fd/<fd>/<name>` stands in for
`openat`, so this needs Linux). A folder swapped for a link makes the step
fail instead of landing elsewhere. Every handle belongs to one piece of code
and is closed only after its last use. Files are copied handle to handle
(`server/copy-handle.ts`), never through a stream that could close a
descriptor behind its handle. Neither the phone nor the OS in the browser
opens a file in the hand-off or the sockets folder by its path, from a chat
link or a Files workspace. The line serves its own files. The OS's socket is
probed, replaced, bound and made 0600 only from the sockets folder's handle,
and a start that fails leaves no listener and no open handle. The line's
socket is opened by handle before the OS connects.

Off Linux (an owner developing on a Mac) the OS starts as before. The phone
sockets use the earlier by-name code, marked in `local.ts` as the development
path, which is not hardened against a line that rewrites the sockets folder.
The phone line itself runs only on Linux. Settings → Phones, pairing, talks,
Today, recordings and voice work as before. Two things don't. A phone
attachment is never filed into the Library: the line is told "Saving phone
files to the Library isn't set up." and the file stays in its talk. A file or
a recording sent from the OS to an agent fails with "Sending OS files through
the phone line isn't set up." The tests that need the hand-off are skipped
there, saying why.

Exports stay where the line already looks:
`<handoff>/exports/<32 lowercase hex>/<name>`. The OS makes `exports` (0700)
if it's missing, then a new `<hex>` folder (0700, which must not exist yet),
then `<name>` (0600, exclusively), writes and syncs it through that handle,
and replies with the path. It never writes by path, so a swapped `exports` or
`<hex>` folder makes the export fail instead of writing outside the hand-off.
This keeps the line and the Hermes plug-in unchanged. Staging outside the
hand-off would have needed a new read-only mount for the line and a copy
instead of its rename, for the same result.

What the line and the plug-in can rely on:

- The line keeps moving the file out with one rename into
  `profiles/<profile>/in/<id>/` (`home/src/spool.ts` `promote`) before it
  answers the send. A link or a folder of its own at `exports` or at a
  `<hex>` folder makes the OS refuse later exports.
- The OS removes a `<hex>` folder after the line answers that send, whatever
  the answer, and its hourly sweep removes `<hex>` folders older than 24
  hours. Both remove only the entries in `<hex>` itself, then `<hex>` if that
  empties it. They never follow a link and never remove a sub-folder. A link
  in `exports`, or anything the line puts in a sub-folder, stays for the line
  to remove.
- A file the line asks the OS to file must have one link. That is rare to
  miss. The current line names every received file `attachment.<ext>`, which
  is the name the plug-in uses, so the plug-in never adds an alias. Only two
  cases have a second link:
  - The line crashed between saving the message and removing its
    `uploads/<id>` link. The line's sweeper removes that link after 7 days,
    and filing then works.
  - A receipt from a line release before `attachment.<ext>` names that the
    plug-in already aliased (`describe` in `hermes-plugin/bwapp/handoff.py`).
    That file is never filed.

  The file stays in its talk. The OS marks this as a final refusal so the line
  can stop retrying that filing request.
- The Hermes plug-in reads only what the line moved into
  `profiles/<profile>/in/`, so it changes nothing.

The OS upload store checks free disk at `upload.begin`. `appLine.maxUploadBytes`
can set a per-file ceiling in bytes. Zero or absent leaves the ceiling unset.
The OS never decides whether it can receive an attachment by looking at its
extension or media type. Files the OS cannot preview get a download card,
with the same blocked-path checks as previews.

### Recording privacy

Recording summaries and to-dos are off by default. The owner can turn them on
in Settings → Phones, or set the install's default with
`appLine.summarizeRecordings`. The setting says **Send recording transcripts
to your AI helper to write summaries and to-dos. The helper may be an online
service.** With it off, the OS still saves a transcript and speaker labels.
The phone receives the `recordingSummaries` capability in boot when allowed.
Recordings with notes include `notesBy` when the writer is known. `rec.get`
includes `summaryNote` when summaries are off or the helper could not write them.
The owner can read notes and the marked transcript or play audio in
**Settings → Phones → View recordings**.
Use **Who writes the notes** to choose an available helper. Automatic uses
Codex, then Claude, then an available crew agent. Codex and Claude get only
the recording data and keep no conversation. Crew agents know the owner's
work and keep the conversation. A saved choice that becomes unavailable
can be changed in Settings before trying again.

Notes include speaker names and audio timestamps, marks, gaps, the kind of
recording, the call app and any thoughts saved by the owner. For recordings
whose transcript exceeds the helper's input limit, the notes say they cover
the first part. The full transcript remains available. `rec.thoughts` saves
the owner's words, and `rec.rewrite` uses the existing transcript to write
notes again without processing the audio.
The recording page shows how long transcription and notes took and who
wrote the notes. If the helper fails or takes five minutes, the transcript
is still ready and the recording says to choose **Rewrite notes** to retry.

`rec.discuss` sends an owner message with one attachment through the existing
`agent.say` and `fileExport` exchange. The attachment contains the notes and
full speaker-labelled transcript. The line's `home/src/phone.ts` needs to
forward `rec.thoughts`, `rec.rewrite` and `rec.discuss` to the OS.
`home/src/os-shapes.ts` needs to accept `{}` for the first two and `{ talk }`
for `rec.discuss`, using its existing Talk check. It also needs to pass
through the OS's `recordingSummaries` capability at boot. Use the file
handoff deadline for `rec.discuss` in `home/src/os.ts`. The Hermes plug-in
can use its existing support for file attachments.

**Who writes the transcript of a recording** defaults to Home. Home recording
transcription, voice enrollment and phone dictation use loopback or a private
IP in `appLine.audioHosts`. List the literal IPs for `appLine.transcript` and
`content.whisper.url`. The audio requests reject redirects. Prefer the
service machine's Tailscale IP for encryption in transit. Plain LAN HTTP
works when the owner explicitly lists that private address. Home tries the
voice service for speaker labels, then approved Whisper, which marks its
single “You” speaker label as a guess.

Settings → Phones offers xAI to the owner when the OS has the same Hermes
Grok sign-in setup as Studio → Video (`studio.video.xai`). The owner can go
back to Home at any time. The choice is saved with the notes switch in
`data/app-line/recording-settings.json`, and `appLine.recordingTranscript`
can set the install's default. The choice applies when a recording starts
processing. Phone dictation and Talk it out still use Whisper.

The xAI helper uses the Hermes sign-in. Before it sends any audio it checks
that xAI takes the sign-in (the same question Settings → Sign-ins' Test asks:
a made-up clip id, where 404 means taken) and refreshes it once if xAI says
401; a check that gets no clear answer leaves it to the upload. Each part's
audio goes up at most once per run: a 401 on the upload itself ends xAI for
that try. It sends one audio part at a time with speaker diarization on. The voice print, owner
ID and recording marks stay at home. Speaker numbers are local to each upload.
Room voices are labelled “Person 1”, “Person 2” and so on. An explicit mic
side is labelled “You”, and the other side and untagged phone-call tracks
use “On the phone” labels. The OS adds each part's offset and marks the
matching lines. Headphone and echo processing are features of the home
service. The owner can rename voices as usual.

The OS accepts up to 128 MiB per recording, within xAI's published 500 MB
per-file limit. xAI lists no duration cap for file uploads, so the OS
keeps each part intact even for longer recordings. If xAI can't return a
timed transcript for any part within the ten-minute recording deadline,
the home pipeline handles the whole recording. A private fallback flag
records the change, and a busy home service stays in the existing retry
queue. This preserves edits and leaves note rewrites on the saved transcript.

**If home can't listen, use xAI.** On an OS with that Grok sign-in, with Home
chosen, a recording that neither the voice service nor plain Whisper could
transcribe goes to xAI once for that try, and never a try in which either home
service said it was busy: busy is not down (build 10 review, 2026-12-02). The switch sits under the Home / xAI choice in Settings → Phones and
is on until the owner turns it off (`xaiWhenHomeDown` in
`recording-settings.json`). A `recording-settings.json` that is there but
can't be read, isn't the settings' shape or holds none of the settings (`{}`,
`{"schema":2}`) fails closed, with a plain warning in the log: the switch reads
as off, the source as Home and notes as off, until the owner sets them again;
only a missing file keeps the defaults, and a file with some of the settings
keeps the defaults for the rest (the switch on where it isn't written). The row is marked before the audio is sent
(`xaiFallbackPending`), on this path and when xAI is the chosen source, so a
restart mid-send or a busy home service stays at home, and a recording that
already went to xAI as its source never goes again in the same try. An
automatic retry or Try again is a new try and may send it once more.
`transcriptBy: "xai-fallback"` on the stored row records it; the phone never
sees it. Home's steps share one deadline per try: ten minutes plus half the
audio's length, never over 45 minutes (`homeDeadline`), for the voice service
and plain Whisper together. The services only answer when they're done, so a
stalled tunnel looks like a slow answer; with a deadline each, a 31-minute
recording once waited 51 minutes. Before the OS waits on either service it
asks its `GET /health` for up to 5 seconds (`readiness` in `transcript.ts`;
the voice service answers `{ ok, busy }`, helios-whisper `{ ok, model }`).
Only a connection that can't be made (refused, no route, no such name, no
connection within 4 seconds) is down: the OS goes straight on (voice → Whisper
→ the xAI fallback or a failure with the automatic tries) without sending the
audio there. 409 or `busy: true` is busy. Anything else (a 502 / 504 from a
gateway in front of it, a slow answer, a dropped connection, no such check, an
odd answer) says nothing and the usual upload goes ahead: a busy service behind
a gateway can look like any of those.

Busy is busy on the uploads too, on both paths: a 409, or `busy: true` in the
answer whatever its status, from the voice service or from plain Whisper
(`WhisperBusy` in `server/talk.ts`, the line's `busy` in `whisper.ts`). A busy
home service is asked again every 15 seconds, for at most 30 minutes in one try
(`BUSY_LIMIT`, `busySince` on the row, kept through a restart). After that a
busy voice service is passed over for plain Whisper (a `transcriptFallback`);
busy Whisper, or Whisper failing after a busy voice service, is a failure with
the automatic tries, the next of which asks home again. Neither sends the audio
to xAI.

**Try again.** A recording that failed while being transcribed, with every
audio part still on the OS, is tried again by the OS at about 10 minutes,
30 minutes, 2 hours and 6 hours after each failure, then no more (`RETRY_AFTER`).
The plan is kept on the row (`autoRetries`, `retryAt`), so a restart keeps it
and runs a try that came due while the OS was down. While one is planned the
phone sees `Recording.retryAt`. `rec.retry` (feature `recordingRetry`) and
**Try again** on the recording's page in Settings → Phones → View recordings
start one now and the count over. That page looks again by itself while a
recording is on its way (every 2 s, 5 s while it's being transcribed) and while
the OS's own try is planned (a second after `retryAt`, every 30 s until then,
every 10 s once it's due; `nextLook` in `src/lib/recording-text.ts`), so it
doesn't keep saying a recording failed once that try worked. A look that fails
(a restart, a dropped connection) keeps the page as last seen and looks again
on the same schedule (`lookAfterError`); only a first look that fails says
"Couldn't load recordings". Only the phone that made the recording can
ask; only a `failed` recording with its audio can be tried (otherwise: "It's
already being worked on.", "This recording already finished.", "The audio for
this recording is no longer on your OS."). A recording that couldn't be read
at all (a broken part, a wrong format) is not tried by itself. The line needs
to forward `rec.retry` (`{}`) and pass `retryAt` through on `Recording`.

`rec.end` is taken once: after the first accepted end (the recording is
`working`, `failed` or `ready`), a replay of it, such as a phone that lost the
first answer, answers `{}` and changes nothing. It never starts a failed
recording again; that is `rec.retry`'s. A recording has one timer at a time
(its planned try, or the next round with a busy voice service). A planned try
whose start can't be saved is looked at again a minute later, and a failure
whose next try can't be saved still runs that try, so a timer never goes while
`retryAt` says a try is due. That try is a new one all the same: the failure is
kept in memory, and the try's start is written down (one more in the count, the
last try's xAI mark gone) before it starts, never taken up from the stale
`working` row the failed save left.

Suggested replies are off by default and have a separate owner setting in
Settings → Phones. It says **Send the last few messages of a talk to your AI
helper to suggest replies. The helper may be an online service.** The OS
only sends those messages with the setting on. Phones receive the existing
`suggest` capability in the OS boot response when the setting is on. The
line caches that response until its OS socket reconnects. Turning the setting
off immediately stops the OS from sending talk text for new suggestions.

### Money imports from the phone

the owner loads the three ChatGPT money exports (accounts, transactions,
recurring bills) on the Finance tab; the phone can do the same (feature
`financeImport`, listed only while Finance is on). The phone sends each file
with `upload.begin` `for: "finance"`: a `.csv` name, a mime of `text/csv`,
`text/plain`, `application/csv`, `text/comma-separated-values`,
`application/vnd.ms-excel` or `application/octet-stream`, and 20 MB at most.
`finance.locked` says whether a Finance PIN is set. Then `finance.import`
`{ files, pin?, commit }` with 1 to 3 of that phone's own transfers, read as
UTF-8 text, answers `{ summary }`, exactly what the web import's `importCsv`
returns (`FinanceImportSummary` in `protocol/messages.ts`). `commit: false`
is the preview: nothing changes and the uploads stay, so the same ids commit.
`commit: true` imports, writes the same audit line as the web
(`bwos_finance_import`), and removes the uploads.

Before a preview or a commit reads anything in, two things are turned away
with `failed`, and the uploads stay: a file that isn't UTF-8 ("“name.csv”
isn't UTF-8 text. Export the file again as UTF-8 and try again."), and two
exports of the same kind ("“a.csv” and “b.csv” are both transaction exports.
Import one of each kind at a time."; the web import says the same, as a 400).

A commit saves a receipt in the import's own SQLite transaction
(`bwos_import_receipts`), keyed by a hash of the phone and its sorted
transfer ids. A commit with the same ids from the same phone within 24 hours
(the phone lost the answer) gets that first import's summary back, imports
nothing, and removes the uploads if they're still there; a preview never
uses a receipt. Older receipts are cleared at the next commit. A money upload
not imported expires an hour after it was last used (a preview counts).

With a PIN set, every call (preview and commit) must carry it, checked by
`finance-lock.ts` `check()`: the same five tries and 15-minute wait as the
Finance tab's unlock, shared with it, with no session. A wrong PIN answers
the tab's own words ("That's not it. 4 tries left."); the wait is `busy`
("Too many wrong tries. Wait 15 minutes."); none is "Enter your Finance PIN."
and isn't counted. The PIN is never logged, kept or put in an answer. The
wrong tries and the wait are kept on disk (`data/finance-lock-tries.json`,
600), so a restart mid-wait still waits, and a caller who has to wait is
answered before the PIN is hashed. The lock fails closed: a
`finance-lock.json` that is there but can't be read, isn't JSON or doesn't
hold a PIN hash makes `finance.locked` answer `{ locked: true }` and
`finance.import` answer `failed` "Finance's lock can't be read on your OS.
Check it on the OS." (with or without a PIN, and no try is counted); only a
missing file means no PIN.

This is the owner's alone. A phone is paired only by the owner's own Approve
in Settings → Phones (`phonesOwner`: no agent key, family or team sign-in), and
the OS socket takes only the line's private key, so every paired device is
the owner's. The line needs to forward `finance.locked` and `finance.import`,
pass `upload.begin` `for: "finance"` to the OS, and never write the PIN to its
own logs.

### Android app updates

An Android phone's Settings → App updates asks the OS for a newer build of the
app (feature `appUpdate`, method `app.update`; the app's
`docs/ANDROID-UPDATES.md` is the contract, `app-update.ts` the code). The OS
offers only what the owner put in one folder, and nothing else:

```text
<OS data>/phone-app/android/
  latest.json                 { "versionCode": 20, "versionName": "0.1.0", "file": "<name>.apk",
                                "sha256": "<64 hex>", "notes": "..." }
  <name>.apk
  <name>.apk.sha256           a `sha256sum` line: "<64 hex>  <name>.apk"
```

- `boot` always lists `appUpdate`. The phone sends `{ platform: "android",
  versionCode, versionName }`; another platform is refused as `off`, a build
  number outside 1 to 2,147,483,647 or a bad name as `failed`.
- The answer is `{ offer: null }` when the folder or any file is missing,
  `latest.json` isn't whole JSON (16 KB at most) or has a field the phone
  wouldn't take (the same rules as the line's `appOfferIs`: `notes` 1 to 500
  characters, line breaks fine, no other control characters; `sha256` 64 hex
  characters, any case), its `versionCode` isn't greater than the phone's,
  the `.sha256` isn't one line for that file or names another digest than
  `latest.json`'s `sha256`, or the APK isn't 1 byte to 250 MB or doesn't
  match them. (`sha256` in `latest.json` is the OS's own rule, beyond the
  app's suggested folder: an APK and `.sha256` put in under a file name
  already in use, before their `latest.json`, are never offered with the
  older build's numbers and notes.)
- Nothing is read through a link: `phone-app/android` must be exactly that
  folder under the data folder (the data folder itself may be a link), and
  each file is opened with `fence.ts`'s `openChecked` (no link anywhere in the
  path, a plain file with one name, not one of the OS's private files), right
  in that folder. The file name in `latest.json` is a bare `*.apk` name.
- **Reading a release.** Each file's stamp (which file it is, its size and its
  modified and changed times, from its own open descriptor, one name only) is
  taken before it is read and checked again after. The APK is read to its end
  and hashed; its stamp right before the first byte must be its stamp after
  the last, or the phone is told "The update on your OS changed while it was
  being checked. Check for the update again." Right before the offer is made,
  `latest.json`, the `.sha256` and the APK are each opened again and must
  still be exactly what was read (the same answer otherwise), so a release
  put in place part-way can't pair one build's numbers and notes with
  another's bytes.
- **Time.** The line gives `app.update` 5 seconds. One ask, from its start
  (the small files too), waits at most 4: past that the phone is told "Your
  OS is still checking the update. Try again in a moment." A read of the APK
  that was started goes on, and its SHA-256 is kept by its stamp, so the next
  ask has the answer at once. At most 2 APKs are read at once (an ask for one
  already being read waits on that read); a third is the same "try again".
  Each ask counts until its reads really end, answered or not: with 4 going
  on (2 from one phone), a new ask is told the same "try again" before
  anything is read, so asking again and again can't pile up reads.
- **Offers.** `{ versionCode, versionName, size, sha256, transfer, notes? }`.
  `transfer` (32 hex) is made for the asking device only, and ends when that
  device's session on the OS ends (the line cancels it or hangs up), when the
  device boots again, and after 30 minutes without a pull. Each phone keeps
  its two newest (a third ends its oldest); the OS keeps 32 in all, and with
  all 32 in use (after the idle ones go) a new ask is told "Your OS is sending
  as many updates as it can right now. Try again in a moment." rather than
  ending another phone's download.
- **Pulls.** Exact 64 KiB parts (`seq * 65536`), the final one `last: true`;
  any `seq` at or past the end is `{ end: true }`, on the development socket
  too (other downloads there keep their empty last part). Each part opens the
  file again with the same checks, and its descriptor must show the hashed
  file's stamp before the part is read and after, or the transfer ends: "The
  update changed on your OS while it was downloading. Check for the update
  again." Another device's pull is refused like a transfer that isn't there.
- **A phone that reconnects.** The line lets no phone pull before its own
  session's `boot` (bw-app `packages/line-protocol/src/host.ts`), but it boots
  each device on the OS once per OS connection (`home/src/os.ts`
  `ensureBoot`): a phone reconnecting while the line's socket to the OS stays
  up doesn't reach the OS as a new `boot`, so its earlier transfers last until
  it asks again (two per phone), 30 idle minutes pass, or the line hangs up.
  Ending them with the phone's line session needs the line to tell the OS.
- **Boot count.** Each phone has a count that goes up when it boots on the OS
  and when a session of its ends (the line cancels it or hangs up; index.ts
  `sessionFor`). An offer is made, and a part handed over, only when the
  phone's count is what it was when that ask or pull came in and its session
  hasn't ended: an offer still being worked out across a boot makes no
  transfer ("Your phone connected again while the update was being checked.
  Check for the update again."), and a part read across one is refused like
  a transfer that's gone.

## Phone pages

`os.areas` lists the OS's places (never its switches) with each one's shelf, a fact for its row and whether it has a
phone page; `os.page` sends one page as a download for the asking phone. The list of places, the kit every page is
built on, how to add an area's page, the rules for its buttons and words, and how to print a page as JSON without a
phone are in `pages/README.md`.

## Local development

Use a scratch OS config and data directory with made-up data. With Phones
enabled, both line sockets unset, `NODE_ENV=test`, `BWOS_APP_LINE_DEV=1`, and a
separate 32-byte lowercase hex `BWOS_APP_LINE_LOCAL_KEY`, the development peer
can authenticate on `data/app-line/sockets/os.sock` using the same HMAC exchange.
Use `/os/api/app-line/local` as the WebSocket resource on that Unix socket.

The test caller sends the following local frames:

- `{ id, pair: { code, deviceKey, deviceName, platform }, verifiedKey }` uses
  the QR code and the public key the caller has already authenticated. The
  response carries `{ id, device, paired: { deviceId, status, check, expires } }`.
  While waiting, only `{ id, pairStatus: { device, verifiedKey } }` can check
  the result. The owner compares the check code in Settings and approves or
  refuses the new phone there.
- `{ device, route?, req }` dispatches a vendored protocol request. Begin with
  `boot` for each device on each connection. Replies use `{ device, res }` and
  events use `{ device, event }`. A removal event closes the logical device
  session.
- `{ id, device, chunk: { transfer, seq, data } }` uploads a recording chunk
  as base64. The reply's `next` is the next sequence number to send.
  `{ id, device, offset: transfer }` queries progress and
  `{ id, device, finish: transfer }` finalizes an upload. Both return
  `next` and `done`. General uploads must be finalized and match the declared
  byte count before a request uses them.
  `{ id, device, pull: { transfer, seq } }` returns base64 `data` and `last`.
  `{ id, device, range: { transfer, offset, length } }` reads `length` bytes
  (1 to 1 MiB) from any `offset` of the same transfer, for the home's direct
  route to play a video with HTTP Range: it returns base64 `data`, `total`
  (the file's whole size) and `last`. It is the same checked transfer as
  `pull` (Files and the area switches asked again, the file reopened and
  checked on its descriptor, ended for good once the file changes); a read
  past the end is empty and `last`. An app update is never read this way.
  This framing is specific to the local test socket.

## Trust boundaries

The line service verifies the phone's static key in its sealed handshake
before assigning a device id. The OS takes the device identity from the
authenticated outer frame and feeds it into the common gate in `index.ts`.
Upload cursors, recording operations and events, download IDs, and Library
filing are scoped to that device. Reverse `fileExport` requests are bound to
the agent and file refs of a pending owner send. Today and Jot remain shared OS views.
The Unix socket rejects browser-originated and forwarded upgrades and has
frame and concurrency limits. The relay and sealed handshake live in the line
service.

Device private keys are generated and kept by phones. The file
`data/app-line/identity.key` holds the local OS identity. Device records hold
public keys only. Pairing codes have 192 bits of entropy, live in memory as
hashes, expire in two minutes, and can be used once. Issuing a new one supersedes the
old one. Closing the pairing panel invalidates its offer and waiting request.
If the browser disappears before it can deliver the close, the two-minute
expiry still applies. Waiting devices have no data access and are discarded
on restart. The owner compares the independently displayed six-digit code
before approving. A shared attempt limit throttles guesses. Revocation removes the
key, invalidates the session, and blocks future requests and chunks. Operations
already accepted by Hermes or another service can still finish.

Identity, device records, recordings, uploads, tab settings and send receipts use a
private data directory. The entire OS data directory is refused on workspace,
Library and linked-file previews. File downloads repeat the source and live
feature checks. Raw paths supplied by the caller cannot open files. Transfers
are bound to the authenticated device and their purpose. Finishing an upload
removes its chunks. Successful sends discard pasted text, and successful
voice typing and enrollment discard their samples. A staging upload expires
a day after it was last used (a part sent, finished, or the file read), a
money export (`for: "finance"`) an hour after; an expired id is refused
("Start the upload again.") and removed when it's used, and a sweep at start
and every hour (the "Phone upload cleanup" loop, `phone-uploads`, which runs
with the Phones switch on or off) removes every phone's. A part taken on the
older chunk path counts as use, so an upload still arriving never expires. A
folder whose record is missing or damaged goes a day after the folder was last
touched, unless a send receipt still names it, and never stops the sweep or
another upload (`server/app-line/upload-store.ts` holds the one set of uploads
and receipts both use). The send receipt keeps attached
files available from their talks outside the staging quota. Phone approval requires the current
reviewable details to have been sent in Today for that session. If the OS cannot
show the complete preview or verify referenced material, the decision to Allow
must happen in the full OS. The card fields a newer app draws (`exact`, `why`,
`here`, `where`, `expires`) only say the same thing in pieces: `exact` is sent
under the very rule that lets a yes through, and only when every text that
names the command gives the same whole one (the plugin's indented block, closed
by the end of the text or a line at the margin); a request that can't be reviewed
on a phone says `here: false` with a plain `where` line, and an older app still
reads the whole request in `detail`. `more` is never sent, because the OS's own
Approvals screen offers Approve once and Deny and `approvals.decide` takes only
those. A go ask with a file or a link in its one line is `here: false` like one
with a file in the rest. A question is covered as one text, as before; only an
app that asks `today.get` with `v: 2` gets its one line in `title` and the rest
in `detail`, and only when covering changed nothing. Any other app gets the
whole question in `title`.

`jot.list` answers in parts: under 400,000 bytes and 200 jots at most, so one
answer always fits the line. When more remain, `next` is a place in the list's
order as it stood at the first ask (kept in memory for ten minutes; `jots.ts`),
so later parts repeat nothing and miss nothing whatever was added, pinned or
ticked since. A place that is no longer kept (an OS restart, a long wait)
answers "out of date" and the phone starts from the top.

A jot change from a phone (`jot.tick` with `text`, `kind`, `when`, `pinned` or
`remove: true`) is a write and goes through the Jot module's own `update` and
`remove`. `jots.ts` checks the kind, the words, the time (an ISO time with its
offset, or words Jot's own parser reads; a reminder's must be after now, with
none of Jot's own minute of slack) and that
the jot exists first, and refuses in plain words. Deleting needs `remove: true`
with no other change. A jot whose words were redacted on the way to the phone
can't be rewritten from it, so the covered copy never replaces the real one.
Pictures kept on a jot open through `files.open` for that device like every
other ref: the path comes from Jot's own table, the picture must still be on
that jot, and it can't be sent on to an agent from the phone.

The Hermes fallback saves a pending receipt and waits for the stream to open
before acknowledging the message. A definite refusal on the first try clears
the receipt. A refusal on a retry leaves the first try pending.
Transport errors and timeouts leave it pending. A retry looks for the matching
saved user turn after the recorded message id, including compression
continuations. If needed, it waits one second and checks again. If the result
is still unknown, it resends once with the same message id and shows “We
couldn't confirm the first try, so this was sent again.” A later retry can
confirm a match in history. HTTP acceptance and Hermes' state database can
still disagree during that window. Durable downstream idempotency belongs to
the always-on line service and its Hermes bridge.

The fallback passes phone attachments as private paths for Hermes to read on
the same host. Long pasted text is sent as one turn in text parts within the legacy
gateway's request limit. The recording store keeps both sides of computer
calls with their individual offsets and capture details. The transcript
service receives two adjacent inputs with their kinds, sides, offsets and
audio hints. If the installed service rejects the hint fields, the adapter
retries with the kinds, sides and offsets. The manifest schema has no fields
for the recording app or the reason for a gap. The OS retains those details.

## Checks for an approved test install

- Use a scratch talk with made-up words and an image. With a test proxy,
  drop the chat response after Hermes accepts a long pasted message with
  the image. Resend with the same key and compare the returned id with the
  pending receipt. Check that `alreadyAccepted()` finds the actual Hermes
  user row and only one user turn appears. Repeat with text split across
  several parts. Compare counts and ids without logging image payloads.
- In a scratch talk, run Suggest with a cold helper and again with it warm.
  Check that a short suggestion appears within the 20-second helper budget
  and that the screen shows no model name.
- On another test install with no saved feature override, leave
  `features.appLine` unset or set it to `false`. Sign in as its owner and
  check that Settings has no Phones page and `/os/api/app-line/devices`
  returns 404. The Phones toggle in Settings → Features should be off.

For the scratch integration test, point `BWOS_TEST_LINE_SOURCE` to a local
copy of `bw-app` with `home/` and `packages/line-protocol/` dependencies
installed, then run `node --import "$BWOS_TEST_LINE_SOURCE/home/node_modules/tsx/dist/loader.mjs" --test test/app-line-service.test.ts`. It uses the
real line, a sealed mock phone, and the line's Hermes test peer. All services
bind to loopback and the test removes its throwaway data afterward.

## Existing OS paths used

- Crew: `stateDb`, `sessions`, `createSession`, `messages`, `messageTurns`,
  `guard`, `stop`, the shared chat stream and Crew Runtime's `extras` and
  `observe`. Project chats keep their brief and transcript through `turn`.
- Search: the Crew Search index and `cleanHermes`, `parseTerms`, `matcher` and
  `snippet`. The phone's source view includes scheduled conversations while
  Phones is on. Files use a capped async catalog of the Library, Files workspaces and project
  paths. File paths are checked only for the returned page, and links are scoped
  to the receiving device.
  An enabled notes add-on can supply `ServerAddon.phoneNotes` and its existing
  linked-file check. The standard OS has no Knowledge add-on.
- Files: `preview.info`, `blocked`, and the existing media and linked-file
  rules. HTML files use the download view so no HTML can run in the OS origin.
- Today and Jot: `family.configured`, `family.month`, `approvals.status`,
  `approvals.list`, `approvals.decide`, `approvals.onNewPending`, `asks.list`,
  `asks.answer`, `asks.profileOf`, `jot.get`, `jot.list`, `jot.summary`,
  `jot.create`, `jot.update`, `jot.remove`, `jot.fileAbs` and `jot.FILES`.
- Recordings and voice: `whisper`, `helperFor`, `ask`, `files.writeText`,
  `projects.find`, `speechOn`, `status`, `pickOf`, `setPick`, `speak` and
  `speakable`. The transcript adapter supplies ordered parts, their kinds,
  start offsets and marks to the configured transcript service. Enrollment
  and transcription use the same stable owner identity across paired devices.
  The recording queue resumes unfinished jobs after restart. Owner speaker
  names, corrections and merges are bound to the transcript version they edit.
  The queue skips those versions on restart.
- Settings and boot: the existing `trusted` and `personOf` checks, feature
  registry and `features.state` / `features.on`, instance and Hermes profile
  config, `hermesKey`, `skin.fileFor`, `layout.picture`, and Finance's `isSet`.
  Crew rooms reuse `rooms.list` and `rooms.get`. Calendar dates use `dayOf`,
  `dayStart` and `addDays`. Display text uses the existing `redact` helper.

A line daemon that supports push acknowledgements advertises it in the local
authentication frame `{ t: "authenticate", proof, pushAck: true }`. The OS can
then send `{ t: "push.notify", id, note, timeZone }` on that socket. The daemon
uses the same `id` to recognize retries and replies with
`{ t: "push.result", id, ok }` when it accepts or rejects the request. A
missing acknowledgement, socket close, or `ok: false` lets the OS retry.
Device delivery still follows the line's notification settings. With an
older daemon the OS sends a one-way frame and counts a successful socket
write as accepted. One-way frames omit `id`.
