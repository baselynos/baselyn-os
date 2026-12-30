// A made-up Music library for the Music phone page: one added MP3 folder with two tiny sine-wave MP3 tracks
// and a sidecar cover image, plus a downloaded MP3 in Library/Music.
import "../clock-on.ts";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import type { Demo } from "./demo.ts";

function makeMp3(dest: string, title: string, artist: string, album: string, seconds = 6) {
  execFileSync("ffmpeg", [
    "-v", "error", "-y",
    "-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`,
    "-c:a", "libmp3lame", "-b:a", "128k",
    "-metadata", `title=${title}`,
    "-metadata", `artist=${artist}`,
    "-metadata", `album=${album}`,
    dest,
  ]);
}

export const demo: Demo = {
  config(cfg, box) {
    cfg.features = { appLine: true, music: true, files: true };
    cfg.workspaces = [{ name: "Music", path: join(box.dir, "mp3-folder") }];
  },
  async seed(box) {
    const folder = join(box.dir, "mp3-folder");
    mkdirSync(folder, { recursive: true });
    makeMp3(join(folder, "Midnight Drive.mp3"), "Midnight Drive", "Nadia Cole", "Late Hours", 8);
    makeMp3(join(folder, "Morning Coffee.mp3"), "Morning Coffee", "Harbor Trio", "Early Light", 6);
    const cover = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#f5b301" } }).png().toBuffer();
    writeFileSync(join(folder, "cover.png"), cover);
  },
  async started(_box, owner) {
    const added = await owner.post("/os/api/music/folders", { ws: 0, path: "", name: "Evening Mix" });
    if (added.status !== 200) throw new Error(`Could not add demo music folder (${added.status})`);
  },
};
