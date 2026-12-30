// A made-up Library for the Library phone page: a bakery's menus, a few generated pictures, two tiny stand-in sound
// and video files, a long run of order sheets (so the list comes in parts), a client's own assets, and three things a
// phone must never be shown: a key file, a link that leads out of the Library, and a watched folder.
// Nothing here is real: the pictures are flat colour squares made on the spot.
import "../clock-on.ts"; // (first: its made-up times are on the test clock, test/clock.ts)
import { mkdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import sharp from "sharp";
import type { Demo } from "./demo.ts";

const NOW = Date.now(), H = 3_600_000, DAY = 24 * H;
export const square = (color: string, side = 64) => sharp({ create: { width: side, height: side, channels: 3, background: color } }).png().toBuffer();

/** Write one made-up file, last changed `ago` ms ago. */
export function put(path: string, body: string | Buffer, ago: number) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
  utimesSync(path, new Date(NOW - ago), new Date(NOW - ago));
}

export const demo: Demo = {
  config(cfg, box) {
    cfg.library.inboxes = ["Alex"];
    cfg.projects = { roots: [{ path: join(box.dir, "clients"), kind: "client" }] };
    cfg.library.sources = [{ id: "watched", name: "Watched", path: join(box.dir, "watched"), agent: "juno" }];
  },
  async seed(box) {
    const lib = (...parts: string[]) => join(box.library, ...parts);
    rmSync(lib("Inbox"), { recursive: true }); // the sandbox's own starter inbox: this made-up owner is Alex
    put(lib("Inbox", "Studio", "2026-11-26_honey-loaf-plate__studio.png"), await square("#f5b301"), 2 * H);
    put(lib("Inbox", "Studio", "2026-11-25_front-window-sign__studio.png"), await square("#c0392b"), 26 * H);
    put(lib("Inbox", "Studio", "shelf-diagram.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>', 27 * H);
    put(lib("Menus", "Menu draft v2.pdf"), "%PDF-1.4\n% a made-up menu\n", 3 * H);
    put(lib("Menus", "Plate prices.csv"), "plate,price\nHoney loaf,6\nSeeded roll,3\n", 30 * H);
    put(lib("Inbox", "Juno", "Site walk notes.md"), "# Site walk notes\n\nNadia wants the bread shelf by the door.", 5 * H);
    put(lib("Sounds", "Door bell.mp3"), Buffer.from("made-up sound"), 4 * DAY);
    put(lib("Clips", "Counter at opening.mp4"), Buffer.from("made-up clip"), 5 * DAY);
    for (let n = 1; n <= 70; n++) put(lib("Orders", `Order sheet ${String(n).padStart(2, "0")}.md`), `# Order sheet ${n}\n\nLantern, ${n} loaves.`, 10 * DAY + n * H);
    mkdirSync(lib("Empty shelf"));
    // never shown: a key, a link out of the Library, a watched folder
    put(lib("Menus", "owner.key"), "not for a phone", H);
    put(join(box.dir, "outside", "Private plan.md"), "not in the Library", H);
    symlinkSync(join(box.dir, "outside", "Private plan.md"), lib("Menus", "Private plan.md"));
    put(join(box.dir, "watched", "Watched sketch.png"), await square("#333333"), H);
    // a client's own assets
    put(join(box.dir, "clients", "Harbor Street Bakery", "Assets", "Images", "Front window.png"), await square("#2e86c1"), 6 * H);
  },
};
