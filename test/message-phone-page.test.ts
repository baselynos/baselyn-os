import assert from "node:assert/strict";
import { test } from "node:test";
import { phonePage } from "../server/message-phone-page.ts";
import type { Thread } from "../src/lib/messages.ts";

test("phone pages fit one line response, keeping text ahead of preview artwork and paging back by sequence", () => {
  const page = {
    items: Array.from({ length: 24 }, (_, i) => ({ seq: i + 1, text: "海".repeat(8000) })),
    more: false,
    previews: { "https://example.com/": { title: "Beautiful", image: "x".repeat(600000) } },
  } as unknown as Thread;
  const fitted = phonePage(page);
  assert.ok(Buffer.byteLength(JSON.stringify(fitted)) < 480 * 1024);
  assert.equal(fitted.more, true);
  assert.equal(fitted.items.at(-1)?.seq, 24);
  assert.deepEqual(fitted.items, page.items.slice(-fitted.items.length));
  assert.deepEqual(fitted.previews, { "https://example.com/": { title: "Beautiful", image: null } });
  assert.equal(page.items.length, 24);
  const normal = { ...page, items: page.items.slice(0, 2), previews: { x: { title: "Hi", image: "image" } } };
  assert.deepEqual(phonePage(normal), normal);
});
