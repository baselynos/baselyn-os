// A Market skin somebody else made can only be colors, corners and lettering (server/skin.ts plainSkinErrors), and no
// skin's tokens can hold up the server while the phone's colors are worked out (server/app-line/appearance.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { plainSkinErrors, plainSkinPreview } from "../server/skin.ts";
import { lookTokens, resolveTokens } from "../server/app-line/appearance.ts";

const CSS = ':root {\n  --bg-0: #0c1a18;\n  --signal: #5fd3a5;\n  --signal-rgb: 95, 211, 165;\n  --signal-soft: rgba(95, 211, 165, 0.16);\n  --hazard: repeating-linear-gradient(45deg, #111111 0 10px, rgba(1, 2, 3, 0.5) 10px 20px);\n  --mono: "IBM Plex Mono", ui-monospace, monospace;\n  --shadow-1: 0px 1px 2px 0px rgba(0, 0, 0, 0.24);\n}\n:root[data-theme="light"] {\n  --bg-0: #e6f0ec;\n}\n';
const CARD = '{"name":"Sea Glass","defaultTheme":"dark","radius":{"sm":"8px"}}';
const check = (css = CSS, card = CARD, more: Record<string, string> = {}) => plainSkinErrors(new Map(Object.entries({ "skin.json": card, "skin.css": css, ...more }).map(([f, t]) => [f, Buffer.from(t)])));

test("colors, corners and lettering, the way the Market writes them", () => assert.deepEqual(check(), []));
for (const [n, css] of Object.entries({
  "a rule of its own": CSS + ".ap-btn\n{\ndisplay:\nnone}\n", "a rule after a brace": CSS.replace("}\n", "} .ap-btn{opacity:0}\n"), "a rule inside :root": ":root {\n& .ap-btn {\n  display: none;\n}\n}\n", "a property that isn't a token": ":root {\n  zoom: 2;\n}\n",
  "a size": ":root {\n  --ctl-h: 0px;\n}\n", "a layer": ":root {\n  --z-modal: -1;\n}\n", "a pointer": ":root {\n  --text: var(--bg-0);\n}\n", "a picture": ":root {\n  --hazard: url(a);\n}\n", "an address": ":root {\n  --ui: https://x.example;\n}\n", "a comment": "/* hi */\n" + CSS, "an import": '@import "a.css";\n' + CSS,
  "two on one line": ":root {\n  --bg-0: #fff; --bg-1: #fff;\n}\n", "windows line ends": CSS.replaceAll("\n", "\r\n"), "a place we don't know": CSS.replace('"light"', '"light" i'), "a block that never ends": CSS.slice(0, -2), "nothing at the end": CSS.slice(0, -1), "a very long value": `:root {\n  --ui: ${"a".repeat(500)};\n}\n`,
})) test(`not taken: ${n}`, () => assert.equal(check(css).length, 1));
for (const [n, set] of Object.entries({
  "a font of symbols": '--ui: "Webdings"', "a border as wide as the screen": "--border-w: 400px", "a corner that eats the box": "--radius-md: 9999px", "a corner in percent": "--radius-md: 50%", "see-through words": "--text: transparent", "see-through words as numbers": "--text: rgba(0, 0, 0, 0)",
  "a shadow over everything": "--shadow-1: 0px 0px 0px 400px #000000", "a shadow that isn't in our form": "--shadow-1: 0 0 0 4000px #000000", "letters far apart": "--label-spacing: 9", "a color by name": "--text: white", "a number with no color": "--signal-rgb: 1, 2, 3", "a minus": "--radius-sm: -4px",
})) test(`not taken: ${n}`, () => assert.equal(check(`:root {\n  ${set};\n}\n`).length, 1));
test("the same color twice has to be the same color", () => { assert.equal(check(":root {\n  --signal: #0a0b0c;\n  --signal-rgb: 10, 11, 12;\n}\n").length, 0); assert.equal(check(":root {\n  --signal: #0a0b0c;\n  --signal-rgb: 200, 11, 12;\n}\n").length, 1); });
test("the settings hold only corners and colors of the right size", () => {
  for (const more of ['"radius":{"md":"90%"}', '"radius":{"md":"33px"}', '"radius":{"xl":"4px"}', '"radius":[]', '"themeColor":{"dark":"url(a)"}', '"themeColor":{"dark":"#12345"}', '"defaultTheme":"loud"']) assert.equal(check(CSS, `{"name":"x",${more}}`).length, 1, more);
  assert.deepEqual(check(CSS, '{"name":"x","defaultTheme":"system","radius":{"sm":"0px","md":"12.5px","pill":"999px"},"themeColor":{"dark":"#0c1a18","light":"#fff"}}'), []);
});
test("a very long line in a skin's tokens is over at once", () => {
  const at = Date.now(); for (const inside of ["--a" + "-".repeat(200_000), "--text:" + " ".repeat(200_000), "/*".repeat(100_000), "/" + "*".repeat(200_000)]) lookTokens(`:root{--bg-0:#111;${inside}}`);
  assert.ok(Date.now() - at < 1500, `${Date.now() - at} ms`);
  assert.deepEqual(lookTokens('/* a */:root { /* --bg-0: #000; */ --bg-0: #111;--text:var(--ink) } :root[data-theme="light"]{--ink:#222}/* never ends :root{--bg-0:#333}'), { dark: { "bg-0": "#111", text: "" }, light: { "bg-0": "#111", text: "#222", ink: "#222" } });
});
test("nor anything else in the folder or its settings", () => {
  assert.equal(check(CSS, CARD, { "logo.svg": "<svg/>" }).length, 1); assert.equal(check(CSS, '{"name":"x","logo":"a.svg"}').length, 1); assert.equal(check(CSS, "[]").length, 1); assert.equal(check(CSS, "{").length, 1);
  assert.equal(plainSkinErrors(new Map([["skin.json", Buffer.from(CARD)]])).length, 1);
});

test("tokens that double with every step, or go round and round, are over at once", () => {
  const at = Date.now(), steps = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`a${i}`, `var(--a${i + 1})var(--a${i + 1})`]));
  const out = resolveTokens({ ...steps, a60: "x", text: "var(--a0)" });
  assert.ok(Object.values(out).every((v) => v.length <= 400)); assert.ok(Date.now() - at < 500, `${Date.now() - at} ms`);
  resolveTokens(Object.fromEntries(Array.from({ length: 20_000 }, (_, i) => [`b${i}`, `var(--b${i + 1})`]))); assert.ok(Date.now() - at < 2000);
  assert.deepEqual(resolveTokens({ a: "var(--b)", b: "var(--a)" }), { a: "", b: "" });
});
test("and the usual ones still come out right", () => assert.deepEqual(resolveTokens({ signal: "#fff", "signal-text": "var(--signal)", ui: "var(--nope, Inter), serif", soft: "rgba(var(--rgb), 0.1)", rgb: "1, 2, 3" }), { signal: "#fff", "signal-text": "#fff", ui: "Inter, serif", soft: "rgba(1, 2, 3, 0.1)", rgb: "1, 2, 3" }));

test("a trial keeps only what a Market skin may say, even from an older official sheet", () => {
  const css = CSS + ':root { --text: url(bad); --radius-lg: 100px; --ctl-h: 0px; } .btn { display: none; }';
  const trial = plainSkinPreview(new Map([["skin.json", Buffer.from(CARD)], ["skin.css", Buffer.from(css)]]));
  assert.deepEqual(trial.dark, { "bg-0": "#0c1a18", "radius-sm": "8px", signal: "#5fd3a5", "signal-rgb": "95, 211, 165", "signal-soft": "rgba(95, 211, 165, 0.16)",
    mono: '"IBM Plex Mono", ui-monospace, monospace', "shadow-1": "0px 1px 2px 0px rgba(0, 0, 0, 0.24)", hazard: "repeating-linear-gradient(45deg, #111111 0 10px, rgba(1, 2, 3, 0.5) 10px 20px)" });
  assert.equal(trial.light["bg-0"], "#e6f0ec");
  assert.doesNotMatch(JSON.stringify(trial), /display: none|url|ctl-h|btn/);
});
