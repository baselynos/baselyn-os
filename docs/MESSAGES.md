# Messages

Two owners, each on their own OS, talking privately from one OS to the other: messages, locked notes for a password or
a key, and quick questions with buttons to answer. What crosses between the two OSes is sealed so only the other
person's OS can open it. An owner can separately send selected words in a report to the mailbox operator. Code: `server/messages.ts` (storage, linking, the door, carrying, kinds, routes),
`server/messages-crypto.ts` (the wire format), `src/lib/messages.ts` (shared types and limits),
`src/lib/check-words.ts` (the check-word list), the screen `src/views/messages.tsx` (+ `messages.css`,
`src/lib/messages-data.ts`). Tests: `test/messages*.test.ts` (below).

## Online Messages

On first setup the owner chooses **Local only**, **Online · Private**, or **Show me in search**.
Local creates an inbox without registering a username. Existing direct connections still work.
Private accounts can start requests but stay out of search. A searchable account shows the owner's name
and username. Search matches display names and username prefixes. Tap an existing match to open its thread.
Owners can edit their display name, username and photo in Messages. A rename keeps the same identity,
thread, verified words and project grants. Former usernames stay reserved to the owner until account deletion. A 90-day hold then applies.
For a private label use More → Add nickname on desktop or Conversation details → Private nickname on
a paired device. Clear the field to restore the profile name. Nicknames stay on the owner’s OS and
paired screens. Searching conversations checks both names and the current username.

Going online through baselynos.app turns on **App Links** too, once a paired phone's app opens the links, and Local turns
it off again. Message Privacy says so, and the save that sends back the mailbox it named (`appLinks`) is the owner's yes, kept for that mailbox.
An owner's own choice in Settings → Features wins. What the site is and isn't sent: [ONLINE.md](ONLINE.md).

Read receipts, online status and last seen are independent. Online activity comes from
a visible conversation or inbox. Agents have no inbox access. A notification can show the sender and
kind of item without revealing the contents. Changing a profile does not give anyone project access.

Messages on a paired phone and tablet use the same owner functions through the encrypted app line.
The app and line must both support `messages.call`. Older clients keep their previous screens.
Conversation history stays on the owners' OSes. Project invitations appear as covers with **Collaborate**,
the project host, and Viewer or Collaborator access. The receiving OS connects on confirmation only. Joining grants the recipient access to the named
project at the selected role. Neither person receives control of the other’s agents or private chats.
The project handoff can contain comments and tasks written by a collaborator. Treat them as project
content. They do not authorize agent actions.
A shared project needs its existing public HTTPS project bridge. The sender can revoke the specific grant.
Catalog recommendations do not run an installer. Pictures, video and songs up to 24 MiB are split into
signed, sealed pieces, and assembled locally. A playback action reads only the selected attachment.

### Profile pictures

Choose **Add photo** in Message Privacy on the OS or Message Settings on a paired phone.
Changes take effect on Save. Remove restores initials. The selected file stays on the device.
The client sends a cropped JPEG over the owner connection. The OS strips metadata and keeps a
96 × 96 thumbnail up to 2,304 bytes. Existing clients that omit the picture keep the current one.

Local keeps the picture on the owner's OS. Online stores a small copy with the relay as profile data,
separate from sealed messages. Private shares it with accepted contacts. Public also shows it in
username results and requests. A switch to Local asks the relay to remove the picture. If the relay
is unreachable, local messaging stops using it immediately. A warning remains until the relay has
confirmed removal. Save settings again when connected. Previously saved copies can remain. Direct invites alone do not exchange profile pictures.

Update the relay before the OS, then the app. The relay adds its own photo table at startup.
Older apps still work. An updated phone shows photo controls only on an OS advertising
`network.photos`. The phone and OS both use PUT `/network` and send `photo: null` for removal.

### Relay operator

Run `node scripts/messages-service.ts` under a dedicated service account with a private writable directory.
Set `MESSAGES_DB` to an absolute SQLite path there. The service uses Node's built-in SQLite and binds
only to 127.0.0.1 on `MESSAGES_PORT` (4194 by default). Its only source dependencies are
`server/message-relay.ts`, `server/message-moderation.ts`, `server/message-joining.ts`, `server/message-words.ts`,
`server/messages-crypto.ts` and `src/lib/check-words.ts`. Set `MESSAGES_ABUSE_CONTACT` on this service to
publish one plain email address in Message Privacy: who answers for this mailbox. Nothing is shown without it.
Use a private tunnel to loopback or a TLS reverse proxy on a domain you control. Keep the OS itself private.
Set `BWOS_MESSAGES_RELAY` in the OS service environment to that exact HTTPS origin, or to the
tunnel's loopback origin. An OS that uses a loopback origin also sets `BWOS_MESSAGES_RELAY_NAME` to the mailbox's public
HTTPS origin: nothing is sent there, it's how the OS knows which mailbox the owner said yes to ([ONLINE.md](ONLINE.md)).
Leave `BWOS_MESSAGES_RELAY` unset to disable online enrollment. Never reuse a relay address
with another directory. GET /health returns a minimal status. The signed POST endpoints are /v1/profile,
/v1/search, /v1/connect, /v1/sync, /v1/wait, /v1/block, /v1/report, /v1/erase and /v1/codes. Each request is signed with the owner OS's existing identity.
Each signing identity owns its current and former handles. A rename includes the previous handle
to catch stale edits. Only profiles explicitly opting into offline search stay listed while offline.
Behind a loopback TLS proxy, the relay defaults to counting all proxied requests against the same
socket address. To use per-client allowances, have the proxy overwrite `X-Messages-Client-IP` with
the client's IP address (one bare IP, no port or list), then set `MESSAGES_TRUST_CLIENT_ADDRESS=1`
on the relay. For Caddy, put `header_up X-Messages-Client-IP {http.request.remote.host}` inside
the `reverse_proxy 127.0.0.1:4194` block. Put only that trusted proxy in front of the loopback
listener. Missing or invalid headers fall back to the socket address. Non-loopback peers cannot
supply the header. In this mode separate global ceilings of 300,000 ordinary requests and 150,000
waits per minute apply in addition to the per-address and signed-member limits.

Legacy listings still lapse after 90 seconds until the owner chooses Stay searchable while offline.
Switching off search removes the listing once the relay receives the change. Update the relay first,
then all OS installs, then phones. Older OS builds cannot follow a changed username reliably. Accepting a request enables sealed delivery. Removal stops delivery in both directions.
Undelivered envelopes expire after 30 days. Only a recipient may acknowledge pickup. The relay sees
display names, optional pictures, handles, public keys, contacts, timing, sizes and optional activity. A relay is
trusted for initial username discovery. Compare the check words before sharing sensitive information.
Neither a registered name nor a conversation is proof of a person's real-world identity.

New OSes request wake support on ordinary `/v1/sync`. After the relay advertises it and the OS has an active
relay contact, the OS may hold a signed `/v1/wait` for its own mailbox. The relay wakes it after a new sealed
envelope is committed, or immediately if there is pending mail after the last sequence the OS saw. The reply
is one boolean. It has no contact, envelope, message, or receipt. The normal sync still delivers and acknowledges.
An older relay or older recipient uses the existing poll, which also covers dropped wake requests.
The relay holds one wait per member with an active pair, up to 1,024 at once, for at most 25 seconds. It limits wait requests separately
from normal sync. An OS whose wait is refused or interrupted backs off while its normal poll continues.


### Invite only

A mailbox started with `scripts/messages-service.ts` is **invite only**: a new identity needs a join code to register.
Knowing the address isn't enough. Set `MESSAGES_OPEN_TO_ANYONE=1` to let anyone in who has it. Everyone already
registered stays registered when an open mailbox becomes invite only, and nobody who's in is ever asked for a code again.

- **A code** is 16 letters in fours. It lets in one person, once, within 14 days. The mailbox keeps a digest of it with
  the name it was made for, when it was made and when it was used, until it runs out. It never notes which account used
  it. A registration refused for another reason (a username that's taken) leaves the code good.
- **The host** makes codes in Message Privacy → **Join Codes**. The operator names the host once the host has a username:
  `node scripts/messages-moderation.ts host <username>`. Being host is about joining only: no reports, no accounts.
- **The first code** on a new mailbox comes from the operator: `make-code "me"`.
- **On the OS,** a save that needs a code answers 409 with `joinCode: true` and the screen asks for it, in Message Privacy
  and in first setup. `network.needsCode` in the overview stays on until a save works, so every screen knows to ask (a
  phone gets only the words of a refusal). Nothing is switched on until it's right. The code isn't kept. An OS from before join codes says the
  relay can't be reached: update it first. A phone app from before them has no box for the code: update the app, or type
  the code on the OS. Someone who's already in needs neither.
- Deleting the account gives the place up. Coming back takes a new code.

| Signed call | Body | Answer |
|---|---|---|
| `/v1/profile` | `join`: the code, with a first registration | 428 when one is needed, 410 when it's wrong, used, cancelled or too old |
| `/v1/codes` (host only, 403 for others) | `{}`, `{ make: "who it's for" }` or `{ cancel: ref }` | `{ codes: [{ ref, who, made, used, expires }] }`, and `code` with its `ref` right after it was made. Up to 50 open at once. 403 for everyone on a line that's open to anyone. |

### Blocking, reports and deletion

The relay returns `safety: 1` and `abuseContact` on profile and sync. The OS advertises these in
`network` together with `coverOffensive`. Online controls wait for this support. An older phone can
still read a chat and may display an item without its cover. Covering is a display choice on the
receiving OS. The sender sees no special receipt. New accounts start with word covers on, existing
accounts with them off. The small whole-word list in `server/message-words.ts` folds accents and case.
New names and edits are checked, existing names are kept. The list can miss disguises and other languages.
First pictures from a new incoming search connection stay covered independently until Show. Showing
a text applies to that item alone. Nothing sends a report automatically.

All three calls use the existing signed POST, clock window, nonce and request limits. The signer always
identifies the acting account. The mailbox has no route for reading reports.

| Call | Signed body | Effect |
|---|---|---|
| `/v1/block` | `{ identity, on }` | Either direction of a block hides search and prevents requests. No activity, photo update or wake goes to the other person. The pair and its waiting mail disappear. Off allows a fresh request and keeps the old link closed. |
| `/v1/report` | `{ identity, reason, note, messages: [{ at, text }] }` | Returns `{ ok: true, ref }`. Only this call accepts selected chat words in clear text over TLS. No private key goes with them. |
| `/v1/erase` | `{ confirm: handle }` | Checks the signer's current username and returns `{ deleted: true }`, including for a retry after a lost answer. One transaction removes the member, listing, photo, activity, connections, waiting mail both ways, reservations and blocks they made. |

The OS stops a blocked connection locally before waiting for the mailbox. It retries a missing confirmation.
A direct invite can be blocked locally without an account. A direct contact can be reported only by
a registered owner. A block belongs to the person who made it. The other identity is stored as a keyed
digest so restarting with the same signing identity cannot get around it. A new key or a second account
can evade it. A person may infer a change from a missing profile or an ended connection. Existing copies
and deliveries already in flight cannot be recalled.

On deletion, the OS journals the stop and a retry for that same mailbox before sending. While
`network.deletePending` is true it has no active contacts, new invites, registration or delivery. Leave
Messages enabled and the mailbox origin unchanged so the regular poll can finish, including after an OS
restart. A disconnected mailbox can still show the old listing until then. Local chat history and the OS
signing identity remain. Waiting sends and locked-note values are cleared. A new username can be registered
after confirmation. Other people's copies remain.

### What the mailbox keeps

- A closure notice for 30 days holds just the remaining member key, link ID and expiry. Sync returns an
  ordinary closed link. A machine away longer can miss the notice.
- Current and former usernames are held for 90 days after deletion as keyed hashes. Keep the 32-byte
  file beside the database (`$MESSAGES_DB.holds-key`, mode 600) private and backed up separately. A
  missing key with blocks or holds in use stops startup. Never generate a replacement in that case.
- Reports contain time, reference, reason, both public identities, usernames where registered, note
  and selected words and times. They survive account deletion. The mailbox takes up to 20 per signing
  identity per rolling day, 130,000 bytes per request, and 10,000 retained reports in all. Closing
  starts a 90-day expiry. Every report expires within 365 days of submission. Treat statements in a
  report as the reporter's account of events. A modified client can submit invented words.
- Holds, notices and reports are swept at startup traffic, every minute and on operator commands.
  Replay records expire after 250 seconds. A suspension lasts until restored. SQLite journals and
  external backups need their own restricted access and expiry policy.

### Local moderation

Run `node scripts/messages-moderation.ts` as the service account on the mailbox machine with the same
absolute `MESSAGES_DB`. Add one command from this table. Keep report words out of logs and alerts.

| Command | Result |
|---|---|
| `count` | A number only, suitable for a watcher. No notification is sent by the tool. |
| `list` | Open references, submission times and reasons. |
| `show <ref>` | One report including any words sent. |
| `suspend <identity>` | Hide the public signing identity, stop its connections and clear queued mail. The signer may still erase the account. |
| `restore <identity>` | Lift the suspension. Old conversations stay closed. |
| `close <ref>` | Close the report and shorten its retention. |
| `make-code "<who>"` | A join code for one person. It's shown this once: don't log it. |
| `codes` / `cancel-code <ref>` | The codes that haven't run out (without the codes themselves) / take one back. |
| `host <username>` / `unhost <username>` / `hosts` | Who may make join codes on their own OS. |

### Updating and going back

1. First test the release with throwaway accounts. Stop the dedicated mailbox service gracefully and
   wait for exit. Save the old source, environment settings and a consistent, access-restricted SQLite
   backup with any outstanding WAL, plus the separate hold key if present. Use the same account,
   private directory, database path, port and trusted proxy settings.
2. Install both scripts and the six source dependencies listed above. To keep an open mailbox open, set
   `MESSAGES_OPEN_TO_ANYONE=1`. Start the service with
   `node scripts/messages-service.ts` on a TypeScript-capable Node (22.18+ or newer supported major).
   Startup creates the tables, indexes and private key automatically. No profile reset is needed.
   Check loopback `GET /health` on the configured port for `{"ok":true}` and run the local `count` command.
3. After the normal core suite and merged start check, update the OS through its normal deployment.
   Install dependencies from the lockfile (`npm ci`, including YAML), typecheck, build and restart.
   Check `/os/login` for 200 and the owner overview for `network.safety` after sync. Update phones last.
4. To back out, keep the mailbox enforcing safety. Roll back the phone first. Finish pending blocks
   and deletions before changing the OS. Keep a safety-capable OS where direct blocks or covers are
   needed. If the mailbox build must be withdrawn, stop access and repair forward on the current data.
   Only before accepting traffic or moderation changes can the original offline snapshot safely replace
   the database. An old public relay ignores blocks, suspensions and username holds. Restoring a stale
   snapshot can also bring erased people and messages back.

## Who sees it

- **The owner's own sign-in, and nobody else.** Every `/os/api/messages…` route refuses a request that carries an
  `Authorization` header (an agent key, a project key), with the owner's cookie or without. A family, viewer or caller
  sign-in is refused before the route (`people.may`).
- **No agent route, no `bwos` action, no MCP tool.** Messages are never in Crew search, the knowledge index, a project
  handoff or an export, and nothing of them is logged.
- **The switch:** `messages` in the feature registry (Settings → Features → Messages), **local on new signed-in setups or where a relay is configured**. Off: every
  owner route and the door answer 404, the carrying loop (`messages-carry`) stops, a held request is answered with
  nothing, a body being read is cut off and a join waiting on the other OS stops with nothing kept. The sweep
  (`messages-sweep`) keeps running while it's off, so a locked note still runs out on time; off, it only wipes.
  **A request belongs to the time it came in:** every owner request, a join, a preview and a removal being told note
  that time on entry and look again after every wait (a lookup, a body still arriving, the other OS's answer) and
  before every call out and every save; switched off meanwhile (and on again too), it changes nothing and says "Messages
  was switched off, so nothing was changed."
- **Locked notes only over https, or on the machine itself.** Sending a locked note, opening one and Save to Vault are
  refused (403, "Open your OS by its https address to use locked notes.") unless the owner's request came over https
  (TLS to the OS, the trusted proxy's `X-Forwarded-Proto: https`, or an https page) or from this machine itself (a
  loopback connection, a loopback `Host`, and every forwarded hop loopback), the same rule the share cookie uses
  (`server/secure-page.ts`). Over plain http on the home network the opened value would cross that network readable.
  Texts, links and asks still go: see "Honest limits".
- **It needs a sign-in.** On an OS that asks nobody to sign in (a loopback-only install with no `BWOS_TOKEN` or
  `BWOS_USERS`) any program on the machine would count as the owner, so Messages is absent there: Settings says
  "set up a sign-in for this OS first" and refuses to switch it on.
- **No file route of the OS opens `data/messages/`** (it's registered with the private paths in `server/index.ts`).
- **Live updates** come on the notify stream (`messages`, with the person), which stays open for the owner's own
  sign-in while Messages is on, even with Notifications and Crew both switched off. The sealed App Line sends
  `messages.changed` with only a mailbox revision to a paired app that boots with `messages-live` and receives
  `messagesLive` in the OS capability list. This is a hint to reread, including after a reconnect. Revisions start
  over on OS restart and carry no message, contact, or receipt details. Push alerts are separate.

## How two people link

1. **Robin makes an invite** (`POST /os/api/messages/invites`, with the address the other OS can reach Robin's on, or
   none to use `projects.shareBaseUrl`). An address on the internet must be `https://`; plain `http://` is only for
   this machine, the home network or the tailnet. The invite is `bwos-people:v1:` + base64url of
   `{ v: 1, url, token, card }`: where Robin's OS answers, a one-time token (32 random bytes; the OS keeps only its
   SHA-256), and Robin's card. Good for 24 hours, once. Robin passes it on by hand (a text, an email, in person).
2. **Sam pastes it** (`POST /os/api/messages/join`). An invite whose address is on Sam's own network (loopback, LAN,
   Tailscale, or a name that resolves only there) answers 409 `{ confirm: "local", host }` with "This invite points
   at an address on your own network: <host>. Only continue if you expect that.", and goes ahead only when the request
   names that very host (`local: "<host>"`; a bare `true`, or another host, is asked again), so a yes belongs to the
   invite it was given for. A link joined without that yes only ever calls public addresses: the address as written
   and every address its name resolves to, checked when the socket connects, with the strict check link previews use
   (no private, loopback, shared, link-local or ULA address, and none hidden inside another form: IPv4-mapped, NAT64,
   6to4 and the like).
   Sam's OS knocks on Robin's door (`POST …/link`) with the token, Sam's card and Sam's current box key, the call
   signed by that card's key. The answer must be signed by the very card in the invite, and its box key fresh.
3. **Robin says yes or no** (`…/accept`, `…/refuse`). Until the yes, the door answers Sam's OS "waiting" and takes
   nothing. Robin's OS is the **host** from then on (it answers the door); Sam's is the **caller** (it knocks).
4. **Both read twelve check words to each other** (`GET …/check`), on a call or in person. They're made from both
   cards' keys, so someone sitting in the middle gives each side different words. **They match**
   (`POST …/check {match: true}`) marks the person checked. Until then the screen nudges, and a locked note to an
   unchecked person is refused (409 `{ unchecked: true }`, "You haven't compared check words with <name> yet.") unless
   the request says `anyway: true`.

For a direct invite, if neither OS can reach the other, they cannot link, and the join says so plainly. One reachable side is enough: the
caller always calls out. A knock whose answer was lost can be tried again with the same invite by the same card: it
gets the same link, never a second one.

## The screen

The **Messages** view (the bar's speech bubbles, after Crew; in the Work and Family spaces): shown only while the switch
is on, and only to the owner's own sign-in (`viewOn` in `src/lib/store.tsx`, as Calendar). A family, viewer or caller
sign-in has no view, no link into it and no badge. Its badge counts the people with something unread or asking to
connect. A link `?view=messages&person=<id>` (a notice's) opens that person's thread; `&person=new` opens Add a person.

- **The side panel:** the people, newest first: the name they set, the last line or where the link stands ("Wants to
  connect", "Waiting for them to accept", "Can't reach their OS right now", "This link stopped: their key changed",
  "Removed", "They removed you", "They said no"), the unread count, a shield when the check words were compared, a
  crossed-out signal when their OS is away. Under it, invites nobody has used yet (each with Cancel), and "You appear
  as" with this OS's name only (no key). On a phone the list is the page itself until a person is picked (with nobody
  yet, the start page alone); the thread and Add a person have Back.
- **Add a person:** **Make an invite** (with no `projects.shareBaseUrl` the page says plainly there's no address another
  OS can reach and asks for one; a public address must be `https://`, and the server's own words say so when it isn't),
  then **Copy**, with what it's good for (once, 24 hours) and how to pass it on. **I have an invite**: a paste box ("Paste
  the whole invite they sent you."; both boxes as tall as the invite); an invite on the owner's own network shows the
  host and waits for **Continue** or **Cancel** (one group of buttons; Use this invite is put away meanwhile, and a
  phone brings the question into view). While it's out the paste box is locked; Continue sends the invite the question
  was about, with its host, never what's in the box now, and an answer for an earlier paste is dropped. Every refusal
  shows the server's words.
- **Inbox** has Recent, Unread and Requests. Pending connections only appear in Requests. Unread counts
  conversations, and each row shows its own unread message count. Searching these summaries happens locally.
  The phone searches the directory only through username search. Project thumbnails reuse the local cover
  artwork. Scrolling the inbox never opens a link, downloads an attachment or acknowledges a message.
  The optional preview hint contains only direction, item kind, share kind and media category.
- **Project invitations** show the host and role before joining. The role covers this project and its shared
  handoff. It grants no access to the other owner's agent controls. Treat material added by collaborators
  as untrusted input. Send to Agent lets the owner review the selected content separately and excludes locked notes.
- **A thread:** the header has the name they set ("Name they set"), **Checked** or "Not checked yet", **Check words**
  (until checked, and not while that panel is open) and a menu: Check words, "Let them see when I've read and opened
  things" (this OS's one switch: it goes for everyone) and Remove this person (Delete this conversation once the link
  has stopped). Above the messages, one line on its own ground for where the link stands: Accept / Not now (with Check
  words) when they want to connect; "Waiting for <name> to accept"; their OS away since when (what's sent waits); "Can't
  confirm this link right now" (their OS answered that it doesn't know it: nothing was taken away, and it's asked
  again); a different key (Stop this link); stopped. The gap line sits where messages are missing because one OS went
  back to an older backup, with the date it was noticed. A "New" line marks what came in since the thread was last
  read. **What comes in is marked read (`POST …/read`) only while the thread is really on screen:** its browser tab in
  front with the window's focus, and nothing of the OS over it (a phone's side panel, the Check words or Remove pane);
  as soon as that's true again it's read. **Show earlier messages** loads the page before; a reload (a live update, the
  stream coming back, the tab back in front) reads the newest page and then, by place, every earlier page the owner
  had shown, so nothing that came meanwhile is missing between them and every state on them is fresh. A press that an
  update overtakes is read again with it, never lost.
- **Messages:** theirs on the left, the owner's on the right, each with one quiet line under it: its time and, for the
  owner's, Sending…, "Waiting for their OS to come back" (sealed only once their OS hands over a fresh key), Sent,
  Delivered, Read, Opened, Watched (the last three only while they share them). One that couldn't be delivered says why
  in plain words ("Couldn't be delivered. Their OS was away too long.") and has **Send again** (a locked note says to
  send a new one: its value was never kept). Web addresses in a text are links; opening one from their message tells
  the server (`seen`). Each address gets a card with its address and **Show preview**, which fetches it only then
  (nothing is fetched when a thread opens); a YouTube address's card says YouTube, has **Watch on YouTube**, the same
  Show preview, and on theirs **Mark watched** (then a Watched badge).
- **Locked notes:** a received one shows its label and who sent it, and counts what's left, never "n of m": "3 opens
  left · runs out <when>" with **Open (3 left)**; "1 open left, then it clears" with **Open (last open)**; one that
  opens once, "Opens once, then it clears" with **Open once**. Pressing asks once more ("This uses 1 of your 3 opens.
  Open now?"; before the last, "This is the last open. Closing it clears the note. Open now?"), then shows the value
  hidden with **Show** and **Copy** (each field its label and buttons, then the value; on a narrow screen the value
  under them), "2 opens left after this." (or "Last open. Closing clears this note."), and **Done** (**Done and clear**
  on the last) lets it go from the page. An opened value lives in the page's memory only, and goes at once when the
  link stops, the note runs out, the conversation is forgotten elsewhere or Messages is switched off; an answer that
  comes after its reason went is thrown away. After the last open the card reads "Opened and cleared"; run out,
  "Expired". **Save to Vault** (agent and a CAPITALS name) uses one open and keeps a lasting copy with that agent
  (below). Over plain http none of this is offered: the card says to open the OS's https address, with a link to it
  when the OS knows one. A sent one is the card ("Locked note · <label>", opens and when it runs out) and the one quiet
  line under it: "Delivered, not opened yet", "Opened <when>".
- **The composer:** a text box (its draft kept per person in this tab, as Crew's), **Locked note** and **Ask for an
  OK**, and Send at the right edge. A toast rises clear of the composer while it's on screen. A form (a locked note,
  an ask) scrolls inside the composer on a short screen, its head (with Close) and its Send kept in view. The locked
  note's fields: what it's for, user name, the secret, website, note; opens once or 3 times; lasts 1 hour, 24 hours or
  7 days (24 hours and once by default). Its secret is typed into a box that isn't a password field and asks browsers
  and password managers not to save or fill it, hidden with the browser's text masking where it has that (Show beside
  it; whether a browser or an extension honours any of this is up to it), held in that form's memory only (never a
  draft, never local or session storage) and cleared when it's sent or closed. Nothing typed or pasted is cut or
  changed to fit: too long, or a paste the box would change (line breaks in the one-line user name, a Windows line
  break in the secret), is said beside the field, nothing of it is put in, and Send stays off until it's right. To
  someone whose words weren't compared, the form says so with **Compare now**, and its button reads **Send anyway**. An
  ask: the question, a line more if wanted, and its buttons (Approve / Not yet to start; 2 to 6). A received ask has a
  box to add a note ("Add a note (optional)") above its buttons; an answered one shows who answered, the answer on its
  line and the note on the next. A disabled primary button is a plain muted one in both themes.
- **Check words:** twelve, large, in three rows of four (two to a row in a narrow pane), numbered; **They match** marks
  the person checked; **They don't match** (an outlined button) says what to do (send nothing private, remove them,
  start again).
- **Remove:** says what happens on both sides before it does anything. On your OS: no more messages will go through;
  what waits here is dropped; locked notes from them not yet opened are wiped. On their OS: it's told and they get a
  notice; locked notes they haven't opened are wiped; messages they already have stay on their OS. A box to also delete
  the conversation from this OS.
- **Demo mode:** two made-up people, Robin and Sam (`src/lib/demo-messages.ts`): a checked link with texts, links, a
  YouTube card, a locked note and an ask; an unchecked one whose OS is away, with a message that couldn't be delivered,
  one waiting, and the gap line. Every change is refused.

## Owner routes

All under `/os/api/messages`, the owner's cookie only. `:id` is a person (a link). Errors are `{ error }` in plain
words with the status shown. Any of them answers 409 "Messages was switched off, so nothing was changed." when the
switch went off (and maybe on again) while it was under way. The three locked-note routes answer 403 over plain http
(above).

| Route | Body | Answer |
|---|---|---|
| `GET /os/api/messages` | | `{ me: {name, fingerprint}, address, network, settings: {receipts, coverOffensive?}, people: [PersonView], invites: [...], dropped }` |
| `PUT /os/api/messages/settings` | `{ receipts?: bool, coverOffensive?: bool }` | `{ settings }`. Only a receipts change is shared with contacts. |
| `POST …/people/:id/block` | `{}` | `{ ok: true }` |
| `GET …/network/blocked` | | `{ people: [{ identity, name, handle?, at }] }`, newest first |
| `POST …/network/block` | `{ identity, handle, name }` | `{ ok: true }` |
| `POST …/network/unblock` | `{ identity }` | `{ ok: true }` |
| `POST …/people/:id/report` | `{ reason, note?, messages?: [id], block }` | `{ ok: true, ref }`. At most ten different incoming text IDs from that chat. Only the first 2,000 characters and time of each go. Own texts, withdrawn messages, locked notes, files and asks are refused. |
| `POST …/network/report` | `{ identity, handle, name, reason, note?, block }` | `{ ok: true, ref }`. No messages. Both reports allow a 1,000-character note and one of spam, harassment, sexual, violence, child-safety, impersonation or other. |
| `POST …/people/:id/items/:msg/uncover` | `{}` | `{ item }`. Items may have `covered` set to `words` or `picture`. |
| `POST …/network/delete` | `{ confirm: handle }` | `{ deleted: true }` or `{ deletePending: true }` |
| `POST /os/api/messages/invites` | `{ url? }` | `{ code, invite }`; 20 unused invites at most; http only on the owner's own network |
| `DELETE /os/api/messages/invites/:id` | | `{ ok }` |
| `POST /os/api/messages/join` | `{ code, local? }` | `{ person }` (state `waiting`); 409 `{confirm: "local", host}` for an address on the owner's own network unless `local` is that very host; 502 when the other OS can't be reached or redirects; 409 already linked, the card doesn't match the invite, or Messages was switched off meanwhile |
| `GET /os/api/messages/people/:id?before=&limit=` | | `{ person, items: [ItemView], more, read, previews, gaps }`: the page before place `before` (none: the newest), 50 by default, up to 200 |
| `POST …/people/:id/accept` · `…/refuse` | | `{ person }` |
| `GET …/people/:id/check` | | `{ words: [12], checked, checkedAt }` |
| `POST …/people/:id/check` | `{ match: true }` | `{ person }` |
| `POST …/people/:id/read` | `{ ids: [message id] }` (up to 100) or legacy `{ upTo: seq }` | `{ read }`; names only the shown rows in receipts when the switch is on, including archived pages |
| `POST …/people/:id/seen` | `{ msg, what: "opened" \| "watched" }` | `{ item }`; watched only for a message with a video link; a receipt only while the switch is on |
| `POST …/people/:id/text` | `{ text }` (≤ 8,000) | `{ item }` |
| `POST …/people/:id/text-once` | `{ text, operation }` | `{ status: "accepted", item }` or `{ status: "refused", reason }` |
| `POST …/people/:id/text-result` | `{ text, operation }` | The same saved result or `{ status: "unknown" }`. Never queues a message. |
| `POST …/people/:id/locked` | `{ label, secret, username?, url?, note?, opens?: 1\|3, expires?: "1h"\|"24h"\|"7d", anyway?, for? }` (`for`: the request it answers) | `{ item }` (default 1 open, 24 h); 409 `{unchecked}` (words not compared) or `{waiting}` (no fresh key from their OS); 403 over plain http |
| `POST …/people/:id/ask` | `{ title, detail?, choices?, want?: "secret" }` (2–6 choices; default Approve / Not yet; with `want` they are its own two) | `{ item }` |
| `POST …/people/:id/asks/:msg/answer` | `{ choice, line? }` | `{ item }`; once |
| `POST …/people/:id/items/:msg/again` | | `{ item }`: a message that couldn't be delivered, sealed anew and sent (not a locked note: its value was never kept) |
| `POST …/people/:id/items/:msg/preview` | `{ url }` | `{ preview }`: Show preview, for an address that's in that message (a YouTube one too; below); 409 when the person was forgotten meanwhile |
| `POST …/people/:id/locked/:msg/open` | | `{ value: {label, username, secret, url, note}, opensLeft, state }`; 410 `{state: "cleared"\|"expired"}`; 403 over plain http |
| `POST …/people/:id/locked/:msg/vault` | `{ profile, name }` | `{ ok, opensLeft }`: Save to Vault (below); 403 over plain http |
| `POST …/people/:id/locked/:msg/file` | `{ name, replace? }` | `{ ok, say, name, opensLeft, rest: {username, url, note} }`: Save to password manager (below), never the value; 409 `{taken, replaceable}` when that name is in use; 403 over plain http |
| `POST …/people/:id/key-changed` | `{ confirm: true }` | `{ person }`: their OS answered with another key; this stops the link ("This link stopped: their key changed") |
| `DELETE …/people/:id?forget=1` | | `{ ok }`: the link stops both ways; `forget` takes the thread and the person off too |

The browser and capable app send ordinary text through `text-once`. The operation is scoped to the authenticated
browser owner or paired device and link. A lost reply or a restored draft uses `text-result` to check the same input.
If the result is unknown, the owner can check the chat and choose to send again with the original operation.
An acceptance means the sender's OS saved the row and queue entry. Delivery and read marks come separately.
A paired app boots with `messages-text-status` and uses the lookup and individual reads if the OS returns
`messagesTextStatus`. Older apps can continue to use the original text and read routes.

Person states: `asked` (waiting for this owner's yes), `waiting` (waiting for theirs), `active`, `refused`, `removed`
(this owner took them off), `ended` (they took this owner off), `keyChanged` (their card key changed: the link
stopped). A person also says `away` (since when their OS can't be reached), `unconfirmed` (since when their OS has
answered, signed, that it doesn't know this link: an interruption, nothing is taken away, and it's asked again),
`mismatch` (their OS answered signed by another card: name and when; the owner looks before anything else goes),
`waiting` (how many of the owner's messages wait for their OS) and `theirReceipts`. An open screen hears `away` both ways on the live stream (`messages`, with the
person): coming back as soon as a call gets through, going away at the next failed call or carry pass (every 10 s).

A thread item (`ItemView`) is `{ seq, id, dir: "in"|"out", at, kind: "text"|"locked"|"ask"|"answer", … }` with
`text` and `links` (each with its YouTube id, worked out by this OS from the address), `locked` (label, opens,
opensLeft, expiresAt, state: `sending` → `sealed` → `opened` / `cleared`, or `expired`, `gone`; `openedAt` times;
`saved` when it went to the Vault), `ask` (title, detail, choices, answer), `answer`, `out` (an outgoing one's state:
`queued` → `sent` → `delivered`, or `failed` with `why` in plain words; `waiting` while it waits for their OS to come
back; `deliveredAt`, `readAt`, `openedAt`, `watchedAt`) and `mine` (when this owner opened or watched it). A locked
note's value is never in a thread item, an overview or a page answer: only the open call returns it. `gaps` marks where
one OS came back from an older copy of its data and some messages may be missing: `{ at, after, who }`, a line after
place `after` (this OS's: where the thread stood when it started, so it sits before anything written since; the other
OS's: where the thread stood when it was noticed), saying the date it was noticed.

**Link previews are fetched only when the owner asks.** Opening a thread fetches nothing, so nobody outside learns
when it was opened. `previews` holds only the cards the owner asked for with Show preview: fetched by this OS behind the
link-preview fence (`server/unfurl.ts`: public addresses only, every address a name resolves to checked, on every
redirect and picture too), kept in `data/messages/previews.json` with a small picture inside it (never the OS's shared
preview database or `data/previews/`), 200 at most, and gone with the person when they're forgotten. A YouTube address
shows a video card made from the address alone until then.

**Asking for a key or password.** An ask with `want: "secret"` is a request for one: **Ask for a key** in the composer
sends what's needed and why. The other person sees a card with **Send it privately**, which opens the locked note form with
the label filled in, and **Not now**. The locked note they send carries `for`, the request's id: it answers the request on
both sides, once. If that note couldn't be delivered the request opens again, since its value was never kept. A note's
`for` counts only when it names a request this owner made on that same link; anything else is dropped and the note stands
as an ordinary one. Nothing about the request holds the value: `POST …/answer` refuses "I'll send a locked note" without
the note, and a line that looks like a key. An OS from before this sees an ordinary ask with those two buttons, and a
locked note sent back by hand.

**Save to password manager** (shown when `secrets.filer` is set, docs/SECRET-CARD.md) hands the value to the same hook the
secret card uses, on this server: it is never sent to the screen. It uses one open, and only once the save went through. While it's going the
note is claimed (`filing` in its locked file): nothing else opens or saves it, and it isn't wiped; a claim a stop cut off
is settled on the next start by what the secret card's own store says became of it. That save is never one of the Crew cards: only the note itself can finish it.
Pressing it twice is one save. The user name, website and note aren't filed by the hook, so they come back to be copied.
The thread keeps the name it was saved under (`locked.filed`), not the value.

**A key typed into the message box** is caught before it's sent (`src/lib/secret-shape.ts`): the box says whose key it looks
like and offers a locked note with the key already in it, Send anyway, or Cancel. It never goes into the tab's saved draft.
Crew chat has the same bar with its own private box; Rooms, Channels and answers to an agent stop it once. Only key shapes
that services publish are caught, so an ordinary password isn't: that is what the locked note is for.

**Save to Vault** puts a locked note's value into the chosen agent profile's Vault on this server (it counts as one
open and never comes back to the screen). That is a lasting copy: it stays in that profile's Vault after the locked
note is cleared, until someone removes it there, and the Vault's own backups of the `.env` (`.env.bak-bwos-*`, the five
newest) hold it too. Hermes reads the `.env` with python-dotenv, so the value is written the way python-dotenv gives
it back exactly (as it is when it's only plain characters, else single-quoted with only `\\` and `\'` escaped;
`test/vault-dotenv.test.ts` reads it back with python-dotenv 1.2.2 and 1.2.4). A value it can't hold exactly is refused
in plain words before the open is used: one that's empty, more than one line, has a NUL or a broken character, has
anything shaped like `${NAME}` (python-dotenv expands it, with no way to escape it), or ends in a backslash
(python-dotenv 1.2.2 reads the written end, `\\'`, as an escaped quote and runs on to the next quote in the file); and
so is any value when the `.env` is one its owner made read-only. **It's done once:** the save
is claimed on the note first (nothing else can open it meanwhile), then the value goes into the `.env` together with a
comment line naming the save (`# bwos-messages-save <id>`, in the same whole-file replace: a new file beside it,
flushed, renamed over it), then the open is used and the comment taken out. A stop at any point is finished by the
sweep from what it finds: the comment there means written (so it's never written again, even over a newer value the
owner put there meanwhile); no comment and the key as it was means not yet; the key changed meanwhile means the save
is let go and the note keeps its open.

## The door

`/os/api/people/v1`, answered before the ordinary sign-in check. Every call is a `POST` with a JSON body and four
headers: `x-bwos-link` (none on the first knock), `x-bwos-at` (whole ms), `x-bwos-nonce` (16 random bytes, base64url)
and `x-bwos-sig`, the caller's card key over the call (the wire format, below). The first knock is signed by the card
it brings; every later call by the card this OS pinned when the link was made. **There is no key to copy:** a request
copied off the wire is good at most once, and only as it was: if the copy reaches this OS before the real one, the copy
is the one that counts and the real one is refused as a repeat. **An answer belongs to its call:** once the call is
proved, its answer is signed by this OS's card key over both OSes' card keys, the whole signed call it answers (method,
path, link, time, nonce and body) and the answer's status and body, and carries this OS's `card` and current `box` key;
the caller checks it against the very call it sent, so an answer made for another call (even one with the same nonce)
counts for nothing. The `Host` must be one the OS answers to (`allowedHosts`). Off: 404.

| Call | Body | Answer |
|---|---|---|
| `/link` | `{ token, card, box }` | `{ state: "waiting", link }`; 401 unknown token, 410 used or ran out (the same card trying again gets its link); a pending knock is withdrawn only by a call signed with the card that made it |
| `/send` | `{ box, n, envs: [Envelope] }` (1–32, ≤ 1 MiB) | `{ state: "active", results: [{id, ok, why?}] }`, exactly one result per envelope, in order |
| `/inbox` | `{ q?, after, wait (≤ 25), state, box, n, refused? }` | `{ state, q, items: [{seq, env}], floor, floorAt }` (≤ 100 or 1.5 MiB); held up to `wait` seconds while there's nothing |
| `/ack` | `{ q, upTo, box, n, refused? }` | `{ state: "active", q, floor }` |
| `/remove` | `{ n }` | `{ state: "ended" }`: the caller took this OS off; the link stops here too |

- **Calls:** a call's time may be at most 10 minutes from this OS's clock; each nonce is good once per link (20,000
  remembered, in memory). Used nonces aren't kept across a restart; instead, after a restart a call must be dated after
  the start, with no allowance, so a call made before the start is refused. A caller whose clock runs ahead of this
  one's (by up to the 10 minutes) dates its calls ahead, so one it made just before a restart can be dated after it and
  be taken once more after it: what it does is the same the second time (a message already taken is answered "ok"
  and kept once; a place or a removal already had changes nothing). A caller whose clock runs behind is refused for
  that long after each start, and tries again. The signature is checked against the pinned card before a nonce is
  spent.
- **Nothing is signed before the caller is proved.** Every refusal before then (no signature, an unknown link, a time
  too far off, a nonce used already, a signature that doesn't check) is one plain unsigned answer, the same whatever was
  wrong ("That request isn't one this OS can use."), and counts as a wrong try. A caller reads any unsigned answer as
  "can't reach their OS right now".
- **Only a signed answer bound to its call changes anything.** Any other (none, a server error, an unsigned "removed",
  one made for another call) is "can't reach their OS right now": the link, its queue and the notes that came in stay
  exactly as they are, and delivery pauses. Only a bound, signed "ended" or "refused" ends a link and wipes what waited
  there. A bound, signed "unknown" (the host doesn't know the link) is an interruption, not an ending: everything stays,
  the screen says "Can't confirm this link right now", and it's asked again. An answer signed by another self-signed
  card is kept for the owner to see (`mismatch`, with a notice); the owner decides with `key-changed`.
- **Counters:** every send, inbox call, acknowledgment and removal carries `n`, the sender's signed counter on that
  link. A control (receipts on or off, a box key that came on a call) is applied only when its counter is past the last
  one applied, so one sent again or arriving late changes nothing, whatever its own time says.
- **A removal is done only when it's heard.** The caller removing a host tells it with a signed `/remove` (with its
  counter) and keeps telling it, on every carry pass, until a signed answer bound to that call says the link ended; a
  busy, clock or storage answer leaves it to try again, and so does the owner forgetting the conversation (a forgotten
  link is kept, its key and id only, until the removal is heard). A host that removed or forgot a link keeps its card
  key and id for 90 days so its door can still say, signed, that the link ended.
- **What happened to each message:** `/send`'s `results` say, per envelope, `ok` or `why` (a reason class only:
  `box`, `open`, `signature`, `shape`, `stale`, `link`). A caller says what it couldn't open in `refused` on every
  inbox call and acknowledgment until a signed answer takes it. The sender's item then says "Couldn't be delivered:"
  and the reason in plain words, with Send again.
- **Places:** the host's queue for its caller has an identity of its own (`q`), made with it and made anew when the
  host finds it came back from an older copy of its data; a place counts only in the queue it was taken in. The host
  hands over from its own place (`high`, the last place handed over), never from the caller's. Asking for `after` (or
  acknowledging `upTo`) in that queue says everything handed over up to there arrived, so a lost acknowledgment costs
  nothing, and clears exactly those: never anything that wasn't handed over, never a place in another queue. A place
  past anything handed over means the host came back from an older copy: its queue takes a new identity, nothing is
  marked taken, and both threads show the gap line; the caller carries on from what the host really has. A place
  behind `floor` (the last place the caller said it had) means the caller came back from one: its thread says so once.
  A refusal the caller reported stays reported until a signed answer's `floor` really covers it.
- **Box keys ride on every call and every answer.** A newer one (by its signed time) is taken, never an older one.
- **Wrong tries** (an unknown link or token, a signature that doesn't check, a call sent again, a body that isn't
  JSON) are counted per address (behind the OS's own proxy, the last `X-Forwarded-For` it added), each answered 300 ms
  late; 10 in 15 minutes and that address gets 429 for the rest of the window. A signed call always goes through,
  whoever else tried from the same address.
- **Bodies:** each must arrive whole within 30 seconds; 4 at once from one address and 32 in all (429 past that). A
  link that stopped is told so before a big body is read, and checked again before anything is kept. A body, and an
  answer the caller reads, must be strict UTF-8 and JSON written plainly: not one byte longer than that JSON written out
  with no spaces. An envelope's limit (64 KiB) is on its bytes as they came, both ways.
- **Held requests:** one per link (a new one answers the old one at once, before the address's count is taken), 16 at
  once from one address.
- **Limits, the same both ways:** what one OS holds for the other waits until it's taken: 5,000 messages or 16 MiB per
  link. Past that the owner's send is refused ("Not sent: … hasn't picked up messages for a while"); nothing is dropped
  quietly. A link may bring in 600 messages an hour, and nothing more comes in past the folder's 1 GiB, whichever way
  it's carried (the host's door or the caller's inbox). Both are measured before anything is kept: what's there plus
  each envelope's bytes as it came, in order, while they fit (the door refuses a send that wouldn't, 507); what doesn't
  fit isn't skipped, it's asked for again later. One receipt rewrites at most 4 older pages of a thread (beyond the
  live file); a message on a page past those keeps the state it had.
- **Carrying:** the caller keeps one held `/inbox` request open per link and sends as soon as there's something; a
  10-second loop (`messages-carry`) picks up a link that dropped, backing off up to a minute. A host that answers at
  once with nothing new is asked again only after a wait that grows. Nothing in the background stops the OS: a failure
  there (a file that can't be saved after an answer came) is one line in the journal and is tried again, and its waits
  let go of what they listened to.
- **Every call out** goes through the remote fence (`server/remote-fence.ts`: no user name, no metadata or link-local
  addresses, checked on every address a name resolves to; plain http only to the owner's own network; https only to
  public addresses, by the strict check above, unless the owner said yes to that local invite), never follows a
  redirect, reads at most 2 MiB, gives up after 15 seconds (40 for a held inbox), and rebuilds every answer field by
  field.

## The wire format (a contract: build it exactly)

All base64url is unpadded and canonical (it must re-encode to itself). Ids are `[A-Za-z0-9_-]{16,64}`, so `|` never
appears in one. Known-answer vectors: `test/fixtures/messages-vectors.json` (test-only keys).

- **Card** `{ v: 1, name, sign, sig }`: `sign` is the OS's Ed25519 public key (32 bytes), made once and kept for good;
  `sig` is that key's signature over `"bwcard1 name\n" + sign + "\n" + name`, so the name they gave can't be changed on
  the way. The screen calls it "the name they gave". **Fingerprint** = SHA-256(`"bwcard1\n"` ‖ raw sign key).
- **Box key** `{ id, pub, createdAt, sig }`: `pub` is X25519 (32 bytes); `sig` is Ed25519 by the card key over
  `"bwbox1|" + id + "|" + pub + "|" + createdAt` (createdAt in ms, as decimal). A new one every 7 days; the old private
  half is kept 30 days after it was replaced, then deleted, so a box key lives about 37 days on disk. A new one is
  announced sealed (`control` / `box`) and rides on every door call and answer. **Freshness:** a first knock (and the
  host's answer to it) must bring one made in the last 8 days, not dated ahead; a locked note is sealed only to a key
  made in the last 8 days (otherwise it's refused: "Waiting for their OS to come back", since holding it would keep its
  value here); nothing is sealed to a key past its 37 days: other messages wait unsealed ("Waiting for their OS to come
  back") and are sealed, in order, the moment a newer key comes.
- **Check words**: SHA-256(`"bwcheck1\n"` ‖ the two fingerprints, the smaller first byte-wise), its first 132 bits
  read as twelve 11-bit numbers from the top bit of the first byte, each an index into `CHECK_WORDS` (2,048 words,
  fixed for good, pinned by a hash in the test). Six words (66 bits) could be matched by someone between both people
  who tried about 2^33 substitute cards a side; twelve can't.
- **A door call**: Ed25519 by the caller's card key over `"bwdoor1\n" + method + "\n" + path + "\n" + link + "\n" +
  at + "\n" + nonce + "\n"` + the body's SHA-256 in hex (`link` empty on the first knock). **Its answer**: Ed25519 by
  the host's card key over `"bwdoor1 answer\n" + host card key + "\n" + caller card key + "\n"` + the SHA-256 in hex
  of the call's whole signed text above + `"\n" + status + "\n"` + the answer body's SHA-256 in hex. An answer counts
  only for the very call it answers, between these two OSes. Only a proved call is answered signed; the plain refusals
  before that carry no signature.
- **A message**: its body is the exact UTF-8 bytes of `{ v: 1, id, link, from, to, n, at, kind, …kind fields }`
  (`from`/`to` are fingerprints, `n` counts up per sender per link, `at` in ms). The signature is Ed25519 by the
  sender's card key over `"bwmsg1\n"` ‖ body. The plaintext is the 64 signature bytes ‖ body. For each message a fresh
  X25519 pair; shared = X25519(fresh, receiver's box pub) (all-zero refused); key = HKDF-SHA-256(shared, salt = fresh pub
  ‖ receiver box pub, info `"bwmsg1 key"`, 32 bytes); ChaCha20-Poly1305 with a random 12-byte nonce and AAD
  `"bwmsg1|" + link + "|" + boxKeyId + "|" + id`.
- **Envelope** `{ v: 1, id, link, box, eph, nonce, ct }` (exactly these keys; `ct` = ciphertext ‖ 16-byte tag), at
  most 64 KiB as JSON.
- **The receiver checks**, and drops (counts in `dropped`, says why back, never shows) anything that fails: the
  envelope's shape; its link is this link; the box key is one it still has; it opens; the body is strict UTF-8; the
  signature verifies against the card key it stored for this link; the body's `id` and `link` are the envelope's; `to`
  is itself and `from` the other; not older than 30 days or more than a day ahead; a kind it knows, with fields of the
  right shape and size. An id it has already taken is answered "ok" (so the sender stops) and shown once. A secret and
  a user name arrive exactly as typed (spaces at either end and line breaks kept).

Kinds and their fields (unknown fields are ignored, which leaves room for files later):

| kind | fields | notes |
|---|---|---|
| `text` | `text` (≤ 8,000) | |
| `locked` | `label`, `secret`, `username?`, `url?`, `note?`, `opens: 1\|3`, `expiresAt`, `for?` | `for`: the id of the request it answers |
| `ask` | `title`, `detail?`, `choices` (2–6), `want?: "secret"` | `want` counts only with its own two choices |
| `answer` | `ask` (the ask's id), `choice`, `line?` | a reply to an ask; first answer only |
| `receipt` | `what: delivered\|read\|opened\|watched`, `ids` (≤ 500) | delivered always goes; the rest only while the sender's switch is on |
| `control` | `what: "box"` + `box` · `what: "receipts"` + `on` | applied only when its `n` is past the last control applied on that link, so a control sent again or arriving late changes nothing |
| `control` | `what: "react"` + `msg` + `emoji` | a reaction (below). `emoji` is one emoji, or `""` for taken off; left alone only when its `n` and its `at` are both behind the last one applied to that message |

A removal isn't a message: the caller tells the host with a signed `/remove` call; the host tells the caller by
answering its next call, signed, that the link ended.

### Reactions

Each side can put one emoji on a message, its own or the other side's, change it, and take it off
(`src/lib/reactions.ts`; `PUT /os/api/messages/people/:id/items/:msg/reaction` `{ "emoji": "👍" }`, `null` takes it off;
the signed-in owner only). It travels sealed, as a control, in the same queue as the messages.

- **Only between two OSes that take them.** An OS says `reacts: 1` in every `/inbox` call and answer (and in its
  receipts control, for the online mailbox), as it does for `undo` and `albums`. Until the other OS has said it, or once
  it stops saying it, nothing is offered and nothing is sent: an older OS would refuse the control.
- **One emoji, nothing else.** Both ends check it (`emojiOf`): a letter, two emojis, or hidden tag characters are
  refused, so a reaction can't carry words.
- It isn't a message: no unread mark, no change to a chat's last line or its place in the list. Whoever wrote the
  message gets one notice for it, once per message, which never says which emoji.
- **Order.** A late one is behind by its counter and its clock, and changes nothing. One behind by its counter alone is
  from an OS brought back from a backup, and counts.
- `reactRevision` on the person goes up with every one: a phone that has older pages loaded reads them again.
- Taking a message back takes its reactions with it. One for a message that isn't here any more is let go.

## Notices

A Messages notice says who and what kind of thing, never a word of it: "New message from <name>", "<name> sent a
locked note", "<name> is asking for an OK", "<name> is asking for a key or password", "<name> sent what you asked for", "<name> answered", "<name> reacted to your message", each with an empty body (and "<name> wants to connect",
"<name> said yes", "<name> removed you"). The notices' database sits outside `data/messages/`, a phone shows a notice on
its lock screen, and a typed password can slip past any pattern that looks for one. They're for the owner's own
sign-in alone, and only while this OS asks for one: never in a view-only sign-in's list, count or stream, never to a
request carrying an `Authorization` header (cookie or not), and on an OS whose sign-in was taken away later, never to
anyone, the machine's own address included (they stay in the database, unseen, until a sign-in comes back). The
owner's phone gets them through the sealed push bridge
(`server/app-line/push.ts`) as `replies`, with "Open Messages on your OS to read it." and one lock-screen line per
person.

## Storage

One private folder, `data/messages/` (700, files 600; `server/private-store.ts`: no link is followed, a save is a new
file renamed into place, a file with a second name is never replaced):

- `identity.json`: the card key pair and the box keys (private halves included).
- `links.json`: invites (the token's hash only), the people (their pinned card keys), receipts and cover settings, blocked identities,
  pending mailbox operations and the count of dropped messages.
- `thread-<link>.json`: one person's messages, oldest first. Past 1,000 messages or 4 MiB the oldest move to
  `thread-<link>.older-<n>.json` (never dropped); `thread-<link>.index.json` says which of those pages holds each
  message, so a receipt naming 500 messages reads at most their pages.
- `out-<link>.json`: what's waiting for the other OS to take: sealed envelopes, and (while their OS hasn't given a key
  that's alive) messages waiting to be sealed. Never a locked note's value: the sender never keeps it in a form it can
  read; the sealed copy goes when the other OS's answer settles it.
- `locked-<link>.json`: locked notes that came in and still have opens left: the one lasting place their values are
  on disk. A save of it passes through two short-lived places too: its new file (`.tmp-…`, until it's renamed into
  place) and `journal.json` while a change is under way; both go when the save ends, and a start after a stop takes
  away any `.tmp-…` file left, whatever its age, before anything is read. An open that uses the last one, or the sweep
  once it runs out (`messages-sweep`, every minute, on or off), wipes it there; the card stays and says "Opened and
  cleared" or "Expired". (A value saved to the Vault is another lasting copy, outside this folder: below and "Honest
  limits".)
- `sends-<link>-<bucket>.json`: ordinary text operations, with input digests and small receipts, saved with the
  queue and chat row in the same journal. History paging keeps them. Forgetting the link removes them.
- `previews.json`: the link previews the owner asked for.
- `journal.json`: only while a save is under way (below).

**A save is all or none, and survives a crash.** A change is worked out on copies; every file it writes is checked
readable first (a file that's there but can't be read is never written over: 503 in plain words, and nothing of the
change is written); then the whole change goes into `journal.json` in one piece, then each file, then the journal is
removed. A start that finds a journal finishes it first, after the same check (a file it would write that's there
but can't be read leaves the journal as it is, and Messages says it can't be read until that file is put right).

**The last open of a locked note is at-most-once.** The value is wiped before the answer that shows it is sent, so a
crash between the two uses that open and the value is gone. (An open that isn't the last leaves the value for the
next.)

## Backups

When restoring just Messages, keep the newer `messages-undo/` folder so the OS removes taken-back messages before showing the chat.
Restoring the whole OS from before a take-back can bring that message back. Forget also deletes that person’s removal records.

`deploy/snapshots/os-data-backup.sh` copies the OS's data folder, Messages' included, with three exceptions:
`messages/locked-*.json` (unopened locked notes: a value lives in one place only), `messages/journal.json` (a save under
way, which can hold one) and `messages/.tmp-*` (the store's temporary files). The rest (the keys, the people, the
messages) is kept, because an OS put back from a backup needs them to carry on its links. The folder is copied as one
moment: a save writes several files, so the script copies it while no journal is there and its listing (names, sizes,
times) is the same before and after; it tries up to 10 times (`OS_BACKUP_TRIES`), and when Messages keeps changing,
that backup leaves Messages out and says so on stderr. A backup taken before that script left those out (before
2026-12-09) may still hold a locked note's value, and the copies it went to with it. The Vault's own `.env` backups
(`.env.bak-bwos-*`) hold any value saved there.

## Honest limits

- **History is kept readable on each OS.** The sealing protects what crosses between the two OSes. On each OS the
  thread is plain text in `data/messages/`, as readable to that machine's user as the rest of the OS's data, and it's
  in that OS's backups. Taking a person off with `forget` deletes it there, not on the other OS.
- **Rotating box keys limit a stolen key, but this isn't a full ratchet.** Someone who copies an OS's box keys can open
  what was sealed to them in roughly the last 37 days (each key's life on disk). There's no per-message ratchet.
- **A copied card key is that person, with no warning.** The card key (`identity.json`) is who an OS is. Someone who
  copies it can sign calls and messages as that OS, and the other OS sees nothing change: the key is the same one it
  pinned, so there is no key-change warning and the check words still match. Keep that file, and the backups that
  hold it, as safe as the OS's other keys. The only fix is to forget the person on both sides and link again.
- **Signatures prove who wrote it.** A message is signed with the sender's card key, so the receiver can show a third
  person that the sender's OS sent it. Messages are not deniable.
- **The check words cover the keys, not the name.** The name a card carries is signed by its own key, but anyone can
  make a card with any name. Compare the words; don't go by the name alone.
- **Show preview tells the linked site** that someone looked, as any link preview does; it's fetched only on the
  owner's press, never by opening a thread.
- **Save to Vault makes a lasting copy** in the chosen agent profile's Vault, and in that `.env`'s backups; that agent
  can use it, and it stays after the locked note is cleared.
- **Masking and autofill are up to the browser.** The secret box asks browsers and password managers not to save or
  fill it and hides what's typed where the browser can; an extension or a browser that ignores that may still keep it.
- **What the network sees between the two OSes:** that they talk, when, and how much. Every call is signed, so a copied
  request is good at most once and only as it was (and if the copy gets there first, the real one is the repeat).
  Nonces live in memory, and after a restart the door takes only calls dated after the start; a call from a caller
  whose clock runs ahead (up to 10 minutes) can be dated after it, and a copy of one made just before a restart can be
  taken once more, with the same effect as the first time ("The door", above). On plain `http://` between the OSes (only allowed on the owner's own network) someone on that
  network sees the same, plus each call's link id, paths and times, and can delay or drop calls; the messages
  themselves stay sealed.
- **What plain http shows between the browser and the OS:** everything the screen shows. Opened over `http://` on the
  home network, the texts, asks, answers, names and link previews cross that network readable, and someone on it could
  take the sign-in cookie. Locked notes aren't offered there (above); use the OS's https address for Messages.
- **One link per pair of OSes, no groups, no files** (yet). The host must be reachable from the caller.
- **A caller whose clock is behind the host's** is refused for that long after each restart of the host, then gets
  through.
- **A caller away for more than 90 days** after the host removed or forgot it only ever sees "Can't reach their OS
  right now": the host has let go of its card key by then, so it can no longer say, signed, that the link ended.
- **An OS put back from a backup that had sent nothing since that backup** loses what it received after it, with no
  gap line: nothing it says shows the other OS it went back.
- The wrong-try lock is per address. Behind a proxy that doesn't set `X-Forwarded-For`, every caller shares one
  address; a signed call still goes through.

## Reaching it from outside

On the home network the door is reached through the OS's own front door, which already sends `/os/*` to the OS. For a
public address, the only path a site needs is the door; nothing else of the OS should be published with it. A Caddy
site for a public address would hold just this (not applied anywhere; adding a public route is the owner's call):

```caddy
messages.example.org {
	@door path /os/api/people/v1/*
	handle @door {
		reverse_proxy 127.0.0.1:4100
	}
	handle {
		respond 404
	}
}
```

The public host must also be in the OS's `allowedHosts`. When the bridge-only public listener lands (one site that
publishes only the project bridge and the share pages), `/os/api/people/v1/*` is the one path to add to it, while the
`messages` switch is on.

## Tests

```bash
node --test test/messages-crypto.test.ts    # the vectors, tampering, the word list
node --test test/messages.test.ts           # two OSes on loopback, stand-ins, every refusal, key rotation across the cutoff
node --test test/messages-door.test.ts      # A: signed calls and answers; a copied request or key does nothing
node --test test/messages-delivery.test.ts  # B: what happened to each message, gaps, removal while away
node --test test/messages-storage.test.ts   # C: a save cut off half way, an unreadable file, strict bodies, switching off
node --test test/messages-secrets.test.ts   # D: secrets exact, Save to Vault once
node --test test/messages-guards.test.ts    # G: limits both ways, previews, fresh keys, bodies, local invites, controls, sign-in
node --test test/messages-notices.test.ts   # E: notices carry no words; never to a key
node --test test/messages-more.test.ts      # F: lost answers, anyway both ways, queue limits
node --test test/messages-limits.test.ts    # sizes and budgets measured before anything is kept, queues, receipts' pages
node --test test/messages-screen.test.ts    # what the screen reads: away, where an invite points
node --test test/messages-browser.test.ts   # the screen in Chrome: two OSes linked through it, every state, 1440 and 390
node --test test/vault-dotenv.test.ts       # Save to Vault read back by python-dotenv itself (skips without it)
node --test test/os-data-backup.test.ts     # the backup leaves locked notes, a save under way and temp files out
node --test test/nap.test.ts                # the carry loop's waits leave nothing listening
node --test test/shell-frame.test.ts        # the shell and the sign-in page framed only by the OS itself
```

`test/messages-browser.test.ts` needs Chrome; on a box whose kernel keeps Chrome's sandbox off, run it with
`CHROME_NO_SANDBOX=1`. `BWOS_SHOTS=<dir>` keeps its pictures (`off` takes none).
