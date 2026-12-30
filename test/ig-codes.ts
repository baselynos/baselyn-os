// Made-up Instagram post codes for the feed grid's Live view tests (test/social.test.ts, test/ig-grid-browser.test.ts).
// Written the other way round from src/lib/ig-live.ts, by Instagram's id scheme: (ms since its epoch) << 23 | 23 bits of
// shard and sequence, in its base-64 alphabet. No real post's code is used.
const ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const EPOCH = 1314220021721n;
/** The code a post made at `iso` would have (`low`: the shard and sequence bits, so two codes for one moment differ). */
export function codeAt(iso: string, low = 0x2a5f3n) {
  let id = ((BigInt(Date.parse(iso)) - EPOCH) << 23n) | (low & ((1n << 23n) - 1n));
  let s = "";
  while (id > 0n) { s = ALPHA[Number(id % 64n)] + s; id /= 64n; }
  return s;
}
