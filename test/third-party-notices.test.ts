import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { OWN_COPY } from "./ships.ts";

test("third-party notices match the locks, voice previews and device downloads", { skip: OWN_COPY }, () => {
  execFileSync(process.execPath, ["scripts/third-party-notices.mjs", "--check"], {
    cwd: new URL("../", import.meta.url),
  });
});
