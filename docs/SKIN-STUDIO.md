# Baselyn Skin Studio

Open Settings → Appearance → Skin Studio. The editor also opens from Add-ons & Skins. Choose a sample or describe a look, compare light and dark, then use Save & apply. The preview uses a fictional assistant and conversation.

- Save keeps a copy in this browser or app pairing. Select a saved look and edit its Name to rename it. Closing it or picking another look with unsaved edits asks first. Duplicate starts a new draft.
- More (Manage & Share, beside Undo and Redo) holds duplicate, reset, import, export and Messages. Recipients see a preview and decide whether to keep it. Sharing includes the look and its name. It leaves out conversations, pictures, pairing details and AI prompts.
- Use OS style returns to the installed theme. Restore previous swaps the active and previous appearances. Undo and redo work on draft edits.
- Offer to paired devices sets a default suggestion on your OS. On reconnect, open Skin Studio on the phone or tablet and choose Try my OS skin. Clearing the offer leaves saved copies alone. A new QR pairing can offer one of the bundled Relay icons. An existing pairing can choose the Home Screen icon in Advanced. Home Screen changes require a separate action.

## How it fits

Studio extends appearance settings. It leaves the host skin, add-on installation, navigation destinations and permissions intact. Field Manual and Liquid Glass remain independent native styles. Glass controls keep their platform shape. Mono keeps its own accent rules. A skin styles the existing portraits without moving any portrait files.

The two portable modules in `src/studio` named `skin.ts` and `useStudio.ts` are mirrored into the app. Keep these sources and the v1 fixture tests identical. Run the contract tests in both projects before changing either copy. The OS web renderer maps the palette to CSS variables. The phone maps it into the existing Look provider.

## Version 1

The format is a single UTF-8 JSON object with a 4 KiB file limit. Export one of Sea Glass, Kiln and After Hours to get a complete example. The format identifier is `baselyn.skin` and the numeric version is 1. Two six-digit RGB hex colors, a short name and the fixed choices in the contract are the only editable values. Each appearance derives foreground and background pairs with contrast checks for light and dark. The contract rejects unknown fields and unsupported versions. No CSS, HTML, fonts, URLs, scripts, file paths, add-ons, permissions or layout code are interpreted.

Future readers must retain a version 1 decoder and explicitly migrate recognized values. Future layout packs and add-ons can refer to separately installed, trusted capabilities by identifier in a new version. Reading an appearance must never install a capability.

The AI button sends the description to a configured Codex or Claude helper on the OS. The reply must pass the same validator as an import. Without a helper a local word and color matcher generates a labeled fallback. The browser demo and practice app use that fallback. The Messages transport is ordinary sealed text with a Baselyn skin prefix. Older versions show the data as plain text.

## Checks

Run `npm run typecheck`, `npm run build` and `node --test test/skin-studio*.test.ts test/messages.test.ts` in the OS. In the app run `npm run typecheck` and `npm test`. Review actual device appearance, large text, app lock, QR pairing, icons and paired sharing before shipping.
