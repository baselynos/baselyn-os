# Artifacts (Files → Artifacts)

- **What it is:** a page your crew made to play with, try or pick from: a mini game, a 3D world, a working demo, a wireframe. It opens full screen on the OS and in the phone app, never in a browser, and remembers what's done in it. An agent makes it; the owner opens it, pins it, puts it away or deletes it.
- **Who may do what:** `artifacts.*` actions (agents: list, get, make, update) never delete, pin or save into one. The owner's routes (`/os/api/artifacts`) refuse any `Authorization` header (403). Agents can read what was saved in one (which look was picked, the best score): the page should save answers in plain words.
- **How an agent knows:** its switch's `agents` line (`src/lib/instance-defs.ts`) goes to every agent as it connects (addons/README.md, "Tell the crew it's there"), and `HOW` (`server/artifacts.ts`) has the rules. Change a rule there, not in a copy of it in an agent's own notes.

## Files
- **It was an add-on until 2027-01-01** (`addons/artifacts`). Its data folder, links, switch and actions are the same, so a shelf made then is still here. An OS that has that add-on takes its folder and its four lines out when it takes this in.
In `src/artifacts/` unless it says otherwise.
- `model.ts`: the kinds, the limits, what may be saved, the link. `server/artifacts.ts`: the store and routes, and `HOW` (the rules an agent reads in `artifacts.list` and the action descriptions). `server/app-line/pages/artifacts.ts`: the phone; what its player asks goes through `calls` (that folder's README). `view.tsx`: the shelf and the player. `data.ts`: the shelf's one shared copy.
- `saver.ts`: keeps what's done in a page, the same file for the OS's screen and the app (rules below).
- `box.ts`: the closed box. `server/artifact-shot.ts`: one look at a new page in headless Chrome (its picture, and what's wrong with it, told to the agent that made it).
- `samples/*.html` are the three pages the demo and the tests use. `samples.ts` is written from them.
- **The phone app holds copies** of `box.ts`, `model.ts`, `saver.ts` and `samples.ts` (`app/src/artifacts/`). After changing any of these, or a sample: `node scripts/artifact-box.ts [the app's src/artifacts folder]`. Never edit the copies.

## The box (don't loosen it without a reason written here)
- The page is content from outside, even when our own agent wrote it: it may hold words from an email or a website. It's drawn as the words of a sandboxed frame inside an outer page we wrote, whose first tag is the policy. It has an origin of its own: no cookies, no OS address it could call, no network but the public script libraries in `LIBRARIES`, no camera, microphone or place, no windows, dialogs or downloads.
- The server sends the same policy and `sandbox` again as headers, so opening the page's address by itself is as closed as in its frame.
- **A script written in the page runs only with the box's mark** (`nonce`, put on each one as it arrives by the first lines in the frame, or as it's taken out of a `<template>`). It keeps no script out. It's there because a script address can't carry one: `location = "javascript:'…'"` swapped the page for a fresh one those first lines never ran in, with its peer connections back (Safari did; a page could tell any address a few words that way). A link to a place in the page (`#two`) is gone to as the page's own: in a frame like this it reads as one on the page round it, and Chrome lost the whole page that way. (A script does it with `location.hash = "two"`, never `location.href = "#two"`.) A link written as `javascript:go()` still works: its words are run, and nothing is gone to.
- **In the Android app** (`wall` and `low`, which only the app gives): its web view has no rule against peer connections, so the app takes them off every frame in native code, and lets its web views reach the public libraries and nothing else. The outer page draws the made one only where that was done, and says `bw:old` if not. Android also tells a page there's no bar at the bottom, so the box puts in how tall it is wherever the page says `env(safe-area-inset-bottom)`. That's done to what the agent wrote and never to what was saved, and the app tells the open page again when the bar comes or goes. No web view there loads anything before Android has said the network is shut.
- `artifact-shot.ts` opens a new page with Chrome's own sandbox on. Where that can't run (some containers) the page isn't looked at and gets a drawn cover; `CHROME_NO_SANDBOX=1` is for test machines.
- **Left open on purpose:** a page can load any file from those public libraries, so it could tell one of them something by the address it asks for (a file name). A browser may also look a name up or shake hands with an address the page only hints at (`preconnect`), with nothing else sent (not in the Android app, where that's shut too). Don't put private things (the home's floor plan, a client's papers) in an artifact.
- `localStorage` in the page is a stand-in: every change goes to the screen round it, then to `<id>.saved.json`. At most `SAVED_MAX` characters, because the phone sends it as one press. A change is told at once and then at most every 120 ms, so a tap and then Back keeps the tap.
- The outer page speaks first (`bw:from`, before the made page has run) and answers `bw:drawn` once two frames are drawn; `artifact-shot.ts` waits for that before the cover picture.
- On a phone the page runs to the bottom edge. `html` gets the home bar's height as padding, so what's in the page's flow ends above it; a bar fixed at the bottom needs `env(safe-area-inset-bottom)` itself (`HOW` says so). The page's own background colour is told again whenever it changes, for the bar above it.
- The finger listener on `document` is needed: an iPhone gives a frame like this no touches when only its `window` listens.
- A tapped link is handed over and asked about first. One written from the root (`/?project=…`) opens that place in the OS or the app.
- What the page says is read strictly by `heard()`. Add a word there and nowhere else.

## The store
`data/artifacts` (0700; files 0600; off limits in Files): `index.json`, `<id>.<n>.html`, `<id>.<n>.webp`, `<id>.saved.json`. Ten versions each, 300 artifacts, 1 GB. A shelf that can't be read answers 503 and is never written over. The newest version opens until the owner picks an older one; a new version is offered to an open page, never swapped under it.

## Saving (two screens may have the same one open)
- A screen sends only what changed, never the whole of it: `{screen, parts: [{n, start, set, gone}]}`. A part that has gone out once keeps its number and its words until the OS answers; newer changes wait beside it. So a send that did arrive but whose answer was lost can go again, and never writes over what came after it.
- The store's one rule is `taken()` in `saver.ts` (the server, the app's practice OS and the tests all use it): each part once, by its number, and none from before a Start Over. `<id>.saved.json` holds what's saved and the last numbers heard from each screen (`Kept`).
- The answer is `{saves, was, start}`: how often it has been saved, how often before this send, and how many Start Overs. A page from before a Start Over is told `old()` and opens again; one that comes back to the front and is `behind()` opens again too, never while it's being used.
- One send at a time for each artifact, also across a quick close and reopen. A send that didn't arrive is kept, said once, and tried again. A page opens only once `settle()` says everything is in: until then the screen says "Saving what you did last."

## Tests
`test/artifacts.test.ts` (server), `artifacts-saver`, `artifacts-box` (a real Chrome tries to get out), `artifacts-shot`, `app-line-page-artifacts`, `artifacts-browser` (the shelf and the player, clicked through). Made-up pages only.
