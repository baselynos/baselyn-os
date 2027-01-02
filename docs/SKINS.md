# Skins

A skin changes how the OS looks — colours, corners, fonts, logo, mascot, app icon — without touching the code. It's a
folder that lives **outside the repo**, named by one config key. Update the OS and your skin is still there, untouched.

```jsonc
// your config.json
"skin": "~/Projects/kira-os/skin"   // absolute or ~ path; a relative one is resolved against the repo (skins/example-soft)
```

No `skin` key = the built-in Field Manual look, exactly as it has always been. Restart the server after changing the
key or `skin.json`; edits to `skin.css` and the art show up on the next page load.

If the folder is missing or `skin.json` is wrong, nothing is half applied: the server logs one line saying why
(`bwos: skin not loaded (…) — using the built-in look`) and the OS wears its built-in look.

`skins/example-soft/` in this repo is a small working example (soft, rounded, light-first, with a blob mascot). Copy it
to start your own.

## The folder

```
my-skin/
  skin.json        what the skin is made of (required)
  skin.css         the look: token overrides and any extra rules (optional, but it's the point)
  logo.svg         … and whatever art skin.json names
  fonts/*.woff2
```

Rules for every file:

- It must really be **inside the folder**. `..`, absolute paths, dotfiles and symlinks that lead out are refused.
- Only these types are served: `svg`, `png`, `jpg` / `jpeg`, `webp`, `woff2`, `css`.
- Files are served at `/os/skin/<path>`, read-only and public (like the app icon — the login page wears the skin), with
  a version taken from the newest file's modified time, so browsers cache them until you change something. Don't put
  anything private in a skin folder.

## skin.json

Validated strictly: a wrong value is an error and the skin isn't loaded. Unknown keys are ignored.

| Key | Required | What it is |
|---|---|---|
| `name` | yes | A short name. Shown in Settings → Advanced and in the server log. |
| `themeColor` | no | `{ "dark": "#1d1a22", "light": "#f4efea" }` — the browser / phone bar colour for each theme (hex). Also the manifest's `theme_color` and `background_color`. |
| `defaultTheme` | no | `"dark"`, `"light"` or `"system"`: the theme someone gets before they've picked one in Settings. Default `"dark"`. |
| `logo` | no | The mark in the title bar and on the login page (svg / png / jpg / webp). Without it: the built-in mark. |
| `logoDark` | no | A version of the logo for the dark theme. With it, `logo` is used on light and `logoDark` on dark. |
| `mascot` | no | A character. Stands in for files with no picture, and is the loader when `loader` is `"mascot"`. |
| `loader` | no | `"mascot"` (it bobs while work is in progress) or `"logo"` (the logo breathes). Default: `"mascot"` when there is one. |
| `favicon` | no | The browser-tab icon. |
| `icons` | no | PNGs for the installed app: `{ "192": "icon-192.png", "512": "icon-512.png", "maskable": "icon-maskable.png", "badge": "badge-96.png" }`. `192` is also the touch icon, the login page's fallback and the push notification icon; `badge` is the small monochrome one Android shows in the status bar. |
| `fonts` | no | `[{ "family": "My Sans", "file": "fonts/my-sans.woff2", "weight": "400 800", "style": "normal" }]`. Each becomes an `@font-face`; use the family in `--ui` / `--display` / `--mono`. `weight` is a number or a range, `style` is `normal` or `italic`. woff2 only, 24 at most. |
| `portraits` | no | `{ "alix": "alix.png" }` — a picture for an agent, by its id (the agent's name in lowercase for the default Hermes profile, the profile id otherwise). Without one an agent shows its initial. |
| `radius` | no | `{ "sm": "10px", "md": "16px", "lg": "20px", "pill": "999px" }` — the four corner tokens, as a shortcut for setting them in `skin.css`. CSS lengths (or a number of px). |

## skin.css

It loads **after** the app's stylesheet, so whatever it says wins. Most of a skin is overriding tokens: CSS custom
properties the whole UI is drawn with. Set the dark theme (and anything shared) on `:root`, the light theme on
`:root[data-theme="light"]`:

```css
:root {                      /* dark, and everything both themes share */
  --bg-1: #231f29; --text: #f3eef6; --signal: #b3a6ff; --signal-rgb: 179, 166, 255;
  --radius-sm: 10px; --radius-md: 16px; --radius-lg: 20px; --radius-pill: 999px;
  --label-case: none;
}
:root[data-theme="light"] {  /* light */
  --bg-1: #fdfbf9; --text: #2f2937; --signal: #7561e6; --signal-rgb: 117, 97, 230;
}
```

Set tokens on `:root`, not on something deeper: a few are derived from others there.

### Every token a skin can set

| Token | Built-in (dark) | What it draws |
|---|---|---|
| **Surfaces** | | |
| `--bg-0` | `#0f1114` | Title bar, activity bar, status bar, tab strip |
| `--bg-1` | `#15181c` | The page (editor area), inputs |
| `--bg-2` | `#1a1e22` | Side panel, panels, cards |
| `--bg-3` | `#20252a` | Hover, buttons |
| `--bg-4` | `#282e34` | Selected |
| `--line` | `#262b2f` | Hairlines |
| `--line-2` | `#3a4139` | Stronger borders (inputs, buttons, menus) |
| **Text** | | |
| `--text` / `--text-2` / `--text-3` / `--text-4` | `#e8e4da` / `#b9bdc2` / `#8a8f94` / `#5d6369` | Main, secondary, muted, faint |
| **Accent and alert** | | |
| `--signal` | `#feb019` | The accent: primary buttons, the active mark, highlights |
| `--signal-rgb` | `254, 176, 25` | The same colour as `r, g, b` — every translucent tint of the accent uses it. **Set it whenever you set `--signal`.** |
| `--signal-ink` | `#15181c` | Text on the accent |
| `--signal-soft` | accent at 12% | Washes behind accented things |
| `--signal-text` | the accent | The accent used as text (pick a darker one on light surfaces) |
| `--code-accent` | a calmer amber; `--signal-text` on light | Keywords in a Crew chat's code blocks: quieter than the accent, so code doesn't compete with Send (a skin with another accent sets its own) |
| `--alert` / `--alert-rgb` / `--alert-soft` | `#c7392b` / `199, 57, 43` / 14% | Errors and warnings, their tints, their wash |
| `--ok` / `--ok-rgb` | `#8aa05f` / `138, 160, 95` (light: `#4d6a22`) | Done, fine, paid (set both together, like `--signal-rgb`) |
| `--alert-ink` | `#fff` | Text on a solid alert fill (a danger button) |
| `--paper` / `--paper-ink` / `--paper-ink-2` | `#ffffff` / `#1d1d1f` / `#6b6b6b` (both themes) | A page that must look like paper whatever the skin (a document preview, a site in its frame, a shared page) and the words on it |
| `--on-scrim` | `#f2efe6` (both themes) | Light words or an icon on a dark scrim over a picture or a video |
| `--on-data` | `#ffffff` (both themes) | Ink on a strong data colour (a family colour chip) |
| `--viz-1` / `--viz-2` | `#c28400` / `#5b7bd6` | Chart series |
| **Type** | | |
| `--ui` | Barlow | Body text and controls |
| `--cond` | Barlow Condensed | Small condensed headings |
| `--mono` | IBM Plex Mono | Code, commands and keys (`.code`). Numbers and labels use `--ui` with even digits |
| `--display` | Big Shoulders Display | Page titles and big numbers |
| `--label-case` | `uppercase` | Case of labels, chips, table heads, the status bar, the date, status lines (`none` for sentence case) |
| `--label-spacing` | `1` | A multiplier on their letter-spacing (`0` = none, `0.2` = a hint) |
| `--display-case` / `--display-spacing` | `uppercase` / `1` | The same for display headings |
| **Shape** | | |
| `--radius-sm` | `0px` | Buttons, inputs, selects, small thumbnails, editor tabs, menu items |
| `--radius-md` | `0px` | Panels, cards, tiles, banners, toasts, chat bubbles, stickies |
| `--radius-lg` | `0px` | Menus, popovers, the command palette, modals |
| `--radius-pill` | `0px` | Chips, badges, status dots, switches, progress bars, the title-bar search |
| `--border-w` | `1px` | The width of every hairline |
| `--shadow-1` | none | Resting surfaces (panels, cards) |
| `--shadow-2` | each overlay's own | Menus, popovers, modals — set it to give them all one shadow |
| `--hazard` | yellow / dark stripes | The striped bands (Needs you, work in progress). Any CSS background: a gradient, a flat colour |
| **Glass** (only for a skin that wants it) | | |
| `--glass-refraction` | not set | How far, in px, the left bar, the side panel and the search box bend the wallpaper at their rim (`120px` is thick glass). Unset or `0`: nothing is drawn (see "Glass" below) |
| `--glass-frost` / `--glass-tint` | `12px` / none | How blurred, and how tinted, the middle of a pane is, so words on it read easily |
| **Sizes** (a skin may change them; the shared parts use them) | | |
| `--title-size` | `40px` (phone `30px`) | A page's title (`PageHead`, `.page-title`) |
| `--tool-title-size` | `22px` (phone `20px`) | The title in a tool's header (`ToolHead`) |
| `--gutter` | `36px` (`24px` compact; `16px` at 800 and under) | A page's side padding |
| `--gutter-tool` | `18px` (phone `16px`) | A tool header's and tool body's side padding |
| `--row-min` | `44px` (`36px` compact) | A list row (`.list-row`) |
| `--card-pad` | `12px 14px` | A card's and a panel body's padding |
| `--ctl-h` / `--ctl-h-sm` / `--ctl-h-lg` | `28px` / `24px` / `44px` | A button; a small button, field or segmented control; a big standalone action |
| `--ctl-touch` / `--ctl-touch-tablet` | `44px` / `36px` | The least height of a control under a finger: a phone (700 and under), an iPad |
| **Layers** | | |
| `--scrim` / `--scrim-strong` | near-black at 62% / 94% | Behind a dialog; behind a full-screen picture |
| `--z-drawer` / `--z-viewer` / `--z-modal` / `--z-toast` / `--z-menu` | `70` / `80` / `100` / `110` / `120` | What sits on top of what. A native dialog is above all of them (the browser's top layer) |
| **The mark and notes** | | |
| `--logo-b` / `--logo-ghost` | `#e8e4da` / faint | The built-in mark's colours (only without your own `logo`) |
| `--sticky-amber` / `-bone` / `-olive` / `-sky` / `-rose` | paper colours | Jot's sticky notes |
| `--sticky-ink` / `--sticky-olive-ink` | `#15181c` / `#ece8de` | Their ink |
| `--sticky-shadow` / `--sticky-lift` | drop shadows | A note at rest, and one being dragged |

The light theme's built-in values are in `src/styles.css` under `:root[data-theme="light"]`.

### Extra rules

Anything else is ordinary CSS against the app's class names (`.btn`, `.panel`, `.chip`, `.row`, `.tab`, `.label`, …).
The example skin has a dozen such rules: side rows inset from the panel edge, the "you are here" marks as pills, a softer
selected state, rounded scrollbars. Class names aren't a frozen API, so keep this part small and check it after an
update.

### A skin for the Market

One that somebody else gets from the Market is colors, corners and lettering, and nothing else: tokens on `:root` and
`:root[data-theme="light"]`, each color written out (no `var()`), fonts people already have, and words that can be read in
both looks. No rules of its own, no pictures, no sizes and no layers. The Market writes the file again from what it read,
and an OS checks that form once more before it installs one that isn't ours (`plainSkinErrors`, `server/skin.ts`).

### Glass

Browsers don't agree on bending what is *behind* an element, so a glass pane paints its own copy of the wallpaper, lined up
with the real one, and the OS bends that copy (`src/lib/glass.ts`). Set `--glass-refraction` on `:root`, then draw the copy
in the pane's `::before`: the same background as the page, `background-size` as big as the window, `background-position:
calc(-1 * var(--pane-x, 0px)) calc(-1 * var(--pane-y, 0px))`, and `filter: var(--glass-lens, blur(14px))`. The OS fills in
`--pane-x`, `--pane-y` and `--glass-lens`; the `blur()` is what a browser that can't, or a person who asked for less
transparency, sees. Keep glass on the bars and on things that float: a page's own words sit on a plain surface, and nothing
may show through a menu or a dialog.

Things tokens don't reach today, so you know where to look:

- A few short strings are typed in capitals in the code (`DEMO`, a handful of buttons and chips in Finance and Content) and stay that way.
- A few fixed colours: the demo-mode band (always yellow and black, on purpose), calendar dots, link-preview titles,
  the scrollbar thumb (`::-webkit-scrollbar-thumb`), and the scrims of the few older modals not yet on `Dialog` (the
  shared `Dialog` and `MediaViewer` use `--scrim` / `--scrim-strong`).
- The placeholder mascot is drawn in grey (`.bw-mark img { filter: grayscale(1) }`); set `filter: none` to keep its colours.

## The share page

A project's public share link (`/share/p/<token>`) wears the sharing OS's brand too: a brand bar with the logo and the
company's name, then the project, in the skin's colours, faces and corners. It runs no script, and everything it loads
comes from the link itself (the skin's logo at `<link>/brand/logo` and `/brand/logo-dark`, its faces at
`<link>/fonts/…`), so a public address that passes only share links still shows it whole. `skin.css` is **not** used
there: the page has its own small token set, which a skin names in `skin.json`:

```jsonc
"share": {
  "name": "Harbor Light",                       // the company name in the brand bar (default: instance.brand in the config)
  "light": { "page": "#f4efea", "surface": "#fdfbf9", "ink": "#2f2937", "accent": "#7561e6", "accentInk": "#ffffff" },
  "dark":  { "page": "#1d1a22", "surface": "#231f29", "ink": "#f3eef6", "accent": "#b3a6ff", "accentInk": "#1d1a22" },
  "fonts": { "display": "My Sans", "body": "My Sans", "mono": "mono" },
  "radius": { "card": "16px", "control": "10px", "pill": "999px" },
  "displayCase": "none",                   // "uppercase" for capital headings
  "band": "solid"                          // the line under the footer: "hazard" (stripes), "solid" or "none"
}
```

- **Colours**, per theme, hex only. Any left out keep the neutral default's. `page` (the ground), `surface` (cards),
  `surface2` (chips, mats), `inset` (fields, check rows), `ink` (headings), `text` (body), `muted`, `border`, `strong`
  (field and button edges), `accent` (buttons, the note's top edge, the band), `accentInk` (text on the accent),
  `accentHover`, `kicker` (small accent labels), `link`, `stage` (behind a video's still), `logo` (the built-in mark's
  letter), and the check colours `pass` / `passInk` / `passBar`, `fail` / `failInk` / `failBar`, `left` / `leftInk` /
  `leftBar`. Keep text readable on its ground: an accent that's light is a fill, not a text colour (`link`, `kicker`).
- **Fonts**: a family this skin ships in its `fonts` list (served to the page from the skin folder), or one of the
  system stacks `system`, `serif`, `rounded`, `condensed`, `mono`.
- **Logo**: the skin's `logo` (and `logoDark` for dark mode). Without one, the page shows the name's first letter.
- **Corners**: `radius` here, else the skin's own `radius` (`md` for cards, `sm` for controls, `pill`).

Every value is checked like the rest of `skin.json`: a wrong one keeps the skin from loading, with the reason in the log.
A skin with no `share` block gives the page a clean neutral look (quiet greys, one blue, system faces) with the skin's
logo and corners. With no skin at all, the owner's own OS (`instance.stock`) wears Bruce Works' Field Manual look and any
other OS the neutral one. `skins/example-soft/skin.json` has a full `share` block to copy.

## What the server does with a skin

- Serves the folder at `/os/skin/…`.
- Writes into the page, before any script runs: whose OS it is, the feature switches and the skin's logo / mascot
  addresses (`window.__BWOS_INSTANCE__`), your `@font-face` rules and `radius`, then
  `<link rel="stylesheet" href="/os/skin/skin.css?v=…">` after the app's stylesheet. The theme is set before the first
  paint, so a light-first skin doesn't flash dark.
- Builds the web manifest from it (name from `instance.product`, colours from `themeColor`, icons from `icons`).
- Styles the login page with it: your logo, your colours (it loads `skin.css`), your corners, the product's name.
- Sends your `192` icon and `badge` with push notifications.

## Trying one

```bash
# a sandbox on this machine: copy deploy/template/config.example.json, point "skin" at your folder, then
npx vite build
BWOS_CONFIG=/path/to/sandbox.json BWOS_DATA=/tmp/bwos-sandbox NODE_ENV=production node server/index.ts
```

Check both themes (Settings → Appearance) and a phone-width window. `node --test test/skin.test.ts` also validates
the example skin's `skin.json`.

## Catalog skins & security

- Skins installed from the **Market** live in `data/skins/<id>/` with a `.catalog-meta.json` marker and switch live without restarting the server. The ids `host`, `builtin`, and `default` are reserved.
- Before a single byte is written to disk, the catalog installer verifies every file's SHA-256 and the bundle digest against the pinned 40-character commit, and rejects any outside address in CSS or SVG (`url()`, `src()`, `image-set()`, `image()`, `@import`, `@font-face`, scripts, event handlers, SMIL animation elements, external `href`/`src`). Served SVGs also carry `Content-Security-Policy: default-src 'none'; ...; sandbox`.
- Commit pins and checksums are only as trustworthy as whoever can write to `baselynos/os-catalog@main` (or the custom HTTPS catalog you configure). Keep in mind that even without network requests, an active skin's CSS still styles the login page and app UI, so only install skins from sources you trust.
- A catalog **template** (setup recipe, see `addons/README.md`) can bring a look with it. It names the look by the exact commit and checksum of the look's own catalog entry, the look goes through the same checks before anything is written, and a look you added by hand under the same id is never replaced.
