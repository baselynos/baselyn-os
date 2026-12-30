# The phone line

What this OS needs to answer the Baselyn phone app. Packed here from the app's own repo; don't edit these files, the next
packing replaces them.

- `line.mjs`: the line service. It holds the phone's end-to-end encrypted connection and passes requests to the OS and the
  agents over private sockets on this machine. Plain Node runs it: `node line.mjs`, and `node line.mjs --health`. Its two
  files are named by `BWAPP_CONFIG_PATH` (JSON) and `BWAPP_ENV_PATH` (keys), both readable by their owner only.
- `hermes-plugin/bwapp`: the Hermes plug-in that lets each agent talk through the line. It goes in a profile's `plugins/`.
- `check-phone.mjs`: a stand-in phone for checking an install. It reads a pairing code on its input, pairs once the owner
  approves it, sends one line to the first agent and prints the reply.
- `VERSION.json`: the app-repo commit these came from, and the plug-in's version.
