# Baselyn OS

Baselyn OS is a web app for people who run Hermes on their own machine. You can chat with your agents, give them work, and open the files, tasks and decisions for a project in the same place.

![A chat with an agent in Baselyn OS, with every agent’s chats in one list on the left](docs/images/baselyn-crew.png)

## Install

You need [Hermes Agent](https://hermes-agent.nousresearch.com/) with a working model, plus Git. On Mac or Linux, open Terminal as the person who uses Hermes. On Linux you also need build tools: on Ubuntu or Debian, `sudo apt install build-essential python3`.

On **[Windows 11](docs/NEW-OS.md#windows-11)**, install Ubuntu with WSL 2 first. Set up Hermes, Git and the [build tools](docs/NEW-OS.md#windows-11) in Ubuntu and paste the command there. Keep Ubuntu open while using Baselyn OS and reopen it after a restart. Phones can’t connect on Windows yet.

```sh
curl -fsSL https://baselynos.app/install.sh | bash
```

It asks for a name for your OS and your first name, then takes a few minutes. When it's done, your browser opens Baselyn OS, signed in, with your Hermes agents in Crew. On a computer without a screen it prints how to open it from another one.

**To open it again**, go to [http://127.0.0.1:4100](http://127.0.0.1:4100) on this computer and bookmark it. If something else was using 4100, setup picked the next free number and printed the address. On Mac and Linux, Baselyn OS starts again by itself when you sign in to the computer. Signed out? Run the install command again: it signs you back in.

- **It keeps to itself.** The code goes in `~/.local/opt/baselyn-os`, settings in `~/.config/baselyn-os` and data in `~/.local/share/baselyn-os`. If Node is missing it gets its own copy. It never uses `sudo`.
- **It touches Hermes a little.** It turns on Hermes' local connection, gives your agents Baselyn's tools and restarts Hermes. On Mac and Linux it also adds the phone plug-in when available. It tells you before the restart, and keeps a backup of every setting it changes.
- **Only this computer can open it.** Baselyn OS has your account's access to files and includes a terminal, so it listens on this computer only. Phones on your home network connect through their own encrypted line.
- **Run it yourself.** An agent can't finish it from a chat, because Hermes restarts on the way.

Something not right? Run the command again: it checks everything and repairs what it finds. To only check, add `--check`:

```sh
curl -fsSL https://baselynos.app/install.sh | bash -s -- --check
```

[Setup in detail](docs/NEW-OS.md) covers each step, computers without a screen, and building an OS by hand. [Settings](docs/INSTALL.md) covers folders, ports and optional tools.

## Your phone (Mac and Linux)

Put the phone on the same home network. In Baselyn OS open **Settings → Phones and Alerts → Phones**, choose **Add a phone** and scan the code with the Baselyn app. Check that both screens show the same number, then approve the phone. The app isn't in the App Store yet.

For now the phone connects at home, or through a VPN of yours into your home network. What you write while it can't connect waits on the phone.

## What leaves your machine

Your settings and app data live under your home directory. Files stay in the folders you connect, which may be on a network drive. Your browser receives what you open. Other connections depend on the features you use.

- **Setup and updates** contact the Git host and package registries. Baselyn can check for updates in the background. Opening the catalog can fetch listings from GitHub. Downloading a device model contacts Hugging Face or jsDelivr.
- **AI** sends prompts and any attached files, selected text or project context to Hermes or the helper you chose. Your provider may process them online. Scheduled work can run while you're away. If enabled, autocomplete can send part of a draft before you press Send. Voice services can receive audio or text.
- **Connected services** receive the requests needed for their features. For example, usage reports can fetch model prices and account balances from OpenRouter. A calendar can sync in the background. Browser push notifications go through the browser's push service.
- **Sharing** gives recipients access to the material you share. Online Messages sends profile details and encrypted mail through a relay. Local only skips directory registration. Existing direct connections still work. See [Messages](docs/MESSAGES.md).

## Update

Open **Settings → Updates → Check for updates**. Read the changes, then choose **Update now**. If the new version doesn't start, the old one comes back by itself. If you changed the code, commit your changes first. See [update tracks and recovery](docs/UPDATES.md).

## Remove

```sh
curl -fsSL https://baselynos.app/install.sh | bash -s -- --uninstall
```

This stops Baselyn OS, takes the phone plug-in and Baselyn's tools out of Hermes and puts back the Hermes settings it changed. Hermes keeps working. Your settings, data, `~/Baselyn Library` and `~/Baselyn Projects` stay. Add `--delete-data` at the end to remove the OS's data folder too. Removing it here doesn't recall what you shared with other people or delete an online Messages account: do those first, in the app.

If you built your OS by hand, [remove it by hand](docs/NEW-OS.md#remove-an-os-you-built-by-hand).

## Help

Open Help in Baselyn or [report a problem you can repeat](https://github.com/baselynos/baselyn-os/issues). For help by email, write to [info@bruceworks.net](mailto:info@bruceworks.net). Say which computer you have and the step where you got stuck. Leave out credentials and private files.

For a security problem, [report it privately](SECURITY.md). To propose a change, read [Contributing](CONTRIBUTING.md). The [third-party notices](THIRD-PARTY-NOTICES.md) cover dependencies and assets.

## License

[MIT](LICENSE). Use Baselyn OS for free, change it, share it, sell what you make with it. Keep the license and its copyright line with your copies.

The license covers the code. The Baselyn name and logo aren't part of it, so give your own version its own name. Other people's parts keep [their own terms](THIRD-PARTY-NOTICES.md). The code doesn't come with a place on anyone's Messages relay: each one is [invite only](docs/MESSAGES.md#invite-only) unless the person running it opens it.
