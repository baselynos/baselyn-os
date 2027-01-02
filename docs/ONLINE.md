# What Goes Through baselynos.app

An OS runs on its owner's own computer. A few things use Baselyn's own website, **baselynos.app**, because two homes (or
a phone and a home) need one public place they both know. This page is for agents, and for an owner who asks. What's on
for this OS right now, and why, is in `health` (`online`): `bwos health`, or `bwos_health`.

## The short answer

| | Goes through it when | The site is sent | The site never gets |
|---|---|---|---|
| **Messages** | The owner goes online in Message Privacy, for chats with people found or added by username. A chat that began with a direct invite goes straight to the other person's OS | The owner's name, username and picture, their contacts and who they block, what they type to find someone, when messages and files go and how big they are, whether they're active if they share that, the internet address they come from | What's in a message, picture, file or locked note. Those pass through sealed for the other person's OS. Words the owner picks and sends in a report are the one exception |
| **App Links** | The owner said yes to it with Messages, or switched App Links on | When the app opens a link: nothing. When a browser opens it: that the page was opened, and from which internet address | Which OS a link is for, or what it opens. That part stays in the browser |
| **How-To Videos** | Help or Training is opened, on an OS with no videos of its own (or whose config asks for both) | That the list was checked (when Help opens) or a video fetched (the first time it's played), and this OS's internet address | Whose OS it is, or who watched |

Nothing else does. Projects, files, notes, agent chats and the calendar stay on the OS, unless the owner sends one to
somebody in Messages, and then it's sealed like the rest.

## One yes for both

Message Privacy says App Links comes with going online, before the owner chooses. Saving that screen is their yes to both,
so **App Links comes on with Messages**, and goes off when they go back to Local.

- **Local:** links keep this OS's own address, and chats don't go through the site. The owner can still switch App Links on
  alone, in Settings → Features. If they were online before, the mailbox still has their account until they delete it, and
  hiding it, blocking someone, reporting someone and deleting it still reach the mailbox.
- **Online (Private or Show me in search):** App Links comes on by itself once a paired phone has a Baselyn app that opens
  the links. Until then links keep the plain address, so nobody lands on a web page they didn't need.
- **Online since before App Links came with it:** nothing changes by itself. It comes on when they save Message Privacy once
  more, where the words now are, or switch it on.
- **The owner's own choice wins.** On or off in Settings → Features stays as they set it, online or not.
- **Somebody else's mailbox:** a yes counts for the mailbox it was given for. An OS whose Messages go through one that isn't
  under baselynos.app hasn't said yes to this site, and App Links doesn't come on by itself there.

## Why a link needs the site at all

A phone opens an app only for websites the app was built with, and it checks them on the public internet. An OS at home has
an address only that home knows. So the link starts with the one address the phone does know, and the OS's own address rides
behind the `#`:

`https://baselynos.app/open/#os.example.com/?project=harbor`

What's behind a `#` isn't part of what a browser sends to a website. When the phone opens the app it doesn't load the page at
all: it hands the whole link to the app, and the app asks only the OS it's paired with. When a browser opens the page instead,
the page reads that part right there to show whose Baselyn it goes to and a button. It sends it nowhere. If the owner ticks
"go straight there", that browser remembers the OS's address, and only that browser.

Whoever the link itself was sent through (a text, an email, a chat app) can read all of it, like any link.

In a Baselyn chat none of this is needed. The app knows its own OS's links and opens them in place.

## For agents

- **Use the `link` you're given.** `projects.files.latest`, `projects.handoff` and anything else that returns a `link` give
  the right kind for this OS right now. Pass it on as it is. Don't type an OS address by hand, and don't add or take off the
  baselynos.app part.
- **Asked "is this private?"** Read `online` in `health` first. `say` is a sentence you can use as it is; each part has why
  it's on or off, what the site is sent (`siteSees`) and what it never gets (`siteNeverSees`). Say both halves. Don't say
  "nothing leaves your OS" while `messages` is `online` or `elsewhere`, and don't say "the site sees nothing" about links.
- **`answering` is false:** they're online, but the mailbox can't be reached right now. What they send waits.
- **Asked to get them on Messages, or to make links open in the app?** Tell them both come with one choice, and what the site
  will be sent. Then they turn it on: Messages → Message Privacy → **Use online Messages**, and Save. You can't, and
  shouldn't offer to.
- **They want the links but not the Messages:** Settings → Features → **App Links**.
- **They want Messages but not the links:** the same switch, off. It stays off.
- **Don't repeat who they talk to.** `online` never names a contact or a username, and neither should you.

Code: `server/online.ts` (what's on, why, and what the site is sent), `server/app-link.ts` and `src/lib/app-link.ts` (the
links), `server/messages.ts` (online or Local, and `siteYes`, the kept yes), `server/features.ts` (`follow`: a switch that
decides until the owner does). How Messages is sealed: [MESSAGES.md](MESSAGES.md).
