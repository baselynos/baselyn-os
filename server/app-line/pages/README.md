# Phone pages

An area's phone page is data the OS sends (`PageDoc` in `../protocol/messages.ts`); the app draws it with its own
parts. Everything rides on two calls: `os.areas` (the list of places) and `os.page` (one page). Do not add a call.

| File | What it is |
|---|---|
| `kit.ts` | `definePage`, `say`, the block helpers, and `makePages` (the checks every request and answer goes through) |
| `doc.ts`, `words.ts` | the pure halves of the kit: blocks and checks; dates, counts, sizes and money in words |
| `slow.ts` | reading something slow without holding the OS: `pacer`, `turn`, `kept`, `LOADING` |
| `places.ts` | THE LIST of which switches are places a phone is shown |
| `index.ts` | the registry: one import and one line per area |
| `<area>.ts` | one area's page. `schedules.ts` and `calendar.ts` are the patterns to copy |
| `media.ts` | what the Make areas share: the one walk of the Library they all read, what Studio made, plain names |

## Add an area page

1. `pages/<area>.ts`, where `<area>` is the switch id (`src/lib/instance-defs.ts`) and is in `PLACES`:

```ts
import * as things from "../../things.ts";            // the OS module the area's own screen reads
import { count, cut, definePage, doc, fail, fields, lookup, pathTo, row, say, section, slice, to } from "./kit.ts";

export default definePage({
  area: "things",
  fact() { const open = things.list().filter((t) => !t.done).length; return { fact: count(open, "thing") + " open" }; },
  actions: {                                           // every button the area's pages may show, by id
    done(ctx, act) {
      const thing = lookup(things.get(act.row ?? ""));  // the row is checked against real data: "no longer available"
      things.update(thing.id, { done: true });          // the same call the OS's own button makes
      return { say: "Marked done." };                   // { back: true } leaves the page (after a delete)
    },
  },
  page(ctx) {
    const [kind, id] = ctx.parts;                       // "" = the first page; "thing/<id>" = one thing
    if (kind === "thing" && id) return one(lookup(things.get(id)), ctx);
    if (kind) fail("not-found", "That page is no longer there. Go back and open it again.");
    const { rows, next } = slice(things.list().filter((t) => !ctx.q || t.title.toLowerCase().includes(ctx.q.toLowerCase())), ctx.cursor);
    return doc("Things", [section("Open", rows.length), ...rows.map((t) => row(cut(t.title, 90), {
      id: t.id, sub: say.when(t.dueAt), lead: { check: t.done, act: "done" }, open: to.path(pathTo("thing", t.id)),
    }))], { search: { hint: "Find a thing" }, empty: "Nothing here yet.", next });
  },
});
```

2. Add it to `index.ts`: its import, and its name in `PAGES`, each on a line of its own.
3. Its made-up data in `test/phone-pages/<area>.ts` (`export const demo: Demo`) and its test in
   `test/app-line-page-<area>.test.ts` (copy `test/app-line-page-schedules.test.ts`).

## What the kit does, so a page does not

- **Is the area there.** Not a place, switched off, or no page: refused before `page` runs, and again when the
  phone pulls the download. A page only passes `on` when its switch is not the whole story (see `calendar.ts`).
- **Checked inputs.** `ctx.path` (300 characters at most; `ctx.parts` is it split at `/` and decoded), `ctx.q` (200,
  trimmed), `ctx.cursor`, `act.id` and `act.row` (200), `act.text` (20,000). Build paths with `pathTo(...)`.
- **Buttons.** A press whose `id` is not a key of `actions` is refused. After the handler, the kit draws the page
  again and adds the handler's `say`.
- **Redaction.** Every string of the answer goes through the OS's `redact` once, in `makePages`. Do not call it.
- **What the app draws.** A piece only newer apps draw (today the scan button, `scan(act, label, hint)`) is sent only
  to an app that says so in `os.page`'s `can`; the kit takes it out for any other, so a page builds it without asking
  (`ctx.can("scan")` says, if a page wants to know). Keep a typed way in beside it for older apps. A scan is pressed as
  the action it names with the code as `act.text`; the same code from the same phone a moment later is done once.
  Contract: docs/PAGE-SCAN.md. Two more pieces since round three, each only to an app that names its word: a small form
  after a scan (`"details"`: an action answers `{ say, form }`, and the page's `forms` handler gets its Confirm with
  `act.fields`, only the fields that differ from what the form showed; docs/PAGE-SCAN.md §9), and a slide on a row
  (`"slide"`: `row(…, { actions, slide: "<one of its action ids>" })`; §10). A Confirm whose form the kit no longer
  holds (ten minutes, a restart) goes to the page's `formLost`, which answers in words with a `link` to where to finish
  (never "scan it again": the scan was done already). The kit fits every answer to what the app said it draws (`fitFor`
  in doc.ts). A `choose` action opens a picker and sends the selected value as `act.text`, including an
  empty string for an explicit blank choice. The kit drops the action unless the phone names `"choose"`
  and drops `row.icon` unless it names `"icons"`. Projects offers **Icon** on local file and folder rows
  and saves the owner's pick in the OS's private data. See docs/PAGE-SCAN.md §12 for the action and its replies.
- **Size.** 1 MB at most. A long list sends `slice(all, ctx.cursor)` and its `next`; a long list in groups sends
  `grouped(all, ctx.cursor, group, draw)`, which puts each group's heading above its first row in whichever part
  that falls. Cut long words with `cut`.
- **The transfer.** The page goes out as a download only that phone can pull.

A page still does these itself:

- **A new button that hands something to an agent or an AI company** goes in the phone app's `PAGE_AI` table too
  (`app/src/store/onlineai.ts` in the phone repo), or the phone sends it without asking the owner first. Apple's rules
  want that question asked before anything personal goes to an online AI.
- Check `act.row`, and any id in `ctx.parts`, against real data (`lookup(found)` answers "no longer available").
- Ask `ctx.on("projects")` before naming a project or linking into another area, and never show another
  project's rows when the page is inside one. Names of the owner, the OS and the agents come from
  `config.instance` and the roster, never from the code: `main` runs on other people's OS too.
- `fact()` is cheap (no network, nothing slow). One that throws, or takes over 1.5 seconds, shows no fact.

## Each area's icon (`Area.icon`)

Every row of `os.areas` carries `icon`: the icon the OS's own screens draw for that place, by its lucide name
(kebab-case, `"notebook-pen"`), or one of the OS's own drawings: `bw-calendar` (today's date in a calendar) and
`bw-projects` (the B folder, sent for Projects on the owner's own OS only; anyone else's gets `folder-kanban`). The names
are in ONE table, `icons.ts`, which only the server reads. A place with no name there sends no `icon`, and the app
picks its own; an app that doesn't know a name picks its own too and still shows the place.

- **A new place** needs its name in `icons.ts` (`test/app-line-area-icons.test.ts` fails until it has one).
- **An icon changed on the OS** (`CORE_VIEW_ICON` in `src/shell/Chrome.tsx`, a Crew side panel row, Rooms' or
  Channels' rows, Studio's `MODES`): change its name in `icons.ts` too. The same test reads those files, turns each
  icon into its lucide name through lucide-react, and fails when the two disagree.
- **An add-on's place** sends the name in its own `icons` (`AddonClient`, `{ <place id>: "<lucide name>" }`), checked
  against the icon its `ui.tsx` gives that view.
- Kitchen, Inbox and Overnight review have no icon of their own on the OS's screens yet: `icons.ts` names the phone's
  picks for them (`cooking-pot`, `inbox`, `moon-star`).

## A look does nothing, and holds nothing up

Two rules every `fact()` and `page()` keeps. `test/app-line-pages-readonly.test.ts` and `scripts/phone-load.ts`
check them.

- **A read only reads.** Nothing a phone looks at may start an agent, run a tool or a collector, check a sign-in,
  send a request to a site or a service, raise a notification, mark something read, or write anything (the small
  pictures the phone opens are the one thing made, in the OS's own thumbnail folder). Many of the OS's own "get"
  functions do more than read, because its own screen wants them to: `library.tree()` runs the capture sweep,
  `family.month()` takes an idea that is on the calendar as accepted and starts its planning, `usage.overview()`
  runs limit checks and the collector, `services.list()` checks every site. Use the read-only door beside each
  (`library.listSliced`, `family.monthToRead`, `usage.saved`, `services.saved`), or add one to the module with the
  default unchanged, and show nothing where the OS has not read anything yet.
- **Nothing holds the OS.** The OS is one process: while a request walks a big folder on the share, every screen and
  every phone waits. No request may hold the thread longer than 50 ms (250 ms the first time). Read anything big an
  entry at a time with `const breathe = pacer(); for (…) { await breathe(); … }`, and keep a slow reading in the
  background with `kept(read, freshMs)`: a page awaits `kept.now()` and says `empty: LOADING, every: 5` while there is
  none yet; a `fact()` awaits `kept.now(400, 0)`, which never waits on a reading it already has. `os.areas` is asked
  every time the phone's OS tab opens.

What each area's `fact()` and `page()` touch today (2026-11-27; keep it true when a page changes):

| Area | Its row in the OS tab | Its pages | Anything beyond a read of this OS's own files |
|---|---|---|---|
| Approvals | the approvals store and the asks, read-only | the same | nothing |
| Calendar | what the page last read (memory) | the Family calendar, and the Calendar view's sources where an OS has that view | a READ of Google Calendar through the OS's sign-in (Hermes' Python helper is run for it), at most once a minute, shared |
| Channels | `channels.badge`: the open channels' counts, kept until a save in Channels or a change to a Crew chat's record (15 s at most), never opening a channel that's put away | the channels' files as kept in memory once read, the Crew list's marks for the chats they link (`chatMarks.peek`: Hermes' database read-only, no starting point filed, no restored database started over, no room loaded), and whether the phone's talks list has a linked chat (`crewSearch.listedChats`: its own rules, one read per agent), all through `channels.look` and sharing one 50 ms wait on a busy database (past it, no link this time) | buttons only: a note, or a link with a few words, dropped in as a note, and Mark read (the OS's own Channels calls); nothing goes to an agent. A look makes no starting set and saves no fix to a reply |
| Content | the kept counts | the content database, the X queue without link previews, Instagram post folders, the newest digest file (`digest.latest`, no preview fetched) | buttons only: tick a need, move a saved video (watched, skip, put back, watch it for me), save a morning pick, approve or set aside an X post (a state inside the OS); Film's Record It puts a take in the Inbox, or in the folder of the video it's for |
| Family | the ideas the OS keeps | the month, read with `family.monthToRead` | the same READ of Google Calendar as Calendar; no idea is linked, nobody is told, no planning starts |
| Kitchen | the kitchen file (on a family copy: what came over, and the changes on their way) | the same, through `kitchen-side.ts` (`kitchen.peek`: no calendar read, no weeks made, nothing written) | buttons only: the same changes the OS's own Kitchen buttons make (on a copy: queued for the owner's OS) |
| Files | the config | the workspace's folders, an entry at a time | nothing |
| Library, Studio, Video, Motion, Voice | the last walk (one older than 5 minutes is walked again in the background) | the last walk of the Library, in slices; no `tree()`, no capture sweep | a small picture is made in the OS's thumbnail folder when the phone opens one |
| Artifacts | the shelf's index, as kept in memory | the same, a page's own file, and what was saved in it | what the player sends: what was done in a page, a pin, Put Away, Start Over |
| Office | the recent list (it looks whether each file is still there) | the same | nothing |
| Pages, School | their own database | the same | nothing (School's module is only loaded where School is on) |
| Projects | the kept count of active projects | project folders an entry at a time, the handoff note, the project work and portal stores, Jot, the project chats file, and the owner's icon picks if the phone draws them | owner buttons use the same project work and portal modules as the desktop. Uploads, file notes and fact approvals begin with a button press |
| Market | the saved list of skins, add-ons and setups, and which are on this OS (`catalog.localCatalog`) | the same | buttons: Look for New asks for the list, Get and Use and Update fetch a skin (face or fingerprint first), Use and Go Back switch the look. A picture this OS has not kept yet is fetched once, by its checksum, when the phone opens it |
| Overnight review | the review as last made | the same | nothing (no review is made) |
| Schedules | the jobs as last listed | the same, and one job's kept runs | lists this computer's timers and crontab through a shell (`systemctl list-timers`, `crontab -l`: read-only, at most every 30 seconds), as the OS's own Schedules does |
| Skills | the kept reading | each agent's skills folder, an agent at a time, in the background | nothing |
| Songs | the song jobs in memory | the same, and the takes in the Library | nothing (the song service is not asked) |
| AI usage | the numbers on file | the numbers on file (`usage.saved`) | nothing: no collector, no limit check, no OpenRouter |
| Web | the sites file | the sites file and the last check on file (`services.saved`) | nothing: no site is asked |

Today (`today.get`) reads today's calendar the same way as Family, and Jot's list reads Jot's database.

## Files

`await ctx.ref.file(path, home, where)` gives a `FileRef` this phone can open through `files.open`. `home` is where the
file lives: `"library"`, `"projects"` (a project's folder), `"files"` (a Files workspace) or `"content"` (a Content
folder). The kit finds that folder from the config, so a page cannot offer a file from anywhere else; `where` is the
plain words under its name. It answers `null` for a file that may not be opened, and `file(ref)`, `pictures([...])`
and `to.file(ref)` leave a null out. `ctx.ref.text(id, title, read)` turns long words of the page's own into a note.
A file kept under the OS's `data/` folder cannot be offered yet (ask the lead: it needs a new source in `../files.ts`).

A picture's small version, for a grid or a row's left side: `ctx.ref.small(ref)` (null for anything that is not a
picture or a video this phone was offered; a video's is its poster frame, made by ffmpeg when the phone first opens
it, `../poster.ts`). Send it as a `pictures` item's `thumb`, or as a row's `lead: { picture }`; when it is null, a
row keeps its tag (`Video`, `Pic`).
`ctx.ref.small(ref, true)` also offers supported text documents as small pictures when the phone
names `"docpics"`. The small reference opens a 480-pixel-wide WebP through the same checked transfer
and memory cache as the video poster. Text, Markdown, CSV and HTML are supported. A document the
renderer can't read falls back to its type badge.
`media.ts` holds what the Library and Studio areas share: the Library as last walked in the background
(`everything()`: its files, the ones made from a prompt, its folders), a whole page of clips (`clips()`), and names,
lengths and makers in plain words.

## Rules for actions

An action is a write from a phone. Offer only what the owner already does with one click on the OS's own screen
for that area, and call the same server function that click calls, so its rules hold.

- Nothing that sends, pays, posts or publishes outside the OS. Nothing that reads a secret.
- Nothing that deletes without `confirm: "Delete this for good?"` on the button; `owner: true` asks for a face or
  fingerprint first, for anything the OS itself guards.
- `ask: { hint }` brings typed words as `act.text`: check them (`words(act.text, 500, "Enter a shorter name.")`) before use.
- Refuse in plain words with `fail("failed", "…")`. Read-only is fine where a write is risky.

**One of the app's own screens** (Artifacts' player: `artifacts.ts`) asks while it's open through `calls` in `definePage`: `{ can, run }` by act id, answered with `data` alone. No button offers them, so the kit checks nothing but `can`: the handler checks the path, the words and the files.

## Words

Every string is shown as written. Plain jobsite English, no hype. No codes, ids, hashes, file paths as status, raw
statuses or raw errors: map each status to words (`stateWords` in `schedules.ts`), and for a failure say that it
failed and where to look, not the error. Dates and times only through `say` (the OS's own time zone):
`say.when(iso)` "Today 3:00 PM", `say.day(ymd)` "Mon Nov 30", `say.dayHeading(ymd)`, `say.ago(iso)` "5 min ago",
`say.lately(iso)` for when something last changed ("3 hr ago", then "Yesterday", "Mon Nov 2").
Counts through `count(n, "job")`, money through `money(51.2)` "$51", sizes through `size(bytes)`. An agent's `face` is its profile id; its name on screen is its display name.

## Run its test, see its JSON

```sh
node --test --test-concurrency=1 test/app-line-page-<area>.test.ts    # one page
node --test --test-concurrency=1 test/app-line-page*.test.ts          # the kit and every page
node --test test/app-line-pages-valid.test.ts                         # every area's pages, by the app's own rules
node scripts/phone-load.ts                                            # how long each request holds the OS, at size
node scripts/phone-page.ts areas                                      # what os.areas sends
node scripts/phone-page.ts <area> [path] [--q words] [--cursor next] [--act id --row id --text words]
```

The script starts a throwaway OS with that area's made-up data, pairs a test phone, prints the `PageDoc` the phone
would get and stops. `--demo <other>` uses another area's data. Made-up names only (Harbor Street Bakery, Nadia,
Tomas, Priya, Lantern, Millbrook, Juno, Alex): no real person, client, path or key in a page, a test or a fixture.
