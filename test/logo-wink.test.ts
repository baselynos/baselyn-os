// The header mark winks once as the OS finishes loading: the phone's Relay opening at the same quarter pace and
// easing (the app's ui/relaytime.ts). Read from the source and src/styles.css; the wink itself is plain CSS.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const css = read("src/styles.css");
const logo = read("src/components/Logo.tsx");

// The prototype's milliseconds for the wink, and the owner's pace.
const PACE = 0.25;
const real = (ms: number) => ms / PACE;
const pct = (ms: number) => Math.round((real(ms) / real(588)) * 10000) / 100;

test("the wink keeps the phone's timing at a quarter pace: shut 403-473, open 490-588, move-eased", () => {
  assert.match(css, /\.logo-wink \{[^}]*animation: logo-wink 2352ms linear 1 both;/);
  const frames = /@keyframes logo-wink \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
  assert.ok(frames.includes(`0%, ${pct(403)}% {`), `closes from ${pct(403)}%`);
  assert.ok(frames.includes(`${pct(473)}%, ${pct(490)}% { transform: scaleY(.2125)`), "held shut, 2.55 of 12");
  assert.match(frames, /100% \{ transform: scaleY\(1\); \}/, "open again at the end");
  assert.equal((frames.match(/cubic-bezier\(\.77, 0, \.175, 1\)/g) ?? []).length, 2, "move easing, no spring or bounce");
  assert.ok(Math.abs((12 - 9.45) - 12 * 0.2125) < 1e-9, "scaleY(.2125) is the phone's 2.55 of 12");
});

test("reduced motion: no wink", () => {
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ \.logo-wink \{ animation: none; \} \}/);
});

test("only the header's own mark winks, its right eye, once per page load; a skin's logo is left alone", () => {
  assert.match(read("src/shell/Chrome.tsx"), /<Logo size=\{20\} wink \/>/);
  assert.match(logo, /useState\(\(\) => wink && !winked && !SKIN\?\.logo\)/);
  assert.match(logo, /useEffect\(\(\) => \{ if \(winks\) winked = true; \}, \[winks\]\);/);
  assert.match(logo, /className=\{winks && x === 53\.2 \? "logo-wink" : undefined\}/, "the right eye only");
  assert.match(logo, /if \(SKIN\?\.logo\) return <SkinLogo/);
});
