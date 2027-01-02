// A made-up shelf for the Artifacts phone page: a pinned game with a cover and a saved score, a page of looks to pick
// from, one with no line about it and the longest title it may have, and one that was put away.
import "../clock-on.ts"; // (first: its made-up times are on the test clock, test/clock.ts)
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import type { Item } from "../../src/artifacts/model.ts";
import type { Demo } from "./demo.ts";

const H = 3_600_000, ago = (h: number) => new Date(Date.now() - h * H).toISOString();
const item = (id: string, title: string, hours: number, more: Partial<Item> = {}): Item => ({ id, title, about: "", kind: "page", project: null, by: "default",
  madeAt: ago(hours), updatedAt: ago(hours), version: 1, versions: [{ n: 1, at: ago(hours), by: "default", size: 40, picture: false }], pinned: false, away: false, savedAt: null, saves: 0, starts: 0, ...more });

export const demo: Demo = {
  config(cfg) { cfg.features = { ...cfg.features, artifacts: true }; },
  async seed(box) {
    const dir = join(box.dir, "data", "artifacts"), put = (name: string, body: string | Buffer) => writeFileSync(join(dir, name), body, { mode: 0o600 });
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const items = [
      item("a-00000001", "Stack the Loaves", 30, { kind: "game", about: "One thumb. How high can you go?", pinned: true, savedAt: ago(2), saves: 1, versions: [{ n: 1, at: ago(30), by: "default", size: 40, picture: true }] }),
      item("a-00000002", "Menu Board: Pick a Look", 3, { about: "Three looks for the board by the door. Tap the one you like." }),
      item("a-00000003", "W".repeat(60), 50),
      item("a-00000004", "Old Counter Plan", 400, { away: true }),
    ];
    for (const a of items) put(`${a.id}.1.html`, "<!doctype html><title>Made up</title><p>Hi");
    put("a-00000001.1.webp", await sharp({ create: { width: 64, height: 48, channels: 3, background: "#f5b301" } }).webp().toBuffer());
    put("a-00000001.saved.json", JSON.stringify({ v: 1, saved: { best: "12" } }));
    put("index.json", JSON.stringify({ version: 1, items }));
  },
};
