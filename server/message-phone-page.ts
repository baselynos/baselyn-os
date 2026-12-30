import type { Thread } from "../src/lib/messages.ts";

// Both phone transports allow 512 KiB including the envelope. Drop artwork before
// text, then keep the newest complete rows so "load older" can recover the rest.
const budget = 476 * 1024;
const size = (v: unknown) => Buffer.byteLength(JSON.stringify(v));
export function phonePage(page: Thread): Thread {
  if (size(page) <= budget) return page;
  const previews: Thread["previews"] = {};
  const result = { ...page, items: page.items.slice(), previews };
  let used = size(result);
  while (used > budget && result.items.length > 1) {
    used -= size(result.items.shift());
    result.more = true;
  }
  for (const [url, preview] of Object.entries(page.previews)) {
    if (!preview || typeof preview !== "object") continue;
    const card = { ...preview, image: null };
    const bytes = size({ [url]: card });
    if (used + bytes > budget) continue;
    previews[url] = card;
    used += bytes;
  }
  return result;
}
