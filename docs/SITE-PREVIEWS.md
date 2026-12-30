# Site previews

A built website in a project's `Web/` folder (a folder with an `index.html` in it, and the files beside it) runs live:

- **For the owner**, in the project's **Web** tab: **Preview** shows the site at a phone's, a tablet's or a desktop's
  size, turned, loaded again, or in a tab of its own (**Open Full Tab**).
- **For the people a project is shared with**, for a set time: **Share for Testing** opens the site to the project's
  share link for 1 hour to 90 days. They get to it from the share page (**Sites to Test**), with the same three screen
  sizes. **Stop Test Run** closes it at once; it also closes by itself when the time is up, and with the share link
  (turned off, replaced, or past its end).

Nothing is uploaded anywhere: the OS serves the site's own files from the project folder, and never writes into it.

## Why a site gets a web address of its own

A built site expects to sit at the root of a web address: `/assets/app.js`, its own content policy (`'self'`), storage,
a service worker, its own router. And the OS must never run a project's HTML or script on its own address, where it
could read the OS's sign-in or pages. So every site runs on **an address of its own**, made from a pattern you set up
once:

```json
"projects": {
  "siteAddresses": {
    "os.example.com": "*.home.example-previews.com",
    "projects.example.com": "*.try.example-previews.com"
  }
}
```

- The **key** is a name people have a page open on: the name you open the OS on (previews in the Web tab), or a web
  address for sharing (the share page). A key may carry a port (`localhost:4100`).
- The **value** is the pattern for sites previewed from that page: a host name with one `*` in its first part
  (`*.try.example-previews.com`, or `site-*.example-previews.com` to stay inside a wildcard certificate you already
  have), and an optional port. The `*` becomes the site's own name: 20 random characters, made once per site folder
  and kept.
- A pattern may not take in any name the OS itself answers at (`allowedHosts`, a share address; on any port), two patterns may not
  fit the same name, and a pattern **under the same domain as the OS** needs your say-so (below). The OS refuses to
  start otherwise, and says which.
- `https` always, except under `.localhost` (this machine's own names, plain http: handy for trying it out).
- No key for a name: no previews from pages on that name. The Web tab and the Share for Testing button say so in plain
  words. Without the key at all, the feature is simply absent.
- The OS reads the config at start: restart it after a change.

Use one pattern per page name. Two page names may share a pattern.

## What keeps it safe

- **Another origin.** A site's address is a different origin from the OS and from every other site. It can't read the
  OS's cookies, storage or pages. On a site's address the OS answers for nothing but that site's files: no sign-in
  page, no API, no share link, no sockets. And a request that a previewed site's page makes to the OS's own names (or
  to a share address) is refused, signed in or not.
- **The name is not the key.** A site answers only for a browser that was handed a pass: a signed cookie for that one
  address, given out when the owner presses Preview, or when someone on a live share link opens a site whose test run
  is open. Anyone else gets a plain page and nothing of the site. So the names can sit in DNS and in certificate logs
  without opening anything. Only the OS's own page can send a browser to a site with the owner's pass.
- **A test run is checked on every request.** Past its end, stopped, or the share link off or replaced: the answer is
  "This preview has ended", and the browser is told to drop what the site stored there.
- **No service worker in a preview.** A worker could keep showing a site from the browser's own copy after the run
  ended, without the OS ever being asked again. The script a browser fetches to register one is refused, so Stop
  always stops. (The site still works; it just isn't kept for offline use while it's a preview.)
- **Files only, read only.** GET and HEAD. Nothing outside the site's folder (no `..`, no link that leads out, no file
  with a second name), nothing hidden (dot-files, apart from `.well-known`), and only the kinds of file a web page
  loads. Audio and video are served a part at a time (byte ranges), so scrubbing works.
- **The site's own headers are kept.** A `_headers` file (the Netlify / Cloudflare Pages kind) is read, and its content
  policy, frame guard, referrer and permissions policies are sent as written. **A site that refuses to be shown inside
  another page is never framed**: the preview offers a window at a phone's or a tablet's size, or a full tab. A
  `_headers` file the OS can't read whole (over 64 KB, more than 100 rules) is treated the same way, in case the
  guard was in the part it couldn't read. The guard
  is never taken off or loosened.

### A separate domain (the default), or the OS's own

**Use a separate registered domain for previews, used for nothing else** (`example-previews.com`). Then a previewed
site is a stranger to everything you run: a browser sends it none of your cookies and lets it set none of yours.

A pattern under the OS's own domain (`os.example.com` and `*.sites.example.com`) is still a different origin, so a
site there can't read the OS's pages, cookies or storage. But browsers treat names of one domain as neighbours: a page
there can plant a cookie for the whole domain, and what it asks the OS for arrives with the OS's sign-in cookie
attached. The OS refuses to start with such a pattern unless you accept that:

```json
"projects": { "siteAddresses": { "os.example.com": "*.sites.example.com" }, "siteAddressesSameDomain": true }
```

With it set, the OS also refuses anything a neighbouring page asks of it without saying who it is, a planted cookie
can't sign the owner out or make their browser someone else's, and signing out or opening a preview only works from
the OS's own page. What's left is noise: a site could still plant cookies that other things under that domain see.
Fine for sites you built yourself; pick the separate domain before previewing anyone else's.

## Setting it up

You need three things for each pattern:

0. Serve the preview names on **https only** (a pass is a `Secure` cookie: over plain http a browser neither keeps nor
   sends it, so nothing opens there; have the proxy turn http into https or leave port 80 closed for these names).
1. **DNS:** a wildcard record for the pattern (`*.try.example-previews.com`), pointing where the page name it
   belongs to points (the same proxy).
2. **A certificate** that covers the pattern: a wildcard certificate (DNS challenge), or one made the first time each
   name is asked for. For the second, Caddy asks the OS first whether the name is a real site address, so nobody can
   make it fetch certificates for made-up names:

   ```
   {
     on_demand_tls {
       ask https://projects.example.com/os/api/bridge/v1/site-address/ask
     }
   }
   *.try.example-previews.com {
     tls {
       on_demand
     }
     @read method GET HEAD
     handle @read {
       reverse_proxy 127.0.0.1:3000
     }
     handle {
       respond 405
     }
   }
   ```

   The ask address is on a name the OS answers at (a share address works: the path is one the bridge-only proxy
   already lets through). It answers 200 for a site address with a site behind it, 404 for anything else, and says
   nothing more.
3. **The proxy passes the whole name to the OS**, with the `Host` header as it came (Caddy's default). Every path:
   the OS answers only that site's files there. If the OS sits behind a second proxy that routes some paths elsewhere
   (an `/api/*` rule, say), add a rule for the site names in front of those, so a site's own `/api/...` files aren't
   sent somewhere else. `deploy/bridge-only-caddy/README.md` has the block for a bridge-only proxy.

Then add the pattern to `projects.siteAddresses`, restart the OS, and press **Preview** on a site.

### Trying it on one machine

No DNS and no certificate: browsers resolve every `*.localhost` name to this machine.

```json
"projects": { "siteAddresses": { "localhost:4100": "*.sites.localhost:4100" } }
```

Open the OS at `http://localhost:4100` and press Preview. (Chrome and Firefox; Safari doesn't keep the pass on plain
http.)

## What a previewed site can and can't do

| | |
| --- | --- |
| Root-relative files, modules, fonts, a web manifest | Yes |
| Audio and video with scrubbing | Yes (byte ranges) |
| Its own storage and router (`/about` is `about.html`; a folder is its `index.html`; its own `404.html`) | Yes |
| A service worker (offline use, "install this app") | No: Stop has to stop it |
| Calls to its own outside services (a database, an API) | Yes, as its own content policy allows |
| Server-side rewrites and redirects (`_redirects`), functions, forms posted to the site | No: files only, GET and HEAD |
| Being found by a search engine | No: every answer says not to index it, and nothing opens without a pass |

Known limits:

- A browser that blocks cookies inside frames from another site (a separate preview domain, in an older Safari) shows
  "Open this preview from its project page" in the frame. **Open Full Tab** works there.
- A browser fetches a web manifest without cookies unless the site asks for them (`crossorigin="use-credentials"`), so
  an "install this app" prompt may not appear in a preview.
- A site's files changed while a preview is open: press Load Again (nothing is cached).
- A pass lasts 12 hours (the test run itself is checked on every request). Opening the preview again hands out a new one.

## For agents

Build the site into `Web/<site folder>/` in the project (its `index.html` at the top of that folder, everything it
loads beside it). There is no agent route for previews or test runs: opening a site to other people is the owner's.
Tell the owner the folder's name; they press Preview.

## App builds (not built yet)

The same door fits an app's **web build**: an Expo web export (`npx expo export --platform web`) is a static site, so
dropped into `Web/<app name>/` it previews and shares like any other. Native builds (TestFlight, an Android file) are
downloads, not pages: the natural next step is a build card on the share page (version, date, an install link or the
file), next to Sites to Test.
