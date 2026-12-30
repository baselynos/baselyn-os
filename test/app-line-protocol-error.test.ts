// The phone protocol's error shape matches the app's copy (build 10, 2026-12-02): the line may mark an error
// `unconfirmed: true` when it forwarded a call and the OS never answered (it timed out, or the link dropped mid-call), so
// the phone can check an import against its receipt. The OS's own errors never carry it.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const root = join(import.meta.dirname, "..");
const messages = readFileSync(join(root, "server", "app-line", "protocol", "messages.ts"), "utf8");

test("LineError has the line's optional unconfirmed mark, and nothing in the OS sets it", () => {
  const shape = messages.match(/export type LineError = \{([\s\S]*?)\n\};/)?.[1] ?? "";
  assert.match(shape, /\n {2}unconfirmed\?: true;/, "the same optional field as the app's copy");
  const fields = [...shape.matchAll(/^ {2}(\w+)\??:/gm)].map((m) => m[1]);
  assert.deepEqual(fields, ["kind", "say", "unconfirmed"]);
  const line = join(root, "server", "app-line");
  const setters = (readdirSync(line, { recursive: true }) as string[])
    .filter((file) => /\.(ts|js|mjs)$/.test(file) && file !== join("protocol", "messages.ts"))
    .filter((file) => /\bunconfirmed\b/.test(readFileSync(join(line, file), "utf8")));
  assert.deepEqual(setters, [], "the OS's side of the phone line never sets it");
});
