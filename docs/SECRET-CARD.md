# The secret card: the contract for the phone app and the line service

An agent that needs a key or password calls `secrets.ask`. The owner gets a private card, types the value into a
masked box and presses Save. The OS files the value in the password manager (when this OS has one connected) and loads
it where it's needed (one of the OS's own service keys, or the agent's own settings). The agent is told only what was
done. The value is never in chat, a notice, a log, a journal, the request store or the phone's disk.

The OS side is built (`server/secret-asks.ts`, `server/app-line/index.ts`): the web card, `/secret`, and the OS side
of the phone line. This file is what the phone app and the line service (`home` in the phone app repo) need to build
their side. Nothing here changes that repo; every change it needs is listed below.

## Who can hand one over

Only the owner, and only while this OS asks the owner to sign in (`BWOS_TOKEN` or `BWOS_USERS`). With the sign-in off
there's no card anywhere: not on the web, not on the phone. On the phone line the owner is any paired phone (pairing is
the owner's own Approve, and the OS socket takes only the line's private key). Agents can ask for a card, list their own requests and withdraw their own waiting cards.
The agent API never reads, supplies or returns a value.

## When the owner asks an agent to close a card

Find the matching request with `secrets.list`. If more than one fits, ask which one. Call
`secrets.close` with the request id. This updates Today and the conversation on paired phones.
Closing a card leaves saved values alone. A save underway or a request that may already have been filed
stays with the owner. Withdrawing a request sends no message in the owner's name.

## When no password manager is connected

When a Hermes agent leaves the destination out of `secrets.ask`, the OS chooses the connected
password manager. With no manager configured, it uses that agent's own Hermes vault. The agent can supply
a setting name or use the generated name returned in `env`. The owner sees who will be able to read the
value before saving. The destination stays fixed once the card opens, even if the manager goes offline.

OS service keys still use their explicit service destinations. An agent without a matching Hermes profile
cannot use another profile's vault. The owner's own handover box keeps its explicit destination rules.

Every computer connected in Settings → Sign-ins (Claude on your computer) is the same agent at the agent door,
`claude`. So each of them sees the requests the others made under that name when it lists its own: their names, places
and outcomes, never a value. Keeping `secrets.list` to one computer is not in this pass.

## Boot

- The app says it can show the card: boot `p.features` includes `"secret-card"` (a list of up to 20 short words; the
  OS ignores words it doesn't know).
- The OS answers with `has` including `"secretCard"` only when Crew is on **and** the owner sign-in is on. Then, and
  only for an app that sent `"secret-card"`, `today.secrets` says how many secret requests are waiting.
  `today.needs` doesn't count them.
- An app that didn't send `"secret-card"` gets nothing new: its Today, its needs and its counts are exactly as before.

## The Need

`today.get` adds the waiting requests to `needs`, after the others, only for an app that booted with `"secret-card"`:

```ts
{ kind: "secret"; id: string; agent: string; name: string; where: string[];
  read?: string; sealed?: string; replaces?: string; status?: string; frozen?: true }
```

- `id`: `secret:SEC-XXXXXXXX`. Pass it back unchanged in `secrets.give`. Never answer it with `needs.answer`.
- `agent`: who is asking, by name (an owner-started hand-over that didn't finish shows the agent it was for).
- `name`: what it will be saved as. Show it as `Save as: <name>`, editable unless `frozen`.
- `where`: one plain line per step, in order. Show each as its own line. With a password manager the first line is
  `Filed in the password manager.`, then where it's loaded (`Loaded into Finance (Square).`, `Square checks it first.
  A key Square refuses isn't saved.`). Without one, where it's loaded comes first and the last line is
  `Not filed anywhere else: this OS has no password manager connected.`
- `read`: present when the agent will be able to read the value (its own settings): `Mira will be able to read this
  value.` Show it on its own line before Save, in a light callout (the web: 6 by 10 points of padding, the accent's
  soft wash behind it and a 2-point accent bar on its left), so a readable place looks different from a sealed one.
- `sealed`: present when the value goes into one of the OS's own service keys: `Mira never sees what you type.`
- `replaces`: present when a key is set there now. It names exactly what is overwritten, from the stored request:
  `This replaces the Square key this OS uses now.`, `This replaces the xAI key this OS uses now.`, or for an agent's
  own settings the setting's own name, `This replaces MADE_UP_API_KEY in Mira's own settings.` Show it once, before
  the button, in amber (never red), and the main button reads `Replace key` in a danger look (red outline and wash),
  not the usual yellow. Pressing it sends `warned: true`.
- `status`: present when an earlier Save didn't simply fail, in plain words: it couldn't confirm the password manager
  filed it, the OS restarted while it ran (while filing, or while loading: `A save was interrupted while loading it
  into <where>. Couldn't confirm it was loaded. Try again to finish it under the same name.`), or it filed but didn't
  load. Show it above the field. The card stays a card: the next Save finishes it. A "couldn't confirm" status is
  neither a failure nor a success: a calm strip (no red), its first sentence bold on a line of its own, and the main
  button reads `Try again`.
- `frozen`: the value may already be in the password manager under `name`. Don't offer a new name; Save keeps it.
- Nothing else is sent (no reason line, no time): the card's words are these.

`today.changed` carries `secrets` (the waiting count) beside `needs`, phone by phone: only a phone that booted with
`"secret-card"` gets it. Read Today again when it changes.

## The card (in the talk and under Needs you)

- Title: `<Agent> is asking for a secret`.
- `Save as: <name>`, then each `where` line, then `read`, `sealed` and `replaces` when present, then the fixed line
  `Never put a bank password or your password manager's own password here.`
- `status`, when present, above the field.
- A masked field with Show. Save. Not now (closing isn't on the line yet: see "Not in this contract").

## `secrets.give`

```ts
"secrets.give": {
  p: { id: string; value: string; name?: string; replace?: boolean; warned?: boolean }                 // a request by its id
   | { token: string; name: string; place?: string; env?: string; agent?: string; talk?: string;
       tell?: boolean; value: string; warned?: boolean };                                               // one the owner starts
  r: { state: "saved" | "taken" | "replaces" | "retry"; say: string; id?: string; replaceable?: boolean };
}
```

- `value`: 1 to 8,192 characters, sent exactly as typed: never trimmed, never changed.
- `name`: only when the owner changed the name (not while `frozen`). The app checks it first: 3 to 80 characters on
  one line, not starting with a dash, no double quote (the OS's own words for these are written for agents).
- `replace: true`: only right after a `taken` answer with `replaceable: true` for that same name, when the owner
  pressed "Replace it". The OS keeps the password manager's mark for the item it found and hands it back to the hook
  itself; the app never sees or sends one.
- `warned: true`: the card showed a `replaces` line (from the Need, or from a `replaces` answer) and the owner pressed
  `Replace key` after it.
- Owner-started ("Hand over a secret" in a talk, or `/secret` typed there):
  - `token`: made by the app when the box opens, 16 to 64 characters of `A-Z a-z 0-9 _ -`, random. Every Save from that
    box sends the same token, so a second Save (a lost answer, a refusal fixed) is the same request, never a new one.
    A box closed and opened again makes a new token.
  - `name`, `place` (`""` = the password manager only, `"agent"` with `env` = that agent's own settings, or
    `"os:<id>"`, from the app's own picker), `agent` = the talk's agent profile.
  - `talk`: the talk's id as the phone has it (`h:<agent>:<chat>`). The OS turns it into the chat's own id; a talk
    that isn't that agent's own chat (a room, another agent's) is dropped and the note goes to a new chat.
  - `tell: false`: the agent isn't told at all. Left out: it is told (name and where it went only).
  - Bound to its first try: once an answer says something may have been done (`retry`, `taken`, `replaces`, or no
    answer at all), a Save from the same box must send the same `place`, `agent` and `env`. The app locks those
    controls then. Anything else is refused before the value is used, as a `retry` whose `say` is `This save was
    started for <where>. It may already be filed there. Finish it there, or press Not now and start again.`
  - The box opens with nothing chosen (`Choose where it goes`) and Save off until a place is picked, unless it was
    opened as `/secret SOME_NAME`: then the agent's own settings is chosen. That choice is labelled
    `<Agent>'s own settings (<Agent> can read it)` and sits last in the list. The name field's hint is `WEATHER_KEY`.
  - After a save, a quiet receipt row in that talk says it (`Secret saved · <Agent> told name only`, or with
    `tell: false` `Secret saved · <Agent> not told`, no emoji); no pop-up while the owner is still in that talk.
- The OS tells the agent itself: a short note of the OS's own, sent into the chat the request came from (or a new chat
  with that agent), after any reply running there ends. The app sends nothing to the agent and never puts anything
  about it in the draft. In the talk's history the note shows as a receipt row, never as the owner's words.

### Answers

- `{ state: "saved", say, id }`: done. Turn the card into one quiet row showing `say`, e.g.
  `Saved as "Square production token". Filed in the password manager. Loaded into Finance (Square). Square accepted it.`
  A give repeated for a request that already saved (a lost answer, a second tap, the same token) answers `saved` with
  the words recorded the first time, and runs nothing: nothing is filed, loaded or checked again.
- `{ state: "taken", say, id, replaceable }`: something is already saved under that name in the password manager.
  Nothing changed. `replaceable: true` (the hook gave the OS a mark for the item it found): offer "Replace it" (send
  again with `replace: true`) or a new name (send again with `name`). `replaceable: false`: offer only a new name.
  Keep the value in the field for this. While these choices show, the top Save is off (and so is a keyboard's Enter),
  so there's never a second live Save; "Replace it" looks like the risky choice (red text and outline, no fill), set
  apart from the new-name block by a thin line. A Replace whose item changed in the password manager since answers
  `taken` again, with a new mark kept by the OS: ask again.
- `{ state: "replaces", say, id }`: a key was set in that place since the card was drawn, or right before the write.
  Nothing was loaded. Show `say` once, in amber (it is the `replaces` line, then what stands so far, then
  `Press Replace key to overwrite it.`: `<replaces line> Nothing was saved yet. Press Replace key to overwrite it.`, or
  after an earlier filing `<replaces line> Filed in the password manager. Not loaded yet. Press Replace key to
  overwrite it.`), don't show the `replaces` line a second time, and send the next Save, labelled `Replace key`, with
  `warned: true`.
- `{ state: "retry", say, id }`: the OS kept the request, and it may already have done part of it. Show `say` as it is:
  it says what may have happened and what to do. Never put "Nothing was sent" or "Nothing was saved" in its place. From
  now on the card is this `id` (an owner-started box keeps working by its token too): the next Save sends
  `{ id, value }` and goes on from where it stands, under the same name. Today shows it as a secret Need, with its
  `status` when there is one. When `say` starts "Couldn't confirm", show it as the calm strip (above) and label the
  main button `Try again`.

Refusals come as a line error `{ kind, say }`. Show `say` as it is; never a code. The value stays in the field so the
owner can try again, unless the owner leaves.

| comes as | say (exact words; `<…>` filled in by the OS) |
|---|---|
| error `update-app` | Update the app to hand over a secret. (the app didn't boot with `"secret-card"`) |
| error `off` | Crew is turned off on your OS. |
| error `off` | Secrets can only be handed over with the owner sign-in on. Turn it on first. |
| error `not-found` | There's no such request. |
| error `failed` | Type or paste a value of 1 to 8,192 characters. |
| error `failed` | Open the box again and type the value there. Nothing was saved. (an owner-started give with no usable token) |
| error `failed` | A save is already under way. Wait for it to finish. (a second Save while one runs: refused on arrival, never queued) |
| error `failed` | This request was set aside. |
| error `failed` | This request ran out after a day. Ask <Agent> to ask again. |
| error `failed` | <where> takes it on one line. Paste it without line breaks. Nothing was saved. |
| error `failed` | <where> can't hold one of the characters in it. Nothing was saved. |
| error `failed` | Square refused this key. Nothing was saved. Check the key and try again. ("Nothing was changed this time." once it may have filed) |
| error `failed` | This key can't make payment links, which Finance needs. Nothing was saved. |
| error `failed` | Couldn't check the key with Square. Nothing was saved. Try again. ("…changed this time…" once it may have filed). Square's 403 means "can't make payment links" only when its reply names the missing permission (`INSUFFICIENT_SCOPES`); any other 403 is this failed check. |
| error `failed` | The password manager hook on this OS isn't set up safely, so it wasn't run. Nothing was saved. |
| error `failed` | This computer can't run the password manager hook exactly as it was checked, so it wasn't run. Nothing was sent. (no `/proc/self/fd`, not Linux) |
| error `failed` | The OS's settings file can't be locked on this computer, so the password manager hook wasn't run. Nothing was sent. |
| error `failed` | The password manager hook couldn't be started. Nothing was saved. |
| error `failed` | This only goes into the password manager, and this OS has none connected. Nothing was saved. |
| error `failed` | Couldn't load it into <where>. Nothing was saved. |
| error `failed` | This OS has no settings file to load it into. Nothing was saved. |
| error `failed` | The OS's settings file changed while saving. Nothing was saved. Try again. |
| error `failed` | The OS's settings file is being changed by something else right now. Nothing was saved. Try again. |
| error `failed` | The OS's settings file has something else on the same line as this key, so it wasn't changed. Nothing was saved. |
| error `failed` | Couldn't safely change the OS's settings file. Nothing was saved. |
| error `failed` | That agent isn't on this OS. (owner-started) |
| error `failed` | This OS has no password manager connected, so say where it goes: … (owner-started, no place) |
| `taken` | Something is already saved as "<name>". Nothing was saved yet. (`replaceable: true`) |
| `taken` | Something is already saved as "<name>", and it can't be replaced from here. Save it under a new name. Nothing was saved yet. (`replaceable: false`) |
| `replaces` | <the `replaces` line> Nothing was saved yet. Press Replace key to overwrite it. (after an earlier filing: `Filed in the password manager. Not loaded yet.` in place of `Nothing was saved yet.`) |
| `retry` | Couldn't confirm it was filed in the password manager. Look there for "<name>". Nothing was loaded. Press Try again to finish it under the same name. (also when a hook from before an OS restart is still running: the retry waits for it to end) |
| `retry` | This save was started for <where>. It may already be filed there. Finish it there, or press Not now and start again. (an owner-started retry sent with another place, agent or setting name) |
| `retry` | The password manager hook couldn't be started. Nothing was changed this time. (once it may have filed) |
| `retry` | Filed it in the password manager, but couldn't load it into <where>. Try again. (sometimes with the settings file's reason before "Try again.") |
| `retry` | The password manager refused it. Nothing was saved. ("Nothing was changed this time." once it may have filed) |
| `retry` | This may already be in the password manager, and this OS has none connected now. Nothing was loaded. |
| `retry` | This may already be in the password manager as "<name>", so it keeps that name. (a new name sent while `frozen`) |
| `retry` | Replace it only works right after the password manager says the name is taken. Nothing was saved. |

## The phone's rules for the value

- A masked field, Show to reveal. No autocorrect, no suggestions, no autofill or password-manager save prompt, no
  keyboard learning (secure text entry on iOS; `textPassword`, `IME_FLAG_NO_PERSONALIZED_LEARNING` on Android).
- Face or fingerprint before sending.
- Never in the draft map, the outbox, the kept queue, a log, a crash report or any file. It lives in the field's
  state and the one request, and nowhere else.
- Nothing is queued or sent later. Two different cases, two different sentences:
  - The OS wasn't reachable when Save was pressed, so the request never left the phone:
    `Couldn't reach your OS. Nothing was sent.`
  - The request left the phone and no answer came back (a timeout, the connection dropped): it may have been saved.
    `Couldn't hear back from your OS. It may have been saved. Press Try again to find out: it's never saved twice.`
    Show it as the calm strip and label the main button `Try again`. Keep the value in the field only while the card
    is on screen. The next Save sends the same `id` (or the same `token`, with the same place, agent and setting name):
    a request that saved answers `saved` with what it did, one still saving answers `A save is already under way.
    Wait for it to finish.`
- The field is cleared when the app goes to the background, and when the card is answered or closed.
- A `/secret` line typed in a talk never becomes a message, by any send path (Send, a queued send, a steer, the
  outbox): the app opens the owner-started box instead, with the first word after `/secret` as the name, and drops the
  rest with `Type the value in the box, not on the command line.` A `/secret` line is never kept in a draft.

## What the line service (`home`) must change

1. **Boot:** pass `p.features` through to the OS (a list of strings, 20 at most, each 40 characters at most) and
   accept `"secretCard"` in `has` and `secrets` in `today` (both optional) in the answer's shape check.
2. **Today:** accept `kind: "secret"` in `needs` (`id`, `agent`, `name`, `where: string[]`, and the optional `read`,
   `sealed`, `replaces`, `status` strings and `frozen: true`) and `secrets` in `today.changed`. Pass them to the app
   unchanged. The OS sends `today.changed` phone by phone (its `secrets` only to a phone that can show the card);
   pass each to its own phone and never copy one phone's to another. An app that didn't send `"secret-card"` is never
   sent a secret Need by the OS, so nothing is filtered on the line.
3. **`secrets.give`:** forward it to the OS as a plain in-memory request and answer, like a read:
   - never written to the `inbox` table, the send journal, the spool, a staging file, a retry queue or any log
     (log the method name and the outcome kind at most, never `p`);
   - a deadline of at least 50 s: a Square check of up to 10 s, waiting up to about 3 s for the OS's settings file,
     the password manager hook's 30 s, then the load;
   - never retried by the line. On a timeout or a lost OS answer, answer the app `failed` with
     `Couldn't hear back from your OS. It may have been saved. Press Try again to find out: it's never saved twice.`
     Never "Nothing was sent" once the request was handed to the OS socket. Only when the OS socket wasn't there at
     all may the line say `Couldn't reach your OS. Nothing was sent.`;
   - shape check `p` as above (no other fields) and `r` as
     `{ state: "saved" | "taken" | "replaces" | "retry"; say: string; id?: string; replaceable?: boolean }`.
4. **Errors:** pass the OS's `{ kind, say }` through unchanged.

## Changed in fix pass 2 (2026-12-09)

What the phone app must do differently from the first contract (the shapes on the line are the same):

1. `replaces`: shown once, in amber; the main button reads `Replace key` in a danger look and sends `warned: true`.
   A `replaces` answer's `say` now ends `Press Replace key to overwrite it.` and may carry what an earlier try filed.
2. `taken`: the top Save (and Enter) is off while the choices show; "Replace it" looks like the risky choice and is
   offered only with `replaceable: true` (the hook gave a mark).
3. "Couldn't confirm" (a `retry` whose `say` starts so, a `status` that does, and no answer at all) is a calm strip,
   first sentence bold, and the main button reads `Try again`. The lost-answer words say `Press Try again`.
4. The owner-started box: nothing chosen until a place is picked (unless opened as `/secret SOME_NAME`), the agent's
   own settings last as `<Agent>'s own settings (<Agent> can read it)`, the name hint `WEATHER_KEY`, and the place,
   agent and setting name locked after any answer that says something may have been done. A different one comes back
   as a `retry` saying where the save was started.
5. `read` in a light callout. After a box save, the receipt row in the talk (`… not told` when `tell: false`), no
   pop-up while the owner is in that talk.
6. `A save is already under way. Wait for it to finish.` is the exact refusal for a second Save while one runs.

The line service (`home`) changes only its lost-answer words: `Couldn't hear back from your OS. It may have been
saved. Press Try again to find out: it's never saved twice.`

## The password manager hook (config `secrets.filer`)

The OS runs it with no shell and only `PATH=/usr/sbin:/usr/bin:/sbin:/bin`, `HOME` and `LANG` in its environment
(nothing an agent can set reaches it), the value on its stdin only:

```
<hook> --name <name> --op <op-16 hex> [--replace --mark <mark>]
```

- `--op`: the request's operation id, the same on every try of that request. The hook keeps it on the item it writes,
  so a retry of a write that went through finds its own item and updates it instead of answering "taken".
- Exit 3, "the name is taken": the hook prints one line, an opaque mark for the item it found (letters, digits and
  `:._-` only, 200 characters at most; the reference hook's is the item's id and revision date). The OS keeps it
  with the request, never shows or logs it, and offers "Replace it" only when it got one.
- `--replace --mark <mark>`: only after the owner pressed "Replace it". The hook compares the mark with the item as
  it is right before the edit; on a mismatch it changes nothing and answers 3 with the new mark, and the card asks
  again.
- Exit 0: filed and read back. 3: taken (above). 4: refused, nothing written. 5: the name is taken by an item the hook
  may not change. Anything else, a hang past 30 s, or a kill: the OS can't tell whether it filed, and says so
  (`retry`).
- It runs holding the lock on the OS's settings file (a kernel lock, `flock`, on `.<name>.lock` beside it), which the
  kernel lets go only when the hook process itself ends. A hook that outlives an OS restart keeps it, so a retry
  meanwhile is refused with the "couldn't confirm" words until that hook ends.
  A hook must not leave a background process running: anything it starts that keeps going holds the lock too, and
  the sign-in and key scripts wait on the same lock.
- What runs is the file that was checked, opened once and run through `/proc/self/fd`, whatever is put at its path
  after the check. Where that can't be done (no `/proc/self/fd`, not Linux) the save is refused before anything is
  sent. A script's interpreter line passes the same checks as the hook (an absolute path to a program that is the OS
  user's or the system's, writable by nobody else, in folders only they can change), or is `/usr/bin/env` with
  exactly one plain name, found on the fixed `PATH` above.
- Its other output is thrown away. It runs only when it passes the OS's checks (AGENTS.md §6ag).
- The reference hook, `deploy/secrets/file-to-bitwarden.py`, keeps the op id in a field of the item, writes only items
  in its own collection, syncs right before it compares a mark, names `bw` and its session helper by absolute path
  and checks each one and its folders right before use, and reads the item back by name before it says 0.
- Known limit: `bw edit` takes no "only if unchanged" condition of its own. It sends the item's last known revision
  date, and the Bitwarden and Vaultwarden servers refuse an edit to an item changed since, by their published code,
  but that hasn't been checked here against a real vault. Where a vault doesn't refuse it, an item changed in the few
  milliseconds between the hook's last read and its edit is overwritten. Accepted.

## What this doesn't stop

A value loaded into one of the OS's own service keys goes into the OS's env file (mode 600, owned by the OS's user)
and into the running OS. Nothing in the OS hands it to an agent, and "Mira never sees what you type" means exactly
that. But anything running as the OS's own Unix user can read that file, agents on the same machine included. Moving
the keys to systemd credentials and running agents as another user is a separate job (AGENTS.md §3, "What this
doesn't stop").

## Not in this contract (yet)

- "Not now" from the phone: the web card closes a request (`POST /os/api/secrets/asks/:id/close`); the phone has no
  call for it yet. A request the owner ignores runs out after a day (one that may have filed waits until it's
  finished or set aside on the web).
- Reading a secret back, showing saved values, or any call that returns one. There won't be.
