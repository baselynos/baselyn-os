// A made-up shelf for demo mode and the tests: the three samples (samples/*.html) as the crew would have made them.
import type { Item } from "./model.ts";

const item = (id: string, title: string, about: string, kind: Item["kind"], by: string, at: string, more: Partial<Item> = {}): Item =>
  ({ id, title, about, kind, project: null, by, madeAt: at, updatedAt: at, version: 1, versions: [{ n: 1, at, by, size: 9000, picture: false }], pinned: false, away: false, savedAt: null, saves: 0, starts: 0, ...more });
/** Which sample each one opens. */
export const DEMO_PAGES: Record<string, "stack" | "island" | "cleaning-day"> = { "a-0000000a": "stack", "a-0000000b": "island", "a-0000000c": "cleaning-day" };
/** `crew`: the demo's own agents (lib/demo-crew.ts), the lead first. */
export const demoItems = (crew: readonly { id: string; name: string }[]): (Item & { maker: string })[] => shelf(crew[1]?.id ?? "default").map((a) => ({ ...a, maker: crew.find((p) => p.id === a.by)?.name ?? "" }));
const shelf = (by: string): Item[] => [
  item("a-0000000a", "Stack It", "A quick stacking game. One thumb.", "game", by, "2026-12-28T18:00:00.000Z", { pinned: true }),
  item("a-0000000c", "Cleaning Day: Pick a Look", "Three ways the chores screen could work.", "wireframe", by, "2026-12-30T17:30:00.000Z", { version: 2, versions: [{ n: 2, at: "2026-12-30T17:30:00.000Z", by, size: 5400, picture: false }, { n: 1, at: "2026-12-29T17:30:00.000Z", by, size: 5100, picture: false }], savedAt: "2026-12-30T19:00:00.000Z" }),
  item("a-0000000b", "Little Island", "Look around, and turn the day into night.", "world", "default", "2026-12-29T20:00:00.000Z"),
];
