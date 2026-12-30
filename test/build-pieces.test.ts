// How the build cuts the program up (scripts/build-pieces.ts): what the page's entry imports outright is the shell, what
// it loads later isn't, and each screen's own files are named so the saved screen comes with the shell.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { packed, screenFiles, shellOf } from "../scripts/build-pieces.ts";

test("the shell is what the entry imports outright, however deep, round in circles or not", () => {
  const imports: Record<string, string[]> = { main: ["app", "react"], app: ["store", "main"], store: [], react: [], calendar: ["store"] };
  const ctx = { getModuleInfo: (id: string) => ({ isEntry: id === "main", importedIds: imports[id] ?? [] }) };
  assert.deepEqual([...shellOf("main", ctx)].sort(), ["app", "main", "react", "store"], "a screen that's loaded later isn't in it");
});

test("a screen's files are its own and what it shares with other screens, never what the page has already", () => {
  const chunk = (fileName: string, imports: string[] = [], facadeModuleId: string | null = null, css: string[] = [], isEntry = false) =>
    ({ type: "chunk" as const, fileName, imports, facadeModuleId, isEntry, viteMetadata: { importedCss: new Set(css) } });
  const files = screenFiles([
    chunk("assets/index.js", ["assets/shell.js"], "/os/src/main.tsx", ["assets/shell.css"], true), chunk("assets/shell.js"),
    chunk("assets/calendar.js", ["assets/shell.js", "assets/when.js"], "/os/src/views/calendar.tsx", ["assets/calendar.css"]), chunk("assets/when.js"),
    chunk("assets/content.js", ["assets/when.js"], "/os/src/views/content/index.tsx"), chunk("assets/home.js", [], "/os/src/office/home.tsx"),
    chunk("assets/other.js", [], "/os/src/views/content/ideas.tsx"),
  ]);
  assert.deepEqual(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, [...v].sort()])),
    { calendar: ["calendar.css", "calendar.js", "when.js"], content: ["content.js", "when.js"], office: ["home.js"] });
});

test("the build's text files are packed beside themselves, and unpack to the same bytes; small ones and pictures aren't", async () => {
  const dist = mkdtempSync(join(tmpdir(), "bwos-packed-")), assets = join(dist, "assets");
  try {
    mkdirSync(assets);
    const text = "const words = 'the same line again and again';\n".repeat(200);
    writeFileSync(join(assets, "big.js"), text); writeFileSync(join(assets, "small.js"), "let a = 1;"); writeFileSync(join(assets, "art.png"), text);
    const plugin = packed() as any;
    plugin.configResolved({ build: { outDir: dist } });
    await plugin.closeBundle();
    assert.deepEqual(readdirSync(assets).sort(), ["art.png", "big.js", "big.js.br", "big.js.gz", "small.js"]);
    assert.equal(brotliDecompressSync(readFileSync(join(assets, "big.js.br"))).toString(), text);
    assert.equal(gunzipSync(readFileSync(join(assets, "big.js.gz"))).toString(), text);
  } finally { rmSync(dist, { recursive: true, force: true }); }
});
