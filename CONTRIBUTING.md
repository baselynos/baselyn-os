# Contributing to Baselyn OS

Found a bug? Send the fix. You don't need to be a pro, and using AI is fine. Small, clear changes get in fastest.

## What gets in

- **Bug fixes: yes.** A crash, something that stopped working, a wrong word, a slow screen. A small fix for a clear bug needs no issue first.
- **Help and docs: yes.** If a step confused you, fix the step.
- **How it looks: show us, then we decide.** Text you can't read, a button that's cut off or something you can't reach is a bug, so send the fix with a picture. Liking another color, shape or layout better isn't a bug. [Open a feature request](https://github.com/baselynos/baselyn-os/issues/new/choose) with a picture first, or make it your own [skin](docs/SKINS.md).
- **New features: ask first.** [Open a feature request](https://github.com/baselynos/baselyn-os/issues/new/choose) and wait for a yes before you build. A feature nobody asked for is usually closed.
- **Something only you need:** make it an [add-on](addons/README.md) or a [skin](docs/SKINS.md). Those are yours, they survive updates, and nobody has to approve them.

Found a security problem? Don't open a pull request. [Report it privately](SECURITY.md).

## Make the change

1. Fork the repository and start a branch from the newest `main`.
2. Fix one problem. A cleanup or a second fix goes in its own pull request. Try to stay under 400 changed lines.
3. For a bug, add a test that fails before your fix and passes after it.
4. Use a test setup with made-up data. Never include real people, private addresses, keys, account IDs or raw logs. Check file names and commit messages too.

Run these before you send it, with Node 26. On Ubuntu, install `build-essential` first. Use the test file that covers what you changed:

```sh
npm ci
npm run check
node --import ./test/own-data.ts --test test/updates.test.ts
```

You don't have to run every test. GitHub runs them all on your pull request. If you changed packages or assets, run `node scripts/third-party-notices.mjs --build` too.

## Show that it works

Fill in the whole form when you open the pull request. Say what you did and what you saw. "Tests pass" doesn't tell us that you tried it.

If a screen changed, add a picture from before and one from after. If something moves, or it takes a few taps to see, add a short video of you doing it. Drag them into the pull request on GitHub. Don't commit them.

If AI wrote any of it, name the model and the tool. Read what it wrote before you send it: you should be able to explain every line.

## What happens next

1. GitHub tests your change. On your first pull request, we press a button to let that start.
2. We sort it by what it fixes and how bad the problem is, using AI for the first pass. Then we read it. We may ask a question, make a small edit or say no. A person decides every time, and nothing merges by itself. A good pull request can still be closed if it doesn't fit.
3. We run it through our own full test on real machines.
4. It's merged under your name, goes out in **Nightly**, and later in **Stable**. The release notes thank you.

A few people look after this project, so please don't ping for a review. Keep at most three pull requests open. One that has conflicts and no activity for 7 days gets closed. You can update it and open it again.

## Your work and the license

You keep the rights to your work. It goes out under the same [MIT license](LICENSE) as Baselyn, for anyone to use. By opening a pull request, you confirm that you have the right to share it. Name any work in it that isn't yours, with its license.
