# Bridge-only public HTTPS (Route #1)

A public https name (or several) that lets **another OS** (or an agent) reach **one shared project** on this OS, and lets anyone with
a **web share link** open it, and nothing else. The OS itself (sign-in, Crew, Files, the agent API, the phone line, the
web app) stays on your network or tailnet.

```
other OS / browser ──https──▶ projects.example.com (Caddy, this template) ──▶ the OS (LAN / tailnet)
                               only /os/api/bridge/v1/*,  /share/p/<token>/*  and  /ai/*
                               everything else: 404 from Caddy
```

## What it lets through

| Path | Who uses it | Methods | Body cap |
| --- | --- | --- | --- |
| `/os/api/bridge/v1`, `/os/api/bridge/v1/*` | a connected OS or an agent, with a project key (`bwp_…`) | GET HEAD POST PATCH | 1 MB |
| `/share/p/<32 hex>`, `/share/p/<32 hex>/*` | a web share link (read-only, or a collaborator with the PIN) | GET HEAD POST | 26 MB |
| `/ai/p/<20 hex>`, `/ai/oauth/…`, their `/.well-known/…` pages | one project in the ChatGPT or Claude of someone the owner invited (Share → Open in ChatGPT or Claude) | GET HEAD POST DELETE | 64 KB |

Everything else gets `404` from Caddy and never reaches the OS: `/`, `/os`, `/os/*`, `/os/login`, `/os/api/auth/*`,
`/os/api/agent/*`, `/os/api/app-line/*`, `/os/api/connected-projects/*`, `/assets/*`, and any path with a dot segment
(`/./`, `/../`), `..`, an encoded dot or backslash, `//` or `%00` in it (the OS refuses those too: `server/index.ts`
`plainPath`).

Every route is matched on the request **exactly as sent** (`{http.request.orig_uri}`: not decoded, not cleaned, case
counts), the same text the OS routes on. Caddy's `path` matchers decode `%2F`, clean dot segments and ignore case, so with
them `/share%2Fp%2F<token>`, `/OS/API/BRIDGE/V1/project` or `/os/api/bridge/v1/./project` would pass the edge and reach
the OS's ordinary routes as a different path. An encoded `/` is still fine *inside* one segment, which is how a shared
file's path travels (`/os/api/bridge/v1/files/Docs%2Fplan.md`); the bridge takes at most two segments after `v1`.

Headers on every answer: `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, HSTS, a closed
`Permissions-Policy` wherever the OS sent none (`?Permissions-Policy`: the share link's review pages send their own,
`microphone=(self)`, so a client can record a voice note; the site they frame never gets the microphone), no `Server`
header. `X-Frame-Options: DENY` on the bridge and on every 404;
`SAMEORIGIN` on share links, because the share page shows PDFs and interactive pages in iframes from its own origin (the
OS's own `Content-Security-Policy: frame-ancestors` is the rule modern browsers follow there).

No open redirects: the bridge never redirects and any `Location` from upstream is dropped; a share link's redirects
(after a sign-in or an upload) are relative, and an absolute `Location` from upstream becomes a `502`.

The ChatGPT and Claude door is the one exception: its sign-in ends by sending the person back to their app, so its
`Location` leaves this host on purpose. The OS only ever sends to Claude's, ChatGPT's or that computer's own return
address (`server/project-ai-oauth.ts`).

**Set up before "Open in ChatGPT or Claude" existed?** Add section 4 of `Caddyfile.example` to your Caddyfile (above its
last `handle`), reload Caddy, then press **Check again** on the address in Settings → Web addresses for sharing: it says
whether ChatGPT and Claude get through. Without that section everything else keeps working, and an invite's address
answers `404`. A second proxy in front of this one has to pass the same paths. Leave out any page of your own under
`/ai/`, and any sign-in wall or bot check on these paths: the app's own servers call them, not a browser.

The bridge never carries a browser cookie (`Cookie` is stripped on the way in). The access log drops `Authorization`,
`Cookie`, `Referer` (a share page sends its own address, token and all, as the Referer of everything it loads),
`Set-Cookie` and `Location` (a sign-in or upload answers with a `303` to the link), and writes any run of 32 or more hex
characters in the address (a share token, even in a refused, oddly encoded path) as `<token>`.

Checked with Caddy 2.8.4 (`caddy validate`, and a run against a stand-in upstream): the allowed paths above pass with
their encoded slashes kept; `/OS/API/BRIDGE/V1/project`, `/share%2Fp%2F<token>`, `/os/api/bridge%2Fv1/project`,
`/os/api/bridge/v1/./project`, `/os/api/bridge/v1/%2e%2e/x`, `//`, `%5c`, `%00` and a third segment after `v1` get `404`.

## Set it up

1. **DNS:** point `projects.example.com` at the machine running Caddy (a small VPS, or a box at home with 443 forwarded).
2. **Caddyfile:** copy `Caddyfile.example`, replace `projects.example.com` with your name and `127.0.0.1:3000` with where
   the OS listens as seen from Caddy (a LAN or tailnet address works). Caddy gets the certificate itself. Caddy keeps
   the request's own `Host` header on its way to the OS (its default): the OS goes by that name, so don't rewrite it.
3. **Tell the OS about the name.** Either way works:
   - **Settings → Web addresses for sharing → Add an address** (the owner's own sign-in): type the name and a label,
     then press **Check it**. The OS checks the name end to end (below) and saves it into its config itself, with a
     backup of the config file first. No restart.
   - **Or by hand** in `bwos.config.json`, then restart the OS. `shareBaseUrl` is the first address and the default;
     `shareAddresses` is optional, and lists more addresses (or gives the first one a label):
     ```json
     "projects": {
       "shareBaseUrl": "https://projects.example.com",
       "shareAddresses": [{ "url": "https://projects.example.com", "label": "Example Works" }]
     }
     ```
   - An address on an OS with no password (no `BWOS_TOKEN` and no `BWOS_USERS`) stops it from starting: a public name
     needs a sign-in.
   - Every address must be an **https origin** with nothing after the name. A path, query, fragment or sign-in in it
     stops the OS from starting; an `http://` address is left out with one log line.
   - **Don't add the name to `allowedHosts`.** A share address that isn't in `allowedHosts` is answered by the OS for
     `/share/p/…` and `/os/api/bridge/v1/…` only: its sign-in page, the app, the API, the assets and WebSockets get `404`
     from the OS itself, even if a proxy in front forwards them. That's a second lock behind this Caddy. (An older setup
     with the name in `allowedHosts` keeps working as it did, with the whole OS answering on it; then this proxy must be
     the only way that name reaches the OS.)
4. **Check it** from outside your network:
   ```sh
   curl -s -o /dev/null -w '%{http_code}\n' https://projects.example.com/                       # 404 (or your own site's page)
   curl -s -o /dev/null -w '%{http_code}\n' https://projects.example.com/os/login               # 404
   curl -s -o /dev/null -w '%{http_code}\n' https://projects.example.com/os/api/auth/me          # 404
   curl -s -o /dev/null -w '%{http_code}\n' https://projects.example.com/os/api/bridge/v1/project # 401 (no key)
   ```
   `/` may be anything the edge server answers **itself**: this template's `404`, or a website of your own on that name.
   It must never be the OS.
5. **Counting real visitors** (below), when another proxy sits in front of this Caddy.

Then the Share window's **Copy link** and **OS connect code** (on the web and on the phone: Projects → a project → Share &
connect) point at `https://projects.example.com`.

## Counting real visitors

The OS limits how much one visitor and one link can ask of it (`server/share-limits.ts`), and slows wrong collaborator
PINs per visitor. For that it has to know who the visitor is. It reads `X-Forwarded-For` only from a proxy it trusts:
this machine itself always (`127.0.0.1`, `::1`), plus the addresses in its config's `trustedProxies`. The visitor is the
right-most address in `X-Forwarded-For` that isn't a trusted proxy. Each hop has to pass the visitor on:

- **Visitors connect straight to this Caddy** (it runs on the OS's machine, or on a VPS in front of it): Caddy sets
  `X-Forwarded-For` to the visitor's address by itself. If this Caddy reaches the OS from another machine (over the LAN
  or Tailscale), put that machine's address, as the OS sees it, in the OS config:
  ```json
  "trustedProxies": ["100.101.102.103"]
  ```
- **An edge server in front of this Caddy** (the owner's setup: visitor → edge Caddy on a VPS → Tailscale → this Caddy on the
  OS's machine, port 4170 → the OS on 127.0.0.1): two things, both with the edge's tailnet address.
  1. In this Caddy's global options, trust the edge, so the visitor's address it passes on is kept (without this,
     Caddy replaces `X-Forwarded-For` with the edge's own address, and every visitor looks like the edge):
     ```
     servers {
         trusted_proxies static 100.101.102.103
     }
     ```
  2. In the OS config, trust the edge too, so the OS looks past it to the visitor (this Caddy, on 127.0.0.1, is trusted
     already): `"trustedProxies": ["100.101.102.103"]`, then restart the OS.
  The edge itself needs nothing: visitors connect to it straight, and Caddy sets `X-Forwarded-For` to their address.
- Trust only proxies you run. A trusted proxy can name any visitor it likes.

If a hop doesn't pass the visitor on, nothing breaks: every visitor then counts as the same one, and the limits are big
enough for that. A visitor may make 1,000 requests at once and 25 a second after that, and a link 4,000 at once and 100
a second. A share page loads its page, up to 36 previews, a few font files and a logo on every view (none of them is
kept by the browser, so a link turned off stops showing at once), about 45 requests for a big project. That's about 22
views back to back, then one every two seconds for as long as anyone likes, before a visitor is asked to wait.

## More than one name

An OS can share on several names: Robin shares Bruce Works work on `projects.example.com` and Harbor Light work on his own
`projects.harborlight.example`. Each project picks one under **Share on** in its Share window (the phone: Share & connect), and its
new links, connect codes and setup lines use that one; the first address is the default. A link or key already sent
keeps opening on **every** address: the token in it is the credential, the name is only the door. Taking an address
off sends the projects that used it back to the default.

- **One Caddy, several names:** list them on the site line, `projects.example.com, share.other.example {`, so they share
  the same rules. Each gets its own certificate.
- **Or a separate edge for each name** (your own Caddy for your company's name, someone else's for theirs). The OS
  doesn't mind which edge a name goes through.
- **Someone else runs the edge:** the OS's config can name it (`"projects": { "shareEdge": { "target": "203.0.113.10",
  "name": "Example's edge" } }`, its IP address or its public name). Settings then shows the exact DNS record to make
  (an `A`, `AAAA` or `CNAME` record). The edge's owner adds the new name to their Caddyfile.

## Settings → Web addresses for sharing

The owner's own page (never an agent key, a project key or a collaborator; agents can read the addresses in `health`).
It lists each address with its label and a plain status: **Working**, **Can't be reached** (with why: no DNS record yet,
nothing answering, too slow, the certificate not ready, the edge not passing sharing through), **Shows more than
sharing**, **Couldn't confirm**, **Not checked**, or **Check again** (the OS couldn't read how the last check went: until
it's checked again, it isn't used for new links). An address whose last check failed stays listed and links already
sent on it keep working, but new links, connect codes and setup lines don't use it until it passes a check again; with
none left that passes, none is made and the Share window says why. A name that's also in `allowedHosts` says so: the OS
answers everything on it, and the edge server is the only guard. **Add an address** takes a name (lower case; an international name is stored in its ASCII form; no IP
address, port or path) and a label, shows the two ways to set it up, and **Check it**:

Every call goes out over the internet to **public addresses only** (every address the name resolves to is checked when
it connects; no redirect followed), and one deadline (45 seconds) covers the whole check, so a name that hangs can't
hold it. The check runs from the OS's own machine: a name that answers differently inside and outside your network
(split DNS) can't be fully proven from there, so test a share link from a phone on cell data too.

Every call carries a one-time value of its own (`?bwos-address-check=<value>`). The OS notes any request that brings one
back, at the very start of handling it and whatever web name it arrives on, so an edge that passes a request on under
another name (one of the OS's own) is still caught. Noting it is all the OS does: it opens nothing and answers nothing.

1. The OS makes a one-time code and calls `https://<name>/os/api/bridge/v1/address-check/<code>`. That route is inside
   the bridge path this Caddy already passes. It answers only while that name is being checked, only that code, once,
   for 5 minutes at most, with a value only this OS knows.
2. It calls a share link (`/share/p/<a made-up token>`) and the bridge (`/os/api/bridge/v1/project`, no key). Both must
   reach the OS: while a name is being checked, the OS marks every answer on it with a value only it can make, and the
   check looks for that mark. An edge that passes only the check's own route fails here.
3. It calls `https://<name>/os/login`, `https://<name>/` and `https://<name>/os/api/me`. None may reach the OS, under
   any name. The sign-in page and the data must each come back from the edge as a complete `404`. The home page may be
   any complete answer the edge gives **itself**: its `404`, a redirect, or a website of your own on that name. One
   that reaches the OS: **Shows more than sharing**. A timeout, a broken answer, or anything but `404` for the sign-in
   page or the data: **Couldn't confirm**. This Caddy returns `404` for all three, so it passes.
4. On a pass the address is written into the config file and works at once. A dated backup of the file goes first, into
   a private folder beside it (`.<config file name>.private`, readable by the OS's own user only, and never opened by
   Files or a preview); then the new file is written whole there, synced and renamed over the config, every other key
   kept. If the config's address lines were changed by hand since the OS started, nothing is saved: restart the OS
   first. Six checks in ten minutes at most, one at a time; an address can't be removed while it's being checked.

**Remove** takes an address the page added off the list; the one in `shareBaseUrl` came with the setup and is changed
only in the config file. Removing a name that isn't in `allowedHosts` stops links on it at once. A name that's also in
`allowedHosts` only stops being used for new links: the OS still answers everything on it, links already sent included,
so turning a link off (or making a new one) in the project's Share window is what stops a link there.

## Site previews (a built site, shared for testing)

A site the owner opens for testing (docs/SITE-PREVIEWS.md) runs on a web address of its own, never on the share address:
one name per site under a pattern such as `*.try.example-previews.com` (a domain of its own, used for nothing else).
Those names need their own site block. It passes **every
path** (the OS answers nothing but that one site's files on such a name, and only to a browser holding a pass), GET and
HEAD only:

```
{
	# certificates made the first time a name is asked for, and only for names the OS says are real site addresses
	on_demand_tls {
		ask https://projects.example.com/os/api/bridge/v1/site-address/ask
	}
}

*.try.example-previews.com {
	tls {
		on_demand
	}
	header {
		Strict-Transport-Security "max-age=31536000"
		-Server
	}
	@read method GET HEAD
	handle @read {
		reverse_proxy 127.0.0.1:3000 {
			flush_interval -1
		}
	}
	handle {
		respond 405
	}
}
```

- The ask address is the share address itself: `/os/api/bridge/v1/site-address/ask` is inside what the bridge block
  above already lets through. It answers 200 or 404 and nothing else.
- With a wildcard certificate (a DNS challenge) instead, leave out `on_demand_tls` and `tls { on_demand }`.
- Don't add the share block's headers here (`X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`): the site sends
  its own, and the preview shows it in a frame on the share page unless the site itself refuses frames.
- Keep `Host` as it came. Add `trusted_proxies` as for the share address when an edge server sits in front.
- Then add the pattern in the OS's config: `"siteAddresses": { "projects.example.com": "*.try.example-previews.com" }`,
  and restart the OS.

## Limits and timeouts

- Header read 10 s, body read 60 s, idle 120 s, headers 16 KB; upstream dial 5 s, first byte 30 s. Writes have no limit so
  a large shared video can stream (a connected OS reads it in byte ranges).
- Bodies: 1 MB on the bridge (build checks are the largest, `server/checks.ts` `MAX_BODY`), 26 MB on share links
  (collaborator uploads are 25 MB at most, `UPLOAD_MAX`). A bigger body gets `413` from Caddy.
- **Rate limits:** core Caddy has none. Build Caddy with `github.com/mholt/caddy-ratelimit` and use the commented
  `rate_limit` block in the template (per visitor: 300 bridge calls and 1,500 share-link requests a minute is a sane
  start; a share page loads about 45 files on every view). The OS has its own limits per visitor and per link
  (above, "Counting real visitors") and slows wrong collaborator PINs per link and visitor.

## What it does not do

- It is not a sign-in: a project key or a share link token is the credential, and the OS checks it. Revoke a key or turn
  the link off in the project's Share window (web or phone) and it stops at once.
- It does not hide that an OS is there: `/os/api/bridge/v1/project` answers `401` without a key.
- It does not encrypt beyond the hop to Caddy: keep the Caddy → OS leg on your LAN or tailnet.
