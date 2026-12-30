# The film camera on a phone page

For whoever builds the phone app's half. Content → Film is the page that uses it
(server/app-line/pages/content.ts); the shapes are in protocol/messages.ts (`PageAction.film`), the rule that keeps it
from an app without one is in pages/doc.ts (`fitActions`), and the tests are in test/film.test.ts.

What it's for: the owner opens a clip, presses one button, and is filming, with the words to say right under the lens.

## 1. How the OS knows the app has one

The app says `"film"` in `can` on every `os.page`, next to `"upload"`. `can` holds 16 words at most: one more and the
OS reads the whole list as empty. An app that doesn't say `"film"` gets the page it always got: a button with `upload`
keeps its file sheet, and a button with only `film` is left out.

An app that has the camera but gets a button with `upload` and no `film` (an older OS) opens its file sheet as before.

## 2. The button

```ts
// on a clip
{ id: "record", label: "Record It", look: "yellow", upload: { max: 4 },
  film: { say: "Forty loaves. One oven.", seconds: 10, clip: "i_82f1" } }
// a clip with no talking
  film: { steps: ["Look at the lens.", "Nod."], seconds: 5, clip: "i_82f1" }
// on the list: no clip, no words
{ id: "just", label: "Just Record", look: "yellow", film: { inbox: true } }
```

- `say` (6,000 characters at most) or `steps` (20 at most, 300 characters each), never both, and maybe neither.
- `seconds`: how long the clip should be, 1 to 1800. A mark, not a limit: never stop a recording at it.
- `clip`: which clip it is, only with `upload`. The receipt names it back (§4). A button without it (an OS from before
  receipts) is the file sheet's: the camera needs a way to know its take arrived.
- Pressing it opens the camera straight away.

They come from the clip's note: `Say:`, `Do:` and `Length:` (`clipCue` in src/lib/ideas.ts). "Nothing. No talking."
under `Say:` means no words: only when the whole of it is such an instruction ("There's no talking me out of this." is
a line to read), and never in quote marks. Quote marks around the whole line are left off.

## 3. Where a take goes

- **`film` with `upload`** (a clip): the lane the file sheet uses. `upload.begin` with `for: "project"`, then the same
  button with `files: [<transfer>]`. The OS answers `say` ("Got it. It's in your Inbox."). The same transfer pressed
  again is the same take, so after a lost answer press again. A video file only (`.mov`, `.mp4`).
- **`film.inbox`**: `upload.begin` with `for: "inbox"`, then `inbox.add`. The button is never pressed on the OS.

Opening a clip lets that phone start an upload for it for 12 hours; open the clip's page again before sending a take
that waited longer. An upload nobody touched for a day is gone: start it again from the file.

## 4. The receipt, and what the phone must keep to

A take is never lost. The phone deletes its copy only on a receipt for that very take, or because the owner said so.

```ts
type Filed = { transfer: string; where: "inbox" | "video"; clip?: string; size: number };
```

- **A clip:** the answer to the press is a page with `filed: Filed[]`, one for each file pressed. `clip` is the button's
  `film.clip`. Sent only to an app that says `"film"`.
- **The Inbox:** ask with `inbox.add { files, receipts: true }`; the answer has `filed` beside `added`. No `clip`. A
  phone that doesn't ask gets the answer it always got.
- `size` is the file's bytes counted on the OS's disk as it was put away, and counted again under the file's last name: one
  that came out short is an error, never a receipt, and the same upload pressed again puts in a whole one. Asked again
  with the same upload, the receipt is the same, wherever an agent has moved the file since. One the OS can't vouch for
  is left out.
- An upload is a take of the one clip it was pressed into. Pressed into another while it's going in, it's turned away.

The phone:

- deletes its copy only when `transfer`, the place (`clip`, or `where: "inbox"` with no `clip`) and `size` all match what
  it filmed. `size` is what the camera's file came to when filming ended, not what the file is now. An `added` list, a
  `say`, a page that came back or an upload that finished is not a receipt. With none, the take stays and says so;
- sends and files a take on the pairing it was filmed for, and stops when the pairing changes, whatever was on its way;
- writes the upload's id down before it files, so the same take is never filed twice;
- sends a take whose clip answers `not-found` to the Inbox instead;
- in practice sends nothing: a pretend OS gives no receipts, and the take stays until he deletes it;
- compares that size again before it sends, before it deletes, and with what the OS says when an upload carries on. A file
  with more in it than was counted (the camera was still writing) is counted afresh and sent afresh, never deleted;
- on Do It Again, lets the old take go only once the new one was stopped by him, opens whole and is written down;
- lists, plays, sends and deletes a take only on the OS it was filmed for. A video found with nothing to say whose it is
  shows as just that, and does nothing until he says it is his. One that can only be some other OS's isn't shown here.
