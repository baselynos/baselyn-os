// The small-iPad fit's early script (src/lib/ipad-fit.ts), driven with a made-up window and a made-up clock, so what it
// decides can be checked step by step without a browser (test/ipad-fit-browser.test.ts holds it in Chrome). It runs
// from its own source text, as server/instance.ts writes it into the page, so it also proves the script needs nothing
// from its module.
//   - a quick 900 → 899 → 900 → 899 → 900 (Split View's divider dragged back and forth): the guard against a browser
//     that keeps answering differently held the last change back and never looked again, so the page stayed fitted at
//     900. It now measures once more when things settle: unfitted at 900, fitted at 899.
//   - no usable visualViewport: innerWidth then measures the layout the script itself set, so it would flip for ever;
//     the fit never applies there.
//   - only an iPad (says iPad, or Macintosh with a touch screen) or an Android tablet (Android, not Mobile) can get it:
//     a desktop browser with a touch screen and a coarse pointer never changes its viewport, so it can't.
//   - the slide presenter's window is read as the app reads it (?presenter=<deck id>, not an empty one).
import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { installFit, type FitApi } from "../src/lib/ipad-fit.ts";

const IPAD_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const OLD_IPAD_UA = "Mozilla/5.0 (iPad; CPU OS 12_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/12.1 Mobile/15E148 Safari/604.1";
const ANDROID_TABLET_UA = "Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const ANDROID_PHONE_UA = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36";
const WINDOWS_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const NATURAL = "width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content";

// the made-up clock: Date.now and the window's timers and frames all run on it
let now = 1_000_000;
type Timer = { at: number; fn: () => void; id: number };
let timers: Timer[] = [], seq = 0;
beforeEach(() => { now = 1_000_000; timers = []; mock.method(Date, "now", () => now); });
afterEach(() => mock.restoreAll());
/** Move the clock on, running every timer that comes due, in order. */
function tick(ms: number) {
  const end = now + ms;
  for (;;) {
    const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0];
    if (!due) break;
    timers = timers.filter((t) => t !== due);
    now = Math.max(now, due.at);
    due.fn();
  }
  now = end;
}

// wobble: a browser whose every viewport-meta write makes a resize, and whose measured width then reads the other of
// 899 and 900 (a window right at the line, as a Split View divider can leave one)
type Opts = { ua?: string; touch?: number; coarse?: boolean; screen?: [number, number]; width?: number; vv?: "none" | "no-scale"; search?: string; role?: string; wobble?: boolean };
/** A made-up window at a true width, and the early script run in it from its source text. */
function fakeWindow(o: Opts = {}) {
  let content = NATURAL;
  const meta = { getAttribute: () => content, setAttribute: (_: string, v: string) => {
    content = v; writes.push(v);
    // (the browser's resize comes a moment after the write, as a real one does)
    if (o.wobble && (trueWidth === 899 || trueWidth === 900)) { trueWidth = trueWidth === 899 ? 900 : 899; timers.push({ at: now + 1, id: ++seq, fn: () => { for (const fn of [...(vvListeners.resize ?? []), ...(listeners.resize ?? [])]) fn(); } }); }
  } };
  const writes: string[] = [];
  const dataset: Record<string, string> = {};
  const listeners: Record<string, (() => void)[]> = {};
  const vvListeners: Record<string, (() => void)[]> = {};
  let trueWidth = o.width ?? 820;
  const layoutWidth = () => { const m = /^width=(\d+)/.exec(content); return m ? Number(m[1]) : trueWidth; };
  // the visible area: with the meta at width=911 it is 911 layout pixels wide at a zoom of 820/911 (its width × zoom is
  // the true width, 820); "no-scale" is a browser whose visualViewport has no zoom to read
  const vv = o.vv === "none" ? undefined : {
    get width() { return layoutWidth(); },
    get scale() { return o.vv === "no-scale" ? 0 : trueWidth / layoutWidth(); },
    addEventListener: (type: string, fn: () => void) => { (vvListeners[type] ??= []).push(fn); },
  };
  const [sw, sh] = o.screen ?? [820, 1180];
  const w = {
    document: { documentElement: { dataset }, querySelector: (s: string) => (s === 'meta[name="viewport"]' ? meta : null) },
    navigator: { userAgent: o.ua ?? IPAD_UA, maxTouchPoints: o.touch ?? 5 },
    screen: { width: sw, height: sh },
    matchMedia: (q: string) => ({ matches: q === "(pointer: coarse)" ? (o.coarse ?? true) : false }),
    location: { search: o.search ?? "" },
    localStorage: { getItem: () => null },
    visualViewport: vv,
    get innerWidth() { return layoutWidth(); },
    __BWOS_INSTANCE__: o.role ? { me: { role: o.role } } : undefined,
    addEventListener: (type: string, fn: () => void) => { (listeners[type] ??= []).push(fn); },
    setTimeout: (fn: () => void, ms: number) => { const id = ++seq; timers.push({ at: now + ms, fn, id }); return id; },
    clearTimeout: (id: number) => { timers = timers.filter((t) => t.id !== id); },
    requestAnimationFrame: (fn: () => void) => { const id = ++seq; timers.push({ at: now + 16, fn, id }); return id; },
  } as unknown as Window & { __bwosFit?: FitApi };
  // as server/instance.ts writes it: the function's source, run on its own
  const early = new Function(`return (${installFit.toString()})`)() as typeof installFit;
  early(w);
  return {
    w, writes, fit: () => dataset.fit ?? null, meta: () => content,
    /** The window changes to a new true width (a drag of Split View's divider, a turn): the browser says so. */
    resize(to: number) { trueWidth = to; for (const fn of [...(vvListeners.resize ?? []), ...(listeners.resize ?? [])]) fn(); },
  };
}

test("an 11-inch upright (820) is fitted at once, a 900-wide window isn't", () => {
  const a = fakeWindow({ width: 820 });
  assert.equal(a.w.__bwosFit?.can, true);
  assert.equal(a.fit(), "small-ipad");
  assert.match(a.meta(), /^width=911, initial-scale=0\.9/);
  const b = fakeWindow({ width: 900 });
  assert.equal(b.fit(), null);
  assert.equal(b.meta(), NATURAL);
});

test("a quick 900 → 899 → 900 → 899 → 900 ends unfitted at 900, and the same quick run ending on 899 ends fitted", () => {
  for (const [steps, end] of [[[899, 900, 899, 900], 900], [[899, 900, 899, 900, 899], 899]] as const) {
    const f = fakeWindow({ width: 900 });
    assert.equal(f.fit(), null, "900: not fitted to start");
    for (const s of steps) { f.resize(s); tick(60); } // (each change about 60 ms after the last: a drag)
    tick(2_000); // things settle
    const fitted = end === 899;
    assert.equal(f.fit(), fitted ? "small-ipad" : null, `${steps.join(" → ")}: ${fitted ? "fitted" : "not fitted"} at ${end} (meta ${f.meta()}; writes ${JSON.stringify(f.writes)})`);
    assert.equal(f.w.__bwosFit!.width(), end);
    if (fitted) assert.match(f.meta(), /^width=999, /); else assert.equal(f.meta(), NATURAL);
    // and it stays put: no more writes once it has settled
    const n = f.writes.length;
    tick(5_000);
    assert.equal(f.writes.length, n, "nothing more after it settles");
  }
});

test("with no usable visualViewport the fit never applies (innerWidth would measure the layout it set and flip for ever)", () => {
  for (const vv of ["none", "no-scale"] as const) {
    const f = fakeWindow({ width: 820, vv });
    assert.equal(f.w.__bwosFit?.can, false, `${vv}: can't apply`);
    assert.equal(f.fit(), null, `${vv}: not fitted`);
    f.resize(744); tick(1_000); f.resize(820); tick(1_000);
    f.w.__bwosFit!.use(true); tick(1_000);
    assert.deepEqual(f.writes, [], `${vv}: the meta never touched`);
    assert.equal(f.fit(), null);
  }
});

test("only an iPad or an Android tablet can get it: not a desktop browser with a touch screen, not a phone", () => {
  const cases: [string, Opts, boolean][] = [
    ["iPadOS Safari (says Macintosh, has a touch screen)", { ua: IPAD_UA }, true],
    ["an older iPad (says iPad)", { ua: OLD_IPAD_UA }, true],
    ["an Android tablet", { ua: ANDROID_TABLET_UA }, true],
    ["a Mac (Macintosh, no touch screen)", { ua: IPAD_UA, touch: 0, coarse: false }, false],
    ["a Windows laptop with a touch screen and a coarse pointer", { ua: WINDOWS_UA, touch: 10, coarse: true, screen: [1280, 800], width: 820 }, false],
    ["an Android phone sideways", { ua: ANDROID_PHONE_UA, screen: [412, 915], width: 820 }, false],
    ["an iPad's family sign-in", { ua: IPAD_UA, role: "family" }, false],
    ["the slide presenter's window", { ua: IPAD_UA, search: "?presenter=deck-1" }, false],
    ["an empty presenter (the app opens as usual)", { ua: IPAD_UA, search: "?presenter=" }, true],
    ["another address that merely has presenter in it", { ua: IPAD_UA, search: "?view=content&notpresenter=1" }, true],
  ];
  for (const [name, o, can] of cases) {
    const f = fakeWindow({ width: 820, ...o });
    assert.equal(f.w.__bwosFit?.can, can, name);
    assert.equal(f.fit(), can ? "small-ipad" : null, name);
  }
});

// A browser whose every meta write makes a resize and whose width then reads the other side of the line: the guard held
// the page after three quick changes, but its settle timer measured again, wrote again, and the writes' own resizes
// started the next round, about twice a second for ever. One settle retry per burst now (a burst ends when no resize
// and no write has come for the settle time), so the writes stop.
test("a width that wobbles 899/900 with every write it causes: a handful of writes, then it stops", () => {
  const f = fakeWindow({ width: 899, wobble: true });
  tick(30_000);
  assert.ok(f.writes.length <= 8, `the writes over 30 s are bounded (${f.writes.length})`);
  const n = f.writes.length;
  tick(30_000);
  assert.equal(f.writes.length, n, "and none more after that");
  // a real change after it (Split View dragged to 744) is still followed: fitted at 744, laid out 827
  f.resize(744); tick(2_000);
  assert.equal(f.fit(), "small-ipad");
  assert.match(f.meta(), /^width=827, /);
});

test("turned Off with a settle queued: the page goes back to its natural size and nothing is written after", () => {
  const f = fakeWindow({ width: 899, wobble: true });
  tick(100); // three quick writes, then held, a settle queued
  const held = f.writes.length;
  assert.ok(held >= 3, `held after the quick writes (${held})`);
  f.w.__bwosFit!.use(false);
  assert.equal(f.meta(), NATURAL, "Off: the natural size at once");
  const n = f.writes.length;
  tick(30_000);
  assert.equal(f.writes.length, n, `nothing written after Off (${JSON.stringify(f.writes.slice(n))})`);
  assert.equal(f.fit(), null);
});
