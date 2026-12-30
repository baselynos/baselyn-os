# Desktop browser for agents

The OS relays six requests to the desktop app over one outbound WebSocket. The owner signs in to that OS in the desktop app and turns on **Let My Agents Use This Browser** there. The app handles tab ownership, site approval and browsing. The OS relays each accepted request once. When the line drops or a new connection replaces it, waiting calls fail and the agent can use the server browser.

## Provision and enable on one OS

The switch defaults off. When the staging checks pass, set `features.desktopLine` to `true`, `desktopLine.host` to the exact public `Host` including any non-default port, and `desktopLine.keysFile` to `/etc/bruce-works-os/desktop-agent-keys.json`. Put the same host in `allowedHosts` and bind the backend to loopback.

Set `terminals` to `false` in the server config. The OS runs browser terminals under its own service account. Turning off the Terminal feature in Settings still leaves that account arrangement in place. While the server config allows terminals, startup logs a warning and both relay entrances return 404. The shipped user service shares its configuration and restart authority with the user's shell. For a relay installation, place the root-owned system unit at `/etc/systemd/system/bruce-works-os.service` and set `User=` and `Group=` to a dedicated unprivileged account and restricted group. Keep the unit, executable, config and environment under root control. Keep the service account's writable data separate. A root-owned unit alone cannot isolate a PTY that the OS starts under the same UID. Supporting Terminals alongside the relay would require a separate account and isolation from the relay's files, process and restart controls.

Provision each credential outside the browser. Generate a fresh `bwd_` secret followed by 64 lowercase hex characters from 32 random bytes for each agent on each OS. Give it directly to that agent's credential store outside the OS service account's reach. Prepare a JSON array containing only `agentId`, `displayName` and `sha256` for each key. Hash the full secret including its prefix with SHA-256 and no newline. Write the digest as lowercase hex. Keep this file outside Files workspaces, the Library and backups. The OS reads enrollment from this file at startup.

These root commands assume the service account is in a dedicated `bwos` group.

```sh
sudo install -d -o root -g root -m 0755 /etc/bruce-works-os
sudo install -o root -g bwos -m 0640 ./desktop-agent-keys.json /etc/bruce-works-os/desktop-agent-keys.json
```

The file may also use mode `0440`. It must be a regular file owned by root. All parent directories must be root-owned. The OS rejects symlinks, group or other write bits and paths writable by the service account. Keep the environment free of desktop key digests. Keep usable desktop keys out of the OS service environment entirely.

Use a stable lowercase ID of up to 32 letters, digits, underscores and dashes, starting with a letter or digit. Give it a separate display name of up to 32 characters with single spaces. To rotate, add the new digest under the same ID and name, then remove the old digest after the agent switches credentials. To revoke, remove the entry. Restart the service after each file change. An invalid file or an empty enrollment leaves both entrances unavailable.

## Ingress and staging checks

Import [the guard snippet](../deploy/vm/desktop-line.caddy) at the top level of the actual Caddyfile. Import `desktop_line_proxy 127.0.0.1:4100` inside the OS's HTTPS site before its catch-all handler. Check the positional argument syntax for the installed Caddy version. The snippet refuses plain HTTP and rejects any `Connection` option naming a guard field before reverse proxying. The shipped VM HTTP listeners return 404 for `/os/api/desktop/line` and `/os/api/agent/browser/*`. Apply the same denial to every alternate listener that can forward to this OS.

Forward the guarded paths to the loopback backend over HTTP/1.1 with the original path and `Host`. Preserve the presence, count and values of `Origin`, `Sec-Fetch-Site`, `Sec-Fetch-Dest`, `Authorization`, `X-BW-Desktop-Line` and `Cookie`. An empty field counts. The first TLS listener must enforce the original fields whenever a proxy or downstream protocol would normalize them. Keep credentials and response bodies out of proxy logs. Leave retries off for agent POSTs.

Use disposable credentials and record the status and whether the request reached Node for each staging case. Exercise every hop and each enabled client protocol independently. The snippet's upstream `versions 1.1` only applies from Caddy to Node.

- Check a valid dedicated-key POST and a valid owner WebSocket handshake on the intended HTTPS authority. Check that the LAN and alternate listeners return 404 for both paths, even when sent the guarded `Host`.
- For HTTPS over HTTP/1.1, exercise duplicate and blank `Host`, conflicting authority in absolute-form request targets, and matching absolute-form targets. Confirm the first listener refuses ambiguous authority before forwarding.
- For HTTP/2 and HTTP/3, compare the TLS server name, `:authority` and any `Host` field. Check failures for conflicting, repeated or missing authority. Confirm that reconstruction of downstream `Host` cannot hide those cases.
- On each enabled protocol, test missing, blank, single and repeated guard fields, including mixed case where the protocol permits it. Cover cookie fields split across frames or combined before forwarding. Check that no accepted request can lose a forbidden header through `Connection` processing or coalescing.
- Verify the WebSocket handshake on each protocol on which it is offered, including extended CONNECT where supported. Confirm unsupported handshake forms are refused. Keep the relay off on any path where the original authority and guard fields cannot be verified.

Set `BWOS_TEST_CADDY` to a Caddy 2.6.2 binary to exercise the local TLS HTTP/1.1 fixture and the shipped alternate listener rules. Staging still needs to cover the real TLS edge, HTTP/2 and HTTP/3. [Desktop line tests](../test/desktop-line.test.ts)

## Agent calls and audit

The general agent key discovers the catalog. The catalog lists `browser.status`, `browser.open`, `browser.tabs`, `browser.read`, `browser.screenshot` and `browser.close` when the relay is available. Call those POST paths with exactly one `Authorization: Bearer <desktop key>` header and a JSON object. For the CLI and MCP connector, set `BWOS_URL` to the guarded HTTPS origin and supply `BWOS_DESKTOP_AGENT_KEY` through the agent's credential store. The connector advertises the six tools only when that variable is set. Other calls still use the general key.

The desktop verifier has its own allow-list. Connect a computer and worker credentials use their own verifiers. Owner-cookie routes have no desktop enrollment API. Files refuses direct requests and symlink aliases for the service settings, user unit and configured digest file, including reads and downloads under a home workspace.

Successful `open`, `tabs`, `read` and `screenshot` replies carry `contentTrust: "untrusted page content"`. Treat returned page titles, addresses, text and images as site-supplied data. The server checks each reply against the action it sent. Its log records the stable agent ID, action, page origin when available and outcome. Full URLs, titles, text, images and credentials stay out of the audit log.

## Desktop replacement

A new connection replaces the old one with close code `4000`. The current desktop client reconnects after that code. Two enabled desktops can repeatedly displace each other and interrupt pending calls. Keep one desktop enabled until the next `bw-desktop` pass. That pass needs to make the displaced desktop yield until the owner explicitly reactivates it or implements another explicit takeover rule.
