import { test } from "node:test";
import assert from "node:assert/strict";
import { staleBuild } from "../src/lib/stale-build.ts";

test("a file gone after a deploy is told apart from a real error, in every browser's wording", () => {
  for (const m of [
    "Failed to fetch dynamically imported module: https://os.example.com/assets/preview-uC0JgzTN.js", // Chrome
    "Importing a module script failed.", // Safari
    "error loading dynamically imported module: https://os.example.com/assets/doc-x.js", // Firefox
    "Unable to preload CSS for /assets/doc-x.css", // Vite
  ]) assert.equal(staleBuild(new TypeError(m)), true, m);
  assert.equal(staleBuild(new TypeError("Cannot read properties of undefined (reading 'kind')")), false);
  assert.equal(staleBuild("Failed to fetch dynamically imported module: x"), true); // a thrown string
  assert.equal(staleBuild(undefined), false);
});
