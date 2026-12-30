// Fit more on a small iPad (on an 11-inch and a mini, where the
// icon rail and the side panel leave a page about 510 points). Where the window's true width is 701 to 899 points, the
// page is laid out about 10% wider than the window (820 → 911, 834 → 927, 744 → 827) through the viewport meta, and the
// browser scales it down to fit: everything is about 10% smaller and each page gets the room. Never CSS `zoom` (iPad
// Safari scales the pictures and leaves the words big) and never a transform on the app. A phone (700 and under) never
// gets it (it only ever widens the layout, so it can't cross 700), nor 900 and up, nor a computer (its browser ignores
// the viewport meta anyway). Settings → Appearance turns it off in this browser (Prefs.fitSmallIpad). AGENTS.md 5b.
//
// installFit runs in <head>, before anything is drawn: server/instance.ts writes its source into the page's first
// script (`installFit.toString()`), so it is self-contained: no imports, nothing from this module's scope.
//
// The true width: the visible area's width times its zoom (visualViewport.width × scale). Once the meta says 911,
// innerWidth and the layout read 911 (over 899), so code that went by them would turn the fit off, then on, for ever;
// the visible area times its zoom is the window's width in points whatever the meta says (and whatever a pinch did).

export type FitApi = {
  /** Whether this device can ever get it (an iPad or an Android tablet whose screen is 701 or more each way). */
  can: boolean;
  /** Turn it on or off for this page (the setting; an add-on's own screen turns it off). Applies at once. */
  use(on: boolean): void;
  /** The window's true width in points, as the fit measures it. */
  width(): number;
};
declare global { interface Window { __bwosFit?: FitApi } }

/** The early script. `w` is the page's window. */
export function installFit(w: Window): void {
  const d = w.document, root = d.documentElement, nav = w.navigator, ua = nav.userAgent || "";
  const meta = d.querySelector('meta[name="viewport"]');
  if (!meta) return;
  const natural = meta.getAttribute("content") || "width=device-width, initial-scale=1";
  const LOW = 701, HIGH = 899, SCALE = 0.9;
  const sw = w.screen.width, sh = w.screen.height;
  // an iPad says Macintosh (iPadOS 13 and later) but has a touch screen; a Mac has none. An Android tablet says Android
  // without Mobile (a phone says both). Nothing else: a desktop browser with a touch screen ignores the viewport meta,
  // so the fit would only change its Settings and its buttons' sizes, never its layout.
  const ipad = /iPad/.test(ua) || (/Macintosh/.test(ua) && nav.maxTouchPoints > 1);
  const tablet = /Android/.test(ua) && !/Mobile/.test(ua);
  const me = (w as Window & { __BWOS_INSTANCE__?: { me?: { role?: string } } }).__BWOS_INSTANCE__?.me;
  // a family sign-in's month and the slide presenter's window have no Settings to turn it off from (the presenter read
  // as src/main.tsx reads it: ?presenter=<deck id>; an empty one opens the app as usual)
  const skip = me?.role === "family" || !!new URLSearchParams(w.location.search).get("presenter");
  const vv = w.visualViewport;
  // the true width needs the visible area's zoom: without it innerWidth is all there is, and that measures the layout
  // this script sets (911 once the meta says so), so the fit would turn itself off and on for ever. No zoom, no fit.
  const zoom = !!vv && vv.scale > 0;
  const can = !skip && zoom && Math.min(sw, sh) >= LOW && (ipad || tablet);
  let on = true;
  try { on = JSON.parse(w.localStorage.getItem("bwos.prefs.v1") || "{}").fitSmallIpad !== false; } catch { /* storage blocked: the default */ }
  const width = () => Math.round(vv && vv.scale > 0 ? vv.width * vv.scale : w.innerWidth);
  // a browser that keeps answering differently (each change within 400 ms of the last, three times running): hold the
  // page as it is rather than let it flicker, and measure once more when the changes stop (no change for 500 ms), so a
  // quick drag of Split View's divider (900 → 899 → 900 → 899 → 900) still ends in the right state. Once per burst: a
  // window whose every write makes a resize that reads the other side of the line (899, 900, 899…) would otherwise be
  // measured, written and held again about twice a second for ever. A burst ends when nothing has happened for 500 ms
  // (no resize, no write of ours); then the next change gets its own retry.
  let last = 0, quick = 0, settle = 0, quiet = 0, retried = false;
  const rest = () => { w.clearTimeout(quiet); quiet = w.setTimeout(() => { retried = false; }, 500); };
  const apply = () => {
    const t = width(), fit = can && on && t >= LOW && t <= HIGH, layout = Math.round(t / SCALE);
    const want = fit ? `width=${layout}, initial-scale=${Math.round((t / layout) * 10000) / 10000}, viewport-fit=cover, interactive-widget=resizes-content` : natural;
    if (meta.getAttribute("content") !== want) {
      const now = Date.now();
      quick = now - last < 400 ? quick + 1 : 0;
      if (quick >= 3) {
        if (!retried) {
          w.clearTimeout(settle);
          settle = w.setTimeout(() => { settle = 0; retried = true; quick = 0; apply(); }, 500);
        }
        return;
      }
      last = now;
      meta.setAttribute("content", want);
      rest();
    }
    if (fit) root.dataset.fit = "small-ipad"; else delete root.dataset.fit;
  };
  let queued = false;
  const later = () => { rest(); if (queued) return; queued = true; w.requestAnimationFrame(() => { queued = false; apply(); }); };
  // (turned off: nothing queued is left to measure again)
  w.__bwosFit = { can, use(v: boolean) { on = v; quick = 0; if (!v) { w.clearTimeout(settle); settle = 0; retried = false; } apply(); }, width };
  if (!can) return;
  apply();
  // turning the iPad, Split View, Stage Manager: the true width changes (a pinch or the keyboard doesn't change it)
  vv?.addEventListener("resize", later);
  w.addEventListener("resize", later);
  // (iPad Safari settles the new size a moment after it says it turned)
  w.addEventListener("orientationchange", () => { quick = 0; later(); w.setTimeout(apply, 350); });
}
