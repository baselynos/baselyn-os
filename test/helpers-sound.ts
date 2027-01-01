// What a song sounds like at one moment, for the trim tests: songs there are made of plain tones, so the tone tells which
// part of the song it is.
import { execFileSync } from "node:child_process";

/** The tone (Hz) playing in the quarter second from `second`, counted by how often the sound crosses zero on its way up. */
export function toneAt(file: string, second: number): number {
  const RATE = 48_000, LONG = 0.25;
  const raw = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-map", "0:a:0", "-af", `atrim=start=${second}:duration=${LONG}`, "-ac", "1", "-ar", `${RATE}`, "-f", "f32le", "-"], { maxBuffer: 1 << 24 });
  const wave = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length - (raw.length % 4)));
  const ups: number[] = [];
  wave.forEach((v, i) => { if (i && wave[i - 1] < 0 && v >= 0) ups.push(i); });
  return ups.length < 2 ? 0 : ((ups.length - 1) * RATE) / (ups.at(-1)! - ups[0]);
}
