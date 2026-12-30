# Contributing to Baselyn OS

Keep each change focused on one problem. Describe what you observed, the result you expected and how you checked the change. For a bug, write a test that fails before the fix.

Use a separate branch and a disposable setup with fictional data. Never include real people, private addresses, keys, account IDs, screenshots of personal work or raw logs. Check file names, metadata and commit messages too. [Report security problems privately](SECURITY.md).

Run `npm ci`, then `npm run check` and the relevant tests. For example, run `node --import ./test/own-data.ts --test test/updates.test.ts`. List anything you couldn't run. If dependencies or assets change, update their notices with `node scripts/third-party-notices.mjs --build`.

For a feature specific to your own setup, see [add-ons](addons/README.md) and [skins](docs/SKINS.md).
