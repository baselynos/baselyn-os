# The scan button on a phone page

For whoever builds the phone app's half. The OS half is built and tested (server/app-line/pages/kit.ts, doc.ts,
protocol/messages.ts; test/app-line-pages-kit.test.ts). Kitchen is the first page to use it
(server/app-line/pages/kitchen.ts), but it's a general piece of the page kit: any area's page can have one.

What it's for: someone unpacking groceries points the phone at one thing after another without leaving the camera.
Each code goes to the OS, and the OS answers with one short line to show over the camera ("Milk, one more. In the
fridge.", "New one. Type its name on the Kitchen page and the house will remember it.").

## 1. How the OS knows the app can draw it

Today's apps (build 6 and older) send nothing about what they draw, and the app silently skips any block kind it
doesn't know. So the OS only sends a scan block to an app that asks for it:

```ts
// os.page, from an app that draws the scan button
{ area: "kitchen", path: "house/fridge", can: ["scan"] }
```

- `can` is a list of words, at most 16. The OS keeps only the words it knows (`"scan"`; since round three, 2026-12-01,
  also `"details"` (§9) and `"slide"` (§10)) and ignores the rest. Anything that isn't a list counts as nothing.
- Send `can` on **every** `os.page` call, including button presses and scans. The page in the answer is built for
  what that request says.
- An app that sends no `can` never gets a scan block. The kit takes it out before the page leaves, whatever the area
  page built. Every page that has a scan button also keeps a typed way in (Kitchen: **Type a barcode**, a button with
  `ask`), so build 6 still works. A plug-in handheld scanner works with that box too: it types the digits and presses
  Enter.

## 2. The block

```ts
{ kind: "scan"; act: string; label: string; hint?: string }
// e.g.
{ kind: "scan", act: "scan", label: "Scan into the fridge", hint: "Point the camera at a barcode. Each one is counted or added, one after another." }
```

- `label`: the button's words (80 characters at most). Draw it like a page button, with a camera or barcode icon.
- `hint`: one line to show over the camera before the first code (200 at most). Optional.
- `act`: the action id each code is sent to. It's never shown.
- A page has at most one scan block, normally near the top. It's a block of its own, not a `PageAction`. Build 6 drops
  unknown fields on actions, so a flag on a normal button would turn into a plain button press with no code.

## 3. What the app sends for each code

Pressing the button opens the camera. For each code it reads:

```ts
// os.page
{ area: <same area>, path: <the path of the page the button was on>, can: ["scan"], act: { id: <block.act>, text: <the code>, format?: "ean13" | "ean8" | "upca" | "upce" } }
```

- `text` is the code exactly as the camera read it, as one line of plain characters (1 to 200). For a shop barcode
  that's the digits. The page checks what kind of code it takes: Kitchen takes EAN-8, UPC-A, EAN-13, UPC-E and
  14-digit case codes, checks the check digit, and treats a 12-digit UPC-A and its 13-digit EAN form as the same code.
- `format` (optional, new 2026-11-29; `PageAct.format`, type `ScanFormat` in protocol/messages.ts): the kind of
  barcode the scanner says it read, exactly one of `"ean13"`, `"ean8"`, `"upca"` or `"upce"`. Send it whenever the
  scanner reports it. Anything else in `format` is refused (`failed`, "That code couldn't be read. Try again.").
  - `"upca"` is 12 digits (both Android and the iPhone send a UPC-A as 12 digits with `"upca"`). It's the same product
    as the 13-digit `"ean13"` with a 0 in front: the house counts them as one, and the repeat guard (§5) does too.
  - `"upce"` is 8 digits as printed (the number system 0 or 1, six digits, the check digit). The OS expands them to the
    UPC-A they stand for and checks that check digit (the OS before 2026-11-29 refused them).
  - `"ean8"` is 8 digits checked as EAN-8; `"ean13"` is 13 digits.
  - Without `format` (build 6, a typed code), Kitchen reads 8 digits as EAN-8 when that check digit is right, else as
    UPC-E.
- No `row`. The page and the scan block are what make it a scan.
- Keep `path` the same as the page the camera was opened from. On Kitchen, the path says where new things go
  (`house/fridge`: the fridge).

## 4. What comes back

The same answer as any button press: a transfer that holds the page as it now stands, with `say`.

- `say` is the line to show over the camera. Show it big for about two seconds, or until the next code. Keep the
  camera open.
- Refresh the page under the camera from the answer, so it's up to date when the camera closes.
- `back: true` is never sent for a scan.

## 5. Repeats: the same code within a second or two

A camera reads the same barcode many times a second.

- **The app** (build 7): after sending a code, it sends that same code again only once it has been out of view for a
  second and 3 seconds have passed since it was sent. A different code goes at once.
- **The OS** (a second guard, in the kit): the same code from the same phone, for the same page and button, within
  2.5 seconds (`SCAN_AGAIN_MS`) of the first one being done, gets the line it got the first time and is **not** done
  again. So "one more milk" can't become two from one sighting. "The same code" is the page's own: on Kitchen a UPC-A
  and its EAN-13, or a UPC-E and its UPC-A, are one. Two reads that arrive at once wait for the first and both get its
  line. One that failed holds nothing: the next read is a scan of its own.
- Two of the same thing on purpose: scan the first, take it out of view, then scan the second after about three
  seconds. Kitchen counts it as one more each time. Say this in the camera's hint if you want, in plain words.

## 6. Errors

A scan that can't be done comes back the way any press does: `ok: false`, with an error whose `say` is plain words.
Show that `say` over the camera in the alert colour (build 7 shows it in red), and keep the camera open. So every
refusal a scan can get is one short plain line: no codes, no digits of the barcode, no raw errors.

| What | `kind` | `say` (Kitchen's wording) |
|---|---|---|
| Nothing readable (empty, more than one line, a `format` that isn't one) | `failed` | That code couldn't be read. Try again. |
| A new barcode while 40 already wait for a name | `failed` | 40 things are waiting for a name. Name one on the Kitchen page first. |
| On a family copy, later: the scan would do something else on the owner's OS now (that barcode was named there meanwhile) | shown on the copy's Kitchen page, not over the camera | That changed meanwhile, so it wasn't counted. Scan it again. |
| Not a barcode's digits or length, or a wrong check digit | `failed` | Those numbers don't add up to a barcode. Check them and try again. (and similar) |
| The page no longer has the scan button (the area changed) | `failed` | That changed since you opened it. Pull down and try again. |
| The area is off | `off` | Kitchen is turned off on your OS. |
| Too many requests from this phone | `busy` | That is a lot of pages at once. Wait a moment and try again. |

On `off`, or on anything that isn't `failed`, close the camera and show the page's own error. The phone's limit on
pages a minute (`DEVICE.pagesPerMinute`, ../server/app-line/limits.ts) counts scans too, so keep the 2-second repeat
rule on the phone side.

## 7. What an older app sees

Build 6 sends no `can`, so it never gets a scan block, and can't press one either: the OS checks a press against the
page as it would have sent it to that app. On Kitchen it sees **Type a barcode** (an `ask` button), and
typing the digits does exactly what a scan does. Nothing it's sent is something it can't draw
(test/app-line-page-kitchen-house.test.ts checks this, and test/phone-pages/check.ts checks every page by the app's
own rules).

## 8. Kitchen's answers, for the app's own tests

- A counted thing the house knows: "Spaghetti, one more. In the pantry."
- A thing kept by level: "Whole milk is here, half. Set how full it is." (The person sets the level on its page after
  the camera closes.)
- Known before, none in the house now: "Whole milk, new. In the fridge."
- Never seen, outside lookup off: "New one. Type its name on the Kitchen page and the house will remember it." (It
  waits under **Scanned, waiting for a name** on the house page.)
- Never seen, outside lookup on and found: "Rolled oats, new. In the pantry. Fix the name if it's wrong."

A family copy (Kira's OS) answers the same way from its copy, and the scan goes to the owner's OS like her other
changes. A copy never asks the outside lookup.

## 9. A form after a scan: `can: ["scan", "details"]` (round three, 2026-12-01; the next app build)

What it's for: scan a thing and fix its details right there (the name, how full or how many, the best-by date, where
it goes, a short note), press **Confirm**, and the camera is ready for the next one. Build 9 and older never see any
of this: the OS sends a form only to an app whose `os.page` names `"details"`, and refuses a Confirm from any other
(`failed`, "That button is out of date. Open this page again.").

### 9.1 When the OS sends one

The answer to a scan (§4) may carry `form` beside `say`:

```ts
// PageDoc.form (protocol/messages.ts)
type PageForm = {
  act: string;          // what Confirm presses (Kitchen: "details"); never shown
  row: string;          // what the form is for, as the OS drew it (a thing and its version); never shown
  title: string;        // what was scanned, in words ("Whole milk is here, half. Set how full it is.", "New one. What is it?")
  note?: string;        // one quiet line under the title
  fields: PageField[];  // 1 to 8, in order
  confirm: string;      // "Confirm"
  skip: string;         // "Skip"
};
type PageField = { key: string; label: string; show?: { key: string; is: string } } & (
  | { kind: "text"; value?: string; hint?: string; max: number; required?: boolean }   // one line, at most `max` characters
  | { kind: "count"; value: number; min: number; max: number }                         // a whole number with − and +
  | { kind: "choice"; options: { value: string; label: string }[]; value?: string; required?: boolean } // 2 to 6 big buttons
  | { kind: "date"; value?: string; guess?: string; hint: string }                    // a printed date, typed
);
```

- Draw it over the camera, in place of the one-line `say`. Keep the camera paused until Confirm or Skip. Let the fields
  scroll when the keyboard is up or at 2x text size, with Confirm and Skip kept reachable at the bottom.
- `show`: draw that field only while the field named `show.key` holds `show.is` (Kitchen: "How many" only while "Keep
  track of it by" is How many, "How full" only while it's How full). A hidden field is still sent, as it stands.
- `required`: Confirm stays off while that field is empty (spaces count as empty).
- `date`: a box for the date as it's printed on the package ("Dec 9", "12/9", "12/9/26", "2026-12-09", "9 Dec").
  `guess`, when there is one, is the OS's own guess in words ("use by about Thu Dec 10"): show it as the box's
  placeholder, in a quieter colour, so it reads as a guess. Empty means keep the guess. `value` is a date someone
  typed before, in the box's own words; sending it back unchanged changes nothing.
- No form comes back for some scans: Kitchen sends none for one more of a lot it already has (that lot already has
  its details; they're changed on its own page), and none when the area has nothing to ask. Show `say` as before.
- A repeat of the same code within the repeat window (§5) gets the first answer whole, form and all, whatever `can`
  the first read sent (a fast-mode read, then the same code with `"details"`, gets the form and is done once).

**Fast mode.** Keep today's behaviour possible: a toggle on the camera, "Ask for details after each scan". With it off,
send that scan's `os.page` with `can` WITHOUT `"details"` (still with `"scan"`): the OS answers with `say` only, exactly
as build 9 gets. Remember the toggle on the phone.

### 9.2 Confirm and Skip

```ts
// Confirm: os.page on the same area and path the scan was sent on
{ area: "kitchen", path: "house/pantry", can: ["scan", "details"], act: { id: form.act, row: form.row, fields: { name: "Rolled oats", how: "count", count: "2", level: "full", useBy: "Dec 30", place: "pantry", note: "" } } }
```

- `fields`: every field's `key` with what it holds, as words (a count as digits, a choice as its option's `value`, an
  empty box as ""). At most 16 keys, each `^[a-z][a-zA-Z0-9]{0,30}$`, each value at most 2,000 characters
  (`PageAct.fields`). Anything else is refused: "That form couldn't be read. Try again."
- The answer is the page with `say` (Kitchen: "Rolled oats: saved. Ready for the next one."). Show it briefly over the
  camera and open the camera for the next code.
- **A Confirm is only for a form the OS sent this phone**, on this page (`path`), for this `row`, within 10 minutes: the
  OS keeps a receipt when the form goes out. Without one (more than 10 minutes, or the OS restarted since) nothing in
  the form is saved, and the OS never says to scan again: the scan was done already, so a second one would count the
  package twice. The answer is the page with `say` saying so, and a card at the top of the page that opens where to
  finish (Kitchen: "That form was open too long, so nothing in it was saved. Spaghetti is in the house already: open it
  to finish there." with a card to that thing's page; for a barcode waiting for a name, the list of the ones waiting).
  Close the form, show `say`, and leave the card for when the camera closes. A page with no words of its own for it:
  `failed`, "That form was open too long, so nothing in it was saved. Open the page again to finish." (final fix pass,
  2026-12-01).
- **The fields are checked against that very form** before anything is saved: only its keys ("That form couldn't be
  read. Try again."); a choice one of its options ("Pick one of the choices for where."), empty only where the form
  showed nothing chosen (an empty "Keep track of it by" or "How full" is refused); a count a whole number in its range
  ("How many is a whole number from 1 to 99."); words within the field's `max` ("What it is: use 60 letters at
  most."); a `required` one filled in ("Type what it is, then Confirm."). A field its `show` hides at the moment of
  Confirm is left out. A wrong value is refused, never swapped for a default; keep the form open.
- **A field sent back exactly as the form showed it is no change.** "Showed" is what the phone was sent: the OS takes
  emoji out of words it sends and covers anything its redaction covers, so a name "Oats 🌾" goes out as "Oats". Sent
  back as "Oats" (spaces aside), it's unchanged, and the thing keeps its own "Oats 🌾": nothing is renamed, no looked-up
  name approved, no note rewritten by coming back as it was. Send every field anyway; the OS leaves out the unchanged
  ones itself.
- **A repeat** (the same Confirm sent again because the answer was lost, or sent twice at once) is answered with the
  first one's answer, and nothing is saved twice: the first claims the receipt before anything is saved, and the same
  fields at once wait for it. Different fields after (or while) it was saved: "That was saved already. Open it on its
  page to change it again."
- After a Confirm, that scan's barcode scanned again is a second one on purpose: the very repeat entry (§5) of the scan
  that brought this form is cleared, once, and only while it's still the one there. Nothing else is touched (a later
  scan of the same barcode keeps its repeat window, even when an older form for it is confirmed after).
- **Skip** sends nothing. What the OS did with the scan stays as it is.
- A refusal comes back as any refusal does (§6): `failed` with plain words. Show it on the form in the alert colour and
  keep the form open, so the person can fix it or Skip.

### 9.3 What the OS does with a scan and its form (decided 2026-12-01)

**The thing is added at scan time, as today, and Confirm corrects it.** So the phone going away before Confirm never
half-adds anything: what's there is exactly what a scan without a form makes (one more, a new one from what the house
remembers or from the outside lookup, or one kept waiting for a name). Confirm is a change of that thing like any
other:

- Only what differs from what the form showed is saved: a name sent back as it was is not a rename (and doesn't approve
  a name the outside lookup gave: that's the waiting pile's own **That's right**).
- A thing (`row` "item|<id>|<version>"): Confirm changes it only while it's still the version the form was drawn on.
  Someone changed it since (a level set on the OS, one more from another phone): refused, "Someone changed it since you
  opened it. Pull down and try again." Nothing in the form is saved; the person scans again or Skips.
- A barcode waiting for a name (`row` "unnamed|<code>|<the scan's identity>"): Confirm names that very scan (the name
  is needed) and adds it with what the form says. The identity is the scan's own (on a family copy, worked out from her
  change: the same there and on the owner's OS), never its time, so the row reads the same however often the page is
  drawn again. If the owner's lookup named that very scan meanwhile, the person's name and every detail go on the thing
  the lookup made of it (the same thing on both OSes), as long as nobody has changed it since; its kind of food and
  guessed date then come from the person's name, exactly as without the lookup ("Chicken" in the fridge: meat, two
  days). Named or let go meanwhile by someone, or a later scan of the same barcode: refused, "That isn't waiting for a
  name any more. Look again." It never lands on another lot of the same barcode.
- **A repeat Confirm**: answered from its receipt (§9.2). A Confirm made on an older version (an old form left open) is
  refused as above.

On a family copy (Kira OS) it's the same, from what came over; each Confirm goes to the owner's OS as her change.

### 9.4 Kitchen's form, field by field

| key | kind | when |
|---|---|---|
| `name` | text, max 60, required | always (filled in for a thing; empty for one waiting) |
| `how` | choice: `count` How many, `level` How full | a barcode waiting for a name; one single bottle, jar or carton that was only counted (2026-12-29) |
| `which` | choice: `this` Yes, this one, `another` No, another one | a thing with a barcode kept by how full: is it the one here? "Another" adds a second one beside it, full, and changes nothing about the first (2026-12-29) |
| `count` | count 1 to 99 | a counted thing; one waiting (shown while `how` is `count`, when it's asked) |
| `level` | choice: `full`, `most` (Three quarters), `half`, `quarter`, `low` (Almost empty), `empty` | a thing kept by level (while `which` is `this`, when it's asked); the others while `how` is `level` |
| `words` | text, max 40 ("about 2 lb") | a thing described in words |
| `useBy` | date; also "about 6 days" or "today", for food with no date on it: a person's own guess, never a printed date | always |
| `place` | choice: `fridge`, `freezer`, `pantry`, `other` (Somewhere else) | always (a move re-guesses a guessed date) |
| `note` | text, max 80, optional | always |
| `look` | choice: `own` Its own, `plain` Plain: the picture that stands on the shelf for its barcode | a thing whose own cut-out is shown, and only to an app that says `"data"` (2026-12-29) |

`form.drawn` (2026-12-29) goes only to an app that says `"data"` as well: what the drawn kitchen knows of the thing, so
the app can ask the same things as pictures, a step at a time, and send the same `fields`:
`{ v: 1, name?, place?, bin?, art, cut?, fill?, day?, good?, date: { today, useBy?, typed } }` (docs/FAMILY-KITCHEN.md
"The places, drawn"). No `name`: nobody has said what it is yet. `bin`: the bin of the fridge's door it goes in (0 to 3).

## 10. A slide on a row: `can: ["slide"]` (round three, 2026-12-01; the next app build)

A row may name one of its own press-and-hold `actions` to offer on a slide across the row:

```ts
{ kind: "row", id: "item|h1|3", title: "Lettuce", actions: [ /* … */ { id: "tossed", label: "Thrown out", look: "red", confirm: "Throw out Lettuce?" } ], slide: "tossed" }
```

- Sent only to an app whose `os.page` names `"slide"`; build 9 and older never get `slide` (the kit takes it out), and
  the same action stays in the press-and-hold menu for them.
- `slide` is always the `id` of one of that row's `actions` (a slide that names none isn't sent). Draw it with that
  action's `label` and `look` (red: the alert colour). Slide from right to left.
- A slide is pressed exactly as that action from the menu: ask its `confirm` first when it has one, then send
  `act: { id: <that id>, row: <the row's id> }`. The OS checks it against the page as it stands, the same as any press
  (a row that changed since is refused: "That changed since you opened it. Pull down and try again.").
- Kitchen: a house thing's slide is **Thrown out**; a barcode waiting for a name, **Let it go**.

## 11. Protocol files changed in round three

The final fix pass (2026-12-01) changed none of them: a form that came back too late answers with a `card` block (with
`open`), which every app already draws.

`server/app-line/protocol/messages.ts` (the phone app keeps a byte-identical copy): `PageCan` gains `"details"` and
`"slide"`; `PageDoc.form` and the types `PageForm`, `PageField`; `PageAct.fields`; the row block's `slide`. Nothing
was taken away or changed in meaning: an app that sends `can: ["scan"]` (build 9) gets byte for byte the pieces it got.

## 12. Project file rows

`choose`, `icons` and `docpics` are independent entries in `os.page.can`. Keep sending the entries on each
request, including actions and the next part of a list. A phone that sends none of them gets the existing rows.

- **Choose** adds the **Icon** action on file and folder rows in the owner's local `p/` projects. The action's
  `choose.options` holds the values, labels and optional icons for the picker. Mark `choose.value` as selected.
  The first option is **Preview** with value `""`. Pressing an option sends
  `act: { id: "icon", row: <row id>, text: <option value> }` on the same page.
  The OS returns the updated page with `say: "Icon saved."` or `say: "Preview restored."`.
  A value outside the picker is refused with "Pick one of the icons or choose Preview."
- **Icons** adds `row.icon` when the owner picked one. Draw it in the lead's place. Clearing a pick shows
  the original picture or type badge again. Icon picks are saved in the OS's private data directory.
  New phones also get **Folder** and **DMG** type badges where they apply.
- **Document pictures** adds `lead: { picture }` for a document's small WebP. Pass that picture's opaque
  `ref` to `files.open` and pull it the same way as a video poster. The row's `open.file` still opens the
  document itself. Text, Markdown, CSV, HTML and PDF can have a first-page picture. HTML is read as text.
  Word files (`.docx` and `.doc`) keep their type badges. If the small picture fails to open or pull,
  draw the type badge and keep the row usable.

Rename isn't offered. The owner decided on 2026-12-11 that project files are never renamed from the phone. Folders and files get **Icon** only.

## 13. Project pages in Build 30

On every `os.page` request the phone names the pieces it draws. For Projects, `steps` draws the stage strip,
`doors` draws the door tiles, `checkline` draws the check block, and `buildcard` draws the build block.
The same pages send a stage line, rows and cards to a phone without those capabilities. The move-stage picker
also requires `choose`. A check press sends its check id as `row`. A build share switch sends the build id as
`row` and its new value as `on`. Both go through `os.page`.

A phone that advertises `upload` may get the owner action `add_files` on a local project or its folders.
Start each file with `upload.begin` for `project`, send it in parts, and finish the transfer. Only then press
the action with `files` containing the finished transfer ids. On the project front page, `text` carries
`photos` or `notes`. On a folder page, omit `text`. A completed upload is private until that press. Uploads are
bound to the phone and the project folder it opened before sending them. A retry uses the same destination. A name already
in use gets a number. The OS accepts up to 20 files in a batch, 2 GB per file and 8 GB per batch, subject to
the OS's own upload limit.

The share extension lists projects with `os.page` using area `projects` and an empty path. It opens the chosen
project's page using the path supplied in the row's `open` link. With `upload`, that path uses the project's
lasting id. A project slug can move to a different folder when a root goes offline. The app asks for a face or fingerprint before an
action marked `owner: true`. The OS accepts it on a paired owner phone and checks that the current page offers
the action for the chosen row.
