// What a voice note really is, read by ffprobe before it's kept (Share Portal Phase 2, review round 1): exactly one audio
// stream, no video, 95 seconds at most, in one of the containers a browser's recorder makes (WebM/Matroska, MP4/M4A,
// Ogg, WAV). ffprobe is found the way the OS finds it for YouTube and Music (BWOS_FFPROBE, else `ffprobe` on PATH); with
// none, voice notes are off and the pages offer no Record button.
// ffprobe reads only the one file it's handed (a local path, `-protocol_whitelist file`), only those formats
// (`-format_whitelist`), with no environment of the OS's (childEnv bare) and under a time limit.
import { execFile, spawnSync } from "node:child_process";
import { childEnv } from "./child-env.ts";

const FFPROBE = process.env.BWOS_FFPROBE ?? "ffprobe";
const PROBE_MS = 15_000;
/** The longest voice note taken: the recorder stops at 90 s, and a container's length can read a little over. */
export const MAX_SECONDS = 95;
const FORMATS = "matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,ogg,wav";

let found: boolean | null = null;
/** Whether this machine has ffprobe (asked once). */
export function available() {
  if (found === null) {
    try { found = spawnSync(FFPROBE, ["-version"], { stdio: "ignore", timeout: 10_000, env: childEnv({ bare: true }) }).status === 0; } catch { found = false; }
  }
  return found;
}

export type Voice = { seconds: number; ext: ".weba" | ".m4a" | ".ogg" | ".wav" };
/** The file as a voice note: its length and the name ending it gets, or null when it isn't one (any stream but one audio
 *  stream, packets that play longer than MAX_SECONDS, a stated length far from what they play, a format not on the
 *  list, a file ffprobe can't read, or no answer in time). */
export function probe(path: string): Promise<Voice | null> {
  return new Promise((done) => {
    execFile(FFPROBE, ["-v", "error", "-protocol_whitelist", "file", "-format_whitelist", FORMATS,
      "-show_entries", "stream=codec_type:format=format_name,duration:packet=pts_time,duration_time", "-of", "json", "file:" + path],
    { timeout: PROBE_MS, killSignal: "SIGKILL", maxBuffer: 8_000_000, env: childEnv({ bare: true }), windowsHide: true }, (error, out) => {
      if (error) return done(null);
      let d: any;
      try { d = JSON.parse(out); } catch { return done(null); }
      const streams: { codec_type?: string }[] = Array.isArray(d?.streams) ? d.streams : [];
      if (streams.length !== 1 || streams[0]?.codec_type !== "audio") return done(null);
      const name = String(d?.format?.format_name ?? "");
      const ext = /matroska|webm/.test(name) ? ".weba" : /mov|mp4|m4a|3gp|mj2/.test(name) ? ".m4a" : /^ogg/.test(name) ? ".ogg" : /^wav/.test(name) ? ".wav" : null;
      if (!ext) return done(null);
      // the packets are the recording itself: the end of the last one is how long it really plays, whatever the
      // container's own length field says (it can be written as anything: review round 2, T11). A recorder's WebM often
      // states no length at all: then the packets alone.
      let played = 0;
      for (const pk of Array.isArray(d?.packets) ? d.packets : []) {
        const end = Number(pk?.pts_time) + (Number(pk?.duration_time) || 0);
        if (Number.isFinite(end) && end > played) played = end;
      }
      const stated = Number(d?.format?.duration), said = Number.isFinite(stated) && stated > 0;
      if (!(played > 0) || played > MAX_SECONDS) return done(null);
      // a stated length far from what the packets play is a file that isn't what it says
      if (said && (stated > MAX_SECONDS || Math.abs(stated - played) > Math.max(5, played * 0.2))) return done(null);
      done({ seconds: Math.max(1, Math.round(said ? stated : played)), ext });
    });
  });
}
