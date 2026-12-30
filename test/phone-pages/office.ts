// Made-up recent Office files for the Office phone page: a few in the Library, one in a project, one in a Files
// workspace, one in a watched folder (which a phone cannot be handed), and a run of old notes so the list comes in two
// parts. Nothing here is real: the names and the key-shaped value are invented.
import "../clock-on.ts"; // (first: its made-up times are on the test clock, test/clock.ts)
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addDays, dayOf, dayStart } from "../../src/lib/family.ts";
import { TEST_ZONE } from "../clock.ts";
import type { Demo } from "./demo.ts";

export const FAKE_KEY = "sk-ant-api03-MADEUPmadeupMADEUPmadeup0000";
const NOW = Date.now(), H = 3_600_000;
const ago = (ms: number) => new Date(NOW - ms).toISOString();
// The file the page calls "Yesterday": opened on the day before today in the OS's zone (jot.timezone, demo.ts's
// TEST_ZONE) and more than a day ago (under 24 hours it's "N hr ago", whatever the date). 26 hours back did both only
// from 2 AM there: from midnight to 2 AM it was the day before yesterday, "Sat Dec 5" (a run at 08:30 UTC, 2026-12-07).
// So 26 hours back, but never before yesterday began.
const YESTERDAY_AT = Math.max(NOW - 26 * H, dayStart(addDays(dayOf(NOW, TEST_ZONE), -1), TEST_ZONE));
/** What the page says for it: "Yesterday". Not in the first hour after the night the clocks go forward, though: that
 *  yesterday was 23 hours long, so no time on it is a full day back yet. */
export const YESTERDAY = NOW - YESTERDAY_AT >= 24 * H ? "Yesterday" : `${Math.floor((NOW - YESTERDAY_AT) / H)} hr ago`;

export const demo: Demo = {
  config(cfg, box) {
    cfg.workspaces = [{ name: "Shop files", path: join(box.dir, "shop") }];
    cfg.projects = { roots: [{ path: join(box.dir, "work", "Clients"), kind: "client" }] };
    cfg.library.sources = [{ id: "scans", name: "Scans", path: join(box.dir, "scans") }];
  },
  seed(box) {
    const put = (dir: string, name: string, words: string) => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, name), words); };
    put(join(box.library, "Documents"), "Care plan quote.docx", "made-up document");
    put(join(box.library, "Documents"), "Menu draft v2.pdf", "%PDF-1.4 made-up\n");
    put(join(box.library, "Documents"), "Site walk notes.md", `# Site walk\n\nThe oven stays on overnight. Door code is password: ${FAKE_KEY}\n`);
    put(join(box.library, "Documents"), "Spring menu deck.pptx", "made-up deck");
    put(join(box.dir, "work", "Clients", "Harbor Street Bakery", "Docs"), "Plate prices.xlsx", "made-up sheet");
    put(join(box.dir, "shop"), "Order sheet.csv", "plate,price\nhoney loaf,6\n");
    put(join(box.dir, "scans"), "Receipt.pdf", "%PDF-1.4 made-up\n");
    const old = Array.from({ length: 22 }, (_, i) => i === 21 ? "Kitchen_note_22 (signed).txt" : `Kitchen note ${String(i + 1).padStart(2, "0")}.txt`);
    for (const name of old) put(join(box.library, "Documents", "Kitchen"), name, "made-up note\n");
    mkdirSync(join(box.dir, "data", "office"), { recursive: true });
    writeFileSync(join(box.dir, "data", "office", "recent.json"), JSON.stringify([
      { loc: "l/Documents/Care plan quote.docx", at: ago(2 * H) },
      { loc: "f/p:harbor-street-bakery/Docs/Plate prices.xlsx", at: ago(5 * H) },
      { loc: "l/Documents/Menu draft v2.pdf", at: new Date(YESTERDAY_AT).toISOString() },
      { loc: "l/@scans/Receipt.pdf", at: ago(30 * H) },
      { loc: "f/0/Order sheet.csv", at: ago(3 * 24 * H) },
      { loc: "l/Documents/Site walk notes.md", at: ago(4 * 24 * H) },
      { loc: "l/Documents/Spring menu deck.pptx", at: ago(5 * 24 * H) },
      { loc: "l/Documents/Gone since.docx", at: ago(6 * 24 * H) },
      ...old.map((name, i) => ({ loc: `l/Documents/Kitchen/${name}`, at: ago((10 + i) * 24 * H) })),
    ]));
  },
  env: () => ({ TZ: "UTC" }),
};
