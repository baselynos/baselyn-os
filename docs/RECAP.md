# The Year Recap

Crew → Year Recap plays an owner's year with their agents back to them, one moving screen at a time, and makes a picture
or a video of it to share. The phone's app shows the same thing.

## What it counts, and what it keeps

- `server/recap-worker.ts` reads every agent's own database (read-only) on a thread of its own, 400 rows at a time, and
  rests after each lot for as long as it took. It runs once a night, and when the page is opened and the last count is
  more than an hour old. Only new rows are read after the first time. It remembers the last few rows it read by what they
  were, not only their number: a database that was put back or replaced is counted from the start.
- What it keeps is `data/recap/counts.db`: numbers by day, by hour and by kind, plus a fingerprint of each thing counted,
  of each chat and of each person. The fingerprints are there because Hermes copies a chat's last turns into the next
  session when it makes room, and a copy isn't a second message. They're made with a key only this OS has
  (`counts.db.key`). **Nothing anybody wrote is ever kept there, and nobody's name or number, nor what a tool is called**,
  only how often a word on a fixed list turned up. Delete the folder and it counts again. It does that by itself, in a new
  file, when the way it's kept changes (`LAYOUT`) or the OS gets another owner.
- That list is `src/lib/recap/habits.ts`: everyday words ("honestly", "idk", "real quick") and the ways people laugh, with
  how often a chatty person uses each. The one an owner is furthest past usual on is theirs. A name, a place or a client
  can't turn up on a shared screen, because nothing off the list is looked for. To add a word: put it on the list with
  its mark and its line, and say how it's spelled in `server/recap-words.ts`.
- `server/recap-words.ts` decides what a person typed. Schedules, hand-offs and notes the system puts in a chat are not
  messages; what's wrapped around a message (a reply, a file's name, a channel's name tag) comes off first. Older lines
  Hermes puts above a message (`[Context around the replied-to message]`, `[Recent channel messages]`) are cut off at
  `[New message]`, names and all. A terminal chat with one question in it is a script's or another agent's, so it isn't
  counted: better one of the owner's short.
- `server/recap-people.ts` decides which of the people who write to the agents is the owner. In a chat app it's the
  account that goes by the owner's name (Settings), whatever else it has been called since. With nobody by that name, it's
  the only account that writes to the agents privately, or the only one ever seen there. A chat whose key ends with an
  account's id is that person's alone, so nothing in it needs a name. When neither settles it, that app is left out: better a message
  short than somebody else's in it. So is a message in a shared chat with nothing to say whose it is (one sent while the agent was busy says which account it
  came from since September 2026; before that it said nothing). Everything is counted
  by person (`tally`), and once a count is done the thread puts the owner's numbers aside (`settled`). The OS reads only
  those.
- Whose thinking it was, and what the AI would have cost, come from the usage ledger (`server/usage-ledger.ts`). Without
  one, the agents' steps say who did what, and there's no money in the recap.
- A step is one tool call. "Each message set off N steps" leaves out what a schedule did, and what its helpers did.
- A job on a schedule is one that ran. A run that was skipped, or swept up before anything happened, isn't one.
- "Stayed on one job" is from what was asked to the last thing done for it, helpers and a carried-on chat included. It's
  over after a quarter of an hour of nothing, or when a timer or a notice wakes an agent that had stopped. The steps it
  takes then still count as set off by the message that asked it to keep an eye on something.
- Under a dozen messages (`src/lib/recap/enough.ts`) there's no recap. All of January still opens on the year before.

## How it's drawn

Everything is in `src/lib/recap/`, with no React and nothing to install, because three places draw with it: the OS's page,
the phone's app (a copy, see below) and the files that get shared.

- `scenes.ts`: every screen, as one sentence and one drawing. `scenesFor()` picks them: a screen with nothing true or
  interesting to say on this OS isn't in the list. An owner with one agent gets their own set.
- `pen.ts`: the drawing kit. A scene is a function of time, so the same second always looks the same. That's what makes a
  video frame by frame the same as the show.
- `film.ts`, `make.ts`, `mp4.ts`: the pictures and the video. The browser's own encoder makes the frames and `mp4.ts`
  writes the file. Each kind of encoder is tried on a dozen frames first, because some say they work and never answer. With
  none that does, and on an OS opened over plain http, the browser records the show as it plays.
- `player.ts`: the show itself. Everything on the canvas is also said in words for a screen reader. Someone who asked for
  less motion gets still screens that wait for a tap.
- `words.ts`: the plain words, and the title at the end (`titleOf`).

To add a screen: write it in `scenes.ts`, say in `scenesFor()` when it's worth showing, and run `test/recap.test.ts`. It
draws every scene for a huge year, a tiny one and an owner with one agent.

## What's shared

Pictures and videos are made on the device and go nowhere until the owner saves or sends them. Agents' names are on them.
Messages, projects, files and places never are. Money is left out unless the owner turns it on for that share.

## The phone

`server/app-line/pages/recap.ts` answers with the numbers (`data: { v: 1, recap, counting, years }`) for an app that draws
the show itself, and with the same story in sentences for one that doesn't. The app carries its own copy of
`src/lib/recap/`, so a change to a scene reaches phones with the next app build. A change to the shape of `Recap`
(`types.ts`) has to keep older apps working: add to it, don't rename.

That copy is one file, made here: `node scripts/recap-page.ts <the app>/src/recap/show.ts`. It packs `phone.ts` (the
player and the maker, with a few calls for the app: start, hold, looks, picture, film), its styles and both typefaces. The
app opens it in a web view with no address and no network. Pictures and videos are handed over in parts, each one asked
for, and the app draws its own buttons over the show. A picture or a video with money in it is only made when the owner's
yes comes with the call. The file also lists the words that copy can draw (`knows`), so the app leaves out one that only a
newer OS has. Run it again after any change in `src/lib/recap/`.

The typefaces are Funnel Display and Funnel Sans (SIL Open Font License 1.1, `src/lib/recap/FUNNEL-OFL.txt`).
