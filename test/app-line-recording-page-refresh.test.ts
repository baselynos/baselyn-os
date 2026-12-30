// Settings → Phones → View recordings keeps a recording's page current by itself: while it's on its way, and while
// it failed with the OS's own next try planned, so a recording the OS has since finished doesn't still say it failed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Recording } from "../server/app-line/protocol/messages.ts";
import { nextLook } from "../src/lib/recording-text.ts";

const now = Date.parse("2026-12-02T08:00:00.000Z");
const at = (ms: number) => new Date(now + ms).toISOString();
const page = (state: Recording["state"], retryAt?: string) => ({ state, ...retryAt && { retryAt } });

test("on its way: looked at again every couple of seconds, a long transcript a little less often", () => {
  assert.equal(nextLook(page("recording"), now), 2_000);
  assert.equal(nextLook(page("uploading"), now), 2_000);
  assert.equal(nextLook(page("working"), now), 5_000);
});

test("failed with a try planned: looked at just after the try starts, and every half minute until then", () => {
  assert.equal(nextLook(page("failed", at(10_000)), now), 11_000, "a second after the planned try");
  assert.equal(nextLook(page("failed", at(500)), now), 2_000, "never sooner than two seconds");
  assert.equal(nextLook(page("failed", at(60 * 60_000)), now), 30_000, "an hour off: still every half minute");
  assert.equal(nextLook(page("failed", at(-5_000)), now), 10_000, "overdue: the OS is on it, so every ten seconds");
  assert.equal(nextLook(page("failed", "not a time"), now), 30_000);
});

test("finished, or failed with nothing planned: nothing to wait for", () => {
  assert.equal(nextLook(page("ready"), now), null);
  assert.equal(nextLook(page("failed"), now), null);
});

test("the recordings page uses it", () => {
  const view = readFileSync(new URL("../src/views/settings-recordings.tsx", import.meta.url), "utf8");
  assert.match(view, /nextLook\(answer\.recording, Date\.now\(\)\)/);
});

// Build 10 review, 2026-12-02: one failed look (a deploy's restart, a dropped connection) stopped the page's own refresh and
// replaced the recording with "Couldn't load recordings". Now a look that fails keeps the page as it was last seen and
// looks again as it would have; only a first look that fails says it couldn't load.
test("a look that fails: the page keeps what it showed and looks again; only a first look says it couldn't load", async () => {
  const { lookAfterError } = await import("../src/lib/recording-text.ts");
  assert.equal(lookAfterError(null, now), null, "nothing shown yet: say it couldn't load");
  assert.equal(lookAfterError(page("working"), now), 5_000);
  assert.equal(lookAfterError(page("uploading"), now), 2_000);
  assert.equal(lookAfterError(page("failed", at(10_000)), now), 11_000);
  assert.equal(lookAfterError(page("failed", at(-5_000)), now), 10_000);
  const view = readFileSync(new URL("../src/views/settings-recordings.tsx", import.meta.url), "utf8");
  const detail = view.slice(view.indexOf("endpoint + \"/\" + encodeURIComponent(selected)"), view.indexOf("const open ="));
  assert.match(detail, /lookAfterError\(shown\.current, Date\.now\(\)\)/, "the recording's page uses it when a look fails");
  assert.doesNotMatch(detail, /\(\) => \{ if \(!check\.signal\.aborted\) setError\(true\); \}/, "a failed look no longer goes straight to the error");
});
